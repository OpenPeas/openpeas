#!/bin/sh
# One-command self-check: starts local PostgreSQL and Mosquitto with the dynamic security plugin, runs migrations, runs all acceptance tests, and writes the result.
# Needs:
# MQ_DIR   optional, directory of the unpacked Mosquitto package; if unset, the Homebrew mosquitto (/opt/homebrew) is used
# PG_BIN   optional, PostgreSQL bin directory (default /opt/homebrew/opt/postgresql@16/bin)
set -eu
# On macOS PostgreSQL fails to start when the locale is broken (postmaster became multithreaded), so pin a usable locale.
export LC_ALL=en_US.UTF-8
cd "$(dirname "$0")/.."
RUN=${RUN:-.run}
mkdir -p "$RUN"
PG_BIN=${PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}
PG_PORT=${PG_PORT:-55432}
BROKER_PORT=${BROKER_PORT:-18791}
ADMIN=ctrl-admin
ADMIN_PW=ctrl-admin-pw-test
PGDATA="$RUN/pgdata"
BROKER_PID=""

cleanup() {
  [ -n "$BROKER_PID" ] && kill "$BROKER_PID" 2>/dev/null || true
  "$PG_BIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT

# If the port or directory is taken, fail at once; never kill other people's processes.
if nc -z 127.0.0.1 "$PG_PORT" 2>/dev/null; then echo "Port $PG_PORT is already in use, pick another PG_PORT"; exit 1; fi
if nc -z 127.0.0.1 "$BROKER_PORT" 2>/dev/null; then echo "Port $BROKER_PORT is already in use, pick another BROKER_PORT"; exit 1; fi

# ---------- PostgreSQL ----------
if [ ! -d "$PGDATA" ]; then
  "$PG_BIN/initdb" -D "$PGDATA" -U pp -A trust >/dev/null
fi
"$PG_BIN/pg_ctl" -D "$PGDATA" -o "-p $PG_PORT -c unix_socket_directories=''" -l "$RUN/pg.log" -w start >/dev/null
"$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U pp -d postgres -q -c "DROP DATABASE IF EXISTS pp_test" -c "CREATE DATABASE pp_test"

export DATABASE_URL="postgres://pp@127.0.0.1:$PG_PORT/pp_test"
node scripts/migrate.ts

# ---------- Mosquitto (dynamic security plugin) ----------
if [ -n "${MQ_DIR:-}" ]; then
  # Unpacked official package (MQ_DIR has a mosquitto/<version>/ directory)
  VER=$(ls "$MQ_DIR/mosquitto" | head -1)
  ROOT="$MQ_DIR/mosquitto/$VER"
  LIBS="$ROOT/lib:$(ls -d "$MQ_DIR"/openssl@4/*/lib | head -1):$(ls -d "$MQ_DIR"/libwebsockets/*/lib | head -1):$(ls -d "$MQ_DIR"/cjson/*/lib | head -1):/opt/homebrew/lib"
  MOSQ="$ROOT/sbin/mosquitto"; CTRL="$ROOT/bin/mosquitto_ctrl"; PLUGIN="$ROOT/lib/mosquitto_dynamic_security.so"
else
  # Homebrew install (brew install mosquitto): used when MQ_DIR is not set
  # Linux (mosquitto installed with apt in CI): point to it with MOSQUITTO_BIN, MOSQUITTO_CTRL, MOSQUITTO_DYNSEC
  MOSQ=${MOSQUITTO_BIN:-/opt/homebrew/sbin/mosquitto}; CTRL=${MOSQUITTO_CTRL:-/opt/homebrew/bin/mosquitto_ctrl}; PLUGIN=${MOSQUITTO_DYNSEC:-/opt/homebrew/lib/mosquitto_dynamic_security.so}
  LIBS=/opt/homebrew/lib
fi
export DYLD_FALLBACK_LIBRARY_PATH="$LIBS"

rm -rf "$RUN/broker"; mkdir -p "$RUN/broker/data"
"$CTRL" dynsec init "$RUN/broker/dynsec.json" "$ADMIN" "$ADMIN_PW" >/dev/null
# How long offline messages are kept and how many messages/bytes each device may queue (BE-22): generated from the RELAY_* environment variables, 7 days if unset.
# Assign first, then write into the config: if generation fails, set -e stops the script, so the broker never starts with a wrong config.
RELAY_CONF=$(node scripts/broker-conf.ts)
cat > "$RUN/broker/mosquitto.conf" <<CONF
allow_anonymous false
plugin $PLUGIN
plugin_opt_config_file $PWD/$RUN/broker/dynsec.json
persistence true
persistence_location $PWD/$RUN/broker/data/
queue_qos0_messages true
$RELAY_CONF
listener $BROKER_PORT 127.0.0.1
protocol mqtt
log_dest file $PWD/$RUN/broker/broker.log
log_type error
log_type warning
CONF
"$MOSQ" -c "$PWD/$RUN/broker/mosquitto.conf" &
BROKER_PID=$!
i=0
until nc -z 127.0.0.1 "$BROKER_PORT" 2>/dev/null; do
  i=$((i + 1)); [ $i -gt 50 ] && { echo "broker did not start, see $RUN/broker/broker.log"; exit 1; }
  sleep 0.2
done

# ---------- Test environment variables ----------
# Explicitly set test mode: unset or any other value counts as production, and carrying the test stand-ins below it refuses to start (BE-41).
export APP_ENV=test
# Temporary directories created by tests (chunks, backup state, etc.) all go under $RUN/tmp and are cleaned with $RUN, instead of piling up in the system temp directory
export TMPDIR="$PWD/$RUN/tmp"
rm -rf "$TMPDIR"; mkdir -p "$TMPDIR"
export BROKER_URL="mqtt://127.0.0.1:$BROKER_PORT"
# BE-22 tests check that the broker really uses the retention period and limits, and start another mosquitto with a shortened period
export BROKER_CONF="$PWD/$RUN/broker/mosquitto.conf"
export MOSQUITTO_BIN="$MOSQ"
export BROKER_ADMIN_USER="$ADMIN"
export BROKER_ADMIN_PASSWORD="$ADMIN_PW"
export BROKER_SERVICE_PASSWORD="service-pw-test"
export EMAIL_OUTBOX="$PWD/$RUN/email-outbox.jsonl"
rm -f "$EMAIL_OUTBOX"
node scripts/make-idp-keys.ts "$RUN/idp.json" >/dev/null
export IDP_TEST_JWKS="$PWD/$RUN/idp.json"
export DATA_KEY="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))')"

# ---------- Run tests ----------
STATUS=0
# Page tests for the admin console web pages (apps/admin/test): need local Google Chrome and playwright-core installed in apps/admin.
# ADMIN_PAGES=1 always runs (fails if something is missing), =0 skips, unset runs if Chrome and dependencies are present. Screenshots go to a temp directory (ADMIN_SHOTS_DIR can change it), keeping the repository clean.
ADMIN_TESTS=""
CHROME_APP="/Applications/Google Chrome.app"
if [ "${ADMIN_PAGES:-auto}" = "1" ] || { [ "${ADMIN_PAGES:-auto}" = "auto" ] && [ -d "$CHROME_APP" ] && [ -d ../../apps/admin/node_modules/playwright-core ]; }; then
  ADMIN_TESTS="../../apps/admin/test/*.test.ts"
fi
node --test --test-concurrency=1 --test-timeout=60000 --test-force-exit --test-reporter=tap ${ONLY_TESTS:-test/*.test.ts $ADMIN_TESTS} > "$RUN/test.tap" 2>&1 || STATUS=$?
mkdir -p results
node scripts/report.ts "$RUN/test.tap" results/p2-latest.md
tail -3 results/p2-latest.md
exit $STATUS
