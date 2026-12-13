import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, {
  ClientSession,
  Connection,
  FilterQuery,
  Model,
} from 'mongoose';
import { Box, BoxDocument, publicReferences } from './schemas/box.schema';
import BasicService, {
  convertMongooseToServiceErrors,
} from '../common/service/basicService/BasicService';
import { BoxReference } from './enum/BoxReference.enum';
import ServiceError from '../common/service/basicService/ServiceError';
import { SEReason } from '../common/service/basicService/SEReason';
import { ModelName } from '../common/enum/modelName.enum';
import { Player } from '../player/schemas/player.schema';
import { Clan } from '../clan/clan.schema';
import { Room } from '../clanInventory/room/room.schema';
import { GroupAdmin } from './groupAdmin/groupAdmin.schema';
import { BoxHelper } from './util/boxHelper';
import {
  IServiceReturn,
  TIServiceReadManyOptions,
  TIServiceReadOneOptions,
  TReadByIdOptions,
} from '../common/service/basicService/IService';
import { ObjectId } from 'mongodb';
import { SessionStage } from './enum/SessionStage.enum';
import { Profile } from '../profile/profile.schema';
import {
  cancelTransaction,
  endTransaction,
  initializeSession,
} from '../common/function/Transactions';
import { CreateBoxDto } from './dto/createBox.dto';
import {
  BOX_SESSION_MAX_PARTICIPANTS,
  BOX_SESSION_MIN_PARTICIPANTS,
} from './consts/boxSessionConstants';

@Injectable()
export class BoxService {
  public constructor(
    @InjectModel(Box.name) public readonly model: Model<Box>,
    @InjectModel(Player.name) public readonly playerModel: Model<Player>,
    @InjectModel(Profile.name) private readonly profileModel: Model<Profile>,
    @InjectModel(Clan.name) public readonly clanModel: Model<Clan>,
    @InjectModel(Room.name) public readonly roomModel: Model<Room>,
    @InjectModel(GroupAdmin.name)
    public readonly groupAdminModel: Model<GroupAdmin>,
    private readonly boxHelper: BoxHelper,
    @InjectConnection() private readonly connection: Connection,
  ) {
    this.refsInModel = publicReferences;
    this.basicService = new BasicService(model);
    this.adminBasicService = new BasicService(groupAdminModel);
  }

  public readonly refsInModel: BoxReference[];
  private readonly basicService: BasicService;
  private readonly adminBasicService: BasicService;

  /**
   * Creates a new box
   * @param box box to create
   * @param session optional opened session for transaction management
   * @returns created box on success or ServiceErrors:
   *
   * - REQUIRED if the provided input is null or undefined
   * - NOT_FOUND if any of the resources not found: profiles, players
   * - NOT_UNIQUE if a box with provided admin password already exists
   * - validation errors if input is invalid
   */
  public async createOne(
    box: Box,
    session?: ClientSession,
  ): Promise<IServiceReturn<BoxDocument>> {
    const [, validationErrors] = await this.boxHelper.validateBox(box);

    if (validationErrors) return [null, validationErrors];

    return this.basicService.createOne(box, { session });
  }

  /**
   * Reads a Box in DB.
   *
   * @param options - Options for reading box
   * @returns Box on succeed or an array of ServiceErrors if any occurred.
   */
  async readOne(options: TIServiceReadOneOptions) {
    return this.basicService.readOne<BoxDocument>(options);
  }

  /**
   * Reads a Box by its _id in DB.
   *
   * @param _id - The Mongo _id of the Box to read.
   * @param options - Options for reading the Box.
   * @returns Box with the given _id on succeed or an array of ServiceErrors if any occurred.
   */
  async readOneById(_id: string, options?: TReadByIdOptions) {
    const optionsToApply = options;
    if (options?.includeRefs)
      optionsToApply.includeRefs = options.includeRefs.filter((ref: any) =>
        publicReferences.includes(ref),
      );

    return this.basicService.readOneById<BoxDocument>(_id, optionsToApply);
  }

