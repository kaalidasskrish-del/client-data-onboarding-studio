# Client Data Onboarding Studio

A MERN app a forward deployed engineer would use to import messy customer data.

## Status: Full-stack complete, tested locally, deploy-ready (not yet deployed)

Design approved by Krish. The React + Vite frontend now contains the complete
UI: authority-only role+department login, separate Admin/Operator/Approver
screens, approval workflow, virtual workspace, history, audit log and settings, with glassy motion background, transparent
palettes, light/dark mode, responsive layout, keyboard access and
`prefers-reduced-motion` support.

### Authority-only access: role AND department

Access is filtered by **both role and department**, like a real company.
Departments: **Implementation, Engineering, Data & Security, Customer
Success, Client Data Owner**. Login requires role + department; invalid
combinations (e.g. Approver from Engineering, Admin/Operator from Client
Data Owner) cannot enter. Navigation, data scope and actions all follow
the role × department matrix — irrelevant screens are hidden entirely,
not merely disabled.

| Role | Screens (full access) |
|---|---|
| **Admin** (business/technical owner) | Overview, Virtual workspace, Users & access, Audit log, Settings |
| **Operator** (Forward Deployed / Implementation Engineer) | Upload, Mapping, Live import, Virtual workspace, My import history |
| **Approver** (customer data owner / onboarding head) | Pending approvals, Virtual workspace, Mapping review, Rejected rows, Approval history |

Department narrows this further, e.g. Customer Success Operators can
prepare (upload/map/submit) but not run imports; Data & Security
Approvers can review mapping/rejected rows but not approve/reject;
Customer Success Admins are view-only (Overview + Audit). Only Client
Data Owner / Implementation Approvers decide. The Admin Users & access
screen shows the full role × department matrix and lets Admins change a
user's role and department. History data is department-scoped and audit
entries record actor, role and department (Admin can filter by
department).


### Virtual workspace + data integrity

All three roles work in one **virtual workspace** per import, but each role
still sees only its relevant elements: Admin gets oversight (integrity,
pinned decisions, mail/chat, read-only comments), Operator and Approver
comment on mapping and rejected rows, Admin/Approver pin decisions.
Communication stays inside the app: **workspace chat** with @Admin /
@Operator / @Approver mentions, **internal mail** between roles, comments
pinned to a mapping field or a specific rejected row, presence/activity,
and pinned decisions. Every chat message, mail, comment, pin and approval
is written to the audit log with actor, role and department.

Data integrity panel: file **checksum** (headers + rows + mapping),
**counts reconciliation** (accepted + rejected = total), **duplicate
check** (duplicates are rejected, never silently merged), **approval
lock** (mapping cannot change once approved), and **version history**
(submit / approve / reject / complete). Frontend mock state only —
backend step adds real persistence (messages, mail, comments, versions in
MongoDB), server-side role + department enforcement, and checksum
verification on the server; never trust the frontend alone.

Workflow: Operator uploads → maps → submits for approval → Approver
reviews mapping + rejected rows → approves/rejects → Operator runs the
approved import. Nobody approves their own work.

This is a UI step only — real JWT authentication, hashed passwords and
server-side role + department enforcement arrive with the Express +
MongoDB backend step. Never trust the frontend role/department alone;
the server must re-check every route and scope every query.

Frontend screens are wired to the real API after a live JWT login; preview
(mock) mode only appears when the API is unreachable. Software tests:
`npm test` (17/17, incl. real-Mongo integration flow). UI tests:
`npm run test:ui` (18/18 headless Chrome, live Operator login). Production
deploy still needs Krish's MongoDB Atlas URI + Vercel env vars (steps below).

Design: warm gradients, rounded cards, Fraunces + Inter type pairing,
light/dark mode, `motion` (Framer Motion) transitions under 400 ms using
transform/opacity, `prefers-reduced-motion` respected, responsive and
keyboard accessible, original SVG empty state, skeleton loader demo.

## Run locally

```bash
npm install
npm run dev
```

