import { LogFileService } from '../../../gameAnalytics/logFile.service';
import {
  createLogFileService,
  unreachableError,
  webDavError,
} from '../data/logFileService';

describe('LogFileService.toWebDavError() test suite', () => {
  let service: LogFileService;

  const toWebDavError = (error: unknown) => service['toWebDavError'](error);

  beforeEach(() => {
    ({ service } = createLogFileService());
  });

  it('Should return the error if it is an object', () => {
    const error = webDavError(404);

    expect(toWebDavError(error)).toBe(error);
  });

  it('Should read the fields of a network error', () => {
    const { cause, message } = toWebDavError(unreachableError('ECONNREFUSED'));

    expect(cause?.code).toBe('ECONNREFUSED');
    expect(message).toBe('fetch failed');
  });

  it.each([null, undefined, 'Server error', 500])(
    'Should return an empty object if the thrown value is %s',
    (thrown) => {
      expect(toWebDavError(thrown)).toEqual({});
    },
  );
});
