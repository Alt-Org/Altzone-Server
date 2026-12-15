import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RequestHelperModule } from '../requestHelper/requestHelper.module';
import { GameAnalyticsController } from './gameAnalytics.controller';
import { LogFileService } from './logFile.service';
import { ModelName } from '../common/enum/modelName.enum';
import { GameAnalyticsLogFileSchema } from './gameAnalyticsLogFile.schema';

@Module({
  imports: [
    RequestHelperModule,
    MongooseModule.forFeature([
      {
        name: ModelName.GAME_ANALYTICS_LOG_FILE,
        schema: GameAnalyticsLogFileSchema,
      },
    ]),
  ],
  controllers: [GameAnalyticsController],
  providers: [LogFileService],
  exports: [LogFileService],
})
export class GameAnalyticsModule {}
