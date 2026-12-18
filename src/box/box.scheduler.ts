import { Injectable } from '@nestjs/common';
import { BoxService } from './box.service';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BoxSessionCleanupService } from './sessionCleanup/boxSessionCleanup.service';

@Injectable()
export class BoxScheduler {
  constructor(
    private readonly boxService: BoxService,
    private readonly sessionCleanup: BoxSessionCleanupService,
  ) {}

  /**
   * Deletes boxes which removal time has expired and resets sessions of boxes which session reset time has expired.
   *
   * The session data is removed from every storage location. A failed cleanup is
   * retried on the next run.
   *
   * @returns A promise that resolves when the operation is complete.
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async resetTestingSessions() {
    const currentTime = new Date();
    const [boxes, boxErrors] =
      await this.boxService.getExpiredBoxes(currentTime);

    if (!boxes || boxErrors) return;

    for (const box of boxes) {
      if (box.boxRemovalTime <= currentTime.getTime()) {
        await this.sessionCleanup.deleteSession(box._id.toString());
        continue;
      }

      if (box.sessionResetTime <= currentTime.getTime())
        await this.sessionCleanup.resetSession(box._id.toString());
    }
  }
}
