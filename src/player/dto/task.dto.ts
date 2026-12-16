import { Expose } from 'class-transformer';
import { ExtractField } from '../../common/decorator/response/ExtractField';
import { ServerTaskName } from '../../dailyTasks/enum/serverTaskName.enum';
import { TaskTitle } from '../../dailyTasks/type/taskTitle.type';
import { UITaskName } from '../../dailyTasks/enum/uiTaskName.enum';
import type { DailyTaskDto } from '../../dailyTasks/dto/dailyTask.dto';

export class TaskDto
  implements
    Pick<
      DailyTaskDto,
      | '_id'
      | 'title'
      | 'type'
      | 'points'
      | 'coins'
      | 'startedAt'
      | 'amount'
      | 'amountLeft'
      | 'timeLimitMinutes'
    >
{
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
