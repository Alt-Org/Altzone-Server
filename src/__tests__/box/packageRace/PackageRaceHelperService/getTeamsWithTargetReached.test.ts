import { ObjectId } from 'mongodb';
import { PackageRaceHelperService } from '../../../../box/packageRace/packageRaceHelper.service';
import { PackageRaceTeamResult } from '../../../../box/packageRace/packageRace.schema';

describe('PackageRaceHelperService.getTeamsWithTargetReached() test suite', () => {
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

  it('Should return the team which total points exceed its target', () => {
    const reached = team(4000, 1500);
    const other = team(100, 0);

    expect(helperService.getTeamsWithTargetReached([other, reached])).toEqual([
      reached,
    ]);
  });

  it('Should count a team which total points are exactly its target', () => {
    const reached = team(4000, 1000);

    expect(helperService.getTeamsWithTargetReached([reached])).toEqual([
      reached,
    ]);
  });

  it('Should not return a team which total points are one below its target', () => {
    expect(helperService.getTeamsWithTargetReached([team(4000, 999)])).toEqual(
      [],
    );
  });

  it('Should count both task and battle points towards the target', () => {
    const onlyTasks = team(5000, 0);
    const onlyBattles = team(0, 5000);

    expect(
      helperService.getTeamsWithTargetReached([onlyTasks, onlyBattles]),
    ).toEqual([onlyTasks, onlyBattles]);
  });

  it('Should compare each team to its own target', () => {
    const lowTarget = team(4100, 0, 4000);
    const highTarget = team(4500, 0, 6000);

    expect(
      helperService.getTeamsWithTargetReached([lowTarget, highTarget]),
    ).toEqual([lowTarget]);
  });

  it('Should return all teams that have reached their target in the given order', () => {
    const first = team(5000, 20);
    const second = team(5000, 40);

    expect(helperService.getTeamsWithTargetReached([second, first])).toEqual([
      second,
      first,
    ]);
  });

  it('Should never count a team which target is 0', () => {
    expect(helperService.getTeamsWithTargetReached([team(0, 0, 0)])).toEqual(
      [],
    );
  });

  it('Should return an empty array if teams is empty, null or undefined', () => {
    expect(helperService.getTeamsWithTargetReached([])).toEqual([]);
    expect(helperService.getTeamsWithTargetReached(null)).toEqual([]);
    expect(helperService.getTeamsWithTargetReached(undefined)).toEqual([]);
  });
});
