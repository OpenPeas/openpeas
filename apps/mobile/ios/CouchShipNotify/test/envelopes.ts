// Build a few real envelopes and a small catalog (sealed with the app's own code) for main.swift to open
import { writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { buildCatalog, preview } from '../../../src/people/notify.ts';
import { newDeviceKeys, PHONE_CAPS } from '../../../src/people/keys.ts';
import { deviceKeyId } from '../../../src/people/identity.ts';
import { sealEnvelope } from '../../../src/people/envelope.ts';

const S = 'https://test.couchship.test';
const { strings } = JSON.parse(readFileSync(new URL('../../../../../docs/protocol/notify-cases.zh-CN.json', import.meta.url), 'utf8'));
const me = newDeviceKeys();
const li = newDeviceKeys();
const mac = newDeviceKeys();
const list = (account_id: string, id: string, k: typeof me, kind: string) => ({ type: 'device_list', schema: 1, account_id, version: 1, issued_at: 'x', account_sign_pub: '', sig: '', devices: [{ device_id: id, kind, name: id, box_pub: k.boxPub, sign_pub: k.signPub, caps: PHONE_CAPS, added_at: 'x' }] }) as never;
const A = 'ask_fddbb3e1dfefc9f3ccf5dd21';
const catalog = buildCatalog({ account: 'a_me', deviceId: 'd_me', device: me, names: { a_li: 'Li' }, notify: { a_li: 'muted' }, token: 't', tokenExp: 1, api: 'x', lists: [list('a_li', 'd_li', li, 'phone'), list('a_me', 'd_mac', mac, 'pc')], strings: { msgFrom: '{name} sent a message', image: '[image]', file: '[file] {name}' }, ask: { strings, asks: { [A]: { t: 'Export button', n: { it_1: 1 } } }, tiers: { a_li: 'receive' } } });
const env = (kind: string, from: 'li' | 'mac', plain: Record<string, unknown>) =>
  sealEnvelope({ msg_id: 'm_1', kind: kind as never, from_account: from === 'li' ? 'a_li' : 'a_me', from_device: deviceKeyId((from === 'li' ? li : mac).signPub), from_server: S, to_account: 'a_me', to_device: deviceKeyId(me.signPub), to_server: S, sent_at: 'x', dev_seq: 1 }, { schema: 1, created_at: 'x', ...plain } as never, from === 'li' ? li : mac, me.boxPub);
const rows = [
  ['said something', env('chat', 'li', { type: 'chat.say', text: 'See you tomorrow' })],
  ['sent an image', env('chat', 'li', { type: 'chat.say', files: [{ mime: 'image/png', name: 'a.png' }] })],
  ['changed a requirement', env('ask', 'li', { type: 'ask.revise', ask_id: A, changes: [{ item_id: 'it_1', from: '30 days', to: '7 days' }] })],
  ['clone reception, a new item arrived', env('ask', 'li', { type: 'ask.brief', ask_id: 'ask_x', title: 'A new item' })],
  ['card from my computer', env('self', 'mac', { type: 'self.notice', kind: 'ask_wait_accept', ask_id: A, peer: 'a_li', title: 'Export button', line: 'Waiting for you to accept' })],
  ['profanity not shown', env('ask', 'li', { type: 'ask.cancel', ask_id: A, note: '傻逼，不用了' })], // zh-ok
  ['my own copy', env('chat', 'mac', { type: 'chat.say', text: 'copy' })],
  ['card faked as from my computer', env('self', 'li', { type: 'self.notice', kind: 'due_soon', title: 'x', line: 'y' })],
  ['altered in transit', { ...env('chat', 'li', { type: 'chat.say', text: 'x' }), sent_at: 'y' }],
].map(([what, envelope]) => {
  const p = preview(catalog, envelope as never);
  return { what, envelope, want: p ? `${p.title}|${p.body}|${p.quiet}|${p.peer}|${p.ask_id ?? ''}` : 'nil' };
});
writeFileSync(process.argv[2], JSON.stringify({ catalog, rows }));
