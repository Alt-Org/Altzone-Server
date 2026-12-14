import os from 'os';
import { envVars } from '../../../common/service/envHandler/envVars';

export const mongoString = process.env.TEST_MONGO_URI;

export const mongooseOptions = {
  dbName: envVars.MONGO_DB_NAME,
  // MongoDB driver 7.6+ cannot load its OS adapter through Jest's VM without
  // an explicit adapter, which otherwise produces an empty client metadata doc.
  runtimeAdapters: { os },
};

export const mongodOptions = {
  instance: {
    dbName: envVars.MONGO_DB_NAME,
  },
};
