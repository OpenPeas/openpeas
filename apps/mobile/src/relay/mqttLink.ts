// Connection layer between the phone and the relay (MQTT over WebSocket).
// Only handles connecting, subscribing, publishing and receiving raw messages; envelopes, deduplication and retries are done in envelope.ts.
// The phone publishes with the lowest delivery level (QoS 0); delivery relies on application-level acks and resends.
// Uses our own minimal client (mqttClient.ts): mqtt.js has no exports when bundled under Metro.
import { connectMqtt } from './mqttClient.ts';

export type LinkOptions = {
  url: string; // wss://... or ws://... (for development)
  clientId: string;
  username: string;
  password: string;
  inboxTopic: string; // topic this device receives on
  /** kept: an old message retained by the relay (the Today suggestions one), which must not be taken as the computer having just spoken */
  onMessage: (topic: string, payload: string, kept: boolean) => void;
  onStatus: (connected: boolean) => void;
  onError?: (code: string) => void;
};

export function openLink(o: LinkOptions) {
  const c = connectMqtt({
    url: o.url,
    clientId: o.clientId,
    username: o.username,
    password: o.password,
    // Every connect is a clean session (changed from a persistent session): while the phone is offline the relay does not accumulate messages for it.
    // What had accumulated was all stale (old task details, list pages, up to 1 MB plus 20 messages in flight), and on returning to the foreground the app had to receive all of it first,
    // before the receipt for the tap just made, so users saw "Not delivered to computer" or "Fetching this task details from the computer" stuck for a long time.
    // Nothing is lost by this: on connecting it asks the computer for what is missing (core.onConnected), and the computer resends what was not acked; the Today suggestions are the latest retained message on the relay and still arrive on subscribing.
    clean: true,
    keepaliveSec: 30,
    subscribe: [{ topic: o.inboxTopic, qos: 1 }],
    onMessage: o.onMessage,
    onStatus: o.onStatus,
    onError: o.onError,
  });
  return { publish: c.publish, close: c.close, connected: c.connected, wake: c.wake, pause: c.pause };
}
