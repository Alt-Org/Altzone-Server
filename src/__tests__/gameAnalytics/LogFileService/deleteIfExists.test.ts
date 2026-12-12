import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  unreachableError,
  WebDavFake,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.deleteIfExists() test suite', () => {
  let service: LogFileService;
  let webDav: WebDavFake;

  const filePath = '/logs/1-1-2026/battle-1/file.log';

  const deleteIfExists = (path: string) => service['deleteIfExists'](path);

  beforeEach(() => {
    ({ service, webDav } = createLogFileService());
  });

  it('Should delete the file', async () => {
    webDav.files.add(filePath);

    await deleteIfExists(filePath);

    expect(webDav.files.has(filePath)).toBe(false);
  });

  it('Should not throw if the file does not exist', async () => {
    await expect(deleteIfExists(filePath)).resolves.toBeUndefined();
  });

  it('Should throw if the server answered with another error', async () => {
    const error = webDavError(500);
    webDav.deleteFile.mockRejectedValueOnce(error);

    await expect(deleteIfExists(filePath)).rejects.toBe(error);
  });

  it('Should throw if the server could not be reached', async () => {
    const error = unreachableError('ECONNREFUSED');
    webDav.deleteFile.mockRejectedValueOnce(error);

    await expect(deleteIfExists(filePath)).rejects.toBe(error);
  });
});
