#!/usr/bin/env bash
# One command for the whole local stack: Postgres, migrations, seed data, web app, vision worker, matcher worker.
# Ctrl-C stops everything. Usage: scripts/dev.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
export DATABASE_URL="${DATABASE_URL:-postgres://preship@localhost:54329/preship}"
export STORAGE_DIR="${STORAGE_DIR:-$ROOT/storage}"
export AUTH_SECRET="${AUTH_SECRET:-dev-only-secret-change-me}"
export OMP_THREAD_LIMIT=1

scripts/db.sh start
node db/src/migrate.ts 2>&1 | grep -v -i warning || true
node db/scripts/seed.ts 2>&1 | grep -v -i warning || true

pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT INT TERM
(cd worker && .venv/bin/python -m preship.worker) & pids+=($!)
(cd db && node src/match-worker.ts 2>&1 | grep -v -i warning) & pids+=($!)
(cd web && pnpm dev) & pids+=($!)
wait
