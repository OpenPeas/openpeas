#!/bin/sh
# Restore the database to a point in time within the last 14 days. Run it from the deploy/ directory while the whole stack is up:
#   sh backup/restore.sh '2026-11-12 10:00:00+00'      (always include a time zone; write +00 for UTC)
#   sh backup/restore.sh latest                         (restore to the newest position in the backups, e.g. after replacing a disk)
# Check the restorable range first: docker compose exec postgres pp-backup-info.sh
# Steps: stop the account service and reverse proxy (no more writes) -> stop PostgreSQL -> run a one-off container from the same image to do the pgBackRest restore ->
# start PostgreSQL (replays WAL up to the target time and promotes to a new timeline) -> start the account service and reverse proxy. Data written after the target time is lost.
# To change the compose arguments (e.g. for a test project) set DC, for example DC='docker compose -p pp-deploytest -f compose.yaml -f test/compose.test.yaml'.
set -eu
TARGET=${1:?usage: sh backup/restore.sh '2026-11-12 10:00:00+00' or latest}
cd "$(dirname "$0")/.."
DC=${DC:-docker compose}

echo "== Checking the target time can be restored (nothing is touched if it cannot)"
$DC exec -T postgres pp-restore-check.sh "$TARGET"
echo "== 停账号服务和反向代理"  # zh-ok: asserted by deploy tests
$DC stop caddy account
echo "== Stopping PostgreSQL"
$DC stop postgres
echo "== Restoring"
$DC run --rm --no-deps -T --entrypoint bash postgres /usr/local/bin/pp-restore.sh "$TARGET"
# During WAL replay PostgreSQL calls restore_command itself to fetch from the repository. pgBackRest writes its own bare command, which cannot get credentials under official hosting (temporary S3 credentials),
# so the database would never start and would restart in a loop (hit during the first real restore on staging; backups on a local disk are unaffected, so local tests cannot catch it).
# Replace it with the credential-aware pp-pgbackrest. Doing it here avoids waiting for a new PostgreSQL image; if it is already correct nothing changes.
$DC run --rm --no-deps -T --entrypoint sh postgres -c 'f="$PGDATA/postgresql.auto.conf"; sed -i "s/^\(restore_command = .\)pgbackrest /\1pp-pgbackrest /" "$f" && grep -q "^restore_command = .pp-pgbackrest " "$f"' ||
  { echo "could not find the restore_command to change; do not start the database yet, check postgresql.auto.conf" >&2; exit 1; }
echo "== Starting PostgreSQL (replaying WAL up to the target time)"
$DC up -d --no-deps postgres
i=0
until $DC exec -T postgres pg_isready -q -h 127.0.0.1 -U pp -d pp 2>/dev/null &&
  [ "$($DC exec -T postgres psql -h /var/run/postgresql -U pp -d pp -Atc 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; do
  i=$((i + 1)); [ $i -gt 120 ] && { echo "PostgreSQL did not finish recovering within two minutes, see: $DC logs postgres"; exit 1; }
  sleep 1
done
echo "== Starting the account service and reverse proxy"
$DC up -d --no-deps account caddy
echo "Restore complete: ${TARGET}. The next scheduled backup will start with a full backup."
