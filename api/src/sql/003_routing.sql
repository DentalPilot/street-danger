CREATE EXTENSION IF NOT EXISTS pgrouting;

CREATE TABLE IF NOT EXISTS routing_edges (
  id SERIAL PRIMARY KEY,
  source INTEGER,
  target INTEGER,
  cost DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  reverse_cost DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  fast_cost DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  fast_reverse_cost DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  seg_id TEXT REFERENCES street_segments(id),
  geom GEOMETRY(LineString, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_routing_edges_geom ON routing_edges USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_routing_edges_source ON routing_edges (source);
CREATE INDEX IF NOT EXISTS idx_routing_edges_target ON routing_edges (target);

-- Build routing topology from street segments.
-- This function splits street segments into edges and assigns
-- source/target node IDs using pgr_createTopology.
--
-- Run after importing street segments:
--   INSERT INTO routing_edges (geom, seg_id, cost, fast_cost)
--     SELECT (ST_Dump(geom::geometry)).geom, id,
--            ST_Length(geom::geography),
--            ST_Length(geom::geography)
--     FROM street_segments;
--
--   UPDATE routing_edges SET reverse_cost = cost, fast_reverse_cost = fast_cost;
--   SELECT pgr_createTopology('routing_edges', 0.00001, 'geom', 'id');
--
-- Then update safe-route costs with danger scores:
--   UPDATE routing_edges e SET
--     cost = fast_cost * (1 + COALESCE(sc.raw_score, 0) * 0.5),
--     reverse_cost = fast_reverse_cost * (1 + COALESCE(sc.raw_score, 0) * 0.5)
--   FROM segment_scores sc
--   WHERE sc.segment_id = e.seg_id;
