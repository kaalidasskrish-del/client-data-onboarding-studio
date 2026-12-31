import { createHash } from 'node:crypto';

export function parseDate(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) { const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return Number.isNaN(d) ? null : d; }
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/); // DD/MM/YYYY (Indian format)
  if (m) { const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])); return Number.isNaN(d) ? null : d; }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function normaliseRow(raw) {
  return {
    name: String(raw.name ?? '').trim(),
    email: String(raw.email ?? '').trim().toLowerCase(),
    phone: String(raw.phone ?? '').trim(),
    company: String(raw.company ?? '').trim(),
    joinDate: parseDate(raw.joinDate),
    joinDateRaw: String(raw.joinDate ?? '').trim(),
  };
}

export function validateCustomer(c, seenEmails = new Set(), existingEmails = new Set()) {
  const reasons = [];
  if (!c.name) reasons.push('Missing name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) reasons.push('Invalid email');
  const digits = c.phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) reasons.push('Invalid phone');
  if (!c.joinDate) reasons.push('Invalid join date');
  if (c.email && seenEmails.has(c.email)) reasons.push('Duplicate email in file');
  else if (c.email && existingEmails.has(c.email)) reasons.push('Duplicate email already imported');
  if (c.email) seenEmails.add(c.email);
  return reasons;
}

// rows: array-of-arrays aligned to headers; mapping: target -> header name
export function validateRows(headers, rows, mapping, existingEmails = new Set()) {
  const idx = Object.fromEntries(Object.entries(mapping).map(([t, h]) => [t, headers.indexOf(h)]));
  const seen = new Set(); const accepted = []; const rejected = [];
  rows.forEach((row, i) => {
    const raw = Object.fromEntries(['name', 'email', 'phone', 'company', 'joinDate'].map((t) => [t, idx[t] >= 0 ? row[idx[t]] : '']));
    const customer = normaliseRow(raw);
    const reasons = validateCustomer(customer, seen, existingEmails);
    if (reasons.length) rejected.push({ rowNumber: i + 2, raw, reasons });
    else accepted.push(customer);
  });
  return { accepted, rejected, total: rows.length };
}

export function checksum(headers, rows, mapping) {
  return createHash('sha256').update(JSON.stringify({ headers, rows, mapping })).digest('hex');
}

export function rejectedCsv(rejected) {
  const esc = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const lines = ['rowNumber,name,email,phone,company,joinDate,reasons'];
  for (const r of rejected) lines.push([r.rowNumber, r.raw.name, r.raw.email, r.raw.phone, r.raw.company, r.raw.joinDate, r.reasons.join('; ')].map(esc).join(','));
  return lines.join('\n');
}
