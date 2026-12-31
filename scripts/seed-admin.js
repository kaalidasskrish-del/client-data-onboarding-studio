// Creates the first workspace + Admin. Run once, locally, with .env filled:
//   ADMIN_EMAIL=you@company.com ADMIN_PASSWORD='strong-password' npm run seed:admin
// Node 20+:  node --env-file=.env scripts/seed-admin.js   (npm script does this)
import bcrypt from 'bcryptjs';
import { loadConfig, assertConfig } from '../server/config.js';
import { connectDb } from '../server/db.js';
import { getModels } from '../server/models.js';

const config = loadConfig();
assertConfig(config);
const email = (process.env.ADMIN_EMAIL || '').toLowerCase().trim();
const password = process.env.ADMIN_PASSWORD || '';
if (!email || password.length < 8) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (8+ chars).');
await connectDb(config.mongodbUri);
const { Workspace, User } = getModels();
let workspace = await Workspace.findOne({ name: process.env.WORKSPACE_NAME || 'Client Onboarding' });
if (!workspace) workspace = await Workspace.create({ name: process.env.WORKSPACE_NAME || 'Client Onboarding' });
if (await User.findOne({ workspaceId: workspace._id, email })) throw new Error('Admin already exists.');
await User.create({
  workspaceId: workspace._id, email, name: process.env.ADMIN_NAME || 'Admin',
  passwordHash: await bcrypt.hash(password, 12), role: 'admin', department: 'engineering',
});
console.log(`Admin created: ${email} (admin · engineering) in workspace "${workspace.name}". Now log in and invite Operators/Approvers.`);
process.exit(0);
