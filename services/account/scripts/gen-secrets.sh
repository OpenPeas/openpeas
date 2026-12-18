#!/bin/sh
# Generates this machine's secrets on first start (secrets-init in deploy/compose.yaml; runs once as root from the account service image, no network). Existing ones are left alone.
# Each service gets only the ones it needs, each in its own volume mounted only to that service:
# account service  /out/account : data_key, broker_admin_password, broker_service_password, postgres_app_password (application identity), relay_key (connection to the push relay)
# migrate          /out/migrate : postgres_password (superuser), postgres_app_password (used to set the application identity's password)
#   PostgreSQL /out/postgres：postgres_password、pgbackrest_cipher_pass
#   Mosquitto /out/broker  ：broker_admin_password
# Values are randomly generated, not in the repository, and never printed. Official hosting does not generate them here: they are written from Secrets Manager into the same volumes at every deploy.
# Note: if data_key or pgbackrest_cipher_pass is lost, emails in the database and the backups cannot be decrypted. Self-hosters should keep a separate copy.
set -eu
umask 077
ACCOUNT_UID=1000   # node user in the account service image
POSTGRES_UID=999   # postgres user in the postgres image
BROKER_UID=100     # mosquitto user in the broker image (Alpine's mosquitto package)

rand_hex() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('hex'))"; }
rand_b64() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('base64'))"; }

# put FILE_NAME HOW_TO_GENERATE VOLUME...: generate if missing in the first volume, then copy to the other volumes (same value)
put() {
  name=$1; gen=$2; shift 2
  first=$1
  if [ ! -s "$first/$name" ]; then
    $gen > "$first/$name.tmp"
    mv "$first/$name.tmp" "$first/$name"
    echo "generated $name"
  fi
  for d in "$@"; do
    [ "$d" = "$first" ] && continue
    [ -s "$d/$name" ] || cp "$first/$name" "$d/$name"
  done
}

mkdir -p /out/account /out/migrate /out/postgres /out/broker
put data_key 'rand_b64 32' /out/account
put broker_admin_password 'rand_hex 24' /out/account /out/broker
put broker_service_password 'rand_hex 24' /out/account
put postgres_password 'rand_hex 24' /out/migrate /out/postgres
put postgres_app_password 'rand_hex 24' /out/account /out/migrate
put pgbackrest_cipher_pass 'rand_b64 48' /out/postgres
# Server identity for connecting to the push relay (Ed25519 private key PEM): replacing it changes the server identity, so an existing one is never overwritten
if [ ! -s /out/account/relay_key ]; then
  node /app/scripts/make-relay-key.ts /out/account/relay_key.tmp >/dev/null
  mv /out/account/relay_key.tmp /out/account/relay_key
  echo "generated relay_key"
fi

chown -R "$ACCOUNT_UID:$ACCOUNT_UID" /out/account /out/migrate
chown -R "$POSTGRES_UID:$POSTGRES_UID" /out/postgres
chown -R "$BROKER_UID:$BROKER_UID" /out/broker
chmod 0500 /out/account /out/migrate /out/postgres /out/broker
chmod 0400 /out/account/* /out/migrate/* /out/postgres/* /out/broker/*
