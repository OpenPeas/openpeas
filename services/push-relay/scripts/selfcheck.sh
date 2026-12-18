#!/bin/sh
# One-command self-check: start a temporary PostgreSQL, run migrations, run all tests (APNs uses a local HTTP/2 test double); the last line is the total.
# Needs: PG_BIN optional, PostgreSQL bin directory (default /opt/homebrew/opt/postgresql@16/bin)
#       PG_PORT optional, default 55461 (do not collide with the account service's self-check)
set -eu
export LC_ALL=en_US.UTF-8
cd "$(dirname "$0")/.."
RUN=${RUN:-.run}
mkdir -p "$RUN"
PG_BIN=${PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}
PG_PORT=${PG_PORT:-55461}
PGDATA="$RUN/pgdata"

cleanup() {
  "$PG_BIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT

# If the port is in use, fail right away; never kill someone else's process.
if nc -z 127.0.0.1 "$PG_PORT" 2>/dev/null; then echo "port $PG_PORT is already in use, pick another PG_PORT"; exit 1; fi

if [ ! -d "$PGDATA" ]; then
  "$PG_BIN/initdb" -D "$PGDATA" -U relay -A trust >/dev/null
fi
"$PG_BIN/pg_ctl" -D "$PGDATA" -o "-p $PG_PORT -c unix_socket_directories=''" -l "$RUN/pg.log" -w start >/dev/null
"$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U relay -d postgres -q -c "DROP DATABASE IF EXISTS relay_test" -c "CREATE DATABASE relay_test"

export DATABASE_URL="postgres://relay@127.0.0.1:$PG_PORT/relay_test"
node scripts/migrate.ts

# The interop test on the account service side (be-33-interop) needs the account service's dependencies
if [ ! -d ../account/node_modules ]; then echo "run npm install in services/account first"; exit 1; fi

STATUS=0
node --test --test-concurrency=1 --test-timeout=60000 --test-force-exit --test-reporter=tap test/*.test.ts > "$RUN/test.tap" 2>&1 || STATUS=$?
PASS=$(grep -cE '^ok [0-9]+ - ' "$RUN/test.tap" | tr -d ' ' || true)
FAIL=$(grep -cE '^not ok [0-9]+ - ' "$RUN/test.tap" | tr -d ' ' || true)
SKIP=$(grep -cE '^ok [0-9]+ - .*# SKIP' "$RUN/test.tap" | tr -d ' ' || true)
PASS=$((PASS - SKIP))
grep -E '^not ok [0-9]+ - ' "$RUN/test.tap" || true
echo "total: $PASS passed, $FAIL failed, $SKIP skipped."
exit $STATUS
