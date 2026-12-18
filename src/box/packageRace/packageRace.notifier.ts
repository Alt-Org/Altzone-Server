import { Injectable } from '@nestjs/common';
import { NotificationGroup } from '../../common/service/notificator/enum/NotificationGroup.enum';
import { NotificationResource } from '../../common/service/notificator/enum/NotificationResource.enum';
import { NotificationStatus } from '../../common/service/notificator/enum/NotificationStatus.enum';
import { MqttNotificationType } from '../../common/service/notificator/enum/MqttNotificationType.enum';
import NotificationSender from '../../common/service/notificator/NotificationSender';
import {
  buildMqttNotification,
  MqttNotification,
} from '../../common/service/notificator/type/MqttNotification.type';
import { PackageRaceDto } from './dto/packageRace.dto';

/**
 * The session task that changed the package race score.
 */
export type ScoredSessionTask = {
  type: string;
  teamId: string;
  completedByPlayerId: string;
  points: number;
};

export type PackageRaceScoreUpdatedPayload = {
  sessionTask: ScoredSessionTask;
  packageRace: PackageRaceDto;
};

/**
 * The battle points change of one team caused by a session battle.
 */
export type ScoredBattleTeam = {
  teamId: string;
  playerId: string;
  outcome: 'WIN' | 'LOSS';
  points: number;
};

/**
 * The session battle that changed the package race score.
 */
export type ScoredBattle = {
  matchId: string;
  teams: ScoredBattleTeam[];
};

export type PackageRaceBattleScoreUpdatedPayload = {
  battle: ScoredBattle;
  packageRace: PackageRaceDto;
};

export type PackageRaceEndedPayload = {
  packageRace: PackageRaceDto;
};

export type PackageRaceStartedPayload = {
  packageRace: PackageRaceDto;
};

/**
 * Payload of the box topic.
 * Contains only the package race projection, no player-level information.
 */
export type PackageRaceDisplayPayload = {
  packageRace: PackageRaceDto;
};

@Injectable()
export default class PackageRaceNotifier {
  private readonly resource = NotificationResource.PACKAGE_RACE;
  private readonly topic = 'package_race';

  /**
   * The package race has started together with the box session.
   * Both session teams and the box display are notified.
   *
   * Topics:
   * - /clan/{teamId}/package_race/{boxId}/update
   * - /box/{boxId}/package_race/{boxId}/update
   *
   * @param packageRace the started package race (same as the GET /box/package-race response)
   */
  raceStarted(packageRace: PackageRaceDto) {
    const notification = buildMqttNotification<PackageRaceStartedPayload>(
      this.topic,
      MqttNotificationType.PACKAGE_RACE_STARTED,
      { packageRace },
    );

    this.sendToTeams(packageRace, notification);
    this.sendToBox(packageRace, MqttNotificationType.PACKAGE_RACE_STARTED);
  }

  /**
   * The package race score has changed. Both session teams and the box display
   * are notified so all of them see the current standings.
   *
   * Topics:
   * - /clan/{teamId}/package_race/{boxId}/update (includes the session task)
   * - /box/{boxId}/package_race/{boxId}/update (package race only)
   *
   * @param packageRace the updated package race (same as the GET /box/package-race response)
   * @param sessionTask the session task that changed the score
   */
  scoreUpdated(packageRace: PackageRaceDto, sessionTask: ScoredSessionTask) {
    const notification = buildMqttNotification<PackageRaceScoreUpdatedPayload>(
      this.topic,
      MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
      { sessionTask, packageRace },
    );

    this.sendToTeams(packageRace, notification);
    this.sendToBox(
      packageRace,
      MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
    );
  }

  /**
   * The package race battle points have changed after a session battle.
   * Both session teams and the box display are notified so all of them see the current standings.
   *
   * Topics:
   * - /clan/{teamId}/package_race/{boxId}/update (includes the battle)
   * - /box/{boxId}/package_race/{boxId}/update (package race only)
   *
   * @param packageRace the updated package race (same as the GET /box/package-race response)
   * @param battle the session battle that changed the score
   */
  battleScoreUpdated(packageRace: PackageRaceDto, battle: ScoredBattle) {
    const notification =
      buildMqttNotification<PackageRaceBattleScoreUpdatedPayload>(
        this.topic,
        MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
        { battle, packageRace },
      );

    this.sendToTeams(packageRace, notification);
    this.sendToBox(
      packageRace,
      MqttNotificationType.PACKAGE_RACE_SCORE_UPDATED,
    );
  }

  /**
   * The package race has ended. Both session teams and the box display are notified with the
   * final standings, end reason and the winner (or a tie).
   *
   * Topics:
   * - /clan/{teamId}/package_race/{boxId}/update
   * - /box/{boxId}/package_race/{boxId}/update
   *
   * @param packageRace the ended package race (same as the GET /box/package-race response)
   */
  raceEnded(packageRace: PackageRaceDto) {
    const notification = buildMqttNotification<PackageRaceEndedPayload>(
      this.topic,
      MqttNotificationType.PACKAGE_RACE_ENDED,
      { packageRace },
    );

    this.sendToTeams(packageRace, notification);
    this.sendToBox(packageRace, MqttNotificationType.PACKAGE_RACE_ENDED);
  }

  /**
   * The box session was reset and the package race is back in the PREPARING state.
   * Only the box display is notified (teams are removed by the reset).
   *
   * Topic: /box/{boxId}/package_race/{boxId}/update
   *
   * @param packageRace the PREPARING package race
   */
  raceReset(packageRace: PackageRaceDto) {
    this.sendToBox(packageRace, MqttNotificationType.PACKAGE_RACE_RESET);
  }

  /**
   * Send notification resouce to the package race teams in a Box session.
   *
   * @param packageRace - valid PackageRaceDto object that contains _id of specified box (boxId)
   * @param notification - the notification object
   */
  private sendToTeams(packageRace: PackageRaceDto, notification: object) {
    for (const team of packageRace.teams) {
      NotificationSender.buildNotification()
        .addGroup(NotificationGroup.CLAN, team.teamId)
        .addResource(this.resource, packageRace.boxId)
        .send(NotificationStatus.UPDATE, notification);
    }
  }

  /**
   * Send the package race projection to the box topic.
   *
   * @param packageRace - valid PackageRaceDto object that contains _id of specified box (boxId)
   * @param type - type of the notification
   */
  private sendToBox(packageRace: PackageRaceDto, type: MqttNotificationType) {
    const notification: MqttNotification<PackageRaceDisplayPayload> =
      buildMqttNotification<PackageRaceDisplayPayload>(this.topic, type, {
        packageRace,
      });

    NotificationSender.buildNotification()
      .addGroup(NotificationGroup.BOX, packageRace.boxId)
      .addResource(this.resource, packageRace.boxId)
      .send(NotificationStatus.UPDATE, notification);
  }
}
