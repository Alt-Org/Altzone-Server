import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PackageRaceService } from './packageRace.service';

@Injectable()
export class PackageRaceScheduler {
  constructor(private readonly packageRaceService: PackageRaceService) {}

  private readonly logger = new Logger(PackageRaceScheduler.name);

  /**
   * Ends the ACTIVE package races that have exceeded their 45-minute maximum duration.
   */
  @Cron(CronExpression.EVERY_30_SECONDS)
  async endExpiredPackageRaces() {
    try {
      await this.packageRaceService.endExpiredPackageRaces();
    } catch (error) {
      this.logger.error('Failed to end expired package races', error);
    }
  }
}
