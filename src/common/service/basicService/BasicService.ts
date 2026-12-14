import {
  AnyBulkWriteOperation,
  AnyKeys,
  Error,
  HydratedDocument,
  Model,
  MongooseBulkWriteOptions,
  UpdateQuery,
  UpdateWithAggregationPipeline,
} from 'mongoose';
import {
  IService,
  IServiceReturn,
  TIServiceCreateManyOptions,
  TIServiceCreateOneOptions,
  TIServiceDeleteByIdOptions,
  TIServiceDeleteManyOptions,
  TIServiceDeleteOneOptions,
  TIServiceFindOneAndUpdate,
  TIServiceReadManyOptions,
  TIServiceReadOneOptions,
  TIServiceUpdateByIdOptions,
  TIServiceUpdateManyOptions,
  TIServiceUpdateOneOptions,
  TServiceBulkWriteOperation,
  TReadByIdOptions,
} from './IService';
import ServiceError from './ServiceError';
import { SEReason } from './SEReason';
import { hasUnsafeMongoUpdateKey } from '../../function/validateMongoUpdate';

type TModelCreateInput<TModel extends object> = Parameters<
  Model<TModel>['create']
>[0];

/**
 * Provides all basic operations with DB.
 *
 * Notice that the class methods do not throw any errors, so they do not have to be wrapped in try-catch block.
 *
 * In case of any errors occurred class methods will return an array of ServiceErrors
 */
