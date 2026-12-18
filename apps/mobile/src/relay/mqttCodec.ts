// Encoding and decoding of MQTT 3.1.1 packets (only the kinds the phone needs). Pure functions with no Node module dependency, runnable in both RN and Node.
// Specification: MQTT Version 3.1.1, OASIS Standard, 2014 (chapters 2 and 3).

export const PT = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  SUBSCRIBE: 8,
  SUBACK: 9,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const;

export type Packet =
  | { type: 2; sessionPresent: boolean; returnCode: number }
  | { type: 3; topic: string; payload: Uint8Array; qos: number; id?: number; dup: boolean; retain: boolean }
  | { type: 4; id: number }
  | { type: 9; id: number; granted: number[] }
  | { type: 13 }
  | { type: number; raw: Uint8Array };

// Hermes may not have TextDecoder (TextEncoder it has), so we keep our own implementation of both.
const g = globalThis as any;
const te: { encode: (s: string) => Uint8Array } = g.TextEncoder ? new g.TextEncoder() : { encode: utf8Encode };
const td: { decode: (b: Uint8Array) => string } = g.TextDecoder ? new g.TextDecoder() : { decode: utf8Decode };

export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

export function utf8Decode(b: Uint8Array): string {
  // Collect code points in chunks first and convert to a string at once: appending one character at a time to a string is several times slower in the phone engine
  const buf = new Uint16Array(Math.min(b.length, UTF8_CHUNK) + 2);
  let s = '';
  let n = 0;
  for (let i = 0; i < b.length; ) {
    const x = b[i];
    if (x < 0x80) (buf[n++] = x), (i += 1);
    else if (x >> 5 === 6) (buf[n++] = ((x & 31) << 6) | (b[i + 1] & 63)), (i += 2);
    else if (x >> 4 === 14) (buf[n++] = ((x & 15) << 12) | ((b[i + 1] & 63) << 6) | (b[i + 2] & 63)), (i += 3);
    else {
      const c = (((x & 7) << 18) | ((b[i + 1] & 63) << 12) | ((b[i + 2] & 63) << 6) | (b[i + 3] & 63)) - 0x10000;
      buf[n++] = 0xd800 + (c >> 10);
      buf[n++] = 0xdc00 + (c & 1023);
      i += 4;
    }
    if (n >= UTF8_CHUNK) {
      s += String.fromCharCode.apply(null, buf.subarray(0, n) as unknown as number[]);
      n = 0;
    }
  }
  return n ? s + String.fromCharCode.apply(null, buf.subarray(0, n) as unknown as number[]) : s;
}
const UTF8_CHUNK = 2048;

function str(s: string): Uint8Array {
  const b = te.encode(s);
  const out = new Uint8Array(2 + b.length);
  out[0] = b.length >> 8;
  out[1] = b.length & 0xff;
  out.set(b, 2);
  return out;
}

function u16(n: number): Uint8Array {
  return new Uint8Array([n >> 8, n & 0xff]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function encodeLength(n: number): Uint8Array {
  const bytes: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    bytes.push(b);
  } while (n > 0);
  if (bytes.length > 4) throw new Error('mqtt_packet_too_large');
  return new Uint8Array(bytes);
}

function packet(first: number, body: Uint8Array): Uint8Array {
  return concat([new Uint8Array([first]), encodeLength(body.length), body]);
}

export type ConnectOpts = {
  clientId: string;
  username?: string;
  password?: string;
  clean: boolean;
  keepaliveSec: number;
};

export function encodeConnect(o: ConnectOpts): Uint8Array {
  let flags = 0;
  if (o.clean) flags |= 0x02;
  if (o.username !== undefined) flags |= 0x80;
  if (o.password !== undefined) flags |= 0x40;
  const parts = [str('MQTT'), new Uint8Array([4, flags]), u16(o.keepaliveSec), str(o.clientId)];
  if (o.username !== undefined) parts.push(str(o.username));
  if (o.password !== undefined) parts.push(str(o.password));
  return packet(PT.CONNECT << 4, concat(parts));
}

export function encodePublish(topic: string, payload: Uint8Array | string, qos: 0 | 1 = 0, id = 0): Uint8Array {
  const p = typeof payload === 'string' ? te.encode(payload) : payload;
  const parts = [str(topic)];
  if (qos > 0) parts.push(u16(id));
  parts.push(p);
  return packet((PT.PUBLISH << 4) | (qos << 1), concat(parts));
}

export function encodePuback(id: number): Uint8Array {
  return packet(PT.PUBACK << 4, u16(id));
}

export function encodeSubscribe(id: number, topics: { topic: string; qos: number }[]): Uint8Array {
  const parts = [u16(id)];
  for (const t of topics) parts.push(str(t.topic), new Uint8Array([t.qos]));
  return packet((PT.SUBSCRIBE << 4) | 0x02, concat(parts));
}

export const PINGREQ = new Uint8Array([PT.PINGREQ << 4, 0]);
export const DISCONNECT = new Uint8Array([PT.DISCONNECT << 4, 0]);

/** Assemble the received bytes and cut out complete packets. One WebSocket frame may hold half a packet or several. */
export class PacketReader {
  private buf: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): Packet[] {
    this.buf = this.buf.length ? concat([this.buf, chunk]) : chunk;
    const out: Packet[] = [];
    for (;;) {
      if (this.buf.length < 2) break;
      let mult = 1;
      let len = 0;
      let i = 1;
      let complete = false;
      for (; i < 5 && i < this.buf.length; i++) {
        const b = this.buf[i];
        len += (b & 0x7f) * mult;
        mult *= 128;
        if ((b & 0x80) === 0) {
          complete = true;
          break;
        }
      }
      if (!complete) {
        if (i >= 5) throw new Error('mqtt_bad_length');
        break;
      }
      const start = i + 1;
      if (this.buf.length < start + len) break;
      const first = this.buf[0];
      const body = this.buf.subarray(start, start + len);
      out.push(decode(first, body));
      this.buf = this.buf.slice(start + len);
    }
    return out;
  }
}

function rd16(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}

export function decode(first: number, body: Uint8Array): Packet {
  const type = first >> 4;
  switch (type) {
    case PT.CONNACK:
      return { type: 2, sessionPresent: (body[0] & 1) === 1, returnCode: body[1] };
    case PT.PUBLISH: {
      const qos = (first >> 1) & 3;
      const tlen = rd16(body, 0);
      const topic = td.decode(body.subarray(2, 2 + tlen));
      let o = 2 + tlen;
      let id: number | undefined;
      if (qos > 0) {
        id = rd16(body, o);
        o += 2;
      }
      return { type: 3, topic, payload: body.slice(o), qos, id, dup: (first & 8) !== 0, retain: (first & 1) !== 0 };
    }
    case PT.PUBACK:
      return { type: 4, id: rd16(body, 0) };
    case PT.SUBACK:
      return { type: 9, id: rd16(body, 0), granted: Array.from(body.subarray(2)) };
    case PT.PINGRESP:
      return { type: 13 };
    default:
      return { type, raw: body.slice() };
  }
}

export function utf8(b: Uint8Array): string {
  return td.decode(b);
}
