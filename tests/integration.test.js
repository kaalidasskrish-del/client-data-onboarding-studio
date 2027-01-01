// Full-flow integration test against a real (in-memory) MongoDB.
// Exercises: seed admin -> invite -> register -> login -> upload sample CSV ->
// mapping -> submit -> self-approve blocked -> approve -> run -> rejected.csv ->
// history -> audit -> workspace chat/mail/comment/pin.
// Requires mongodb-memory-server (devDependency); first run downloads a mongod binary.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { getModels } from '../server/models.js';

const CSV = new URL('../samples/messy-customers.csv', import.meta.url).pathname;
const ctx = {};
let mongod;

before(async () => {
  // dbPath under the project (not /tmp): mongod refuses index creation when the
  // dbPath volume has <500MB free, and /tmp here is a 512MB tmpfs.
  ctx.dbPath = await mkdtemp(join(process.cwd(), '.mongo-test-'));
  mongod = await MongoMemoryServer.create({ instance: { dbPath: ctx.dbPath } });
  await mongoose.connect(mongod.getUri());
  ctx.models = getModels();
  await Promise.all(Object.values(ctx.models).map((m) => m.init()));
  ctx.app = createApp({
    config: { jwtSecret: 'integration-test-secret-0123456789', jwtExpiresIn: '1h' },
    models: ctx.models,
  });
}, { timeout: 300000 });

after(async () => {
  await mongoose.disconnect();
  await mongod?.stop();
  if (ctx.dbPath) await rm(ctx.dbPath, { recursive: true, force: true });
});

const auth = (t) => ({ authorization: `Bearer ${t}` });

test('seed admin, invite operator+approver, register, login', { timeout: 120000 }, async () => {
  const { Workspace, User } = ctx.models;
  const ws = await Workspace.create({ name: 'Client Onboarding' });
  await User.create({
    workspaceId: ws._id, email: 'admin@example.com', name: 'Admin',
    passwordHash: await bcrypt.hash('admin-password-1', 4),
    role: 'admin', department: 'engineering',
  });
  const adminLogin = await request(ctx.app).post('/api/auth/login')
    .send({ email: 'admin@example.com', password: 'admin-password-1', role: 'admin', department: 'engineering' });
  assert.equal(adminLogin.status, 200);
  // Bootstrap is closed once any user exists (real MongoDB).
  const bootstrap = await request(ctx.app).post('/api/auth/bootstrap-admin')
    .send({ email: 'second-admin@example.com', password: 'long-enough-1' });
  assert.equal(bootstrap.status, 403);
  assert.equal(await User.countDocuments(), 1);
  ctx.adminToken = adminLogin.body.token;

  for (const [key, email, role, department] of [
    ['operator', 'operator@example.com', 'operator', 'implementation'],
    ['approver', 'approver@example.com', 'approver', 'client-data-owner'],
  ]) {
    const invite = await request(ctx.app).post('/api/admin/invites').set(auth(ctx.adminToken))
      .send({ email, role, department });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    assert.ok(invite.body.inviteToken);
    const reg = await request(ctx.app).post('/api/auth/register')
      .send({ inviteToken: invite.body.inviteToken, name: key, password: `${key}-password-1` });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    assert.equal(reg.body.user.role, role);
    // Invite is single-use.
    const reuse = await request(ctx.app).post('/api/auth/register')
      .send({ inviteToken: invite.body.inviteToken, password: `${key}-password-1` });
    assert.equal(reuse.status, 400);
    const login = await request(ctx.app).post('/api/auth/login')
      .send({ email, password: `${key}-password-1`, role, department });
    assert.equal(login.status, 200);
    ctx[`${key}Token`] = login.body.token;
    ctx[`${key}Id`] = login.body.user.id;
  }
  // Role mismatch at login is rejected server-side.
  const mismatch = await request(ctx.app).post('/api/auth/login')
    .send({ email: 'operator@example.com', password: 'operator-password-1', role: 'approver', department: 'client-data-owner' });
  assert.equal(mismatch.status, 403);
  const me = await request(ctx.app).get('/api/auth/me').set(auth(ctx.operatorToken));
  assert.equal(me.body.user.email, 'operator@example.com');
});

