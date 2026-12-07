import { Expose, Type } from 'class-transformer';
import { PackageRaceStatus } from '../enum/packageRaceStatus.enum';
import { PackageRaceEndReason } from '../enum/packageRaceEndReason.enum';
import { PackageRaceTeamDto } from './packageRaceTeam.dto';

export class PackageRaceDto {
  /**
   * _id of the box the package race belongs to
   *
   * @example "68189c8ce6eda712552911b9"
   */
  @Expose()
  boxId: string;

  /**
   * Status of the package race
   *
   * @example "ACTIVE"
   */
  @Expose()
  status: PackageRaceStatus;

  /**
   * When the package race was started, null while the package race is PREPARING
   */
  @Expose()
  startedAt: Date | null;

  /**
   * When the package race is scheduled to end (45 minutes after the start), null while the package race is PREPARING
   */
  @Expose()
  endsAt: Date | null;

  /**
   * When the race was ended, null while the package race is not ENDED
   */
  @Expose()
  endedAt: Date | null;

  /**
   * Why the package race was ended, null while the package race is not ENDED
   *
   * @example "TARGET_REACHED"
   */
  @Expose()
  endReason: PackageRaceEndReason | null;

  /**
   * _id of the team that won the package race.
   * Null while the package race is not ENDED or if it ended in a tie.
   *
   * @example "68189c8ce6eda712552911b9"
   */
  @Expose()
  winnerTeamId: string | null;

  /**
   * Whether the ended package race is a tie (both teams have equal total points).
   * Always false while the package race is not ENDED.
   *
   * @example false
   */
  @Expose()
  isTie: boolean;

  /**
   * Server time when the package race state was started.
   * The remaining time can be calculated as endsAt - serverTime.
   */
  @Expose()
  serverTime: Date;

  /**
   * Teams of the package race, empty while the package race is PREPARING
   */
  @Expose()
  @Type(() => PackageRaceTeamDto)
  teams: PackageRaceTeamDto[];
}
