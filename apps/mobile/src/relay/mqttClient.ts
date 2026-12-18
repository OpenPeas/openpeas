// Minimal MQTT 3.1.1 over WebSocket client (replaces mqtt.js, which has no exports when bundled under Metro).
// Does only what the phone needs: connect (persistent session), subscribe, publish QoS 0, receive QoS 0/1 and reply PUBACK, heartbeat, automatic reconnect.
// Delivery reliability does not rely on this: application-level acks and resends are in envelope.ts.
import {
  DISCONNECT,
  PINGREQ,
  PacketReader,
  PT,
  encodeConnect,
  encodePuback,
  encodePublish,
  encodeSubscribe,
  utf8,
} from './mqttCodec.ts';

export type ClientOptions = {
  url: string;
  clientId: string;
  username?: string;
  password?: string;
  clean?: boolean; // default false: persistent session, after a drop the relay re-delivers backlogged QoS 1 messages
  keepaliveSec?: number; // default 30
  subscribe?: { topic: string; qos: 0 | 1 }[];
  reconnectMinMs?: number; // default 1000, doubling up to reconnectMaxMs
  reconnectMaxMs?: number; // default 10000 (shortened from 30 seconds: after the network returns it waits at most this long before connecting again)
  /** How long to wait at most from starting to connect until the relay acknowledges (CONNACK), default 10 seconds: when the handshake is stuck midway (elevator, subway, Wi-Fi needing a login) it does not stay "connecting" forever but gives up and retries. */
  connectTimeoutMs?: number;
  /** How long after sending a heartbeat with no reply at all before the connection is considered dead, default 10 seconds (when the network hangs the system does not tell us at once). It does not apply during a slow-line period, see SLOW_LINE below. */
  pongWaitMs?: number;
  /** kept: an old message the relay retained for the other side (the one delivered to us right after subscribing), not one the other side sent just now */
  onMessage?: (topic: string, payload: string, kept: boolean) => void;
  onStatus?: (connected: boolean) => void;
  onError?: (code: string) => void; // bad_auth、refused_<n>、socket、protocol、connect_timeout
  WebSocketImpl?: typeof WebSocket; // for tests
};

export type MqttClient = {
  publish: (topic: string, payload: string) => boolean; // returns false when not connected, does not queue
  connected: () => boolean;
  close: () => void;
  /** Called when the app returns to the foreground: if disconnected, reconnect at once (no backoff wait); if connected, send one heartbeat, and with no reply in 3 seconds treat it as dropped and reconnect immediately. */
  wake: () => void;
  /** App in the background and this round of fetching is done: disconnect cleanly, stop reconnecting by itself, and wait for wake to connect again (sync/store.ts). */
  pause: () => void;
};

// ---- A slow line is not a dropped line (the phone used to show offline all the time) ----
// On 4G to a server across the ocean only a few KB pass per second: a long conversation (one message is about 50 KB) cannot finish in 10 seconds, and the heartbeat reply queues behind it,
// so this code judged it "dead" and reconnected; after reconnecting the relay kept nothing, the phone requested the list, conversation and images again from scratch, which again could not finish in 10 seconds, so it spun.
// The handshake itself takes over ten seconds on such a line; giving up and retrying at 10 seconds meant no connection for 7 minutes, and queued answers expired.
// Now: when there are signs of a slow line (several kinds below), wait longer for the next SLOW_LINE_MS, and only count it as dropped when no complete message arrives for one and a half heartbeat periods (45 seconds);
// after the handshake times out twice in a row, every later attempt is given more time. On a good line everything stays as before (10 seconds to judge dead, 3 seconds on returning to the foreground, 10-second handshake).
/** The handshake or heartbeat reply took this long: slow line. */
const SLOW_SIGN_MS = 3_000;
/** After seeing signs of a slow line, wait this much longer (extended if seen again meanwhile). */
const SLOW_LINE_MS = 10 * 60_000;
/** Judged dead for lack of a reply yet reconnected this quickly: the network is actually fine, it was probably just slow. */
const BACK_SOON_MS = 30_000;
/** On returning to the foreground on a slow line, the heartbeat waits this long (normally 3 seconds). */
const WAKE_WAIT_SLOW_MS = 10_000;
/** The handshake is extended to at most this long. */
const CONNECT_TIMEOUT_MAX_MS = 30_000;

