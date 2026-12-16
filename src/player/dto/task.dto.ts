import { Expose } from 'class-transformer';
import { ExtractField } from '../../common/decorator/response/ExtractField';
import { ServerTaskName } from '../../dailyTasks/enum/serverTaskName.enum';
import { TaskTitle } from '../../dailyTasks/type/taskTitle.type';
import { UITaskName } from '../../dailyTasks/enum/uiTaskName.enum';

export class TaskDto {
  @ExtractField()
  @Expose()
  _id: string;

  @Expose()
  title: TaskTitle;

  @Expose()
  type: ServerTaskName | UITaskName;

  @Expose()
  points: number;

  @Expose()
  coins: number;

  @Expose()
  startedAt: Date;

  @Expose()
  amount: number;

  @Expose()
  amountLeft: number;

  @Expose()
  timeLimitMinutes: number;
}
