import BoxModule from '../../modules/box.module';
import ClanModule from '../../../clan/modules/clan.module';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import PlayerModule from '../../../player/modules/player.module';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import PackageRaceNotifier from '../../../../box/packageRace/packageRace.notifier';
import { envVars } from '../../../../common/service/envHandler/envVars';
import {
  createStartedBox,
  expireRace,
} from '../../data/packageRace/startedBox';

describe('PackageRaceService.endExpiredPackageRaces() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  beforeEach(async () => {
    service = await BoxModule.getPackageRaceService();
    jest
      .spyOn(PackageRaceNotifier.prototype, 'raceEnded')
      .mockImplementation(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
    ]);
  });

  it('Should end expired races with TIME_LIMIT_REACHED at their endsAt time', async () => {
    const { box_id, clanIds } = await createStartedBox();
    const endsAt = await expireRace(box_id);

    const endedCount = await service.endExpiredPackageRaces();

    expect(endedCount).toBe(1);
    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ENDED);
    expect(box.packageRace.endReason).toBe(
      PackageRaceEndReason.TIME_LIMIT_REACHED,
    );
    expect(box.packageRace.endedAt).toEqual(endsAt);
    expect(box.packageRace.winner_id.toString()).toBe(clanIds[0].toString());
  });

  it('Should not end races that are still within the time limit', async () => {
    const { box_id } = await createStartedBox();

    const endedCount = await service.endExpiredPackageRaces();

    expect(endedCount).toBe(0);
    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ACTIVE);
  });

  it('Should not touch races that have already ended', async () => {
    const { box_id } = await createStartedBox();
    await service.endPackageRace(box_id);
    await expireRace(box_id);

    const endedCount = await service.endExpiredPackageRaces();

    expect(endedCount).toBe(0);
    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.endReason).toBe(
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );
  });
});
