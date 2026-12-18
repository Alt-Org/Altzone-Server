import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, QueryFilter, Model } from 'mongoose';
import BasicService, {
  convertMongooseToServiceErrors,
} from '../common/service/basicService/BasicService';
import { ModelName } from '../common/enum/modelName.enum';
import DailyTaskNotifier from './dailyTask.notifier';
import { DailyTask, DailyTaskDocument } from './dailyTasks.schema';
import { DailyTaskDto } from './dto/dailyTask.dto';
import { DailyTaskQueue } from './dailyTask.queue';
import { taskReservedError } from './errors/taskReserved.error';
import {
  SERVER_TASKS_PER_CLAN,
  TaskGeneratorService,
} from './taskGenerator.service';
import {
  IServiceReturn,
  TIServiceReadManyOptions,
  TReadByIdOptions,
} from '../common/service/basicService/IService';
import { SEReason } from '../common/service/basicService/SEReason';
import { OnEvent } from '@nestjs/event-emitter';
import { ServerTaskName } from './enum/serverTaskName.enum';
import {
  cancelTransaction,
  endTransaction,
  initializeSession,
} from '../common/function/Transactions';
import { prizePool } from '../rewarder/const/prizePool';
import { DailyTaskProgressResult } from './type/dailyTaskProgressResult.type';
import { DailyTaskProgressService } from './dailyTaskProgress.service';
import { ChatEmotion } from '../chat/enum/chatEmotion.enum';
import { ChatResponseType } from '../chat/enum/chatResponseType.enum';
import { StrongerSoldierStep } from './enum/strongerSoldierStep.enum';
import ServiceError from '../common/service/basicService/ServiceError';
import { PlayerRewarder } from '../rewarder/playerRewarder/playerRewarder.service';
import { TASK_CONSTS } from './consts/taskConstants';

const isChatEmotion = (emotion: unknown): emotion is ChatEmotion =>
  typeof emotion === 'number' && Object.values(ChatEmotion).includes(emotion);

const isChatResponseType = (
  responseType: unknown,
): responseType is ChatResponseType =>
  typeof responseType === 'string' &&
  Object.values(ChatResponseType).includes(responseType as ChatResponseType);

const isStrongerSoldierStep = (step: unknown): step is StrongerSoldierStep =>
  typeof step === 'string' &&
  Object.values(StrongerSoldierStep).includes(step as StrongerSoldierStep);

@Injectable()
export class DailyTasksService {
  public constructor(
    @InjectModel(DailyTask.name) public readonly model: Model<DailyTask>,
    @InjectConnection() private readonly connection: Connection,
    private readonly notifier: DailyTaskNotifier,
    private readonly taskQueue: DailyTaskQueue,
    private readonly taskGenerator: TaskGeneratorService,
    private readonly progressService: DailyTaskProgressService,
    private readonly playerRewarder: PlayerRewarder,
  ) {
    this.basicService = new BasicService(model);
    this.modelName = ModelName.DAILY_TASK;
    this.refsInModel = [ModelName.PLAYER];
  }

  public readonly modelName: ModelName;
  public readonly refsInModel: ModelName[];
  private readonly basicService: BasicService;

  /**
   * Generates a set of tasks for a new clan.
   *
   * Each active server task type occurs at least twice, with the remaining
   * slots selected randomly and the final list shuffled.
   *
   * @param clanId - The ID of the clan for which tasks are being generated.
   * @returns generated random tasks.
   */
  generateServerTasksForNewClan(
    clanId: string,
  ): IServiceReturn<Omit<DailyTask, '_id'>[]> {
    const tasks = this.taskGenerator
      .createBalancedTaskValues(SERVER_TASKS_PER_CLAN)
      .map(
        (task): Omit<DailyTask, '_id'> => ({
          ...task,
          amountLeft: task.amount,
          clan_id: clanId,
          player_id: null,
          startedAt: null,
          progress: {},
        }),
      );

    return [tasks, null];
  }

