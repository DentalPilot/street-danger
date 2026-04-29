import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../db';
import { bboxSQL, makeParamBag, sanitizeSince, parseTod, parseDow } from '../helpers';

export function registerSegmentRoutes(app: FastifyInstance) {
  app.get('/segments', async (req: FastifyRequest, reply) => {
    const q = req.query as Record<string, string>;
    const env = bboxSQL(q);
    const since = sanitizeSince(q.since);
    const scale = (String(q.scale || 'relative').toLowerCase() === 'absolute') ? 'absolute' : 'relative';
    const hlDays = Math.max(1, Math.min(3650, Number(q.hl || 90)));

    const types = String(q.types || '').split(',').map(s => s.trim()).filter(Boolean);
    const minSeverity = Math.max(1, Math.min(10, Number(q.minSeverity || 1)));
    const tod = parseTod(q.tod);
    const dow = parseDow(q.dow);

    const bag = makeParamBag();
    const incWhere: string[] = [];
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
    return reply.send(rows);
  });
}
