import { PackageRaceHelperService } from '../../../../box/packageRace/packageRaceHelper.service';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';

describe('PackageRaceHelperService.getPreparingRace() test suite', () => {
  let helperService: PackageRaceHelperService;

  beforeEach(() => {
    helperService = new PackageRaceHelperService();
  });

  it('Should return a PREPARING race without times, result and teams', () => {
    expect(helperService.getPreparingRace()).toEqual({
      status: PackageRaceStatus.PREPARING,
      startedAt: null,
      endsAt: null,
      endedAt: null,
      endReason: null,
      winner_id: null,
      isTie: false,
      teams: [],
    });
  });

  it('Should return a new object on every call', () => {
    const first = helperService.getPreparingRace();
    const second = helperService.getPreparingRace();

    first.teams.push({} as any);

    expect(second).not.toBe(first);
    expect(second.teams).toEqual([]);
  });

  it('Should not be time limited', () => {
    const race = helperService.getPreparingRace();

    expect(helperService.isTimeLimitReached(race)).toBe(false);
  });
});
