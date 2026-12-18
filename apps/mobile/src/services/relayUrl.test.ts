// The relay address accepts only wss://: when the relay_url from the server config is not wss, release builds do not connect (relay credentials would travel in plaintext).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayUrlOk } from './relayUrl.ts';

test('SEC-L14 release builds accept only wss://; dev builds also accept ws:// for local debugging; anything else is rejected', () => {
  assert.equal(relayUrlOk('wss://relay.couchship.com/mqtt', false), true);
  assert.equal(relayUrlOk('WSS://relay.couchship.com', false), true);
  assert.equal(relayUrlOk('ws://relay.couchship.com/mqtt', false), false);
  assert.equal(relayUrlOk('mqtt://relay.couchship.com', false), false);
  assert.equal(relayUrlOk('ws://127.0.0.1:18992', true), true);
  assert.equal(relayUrlOk('http://127.0.0.1:18992', true), false);
  assert.equal(relayUrlOk(null, true), false);
  assert.equal(relayUrlOk('wss://', false), false);
});
