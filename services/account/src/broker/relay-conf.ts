// How long the relay (Mosquitto) keeps offline messages, and the limits (BE-22): generates those lines of mosquitto.conf.
// Used by scripts/broker-conf.ts; selfcheck.sh and dev-stack.sh write its output into the broker config; tests that start their own broker use it too.
import type { RelayLimits } from '../config.ts'

export function relayConfLines(l: RelayLimits): string {
  return [
    // If a device stays disconnected this long, delete its session and queued messages; MQTT 5 clients reporting a longer session expiry (including never) are also capped to it
    `persistent_client_expiration ${l.offlineTtlSec}s`,
    // Max queued QoS 1 and 2 messages per device; further ones are dropped
    `max_queued_messages ${l.queueMaxMessages}`,
    // Max queued bytes per device; only this limits QoS 0 (in Mosquitto 2.1.2 the message-count limit does not apply to QoS 0, verified)
    `max_queued_bytes ${l.queueMaxBytes}`,
    // A single MQTT packet is at most 64 KB, otherwise the broker rejects it (unset, the default is about 256 MB, and the broker reads a big packet into memory before checking permission). If exceeded the broker disconnects the sender and the packet is not forwarded.
    'max_packet_size 65536',
  ].join('\n')
}
