#!/bin/bash
# Check that the target time is restorable before restoring (called by deploy/backup/restore.sh before the services are stopped; runs inside the container where PostgreSQL is still running).
# Usage: pp-restore-check.sh '2026-11-12 10:00:00+00'
set -euo pipefail
source /usr/local/bin/pp-common.sh
exec gosu postgres bash -c 'source /usr/local/bin/pp-common.sh; pp_check_target "$1"' _ "${1:?a restore target time is required}"
