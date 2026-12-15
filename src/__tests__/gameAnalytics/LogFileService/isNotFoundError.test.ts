import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  unreachableError,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.isNotFoundError() test suite', () => {
  let service: LogFileService;

  const isNotFoundError = (error: unknown) => service['isNotFoundError'](error);

  beforeEach(() => {
    ({ service } = createLogFileService());
  });

  it('Should return true if the server answered with status 404', () => {
    expect(isNotFoundError(webDavError(404))).toBe(true);
  });

  it('Should return true if the status 404 is in the response', () => {
    const error = Object.assign(new Error('Not Found'), {
      response: { status: 404 },
    });

    expect(isNotFoundError(error)).toBe(true);
  });

  it('Should return false if the server answered with another status', () => {
    expect(isNotFoundError(webDavError(500))).toBe(false);
  });

  it('Should return false if the server could not be reached', () => {
    expect(isNotFoundError(unreachableError('ENOTFOUND'))).toBe(false);
  });

  it('Should return false if there is no error', () => {
    expect(isNotFoundError(undefined)).toBe(false);
  });
});