  /**
   * Reserves a task for a player. If the player already has a reserved task, it will unreserve the existing task
   * and reserve the new one. This method ensures that a player can only have one reserved task at a time.
   *
   * @param playerId - The ID of the player reserving the task.
   * @param taskId - The ID of the task to be reserved.
   * @param clanId - The ID of the clan to which the task belongs.
   * @returns DailyTask with the given player _id on succeed or an array of ServiceErrors if any occurred.
   */
  async reserveTask(playerId: string, taskId: string, clanId: string) {
    const [task, error] = await this.basicService.readOne<DailyTaskDto>({
      filter: { _id: taskId, clan_id: clanId },
    });
    if (error) throw error;
    if (task.player_id && task.player_id !== playerId)
      return [null, taskReservedError];
    if (task.player_id === playerId) return [task, null];

    const [session, initErrors] = await initializeSession(this.connection);
    if (initErrors) return [null, initErrors];

    const [, unreserveError] = await this.unreserveTask(playerId, session);
    if (unreserveError && unreserveError[0].reason !== SEReason.NOT_FOUND)
      return await cancelTransaction(session, unreserveError);

    const startedAt = new Date();
    task.player_id = playerId;
    task.startedAt = startedAt;

    const [_, updateError] = await this.basicService.updateOneById(
      taskId,
      task,
      { session },
    );
    if (updateError) return await cancelTransaction(session, updateError);

    const [reservedTask, endErrors] = await endTransaction(session, task);
    if (endErrors) return [null, endErrors];

    await this.taskQueue.addDailyTask(reservedTask);
    this.notifier.taskReceived(playerId, reservedTask);

    return [reservedTask, null];
  }

  /**
   * Unreserve a task for a given player by unsetting the player_id field.
   *
   * @param playerId - The ID of the player whose task should be unreserved.
   * @param session - Optional MongoDB client session for transaction support.
   * @returns A promise that resolves with the result of the update operation.
   */
  async unreserveTask(playerId: string, session?: ClientSession) {
    if (session) return this.relinquishActiveTask(playerId, session);

    const [newSession, initErrors] = await initializeSession(this.connection);
    if (!newSession) return [null, initErrors];

    const [wasUnreserved, unreserveErrors] = await this.relinquishActiveTask(
      playerId,
      newSession,
    );
    if (unreserveErrors)
      return await cancelTransaction(newSession, unreserveErrors);

    return await endTransaction(newSession, wasUnreserved);
  }

  /**
   * Releases the player's active task back to the pool in a fresh state and
   * applies one cancellation penalty. The caller owns the transaction.
   */
  private async relinquishActiveTask(playerId: string, session: ClientSession) {
    const [wasUnreserved, unreserveErrors] = await this.basicService.updateOne(
      [
        {
          $set: {
            player_id: null,
            startedAt: null,
            amountLeft: '$amount',
            progress: {},
            isRewarded: false,
          },
        },
      ],
      { filter: { player_id: playerId }, session },
    );
    if (unreserveErrors) return [null, unreserveErrors] as const;

    const [, deductionErrors] = await this.playerRewarder.deductPlayerPoints(
      playerId,
      TASK_CONSTS.POINTS.DAILY_TASK.CANCEL_PENALTY,
      session,
    );
    if (deductionErrors) return [null, deductionErrors] as const;

    return [wasUnreserved, null] as const;
  }

  /**
   * Replaces an active player-owned task and applies one cancellation
   * penalty. This is intentionally separate from deleteTask, which is also
   * used by task-completion flows and must not charge a penalty.
   */
  async relinquishTaskById(taskId: string, clanId: string, playerId: string) {
    const [session, initErrors] = await initializeSession(this.connection);
    if (!session) return [null, initErrors];

    const newValues = this.taskGenerator.createTaskRandomValues();
    const [, replacementErrors] = await this.basicService.updateOne(
      {
        $set: {
          ...newValues,
          amountLeft: newValues.amount,
          progress: {},
          isRewarded: false,
          player_id: null,
          startedAt: null,
        },
      },
      {
        filter: { _id: taskId, clan_id: clanId, player_id: playerId },
        session,
      },
    );
    if (replacementErrors)
      return await cancelTransaction(session, replacementErrors);

    const [, deductionErrors] = await this.playerRewarder.deductPlayerPoints(
      playerId,
      TASK_CONSTS.POINTS.DAILY_TASK.CANCEL_PENALTY,
      session,
    );
    if (deductionErrors)
      return await cancelTransaction(session, deductionErrors);

    return await endTransaction(session, true);
  }

