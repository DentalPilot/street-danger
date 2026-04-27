import { FastifyInstance } from 'fastify';
import { query } from '../db';

export function registerSegmentRoutes(app: FastifyInstance) {
  app.get('/segments', async (req: any, reply) => {
    const bbox = (req.query.bbox as string | undefined)?.split(',').map(Number);
    const bboxSQL = bbox && bbox.length === 4
      ? `WHERE s.geom && ST_MakeEnvelope(${bbox[0]},${bbox[1]},${bbox[2]},${bbox[3]}, 4326)`
      : '';
    const { rows } = await query(
      `
      SELECT s.id, s.name,
             ST_AsGeoJSON(s.geom::geometry) AS geojson,
             ROUND(LEAST(100, GREATEST(0, raw_score*10)))::int AS danger_score,
             date_trunc('day', last_incident_at) AS last_incident_at,
             top_crimes
      FROM segment_scores sc
      JOIN street_segments s ON s.id = sc.segment_id
      ${bboxSQL}
      LIMIT 4000
      `
    );
    reply.send(rows);
  });
}
