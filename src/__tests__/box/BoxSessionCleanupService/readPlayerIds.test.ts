import BoxModule from '../modules/box.module';
import ClanModule from '../../clan/modules/clan.module';
import PlayerModule from '../../player/modules/player.module';
import { BoxSessionCleanupService } from '../../../box/sessionCleanup/boxSessionCleanup.service';
import { Environment } from '../../../common/service/envHandler/enum/environment.enum';
import { envVars } from '../../../common/service/envHandler/envVars';
import { getNonExisting_id } from '../../test_utils/util/getNonExisting_id';
import {
  createBoxPlayer,
  createBoxSession,
} from '../data/sessionCleanup/boxSession';

describe('BoxSessionCleanupService.readPlayerIds() test suite', () => {
  process.env.ENVIRONMENT = Environment.TESTING_SESSION;
  envVars.ENVIRONMENT = Environment.TESTING_SESSION;

  let service: BoxSessionCleanupService;

  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();
  const playerModel = PlayerModule.getPlayerModel();

  const readPlayerIds = (box_id: string, keptPlayer_id: string | null) =>
    service['readPlayerIds'](box_id, keptPlayer_id);

  let box_id: string;
  let adminPlayer_id: string;
  let testerIds: string[];

  beforeEach(async () => {
    service = await BoxModule.getBoxSessionCleanupService();
    ({ box_id, adminPlayer_id, testerIds } = await createBoxSession());
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      boxModel.deleteMany(),
      clanModel.deleteMany(),
      playerModel.deleteMany(),
    ]);
  });

  it('Should return the _ids of all box players if no player is kept', async () => {
    const [playerIds, errors] = await readPlayerIds(box_id, null);

    expect(errors).toBeNull();
    expect(playerIds).toHaveLength(3);
    expect(playerIds).toEqual(
      expect.arrayContaining([...testerIds, adminPlayer_id]),
    );
  });

  it('Should exclude the kept player', async () => {
    const [playerIds] = await readPlayerIds(box_id, adminPlayer_id);

    expect(playerIds).toHaveLength(2);
    expect(playerIds).toEqual(expect.arrayContaining(testerIds));
  });

  it('Should return the _ids as strings', async () => {
    const [playerIds] = await readPlayerIds(box_id, null);

    for (const player_id of playerIds) expect(typeof player_id).toBe('string');
  });

  it('Should not return players of other boxes', async () => {
    const otherPlayer_id = await createBoxPlayer(getNonExisting_id());

    const [playerIds] = await readPlayerIds(box_id, null);

    expect(playerIds).not.toContain(otherPlayer_id);
  });

  it('Should return an empty array if the box has no players', async () => {
    const [playerIds, errors] = await readPlayerIds(getNonExisting_id(), null);

    expect(errors).toBeNull();
    expect(playerIds).toEqual([]);
  });

  it('Should return UNEXPECTED if the players could not be read', async () => {
    jest.spyOn(service['playerModel'], 'find').mockImplementationOnce(() => {
      throw new Error('DB is down');
    });

    const [playerIds, errors] = await readPlayerIds(box_id, null);

    expect(playerIds).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(errors[0].field).toBe('box_id');
    expect(errors[0].additional).toBe('DB is down');
  });
});
