import { PackageRaceService } from '../../../../box/packageRace/packageRace.service';
import { PackageRaceDto } from '../../../../box/packageRace/dto/packageRace.dto';
import { PackageRaceTeamDto } from '../../../../box/packageRace/dto/packageRaceTeam.dto';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { PackageRaceEndReason } from '../../../../box/packageRace/enum/packageRaceEndReason.enum';

describe('PackageRaceService.endIfTargetReached() test suite', () => {
  let service: PackageRaceService;
  let completePackageRace: jest.SpyInstance;

  const endIfTargetReached = (race: PackageRaceDto) =>
    service['endIfTargetReached'](race);

  const team = (
    totalPoints: number,
    targetPoints = 5000,
  ): PackageRaceTeamDto => ({
    teamId: `team-${totalPoints}`,
    name: `team-${totalPoints}`,
    memberCount: 12,
    targetPoints,
    taskPoints: totalPoints,
    battlePoints: 0,
    totalPoints,
    progressPercent: 0,
  });

  const raceOf = (
    teams: PackageRaceTeamDto[],
    status = PackageRaceStatus.ACTIVE,
  ) => ({ boxId: 'box-1', status, teams }) as unknown as PackageRaceDto;

  beforeEach(() => {
    service = new PackageRaceService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    completePackageRace = jest
      .spyOn(service, 'completePackageRace')
      .mockResolvedValue([null, null]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('Should end the race with TARGET_REACHED if a team has passed its target', async () => {
    await endIfTargetReached(raceOf([team(5100), team(100)]));

    expect(completePackageRace).toHaveBeenCalledTimes(1);
    expect(completePackageRace).toHaveBeenCalledWith(
      'box-1',
      PackageRaceEndReason.TARGET_REACHED,
    );
  });

  it('Should end the race if a team has exactly reached its target', async () => {
    await endIfTargetReached(raceOf([team(5000), team(100)]));

    expect(completePackageRace).toHaveBeenCalledTimes(1);
  });

  it('Should not end the race if no team has reached its target', async () => {
    await endIfTargetReached(raceOf([team(4999), team(100)]));

    expect(completePackageRace).not.toHaveBeenCalled();
  });

  it('Should compare each team to its own target', async () => {
    await endIfTargetReached(raceOf([team(4500, 6000), team(4100, 4000)]));

    expect(completePackageRace).toHaveBeenCalledTimes(1);
  });

  it('Should not end the race on a team which target is 0', async () => {
    await endIfTargetReached(raceOf([team(0, 0)]));

    expect(completePackageRace).not.toHaveBeenCalled();
  });

  it('Should not end the race if it has no teams', async () => {
    await endIfTargetReached(raceOf([]));

    expect(completePackageRace).not.toHaveBeenCalled();
  });

  it.each([PackageRaceStatus.ENDED, PackageRaceStatus.PREPARING])(
    'Should not end a %s race even if a team has reached its target',
    async (status) => {
      await endIfTargetReached(raceOf([team(5100)], status));

      expect(completePackageRace).not.toHaveBeenCalled();
    },
  );
});
