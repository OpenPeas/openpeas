#!/bin/sh
# Container entry point (services/account/Dockerfile): some secrets may live in files rather than in environment variable config.
# Self-hosted: generated randomly on first start of deploy/compose.yaml (services/account/scripts/gen-secrets.sh), in a volume mounted only to the account service;
# Official hosting: fetched from Secrets Manager at every deploy and written to the same place.
# Rule: if the environment variable is set use it; if not and the file exists read the file; if neither, the account service reports what is missing as before.
# Never prints any value.
set -eu
DIR=${PP_SECRETS_DIR:-/run/pp-secrets}

# load VARIABLE_NAME FILE_NAME
load() {
  eval "cur=\${$1:-}"
  if [ -z "$cur" ] && [ -f "$DIR/$2" ]; then
    val=$(cat "$DIR/$2")
    export "$1=$val"
  fi
}
load DATA_KEY data_key
load BROKER_ADMIN_PASSWORD broker_admin_password
load BROKER_SERVICE_PASSWORD broker_service_password
load SMTP_PASSWORD smtp_password
# The three web chat keys (S6a, api-account.md 2.6): the feature is on only if all three files exist; generate with deploy/aws/web-chat-keys.sh or openssl rand -base64 32
load WEB_CHAT_VAULT_KEY web_chat_vault_key
load WEB_BOX_KEY web_box_key
load WEB_SIGN_KEY web_sign_key
load WEB_EDGE_KEY web_edge_key

# Database connection string: when DATABASE_URL is unset and PP_DB_HOST is set with a password file, assemble it from those (the password is hex, no escaping needed).
# The account service uses the application identity (PP_DB_USER=pp_app, password file postgres_app_password); migrations use the superuser (pp, postgres_password).
PWFILE="$DIR/${PP_DB_PASSWORD_FILE:-postgres_password}"
if [ -z "${DATABASE_URL:-}" ] && [ -n "${PP_DB_HOST:-}" ] && [ -f "$PWFILE" ]; then
  pw=$(cat "$PWFILE")
  export DATABASE_URL="postgres://${PP_DB_USER:-pp}:${pw}@${PP_DB_HOST}:${PP_DB_PORT:-5432}/${PP_DB_NAME:-pp}"
fi
unset cur val pw PWFILE 2>/dev/null || true
exec "$@"
