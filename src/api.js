// API client for the Express backend. Token from JWT login; preview mode has none.
const BASE = import.meta.env.VITE_API_URL || '/api';
let token = localStorage.getItem('studio-token') || '';
export const setToken = (t) => { token = t || ''; t ? localStorage.setItem('studio-token', t) : localStorage.removeItem('studio-token'); };
export const hasToken = () => Boolean(token);

async function call(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `API ${res.status}`), { status: res.status });
  return data;
}
export const api = {
  health: () => call('/health'),
  login: (body) => call('/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  bootstrapAdmin: (body) => call('/auth/bootstrap-admin', { method: 'POST', body: JSON.stringify(body) }),
  register: (body) => call('/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  me: () => call('/auth/me'),
  imports: () => call('/imports'),
  importById: (id) => call(`/imports/${id}`),
  updateMapping: (id, mapping) => call(`/imports/${id}/mapping`, { method: 'PATCH', body: JSON.stringify({ mapping }) }),
  submit: (id) => call(`/imports/${id}/submit`, { method: 'POST', body: '{}' }),
  decide: (id, approved, note) => call(`/imports/${id}/decide`, { method: 'POST', body: JSON.stringify({ approved, note }) }),
  run: (id) => call(`/imports/${id}/run`, { method: 'POST', body: '{}' }),
  upload: async (file) => {
    const form = new FormData(); form.append('file', file);
    const res = await fetch(`${BASE}/imports/upload`, { method: 'POST', body: form, headers: token ? { authorization: `Bearer ${token}` } : {} });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `API ${res.status}`), { status: res.status });
    return data;
  },
  workspace: () => call('/workspace'),
  chat: (text, importId) => call('/workspace/chat', { method: 'POST', body: JSON.stringify({ text, importId }) }),
  comment: (body) => call('/workspace/comments', { method: 'POST', body: JSON.stringify(body) }),
  mail: () => call('/workspace/mail'),
  sendMail: (body) => call('/workspace/mail', { method: 'POST', body: JSON.stringify(body) }),
  audit: (department) => call(`/audit${department ? `?department=${encodeURIComponent(department)}` : ''}`),
  invite: (body) => call('/admin/invites', { method: 'POST', body: JSON.stringify(body) }),
  adminUsers: () => call('/admin/users'),
  updateUser: (id, body) => call(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  pin: (text) => call('/workspace/pin', { method: 'POST', body: JSON.stringify({ text }) }),
  markMailRead: (id) => call(`/workspace/mail/${id}/read`, { method: 'POST', body: '{}' }),
  // Rejected-rows CSV is a file download, not JSON; needs the auth header.
  downloadRejected: async (id) => {
    const res = await fetch(`${BASE}/imports/${id}/rejected.csv`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw Object.assign(new Error(data.error || `API ${res.status}`), { status: res.status });
    }
    return res.blob();
  },
};