export default class BasicService<TModel extends object = any>
  implements IService<TModel>
{
  private readonly model: Model<TModel>;

  /**
   *
   * @param model DB model class to query. Can also be injected with @InjectModel() by mongoose
   */
  constructor(model: Model<any, any, any, any, any, any, any>) {
    this.model = model as Model<TModel>;
  }

  async createOne<
    TInput extends AnyKeys<TModel> = AnyKeys<TModel>,
    TOutput = HydratedDocument<TModel>,
  >(
    input: TInput,
    options?: TIServiceCreateOneOptions,
  ): Promise<IServiceReturn<TOutput>> {
    try {
      const data = await this.model.create(
        [input as unknown as TModelCreateInput<TModel>],
        options,
      );
      return [data[0] as TOutput, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async createMany<
    TInput extends AnyKeys<TModel> = AnyKeys<TModel>,
    TOutput = HydratedDocument<TModel>,
  >(
    input: TInput[],
    options?: TIServiceCreateManyOptions,
  ): Promise<IServiceReturn<TOutput[]>> {
    try {
      const createOptions = options?.session
        ? { ...options, ordered: true }
        : options;
      const data = await this.model.create(
        input as unknown as Array<TModelCreateInput<TModel>>,
        createOptions,
      );
      return [data as TOutput[], null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async readOneById<TOutput = HydratedDocument<TModel>>(
    _id: string,
    options?: TReadByIdOptions,
  ): Promise<IServiceReturn<TOutput>> {
    try {
      const { select, includeRefs, session } = options
        ? options
        : { select: undefined, includeRefs: [], session: undefined };

      const query = session
        ? this.model.findById(_id, select, { session })
        : this.model.findById(_id, select);
      const resp = await query.populate(includeRefs);

      if (!resp)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified id',
              field: '_id',
              value: _id,
            }),
          ],
        ];

      return [resp as unknown as TOutput, null];
    } catch (error: any) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async readOne<TOutput = HydratedDocument<TModel>>(
    options: TIServiceReadOneOptions,
  ): Promise<IServiceReturn<TOutput>> {
    try {
      const { filter, select, includeRefs, ...settings } = options
        ? options
        : { filter: undefined, select: undefined, includeRefs: [] };

      const resp = await this.model
        .findOne(filter, select, settings)
        .populate(includeRefs);

      if (!resp)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified condition',
            }),
          ],
        ];

      return [resp as unknown as TOutput, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async readMany<TOutput = HydratedDocument<TModel>>(
    options?: TIServiceReadManyOptions,
  ): Promise<IServiceReturn<TOutput[]>> {
    try {
      const { filter, select, includeRefs, ...settings } = options
        ? options
        : { filter: undefined, select: undefined, includeRefs: [] };

      const resp = await this.model
        .find(filter, select, settings)
        .populate(includeRefs);

      if (!resp || resp.length === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified condition',
            }),
          ],
        ];

      return [resp as TOutput[], null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async updateOneById<TInput = UpdateQuery<TModel>>(
    _id: string,
    input: TInput,
    options?: TIServiceUpdateByIdOptions,
  ): Promise<IServiceReturn<boolean>> {
    try {
      if (hasUnsafeMongoUpdateKey(input)) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.VALIDATION,
              message:
                'Dangerous or invalid key path detected in update object',
            }),
          ],
        ];
      }
      const resp = await this.model.updateOne(
        { _id },
        input,
        Array.isArray(input) ? { ...options, updatePipeline: true } : options,
      );
      if (resp.matchedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified _id',
              field: '_id',
              value: _id,
            }),
          ],
        ];

      const wasUpdated = resp.modifiedCount !== 0;
      return [wasUpdated, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async updateOne<TInput = UpdateQuery<TModel>>(
    input: TInput,
    options: TIServiceUpdateOneOptions,
  ): Promise<IServiceReturn<boolean>> {
    try {
      // Mongoose 9 treats nullish updates differently from Mongoose 8 and can
      // report a successful match for them. Keep the service's no-op contract.
      if (input == null) return [false, null];

      if (hasUnsafeMongoUpdateKey(input)) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.VALIDATION,
              message:
                'Dangerous or invalid key path detected in update object',
            }),
          ],
        ];
      }
      const { filter, session } = options ? options : { filter: undefined };
      const filterToApply = Array.isArray(filter) ? { $or: filter } : filter;

      const mongooseOptions = {
        ...(session ? { session } : {}),
        ...(Array.isArray(input) ? { updatePipeline: true } : {}),
      };

      const resp = await this.model.updateOne(
        filterToApply,
        input,
        mongooseOptions,
      );
      if (resp.matchedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified condition',
            }),
          ],
        ];

      const wasUpdated = resp.modifiedCount !== 0;
      return [wasUpdated, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async updateMany<TInput = UpdateQuery<TModel>>(
    input: TInput[],
    options: TIServiceUpdateManyOptions,
  ): Promise<IServiceReturn<boolean>> {
    try {
      if (hasUnsafeMongoUpdateKey(input)) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.VALIDATION,
              message:
                'Dangerous or invalid key path detected in update object',
            }),
          ],
        ];
      }
      const { filter, session } = options ? options : { filter: undefined };
      const filterToApply = Array.isArray(filter) ? { $or: filter } : filter;

      const mongooseOptions = {
        ...(session ? { session } : {}),
        ...(Array.isArray(input) ? { updatePipeline: true } : {}),
      };
      const resp = await this.model.updateMany(
        filterToApply,
        input,
        mongooseOptions,
      );
      if (resp.matchedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified condition',
            }),
          ],
        ];

      const wasUpdated = resp.modifiedCount !== 0;
      return [wasUpdated, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async findByIdAndUpdate<TOutput extends object = HydratedDocument<TModel>>(
    _id: string,
    input: UpdateQuery<TModel> | UpdateWithAggregationPipeline,
    options?: TIServiceUpdateByIdOptions,
  ): Promise<IServiceReturn<TOutput>> {
    try {
      if (hasUnsafeMongoUpdateKey(input)) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.VALIDATION,
              message:
                'Dangerous or invalid key path detected in update object',
            }),
          ],
        ];
      }
      const resp = await this.model.findByIdAndUpdate(_id, input, {
        returnDocument: 'after',
        ...options,
        ...(Array.isArray(input) ? { updatePipeline: true } : {}),
      });

      if (!resp)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified id',
              field: '_id',
              value: _id,
            }),
          ],
        ];

      return [resp as unknown as TOutput, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async findOneAndUpdate<TOutput extends object = HydratedDocument<TModel>>(
    input: UpdateQuery<TModel>,
    options: TIServiceFindOneAndUpdate,
  ): Promise<IServiceReturn<TOutput>> {
    try {
      if (hasUnsafeMongoUpdateKey(input)) {
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.VALIDATION,
              message:
                'Dangerous or invalid key path detected in update object',
            }),
          ],
        ];
      }
      const { filter, session, sort } = options
        ? options
        : { filter: undefined };
      const filterToApply = Array.isArray(filter) ? { $or: filter } : filter;

      const mongooseOptions = {
        session,
        sort,
        returnDocument: 'after' as const,
        ...(Array.isArray(input) ? { updatePipeline: true } : {}),
      };

      const resp = await this.model.findOneAndUpdate(
        filterToApply,
        input,
        mongooseOptions,
      );

      if (!resp)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified id',
            }),
          ],
        ];

      return [resp as unknown as TOutput, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async deleteOneById(
    _id: string,
    options?: TIServiceDeleteByIdOptions,
  ): Promise<IServiceReturn<true>> {
    try {
      const resp = await this.model.deleteOne({ _id }, options);
      if (resp.deletedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects by specified _id',
              field: '_id',
              value: _id,
            }),
          ],
        ];

      return [true, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async deleteOne(
    options: TIServiceDeleteOneOptions,
  ): Promise<IServiceReturn<true>> {
    try {
      const { filter, session } = options ? options : { filter: undefined };
      const mongooseOptions = session ? { session } : undefined;
      const resp = await this.model.deleteOne(filter, mongooseOptions);
      if (resp.deletedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects by specified condition',
            }),
          ],
        ];

      return [true, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async deleteMany(
    options: TIServiceDeleteManyOptions,
  ): Promise<IServiceReturn<true>> {
    try {
      const { filter, session } = options ? options : { filter: undefined };
      const mongooseOptions = session ? { session } : undefined;
      const resp = await this.model.deleteMany(filter, mongooseOptions);
      if (resp.deletedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects by specified condition',
            }),
          ],
        ];

      return [true, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }

  async bulkWrite<TBulkModel extends object = TModel>(
    operations: AnyBulkWriteOperation<TBulkModel>[],
    options?: MongooseBulkWriteOptions,
  ): Promise<IServiceReturn<boolean>> {
    try {
      const modelOperations =
        operations as unknown as TServiceBulkWriteOperation<TModel>[];
      const resp = await this.model.bulkWrite(modelOperations, options);
      if (resp.matchedCount === 0)
        return [
          null,
          [
            new ServiceError({
              reason: SEReason.NOT_FOUND,
              message: 'Could not find any objects with specified condition',
            }),
          ],
        ];

      const wasUpdated =
        resp.modifiedCount > 0 ||
        resp.insertedCount > 0 ||
        resp.deletedCount > 0 ||
        resp.upsertedCount > 0;

      return [wasUpdated, null];
    } catch (error) {
      const errors = convertMongooseToServiceErrors(error);
      return [null, errors];
    }
  }
}

