import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../db';
import { bboxSQL, makeParamBag, sanitizeSince, parseTod, parseDow } from '../helpers';

export function registerIncidentRoutes(app: FastifyInstance) {
  app.get('/incidents', async (req: FastifyRequest, reply) => {
    const q = req.query as Record<string, string>;
    const env = bboxSQL(q);
    const since = sanitizeSince(q.since);

    const types = String(q.types || '').split(',').map(s => s.trim()).filter(Boolean);
    const minSeverity = Math.max(1, Math.min(10, Number(q.minSeverity || 1)));
    const tod = parseTod(q.tod);
    const dow = parseDow(q.dow);

    const bag = makeParamBag();
    const where: string[] = [];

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
    return reply.send(rows);
  });
}
