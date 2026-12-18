import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { OnEvent } from '@nestjs/event-emitter';
import { QueryFilter, Model } from 'mongoose';
import { ObjectId } from 'mongodb';
import { Box } from '../schemas/box.schema';
import { Clan } from '../../clan/clan.schema';
import { IServiceReturn } from '../../common/service/basicService/IService';
import ServiceError from '../../common/service/basicService/ServiceError';
import { SEReason } from '../../common/service/basicService/SEReason';
import BasicService from '../../common/service/basicService/BasicService';
import { BoxService } from '../box.service';
import { ClanService } from '../../clan/clan.service';
import { PackageRace, PackageRaceTeamResult } from './packageRace.schema';
import { PackageRaceStatus } from './enum/packageRaceStatus.enum';
import { PackageRaceEndReason } from './enum/packageRaceEndReason.enum';
import { SessionStage } from '../enum/SessionStage.enum';
import { PackageRaceDto } from './dto/packageRace.dto';
import { PackageRaceHelperService } from './packageRaceHelper.service';
import { BoxWithRace, isOnlyNotFound } from './packageRace.utils';
import PackageRaceNotifier from './packageRace.notifier';
import {
  SESSION_TASK_POINTS_AWARDED_EVENT,
  SessionTaskReward,
} from './sessionTask/sessionTaskReward.type';
import {
  PACKAGE_RACE_BATTLE_POINTS_AWARDED_EVENT,
  PackageRaceBattleReward,
} from './battle/packageRaceBattle.type';

@Injectable()
export class PackageRaceService {
  constructor(
    @InjectModel(Box.name) private readonly boxModel: Model<Box>,
    private readonly boxService: BoxService,
    private readonly clanService: ClanService,
    private readonly notifier: PackageRaceNotifier,
  ) {
    this.basicService = new BasicService(boxModel);
    this.helperService = new PackageRaceHelperService();
  }

  private readonly basicService: BasicService;
  private readonly helperService: PackageRaceHelperService;
  private readonly logger = new Logger(PackageRaceService.name);

  /**
   * Publishes the updated package race to both session teams after session
   * task points were awarded. Ends the race if a team has reached its target.
   *
   * @param reward the awarded session task reward
   */
  @OnEvent(SESSION_TASK_POINTS_AWARDED_EVENT)
  async publishSessionTaskScore(reward: SessionTaskReward): Promise<void> {
    try {
      const [race, errors] = await this.getPackageRace(reward.boxId);
      if (errors) {
        this.logger.warn(
          `Could not publish package race score of box ${reward.boxId}`,
        );
        return;
      }
      if (race.status !== PackageRaceStatus.ACTIVE) return;

      this.notifier.scoreUpdated(race, {
        type: reward.taskType,
        teamId: reward.teamId,
        completedByPlayerId: reward.completedByPlayerId,
        points: reward.points,
      });

      await this.endIfTargetReached(race);
    } catch (error) {
      this.logger.error(
        `Failed to publish package race score of box ${reward.boxId}`,
        error,
      );
    }
  }

  /**
   * Publishes the updated package race to both session teams after battle
   * points of a session battle were applied. Ends the race if a team has reached its target.
   *
   * @param reward the awarded battle reward
   */
  @OnEvent(PACKAGE_RACE_BATTLE_POINTS_AWARDED_EVENT)
  async publishBattleScore(reward: PackageRaceBattleReward): Promise<void> {
    try {
      const [race, errors] = await this.getPackageRace(reward.boxId);
      if (errors) {
        this.logger.warn(
          `Could not publish package race score of box ${reward.boxId}`,
        );
        return;
      }
      if (race.status !== PackageRaceStatus.ACTIVE) return;

      this.notifier.battleScoreUpdated(race, {
        matchId: reward.matchId,
        teams: reward.teams.map((team) => ({
          teamId: team.teamId,
          playerId: team.playerId,
          outcome: team.outcome,
          points: team.points,
        })),
      });

      await this.endIfTargetReached(race);
    } catch (error) {
      this.logger.error(
        `Failed to publish package race score of box ${reward.boxId}`,
        error,
      );
    }
  }

