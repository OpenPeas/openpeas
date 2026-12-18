import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PacketReader,
  encodeConnect,
  encodeLength,
  encodePublish,
  encodeSubscribe,
  utf8,
  utf8Decode,
  utf8Encode,
} from './mqttCodec.ts';

test('remaining length is encoded in groups of 7 bits', () => {
  assert.deepEqual([...encodeLength(0)], [0]);
  assert.deepEqual([...encodeLength(127)], [127]);
  assert.deepEqual([...encodeLength(128)], [0x80, 0x01]);
  assert.deepEqual([...encodeLength(16383)], [0xff, 0x7f]);
  assert.deepEqual([...encodeLength(2097152)], [0x80, 0x80, 0x80, 0x01]);
});

test('CONNECT packet: protocol name, level 4, flags, keepalive, client id', () => {
  const b = encodeConnect({ clientId: 'c1', username: 'u', password: 'p', clean: false, keepaliveSec: 30 });
  assert.equal(b[0], 0x10);
  // variable header: 00 04 M Q T T 04 flags 00 1e
  assert.deepEqual([...b.subarray(2, 12)], [0, 4, 77, 81, 84, 84, 4, 0xc0, 0, 30]);
  assert.equal(b[1], b.length - 2);
});

test('SUBSCRIBE first byte carries the reserved bits 0010', () => {
  const b = encodeSubscribe(7, [{ topic: 'a/#', qos: 1 }]);
  assert.equal(b[0], 0x82);
  assert.deepEqual([...b.subarray(2, 4)], [0, 7]);
  assert.equal(b[b.length - 1], 1);
});

test('PUBLISH can be decoded by itself (including Chinese)', () => {
  const r = new PacketReader();
  const [p] = r.push(encodePublish('pp/x', '你好')); // zh-ok
  assert.ok(p && 'topic' in p);
  assert.equal(p.topic, 'pp/x');
  assert.equal(utf8(p.payload), '你好'); // zh-ok
  assert.equal(p.qos, 0);
});

test('a half packet is held until complete; two packets in one frame are both output', () => {
  const a = encodePublish('t', 'x'.repeat(200), 1, 9);
  const b = encodePublish('t', 'y');
  const r = new PacketReader();
  assert.equal(r.push(a.subarray(0, 2)).length, 0);
  assert.equal(r.push(a.subarray(2, 50)).length, 0);
  const both = new Uint8Array(a.length - 50 + b.length);
  both.set(a.subarray(50));
  both.set(b, a.length - 50);
  const out = r.push(both);
  assert.equal(out.length, 2);
  const first = out[0];
  assert.ok('id' in first);
  assert.equal(first.id, 9);
  assert.equal(first.qos, 1);
});

test('CONNACK and SUBACK decoding', () => {
  const r = new PacketReader();
  const out = r.push(new Uint8Array([0x20, 2, 1, 0, 0x90, 3, 0, 5, 1]));
  assert.deepEqual(out[0], { type: 2, sessionPresent: true, returnCode: 0 });
  assert.deepEqual(out[1], { type: 9, id: 5, granted: [1] });
});

test('the built-in UTF-8 codec matches the system one (used when Hermes has no TextDecoder)', () => {
  for (const x of ['', 'abc', '允许 ✓', 'é', '😀 emoji', '中文English混合']) { // zh-ok
    assert.deepEqual([...utf8Encode(x)], [...new TextEncoder().encode(x)]);
    assert.equal(utf8Decode(new TextEncoder().encode(x)), x);
  }
});
