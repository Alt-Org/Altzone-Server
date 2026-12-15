import BoxModule from '../modules/box.module';
import { sessionCleanupFakes } from '../modules/boxCommon';
import ClanModule from '../../clan/modules/clan.module';
import PlayerModule from '../../player/modules/player.module';
import { BoxSessionCleanupService } from '../../../box/sessionCleanup/boxSessionCleanup.service';
import { Environment } from '../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../common/service/envHandler/envVars';
import PackageRaceNotifier from '../../../box/packageRace/packageRace.notifier';
import { SEReason } from '../../../common/service/basicService/SEReason';
import ServiceError from '../../../common/service/basicService/ServiceError';
import { getNonExisting_id } from '../../test_utils/util/getNonExisting_id';
import {
  createBoxSession,
  createMatchHistory,
  historyModel,
  logFileModel,
  resetSessionCleanupFakes,
} from '../data/sessionCleanup/boxSession';

describe('BoxSessionCleanupService.deleteSession() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: BoxSessionCleanupService;
  let raceEnded: jest.SpyInstance;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const { matchmakingService, onlinePlayersService, logFileService } =
    sessionCleanupFakes;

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
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
      historyModel.deleteMany(),
      logFileModel.deleteMany(),
    ]);
  });

  it('Should delete the box and all its players', async () => {
    const [isDeleted, errors] = await service.deleteSession(box_id);

    expect(errors).toBeNull();
    expect(isDeleted).toBe(true);
    expect(await boxModel.findById(box_id)).toBeNull();
    expect(await playerModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should end the active package race', async () => {
    await service.deleteSession(box_id);

    expect(raceEnded).toHaveBeenCalledTimes(1);
  });

  it('Should remove the Redis state, log files and match history of all players including the admin', async () => {
    await service.deleteSession(box_id);

    const allPlayerIds = [...testerIds, adminPlayer_id];
    expect(matchmakingService.removePlayersState).toHaveBeenCalledWith(
      expect.arrayContaining(allPlayerIds),
    );
    expect(onlinePlayersService.removePlayersOnline).toHaveBeenCalledWith(
      expect.arrayContaining(allPlayerIds),
    );
    expect(logFileService.deleteBoxFiles).toHaveBeenCalledWith(box_id);
    expect(matchmakingService.deleteMatchHistoryOfPlayers).toHaveBeenCalledWith(
      expect.arrayContaining(allPlayerIds),
    );
  });

  it('Should delete the box match history from DB', async () => {
    const history = await createMatchHistory(box_id);

    await service.deleteSession(box_id);

    expect(await historyModel.findById(history._id)).toBeNull();
  });

  it('Should return errors and keep the box if the log files could not be deleted', async () => {
    const fileError = new ServiceError({ reason: SEReason.UNEXPECTED });
    logFileService.deleteBoxFiles.mockImplementation(async () => [
      null,
      [fileError],
    ]);

    const [isDeleted, errors] = await service.deleteSession(box_id);

    expect(isDeleted).toBeNull();
    expect(errors).toEqual([fileError]);
    expect(await boxModel.findById(box_id)).not.toBeNull();
  });

  it('Should return NOT_FOUND if the box does not exist', async () => {
    const [isDeleted, errors] =
      await service.deleteSession(getNonExisting_id());

    expect(isDeleted).toBeNull();
    expect(errors).toContainSE_NOT_FOUND();
  });

  it('Should return REQUIRED if the box_id is not provided', async () => {
    const [isDeleted, errors] = await service.deleteSession(undefined);

    expect(isDeleted).toBeNull();
    expect(errors).toContainSE_REQUIRED();
  });
});