  /**
   * Replaces a completed task with a new unreserved task instance.
   *
   * @param taskId - The ID of the task to be deleted.
   * @param clanId - The ID of the clan associated with the task.
   * @param playerId - The ID of the player associated with the task.
   * @param session - Optional MongoDB client session for transaction support.
   * @returns A promise that resolves when the old instance has been replaced.
   */
  async deleteTask(
    taskId: string,
    clanId: string,
    playerId: string,
    session?: ClientSession,
  ) {
    if (!session) {
      try {
        return await this.connection.transaction((transactionSession) =>
          this.deleteTask(taskId, clanId, playerId, transactionSession),
        );
      } catch (error) {
        return [null, convertMongooseToServiceErrors(error)];
      }
    }

    const newValues = this.taskGenerator.createTaskRandomValues();
    const filter: QueryFilter<DailyTask> = {
      _id: taskId,
      clan_id: clanId,
      isRewarded: true,
    };
    filter.$or = [
      { player_id: playerId },
      { player_id: null },
      { player_id: { $exists: false } },
    ];
    try {
      const deletedTask = await this.model
        .findOneAndDelete(filter, { session })
        .exec();
      if (!deletedTask) return [null, null];

      await this.model.create(
        [
          {
            ...newValues,
            clan_id: clanId,
            player_id: null,
            startedAt: null,
            amountLeft: newValues.amount,
            progress: {},
            isRewarded: false,
          },
        ],
        { session },
      );
      return [true, null];
    } catch (error) {
      return [null, convertMongooseToServiceErrors(error)];
    }
  }

  /**
   * Updates the daily task for a given player. Decrements the amount left for the task.
   * If the amount left reaches zero, the task is deleted. Otherwise, the task is updated.
   *
   * @param playerId - The ID of the player whose task is being updated.
   * @param serverTaskName - (Optional) The specific server task name to filter the task.
   * @param session - (Optional) MongoDB client session for transaction support.
   * @returns DailyTaskDto with the updated task or an array of ServiceErrors if any occurred.
   */
  async updateTask(
    playerId: string,
    serverTaskName?: ServerTaskName,
    session?: ClientSession,
  ): Promise<IServiceReturn<DailyTaskProgressResult<DailyTaskDto>>> {
    const filter: QueryFilter<DailyTask> = {
      player_id: playerId,
      amountLeft: { $gt: 0 },
      isRewarded: { $ne: true },
    };
    if (serverTaskName) {
      filter.type = serverTaskName;
    }

    let task: DailyTaskDocument | null;
    try {
      task = await this.model
        .findOneAndUpdate(
          filter,
          [
            {
              $set: {
                amountLeft: { $subtract: ['$amountLeft', 1] },
                isRewarded: {
                  $cond: [
                    { $eq: ['$amountLeft', 1] },
                    true,
                    { $ifNull: ['$isRewarded', false] },
                  ],
                },
              },
            },
          ],
          { returnDocument: 'after', session, updatePipeline: true },
        )
        .exec();
    } catch (error) {
      return [null, convertMongooseToServiceErrors(error)];
    }

    // Missing, unreserved, wrong-type, completed, and rewarded tasks are all
    // intentional no-ops for server-originated events.
    if (!task) return [null, null];

    const currentAmountLeft = task.amountLeft;
    const previousAmountLeft = currentAmountLeft + 1;
    const completedAmount = 1;

    if (currentAmountLeft <= 0) {
      const [, deleteErrors] = await this.deleteTask(
        task._id.toString(),
        task.clan_id,
        playerId,
        session,
      );
      if (deleteErrors) return [null, deleteErrors];
    }

    return [
      {
        status: currentAmountLeft <= 0 ? 'completed' : 'advanced',
        task: task as DailyTaskDto,
        completedByPlayerId: playerId,
        clanId: task.clan_id.toString(),
        completedAmount,
        previousAmountLeft,
        currentAmountLeft,
      },
      null,
    ];
  }

