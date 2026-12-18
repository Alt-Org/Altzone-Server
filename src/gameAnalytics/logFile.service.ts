import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import ServiceError from '../common/service/basicService/ServiceError';
import { SEReason } from '../common/service/basicService/SEReason';
import { convertMongooseToServiceErrors } from '../common/service/basicService/BasicService';
import { IServiceReturn } from '../common/service/basicService/IService';
import { createClient, WebDAVClient } from 'webdav';
import { envVars } from '../common/service/envHandler/envVars';
import { Readable } from 'stream';
import { ModelName } from '../common/enum/modelName.enum';
import { GameAnalyticsLogFile } from './gameAnalyticsLogFile.schema';

type WebDavError = {
  status?: number;
  response?: { status?: number; data?: unknown };
  code?: string;
  cause?: { code?: string };
  message?: string;
};

const WebDavErrors = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH'];

@Injectable()
export class LogFileService {
  constructor(
    @InjectModel(ModelName.GAME_ANALYTICS_LOG_FILE)
    private readonly logFileModel: Model<GameAnalyticsLogFile>,
  ) {
    this.initializeWebDavClient();
  }
  private client: WebDAVClient;

  private readonly logFilesRootFolder = envVars.OWNCLOUD_LOG_FILES_ROOT;

  /**
   * Saves the provided file to the own cloud via WebDAV in the designated folder.
   *
   * If the file is uploaded during a box testing session, its location is recorded
   * before the upload, so that it can be deleted together with the box session data.
   *
   * @param fileToSave - The file to save.
   * @param player_id - The player's unique identifier to be included in the file name.
   * @param battleId - The battle id to which battle belongs to
   * @param box_id - _id of the box session the player belongs to
   * @returns A tuple with first element set to _true_ if file was saved
   *
   *          or _array of ServiceErrors_ as a second element
   */
  async saveFile(
    fileToSave: Express.Multer.File,
    player_id: string,
    battleId?: string,
    box_id?: string,
  ) {
    if (!battleId) battleId = Date.now().toString();
    const folderPath = this.getFolderPath(battleId);
    const filePath = this.getFilePath(battleId, player_id);

    let record_id: unknown = null;
    if (box_id) {
      try {
        const record = await this.logFileModel.create({
          box_id,
          player_id,
          battleId,
          filePath,
        });
        record_id = record._id;
      } catch (error) {
        return [null, convertMongooseToServiceErrors(error)];
      }
    }

    try {
      const isFileFolderExist = await this.client.exists(folderPath);
      if (!isFileFolderExist)
        //Notice that the "logFilesRootFolder" folder must be already created manually in own cloud
        await this.client.createDirectory(folderPath, { recursive: true });
    } catch (error) {
      // Nothing was uploaded, the record points to no file
      await this.deleteRecord(record_id);
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.UNEXPECTED,
            message: 'Unexpected error happen during folder creation',
            additional: this.getWebDavErrorData(error),
          }),
        ],
      ];
    }

    try {
      const fileStream = this.bufferToStream(fileToSave.buffer);
      const isSuccess = await this.client.putFileContents(
        filePath,
        fileStream,
        {
          overwrite: true,
        },
      );

      if (!isSuccess) {
        await this.discardRecordOfFailedUpload(record_id, filePath, null);
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.UNEXPECTED,
              message: 'Could not save the log file',
            }),
          ],
        ];
      }

      return [true, null];
    } catch (error) {
      await this.discardRecordOfFailedUpload(record_id, filePath, error);
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.UNEXPECTED,
            message: 'Unexpected error happen during file saving',
            additional: this.getWebDavErrorData(error),
          }),
        ],
      ];
    }
  }

  /**
   * Deletes all log files uploaded during the box session from the own cloud
   * and their location records.
   *
   * @param box_id _id of the box session
   * @returns true if all files were deleted or ServiceErrors.
   */
  async deleteBoxFiles(box_id: string): Promise<IServiceReturn<true>> {
    let records: (GameAnalyticsLogFile & { _id: unknown })[];
    try {
      records = await this.logFileModel
        .find({ box_id })
        .lean<(GameAnalyticsLogFile & { _id: unknown })[]>()
        .exec();
    } catch (error) {
      return [null, convertMongooseToServiceErrors(error)];
    }

    const errors: ServiceError[] = [];
    const folders = new Set<string>();

    for (const record of records) {
      try {
        await this.deleteIfExists(record.filePath);
        await this.logFileModel.deleteOne({ _id: record._id });
        folders.add(this.getParentFolder(record.filePath));
      } catch (error) {
        errors.push(
          new ServiceError({
            reason: SEReason.UNEXPECTED,
            field: 'filePath',
            value: record.filePath,
            message: 'Could not delete the log file',
            additional: this.getWebDavErrorData(error),
          }),
        );
      }
    }

    for (const folder of folders) await this.deleteFolderIfEmpty(folder);

    if (errors.length !== 0) return [null, errors];

    return [true, null];
  }

  /**
   * Removes the location record of a file whose upload failed so the box
   * session cleanup is not blocked by a file which was never stored.
   *
   * @param record_id _id of the record, null if the file was not recorded
   * @param filePath path of the file
   * @param uploadError error of the upload, null if the upload failed
   */
  private async discardRecordOfFailedUpload(
    record_id: unknown,
    filePath: string,
    uploadError: unknown,
  ) {
    if (!record_id) return;

    if (!this.isUploadCertainlyFailed(uploadError)) {
      try {
        await this.deleteIfExists(filePath);
      } catch {
        return;
      }
    }

    await this.deleteRecord(record_id);
  }

  /**
   * Checks whether the upload error means that no file was stored:
   * the server answered with an error status, or the connection was not established.
   *
   * @param error the upload error
   */
  private isUploadCertainlyFailed(error: unknown) {
    if (!error) return false;
    if (typeof this.getErrorStatus(error) === 'number') return true;

    const { code, cause } = this.toWebDavError(error);
    return WebDavErrors.includes(code ?? cause?.code);
  }

  /**
   * Deletes the location record.
   *
   * @param record_id _id of the record, null if no record
   */
  private async deleteRecord(record_id: unknown) {
    if (!record_id) return;
    try {
      await this.logFileModel.deleteOne({ _id: record_id });
    } catch {
      return;
    }
  }

  /**
   * Deletes the file or folder from the own cloud. A missing file is not an error.
   *
   * @param path path of the file or folder
   */
  private async deleteIfExists(path: string) {
    try {
      await this.client.deleteFile(path);
    } catch (error) {
      if (this.isNotFoundError(error)) return;
      throw error;
    }
  }

  /**
   * Deletes the folder if it has no files left.
   *
   * @param folderPath path of the folder
   */
  private async deleteFolderIfEmpty(folderPath: string) {
    try {
      const contents = await this.client.getDirectoryContents(folderPath);
      if (Array.isArray(contents) && contents.length === 0)
        await this.deleteIfExists(folderPath);
    } catch {
      return;
    }
  }

  /**
   * Checks whether the WebDAV error means the resource does not exist.
   *
   * @param error the WebDAV error
   */
  private isNotFoundError(error: unknown) {
    return this.getErrorStatus(error) === 404;
  }

  /**
   * Gets the HTTP status of the WebDAV error, if the server answered.
   *
   * @param error the WebDAV error
   */
  private getErrorStatus(error: unknown): number | undefined {
    const { status, response } = this.toWebDavError(error);
    return status ?? response?.status;
  }

  /**
   * Reads the thrown error oject as a WebDAV error.
   *
   * @param error the thrown value
   * @returns the error as WebDavError object or an empty object if the thrown value isn't an object
   */
  private toWebDavError(error: unknown): WebDavError {
    return error && typeof error === 'object' && error !== null
      ? (error as WebDavError)
      : {};
  }

  /**
   * Gets the folder path of the file path.
   *
   * @param filePath path of the file
   */
  private getParentFolder(filePath: string) {
    return filePath.substring(0, filePath.lastIndexOf('/'));
  }

  /**
   * Converts provided buffer of a file to reading stream
   * @param buffer buffer to convert
   * @returns stream
   */
  private bufferToStream(buffer: Buffer) {
    const readable = new Readable();
    readable._read = () => {};
    readable.push(buffer);
    readable.push(null);
    return readable;
  }

  /**
   * Initializes the WebDAV client using credentials from the environment variables.
   */
  private initializeWebDavClient() {
    this.client = createClient(
      `http://${envVars.OWNCLOUD_HOST}:${envVars.OWNCLOUD_PORT}/remote.php/webdav/`,
      {
        username: envVars.OWNCLOUD_USER,
        password: envVars.OWNCLOUD_PASSWORD,
        maxBodyLength: 52428800,
      },
    );
  }

  /**
   * Extracts the error data from the WebDAV error response.
   *
   * @param error - The error object to extract information from.
   * @returns The response data from the WebDAV error, otherwise its status or cause, or null if not available.
   */
  private getWebDavErrorData(error: unknown) {
    const { response, cause, code, message } = this.toWebDavError(error);
    if (response?.data) return response.data;

    const status = this.getErrorStatus(error);
    if (typeof status === 'number')
      return `OwnCloud responded with status ${status}`;

    const reason = cause?.code ?? code ?? message;
    return reason ? `OwnCloud could not be reached: ${reason}` : null;
  }

  /**
   * Constructs the full path to the folder where log files will be stored.
   *
   * @param battleId - The id of the battle where file belongs to
   * @returns The full folder path as a string.
   */
  private getFolderPath(battleId: string) {
    const folderDataName = this.getDateFolderName();
    return `${this.logFilesRootFolder}/${folderDataName}/${battleId}`;
  }
  /**
   * Constructs the full path to the file, including the folder and the file name.
   *
   * @param battleId - The id of the battle where file belongs to
   * @param player_id - The player's unique identifier to be included in the file name.
   * @returns The full file path.
   */
  private getFilePath(battleId: string, player_id: string) {
    const folderPath = this.getFolderPath(battleId);
    const fileName = this.getFileName(player_id);
    return `${folderPath}/${fileName}`;
  }

  /**
   * Generates a folder name based on the current date.
   *
   * @returns A string representing the folder name, formatted as DD-MM-YYYY.
   */
  private getDateFolderName() {
    return this.getDateString();
  }
  /**
   * Generates a file name based on the current date, time, player _id, and a random string.
   *
   * @param player_id - The player's unique identifier to be included in the file name.
   * @returns The file name as a string, formatted as DD-MM-YYYY_HH-MM-SS_playerID_random.log.
   */
  private getFileName(player_id: string) {
    const dateString = this.getDateString();
    const timeString = this.getTimeString();
    const randomString = Math.floor(Math.random() * 1000000);

    return `${dateString}_${timeString}_${player_id}_${randomString}.log`;
  }

  /**
   * Gets the current date as a string formatted as DD-MM-YYYY.
   *
   * @returns A string representing the current date.
   */
  private getDateString() {
    const now = new Date();
    return `${now.getDate()}-${now.getMonth() + 1}-${now.getFullYear()}`;
  }
  /**
   * Gets the current time as a string formatted as HH-MM-SS.
   *
   * @returns A string representing the current time.
   */
  private getTimeString() {
    const now = new Date();
    return `${now.getHours()}-${now.getMinutes()}-${now.getSeconds()}`;
  }
}
