# StreetDanger

A full-stack web app that visualizes **street-level danger scores** for Toronto based on crime/incident data. It colors street segments on an interactive map by a 0-100 danger score and supports pedestrian routing with **fast** vs **safe** modes.

## Features

- **Danger-scored street segments** — colors streets green (safe) through orange to red (dangerous) based on weighted, time-decayed crime data
- **Incident heat map** — toggle between street overlay and heat layer views
- **Filters** — time window, crime types, minimum severity, time-of-day, weekday/weekend
- **Pedestrian routing** — compare fastest vs safest walking routes using pgRouting (Dijkstra)
- **Turn-by-turn navigation** — step-by-step directions with map highlighting
- **Address search** — Nominatim geocoding with type-ahead suggestions
- **URL state** — shareable links preserving from/to/since parameters

## Tech Stack

| Layer | Technology |
|---|---|
| Database | PostgreSQL 15 + PostGIS + pgRouting |
| API | Node.js, Fastify 5, TypeScript |
| Frontend | React 19, TypeScript, Vite, Leaflet |
| Infrastructure | Docker Compose |

## Quick Start

### With Docker Compose (recommended)

```bash
docker compose up --build
```

This starts all three services:
- **Database** at `localhost:5432`
- **API** at `localhost:4000`
- **Web** at `localhost:3000`

### Manual Development Setup

1. **Start the database**:
   ```bash
   docker compose up db -d
   ```

2. **Run migrations**:
   ```bash
   cd api
   npm install
   bash scripts/migrate.sh
   ```

3. **Import street segments** (GeoJSON data is in `data/toronto_streets.geojson`):
   ```bash
   # Use psql or a custom script to load the GeoJSON into street_segments
   ```

4. **Import crime data**:
   ```bash
   # Download Toronto MCI dataset and save as data/toronto_mci.csv
   # See: https://data.torontopolice.on.ca/datasets/major-crime-indicators-open-data
   cd api
   npm run import
   ```

5. **Start the API**:
   ```bash
   cd api
   npm run dev
   ```

6. **Start the frontend**:
   ```bash
   cd web
   npm install
   npm run dev
   ```

   Open http://localhost:5173

## Project Structure

```
streetdanger/
├── api/                    # Fastify API server (TypeScript)
│   ├── src/
│   │   ├── index.ts        # Entry point — registers routes
│   │   ├── db.ts           # PostgreSQL connection pool
│   │   ├── helpers.ts      # Query helpers (bbox, params, sanitization)
│   │   ├── routes/
│   │   │   ├── segments.ts # GET /segments — danger-scored streets
│   │   │   ├── incidents.ts# GET /incidents — filtered crime data
│   │   │   └── route.ts    # GET /route — fast/safe pedestrian routing
│   │   ├── sql/
│   │   │   ├── 001_init.sql    # PostGIS tables + indexes
│   │   │   ├── 002_views.sql   # Materialized view for segment scores
│   │   │   └── 003_routing.sql # pgRouting extension + routing_edges table
│   │   └── __tests__/
│   │       └── helpers.test.ts # Unit tests for query helpers
│   ├── scripts/
│   │   ├── migrate.sh      # Apply SQL migrations
│   │   └── import_csv.ts   # Import Toronto MCI CSV data
│   ├── Dockerfile
│   └── package.json
├── web/                    # React + Leaflet frontend (TypeScript)
│   ├── src/
│   │   ├── App.tsx         # Main map application
│   │   ├── main.tsx        # Entry point
│   │   └── index.css       # Styles
│   ├── Dockerfile
│   ├── nginx.conf          # Production nginx config
│   └── package.json
├── data/
│   └── toronto_streets.geojson  # Toronto road centreline data
├── docker-compose.yml      # Full stack orchestration
├── .env                    # Database + API config (dev only)
└── README.md
```

## API Endpoints

### `GET /health`
Health check. Returns `{ ok: true }`.

### `GET /segments`
Returns danger-scored street segments.

| Parameter | Description | Default |
|---|---|---|
| `bbox` | Bounding box `west,south,east,north` | — |
| `since` | Time window (e.g. `90 days`, `1 year`) | `180 days` |
| `scale` | `relative` (percentile) or `absolute` | `relative` |
| `hl` | Half-life in days for time decay | `90` |
| `types` | Comma-separated crime types | all |
| `minSeverity` | Minimum severity 1-10 | `1` |
| `tod` | Time-of-day range (e.g. `22-5`) | all |
| `dow` | `weekday`, `weekend`, or day list (e.g. `0,6`) | all |

### `GET /incidents`
Returns individual incidents. Same filter parameters as `/segments`.

### `GET /route`
Pedestrian routing between two points.

| Parameter | Description |
|---|---|
| `from` | Origin as `lng,lat` |
| `to` | Destination as `lng,lat` |
| `mode` | `fast` (shortest) or `safe` (avoids dangerous streets) |

## Setting Up Routing

After importing street segments, build the routing graph:

```sql
-- Insert edges from street segments
INSERT INTO routing_edges (geom, seg_id, cost, fast_cost)
  SELECT (ST_Dump(geom::geometry)).geom, id,
         ST_Length(geom::geography),
         ST_Length(geom::geography)
  FROM street_segments;

UPDATE routing_edges SET reverse_cost = cost, fast_reverse_cost = fast_cost;

-- Build topology
SELECT pgr_createTopology('routing_edges', 0.00001, 'geom', 'id');

-- Apply danger weights to safe-route costs
UPDATE routing_edges e SET
  cost = fast_cost * (1 + COALESCE(sc.raw_score, 0) * 0.5),
  reverse_cost = fast_reverse_cost * (1 + COALESCE(sc.raw_score, 0) * 0.5)
FROM segment_scores sc
WHERE sc.segment_id = e.seg_id;
```

## Data Sources

- **Street geometry**: City of Toronto Open Data — Centreline
- **Crime data**: Toronto Police Service — Major Crime Indicators (MCI)

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `PGHOST` | PostgreSQL host | `localhost` |
| `PGPORT` | PostgreSQL port | `5432` |
| `PGDATABASE` | Database name | `streetdanger` |
| `PGUSER` | Database user | `postgres` |
| `PGPASSWORD` | Database password | `postgres` |
| `PORT` | API server port | `4000` |
| `VITE_API_URL` | API URL for frontend | `http://localhost:4000` |

## License

ISC