/**
 * Converts Mongoose errors to ServiceError instances.
 * @param error - The Mongoose error to convert.
 * @returns The converted ServiceError instance.
 */
export function convertMongooseToServiceErrors(error?: any): ServiceError[] {
  if (!error)
    return [
      new ServiceError({
        reason: SEReason.MISCONFIGURED,
        message: 'Provided error is null',
      }),
    ];

  //Not unique field(s)
  if (error?.code === 11000) return convertUniqueErrorToServiceErrors(error);

  //MongoDB is not deployed as a replica set / mongos, so transactions can not be used
  if (
    error?.code === 20 &&
    /replica set member or mongos/i.test(error?.message ?? error?.errmsg ?? '')
  )
    return [
      new ServiceError({
        reason: SEReason.MISCONFIGURED,
        message:
          'MongoDB transactions are not available: the database must be running as a replica set or through mongos. This is a server configuration issue, not a problem with the request.',
        additional: error,
      }),
    ];

  //Trying to populate collection, which is not related to the requested
  if (error?.name === 'StrictPopulateError' && error?.path)
    return [
      new ServiceError({
        reason: SEReason.NOT_ALLOWED,
        message: `Reference "${error?.path}" is not in the DB schema`,
        field: 'includeRefs',
      }),
    ];

  if (error instanceof Error.ValidationError) {
    const fieldErrors = Object.values(error.errors);

    if (fieldErrors.length === 0)
      return [
        new ServiceError({
          reason: SEReason.UNEXPECTED,
          message: 'Could not convert this Mongoose validation error',
          additional: error,
        }),
      ];

    const errors = [];
    for (let i = 0, l = fieldErrors.length; i < l; i++)
      errors.push(convertValidationMongooseErrorToService(fieldErrors[i]));

    return errors;
  }

  if (error instanceof Error.CastError)
    return [
      new ServiceError({
        reason: convertMongooseErrorKindToReason(error.kind),
        field: error.path,
        message: error.message,
      }),
    ];

  if (error instanceof Error.DocumentNotFoundError)
    return [
      new ServiceError({
        reason: SEReason.NOT_FOUND,
        field: null,
        message: error.message,
      }),
    ];

  if (error?.name == 'Error')
    return [
      new ServiceError({
        reason: SEReason.UNEXPECTED,
        message: 'Can not convert the JS Error to ServiceError',
        additional: { ...error, message: error?.message, name: error.name },
      }),
    ];

  return [
    new ServiceError({
      reason: SEReason.UNEXPECTED,
      message: 'Can not convert the error from Mongoose to Service',
      additional: error,
    }),
  ];
}

