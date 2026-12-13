import mongoose from 'mongoose';
import { LogFileService } from '../../../gameAnalytics/logFile.service';
import { ModelName } from '../../../common/enum/modelName.enum';
import {
  GameAnalyticsLogFile,
  GameAnalyticsLogFileSchema,
} from '../../../gameAnalytics/gameAnalyticsLogFile.schema';

export const logFileModel =
  (mongoose.models[
    ModelName.GAME_ANALYTICS_LOG_FILE
  ] as mongoose.Model<GameAnalyticsLogFile>) ??
  mongoose.model<GameAnalyticsLogFile>(
    ModelName.GAME_ANALYTICS_LOG_FILE,
    GameAnalyticsLogFileSchema,
  );

/**
 * Creates a WebDAV error the server answered with.
 *
 * @param status HTTP status of the answer
 */
export const webDavError = (status: number) =>
  Object.assign(new Error(`Status ${status}`), { status });

/**
 * Creates an error of a request which did not reach the WebDAV server.
 *
 * @param code network error code e.g. ECONNREFUSED
 */
export const unreachableError = (code: string) =>
  Object.assign(new TypeError('fetch failed'), { cause: { code } });

/**
 * Fake of the WebDAV client, which stores files in memory.
 */
export function createWebDavFake() {
  const files = new Set<string>();

  return {
    files,
    exists: jest.fn(async () => true),
    createDirectory: jest.fn(async () => undefined),
    putFileContents: jest.fn(async (path: string) => {
      files.add(path);
      return true;
    }),
    deleteFile: jest.fn(async (path: string) => {
      const isFolder = !path.endsWith('.log');
      if (isFolder) return;
      if (!files.delete(path)) throw webDavError(404);
    }),
    getDirectoryContents: jest.fn(async (folder: string) =>
      Array.from(files).filter((file) => file.startsWith(`${folder}/`)),
    ),
  };
}

export type WebDavFake = ReturnType<typeof createWebDavFake>;

/**
 * Creates a LogFileService which uses the WebDAV fake instead of OwnCloud.
 */
export function createLogFileService() {
  const service = new LogFileService(logFileModel);
  const webDav = createWebDavFake();
  service['client'] = webDav as unknown as LogFileService['client'];

  return { service, webDav };
}
