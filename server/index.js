import { createApp } from './app.js';
import { loadConfig, assertConfig } from './config.js';
import { connectDb } from './db.js';
import { getModels } from './models.js';

const config = loadConfig();
assertConfig(config);
await connectDb(config.mongodbUri);
createApp({ config, models: getModels() }).listen(config.port, () =>
  console.log(`API listening on http://localhost:${config.port}/api/health`));
