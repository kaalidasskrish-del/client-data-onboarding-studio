import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { createHash, randomBytes } from 'node:crypto';
import { can, isValidCombo, seesAllDepartments, ROLES, DEPARTMENTS } from './rbac.js';
import { suggestMapping, suggestMappingWithLlm, TARGETS } from './mapping.js';
import { validateRows, checksum, rejectedCsv } from './validation.js';
import { parseUpload, MAX_BYTES } from './parseFile.js';

const hashToken = (t) => createHash('sha256').update(t).digest('hex');
const publicUser = (u) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role, department: u.department, workspaceId: String(u.workspaceId) });
const err = (status, message) => Object.assign(new Error(message), { status });

export function createApp({ config, models }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  if (config.corsOrigin) app.use((req, res, next) => {
    res.set('access-control-allow-origin', config.corsOrigin);
    res.set('access-control-allow-headers', 'content-type,authorization');
    res.set('access-control-allow-methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  const audit = (user, action, detail, importId) => models.AuditLog.create({
    workspaceId: user.workspaceId, actorId: user._id, actorEmail: user.email,
    role: user.role, department: user.department, action, detail, importId,
  }).catch(() => {});

  async function auth(req, res, next) {
    try {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!token) throw err(401, 'Login required.');
      const payload = jwt.verify(token, config.jwtSecret);
      const user = await models.User.findById(payload.sub);
      if (!user || user.status === 'disabled') throw err(401, 'Account not active.');
      if (!isValidCombo(user.role, user.department)) throw err(403, 'Your role/department combination has no access. Ask an Admin.');
      req.user = user; next();
    } catch (e) { next(e.status ? e : err(401, 'Invalid or expired token.')); }
  }
  const requireAction = (action) => (req, res, next) =>
    can(req.user, action) ? next() : next(err(403, `${req.user.role} (${req.user.department}) cannot do this.`));
  const sign = (user) => jwt.sign({ sub: String(user._id) }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

  app.get('/api/health', (req, res) => res.json({ ok: true, service: 'client-data-onboarding-studio' }));

  // ---- Auth: invite-only, no public signup ----
  // One-time first-Admin bootstrap: works ONLY while zero users exist.
  // A singleton claim document (fixed _id) makes the claim atomic across
  // instances, so two simultaneous attempts cannot both create an Admin;
  // an in-process queue serialises attempts within one instance too.
  // Once any user exists this returns 403 permanently.
  let bootstrapQueue = Promise.resolve();
  async function handleBootstrap(req, res, next) {
    let claimed = false;
    let created = false;
    try {
      const email = String(req.body?.email || '').toLowerCase().trim();
      const password = req.body?.password;
      const name = String(req.body?.name || '').trim().slice(0, 80) || 'Admin';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 8)
        throw err(400, 'A valid email and a password of 8+ characters are required.');
      if (await models.User.countDocuments() > 0)
        throw err(403, 'Bootstrap is closed: an account already exists. Log in or ask an Admin for an invite.');
      try {
        await models.BootstrapState.create({ _id: 'first-admin' });
        claimed = true;
      } catch (e) {
        if (e.code !== 11000) throw e;
        // Claim already taken. If a user now exists, bootstrap is closed for
        // good. If no user exists and the claim is stale (crashed attempt),
        // release it once and retry; otherwise another attempt is in flight.
        if (await models.User.countDocuments() > 0)
          throw err(403, 'Bootstrap is closed: an account already exists. Log in or ask an Admin for an invite.');
        const staleBefore = new Date(Date.now() - 5 * 60 * 1000);
        const released = await models.BootstrapState.deleteOne({ _id: 'first-admin', claimedAt: { $lt: staleBefore } });
        if (!released?.deletedCount)
          throw err(403, 'Bootstrap is already in progress. Wait a moment, then log in.');
        await models.BootstrapState.create({ _id: 'first-admin' });
        claimed = true;
      }
      // Re-check after claiming: a user may have been seeded meanwhile.
      if (await models.User.countDocuments() > 0)
        throw err(403, 'Bootstrap is closed: an account already exists. Log in or ask an Admin for an invite.');
      let workspace = await models.Workspace.findOne({ name: 'Client Onboarding' });
      if (!workspace) workspace = await models.Workspace.create({ name: 'Client Onboarding' });
      const user = await models.User.create({
        workspaceId: workspace._id, email, name,
        passwordHash: await bcrypt.hash(password, 12), role: 'admin', department: 'engineering',
      });
      created = true;
      await audit(user, 'First Admin created via bootstrap', 'admin · engineering');
      res.status(201).json({
        ok: true,
        message: 'First Admin created. Now log in as Admin · Engineering.',
        user: publicUser(user),
      });
    } catch (e) {
      // Transient failure before creation: release our claim so a retry works.
      // If a user exists now, keep the claim so bootstrap stays closed.
      if (claimed && !created) {
        try {
          if (await models.User.countDocuments() === 0)
            await models.BootstrapState.deleteOne({ _id: 'first-admin' });
        } catch { /* claim stays; stale-claim release above covers retry */ }
      }
      next(e.code === 11000
        ? err(403, 'Bootstrap is closed: an account already exists. Log in or ask an Admin for an invite.')
        : e);
    }
  }
  app.post('/api/auth/bootstrap-admin', (req, res, next) => {
    bootstrapQueue = bootstrapQueue.then(() => handleBootstrap(req, res, next)).catch(() => {});
  });

  app.post('/api/auth/register', async (req, res, next) => {
    try {
      const { inviteToken, name, password } = req.body || {};
      if (!inviteToken || !password || password.length < 8) throw err(400, 'Invite token and a password of 8+ characters are required.');
      const invite = await models.Invite.findOne({ tokenHash: hashToken(inviteToken) });
      if (!invite || invite.usedAt || new Date(invite.expiresAt) < new Date()) throw err(400, 'Invite is invalid, used or expired.');
      if (!isValidCombo(invite.role, invite.department)) throw err(403, 'Invite role/department has no access.');
      const existing = await models.User.findOne({ workspaceId: invite.workspaceId, email: invite.email });
      if (existing) throw err(409, 'Account already exists. Please log in.');
      const user = await models.User.create({
        workspaceId: invite.workspaceId, email: invite.email, name: name || '',
        passwordHash: await bcrypt.hash(password, 12), role: invite.role, department: invite.department,
      });
      invite.usedAt = new Date(); await invite.save();
      await audit(user, 'Account created from invite', `${user.role} · ${user.department}`);
      res.status(201).json({ token: sign(user), user: publicUser(user) });
    } catch (e) { next(e); }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const { email, password, role, department } = req.body || {};
      const user = await models.User.findOne({ email: String(email || '').toLowerCase().trim() });
      if (!user || !(await bcrypt.compare(String(password || ''), user.passwordHash))) throw err(401, 'Email or password is wrong.');
      if (user.status === 'disabled') throw err(403, 'Account disabled. Ask an Admin.');
      if (!isValidCombo(user.role, user.department)) throw err(403, 'Your role/department combination has no access.');
      // Server is authoritative: selected role/department must match the account.
      if ((role && role !== user.role) || (department && department !== user.department))
        throw err(403, `This account is ${user.role} · ${user.department}. Select that role and department.`);
      await audit(user, 'Authority sign-in', `${user.role} · ${user.department}`);
      res.json({ token: sign(user), user: publicUser(user) });
    } catch (e) { next(e); }
  });
  app.get('/api/auth/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

  // ---- Admin: users, invites, settings, audit ----
  app.get('/api/admin/users', auth, requireAction('manageUsers'), async (req, res, next) => {
    try { res.json({ users: (await models.User.find({ workspaceId: req.user.workspaceId }).lean()).map(publicUser) }); } catch (e) { next(e); }
  });
  app.post('/api/admin/invites', auth, requireAction('manageUsers'), async (req, res, next) => {
    try {
      const { email, role, department } = req.body || {};
      if (!email || !ROLES.includes(role) || !DEPARTMENTS.includes(department)) throw err(400, 'Email, valid role and department required.');
      if (!isValidCombo(role, department)) throw err(400, 'That role/department combination has no access.');
      const token = randomBytes(24).toString('hex');
      await models.Invite.create({
        workspaceId: req.user.workspaceId, email: String(email).toLowerCase().trim(), role, department,
        tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 7 * 864e5), createdBy: req.user._id,
      });
      await audit(req.user, 'Invite created', `${email} · ${role} · ${department}`);
      res.status(201).json({ inviteToken: token, note: 'Share this token once with the invitee. It expires in 7 days.' });
    } catch (e) { next(e); }
  });
  app.patch('/api/admin/users/:id', auth, requireAction('manageUsers'), async (req, res, next) => {
    try {
      const target = await models.User.findOne({ _id: req.params.id, workspaceId: req.user.workspaceId });
      if (!target) throw err(404, 'User not found.');
      const role = req.body.role || target.role; const department = req.body.department || target.department;
      if (!isValidCombo(role, department)) throw err(400, 'That role/department combination has no access.');
      target.role = role; target.department = department;
      if (req.body.status) target.status = req.body.status;
      await target.save();
      await audit(req.user, 'User access changed', `${target.email} → ${role} · ${department}`);
      res.json({ user: publicUser(target) });
    } catch (e) { next(e); }
  });
  app.get('/api/audit', auth, requireAction('viewAudit'), async (req, res, next) => {
    try {
      const filter = { workspaceId: req.user.workspaceId };
      if (req.query.department) filter.department = req.query.department;
      const logs = await models.AuditLog.find(filter).sort({ createdAt: -1 }).limit(200).lean();
      res.json({ audit: logs });
    } catch (e) { next(e); }
  });

  // ---- Imports ----
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });
  const importScope = (user) => seesAllDepartments(user)
    ? { workspaceId: user.workspaceId }
    : { workspaceId: user.workspaceId, $or: [{ department: user.department }, { operatorId: user._id }, { approverId: user._id }] };
  async function getImport(req) {
    const job = await models.ImportJob.findOne({ _id: req.params.id, ...importScope(req.user) });
    if (!job) throw err(404, 'Import not found in your scope.');
    return job;
  }
  const previewOf = async (job) => {
    const existing = new Set((await models.Customer.find({ workspaceId: job.workspaceId }).select('email').lean()).map((c) => c.email));
    const mapping = job.mapping instanceof Map ? Object.fromEntries(job.mapping) : job.mapping;
    return validateRows(job.headers, job.rows, mapping, existing);
  };
  const jobView = (job, preview) => ({
    id: String(job._id), fileName: job.fileName, status: job.status, department: job.department,
    headers: job.headers, mapping: job.mapping instanceof Map ? Object.fromEntries(job.mapping) : job.mapping,
    mappingSource: job.mappingSource, checksum: job.checksum, counts: job.counts,
    operatorId: String(job.operatorId), approverId: job.approverId ? String(job.approverId) : null,
    reviewNote: job.reviewNote, versions: job.versions, createdAt: job.createdAt,
    ...(preview ? { preview: { accepted: preview.accepted.length, rejected: preview.rejected } } : {}),
  });

  app.post('/api/imports/upload', auth, requireAction('upload'), upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) throw err(400, 'Attach a CSV or XLSX file as "file".');
      const { headers, rows } = parseUpload(req.file.buffer, req.file.originalname);
      const suggestion = await suggestMappingWithLlm(headers, config);
      const job = await models.ImportJob.create({
        workspaceId: req.user.workspaceId, fileName: req.file.originalname, department: req.user.department,
        headers, rows, mapping: suggestion.mapping, mappingSource: suggestion.source,
        operatorId: req.user._id, checksum: checksum(headers, rows, suggestion.mapping),
        counts: { total: rows.length }, versions: [{ what: 'Workspace created — file uploaded', by: req.user._id }],
      });
      await audit(req.user, 'File uploaded', `${job.fileName} · ${rows.length} rows`, job._id);
      res.status(201).json({ import: jobView(job, await previewOf(job)), confidence: suggestion.confidence });
    } catch (e) { next(e); }
  });

  app.post('/api/imports/suggest-mapping', auth, requireAction('editMapping'), async (req, res, next) => {
    try {
      const headers = (req.body?.headers || []).map(String);
      if (!headers.length) throw err(400, 'Headers required.');
      res.json(await suggestMappingWithLlm(headers, config));
    } catch (e) { next(e); }
  });

  app.get('/api/imports', auth, async (req, res, next) => {
    try {
      const jobs = await models.ImportJob.find(importScope(req.user)).sort({ createdAt: -1 }).limit(100).lean();
      res.json({ imports: jobs.map((j) => jobView(j)) });
    } catch (e) { next(e); }
  });
  app.get('/api/imports/:id', auth, async (req, res, next) => {
    try { const job = await getImport(req); res.json({ import: jobView(job, await previewOf(job)) }); } catch (e) { next(e); }
  });

  app.patch('/api/imports/:id/mapping', auth, requireAction('editMapping'), async (req, res, next) => {
    try {
      const job = await getImport(req);
      if (['approved', 'completed', 'pending_approval'].includes(job.status))
        throw err(409, `Mapping is locked while import is ${job.status}.`);
      const mapping = {};
      for (const t of TARGETS) if (job.headers.includes(req.body?.mapping?.[t])) mapping[t] = req.body.mapping[t];
      job.mapping = mapping; job.status = 'draft';
      job.checksum = checksum(job.headers, job.rows, mapping);
      job.versions.push({ what: 'Mapping updated', by: req.user._id });
      await job.save();
      await audit(req.user, 'Mapping updated', TARGETS.map((t) => `${t} ← ${mapping[t] || '—'}`).join(' · '), job._id);
      res.json({ import: jobView(job, await previewOf(job)) });
    } catch (e) { next(e); }
  });

  app.post('/api/imports/:id/submit', auth, requireAction('submit'), async (req, res, next) => {
    try {
      const job = await getImport(req);
      if (!['draft', 'rejected'].includes(job.status)) throw err(409, `Cannot submit from ${job.status}.`);
      const mapping = job.mapping instanceof Map ? Object.fromEntries(job.mapping) : job.mapping;
      if (!mapping.name || !mapping.email) throw err(400, 'Map at least name and email before submitting.');
      job.status = 'pending_approval'; job.versions.push({ what: 'Mapping submitted for approval', by: req.user._id });
      await job.save(); await audit(req.user, 'Submitted for approval', job.fileName, job._id);
      res.json({ import: jobView(job, await previewOf(job)) });
    } catch (e) { next(e); }
  });

  app.post('/api/imports/:id/decide', auth, requireAction('approve'), async (req, res, next) => {
    try {
      const job = await getImport(req);
      if (job.status !== 'pending_approval') throw err(409, 'Only pending imports can be decided.');
      if (String(job.operatorId) === String(req.user._id)) throw err(403, 'Nobody approves their own work.');
      const approved = req.body?.approved === true;
      job.status = approved ? 'approved' : 'rejected';
      job.approverId = req.user._id; job.reviewNote = String(req.body?.note || '');
      job.versions.push({ what: approved ? 'Import approved — mapping locked' : 'Import rejected', by: req.user._id });
      await job.save();
      await audit(req.user, approved ? 'Import approved' : 'Import rejected', `${job.fileName}${job.reviewNote ? ` · ${job.reviewNote}` : ''}`, job._id);
      res.json({ import: jobView(job, await previewOf(job)) });
    } catch (e) { next(e); }
  });

  app.post('/api/imports/:id/run', auth, requireAction('run'), async (req, res, next) => {
    try {
      const job = await getImport(req);
      if (job.status !== 'approved') throw err(409, 'Only approved imports can run.');
      const mapping = job.mapping instanceof Map ? Object.fromEntries(job.mapping) : job.mapping;
      if (checksum(job.headers, job.rows, mapping) !== job.checksum)
        throw err(409, 'Checksum mismatch — data changed after approval. Re-submit for approval.');
      const { accepted, rejected, total } = await previewOf(job);
      // Batch insert; unique workspace+email index is the last dedupe guard.
      for (let i = 0; i < accepted.length; i += 500) {
        await models.Customer.insertMany(
          accepted.slice(i, i + 500).map((c) => ({ ...c, workspaceId: job.workspaceId, importId: job._id })),
          { ordered: false },
        ).catch((e) => { if (!e.writeErrors) throw e; });
      }
      job.status = 'completed'; job.rejectedRows = rejected;
      job.counts = { total, accepted: accepted.length, rejected: rejected.length, duplicates: rejected.filter((r) => r.reasons.some((x) => x.includes('Duplicate'))).length };
      job.versions.push({ what: 'Import completed', by: req.user._id });
      await job.save();
      await audit(req.user, 'Import completed', `${accepted.length} accepted · ${rejected.length} needs fixing · total ${total}`, job._id);
      res.json({ import: jobView(job), reconciled: accepted.length + rejected.length === total });
    } catch (e) { next(e); }
  });

  app.get('/api/imports/:id/rejected.csv', auth, requireAction('downloadRejected'), async (req, res, next) => {
    try {
      const job = await getImport(req);
      const rejected = job.rejectedRows?.length ? job.rejectedRows : (await previewOf(job)).rejected;
      await audit(req.user, 'Rejected rows downloaded', `${rejected.length} rows`, job._id);
      res.set('content-type', 'text/csv').set('content-disposition', 'attachment; filename="rejected-rows.csv"').send(rejectedCsv(rejected));
    } catch (e) { next(e); }
  });

  // ---- Virtual workspace: chat, internal mail, comments, pinned decisions ----
  app.get('/api/workspace', auth, requireAction('workspace'), async (req, res, next) => {
    try {
      const [workspace, members, chat, comments] = await Promise.all([
        models.Workspace.findById(req.user.workspaceId).lean(),
        models.User.find({ workspaceId: req.user.workspaceId }).lean(),
        models.ChatMessage.find({ workspaceId: req.user.workspaceId }).sort({ createdAt: -1 }).limit(100).lean(),
        models.Comment.find({ workspaceId: req.user.workspaceId }).sort({ createdAt: -1 }).limit(100).lean(),
      ]);
      res.json({ workspace, members: members.map(publicUser), chat: chat.reverse(), comments });
    } catch (e) { next(e); }
  });
  app.post('/api/workspace/chat', auth, requireAction('chat'), async (req, res, next) => {
    try {
      const text = String(req.body?.text || '').trim();
      if (!text) throw err(400, 'Message required.');
      const msg = await models.ChatMessage.create({
        workspaceId: req.user.workspaceId, importId: req.body?.importId || undefined,
        fromId: req.user._id, fromEmail: req.user.email, role: req.user.role, department: req.user.department, text,
      });
      await audit(req.user, 'Workspace chat message', text.slice(0, 120), req.body?.importId);
      res.status(201).json({ message: msg });
    } catch (e) { next(e); }
  });
  app.post('/api/workspace/comments', auth, requireAction('comment'), async (req, res, next) => {
    try {
      const { targetType, targetRef, text, importId } = req.body || {};
      if (!['mapping', 'field', 'rejected-row'].includes(targetType) || !String(text || '').trim())
        throw err(400, 'targetType (mapping/field/rejected-row) and text required.');
      const comment = await models.Comment.create({
        workspaceId: req.user.workspaceId, importId: importId || undefined, targetType, targetRef,
        fromId: req.user._id, fromEmail: req.user.email, role: req.user.role, department: req.user.department, text: String(text).trim(),
      });
      await audit(req.user, 'Workspace comment', `${targetType} ${targetRef || ''} · ${String(text).slice(0, 100)}`, importId);
      res.status(201).json({ comment });
    } catch (e) { next(e); }
  });
  app.post('/api/workspace/pin', auth, requireAction('pinDecision'), async (req, res, next) => {
    try {
      const text = String(req.body?.text || '').trim();
      if (!text) throw err(400, 'Decision text required.');
      const workspace = await models.Workspace.findById(req.user.workspaceId);
      workspace.pinnedDecisions.unshift({ text, by: req.user._id, role: req.user.role, department: req.user.department });
      await workspace.save();
      await audit(req.user, 'Decision pinned', text.slice(0, 120));
      res.status(201).json({ pinnedDecisions: workspace.pinnedDecisions });
    } catch (e) { next(e); }
  });
  app.get('/api/workspace/mail', auth, requireAction('mail'), async (req, res, next) => {
    try {
      const mails = await models.InternalMail.find({
        workspaceId: req.user.workspaceId,
        $or: [{ toUserId: req.user._id }, { toRole: req.user.role }, { fromId: req.user._id }],
      }).sort({ createdAt: -1 }).limit(100).lean();
      res.json({ mail: mails });
    } catch (e) { next(e); }
  });
  app.post('/api/workspace/mail', auth, requireAction('mail'), async (req, res, next) => {
    try {
      const { toRole, toUserId, subject, body } = req.body || {};
      if (!subject || !body || (!toRole && !toUserId)) throw err(400, 'Recipient (toRole or toUserId), subject and body required.');
      if (toRole && !ROLES.includes(toRole)) throw err(400, 'Invalid toRole.');
      const mail = await models.InternalMail.create({
        workspaceId: req.user.workspaceId, fromId: req.user._id, fromEmail: req.user.email,
        role: req.user.role, department: req.user.department, toRole, toUserId, subject, body, readBy: [req.user._id],
      });
      await audit(req.user, 'Internal mail sent', `To ${toRole || toUserId} · ${subject}`);
      res.status(201).json({ mail });
    } catch (e) { next(e); }
  });
  app.post('/api/workspace/mail/:id/read', auth, requireAction('mail'), async (req, res, next) => {
    try {
      const mail = await models.InternalMail.findOne({ _id: req.params.id, workspaceId: req.user.workspaceId });
      if (!mail) throw err(404, 'Mail not found.');
      if (!mail.readBy.map(String).includes(String(req.user._id))) { mail.readBy.push(req.user._id); await mail.save(); }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));
  app.use((e, req, res, next) => {
    const status = e.status || (e.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    if (status >= 500) console.error(e);
    res.status(status).json({ error: status >= 500 ? 'Server error.' : e.message });
  });
  return app;
}
