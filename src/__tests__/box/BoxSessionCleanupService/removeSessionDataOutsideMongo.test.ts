import BoxModule from '../modules/box.module';
import { sessionCleanupFakes } from '../modules/boxCommon';
import ClanModule from '../../clan/modules/clan.module';
import PlayerModule from '../../player/modules/player.module';
import { BoxSessionCleanupService } from '../../../box/sessionCleanup/boxSessionCleanup.service';
import { Environment } from '../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../common/service/envHandler/envVars';
import PackageRaceNotifier from '../../../box/packageRace/packageRace.notifier';
import { PackageRaceStatus } from '../../../box/packageRace/enum/packageRaceStatus.enum';
import { SessionStage } from '../../../box/enum/SessionStage.enum';
import ServiceError from '../../../common/service/basicService/ServiceError';
import { SEReason } from '../../../common/service/basicService/SEReason';
import {
  createBoxSession,
  createMatchHistory,
  historyModel,
  logFileModel,
  resetSessionCleanupFakes,
} from '../data/sessionCleanup/boxSession';

describe('BoxSessionCleanupService.removeSessionDataOutsideMongo() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: BoxSessionCleanupService;
  let raceEnded: jest.SpyInstance;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const { matchmakingService, onlinePlayersService, logFileService } =
    sessionCleanupFakes;

  const removeSessionDataOutsideMongo = (
    box_id: string,
    keptPlayer_id: string | null,
  ) => service['removeSessionDataOutsideMongo'](box_id, keptPlayer_id);

  let box_id: string;
  let adminPlayer_id: string;
  let testerIds: string[];

  beforeEach(async () => {
    service = await BoxModule.getBoxSessionCleanupService();
    raceEnded = jest
      .spyOn(PackageRaceNotifier.prototype, 'raceEnded')
      .mockImplementation(() => undefined);
    resetSessionCleanupFakes();

    ({ box_id, adminPlayer_id, testerIds } = await createBoxSession());
  });

  afterEach(async () => {
    raceEnded.mockRestore();
    jest.restoreAllMocks();
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
      historyModel.deleteMany(),
      logFileModel.deleteMany(),
    ]);
  });

  it('Should return true if the data was removed from all storages', async () => {
    const [isRemoved, errors] = await removeSessionDataOutsideMongo(
      box_id,
      null,
    );

    expect(errors).toBeNull();
    expect(isRemoved).toBe(true);
  });

  it('Should end the package race before removing any data', async () => {
    let raceStatusWhileRemoving: string;
    matchmakingService.removePlayersState.mockImplementation(async () => {
      const box = await boxModel.findById(box_id).lean();
      raceStatusWhileRemoving = box.packageRace.status;
    });

    await removeSessionDataOutsideMongo(box_id, null);

    expect(raceStatusWhileRemoving).toBe(PackageRaceStatus.ENDED);
    expect(raceEnded).toHaveBeenCalledTimes(1);
  });

  it('Should remove the data of the box players except the kept player', async () => {
    await removeSessionDataOutsideMongo(box_id, adminPlayer_id);

    for (const fake of [
      matchmakingService.removePlayersState,
      onlinePlayersService.removePlayersOnline,
      matchmakingService.deleteMatchHistoryOfPlayers,
    ]) {
      const playerIds = fake.mock.calls[0][0] as string[];
      expect(playerIds).toEqual(expect.arrayContaining(testerIds));
      expect(playerIds).not.toContain(adminPlayer_id);
    }
  });

  it('Should remove the data of all box players if no player is kept', async () => {
    await removeSessionDataOutsideMongo(box_id, null);

    expect(matchmakingService.removePlayersState).toHaveBeenCalledWith(
      expect.arrayContaining([...testerIds, adminPlayer_id]),
    );
  });

  it('Should delete the log files of the box', async () => {
    await removeSessionDataOutsideMongo(box_id, null);

    expect(logFileService.deleteBoxFiles).toHaveBeenCalledWith(box_id);
  });

  it('Should return the log file errors and not delete the match history', async () => {
    const fileError = new ServiceError({ reason: SEReason.UNEXPECTED });
    logFileService.deleteBoxFiles.mockImplementation(async () => [
      null,
      [fileError],
    ]);

    const [isRemoved, errors] = await removeSessionDataOutsideMongo(
      box_id,
      null,
    );

    expect(isRemoved).toBeNull();
    expect(errors).toEqual([fileError]);
    expect(
      matchmakingService.deleteMatchHistoryOfPlayers,
    ).not.toHaveBeenCalled();
  });

  it('Should return the match history errors', async () => {
    const historyError = new ServiceError({ reason: SEReason.UNEXPECTED });
    matchmakingService.deleteMatchHistoryOfPlayers.mockImplementation(
      async () => [null, [historyError]],
    );

    const [isRemoved, errors] = await removeSessionDataOutsideMongo(
      box_id,
      null,
    );

    expect(isRemoved).toBeNull();
    expect(errors).toEqual([historyError]);
  });

  it('Should return UNEXPECTED with the cause if a storage throws', async () => {
    onlinePlayersService.removePlayersOnline.mockImplementation(async () => {
      throw new Error('Redis is down');
    });

    const [isRemoved, errors] = await removeSessionDataOutsideMongo(
      box_id,
      null,
    );

    expect(isRemoved).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(errors[0].additional).toBe('Redis is down');
    expect(logFileService.deleteBoxFiles).not.toHaveBeenCalled();
  });

  it('Should return the errors if the box players could not be read', async () => {
    jest.spyOn(service['playerModel'], 'find').mockImplementationOnce(() => {
      throw new Error('DB is down');
    });

    const [isRemoved, errors] = await removeSessionDataOutsideMongo(
      box_id,
      null,
    );

    expect(isRemoved).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(matchmakingService.removePlayersState).not.toHaveBeenCalled();
  });

  it('Should not remove any MongoDB session data', async () => {
    const history = await createMatchHistory(box_id);

    await removeSessionDataOutsideMongo(box_id, null);

    const box = await boxModel.findById(box_id).lean();
    expect(box.sessionStage).toBe(SessionStage.TESTING);
    expect(await playerModel.countDocuments({ box_id })).toBe(3);
    expect(await historyModel.findById(history._id)).not.toBeNull();
  });
});
