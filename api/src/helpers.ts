export function bboxSQL(q: Record<string, unknown>): string {
  if (!q || !q.bbox) return '';
  const parts = String(q.bbox).split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return '';
  const [w, s, e, n] = parts;
  return `ST_MakeEnvelope(${w}, ${s}, ${e}, ${n}, 4326)`;
}

export function makeParamBag() {
  const params: unknown[] = [];
  const add = (val: unknown) => { params.push(val); return `$${params.length}`; };
  return { params, add };
}

export function sanitizeSince(s: unknown): string {
  const raw = String(s || '180 days');
  return /^\s*\d+\s+(minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)\s*$/i.test(raw)
    ? raw
    : '180 days';
}

export function parseTod(tod: unknown): { a: number; b: number; wraps: boolean } | null {
  const m = String(tod || '').trim().match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  if (a < 0 || a > 23 || b < 0 || b > 23) return null;
  return { a, b, wraps: a > b };
}

export function parseDow(dow: unknown): { kind: 'weekday' } | { kind: 'weekend' } | { kind: 'list'; arr: number[] } | null {
  const d = String(dow || '').toLowerCase().trim();
  if (d === 'weekday') return { kind: 'weekday' };
  if (d === 'weekend') return { kind: 'weekend' };
  if (/^\d(\s*,\s*\d)*$/.test(d)) {
    const arr = d.split(',').map(s => Number(s.trim())).filter(n => n >= 0 && n <= 6);
    if (arr.length) return { kind: 'list', arr };
  }
  return null;
}
