import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ObjectId } from 'mongodb';
import { BoxService } from '../box.service';
import { BoxDocument } from '../schemas/box.schema';
import { PackageRaceService } from '../packageRace/packageRace.service';
import { MatchmakingService } from '../../matchmaking/matchmaking.service';
import { OnlinePlayersService } from '../../onlinePlayers/onlinePlayers.service';
import { LogFileService } from '../../gameAnalytics/logFile.service';
import { Player } from '../../player/schemas/player.schema';
import { IServiceReturn } from '../../common/service/basicService/IService';
import ServiceError from '../../common/service/basicService/ServiceError';
import { SEReason } from '../../common/service/basicService/SEReason';

@Injectable()
export class BoxSessionCleanupService {
  constructor(
    @InjectModel(Player.name) private readonly playerModel: Model<Player>,
    private readonly boxService: BoxService,
    private readonly packageRaceService: PackageRaceService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private get matchmakingService(): MatchmakingService {
    return this.moduleRef.get(MatchmakingService, { strict: false });
  }

  private get onlinePlayersService(): OnlinePlayersService {
    return this.moduleRef.get(OnlinePlayersService, { strict: false });
  }

  private get logFileService(): LogFileService {
    return this.moduleRef.get(LogFileService, { strict: false });
  }

  /**
   * Resets the box testing session.
   *
   * The active package race is ended, all session data is removed from every
   * storage location and the box is returned to the PREPARING stage.
   * Only the box, group admin, admin player and profile and the testers' feedback are kept.
   *
   * @param box_id _id of the box to reset
   * @returns true if the session was reset or ServiceErrors.
   */
  async resetSession(box_id: string | ObjectId): Promise<IServiceReturn<true>> {
    const [box, boxErrors] = await this.readBox(box_id);
    if (boxErrors) return [null, boxErrors];
    const parsed_id = box._id.toString();

    const [, cleanupErrors] = await this.removeSessionDataOutsideMongo(
      parsed_id,
      box.adminPlayer_id?.toString(),
    );
    if (cleanupErrors) return [null, cleanupErrors];

    const [, resetErrors] = await this.boxService.reset(parsed_id);
    if (resetErrors) return [null, resetErrors];

    await this.packageRaceService.publishRaceReset(parsed_id);

    return [true, null];
  }

  /**
   * Deletes the box, its group admin and all session data from every storage location.
   * The active package race is ended first. The testers' feedback is kept.
   *
   * @param box_id _id of the box to delete
   * @returns true if the box was deleted or ServiceErrors.
   */
  async deleteSession(
    box_id: string | ObjectId,
  ): Promise<IServiceReturn<true>> {
    const [box, boxErrors] = await this.readBox(box_id);
    if (boxErrors) return [null, boxErrors];
    const parsed_id = box._id.toString();

    const [, cleanupErrors] = await this.removeSessionDataOutsideMongo(
      parsed_id,
      null,
    );
    if (cleanupErrors) return [null, cleanupErrors];

    const [, deleteErrors] = await this.boxService.deleteBox(parsed_id);
    if (deleteErrors) return [null, deleteErrors];

    return [true, null];
  }

  /**
   * Ends the package race and removes the TESTING_SESSION data outside MongoDB:
   * - matchmaking state and online status of the players in Redis
   * - game analytics log files in OwnCloud
   * - matchmaking history of the players' matches
   *
   * @param box_id _id of the box
   * @param keptPlayer_id _id of the player whose data is kept (the box admin on reset), null to remove all
   * @returns true on success or ServiceErrors.
   */
  private async removeSessionDataOutsideMongo(
    box_id: string,
    keptPlayer_id: string | null,
  ): Promise<IServiceReturn<true>> {
    await this.packageRaceService.endPackageRaceOnReset(box_id);

    const [playerIds, playerErrors] = await this.readPlayerIds(
      box_id,
      keptPlayer_id,
    );
    if (playerErrors) return [null, playerErrors];

    try {
      await this.matchmakingService.removePlayersState(playerIds);
      await this.onlinePlayersService.removePlayersOnline(playerIds);

      const [, fileErrors] = await this.logFileService.deleteBoxFiles(box_id);
      if (fileErrors) return [null, fileErrors];

      const [, historyErrors] =
        await this.matchmakingService.deleteMatchHistoryOfPlayers(playerIds);
      if (historyErrors) return [null, historyErrors];
    } catch (error) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.UNEXPECTED,
            field: 'box_id',
            value: box_id,
            message: 'Could not remove the session data from all storages',
            additional: (error as Error)?.message ?? null,
          }),
        ],
      ];
    }

    return [true, null];
  }

  /**
   * Reads the _ids of the box players.
   *
   * @param box_id _id of the box
   * @param keptPlayer_id _id of the player to exclude
   * @returns the player _ids or ServiceErrors.
   */
  private async readPlayerIds(
    box_id: string,
    keptPlayer_id: string | null,
  ): Promise<IServiceReturn<string[]>> {
    try {
      const players = await this.playerModel
        .find({ box_id }, { _id: 1 })
        .lean<{ _id: unknown }[]>()
        .exec();

      const playerIds = players
        .map((player) => String(player._id))
        .filter((player_id) => player_id !== keptPlayer_id);

      return [playerIds, null];
    } catch (error) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.UNEXPECTED,
            field: 'box_id',
            value: box_id,
            message: 'Could not read the box players',
            additional: (error as Error)?.message ?? null,
          }),
        ],
      ];
    }
  }

  /**
   * Reads the box.
   *
   * @param box_id _id of the box
   * @returns the box or ServiceErrors.
   */
  private async readBox(
    box_id: string | ObjectId,
  ): Promise<IServiceReturn<BoxDocument>> {
    if (!box_id)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'box_id',
            value: box_id?.toString(),
            message: 'Parameter box_id is required',
          }),
        ],
      ];

    return this.boxService.readOneById(box_id.toString());
  }
}
