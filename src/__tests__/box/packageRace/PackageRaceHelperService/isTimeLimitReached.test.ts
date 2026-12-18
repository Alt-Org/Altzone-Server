import { PackageRaceHelperService } from '../../../../box/packageRace/packageRaceHelper.service';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { PackageRace } from '../../../../box/packageRace/packageRace.schema';

describe('PackageRaceHelperService.isTimeLimitReached() test suite', () => {
  let helperService: PackageRaceHelperService;

  const now = new Date('2026-11-27T10:45:00.000Z');

  const race = (
    endsAt: Date | null,
    status = PackageRaceStatus.ACTIVE,
  ): PackageRace => ({
    status,
    startedAt: new Date('2026-11-27T10:00:00.000Z'),
    endsAt,
    endedAt: null,
    teams: [],
  });

  beforeEach(() => {
    helperService = new PackageRaceHelperService();
  });

  it('Should return true if the active race has passed its end time', () => {
    const endsAt = new Date(now.getTime() - 1);

    expect(helperService.isTimeLimitReached(race(endsAt), now)).toBe(true);
  });

  it('Should return true at the exact end time', () => {
    expect(helperService.isTimeLimitReached(race(now), now)).toBe(true);
  });

  it('Should return false before the end time', () => {
    const endsAt = new Date(now.getTime() + 1);

    expect(helperService.isTimeLimitReached(race(endsAt), now)).toBe(false);
  });

  it('Should return false for an ENDED race even if its end time has passed', () => {
    const endsAt = new Date(now.getTime() - 1);

    expect(
      helperService.isTimeLimitReached(
        race(endsAt, PackageRaceStatus.ENDED),
        now,
      ),
    ).toBe(false);
  });

  it('Should return false for a PREPARING race', () => {
    expect(
      helperService.isTimeLimitReached(
        race(null, PackageRaceStatus.PREPARING),
        now,
      ),
    ).toBe(false);
  });

  it('Should return false if the race has no end time', () => {
    expect(helperService.isTimeLimitReached(race(null), now)).toBe(false);
  });

  it('Should accept an end time stored as a string', () => {
    const endsAt = new Date(now.getTime() - 1).toISOString();

    expect(
      helperService.isTimeLimitReached(race(endsAt as unknown as Date), now),
    ).toBe(true);
  });

  it('Should use the current time if now is not given', () => {
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + 60 * 1000);

    expect(helperService.isTimeLimitReached(race(past))).toBe(true);
    expect(helperService.isTimeLimitReached(race(future))).toBe(false);
  });
});
