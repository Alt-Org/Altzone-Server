import { ObjectId } from 'mongodb';
import BoxModule from '../modules/box.module';
import ClanModule from '../../clan/modules/clan.module';
import PlayerModule from '../../player/modules/player.module';
import { BoxSessionCleanupService } from '../../../box/sessionCleanup/boxSessionCleanup.service';
import { Environment } from '../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../common/service/envHandler/envVars';
import { getNonExisting_id } from '../../test_utils/util/getNonExisting_id';
import { createBoxSession } from '../data/sessionCleanup/boxSession';

describe('BoxSessionCleanupService.readBox() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: BoxSessionCleanupService;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const readBox = (box_id: string | ObjectId) => service['readBox'](box_id);

  let box_id: string;

  beforeEach(async () => {
    service = await BoxModule.getBoxSessionCleanupService();
    ({ box_id } = await createBoxSession());
  });

  afterEach(async () => {
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
    ]);
  });

  it('Should return the box', async () => {
    const [box, errors] = await readBox(box_id);

    expect(errors).toBeNull();
    expect(box._id.toString()).toBe(box_id);
  });

  it('Should accept the box _id as an ObjectId', async () => {
    const [box, errors] = await readBox(new ObjectId(box_id));

    expect(errors).toBeNull();
    expect(box._id.toString()).toBe(box_id);
  });

  it('Should return NOT_FOUND if the box does not exist', async () => {
    const [box, errors] = await readBox(getNonExisting_id());

    expect(box).toBeNull();
    expect(errors).toContainSE_NOT_FOUND();
  });

  it('Should return REQUIRED with field box_id if the box_id is null', async () => {
    const [box, errors] = await readBox(null);

    expect(box).toBeNull();
    expect(errors).toContainSE_REQUIRED();
    expect(errors[0].field).toBe('box_id');
  });

  it('Should return REQUIRED if the box_id is an empty string', async () => {
    const [box, errors] = await readBox('');

    expect(box).toBeNull();
    expect(errors).toContainSE_REQUIRED();
  });
});
