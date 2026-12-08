import { Expose } from 'class-transformer';
import AddType from '../../common/base/decorator/AddType.decorator';

@AddType('AccountDeletionWarningDto')
export class AccountDeletionWarningDto {
  @Expose()
  scheduledDeletionAt: Date;

  @Expose()
  daysRemaining: number;
}
