import BoxModule from '../../modules/box.module';
import ClanModule from '../../../clan/modules/clan.module';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import PlayerModule from '../../../player/modules/player.module';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';
import PackageRaceNotifier from '../../../../box/packageRace/packageRace.notifier';
import { SEReason } from '../../../../common/service/basicService/SEReason';
import { envVars } from '../../../../common/service/envHandler/envVars';
import {
  createStartedBox,
  defaultTeams,
} from '../../data/packageRace/startedBox';

describe('PackageRaceService.completePackageRace() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;
  let raceEnded: jest.SpyInstance;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const expireRace = (box_id: string) => {
    const endsAt = new Date(Date.now() - 60 * 1000);
    return boxModel
      .updateOne({ _id: box_id }, { 'packageRace.endsAt': endsAt })
      .then(() => endsAt);
  };

  const tiedTeams = () => {
    const [blue, red] = defaultTeams();
    return [
      { ...blue, taskPoints: 100, battlePoints: 50 },
      { ...red, taskPoints: 140, battlePoints: 10 },
    ];
  };

  const targetReachedTeams = () => {
    const [blue, red] = defaultTeams();
    return [
      { ...blue, taskPoints: 5500, battlePoints: 0 },
      { ...red, taskPoints: 20, battlePoints: 5 },
    ];
  };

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

  it('Should let the team with more total points win when ended by teacher', async () => {
    const { box_id, clanIds } = await createStartedBox();

    const [race, errors] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(errors).toBeNull();
    expect(race.status).toBe(PackageRaceStatus.ENDED);
    expect(race.endReason).toBe(PackageRaceEndReason.ENDED_BY_TEACHER);
    expect(race.winnerTeamId).toBe(clanIds[0].toString());
    expect(race.isTie).toBe(false);
    expect(race.endedAt).toBeInstanceOf(Date);
  });

  it('Should produce a tie on equal total points', async () => {
    const { box_id } = await createStartedBox(tiedTeams());

    const [race, errors] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(errors).toBeNull();
    expect(race.winnerTeamId).toBeNull();
    expect(race.isTie).toBe(true);
  });

  it('Should persist the end reason and winner in the box', async () => {
    const { box_id, clanIds } = await createStartedBox();

    await service.completePackageRace(box_id, PackageRaceEndReason.BOX_RESET);

    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ENDED);
    expect(box.packageRace.endReason).toBe(PackageRaceEndReason.BOX_RESET);
    expect(box.packageRace.winner_id.toString()).toBe(clanIds[0].toString());
    expect(box.packageRace.isTie).toBe(false);
    expect(box.packageRace.teams.map((t) => t.taskPoints)).toEqual([50, 20]);
  });

  it('Should end the race with TARGET_REACHED and let the team that reached it win', async () => {
    const { box_id, clanIds } = await createStartedBox(targetReachedTeams());

    const [race, errors] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.TARGET_REACHED,
    );

    expect(errors).toBeNull();
    expect(race.endReason).toBe(PackageRaceEndReason.TARGET_REACHED);
    expect(race.winnerTeamId).toBe(clanIds[0].toString());
  });

  it('Should prefer TARGET_REACHED if a team already reached the target when the teacher ends the race', async () => {
    const { box_id, clanIds } = await createStartedBox(targetReachedTeams());

    const [race] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(race.endReason).toBe(PackageRaceEndReason.TARGET_REACHED);
    expect(race.winnerTeamId).toBe(clanIds[0].toString());
  });

  it('Should prefer TIME_LIMIT_REACHED and end at endsAt if the time already expired when the teacher ends the race', async () => {
    const { box_id } = await createStartedBox();
    const endsAt = await expireRace(box_id);

    const [race] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(race.endReason).toBe(PackageRaceEndReason.TIME_LIMIT_REACHED);
    expect(race.endedAt).toEqual(endsAt);
  });

  it('Should return NOT_ALLOWED and keep the race ACTIVE if TARGET_REACHED is requested but no team reached its target', async () => {
    const { box_id } = await createStartedBox();

    const [race, errors] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.TARGET_REACHED,
    );

    expect(race).toBeNull();
    expect(errors[0].reason).toBe(SEReason.NOT_ALLOWED);
    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ACTIVE);
  });

  it('Should return NOT_ALLOWED if the race has already ended', async () => {
    const { box_id } = await createStartedBox();
    await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    const [race, errors] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.TIME_LIMIT_REACHED,
    );

    expect(race).toBeNull();
    expect(errors[0].reason).toBe(SEReason.NOT_ALLOWED);
  });

  it('Should not change the result once the race has ended', async () => {
    const { box_id, clanIds } = await createStartedBox();
    await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );
    await clanModel.updateOne({ _id: clanIds[1] }, { points: 99999 });

    await service.completePackageRace(
      box_id,
      PackageRaceEndReason.TARGET_REACHED,
    );

    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.endReason).toBe(
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );
    expect(box.packageRace.winner_id.toString()).toBe(clanIds[0].toString());
  });

  it('Should let only one of simultaneous end triggers succeed and notify once', async () => {
    const { box_id } = await createStartedBox();

    const responses = await Promise.all([
      service.completePackageRace(
        box_id,
        PackageRaceEndReason.ENDED_BY_TEACHER,
      ),
      service.completePackageRace(
        box_id,
        PackageRaceEndReason.TIME_LIMIT_REACHED,
      ),
      service.completePackageRace(box_id, PackageRaceEndReason.BOX_RESET),
    ]);

    const succeeded = responses.filter(([race]) => race !== null);
    expect(succeeded).toHaveLength(1);
    expect(raceEnded).toHaveBeenCalledTimes(1);

    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.endReason).toBe(succeeded[0][0].endReason);
  });

  it('Should notify the teams with the ended race', async () => {
    const { box_id } = await createStartedBox();

    const [race] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(raceEnded).toHaveBeenCalledWith(race);
  });

  it('Should still end the race if the notifier fails', async () => {
    const { box_id } = await createStartedBox();
    raceEnded.mockImplementation(() => {
      throw new Error('MQTT is down');
    });

    const [race, errors] = await service.completePackageRace(
      box_id,
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(errors).toBeNull();
    expect(race.status).toBe(PackageRaceStatus.ENDED);
  });
});
