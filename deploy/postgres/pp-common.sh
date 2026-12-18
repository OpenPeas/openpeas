#!/bin/bash
# pgBackRest configuration (shared by pp-entrypoint.sh and pp-restore.sh): writes /etc/pgbackrest/pgbackrest.conf from environment variables.
# Backup encryption: pgBackRest itself encrypts every file in the repository with AES-256 (repo1-cipher-type); the passphrase is read from a secrets file, not from the environment;
# when backups go to S3, server-side encryption is also enabled on the bucket.
# Retention (restore to any point within the last 13 days; the oldest backup is at most 14 days old, so data of a deleted account disappears from backups after 14 days at the latest):
#   keep backups for PP_BACKUP_RETENTION_DAYS days (default 13), take a full backup every PP_BACKUP_FULL_EVERY_HOURS hours (default 19), no differential backups,
#   run one round every PP_BACKUP_CHECK_SEC seconds (default 3600), and expire at the start of each round. How the worst case is derived is in pp-retention-check.sh:
#   R×24 + F + 2×⌈C/3600⌉ + 2 = 335 hours; startup is refused if it would exceed 335 hours. The earliest restorable time is at least R days ago (13 days).
# Environment variables:
#   PP_BACKUP_REPO_TYPE      posix (default, stored in the local volume /var/lib/pgbackrest) or s3
#   PP_BACKUP_S3_BUCKET, PP_BACKUP_S3_REGION, PP_BACKUP_S3_ENDPOINT (default s3.<region>.amazonaws.com),
#   PP_BACKUP_S3_PATH (default /pgbackrest), PP_BACKUP_S3_KEY_TYPE (shared: use the secrets files s3_key and s3_key_secret, for S3-compatible
#   storage such as MinIO; temp: official hosting, where the host periodically writes temporary credentials to /run/pp-s3 and pp-pgbackrest reads them on every call),
#   PP_BACKUP_S3_URI_STYLE (host or path; MinIO uses path)
#   PP_BACKUP_RETENTION_DAYS defaults to 13, PP_BACKUP_FULL_EVERY_HOURS to 19, PP_BACKUP_CHECK_SEC to 3600 (the worst case must not exceed 14 days, see above)
set -euo pipefail
PP_SECRETS=${PP_SECRETS_DIR:-/run/pp-secrets}
PP_STANZA=pp
PGDATA=${PGDATA:-/var/lib/postgresql/data}

pp_write_pgbackrest_conf() {
  local cipher
  [ -s "$PP_SECRETS/pgbackrest_cipher_pass" ] || { echo "missing backup encryption passphrase file $PP_SECRETS/pgbackrest_cipher_pass, refusing to start" >&2; exit 1; }
  cipher=$(cat "$PP_SECRETS/pgbackrest_cipher_pass")
  local type=${PP_BACKUP_REPO_TYPE:-posix}
  local days=${PP_BACKUP_RETENTION_DAYS:-13}
  # How long data can survive in backups in the worst case is computed by the same script (it exits 1 above 14 days, and startup is refused here)
  sh /usr/local/bin/pp-retention-check.sh >/dev/null || exit 1
  umask 077
  {
    echo "[global]"
    case "$type" in
      posix)
        echo "repo1-type=posix"
        echo "repo1-path=/var/lib/pgbackrest"
        ;;
      s3)
        : "${PP_BACKUP_S3_BUCKET:?PP_BACKUP_S3_BUCKET is not set}" "${PP_BACKUP_S3_REGION:?PP_BACKUP_S3_REGION is not set}"
        echo "repo1-type=s3"
        echo "repo1-path=${PP_BACKUP_S3_PATH:-/pgbackrest}"
        echo "repo1-s3-bucket=$PP_BACKUP_S3_BUCKET"
        echo "repo1-s3-region=$PP_BACKUP_S3_REGION"
        echo "repo1-s3-endpoint=${PP_BACKUP_S3_ENDPOINT:-s3.$PP_BACKUP_S3_REGION.amazonaws.com}"
        echo "repo1-s3-uri-style=${PP_BACKUP_S3_URI_STYLE:-host}"
        case "${PP_BACKUP_S3_KEY_TYPE:-shared}" in
          shared)
            echo "repo1-s3-key-type=shared"
            echo "repo1-s3-key=$(cat "$PP_SECRETS/s3_key")"
            echo "repo1-s3-key-secret=$(cat "$PP_SECRETS/s3_key_secret")"
            ;;
          temp) echo "repo1-s3-key-type=shared" ;;  # the keys are read from /run/pp-s3 into environment variables by pp-pgbackrest on every call
          *) echo "PP_BACKUP_S3_KEY_TYPE must be shared or temp" >&2; exit 1 ;;
        esac
        ;;
      *) echo "PP_BACKUP_REPO_TYPE must be posix or s3" >&2; exit 1 ;;
    esac
    echo "repo1-cipher-type=aes-256-cbc"
    echo "repo1-cipher-pass=$cipher"
    echo "repo1-retention-full-type=time"
    echo "repo1-retention-full=$days"
    echo "compress-type=zst"
    echo "start-fast=y"
    echo "archive-async=n"
    echo "log-level-console=info"
    echo "log-level-file=off"
    echo "[$PP_STANZA]"
    echo "pg1-path=$PGDATA"
    echo "pg1-user=${POSTGRES_USER:-postgres}"
  } > /etc/pgbackrest/pgbackrest.conf.tmp
  mv /etc/pgbackrest/pgbackrest.conf.tmp /etc/pgbackrest/pgbackrest.conf
  chown postgres:postgres /etc/pgbackrest/pgbackrest.conf
  chmod 0600 /etc/pgbackrest/pgbackrest.conf
}

# Restore target check (restore.sh calls it once before stopping the services, and pp-restore.sh calls it again):
# the target must be understood by date, carry a time zone, not be later than now, and not be earlier than the end of the earliest backup (older WAL is gone, so it cannot be restored).
pp_check_target() {
  local target=$1 t earliest
  [ "$target" = latest ] && return 0
  [[ "$target" =~ (Z|[+-][0-9]{2}(:?[0-9]{2})?)$ ]] || { echo "恢复时刻要带时区，例如 '2026-11-12 10:00:00+00'" >&2; return 1; }  # zh-ok: asserted by deploy tests
  t=$(date -d "$target" +%s 2>/dev/null) || { echo "cannot parse this time: $target" >&2; return 1; }
  [ "$t" -le "$(date +%s)" ] || { echo "恢复时刻在将来：$target" >&2; return 1; }  # zh-ok: asserted by deploy tests
  # pgBackRest must run as the postgres user (as root it fails on lock and log directory ownership, and its output is not JSON)
  local as=()
  [ "$(id -u)" = 0 ] && as=(gosu postgres)
  earliest=$("${as[@]}" pp-pgbackrest --stanza=$PP_STANZA --output=json info | jq -r '[.[0].backup[]?.timestamp.stop] | min // empty')
  [ -n "$earliest" ] || { echo "no backup exists yet, nothing to restore" >&2; return 1; }
  if [ "$t" -lt "$earliest" ]; then
    echo "恢复时刻早于最早那份备份（$(date -u -d "@$earliest" '+%Y-%m-%d %H:%M:%S+00')），恢复不到：$target" >&2  # zh-ok: asserted by deploy tests
    return 1
  fi
}
