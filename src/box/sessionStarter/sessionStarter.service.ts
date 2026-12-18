import { Injectable } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { IServiceReturn } from '../../common/service/basicService/IService';
import ServiceError from '../../common/service/basicService/ServiceError';
import { SEReason } from '../../common/service/basicService/SEReason';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Box, BoxDocument } from '../schemas/box.schema';
import { ClientSession, Connection, Model } from 'mongoose';
import BasicService, {
  convertMongooseToServiceErrors,
} from '../../common/service/basicService/BasicService';
import { DailyTasksService } from '../../dailyTasks/dailyTasks.service';
import { Player } from '../../player/schemas/player.schema';
import { Clan } from '../../clan/clan.schema';
import { PasswordGenerator } from '../../common/function/passwordGenerator';
import { SessionStage } from '../enum/SessionStage.enum';
import { SoulHome } from '../../clanInventory/soulhome/soulhome.schema';
import { Room } from '../../clanInventory/room/room.schema';
import { Stock } from '../../clanInventory/stock/stock.schema';
import { Item } from '../../clanInventory/item/item.schema';
import { ClanLabel } from '../../clan/enum/clanLabel.enum';
import { ClanService } from '../../clan/clan.service';
import {
  cancelTransaction,
  endTransaction,
  initializeSession,
} from '../../common/function/Transactions';
import { Environment } from '../../common/enum/environment.enum';
import { BoxClanPlan, createBoxClanPlans } from '../util/createBoxClanPlans';
import {
  TaskGeneratorService,
  TaskInfo,
} from '../../dailyTasks/taskGenerator.service';
import {
  UIDailyTaskData,
  uiDailyTasks,
} from '../../dailyTasks/uiDailyTasks/uiDailyTasks';
import {
  BOX_LIFETIME_MS,
  BOX_SESSION_DURATION_MS,
  BOX_SESSION_POINTS_PER_MEMBER,
  BOX_SESSION_TASK_COUNT,
  PACKAGE_RACE_MAX_DURATION_MS,
} from '../consts/boxSessionConstants';
import { PackageRaceStatus } from '../packageRace/enum/packageRaceStatus.enum';
import { PackageRaceTeamResult } from '../packageRace/packageRace.schema';

/**
 * Class responsible for starting the testing session process.
 */
@Injectable()
export default class SessionStarterService {
  constructor(
    @InjectModel(Box.name) public readonly taskModel: Model<Box>,
    @InjectModel(Player.name) public readonly playerModel: Model<Player>,
    @InjectModel(SoulHome.name) private readonly soulHomeModel: Model<SoulHome>,
    @InjectModel(Room.name) private readonly roomModel: Model<Room>,
    @InjectModel(Stock.name) private readonly stockModel: Model<Stock>,
    @InjectModel(Item.name) private readonly itemModel: Model<Item>,
    @InjectConnection() private readonly connection: Connection,
    private readonly clanService: ClanService,
    private readonly dailyTasksService: DailyTasksService,
    private readonly taskGeneratorService: TaskGeneratorService,
    private readonly passwordGenerator: PasswordGenerator,
  ) {
    this.basicService = new BasicService(taskModel);
  }

  private readonly basicService: BasicService;

