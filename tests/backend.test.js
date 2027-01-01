import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { suggestMapping, fakeSamples, suggestMappingWithLlm } from '../server/mapping.js';
import { validateRows, parseDate, checksum, rejectedCsv } from '../server/validation.js';
import { parseUpload } from '../server/parseFile.js';
import { can, isValidCombo } from '../server/rbac.js';
import { createApp } from '../server/app.js';

const HEADERS = ['Customer Name', 'E-mail Address', 'Mobile No', 'Company / Org', 'Joined On', 'Notes'];
const ROWS = [
  ['Asha Rao', 'asha@acme.in', '+91 98765 43210', 'Acme', '2026-01-12', ''],
  ['', 'noname@acme.in', '+91 90000 11111', 'Acme', '2026-03-01', ''],
  ['Asha Rao', 'asha@acme.in', '+91 98765 43210', 'Acme', '2026-01-12', ''],
  ['Farah Khan', 'farah@stark.in', '+91 97654 32109', 'Stark', 'not-a-date', ''],
];

test('mapping: messy headers map to customer schema', () => {
  const { mapping } = suggestMapping(HEADERS, ROWS);
  assert.deepEqual(mapping, { name: 'Customer Name', email: 'E-mail Address', phone: 'Mobile No', company: 'Company / Org', joinDate: 'Joined On' });
});
test('mapping: sample-type hint finds email column', () => {
  const { mapping } = suggestMapping(['Col A', 'Col B'], [['x', 'a@b.com'], ['y', 'c@d.com']]);
  assert.equal(mapping.email, 'Col B');
});
test('llm: only fake samples are prepared, rules used without key', async () => {
  assert.ok(fakeSamples(HEADERS).every((s) => !JSON.stringify(s).includes('asha')));
  const out = await suggestMappingWithLlm(HEADERS, {});
  assert.equal(out.source, 'rules');
});
test('validation: reasons, dedupe, reconciliation', () => {
  const { mapping } = suggestMapping(HEADERS, ROWS);
  const { accepted, rejected, total } = validateRows(HEADERS, ROWS, mapping);
  assert.equal(accepted.length + rejected.length, total);
  assert.equal(accepted.length, 1);
  assert.ok(rejected.some((r) => r.reasons.includes('Missing name')));
  assert.ok(rejected.some((r) => r.reasons.some((x) => x.includes('Duplicate'))));
  assert.ok(rejected.some((r) => r.reasons.includes('Invalid join date')));
  assert.match(rejectedCsv(rejected), /rowNumber,name,email/);
});
test('validation: existing email is duplicate, DD/MM/YYYY parses', () => {
  const { mapping } = suggestMapping(HEADERS, ROWS);
  const { rejected } = validateRows(HEADERS, [ROWS[0]], mapping, new Set(['asha@acme.in']));
  assert.ok(rejected[0].reasons.some((x) => x.includes('already imported')));
  assert.equal(parseDate('12/02/2026').toISOString().slice(0, 10), '2026-02-12');
});
test('checksum changes when mapping changes', () => {
  assert.notEqual(checksum(HEADERS, ROWS, { email: 'E-mail Address' }), checksum(HEADERS, ROWS, { email: 'Notes' }));
});
test('parse: sample CSV and XLSX, limits enforced', () => {
  const csv = parseUpload(readFileSync(new URL('../samples/messy-customers.csv', import.meta.url)), 'messy.csv');
  assert.equal(csv.rows.length, 8);
  const xlsx = parseUpload(readFileSync(new URL('../samples/messy-customers.xlsx', import.meta.url)), 'messy.xlsx');
  assert.equal(xlsx.headers[1], 'E-mail Address');
  assert.throws(() => parseUpload(Buffer.from('a,b\n1,2'), 'x.txt'), /Only CSV or XLSX/);
});
test('rbac: role x department matrix', () => {
  assert.equal(isValidCombo('approver', 'engineering'), false);
  assert.equal(can({ role: 'operator', department: 'customer-success' }, 'run'), false);
  assert.equal(can({ role: 'operator', department: 'implementation' }, 'run'), true);
  assert.equal(can({ role: 'approver', department: 'data-security' }, 'approve'), false);
  assert.equal(can({ role: 'admin', department: 'engineering' }, 'upload'), false);
});

