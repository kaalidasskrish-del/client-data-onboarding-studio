import { createApp } from '../server/app.js';
import { loadConfig, assertConfig } from '../server/config.js';
import { connectDb } from '../server/db.js';
import { getModels } from '../server/models.js';

const config = loadConfig();
let app;
export default async function handler(req, res) {
  assertConfig(config);
  await connectDb(config.mongodbUri);
  if (!app) app = createApp({ config, models: getModels() });
  return app(req, res);
}
