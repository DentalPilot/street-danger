// scripts/import_csv.js (CommonJS, run with: node scripts/import_csv.js)
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const { Pool } = require('pg');

const SEVERITY = {
  'Robbery': 6,
  'Assault': 5,
  'Break and Enter': 4,
  'Auto Theft': 3,
  'Theft Over': 3,
  'Theft From Vehicle': 2,
  'Theft': 2,
  'Mischief': 1,
};

function normalizeType(raw) {
  if (!raw) return { type: 'Theft', severity: 2 };
  const s = String(raw).toLowerCase();
  const map = [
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
    if (s.includes(needle)) return { type: canon, severity: SEVERITY[canon] || 2 };
  }
  const cap = String(raw).charAt(0).toUpperCase() + String(raw).slice(1).toLowerCase();
  if (SEVERITY[cap] != null) return { type: cap, severity: SEVERITY[cap] };
  return { type: 'Theft', severity: 2 };
}

(async function main() {
  // DB config comes from your .env in root; fall back to defaults
  const pool = new Pool({
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'streetdanger',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
  });

  const file = path.resolve(__dirname, '../data/toronto_mci.csv');
  if (!fs.existsSync(file)) {
    console.error('CSV not found at', file);
    process.exit(1);
  }
  const csv = fs.readFileSync(file, 'utf8');
  const rows = parse(csv, { columns: true, skip_empty_lines: true });
  console.log('Rows in CSV:', rows.length);

  let inserted = 0, skipped = 0;

  for (const r of rows) {
    try {
      const id = r.EVENT_UNIQUE_ID || r.OBJECTID;
      const dateStr = r.OCC_DATE || r.REPORT_DATE; // prefer occurrence date
      const lng = parseFloat(r.LONG_WGS84 || r.x);
      const lat = parseFloat(r.LAT_WGS84 || r.y);
      const rawType = r.MCI_CATEGORY || r.OFFENCE;

      if (!id || !dateStr || Number.isNaN(lat) || Number.isNaN(lng)) { skipped++; continue; }
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) { skipped++; continue; }

      const { type, severity } = normalizeType(rawType);

      // Find nearest street segment
      const segRes = await pool.query(
        `
        SELECT id
        FROM street_segments
        ORDER BY ST_Distance(geom, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) ASC
        LIMIT 1
        `,
        [lng, lat]
      );
      const segment_id = segRes.rows[0]?.id || null;

      await pool.query(
        `
        INSERT INTO incidents (id, occurred_at, type, severity, geom, segment_id)
        VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5,$6),4326), $7)
        ON CONFLICT (id) DO NOTHING
        `,
        [String(id), d.toISOString(), type, severity, lng, lat, segment_id]
      );

      inserted++;
      if (inserted % 1000 === 0) console.log('Inserted', inserted);
    } catch (e) {
      skipped++;
    }
  }

  console.log('Inserted:', inserted, 'Skipped:', skipped);
  await pool.query('REFRESH MATERIALIZED VIEW segment_scores;');
  console.log('Scores refreshed');
  await pool.end();
})().catch(e => {
  console.error(e);
  process.exit(1);
});
