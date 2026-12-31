// Server-side RBAC: access = role AND department. Mirrors the approved UI matrix.
// Frontend filtering is never trusted; every route re-checks here.
export const ROLES = ['admin', 'operator', 'approver'];
export const DEPARTMENTS = ['implementation', 'engineering', 'data-security', 'customer-success', 'client-data-owner'];

// action -> allowed. null entry = combination cannot enter at all.
export const ACCESS = {
  admin: {
    implementation: ['manageUsers', 'manageSettings', 'viewAudit', 'workspace', 'chat', 'mail', 'pinDecision'],
    engineering: ['manageUsers', 'manageSettings', 'viewAudit', 'workspace', 'chat', 'mail', 'pinDecision'],
    'data-security': ['manageUsers', 'manageSettings', 'viewAudit', 'workspace', 'chat', 'mail', 'pinDecision'],
    'customer-success': ['viewAudit', 'workspace', 'chat', 'mail'],
    'client-data-owner': null,
  },
  operator: {
    implementation: ['upload', 'editMapping', 'submit', 'run', 'downloadRejected', 'workspace', 'chat', 'mail', 'comment'],
    engineering: ['upload', 'editMapping', 'submit', 'run', 'downloadRejected', 'workspace', 'chat', 'mail', 'comment'],
    'data-security': ['workspace', 'chat', 'mail'],
    'customer-success': ['upload', 'editMapping', 'submit', 'downloadRejected', 'workspace', 'chat', 'mail', 'comment'],
    'client-data-owner': null,
  },
  approver: {
    implementation: ['approve', 'downloadRejected', 'workspace', 'chat', 'mail', 'comment', 'pinDecision'],
    engineering: null,
    'data-security': ['downloadRejected', 'workspace', 'chat', 'mail', 'comment'],
    'customer-success': ['workspace', 'chat', 'mail'],
    'client-data-owner': ['approve', 'downloadRejected', 'workspace', 'chat', 'mail', 'comment', 'pinDecision'],
  },
};

export function isValidCombo(role, department) {
  return Boolean(ACCESS[role]?.[department]);
}
export function can(user, action) {
  if (!user) return false;
  return Boolean(ACCESS[user.role]?.[user.department]?.includes(action));
}
// Department data scope: compliance + client owner + full admins see workspace-wide;
// everyone else sees their own department's imports (plus ones they operated/approved).
export function seesAllDepartments(user) {
  return user.department === 'data-security'
    || user.department === 'client-data-owner'
    || (user.role === 'admin' && can(user, 'manageUsers'));
}
