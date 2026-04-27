// src/index.cjs  (CommonJS, runs with: nodemon src/index.cjs)
const fastify = require('fastify')({ logger: true });
const cors = require('@fastify/cors');
const { Pool } = require('pg');
require('dotenv').config();

// DB pool
const pool = new Pool({
  host: process.env.PGHOST || 'localhost',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'streetdanger',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'postgres',
});

// CORS
fastify.register(cors, { origin: true });

// Health
fastify.get('/health', async () => ({ ok: true }));

// ---------- helpers ----------
function bboxSQL(q) {
  if (!q || !q.bbox) return '';
  const parts = String(q.bbox).split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return '';
  const [w, s, e, n] = parts;
  return `ST_MakeEnvelope(${w}, ${s}, ${e}, ${n}, 4326)`;
}
function makeParamBag() {
  const params = [];
  const add = (val) => { params.push(val); return `$${params.length}`; };
  return { params, add };
}
function sanitizeSince(s) {
  const raw = String(s || '180 days');
  return /^\s*\d+\s+(minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)\s*$/i.test(raw)
    ? raw
    : '180 days';
}
function parseTod(tod) {
  const m = String(tod || '').trim().match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  let a = Number(m[1]), b = Number(m[2]);
  if (a < 0 || a > 23 || b < 0 || b > 23) return null;
  return { a, b, wraps: a > b };
}
function parseDow(dow) {
  const d = String(dow || '').toLowerCase().trim();
  if (d === 'weekday') return { kind: 'weekday' };
  if (d === 'weekend') return { kind: 'weekend' };
  if (/^\d(\s*,\s*\d)*$/.test(d)) {
    const arr = d.split(',').map(s => Number(s.trim())).filter(n => n>=0 && n<=6);
    if (arr.length) return { kind: 'list', arr };
  }
  return null;
}

// ---------- SEGMENTS ----------
fastify.get('/segments', async (req, reply) => {
  const env = bboxSQL(req.query);
  const since = sanitizeSince(req.query.since);
  const scale = (String(req.query.scale || 'relative').toLowerCase() === 'absolute') ? 'absolute' : 'relative';
  const hlDays = Math.max(1, Math.min(3650, Number(req.query.hl || 90)));

  const types = String(req.query.types || '').split(',').map(s=>s.trim()).filter(Boolean);
  const minSeverity = Math.max(1, Math.min(10, Number(req.query.minSeverity || 1)));
  const tod = parseTod(req.query.tod);
  const dow = parseDow(req.query.dow);

  const bag = makeParamBag();
  const incWhere = [];
  const pSince = bag.add(since);
  incWhere.push(`i.occurred_at >= NOW() - ${pSince}::interval`);
  const pSev = bag.add(minSeverity);
  incWhere.push(`i.severity >= ${pSev}`);
  if (types.length) {
    const pTypes = bag.add(types);
    incWhere.push(`i.type = ANY(${pTypes}::text[])`);
  }
  if (tod) {
    const pA = bag.add(tod.a);
    const pB = bag.add(tod.b);
    incWhere.push(tod.wraps
      ? `(EXTRACT(HOUR FROM i.occurred_at) >= ${pA} OR EXTRACT(HOUR FROM i.occurred_at) <= ${pB})`
      : `EXTRACT(HOUR FROM i.occurred_at) BETWEEN ${pA} AND ${pB}`);
  }
  if (dow) {
    if (dow.kind === 'weekday') incWhere.push(`EXTRACT(DOW FROM i.occurred_at) BETWEEN 1 AND 5`);
    else if (dow.kind === 'weekend') incWhere.push(`EXTRACT(DOW FROM i.occurred_at) IN (0,6)`);
    else {
      const pList = bag.add(dow.arr);
      incWhere.push(`EXTRACT(DOW FROM i.occurred_at) = ANY(${pList}::int[])`);
    }
  }
  if (env) incWhere.push(`(i.geom::geometry) && ${env}`);

  const pHL = bag.add(hlDays);
  const pScale = bag.add(scale);
  const whereSeg = env ? `WHERE (s.geom::geometry) && ${env}` : '';

  const sql = `
    WITH segs AS (
      SELECT s.id, s.name, s.geom,
             GREATEST( (ST_Length(s.geom::geography)::float8) / 1000.0, 0.01 ) AS km
      FROM street_segments s
      ${whereSeg}
    ),
    inc AS (
      SELECT i.segment_id, i.type, i.severity, i.occurred_at, i.geom
      FROM incidents i
      ${incWhere.length ? 'WHERE ' + incWhere.join(' AND ') : ''}
    ),
    w AS (
      SELECT i.segment_id, i.type,
             (i.severity::float8)
             * POWER(0.5::float8,
                     (EXTRACT(EPOCH FROM (NOW() - i.occurred_at))::float8)/(86400.0 * ${pHL}::float8)) AS w,
             i.occurred_at
      FROM inc i
    ),
    joined AS (
      SELECT s.id, s.name, s.geom, s.km,
             (COALESCE(a.wscore, 0.0)::float8) / s.km AS rate_per_km,
             a.top_crimes, a.last_incident_at
      FROM segs s
      LEFT JOIN (
        SELECT segment_id,
               SUM(w)::float8 AS wscore,
               MAX(occurred_at) AS last_incident_at,
               STRING_AGG(DISTINCT type, ', ' ORDER BY type) AS top_crimes
        FROM w
        GROUP BY segment_id
      ) a ON a.segment_id = s.id
    ),
    stats AS (
      SELECT NULLIF(percentile_cont(0.90) WITHIN GROUP (ORDER BY NULLIF(rate_per_km, 0.0)), 0.0) AS p90
      FROM joined
    )
    SELECT
      j.id, j.name,
      CASE WHEN ${pScale} = 'relative'
        THEN COALESCE(ROUND(LEAST(100, (j.rate_per_km * 100.0) / NULLIF(s.p90, 0.0)))::int, 0)
        ELSE (
          WITH r AS (SELECT LEAST(10.0::float8, GREATEST(0.0::float8, j.rate_per_km)) AS r)
          SELECT ROUND(100.0 * (1.0 - EXP(-1.2::float8 * (SELECT r FROM r))))::int
        )
      END AS danger_score,
      j.top_crimes, j.last_incident_at,
      ST_AsGeoJSON(j.geom::geometry) AS geojson
    FROM joined j
    CROSS JOIN stats s
    ORDER BY danger_score DESC
    LIMIT 4000;
  `;

  const { rows } = await pool.query(sql, bag.params);
  reply.send(rows);
});