  /**
   * Progresses a shared clan task. Unlike updateTask, this never requires a
   * player reservation and does not make the task an individual player task.
   */
  async updateClanTask(
    clanId: string,
    completedByPlayerId: string,
    serverTaskName: ServerTaskName,
    session?: ClientSession,
  ): Promise<IServiceReturn<DailyTaskProgressResult<DailyTaskDto>>> {
    const filter = {
      clan_id: clanId,
      type: serverTaskName,
      amountLeft: { $gt: 0 },
      isRewarded: { $ne: true },
    };
    const task = await this.model
      .findOneAndUpdate(
        filter,
        [
          {
            $set: {
              amountLeft: { $subtract: ['$amountLeft', 1] },
              isRewarded: {
                $cond: [
                  { $eq: ['$amountLeft', 1] },
                  true,
                  { $ifNull: ['$isRewarded', false] },
                ],
              },
            },
          },
        ],
        { returnDocument: 'after', session, updatePipeline: true },
      )
      .exec();

    if (!task) return [null, null];

    const currentAmountLeft = task.amountLeft;
    const previousAmountLeft = currentAmountLeft + 1;
    const completedAmount = 1;

    if (currentAmountLeft <= 0) {
      const [, replacementErrors] = await this.deleteTask(
        task._id.toString(),
        clanId,
        completedByPlayerId,
        session,
      );
      if (replacementErrors) return [null, replacementErrors];
    } else {
      const [, updateError] = await this.basicService.updateOne(
        { $set: { amountLeft: currentAmountLeft } },
        { filter: { _id: task._id, clan_id: clanId }, session },
      );
      if (updateError) return [null, updateError];
    }

    return [
      {
        status: currentAmountLeft <= 0 ? 'completed' : 'advanced',
        task: task as DailyTaskDto,
        completedByPlayerId,
        clanId: task.clan_id.toString(),
        completedAmount,
        previousAmountLeft,
        currentAmountLeft,
      },
      null,
    ];
  }

  /**
   * Records a unique emotion for a player's selected predefined clan-chat
   * response. The filter and update are atomic so repeated emotions and a
   * different response cannot progress the active sequence.
   */
  async updatePlayWithEmotionsTask(
    playerId: string,
    clanId: string,
    responseType?: ChatResponseType,
    emotion?: ChatEmotion,
    session?: ClientSession,
  ): Promise<IServiceReturn<DailyTaskProgressResult<DailyTaskDto>>> {
    if (!isChatResponseType(responseType) || !isChatEmotion(emotion))
      return [null, null];

    const task = await this.model
      .findOneAndUpdate(
        {
          player_id: playerId,
          clan_id: clanId,
          type: ServerTaskName.SPECTRUM_OF_EMOTIONS,
          amountLeft: { $gt: 0 },
          isRewarded: { $ne: true },
          $or: [
            { 'progress.key': { $exists: false } },
            { 'progress.key': responseType },
          ],
          'progress.steps': { $ne: emotion },
        },
        [
          {
            $set: {
              'progress.key': responseType,
              'progress.steps': {
                $setUnion: [{ $ifNull: ['$progress.steps', []] }, [emotion]],
              },
              amountLeft: { $subtract: ['$amountLeft', 1] },
              isRewarded: {
                $cond: [
                  { $eq: ['$amountLeft', 1] },
                  true,
                  { $ifNull: ['$isRewarded', false] },
                ],
              },
            },
          },
        ],
        { returnDocument: 'after', session, updatePipeline: true },
      )
      .exec();

    // No matching task covers an unreserved task, a different response type,
    // and an already-counted emotion. All intentionally have no side effects.
    if (!task) return [null, null];

    const currentAmountLeft = task.amountLeft;
    const previousAmountLeft = currentAmountLeft + 1;

    if (currentAmountLeft <= 0) {
      const [, deleteErrors] = await this.deleteTask(
        task._id.toString(),
        task.clan_id.toString(),
        playerId,
        session,
      );
      if (deleteErrors) return [null, deleteErrors];
    }

    return [
      {
        status: currentAmountLeft <= 0 ? 'completed' : 'advanced',
        task: task as DailyTaskDto,
        completedByPlayerId: playerId,
        clanId: task.clan_id.toString(),
        completedAmount: 1,
        previousAmountLeft,
        currentAmountLeft,
      },
      null,
    ];
  }

