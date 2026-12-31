// UI verification harness (not run by `npm test` — filename is not *.test.js).
// Serves the built dist/ + the real Express API + in-memory MongoDB on one
// origin (mirrors the Vercel rewrite setup), seeds admin/operator/approver,
// then drives headless Chrome via playwright-core:
//   login screen renders, role+department selection, invalid combo blocked,
//   live operator login, console errors, screenshots.
// Usage: npm run build && node tests/ui.harness.mjs
// Browser: playwright-core's downloaded headless shell
// (./node_modules/.bin/playwright-core install chromium --only-shell),
// or $CHROME_PATH to use a specific Chrome binary. Note: /opt/meta-chromium/chrome
// refuses to start outside the Hatch browser sandbox ("WebGL domain policy").
import express from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { chromium } from 'playwright-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { getModels } from '../server/models.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const dbPath = await mkdtemp(join(root, '.mongo-ui-'));
const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
await mongoose.connect(mongod.getUri());
const models = getModels();
await Promise.all(Object.values(models).map((m) => m.init()));
const ws = await models.Workspace.create({ name: 'Client Onboarding' });
for (const [email, role, department] of [
  ['admin@example.com', 'admin', 'engineering'],
  ['operator@example.com', 'operator', 'implementation'],
  ['approver@example.com', 'approver', 'client-data-owner'],
]) {
  await models.User.create({
    workspaceId: ws._id, email, name: role,
    passwordHash: await bcrypt.hash(`${role}-password-1`, 4), role, department,
  });
}

const app = createApp({
  config: { jwtSecret: 'ui-harness-secret-0123456789abcd', jwtExpiresIn: '1h' },
  models,
});
app.use(express.static(join(root, 'dist')));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(join(root, 'dist', 'index.html')));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
console.log(`Serving dist + API at ${base}`);

const health = await fetch(`${base}/api/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));
check('API /api/health same-origin', health.ok === true, JSON.stringify(health));

let browser;
try {
  browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${m.text()} @ ${m.location().url || '?'}`); });
  page.on('requestfailed', (r) => failedRequests.push(`${r.url()} (${r.failure()?.errorText})`));
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(base, { waitUntil: 'networkidle' });
  check('page title', (await page.title()) === 'Client Data Onboarding Studio', await page.title());
  check('login heading renders', await page.getByRole('heading', { name: 'Who is handling this?' }).isVisible());
  check('hero heading renders', await page.getByRole('heading', { name: /Messy customer data/ }).isVisible());
  const roleCards = page.locator('fieldset').nth(0).locator('.role-card');
  const deptCards = page.locator('fieldset').nth(1).locator('.role-card');
  for (const role of ['Admin', 'Operator', 'Approver']) {
    check(`role card: ${role}`, await roleCards.filter({ hasText: role }).first().isVisible());
  }
  const submit = page.locator('button[type="submit"]');
  check('submit disabled before role+department', await submit.isDisabled());

  // Invalid combo: Approver + Engineering has no access.
  await roleCards.filter({ hasText: 'Approver' }).first().click();
  await deptCards.filter({ hasText: 'Engineering' }).first().click();
  check('invalid combo message', (await page.locator('[role="status"]').innerText()).includes('has no access'));
  check('submit disabled for invalid combo', await submit.isDisabled());
  await page.screenshot({ path: join(root, 'ui-test-login.png'), fullPage: true });

  // Valid live login as Operator · Implementation.
  await roleCards.filter({ hasText: 'Operator' }).first().click();
  await deptCards.filter({ hasText: 'Implementation' }).first().click();
  check('submit enabled for valid combo', await submit.isEnabled(), await submit.innerText());
  await page.fill('#email', 'operator@example.com');
  await page.fill('#password', 'operator-password-1');
  await submit.click();
  await page.waitForSelector('.side-nav', { timeout: 15000 });
  const navText = await page.locator('.side-nav').innerText();
  check('operator nav after live login', /Upload/.test(navText) && /Virtual workspace/.test(navText), navText.split('\n').slice(0, 6).join(' | '));
  check('live backend indicator', navText.includes('Live backend'));
  check('role badge', (await page.locator('.role-badge').innerText()).includes('Operator'));
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(root, 'ui-test-operator.png'), fullPage: true });

  // Sign out returns to login.
  await page.getByRole('button', { name: 'Sign out' }).click();
  check('sign out returns to login', await page.getByRole('heading', { name: 'Who is handling this?' }).isVisible());

  // External asset failures (e.g. Google Fonts blocked by a sandbox proxy) are
  // reported but do not fail the app check; same-origin errors do.
  const appErrors = consoleErrors.filter((e) => e.includes(base));
  const externalFailures = failedRequests.filter((u) => !u.startsWith(base));
  if (externalFailures.length) console.log(`WARN  external requests failed: ${externalFailures.join(' ;; ')}`);
  check('no same-origin console errors', appErrors.length === 0, appErrors.join(' ;; '));
  check('no same-origin request failures', failedRequests.every((u) => !u.startsWith(base)),
    failedRequests.filter((u) => u.startsWith(base)).join(' ;; '));
  check('no page errors', pageErrors.length === 0, pageErrors.join(' ;; '));
} finally {
  await browser?.close();
  server.close();
  await mongoose.disconnect();
  await mongod.stop();
  await rm(dbPath, { recursive: true, force: true });
}
const passed = checks.filter((c) => c.ok).length;
console.log(`\nUI checks: ${passed}/${checks.length} passed`);
