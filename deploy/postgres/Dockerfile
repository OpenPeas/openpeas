# PostgreSQL + pgBackRest (continuous backup, restore to any point within 13 days, oldest backup no more than 14 days old, encrypted backups). Self-hosted and official hosted deployments use the same image.
# All versions are pinned.
FROM postgres:16.15-trixie@sha256:f9a7b9ebf6f56201f949db745e47bc423c0f0f8294bafe991cc10bf74b029657
RUN apt-get update \
  && apt-get install -y --no-install-recommends pgbackrest=2.60.0-1.pgdg13+1 jq=1.7.1-6+deb13u4 ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /etc/pgbackrest /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest \
  && chown -R postgres:postgres /etc/pgbackrest /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest
COPY pp-common.sh pp-entrypoint.sh pp-backup-loop.sh pp-restore.sh pp-restore-check.sh pp-backup-info.sh pp-retention-check.sh pp-pgbackrest /usr/local/bin/
RUN chmod 0755 /usr/local/bin/pp-*.sh /usr/local/bin/pp-pgbackrest
ENTRYPOINT ["bash", "/usr/local/bin/pp-entrypoint.sh"]
CMD ["postgres"]
