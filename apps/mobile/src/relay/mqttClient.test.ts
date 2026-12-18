// Reconnect on return to the foreground: tested with a fake WebSocket and a fake clock, no relay needed.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { connectMqtt } from './mqttClient.ts';

class FakeWS {
  static all: FakeWS[] = [];
  readyState = 0;
  sent: Uint8Array[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: unknown }) => void;
  onclose?: () => void;
  onerror?: () => void;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeWS.all.push(this);
  }
  send(b: Uint8Array) {
    this.sent.push(b);
  }
  /** true: after close() the system never delivers onclose (with a hung network even the closing handshake cannot be sent) */
  static silentClose = false;
  closeCalls = 0;
  close() {
    this.closeCalls += 1;
    this.readyState = 3;
    if (!FakeWS.silentClose) this.onclose?.();
  }
  /** Connect and reply with CONNACK (success). */
  accept() {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({ data: new Uint8Array([0x20, 0x02, 0x00, 0x00]).buffer });
  }
}

const opts = () => ({ url: 'ws://x', clientId: 'p', WebSocketImpl: FakeWS as any, keepaliveSec: 30, reconnectMinMs: 1000, reconnectMaxMs: 30000 });

test('W1 disconnected and waiting for backoff: wake reconnects immediately, without waiting', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  try {
    FakeWS.all = [];
    const c = connectMqtt(opts());
    FakeWS.all[0].accept();
    // After several consecutive drops, backoff grows to 8 seconds
    for (let i = 0; i < 3; i++) {
      FakeWS.all.at(-1)!.close();
      mock.timers.tick(30_000);
    }
    FakeWS.all.at(-1)!.close();
    const before = FakeWS.all.length;
    c.wake();
    assert.equal(FakeWS.all.length, before + 1, 'returning to the foreground opens a new connection at once');
    c.close();
  } finally {
    mock.timers.reset();
  }
});

test('W2 looks connected but is actually dead: wake sends a heartbeat, and with no reply in 3 seconds it closes and reconnects at once', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  try {
    FakeWS.all = [];
    let ups = 0;
    const c = connectMqtt({ ...opts(), onStatus: (u) => (ups += u ? 1 : 0) });
    FakeWS.all[0].accept();
    assert.equal(c.connected(), true);
    mock.timers.tick(5_000);
    const sock = FakeWS.all[0];
    const sentBefore = sock.sent.length;
    c.wake();
    assert.equal(sock.sent.length, sentBefore + 1, 'sent one heartbeat');
    assert.deepEqual([...sock.sent.at(-1)!], [0xc0, 0x00]);
    mock.timers.tick(3_000);
    assert.equal(c.connected(), false, 'no reply, treated as disconnected');
    mock.timers.tick(1);
    assert.equal(FakeWS.all.length, 2, 'opened a new connection at once');
    c.close();
  } finally {
    mock.timers.reset();
  }
});

test('W3 connected and alive: wake sends a heartbeat, and if there is a reply nothing changes', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  try {
    FakeWS.all = [];
    const c = connectMqtt(opts());
    FakeWS.all[0].accept();
    c.wake();
    mock.timers.tick(500);
    FakeWS.all[0].onmessage?.({ data: new Uint8Array([0xd0, 0x00]).buffer }); // PINGRESP
    mock.timers.tick(3_000);
    assert.equal(c.connected(), true);
    assert.equal(FakeWS.all.length, 1);
    c.close();
  } finally {
    mock.timers.reset();
  }
});

// ---- Bad network: when the network hangs the system does not report a drop at once, so the connection code must judge and retry by itself ----
const PINGRESP = new Uint8Array([0xd0, 0x00]).buffer;

