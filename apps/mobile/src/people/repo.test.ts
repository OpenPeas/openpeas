// Local DB: the old encrypted JSON cache is moved into the DB (do not lose existing users' data), whole-blob save and load round-trip identically, a version 1 DB upgrades to version 2 with data intact, dev_seq numbering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import { migrateDriver } from './db/db.ts';
import { migrate } from './db/migrate.ts';
import { MIGRATIONS } from './db/migrations.ts';
import { emptyPeople, type PeopleSaved } from './cache.ts';
import * as R from './repo.ts';

const saved = (): PeopleSaved => ({
  ...emptyPeople('a_me'),
  me: { name: 'Wang', avatar: null, version: 3 },
  terms: 2,
  code: 'c_abc',
  contacts: [
    { account_id: 'a_li', email: 'li@example.test', name: 'Alice', notify: 'all', reach: 'ok', since_ms: 1, lastAt: 5, unread: 2, remark: 'Old Alice', last: { kind: 'text', text: 'Okay' } },
    { account_id: 'a_web', email: null, publicName: 'Visitor', notify: 'decisions', reach: 'ok', since_ms: 2, webOnly: true },
  ],
  requests: [{ request_id: 'rq_1', from_account: 'a_x', from_email: 'x@example.test', via: 'email', note: 'Wants to ask you to look at something', card: { name: 'Alice', avatar_jpeg_b64: '/9j/' }, created_ms: 9 }],
  blocks: [{ account_id: 'a_bad', email: 'bad@example.test', created_ms: 3 }],
  outbox: [{ op: 'notify', accountId: 'a_li', notify: 'decisions', at: 7 }],
});

test('the old JSON is moved into the DB: moved once, read back identical to the original; moving again does not overwrite; other accounts cannot read it', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  assert.equal(await R.importJson(db, saved()), true);
  assert.deepEqual(await R.loadSaved(db, 'a_me'), saved());
  // changed on the device after the move: moving the old JSON again does not overwrite
  await R.saveSaved(db, { ...saved(), contacts: [] });
  assert.equal(await R.importJson(db, saved()), true);
  assert.equal((await R.loadSaved(db, 'a_me'))?.contacts.length, 0);
  assert.equal(await R.loadSaved(db, 'a_other'), null);
  assert.equal(await R.importJson(db, null), false);
});

test('save the whole blob then read: deleted contacts and handled requests are not kept', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  await R.saveSaved(db, saved());
  const d = { ...saved(), contacts: saved().contacts.slice(0, 1), requests: [], blocks: [] };
  await R.saveSaved(db, d);
  assert.deepEqual(await R.loadSaved(db, 'a_me'), d);
});

test('a version 1 DB (created earlier) upgrades to version 2: the original rows remain and new columns have defaults', async () => {
  const db = openNodeDb();
  await migrate(migrateDriver(db), MIGRATIONS.slice(0, 1));
  await db.run("INSERT INTO messages (msg_id, peer, dir, kind, state, body) VALUES ('m_1', 'a_li', 'in', 'chat', 'in', '{\"type\":\"chat.say\",\"text\":\"old\"}')");
  assert.equal(await R.prepareDb(db), 'ok');
  const [m] = await R.listMessages(db, 'a_li');
  assert.equal(m.text, 'old');
  assert.equal(m.retracted, false);
});

test('dev_seq: a resend of the same message uses the same number; different recipients count separately', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  for (const [id, to] of [
    ['m_a', 'a_li'],
    ['m_b', 'a_li'],
    ['m_c', 'a_wang'],
  ])
    await R.putOutbox(db, { msg_id: id, to_account: to, kind: 'chat', body: {}, push_class: 'people_msg', created_ms: 1 });
  const seq = (id: string, to: string) => db.tx((q) => R.devSeqFor(q, id, to));
  assert.equal(await seq('m_a', 'a_li'), 1);
  assert.equal(await seq('m_a', 'a_li'), 1);
  assert.equal(await seq('m_b', 'a_li'), 2);
  assert.equal(await seq('m_c', 'a_wang'), 1);
});

test('an error inside a transaction rolls back the whole thing', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  await assert.rejects(
    db.tx(async (q) => {
      await R.setMeta(q, 'x', 1);
      throw new Error('boom');
    }),
  );
  assert.equal(await R.getMeta(db, 'x'), undefined);
});

test('how the clone was last, and the "wake on the computer" card dismissed: still there after save and read; nothing extra appears for those without', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  await R.saveSaved(db, emptyPeople('a_me'));
  const bare = (await R.loadSaved(db, 'a_me'))!;
  assert.deepEqual([('clone' in bare), ('wakeOff' in bare)], [false, false]);
  const clone = { awake: true, online: false, home: 'd_1', homeOnline: true };
  await R.saveSaved(db, { ...bare, clone, wakeOff: true });
  const back = (await R.loadSaved(db, 'a_me'))!;
  assert.deepEqual([back.clone, back.wakeOff], [clone, true]);
});

test('search chat history (chat info page): only this person, only the text itself, newest first, not retracted or still-covered ones; clearing removes only his messages', async () => {
  const db = openNodeDb();
  await R.prepareDb(db);
  const put = (msg_id: string, peer: string, text: string, at: number, extra: Partial<R.NewMsg> = {}) =>
    R.insertMessage(db, { msg_id, peer, dir: 'in', kind: 'chat', body: { type: 'chat.say', text, by: 'human' }, state: 'in', created_ms: at, server_ms: at, ...extra });
  await put('m1', 'a_li', 'The Google Play invite', 1);
  await put('m2', 'a_li', 'google play is not set up yet', 2);
  await put('m3', 'a_li', 'nothing here', 3);
  await put('m4', 'a_zhang', 'Google Play for Zhang', 4);
  await put('m5', 'a_li', 'rude google play words', 5, { masked: true });
  await put('m6', 'a_li', 'Google Play retracted', 6);
  await R.markRetracted(db, 'm6');
  assert.deepEqual((await R.searchMessages(db, 'a_li', 'GOOGLE play')).map((m) => m.msg_id), ['m2', 'm1']);
  assert.deepEqual(await R.searchMessages(db, 'a_li', 'chat.say'), [], 'words that only appear in the stored fields do not count');
  assert.deepEqual(await R.searchMessages(db, 'a_li', '   '), []);
  await R.markRevealed(db, 'm5');
  assert.deepEqual((await R.searchMessages(db, 'a_li', 'google')).map((m) => m.msg_id), ['m5', 'm2', 'm1'], 'a covered one counts once opened');
  await R.clearMessages(db, 'a_li');
  assert.deepEqual(await R.listMessages(db, 'a_li'), []);
  assert.deepEqual((await R.listMessages(db, 'a_zhang')).map((m) => m.msg_id), ['m4']);
});
