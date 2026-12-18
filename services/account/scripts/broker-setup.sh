#!/bin/sh
# Prepare Mosquitto (broker-conf in deploy/compose.yaml; one-off, runs from the account service image, no network): generates mosquitto.conf.
# How long offline messages are kept and how many messages/bytes each device may queue use the same generator as the account service, scripts/broker-conf.ts (BE-22),
# and read the same RELAY_* environment variables; invalid values make this fail so the broker does not start. The other lines match the broker in scripts/selfcheck.sh.
# Listeners: plain MQTT on 1883 is for the account service on the compose internal network only (no public port); 8083 WebSocket is reached only through the reverse proxy after TLS,
# so devices connect only via the reverse proxy at wss://domain/mqtt (BE-46).
# The dynamic security plugin is loaded once (plugin_load) and shared by both listeners (plugin_use). On 8083 pp_internal_only must run first:
# on one listener plugin order follows plugin_load order (not plugin_use order, verified on 2.1.2), so pp_internal_only must be loaded first
# (deploy/broker/pp_internal_only.c): the broker admin identity and the account service's own identity may not log in via 8083, only via internal 1883.
set -eu
cd /app
RELAY_CONF=$(node scripts/broker-conf.ts)
OUT=${BROKER_CONF_OUT:-/out/mosquitto.conf}
cat > "$OUT.tmp" <<CONF
allow_anonymous false
plugin_load pp_internal_only /usr/lib/pp_internal_only.so
plugin_opt_usernames ${BROKER_ADMIN_USER:-pp-admin},${BROKER_SERVICE_USER:-account-service}
plugin_load dynsec /usr/lib/mosquitto_dynamic_security.so
plugin_opt_config_file /mosquitto/data/dynsec.json
persistence true
persistence_location /mosquitto/data/
# If power is cut or the process is killed, session changes from at most this many seconds are lost (lost offline messages are filled in from the ledger snapshot)
autosave_interval 60
queue_qos0_messages true
$RELAY_CONF
listener 1883 0.0.0.0
protocol mqtt
listener_allow_anonymous false
plugin_use dynsec
listener 8083 0.0.0.0
protocol websockets
listener_allow_anonymous false
plugin_use pp_internal_only
plugin_use dynsec
log_dest stdout
log_type error
log_type warning
CONF
chmod 0644 "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
echo "broker config generated"
