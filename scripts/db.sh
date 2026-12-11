#!/usr/bin/env bash
# Start/stop the project-local Postgres (no system service). Usage: scripts/db.sh start|stop|psql
set -euo pipefail
export LC_ALL="en_US.UTF-8"
cd "$(dirname "$0")/.."
PGBIN="$(brew --prefix postgresql@16)/bin"
case "${1:-start}" in
  start) [ -f .pgdata/PG_VERSION ] || { "$PGBIN/initdb" -D .pgdata -U preship --auth=trust -E UTF8 >/dev/null; }
         "$PGBIN/pg_ctl" -D .pgdata -o "-p 54329 -k /tmp" -l .pgdata/server.log -w start || true
         "$PGBIN/createdb" -h localhost -p 54329 -U preship preship 2>/dev/null || true ;;
  stop)  "$PGBIN/pg_ctl" -D .pgdata stop ;;
  psql)  shift; "$PGBIN/psql" -h localhost -p 54329 -U preship -d preship "$@" ;;
esac
