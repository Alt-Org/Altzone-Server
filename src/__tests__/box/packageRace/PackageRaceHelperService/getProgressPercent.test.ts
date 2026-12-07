import { ObjectId } from 'mongodb';
import { PackageRaceHelperService } from '../../../../box/packageRace/packageRaceHelper.service';
import { PackageRaceTeamResult } from '../../../../box/packageRace/packageRace.schema';

describe('PackageRaceHelperService.getProgressPercent() test suite', () => {
  let helperService: PackageRaceHelperService;

  const team = (
    taskPoints: number,
    battlePoints: number,
    targetPoints = 1000,
  ): PackageRaceTeamResult => ({
    team_id: new ObjectId(),
    name: 'blue',
    memberCount: 3,
    targetPoints,
    taskPoints,
    battlePoints,
  });

  beforeEach(() => {
    helperService = new PackageRaceHelperService();
  });

  it('Should calculate the progress from totalPoints / targetPoints', () => {
    expect(helperService.getProgressPercent(team(200, 50))).toBe(25);
  });

  it('Should round the progress down to a whole percentage', () => {
    expect(helperService.getProgressPercent(team(999, 0))).toBe(99);
    expect(helperService.getProgressPercent(team(5, 0))).toBe(0);
  });

  it('Should return 100 when the total points equal the target', () => {
    expect(helperService.getProgressPercent(team(600, 400))).toBe(100);
  });

  it('Should clamp the progress to 100 when the target is exceeded', () => {
    expect(helperService.getProgressPercent(team(1500, 300))).toBe(100);
  });

  it('Should return 0 when there are no points', () => {
    expect(helperService.getProgressPercent(team(0, 0))).toBe(0);
  });

  it('Should return 0 when the team has no target', () => {
    expect(helperService.getProgressPercent(team(100, 0, 0))).toBe(0);
  });

  it('Should treat missing task and battle points as 0', () => {
    const t = team(0, 0);
    delete t.taskPoints;
    delete t.battlePoints;

    expect(helperService.getProgressPercent(t)).toBe(0);
  });
});