export function connectMqtt(o: ClientOptions): MqttClient {
  const WS = o.WebSocketImpl ?? WebSocket;
  const keepalive = o.keepaliveSec ?? 30;
  const minMs = o.reconnectMinMs ?? 1000;
  const maxMs = o.reconnectMaxMs ?? 10000;
  const connectTimeoutMs = o.connectTimeoutMs ?? 10000;
  const pongWaitMs = o.pongWaitMs ?? 10000;
  let ws: WebSocket | null = null;
  let up = false;
  let closed = false;
  let paused = false;
  let backoff = minMs;
  let ping: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let connecting: ReturnType<typeof setTimeout> | null = null;
  let pong: ReturnType<typeof setTimeout> | null = null;
  let openedAt = 0;
  let lastRx = 0;
  let nextId = 1;
  /** Until when the slow-line period lasts (0: no signs). */
  let slowUntil = 0;
  /** How many handshakes in a row timed out (reset to zero on connect). */
  let timeouts = 0;
  /** When the last time was that it was judged dead for lack of a reply. */
  let silentDropAt = 0;
  /** When the latest heartbeat was sent and is still awaiting a reply (0: not waiting). */
  let pingAt = 0;
  const slowLine = () => Date.now() < slowUntil;
  const sawSlow = () => {
    slowUntil = Date.now() + SLOW_LINE_MS;
  };

  const setUp = (v: boolean) => {
    if (up === v) return;
    up = v;
    o.onStatus?.(v);
  };

  const send = (b: Uint8Array) => {
    if (ws && ws.readyState === 1) ws.send(b);
  };

  const cleanup = () => {
    if (ping) clearInterval(ping);
    ping = null;
    if (connecting) clearTimeout(connecting);
    connecting = null;
    if (pong) clearTimeout(pong);
    pong = null;
    setUp(false);
  };

  /**
   * Decide this connection is no good (dead, handshake timeout, peer said something not understood): wrap up as a disconnect and schedule a reconnect at once, without waiting for the system's onclose.
   * When the network hangs, onclose may not arrive for tens of seconds after close() (the closing handshake cannot be sent either), during which it would keep thinking it is connected and not reconnect.
   */
  const drop = (sock: WebSocket) => {
    if (ws !== sock) return;
    ws = null;
    sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null;
    try {
      sock.close();
    } catch {
      // already closed
    }
    cleanup();
    schedule();
  };

  const schedule = () => {
    if (closed || paused || retry) return;
    retry = setTimeout(() => {
      retry = null;
      open();
    }, backoff);
    backoff = Math.min(Math.max(backoff * 2, minMs), maxMs);
  };

  const open = () => {
    if (closed || paused) return;
    const reader = new PacketReader();
    const sock = new WS(o.url, ['mqtt']);
    ws = sock;
    openedAt = Date.now();
    if (connecting) clearTimeout(connecting);
    pingAt = 0;
    // The first two attempts as before (in elevators and subways the network returns quickly, so giving up early and retrying connects faster); after two timeouts in a row the line is most likely slow rather than down: give more time
    const wait = Math.min(connectTimeoutMs * Math.max(1, timeouts), CONNECT_TIMEOUT_MAX_MS);
    connecting = setTimeout(() => {
      connecting = null;
      if (ws === sock && !up) {
        timeouts += 1;
        o.onError?.('connect_timeout');
        drop(sock);
      }
    }, wait);
    (sock as any).binaryType = 'arraybuffer'; // supported by both RN and browsers, but missing from RN's type declarations
    sock.onopen = () => {
      sock.send(
        encodeConnect({
          clientId: o.clientId,
          username: o.username,
          password: o.password,
          clean: o.clean ?? false,
          keepaliveSec: keepalive,
        }),
      );
    };
    sock.onmessage = (ev: { data?: unknown }) => {
      lastRx = Date.now();
      // First thing to arrive after the heartbeat was sent: how long it took shows how fast or slow the line is
      if (pingAt) {
        if (lastRx - pingAt >= SLOW_SIGN_MS) sawSlow();
        pingAt = 0;
      }
      const data = ev.data;
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data as ArrayBufferLike);
      let pkts;
      try {
        pkts = reader.push(bytes);
      } catch {
        o.onError?.('protocol');
        drop(sock);
        return;
      }
      for (const p of pkts) {
        if (p.type === PT.CONNACK && 'returnCode' in p) {
          if (p.returnCode !== 0) {
            o.onError?.(p.returnCode === 4 || p.returnCode === 5 ? 'bad_auth' : `refused_${p.returnCode}`);
            drop(sock);
            return;
          }
          backoff = minMs;
          if (connecting) clearTimeout(connecting);
          connecting = null;
          // This handshake took several seconds, or it was just judged dead for lack of a reply and then reconnected right away: slow line, wait longer from now on
          if (lastRx - openedAt >= SLOW_SIGN_MS || (silentDropAt && lastRx - silentDropAt <= BACK_SOON_MS)) sawSlow();
          timeouts = 0;
          silentDropAt = 0;
          if (o.subscribe?.length) send(encodeSubscribe(nextId++ & 0xffff || 1, o.subscribe));
          ping = setInterval(() => {
            if (Date.now() - lastRx > keepalive * 1500) {
              silentDropAt = Date.now();
              drop(sock); // nothing received for one and a half heartbeat periods, treated as dropped
              return;
            }
            const askedAt = Date.now();
            if (!pingAt) pingAt = askedAt;
            send(PINGREQ);
            if (pong) clearTimeout(pong);
            pong = null;
            // During a slow-line period: while a large message is slowly coming down, the reply is queued behind it, and not getting it in 10 seconds does not mean dropped; wait the full one and a half periods above
            if (slowLine()) return;
            // Nothing received within pongWaitMs after the heartbeat was sent (neither the reply nor any computer message): the connection is dead, without waiting for the full one and a half periods
            pong = setTimeout(() => {
              pong = null;
              if (ws === sock && lastRx < askedAt) {
                silentDropAt = Date.now();
                drop(sock);
              }
            }, pongWaitMs);
          }, (keepalive * 1000) / 2);
          setUp(true);
        } else if (p.type === PT.PUBLISH && 'topic' in p) {
          if (p.qos === 1 && p.id !== undefined) send(encodePuback(p.id));
          o.onMessage?.(p.topic, utf8(p.payload), p.retain);
        }
      }
    };
    sock.onerror = () => o.onError?.('socket');
    sock.onclose = () => {
      if (ws !== sock) return; // already judged dead by itself and replaced with a new connection
      ws = null;
      cleanup();
      schedule();
    };
  };

  /** Tell the relay before disconnecting, without waiting for a reconnect */
  const hangUp = () => {
    if (retry) clearTimeout(retry);
    retry = null;
    if (ws) {
      const sock = ws;
      send(DISCONNECT);
      ws = null;
      sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null;
      try {
        sock.close();
      } catch {
        // already closed
      }
    }
    cleanup();
  };

  open();

  return {
    publish: (topic, payload) => {
      if (!up) return false;
      send(encodePublish(topic, payload, 0));
      return true;
    },
    connected: () => up,
    wake: () => {
      if (closed) return;
      paused = false;
      if (!ws) {
        // Waiting to reconnect: stop waiting, connect at once
        if (retry) clearTimeout(retry);
        retry = null;
        backoff = minMs;
        open();
        return;
      }
      const sock = ws;
      if (!up) {
        // Connecting: if still not connected after 3 seconds, the attempt opened before going to the background is most likely stuck midway, so drop it and retry at once.
        // Not interrupted if the handshake has already timed out twice in a row: the line is slow, this attempt is being given more time, and interrupting would restart the handshake
        if (Date.now() - openedAt >= 3000 && timeouts < 2) {
          backoff = 0;
          drop(sock);
        }
        return;
      }
      const askedAt = Date.now();
      if (!pingAt) pingAt = askedAt;
      send(PINGREQ);
      setTimeout(
        () => {
          if (ws === sock && lastRx < askedAt) {
            backoff = 0; // Found a dead connection on returning to the foreground: close it and reconnect at once
            silentDropAt = Date.now();
            drop(sock);
          }
        },
        slowLine() ? WAKE_WAIT_SLOW_MS : 3000,
      );
    },
    pause: () => {
      paused = true;
      hangUp();
    },
    close: () => {
      closed = true;
      hangUp();
    },
  };
}
