-- 3-year rolling score with recency floor 0.4 by 36 months
CREATE MATERIALIZED VIEW IF NOT EXISTS segment_scores AS
WITH base AS (
  SELECT segment_id, type, severity, occurred_at
  FROM incidents
  WHERE occurred_at >= NOW() - INTERVAL '3 years'
)
SELECT segment_id,
       SUM(severity * GREATEST(0.4,
           1 - LEAST(36, EXTRACT(MONTH FROM AGE(NOW(), occurred_at))) / 36 * 0.6)) AS raw_score,
       MAX(occurred_at) AS last_incident_at,
       (
         SELECT string_agg(type, ', ' ORDER BY c DESC)
         FROM (
           SELECT type, COUNT(*) c
           FROM incidents i2
           WHERE i2.segment_id = b.segment_id
           GROUP BY type
           ORDER BY c DESC
           LIMIT 3
         ) t
       ) AS top_crimes
FROM base b
GROUP BY segment_id;
