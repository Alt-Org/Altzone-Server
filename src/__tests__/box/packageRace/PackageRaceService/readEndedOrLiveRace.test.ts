import BoxModule from '../../modules/box.module';
import ClanModule from '../../../clan/modules/clan.module';
import PlayerModule from '../../../player/modules/player.module';
import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';
import { envVars } from '../../../../common/service/envHandler/envVars';
import { Environment } from '../../../../common/service/envHandler/enum/environment.enum';
import { getNonExisting_id } from '../../../test_utils/util/getNonExisting_id';
import {
  createStartedBox,
  expireRace,
} from '../../data/packageRace/startedBox';

describe('PackageRaceService.readEndedOrLiveRace() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: PackageRaceService;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const readEndedOrLiveRace = (box_id: string) =>
    service['readEndedOrLiveRace'](box_id);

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

  it('Should return the stored result of an ended race', async () => {
    const { box_id, clanIds } = await createStartedBox();
    await service.endPackageRace(box_id);

    const [race, errors] = await readEndedOrLiveRace(box_id);

    expect(errors).toBeNull();
    expect(race.status).toBe(PackageRaceStatus.ENDED);
    expect(race.endReason).toBe(PackageRaceEndReason.ENDED_BY_TEACHER);
    expect(race.winnerTeamId).toBe(clanIds[0].toString());
  });

  it('Should return an ACTIVE race with live team points', async () => {
    const { box_id } = await createStartedBox();

    const [race, errors] = await readEndedOrLiveRace(box_id);

    expect(errors).toBeNull();
    expect(race.status).toBe(PackageRaceStatus.ACTIVE);
    expect(race.teams.map((t) => t.totalPoints)).toEqual([150, 25]);
  });

  it('Should not end an ACTIVE race which time limit has expired', async () => {
    const { box_id } = await createStartedBox();
    await expireRace(box_id);
    const completePackageRace = jest.spyOn(service, 'completePackageRace');

    const [race] = await readEndedOrLiveRace(box_id);

    expect(race.status).toBe(PackageRaceStatus.ACTIVE);
    expect(completePackageRace).not.toHaveBeenCalled();
  });

  it('Should return ServiceError NOT_FOUND if the box does not exist', async () => {
    const [race, errors] = await readEndedOrLiveRace(getNonExisting_id());

    expect(race).toBeNull();
    expect(errors).toContainSE_NOT_FOUND();
  });

  it('Should return ServiceError REQUIRED if the box_id is not provided', async () => {
    const [race, errors] = await readEndedOrLiveRace(undefined);

    expect(race).toBeNull();
    expect(errors).toContainSE_REQUIRED();
  });
});