  /**
   * Publishes the started package race to both session teams and the box display.
   *
   * @param box_id _id of the box which session was started.
   */
  async publishRaceStarted(box_id: string): Promise<void> {
    try {
      const [race, errors] = await this.getPackageRace(box_id);
      if (errors || race.status !== PackageRaceStatus.ACTIVE) {
        this.logger.warn(
          `Could not publish package race start of box ${box_id}`,
        );
        return;
      }

      this.notifier.raceStarted(race);
    } catch (error) {
      this.logger.error(
        `Failed to publish package race start of box ${box_id}`,
        error,
      );
    }
  }

  /**
   * Publishes the PREPARING package race to the box display after the box session was reset.
   *
   * @param box_id _id of the box which session was reset.
   */
  async publishRaceReset(box_id: string): Promise<void> {
    try {
      const [race, errors] = await this.getPackageRace(box_id);
      if (errors) {
        this.logger.warn(
          `Could not publish package race reset of box ${box_id}`,
        );
        return;
      }

      this.notifier.raceReset(race);
    } catch (error) {
      this.logger.error(
        `Failed to publish package race reset of box ${box_id}`,
        error,
      );
    }
  }

  /**
   * Reads the package race of the specified box session.
   * While the package race has status ACTIVE, the team points are read live.
   * Once it has status ENDED, the frozen results are returned.
   *
   * @param box_id _id of the box the package race belongs to.
   * @returns a promise that resolves to an object (the package race) or an array of ServiceErrors.
   */
  async getPackageRace(
    box_id: string,
  ): Promise<IServiceReturn<PackageRaceDto>> {
    const [box, boxErrors] = await this.readBoxWithRace(box_id);
    if (boxErrors) return [null, boxErrors];

    if (this.helperService.isTimeLimitReached(box.packageRace)) {
      const [endedRace] = await this.completePackageRace(
        box_id,
        PackageRaceEndReason.TIME_LIMIT_REACHED,
      );
      if (endedRace) return [endedRace, null];

      // The race was ended concurrently by another trigger, read the result
      return this.readEndedOrLiveRace(box_id);
    }

    return this.readRaceStandings(box);
  }