  /**
   * Advances UPGRADE_A_DEFENCE_SOLDIER only when its two events occur in order.
   * The conditional update makes repeated and out-of-order events no-ops.
   */
  async updateStrongerSoldierTask(
    playerId: string,
    step: StrongerSoldierStep,
    session?: ClientSession,
  ): Promise<IServiceReturn<DailyTaskProgressResult<DailyTaskDto>>> {
    const expectedAmountLeft =
      step === StrongerSoldierStep.ATTACK_INCREASED ? 2 : 1;

    const task = await this.model
      .findOneAndUpdate(
        {
          player_id: playerId,
          type: ServerTaskName.UPGRADE_A_DEFENCE_SOLDIER,
          amountLeft: expectedAmountLeft,
          isRewarded: { $ne: true },
        },
        [
          {
            $set: {
              amountLeft: { $subtract: ['$amountLeft', 1] },
              isRewarded: {
                $cond: [
                  { $eq: ['$amountLeft', 1] },
                  true,
                  { $ifNull: ['$isRewarded', false] },
                ],
              },
            },
          },
        ],
        { returnDocument: 'after', session, updatePipeline: true },
      )
      .exec();

    if (!task) return [null, null];

    const currentAmountLeft = task.amountLeft;
    const previousAmountLeft = currentAmountLeft + 1;

    if (currentAmountLeft <= 0) {
      const [, deleteErrors] = await this.deleteTask(
        task._id.toString(),
        task.clan_id.toString(),
        playerId,
        session,
      );
      if (deleteErrors) return [null, deleteErrors];
    }

    return [
      {
        status: currentAmountLeft <= 0 ? 'completed' : 'advanced',
        task: task as DailyTaskDto,
        completedByPlayerId: playerId,
        clanId: task.clan_id.toString(),
        completedAmount: 1,
        previousAmountLeft,
        currentAmountLeft,
      },
      null,
    ];
  }

  /**
   * Reads a DailyTask by its _id in DB.
   *
   * @param _id - The Mongo _id of the DailyTask to read.
   * @param options - Options for reading the DailyTask.
   * @returns DailyTask with the given _id on succeed or an array of ServiceErrors if any occurred.
   */
  async readOneById(_id: string, options?: TReadByIdOptions) {
    const optionsToApply = options;
    if (options?.includeRefs)
      optionsToApply.includeRefs = options.includeRefs.filter((ref) =>
        this.refsInModel.includes(ref),
      );
    return this.basicService.readOneById<DailyTaskDto>(_id, optionsToApply);
  }

  /**
   * Reads multiple daily tasks from the database based on the provided options.
   *
   * @param options - Optional settings for the read operation.
   * @returns A promise that resolves to a tuple where the first element is an array of ItemDto objects, and the second element is either null or an array of ServiceError objects if something went wrong.
   */
  async readMany(options?: TIServiceReadManyOptions) {
    return this.basicService.readMany<DailyTaskDto>(options);
  }

  /**
   * Creates a new daily task in DB.
   *
   * @param dailyTaskToCreate daily task to create
   *
   * @returns created daily task or ServiceError if any occurred
   */
  async createOne(dailyTaskToCreate: Omit<DailyTask, '_id'>) {
    return this.basicService.createOne(dailyTaskToCreate);
  }

  /**
   * Creates multiple daily tasks in DB.
   *
   * @param dailyTasksToCreate daily tasks to create
   * @param session optional transaction session
   *
   * @returns created daily task or ServiceError if any occurred
   */
  async createMany(
    dailyTasksToCreate: Omit<DailyTask, '_id'>[],
    session?: ClientSession,
  ) {
    return this.basicService.createMany(dailyTasksToCreate, { session });
  }

