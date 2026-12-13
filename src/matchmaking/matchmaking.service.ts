import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types, UpdateQuery } from 'mongoose';
import { ClanService } from '../clan/clan.service';
import { RedisService } from '../common/service/redis/redis.service';
import { CacheKeys } from '../common/service/redis/cacheKeys.enum';
import { MqttNotificationType } from '../common/service/notificator/enum/MqttNotificationType.enum';
import ServiceError from '../common/service/basicService/ServiceError';
import { SEReason } from '../common/service/basicService/SEReason';
import { IServiceReturn } from '../common/service/basicService/IService';
import { convertMongooseToServiceErrors } from '../common/service/basicService/BasicService';
import { PlayerService } from '../player/player.service';
import isTestingSession from '../box/util/isTestingSession';
import { AvatarDto } from '../player/dto/avatar.dto';
import {
  CreateMatchmakingInviteDto,
  MatchmakingAutoInviteType,
} from './dto/createMatchmakingInvite.dto';
import { FinishMatchDto } from './dto/finishMatch.dto';
import { JoinMatchmakingInviteDto } from './dto/joinMatchmakingInvite.dto';
import { MatchmakingInviteDto } from './dto/matchmakingInvite.dto';
import { MatchmakingRoomDto } from './dto/matchmakingRoom.dto';
import { MatchmakingRoomInviteDto } from './dto/matchmakingRoomInvite.dto';
import {
  MatchmakingMatchBotParticipantDto,
  MatchmakingMatchDto,
  MatchmakingPlayerParticipantDto,
  MatchmakingTeamDto,
} from './dto/matchmakingMatch.dto';
import {
  MatchmakingMqttMatchDto,
  MatchmakingMqttTeamDto,
} from './dto/matchmakingMqttMatch.dto';
import { MatchmakingMqttPlayerDto } from './dto/matchmakingMqttPlayer.dto';
import { InviteStatus } from './enum/inviteStatus.enum';
import { MatchStatus } from './enum/matchStatus.enum';
import { MatchType } from './enum/matchType.enum';
import { TeamSide } from './enum/teamSide.enum';
import { MatchmakingNotifier } from './matchmaking.notifier';
import { MatchmakingQueue } from './matchmaking.queue';
import { ActiveMatch } from './type/activeMatch.type';
import { MatchmakingInvite } from './type/matchmakingInvite.type';
import {
  MatchmakingBotParticipant,
  MatchmakingClanSnapshot,
  MatchmakingParticipant,
  MatchmakingPlayerParticipant,
} from './type/matchmakingParticipant.type';
import { MatchmakingTeam } from './type/matchmakingTeam.type';
import { Clan } from '../clan/clan.schema';
import { TASK_CONSTS } from '../dailyTasks/consts/taskConstants';
import EventEmitterService from '../common/service/EventEmitterService/EventEmitter.service';
import { ServerTaskName } from '../dailyTasks/enum/serverTaskName.enum';
import { PlayerLeaderboardWinService } from '../leaderboard/playerLeaderboardWin.service';
import { ClanLeaderboardWinService } from '../leaderboard/clanLeaderboardWin.service';
import {
  getMatchRewardEligibility,
  MatchRewardEligibility,
} from '../leaderboard/util/getAcceptedLeaderboardWin';
import { ModelName } from '../common/enum/modelName.enum';
import { MatchmakingRewardClaimDocument } from './schema/matchmakingRewardClaim.schema';
import {
  MatchmakingMatchHistory,
  MatchmakingMatchHistoryDocument,
  MatchmakingOpponentType,
  MatchmakingParticipantOutcome,
  MatchmakingRewardStatus,
} from './schema/matchmakingMatchHistory.schema';
import { PackageRaceBattleRewarder } from '../box/packageRace/battle/packageRaceBattleRewarder.service';
import {
  PACKAGE_RACE_BATTLE_POINTS_AWARDED_EVENT,
  PackageRaceBattleReward,
} from '../box/packageRace/battle/packageRaceBattle.type';

type PersistedMatchRewards = {
  /** Production rewards (leaderboards, statistics, battlePoints) were applied */
  rewardsApplied: boolean;
  /** Box session package race battle points, null if the match is not a package race battle */
  packageRaceBattleReward: PackageRaceBattleReward | null;
};

class MatchRewardUpdateError extends Error {
  constructor(readonly serviceErrors: ServiceError[]) {
    super('Failed to apply matchmaking rewards');
  }
}

/**
 * Orchestrates matchmaking state transitions.
 *
 * Redis owns the short-lived invite, queue, and active match state while
 * Mongo-backed services provide durable player and clan data. This service keeps
 * those concerns together so controllers, workers, and notifiers stay thin.
 */
@Injectable()
export class MatchmakingService {
  // Redis lifetimes and scoring constants used across the matchmaking flow.
  private readonly INVITE_TTL_S = 5 * 60;
  private readonly CANCELLED_INVITE_TTL_S = 60;
  private readonly FINISHED_MATCH_TTL_S = 10 * 60;
  private readonly CLAN_OPPONENT_TIMEOUT_S = 30;
  private readonly RANDOM_OPPONENT_TIMEOUT_S = 20;
  private readonly INVITE_KEY_PREFIX = 'matchmaking:invite';
  private readonly PLAYER_INVITE_KEY_PREFIX = 'matchmaking:player-invite';
  private readonly QUEUE_KEY_PREFIX = 'matchmaking:queue';
  private readonly MATCH_KEY_PREFIX = 'matchmaking:match';
  private readonly PLAYER_MATCH_KEY_PREFIX = 'matchmaking:match-player';
  private readonly INVITE_JOIN_LOCK_KEY_PREFIX = 'matchmaking:invite-join-lock';
  private readonly INVITE_JOIN_LOCK_TTL_S = 5;
  private readonly MATCH_LEADERBOARD_LOCK_KEY_PREFIX =
    'matchmaking:leaderboard-lock';

  constructor(
    private readonly redisService: RedisService,
    private readonly playerService: PlayerService,
    private readonly clanService: ClanService,
    private readonly notifier: MatchmakingNotifier,
    private readonly emitterService: EventEmitterService,
    @Inject(forwardRef(() => MatchmakingQueue))
    private readonly queue: MatchmakingQueue,
    private readonly playerLeaderboardWinService: PlayerLeaderboardWinService,
    private readonly clanLeaderboardWinService: ClanLeaderboardWinService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(ModelName.MATCHMAKING_REWARD_CLAIM)
    private readonly rewardClaimModel: Model<MatchmakingRewardClaimDocument>,
    @InjectModel(ModelName.MATCHMAKING_MATCH_HISTORY)
    private readonly matchHistoryModel: Model<MatchmakingMatchHistoryDocument>,
    private readonly packageRaceBattleRewarder: PackageRaceBattleRewarder,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Creates an invite from the authenticated player. Ready invites wait for the
   * room owner to explicitly start matchmaking.
   */
  async createInvite(
    playerId: string,
    body: CreateMatchmakingInviteDto,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [player, playerErrors] =
      await this.playerService.getPlayerById(playerId);
    if (playerErrors) return [null, playerErrors as ServiceError[]];

    const activeInviteErrors =
      await this.validatePlayerHasNoActiveInvite(playerId);
    if (activeInviteErrors) return [null, activeInviteErrors];

    const configErrors = await this.validateCreateInviteBody(playerId, body);
    if (configErrors) return [null, configErrors];

    const autoInviteErrors = await this.validateAutomaticInviteBody(
      playerId,
      player,
      body,
    );
    if (autoInviteErrors) return [null, autoInviteErrors];

    const now = new Date().toISOString();
    const invite: MatchmakingInvite = this.recalculateInvite({
      id: new Types.ObjectId().toString(),
      matchType: body.matchType,
      gameType: this.resolveGameType(body),
      status: InviteStatus.OPEN,
      ownerPlayerId: playerId,
      clanId:
        body.matchType === MatchType.CLAN
          ? player.clan_id?.toString()
          : undefined,
      roomId: body.roomId,
      players: [playerId],
      bots: [],
      teamSize: this.resolveTeamSize(body),
      allowBots: this.resolveAllowBots(body),
      stateVersion: 0,
      createdAt: now,
      updatedAt: now,
    });

    await this.saveInvite(invite);
    await this.setPlayerInvite(playerId, invite.id);
    await this.notifyInvitePlayers(invite);
    await this.sendAutomaticInvite(invite, playerId, player, body);

    return [this.toInviteDto(invite), null];
  }

  /**
   * Returns invites the player is allowed to see.
   *
   * The filter keeps cancelled and already matched invites hidden, while exposing
   * own invites, joined invites, custom rooms, and same-clan CLAN invites.
   */
  async getInvites(
    playerId: string,
  ): Promise<IServiceReturn<MatchmakingInviteDto[]>> {
    const [player, playerErrors] =
      await this.playerService.getPlayerById(playerId);
    if (playerErrors) return [null, playerErrors as ServiceError[]];

    const invites = await this.getAllInvites();
    const clanId = player.clan_id?.toString();
    const visibleInvites = invites.filter((invite) => {
      if (invite.status === InviteStatus.CANCELLED) return false;
      if (invite.status === InviteStatus.MATCHED) return false;
      if (invite.players.includes(playerId)) return true;
      if (invite.ownerPlayerId === playerId) return true;
      if (invite.matchType === MatchType.CUSTOM) return true;
      if (
        invite.matchType === MatchType.RANDOM &&
        this.isInviteJoinable(invite)
      ) {
        return true;
      }
      if (invite.matchType === MatchType.CLAN && invite.clanId === clanId) {
        return true;
      }

      return false;
    });

    return [visibleInvites.map((invite) => this.toInviteDto(invite)), null];
  }

  /**
   * Reads a single invite from Redis and maps it to the public DTO.
   */
  async getInvite(
    inviteId: string,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, inviteErrors] = await this.readInvite(inviteId);
    if (inviteErrors) return [null, inviteErrors];

    return [this.toInviteDto(invite), null];
  }

