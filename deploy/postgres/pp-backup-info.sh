#!/bin/bash
# Show backup status: the full backups available, where WAL archiving has reached, the earliest and latest restorable points in time, and whether backups are encrypted.
# Usage: docker compose exec postgres pp-backup-info.sh
set -euo pipefail
exec gosu postgres pp-pgbackrest --stanza=pp info "$@"
