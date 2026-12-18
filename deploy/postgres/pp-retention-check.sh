#!/bin/sh
# Worst-case time before data disappears from backups (the oldest backup is at most 14 days old, so data of a deleted account vanishes from backups within 14 days; any point in the last 13 days can be restored).
# pp-common.sh calls it at startup (startup is refused if the bound is exceeded).
#
# Rules (pgBackRest 2.60, time-based retention, repo1-retention-full-type=time):
#   1. A full backup is deleted only once the NEXT newer full backup is also older than the retention period (R days); the newest one is always kept. WAL is kept from the oldest retained full backup on.
#      (Verified against real pgBackRest using faketime.)
#   2. Our schedule (pp-backup-loop.sh; services/account/test/be-62-backup-loop.test.ts tests it over several rounds with a fake clock):
#      each round expires first; if more than F hours have passed since the last full backup started, take a full backup and expire again; then sleep C seconds.
#   3. A full backup is assumed to finish within 1 hour (a longer one logs a warning); other per-round overhead is a few seconds, covered by the 1 hour margin below.
# Worst case: some data is deleted at time D; its last appearance is in the full backup B started before D. Let Ch = ⌈C/3600⌉ hours.
#   A round lasts at most C + 1 hour (sleep C, plus at most one full backup). The next full backup B' starts at the latest at D + F + Ch + 1 (after it falls due, it may wait up to one more round)
#   and ends within 1 hour; R days later B' is past retention; two consecutive expires are at most Ch hours apart (once before and once after the full backup, then a sleep and another), and B is deleted.
#   Worst-case hours = R×24 + F + (Ch + 1) + 1 + Ch = R×24 + F + 2×Ch + 2
#   The bound is 335 (336 = 14 days, minus 1 hour for the few seconds of per-round overhead and clock skew).
# Defaults R=13, F=19, C=3600: 13×24 + 19 + 2 + 2 = 335 hours. The earliest restorable time is at least R days ago (13 days).
# Precondition: full backups keep succeeding. If they keep failing, the oldest backup never expires (alerts BackupFullStale and BackupExpireStale in deploy/monitoring/alerts.yml).
# Usage: pp-retention-check.sh      prints the worst-case hours; exits 1 if it exceeds 335 hours
set -eu
R=${PP_BACKUP_RETENTION_DAYS:-13}
F=${PP_BACKUP_FULL_EVERY_HOURS:-19}
C=${PP_BACKUP_CHECK_SEC:-3600}
# POSIX sh style (runs directly in the test image, which has no bash)
for v in "PP_BACKUP_RETENTION_DAYS=$R" "PP_BACKUP_FULL_EVERY_HOURS=$F" "PP_BACKUP_CHECK_SEC=$C"; do
  case "${v#*=}" in ''|*[!0-9]*) echo "${v%%=*} must be a positive integer" >&2; exit 1 ;; esac
  [ "${v#*=}" -ge 1 ] || { echo "${v%%=*} must be a positive integer" >&2; exit 1; }
done
CH=$(( (C + 3599) / 3600 ))
WORST=$(( R * 24 + F + 2 * CH + 2 ))
if [ "$WORST" -gt 335 ]; then
  echo "备份保留的最坏情况是 $WORST 小时（${R}×24 + ${F} + 2×${CH} + 2），超过 335 小时（14 天减 1 小时余量）：注销账号的数据会在备份里留过 14 天，拒绝启动" >&2  # zh-ok: asserted by deploy tests
  exit 1
fi
echo "$WORST"
