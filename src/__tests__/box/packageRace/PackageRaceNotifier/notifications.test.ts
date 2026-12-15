import MQTTConnector from '../../../../common/service/notificator/MQTTConnector';
import PackageRaceNotifier from '../../../../box/packageRace/packageRace.notifier';
import { PackageRaceDto } from '../../../../box/packageRace/dto/packageRace.dto';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { MqttNotificationType } from '../../../../common/service/notificator/enum/MqttNotificationType.enum';

jest.mock('../../../../common/service/notificator/MQTTConnector', () => ({
  getInstance: jest.fn(),
}));

describe('PackageRaceNotifier notifications', () => {
  let publishMock: jest.Mock;
  let notifier: PackageRaceNotifier;

  const boxTopic = '/box/box-1/package_race/box-1/update';
  const teamTopic = (teamId: string) =>
    `/clan/${teamId}/package_race/box-1/update`;

  const race = {
    boxId: 'box-1',
    status: PackageRaceStatus.ACTIVE,
    startedAt: '2026-11-01T10:00:00.000Z',
    endsAt: '2026-11-01T10:45:00.000Z',
    endedAt: null,
    endReason: null,
    winnerTeamId: null,
    isTie: false,
    serverTime: '2026-11-01T10:15:00.000Z',
    teams: [
      {
        teamId: 'team-1',
        name: 'blue',
        memberCount: 3,
        targetPoints: 1260,
        taskPoints: 40,
        battlePoints: 0,
        totalPoints: 40,
        progressPercent: 3,
      },
      {
        teamId: 'team-2',
        name: 'red',
        memberCount: 2,
        targetPoints: 840,
        taskPoints: 0,
        battlePoints: 30,
        totalPoints: 30,
        progressPercent: 3,
      },
    ],
  } as unknown as PackageRaceDto;

  const preparingRace = {
    ...race,
    status: PackageRaceStatus.PREPARING,
    startedAt: null,
    endsAt: null,
    teams: [],
  } as unknown as PackageRaceDto;

  const sessionTask = {
    type: 'spot_the_glitch',
    teamId: 'team-1',
    completedByPlayerId: 'player-1',
    points: 20,
  };

  const battle = {
    matchId: 'match-1',
    teams: [
      {
        teamId: 'team-1',
        playerId: 'player-1',
        outcome: 'LOSS' as const,
        points: -20,
      },
      {
        teamId: 'team-2',
        playerId: 'player-2',
        outcome: 'WIN' as const,
        points: 30,
      },
    ],
  };

  const publishedTo = (topic: string) =>
    publishMock.mock.calls
      .filter(([t]) => t === topic)
      .map(([, raw]) => JSON.parse(raw));

  beforeEach(() => {
    publishMock = jest.fn().mockResolvedValue(undefined);
    (MQTTConnector.getInstance as jest.Mock).mockReturnValue({
      publish: publishMock,
    });
    notifier = new PackageRaceNotifier();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('box (classroom display) topic', () => {
    it('Should publish a session task score update with only the package race', () => {
      notifier.scoreUpdated(race, sessionTask);

      expect(publishedTo(boxTopic)).toEqual([
        {
          topic: 'package_race',
          type: MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
          payload: { packageRace: JSON.parse(JSON.stringify(race)) },
        },
      ]);
    });

    it('Should publish a battle score update with only the package race', () => {
      notifier.battleScoreUpdated(race, battle);

      expect(publishedTo(boxTopic)).toEqual([
        {
          topic: 'package_race',
          type: MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
          payload: { packageRace: JSON.parse(JSON.stringify(race)) },
        },
      ]);
    });

    it('Should not expose player ids on the box topic', () => {
      notifier.scoreUpdated(race, sessionTask);
      notifier.battleScoreUpdated(race, battle);

      const raw = publishMock.mock.calls
        .filter(([t]) => t === boxTopic)
        .map(([, payload]) => payload)
        .join();
      expect(raw).not.toContain('player-1');
      expect(raw).not.toContain('player-2');
    });

    it('Should publish the start of the race', () => {
      notifier.raceStarted(race);

      expect(publishedTo(boxTopic)).toEqual([
        expect.objectContaining({
          type: MqttNotificationType.PACKAGE_RACE_STARTED,
          payload: { packageRace: JSON.parse(JSON.stringify(race)) },
        }),
      ]);
    });

    it('Should publish the end of the race', () => {
      const endedRace = {
        ...race,
        status: PackageRaceStatus.ENDED,
        winnerTeamId: 'team-2',
      } as unknown as PackageRaceDto;

      notifier.raceEnded(endedRace);

      expect(publishedTo(boxTopic)).toEqual([
        expect.objectContaining({
          type: MqttNotificationType.PACKAGE_RACE_ENDED,
          payload: { packageRace: JSON.parse(JSON.stringify(endedRace)) },
        }),
      ]);
    });

    it('Should publish the reset of the race only to the box topic', () => {
      notifier.raceReset(preparingRace);

      expect(publishMock).toHaveBeenCalledTimes(1);
      expect(publishedTo(boxTopic)).toEqual([
        {
          topic: 'package_race',
          type: MqttNotificationType.PACKAGE_RACE_RESET,
          payload: { packageRace: JSON.parse(JSON.stringify(preparingRace)) },
        },
      ]);
    });

    it('Should scope the box topic to the box of the race', () => {
      notifier.scoreUpdated(
        { ...race, boxId: 'box-2' } as PackageRaceDto,
        sessionTask,
      );

      expect(publishedTo('/box/box-2/package_race/box-2/update')).toHaveLength(
        1,
      );
      expect(publishedTo(boxTopic)).toHaveLength(0);
    });
  });

  describe('team topics', () => {
    it('Should publish the session task score update with the session task to both teams', () => {
      notifier.scoreUpdated(race, sessionTask);

      for (const teamId of ['team-1', 'team-2'])
        expect(publishedTo(teamTopic(teamId))).toEqual([
          {
            topic: 'package_race',
            type: MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
            payload: {
              sessionTask,
              packageRace: JSON.parse(JSON.stringify(race)),
            },
          },
        ]);
    });

    it('Should publish the battle score update with the battle to both teams', () => {
      notifier.battleScoreUpdated(race, battle);

      for (const teamId of ['team-1', 'team-2'])
        expect(publishedTo(teamTopic(teamId))).toEqual([
          expect.objectContaining({
            payload: { battle, packageRace: JSON.parse(JSON.stringify(race)) },
          }),
        ]);
    });

    it('Should publish the start of the race to both teams', () => {
      notifier.raceStarted(race);

      for (const teamId of ['team-1', 'team-2'])
        expect(publishedTo(teamTopic(teamId))).toEqual([
          expect.objectContaining({
            type: MqttNotificationType.PACKAGE_RACE_STARTED,
          }),
        ]);
    });

    it('Should publish each notification once per team and once to the box', () => {
      notifier.raceEnded(race);

      expect(publishMock).toHaveBeenCalledTimes(3);
    });
  });
});
