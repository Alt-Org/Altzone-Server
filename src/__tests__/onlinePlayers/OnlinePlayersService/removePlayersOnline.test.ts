import { OnlinePlayersService } from '../../../onlinePlayers/onlinePlayers.service';
import { RedisService } from '../../../common/service/redis/redis.service';
import OnlinePlayersModule from '../modules/onlinePlayers.module';
import OnlinePlayersCommonModule from '../modules/onlinePlayersCommon.module';
import { CacheKeys } from '../../../common/service/redis/cacheKeys.enum';

describe('OnlinePlayersService.removePlayersOnline() test suite', () => {
  let service: OnlinePlayersService;
  let redisService: RedisService;

  beforeEach(async () => {
    jest.clearAllMocks();
    service = await OnlinePlayersModule.getOnlinePlayersService();
    redisService = (await OnlinePlayersCommonModule.getModule()).get(
      RedisService,
    );
  });

  it('Should remove the online status of every specified player', async () => {
    const deleteSpy = jest.spyOn(redisService, 'delete').mockResolvedValue(1);

    await service.removePlayersOnline(['player-1', 'player-2']);

    expect(deleteSpy).toHaveBeenCalledTimes(2);
    expect(deleteSpy).toHaveBeenCalledWith(
      `${CacheKeys.ONLINE_PLAYERS}:player-1`,
    );
    expect(deleteSpy).toHaveBeenCalledWith(
      `${CacheKeys.ONLINE_PLAYERS}:player-2`,
    );
  });

  it('Should not fail if the players are not online', async () => {
    jest.spyOn(redisService, 'delete').mockResolvedValue(0);

    await expect(
      service.removePlayersOnline(['player-1']),
    ).resolves.toBeUndefined();
  });

  it('Should throw if Redis fails', async () => {
    jest
      .spyOn(redisService, 'delete')
      .mockRejectedValue(new Error('Redis is down'));

    await expect(service.removePlayersOnline(['player-1'])).rejects.toThrow(
      'Redis is down',
    );
  });
});
