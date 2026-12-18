#!/bin/sh
# Whole local dev stack: PostgreSQL + Mosquitto with the dynamic security plugin (TCP and WebSocket ports) + the account service.
# Uses the same test passwords as selfcheck.sh (in the script, local use only), but separate ports and directories, so it never touches processes started by other windows.
# Runs until Ctrl+C or kill, and stops everything it started on exit.
# The phone dev build connects to http://127.0.0.1:$PORT; the relay address is given to the phone by GET /v1/server-config (RELAY_PUBLIC_URL).
# Usage: MQ_DIR=<unpacked Mosquitto package> sh scripts/dev-stack.sh
set -eu
export LC_ALL=en_US.UTF-8
cd "$(dirname "$0")/.."
RUN=${RUN:-.run-dev}
mkdir -p "$RUN"
PG_BIN=${PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}
PG_PORT=${PG_PORT:-55632}
BROKER_PORT=${BROKER_PORT:-18991}
WS_PORT=${WS_PORT:-18992}
PORT=${PORT:-8090}
# Internal metrics port of the account service (/metrics, /healthz). If unset the service uses 9464, so two windows each starting one would collide; it therefore follows PORT
METRICS_PORT=${METRICS_PORT:-$((PORT + 1))}
export METRICS_PORT
ADMIN=ctrl-admin
ADMIN_PW=ctrl-admin-pw-test
PGDATA="$RUN/pgdata"
BROKER_PID=""
SERVER_PID=""

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ -n "$BROKER_PID" ] && kill "$BROKER_PID" 2>/dev/null || true
  "$PG_BIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

# wait_port PORT PID LOG: wait for the port to come up; if the process exits first, print the last 40 lines of the log at once and exit non-zero (no waiting until timeout).
wait_port() {
  i=0
  until nc -z 127.0.0.1 "$1" 2>/dev/null; do
    if ! kill -0 "$2" 2>/dev/null; then
      echo "Process $2 exited and port $1 did not come up. Last 40 lines of $3:"; tail -n 40 "$3" 2>/dev/null || true; exit 1
    fi
    i=$((i + 1)); [ $i -gt 100 ] && { echo "Port $1 did not come up, see $3"; exit 1; }
    sleep 0.2
  done
}

for p in "$PG_PORT" "$BROKER_PORT" "$WS_PORT" "$PORT" "$METRICS_PORT"; do
  if nc -z 127.0.0.1 "$p" 2>/dev/null; then echo "Port $p is already in use, pick another (this script does not kill other processes)"; exit 1; fi
done

# ---------- PostgreSQL ----------
[ -d "$PGDATA" ] || "$PG_BIN/initdb" -D "$PGDATA" -U pp -A trust >/dev/null
"$PG_BIN/pg_ctl" -D "$PGDATA" -o "-p $PG_PORT -c unix_socket_directories=''" -l "$RUN/pg.log" -w start >/dev/null
"$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U pp -d postgres -qtc "SELECT 1 FROM pg_database WHERE datname='pp_dev'" | grep -q 1 || "$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U pp -d postgres -q -c "CREATE DATABASE pp_dev"
export DATABASE_URL="postgres://pp@127.0.0.1:$PG_PORT/pp_dev"
node scripts/migrate.ts

# ---------- Mosquitto ----------
if [ -n "${MQ_DIR:-}" ]; then
  VER=$(ls "$MQ_DIR/mosquitto" | head -1)
  ROOT="$MQ_DIR/mosquitto/$VER"
  LIBS="$ROOT/lib:$(ls -d "$MQ_DIR"/openssl@4/*/lib | head -1):$(ls -d "$MQ_DIR"/libwebsockets/*/lib | head -1):$(ls -d "$MQ_DIR"/cjson/*/lib | head -1):/opt/homebrew/lib"
  MOSQ="$ROOT/sbin/mosquitto"; CTRL="$ROOT/bin/mosquitto_ctrl"; PLUGIN="$ROOT/lib/mosquitto_dynamic_security.so"
else
  MOSQ=/opt/homebrew/sbin/mosquitto; CTRL=/opt/homebrew/bin/mosquitto_ctrl; PLUGIN=/opt/homebrew/lib/mosquitto_dynamic_security.so
  LIBS=/opt/homebrew/lib
