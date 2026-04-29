import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { parse } from 'csv-parse/sync';
import { Pool } from 'pg';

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

function normalizeType(raw: string | undefined): { type: string; severity: number } {
  if (!raw) return { type: 'Theft', severity: 2 };
  const s = raw.toLowerCase();
  const map: [string, string][] = [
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
  const cap = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
  if (SEVERITY[cap] != null) return { type: cap, severity: SEVERITY[cap]! };
  return { type: 'Theft', severity: 2 };
}

function pick(row: Record<string, unknown>, ...keys: string[]): string | undefined {
  const lower = Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])
  );
  for (const k of keys) {
    const v = lower[k.toLowerCase()];
    if (v !== undefined && v !== null && String(v).length > 0) return String(v);
  }
  return undefined;
}

async function main() {
  const pool = new Pool({
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'streetdanger',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
  });

  // Look in repo root data/ directory (two levels up from scripts/)
  const file = path.resolve(__dirname, '../../data/toronto_mci.csv');
  if (!fs.existsSync(file)) {
    console.error(`CSV not found at ${file}`);
    console.error('Download the Toronto MCI dataset from:');
    console.error('  https://data.torontopolice.on.ca/datasets/major-crime-indicators-open-data');
    console.error(`Save it as: ${file}`);
    process.exit(1);
  }

  const csv = fs.readFileSync(file, 'utf8');
  const rows: Record<string, unknown>[] = parse(csv, { columns: true, skip_empty_lines: true });
  console.log('Rows in CSV:', rows.length);

  let inserted = 0, skipped = 0;

  for (const r of rows) {
    try {
      const id = pick(r, 'EVENT_UNIQUE_ID', 'OBJECTID');
      const dateStr = pick(r, 'OCC_DATE', 'REPORT_DATE');
      const lng = parseFloat(pick(r, 'LONG_WGS84', 'x', 'LONGITUDE', 'LON', 'LONG') ?? '');
      const lat = parseFloat(pick(r, 'LAT_WGS84', 'y', 'LATITUDE', 'LAT') ?? '');
      const rawType = pick(r, 'MCI_CATEGORY', 'OFFENCE');

      if (!id || !dateStr || Number.isNaN(lat) || Number.isNaN(lng)) { skipped++; continue; }
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) { skipped++; continue; }

      const { type, severity } = normalizeType(rawType);

      const segRes = await pool.query(
        `SELECT id FROM street_segments
         ORDER BY ST_Distance(geom, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) ASC
         LIMIT 1`,
        [lng, lat]
      );
      const segment_id = segRes.rows[0]?.id ?? null;

      await pool.query(
        `INSERT INTO incidents (id, occurred_at, type, severity, geom, segment_id)
         VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5,$6),4326), $7)
         ON CONFLICT (id) DO NOTHING`,
        [String(id), d.toISOString(), type, severity, lng, lat, segment_id]
      );

      inserted++;
      if (inserted % 1000 === 0) console.log('Inserted', inserted);
    } catch {
      skipped++;
    }
  }

  console.log('Inserted:', inserted, 'Skipped:', skipped);
  await pool.query('REFRESH MATERIALIZED VIEW segment_scores;');
  console.log('Scores refreshed');
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
