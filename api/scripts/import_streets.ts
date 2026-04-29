import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

async function main() {
  const pool = new Pool({
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'streetdanger',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
  });

  const file = path.resolve(__dirname, '../../data/toronto_streets.geojson');
  if (!fs.existsSync(file)) {
    console.error('GeoJSON not found at', file);
    process.exit(1);
  }

  let content = fs.readFileSync(file, 'utf8').trim();
  // Handle truncated GeoJSON — try to close the structure if needed
  if (!content.endsWith(']}') && !content.endsWith('}')) {
    // Remove trailing comma if present, then close features array and object
    content = content.replace(/,\s*$/, '') + '\n]\n}';
  } else if (content.endsWith('},')) {
    content = content.slice(0, -1) + '\n]\n}';
  }
  const raw = JSON.parse(content);
  const features: any[] = raw.features;
  console.log('Features:', features.length);

  let inserted = 0, skipped = 0;

  for (const f of features) {
    try {
      const props = f.properties || {};
      const id = String(props.CENTRELINE_ID || props.OBJECTID || props._id);
      const name = props.LINEAR_NAME_FULL || props.LINEAR_NAME_LABEL || props.LINEAR_NAME || null;
      const geom = f.geometry;

      if (!id || !geom) { skipped++; continue; }

      // Convert MultiLineString to LineString if single-part
      let geojson: any;
      if (geom.type === 'MultiLineString' && geom.coordinates.length === 1) {
        geojson = { type: 'LineString', coordinates: geom.coordinates[0] };
      } else if (geom.type === 'MultiLineString') {
        // Merge into a single LineString by concatenating coordinates
        geojson = { type: 'LineString', coordinates: geom.coordinates.flat() };
      } else {
        geojson = geom;
      }

      await pool.query(
        `INSERT INTO street_segments (id, name, geom)
         VALUES ($1, $2, ST_SetSRID(ST_GeomFromGeoJSON($3), 4326)::geography)
         ON CONFLICT (id) DO NOTHING`,
        [id, name, JSON.stringify(geojson)]
      );
      inserted++;
      if (inserted % 1000 === 0) console.log('Inserted', inserted);
    } catch (e: any) {
      skipped++;
      if (skipped <= 5) console.error('Skip:', e?.message?.slice(0, 100));
    }
  }

  console.log(`Done: ${inserted} inserted, ${skipped} skipped`);
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
