import BoxModule from '../../modules/box.module';
import ClanModule from '../../../clan/modules/clan.module';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import PlayerModule from '../../../player/modules/player.module';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';
import PackageRaceNotifier from '../../../../box/packageRace/packageRace.notifier';
import { envVars } from '../../../../common/service/envHandler/envVars';
import { createStartedBox } from '../../data/packageRace/startedBox';

describe('PackageRaceService.endPackageRaceOnReset() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;
  let raceEnded: jest.SpyInstance;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  beforeEach(async () => {
    service = await BoxModule.getPackageRaceService();
    raceEnded = jest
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

  it('Should end the race with BOX_RESET', async () => {
    const { box_id } = await createStartedBox();

    await service.endPackageRaceOnReset(box_id);

    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.endReason).toBe(PackageRaceEndReason.BOX_RESET);
    expect(raceEnded).toHaveBeenCalledTimes(1);
  });

  it('Should not fail if the box has no package race', async () => {
    const { box_id } = await createStartedBox();
    await boxModel.updateOne({ _id: box_id }, { packageRace: null });

    await expect(
      service.endPackageRaceOnReset(box_id),
    ).resolves.toBeUndefined();
    expect(raceEnded).not.toHaveBeenCalled();
  });
});
