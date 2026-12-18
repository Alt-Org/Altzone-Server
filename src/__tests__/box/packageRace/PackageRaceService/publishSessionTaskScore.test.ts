import { Logger } from '@nestjs/common';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceDto } from '../../../../box/packageRace/dto/packageRace.dto';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { SessionTaskReward } from '../../../../box/packageRace/sessionTask/sessionTaskReward.type';
import ServiceError from '../../../../common/service/basicService/ServiceError';
import { SEReason } from '../../../../common/service/basicService/SEReason';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';
import PackageRaceNotifier from '../../../../box/packageRace/packageRace.notifier';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../../common/service/envHandler/envVars';
import BoxModule from '../../modules/box.module';
import ClanModule from '../../../clan/modules/clan.module';
import {
  createStartedBox,
  defaultTeams,
} from '../../data/packageRace/startedBox';

describe('PackageRaceService.publishSessionTaskScore() test suite', () => {
  let service: PackageRaceService;
  let notifier: { scoreUpdated: jest.Mock };
  let getPackageRace: jest.SpyInstance;

  const reward: SessionTaskReward = {
    boxId: 'box-1',
    teamId: 'team-1',
    completedByPlayerId: 'player-1',
    taskType: 'spot_the_glitch',
    points: 20,
    awarded: true,
    reachedMilestones: [],
  };

  const race = {
    boxId: 'box-1',
    status: PackageRaceStatus.ACTIVE,
    teams: [{ teamId: 'team-1' }, { teamId: 'team-2' }],
  } as unknown as PackageRaceDto;

  beforeEach(() => {
    notifier = { scoreUpdated: jest.fn() };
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

  it('Should read the package race of the rewarded box', async () => {
    await service.publishSessionTaskScore(reward);

    expect(getPackageRace).toHaveBeenCalledTimes(1);
    expect(getPackageRace).toHaveBeenCalledWith('box-1');
  });

  it('Should notify the updated package race with the scored session task', async () => {
    await service.publishSessionTaskScore(reward);

    expect(notifier.scoreUpdated).toHaveBeenCalledTimes(1);
    expect(notifier.scoreUpdated).toHaveBeenCalledWith(race, {
      type: 'spot_the_glitch',
      teamId: 'team-1',
      completedByPlayerId: 'player-1',
      points: 20,
    });
  });

  it('Should not pass reward-only fields to the notifier', async () => {
    await service.publishSessionTaskScore({
      ...reward,
      reachedMilestones: [5460],
    });

    const [, sessionTask] = notifier.scoreUpdated.mock.calls[0];
    expect(sessionTask).not.toHaveProperty('awarded');
    expect(sessionTask).not.toHaveProperty('reachedMilestones');
    expect(sessionTask).not.toHaveProperty('boxId');
  });

  it.each([PackageRaceStatus.ENDED, PackageRaceStatus.PREPARING])(
    'Should not notify if the package race is %s',
    async (status) => {
      getPackageRace.mockResolvedValue([{ ...race, status }, null]);

      await service.publishSessionTaskScore(reward);

      expect(notifier.scoreUpdated).not.toHaveBeenCalled();
    },
  );

  it('Should not notify and log a warning if the package race could not be read', async () => {
    getPackageRace.mockResolvedValue([
      null,
      [new ServiceError({ reason: SEReason.NOT_FOUND, field: 'box_id' })],
    ]);

    await service.publishSessionTaskScore(reward);

    expect(notifier.scoreUpdated).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
    );
  });

  it('Should not throw and log an error if reading the package race fails', async () => {
    const error = new Error('DB is down');
    getPackageRace.mockRejectedValue(error);

    await expect(
      service.publishSessionTaskScore(reward),
    ).resolves.toBeUndefined();

    expect(notifier.scoreUpdated).not.toHaveBeenCalled();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
      error,
    );
  });

  it('Should not throw and log an error if the notifier fails', async () => {
    const error = new Error('MQTT is down');
    notifier.scoreUpdated.mockImplementation(() => {
      throw error;
    });

    await expect(
      service.publishSessionTaskScore(reward),
    ).resolves.toBeUndefined();

    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('box-1'),
      error,
    );
  });
});

describe('PackageRaceService.publishSessionTaskScore() target reached test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;
  let raceEnded: jest.SpyInstance;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();

  const rewardOf = (box_id: string, teamId: string): SessionTaskReward => ({
    boxId: box_id,
    teamId,
    completedByPlayerId: 'player-1',
    taskType: 'spot_the_glitch',
    points: 20,
    awarded: true,
    reachedMilestones: [],
  });

  beforeEach(async () => {
    service = await BoxModule.getPackageRaceService();
    raceEnded = jest
      .spyOn(PackageRaceNotifier.prototype, 'raceEnded')
      .mockImplementation(() => undefined);
    jest
      .spyOn(PackageRaceNotifier.prototype, 'scoreUpdated')
      .mockImplementation(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([boxModel.deleteMany(), clanModel.deleteMany()]);
  });

  it('Should end the race when a scored team reaches its target', async () => {
    const [blue, red] = defaultTeams();
    const { box_id, clanIds } = await createStartedBox([
      { ...blue, taskPoints: 5460, battlePoints: 0 },
      red,
    ]);

    await service.publishSessionTaskScore(
      rewardOf(box_id, clanIds[0].toString()),
    );

    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ENDED);
    expect(box.packageRace.endReason).toBe(PackageRaceEndReason.TARGET_REACHED);
    expect(box.packageRace.winner_id.toString()).toBe(clanIds[0].toString());
    expect(raceEnded).toHaveBeenCalledTimes(1);
  });

  it('Should keep the race ACTIVE if no team has reached its target', async () => {
    const { box_id, clanIds } = await createStartedBox();

    await service.publishSessionTaskScore(
      rewardOf(box_id, clanIds[0].toString()),
    );

    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ACTIVE);
    expect(raceEnded).not.toHaveBeenCalled();
  });
});
