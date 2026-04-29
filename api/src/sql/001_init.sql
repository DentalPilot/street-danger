CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS street_segments (
  id TEXT PRIMARY KEY,
  name TEXT,
  geom GEOGRAPHY(LineString, 4326)
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL,
  type TEXT NOT NULL,
  severity SMALLINT NOT NULL,
  geom GEOGRAPHY(Point, 4326) NOT NULL,
  segment_id TEXT REFERENCES street_segments(id)
);

CREATE INDEX IF NOT EXISTS idx_incidents_geom ON incidents USING GIST ((geom::geometry));
CREATE INDEX IF NOT EXISTS idx_incidents_occurred_at ON incidents (occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_segment_id ON incidents (segment_id);
CREATE INDEX IF NOT EXISTS idx_segments_geom ON street_segments USING GIST ((geom::geometry));
