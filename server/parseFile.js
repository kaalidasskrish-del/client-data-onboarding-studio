import { parse } from 'csv-parse/sync';
import * as XLSX from 'xlsx';

export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_ROWS = 5000;

export function parseUpload(buffer, filename = '') {
  if (!buffer?.length) throw Object.assign(new Error('Empty file'), { status: 400 });
  if (buffer.length > MAX_BYTES) throw Object.assign(new Error('File too large. Max 4 MB.'), { status: 413 });
  const lower = filename.toLowerCase();
  let grid;
  if (lower.endsWith('.csv')) {
    grid = parse(buffer, { bom: true, relax_column_count: true, skip_empty_lines: true });
  } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
  } else {
    throw Object.assign(new Error('Only CSV or XLSX files are accepted.'), { status: 400 });
  }
  grid = grid.filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (grid.length < 2) throw Object.assign(new Error('File needs a header row and at least one data row.'), { status: 400 });
  const headers = grid[0].map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`);
  const rows = grid.slice(1).map((r) => headers.map((_, i) => String(r[i] ?? '').trim()));
  if (rows.length > MAX_ROWS) throw Object.assign(new Error(`Too many rows. Max ${MAX_ROWS}.`), { status: 413 });
  return { headers, rows };
}
