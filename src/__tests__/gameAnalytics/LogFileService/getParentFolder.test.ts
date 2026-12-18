import { LogFileService } from '../../../gameAnalytics/logFile.service';
import { createLogFileService } from '../data/logFileService';

describe('LogFileService.getParentFolder() test suite', () => {
  let service: LogFileService;

  const getParentFolder = (filePath: string) =>
    service['getParentFolder'](filePath);

  beforeEach(() => {
    ({ service } = createLogFileService());
  });

  it('Should return the folder of the file', () => {
    expect(getParentFolder('/logs/1-1-2026/battle-1/file.log')).toBe(
      '/logs/1-1-2026/battle-1',
    );
  });

  it('Should return an empty string for a file in the root folder', () => {
    expect(getParentFolder('/file.log')).toBe('');
  });
});
