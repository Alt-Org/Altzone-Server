import { Logger } from '@nestjs/common';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceDto } from '../../../../box/packageRace/dto/packageRace.dto';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import ServiceError from '../../../../common/service/basicService/ServiceError';
import { SEReason } from '../../../../common/service/basicService/SEReason';

describe('PackageRaceService.publishRaceStarted() test suite', () => {
  let service: PackageRaceService;
  let notifier: { raceStarted: jest.Mock };
  let getPackageRace: jest.SpyInstance;

  const race = {
    boxId: 'box-1',
    status: PackageRaceStatus.ACTIVE,
    teams: [{ teamId: 'team-1' }, { teamId: 'team-2' }],
  } as unknown as PackageRaceDto;

  beforeEach(() => {
    notifier = { raceStarted: jest.fn() };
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

  it('Should notify the started package race of the box', async () => {
    await service.publishRaceStarted('box-1');

    expect(getPackageRace).toHaveBeenCalledWith('box-1');
    expect(notifier.raceStarted).toHaveBeenCalledTimes(1);
    expect(notifier.raceStarted).toHaveBeenCalledWith(race);
  });

  it('Should not notify and log a warning if the race is not ACTIVE', async () => {
    getPackageRace.mockResolvedValue([
      { ...race, status: PackageRaceStatus.PREPARING },
      null,
    ]);

    await service.publishRaceStarted('box-1');

    expect(notifier.raceStarted).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
    );
  });

  it('Should not notify and log a warning if the package race could not be read', async () => {
    getPackageRace.mockResolvedValue([
      null,
      [new ServiceError({ reason: SEReason.NOT_FOUND, field: 'box_id' })],
    ]);

    await service.publishRaceStarted('box-1');

    expect(notifier.raceStarted).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
    );
  });

  it('Should not throw and log an error if the notifier fails', async () => {
    const error = new Error('MQTT is down');
    notifier.raceStarted.mockImplementation(() => {
      throw error;
    });

    await expect(service.publishRaceStarted('box-1')).resolves.toBeUndefined();

    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
      error,
    );
  });
});
