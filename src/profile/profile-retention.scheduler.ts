import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ProfileService } from './profile.service';

@Injectable()
export class ProfileRetentionScheduler {
  private readonly logger = new Logger(ProfileRetentionScheduler.name);

  constructor(private readonly profileService: ProfileService) {}

  runRetentionForVerification(): Promise<void> {
    return this.profileService.runAccountRetention();
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async removeInactiveAccounts(): Promise<void> {
    try {
      await this.profileService.runAccountRetention();
    } catch (error) {
      this.logger.error('Failed to process inactive account retention', error);
    }
  }
}
