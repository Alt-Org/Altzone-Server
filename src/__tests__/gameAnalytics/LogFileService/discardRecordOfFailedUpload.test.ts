import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  logFileModel,
  unreachableError,
  WebDavFake,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.discardRecordOfFailedUpload() test suite', () => {
  let service: LogFileService;
  let webDav: WebDavFake;

  const filePath = '/logs/1-1-2026/battle-1/file.log';

  const discardRecordOfFailedUpload = (
    record_id: unknown,
    uploadError: unknown,
  ) => service['discardRecordOfFailedUpload'](record_id, filePath, uploadError);

  let record_id: unknown;

  beforeEach(async () => {
    ({ service, webDav } = createLogFileService());
    const record = await logFileModel.create({
      box_id: 'box-1',
      player_id: 'player-1',
      battleId: 'battle-1',
      filePath,
    });
    record_id = record._id;
  });

  afterEach(async () => {
    await logFileModel.deleteMany();
  });

  it('Should remove the record without checking OwnCloud if the server rejected the upload', async () => {
    await discardRecordOfFailedUpload(record_id, webDavError(401));

    expect(await logFileModel.findById(record_id)).toBeNull();
    expect(webDav.deleteFile).not.toHaveBeenCalled();
  });

  it('Should remove the record without checking OwnCloud if the server could not be reached', async () => {
    await discardRecordOfFailedUpload(
      record_id,
      unreachableError('ECONNREFUSED'),
    );

    expect(await logFileModel.findById(record_id)).toBeNull();
    expect(webDav.deleteFile).not.toHaveBeenCalled();
  });

  it('Should remove the record if the file is confirmed missing after an unclear failure', async () => {
    await discardRecordOfFailedUpload(record_id, new Error('socket hang up'));

    expect(webDav.deleteFile).toHaveBeenCalledWith(filePath);
    expect(await logFileModel.findById(record_id)).toBeNull();
  });

  it('Should delete the file and remove the record if the file was uploaded after all', async () => {
    webDav.files.add(filePath);

    await discardRecordOfFailedUpload(record_id, new Error('socket hang up'));

    expect(webDav.files.has(filePath)).toBe(false);
    expect(await logFileModel.findById(record_id)).toBeNull();
  });

  it('Should keep the record if the file could not be checked', async () => {
    webDav.deleteFile.mockRejectedValueOnce(new Error('socket hang up'));

    await discardRecordOfFailedUpload(record_id, new Error('socket hang up'));

    expect(await logFileModel.findById(record_id)).not.toBeNull();
  });

  it('Should check the file if the upload reported no success without an error', async () => {
    await discardRecordOfFailedUpload(record_id, null);

    expect(webDav.deleteFile).toHaveBeenCalledWith(filePath);
    expect(await logFileModel.findById(record_id)).toBeNull();
  });

  it('Should do nothing if the file was not recorded', async () => {
    await discardRecordOfFailedUpload(null, new Error('socket hang up'));

    expect(webDav.deleteFile).not.toHaveBeenCalled();
    expect(await logFileModel.countDocuments()).toBe(1);
  });
});
