#!/bin/bash
# PostgreSQL container entrypoint: writes the pgBackRest config, turns on WAL archiving (continuous backup), starts the scheduled backup in the background, then hands over to the official image's entrypoint.
# archive_timeout: even if a WAL file is not full, it is archived at least this often (in seconds), so at most this many seconds of data can be lost in a disaster (PP_ARCHIVE_TIMEOUT, default 300).
set -euo pipefail
source /usr/local/bin/pp-common.sh
pp_write_pgbackrest_conf
timeout=${PP_ARCHIVE_TIMEOUT:-300}
[[ "$timeout" =~ ^[0-9]+$ ]] && [ "$timeout" -ge 30 ] && [ "$timeout" -le 3600 ] || { echo "PP_ARCHIVE_TIMEOUT must be an integer between 30 and 3600 (seconds)" >&2; exit 1; }
if [ "${1:-}" = postgres ]; then
  # Backup status file (read by the account service's metrics): the volume is created by root, hand it to postgres for writing
  mkdir -p /run/pp-backup-status && chown postgres:postgres /run/pp-backup-status && chmod 0755 /run/pp-backup-status
  # Double fork: the scheduled backup detaches from this process and is parented to PID 1 (tini, init: true in compose), not a child of postgres
  ( gosu postgres sh /usr/local/bin/pp-backup-loop.sh & )
  exec docker-entrypoint.sh "$@" \
    -c wal_level=replica \
    -c archive_mode=on \
    -c "archive_command=pp-pgbackrest --stanza=$PP_STANZA archive-push %p" \
    -c "archive_timeout=$timeout" \
    -c max_wal_senders=3
fi
exec docker-entrypoint.sh "$@"
