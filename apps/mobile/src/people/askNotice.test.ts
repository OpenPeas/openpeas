// What the matter notification says and whether it makes a sound. The table is shared by the three implementations: docs/protocol/notify-cases.zh-CN.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askNotice, fillAll, NOTICE_KEYS, noticeStrings, type NoticeAsk } from './askNotice.ts';
import { buildCatalog, openCatalog, preview, sealCatalog } from './notify.ts';
import { deviceKeyId } from './identity.ts';
import { newDeviceKeys, PHONE_CAPS } from './keys.ts';
import { sealEnvelope } from './envelope.ts';

const S = 'https://test.couchship.test';
const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const { strings, cases } = read('../../../../docs/protocol/notify-cases.zh-CN.json') as { strings: Record<string, string>; cases: { what: string; tier: string; name: string; asks: Record<string, NoticeAsk>; plain: Record<string, unknown>; want: { title: string; body: string; quiet: boolean } | null }[] };
const locale = (l: string) => read(`../i18n/locales/${l}.json`).ask.notice as Record<string, string>;

test('CC-209 the table: arrived, asks you, changed requirements, delivery, sent back, accepted, cancelled, due soon: what each says and whether it sounds', () => {
  assert.ok(cases.length >= 30);
  for (const c of cases) assert.deepEqual(askNotice(c.plain, { name: c.name, me: 'a_me', tier: c.tier, ask: c.asks[String(c.plain.ask_id)], s: strings }), c.want, c.what);
});

test('templates follow the language files: all six languages complete, no placeholder missing', () => {
  const of = (l: string) => noticeStrings((k, v) => locale(l)[k.split('.').pop()!].replace(/\{\{(\w+)\}\}/g, (_a, x: string) => v[x]));
  assert.deepEqual(of('zh-CN'), strings);
  const marks = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const s = of(l);
    for (const k of NOTICE_KEYS) assert.deepEqual(marks(s[k]), marks(strings[k]), `${l} ${k}`);
  }
  assert.equal(fillAll('{a} {b}', { a: '{b}', b: 'x' }), '{b} x');
});

// zh-ok in this test: the expected notification texts come from the zh-CN templates fixed by docs/protocol/notify-cases.zh-CN.json
test('from ciphertext to lock screen: the other side\'s messages and my computer\'s cards can be decrypted; copies from my other devices do not sound; a hit on the profanity list is not shown', () => {
  const me = newDeviceKeys();
  const them = newDeviceKeys();
  const mac = newDeviceKeys();
  const ipad = newDeviceKeys();
  const dev = (id: string, k: typeof me, kind: string) => ({ device_id: id, kind, name: id, box_pub: k.boxPub, sign_pub: k.signPub, caps: PHONE_CAPS, added_at: 'x' });
  const list = (account_id: string, devices: unknown[]) => ({ type: 'device_list', schema: 1, account_id, version: 1, issued_at: 'x', account_sign_pub: '', sig: '', devices }) as never;
  const A = 'ask_fddbb3e1dfefc9f3ccf5dd21';
  const cat = buildCatalog({
    account: 'a_me', deviceId: 'd_me', device: me, names: { a_li: '李琴' }, notify: { a_li: 'muted' }, token: 't', tokenExp: 1, api: 'x', // zh-ok
    lists: [list('a_li', [dev('d_li', them, 'phone')]), list('a_me', [dev('d_me', me, 'phone'), dev('d_mac', mac, 'pc'), dev('d_ipad', ipad, 'phone')])],
    strings: { msgFrom: '{name} sent a message', image: '[image]', file: '[file] {name}' },
    ask: { strings, asks: { [A]: { t: '导出按钮', n: {} } }, tiers: { a_li: 'receive' } }, // zh-ok
  });
  const dk = (k: typeof me) => deviceKeyId(k.signPub);
  assert.deepEqual(Object.keys(cat.keys).sort(), [dk(them), dk(mac)].sort(), 'my own devices only hold the computer');
  const key = new Uint8Array(32).fill(7);
  const back = openCatalog(key, sealCatalog(key, cat))!;
  const env = (kind: string, from: [string, string, typeof me], plain: Record<string, unknown>) =>
    sealEnvelope({ msg_id: 'm_1', kind: kind as never, from_account: from[0], from_device: dk(from[2]), from_server: S, to_account: 'a_me', to_device: dk(me), to_server: S, sent_at: 'x', dev_seq: 1 }, { schema: 1, created_at: 'x', ...plain } as never, from[2], me.boxPub);
  const li: [string, string, typeof me] = ['a_li', 'd_li', them];
  const pc: [string, string, typeof me] = ['a_me', 'd_mac', mac];
  // Turned off his message alerts: matters still sound
  assert.deepEqual(preview(back, env('ask', li, { type: 'ask.cancel', ask_id: A })), { title: '李琴取消了「导出按钮」', body: '不用做了', quiet: false, peer: 'a_li', ask_id: A }); // zh-ok
  assert.equal(preview(back, env('ask', li, { type: 'ask.brief', ask_id: 'ask_x', title: 'A new one' }))?.quiet, true);
  assert.deepEqual(preview(back, env('self', pc, { type: 'self.notice', kind: 'ask_wait_accept', ask_id: A, peer: 'a_li', title: '导出按钮', line: '等你接受' })), { title: '「导出按钮」等你接受', body: '等你接受', quiet: false, peer: 'a_li', ask_id: A }); // zh-ok
  assert.equal(preview(back, env('ask', li, { type: 'ask.cancel', ask_id: A, note: '傻逼，不用了' }))?.body, '点开看看'); // zh-ok
  // The other side impersonating my computer to send a card, a copy from myself, an old catalog without the matters section
  assert.equal(preview(back, env('self', li, { type: 'self.notice', kind: 'due_soon', title: 'x', line: 'y' })), null);
  assert.equal(preview(back, env('chat', pc, { type: 'chat.say', text: '抄件' })), null); // zh-ok
  assert.equal(preview(back, env('ask', pc, { type: 'ask.cancel', ask_id: A })), null);
  assert.equal(preview({ ...back, ask: undefined }, env('ask', li, { type: 'ask.cancel', ask_id: A })), null);
});
