// The earlier senders have not upgraded yet (only people/1, old envelopes); the last one is a new envelope.
// Encrypted catalog: sealed and openable, undecryptable with the wrong key; the lock-screen preview follows the notification catalog spec; only session keys go in, never this device's decryption private key
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils';
import { newAccountKeys, newDeviceKeys, signDeviceList, type DeviceEntry } from './keys.ts';
import { sealEnvelope } from './envelope.ts';
import { buildCatalog, openCatalog, preview, sealCatalog } from './notify.ts';

const me = newDeviceKeys();
const li = newDeviceKeys();
const ACC = newAccountKeys();
const entry = (id: string, k: typeof li, caps = ['people/1', 'ask/1']): DeviceEntry => ({ device_id: id, kind: 'phone', name: 'x', box_pub: k.boxPub, sign_pub: k.signPub, caps, added_at: 'x' });
const liList = signDeviceList({ account_id: 'a_li', version: 1, issued_at: 'x', account_sign_pub: ACC.accountSignPub, devices: [entry('d_li', li)] }, ACC.accountSignPriv);
const strings = { msgFrom: '{name} sent a message', image: '[Image]', file: '[File] {name}' };
const cat = buildCatalog({ account: 'a_me', deviceId: 'd_me', device: me, lists: [liList], names: { a_li: 'Li Qin' }, notify: { a_li: 'all' }, strings, token: 't', tokenExp: 1, api: 'https://x' });
const env = (plain: Record<string, unknown>, from = li, fromDev = 'd_li') =>
  sealEnvelope({ msg_id: 'm_1', kind: 'chat', from_account: 'a_li', from_device: fromDev, to_account: 'a_me', to_device: 'd_me', sent_at: 'x', dev_seq: 1 }, plain, from, me.boxPub);

test('catalog: sealed and openable; a different key cannot open it; it holds no decryption private key of this device', () => {
  const key = randomBytes(32);
  const sealed = sealCatalog(key, cat);
  assert.deepEqual(openCatalog(key, sealed), cat);
  assert.equal(openCatalog(randomBytes(32), sealed), null);
  assert.ok(!JSON.stringify(cat).includes(me.boxPriv));
});

test('lock screen: original text, image, file; undecryptable says "{name} sent a message"; an unknown device goes to the default text; muted ones do not ring', () => {
  assert.deepEqual(preview(cat, env({ type: 'chat.say', text: 'tonight\nhave a look', by: 'human' })), { title: 'Li Qin', body: 'tonight have a look', peer: 'a_li', quiet: false });
  assert.equal(preview(cat, env({ type: 'chat.say', files: [{ mime: 'image/jpeg', name: 'a.jpg' }], by: 'human' }))?.body, '[Image]');
  assert.equal(preview(cat, env({ type: 'chat.say', files: [{ mime: 'text/markdown', name: 'usage.md' }], by: 'human' }))?.body, '[File] usage.md');
  const stranger = newDeviceKeys();
  assert.equal(preview(cat, env({ type: 'chat.say', text: 'x' }, stranger, 'd_other')), null);
  // key mismatch (the peer changed device keys and the catalog has not been rewritten): only say who sent one
  const bad = { ...cat, keys: { d_li: { ...cat.keys.d_li, k: cat.keys.d_li.k.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) } } };
  assert.equal(preview(bad, env({ type: 'chat.say', text: 'x' }))?.body, 'Li Qin sent a message');
  assert.equal(preview({ ...cat, notify: { a_li: 'decisions' } }, env({ type: 'chat.say', text: 'x' }))?.quiet, true);
  // signature mismatch (altered on the way): do not trust who it claims to be, hand over to the default text
  const e = env({ type: 'chat.say', text: 'x' });
  assert.equal(preview(cat, { ...e, from_account: 'a_li', sent_at: 'y' }), null);
});


test('review fix 4: a message that hits the offensive-word list does not reveal the original on the lock screen and falls back to "{name} sent a message"; the catalog carries the word list', async () => {
  const { buildCatalog, preview } = await import('./notify.ts');
  const { newDeviceKeys, PHONE_CAPS } = await import('./keys.ts');
  const { sealEnvelope } = await import('./envelope.ts');
  const { deviceKeyId } = await import('./identity.ts');
  const S = 'https://test.couchship.test';
  const me = newDeviceKeys();
  const them = newDeviceKeys();
  const list = { type: 'device_list', schema: 1, account_id: 'a_li', version: 1, issued_at: 'x', account_sign_pub: '', sig: '', devices: [{ device_id: 'd_li', kind: 'phone', name: 'x', box_pub: them.boxPub, sign_pub: them.signPub, caps: PHONE_CAPS, added_at: 'x' }] };
  const cat = buildCatalog({ account: 'a_me', deviceId: 'd_me', device: me, lists: [list as never], names: { a_li: 'Li Qin' }, notify: {}, strings: { msgFrom: '{name} sent a message', image: '[Image]', file: '[File] {name}' }, token: null, tokenExp: 0, api: '' });
  assert.ok(cat.words && cat.words.cjk.includes('傻逼')); // zh-ok CJK matching
  const env = (text: string, id: string) => sealEnvelope({ msg_id: id, kind: 'chat', from_account: 'a_li', from_device: deviceKeyId(them.signPub), from_server: S, to_account: 'a_me', to_device: deviceKeyId(me.signPub), to_server: S, sent_at: 'x', dev_seq: 1 }, { type: 'chat.say', schema: 1, created_at: 'x', text, by: 'human' }, them, me.boxPub);
  assert.equal(preview(cat, env('你个傻 逼', 'm_1'))?.body, 'Li Qin sent a message'); // zh-ok CJK matching
  assert.equal(preview(cat, env('明天见', 'm_2'))?.body, '明天见'); // zh-ok CJK matching
});
