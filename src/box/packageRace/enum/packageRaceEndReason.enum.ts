/**
 * Reason why package race was ended.
 * Note: Teacher refers to Box session's group admin.
 */
export enum PackageRaceEndReason {
  TARGET_REACHED = 'TARGET_REACHED',
  TIME_LIMIT_REACHED = 'TIME_LIMIT_REACHED',
  ENDED_BY_TEACHER = 'ENDED_BY_TEACHER',
  BOX_RESET = 'BOX_RESET',
}