  /**
   * Starts a testing session which means:
   * - Creates predefined daily tasks and clans
   * - Generates and sets shared password
   * - Sets testing session stage to TESTING
   * - Sets reset and removal times of the box
   * - Starts the package race between the two created clans (session teams)
   *
   * @param box_id _id of the box where to start the session
   *
   * @returns true if the session is started successfully, or ServiceErrors:
   * - REQUIRED if the box_id is not provided
   * - NOT_FOUND if the box with that _id does not exist
   */
  async start(box_id: ObjectId | string): Promise<IServiceReturn<true>> {
    const randNumber = Math.floor(1 + Math.random() * 99);
    const testersPassword =
      this.passwordGenerator.generatePassword('fi') + `-${randNumber}`;

    const now = new Date().getTime();
    const timeAfterWeek = now + BOX_SESSION_DURATION_MS;
    const timeAfterMonth = now + BOX_LIFETIME_MS;

    const [session, initErrors] = await initializeSession(this.connection);
    if (!session) return [null, initErrors];

    const [boxInDB, error] = await this.getAndValidateBox(box_id, session);
    if (error) return [null, error];

    let clanPlans: [BoxClanPlan, BoxClanPlan];
    try {
      clanPlans = createBoxClanPlans(boxInDB.testersAmount);
    } catch (error) {
      return cancelTransaction(session, [
        new ServiceError({
          reason: SEReason.MISCONFIGURED,
          field: 'testersAmount',
          value: boxInDB.testersAmount,
          message: (error as Error).message,
        }),
      ]);
    }

    const [clans, err] = await this.createBoxClans(
      boxInDB.clansToCreate[0].name,
      boxInDB.clansToCreate[1].name,
      box_id.toString(),
      clanPlans,
      session,
    );
    if (err) return [null, err];

    boxInDB.createdClan_ids = clans.map((c) => {
      return new ObjectId(c._id);
    });

    const [_, updateErr] = await this.basicService.updateOneById(
      box_id.toString(),
      {
        createdClan_ids: boxInDB.createdClan_ids,
      },
      { session },
    );
    if (updateErr) return await cancelTransaction(session, updateErr);

    let dailyTasksToCreate: (TaskInfo | UIDailyTaskData)[];
    try {
      dailyTasksToCreate = this.createBoxSessionTaskPool();
    } catch (error) {
      return cancelTransaction(session, [
        new ServiceError({
          reason: SEReason.MISCONFIGURED,
          field: 'dailyTasks',
          message: (error as Error).message,
        }),
      ]);
    }
    const [, tasksCreationErrors] = await this.createDailyTasks(
      dailyTasksToCreate,
      clans[0]._id,
      clans[1]._id,
      box_id.toString(),
      session,
    );
    if (tasksCreationErrors) return [null, tasksCreationErrors];

    const [, boxUpdateErrors] = await this.basicService.updateOneById<
      Partial<Box>
    >(
      box_id.toString(),
      {
        sessionStage: SessionStage.TESTING,
        testersSharedPassword: testersPassword,
        sessionResetTime: timeAfterWeek,
        boxRemovalTime: timeAfterMonth,
        packageRace: {
          status: PackageRaceStatus.ACTIVE,
          startedAt: new Date(now),
          endsAt: new Date(now + PACKAGE_RACE_MAX_DURATION_MS),
          endedAt: null,
          teams: this.createPackageRaceTeams(clans, clanPlans),
        },
      },
      { session },
    );
    if (boxUpdateErrors)
      return await cancelTransaction(session, boxUpdateErrors);

    return await endTransaction(session);
  }

  /**
   * Creates 2 clans for the box.
   *
   * Notice that names of the clans should be unique.
   *
   * @param clanName1 name of the first clan
   * @param clanName2 name of the second clan
   * @param box_id Id of the box clan belongs to.
   * @returns created clans or ServiceErrors if any occurred
   */
  public async createBoxClans(
    clanName1: string,
    clanName2: string,
    box_id: string,
    clanPlans: [BoxClanPlan, BoxClanPlan],
    session: ClientSession,
  ): Promise<IServiceReturn<Clan[]>> {
    const [clan1Resp, clan1Errors] = await this.createBoxClan(
      clanName1,
      box_id,
      clanPlans[0],
      session,
    );
    if (clan1Errors) return [null, clan1Errors];

    const [clan2Resp, clan2Errors] = await this.createBoxClan(
      clanName2,
      box_id,
      clanPlans[1],
      session,
    );
    if (clan2Errors) return [null, clan2Errors];

    return [[clan1Resp, clan2Resp], null];
  }

  /**
   * Creates a clan for the box.
   *
   * Notice that clan name must be unique.
   *
   * @param clanName name of the clan
   * @param box_id Id of the box clan belongs to.
   *
   * @returns created clan or ServiceErrors if any occurred
   */
  private async createBoxClan(
    clanName: string,
    box_id: string,
    clanPlan: BoxClanPlan,
    session: ClientSession,
  ): Promise<IServiceReturn<Clan>> {
    const defaultClanData = {
      tag: '',
      labels: [ClanLabel.GAMERIT],
      phrase: 'Not-set',
      environment: Environment.OPEN_DEMO,
    };

    const [createdClan, clanCreationErrors] =
      await this.clanService.createOneWithoutAdmin(
        {
          name: clanName,
          boxMemberLimit: clanPlan.memberLimit,
          targetPoints: clanPlan.targetPoints,
          ...defaultClanData,
        },
        session,
      );
    if (clanCreationErrors)
      return await cancelTransaction(session, clanCreationErrors);

    const [, clanUpdateErrors] = await this.clanService.updateOneById(
      {
        box_id,
        _id: createdClan._id.toString(),
      },
      undefined,
      {
        session,
      },
    );
    if (clanUpdateErrors)
      return await cancelTransaction(session, clanUpdateErrors);

    const { soulHome, soulHomeItems, stock } = createdClan;

    const soulHomeItemIds = soulHomeItems.map((item) => item._id);

    try {
      await this.soulHomeModel.findByIdAndUpdate(
        soulHome._id,
        { box_id },
        { session },
      );
      await this.roomModel.updateMany(
        { soulHome_id: soulHome._id },
        { box_id },
        { session },
      );
      await this.itemModel.updateMany(
        { _id: { $in: soulHomeItemIds } },
        { box_id },
        { session },
      );

      await this.stockModel.findByIdAndUpdate(
        stock._id,
        { box_id },
        { session },
      );
      await this.itemModel.updateMany(
        { stock_id: stock._id.toString() },
        { box_id },
        { session },
      );
    } catch (e) {
      return await cancelTransaction(
        session,
        convertMongooseToServiceErrors([e]),
      );
    }

    return [createdClan, null];
  }

