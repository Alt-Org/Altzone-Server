/**
 * Enum of groups of players for whom notifications should be sent
 */
export enum NotificationGroup {
  /**
   * Notifications for members of a clan
   */
  CLAN = 'clan',
  /**
   * Player's personal notifications
   */
  PLAYER = 'player',
  /**
   * Notifications for everybody subscribed to a Box session
   */
  BOX = 'box',
  /**
   * All users
   */
  SYSTEM = 'system',
}
