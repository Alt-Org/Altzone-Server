import { LogFileService } from '../../../gameAnalytics/logFile.service';
import { createLogFileService, logFileModel } from '../data/logFileService';

describe('LogFileService.deleteRecord() test suite', () => {
  let service: LogFileService;

  const deleteRecord = (record_id: unknown) =>
    service['deleteRecord'](record_id);

  let record_id: unknown;

  beforeEach(async () => {
    ({ service } = createLogFileService());
    const record = await logFileModel.create({
      box_id: 'box-1',
      player_id: 'player-1',
      battleId: 'battle-1',
      filePath: '/logs/1-1-2026/battle-1/file.log',
    });
    record_id = record._id;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await logFileModel.deleteMany();
  });

  it('Should delete the record', async () => {
    await deleteRecord(record_id);

    expect(await logFileModel.findById(record_id)).toBeNull();
  });

  it('Should not delete other records', async () => {
    await logFileModel.create({
      box_id: 'box-1',
      player_id: 'player-2',
      battleId: 'battle-1',
      filePath: '/logs/1-1-2026/battle-1/other.log',
    });

    await deleteRecord(record_id);

    expect(await logFileModel.countDocuments()).toBe(1);
  });

  it('Should do nothing if there is no record', async () => {
    await deleteRecord(null);

    expect(await logFileModel.countDocuments()).toBe(1);
  });

  it('Should not throw if the record could not be deleted', async () => {
    jest
      .spyOn(logFileModel, 'deleteOne')
      .mockRejectedValueOnce(new Error('DB is down') as never);

    await expect(deleteRecord(record_id)).resolves.toBeUndefined();
  });
});