  /**
   * Creates daily tasks for the specified clans from the array of PredefinedDailyTask
   *
   * @param tasks tasks to create
   * @param clan1_id first where clan tasks to be added
   * @param clan2_id second clan where tasks to be added
   * @param box_id _id of the box
   * @private
   *
   * @returns true if tasks was created or ServiceErrors if any occurred
   */
  private async createDailyTasks(
    tasks: (TaskInfo | UIDailyTaskData)[],
    clan1_id: string | ObjectId,
    clan2_id: string | ObjectId,
    box_id: string,
    session: ClientSession,
  ): Promise<IServiceReturn<true>> {
    const dailyTasksToCreate = tasks.map((dailyTask) => {
      return {
        ...dailyTask,
        amountLeft: dailyTask.amount,
        title: { ...dailyTask.title },
        player_id: null,
        box_id,
      };
    });

    const clan1Tasks = dailyTasksToCreate.map((dailyTask) => {
      return { ...dailyTask, clan_id: clan1_id as string };
    });

    const clan2Tasks = dailyTasksToCreate.map((dailyTask) => {
      return { ...dailyTask, clan_id: clan2_id as string };
    });

    const [, clan1TasksCreationErrors] =
      await this.dailyTasksService.createMany(clan1Tasks, session);
    if (clan1TasksCreationErrors)
      return await cancelTransaction(session, clan1TasksCreationErrors);

    const [, clan2TasksCreationErrors] =
      await this.dailyTasksService.createMany(clan2Tasks, session);
    if (clan2TasksCreationErrors)
      return await cancelTransaction(session, clan2TasksCreationErrors);

    return [true, null];
  }

  /**
   * Creates the package race teams from the session clans.
   *
   * @param clans created session clans
   * @param clanPlans plans the clans were created with
   *
   * @returns package race teams
   */
  private createPackageRaceTeams(
    clans: Clan[],
    clanPlans: [BoxClanPlan, BoxClanPlan],
  ): PackageRaceTeamResult[] {
    return clans.map((clan, i) => ({
      team_id: new ObjectId(clan._id.toString()),
      name: clan.name,
      memberCount: clanPlans[i].memberLimit,
      targetPoints: BOX_SESSION_POINTS_PER_MEMBER * clanPlans[i].memberLimit,
      taskPoints: 0,
      battlePoints: 0,
    }));
  }

  /**
   * Creates exactly one instance of every server and UI daily task type for a
   * Box testing session.
   */
  private createBoxSessionTaskPool(): (TaskInfo | UIDailyTaskData)[] {
    const tasks = [
      ...this.taskGeneratorService.createAllServerTaskValues(),
      ...Object.values(uiDailyTasks),
    ];
    const uniqueTypes = new Set(tasks.map((task) => task.type));

    if (
      tasks.length !== BOX_SESSION_TASK_COUNT ||
      uniqueTypes.size !== BOX_SESSION_TASK_COUNT
    ) {
      throw new Error(
        `Box session task catalog must contain exactly ${BOX_SESSION_TASK_COUNT} unique task types`,
      );
    }

    return tasks;
  }

  /**
   * Get and validate a box
   * @param box_id box _id to get and validate
   * @private
   *
   * @returns Box if it's valid and service error if not.
   */
  private async getAndValidateBox(
    box_id: string | ObjectId,
    session: ClientSession,
  ): Promise<IServiceReturn<BoxDocument>> {
    if (!box_id || box_id === '')
      return cancelTransaction(session, [
        new ServiceError({
          reason: SEReason.REQUIRED,
          field: 'box_id',
          value: box_id,
          message: 'box_id is required',
        }),
      ]);

    const [boxInDB, errors] = await this.basicService.readOneById<BoxDocument>(
      box_id.toString(),
      { session },
    );
    if (errors) return await cancelTransaction(session, errors);

    if (boxInDB.sessionStage !== SessionStage.PREPARING) {
      return cancelTransaction(session, [
        new ServiceError({
          reason: SEReason.MISCONFIGURED,
          message: `Cannot start session: sessionStage is '${boxInDB.sessionStage}'. Session must be in 'PREPARING' stage to start. Use the reset endpoint if the session has ended.`,
        }),
      ]);
    }

    return [boxInDB, null];
  }
}
