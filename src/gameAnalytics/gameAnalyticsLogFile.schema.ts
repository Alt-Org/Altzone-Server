import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ModelName } from '../common/enum/modelName.enum';

export type GameAnalyticsLogFileDocument =
  HydratedDocument<GameAnalyticsLogFile>;

@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class GameAnalyticsLogFile {
  /**
   * _id of the box session
   */
  @Prop({ type: String, required: true })
  box_id: string;

  /**
   * _id of the player who uploaded the file
   */
  @Prop({ type: String, required: true })
  player_id: string;

  /**
   * _id of the battle the file belongs to
   */
  @Prop({ type: String, required: true })
  battleId: string;

  /**
   * WebDAV path of the file in OwnCloud
   */
  @Prop({ type: String, required: true })
  filePath: string;
}

export const GameAnalyticsLogFileSchema =
  SchemaFactory.createForClass(GameAnalyticsLogFile);
GameAnalyticsLogFileSchema.set('collection', ModelName.GAME_ANALYTICS_LOG_FILE);
