import { Injectable } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { PackageRace } from './packageRace.schema';
import { PackageRaceDto } from './dto/packageRace.dto';
import { PackageRaceTeamDto } from './dto/packageRaceTeam.dto';
import { PackageRaceTeamResult } from './packageRace.schema';
import { PackageRaceEndReason } from './enum/packageRaceEndReason.enum';
import { PackageRaceStatus } from './enum/packageRaceStatus.enum';

/**
 * Final result of an ended package race.
 */
export type PackageRaceOutcome = {
  winner_id: ObjectId | null;
  isTie: boolean;
};

@Injectable()
export class PackageRaceHelperService {
  constructor() {}

  /**
   * Transforms package race data into a valid PackageRaceDto response object.
   *
   * @param box_id _id of the box the package race belongs to.
   * @param race the package race in the box session.
   * @param teams the teams partecipating in the package race in the same box session.
   * @returns a PackageRaceDto object.
   */
  toPackageRaceDto(
    box_id: string,
    race: PackageRace,
    teams: PackageRaceTeamResult[],
  ): PackageRaceDto {
    return {
      boxId: box_id.toString(),
      status: race.status,
      startedAt: race.startedAt,
      endsAt: race.endsAt,
      endedAt: race.endedAt ?? null,
      endReason: race.endReason ?? null,
      winnerTeamId: race.winner_id ? race.winner_id.toString() : null,
      isTie: race.isTie ?? false,
      serverTime: new Date(),
      teams: (teams ?? []).map(
        (team): PackageRaceTeamDto => ({
          teamId: team.team_id.toString(),
          name: team.name,
          memberCount: team.memberCount,
          targetPoints: team.targetPoints,
          taskPoints: team.taskPoints,
          battlePoints: team.battlePoints,
          totalPoints: this.getTotalPoints(team),
          progressPercent: this.getProgressPercent(team),
        }),
      ),
    };
  }

  /**
   * Progress of the team towards its target for the progress bar.
   *
   * @param team the package race team
   * @returns totalPoints / targetPoints as a whole percentage rounded down, clamped to 0-100.
   * 0 if the team has no target.
   */
  getProgressPercent(team: PackageRaceTeamResult): number {
    if (!team.targetPoints || team.targetPoints <= 0) return 0;

    const percent = Math.floor(
      (this.getTotalPoints(team) / team.targetPoints) * 100,
    );
    return Math.min(100, Math.max(0, percent));
  }

  /**
   * Package race of a box which session is not started yet.
   *
   * @returns a PREPARING package race without times and teams.
   */
  getPreparingRace(): PackageRace {
    return {
      status: PackageRaceStatus.PREPARING,
      startedAt: null,
      endsAt: null,
      endedAt: null,
      endReason: null,
      winner_id: null,
      isTie: false,
      teams: [],
    };
  }

  /**
   * Total package race points of the team.
   *
   * @param team the package race team
   * @returns sum of the task and battle points.
   */
  getTotalPoints(team: PackageRaceTeamResult): number {
    return (team.taskPoints ?? 0) + (team.battlePoints ?? 0);
  }

  /**
   * Returns the teams which total points have reached their fixed target.
   *
   * @param teams the package race teams
   * @returns teams that have reached their target.
   */
  getTeamsWithTargetReached(
    teams: PackageRaceTeamResult[],
  ): PackageRaceTeamResult[] {
    return (teams ?? []).filter(
      (team) =>
        team.targetPoints > 0 && this.getTotalPoints(team) >= team.targetPoints,
    );
  }

  /**
   * Checks whether the ACTIVE package race has exceeded its maximum duration.
   *
   * @param race the package race
   * @param now current time
   * @returns true if the race is ACTIVE and its scheduled end time has passed.
   */
  isTimeLimitReached(race: PackageRace, now: Date = new Date()): boolean {
    if (race.status !== PackageRaceStatus.ACTIVE || !race.endsAt) return false;
    return new Date(race.endsAt).getTime() <= now.getTime();
  }

  /**
   * Resolves the winner of the package race.
   * Equal total points between the leading teams produce a tie.
   *
   * @param teams final standings of the race teams
   * @param reason why the race ended
   * @returns the winner team _id or a tie.
   */
  resolveOutcome(
    teams: PackageRaceTeamResult[],
    reason: PackageRaceEndReason,
  ): PackageRaceOutcome {
    const targetReachedTeams = this.getTeamsWithTargetReached(teams);
    const candidates =
      reason === PackageRaceEndReason.TARGET_REACHED &&
      targetReachedTeams.length > 0
        ? targetReachedTeams
        : (teams ?? []);

    if (candidates.length === 0) return { winner_id: null, isTie: true };

    const sorted = [...candidates].sort(
      (a, b) => this.getTotalPoints(b) - this.getTotalPoints(a),
    );
    const [leader, runnerUp] = sorted;

    if (
      runnerUp &&
      this.getTotalPoints(runnerUp) === this.getTotalPoints(leader)
    )
      return { winner_id: null, isTie: true };

    return {
      winner_id: new ObjectId(leader.team_id.toString()),
      isTie: false,
    };
  }
}
