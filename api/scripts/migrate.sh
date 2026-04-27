#!/usr/bin/env bash
set -e
for f in src/sql/*.sql; do
  echo "Applying $f"
  psql "postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE" -f "$f"
done