test('upload samples/messy-customers.csv, suggested mapping, preview 4/4', async () => {
  const up = await request(ctx.app).post('/api/imports/upload').set(auth(ctx.operatorToken))
    .attach('file', CSV);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ctx.importId = up.body.import.id;
  assert.equal(up.body.import.status, 'draft');
  assert.deepEqual(up.body.import.mapping, {
    name: 'Customer Name', email: 'E-mail Address', phone: 'Mobile No',
    company: 'Company / Org', joinDate: 'Joined On',
  });
  assert.equal(up.body.import.counts.total, 8);
  assert.equal(up.body.import.preview.accepted, 4);
  assert.equal(up.body.import.preview.rejected.length, 4);
  const reasons = up.body.import.preview.rejected.flatMap((r) => r.reasons).join(' | ');
  assert.match(reasons, /Missing name/);
  assert.match(reasons, /Invalid email/);
  assert.match(reasons, /Duplicate email in file/);
  assert.match(reasons, /Invalid join date/);
});

test('patch mapping, submit, mapping locked while pending', async () => {
  const mapping = {
    name: 'Customer Name', email: 'E-mail Address', phone: 'Mobile No',
    company: 'Company / Org', joinDate: 'Joined On',
  };
  const patch = await request(ctx.app).patch(`/api/imports/${ctx.importId}/mapping`)
    .set(auth(ctx.operatorToken)).send({ mapping });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  const submit = await request(ctx.app).post(`/api/imports/${ctx.importId}/submit`)
    .set(auth(ctx.operatorToken)).send({});
  assert.equal(submit.status, 200);
  assert.equal(submit.body.import.status, 'pending_approval');
  const locked = await request(ctx.app).patch(`/api/imports/${ctx.importId}/mapping`)
    .set(auth(ctx.operatorToken)).send({ mapping });
  assert.equal(locked.status, 409);
});

test('self-approve blocked (RBAC and literal own-work check), approver approves', async () => {
  // Operator has no approve permission at all.
  const byOperator = await request(ctx.app).post(`/api/imports/${ctx.importId}/decide`)
    .set(auth(ctx.operatorToken)).send({ approved: true });
  assert.equal(byOperator.status, 403);
  // Literal own-work guard: even if the operator is re-roled to approver, decide is refused.
  const toApprover = await request(ctx.app).patch(`/api/admin/users/${ctx.operatorId}`)
    .set(auth(ctx.adminToken)).send({ role: 'approver', department: 'implementation' });
  assert.equal(toApprover.status, 200, JSON.stringify(toApprover.body));
  const selfApprove = await request(ctx.app).post(`/api/imports/${ctx.importId}/decide`)
    .set(auth(ctx.operatorToken)).send({ approved: true });
  assert.equal(selfApprove.status, 403);
  assert.match(selfApprove.body.error, /Nobody approves their own work/);
  const back = await request(ctx.app).patch(`/api/admin/users/${ctx.operatorId}`)
    .set(auth(ctx.adminToken)).send({ role: 'operator', department: 'implementation' });
  assert.equal(back.status, 200);
  // A different approver can approve.
  const approve = await request(ctx.app).post(`/api/imports/${ctx.importId}/decide`)
    .set(auth(ctx.approverToken)).send({ approved: true, note: 'Mapping checked' });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  assert.equal(approve.body.import.status, 'approved');
  assert.equal(approve.body.import.approverId, ctx.approverId);
});

test('run import: counts reconcile, customers persisted, re-run blocked', async () => {
  const run = await request(ctx.app).post(`/api/imports/${ctx.importId}/run`)
    .set(auth(ctx.operatorToken)).send({});
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.import.status, 'completed');
  assert.deepEqual(run.body.import.counts, { total: 8, accepted: 4, rejected: 4, duplicates: 1 });
  assert.equal(run.body.reconciled, true);
  const customers = await ctx.models.Customer.find({}).lean();
  assert.equal(customers.length, 4);
  assert.deepEqual(customers.map((c) => c.email).sort(),
    ['asha@acme.in', 'ben@globex.com', 'dev@umbrella.co', 'gopal@wayne.in']);
  const rerun = await request(ctx.app).post(`/api/imports/${ctx.importId}/run`)
    .set(auth(ctx.operatorToken)).send({});
  assert.equal(rerun.status, 409);
});