// --- Auth/RBAC integration with in-memory fake models (no Atlas needed) ---
function fakeModels(users) {
  const audit = [];
  const workspaces = [];
  const claims = new Map();
  return {
    audit, workspaces, claims,
    User: {
      findOne: async (f) => users.find((u) => u.email === f.email) || null,
      findById: async (id) => users.find((u) => String(u._id) === String(id)) || null,
      find: () => ({ lean: async () => users }),
      countDocuments: async () => users.length,
      create: async (d) => {
        if (users.some((u) => String(u.workspaceId) === String(d.workspaceId) && u.email === d.email))
          throw Object.assign(new Error('duplicate'), { code: 11000 });
        const u = { _id: `u${users.length + 1}`, status: 'active', ...d };
        users.push(u); return u;
      },
    },
    Workspace: {
      findOne: async (f) => workspaces.find((w) => w.name === f.name) || null,
      create: async (d) => { const w = { _id: `w${workspaces.length + 1}`, ...d }; workspaces.push(w); return w; },
    },
    BootstrapState: {
      create: async (d) => {
        if (claims.has(d._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
        const c = { claimedAt: new Date(), ...d }; claims.set(d._id, c); return c;
      },
      deleteOne: async (f) => {
        const c = claims.get(f._id);
        const staleOk = !f.claimedAt || (c && c.claimedAt < f.claimedAt.$lt);
        if (c && staleOk) { claims.delete(f._id); return { deletedCount: 1 }; }
        return { deletedCount: 0 };
      },
    },
    AuditLog: { create: async (d) => { audit.push(d); return d; } },
    Invite: { findOne: async () => null },
  };
}
test('auth: login, role mismatch, RBAC 403, invite-only register', async () => {
  const users = [
    { _id: 'u1', workspaceId: 'w1', email: 'op@company.com', passwordHash: await bcrypt.hash('password123', 4), role: 'operator', department: 'implementation', status: 'active' },
    { _id: 'u2', workspaceId: 'w1', email: 'admin@company.com', passwordHash: await bcrypt.hash('password123', 4), role: 'admin', department: 'engineering', status: 'active' },
  ];
  const models = fakeModels(users);
  const app = createApp({ config: { jwtSecret: 'test-secret-test-secret-123456', jwtExpiresIn: '1h' }, models });
  const bad = await request(app).post('/api/auth/login').send({ email: 'op@company.com', password: 'wrong' });
  assert.equal(bad.status, 401);
  const mismatch = await request(app).post('/api/auth/login').send({ email: 'op@company.com', password: 'password123', role: 'admin', department: 'engineering' });
  assert.equal(mismatch.status, 403);
  const ok = await request(app).post('/api/auth/login').send({ email: 'op@company.com', password: 'password123', role: 'operator', department: 'implementation' });
  assert.equal(ok.status, 200); assert.ok(ok.body.token);
  const forbidden = await request(app).get('/api/admin/users').set('authorization', `Bearer ${ok.body.token}`);
  assert.equal(forbidden.status, 403);
  const noInvite = await request(app).post('/api/auth/register').send({ inviteToken: 'nope', password: 'password123' });
  assert.equal(noInvite.status, 400);
  const health = await request(app).get('/api/health');
  assert.equal(health.body.ok, true);
});

test('bootstrap: allowed at zero users, then closed permanently', async () => {
  const users = [];
  const models = fakeModels(users);
  const app = createApp({ config: { jwtSecret: 'test-secret-test-secret-123456', jwtExpiresIn: '1h' }, models });
  // Invalid input is rejected without burning the one-time claim.
  const short = await request(app).post('/api/auth/bootstrap-admin')
    .send({ email: 'boss@company.com', password: 'short' });
  assert.equal(short.status, 400);
  const badEmail = await request(app).post('/api/auth/bootstrap-admin')
    .send({ email: 'not-an-email', password: 'long-enough-1' });
  assert.equal(badEmail.status, 400);
  assert.equal(users.length, 0);
  // Zero users: first Admin is created in a fresh workspace.
  const ok = await request(app).post('/api/auth/bootstrap-admin')
    .send({ email: 'Boss@Company.com', password: 'long-enough-1' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.user.email, 'boss@company.com');
  assert.equal(ok.body.user.role, 'admin');
  assert.equal(ok.body.user.department, 'engineering');
  assert.ok(!JSON.stringify(ok.body).includes('long-enough-1'), 'password must not be returned');
  assert.ok(!('passwordHash' in ok.body.user), 'hash must not be returned');
  assert.equal(users.length, 1);
  assert.ok(await bcrypt.compare('long-enough-1', users[0].passwordHash), 'stored hash verifies');
  assert.equal(models.workspaces.length, 1);
  assert.equal(models.workspaces[0].name, 'Client Onboarding');
  assert.ok(models.audit.some((a) => a.action === 'First Admin created via bootstrap'));
  // The new Admin can log in through the normal invite-only login.
  const login = await request(app).post('/api/auth/login')
    .send({ email: 'boss@company.com', password: 'long-enough-1', role: 'admin', department: 'engineering' });
  assert.equal(login.status, 200);
  // Any later bootstrap attempt is refused, even with a different email.
  const again = await request(app).post('/api/auth/bootstrap-admin')
    .send({ email: 'second@company.com', password: 'long-enough-2' });
  assert.equal(again.status, 403);
  assert.equal(users.length, 1);
});

test('bootstrap: blocked when a user already exists', async () => {
  const users = [
    { _id: 'u1', workspaceId: 'w1', email: 'admin@company.com', passwordHash: await bcrypt.hash('password123', 4), role: 'admin', department: 'engineering', status: 'active' },
  ];
  const models = fakeModels(users);
  const app = createApp({ config: { jwtSecret: 'test-secret-test-secret-123456', jwtExpiresIn: '1h' }, models });
  const res = await request(app).post('/api/auth/bootstrap-admin')
    .send({ email: 'new@company.com', password: 'long-enough-1' });
  assert.equal(res.status, 403);
  assert.equal(users.length, 1);
  assert.equal(models.workspaces.length, 0);
});

test('bootstrap: simultaneous attempts create exactly one Admin', async () => {
  const users = [];
  const models = fakeModels(users);
  const app = createApp({ config: { jwtSecret: 'test-secret-test-secret-123456', jwtExpiresIn: '1h' }, models });
  const [a, b] = await Promise.all([
    request(app).post('/api/auth/bootstrap-admin').send({ email: 'a@company.com', password: 'long-enough-1' }),
    request(app).post('/api/auth/bootstrap-admin').send({ email: 'b@company.com', password: 'long-enough-2' }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 403]);
  assert.equal(users.length, 1);
});
