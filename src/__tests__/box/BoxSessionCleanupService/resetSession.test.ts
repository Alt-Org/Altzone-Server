import BoxModule from '../modules/box.module';
import { sessionCleanupFakes } from '../modules/boxCommon';
import ClanModule from '../../clan/modules/clan.module';
import PlayerModule from '../../player/modules/player.module';
import { BoxSessionCleanupService } from '../../../box/sessionCleanup/boxSessionCleanup.service';
import { Environment } from '../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../common/service/envHandler/envVars';
import PackageRaceNotifier from '../../../box/packageRace/packageRace.notifier';
import { PackageRaceStatus } from '../../../box/packageRace/enum/packageRaceStatus.enum';
import { PackageRaceEndReason } from '../../../box/packageRace/enum/packageRaceEndReason.enum';
import ServiceError from '../../../common/service/basicService/ServiceError';
import { SessionStage } from '../../../box/enum/SessionStage.enum';
import { SEReason } from '../../../common/service/basicService/SEReason';
import { getNonExisting_id } from '../../test_utils/util/getNonExisting_id';
import {
  createBoxSession,
  createMatchHistory,
  historyModel,
  logFileModel,
  resetSessionCleanupFakes,
} from '../data/sessionCleanup/boxSession';

describe('BoxSessionCleanupService.resetSession() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: BoxSessionCleanupService;
  let raceEnded: jest.SpyInstance;
  let raceReset: jest.SpyInstance;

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
    raceReset = jest
      .spyOn(PackageRaceNotifier.prototype, 'raceReset')
      .mockImplementation(() => undefined);
    resetSessionCleanupFakes();

    ({ box_id, adminPlayer_id, testerIds } = await createBoxSession());
  });

  afterEach(async () => {
    raceEnded.mockRestore();
    raceReset.mockRestore();
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
      historyModel.deleteMany(),
      logFileModel.deleteMany(),
    ]);
  });

  it('Should return true and return the box to the PREPARING stage', async () => {
    const [isReset, errors] = await service.resetSession(box_id);

    expect(errors).toBeNull();
    expect(isReset).toBe(true);
    const box = await boxModel.findById(box_id).lean();
    expect(box.sessionStage).toBe(SessionStage.PREPARING);
    expect(box.packageRace).toBeNull();
  });

  it('Should end the active package race before removing the session data', async () => {
    let raceWhileRemoving: { status?: string; endReason?: string } = {};
    matchmakingService.removePlayersState.mockImplementation(async () => {
      const box = await boxModel.findById(box_id).lean();
      raceWhileRemoving = box.packageRace;
    });

    await service.resetSession(box_id);

    expect(raceWhileRemoving.status).toBe(PackageRaceStatus.ENDED);
    expect(raceWhileRemoving.endReason).toBe(PackageRaceEndReason.BOX_RESET);
    expect(raceEnded).toHaveBeenCalledTimes(1);
  });

  it('Should publish the PREPARING package race after the reset', async () => {
    await service.resetSession(box_id);

    expect(raceReset).toHaveBeenCalledTimes(1);
    expect(raceReset).toHaveBeenCalledWith(
      expect.objectContaining({
        boxId: box_id,
        status: PackageRaceStatus.PREPARING,
        teams: [],
      }),
    );
  });

  it('Should remove the Redis state of the testers but not of the admin', async () => {
    await service.resetSession(box_id);

    expect(matchmakingService.removePlayersState).toHaveBeenCalledWith(
      expect.arrayContaining(testerIds),
    );
    expect(
      matchmakingService.removePlayersState.mock.calls[0][0],
    ).not.toContain(adminPlayer_id);
    expect(onlinePlayersService.removePlayersOnline).toHaveBeenCalledWith(
      expect.arrayContaining(testerIds),
    );
    expect(
      onlinePlayersService.removePlayersOnline.mock.calls[0][0],
    ).not.toContain(adminPlayer_id);
  });

  it('Should delete the log files of the box from OwnCloud', async () => {
    await service.resetSession(box_id);

    expect(logFileService.deleteBoxFiles).toHaveBeenCalledWith(box_id);
  });

  it('Should delete the match history of the testers', async () => {
    await service.resetSession(box_id);

    expect(matchmakingService.deleteMatchHistoryOfPlayers).toHaveBeenCalledWith(
      expect.arrayContaining(testerIds),
    );
  });

  it('Should delete the box match history and log file records from DB', async () => {
    const history = await createMatchHistory(box_id);
    const otherHistory = await createMatchHistory(null);
    const logFile = await logFileModel.create({
      box_id,
      player_id: testerIds[0],
      battleId: 'battle-1',
      filePath: '/logs/1-1-2026/battle-1/file.log',
    });

    await service.resetSession(box_id);

    expect(await historyModel.findById(history._id)).toBeNull();
    expect(await historyModel.findById(otherHistory._id)).not.toBeNull();
    expect(await logFileModel.findById(logFile._id)).toBeNull();
  });

  it('Should delete the testers but keep the admin player', async () => {
    await service.resetSession(box_id);

    expect(await playerModel.countDocuments({ _id: { $in: testerIds } })).toBe(
      0,
    );
    expect(await playerModel.findById(adminPlayer_id)).not.toBeNull();
  });

  it('Should return errors and keep the session if the log files could not be deleted', async () => {
    const fileError = new ServiceError({
      reason: SEReason.UNEXPECTED,
      message: 'Could not delete the log file',
    });
    logFileService.deleteBoxFiles.mockImplementation(async () => [
      null,
      [fileError],
    ]);

    const [isReset, errors] = await service.resetSession(box_id);

    expect(isReset).toBeNull();
    expect(errors).toEqual([fileError]);
    const box = await boxModel.findById(box_id).lean();
    expect(box.sessionStage).toBe(SessionStage.TESTING);
    expect(await playerModel.countDocuments({ _id: { $in: testerIds } })).toBe(
      2,
    );
    expect(raceReset).not.toHaveBeenCalled();
  });

  it('Should return UNEXPECTED and keep the session if Redis fails', async () => {
    matchmakingService.removePlayersState.mockImplementation(async () => {
      throw new Error('Redis is down');
    });

    const [isReset, errors] = await service.resetSession(box_id);

    expect(isReset).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    const box = await boxModel.findById(box_id).lean();
    expect(box.sessionStage).toBe(SessionStage.TESTING);
    expect(await playerModel.countDocuments({ _id: { $in: testerIds } })).toBe(
      2,
    );
  });

  it('Should reset the session when retried after a failure', async () => {
    logFileService.deleteBoxFiles.mockImplementationOnce(async () => [
      null,
      [new ServiceError({ reason: SEReason.UNEXPECTED })],
    ]);
    await service.resetSession(box_id);

    const [isReset, errors] = await service.resetSession(box_id);

    expect(errors).toBeNull();
    expect(isReset).toBe(true);
    const box = await boxModel.findById(box_id).lean();
    expect(box.sessionStage).toBe(SessionStage.PREPARING);
    expect(matchmakingService.removePlayersState).toHaveBeenLastCalledWith(
      expect.arrayContaining(testerIds),
    );
  });

  it('Should succeed when run again on an already reset box', async () => {
    await service.resetSession(box_id);

    const [isReset, errors] = await service.resetSession(box_id);

    expect(errors).toBeNull();
    expect(isReset).toBe(true);
  });

  it('Should return NOT_FOUND if the box does not exist', async () => {
    const [isReset, errors] = await service.resetSession(getNonExisting_id());

    expect(isReset).toBeNull();
    expect(errors).toContainSE_NOT_FOUND();
  });

  it('Should return REQUIRED if the box_id is not provided', async () => {
    const [isReset, errors] = await service.resetSession(null);

    expect(isReset).toBeNull();
    expect(errors).toContainSE_REQUIRED();
  });
});
