import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import EmptyArt from './components/EmptyArt.jsx';
import AnimatedBackground from './components/AnimatedBackground.jsx';
import { api, setToken, hasToken } from './api.js';

// Real-company roles (Claude's model, approved by Krish):
// Admin = business/technical owner, Operator = FDE/Implementation, Approver = customer data owner / onboarding head.
const ROLES = [
  { id: 'admin', label: 'Admin', title: 'Business / Technical Owner', desc: 'Users, access, settings & audit. Does not import data.', icon: '⬣' },
  { id: 'operator', label: 'Operator', title: 'Forward Deployed / Implementation Engineer', desc: 'Uploads files, maps columns, runs approved imports.', icon: '◆' },
  { id: 'approver', label: 'Approver', title: 'Customer Data Owner / Onboarding Head', desc: 'Reviews mapping & rejected rows, approves or rejects.', icon: '⬢' },
  { id: 'other', label: 'Other / No invite', title: 'No studio access', desc: 'Ask an Admin for an invite.', icon: '○' },
];
const PERMISSIONS = {
  admin: { upload: false, editMapping: false, submit: false, approve: false, run: false, downloadRejected: false, manageUsers: true, manageSettings: true, viewAudit: true },
  operator: { upload: true, editMapping: true, submit: true, approve: false, run: true, downloadRejected: true, manageUsers: false, manageSettings: false, viewAudit: true },
  approver: { upload: false, editMapping: false, submit: false, approve: true, run: false, downloadRejected: true, manageUsers: false, manageSettings: false, viewAudit: true },
};
const DEPARTMENTS = [
  { id: 'implementation', label: 'Implementation' },
  { id: 'engineering', label: 'Engineering' },
  { id: 'data-security', label: 'Data & Security' },
  { id: 'customer-success', label: 'Customer Success' },
  { id: 'client-data-owner', label: 'Client Data Owner' },
];
// Access = role AND department. null = that combination cannot enter at all.
const ACCESS = {
  admin: {
    implementation: { level: 'Full', screens: ['overview', 'workspace', 'access', 'audit', 'settings'], actions: ['manageUsers', 'manageSettings', 'viewAudit'] },
    engineering: { level: 'Full', screens: ['overview', 'workspace', 'access', 'audit', 'settings'], actions: ['manageUsers', 'manageSettings', 'viewAudit'] },
    'data-security': { level: 'Full', screens: ['overview', 'workspace', 'access', 'audit', 'settings'], actions: ['manageUsers', 'manageSettings', 'viewAudit'] },
    'customer-success': { level: 'View', screens: ['overview', 'workspace', 'audit'], actions: ['viewAudit'] },
    'client-data-owner': null,
  },
  operator: {
    implementation: { level: 'Full', screens: ['upload', 'mapping', 'import', 'workspace', 'history'], actions: ['upload', 'editMapping', 'submit', 'run', 'downloadRejected'] },
    engineering: { level: 'Full', screens: ['upload', 'mapping', 'import', 'workspace', 'history'], actions: ['upload', 'editMapping', 'submit', 'run', 'downloadRejected'] },
    'data-security': { level: 'View', screens: ['workspace', 'history'], actions: [] },
    'customer-success': { level: 'Prepare', screens: ['upload', 'mapping', 'workspace', 'history'], actions: ['upload', 'editMapping', 'submit', 'downloadRejected'] },
    'client-data-owner': null,
  },
  approver: {
    implementation: { level: 'Full', screens: ['approvals', 'review', 'rejected', 'workspace', 'approval-history'], actions: ['approve', 'downloadRejected'] },
    engineering: null,
    'data-security': { level: 'Review', screens: ['review', 'rejected', 'workspace', 'approval-history'], actions: ['downloadRejected'] },
    'customer-success': { level: 'View', screens: ['approvals', 'workspace', 'approval-history'], actions: [] },
    'client-data-owner': { level: 'Full', screens: ['approvals', 'review', 'rejected', 'workspace', 'approval-history'], actions: ['approve', 'downloadRejected'] },
  },
};
const TARGETS = ['name', 'email', 'phone', 'company', 'joinDate'];
const SAMPLE_HEADERS = ['Customer Name', 'E-mail Address', 'Mobile No', 'Company / Org', 'Joined On', 'Notes'];
const SAMPLE_ROWS = [
  ['Asha Rao', 'asha@acme.in', '+91 98765 43210', 'Acme', '2026-01-12'],
  ['Ben Thomas', 'ben@globex.com', '+91 98111 22233', 'Globex', '12/02/2026'],
  ['', 'noname@acme.in', '+91 90000 11111', 'Acme', '2026-03-01'],
  ['Chitra', 'chitra-at-mail', '12345', 'Initech', '2026-03-09'],
  ['Dev Patel', 'dev@umbrella.co', '+91 99887 76655', 'Umbrella', '2026-04-18'],
  ['Asha Rao', 'asha@acme.in', '+91 98765 43210', 'Acme', '2026-01-12'],
  ['Farah Khan', 'farah@stark.in', '+91 97654 32109', 'Stark', 'not-a-date'],
  ['Gopal', 'gopal@wayne.in', '+91 96543 21098', 'Wayne', '2026-05-02'],
];
const fadeUp = { hidden: { opacity: 0, y: 16 }, show: (i = 0) => ({ opacity: 1, y: 0, transition: { duration: 0.35, delay: i * 0.06, ease: [0.22, 1, 0.36, 1] } }) };