test('W4 connected but the network hung and the system never gives onclose: 10 seconds after a heartbeat with no reply it counts as dropped and a reconnect is scheduled at once', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const status: boolean[] = [];
    const c = connectMqtt({ ...opts(), onStatus: (u) => status.push(u) });
    FakeWS.all[0].accept();
    mock.timers.tick(15_000); // first heartbeat sent
    assert.deepEqual([...FakeWS.all[0].sent.at(-1)!], [0xc0, 0x00]);
    mock.timers.tick(9_999);
    assert.equal(c.connected(), true, '10 seconds not reached yet');
    mock.timers.tick(1);
    assert.equal(c.connected(), false, 'no reply in 10 seconds: dropped (it used to wait a full 45 seconds, and without onclose it counted as connected forever)');
    assert.deepEqual(status, [true, false]);
    assert.equal(FakeWS.all[0].closeCalls, 1);
    mock.timers.tick(1_000);
    assert.equal(FakeWS.all.length, 2, 'opened a new connection per backoff without waiting for onclose of the old connection');
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W4b slow network: every heartbeat reply comes 9 seconds late, and over two minutes it still counts as connected', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  try {
    FakeWS.all = [];
    const c = connectMqtt(opts());
    const sock = FakeWS.all[0];
    sock.accept();
    let seen = sock.sent.length;
    let replyIn = -1;
    for (let sec = 0; sec < 120; sec++) {
      mock.timers.tick(1_000);
      if (sock.sent.length > seen) {
        seen = sock.sent.length;
        replyIn = 9;
      }
      if (replyIn > 0 && --replyIn === 0) sock.onmessage?.({ data: PINGRESP });
      assert.equal(c.connected(), true, `dropped at second ${sec + 1}`);
    }
    assert.equal(FakeWS.all.length, 1);
    c.close();
  } finally {
    mock.timers.reset();
  }
});

test('W5 handshake stuck midway (never connects and never errors): give up after 10 seconds and retry per backoff, never staying "connecting"', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const errors: string[] = [];
    const c = connectMqtt({ ...opts(), onError: (e) => errors.push(e) });
    mock.timers.tick(9_999);
    assert.equal(FakeWS.all.length, 1);
    mock.timers.tick(1);
    assert.deepEqual(errors, ['connect_timeout']);
    assert.equal(FakeWS.all[0].closeCalls, 1);
    mock.timers.tick(1_000);
    assert.equal(FakeWS.all.length, 2, 'retried once');
    // Second attempt connected: the handshake timer no longer kills it afterwards
    FakeWS.all[1].accept();
    mock.timers.tick(12_000);
    assert.equal(c.connected(), true);
    assert.equal(FakeWS.all.length, 2);
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W6 on returning to the foreground the previous connection has been stuck for over 3 seconds: drop it and retry at once; one that just began connecting is not interrupted', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const c = connectMqtt(opts());
    mock.timers.tick(1_000);
    c.wake();
    mock.timers.tick(1);
    assert.equal(FakeWS.all.length, 1, 'connecting for only 1 second: wait');
    mock.timers.tick(2_500);
    c.wake();
    mock.timers.tick(1);
    assert.equal(FakeWS.all.length, 2, 'stuck for over 3 seconds: drop and retry');
    FakeWS.all[1].accept();
    assert.equal(c.connected(), true);
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W7 after judged dead, late messages and onclose from the old connection do not count: they neither break the new connection nor open extra ones', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const got: string[] = [];
    const c = connectMqtt({ ...opts(), onMessage: (t) => got.push(t) });
    const old = FakeWS.all[0];
    const oldClose = () => old.onclose?.();
    old.accept();
    const keptOnClose = old.onclose;
    mock.timers.tick(15_000); // heartbeat sent
    mock.timers.tick(10_000); // no reply, judged dead
    assert.equal(c.connected(), false);
    assert.equal(old.onclose, null, 'callbacks of the old connection have been detached');
    mock.timers.tick(1_000);
    FakeWS.all[1].accept();
    assert.equal(c.connected(), true);
    // The system only now reports the old connection's close (also try the reference kept from before the callbacks were detached)
    oldClose();
    keptOnClose?.();
    mock.timers.tick(30_000 - 1);
    assert.equal(FakeWS.all.length, 2, 'no extra connection opened because of onclose of the old connection');
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W8 never connects: reconnect interval is at most 10 seconds (no need to wait half a minute after the network returns)', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  try {
    FakeWS.all = [];
    const c = connectMqtt({ url: 'ws://x', clientId: 'p', WebSocketImpl: FakeWS as any });
    const at: number[] = [];
    for (let i = 0; i < 8; i++) {
      const n = FakeWS.all.length;
      FakeWS.all.at(-1)!.close(); // drops as soon as it connects
      let waited = 0;
      while (FakeWS.all.length === n && waited < 60_000) {
        mock.timers.tick(500);
        waited += 500;
      }
      at.push(waited);
    }
    assert.ok(Math.max(...at) <= 10_000, `reconnect intervals ${at.join(', ')}`);
    assert.equal(at.at(-1), 10_000);
    c.close();
  } finally {
    mock.timers.reset();
  }
});

