import { FastifyInstance } from 'fastify';
import { query } from '../db';

export function registerIncidentRoutes(app: FastifyInstance) {
  app.get('/incidents', async (req: any, reply) => {
    const since = req.query.since ?? '7 days';
    const bbox = (req.query.bbox as string | undefined)?.split(',').map(Number);
    const bboxSQL = bbox && bbox.length === 4
      ? `AND geom && ST_MakeEnvelope(${bbox[0]},${bbox[1]},${bbox[2]},${bbox[3]}, 4326)`
      : '';
    const { rows } = await query(
      `
      SELECT id, type, occurred_at,
             ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng, segment_id
      FROM incidents
      WHERE occurred_at >= NOW() - INTERVAL '${since}'
      ${bboxSQL}
      ORDER BY occurred_at DESC
      LIMIT 2000
      `
    );
    reply.send(rows);
  });
}
