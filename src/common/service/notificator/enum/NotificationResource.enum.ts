/**
 * Enum with resources of notifications
 *
 * A resource refers to the resource in the REST architecture
 * and describes what type of notification is coming
 */
export enum NotificationResource {
  /**
   * Notification about daily tasks = player tasks in the API
   */
  DAILY_TASK = 'daily_task',
  /**
   * Notification about voting
   */
  VOTING = 'voting',
  /**
   * Notifications about jukebox
   */
  JUKEBOX = 'jukebox',
  /**
   * Notification about friendships
   */
  FRIENDSHIP = 'friendship',
  /**
   * Notification about inactive rooms
   */
  INACTIVE_ROOM = 'inactive_room',
  /**
   * Notification about clan stock changes
   */
  STOCK = 'stock',
  /**
   * Notification about clan member join/leave events
   */
  MEMBER = 'member',
  /**
   * Notifications about clan metadata changes
   */
  CLAN = 'clan',
  /**
   * Notification about soulhome activation & deactivation and layout changes
   */
  SOULHOME = 'soulhome',
  /**
   * Notification about clan rules changes
   */
  RULES = 'rules',
  /**
   * Notification about the package race of a box testing session
   */
  PACKAGE_RACE = 'package_race',
  
  /**
   * Notification about the account deletion
   */
  ACCOUNT = 'account',
}
