import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  WebDavFake,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.deleteFolderIfEmpty() test suite', () => {
  let service: LogFileService;
  let webDav: WebDavFake;

  const folder = '/logs/1-1-2026/battle-1';

  const deleteFolderIfEmpty = (folderPath: string) =>
    service['deleteFolderIfEmpty'](folderPath);

  beforeEach(() => {
    ({ service, webDav } = createLogFileService());
  });

  it('Should delete the folder if it is empty', async () => {
    await deleteFolderIfEmpty(folder);

    expect(webDav.deleteFile).toHaveBeenCalledWith(folder);
  });

  it('Should not delete the folder if it still has files', async () => {
    webDav.files.add(`${folder}/other.log`);

    await deleteFolderIfEmpty(folder);

    expect(webDav.deleteFile).not.toHaveBeenCalled();
  });

  it('Should not throw if the folder contents could not be read', async () => {
    webDav.getDirectoryContents.mockRejectedValueOnce(webDavError(500));

    await expect(deleteFolderIfEmpty(folder)).resolves.toBeUndefined();
    expect(webDav.deleteFile).not.toHaveBeenCalled();
  });

  it('Should not throw if the folder could not be deleted', async () => {
    webDav.deleteFile.mockRejectedValueOnce(webDavError(500));

    await expect(deleteFolderIfEmpty(folder)).resolves.toBeUndefined();
  });
});
