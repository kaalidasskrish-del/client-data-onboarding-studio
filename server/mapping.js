export const TARGETS = ['name', 'email', 'phone', 'company', 'joinDate'];

const ALIASES = {
  name: ['name', 'customer name', 'full name', 'customer', 'client name', 'contact name', 'person'],
  email: ['email', 'e-mail', 'e-mail address', 'email address', 'mail', 'contact email'],
  phone: ['phone', 'mobile', 'mobile no', 'mobile number', 'phone number', 'contact', 'telephone', 'whatsapp'],
  company: ['company', 'company / org', 'organisation', 'organization', 'org', 'business', 'firm', 'account'],
  joinDate: ['join date', 'joined on', 'joining date', 'date joined', 'since', 'start date', 'created', 'signup date'],
};
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function score(target, header) {
  const h = norm(header);
  if (!h) return 0;
  let best = 0;
  for (const alias of ALIASES[target]) {
    const a = norm(alias);
    if (h === a) best = Math.max(best, 1);
    else if (h.includes(a) || a.includes(h)) best = Math.max(best, 0.85);
    else {
      const hw = new Set(h.split(' ')); const aw = a.split(' ');
      const overlap = aw.filter((w) => hw.has(w)).length / Math.max(aw.length, 1);
      best = Math.max(best, overlap * 0.7);
    }
  }
  return best;
}

// Sample-type hints: an unnamed column full of emails is probably email.
function sampleHint(target, values = []) {
  const vals = values.map((v) => String(v ?? '')).filter(Boolean).slice(0, 20);
  if (!vals.length) return 0;
  const frac = (fn) => vals.filter(fn).length / vals.length;
  if (target === 'email') return frac((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) * 0.5;
  if (target === 'phone') return frac((v) => v.replace(/\D/g, '').length >= 10 && /^[+\d][\d\s()-]*$/.test(v)) * 0.4;
  if (target === 'joinDate') return frac((v) => /\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(v)) * 0.4;
  return 0;
}

export function suggestMapping(headers, rows = []) {
  const mapping = {}; const confidence = {}; const used = new Set();
  const scored = [];
  for (const target of TARGETS) {
    headers.forEach((header, i) => {
      const s = score(target, header) + sampleHint(target, rows.map((r) => r[i]));
      if (s >= 0.45) scored.push({ target, header, s });
    });
  }
  scored.sort((a, b) => b.s - a.s);
  for (const { target, header, s } of scored) {
    if (mapping[target] || used.has(header)) continue;
    mapping[target] = header; confidence[target] = Math.min(1, Number(s.toFixed(2))); used.add(header);
  }
  return { mapping, confidence };
}

// Fake samples only — never send real customer rows to an LLM.
export function fakeSamples(headers) {
  const fake = { email: 'fake.person@example.com', phone: '+91 90000 00000', date: '2026-01-01', name: 'Fake Person', company: 'Example Co', text: 'example' };
  return headers.map((h) => {
    const n = norm(h);
    const value = /mail/.test(n) ? fake.email : /phone|mobile|contact/.test(n) ? fake.phone
      : /date|join|since/.test(n) ? fake.date : /name|customer|client/.test(n) ? fake.name
      : /company|org|business/.test(n) ? fake.company : fake.text;
    return { header: h, fakeSample: value };
  });
}

export async function suggestMappingWithLlm(headers, config = {}, fetchImpl = fetch) {
  const rule = suggestMapping(headers);
  if (!config.llmApiKey) return { ...rule, source: 'rules' };
  try {
    const res = await fetchImpl(config.llmApiUrl || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llmApiKey}` },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model: config.llmModel || 'gpt-4o-mini', temperature: 0,
        messages: [
          { role: 'system', content: 'Map spreadsheet headers to customer fields name,email,phone,company,joinDate. Reply only JSON object field->exact header or null.' },
          { role: 'user', content: JSON.stringify({ columns: fakeSamples(headers) }) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`LLM ${res.status}`);
    const data = await res.json();
    const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');
    const mapping = { ...rule.mapping }; const used = new Set(Object.values(mapping));
    for (const t of TARGETS) {
      if (!mapping[t] && headers.includes(parsed[t]) && !used.has(parsed[t])) { mapping[t] = parsed[t]; used.add(parsed[t]); }
    }
    return { mapping, confidence: rule.confidence, source: 'rules+llm' };
  } catch {
    return { ...rule, source: 'rules (llm unavailable)' };
  }
}