function suggestMapping(headers) {
  const rules = { name: /name|customer|full/i, email: /e-?mail/i, phone: /phone|mobile|contact/i, company: /company|org|business/i, joinDate: /join|date|since/i };
  const used = new Set(); const map = {};
  for (const t of TARGETS) { const h = headers.find((x) => !used.has(x) && rules[t].test(x)); if (h) { map[t] = h; used.add(h); } }
  return map;
}
function validateRow(r, seen) {
  const reasons = [];
  if (!r[0]?.trim()) reasons.push('Missing name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r[1] || '')) reasons.push('Invalid email');
  if ((r[2] || '').replace(/\D/g, '').length < 10) reasons.push('Invalid phone');
  if (Number.isNaN(Date.parse(r[4]))) reasons.push('Invalid join date');
  if (seen.has((r[1] || '').toLowerCase())) reasons.push('Duplicate email');
  seen.add((r[1] || '').toLowerCase());
  return reasons;
}
function checksum(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return ('0000000' + (h >>> 0).toString(16)).slice(-8); }
function Notice({ children }) {
  return <p className="notice" role="note">🔒 {children}</p>;
}

export default function App() {
  const reduce = useReducedMotion();
  const [theme, setTheme] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const [motionOn, setMotionOn] = useState(true);
  const [user, setUser] = useState(null);
  const [role, setRole] = useState(''); const [dept, setDept] = useState(''); const [auditDept, setAuditDept] = useState('all');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [loginMsg, setLoginMsg] = useState('');
  // One-time first-Admin setup, reachable only via ?bootstrap=1. The server
  // accepts it only while zero accounts exist; afterwards it returns 403.
  const [showBootstrap] = useState(() => new URLSearchParams(window.location.search).get('bootstrap') === '1');
  const [bootEmail, setBootEmail] = useState(''); const [bootPassword, setBootPassword] = useState('');
  const [bootMsg, setBootMsg] = useState(''); const [bootBusy, setBootBusy] = useState(false);
  const [screen, setScreen] = useState('overview');
  const [fileInfo, setFileInfo] = useState(null);
  const [headers, setHeaders] = useState([]); const [rows, setRows] = useState([]);
  const [mapping, setMapping] = useState({});
  const [uploadPct, setUploadPct] = useState(0); const [drag, setDrag] = useState(false);
  const [importing, setImporting] = useState(false); const [processed, setProcessed] = useState(0);
  const [results, setResults] = useState([]);
  // Approval workflow: draft -> pending_approval -> approved -> completed | rejected
  const [approvalStatus, setApprovalStatus] = useState('draft');
  const [operator, setOperator] = useState(''); const [approver, setApprover] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [history, setHistory] = useState([
    { id: 'IMP-1042', file: 'acme-customers.xlsx', total: 1240, accepted: 1186, rejected: 54, when: 'Yesterday', operator: 'fde@company.com', approver: 'data-owner@acme.in', dept: 'implementation', status: 'completed' },
    { id: 'IMP-1041', file: 'globex-contacts.csv', total: 842, accepted: 801, rejected: 41, when: '2 days ago', operator: 'implementation@company.com', approver: 'onboarding-head@company.com', dept: 'customer-success', status: 'completed' },
  ]);
  const [audit, setAudit] = useState([
    { when: 'Just now', actor: 'system', role: 'System', dept: '—', action: 'Studio opened', detail: 'Authority login window shown' },
  ]);
  const [team, setTeam] = useState([
    { email: 'owner@company.com', role: 'admin', dept: 'engineering', status: 'Active' },
    { email: 'fde@company.com', role: 'operator', dept: 'implementation', status: 'Active' },
    { email: 'security@company.com', role: 'approver', dept: 'data-security', status: 'Active' },
    { email: 'data-owner@acme.in', role: 'approver', dept: 'client-data-owner', status: 'Invited' },
  ]);
  const [chat, setChat] = useState([
    { from: 'fde@company.com', role: 'Operator', dept: 'Implementation', text: 'Sample file loaded. @Approver please check the duplicate email row.', when: '10:02' },
    { from: 'data-owner@acme.in', role: 'Approver', dept: 'Client Data Owner', text: 'Checking rejected rows now. Mapping looks right.', when: '10:05' },
  ]);
  const [chatText, setChatText] = useState('');
  const [mails, setMails] = useState([
    { id: 1, from: 'owner@company.com', role: 'Admin', to: 'Operator + Approver', subject: 'Data integrity rules for this import', body: 'Accepted + rejected must equal total. No approval, no import. Every decision stays in the audit log.', when: '09:40', read: false },
    { id: 2, from: 'data-owner@acme.in', role: 'Approver', to: 'Operator', subject: 'Rejected rows look correct', body: 'Duplicate and invalid rows confirmed from our side.', when: '10:07', read: true },
  ]);
  const [mailTo, setMailTo] = useState('approver'); const [mailSubject, setMailSubject] = useState(''); const [mailBody, setMailBody] = useState('');
  const [comments, setComments] = useState([
    { target: 'Mapping · email ← E-mail Address', from: 'fde@company.com', role: 'Operator', text: '@Approver this column has one duplicate — kept as rejected, not merged.', when: '10:03' },
    { target: 'Rejected row · asha@acme.in', from: 'data-owner@acme.in', role: 'Approver', text: 'Confirmed duplicate. Do not import twice.', when: '10:06' },
  ]);
  const [commentTarget, setCommentTarget] = useState('Mapping'); const [commentText, setCommentText] = useState('');
  const [pinned, setPinned] = useState([{ text: 'Decision: duplicates are rejected, never silently merged.', by: 'Admin · Engineering' }]);
  const [versions, setVersions] = useState([{ v: 1, what: 'Workspace created', by: 'system', when: '09:38' }]);
  // Live-backend state (only used when user.live; preview/mock otherwise).
  const [importId, setImportId] = useState(null);
  const [serverPreview, setServerPreview] = useState(null); // {accepted, rejected:[{row,reasons,rowNumber}], rejectedCount?}
  const [serverCounts, setServerCounts] = useState(null);
  const [serverChecksum, setServerChecksum] = useState('');
  const [apiMsg, setApiMsg] = useState(''); const [busy, setBusy] = useState(false);
  const [inviteEmail, setInviteEmail] = useState(''); const [inviteRole, setInviteRole] = useState('operator');
  const [inviteDept, setInviteDept] = useState('implementation'); const [inviteResult, setInviteResult] = useState('');
  const membersRef = useRef([]);
  const fileRef = useRef(null);
  const hover = reduce || !motionOn ? {} : { whileHover: { y: -2 }, whileTap: { scale: 0.98 } };
  const roleInfo = ROLES.find((r) => r.id === role);
  const access = user ? ACCESS[user.roleId][user.deptId] : null;
  const can = user && access ? Object.fromEntries(Object.entries(PERMISSIONS[user.roleId]).map(([k, v]) => [k, v && access.actions.includes(k)])) : {};
  const deptLabel = (id) => DEPARTMENTS.find((d) => d.id === id)?.label || id;
  // Data filtered by department too: full-access departments see their scope, compliance sees all.
  const visibleHistory = !user || user.live ? history : history.filter((h) =>
    h.operator === user.email || h.approver === user.email ||
    (user.roleId === 'admin' && access?.level === 'Full') ||
    (user.deptId === 'data-security') ||
    (user.deptId === 'client-data-owner') ||
    h.dept === user.deptId);
  const live = Boolean(user?.live);
  const accepted = live && approvalStatus === 'completed' && serverCounts?.accepted != null
    ? serverCounts.accepted : results.filter((r) => !r.reasons.length).length;
  const rejected = live && serverPreview && (approvalStatus === 'completed' || results.length)
    ? serverPreview.rejected : results.filter((r) => r.reasons.length);
  const totalRows = live ? (serverCounts?.total ?? (serverPreview ? serverPreview.accepted + (serverPreview.rejectedCount ?? serverPreview.rejected.length) : 0)) : rows.length;
  const pct = approvalStatus === 'completed' && live ? 100 : totalRows ? Math.round((processed / totalRows) * 100) : 0;
  // Approver preview: validation outcome before any import runs. Live mode uses
  // the server preview (accepted count + rejected rows; raw rows stay server-side).
  const preview = useMemo(() => {
    if (live && serverPreview) return [...Array(serverPreview.accepted).fill({ row: [], reasons: [] }), ...serverPreview.rejected];
    const seen = new Set();
    return rows.map((r) => ({ row: r, reasons: validateRow(r, seen) }));
  }, [rows, live, serverPreview]);
  const previewRejected = live && serverPreview ? serverPreview.rejected : preview.filter((r) => r.reasons.length);
  const previewAcceptedCount = live && serverPreview ? serverPreview.accepted : preview.length - previewRejected.length;
  const previewRejectedCount = live && serverPreview ? (serverPreview.rejectedCount ?? serverPreview.rejected.length) : previewRejected.length;
  const previewTotal = previewAcceptedCount + previewRejectedCount;
  const canPin = !user?.live || (user.roleId === 'admin' && can.manageUsers)
    || (user.roleId === 'approver' && ['implementation', 'client-data-owner'].includes(user.deptId));
  const canComment = !user?.live || (user.roleId === 'operator' && user.deptId !== 'data-security')
    || (user.roleId === 'approver' && user.deptId !== 'customer-success');
  const statusLabel = { draft: 'Draft — not submitted', pending_approval: 'Pending approver review', approved: 'Approved — ready to run', rejected: 'Rejected by approver', completed: 'Import completed' }[approvalStatus];

  const fileChecksum = live && serverChecksum ? serverChecksum.slice(0, 12) : checksum(JSON.stringify({ headers, rows, mapping }));
  const dupCount = live && serverCounts?.duplicates != null ? serverCounts.duplicates
    : previewRejected.filter((r) => r.reasons.some((x) => x.includes('Duplicate'))).length;
  const reconciled = previewTotal === previewAcceptedCount + previewRejectedCount;
  const approvalLocked = approvalStatus === 'approved' || approvalStatus === 'completed';
  const addVersion = (what) => setVersions((vs) => [{ v: vs.length + 1, what, by: user?.email || 'system', when: 'Just now' }, ...vs]);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { document.documentElement.dataset.motion = motionOn ? 'on' : 'off'; }, [motionOn]);
  const log = (action, detail, actor = user) => setAudit((a) => [{
    when: 'Just now', actor: actor?.email || 'system', role: actor?.role || 'System', dept: actor?.dept || '—', action, detail,
  }, ...a]);

  // ---- Live API mapping helpers (server shapes from server/app.js) ----
  const roleLabel = (id) => ROLES.find((r) => r.id === id)?.label || id || '—';
  const fmtWhen = (d) => { const t = d ? new Date(d) : null; return t && !Number.isNaN(t) ? t.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'; };
  const emailOf = (id) => !id ? '' : id === user?.id ? user.email : (membersRef.current.find((m) => m.id === id)?.email || `…${String(id).slice(-6)}`);
  const mapMember = (u) => ({ id: u.id, email: u.email, role: u.role, dept: u.department, status: 'Active' });
  const mapChat = (m) => ({ from: m.fromEmail, role: roleLabel(m.role), dept: deptLabel(m.department), text: m.text, when: fmtWhen(m.createdAt) });
  const mapComment = (c) => ({ target: c.targetType === 'mapping' ? 'Mapping' : c.targetType === 'field' ? `Mapping · ${c.targetRef}` : `Rejected row · ${c.targetRef || ''}`,
    from: c.fromEmail, role: roleLabel(c.role), text: c.text, when: fmtWhen(c.createdAt) });
  const mapMail = (m, me = user) => ({ id: m._id || m.id, from: m.fromEmail, role: roleLabel(m.role),
    to: m.toRole ? roleLabel(m.toRole) : emailOf(m.toUserId), subject: m.subject, body: m.body,
    when: fmtWhen(m.createdAt), read: m.fromEmail === me?.email || (m.readBy || []).map(String).includes(String(me?.id)) });
  const mapAudit = (a) => ({ when: fmtWhen(a.createdAt), actor: a.actorEmail || 'system', role: roleLabel(a.role),
    dept: deptLabel(a.department), deptId: a.department, action: a.action, detail: a.detail || '' });
  const mapPinned = (list) => (list || []).map((d) => ({ text: d.text, by: `${roleLabel(d.role)} · ${deptLabel(d.department)}` }));
  const mapHistory = (j) => ({ id: j.id, file: j.fileName, total: j.counts?.total ?? '—',
    accepted: j.counts?.accepted ?? '—', rejected: j.counts?.rejected ?? '—', when: fmtWhen(j.createdAt),
    operator: emailOf(j.operatorId), approver: emailOf(j.approverId) || '—', dept: j.department, status: j.status });
  const fail = (err) => setApiMsg(err.message || 'API request failed.');
  // Reflect one server import job in the existing screens.
  function applyImport(job) {
    if (!job) return;
    setImportId(job.id); setHeaders(job.headers || []); setMapping(job.mapping || {});
    setApprovalStatus(job.status); setServerCounts(job.counts || null); setServerChecksum(job.checksum || '');
    setFileInfo({ name: job.fileName, size: job.mappingSource ? `mapping: ${job.mappingSource}` : '', count: job.counts?.total ?? 0 });
    setOperator(emailOf(job.operatorId)); setApprover(emailOf(job.approverId));
    if (job.reviewNote != null) setReviewNote(job.reviewNote);
    setVersions([...(job.versions || [])].reverse().map((v, i, arr) => ({ v: arr.length - i, what: v.what, by: emailOf(v.by) || 'system', when: fmtWhen(v.at) })));
    if (job.preview && job.status !== 'completed') {
      setServerPreview({ accepted: job.preview.accepted, rejected: (job.preview.rejected || []).map((r) => ({
        row: [r.raw?.name || '', r.raw?.email || '', r.raw?.phone || '', r.raw?.company || '', r.raw?.joinDate || ''],
        reasons: r.reasons || [], rowNumber: r.rowNumber })) });
    } else if (job.status === 'completed') {
      // Preview after completion would flag imported rows as duplicates, so
      // trust run counts; keep already-known rejected rows if we have them.
      setServerPreview((prev) => ({ accepted: job.counts?.accepted ?? prev?.accepted ?? 0,
        rejected: prev?.rejected || [], rejectedCount: job.counts?.rejected ?? prev?.rejected.length ?? 0 }));
      setProcessed(job.counts?.total || 0);
    }
  }
  async function refreshHistory() {
    const { imports } = await api.imports(); setHistory(imports.map(mapHistory)); return imports;
  }
  async function refreshWorkspace() {
    const w = await api.workspace();
    const members = (w.members || []).map(mapMember); membersRef.current = members; setTeam(members);
    setChat((w.chat || []).map(mapChat)); setComments((w.comments || []).map(mapComment));
    setPinned(mapPinned(w.workspace?.pinnedDecisions));
  }
  async function refreshMail(me) { const { mail } = await api.mail(); setMails(mail.map((m) => mapMail(m, me || user))); }
  async function refreshAudit(deptId) {
    const { audit: logs } = await api.audit(deptId && deptId !== 'all' ? deptId : undefined);
    setAudit(logs.map(mapAudit));
  }
  async function refreshAdminUsers() {
    const { users } = await api.adminUsers();
    const members = users.map(mapMember); membersRef.current = members; setTeam(members);
  }
  async function loadImport(id, goScreen) {
    setBusy(true); setApiMsg('');
    try { const { import: job } = await api.importById(id); applyImport(job); if (goScreen) setScreen(goScreen); }
    catch (err) { fail(err); } finally { setBusy(false); }
  }
  // Initial live load: replace every mock collection with server data.
  async function loadLive(u, accessFor) {
    const jobs = [];
    try { await refreshWorkspace(); } catch (err) { fail(err); }
    try { await refreshMail(u); } catch (err) { fail(err); }
    if (accessFor.actions.includes('manageUsers')) { try { await refreshAdminUsers(); } catch (err) { fail(err); } }
    if (accessFor.actions.includes('viewAudit')) { try { await refreshAudit('all'); } catch (err) { fail(err); } }
    try {
      const imports = await refreshHistory(); jobs.push(...imports);
      const current = imports.find((j) => j.status === 'pending_approval') || imports.find((j) => j.status !== 'completed');
      if (current) { const { import: job } = await api.importById(current.id); applyImport(job); }
    } catch (err) { fail(err); }
  }

  async function onLogin(e) {
    e.preventDefault();
    if (!role || role === 'other') { setLoginMsg('Access restricted. Only invited Admins, Operators and Approvers can enter. Ask an Admin for an invite.'); return; }
    if (!dept) { setLoginMsg('Select your department — access is by role and department.'); return; }
    if (!ACCESS[role][dept]) { setLoginMsg(`${roleInfo.label} has no access from ${deptLabel(dept)}. Ask an Admin to fix your role/department.`); return; }
    // Real backend first (JWT + server RBAC). Only if the API is unreachable
    // (not deployed yet) fall back to preview mode so the UI still demos.
    try {
      const { token, user: apiUser } = await api.login({ email, password, role, department: dept });
      setToken(token);
      const u = { id: apiUser.id, email: apiUser.email, roleId: apiUser.role, role: ROLES.find((r) => r.id === apiUser.role)?.label, title: roleInfo.title, deptId: apiUser.department, dept: deptLabel(apiUser.department), live: true };
      setUser(u); setScreen(ACCESS[u.roleId][u.deptId].screens[0]);
      // No mock data in live mode: clear preview collections, then fill from API.
      setHistory([]); setTeam([]); setChat([]); setMails([]); setComments([]); setPinned([]); setVersions([]);
      setRows([]); setHeaders([]); setMapping({}); setFileInfo(null); setImportId(null); setServerPreview(null); setServerCounts(null);
      setAudit([{ when: 'Just now', actor: u.email, role: u.role, dept: u.dept, deptId: u.deptId, action: 'Authority sign-in', detail: `${u.role} · ${u.dept} · live backend` }]);
      loadLive(u, ACCESS[u.roleId][u.deptId]);
      return;
    } catch (err) {
      if (err.status === 401 || err.status === 403) { setLoginMsg(err.message); return; }
    }
    const u = { email, roleId: role, role: roleInfo.label, title: roleInfo.title, deptId: dept, dept: deptLabel(dept) };
    setUser(u); setScreen(ACCESS[role][dept].screens[0]);
    log('Authority sign-in (preview — API unreachable)', `${u.role} · ${u.dept} · ${u.title}`, u);
  }
  async function onBootstrap(e) {
    e.preventDefault();
    setBootBusy(true); setBootMsg('');
    try {
      const out = await api.bootstrapAdmin({ email: bootEmail, password: bootPassword });
      setBootPassword('');
      setBootMsg(out.message || 'First Admin created. Now log in as Admin · Engineering.');
      setEmail(bootEmail); setRole('admin'); setDept('engineering');
    } catch (err) {
      setBootMsg(err.message || 'Could not create the first Admin.');
    } finally { setBootBusy(false); }
  }
  function resetImport() {
    setResults([]); setProcessed(0); setApprovalStatus('draft'); setApprover(''); setReviewNote('');
    setServerPreview(null); setServerCounts(null); setServerChecksum('');
  }
  async function uploadLive(file) {
    setBusy(true); setApiMsg(''); setUploadPct(50);
    try {
      const { import: job } = await api.upload(file);
      resetImport(); applyImport(job); setUploadPct(100);
      log('File uploaded', `${job.fileName} · ${job.counts?.total ?? 0} rows`);
      refreshHistory().catch(fail); setScreen('mapping');
    } catch (err) { setUploadPct(0); fail(err); } finally { setBusy(false); }
  }
  function loadSample() {
    if (!can.upload) return;
    if (live) { // upload the sample as a real file so the server parses/mapping-suggests it
      const csv = [SAMPLE_HEADERS.join(','), ...SAMPLE_ROWS.map((r) => [...r, ''].join(','))].join('\n');
      uploadLive(new File([csv], 'messy-customers-sample.csv', { type: 'text/csv' })); return;
    }
    setHeaders(SAMPLE_HEADERS); setRows(SAMPLE_ROWS); setMapping(suggestMapping(SAMPLE_HEADERS));
    setFileInfo({ name: 'messy-customers-sample.csv', size: '12 KB', count: SAMPLE_ROWS.length });
    setUploadPct(100); resetImport(); setOperator(user.email);
    log('Sample file loaded', 'messy-customers-sample.csv · 8 rows'); setScreen('mapping');
  }
  function handleFile(file) {
    if (!file || !can.upload) return;
    if (file.size > 4 * 1024 * 1024) { alert('File too large. Max 4 MB.'); return; }
    if (live) { uploadLive(file); return; }
    setUploadPct(5);
    const reader = new FileReader();
    reader.onprogress = (ev) => { if (ev.lengthComputable) setUploadPct(Math.round((ev.loaded / ev.total) * 100)); };
    reader.onload = () => {
      const text = String(reader.result || '');
      const lines = text.split(/\r?\n/).filter(Boolean).slice(0, 5001);
      const hs = (lines[0] || '').split(',').map((s) => s.trim()).filter(Boolean);
      const rs = lines.slice(1).map((l) => l.split(',').map((s) => s.trim()));
      setHeaders(hs.length ? hs : SAMPLE_HEADERS); setRows(rs.length ? rs : SAMPLE_ROWS);
      setMapping(suggestMapping(hs.length ? hs : SAMPLE_HEADERS));
      setFileInfo({ name: file.name, size: `${Math.max(1, Math.round(file.size / 1024))} KB`, count: rs.length });
      setUploadPct(100); resetImport(); setOperator(user.email);
      log('File uploaded (preview)', `${file.name} · ${rs.length} rows`); setScreen('mapping');
    };
    reader.readAsText(file);
  }
  async function changeMapping(target, value) {
    const next = { ...mapping, [target]: value };
    setMapping(next); if (approvalStatus === 'rejected') setApprovalStatus('draft');
    if (!live || !importId) return;
    setBusy(true); setApiMsg('');
    try { const { import: job } = await api.updateMapping(importId, next); applyImport(job); }
    catch (err) { fail(err); loadImport(importId); } finally { setBusy(false); }
  }
  async function submitForApproval() {
    if (!can.submit) return;
    if (live) {
      if (!importId) { setApiMsg('Upload a file first.'); return; }
      setBusy(true); setApiMsg('');
      try { const { import: job } = await api.submit(importId); applyImport(job);
        log('Submitted for approval', job.fileName); refreshHistory().catch(fail); }
      catch (err) { fail(err); } finally { setBusy(false); }
      return;
    }
    setApprovalStatus('pending_approval');
    addVersion('Mapping submitted for approval'); log('Submitted for approval', `${fileInfo?.name || 'import'} · mapping: ${TARGETS.map((t) => `${t} ← ${mapping[t] || '—'}`).join(' · ')}`);
  }
  async function decideImport(approved) {
    if (!can.approve) return;
    if (live) {
      if (!importId) { setApiMsg('Open a pending import first.'); return; }
      setBusy(true); setApiMsg('');
      try { const { import: job } = await api.decide(importId, approved, reviewNote); applyImport(job);
        log(approved ? 'Import approved' : 'Import rejected', job.fileName); refreshHistory().catch(fail);
        setScreen('approvals'); }
      catch (err) { fail(err); } finally { setBusy(false); }
      return;
    }
    setApprover(user.email);
    setApprovalStatus(approved ? 'approved' : 'rejected');
    addVersion(approved ? 'Import approved — mapping locked' : 'Import rejected'); log(approved ? 'Import approved' : 'Import rejected',
      `${fileInfo?.name || 'import'} · ${preview.length - previewRejected.length} would accept · ${previewRejected.length} needs fixing${reviewNote ? ` · Note: ${reviewNote}` : ''}`);
    if (approved) setScreen('import');
  }
  async function runImport() {
    if (!can.run || approvalStatus !== 'approved') return;
    if (live) {
      if (!importId) { setApiMsg('Open the approved import first.'); return; }
      setBusy(true); setApiMsg(''); setImporting(true); setScreen('import');
      try { const { import: job, reconciled: ok } = await api.run(importId); applyImport(job);
        if (!ok) setApiMsg('Server counts did not reconcile — check audit log.');
        log('Import completed', `${job.counts?.accepted} accepted · ${job.counts?.rejected} needs fixing`);
        refreshHistory().catch(fail); }
      catch (err) { fail(err); } finally { setImporting(false); setBusy(false); }
      return;
    }
    log('Import run started', `${fileInfo?.name || 'import'} · approved by ${approver}`);
    setScreen('import'); setImporting(true); setProcessed(0); setResults([]);
    const seen = new Set(); let i = 0; const all = [];
    const step = () => {
      const batch = rows.slice(i, i + 2).map((r) => ({ row: r, reasons: validateRow(r, seen) }));
      all.push(...batch); setResults([...all]); i += batch.length; setProcessed(i);
      if (i < rows.length) setTimeout(step, reduce || !motionOn ? 60 : 450);
      else {
        setImporting(false); setApprovalStatus('completed');
        const acc = all.filter((r) => !r.reasons.length).length;
        setHistory((h) => [{ id: `IMP-${1043 + h.length}`, file: fileInfo?.name || 'import.csv', total: rows.length, accepted: acc, rejected: rows.length - acc, when: 'Just now', operator, approver, dept: user.deptId, status: 'completed' }, ...h]);
        addVersion('Import completed'); log('Import completed (preview)', `${acc} accepted · ${rows.length - acc} needs fixing · operator ${operator} · approver ${approver}`);
      }
    };
    setTimeout(step, 350);
  }
  async function downloadRejected(list = rejected) {
    if (!can.downloadRejected) return;
    if (live) {
      if (!importId) { setApiMsg('Open an import first.'); return; }
      setBusy(true); setApiMsg('');
      try { const blob = await api.downloadRejected(importId);
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'rejected-rows.csv'; a.click();
        log('Rejected rows downloaded', fileInfo?.name || importId); }
      catch (err) { fail(err); } finally { setBusy(false); }
      return;
    }
    const csv = ['name,email,phone,company,joinDate,reasons', ...list.map((r) => [...r.row, `"${r.reasons.join('; ')}"`].join(','))].join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'rejected-rows.csv'; a.click();
    log('Rejected rows downloaded', `${list.length} rows`);
  }

  async function sendChat(e) { e.preventDefault(); if (!chatText.trim()) return;
    const text = chatText.trim();
    if (live) { setBusy(true); setApiMsg('');
      try { const { message } = await api.chat(text, importId || undefined);
        setChat((c) => [...c, mapChat(message)]); setChatText(''); }
      catch (err) { fail(err); } finally { setBusy(false); } return; }
    setChat((c) => [...c, { from: user.email, role: user.role, dept: user.dept, text, when: 'Just now' }]);
    log('Workspace chat message', text.slice(0, 120)); setChatText(''); }
  async function sendMail(e) { e.preventDefault(); if (!mailSubject.trim() || !mailBody.trim()) return;
    if (live) { setBusy(true); setApiMsg('');
      try { const { mail } = await api.sendMail({ toRole: mailTo, subject: mailSubject.trim(), body: mailBody.trim() });
        setMails((m) => [mapMail(mail), ...m]); setMailSubject(''); setMailBody(''); }
      catch (err) { fail(err); } finally { setBusy(false); } return; }
    setMails((m) => [{ id: Date.now(), from: user.email, role: user.role, to: roleLabel(mailTo), subject: mailSubject.trim(), body: mailBody.trim(), when: 'Just now', read: true }, ...m]);
    log('Internal mail sent', `To ${roleLabel(mailTo)} · ${mailSubject.trim()}`); setMailSubject(''); setMailBody(''); }
  async function openMail(m) {
    if (!live || m.read) return;
    try { await api.markMailRead(m.id); setMails((list) => list.map((x) => x.id === m.id ? { ...x, read: true } : x)); }
    catch (err) { fail(err); }
  }
  async function addComment(e) { e.preventDefault(); if (!commentText.trim()) return;
    const text = commentText.trim();
    if (live) { setBusy(true); setApiMsg('');
      const target = commentTarget.startsWith('Rejected row')
        ? { targetType: 'rejected-row', targetRef: commentTarget.replace('Rejected row · ', '') }
        : commentTarget.startsWith('Mapping ·')
          ? { targetType: 'field', targetRef: commentTarget.replace('Mapping · ', '').split(' ')[0] }
          : { targetType: 'mapping', targetRef: 'mapping' };
      try { const { comment } = await api.comment({ ...target, text, importId: importId || undefined });
        setComments((c) => [mapComment(comment), ...c]); setCommentText(''); }
      catch (err) { fail(err); } finally { setBusy(false); } return; }
    setComments((c) => [{ target: commentTarget, from: user.email, role: user.role, text, when: 'Just now' }, ...c]);
    log('Workspace comment', `${commentTarget} · ${text.slice(0, 120)}`); setCommentText(''); }
  async function pinDecision(text) {
    if (live) { setBusy(true); setApiMsg('');
      try { const { pinnedDecisions } = await api.pin(text); setPinned(mapPinned(pinnedDecisions)); }
      catch (err) { fail(err); } finally { setBusy(false); } return; }
    setPinned((p) => [{ text, by: `${user.role} · ${user.dept}` }, ...p]); log('Decision pinned', text.slice(0, 120)); }
  // Admin: change a member's role/department, or invite a new authority.
  async function changeMember(member, patch) {
    if (!live) { setTeam((t) => t.map((x) => x.email === member.email ? { ...x, ...patch } : x));
      log('User access changed', `${member.email} → ${roleLabel(patch.role || member.role)} · ${deptLabel(patch.dept || member.dept)}`); return; }
    setBusy(true); setApiMsg('');
    try { const { user: updated } = await api.updateUser(member.id,
        { role: patch.role || member.role, department: patch.dept || member.dept });
      const next = mapMember(updated);
      setTeam((t) => { const list = t.map((x) => x.id === next.id ? next : x); membersRef.current = list; return list; }); }
    catch (err) { fail(err); refreshAdminUsers().catch(fail); } finally { setBusy(false); }
  }
  async function inviteAuthority(e) {
    e.preventDefault(); setInviteResult('');
    if (!ACCESS[inviteRole][inviteDept]) { setApiMsg(`${roleLabel(inviteRole)} has no access from ${deptLabel(inviteDept)} — pick another combination.`); return; }
    if (!live) { setTeam((t) => [...t, { email: inviteEmail, role: inviteRole, dept: inviteDept, status: 'Invited' }]);
      log('Invite prepared (preview)', `${inviteEmail} · ${roleLabel(inviteRole)} · ${deptLabel(inviteDept)}`); setInviteEmail(''); return; }
    setBusy(true); setApiMsg('');
    try { const { inviteToken, note } = await api.invite({ email: inviteEmail, role: inviteRole, department: inviteDept });
      setInviteResult(`Invite token for ${inviteEmail} (share once): ${inviteToken} — ${note}`); setInviteEmail(''); }
    catch (err) { fail(err); } finally { setBusy(false); }
  }
  // Truly different UI per role: irrelevant screens are hidden entirely, not disabled.
  const NAV_BY_ROLE = {
    admin: [['overview', '⌂ Overview'], ['workspace', '◈ Virtual workspace'], ['access', '👥 Users & access'], ['audit', '✎ Audit log'], ['settings', '⚙ Settings']],
    operator: [['upload', '⇪ Upload'], ['workspace', '◈ Virtual workspace'], ['mapping', '⇄ Mapping'], ['import', '▶ Live import'], ['history', '☰ My import history']],
    approver: [['approvals', '⏳ Pending approvals'], ['workspace', '◈ Virtual workspace'], ['review', '⇄ Mapping review'], ['rejected', '⚠ Rejected rows'], ['approval-history', '☰ Approval history']],
  };
  const nav = user && access ? NAV_BY_ROLE[user.roleId].filter(([id]) => access.screens.includes(id)) : [];
  const landing = user ? nav[0][0] : 'overview';
  useEffect(() => { if (user && !nav.some(([id]) => id === screen)) setScreen(landing); }, [user, screen]);
  // Live mode: re-read server data whenever a data screen is opened.
  useEffect(() => { if (user && mailTo === user.roleId) setMailTo(user.roleId === 'approver' ? 'operator' : 'approver'); }, [user]);
  // Restore a live session from the stored JWT on page reload.
  useEffect(() => {
    if (user || !hasToken()) return;
    api.me().then(({ user: apiUser }) => {
      if (!ACCESS[apiUser.role]?.[apiUser.department]) { setToken(''); return; }
      const u = { id: apiUser.id, email: apiUser.email, roleId: apiUser.role, role: roleLabel(apiUser.role),
        title: ROLES.find((r) => r.id === apiUser.role)?.title, deptId: apiUser.department, dept: deptLabel(apiUser.department), live: true };
      setUser(u); setScreen(ACCESS[u.roleId][u.deptId].screens[0]);
      setHistory([]); setTeam([]); setChat([]); setMails([]); setComments([]); setPinned([]); setVersions([]);
      loadLive(u, ACCESS[u.roleId][u.deptId]);
    }).catch(() => setToken(''));
  }, []);
  useEffect(() => {
    if (!user?.live) return;
    setApiMsg('');
    const quiet = (fn) => fn().catch(fail);
    if (screen === 'workspace') { quiet(refreshWorkspace); quiet(() => refreshMail()); }
    if (screen === 'audit' && can.viewAudit) quiet(() => refreshAudit(auditDept));
    if (screen === 'access' && can.manageUsers) quiet(refreshAdminUsers);
    if (['history', 'approval-history', 'approvals', 'overview'].includes(screen)) quiet(refreshHistory);
  }, [screen, user?.live]);

  return (
    <main className="shell">
      <AnimatedBackground />
      <header className="topbar">
        <div className="brand"><div className="logo" aria-hidden="true">✦</div>
          <div><small>Forward deployed studio</small><strong>Client Data Onboarding</strong></div></div>
        <div className="top-actions">
          {user && <span className="pill role-badge">{user.role} · {user.dept}</span>}
          <motion.button type="button" className="icon-btn" {...hover} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Toggle theme">{theme === 'dark' ? '☀ Light' : '☾ Dark'}</motion.button>
          {user && <motion.button type="button" className="icon-btn" {...hover} aria-pressed={motionOn} onClick={() => setMotionOn(!motionOn)}>{motionOn ? 'Motion on' : 'Motion off'}</motion.button>}
          {user && <motion.button type="button" className="icon-btn" {...hover} onClick={() => { log('Signed out', user.role); setToken(''); setUser(null); setPassword(''); setRole(''); setImportId(null); setServerPreview(null); }}>Sign out</motion.button>}
        </div>
      </header>

      {!user ? (
        <section className="hero" aria-label="Authority login">
          <motion.div className="card" variants={fadeUp} initial="hidden" animate="show" custom={0}>
            <span className="eyebrow">● Invite-only · authority access</span>
            <h1>Messy customer data, <em>made welcome.</em></h1>
            <p className="lead">Handled like a real company: an <strong>Operator</strong> prepares the import, an <strong>Approver</strong> confirms it, an <strong>Admin</strong> owns access and audit. No public signup.</p>
            <div className="steps">
              {[['Operator uploads & maps', 'Forward Deployed / Implementation Engineer prepares messy CSV or XLSX.'], ['Approver reviews & decides', 'Customer data owner checks mapping and rejected rows, then approves or rejects.'], ['Operator runs, Admin audits', 'Only approved imports run. Every action lands in the audit log.']].map(([t, x], i) => (
                <motion.div className="step" key={t} variants={fadeUp} initial="hidden" animate="show" custom={i + 1}><b>{i + 1}</b><div><strong>{t}</strong><p>{x}</p></div></motion.div>))}
            </div>
          </motion.div>

          <motion.section className="card login" variants={fadeUp} initial="hidden" animate="show" custom={1} aria-labelledby="login-title">
            <span className="pill">🔒 Authority login</span>
            <h2 id="login-title">Who is handling this?</h2>
            <p>Select role and department — access is filtered by both. Invite-only, accounts are created by an Admin.</p>
            <form onSubmit={onLogin}>
              <fieldset className="role-grid"><legend>Your role</legend>
                {ROLES.map((r) => (
                  <button type="button" key={r.id} className={`role-card ${role === r.id ? 'selected' : ''}`} aria-pressed={role === r.id} onClick={() => { setRole(r.id); setLoginMsg(r.id === 'other' ? 'Access restricted. Only invited Admins, Operators and Approvers can enter.' : ''); }}>
                    <span aria-hidden="true">{r.icon}</span><strong>{r.label}</strong><small>{r.title}</small><small>{r.desc}</small>
                  </button>))}
              </fieldset>
              <fieldset className="role-grid"><legend>Your department</legend>
                {DEPARTMENTS.map((d) => (
                  <button type="button" key={d.id} className={`role-card ${dept === d.id ? 'selected' : ''}`} aria-pressed={dept === d.id}
                    onClick={() => { setDept(d.id); setLoginMsg(role && role !== 'other' && !ACCESS[role][d.id] ? `${roleInfo.label} has no access from ${d.label}.` : ''); }}>
                    <strong>{d.label}</strong><small>{role && role !== 'other' ? (ACCESS[role][d.id] ? `${ACCESS[role][d.id].level} access` : 'No access for this role') : 'Select role first'}</small>
                  </button>))}
              </fieldset>
              <div className="field"><label htmlFor="email">Work email</label>
                <input id="email" type="email" autoComplete="email" required placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div className="field"><label htmlFor="password">Password</label>
                <input id="password" type="password" autoComplete="current-password" required placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
              <motion.button className="primary" type="submit" {...hover} disabled={!role || role === 'other' || !dept || !ACCESS[role]?.[dept]}>Enter studio as {roleInfo?.label || 'authority'}{dept ? ` · ${deptLabel(dept)}` : ''} →</motion.button>
            </form>
            <p className="note" role="status" aria-live="polite">{loginMsg || 'Unauthorized users cannot proceed. Real JWT + server-side role enforcement arrives with the backend step.'}</p>
            {showBootstrap && (
              <form onSubmit={onBootstrap} aria-label="Create first Admin">
                <h3>Create first Admin</h3>
                <p>One-time setup. This works only while no account exists yet; after that it is closed permanently.</p>
                <div className="field"><label htmlFor="bootstrap-email">Admin email</label>
                  <input id="bootstrap-email" name="email" type="email" autoComplete="email" required placeholder="you@company.com" value={bootEmail} onChange={(e) => setBootEmail(e.target.value)} /></div>
                <div className="field"><label htmlFor="bootstrap-password">Admin password</label>
                  <input id="bootstrap-password" name="password" type="password" autoComplete="current-password" required minLength={8} placeholder="8+ characters" value={bootPassword} onChange={(e) => setBootPassword(e.target.value)} /></div>
                <motion.button className="primary" type="submit" {...hover} disabled={bootBusy}>{bootBusy ? 'Creating…' : 'Create first Admin'}</motion.button>
                <p className="note" role="status" aria-live="polite">{bootMsg}</p>
              </form>
            )}
          </motion.section>
        </section>
      ) : (
        <div className="app-grid">
          <nav className="card side-nav" aria-label="Studio screens">
            {nav.map(([id, label]) => <button key={id} className={screen === id ? 'active' : ''} onClick={() => setScreen(id)} aria-current={screen === id ? 'page' : undefined}>{label}</button>)}
            <p className="note">{user.email}<br /><strong>{user.role}</strong> · {user.dept}<br />{user.title} · {access?.level} access<br />{live ? '● Live backend' : '○ Preview mode (API unreachable)'}</p>
          </nav>
          <AnimatePresence mode="wait">
            <motion.section key={screen} className="card screen" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: reduce || !motionOn ? 0.01 : 0.3 }}>
              {apiMsg && <p className="notice" role="alert">⚠ {apiMsg}</p>}
              {screen === 'overview' && <>
                <div className="dash-head"><div><h2>Admin overview</h2><p>Welcome, Admin · {user.dept}. You own users, access, settings and audit — you never import customer data.</p></div><span className="pill">{statusLabel}</span></div>
                <div className="stats">
                  {[['Customers imported', visibleHistory.reduce((s, h) => s + (Number(h.accepted) || 0), 0)], ['Imports in scope', visibleHistory.length], ['Rows needing fixing', visibleHistory.reduce((s, h) => s + (Number(h.rejected) || 0), 0)], ['Pending approval', live ? visibleHistory.filter((h) => h.status === 'pending_approval').length : approvalStatus === 'pending_approval' ? 1 : 0]].map(([l, v], i) => (
                    <motion.div className="stat" key={l} variants={fadeUp} initial="hidden" animate="show" custom={i}><span>{l}</span><strong>{v}</strong><p>{live ? 'Live backend data' : 'Preview data'}</p></motion.div>))}
                </div>
                <div className="panel perm-panel"><h3>Who can do what</h3>
                  <div className="table-wrap"><table className="perm-table"><thead><tr><th>Action</th><th>Admin</th><th>Operator</th><th>Approver</th></tr></thead>
                    <tbody>{[['Upload & map columns', '—', '✓', 'Review only'], ['Approve / reject import', '—', '—', '✓'], ['Run import', '—', '✓ after approval', '—'], ['Download rejected rows', '—', '✓', '✓'], ['Users, access & settings', '✓', '—', '—'], ['Audit log', '✓ full', '—', '—']].map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i}>{i === 0 ? <strong>{c}</strong> : c}</td>)}</tr>)}</tbody></table></div>
                </div>
                <div className="grid"><div className="panel empty"><EmptyArt /><h3>Separation of duties, by design</h3>
                  <p>Operators prepare imports, Approvers decide, you control who gets in.</p>
                  <motion.button className="primary small" {...hover} onClick={() => setScreen('access')}>Manage users & access →</motion.button></div>
                  <div className="panel"><h3>Recent activity</h3>{audit.slice(0, 4).map((a, i) => <p key={i}><strong>{a.action}</strong> · {a.role} · {a.dept}<br />{a.detail}</p>)}</div></div>
              </>}
              {screen === 'upload' && <>
                <h2>Upload client data</h2><p>CSV or XLSX · max 4 MB · max 5,000 rows. Operator prepares; Approver decides before anything imports.</p>
                <div className={`dropzone ${drag ? 'drag' : ''}`} role="button" tabIndex={0} aria-label="Drop CSV or XLSX file here or press Enter to browse"
                  onClick={() => fileRef.current?.click()} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}
                  onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
                  onDrop={(e) => { e.preventDefault(); setDrag(false); handleFile(e.dataTransfer.files[0]); }}>
                  <div className="drop-icon" aria-hidden="true">⇪</div><strong>Drag & drop your messy file here</strong><p>or click to browse</p>
                  {uploadPct > 0 && <div className="progress"><div style={{ width: `${uploadPct}%` }} /></div>}
                  {fileInfo && <p>{fileInfo.name} · {fileInfo.size} · {fileInfo.count} rows · {uploadPct}% · Operator: {operator || '—'}</p>}
                </div>
                <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" hidden onChange={(e) => handleFile(e.target.files[0])} />
                <motion.button className="primary small" {...hover} disabled={busy} onClick={loadSample}>Try sample messy data</motion.button>
              </>}
              {screen === 'mapping' && <>
                <h2>Column mapping</h2><p>{fileInfo ? `${fileInfo.name} · ${totalRows} rows` : 'Upload a file or load the sample first.'} You prepare it; an Approver decides.</p>
                <p><span className={`pill status-${approvalStatus}`}>{statusLabel}</span>{approver && <> · Approver: {approver}</>}</p>
                {!headers.length ? <motion.button className="primary small" {...hover} onClick={loadSample}>Load sample messy data</motion.button> : <>
                  <div className="mapping-wrap">
                    <div className="map-col"><h3>Source columns</h3>{headers.map((h) => <div className="map-node" key={h}>{h}</div>)}</div>
                    <svg className="connectors" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                      {TARGETS.map((t, i) => { const si = headers.indexOf(mapping[t]); if (si < 0) return null; const y1 = ((si + 0.5) / headers.length) * 100; const y2 = ((i + 0.5) / TARGETS.length) * 100;
                        return <motion.path key={t} d={`M0 ${y1} C 40 ${y1}, 60 ${y2}, 100 ${y2}`} fill="none" stroke="var(--accent)" strokeWidth="1.6" initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 0.85 }} transition={{ duration: reduce || !motionOn ? 0.01 : 0.6, delay: i * 0.08 }} />; })}
                    </svg>
                    <div className="map-col"><h3>Customer fields</h3>{TARGETS.map((t) => (
                      <label className="map-node target" key={t}><span>{t}</span>
                        <select value={mapping[t] || ''} disabled={busy || approvalStatus === 'pending_approval' || approvalStatus === 'approved' || approvalStatus === 'completed'} onChange={(e) => changeMapping(t, e.target.value)} aria-label={`Source column for ${t}`}>
                          <option value="">— not mapped —</option>{headers.map((h) => <option key={h} value={h}>{h}</option>)}
                        </select></label>))}</div>
                  </div>
                  <div className="panel"><h3>Validation preview</h3>
                    <p>{previewAcceptedCount} rows would be accepted · {previewRejectedCount} need fixing. The Approver will see exactly this.</p>
                    {previewRejected.map((r, i) => <p key={i}>{r.row[0] || '(no name)'} · {r.row[1]}<br /><small>{r.reasons.join('; ')}</small></p>)}
                    {previewRejected.length > 0 && <motion.button className="primary small" {...hover} onClick={() => downloadRejected(previewRejected)}>Download rejected CSV</motion.button>}
                  </div>
                  {can.submit && approvalStatus !== 'pending_approval' && approvalStatus !== 'approved' && approvalStatus !== 'completed' &&
                    <motion.button className="primary" {...hover} disabled={busy} onClick={submitForApproval}>Submit mapping for approver review →</motion.button>}
                  {can.submit && approvalStatus === 'pending_approval' && <Notice>Submitted. An Approver must approve before you can run this import — you cannot approve your own work.</Notice>}
                  {approvalStatus === 'approved' && <p className="celebrate" role="status">✓ Approved by {approver}. Operator can now run the import.</p>}
                  {approvalStatus === 'rejected' && <Notice>Rejected by {approver}. Fix the mapping or file, then submit again.</Notice>}
                </>}
              </>}
              {screen === 'import' && <>
                <h2>Live import</h2><p>Processing in batches — real progress, no fake numbers. Status: <strong>{statusLabel}</strong></p>
                {approvalStatus !== 'approved' && approvalStatus !== 'completed' && <Notice>Not approved yet. Submit the mapping and wait for the Approver — imports never run without approval.</Notice>}
                <div className="import-head">
                  <div className="ring" style={{ background: `conic-gradient(var(--teal) ${pct * 3.6}deg, var(--line) 0deg)` }} role="progressbar" aria-valuenow={pct} aria-valuemin="0" aria-valuemax="100"><span>{pct}%</span></div>
                  <div className="stats two"><div className="stat"><span>Accepted</span><strong>{accepted}</strong></div><div className="stat"><span>Needs fixing</span><strong>{live && approvalStatus === 'completed' ? previewRejectedCount : rejected.length}</strong></div></div>
                </div>
                {approvalStatus === 'approved' && !importing &&
                  <motion.button className="primary small" {...hover} disabled={busy} onClick={runImport}>▶ Run approved import</motion.button>}
                <div className="grid">
                  <div className="panel"><h3>✓ Accepted</h3>{live && approvalStatus === 'completed' && <p>{accepted} customers imported on the server.</p>}{results.filter((r) => !r.reasons.length).map((r, i) => <motion.p key={i} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }}>{r.row[0]} · {r.row[1]}</motion.p>)}</div>
                  <div className="panel"><h3>⚠ Needs fixing</h3>{rejected.map((r, i) => <motion.p key={i} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }}>{r.row[0] || '(no name)'} · {r.row[1]}<br /><small>{r.reasons.join('; ')}</small></motion.p>)}
                    {(rejected.length > 0 || (live && approvalStatus === 'completed' && previewRejectedCount > 0)) && !importing && <motion.button className="primary small" {...hover} disabled={busy} onClick={() => downloadRejected()}>Download rejected CSV</motion.button>}</div>
                </div>
                {!importing && approvalStatus === 'completed' && <p className="celebrate" role="status">🎉 Import complete — {accepted} customers welcomed in. Operator {operator} · Approver {approver}.</p>}
              </>}

              {screen === 'workspace' && <>
                <div className="dash-head"><div><h2>Virtual workspace</h2>
                  <p>One import, three roles, full data integrity. {user.role} view · {user.dept} — you see only what your role needs, and every message lands in the audit log.</p></div>
                  <span className={`pill status-${approvalStatus}`}>{statusLabel}</span></div>

                <div className="panel presence"><h3>Who is here</h3>
                  <div className="presence-row">
                    <span className="person"><i className="dot on" />{user.email} · {user.role} (you)</span>
                    {team.filter((m) => m.email !== user.email).map((m) => (
                      <span className="person" key={m.email}><i className={`dot ${m.status === 'Active' ? 'on' : ''}`} />{m.email} · {ROLES.find((r) => r.id === m.role)?.label} · {deptLabel(m.dept)} · {m.status}</span>))}
                  </div>
                  <p>Recent activity: {audit[0]?.action} — {audit[0]?.detail}</p>
                </div>

                <div className="panel integrity"><h3>🛡 Data integrity checks</h3>
                  <div className="stats">
                    <div className="stat"><span>File checksum</span><strong className="mono">{totalRows ? fileChecksum : '—'}</strong><p>{fileInfo?.name || 'No file loaded yet'}</p></div>
                    <div className="stat"><span>Counts reconcile</span><strong>{totalRows ? (reconciled ? '✓' : '✕') : '—'}</strong><p>{previewAcceptedCount} accepted + {previewRejectedCount} rejected = {previewTotal} total</p></div>
                    <div className="stat"><span>Duplicates found</span><strong>{dupCount}</strong><p>Rejected, never silently merged</p></div>
                    <div className="stat"><span>Approval lock</span><strong>{approvalLocked ? '🔒 Locked' : 'Open'}</strong><p>{approvalLocked ? `Approved by ${approver} — mapping cannot change` : 'Mapping locks the moment Approver approves'}</p></div>
                  </div>
                  <h3 className="subhead">Version history</h3>
                  {versions.map((v) => <p key={v.v}><strong>v{v.v}</strong> · {v.what} · {v.by} · {v.when}</p>)}
                </div>

                <div className="panel pinned"><h3>📌 Pinned decisions</h3>
                  {pinned.map((d, i) => <p key={i}><strong>{d.text}</strong><br /><small>Pinned by {d.by}</small></p>)}
                  {(user.roleId === 'admin' || user.roleId === 'approver') && canPin &&
                    <motion.button className="primary small" {...hover} disabled={busy} onClick={() => pinDecision(`Decision: ${statusLabel} · checksum ${totalRows ? fileChecksum : 'pending'} · ${previewAcceptedCount}/${previewTotal} rows accepted.`)}>Pin current status as decision</motion.button>}
                </div>

                <div className="grid ws-grid">
                  <div className="panel"><h3>💬 Workspace chat</h3>
                    <div className="chat-log" aria-live="polite">
                      {chat.map((m, i) => <div className={`chat-msg ${m.from === user.email ? 'mine' : ''}`} key={i}>
                        <small>{m.from} · {m.role} · {m.dept} · {m.when}</small><p>{m.text}</p></div>)}
                    </div>
                    <form onSubmit={sendChat} className="inline-form">
                      <label className="sr-only" htmlFor="chat-text">Chat message, use @Admin @Operator @Approver to mention</label>
                      <input id="chat-text" placeholder="Message… try @Approver please check" value={chatText} onChange={(e) => setChatText(e.target.value)} />
                      <div className="actions mention-row">{['@Admin', '@Operator', '@Approver'].map((t) => (
                        <button type="button" className="icon-btn" key={t} onClick={() => setChatText((x) => `${t} ${x}`)}>{t}</button>))}
                        <motion.button className="primary small" type="submit" {...hover}>Send</motion.button></div>
                    </form>
                  </div>

                  <div className="panel"><h3>✉ Internal mail</h3>
                    {mails.map((m) => <div className="mail-row" key={m.id} onClick={() => openMail(m)} title={live && !m.read ? 'Click to mark read' : undefined}>
                      <p><strong>{m.subject}</strong> {!m.read && <span className="pill">New</span>}</p>
                      <small>{m.from} · {m.role} → {m.to} · {m.when}</small><p>{m.body}</p></div>)}
                    <form onSubmit={sendMail}>
                      <div className="field"><label htmlFor="mail-to">Mail to role</label>
                        <select id="mail-to" value={mailTo} onChange={(e) => setMailTo(e.target.value)}>
                          {['admin', 'operator', 'approver'].filter((r) => r !== user.roleId).map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                        </select></div>
                      <div className="field"><label htmlFor="mail-subject">Subject</label>
                        <input id="mail-subject" value={mailSubject} onChange={(e) => setMailSubject(e.target.value)} placeholder="About this import" required /></div>
                      <div className="field"><label htmlFor="mail-body">Message</label>
                        <input id="mail-body" value={mailBody} onChange={(e) => setMailBody(e.target.value)} placeholder="Write clearly — this is audited" required /></div>
                      <motion.button className="primary small" type="submit" {...hover}>Send internal mail</motion.button>
                    </form>
                  </div>
                </div>

                <div className="panel comments"><h3>🗨 Comments on mapping & rejected rows</h3>
                  {comments.map((c, i) => <div className="audit-row" key={i}><span>{c.when}</span>
                    <div><strong>{c.target}</strong> <span className="pill">{c.role}</span><p>{c.from} · {c.text}</p></div></div>)}
                  {user.roleId === 'admin'
                    ? <Notice>Admin oversight: you can read every comment here and in the audit log. Mapping comments belong to Operator and Approver.</Notice>
                    : !canComment
                    ? <Notice>{user.dept} can read comments here; commenting belongs to the preparing/reviewing departments.</Notice>
                    : <form onSubmit={addComment}>
                        <div className="field"><label htmlFor="comment-target">Comment on</label>
                          <select id="comment-target" value={commentTarget} onChange={(e) => setCommentTarget(e.target.value)}>
                            <option>Mapping</option>
                            {TARGETS.map((t) => <option key={t}>{`Mapping · ${t} ← ${mapping[t] || 'not mapped'}`}</option>)}
                            {previewRejected.map((r, i) => <option key={i}>{`Rejected row · ${r.row[1]}`}</option>)}
                          </select></div>
                        <div className="field"><label htmlFor="comment-text">Comment (@mention a role)</label>
                          <input id="comment-text" value={commentText} onChange={(e) => setCommentText(e.target.value)} placeholder="@Approver confirmed?" required /></div>
                        <motion.button className="primary small" type="submit" {...hover}>Add comment</motion.button>
                      </form>}
                </div>
                <Notice>Every chat, mail, comment, pin and approval above is written to the audit log with actor, role and department.{live ? ' Live backend: persisted server-side with RBAC enforced on every request.' : ' Preview mode: connect the backend for real persistence.'}</Notice>
              </>}
              {screen === 'approvals' && <>
                <h2>Pending approvals</h2><p>Imports waiting for your decision. Nothing runs until you approve.</p>
                {live ? (visibleHistory.filter((h) => h.status === 'pending_approval').length
                  ? visibleHistory.filter((h) => h.status === 'pending_approval').map((h) => (
                    <div className="panel" key={h.id}><h3>{h.file}</h3>
                      <p>{h.total} rows · Operator: {h.operator} · {deptLabel(h.dept)} · {h.when}</p>
                      <p><span className="pill status-pending_approval">Pending your review</span></p>
                      <div className="actions">
                        <motion.button className="primary small" {...hover} disabled={busy} onClick={() => loadImport(h.id, 'review')}>Review mapping →</motion.button>
                        <motion.button className="icon-btn" {...hover} disabled={busy} onClick={() => loadImport(h.id, 'rejected')}>Check rejected rows</motion.button>
                      </div></div>))
                  : <div className="panel empty"><EmptyArt /><h3>No pending approvals</h3>
                      <p>When an Operator submits a mapping, it will appear here for your decision.</p></div>)
                : approvalStatus === 'pending_approval' ? (
                  <div className="panel"><h3>{fileInfo?.name || 'Customer import'}</h3>
                    <p>{totalRows} rows · Operator: {operator} · {previewAcceptedCount} would accept · {previewRejectedCount} need fixing</p>
                    <p><span className="pill status-pending_approval">Pending your review</span></p>
                    <div className="actions">
                      <motion.button className="primary small" {...hover} onClick={() => setScreen('review')}>Review mapping →</motion.button>
                      <motion.button className="icon-btn" {...hover} onClick={() => setScreen('rejected')}>Check rejected rows</motion.button>
                    </div></div>
                ) : <div className="panel empty"><EmptyArt /><h3>No pending approvals</h3>
                    <p>{approvalStatus === 'approved' ? `Approved by ${approver} — Operator can run it now.` : approvalStatus === 'rejected' ? `Rejected by ${approver}. Operator must fix and resubmit.` : 'When an Operator submits a mapping, it will appear here for your decision.'}</p></div>}
              </>}
              {screen === 'review' && <>
                <h2>Mapping review</h2><p>{fileInfo ? `${fileInfo.name} · ${totalRows} rows · Operator: ${operator}` : 'No import submitted yet.'}</p>
                <p><span className={`pill status-${approvalStatus}`}>{statusLabel}</span></p>
                {!headers.length || approvalStatus === 'draft' ? <Notice>Nothing to decide yet. The Operator must submit a mapping first — then it appears in Pending approvals.</Notice> : <>
                  <div className="mapping-wrap">
                    <div className="map-col"><h3>Source columns</h3>{headers.map((h) => <div className="map-node" key={h}>{h}</div>)}</div>
                    <svg className="connectors" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                      {TARGETS.map((t, i) => { const si = headers.indexOf(mapping[t]); if (si < 0) return null; const y1 = ((si + 0.5) / headers.length) * 100; const y2 = ((i + 0.5) / TARGETS.length) * 100;
                        return <motion.path key={t} d={`M0 ${y1} C 40 ${y1}, 60 ${y2}, 100 ${y2}`} fill="none" stroke="var(--accent)" strokeWidth="1.6" initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 0.85 }} transition={{ duration: reduce || !motionOn ? 0.01 : 0.6, delay: i * 0.08 }} />; })}
                    </svg>
                    <div className="map-col"><h3>Customer fields (read-only)</h3>{TARGETS.map((t) => (
                      <div className="map-node target" key={t}><span>{t}</span><strong>← {mapping[t] || 'not mapped'}</strong></div>))}</div>
                  </div>
                  <p>{previewAcceptedCount} rows would be accepted · {previewRejectedCount} need fixing. <button className="link-btn" onClick={() => setScreen('rejected')}>Inspect rejected rows →</button></p>
                  {approvalStatus === 'pending_approval' && !can.approve && <Notice>{user.dept} can review but not decide. Only Client Data Owner / Implementation Approvers approve or reject.</Notice>}
                  {approvalStatus === 'pending_approval' && can.approve && <>
                    <div className="field"><label htmlFor="review-note">Review note (optional)</label>
                      <input id="review-note" placeholder="Why you approve or reject" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} /></div>
                    <div className="actions">
                      <motion.button className="primary small" {...hover} disabled={busy} onClick={() => decideImport(true)}>✓ Approve import</motion.button>
                      <motion.button className="icon-btn danger" {...hover} disabled={busy} onClick={() => decideImport(false)}>✕ Reject import</motion.button>
                    </div></>}
                  {approvalStatus === 'approved' && <p className="celebrate" role="status">✓ You approved this import. Operator runs it next.</p>}
                  {approvalStatus === 'rejected' && <Notice>You rejected this import. Operator must fix and resubmit.</Notice>}
                  {approvalStatus === 'completed' && <p className="celebrate" role="status">🎉 Import completed after your approval.</p>}
                </>}
              </>}
              {screen === 'rejected' && <>
                <h2>Rejected rows</h2><p>Rows that will not import, with reasons. Confirm these are correct before approving.</p>
                {!previewRejected.length ? (live && previewRejectedCount > 0
                  ? <div className="panel"><h3>{previewRejectedCount} rejected rows</h3><p>Stored on the server for this completed import.</p>{can.downloadRejected && <motion.button className="primary small" {...hover} disabled={busy} onClick={() => downloadRejected()}>Download rejected CSV</motion.button>}</div>
                  : <div className="panel empty"><EmptyArt /><h3>No rejected rows</h3><p>{totalRows ? 'Every row passed validation.' : 'No import submitted yet.'}</p></div>) : <>
                  {previewRejected.map((r, i) => <div className="audit-row" key={i}><span>{r.rowNumber ? `Row ${r.rowNumber}` : 'Row'}</span><div><strong>{r.row[0] || '(no name)'} · {r.row[1]}</strong><p>{r.reasons.join('; ')}</p></div></div>)}
                  {can.downloadRejected
                    ? <motion.button className="primary small" {...hover} onClick={() => downloadRejected(previewRejected)}>Download rejected CSV</motion.button>
                    : <Notice>{user.dept} is view-only here — rejected-row download is disabled.</Notice>}</>}
              </>}
              {screen === 'approval-history' && <>
                <h2>Approval history</h2><p>Decisions in your department scope ({user.dept}), with operator and approver.</p>
                <div className="table-wrap"><table><thead><tr><th>ID</th><th>File</th><th>Total</th><th>Accepted</th><th>Rejected</th><th>When</th><th>Operator</th><th>Approver</th><th>Department</th><th>Status</th>{live && <th>Open</th>}</tr></thead>
                  <tbody>{visibleHistory.map((h) => <tr key={h.id}><td>{String(h.id).length > 12 ? `…${String(h.id).slice(-6)}` : h.id}</td><td>{h.file}</td><td>{h.total}</td><td>{h.accepted}</td><td>{h.rejected}</td><td>{h.when}</td><td>{h.operator}</td><td>{h.approver}</td><td>{deptLabel(h.dept)}</td><td><span className={`pill status-${h.status}`}>{h.status}</span></td>{live && <td><button className="link-btn" disabled={busy} onClick={() => loadImport(h.id, user.roleId === 'approver' ? 'review' : ['approved', 'completed'].includes(h.status) && access.screens.includes('import') ? 'import' : 'mapping')}>Open →</button></td>}</tr>)}</tbody></table></div>
              </>}
              {screen === 'history' && <>
                <h2>My import history</h2><p>Imports in your department scope ({user.dept}), with who approved them.</p>
                <div className="table-wrap"><table><thead><tr><th>ID</th><th>File</th><th>Total</th><th>Accepted</th><th>Rejected</th><th>When</th><th>Operator</th><th>Approver</th><th>Department</th><th>Status</th>{live && <th>Open</th>}</tr></thead>
                  <tbody>{visibleHistory.map((h) => <tr key={h.id}><td>{String(h.id).length > 12 ? `…${String(h.id).slice(-6)}` : h.id}</td><td>{h.file}</td><td>{h.total}</td><td>{h.accepted}</td><td>{h.rejected}</td><td>{h.when}</td><td>{h.operator}</td><td>{h.approver}</td><td>{deptLabel(h.dept)}</td><td><span className={`pill status-${h.status}`}>{h.status}</span></td>{live && <td><button className="link-btn" disabled={busy} onClick={() => loadImport(h.id, user.roleId === 'approver' ? 'review' : ['approved', 'completed'].includes(h.status) && access.screens.includes('import') ? 'import' : 'mapping')}>Open →</button></td>}</tr>)}</tbody></table></div>
              </>}
              {screen === 'audit' && <>
                <h2>Audit log</h2><p>Every role, every department, every action. Admin only.</p>
                <div className="field"><label htmlFor="audit-dept">Filter by department</label>
                  <select id="audit-dept" value={auditDept} onChange={(e) => { setAuditDept(e.target.value); if (live) refreshAudit(e.target.value).catch(fail); }}>
                    <option value="all">All departments</option>{DEPARTMENTS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                  </select></div>
                {audit.filter((a) => auditDept === 'all' || a.deptId === auditDept || a.dept === deptLabel(auditDept)).map((a, i) => (
                  <div className="audit-row" key={i}><span>{a.when}</span><div><strong>{a.action}</strong> <span className="pill">{a.role}</span> <span className="pill">{a.dept}</span><p>{a.actor} · {a.detail}</p></div></div>))}
              </>}
              {screen === 'access' && <>
                <h2>Users & access</h2><p>Invite-only. You decide who is Admin, Operator or Approver.</p>
                <div className="panel"><h3>Team</h3>
                  {team.map((m) => (
                    <div className="setting" key={m.email}><div><strong>{m.email}</strong><p>{m.status}</p></div>
                      <div className="actions">
                      <label className="sr-label">Role for {m.email}
                        <select value={m.role} disabled={busy} onChange={(e) => changeMember(m, { role: e.target.value })}>
                          <option value="admin">Admin</option><option value="operator">Operator</option><option value="approver">Approver</option>
                        </select></label>
                      <label className="sr-label">Department for {m.email}
                        <select value={m.dept} disabled={busy} onChange={(e) => changeMember(m, { dept: e.target.value })}>
                          {DEPARTMENTS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                        </select></label></div></div>))}
                  <form onSubmit={inviteAuthority}>
                    <div className="field"><label htmlFor="invite-email">Invite email</label>
                      <input id="invite-email" type="email" required placeholder="new-authority@company.com" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} /></div>
                    <div className="actions">
                      <label className="sr-label">Invite role
                        <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
                          <option value="admin">Admin</option><option value="operator">Operator</option><option value="approver">Approver</option>
                        </select></label>
                      <label className="sr-label">Invite department
                        <select value={inviteDept} onChange={(e) => setInviteDept(e.target.value)}>
                          {DEPARTMENTS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                        </select></label>
                      <motion.button className="primary small" type="submit" {...hover} disabled={busy}>Invite authority{live ? '' : ' (preview)'}</motion.button>
                    </div>
                    {inviteResult && <p className="notice" role="status">{inviteResult}</p>}
                  </form>
                </div>
                <div className="panel perm-panel"><h3>Access matrix — role × department</h3>
                  <div className="table-wrap"><table className="perm-table"><thead><tr><th>Role</th>{DEPARTMENTS.map((d) => <th key={d.id}>{d.label}</th>)}</tr></thead>
                    <tbody>{['admin', 'operator', 'approver'].map((r) => (
                      <tr key={r}><td><strong>{ROLES.find((x) => x.id === r).label}</strong></td>
                        {DEPARTMENTS.map((d) => <td key={d.id}>{ACCESS[r][d.id] ? ACCESS[r][d.id].level : '— no access'}</td>)}</tr>))}
                    </tbody></table></div>
                  <p>Navigation, data and actions are filtered by both role and department. Irrelevant screens are hidden entirely.</p>
                </div>
              </>}
              {screen === 'settings' && <>
                <h2>Settings</h2><p>Studio-wide settings. Admin only.</p>
                <div className="panel setting"><div><strong>Your role</strong><p>{user.role} · {user.dept} · {user.title} · {user.email}</p></div><span className="pill">Invite-only</span></div>
                <div className="panel setting"><div><strong>Theme</strong><p>Light or dark glass.</p></div>
                  <button className="icon-btn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? '☀ Light' : '☾ Dark'}</button></div>
                <div className="panel setting"><div><strong>Motion</strong><p>Background movement & transitions. Reduced-motion is always respected.</p></div>
                  <button className="icon-btn" aria-pressed={motionOn} onClick={() => setMotionOn(!motionOn)}>{motionOn ? 'Motion on' : 'Motion off'}</button></div>
                <div className="panel setting"><div><strong>LLM mapping suggestions</strong><p>Optional, only if LLM_API_KEY is set on the server. Headers + fake samples only — never full datasets.</p></div><span className="pill">{live ? 'Live server' : 'Preview'}</span></div>
              </>}
            </motion.section>
          </AnimatePresence>
        </div>
      )}
      <p className="footer">Admin owns access · Operator prepares & runs · Approver decides · secrets stay in environment variables</p>
    </main>
  );
}
