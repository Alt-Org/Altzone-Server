import mongoose from 'mongoose';
import { ObjectId } from 'mongodb';
import BoxModule from '../../modules/box.module';
import { sessionCleanupFakes } from '../../modules/boxCommon';
import PlayerModule from '../../../player/modules/player.module';
import PlayerBuilderFactory from '../../../player/data/playerBuilderFactory';
import { createStartedBox, uniqueName } from '../packageRace/startedBox';
import { ModelName } from '../../../../common/enum/modelName.enum';
import {
  MatchmakingMatchHistory,
  MatchmakingMatchHistorySchema,
  MatchmakingOpponentType,
  MatchmakingRewardStatus,
} from '../../../../matchmaking/schema/matchmakingMatchHistory.schema';
import {
  GameAnalyticsLogFile,
  GameAnalyticsLogFileSchema,
} from '../../../../gameAnalytics/gameAnalyticsLogFile.schema';
import { MatchType } from '../../../../matchmaking/enum/matchType.enum';
import { TeamSide } from '../../../../matchmaking/enum/teamSide.enum';

export const historyModel =
  (mongoose.models[
    ModelName.MATCHMAKING_MATCH_HISTORY
  ] as mongoose.Model<MatchmakingMatchHistory>) ??
  mongoose.model<MatchmakingMatchHistory>(
    ModelName.MATCHMAKING_MATCH_HISTORY,
    MatchmakingMatchHistorySchema,
  );

export const logFileModel =
  (mongoose.models[
    ModelName.GAME_ANALYTICS_LOG_FILE
  ] as mongoose.Model<GameAnalyticsLogFile>) ??
  mongoose.model<GameAnalyticsLogFile>(
    ModelName.GAME_ANALYTICS_LOG_FILE,
    GameAnalyticsLogFileSchema,
  );

export type BoxSession = {
  box_id: string;
  adminPlayer_id: string;
  testerIds: string[];
};

/**
 * Creates a started box session with its admin player and two testers.
 *
 * @returns _ids of the box, its admin player and testers
 */
export async function createBoxSession(): Promise<BoxSession> {
  const boxModel = BoxModule.getBoxModel();

  const { box_id } = await createStartedBox();
  await boxModel.updateOne({ _id: box_id }, { box_id });
  const box = await boxModel.findById(box_id).lean();
  const adminPlayer_id = box.adminPlayer_id.toString();

  await createBoxPlayer(box_id, adminPlayer_id);
  const testerIds = [
    await createBoxPlayer(box_id),
    await createBoxPlayer(box_id),
  ];

  return { box_id, adminPlayer_id, testerIds };
}

/**
 * Creates a player of the box.
 *
 * @param box_id _id of the box the player belongs to
 * @param _id optional _id of the player
 * @returns _id of the created player
 */
export async function createBoxPlayer(box_id: string, _id?: string) {
  const name = uniqueName('player');
  const player = await PlayerModule.getPlayerModel().create({
    ...PlayerBuilderFactory.getBuilder('Player')
      .setName(name)
      .setUniqueIdentifier(name)
      .setProfileId(new ObjectId())
      .build(),
    ...(_id ? { _id: new ObjectId(_id) } : {}),
    box_id,
  } as any);

  return player!._id.toString();
}

/**
 * Creates a finished match history document.
 *
 * @param box_id box_id of the history, null for a production match
 */
export async function createMatchHistory(box_id: string | null) {
  return historyModel.create({
    matchId: uniqueName('match'),
    matchType: MatchType.RANDOM,
    gameType: 1,
    teamSize: 1,
    opponentType: MatchmakingOpponentType.HUMAN,
    teams: [
      {
        side: TeamSide.A,
        participants: [
          { isBot: false, playerId: 'player-a', displayName: 'A' },
        ],
      },
      {
        side: TeamSide.B,
        participants: [
          { isBot: false, playerId: 'player-b', displayName: 'B' },
        ],
      },
    ],
    startedAt: new Date(),
    finishedAt: new Date(),
    result: { winningSide: TeamSide.A },
    rewardStatus: MatchmakingRewardStatus.NOT_ELIGIBLE,
    box_id,
  });
}

/**
 * Sets the fakes of the other storages' services to succeed and clears their calls.
 */
export function resetSessionCleanupFakes() {
  const { matchmakingService, onlinePlayersService, logFileService } =
    sessionCleanupFakes;

  matchmakingService.removePlayersState
    .mockReset()
    .mockImplementation(async () => undefined);
  matchmakingService.deleteMatchHistoryOfPlayers
    .mockReset()
    .mockImplementation(async () => [true, null]);
  onlinePlayersService.removePlayersOnline
    .mockReset()
    .mockImplementation(async () => undefined);
  logFileService.deleteBoxFiles
    .mockReset()
    .mockImplementation(async () => [true, null]);
}