  /**
   * Ends the active package race of the specified box on teacher's (group admin's) request.
   *
   * @param box_id _id of the box the package race belongs to.
   * @returns a promise that resolves to an object (the ended package race) or an array of ServiceErrors.
   */
  async endPackageRace(
    box_id: string,
  ): Promise<IServiceReturn<PackageRaceDto>> {
    return this.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );
  }

  /**
   * Ends the active package race of the box because the box session is being reset.
   * The teams are notified about the final result before the session data is removed.
   *
   * @param box_id _id of the box being reset.
   */
  async endPackageRaceOnReset(box_id: string): Promise<void> {
    try {
      await this.completePackageRace(box_id, PackageRaceEndReason.BOX_RESET);
    } catch (error) {
      this.logger.error(
        `Failed to end package race of box ${box_id} on reset`,
        error,
      );
    }
  }

  /**
   * Ends all ACTIVE package races which have exceeded their maximum duration.
   *
   * @param now current time
   * @returns number of package races ended by this call.
   */
  async endExpiredPackageRaces(now: Date = new Date()): Promise<number> {
    const expiredBoxes = await this.boxModel
      .find(
        {
          'packageRace.status': PackageRaceStatus.ACTIVE,
          'packageRace.endsAt': { $lte: now },
        },
        { _id: 1 },
      )
      .lean<{ _id: unknown }[]>()
      .exec();

    let endedCount = 0;
    for (const box of expiredBoxes) {
      try {
        const [endedRace] = await this.completePackageRace(
          String(box._id),
          PackageRaceEndReason.TIME_LIMIT_REACHED,
        );
        if (endedRace) endedCount++;
      } catch (error) {
        this.logger.error(
          `Failed to end expired package race of box ${box._id}`,
          error,
        );
      }
    }

    return endedCount;
  }

  /**
   * Ends the ACTIVE package race of the box, freezes the team standings and resolves the winner.
   *
   * @param box_id _id of the box the package race belongs to.
   * @param requestedReason why the caller wants to end the race.
   * @returns a promise that resolves to the ended package race or an array of ServiceErrors.
   */
  async completePackageRace(
    box_id: string,
    requestedReason: PackageRaceEndReason,
  ): Promise<IServiceReturn<PackageRaceDto>> {
    const [box, boxErrors] = await this.readBoxWithRace(box_id);
    if (boxErrors) return [null, boxErrors];

    const notActiveError = new ServiceError({
      reason: SEReason.NOT_ALLOWED,
      field: 'packageRace',
      value: box.packageRace.status,
      message:
        box.packageRace.status === PackageRaceStatus.ENDED
          ? 'The package race has already ended'
          : box.packageRace.status === PackageRaceStatus.PREPARING
            ? 'The package race has not started yet. It starts when the testing session is started.'
            : 'The package race is not active',
    });

    if (box.packageRace.status !== PackageRaceStatus.ACTIVE)
      return [null, [notActiveError]];

    const [teams, teamErrors] = await this.readLiveTeamResults(box);
    if (teamErrors) return [null, teamErrors];

    const now = new Date();
    const isTargetReached =
      this.helperService.getTeamsWithTargetReached(teams).length > 0;

    if (
      requestedReason === PackageRaceEndReason.TARGET_REACHED &&
      !isTargetReached
    )
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'packageRace',
            message: 'No team has reached its target',
          }),
        ],
      ];

    const isTimeLimitReached = this.helperService.isTimeLimitReached(
      box.packageRace,
      now,
    );

    let endReason = requestedReason;
    if (isTargetReached) endReason = PackageRaceEndReason.TARGET_REACHED;
    else if (isTimeLimitReached)
      endReason = PackageRaceEndReason.TIME_LIMIT_REACHED;

    // The race ended when the time limit expired, even if it was noticed later
    const endedAt =
      endReason === PackageRaceEndReason.TIME_LIMIT_REACHED
        ? new Date(box.packageRace.endsAt)
        : now;

    const outcome = this.helperService.resolveOutcome(teams, endReason);

    const endedRace: PackageRace = {
      status: PackageRaceStatus.ENDED,
      startedAt: box.packageRace.startedAt,
      endsAt: box.packageRace.endsAt,
      endedAt,
      endReason,
      winner_id: outcome.winner_id,
      isTie: outcome.isTie,
      teams,
    };

    // Only an active race may be ended
    const activeRaceFilter: QueryFilter<Box> = {
      _id: box._id,
      'packageRace.status': PackageRaceStatus.ACTIVE,
    };

    const [, updateErrors] = await this.basicService.updateOne(
      { $set: { packageRace: endedRace } },
      { filter: activeRaceFilter },
    );
    if (updateErrors) {
      if (isOnlyNotFound(updateErrors))
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_ALLOWED,
              field: 'packageRace',
              value: PackageRaceStatus.ENDED,
              message: 'The package race has already ended',
            }),
          ],
        ];
      return [null, updateErrors];
    }

    const endedRaceDto = this.helperService.toPackageRaceDto(
      box_id,
      endedRace,
      teams,
    );

    try {
      this.notifier.raceEnded(endedRaceDto);
    } catch (error) {
      this.logger.error(
        `Failed to publish the end of package race of box ${box_id}`,
        error,
      );
    }

    return [endedRaceDto, null];
  }

  /**
   * Ends the race if the ACTIVE package race has a team that reached its target.
   *
   * @param race the current package race
   */
  private async endIfTargetReached(race: PackageRaceDto): Promise<void> {
    if (race.status !== PackageRaceStatus.ACTIVE) return;

    const isTargetReached = race.teams.some(
      (team) => team.targetPoints > 0 && team.totalPoints >= team.targetPoints,
    );
    if (!isTargetReached) return;

    await this.completePackageRace(
      race.boxId,
      PackageRaceEndReason.TARGET_REACHED,
    );
  }

  /**
   * Reads the package race without ending it.
   *
   * @param box_id _id of the box the package race belongs to.
   * @returns the package race or ServiceErrors.
   */
  private async readEndedOrLiveRace(
    box_id: string,
  ): Promise<IServiceReturn<PackageRaceDto>> {
    const [box, boxErrors] = await this.readBoxWithRace(box_id);
    if (boxErrors) return [null, boxErrors];
    return this.readRaceStandings(box);
  }

  /**
   * Transforms the box's package race to a dto.
   * Frozen results are used for an ENDED race and live results otherwise.
   *
   * @param box Box with valid package race.
   * @returns the package race or ServiceErrors.
   */
  private async readRaceStandings(
    box: BoxWithRace,
  ): Promise<IServiceReturn<PackageRaceDto>> {
    const box_id = box._id.toString();

    if (box.packageRace.status === PackageRaceStatus.ENDED)
      return [
        this.helperService.toPackageRaceDto(
          box_id,
          box.packageRace,
          box.packageRace.teams,
        ),
        null,
      ];

    const [teams, teamErrors] = await this.readLiveTeamResults(box);
    if (teamErrors) return [null, teamErrors];

    return [
      this.helperService.toPackageRaceDto(box_id, box.packageRace, teams),
      null,
    ];
  }

  /**
   * Reads the box and its package race.
   *
   * @param box_id _id of the box the package race belongs to.
   * @returns a promise that resolves to an object (Box with valid package race) or an array of ServiceErrors.
   */
  private async readBoxWithRace(
    box_id: string,
  ): Promise<IServiceReturn<BoxWithRace>> {
    if (!box_id)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'box_id',
            value: box_id,
            message: 'box_id is required',
          }),
        ],
      ];

    const boxNotFoundError = new ServiceError({
      reason: SEReason.NOT_FOUND,
      field: 'box_id',
      value: box_id,
      message: 'Box with this _id is not found',
    });

    if (!ObjectId.isValid(box_id)) return [null, [boxNotFoundError]];

    const [boxDoc, readErrors] = await this.boxService.readOneById(box_id, {
      select: ['packageRace', 'sessionStage'],
    });
    if (readErrors) {
      if (isOnlyNotFound(readErrors)) return [null, [boxNotFoundError]];
      return [null, readErrors];
    }

    const box = boxDoc.toObject<Box>();

    if (box.packageRace) return [box as BoxWithRace, null];

    // The race is created when the session starts, until then it is preparing
    if (box.sessionStage === SessionStage.PREPARING)
      return [
        { _id: box._id, packageRace: this.helperService.getPreparingRace() },
        null,
      ];

    return [
      null,
      [
        new ServiceError({
          reason: SEReason.NOT_FOUND,
          field: 'packageRace',
          value: box_id,
          message:
            'The box has no package race. The package race starts when the testing session is started.',
        }),
      ],
    ];
  }

  /**
   * Reads the current standings of the package race teams of the box.
   *
   * @param box Box with valid package race.
   * @returns a Promise that resolves to an object (Package race team results) or an array of ServiceErrors.
   */
  private async readLiveTeamResults(
    box: BoxWithRace,
  ): Promise<IServiceReturn<PackageRaceTeamResult[]>> {
    const teams = box.packageRace.teams ?? [];
    if (teams.length === 0) return [[], null];

    const [clans, clanErrors] = await this.clanService.readAll({
      filter: {
        _id: { $in: teams.map((team) => team.team_id.toString()) },
        box_id: box._id.toString(),
      } as QueryFilter<Clan>,
      select: ['_id', 'name', 'points', 'battlePoints'],
    });
    if (clanErrors) {
      if (isOnlyNotFound(clanErrors)) return [[], null];
      return [null, clanErrors];
    }

    const clansById = new Map(clans.map((clan) => [clan._id.toString(), clan]));

    const results: PackageRaceTeamResult[] = [];
    for (const team of teams) {
      const clan = clansById.get(team.team_id.toString());
      if (!clan) continue;

      results.push({
        team_id: new ObjectId(team.team_id.toString()),
        name: clan.name,
        memberCount: team.memberCount,
        targetPoints: team.targetPoints,
        taskPoints: clan.points ?? 0,
        battlePoints: clan.battlePoints ?? 0,
      });
    }

    return [results, null];
  }
}
