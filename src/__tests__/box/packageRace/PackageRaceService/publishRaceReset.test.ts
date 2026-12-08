import { Logger } from '@nestjs/common';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceDto } from '../../../../box/packageRace/dto/packageRace.dto';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import PackageRaceNotifier from '../../../../box/packageRace/packageRace.notifier';
import ServiceError from '../../../../common/service/basicService/ServiceError';
import { SEReason } from '../../../../common/service/basicService/SEReason';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../../common/service/envHandler/envVars';
import BoxModule from '../../modules/box.module';
import { createNotStartedBox } from '../../data/packageRace/startedBox';

describe('PackageRaceService.publishRaceReset() test suite', () => {
  let service: PackageRaceService;
  let notifier: { raceReset: jest.Mock };
  let getPackageRace: jest.SpyInstance;

  const race = {
    boxId: 'box-1',
    status: PackageRaceStatus.PREPARING,
    teams: [],
  } as unknown as PackageRaceDto;

  beforeEach(() => {
    notifier = { raceReset: jest.fn() };
    service = new PackageRaceService(
      {} as any,
      {} as any,
      {} as any,
      notifier as any,
    );
    getPackageRace = jest
      .spyOn(service, 'getPackageRace')
      .mockResolvedValue([race, null]);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('Should notify the reset package race of the box', async () => {
    await service.publishRaceReset('box-1');

    expect(getPackageRace).toHaveBeenCalledWith('box-1');
    expect(notifier.raceReset).toHaveBeenCalledTimes(1);
    expect(notifier.raceReset).toHaveBeenCalledWith(race);
  });

  it('Should not notify and log a warning if the package race could not be read', async () => {
    getPackageRace.mockResolvedValue([
      null,
      [new ServiceError({ reason: SEReason.NOT_FOUND, field: 'box_id' })],
    ]);

    await service.publishRaceReset('box-1');

    expect(notifier.raceReset).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
    );
  });

  it('Should not throw and log an error if the notifier fails', async () => {
    const error = new Error('MQTT is down');
    notifier.raceReset.mockImplementation(() => {
      throw error;
    });

    await expect(service.publishRaceReset('box-1')).resolves.toBeUndefined();

    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
      error,
    );
  });
});

describe('PackageRaceService.publishRaceReset() with a reset box test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;
  let raceReset: jest.SpyInstance;

  const boxModel = BoxModule.getBoxModel();

  beforeEach(async () => {
    service = await BoxModule.getPackageRaceService();
    raceReset = jest
      .spyOn(PackageRaceNotifier.prototype, 'raceReset')
      .mockImplementation(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await boxModel.deleteMany();
  });

  it('Should notify a PREPARING race without teams for a reset box', async () => {
    const box_id = await createNotStartedBox();

    await service.publishRaceReset(box_id);

    expect(raceReset).toHaveBeenCalledTimes(1);
    expect(raceReset).toHaveBeenCalledWith(
      expect.objectContaining({
        boxId: box_id,
        status: PackageRaceStatus.PREPARING,
        teams: [],
        serverTime: expect.any(Date),
      }),
    );
  });
});
