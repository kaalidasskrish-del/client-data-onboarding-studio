import mongoose from 'mongoose';

// Cached for Vercel serverless: reuse one connection across warm invocations.
let cached = globalThis.__onboardingMongoose;
if (!cached) cached = globalThis.__onboardingMongoose = { conn: null, promise: null };

export async function connectDb(uri) {
  if (cached.conn) return cached.conn;
  if (!cached.promise) cached.promise = mongoose.connect(uri, { maxPoolSize: 5 }).then((m) => m);
  cached.conn = await cached.promise;
  return cached.conn;
}
