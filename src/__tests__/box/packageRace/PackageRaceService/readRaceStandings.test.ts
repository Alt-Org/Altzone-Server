import BoxModule from '../../modules/box.module';
import ClanModule from '../../../clan/modules/clan.module';
import PlayerModule from '../../../player/modules/player.module';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { BoxWithRace } from '../../../../box/packageRace/packageRace.utils';
import ServiceError from '../../../../common/service/basicService/ServiceError';
import { SEReason } from '../../../../common/service/basicService/SEReason';
import { envVars } from '../../../../common/service/envHandler/envVars';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import {
  createNotStartedBox,
  createStartedBox,
  expireRace,
} from '../../data/packageRace/startedBox';

describe('PackageRaceService.readRaceStandings() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const readBox = async (box_id: string) => {
    const [box] = await service['readBoxWithRace'](box_id);
    return box;
  };
  const readRaceStandings = (box: BoxWithRace) =>
    service['readRaceStandings'](box);

  beforeEach(async () => {
    service = await BoxModule.getPackageRaceService();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
    ]);
  });

  it('Should return the live team points of an ACTIVE race', async () => {
    const { box_id, clanIds } = await createStartedBox();
    await clanModel.updateOne({ _id: clanIds[0] }, { points: 300 });

    const [race, errors] = await readRaceStandings(await readBox(box_id));

    expect(errors).toBeNull();
    expect(race.boxId).toBe(box_id);
    expect(race.status).toBe(PackageRaceStatus.ACTIVE);
    expect(race.teams.map((t) => t.taskPoints)).toEqual([300, 20]);
  });

  it('Should return the frozen team points of an ENDED race without reading the clans', async () => {
    const { box_id, clanIds } = await createStartedBox();
    await service.endPackageRace(box_id);
    await clanModel.updateOne({ _id: clanIds[0] }, { points: 300 });
    const readLiveTeamResults = jest.spyOn(
      service as any,
      'readLiveTeamResults',
    );

    const [race, errors] = await readRaceStandings(await readBox(box_id));

    expect(errors).toBeNull();
    expect(race.status).toBe(PackageRaceStatus.ENDED);
    expect(race.teams.map((t) => t.taskPoints)).toEqual([50, 20]);
    expect(readLiveTeamResults).not.toHaveBeenCalled();
  });

  it('Should return a PREPARING race without teams', async () => {
    const box_id = await createNotStartedBox();

    const [race, errors] = await readRaceStandings(await readBox(box_id));

    expect(errors).toBeNull();
    expect(race.status).toBe(PackageRaceStatus.PREPARING);
    expect(race.teams).toEqual([]);
  });

  it('Should not end an ACTIVE race which time limit has expired', async () => {
    const { box_id } = await createStartedBox();
    await expireRace(box_id);

    const [race] = await readRaceStandings(await readBox(box_id));

    expect(race.status).toBe(PackageRaceStatus.ACTIVE);
    const box = await boxModel.findById(box_id).lean();
    expect(box.packageRace.status).toBe(PackageRaceStatus.ACTIVE);
  });

  it('Should return the errors if reading the live team points fails', async () => {
    const { box_id } = await createStartedBox();
    const error = new ServiceError({ reason: SEReason.UNEXPECTED });
    jest
      .spyOn(service as any, 'readLiveTeamResults')
      .mockResolvedValue([null, [error]]);

    const [race, errors] = await readRaceStandings(await readBox(box_id));

    expect(race).toBeNull();
    expect(errors).toEqual([error]);
  });
});
