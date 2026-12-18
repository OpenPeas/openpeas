#!/bin/bash
# Restore to a point in time. PostgreSQL must be stopped first; called by deploy/backup/restore.sh (via a one-off docker compose run container).
# Usage: pp-restore.sh '2026-11-12 10:00:00+00'   (with time zone; use pp-backup-info.sh to see the restorable range)
#        pp-restore.sh latest                      (restore to the newest position in the backups)
# After restoring to the target time it automatically promotes to a new writable timeline; on the next start the scheduled backup takes a full backup first (marker file pp-restored).
set -euo pipefail
source /usr/local/bin/pp-common.sh
target=${1:?a restore target time is required, e.g. '2026-11-12 10:00:00+00', or latest}
pp_write_pgbackrest_conf
pp_check_target "$target" || exit 1
mkdir -p "$PGDATA" && chown postgres:postgres "$PGDATA" && chmod 0700 "$PGDATA"
if [ -f "$PGDATA/postmaster.pid" ]; then
  echo "postmaster.pid exists in the data directory: PostgreSQL seems to be still running; stop it before restoring" >&2
  exit 1
fi
# WAL replay must also fetch through pp-pgbackrest (the official hosted S3 credentials are read in by it on every call); otherwise pgBackRest writes a bare command and the database cannot start
args=(--stanza=$PP_STANZA --delta "--recovery-option=restore_command=pp-pgbackrest --stanza=$PP_STANZA archive-get %f \"%p\"")
if [ "$target" != latest ]; then
  args+=(--type=time "--target=$target" --target-action=promote)
fi
echo "Restoring to: $target"
gosu postgres pp-pgbackrest "${args[@]}" restore
gosu postgres touch "$PGDATA/pp-restored"
echo "Restore complete. After PostgreSQL starts it will replay WAL up to the target time and promote."