Open the local URL Vite prints (default http://localhost:5173).

## Build

```bash
npm run build
npm run preview
```

## Environment

Copy `.env.example` to `.env` in later steps. Secrets stay in environment
variables only — never commit `.env`.

## Planned stack

- React + Vite frontend
- Node + Express as a Vercel serverless function
- MongoDB Atlas with Mongoose
- Email/password login, hashed passwords, JWT, per-user data isolation
- CSV/XLSX upload (max 4 MB, 5,000 rows), rule-based column mapping with
  optional LLM suggestions (headers + fake samples only, never full datasets)
- Validation, deduplication, rejected-row CSV download, import history, audit log

---

## Backend (built — deploy-ready, not deployed)

Express app in `server/app.js`, Vercel serverless entry `api/index.js`
(`vercel.json` rewrites `/api/*` to it, 60s max duration), MongoDB via
Mongoose with a cached connection for serverless. Secrets only in env vars
(`.env.example`).

**Auth/RBAC:** invite-only (no public signup). Admin creates invites
(`POST /api/admin/invites`, token shown once, 7-day expiry, stored hashed);
invitee registers with token + password (bcrypt, 12 rounds); JWT login.
Server re-checks role × department on every route (`server/rbac.js`) and
scopes every query by workspace (+ department scope for non-compliance
roles). Selected role/department at login must match the account.

**Workflow:** Operator uploads CSV/XLSX (max 4 MB / 5,000 rows, multer
memory + csv-parse/SheetJS) → rule-based mapping suggestion (+ optional LLM
only if `LLM_API_KEY` set, headers + fake samples only) → Operator edits
mapping, submits → Approver (never the same person) approves/rejects →
mapping locks, SHA-256 checksum verified at run → Operator runs: batch
insert, dedupe within file + against existing customers (unique
workspace+email index), accepted + rejected = total reconciliation,
rejected rows with reasons downloadable as CSV. History counts + audit log
for every mutation. Virtual workspace chat / internal mail / comments /
pinned decisions persist in MongoDB, role+department stamped and audited.

### API endpoints
| Method | Route | Who |
|---|---|---|
| GET | `/api/health` | public |
| POST | `/api/auth/register` (inviteToken) · `/api/auth/login` · GET `/api/auth/me` | invitee / all |
| GET/POST/PATCH | `/api/admin/users` · `/api/admin/invites` · `/api/admin/users/:id` | Admin (full) |
| GET | `/api/audit?department=` | viewAudit |
| POST | `/api/imports/upload` (multipart `file`) · `/api/imports/suggest-mapping` | Operator |
| GET | `/api/imports` · `/api/imports/:id` | scoped |
| PATCH | `/api/imports/:id/mapping` · POST `.../submit` | Operator |
| POST | `/api/imports/:id/decide` `{approved, note}` | Approver |
| POST | `/api/imports/:id/run` · GET `.../rejected.csv` | Operator / Operator+Approver |
| GET/POST | `/api/workspace` · `/workspace/chat` · `/workspace/comments` · `/workspace/pin` · `/workspace/mail` (+ `/:id/read`) | all roles, action-checked |

Sample messy files: `samples/messy-customers.csv` / `.xlsx`
(regenerate XLSX: `npm run samples`). Tests: `npm test` (mapping,
validation, parsing, RBAC, auth integration with fake models — no Atlas
needed). Frontend login calls the real API first and only falls back to
preview mode if the API is unreachable; `src/api.js` wraps all endpoints.

### Krish manual steps — MongoDB Atlas (free)
1. Go to mongodb.com/atlas → sign up / log in → **Create** → **M0 Free** cluster → region closest (Mumbai) → Create.
2. **Database Access** → Add New Database User → username + strong password (save it) → role **Read and write to any database** → Add.
3. **Network Access** → Add IP Address → **Allow access from anywhere** (`0.0.0.0/0`, needed for Vercel serverless) → Confirm.
4. **Database → Connect → Drivers** → copy the `mongodb+srv://...` string. Replace `<password>` with the DB user password, and set database name `client-onboarding` before the `?`.
5. Locally: copy `.env.example` to `.env`, paste `MONGODB_URI`, set a long random `JWT_SECRET`.
6. Create first Admin: `ADMIN_EMAIL=you@company.com ADMIN_PASSWORD='strong-password' npm run seed:admin`
7. Run API locally: `npm run dev:api` → check http://localhost:5000/api/health

### Krish manual steps — Vercel (ask before deploying)
1. Push this folder to a GitHub repo (`.env` is gitignored — never commit it).
2. vercel.com → **Add New → Project** → import the repo. Framework preset: **Vite** (build `npm run build`, output `dist` — already in `vercel.json`).
3. **Settings → Environment Variables** → add `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN=7d`, `VITE_API_URL=/api` (and optional `LLM_API_KEY`/`LLM_MODEL`) for Production.
4. **Deploy**. Then open `https://<your-app>.vercel.app/api/health` — must show `{"ok":true}`.
5. Seed the production Admin once from your laptop with the same Atlas URI in `.env` (step 6 above), log in as Admin · Engineering, invite Operator + Approver from Users & access.

### Known corrections for final pass
- No password-reset flow yet (Admin re-invite is the workaround).
- Invite tokens are shown once in API response; no email sending yet.
- SheetJS `xlsx` parses untrusted files server-side — size/row caps applied;
  review before handling hostile files at scale.
