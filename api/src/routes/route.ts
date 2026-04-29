import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../db';

export function registerRouteRoutes(app: FastifyInstance) {
  app.get('/route', async (req: FastifyRequest, reply) => {
    const q = req.query as Record<string, string>;
    const [lng1, lat1] = String(q.from || '').split(',').map(Number);
    const [lng2, lat2] = String(q.to || '').split(',').map(Number);
    const mode = (q.mode || 'safe').toString();

    if ([lng1, lat1, lng2, lat2].some(n => Number.isNaN(n))) {
      return reply.code(400).send({ error: 'Bad from/to. Expect from=lng,lat&to=lng,lat' });
    }

    const edgeSql = mode === 'fast'
      ? `SELECT id, source, target, fast_cost AS cost, fast_reverse_cost AS reverse_cost, seg_id, geom FROM routing_edges`
      : `SELECT id, source, target, cost,       reverse_cost           AS reverse_cost, seg_id, geom FROM routing_edges`;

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
      return reply.send({
        mode,
        geojson: JSON.parse(row.geojson as string),
        total_cost: row.total_cost,
        edges: row.edges,
        steps: row.steps || []
      });
    } catch (e) {
      req.log.error(e as Error);
      return reply.code(500).send({ error: 'routing_failed' });
    }
  });
}
