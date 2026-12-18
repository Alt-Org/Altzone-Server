import { Expose, Type } from 'class-transformer';
import { ExtractField } from '../../common/decorator/response/ExtractField';
import { PlayerDto } from '../../player/dto/player.dto';
import AddType from '../../common/base/decorator/AddType.decorator';
import { Environment } from '../../common/enum/environment.enum';
import { AccountDeletionWarningDto } from './accountDeletionWarning.dto';

@AddType('ProfileDto')
export class ProfileDto {
  @ExtractField()
  @Expose()
  _id: string;

  @Expose()
  username: string;

  @Type(() => PlayerDto)
  @Expose()
  Player: PlayerDto;

  @Expose()
  hasSecurityQuestion: boolean;

  @Expose()
  environment?: Environment;

  @Expose()
  expiresAt?: Date;

  @Expose()
  tokenVersion?: number;

  @Expose()
  @Type(() => AccountDeletionWarningDto)
  accountDeletionWarning?: AccountDeletionWarningDto;
}
