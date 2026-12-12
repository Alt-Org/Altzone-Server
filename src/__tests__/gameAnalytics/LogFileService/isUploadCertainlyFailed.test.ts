import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  unreachableError,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.isUploadCertainlyFailed() test suite', () => {
  let service: LogFileService;

  const isUploadCertainlyFailed = (error: unknown) =>
    service['isUploadCertainlyFailed'](error);

  beforeEach(() => {
    ({ service } = createLogFileService());
  });

  it.each([401, 403, 405, 500, 507])(
    'Should return true if the server answered with status %i',
    (status) => {
      expect(isUploadCertainlyFailed(webDavError(status))).toBe(true);
    },
  );

  it('Should return true if the status is in the response', () => {
    const error = Object.assign(new Error('Forbidden'), {
      response: { status: 403 },
    });

    expect(isUploadCertainlyFailed(error)).toBe(true);
  });

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH'])(
    'Should return true if the connection failed with the cause %s',
    (code) => {
      expect(isUploadCertainlyFailed(unreachableError(code))).toBe(true);
    },
  );

  it('Should return true if the error itself has the connection error code', () => {
    const error = Object.assign(new Error('connect failed'), {
      code: 'ECONNREFUSED',
    });

    expect(isUploadCertainlyFailed(error)).toBe(true);
  });

  it.each(['ECONNRESET', 'ETIMEDOUT'])(
    'Should return false if the connection was lost with %s, as the file may have been stored',
    (code) => {
      expect(isUploadCertainlyFailed(unreachableError(code))).toBe(false);
    },
  );

  it('Should return false for an error without status or code', () => {
    expect(isUploadCertainlyFailed(new Error('socket hang up'))).toBe(false);
  });

  it('Should return false if there is no error', () => {
    expect(isUploadCertainlyFailed(null)).toBe(false);
  });
});
