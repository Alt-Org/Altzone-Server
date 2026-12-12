import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  unreachableError,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.getWebDavErrorData() test suite', () => {
  let service: LogFileService;

  const getWebDavErrorData = (error: unknown) =>
    service['getWebDavErrorData'](error);

  beforeEach(() => {
    ({ service } = createLogFileService());
  });

  it('Should return the response data if the server sent any', () => {
    const error = Object.assign(webDavError(507), {
      response: { status: 507, data: 'Insufficient Storage' },
    });

    expect(getWebDavErrorData(error)).toBe('Insufficient Storage');
  });

  it('Should return the status if the response has no data', () => {
    expect(getWebDavErrorData(webDavError(405))).toBe(
      'OwnCloud responded with status 405',
    );
  });

  it('Should return the network error code if the server could not be reached', () => {
    expect(getWebDavErrorData(unreachableError('ENOTFOUND'))).toBe(
      'OwnCloud could not be reached: ENOTFOUND',
    );
  });

  it('Should return the error code if the error has no cause', () => {
    const error = Object.assign(new Error('connect failed'), {
      code: 'EHOSTUNREACH',
    });

    expect(getWebDavErrorData(error)).toBe(
      'OwnCloud could not be reached: EHOSTUNREACH',
    );
  });

  it('Should return the error message if there is no status or code', () => {
    expect(getWebDavErrorData(new Error('socket hang up'))).toBe(
      'OwnCloud could not be reached: socket hang up',
    );
  });

  it('Should return null if there is no error', () => {
    expect(getWebDavErrorData(null)).toBeNull();
  });
});
