import { ObjectId } from 'mongodb';
import { PackageRaceHelperService } from '../../../../box/packageRace/packageRaceHelper.service';
import { PackageRaceTeamResult } from '../../../../box/packageRace/packageRace.schema';

describe('PackageRaceHelperService.getTotalPoints() test suite', () => {
  let helperService: PackageRaceHelperService;

  const team: PackageRaceTeamResult = {
    team_id: new ObjectId(),
    name: 'blue',
    memberCount: 13,
    targetPoints: 5460,
    taskPoints: 50,
    battlePoints: 100,
  };

  beforeEach(() => {
    helperService = new PackageRaceHelperService();
  });

  it('Should return the sum of task and battle points', () => {
    expect(helperService.getTotalPoints(team)).toBe(150);
  });

  it('Should not include the target points', () => {
    expect(helperService.getTotalPoints({ ...team, targetPoints: 99999 })).toBe(
      150,
    );
  });

  it('Should return 0 if the team has no points', () => {
    expect(
      helperService.getTotalPoints({ ...team, taskPoints: 0, battlePoints: 0 }),
    ).toBe(0);
  });

  it('Should treat missing task or battle points as 0', () => {
    expect(
      helperService.getTotalPoints({ ...team, taskPoints: undefined }),
    ).toBe(100);
    expect(helperService.getTotalPoints({ ...team, battlePoints: null })).toBe(
      50,
    );
  });
});