  /**
   * Handles a daily task event for a player.
   *
   * This method updates the reserved daily task for the player if it's the correct type.
   * If the task.amountLeft goes to 0 task is completed and player is rewarded.
   *
   * @param payload - An object containing the player's ID, the WebSocket message body, and the server task name.
   * @param payload.playerId - The unique identifier of the player.
   * @param payload.message - The WebSocket message body associated with the event.
   * @param payload.serverTaskName - The name of the server-side task to update.
   * @returns DailyTaskDto with the updated task or an array of ServiceErrors if any occurred.
   */
  @OnEvent('newDailyTaskEvent')
  async handleDailyTaskEvent(payload: {
    playerId: string;
    serverTaskName: ServerTaskName;
    needsClanReward?: boolean;
    clanId?: string;
    responseType?: ChatResponseType;
    emotion?: ChatEmotion;
    strongerSoldierStep?: StrongerSoldierStep;
  }): Promise<IServiceReturn<DailyTaskProgressResult<DailyTaskDto>>> {
    // Validates payload for MESSAGE_YOUR_CLAN task to ensure clanId, responseType, and emotion are provided and valid
    if (
      payload.serverTaskName === ServerTaskName.MESSAGE_YOUR_CLAN &&
      (!payload.clanId ||
        !isChatResponseType(payload.responseType) ||
        !isChatEmotion(payload.emotion))
    ) {
      return [null, null];
    }

    if (
      payload.serverTaskName === ServerTaskName.SPECTRUM_OF_EMOTIONS &&
      (!payload.clanId ||
        !isChatResponseType(payload.responseType) ||
        !isChatEmotion(payload.emotion))
    ) {
      return [null, null];
    }

    if (
      payload.serverTaskName === ServerTaskName.UPGRADE_A_DEFENCE_SOLDIER &&
      !isStrongerSoldierStep(payload.strongerSoldierStep)
    ) {
      return [null, null];
    }

    const [session, initErrors] = await initializeSession(this.connection);
    if (!session) return [null, initErrors];

    let progressResult: DailyTaskProgressResult<DailyTaskDto> | null;
    let updateErrors: ServiceError[] | null;

    if (payload.serverTaskName === ServerTaskName.SPECTRUM_OF_EMOTIONS) {
      [progressResult, updateErrors] = await this.updatePlayWithEmotionsTask(
        payload.playerId,
        payload.clanId!,
        payload.responseType,
        payload.emotion,
        session,
      );
    } else if (
      payload.serverTaskName === ServerTaskName.UPGRADE_A_DEFENCE_SOLDIER
    ) {
      [progressResult, updateErrors] = await this.updateStrongerSoldierTask(
        payload.playerId,
        payload.strongerSoldierStep!,
        session,
      );
    } else {
      // Handles standard tasks including MESSAGE_YOUR_CLAN via updateTask
      [progressResult, updateErrors] = await this.updateTask(
        payload.playerId,
        payload.serverTaskName,
        session,
      );
    }

    // Checks whether the completed task should reward the entire clan.
    if (progressResult) {
      progressResult.needsClanReward = payload.needsClanReward;
    }

    if (updateErrors) return cancelTransaction(session, updateErrors);

    if (!progressResult) {
      const [, endErrors] = await endTransaction(session);
      return endErrors ? [null, endErrors] : [null, null];
    }

    const [, progressErrors] = await this.progressService.handleProgress(
      progressResult,
      session,
    );
    if (progressErrors) return cancelTransaction(session, progressErrors);

    const [committedResult, endErrors] = await endTransaction(
      session,
      progressResult,
    );
    if (endErrors) return [null, endErrors];

    this.progressService.notifyProgress(committedResult);
    return [committedResult, null];
  }

  /**
   * Handles a shared clan task event without granting player-task rewards.
   */
  @OnEvent('newClanDailyTaskEvent')
  async handleClanDailyTaskEvent(payload: {
    clanId: string;
    completedByPlayerId: string;
    serverTaskName: ServerTaskName;
  }): Promise<IServiceReturn<DailyTaskProgressResult<DailyTaskDto>>> {
    const [session, initErrors] = await initializeSession(this.connection);
    if (!session) return [null, initErrors];

    const [progressResult, updateErrors] = await this.updateClanTask(
      payload.clanId,
      payload.completedByPlayerId,
      payload.serverTaskName,
      session,
    );
    if (updateErrors) return cancelTransaction(session, updateErrors);

    const [, progressErrors] =
      await this.progressService.handleClanTaskCompletion(
        progressResult,
        session,
      );
    if (progressErrors) return cancelTransaction(session, progressErrors);

    const [committedResult, endErrors] = await endTransaction(
      session,
      progressResult,
    );
    if (endErrors) return [null, endErrors];

    this.progressService.notifyClanTaskCompletion(committedResult);
    return [committedResult, null];
  }

  async getRewards() {
    return { prizePool: prizePool };
  }
}