  /**
   * Checks Admin Profile and Player exist. Reads a Box by its adminPassword in DB.
   *
   * @param credentials Admin credentials.
   * @returns Box with the given adminPassword on succeed or an array of ServiceErrors if any occurred.
   */
  async readAdminBox(
    credentials: CreateBoxDto,
  ): Promise<IServiceReturn<BoxDocument>> {
    const adminPlayer = await this.playerModel.findOne({
      name: credentials.playerName,
    });
    if (!adminPlayer)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'name',
            value: credentials.playerName,
            message: 'Admin player name is not found',
          }),
        ],
      ];

    const adminProfile = await this.profileModel.findById(
      adminPlayer.profile_id,
    );
    if (!adminProfile)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            field: 'adminProfile_id',
            value: adminPlayer.profile_id,
            message: 'Admin profile _id is not found',
          }),
        ],
      ];

    const [box, errors] = await this.basicService.readOne({
      filter: { adminPassword: credentials.adminPassword },
    });
    if (errors) return [null, errors];

    return [box, null];
  }

  /**
   * Reads multiple items from the database based on the provided options.
   *
   * @param options - Settings for the read operation.
   * @returns A promise that resolves to a tuple where the first element is an array of BoxDto objects, and the second element is either null or an array of ServiceError objects if something went wrong.
   */
  async readAll(options: TIServiceReadManyOptions) {
    return this.basicService.readMany<Box>(options);
  }

  /**
   * Updates a Box by its _id in DB. The _id field is read-only and must be found from the parameter
   *
   * @param box - The data needs to be updated of the Box.
   * @returns _true_ if Box was updated successfully, _false_ if nothing was updated for the Box,
   * or a ServiceError:
   * - NOT_FOUND if the box was not found
   * - NOT_UNIQUE if attempting to update the box adminPassword, which already exists
   * - REQUIRED if _id is not provided
   */
  async updateOneById(box: Partial<Box>) {
    if (!box._id)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: '_id',
            value: box._id,
            message: '_id field is required',
          }),
        ],
      ];
    if (box.testersAmount !== undefined && !Number.isInteger(box.testersAmount))
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_NUMBER,
            field: 'testersAmount',
            value: box.testersAmount,
            message: 'testersAmount must be an integer',
          }),
        ],
      ];
    if (
      box.testersAmount !== undefined &&
      box.testersAmount < BOX_SESSION_MIN_PARTICIPANTS
    )
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.LESS_THAN_MIN,
            field: 'testersAmount',
            value: box.testersAmount,
            message: `testersAmount must be at least ${BOX_SESSION_MIN_PARTICIPANTS}`,
          }),
        ],
      ];
    if (
      box.testersAmount !== undefined &&
      box.testersAmount > BOX_SESSION_MAX_PARTICIPANTS
    )
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.MORE_THAN_MAX,
            field: 'testersAmount',
            value: box.testersAmount,
            message: `testersAmount cannot exceed ${BOX_SESSION_MAX_PARTICIPANTS}`,
          }),
        ],
      ];
    const { _id, ...fieldsToUpdate } = box;

    const [isSuccess, errors] = await this.basicService.updateOneById(
      _id as any,
      fieldsToUpdate,
    );
    if (
      errors &&
      errors[0].reason === SEReason.NOT_UNIQUE &&
      errors[0].field === 'adminPassword'
    )
      errors[0].value = null;

    return [isSuccess, errors];
  }

  /**
   * Removes the MongoDB data of the testing session and returns the box to the PREPARING stage.
   *
   * That means removing all the data associated with the box created after the stage 2.
   * The box, group admin, admin player and profile and the testers' feedback are kept.
   *
   * Notice that this method removes only the MongoDB data. Use BoxSessionCleanupService
   * to reset the whole session, including Redis and external analytics storage.
   *
   * @param box_id _id of the box, which data should be reset
   *
   * @returns true if box was reset or ServiceErrors:
   * - REQUIRED - if the box_id is null, undefined or empty string
   * - NOT_FOUND - if there are no box with this _id
   */
  public async reset(box_id: string | ObjectId): Promise<IServiceReturn<true>> {
    const [, validationErrors] = this.validateBoxId(box_id);
    if (validationErrors) return [null, validationErrors];

    const parsed_id = box_id.toString();

    const [box, readErrors] = await this.basicService.readOneById(parsed_id);
    if (readErrors) return [null, readErrors];

    const [session, initErrors] = await initializeSession(this.connection);
    if (!session) return [null, initErrors];

    const [, clearingErrors] = await this.clearSession(parsed_id, [
      ModelName.BOX,
      ModelName.GROUP_ADMIN,
      ModelName.FEEDBACK,
      ModelName.PLAYER,
      ModelName.PROFILE,
    ]);

    if (clearingErrors) {
      return await cancelTransaction(session, clearingErrors);
    }

    const [, adminProfileErrors] = await this.clearBoxCollection<Profile>(
      parsed_id,
      this.profileModel,
      {
        filter: { _id: { $ne: box.adminProfile_id } },
      },
    );

    if (adminProfileErrors) {
      return await cancelTransaction(session, adminProfileErrors);
    }

    const [, adminPlayerErrors] = await this.clearBoxCollection<Player>(
      parsed_id,
      this.playerModel,
      {
        filter: { _id: { $ne: box.adminPlayer_id } },
      },
    );

    if (adminPlayerErrors) {
      return await cancelTransaction(session, adminPlayerErrors);
    }

    const [, boxUpdateErrors] = await this.basicService.updateOneById<
      Partial<Box>
    >(parsed_id, {
      sessionStage: SessionStage.PREPARING,
      // Clear session-specific claiming state so a reset box can accept new testers.
      testersSharedPassword: null,
      createdClan_ids: [],
      testerAccountsClaimed: 0,
      accountClaimersIds: [],
      packageRace: null,
    });
    if (boxUpdateErrors) {
      return await cancelTransaction(session, boxUpdateErrors);
    }

    const occurredErrors = [
      ...(clearingErrors ?? []),
      ...(adminProfileErrors ?? []),
      ...(adminPlayerErrors ?? []),
    ];
    if (occurredErrors.length !== 0)
      return await cancelTransaction(session, occurredErrors);

    return await endTransaction(session);
  }

  /**
   * Deletes the box and group admin and all the associated MongoDB data.
   * The testers' feedback is kept.
   *
   * Notice that this method removes only the MongoDB data. Use BoxSessionCleanupService
   * to delete the whole session including Redis and external analytics storage.
   *
   * @param boxId - The ID of the box to delete.
   * @returns void promise.
   */
  async deleteBox(boxId: string | ObjectId) {
    const [, validationErrors] = this.validateBoxId(boxId);
    if (validationErrors) return [null, validationErrors];

    const parsed_id = boxId.toString();

    const [, readErrors] = await this.basicService.readOneById(parsed_id);
    if (readErrors) return [null, readErrors];

    return this.clearSession(boxId.toString(), [ModelName.FEEDBACK]);
  }

  /**
   * Retrieves expired boxes based on the current time.
   * A box is considered expired if either its removal time or session reset time
   * is less than or equal to the provided current time.
   *
   * @param currentTime - The current date and time to compare against box expiration times.
   * @returns A promise that resolves to a service return object containing an array of expired box documents.
   */
  async getExpiredBoxes(
    currentTime: Date,
  ): Promise<IServiceReturn<BoxDocument[]>> {
    return this.basicService.readMany<BoxDocument>({
      filter: {
        $or: [
          { boxRemovalTime: { $lte: currentTime.getTime() } },
          { sessionResetTime: { $lte: currentTime.getTime() } },
        ],
      },
    });
  }

  /**
   * Remove all documents from DB with specified `box_id`.
   *
   * @param box_id _id of the box
   * @param collectionsToIgnore collections that should not be touched
   * @private
   */
  private async clearSession(
    box_id: string,
    collectionsToIgnore: ModelName[],
  ): Promise<IServiceReturn<true>> {
    const collections = this.connection.models;
    const errors: ServiceError[] = [];

    for (const name in collections) {
      const collection = collections[name];

      if (!collectionsToIgnore.includes(name as ModelName)) {
        const [, clearingErrors] = await this.clearBoxCollection(
          box_id,
          collection,
        );
        errors.push(...(clearingErrors ?? []));
      }
    }

    if (errors.length !== 0) return [null, errors];

    return [true, null];
  }

  /**
   * Remove all documents from a specified collection with specified `box_id` field
   *
   * @param box_id _id of the box
   * @param model model where to remove
   * @param options removal options
   * @private
   */
  private async clearBoxCollection<T = never>(
    box_id: string,
    model: Model<T>,
    options?: {
      /**
       * additional filter for removing operation, which will be combined with box_id
       */
      filter?: FilterQuery<T>;
      /**
       * amount of documents to remove at a time
       * @default 50
       */
      batchSize?: number;
      /**
       * Max amount of document expected to be in DB. Required to prevent infinite loop.
       * @default 1000000
       */
      maxDocsCount?: number;
    },
  ): Promise<IServiceReturn<true>> {
    const { filter, batchSize, maxDocsCount } = {
      batchSize: 50,
      maxDocsCount: 1000000,
      ...options,
    };
    const deleteFilter = filter ? { box_id, ...filter } : { box_id };

    const errorsOccurred = [];
    const maxIterations = Math.ceil(maxDocsCount / batchSize);

    for (let i = 0; i < maxIterations; i++) {
      try {
        const docs = await model
          .find(deleteFilter)
          .limit(batchSize)
          .select('_id')
          .lean();
        if (docs.length === 0) break;

        const _idsToDelete = docs.map((doc) => doc._id);
        await model.deleteMany({ _id: { $in: _idsToDelete } });
      } catch (e) {
        errorsOccurred.push(e);
      }
    }

    if (errorsOccurred.length !== 0) {
      const errors = convertMongooseToServiceErrors(errorsOccurred);
      return [null, errors];
    }

    return [true, null];
  }

  /**
   * Validates provided box _id
   * @param box_id _id to validate
   * @private
   *
   * @return true if the box_id is valid, or ServiceError:
   * - REQUIRED - if the _id is not provided or empty string
   * - NOT_FOUND - if box with that _id does not exist
   */
  private validateBoxId(box_id: string | ObjectId): IServiceReturn<true> {
    if (!box_id)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            field: 'box_id',
            value: box_id?.toString(),
            message: 'Parameter box_id is required',
          }),
        ],
      ];

    return [true, null];
  }
}
