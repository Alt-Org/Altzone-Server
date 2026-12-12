import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  logFileModel,
  WebDavFake,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.deleteBoxFiles() test suite', () => {
  let service: LogFileService;
  let webDav: WebDavFake;

  const file = { buffer: Buffer.from('log') } as Express.Multer.File;
  const box_id = 'box-1';

  beforeEach(() => {
    ({ service, webDav } = createLogFileService());
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await logFileModel.deleteMany();
  });

  it('Should delete all files of the box and their records', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    await service.saveFile(file, 'player-2', 'battle-1', box_id);

    const [isDeleted, errors] = await service.deleteBoxFiles(box_id);

    expect(errors).toBeNull();
    expect(isDeleted).toBe(true);
    expect(webDav.files.size).toBe(0);
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should not delete files of other boxes', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    await service.saveFile(file, 'player-2', 'battle-2', 'box-2');

    await service.deleteBoxFiles(box_id);

    expect(webDav.files.size).toBe(1);
    expect(await logFileModel.countDocuments({ box_id: 'box-2' })).toBe(1);
  });

  it('Should delete the battle folder once it is empty', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    const [record] = await logFileModel.find({ box_id }).lean();
    const folder = record.filePath.substring(
      0,
      record.filePath.lastIndexOf('/'),
    );

    await service.deleteBoxFiles(box_id);

    expect(webDav.deleteFile).toHaveBeenCalledWith(folder);
  });

  it('Should treat a file already missing from OwnCloud as deleted', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    webDav.files.clear();

    const [isDeleted, errors] = await service.deleteBoxFiles(box_id);

    expect(errors).toBeNull();
    expect(isDeleted).toBe(true);
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should keep the record and return UNEXPECTED if a file could not be deleted', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    webDav.deleteFile.mockRejectedValueOnce(webDavError(500));

    const [isDeleted, errors] = await service.deleteBoxFiles(box_id);

    expect(isDeleted).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(errors[0].field).toBe('filePath');
    expect(errors[0].additional).toBe('OwnCloud responded with status 500');
    expect(await logFileModel.countDocuments({ box_id })).toBe(1);
  });

  it('Should delete the other files if one file could not be deleted', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    await service.saveFile(file, 'player-2', 'battle-2', box_id);
    webDav.deleteFile.mockRejectedValueOnce(webDavError(500));

    const [, errors] = await service.deleteBoxFiles(box_id);

    expect(errors).toHaveLength(1);
    expect(webDav.files.size).toBe(1);
    expect(await logFileModel.countDocuments({ box_id })).toBe(1);
  });

  it('Should delete the remaining files when retried after a failure', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);
    webDav.deleteFile.mockRejectedValueOnce(webDavError(500));
    await service.deleteBoxFiles(box_id);

    const [isDeleted, errors] = await service.deleteBoxFiles(box_id);

    expect(errors).toBeNull();
    expect(isDeleted).toBe(true);
    expect(webDav.files.size).toBe(0);
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should return true if the box has no files', async () => {
    const [isDeleted, errors] = await service.deleteBoxFiles(box_id);

    expect(errors).toBeNull();
    expect(isDeleted).toBe(true);
    expect(webDav.deleteFile).not.toHaveBeenCalled();
  });

  it('Should return errors if the records could not be read', async () => {
    jest.spyOn(logFileModel, 'find').mockImplementationOnce(() => {
      throw new Error('DB is down');
    });

    const [isDeleted, errors] = await service.deleteBoxFiles(box_id);

    expect(isDeleted).toBeNull();
    expect(errors).not.toBeNull();
    expect(webDav.deleteFile).not.toHaveBeenCalled();
  });
});
