import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { PlayerDto } from '../../../player/dto/player.dto';
import { SerializeInterceptor2 } from '../../../common/interceptor/response/SerializeInterceptor2';

describe('PlayerDto daily task serialization', () => {
  const interceptor = new SerializeInterceptor2(PlayerDto);
  const taskFields = [
    '_id',
    'title',
    'type',
    'points',
    'coins',
    'startedAt',
    'amount',
    'amountLeft',
    'timeLimitMinutes',
  ];

  const serializePlayer = async (player: Record<string, unknown>) => {
    const handler = {
      handle: () => of([player, null]),
    } as CallHandler;

    const [serializedPlayer] = (await lastValueFrom(
      interceptor.intercept({} as ExecutionContext, handler) as any,
    )) as [PlayerDto, null];

    return serializedPlayer;
  };

  it('includes the active daily task fields and excludes internal task fields', async () => {
    const task = {
      _id: 'task-id',
      title: { fi: 'Complete a task' },
      type: 'find_the_error',
      points: 10,
      coins: 10,
      startedAt: new Date('2026-12-16T09:39:31.539Z'),
      amount: 1,
      amountLeft: 1,
      timeLimitMinutes: 60,
      player_id: 'player-id',
      clan_id: 'clan-id',
      progress: { key: 'internal-progress' },
      isRewarded: true,
    };

    const player = await serializePlayer({ _id: 'player-id', DailyTask: task });

    expect(player.DailyTask).toBeDefined();
    expect(Object.keys(player.DailyTask)).toEqual(taskFields);
    expect(player.DailyTask).toMatchObject({
      _id: task._id,
      title: task.title,
      type: task.type,
      points: task.points,
      coins: task.coins,
      startedAt: task.startedAt,
      amount: task.amount,
      amountLeft: task.amountLeft,
      timeLimitMinutes: task.timeLimitMinutes,
    });
    expect(player.DailyTask).not.toHaveProperty('player_id');
    expect(player.DailyTask).not.toHaveProperty('clan_id');
    expect(player.DailyTask).not.toHaveProperty('progress');
    expect(player.DailyTask).not.toHaveProperty('isRewarded');
  });

  it('omits DailyTask when no task is included on the player', async () => {
    const player = await serializePlayer({ _id: 'player-id' });

    expect(player.DailyTask).toBeUndefined();
  });
});
