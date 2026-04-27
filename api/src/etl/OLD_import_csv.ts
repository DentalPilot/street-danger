import fs from 'fs';
import path from 'path';
import { parse } from 'csv-parse/sync';
import { query } from '../../src/db';

const SEVERITY: Record<string, number> = {
  'Robbery': 6,
  'Assault': 5,
  'Break and Enter': 4,
  'Auto Theft': 3,
  'Theft Over': 3,
  'Theft From Vehicle': 2,
  'Theft': 2,
  'Mischief': 1,
};

function normalizeType(raw: string | undefined): { type: string; severity: number } | null {
  if (!raw) return null;
  const s = raw.toLowerCase();

  const map: Array<[string, string]> = [
    ['robbery', 'Robbery'],
    ['assault', 'Assault'],
    ['break and enter', 'Break and Enter'],
    ['b&e', 'Break and Enter'],
    ['auto theft', 'Auto Theft'],
    ['theft from vehicle', 'Theft From Vehicle'],
    ['theft over', 'Theft Over'],
    ['theft under', 'Theft'],
    ['theft', 'Theft'],
    ['mischief', 'Mischief'],
  ];
  for (const [needle, canon] of map) {
    if (s.includes(needle)) return { type: canon, severity: SEVERITY[canon] ?? 2 };
  }
  // If it’s already one of the MCI categories (capitalized), keep it
  const cap = raw[0].toUpperCase() + raw.slice(1).toLowerCase();
  if (SEVERITY[cap] != null) return { type: cap, severity: SEVERITY[cap] };
  return { type: 'Theft', severity: 2 };
}

function pick<T extends object>(row: T, ...keys: string[]): any {
  const lower = Object.fromEntries(Object.entries(row as any).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of keys) {
    const v = lower[k.toLowerCase()];
    if (v !== undefined && v !== null && String(v).length > 0) return v;
  }
  return undefined;
}

async function main() {
  const f = path.resolve(__dirname, '../../data/toronto_mci.csv');
  if (!fs.existsSync(f)) {
    console.error('CSV not found at', f);
    process.exit(1);
  }
  const csv = fs.readFileSync(f, 'utf8');
  const rows: any[] = parse(csv, { columns: true, skip_empty_lines: true });

  console.log('Rows in CSV:', rows.length);

  let inserted = 0, skipped = 0;

  for (const r of rows) {
    // match your headers
    const id = pick(r, 'EVENT_UNIQUE_ID', 'OBJECTID');
    const occurredAt = pick(r, 'OCC_DATE', 'REPORT_DATE'); // prefer occurrence date
    const lng = parseFloat(pick(r, 'LONG_WGS84', 'x', 'LONGITUDE', 'LON', 'LONG'));
    const lat = parseFloat(pick(r, 'LAT_WGS84', 'y', 'LATITUDE', 'LAT'));
    const rawType = pick(r, 'MCI_CATEGORY', 'OFFENCE');

    // parse date to ISO
    let occurredISO: string | null = null;
    if (occurredAt) {
      const d = new Date(occurredAt);
      if (!isNaN(d.getTime())) occurredISO = d.toISOString();
    }

    const typeInfo = normalizeType(rawType);

    if (!id || !occurredISO || !typeInfo || Number.isNaN(lat) || Number.isNaN(lng)) {
      skipped++; continue;
    }

    // nearest segment (geom is GEOGRAPHY in our schema)
    const { rows: seg } = await query(
      `
      SELECT id
      FROM street_segments
      ORDER BY ST_Distance(geom, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) ASC
      LIMIT 1
      `,
      [lng, lat]
    );
    const segment_id = seg[0]?.id || null;

    try {
      await query(
        `
        INSERT INTO incidents (id, occurred_at, type, severity, geom, segment_id)
        VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5,$6),4326), $7)
        ON CONFLICT (id) DO NOTHING
        `,
        [String(id), occurredISO, typeInfo.type, typeInfo.severity, lng, lat, segment_id]
      );
      inserted++;
    } catch {
      skipped++;
    }
  }

  console.log('Inserted:', inserted, 'Skipped:', skipped);
  await query('REFRESH MATERIALIZED VIEW segment_scores;');
  console.log('Scores refreshed');
}

main().catch(e => { console.error(e); process.exit(1); });