  /**
   * Joins a player into an invite, applying mode-specific validation before the
   * invite is recalculated and potentially moved into matchmaking.
   */
  async joinInvite(
    inviteId: string,
    playerId: string,
    body: JoinMatchmakingInviteDto,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const lockKey = this.inviteJoinLockKey(inviteId);
    const lockValue = new Types.ObjectId().toString();
    const lockAcquired = await this.redisService.setNx(
      lockKey,
      lockValue,
      this.INVITE_JOIN_LOCK_TTL_S,
    );

    if (!lockAcquired) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'inviteId',
            value: inviteId,
            message: 'Room join is already being processed. Please retry.',
          }),
        ],
      ];
    }

    try {
      return await this.joinInviteWhileLocked(inviteId, playerId, body);
    } finally {
      await this.redisService.deleteIfValue(lockKey, lockValue);
    }
  }

  private async joinInviteWhileLocked(
    inviteId: string,
    playerId: string,
    body: JoinMatchmakingInviteDto,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, inviteErrors] = await this.readInvite(inviteId);
    if (inviteErrors) return [null, inviteErrors];

    if (invite.players.includes(playerId)) {
      return [this.toInviteDto(invite), null];
    }

    const [player, playerErrors] =
      await this.playerService.getPlayerById(playerId);
    if (playerErrors) return [null, playerErrors as ServiceError[]];

    const activeInviteErrors =
      await this.validatePlayerHasNoActiveInvite(playerId);
    if (activeInviteErrors) return [null, activeInviteErrors];

    const joinErrors = this.validateJoinInvite(invite, playerId, body);
    if (joinErrors) return [null, joinErrors];

    if (
      invite.matchType === MatchType.CLAN &&
      invite.clanId !== player.clan_id?.toString()
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'clan_id',
            value: player.clan_id,
            message: 'Player must belong to the same clan as the invite.',
          }),
        ],
      ];
    }

    const updatedInvite = this.recalculateInvite({
      ...this.makeRoomForPlayer(invite),
      players: [...invite.players, playerId],
      ...(invite.matchType === MatchType.CUSTOM ? { readyPlayerIds: [] } : {}),
      updatedAt: new Date().toISOString(),
    });

    if (invite.matchType === MatchType.CUSTOM) {
      if (!(await this.updateCustomInvite(invite, updatedInvite))) {
        return [null, this.customInviteChangedError(invite.id)];
      }
    } else {
      await this.saveInvite(updatedInvite);
    }
    await this.setPlayerInvite(playerId, updatedInvite.id);
    await this.notifyInvitePlayers(updatedInvite);

    return [this.toInviteDto(updatedInvite), null];
  }

  /**
   * Removes the authenticated player from their active matchmaking room and
   * updates the room for the remaining players.
   */
  async leaveRoom(playerId: string): Promise<IServiceReturn<void>> {
    const [invite, inviteErrors] =
      await this.getActiveInviteForPlayer(playerId);
    if (inviteErrors) return [null, inviteErrors];

    if (!invite.players.includes(playerId)) {
      await this.redisService.delete(this.playerInviteKey(playerId));

      return [null, this.playerHasNoActiveInviteError(playerId)];
    }

    if (invite.status === InviteStatus.MATCHED) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: invite.status,
            message: 'A matched room can no longer be left.',
          }),
        ],
      ];
    }

    const remainingPlayerIds = invite.players.filter(
      (invitePlayerId) => invitePlayerId !== playerId,
    );
    if (remainingPlayerIds.length === 0) {
      if (invite.matchType === MatchType.CUSTOM) {
        const removed = await this.redisService.deleteIfValue(
          this.inviteKey(invite.id),
          JSON.stringify(invite),
        );
        if (!removed) return [null, this.customInviteChangedError(invite.id)];
        await this.redisService.deleteIfValue(
          this.playerInviteKey(playerId),
          invite.id,
        );
        return [null, null];
      }
      if (
        invite.status === InviteStatus.SEARCHING ||
        invite.status === InviteStatus.BOT_OFFERED
      ) {
        return this.cancelInvite(invite.id, playerId);
      }

      if (invite.status === InviteStatus.QUEUED) {
        await this.removeInviteFromQueue(invite);
      }

      await this.cancelOpponentTimeout(invite);

      await Promise.all([
        this.redisService.delete(this.playerInviteKey(playerId)),
        this.redisService.delete(this.inviteKey(invite.id)),
      ]);

      return [null, null];
    }

    if (
      invite.status === InviteStatus.QUEUED ||
      invite.status === InviteStatus.SEARCHING
    ) {
      await this.removeInviteFromQueue(invite);
      await this.cancelOpponentTimeout(invite);
    }

    const updatedAt = new Date().toISOString();
    const updatedInvite = this.recalculateInvite({
      ...invite,
      ownerPlayerId:
        invite.ownerPlayerId === playerId
          ? remainingPlayerIds[0]
          : invite.ownerPlayerId,
      players: remainingPlayerIds,
      ...(invite.matchType === MatchType.CUSTOM ? { readyPlayerIds: [] } : {}),
      updatedAt,
    });

    if (invite.matchType === MatchType.CUSTOM) {
      if (!(await this.updateCustomInvite(invite, updatedInvite))) {
        return [null, this.customInviteChangedError(invite.id)];
      }
    } else {
      await this.saveInvite(updatedInvite);
    }
    await this.redisService.delete(this.playerInviteKey(playerId));
    await this.notifyInvitePlayers(updatedInvite);

    return [null, null];
  }

  async changeRoomPosition(
    playerId: string,
    position: number,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, errors] = await this.getActiveInviteForPlayer(playerId);
    if (errors) return [null, errors];

    if (
      !invite.players.includes(playerId) ||
      invite.matchType !== MatchType.CUSTOM ||
      (invite.status !== InviteStatus.OPEN &&
        invite.status !== InviteStatus.READY)
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'inviteId',
            value: invite.id,
            message:
              'Only members of an editable CUSTOM room can change position.',
          }),
        ],
      ];
    }

    if (
      !Number.isInteger(position) ||
      position < 0 ||
      position >= this.getInviteCapacity(invite)
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.VALIDATION,
            field: 'position',
            value: position,
            message: 'Position is outside the room slot range.',
          }),
        ],
      ];
    }

    const room = this.withCustomPositions(invite);
    if (room.playerPositions[playerId] === position) {
      return [this.toInviteDto(room), null];
    }
    if (
      Object.values(room.playerPositions).includes(position) ||
      room.bots.some((bot) => bot.position === position)
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'position',
            value: position,
            message: 'Position is already occupied.',
          }),
        ],
      ];
    }

    const updatedRoom = {
      ...room,
      playerPositions: { ...room.playerPositions, [playerId]: position },
      readyPlayerIds: room.readyPlayerIds.filter((id) => id !== playerId),
      updatedAt: new Date().toISOString(),
    };
    if (!(await this.updateCustomInvite(invite, updatedRoom))) {
      return [null, this.customInviteChangedError(invite.id)];
    }
    await this.notifyInvitePlayers(updatedRoom);
    return [this.toInviteDto(updatedRoom), null];
  }

  async toggleRoomBot(
    playerId: string,
    position: number,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, errors] = await this.getActiveInviteForPlayer(playerId);
    if (errors) return [null, errors];

    if (
      !invite.players.includes(playerId) ||
      invite.ownerPlayerId !== playerId
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_AUTHORIZED,
            field: 'playerId',
            value: playerId,
            message: 'Only the room owner can manage bots.',
          }),
        ],
      ];
    }
    if (
      invite.matchType !== MatchType.CUSTOM ||
      !invite.allowBots ||
      (invite.status !== InviteStatus.OPEN &&
        invite.status !== InviteStatus.READY)
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'inviteId',
            value: invite.id,
            message:
              'Bots can only be managed in an editable CUSTOM room that allows bots.',
          }),
        ],
      ];
    }
    if (
      !Number.isInteger(position) ||
      position < 0 ||
      position >= this.getInviteCapacity(invite)
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.VALIDATION,
            field: 'position',
            value: position,
            message: 'Position is outside the room slot range.',
          }),
        ],
      ];
    }

    const room = this.withCustomPositions(invite);
    if (Object.values(room.playerPositions).includes(position)) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'position',
            value: position,
            message: 'A player already occupies this position.',
          }),
        ],
      ];
    }

    const botAtPosition = room.bots.find((bot) => bot.position === position);
    const bots: MatchmakingBotParticipant[] = botAtPosition
      ? room.bots.filter((bot) => bot !== botAtPosition)
      : [
          ...room.bots,
          {
            botId: `${room.id}:bot:${new Types.ObjectId().toString()}`,
            displayName: `Bot ${position + 1}`,
            isBot: true,
            position,
          },
        ];
    const updatedRoom = this.recalculateInvite({
      ...room,
      bots,
      readyPlayerIds: [],
      updatedAt: new Date().toISOString(),
    });
    if (!(await this.updateCustomInvite(invite, updatedRoom))) {
      return [null, this.customInviteChangedError(invite.id)];
    }
    await this.notifyInvitePlayers(updatedRoom);
    return [this.toInviteDto(updatedRoom), null];
  }

  async toggleRoomReady(
    playerId: string,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [activeRoom, errors] = await this.getActiveInviteForPlayer(playerId);
    if (errors) return [null, errors];

    let invite = activeRoom;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) {
        const [latest, readErrors] = await this.readInvite(activeRoom.id);
        if (readErrors) return [null, readErrors];
        invite = latest;
      }
      if (
        invite.matchType !== MatchType.CUSTOM ||
        !invite.players.includes(playerId) ||
        (invite.status !== InviteStatus.OPEN &&
          invite.status !== InviteStatus.READY)
      ) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_ALLOWED,
              field: 'inviteId',
              value: invite.id,
              message:
                'Only members of an editable CUSTOM room can change readiness.',
            }),
          ],
        ];
      }

      const room = this.withCustomPositions(invite);
      const readyPlayers = new Set(room.readyPlayerIds);
      if (!readyPlayers.delete(playerId)) readyPlayers.add(playerId);
      const updatedRoom = {
        ...room,
        readyPlayerIds: [...readyPlayers],
        updatedAt: new Date().toISOString(),
      };
      if (
        this.isInviteFull(updatedRoom) &&
        updatedRoom.players.every((id) => readyPlayers.has(id))
      ) {
        const matched = await this.commitCustomMatch(
          invite,
          updatedRoom,
          room.ownerPlayerId,
        );
        if (matched) return [this.toInviteDto(matched), null];
      } else if (await this.updateCustomInvite(invite, updatedRoom)) {
        await this.notifyInvitePlayers(updatedRoom);
        return [this.toInviteDto(updatedRoom), null];
      }
    }
    return [null, this.customInviteChangedError(activeRoom.id)];
  }

  /**
   * Starts matchmaking for a ready room. Only the room owner may move a room
   * from READY into matchmaking.
   */
  async startRoom(
    roomId: string,
    playerId: string,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, inviteErrors] = await this.readInvite(roomId);
    if (inviteErrors) return [null, inviteErrors];

    if (invite.ownerPlayerId !== playerId) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_AUTHORIZED,
            field: 'playerId',
            value: playerId,
            message: 'Only the room owner can start matchmaking.',
          }),
        ],
      ];
    }

    if (invite.status !== InviteStatus.READY) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: invite.status,
            message: 'Room is not ready to start matchmaking.',
          }),
        ],
      ];
    }

    if (invite.matchType === MatchType.CUSTOM) {
      const matchedInvite = await this.commitCustomMatch(invite, invite);
      if (!matchedInvite)
        return [null, this.customInviteChangedError(invite.id)];
      return [this.toInviteDto(matchedInvite), null];
    }

    const processedInvite = await this.processReadyInvite(invite);

    return [this.toInviteDto(processedInvite), null];
  }

  private async commitCustomMatch(
    previous: MatchmakingInvite,
    room: MatchmakingInvite,
    photonHostId?: string,
  ) {
    const match = await this.createCustomMatch(room);
    const matchedRoom = {
      ...room,
      status: InviteStatus.MATCHED,
      matchId: match.id,
      updatedAt: match.startedAt,
    };
    if (!(await this.updateCustomInvite(previous, matchedRoom, match)))
      return null;
    await Promise.all(
      room.players.map((id) =>
        this.redisService.deleteIfValue(this.playerInviteKey(id), room.id),
      ),
    );
    await Promise.all([
      this.notifyInvitePlayers(matchedRoom),
      this.notifyMatchPlayers(match, photonHostId),
    ]);
    return matchedRoom;
  }

  /**
   * Validates that the sender can invite one specific player to their active
   * matchmaking room.
   */
  async sendPlayerInvite(
    targetPlayerId: string,
    senderPlayerId: string,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, inviteErrors] =
      await this.getOwnedActiveInvite(senderPlayerId);
    if (inviteErrors) return [null, inviteErrors];

    const [targetPlayer, targetPlayerErrors] =
      await this.playerService.getPlayerById(targetPlayerId);
    if (targetPlayerErrors) {
      return [null, targetPlayerErrors as ServiceError[]];
    }

    if (!targetPlayer) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'playerId',
            value: targetPlayerId,
            message: 'Invited player not found.',
          }),
        ],
      ];
    }

    const targetErrors = this.validateInviteTarget(invite, targetPlayerId);
    if (targetErrors) return [null, targetErrors];

    await this.notifier.inviteReceived(
      targetPlayerId,
      MqttNotificationType.INVITE_RECEIVED,
      await this.toRoomInviteDto(invite, senderPlayerId),
    );

    return [this.toInviteDto(invite), null];
  }

  /**
   * Validates that the sender can invite their clan members to their active
   * matchmaking room.
   */
  async sendClanInvite(
    senderPlayerId: string,
  ): Promise<IServiceReturn<MatchmakingInviteDto>> {
    const [invite, inviteErrors] =
      await this.getOwnedActiveInvite(senderPlayerId);
    if (inviteErrors) return [null, inviteErrors];

    const [senderPlayer, senderPlayerErrors] =
      await this.playerService.getPlayerById(senderPlayerId);
    if (senderPlayerErrors) {
      return [null, senderPlayerErrors as ServiceError[]];
    }

    const clanId = senderPlayer.clan_id?.toString();
    if (!clanId) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'clan_id',
            value: senderPlayer.clan_id,
            message: 'Clan invite requires the sender to belong to a clan.',
          }),
        ],
      ];
    }

    const [targetPlayerIds, targetPlayerErrors] =
      await this.getClanInviteTargetPlayerIds(
        clanId,
        senderPlayerId,
        invite.players,
      );
    if (targetPlayerErrors) return [null, targetPlayerErrors];
    const targetIds = targetPlayerIds ?? [];

    if (targetIds.length === 0) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'clan_id',
            value: clanId,
            message: 'No clan members available to invite.',
          }),
        ],
      ];
    }

    const roomInvite = await this.toRoomInviteDto(invite, senderPlayerId);
    await Promise.all(
      targetIds.map((targetPlayerId) =>
        this.notifier.inviteReceived(
          targetPlayerId,
          MqttNotificationType.CLAN_INVITE_RECEIVED,
          roomInvite,
        ),
      ),
    );

    return [this.toInviteDto(invite), null];
  }

  /**
   * Cancels an invite owned by the caller and removes its player/index records.
   */
  async cancelInvite(
    inviteId: string,
    playerId: string,
  ): Promise<IServiceReturn<void>> {
    const [invite, inviteErrors] = await this.readInvite(inviteId);
    if (inviteErrors) return [null, inviteErrors];

    if (invite.status === InviteStatus.MATCHED) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: invite.status,
            message: 'A matched invite can no longer be cancelled.',
          }),
        ],
      ];
    }

    if (invite.ownerPlayerId !== playerId) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_AUTHORIZED,
            field: 'playerId',
            value: playerId,
            message: 'Only the invite owner can cancel the invite.',
          }),
        ],
      ];
    }

    if (invite.status === InviteStatus.CANCELLED) return [null, null];

    const cancelledInvite: MatchmakingInvite = {
      ...invite,
      status: InviteStatus.CANCELLED,
      stateVersion: invite.stateVersion + 1,
      updatedAt: new Date().toISOString(),
    };

    const cancelled = await this.redisService.compareAndSetMany([
      {
        key: this.inviteKey(invite.id),
        expectedValue: JSON.stringify(invite),
        value: JSON.stringify(cancelledInvite),
        ttlS: this.CANCELLED_INVITE_TTL_S,
      },
    ]);
    if (!cancelled) {
      const [latestInvite, latestErrors] = await this.readInvite(inviteId);
      if (latestErrors) return [null, latestErrors];
      if (latestInvite.status === InviteStatus.CANCELLED) return [null, null];

      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: latestInvite.status,
            message: 'The invite state changed before it could be cancelled.',
          }),
        ],
      ];
    }

    await this.removeInviteFromQueue(invite);
    await this.cancelOpponentTimeout(invite);
    await Promise.all(
      invite.players.map((invitePlayerId) =>
        this.redisService.delete(this.playerInviteKey(invitePlayerId)),
      ),
    );
    await this.notifyInvitePlayers(cancelledInvite);
    if (invite.status === InviteStatus.BOT_OFFERED) {
      await this.notifier.botOpponentDeclined(
        invite.ownerPlayerId,
        this.toBotOfferDto(cancelledInvite),
      );
    }

    return [null, null];
  }

  /**
   * Accepts an active match result from an authenticated participant, finishes
   * the match once, updates the correct leaderboards, and keeps the completed
   * match briefly available in Redis for clients that refresh.
   *
   * This is the current authoritative server state transition: the service
   * validates membership and active state and assigns the completion time.
   * The winning side is participant-reported until an independently verified
   * result protocol is introduced.
   */
  async finishMatch(
    matchId: string,
    playerId: string,
    body: FinishMatchDto,
  ): Promise<IServiceReturn<MatchmakingMatchDto>> {
    const [match, matchErrors] = await this.readMatchForFinish(matchId);
    if (matchErrors) return [null, matchErrors];

    if (!this.matchHasPlayer(match, playerId)) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_AUTHORIZED,
            field: 'playerId',
            value: playerId,
            message: 'Only match participants can finish the match.',
          }),
        ],
      ];
    }

    if (match.status === MatchStatus.FINISHED) {
      return [this.toMatchDto(match), null];
    }

    const lockAcquired = await this.redisService.setNx(
      this.matchLeaderboardLockKey(matchId),
      '1',
      this.FINISHED_MATCH_TTL_S,
    );

    if (!lockAcquired) {
      const [latestMatch] = await this.readMatch(matchId);
      if (latestMatch?.status === MatchStatus.FINISHED) {
        return [this.toMatchDto(latestMatch), null];
      }

      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'matchId',
            value: matchId,
            message: 'Match finish is already being processed.',
          }),
        ],
      ];
    }

    const finishedMatch: ActiveMatch = {
      ...match,
      status: MatchStatus.FINISHED,
      finishedAt: new Date().toISOString(),
      result: {
        winningSide: body.winningSide,
        finishReason: body.finishReason,
        teamScores: body.teamScores,
      },
    };

    const rewardEligibility = getMatchRewardEligibility(finishedMatch);

    let persisted: PersistedMatchRewards;
    try {
      persisted = await this.persistFinishedMatchAndRewards(
        finishedMatch,
        rewardEligibility,
      );
    } catch (error) {
      if (error instanceof MatchRewardUpdateError) {
        return [null, error.serviceErrors];
      }
      throw error;
    }
    const { rewardsApplied, packageRaceBattleReward } = persisted;

    if (rewardsApplied && rewardEligibility.eligible) {
      await this.emitDailyTaskEventsForFinishedMatch(
        finishedMatch,
        rewardEligibility.humanParticipantIds,
      );
    }

    // The package race publishes the updated team scores
    if (packageRaceBattleReward?.awarded) {
      this.eventEmitter.emit(
        PACKAGE_RACE_BATTLE_POINTS_AWARDED_EVENT,
        packageRaceBattleReward,
      );
    }

    await this.saveFinishedMatch(finishedMatch);
    if (rewardsApplied) {
      await this.invalidateLeaderboardCaches();
    }
    await this.notifier.matchEvent(
      finishedMatch.id,
      'MATCH_FINISHED',
      await this.toMqttMatchDto(finishedMatch),
    );

    return [this.toMatchDto(finishedMatch), null];
  }

  /**
   * Confirms that a real match participant has joined the Photon Room. Once all
   * real players have confirmed, the clientside battle can start.
   */
  async startMatch(
    matchId: string,
    playerId: string,
  ): Promise<IServiceReturn<MatchmakingMatchDto>> {
    const matchKey = this.matchKey(matchId);

    // The whole match is stored as one Redis value. Use optimistic locking so
    // concurrent readiness confirmations cannot overwrite each other.
    while (true) {
      const matchRaw = await this.redisService.get(matchKey);
      if (!matchRaw) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              field: 'matchId',
              value: matchId,
              message: 'Matchmaking match not found.',
            }),
          ],
        ];
      }

      const match = JSON.parse(matchRaw) as ActiveMatch;

      if (match.status !== MatchStatus.ACTIVE) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_ALLOWED,
              field: 'matchId',
              value: matchId,
              message: 'Only active matchmaking matches can be started.',
            }),
          ],
        ];
      }

      if (!this.matchHasPlayer(match, playerId)) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_AUTHORIZED,
              field: 'playerId',
              value: playerId,
              message: 'Only match participants can start the match.',
            }),
          ],
        ];
      }

      const requiredPlayerIds = Array.from(
        new Set(this.getRealPlayerIds(match)),
      );
      const readyPlayerIds = Array.from(
        new Set([
          ...(match.readyPlayerIds ?? []).filter((readyPlayerId) =>
            requiredPlayerIds.includes(readyPlayerId),
          ),
          playerId,
        ]),
      );
      const allPlayersReady = requiredPlayerIds.every((requiredPlayerId) =>
        readyPlayerIds.includes(requiredPlayerId),
      );
      const startsBattle = allPlayersReady && !match.battleStartedAt;
      const startedMatch: ActiveMatch = {
        ...match,
        readyPlayerIds,
        battleStartedAt: startsBattle
          ? new Date().toISOString()
          : match.battleStartedAt,
      };

      const updated = await this.redisService.compareAndSetMany([
        {
          key: matchKey,
          expectedValue: matchRaw,
          value: JSON.stringify(startedMatch),
        },
      ]);
      if (!updated) continue;

      // Only the request whose atomic state transition set battleStartedAt may
      // publish MATCH_STARTED. Retried and duplicate requests observe the
      // timestamp and return the current state without publishing again.
      if (startsBattle) {
        await this.notifier.matchEvent(
          startedMatch.id,
          MqttNotificationType.MATCH_STARTED,
          await this.toMqttMatchDto(startedMatch),
        );
      }

      return [this.toMatchDto(startedMatch), null];
    }
  }

  /**
   * Validates that a battle/start request belongs to an active matchmaking match.
   */
  async validateBattleStart(
    matchId: string,
    requesterPlayerId: string,
    team1: string[],
    team2: string[],
  ) {
    const [match, matchErrors] = await this.readMatch(matchId);
    if (matchErrors) return matchErrors;

    if (match.status !== MatchStatus.ACTIVE) {
      return [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          field: 'matchId',
          value: matchId,
          message: 'Only active matchmaking matches can start battles.',
        }),
      ];
    }

    if (!this.matchHasPlayer(match, requesterPlayerId)) {
      return [
        new ServiceError({
          reason: SEReason.NOT_AUTHORIZED,
          field: 'playerId',
          value: requesterPlayerId,
          message: 'Only match participants can start a battle for the match.',
        }),
      ];
    }

    const [matchTeam1, matchTeam2] = match.teams.map((team) =>
      this.getTeamPlayerIds(team),
    );
    if (
      !this.haveSameMembers(matchTeam1, team1) ||
      !this.haveSameMembers(matchTeam2, team2)
    ) {
      return [
        new ServiceError({
          reason: SEReason.VALIDATION,
          field: 'teams',
          message:
            'Battle teams must match the active matchmaking match teams.',
        }),
      ];
    }

    return null;
  }

  /**
   * Removes all Redis matchmaking state of the specified players.
   * Used when the players are deleted for example when a box session is reset.
   *
   * @param playerIds _ids of the players whose state should be removed
   */
  async removePlayersState(playerIds: string[]): Promise<void> {
    const removedPlayerIds = new Set(playerIds.map((id) => id.toString()));

    for (const playerId of removedPlayerIds)
      await this.removePlayerInvite(playerId, removedPlayerIds);

    for (const playerId of removedPlayerIds)
      await this.removePlayerMatch(playerId);
  }

  /**
   * Deletes the match history from Mongo of all the matches the specified players participated in.
   *
   * @param playerIds _ids of the players whose match history should be deleted
   * @returns true on success or ServiceErrors if the deletion failed.
   */
  async deleteMatchHistoryOfPlayers(
    playerIds: string[],
  ): Promise<IServiceReturn<true>> {
    if (playerIds.length === 0) return [true, null];

    try {
      await this.matchHistoryModel.deleteMany({
        'teams.participants.playerId': {
          $in: playerIds.map((id) => id.toString()),
        },
      });
      return [true, null];
    } catch (error) {
      return [null, convertMongooseToServiceErrors(error)];
    }
  }

  /**
   * Removes the player from their active room and removes the player invite Redis index.
   *
   * @param playerId _id of the player
   * @param removedPlayerIds _ids of all players being removed
   */
  private async removePlayerInvite(
    playerId: string,
    removedPlayerIds: Set<string>,
  ) {
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const inviteId = await this.redisService.get(
        this.playerInviteKey(playerId),
      );
      if (!inviteId) return;

      const [invite] = await this.readInvite(inviteId);
      const canLeave =
        invite &&
        invite.players.includes(playerId) &&
        invite.status !== InviteStatus.MATCHED &&
        invite.status !== InviteStatus.CANCELLED;

      if (canLeave) {
        const [, leaveErrors] = await this.leaveRoom(playerId);
        // The room changed concurrently, try again with its latest state
        if (leaveErrors) continue;
      }

      await this.removeInviteIfOnlyRemovedPlayers(inviteId, removedPlayerIds);
      await this.redisService.delete(this.playerInviteKey(playerId));
      return;
    }

    await this.removeInviteIfOnlyRemovedPlayers(
      await this.redisService.get(this.playerInviteKey(playerId)),
      removedPlayerIds,
    );
    await this.redisService.delete(this.playerInviteKey(playerId));
  }

  /**
   * Removes the invite if all of its players are being removed.
   *
   * @param inviteId _id of the invite
   * @param removedPlayerIds _ids of all players being removed
   */
  private async removeInviteIfOnlyRemovedPlayers(
    inviteId: string | null,
    removedPlayerIds: Set<string>,
  ) {
    if (!inviteId) return;

    const [invite] = await this.readInvite(inviteId);
    if (!invite) return;
    if (!invite.players.every((id) => removedPlayerIds.has(id))) return;

    await this.removeInviteFromQueue(invite);
    await this.cancelOpponentTimeout(invite);
    await this.redisService.delete(this.inviteKey(invite.id));
  }

  /**
   * Removes the active or recently finished match of the player
   * and the player match Redis indexes of all its players.
   *
   * @param playerId _id of the player
   */
  private async removePlayerMatch(playerId: string) {
    const matchId = await this.redisService.get(this.playerMatchKey(playerId));

    if (matchId) {
      const [match] = await this.readMatch(matchId);
      if (match) {
        await this.redisService.delete(this.matchKey(match.id));
        await Promise.all(
          this.getRealPlayerIds(match).map((id) =>
            this.redisService.deleteIfValue(this.playerMatchKey(id), match.id),
          ),
        );
      }
    }

    await this.redisService.delete(this.playerMatchKey(playerId));
  }

  /**
   * Routes READY invites into their mode-specific next step.
   *
   * RANDOM tries to pair ready teams playing the same game type, CLAN searches
   * for another clan playing the same game type and schedules a timeout
   * fallback.
   */
  private async processReadyInvite(invite: MatchmakingInvite) {
    if (invite.status !== InviteStatus.READY) return invite;

    if (invite.matchType === MatchType.RANDOM) {
      const queuedInvite = await this.enqueueReadyInvite(invite);
      if (queuedInvite.status !== InviteStatus.SEARCHING) return queuedInvite;
      const match = await this.tryCreateRandomMatch(
        invite.gameType,
        invite.teamSize,
      );
      if (!match) {
        await this.queue.scheduleRandomOpponentTimeout(
          queuedInvite.id,
          this.RANDOM_OPPONENT_TIMEOUT_S,
        );

        return queuedInvite;
      }

      const [processedInvite] = await this.readInvite(invite.id);

      return processedInvite ?? queuedInvite;
    }

    if (invite.matchType === MatchType.CLAN) {
      const queuedInvite = await this.enqueueReadyInvite(invite);
      if (queuedInvite.status !== InviteStatus.QUEUED) return queuedInvite;
      const match = await this.tryCreateClanMatch(queuedInvite);
      if (match) {
        const [processedInvite] = await this.readInvite(invite.id);

        return processedInvite ?? queuedInvite;
      }

      await this.queue.scheduleClanOpponentTimeout(
        queuedInvite.id,
        this.CLAN_OPPONENT_TIMEOUT_S,
      );

      return queuedInvite;
    }

    return invite;
  }

  /**
   * Stores a READY invite in the Redis list for its matchmaking mode and game
   * type if it is not already queued.
   */
  private async enqueueReadyInvite(invite: MatchmakingInvite) {
    const queueKey = this.queueKey(invite.matchType, invite.gameType);
    const now = new Date().toISOString();
    const isRandomSearch = invite.matchType === MatchType.RANDOM;
    const queuedInvite: MatchmakingInvite = {
      ...invite,
      status: isRandomSearch ? InviteStatus.SEARCHING : InviteStatus.QUEUED,
      stateVersion: invite.stateVersion + 1,
      updatedAt: now,
      searchStartedAt: isRandomSearch ? now : invite.searchStartedAt,
    };
    const claimed = await this.redisService.compareAndSetMany([
      {
        key: this.inviteKey(invite.id),
        expectedValue: JSON.stringify(invite),
        value: JSON.stringify(queuedInvite),
        ttlS: this.INVITE_TTL_S,
      },
    ]);
    if (!claimed) {
      const [latestInvite] = await this.readInvite(invite.id);
      return latestInvite ?? invite;
    }

    const queuedInviteIds = await this.redisService.lrange(queueKey, 0, -1);
    if (!queuedInviteIds.includes(invite.id)) {
      await this.redisService.rpush(queueKey, invite.id);
    }

    await this.notifyInvitePlayers(queuedInvite);

    return queuedInvite;
  }

  /**
   * Pairs the first two valid RANDOM invites for one game type into an active
   * match.
   */
  private async tryCreateRandomMatch(gameType: number, teamSize: 1 | 2) {
    const queuedInvites = await this.getValidQueuedInvites(
      MatchType.RANDOM,
      gameType,
    );

    const compatibleInvites = queuedInvites.filter(
      (invite) => invite.teamSize === teamSize,
    );

    if (compatibleInvites.length < 2) return null;

    const [firstInvite, secondInvite] = compatibleInvites;
    const match = await this.attachMatchSnapshots(
      this.buildActiveMatch(firstInvite, secondInvite),
    );
    const claimed = await this.claimInvitesForMatch(
      [firstInvite, secondInvite],
      match,
    );
    if (!claimed) return null;

    return match;
  }

  /**
   * Looks for a queued CLAN opponent from a different clan and creates a match
   * when one is available.
   */
  private async tryCreateClanMatch(invite: MatchmakingInvite) {
    const queuedInvites = await this.getValidQueuedInvites(
      MatchType.CLAN,
      invite.gameType,
    );
    const opponent = queuedInvites.find(
      (candidate) =>
        candidate.id !== invite.id &&
        candidate.clanId &&
        invite.clanId &&
        candidate.clanId !== invite.clanId &&
        candidate.teamSize === invite.teamSize,
    );

    if (!opponent) return null;

    const match = await this.createActiveMatch(
      invite,
      opponent,
      MatchType.CLAN,
    );

    await Promise.all([
      this.markInviteMatched(invite, match.id),
      this.markInviteMatched(opponent, match.id),
      this.removeInviteFromQueue(invite),
      this.removeInviteFromQueue(opponent),
    ]);

    await this.notifyMatchPlayers(match);

    return match;
  }

  /**
   * Called by the BullMQ worker when the CLAN opponent wait window expires.
   *
   * If the invite is still READY, it receives a full bot opponent team.
   */
  async handleClanOpponentTimeout(inviteId: string) {
    const [invite] = await this.readInvite(inviteId);
    if (!invite) return;
    if (invite.matchType !== MatchType.CLAN) return;
    if (invite.status !== InviteStatus.QUEUED) return;

    const clanMatch = await this.tryCreateClanMatch(invite);
    if (clanMatch) return;

    const match = await this.createClanBotMatch(invite);

    await Promise.all([
      this.markInviteMatched(invite, match.id),
      this.removeInviteFromQueue(invite),
    ]);
    await this.notifyMatchPlayers(match);
  }

  /**
   * Ends a RANDOM human-opponent search without creating a bot match.
   * A compatible human is checked once more before a pending bot offer is
   * exposed to the player.
   */
  async handleRandomOpponentTimeout(inviteId: string) {
    const [invite] = await this.readInvite(inviteId);
    if (!invite) return;
    if (invite.matchType !== MatchType.RANDOM) return;
    if (invite.status !== InviteStatus.SEARCHING) return;

    const randomMatch = await this.tryCreateRandomMatch(
      invite.gameType,
      invite.teamSize,
    );
    if (randomMatch) return;

    const [latestInvite] = await this.readInvite(inviteId);
    if (!latestInvite) return;
    if (latestInvite.status !== InviteStatus.SEARCHING) return;

    const now = new Date().toISOString();
    const offeredInvite: MatchmakingInvite = {
      ...latestInvite,
      status: InviteStatus.BOT_OFFERED,
      stateVersion: latestInvite.stateVersion + 1,
      botOfferCreatedAt: now,
      updatedAt: now,
    };

    const offered = await this.redisService.compareAndSetMany([
      {
        key: this.inviteKey(latestInvite.id),
        expectedValue: JSON.stringify(latestInvite),
        value: JSON.stringify(offeredInvite),
        ttlS: this.INVITE_TTL_S,
      },
    ]);
    if (!offered) return;

    await this.removeInviteFromQueue(latestInvite);
    await this.notifyInvitePlayers(offeredInvite);
    await this.notifier.botOpponentOffered(
      offeredInvite.ownerPlayerId,
      this.toBotOfferDto(offeredInvite),
    );
  }

  /**
   * Accepts a pending RANDOM bot offer and creates one human-versus-bot match.
   * A repeated request returns the match already linked to the invite.
   */
  async acceptRandomBotOffer(
    inviteId: string,
    playerId: string,
  ): Promise<IServiceReturn<MatchmakingMatchDto>> {
    const [invite, inviteErrors] = await this.readInvite(inviteId);
    if (inviteErrors) return [null, inviteErrors];

    const accessErrors = this.validateRandomBotOfferOwner(invite, playerId);
    if (accessErrors) return [null, accessErrors];

    if (
      invite.status === InviteStatus.MATCHED &&
      invite.botOfferCreatedAt &&
      invite.matchId
    ) {
      const [existingMatch, matchErrors] = await this.readMatch(invite.matchId);
      if (matchErrors) return [null, matchErrors];

      return [this.toMatchDto(existingMatch), null];
    }

    if (invite.status !== InviteStatus.BOT_OFFERED) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: invite.status,
            message: 'The room does not have a pending bot opponent offer.',
          }),
        ],
      ];
    }

    const match = await this.attachMatchSnapshots(
      this.buildRandomBotMatch(invite),
    );
    const claimed = await this.claimInvitesForMatch([invite], match);
    if (!claimed) {
      const [latestInvite, latestErrors] = await this.readInvite(inviteId);
      if (latestErrors) return [null, latestErrors];
      if (
        latestInvite.status === InviteStatus.MATCHED &&
        latestInvite.botOfferCreatedAt &&
        latestInvite.matchId
      ) {
        const [existingMatch, matchErrors] = await this.readMatch(
          latestInvite.matchId,
        );
        if (matchErrors) return [null, matchErrors];

        return [this.toMatchDto(existingMatch), null];
      }

      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: latestInvite.status,
            message: 'The bot opponent offer has already been consumed.',
          }),
        ],
      ];
    }

    return [this.toMatchDto(match), null];
  }

  /**
   * Declines a pending RANDOM bot offer without creating a match. Repeating a
   * successful decline is a no-op.
   */
  async declineRandomBotOffer(
    inviteId: string,
    playerId: string,
  ): Promise<IServiceReturn<void>> {
    const [invite, inviteErrors] = await this.readInvite(inviteId);
    if (inviteErrors) return [null, inviteErrors];

    const accessErrors = this.validateRandomBotOfferOwner(invite, playerId);
    if (accessErrors) return [null, accessErrors];

    if (invite.status === InviteStatus.CANCELLED) return [null, null];

    if (invite.status !== InviteStatus.BOT_OFFERED) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: invite.status,
            message: 'The room does not have a pending bot opponent offer.',
          }),
        ],
      ];
    }

    return this.cancelInvite(inviteId, playerId);
  }

  private validateRandomBotOfferOwner(
    invite: MatchmakingInvite,
    playerId: string,
  ) {
    if (invite.ownerPlayerId !== playerId) {
      return [
        new ServiceError({
          reason: SEReason.NOT_AUTHORIZED,
          field: 'playerId',
          value: playerId,
          message: 'Only the room owner can respond to the bot offer.',
        }),
      ];
    }

    if (invite.matchType !== MatchType.RANDOM) {
      return [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          field: 'matchType',
          value: invite.matchType,
          message: 'Bot opponent offers are only available for RANDOM rooms.',
        }),
      ];
    }

    return null;
  }

  /**
   * Loads queued invite ids, drops stale entries, and returns still-READY invites.
   */
  private async getValidQueuedInvites(matchType: MatchType, gameType: number) {
    const queueKey = this.queueKey(matchType, gameType);
    const queuedInviteIds = Array.from(
      new Set(await this.redisService.lrange(queueKey, 0, -1)),
    );
    const validInvites: MatchmakingInvite[] = [];

    for (const inviteId of queuedInviteIds) {
      const [invite] = await this.readInvite(inviteId);
      if (!invite) {
        await this.redisService.lrem(queueKey, 0, inviteId);
        continue;
      }

      const isValid =
        invite.matchType === matchType &&
        invite.gameType === gameType &&
        invite.status ===
          (matchType === MatchType.RANDOM
            ? InviteStatus.SEARCHING
            : InviteStatus.QUEUED);
      if (!isValid) {
        await this.redisService.lrem(queueKey, 0, inviteId);
        continue;
      }

      validInvites.push(invite);
    }

    return validInvites;
  }

  /**
   * Builds and persists a two-team active match from two ready invites.
   */
  private async createActiveMatch(
    firstInvite: MatchmakingInvite,
    secondInvite: MatchmakingInvite,
    matchType = MatchType.RANDOM,
  ) {
    const match = await this.attachMatchSnapshots(
      this.buildActiveMatch(firstInvite, secondInvite, matchType),
    );

    await this.saveActiveMatch(match);

    return match;
  }

  private buildActiveMatch(
    firstInvite: MatchmakingInvite,
    secondInvite: MatchmakingInvite,
    matchType = MatchType.RANDOM,
  ): ActiveMatch {
    const now = new Date().toISOString();
    const match: ActiveMatch = {
      id: new Types.ObjectId().toString(),
      matchType,
      gameType: firstInvite.gameType,
      status: MatchStatus.ACTIVE,
      teamSize: firstInvite.teamSize,
      teams: [
        this.createTeam(firstInvite, TeamSide.A),
        this.createTeam(secondInvite, TeamSide.B),
      ],
      startedAt: now,
    };

    return match;
  }

  /**
   * Atomically consumes one or more invites and persists the match plus its
   * real-player reverse indexes. Only one competing assignment can win.
   */
  private async claimInvitesForMatch(
    invites: MatchmakingInvite[],
    match: ActiveMatch,
  ) {
    const now = new Date().toISOString();
    const matchedInvites = invites.map(
      (invite): MatchmakingInvite => ({
        ...invite,
        status: InviteStatus.MATCHED,
        stateVersion: invite.stateVersion + 1,
        matchId: match.id,
        updatedAt: now,
      }),
    );
    const claimed = await this.redisService.compareAndSetMany([
      ...invites.map((invite, index) => ({
        key: this.inviteKey(invite.id),
        expectedValue: JSON.stringify(invite),
        value: JSON.stringify(matchedInvites[index]),
        ttlS: this.INVITE_TTL_S,
      })),
      {
        key: this.matchKey(match.id),
        expectedValue: null,
        value: JSON.stringify(match),
      },
      ...this.getRealPlayerIds(match).map((playerId) => ({
        key: this.playerMatchKey(playerId),
        expectedValue: null,
        value: match.id,
      })),
    ]);
    if (!claimed) return false;

    await Promise.all([
      ...invites.map((invite) => this.removeInviteFromQueue(invite)),
      ...this.getRealPlayerIds(match).map((playerId) =>
        this.redisService.delete(this.playerInviteKey(playerId)),
      ),
    ]);
    await Promise.allSettled(
      invites.map((invite) => this.cancelOpponentTimeout(invite)),
    );
    await Promise.all(
      matchedInvites.map((invite) => this.notifyInvitePlayers(invite)),
    );
    await this.notifyMatchPlayers(match);

    return true;
  }

  /**
   * Starts a CLAN match against a generated bot team after opponent timeout.
   */
  private async createClanBotMatch(invite: MatchmakingInvite) {
    const now = new Date().toISOString();
    const match: ActiveMatch = {
      id: new Types.ObjectId().toString(),
      matchType: MatchType.CLAN,
      gameType: invite.gameType,
      status: MatchStatus.ACTIVE,
      teamSize: invite.teamSize,
      teams: [
        this.createTeam(invite, TeamSide.A),
        this.createBotTeam(invite.id, TeamSide.B, invite.teamSize),
      ],
      startedAt: now,
    };

    await this.attachMatchSnapshots(match);
    await this.saveActiveMatch(match);
    return match;
  }

  /**
   * Creates the 1v1 RANDOM match selected by an accepted bot offer.
   */
  private buildRandomBotMatch(invite: MatchmakingInvite): ActiveMatch {
    const now = new Date().toISOString();
    const match: ActiveMatch = {
      id: new Types.ObjectId().toString(),
      matchType: MatchType.RANDOM,
      gameType: invite.gameType,
      status: MatchStatus.ACTIVE,
      teamSize: 1,
      teams: [
        this.createTeam(invite, TeamSide.A),
        this.createBotTeam(invite.id, TeamSide.B, 1),
      ],
      startedAt: now,
    };

    return match;
  }

  /**
   * Starts a CUSTOM match from one invite using the room-provided team size and
   * bot policy.
   */
  private async createCustomMatch(invite: MatchmakingInvite) {
    const now = new Date().toISOString();
    const teams = this.createCustomTeams(invite);
    const match: ActiveMatch = {
      id: new Types.ObjectId().toString(),
      matchType: MatchType.CUSTOM,
      gameType: invite.gameType,
      status: MatchStatus.ACTIVE,
      teamSize: invite.teamSize,
      teams,
      startedAt: now,
    };

    return this.attachMatchSnapshots(match);
  }

  /**
   * Splits custom room participants into deterministic left and right teams.
   */
  private createCustomTeams(
    invite: MatchmakingInvite,
  ): [MatchmakingTeam, MatchmakingTeam] {
    const room = this.withCustomPositions(invite);
    const participants = this.getInviteParticipants(room).sort((a, b) => {
      const position = (participant: MatchmakingParticipant) =>
        this.isBotParticipant(participant)
          ? participant.position!
          : room.playerPositions![participant.playerId];
      return position(a) - position(b);
    });
    const teamA = participants.slice(0, invite.teamSize);
    const teamB = participants.slice(invite.teamSize, invite.teamSize * 2);

    return [
      { side: TeamSide.A, participants: teamA },
      { side: TeamSide.B, participants: teamB },
    ];
  }

  /**
   * Converts invite players and bots into match participants.
   */
  private getInviteParticipants(invite: MatchmakingInvite) {
    return [
      ...invite.players.map(
        (playerId): MatchmakingParticipant => ({
          playerId,
          isBot: false,
        }),
      ),
      ...invite.bots,
    ];
  }

  private createTeam(
    invite: MatchmakingInvite,
    side: TeamSide,
  ): MatchmakingTeam {
    return {
      side,
      clanId: invite.clanId,
      participants: [
        ...invite.players.map((playerId) => ({
          playerId,
          isBot: false as const,
        })),
        ...invite.bots,
      ],
    };
  }

  private createBotTeam(
    inviteId: string,
    side: TeamSide,
    teamSize: 1 | 2,
  ): MatchmakingTeam {
    return {
      side,
      participants: this.createBots(`${inviteId}:opponent`, teamSize),
    };
  }

  /**
   * Captures stable player and clan presentation at match creation time.
   *
   * Player-level clan snapshots are recorded for every match type. The
   * team-level clan snapshot remains the clan represented by a CLAN match side
   * and is therefore kept separate from each player's current membership.
   */
  private async attachMatchSnapshots(match: ActiveMatch): Promise<ActiveMatch> {
    const playerIds = this.getRealPlayerIds(match);
    const playerSnapshots = await Promise.all(
      playerIds.map(async (playerId) => {
        const [player, playerErrors] =
          await this.playerService.getPlayerById(playerId);
        if (!player || playerErrors) {
          throw new Error(
            `Cannot create matchmaking snapshot for player ${playerId}`,
          );
        }
        return {
          playerId,
          displayName: player.name,
          clanId: player?.clan_id?.toString(),
        };
      }),
    );
    const playerSnapshotMap = new Map(
      playerSnapshots.map((snapshot) => [snapshot.playerId, snapshot]),
    );

    const clanIds = Array.from(
      new Set(
        [
          ...match.teams.map((team) => team.clanId),
          ...playerSnapshots.map((snapshot) => snapshot.clanId),
        ].filter((clanId): clanId is string => Boolean(clanId)),
      ),
    );
    const clans = await Promise.all(
      clanIds.map(async (clanId): Promise<MatchmakingClanSnapshot> => {
        const [clan] = await this.clanService.readOneById(clanId);
        return {
          clanId,
          name: clan?.name,
          tag: clan?.tag,
        };
      }),
    );
    const clanSnapshotMap = new Map(clans.map((clan) => [clan.clanId, clan]));

    for (const team of match.teams) {
      team.clan = team.clanId ? clanSnapshotMap.get(team.clanId) : undefined;
      team.participants = team.participants.map((participant) => {
        if (this.isBotParticipant(participant)) return participant;

        const playerSnapshot = playerSnapshotMap.get(participant.playerId);
        return {
          ...participant,
          displayName: playerSnapshot?.displayName ?? participant.playerId,
          clan: playerSnapshot?.clanId
            ? clanSnapshotMap.get(playerSnapshot.clanId)
            : undefined,
        };
      });
    }

    return match;
  }

  /**
   * Marks an invite as consumed by a match and notifies its real players.
   */
  private async markInviteMatched(invite: MatchmakingInvite, matchId: string) {
    const matchedInvite: MatchmakingInvite = {
      ...invite,
      status: InviteStatus.MATCHED,
      stateVersion: invite.stateVersion + 1,
      matchId,
      updatedAt: new Date().toISOString(),
    };

    await this.saveInvite(matchedInvite);
    await Promise.all(
      invite.players.map((playerId) =>
        this.redisService.delete(this.playerInviteKey(playerId)),
      ),
    );
    await this.notifyInvitePlayers(matchedInvite);
  }

  private async removeInviteFromQueue(invite: MatchmakingInvite) {
    await this.redisService.lrem(
      this.queueKey(invite.matchType, invite.gameType),
      0,
      invite.id,
    );
  }

  private async cancelOpponentTimeout(invite: MatchmakingInvite) {
    try {
      if (invite.matchType === MatchType.RANDOM) {
        await this.queue.cancelRandomOpponentTimeout(invite.id);
        return;
      }

      if (invite.matchType === MatchType.CLAN) {
        await this.queue.cancelClanOpponentTimeout(invite.id);
      }
    } catch {
      // State validation in each worker remains the authoritative fallback when
      // BullMQ cannot remove an already active or otherwise unavailable job.
    }
  }

  /**
   * Persists the active match and creates reverse lookup keys for real players.
   */
  private async saveActiveMatch(match: ActiveMatch) {
    await this.redisService.set(this.matchKey(match.id), JSON.stringify(match));
    await Promise.all(
      this.getRealPlayerIds(match).map((playerId) =>
        this.redisService.set(this.playerMatchKey(playerId), match.id),
      ),
    );
  }

  /**
   * Persists updates to an existing active match without recreating reverse
   * player lookup keys.
   */
  private async saveMatch(match: ActiveMatch) {
    await this.redisService.set(this.matchKey(match.id), JSON.stringify(match));
  }

  /**
   * Sends per-player match-found events after a match is created.
   */
  private async notifyMatchPlayers(match: ActiveMatch, photonHostId?: string) {
    const matchDto = await this.toMqttMatchDto(match);
    await Promise.all(
      this.getRealPlayerIds(match).map((playerId) =>
        playerId === photonHostId
          ? this.notifier.matchFound(
              playerId,
              matchDto,
              MqttNotificationType.CUSTOM_MATCH_READY,
            )
          : this.notifier.matchFound(playerId, matchDto),
      ),
    );
  }

  private getRealPlayerIds(match: ActiveMatch) {
    return match.teams.flatMap((team) =>
      team.participants.flatMap((participant) =>
        this.isBotParticipant(participant) ? [] : [participant.playerId],
      ),
    );
  }

  /**
   * Atomically inserts permanent history and applies Mongo-backed rewards once.
   * Redis and MQTT state are updated only after this transaction commits.
   */
  private async persistFinishedMatchAndRewards(
    match: ActiveMatch,
    rewardEligibility: MatchRewardEligibility,
  ): Promise<PersistedMatchRewards> {
    const history = this.toMatchHistory(match, rewardEligibility);
    const noRewards: PersistedMatchRewards = {
      rewardsApplied: false,
      packageRaceBattleReward: null,
    };

    return this.connection.transaction(async (session) => {
      // Box session match history is removed together with the box session data
      const boxId = await this.resolveMatchBoxId(match, session);
      if (boxId) history.box_id = boxId;

      const historyResult = await this.matchHistoryModel.updateOne(
        { matchId: match.id },
        { $setOnInsert: history },
        { upsert: true, session },
      );

      if (historyResult.upsertedCount !== 1) return noRewards;

      if (!rewardEligibility.eligible) {
        const [packageRaceBattleReward, packageRaceErrors] =
          await this.packageRaceBattleRewarder.rewardTeams(match, session);
        if (packageRaceErrors)
          throw new MatchRewardUpdateError(packageRaceErrors);

        return { rewardsApplied: false, packageRaceBattleReward };
      }

      const claimResult = await this.rewardClaimModel.updateOne(
        { battleId: match.id },
        {
          $setOnInsert: {
            battleId: match.id,
            matchType: match.matchType,
            winningSide: match.result.winningSide,
            finishedAt: new Date(match.finishedAt),
          },
        },
        { upsert: true, session },
      );

      if (claimResult.upsertedCount !== 1) return noRewards;

      await this.playerLeaderboardWinService.recordAcceptedPlayerWin(
        match,
        session,
      );
      await this.clanLeaderboardWinService.recordAcceptedClanWin(
        match,
        session,
      );

      const leaderboardErrors = await this.updateLeaderboardsForFinishedMatch(
        match,
        session,
      );
      if (leaderboardErrors)
        throw new MatchRewardUpdateError(leaderboardErrors);

      return { rewardsApplied: true, packageRaceBattleReward: null };
    });
  }

  /**
   * Resolves the box session the match was played in (TESTING_SESSION only).
   *
   * @param match the finished match
   * @param session the transaction session of the match finish
   * @returns _id of the box if all real players of the match belong to the same box, otherwise null.
   */
  private async resolveMatchBoxId(
    match: ActiveMatch,
    session: ClientSession,
  ): Promise<string | null> {
    if (!isTestingSession()) return null;

    const playerIds = Array.from(new Set(this.getRealPlayerIds(match)));
    if (
      playerIds.length === 0 ||
      playerIds.some((id) => !Types.ObjectId.isValid(id))
    )
      return null;

    const [players, errors] = await this.playerService.basicService.readMany<{
      box_id?: unknown;
    }>({
      filter: { _id: { $in: playerIds } },
      select: ['_id', 'box_id'],
      session,
    });
    if (errors || players.length !== playerIds.length) return null;

    const boxIds = new Set(players.map((player) => player.box_id?.toString()));
    if (boxIds.size !== 1) return null;

    const [boxId] = boxIds;
    return boxId ?? null;
  }

  private toMatchHistory(
    match: ActiveMatch,
    rewardEligibility: MatchRewardEligibility,
  ): MatchmakingMatchHistory {
    const hasBots = match.teams.some((team) =>
      team.participants.some((participant) => participant.isBot),
    );
    const hasMixedTeam = match.teams.some((team) => {
      const hasTeamBots = team.participants.some(
        (participant) => participant.isBot,
      );
      const hasTeamPlayers = team.participants.some(
        (participant) => !participant.isBot,
      );
      return hasTeamBots && hasTeamPlayers;
    });
    const opponentType = hasMixedTeam
      ? MatchmakingOpponentType.MIXED
      : hasBots
        ? MatchmakingOpponentType.BOT
        : MatchmakingOpponentType.HUMAN;

    const teams = match.teams.map((team) => {
      if (!team.side) throw new Error('Finished match team side is required');

      return {
        side: team.side,
        clan: team.clan ?? (team.clanId ? { clanId: team.clanId } : undefined),
        participants: team.participants.map((participant) => {
          if (this.isBotParticipant(participant)) {
            return {
              isBot: true,
              botId: participant.botId,
              displayName: participant.displayName,
            };
          }

          return {
            isBot: false,
            playerId: participant.playerId,
            displayName: participant.displayName ?? participant.playerId,
            clan: participant.clan,
          };
        }),
      };
    }) as MatchmakingMatchHistory['teams'];

    const rewards = rewardEligibility.eligible
      ? match.teams.flatMap((team) => {
          const outcome = this.getTeamOutcome(team, match.result.winningSide);
          const battlePoints = this.getBattlePointsForOutcome(
            outcome,
            match.matchType,
          );

          return this.getTeamPlayerIds(team).map((playerId) => ({
            playerId,
            outcome: MatchmakingParticipantOutcome[outcome],
            battlePoints,
            statistics: {
              playedBattles: 1,
              wonBattles: outcome === 'WIN' ? 1 : 0,
            },
          }));
        })
      : [];

    return {
      matchId: match.id,
      matchType: match.matchType,
      gameType: match.gameType,
      teamSize: match.teamSize,
      opponentType,
      teams,
      startedAt: new Date(match.startedAt),
      battleStartedAt: match.battleStartedAt
        ? new Date(match.battleStartedAt)
        : undefined,
      finishedAt: new Date(match.finishedAt),
      result: {
        winningSide: match.result.winningSide,
        finishReason: match.result.finishReason,
        teamScores: match.result.teamScores,
      },
      rewards,
      rewardStatus: rewardEligibility.eligible
        ? MatchmakingRewardStatus.APPLIED
        : MatchmakingRewardStatus.NOT_ELIGIBLE,
      createdAt: new Date(),
    };
  }

  private async updateLeaderboardsForFinishedMatch(
    match: ActiveMatch,
    session?: ClientSession,
  ) {
    const playerErrors = await this.updatePlayerLeaderboardForFinishedMatch(
      match,
      session,
    );
    if (playerErrors) return playerErrors;

    if (match.matchType !== MatchType.CLAN) return null;

    const clanErrors = await this.updateClanLeaderboardForFinishedMatch(
      match,
      session,
    );
    if (clanErrors) return clanErrors;

    return null;
  }

  private async updatePlayerLeaderboardForFinishedMatch(
    match: ActiveMatch,
    session?: ClientSession,
  ) {
    for (const team of match.teams) {
      const outcome = this.getTeamOutcome(team, match.result.winningSide);
      const battlePoints = this.getBattlePointsForOutcome(
        outcome,
        match.matchType,
      );
      const playerIds = this.getTeamPlayerIds(team);

      for (const playerId of playerIds) {
        const increment: Record<string, number> = {
          battlePoints,
          'gameStatistics.playedBattles': 1,
        };

        if (outcome === 'WIN') {
          increment['gameStatistics.wonBattles'] = 1;
        }

        const [, updateErrors] = await this.playerService.updatePlayerById(
          playerId,
          { $inc: increment },
          session,
        );
        if (updateErrors) return updateErrors;
      }
    }

    return null;
  }

  private async updateClanLeaderboardForFinishedMatch(
    match: ActiveMatch,
    session?: ClientSession,
  ) {
    for (const team of match.teams) {
      if (!team.clanId || this.getTeamPlayerIds(team).length === 0) continue;

      const outcome = this.getTeamOutcome(team, match.result.winningSide);
      const battlePoints = this.getBattlePointsForOutcome(
        outcome,
        match.matchType,
      );
      const update: UpdateQuery<Clan> = { $inc: { battlePoints } };
      const [, updateErrors] =
        await this.clanService.basicService.updateOneById<UpdateQuery<Clan>>(
          team.clanId,
          update,
          { session },
        );
      if (updateErrors) return updateErrors;
    }

    return null;
  }

  private async emitDailyTaskEventsForFinishedMatch(
    match: ActiveMatch,
    humanParticipantIds: string[],
  ) {
    const needsClanReward = match.matchType === MatchType.CLAN;

    for (const playerId of humanParticipantIds) {
      await this.tryEmitDailyTaskEvent(
        playerId,
        ServerTaskName.PLAY_A_BATTLE,
        needsClanReward,
      );
    }
  }

  private async tryEmitDailyTaskEvent(
    playerId: string,
    taskName: ServerTaskName,
    needsClanReward = false,
  ) {
    try {
      // Pass the flag explicitly so CUSTOM/RANDOM matches still progress the player task without clan rewards.
      await this.emitterService.EmitNewDailyTaskEvent(
        playerId,
        taskName,
        needsClanReward,
      );
    } catch {
      return;
    }
  }

  private getTeamOutcome(
    team: MatchmakingTeam,
    winningSide: TeamSide,
  ): 'WIN' | 'LOSS' {
    return team.side === winningSide ? 'WIN' : 'LOSS';
  }

  private getBattlePointsForOutcome(
    outcome: 'WIN' | 'LOSS',
    matchType: MatchType,
  ) {
    const isClanPair = matchType === MatchType.CLAN;
    const battleConfig = isClanPair
      ? TASK_CONSTS.POINTS.BATTLE.CLAN_PAIR
      : TASK_CONSTS.POINTS.BATTLE.RANDOM_PAIR;

    return outcome === 'WIN' ? battleConfig.WIN : battleConfig.LOSS;
  }

  private getTeamPlayerIds(team: MatchmakingTeam) {
    return team.participants.flatMap((participant) =>
      this.isBotParticipant(participant) ? [] : [participant.playerId],
    );
  }

  private haveSameMembers(first: string[], second: string[]) {
    if (first.length !== second.length) return false;

    const secondMembers = new Set(second);
    return first.every((value) => secondMembers.has(value));
  }

  private matchHasPlayer(match: ActiveMatch, playerId: string) {
    return this.getRealPlayerIds(match).includes(playerId);
  }

  /**
   * Reads an active or recently finished match from Redis.
   */
  private async readMatch(
    matchId: string,
  ): Promise<IServiceReturn<ActiveMatch>> {
    const matchRaw = await this.redisService.get(this.matchKey(matchId));
    if (!matchRaw) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'matchId',
            value: matchId,
            message: 'Matchmaking match not found.',
          }),
        ],
      ];
    }

    return [JSON.parse(matchRaw) as ActiveMatch, null];
  }

  /**
   * Reads transient match state first and falls back to permanent history.
   * This keeps finish retries idempotent after the Redis finished-match TTL.
   */
  private async readMatchForFinish(
    matchId: string,
  ): Promise<IServiceReturn<ActiveMatch>> {
    const [redisMatch, redisErrors] = await this.readMatch(matchId);
    if (redisMatch) return [redisMatch, null];

    const history = await this.matchHistoryModel
      .findOne({ matchId })
      .lean<MatchmakingMatchHistory>()
      .exec();
    if (!history) return [null, redisErrors];

    return [this.fromMatchHistory(history), null];
  }

  private fromMatchHistory(history: MatchmakingMatchHistory): ActiveMatch {
    const teams = history.teams.map((team) => ({
      side: team.side,
      clanId: team.clan?.clanId,
      clan: team.clan,
      participants: team.participants.map((participant) =>
        participant.isBot
          ? {
              botId: participant.botId!,
              displayName: participant.displayName,
              isBot: true as const,
            }
          : {
              playerId: participant.playerId!,
              displayName: participant.displayName,
              clan: participant.clan,
              isBot: false as const,
            },
      ),
    })) as [MatchmakingTeam, MatchmakingTeam];

    return {
      id: history.matchId,
      matchType: history.matchType,
      gameType: history.gameType,
      status: MatchStatus.FINISHED,
      teamSize: history.teamSize,
      teams,
      startedAt: new Date(history.startedAt).toISOString(),
      battleStartedAt: history.battleStartedAt
        ? new Date(history.battleStartedAt).toISOString()
        : undefined,
      finishedAt: new Date(history.finishedAt).toISOString(),
      result: {
        winningSide: history.result.winningSide,
        finishReason: history.result.finishReason,
        teamScores: history.result.teamScores,
      },
    };
  }

  /**
   * Re-saves a completed match and keeps per-player match lookups available
   * for the shorter finished-match TTL.
   */
  private async saveFinishedMatch(match: ActiveMatch) {
    await this.redisService.set(
      this.matchKey(match.id),
      JSON.stringify(match),
      this.FINISHED_MATCH_TTL_S,
    );
    await Promise.all(
      this.getRealPlayerIds(match).map((playerId) =>
        this.redisService.expire(
          this.playerMatchKey(playerId),
          this.FINISHED_MATCH_TTL_S,
        ),
      ),
    );
  }

  private async invalidateLeaderboardCaches() {
    await Promise.all([
      this.redisService.delete(CacheKeys.PLAYER_LEADERBOARD),
      this.redisService.delete(CacheKeys.CLAN_LEADERBOARD),
    ]);
  }

  /**
   * Validates mode-specific invite creation constraints before any Redis state is
   * created.
   */
  private async validateCreateInviteBody(
    playerId: string,
    body: CreateMatchmakingInviteDto,
  ) {
    if (body.matchType === MatchType.RANDOM) {
      if (body.teamSize !== undefined && body.teamSize !== 1) {
        return [
          new ServiceError({
            reason: SEReason.VALIDATION,
            field: 'teamSize',
            value: body.teamSize,
            message: 'RANDOM matchmaking only supports 1v1 matches.',
          }),
        ];
      }

      if (body.allowBots === true) {
        return [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'allowBots',
            value: body.allowBots,
            message:
              'RANDOM matchmaking does not support bot-filled player teams.',
          }),
        ];
      }

      if (body.automaticInvite) {
        return [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'automaticInvite',
            value: body.automaticInvite,
            message: 'RANDOM matchmaking does not support automatic invites.',
          }),
        ];
      }
    }

    if (body.matchType === MatchType.CUSTOM && !body.roomId) {
      return [
        new ServiceError({
          reason: SEReason.REQUIRED,
          field: 'roomId',
          value: body.roomId,
          message: 'CUSTOM invites require roomId.',
        }),
      ];
    }

    if (body.matchType === MatchType.CLAN) {
      const clanId = await this.playerService.getPlayerClanId(playerId);
      if (!clanId) {
        return [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'clan_id',
            value: clanId,
            message: 'CLAN invites require the player to belong to a clan.',
          }),
        ];
      }

      const [, clanErrors] = await this.clanService.readOneById(clanId);
      if (clanErrors) return clanErrors;
    }

    return null;
  }

  private async validateAutomaticInviteBody(
    senderPlayerId: string,
    senderPlayer: { clan_id?: unknown },
    body: CreateMatchmakingInviteDto,
  ) {
    if (!body.automaticInvite) return null;

    if (body.automaticInvite.type === MatchmakingAutoInviteType.PLAYER) {
      const targetPlayerId = body.automaticInvite.playerId;
      if (!targetPlayerId) {
        return [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'automaticInvite.playerId',
            value: targetPlayerId,
            message: 'Automatic PLAYER invite requires playerId.',
          }),
        ];
      }

      const [targetPlayer, targetPlayerErrors] =
        await this.playerService.getPlayerById(targetPlayerId);
      if (targetPlayerErrors) return targetPlayerErrors as ServiceError[];

      if (!targetPlayer) {
        return [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'automaticInvite.playerId',
            value: targetPlayerId,
            message: 'Invited player not found.',
          }),
        ];
      }

      if (targetPlayerId === senderPlayerId) {
        return [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'automaticInvite.playerId',
            value: targetPlayerId,
            message: 'Room owner cannot invite themselves.',
          }),
        ];
      }

      return null;
    }

    if (body.automaticInvite.type === MatchmakingAutoInviteType.CLAN) {
      const clanId = senderPlayer.clan_id?.toString();
      if (!clanId) {
        return [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'clan_id',
            value: senderPlayer.clan_id,
            message: 'Clan invite requires the sender to belong to a clan.',
          }),
        ];
      }

      const [targetPlayerIds, targetPlayerErrors] =
        await this.getClanInviteTargetPlayerIds(clanId, senderPlayerId, [
          senderPlayerId,
        ]);
      if (targetPlayerErrors) return targetPlayerErrors;
      const targetIds = targetPlayerIds ?? [];

      if (targetIds.length === 0) {
        return [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'clan_id',
            value: clanId,
            message: 'No clan members available to invite.',
          }),
        ];
      }
    }

    return null;
  }

  private async sendAutomaticInvite(
    invite: MatchmakingInvite,
    senderPlayerId: string,
    senderPlayer: { clan_id?: unknown },
    body: CreateMatchmakingInviteDto,
  ) {
    if (!body.automaticInvite) return;

    const roomInvite = await this.toRoomInviteDto(invite, senderPlayerId);

    if (body.automaticInvite.type === MatchmakingAutoInviteType.PLAYER) {
      if (!body.automaticInvite.playerId) return;

      await this.notifier.inviteReceived(
        body.automaticInvite.playerId,
        MqttNotificationType.INVITE_RECEIVED,
        roomInvite,
      );
      return;
    }

    const clanId = senderPlayer.clan_id?.toString();
    if (!clanId) return;

    const [targetPlayerIds] = await this.getClanInviteTargetPlayerIds(
      clanId,
      senderPlayerId,
      invite.players,
    );
    await Promise.all(
      (targetPlayerIds ?? []).map((targetPlayerId) =>
        this.notifier.inviteReceived(
          targetPlayerId,
          MqttNotificationType.CLAN_INVITE_RECEIVED,
          roomInvite,
        ),
      ),
    );
  }

  private async getClanInviteTargetPlayerIds(
    clanId: string,
    senderPlayerId: string,
    currentRoomPlayerIds: string[],
  ): Promise<IServiceReturn<string[]>> {
    const [clanPlayers, clanPlayerErrors] =
      await this.playerService.basicService.readMany<{ _id?: string }>({
        filter: { clan_id: clanId },
        select: ['_id'],
      });
    if (clanPlayerErrors) return [null, clanPlayerErrors];

    const targetPlayerIds = (clanPlayers ?? [])
      .map((player) => player._id?.toString())
      .filter(
        (playerId): playerId is string =>
          Boolean(playerId) &&
          playerId !== senderPlayerId &&
          !currentRoomPlayerIds.includes(playerId),
      );

    return [targetPlayerIds, null];
  }

  /**
   * Loads the sender's active matchmaking room and verifies invite-sending
   * permissions.
   */
  private async getOwnedActiveInvite(
    senderPlayerId: string,
  ): Promise<IServiceReturn<MatchmakingInvite>> {
    const [invite, inviteErrors] =
      await this.getActiveInviteForPlayer(senderPlayerId);
    if (inviteErrors) return [null, inviteErrors];

    if (invite.ownerPlayerId !== senderPlayerId) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_AUTHORIZED,
            field: 'playerId',
            value: senderPlayerId,
            message: 'Only the room owner can send matchmaking invites.',
          }),
        ],
      ];
    }

    if (
      invite.status === InviteStatus.CANCELLED ||
      invite.status === InviteStatus.MATCHED ||
      invite.status === InviteStatus.QUEUED ||
      invite.status === InviteStatus.SEARCHING ||
      invite.status === InviteStatus.BOT_OFFERED
    ) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_ALLOWED,
            field: 'status',
            value: invite.status,
            message: 'Room can no longer be used for matchmaking invites.',
          }),
        ],
      ];
    }

    return [invite, null];
  }

  private validateInviteTarget(
    invite: MatchmakingInvite,
    targetPlayerId: string,
  ) {
    if (invite.ownerPlayerId === targetPlayerId) {
      return [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          field: 'playerId',
          value: targetPlayerId,
          message: 'Room owner cannot invite themselves.',
        }),
      ];
    }

    if (invite.players.includes(targetPlayerId)) {
      return [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          field: 'playerId',
          value: targetPlayerId,
          message: 'Player is already in the matchmaking room.',
        }),
      ];
    }

    return null;
  }

  /**
   * Checks whether a player can join an existing invite in its current state.
   */
  private validateJoinInvite(
    invite: MatchmakingInvite,
    playerId: string,
    body: JoinMatchmakingInviteDto,
  ) {
    if (
      invite.status === InviteStatus.CANCELLED ||
      invite.status === InviteStatus.MATCHED ||
      invite.status === InviteStatus.QUEUED ||
      invite.status === InviteStatus.SEARCHING ||
      invite.status === InviteStatus.BOT_OFFERED
    ) {
      return [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          field: 'status',
          value: invite.status,
          message: 'Invite can no longer be joined.',
        }),
      ];
    }

    if (invite.matchType === MatchType.CUSTOM && !body.roomId) {
      return [
        new ServiceError({
          reason: SEReason.REQUIRED,
          field: 'roomId',
          value: body.roomId,
          message: 'CUSTOM invite joins require roomId.',
        }),
      ];
    }

    if (invite.matchType === MatchType.CUSTOM && body.roomId) {
      if (body.roomId !== invite.roomId) {
        return [
          new ServiceError({
            reason: SEReason.VALIDATION,
            field: 'roomId',
            value: body.roomId,
            message: 'Provided roomId does not match the invite roomId.',
          }),
        ];
      }
    }

    if (!this.isInviteJoinable(invite)) {
      return [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          field: 'inviteId',
          value: invite.id,
          message: 'Invite is already full.',
        }),
      ];
    }

    if (invite.ownerPlayerId === playerId) return null;

    return null;
  }

  /**
   * Prevents a player from being attached to more than one open matchmaking
   * invite at a time.
   */
  private async validatePlayerHasNoActiveInvite(playerId: string) {
    const activeInviteId = await this.redisService.get(
      this.playerInviteKey(playerId),
    );
    if (!activeInviteId) return null;

    const [activeInvite] = await this.readInvite(activeInviteId);
    if (!activeInvite) {
      await this.redisService.delete(this.playerInviteKey(playerId));
      return null;
    }

    if (
      activeInvite.status === InviteStatus.CANCELLED ||
      activeInvite.status === InviteStatus.MATCHED
    ) {
      await this.redisService.delete(this.playerInviteKey(playerId));
      return null;
    }

    return [
      new ServiceError({
        reason: SEReason.NOT_UNIQUE,
        field: 'playerId',
        value: playerId,
        message: 'Player already has an active matchmaking invite.',
      }),
    ];
  }

  /**
   * Loads a player's active room through the reverse Redis index. A dangling
   * index is removed before returning the same not-found error as a missing
   * index.
   */
  private async getActiveInviteForPlayer(
    playerId: string,
  ): Promise<IServiceReturn<MatchmakingInvite>> {
    const activeInviteId = await this.redisService.get(
      this.playerInviteKey(playerId),
    );

    if (!activeInviteId) {
      return [null, this.playerHasNoActiveInviteError(playerId)];
    }

    const [invite, inviteErrors] = await this.readInvite(activeInviteId);
    if (inviteErrors) {
      await this.redisService.delete(this.playerInviteKey(playerId));

      return [null, this.playerHasNoActiveInviteError(playerId)];
    }

    return [invite, null];
  }

  private playerHasNoActiveInviteError(playerId: string) {
    return [
      new ServiceError({
        reason: SEReason.NOT_FOUND,
        field: 'playerId',
        value: playerId,
        message: 'Player does not have an active matchmaking room.',
      }),
    ];
  }

  /**
   * Recomputes bot fillers and OPEN/READY status after create or join changes.
   */
  private recalculateInvite(invite: MatchmakingInvite): MatchmakingInvite {
    if (invite.matchType === MatchType.CUSTOM) {
      invite = this.withCustomPositions(invite);
    }
    const capacity = this.getInviteCapacity(invite);
    const playerSlots = Math.max(capacity - invite.players.length, 0);
    const bots =
      invite.matchType === MatchType.CUSTOM || !invite.allowBots
        ? invite.bots.slice(0, playerSlots)
        : this.createBots(invite.id, playerSlots);
    const participantCount = invite.players.length + bots.length;
    const status =
      participantCount >= capacity ? InviteStatus.READY : InviteStatus.OPEN;

    return {
      ...invite,
      bots,
      status,
      readyAt:
        status === InviteStatus.READY
          ? (invite.readyAt ?? invite.updatedAt)
          : undefined,
    };
  }

  private makeRoomForPlayer(invite: MatchmakingInvite): MatchmakingInvite {
    if (invite.matchType === MatchType.CUSTOM) {
      invite = this.withCustomPositions(invite);
    }
    if (!this.isInviteFull(invite) || invite.bots.length === 0) return invite;

    return {
      ...invite,
      bots: invite.bots.slice(0, -1),
    };
  }

  /** Assigns slots to older Redis rooms and to newly joined players. */
  private withCustomPositions(invite: MatchmakingInvite): MatchmakingInvite {
    const freePositions = new Set(
      Array.from({ length: invite.teamSize * 2 }, (_, position) => position),
    );
    const playerPositions: Record<string, number> = {};
    for (const playerId of invite.players) {
      const position = invite.playerPositions?.[playerId];
      if (position !== undefined && freePositions.delete(position)) {
        playerPositions[playerId] = position;
      }
    }
    const bots = invite.bots.map((bot) => ({
      ...bot,
      position:
        bot.position !== undefined && freePositions.delete(bot.position)
          ? bot.position
          : undefined,
    }));
    const takePosition = () => {
      const position = freePositions.values().next().value;
      if (position !== undefined) freePositions.delete(position);
      return position;
    };
    for (const playerId of invite.players) {
      if (playerPositions[playerId] !== undefined) continue;
      const position = takePosition();
      if (position !== undefined) playerPositions[playerId] = position;
    }
    for (const bot of bots) {
      bot.position ??= takePosition();
    }
    return {
      ...invite,
      bots,
      playerPositions,
      readyPlayerIds: (invite.readyPlayerIds ?? []).filter((playerId) =>
        invite.players.includes(playerId),
      ),
    };
  }

  private async updateCustomInvite(
    previous: MatchmakingInvite,
    next: MatchmakingInvite,
    match?: ActiveMatch,
  ) {
    next.stateVersion = previous.stateVersion + 1;
    const matchEntries = match
      ? [
          {
            key: this.matchKey(match.id),
            expectedValue: null,
            value: JSON.stringify(match),
          },
          ...(await Promise.all(
            previous.players.map(async (playerId) => {
              const key = this.playerMatchKey(playerId);
              return {
                key,
                expectedValue: await this.redisService.get(key),
                value: match.id,
              };
            }),
          )),
        ]
      : [];
    return this.redisService.compareAndSetMany([
      {
        key: this.inviteKey(previous.id),
        expectedValue: JSON.stringify(previous),
        value: JSON.stringify(next),
        ttlS: this.INVITE_TTL_S,
      },
      ...matchEntries,
    ]);
  }

  private customInviteChangedError(inviteId: string) {
    return [
      new ServiceError({
        reason: SEReason.NOT_ALLOWED,
        field: 'inviteId',
        value: inviteId,
        message: 'The room state changed. Please retry.',
      }),
    ];
  }

  private isInviteFull(invite: MatchmakingInvite) {
    return (
      invite.players.length + invite.bots.length >=
      this.getInviteCapacity(invite)
    );
  }

  /**
   * Returns whether another real player can join the room. Bot fillers do not
   * consume a real-player slot because joining replaces one of them.
   */
  private isInviteJoinable(invite: MatchmakingInvite) {
    const acceptsPlayers =
      invite.status === InviteStatus.OPEN ||
      invite.status === InviteStatus.READY;

    return (
      acceptsPlayers && invite.players.length < this.getInviteCapacity(invite)
    );
  }

  private getInviteCapacity(invite: MatchmakingInvite) {
    return invite.matchType === MatchType.CUSTOM
      ? invite.teamSize * 2
      : invite.teamSize;
  }

  private createBots(inviteId: string, amount: number) {
    return Array.from(
      { length: amount },
      (_, index): MatchmakingBotParticipant => {
        const botNumber = index + 1;

        return {
          botId: `${inviteId}:bot:${botNumber}`,
          displayName: `Bot ${botNumber}`,
          isBot: true,
        };
      },
    );
  }

  private resolveTeamSize(body: CreateMatchmakingInviteDto): 1 | 2 {
    // teamSize is given in the body, if not given teamSize of 1 is used
    return body.teamSize ?? 1;
  }

  private resolveGameType(body: CreateMatchmakingInviteDto) {
    return body.gameType ?? 1;
  }

  private resolveAllowBots(body: CreateMatchmakingInviteDto) {
    if (body.matchType === MatchType.CUSTOM) return body.allowBots ?? false;
    if (body.matchType === MatchType.RANDOM) return false;

    return body.allowBots ?? true;
  }

  /**
   * Scans Redis invite keys for the lightweight list endpoint.
   */
  private async getAllInvites() {
    const values = await this.redisService.getValuesByKeyPattern(
      `${this.INVITE_KEY_PREFIX}:*`,
    );

    return Object.values(values)
      .filter((value): value is string => Boolean(value))
      .map((value) => JSON.parse(value) as MatchmakingInvite);
  }

  /**
   * Reads one invite from Redis and returns the standard service error shape if
   * it has expired or never existed.
   */
  private async readInvite(
    inviteId: string,
  ): Promise<IServiceReturn<MatchmakingInvite>> {
    const inviteRaw = await this.redisService.get(this.inviteKey(inviteId));
    if (!inviteRaw) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'inviteId',
            value: inviteId,
            message: 'Matchmaking invite not found.',
          }),
        ],
      ];
    }

    return [JSON.parse(inviteRaw) as MatchmakingInvite, null];
  }

  /**
   * Stores an invite using either the normal invite TTL or a caller-provided TTL.
   */
  private async saveInvite(
    invite: MatchmakingInvite,
    ttlS = this.INVITE_TTL_S,
  ) {
    await this.redisService.set(
      this.inviteKey(invite.id),
      JSON.stringify(invite),
      ttlS,
    );
  }

  private async setPlayerInvite(playerId: string, inviteId: string) {
    await this.redisService.set(
      this.playerInviteKey(playerId),
      inviteId,
      this.INVITE_TTL_S,
    );
  }

  /**
   * Broadcasts invite state to every real player currently attached to it.
   */
  private async notifyInvitePlayers(invite: MatchmakingInvite) {
    const roomDto = await this.toRoomDto(invite);
    await Promise.all(
      invite.players.map((playerId) =>
        this.notifier.inviteUpdated(playerId, roomDto),
      ),
    );
  }

  private inviteKey(inviteId: string) {
    return `${this.INVITE_KEY_PREFIX}:${inviteId}`;
  }

  private playerInviteKey(playerId: string) {
    return `${this.PLAYER_INVITE_KEY_PREFIX}:${playerId}`;
  }

  private inviteJoinLockKey(inviteId: string) {
    return `${this.INVITE_JOIN_LOCK_KEY_PREFIX}:${inviteId}`;
  }

  private queueKey(matchType: MatchType, gameType: number) {
    return `${this.QUEUE_KEY_PREFIX}:${matchType}:${gameType}`;
  }

  private matchKey(matchId: string) {
    return `${this.MATCH_KEY_PREFIX}:${matchId}`;
  }

  private playerMatchKey(playerId: string) {
    return `${this.PLAYER_MATCH_KEY_PREFIX}:${playerId}`;
  }

  private matchLeaderboardLockKey(matchId: string) {
    return `${this.MATCH_LEADERBOARD_LOCK_KEY_PREFIX}:${matchId}`;
  }

  private isBotParticipant(
    participant: MatchmakingParticipant,
  ): participant is MatchmakingBotParticipant {
    return participant.isBot === true;
  }

  private isPlayerParticipant(
    participant: MatchmakingParticipant,
  ): participant is MatchmakingPlayerParticipant {
    return participant.isBot === false;
  }

  /**
   * Maps internal Redis invite state to the public API shape.
   */
  private toInviteDto(invite: MatchmakingInvite): MatchmakingInviteDto {
    if (invite.matchType === MatchType.CUSTOM) {
      invite = this.withCustomPositions(invite);
    }
    return {
      id: invite.id,
      matchType: invite.matchType,
      gameType: invite.gameType,
      status: invite.status,
      ownerPlayerId: invite.ownerPlayerId,
      clanId: invite.clanId,
      roomId: invite.roomId,
      players: invite.players,
      playerPositions: invite.playerPositions,
      readyPlayerIds: invite.readyPlayerIds,
      bots: invite.bots,
      teamSize: invite.teamSize,
      allowBots: invite.allowBots,
      stateVersion: invite.stateVersion,
      createdAt: invite.createdAt,
      updatedAt: invite.updatedAt,
      readyAt: invite.readyAt,
      searchStartedAt: invite.searchStartedAt,
      botOfferCreatedAt: invite.botOfferCreatedAt,
      botOfferExpiresAt: invite.botOfferExpiresAt,
      matchId: invite.matchId,
    };
  }

  private toBotOfferDto(invite: MatchmakingInvite) {
    return {
      roomId: invite.id,
      status: invite.status as
        | InviteStatus.BOT_OFFERED
        | InviteStatus.CANCELLED,
      offeredAt: invite.botOfferCreatedAt!,
      expiresAt: invite.botOfferExpiresAt,
      updatedAt: invite.updatedAt,
    };
  }

  /**
   * Maps internal Redis room state to the compact MQTT room update shape.
   */
  private async toRoomDto(
    invite: MatchmakingInvite,
  ): Promise<MatchmakingRoomDto> {
    if (invite.matchType === MatchType.CUSTOM) {
      invite = this.withCustomPositions(invite);
    }
    const playerMap = await this.getMqttPlayerMap(invite.players);

    return {
      id: invite.id,
      matchType: invite.matchType,
      gameType: invite.gameType,
      status: invite.status,
      ownerPlayerId: invite.ownerPlayerId,
      clanId: invite.clanId,
      players: invite.players.map((playerId) =>
        this.getMappedMqttPlayer(playerMap, playerId),
      ),
      bots: invite.bots,
      playerPositions: invite.playerPositions,
      readyPlayerIds: invite.readyPlayerIds,
      teamSize: invite.teamSize,
      allowBots: invite.allowBots,
      stateVersion: invite.stateVersion,
      createdAt: invite.createdAt,
      updatedAt: invite.updatedAt,
      readyAt: invite.readyAt,
      searchStartedAt: invite.searchStartedAt,
      botOfferCreatedAt: invite.botOfferCreatedAt,
      botOfferExpiresAt: invite.botOfferExpiresAt,
    };
  }

  /**
   * Maps room state to the compact payload used when inviting players into that
   * room.
   */
  private async toRoomInviteDto(
    invite: MatchmakingInvite,
    senderPlayerId: string,
  ): Promise<MatchmakingRoomInviteDto> {
    const playerMap = await this.getMqttPlayerMap([
      invite.ownerPlayerId,
      senderPlayerId,
    ]);

    return {
      id: invite.id,
      matchType: invite.matchType,
      gameType: invite.gameType,
      status: invite.status,
      ownerPlayer: this.getMappedMqttPlayer(playerMap, invite.ownerPlayerId),
      senderPlayer: this.getMappedMqttPlayer(playerMap, senderPlayerId),
      teamSize: invite.teamSize,
      allowBots: invite.allowBots,
      sentAt: new Date().toISOString(),
    };
  }

  /**
   * Maps internal active match state to the public API shape.
   */
  private toMatchDto(match: ActiveMatch): MatchmakingMatchDto {
    return {
      id: match.id,
      matchType: match.matchType,
      gameType: match.gameType,
      status: match.status,
      teamSize: match.teamSize,
      teams: match.teams.map((team) => this.toTeamDto(team)),
      startedAt: match.startedAt,
      readyPlayerIds: match.readyPlayerIds,
      battleStartedAt: match.battleStartedAt,
      finishedAt: match.finishedAt,
      result: match.result,
    };
  }

  /**
   * Maps internal active match state to the compact MQTT shape.
   */
  private async toMqttMatchDto(
    match: ActiveMatch,
  ): Promise<MatchmakingMqttMatchDto> {
    const playerMap = await this.getMqttPlayerMap(this.getRealPlayerIds(match));

    return {
      id: match.id,
      matchType: match.matchType,
      gameType: match.gameType,
      status: match.status,
      teamSize: match.teamSize,
      teams: match.teams.map((team) => this.toMqttTeamDto(team, playerMap)),
      startedAt: match.startedAt,
      readyPlayerIds: match.readyPlayerIds,
      battleStartedAt: match.battleStartedAt,
      finishedAt: match.finishedAt,
      result: match.result,
    };
  }

  private toTeamDto(team: MatchmakingTeam): MatchmakingTeamDto {
    const players: MatchmakingPlayerParticipantDto[] = [];
    const bots: MatchmakingMatchBotParticipantDto[] = [];

    for (const participant of team.participants) {
      if (this.isBotParticipant(participant)) bots.push(participant);
      else if (this.isPlayerParticipant(participant)) players.push(participant);
    }

    return {
      side: team.side,
      clanId: team.clanId,
      players,
      bots,
    };
  }

  private toMqttTeamDto(
    team: MatchmakingTeam,
    playerMap: Map<string, MatchmakingMqttPlayerDto>,
  ): MatchmakingMqttTeamDto {
    const players: MatchmakingMqttPlayerDto[] = [];
    const bots: MatchmakingMatchBotParticipantDto[] = [];

    for (const participant of team.participants) {
      if (this.isBotParticipant(participant)) {
        bots.push(participant);
      } else if (this.isPlayerParticipant(participant)) {
        players.push(this.getMappedMqttPlayer(playerMap, participant.playerId));
      }
    }

    return {
      side: team.side,
      clanId: team.clanId,
      players,
      bots,
    };
  }

  private async getMqttPlayerMap(
    playerIds: string[],
  ): Promise<Map<string, MatchmakingMqttPlayerDto>> {
    const uniquePlayerIds = Array.from(new Set(playerIds));
    const players = await Promise.all(
      uniquePlayerIds.map(async (playerId) => {
        const [player] = await this.playerService.getPlayerById(playerId);
        return this.toMqttPlayerDto(playerId, player);
      }),
    );

    return new Map(players.map((player) => [player.playerId, player]));
  }

  private toMqttPlayerDto(
    playerId: string,
    player: { name?: string; avatar?: AvatarDto | null } | null,
  ): MatchmakingMqttPlayerDto {
    return {
      playerId,
      name: player?.name ?? '',
      avatar: player?.avatar ?? null,
    };
  }

  private getMappedMqttPlayer(
    playerMap: Map<string, MatchmakingMqttPlayerDto>,
    playerId: string,
  ): MatchmakingMqttPlayerDto {
    return playerMap.get(playerId) ?? this.toMqttPlayerDto(playerId, null);
  }
}