// ---- A slow line is not a dropped line (the phone used to show offline all the time) ----
// On 4G to a server across the ocean only a few KB pass per second: a long conversation cannot finish in 10 seconds, so it used to be judged dead and reconnected, then requested again from scratch, spinning; the handshake also takes over ten seconds, so giving up at 10 seconds meant no connection for 7 minutes.

/** Advance ms milliseconds in half-second steps (a timer set within a step only gets its turn on the next step). */
const run = (ms: number) => {
  for (let t = 0; t < ms; t += 500) mock.timers.tick(500);
};
/** The handshake took ms milliseconds to connect. */
const acceptAfter = (sock: FakeWS, ms: number) => {
  run(ms);
  sock.accept();
};

test('W9 the handshake itself took 4 seconds (slow line): afterwards one large message takes 30 seconds to finish, with no dead judgement in between; only 45 seconds of nothing counts as dropped', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const c = connectMqtt(opts());
    const sock = FakeWS.all[0];
    acceptAfter(sock, 4_000);
    run(15_000); // heartbeat sent, its reply queued behind a large message
    run(30_000);
    assert.equal(c.connected(), true, 'no complete message in 30 seconds: slow line, not treated as dropped (it used to drop at 10 seconds)');
    sock.onmessage?.({ data: PINGRESP }); // the large message finished and the reply arrived too
    run(30_000);
    assert.equal(c.connected(), true);
    assert.equal(FakeWS.all.length, 1);
    // a real drop is still detected: nothing for one and a half heartbeat periods
    run(30_000);
    assert.equal(c.connected(), false, 'nothing received in 60 seconds: dropped');
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W10 on a good line, 10 seconds without a reply was judged dead and it reconnected right away: it was probably just slow, so wait longer for the next 10 minutes; after that, 10 seconds as usual', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const c = connectMqtt(opts());
    FakeWS.all[0].accept();
    run(25_000); // heartbeat, 10 seconds with no reply: judged dead
    assert.equal(c.connected(), false);
    mock.timers.tick(1_000);
    FakeWS.all[1].accept(); // connected after 1 second: the network is fine
    run(15_000 + 20_000);
    assert.equal(c.connected(), true, 'this time 20 seconds without a reply is not judged dead');
    assert.equal(FakeWS.all.length, 2);
    // The line stays good afterwards (every heartbeat gets an immediate reply), and after 10 minutes it returns to the usual 10 seconds
    const sock = FakeWS.all[1];
    let seen = sock.sent.length;
    for (let sec = 0; sec < 11 * 60; sec++) {
      mock.timers.tick(1_000);
      if (sock.sent.length > seen) {
        seen = sock.sent.length;
        sock.onmessage?.({ data: PINGRESP });
      }
    }
    assert.equal(c.connected(), true);
    run(14_000); // next heartbeat sent, this time with no reply
    const sentAt = sock.sent.length;
    mock.timers.tick(1_000);
    assert.ok(sock.sent.length >= sentAt);
    run(10_000);
    assert.equal(c.connected(), false, 'past that period: 10 seconds without a reply counts as dropped again');
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W11 handshake never connects: the first two attempts wait 10 seconds each, then 20 and 30 seconds (on a slow line the handshake itself takes over ten seconds); counting restarts once connected', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const c = connectMqtt({ url: 'ws://x', clientId: 'p', WebSocketImpl: FakeWS as any, reconnectMinMs: 1000, reconnectMaxMs: 1000 });
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      const sock = FakeWS.all.at(-1)!;
      let waited = 0;
      while (sock.closeCalls === 0 && waited < 60_000) {
        mock.timers.tick(1_000);
        waited += 1_000;
      }
      waits.push(waited);
      mock.timers.tick(1_000); // next attempt opens after 1 second of backoff
    }
    assert.deepEqual(waits, [10_000, 10_000, 20_000, 30_000, 30_000]);
    // This handshake took 15 seconds and connected (it used to give up at 10 seconds and never connect)
    const sock = FakeWS.all.at(-1)!;
    acceptAfter(sock, 15_000);
    assert.equal(c.connected(), true);
    // Returning to the foreground does not interrupt a handshake that is being given extra time (see W6: normally stuck 3 seconds means drop and retry)
    sock.close();
    sock.onclose?.();
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W12 the handshake has already timed out twice and this one is being given 20 seconds: returning to the foreground does not interrupt it', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  FakeWS.silentClose = true;
  try {
    FakeWS.all = [];
    const c = connectMqtt({ url: 'ws://x', clientId: 'p', WebSocketImpl: FakeWS as any, reconnectMinMs: 1000, reconnectMaxMs: 1000 });
    run(11_000); // first timeout, second attempt 1 second later
    run(11_000); // second timeout, third attempt 1 second later
    assert.equal(FakeWS.all.length, 3);
    run(8_000);
    c.wake();
    mock.timers.tick(1);
    assert.equal(FakeWS.all.length, 3, 'stuck for 8 seconds, but the line is slow and this attempt was given 20 seconds: do not drop and retry');
    acceptAfter(FakeWS.all[2], 6_000);
    assert.equal(c.connected(), true, 'connected after 14 seconds');
    // slow line (handshake took 14 seconds): on returning to the foreground the heartbeat waits 10 seconds, not 3
    c.wake();
    run(9_000);
    assert.equal(c.connected(), true);
    FakeWS.all[2].onmessage?.({ data: PINGRESP });
    run(5_000);
    assert.equal(c.connected(), true);
    assert.equal(FakeWS.all.length, 3);
    c.close();
  } finally {
    FakeWS.silentClose = false;
    mock.timers.reset();
  }
});

