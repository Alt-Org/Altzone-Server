import { ObjectId } from 'mongodb';
import { PackageRaceHelperService } from '../../../../box/packageRace/packageRaceHelper.service';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';
import { PackageRaceTeamResult } from '../../../../box/packageRace/packageRace.schema';

describe('PackageRaceHelperService.resolveOutcome() test suite', () => {
  let helperService: PackageRaceHelperService;

  const team = (
    taskPoints: number,
    battlePoints: number,
    targetPoints = 5000,
  ): PackageRaceTeamResult => ({
    team_id: new ObjectId(),
    name: `team-${taskPoints}-${battlePoints}`,
    memberCount: 12,
    targetPoints,
    taskPoints,
    battlePoints,
  });

  beforeEach(() => {
    helperService = new PackageRaceHelperService();
  });

  it('Should let the team that reached its target win on TARGET_REACHED', () => {
    const reached = team(4000, 1000);
    const other = team(100, 0);

    const outcome = helperService.resolveOutcome(
      [other, reached],
      PackageRaceEndReason.TARGET_REACHED,
    );

    expect(outcome).toEqual({ winner_id: reached.team_id, isTie: false });
  });

  it('Should let the team that reached its lower target win even with fewer total points', () => {
    const reached = team(4000, 100, 4000);
    const leading = team(4500, 0, 6000);

    const outcome = helperService.resolveOutcome(
      [leading, reached],
      PackageRaceEndReason.TARGET_REACHED,
    );

    expect(outcome.winner_id).toEqual(reached.team_id);
  });

  it('Should let the team with more total points win if both teams reached the target at once', () => {
    const first = team(5000, 20);
    const second = team(5000, 40);

    const outcome = helperService.resolveOutcome(
      [first, second],
      PackageRaceEndReason.TARGET_REACHED,
    );

    expect(outcome.winner_id).toEqual(second.team_id);
  });

  it.each([
    PackageRaceEndReason.TIME_LIMIT_REACHED,
    PackageRaceEndReason.ENDED_BY_TEACHER,
    PackageRaceEndReason.BOX_RESET,
  ])('Should let the team with more total points win on %s', (reason) => {
    const leader = team(50, 100);
    const other = team(20, 5);

    const outcome = helperService.resolveOutcome([other, leader], reason);

    expect(outcome).toEqual({ winner_id: leader.team_id, isTie: false });
  });

  it.each([
    PackageRaceEndReason.TIME_LIMIT_REACHED,
    PackageRaceEndReason.ENDED_BY_TEACHER,
    PackageRaceEndReason.BOX_RESET,
  ])('Should produce a tie on equal total points on %s', (reason) => {
    const outcome = helperService.resolveOutcome(
      [team(100, 50), team(140, 10)],
      reason,
    );

    expect(outcome).toEqual({ winner_id: null, isTie: true });
  });

  it('Should produce a tie if no points were scored', () => {
    const outcome = helperService.resolveOutcome(
      [team(0, 0), team(0, 0)],
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(outcome).toEqual({ winner_id: null, isTie: true });
  });

  it('Should produce a tie if there are no teams', () => {
    const outcome = helperService.resolveOutcome(
      [],
      PackageRaceEndReason.ENDED_BY_TEACHER,
    );

    expect(outcome).toEqual({ winner_id: null, isTie: true });
  });
});