// ---------- INCIDENTS ----------
fastify.get('/incidents', async (req, reply) => {
  const env = bboxSQL(req.query);
  const since = sanitizeSince(req.query.since);

  const types = String(req.query.types || '').split(',').map(s=>s.trim()).filter(Boolean);
  const minSeverity = Math.max(1, Math.min(10, Number(req.query.minSeverity || 1)));
  const tod = parseTod(req.query.tod);
  const dow = parseDow(req.query.dow);

  const bag = makeParamBag();
  const where = [];

  const pSince = bag.add(since);
  where.push(`i.occurred_at >= NOW() - ${pSince}::interval`);
  const pSev = bag.add(minSeverity);
  where.push(`i.severity >= ${pSev}`);
  if (types.length) {
    const pTypes = bag.add(types);
    where.push(`i.type = ANY(${pTypes}::text[])`);
  }
  if (tod) {
    const pA = bag.add(tod.a), pB = bag.add(tod.b);
    where.push(tod.wraps
      ? `(EXTRACT(HOUR FROM i.occurred_at) >= ${pA} OR EXTRACT(HOUR FROM i.occurred_at) <= ${pB})`
      : `EXTRACT(HOUR FROM i.occurred_at) BETWEEN ${pA} AND ${pB}`);
  }
  if (dow) {
    if (dow.kind === 'weekday') where.push(`EXTRACT(DOW FROM i.occurred_at) BETWEEN 1 AND 5`);
    else if (dow.kind === 'weekend') where.push(`EXTRACT(DOW FROM i.occurred_at) IN (0,6)`);
    else {
      const pList = bag.add(dow.arr);
      where.push(`EXTRACT(DOW FROM i.occurred_at) = ANY(${pList}::int[])`);
    }
  }
  if (env) where.push(`(i.geom::geometry) && ${env}`);

  const sql = `
    SELECT i.id, i.type, i.severity, i.occurred_at,
           ST_Y(i.geom::geometry) AS lat, ST_X(i.geom::geometry) AS lng,
           i.segment_id
    FROM incidents i
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY i.occurred_at DESC
    LIMIT 3000
  `;
  const { rows } = await pool.query(sql, bag.params);
  reply.send(rows);
});