function convertValidationMongooseErrorToService(error: any) {
  const serviceErrorArgs = {
    reason: convertMongooseErrorKindToReason(error.kind),
    field: error.path,
    message: error.message,
    value: error.value,
  };

  return new ServiceError(serviceErrorArgs);
}

function convertMongooseErrorKindToReason(kind: string) {
  const lowerCaseKind = kind.toLowerCase();
  switch (lowerCaseKind) {
    case 'required':
      return SEReason.REQUIRED;
    case 'enum':
      return SEReason.WRONG_ENUM;
    case 'min':
      return SEReason.NOT_NUMBER;
    case 'max':
      return SEReason.NOT_NUMBER;
    case 'string':
      return SEReason.NOT_STRING;
    case 'number':
      return SEReason.NOT_NUMBER;
    case 'boolean':
      return SEReason.NOT_BOOLEAN;
    case 'array':
      return SEReason.NOT_ARRAY;
    case 'object':
      return SEReason.NOT_OBJECT;
    case 'objectid':
      return SEReason.VALIDATION;
    default:
      return SEReason.UNEXPECTED;
  }
}

/**
 * Converts a MongoDB unique constraint error to an array of ServiceError instances.
 * @param error - The MongoDB unique constraint error to convert.
 * @returns An array of ServiceError instances.
 */
function convertUniqueErrorToServiceErrors(error: any): ServiceError[] {
  const serviceErrors: ServiceError[] = [];

  if (!error || !error.keyPattern)
    return [
      new ServiceError({
        reason: SEReason.UNEXPECTED,
        message:
          'Could not convert Mongoose unique field error to ServiceError',
        additional: error,
      }),
    ];

  for (const key in error.keyPattern) {
    const value = error.keyValue[key];
    const message = `Field "${key}" with value "${value}" already exists`;

    const serviceError = new ServiceError({
      reason: SEReason.NOT_UNIQUE,
      field: key,
      value,
      message: message,
      additional: { key, value },
    });

    serviceErrors.push(serviceError);
  }

  return serviceErrors;
}
