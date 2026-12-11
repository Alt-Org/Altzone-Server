import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  logFileModel,
  unreachableError,
  WebDavFake,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.saveFile() test suite', () => {
  let service: LogFileService;
  let webDav: WebDavFake;

  const file = { buffer: Buffer.from('log') } as Express.Multer.File;
  const box_id = 'box-1';

  beforeEach(() => {
    ({ service, webDav } = createLogFileService());
  });

  afterEach(async () => {
    await logFileModel.deleteMany();
  });

  it('Should upload the file and return true', async () => {
    const [isSaved, errors] = await service.saveFile(
      file,
      'player-1',
      'battle-1',
    );

    expect(errors).toBeNull();
    expect(isSaved).toBe(true);
    expect(webDav.files.size).toBe(1);
  });

  it('Should record the location of a file uploaded in a box session', async () => {
    await service.saveFile(file, 'player-1', 'battle-1', box_id);

    const records = await logFileModel.find({ box_id }).lean();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      player_id: 'player-1',
      battleId: 'battle-1',
    });
    expect(webDav.files.has(records[0].filePath)).toBe(true);
  });

  it('Should not record a file uploaded outside a box session', async () => {
    await service.saveFile(file, 'player-1', 'battle-1');

    expect(await logFileModel.countDocuments()).toBe(0);
  });

  it('Should record the file before uploading it', async () => {
    let recordsDuringUpload: number | null = null;
    webDav.putFileContents.mockImplementationOnce(async (path: string) => {
      recordsDuringUpload = await logFileModel.countDocuments({ box_id });
      webDav.files.add(path);
      return true;
    });

    await service.saveFile(file, 'player-1', 'battle-1', box_id);

    expect(recordsDuringUpload).toBe(1);
  });

  it('Should remove the record and return UNEXPECTED if the folder could not be created', async () => {
    webDav.exists.mockRejectedValueOnce(webDavError(405));

    const [isSaved, errors] = await service.saveFile(
      file,
      'player-1',
      'battle-1',
      box_id,
    );

    expect(isSaved).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(errors[0].additional).toBe('OwnCloud responded with status 405');
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should remove the record if OwnCloud rejected the upload', async () => {
    webDav.putFileContents.mockRejectedValueOnce(webDavError(401));
    webDav.deleteFile.mockRejectedValue(webDavError(401));

    const [isSaved, errors] = await service.saveFile(
      file,
      'player-1',
      'battle-1',
      box_id,
    );

    expect(isSaved).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(errors[0].additional).toBe('OwnCloud responded with status 401');
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should remove the record if OwnCloud could not be reached', async () => {
    const unreachable = unreachableError('ECONNREFUSED');
    webDav.putFileContents.mockRejectedValueOnce(unreachable);
    webDav.deleteFile.mockRejectedValue(unreachable);

    const [isSaved, errors] = await service.saveFile(
      file,
      'player-1',
      'battle-1',
      box_id,
    );

    expect(isSaved).toBeNull();
    expect(errors[0].additional).toBe(
      'OwnCloud could not be reached: ECONNREFUSED',
    );
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should keep the record if the file may have been uploaded and could not be checked', async () => {
    webDav.putFileContents.mockRejectedValueOnce(new Error('socket hang up'));
    webDav.deleteFile.mockRejectedValueOnce(new Error('socket hang up'));

    await service.saveFile(file, 'player-1', 'battle-1', box_id);

    expect(await logFileModel.countDocuments({ box_id })).toBe(1);
  });

  it('Should return UNEXPECTED and remove the record if the upload reported no success', async () => {
    webDav.putFileContents.mockResolvedValueOnce(false);

    const [isSaved, errors] = await service.saveFile(
      file,
      'player-1',
      'battle-1',
      box_id,
    );

    expect(isSaved).toBeNull();
    expect(errors).toContainSE_UNEXPECTED();
    expect(await logFileModel.countDocuments({ box_id })).toBe(0);
  });

  it('Should not upload the file if it could not be recorded', async () => {
    jest
      .spyOn(logFileModel, 'create')
      .mockRejectedValueOnce(new Error('DB is down'));

    const [isSaved, errors] = await service.saveFile(
      file,
      'player-1',
      'battle-1',
      box_id,
    );

    expect(isSaved).toBeNull();
    expect(errors).not.toBeNull();
    expect(webDav.putFileContents).not.toHaveBeenCalled();
  });
});