test('W13 pause once finished fetching in the background: disconnect cleanly, do not reconnect by itself; wake reconnects at once', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  try {
    FakeWS.all = [];
    const seen: boolean[] = [];
    const c = connectMqtt({ ...opts(), onStatus: (u) => seen.push(u) });
    FakeWS.all[0].accept();
    c.pause();
    assert.deepEqual([...FakeWS.all[0].sent.at(-1)!], [0xe0, 0x00], 'tell the relay before disconnecting');
    assert.equal(FakeWS.all[0].closeCalls, 1);
    assert.deepEqual(seen, [true, false]);
    mock.timers.tick(3600_000);
    assert.equal(FakeWS.all.length, 1, 'no reconnect within an hour');
    c.wake();
    assert.equal(FakeWS.all.length, 2);
    FakeWS.all[1].accept();
    assert.equal(c.connected(), true);
    // pause while waiting to reconnect: do not connect any more either
    FakeWS.all[1].close();
    c.pause();
    mock.timers.tick(60_000);
    assert.equal(FakeWS.all.length, 2);
    c.close();
  } finally {
    mock.timers.reset();
  }
});

test('W14 old messages retained by the relay (RETAIN bit) are distinguishable from ones sent just now', () => {
  FakeWS.all = [];
  const got: [string, boolean][] = [];
  const c = connectMqtt({ ...opts(), onMessage: (_t, p, kept) => got.push([p, kept]) });
  FakeWS.all[0].accept();
  const pub = (flags: number, text: string) => new Uint8Array([0x30 | flags, 3 + text.length, 0, 1, 0x74, ...new TextEncoder().encode(text)]).buffer;
  FakeWS.all[0].onmessage?.({ data: pub(1, 'old') });
  FakeWS.all[0].onmessage?.({ data: pub(0, 'now') });
  assert.deepEqual(got, [['old', true], ['now', false]]);
  c.close();
});
