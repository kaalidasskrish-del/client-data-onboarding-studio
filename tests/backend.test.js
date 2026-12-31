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
  return {
    audit,
    User: {
      findOne: async (f) => users.find((u) => u.email === f.email) || null,
      findById: async (id) => users.find((u) => String(u._id) === String(id)) || null,
      find: () => ({ lean: async () => users }),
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
