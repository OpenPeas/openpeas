#!/bin/sh
# Scheduled backups (started in the background by pp-entrypoint.sh, as the postgres user): WAL is archived continuously by archive_command; this script only handles full backups and expiry.
# Each round (every PP_BACKUP_CHECK_SEC seconds, default 3600):
#   1. expire first (drop expired backups, so that a full backup due this round does not delay expiry by up to another hour)
#   2. if more than PP_BACKUP_FULL_EVERY_HOURS hours (default 19) have passed since the last full backup STARTED, or there is none, or a restore just happened, take a full backup
#   3. if a full backup was taken, expire once more
#   4. write the last successful full backup and expire times to the status file (the account service's metrics read it; deploy/monitoring/alerts.yml alerts on it)
# No differential backups. The worst-case time before data disappears from backups is derived in pp-retention-check.sh. A failure is only logged and retried after 5 minutes.
#
# Test hooks (services/account/test/be-62-backup-loop.test.ts runs a few rounds with a fake pgbackrest and a fake clock; do not set in production):
#   PP_PGBACKREST   pgbackrest command (default pp-pgbackrest)
#   PP_CLOCK_CMD    command that prints the current Unix time in seconds (default date +%s)
#   PP_SLEEP_CMD    command that sleeps N seconds (default sleep)
#   PP_LOOP_ROUNDS  exit after this many rounds (default: run forever)
#   PP_SKIP_READY=1 do not wait for the database to come up
set -u
# The status file must be readable by the account service (a different user)
umask 022
STANZA=pp
FULL_HOURS=${PP_BACKUP_FULL_EVERY_HOURS:-19}
CHECK_SEC=${PP_BACKUP_CHECK_SEC:-3600}
PGBR=${PP_PGBACKREST:-pp-pgbackrest}
STATUS=${PP_BACKUP_STATUS_FILE:-/run/pp-backup-status/status.json}
log() { echo "pp-backup: $*"; }
now() { ${PP_CLOCK_CMD:-date +%s}; }
nap() { ${PP_SLEEP_CMD:-sleep} "$1"; }

if [ "${PP_SKIP_READY:-0}" != 1 ]; then
  U=${POSTGRES_USER:-postgres}
  # On first start the official image runs a temporary instance that listens only on the local socket (listen_addresses is empty) to initialise; wait until the real instance is up and not in recovery
  until pg_isready -q -h /var/run/postgresql -U "$U" -d postgres &&
    [ -n "$(psql -h /var/run/postgresql -U "$U" -d postgres -Atc 'show listen_addresses' 2>/dev/null)" ] &&
    [ "$(psql -h /var/run/postgresql -U "$U" -d postgres -Atc 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; do
    sleep 3
  done
fi
$PGBR --stanza=$STANZA stanza-create >/dev/null 2>&1 || $PGBR --stanza=$STANZA stanza-upgrade >/dev/null 2>&1 || log "stanza-create failed"

last_full_start() { # start time of the most recent full backup (Unix seconds), 0 if none
  $PGBR --stanza=$STANZA --output=json info 2>/dev/null |
    jq -r '[.[0].backup[]? | select(.type == "full") | .timestamp.start] | max // 0'
}

FULL_OK=$(last_full_start)
EXPIRE_OK=0
write_status() {
  [ -d "$(dirname "$STATUS")" ] || return 0
  printf '{"last_full_ok":%s,"last_expire_ok":%s}\n' "${FULL_OK:-0}" "${EXPIRE_OK:-0}" > "$STATUS.tmp" && mv "$STATUS.tmp" "$STATUS"
}
do_expire() {
  if $PGBR --stanza=$STANZA expire >/dev/null 2>&1; then EXPIRE_OK=$(now); else log "expire failed, will retry shortly"; ok=0; fi
}

round=0
while [ -z "${PP_LOOP_ROUNDS:-}" ] || [ "$round" -lt "$PP_LOOP_ROUNDS" ]; do
  round=$((round + 1))
  ok=1
  do_expire
  full=$(last_full_start)
  t=$(now)
  if [ -f "${PGDATA:-/nonexistent}/pp-restored" ] || [ "${full:-0}" -eq 0 ] || [ $((t - full)) -ge $((FULL_HOURS * 3600)) ]; then
    log "full backup started"
    if $PGBR --stanza=$STANZA --type=full backup; then
      log "full backup finished"
      rm -f "${PGDATA:-/nonexistent}/pp-restored"
      FULL_OK=$(last_full_start)
      [ $(($(now) - t)) -le 3600 ] || log "warning: this full backup took more than 1 hour; the worst-case retention bound (pp-retention-check.sh) assumes 1 hour, so backups will be kept longer"
    else
      log "full backup failed, will retry shortly"
      ok=0
    fi
    do_expire
  fi
  write_status
  if [ $ok = 1 ]; then nap "$CHECK_SEC"; else nap 300; fi
done