// ---------- ROUTE with step-by-step ----------
fastify.get('/route', async (req, reply) => {
  const [lng1, lat1] = String(req.query.from || '').split(',').map(Number);
  const [lng2, lat2] = String(req.query.to   || '').split(',').map(Number);
  const mode = (req.query.mode || 'safe').toString();

  if ([lng1,lat1,lng2,lat2].some(n => Number.isNaN(n))) {
    return reply.code(400).send({ error: 'Bad from/to. Expect from=lng,lat&to=lng,lat' });
  }

  const edgeSql = mode === 'fast'
    ? `SELECT id, source, target, fast_cost AS cost, fast_reverse_cost AS reverse_cost, seg_id, geom FROM routing_edges`
    : `SELECT id, source, target, cost,       reverse_cost           AS reverse_cost, seg_id, geom FROM routing_edges`;

  // Build route polyline + simple steps
  const sql = `
    WITH
    a AS (SELECT ST_SetSRID(ST_Point($1,$2),4326) AS g),
    b AS (SELECT ST_SetSRID(ST_Point($3,$4),4326) AS g),
    ae AS (
      SELECT id, source FROM routing_edges
      ORDER BY (geom) <-> (SELECT g FROM a) LIMIT 1
    ),
    be AS (
      SELECT id, target FROM routing_edges
      ORDER BY (geom) <-> (SELECT g FROM b) LIMIT 1
    ),
    path AS (
      SELECT * FROM pgr_dijkstra(
        $$${edgeSql}$$,
        (SELECT source FROM ae),
        (SELECT target FROM be),
        false
      )
    ),
    ed AS (
      SELECT p.seq, e.id, e.geom, e.seg_id,
             COALESCE(s.name,'') AS street,
             ST_Azimuth(ST_StartPoint(e.geom), ST_EndPoint(e.geom)) AS bearing,
             ST_Length(e.geom::geography) AS meters,
             ST_StartPoint(e.geom) AS start_pt,
             ST_EndPoint(e.geom) AS end_pt
      FROM path p
      JOIN routing_edges e ON e.id = p.edge
      LEFT JOIN street_segments s ON s.id = e.seg_id
      ORDER BY p.seq
    ),
    ann AS (
      SELECT *,
             LAG(bearing) OVER (ORDER BY seq) AS prev_bearing,
             LAG(street)  OVER (ORDER BY seq) AS prev_street
      FROM ed
    ),
    turns AS (
      SELECT
        seq,
        -- normalize turn angle to [-180,180]
        DEGREES(ATAN2(SIN(bearing - prev_bearing), COS(bearing - prev_bearing))) AS angle_deg,
        street, meters,
        start_pt
      FROM ann
    ),
    steps_raw AS (
      SELECT
        seq,
        CASE
          WHEN seq = (SELECT MIN(seq) FROM turns) THEN 'Start'
          WHEN ABS(angle_deg) >= 30 THEN CASE WHEN angle_deg > 0 THEN 'Turn right' ELSE 'Turn left' END
          WHEN street IS DISTINCT FROM LAG(street) OVER (ORDER BY seq) THEN 'Continue'
          ELSE NULL
        END AS action,
        COALESCE(NULLIF(street,''),'Unnamed road') AS street,
        meters,
        start_pt
      FROM turns
    ),
    steps AS (
      SELECT json_agg(json_build_object(
               'action', action,
               'street', street,
               'meters', ROUND(meters)::int,
               'lat',  ST_Y(start_pt::geometry),
               'lng',  ST_X(start_pt::geometry)
             ) ORDER BY seq) AS steps
      FROM steps_raw
      WHERE action IS NOT NULL
    )
    SELECT
      ST_AsGeoJSON(ST_LineMerge(ST_Union(e.geom))) AS geojson,
      SUM(p.cost) AS total_cost,
      COUNT(*) AS edges,
      (SELECT steps FROM steps) AS steps
    FROM path p
    JOIN routing_edges e ON e.id = p.edge;
  `;

  try {
    const { rows } = await pool.query(sql, [lng1, lat1, lng2, lat2]);
    const row = rows[0];
    if (!row || !row.geojson) return reply.code(404).send({ error: 'No route' });
    reply.send({
      mode,
      geojson: JSON.parse(row.geojson),
      total_cost: row.total_cost,
      edges: row.edges,
      steps: row.steps || []
    });
  } catch (e) {
    req.log.error(e);
    reply.code(500).send({ error: 'routing_failed' });
  }
});

// Start
const port = Number(process.env.PORT || 4000);
fastify.listen({ port, host: '0.0.0.0' })
  .then(() => console.log(`API listening on http://localhost:${port}`))
  .catch(err => { console.error(err); process.exit(1); });