test('rejected.csv download and history list/detail', async () => {
  const csv = await request(ctx.app).get(`/api/imports/${ctx.importId}/rejected.csv`)
    .set(auth(ctx.operatorToken));
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  const lines = csv.text.trim().split('\n');
  assert.equal(lines[0], 'rowNumber,name,email,phone,company,joinDate,reasons');
  assert.equal(lines.length, 5); // header + 4 rejected rows
  assert.match(csv.text, /Missing name/);
  assert.match(csv.text, /Duplicate email in file/);

  const history = await request(ctx.app).get('/api/imports').set(auth(ctx.operatorToken));
  assert.equal(history.status, 200);
  assert.equal(history.body.imports.length, 1);
  assert.equal(history.body.imports[0].status, 'completed');
  const detail = await request(ctx.app).get(`/api/imports/${ctx.importId}`).set(auth(ctx.approverToken));
  assert.equal(detail.status, 200);
  assert.ok(detail.body.import.versions.length >= 5);
});

test('audit log records the whole flow', async () => {
  const res = await request(ctx.app).get('/api/audit').set(auth(ctx.adminToken));
  assert.equal(res.status, 200);
  const actions = res.body.audit.map((a) => a.action);
  for (const expected of [
    'Invite created', 'Account created from invite', 'Authority sign-in',
    'File uploaded', 'Mapping updated', 'Submitted for approval',
    'Import approved', 'Import completed', 'Rejected rows downloaded',
  ]) assert.ok(actions.includes(expected), `missing audit action: ${expected} (got: ${actions.join(', ')})`);
  // Operator cannot view audit (no viewAudit in operator/implementation).
  const denied = await request(ctx.app).get('/api/audit').set(auth(ctx.operatorToken));
  assert.equal(denied.status, 403);
});

test('workspace chat, internal mail, comment, pinned decision', async () => {
  const ws = await request(ctx.app).get('/api/workspace').set(auth(ctx.operatorToken));
  assert.equal(ws.status, 200);
  assert.equal(ws.body.members.length, 3);

  const chat = await request(ctx.app).post('/api/workspace/chat').set(auth(ctx.operatorToken))
    .send({ text: 'Import done, please check rejected rows.', importId: ctx.importId });
  assert.equal(chat.status, 201, JSON.stringify(chat.body));

  const mail = await request(ctx.app).post('/api/workspace/mail').set(auth(ctx.operatorToken))
    .send({ toRole: 'approver', subject: 'Rejected rows ready', body: '4 rows need fixing.' });
  assert.equal(mail.status, 201, JSON.stringify(mail.body));
  const inbox = await request(ctx.app).get('/api/workspace/mail').set(auth(ctx.approverToken));
  assert.equal(inbox.status, 200);
  assert.ok(inbox.body.mail.some((m) => m.subject === 'Rejected rows ready'));
  const read = await request(ctx.app).post(`/api/workspace/mail/${mail.body.mail._id}/read`)
    .set(auth(ctx.approverToken)).send({});
  assert.equal(read.status, 200);

  const comment = await request(ctx.app).post('/api/workspace/comments').set(auth(ctx.approverToken))
    .send({ targetType: 'rejected-row', targetRef: 'asha@acme.in', text: 'Duplicate confirmed.', importId: ctx.importId });
  assert.equal(comment.status, 201, JSON.stringify(comment.body));

  const pin = await request(ctx.app).post('/api/workspace/pin').set(auth(ctx.approverToken))
    .send({ text: 'Decision: duplicates are rejected, never merged.' });
  assert.equal(pin.status, 201, JSON.stringify(pin.body));
  assert.equal(pin.body.pinnedDecisions[0].text, 'Decision: duplicates are rejected, never merged.');

  const after = await request(ctx.app).get('/api/workspace').set(auth(ctx.approverToken));
  assert.ok(after.body.chat.some((m) => m.text.includes('rejected rows')));
  assert.ok(after.body.comments.some((c) => c.text === 'Duplicate confirmed.'));
});