fi
export DYLD_FALLBACK_LIBRARY_PATH="$LIBS"
mkdir -p "$RUN/broker/data"
[ -f "$RUN/broker/dynsec.json" ] || "$CTRL" dynsec init "$RUN/broker/dynsec.json" "$ADMIN" "$ADMIN_PW" >/dev/null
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
listener $WS_PORT 127.0.0.1
protocol websockets
log_dest file $PWD/$RUN/broker/broker.log
log_type error
log_type warning
CONF
"$MOSQ" -c "$PWD/$RUN/broker/mosquitto.conf" &
BROKER_PID=$!
wait_port "$BROKER_PORT" "$BROKER_PID" "$RUN/broker/broker.log"

# ---------- Account service ----------
# Explicitly set dev mode: unset or any other value counts as production, and carrying the test stand-ins below it refuses to start (BE-41).
export APP_ENV=development
export BROKER_URL="mqtt://127.0.0.1:$BROKER_PORT"
export BROKER_ADMIN_USER="$ADMIN"
export BROKER_ADMIN_PASSWORD="$ADMIN_PW"
export BROKER_SERVICE_PASSWORD="service-pw-test"
export EMAIL_OUTBOX="$PWD/$RUN/email-outbox.jsonl"
# Report mail: a self-hosted server does not send it when unconfigured; tests need to see this mail
export REPORT_MAIL_TO="${REPORT_MAIL_TO:-hello@openpeas.com}"
[ -f "$RUN/idp.json" ] || node scripts/make-idp-keys.ts "$RUN/idp.json" >/dev/null
export IDP_TEST_JWKS="$PWD/$RUN/idp.json"
# Data encryption key: kept fixed for local development (earlier data can still be decrypted after a restart), stored only in $RUN, which is not committed
[ -f "$RUN/data-key" ] || node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))' > "$RUN/data-key"
export DATA_KEY="$(cat "$RUN/data-key")"
# For bad-network tests it is given from outside (pointing at the forwarding port in tests/e2e/lib/badnet.ts); otherwise connect directly to the local relay
export RELAY_PUBLIC_URL="${RELAY_PUBLIC_URL:-ws://127.0.0.1:$WS_PORT}"
export SERVER_NAME="Local dev server"
export BLOB_DIR="$PWD/$RUN/blobs"
# Local development: phones, the fake computer and scripts all connect from 127.0.0.1, and X-Forwarded-For separates the rate-limit counts (BE-42).
# 127.0.0.1 is trusted only in this local script; the production default is empty (trust no proxy).
export TRUSTED_PROXIES="127.0.0.1"
# Push to file (BE-68): do not connect to APNs; each request to send (headers, body, token) is written as one line to this file.
# Only one of the two may be on: if APNS_KEY_FILE is set (a real APNs connection, which also needs APNS_KEY_ID and APNS_TEAM_ID) this stays off. APNS_TOPIC defaults to the current iOS project bundle id.
if [ -z "${APNS_KEY_FILE:-}" ]; then
  export APNS_OUTBOX="${APNS_OUTBOX:-$PWD/$RUN/apns-outbox.jsonl}"
fi
export APNS_TOPIC="${APNS_TOPIC:-com.contrarian.couchship}"
# Voice input: uses fake recognition by default (returns fixed text; start the recording with FAKE:EMPTY / FAKE:FAIL / FAKE:SLOW to simulate cases).
# To call Soniox for real: VOICE_PROVIDER=soniox SONIOX_ENV_FILE=~/.config/couchship/soniox.env sh scripts/dev-stack.sh
# Keep the key only in a file outside the repository (one line SONIOX_API_KEY=... in the file), never in git or in the app.
export VOICE_PROVIDER="${VOICE_PROVIDER:-fake}"
if [ "$VOICE_PROVIDER" = soniox ] && [ -z "${SONIOX_API_KEY:-}" ] && [ -n "${SONIOX_ENV_FILE:-}" ]; then
  set -a; . "$SONIOX_ENV_FILE"; set +a
fi
PORT=$PORT node src/server.ts > "$RUN/server.log" 2>&1 &
SERVER_PID=$!
wait_port "$PORT" "$SERVER_PID" "$RUN/server.log"
echo "Ready: account service http://127.0.0.1:${PORT} (metrics http://127.0.0.1:${METRICS_PORT}/metrics), relay ${BROKER_URL} / ${RELAY_PUBLIC_URL}, verification codes in ${EMAIL_OUTBOX}"
if [ -n "${APNS_OUTBOX:-}" ]; then echo "Push is not sent to APNs, written to ${APNS_OUTBOX} (one JSON line each)"; fi
wait "$SERVER_PID"
