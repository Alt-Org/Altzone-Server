import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  unreachableError,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.getErrorStatus() test suite', () => {
  let service: LogFileService;

  const getErrorStatus = (error: unknown) => service['getErrorStatus'](error);

  beforeEach(() => {
    ({ service } = createLogFileService());
  });

  it('Should return the status of the error', () => {
    expect(getErrorStatus(webDavError(401))).toBe(401);
  });

  it('Should return the status of the error response', () => {
    const error = Object.assign(new Error('Forbidden'), {
      response: { status: 403 },
    });

    expect(getErrorStatus(error)).toBe(403);
  });

  it('Should prefer the status of the error over the one of its response', () => {
    const error = Object.assign(webDavError(404), {
      response: { status: 500 },
    });

    expect(getErrorStatus(error)).toBe(404);
  });

  it('Should return undefined if the server did not answer', () => {
    expect(getErrorStatus(unreachableError('ECONNREFUSED'))).toBeUndefined();
  });

  it('Should return undefined if there is no error', () => {
    expect(getErrorStatus(null)).toBeUndefined();
  });
});
