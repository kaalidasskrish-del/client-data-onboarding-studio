export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT || 5000),
    mongodbUri: env.MONGODB_URI || '',
    jwtSecret: env.JWT_SECRET || '',
    jwtExpiresIn: env.JWT_EXPIRES_IN || '7d',
    llmApiKey: env.LLM_API_KEY || '',
    llmModel: env.LLM_MODEL || '',
    llmApiUrl: env.LLM_API_URL || '',
    corsOrigin: env.CORS_ORIGIN || '',
  };
}
export function assertConfig(config) {
  const missing = [];
  if (!config.mongodbUri) missing.push('MONGODB_URI');
  if (!config.jwtSecret || config.jwtSecret.length < 24) missing.push('JWT_SECRET (min 24 chars)');
  if (missing.length) throw new Error(`Missing env: ${missing.join(', ')}. Copy .env.example to .env and fill it.`);
}
