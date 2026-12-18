// How the conversation is laid out, using the real English language file
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trEn as tr } from './testTr.test-helper.ts';
import { buildRows, deliveryOf, fileSize, lastLineOf, reachLine, sepTime } from './chatView.ts';
import type { ChatMsg } from './repo.ts';

const NOW = new Date(2026, 11, 10, 15, 0).getTime();
let i = 0;
const msg = (o: Partial<ChatMsg>): ChatMsg => ({
  msg_id: `m_${++i}`,
  peer: 'a_li',
  dir: 'in',
  type: 'chat.say',
  state: 'in',
  created_ms: NOW,
  server_ms: NOW,
  sent_at: null,
  from_device: null,
  by: 'human',
  retracted: false,
  revealed: false,
  masked: false,
  unknown: false,
  text: 'ok',
  ...o,
});
const at = (h: number, m: number, dayOffset = 0) => new Date(2026, 11, 10 + dayOffset, h, m).getTime();

test('time: written only after 5 minutes or a new day; the first one of the day says "today / yesterday", later ones the same day only the time', () => {
  const rows = buildRows(
    [msg({ server_ms: at(21, 10, -1) }), msg({ server_ms: at(21, 12, -1) }), msg({ server_ms: at(14, 2) }), msg({ server_ms: at(16, 40) })],
    { now: NOW, peerName: 'Li' },
    tr,
  );
  assert.deepEqual(rows.filter((r) => r.kind === 'time').map((r) => (r as { text: string }).text), ['Yesterday 21:10', 'Today 14:02', '16:40']);
  assert.equal(sepTime(at(9, 5, -9), NOW, false, tr), '12/1 09:05');
});

test('left and right; the clone small text only marks the first of a run; the other side\'s clone shows a name; no AI small tag', () => {
  const rows = buildRows(
    [msg({ dir: 'out', state: 'sent', by: 'clone' }), msg({ dir: 'out', state: 'sent', by: 'clone' }), msg({ dir: 'out', state: 'sent' }), msg({ by: 'clone' })],
    { now: NOW, peerName: 'Li' },
    tr,
  ).filter((r) => r.kind === 'bubble');
  assert.deepEqual(
    rows.map((r) => (r.kind === 'bubble' ? [r.side, r.who ?? ''] : null)),
    [
      ['right', 'Your clone'],
      ['right', ''],
      ['right', ''],
      ['left', 'Li\'s clone'],
    ],
  );
});

test('retracted becomes grey text; covered and unreadable ones are marked; opened ones are no longer covered; a gap not filled in 10 minutes gets a line', () => {
  const rows = buildRows(
    [msg({ dir: 'out', retracted: true, server_ms: at(14, 0) }), msg({ retracted: true, server_ms: at(14, 1) }), msg({ masked: true, server_ms: at(14, 2) }), msg({ masked: true, revealed: true, server_ms: at(14, 3) }), msg({ unknown: true, server_ms: at(14, 4) })],
    { now: NOW, peerName: 'Li', gapAt: at(14, 3, 0) - 30_000 },
    tr,
  );
  const notes = rows.filter((r) => r.kind === 'note').map((r) => (r as { text: string }).text);
  assert.deepEqual(notes, ['You took back a message', 'Li took back a message', 'You may have missed a message. Ask Li to send it again']);
  const covers = rows.filter((r) => r.kind === 'bubble').map((r) => (r.kind === 'bubble' ? (r.cover ?? '') : ''));
  assert.deepEqual(covers, ['masked', '', 'unknown']);
});

test('source: with a matter name write the name, without one write "said in {project}"', () => {
  const rows = buildRows(
    [msg({ context: { ask_id: 'k_1', project_name: 'PocketPane' } }), msg({ context: { ask_id: 'k_2', project_name: 'PocketPane' } }), msg({ context: { project_name: 'PocketPane' } })],
    { now: NOW, peerName: 'Li', askTitle: (id) => (id === 'k_1' ? 'Add contacts row to usage page' : null) },
    tr,
  ).filter((r) => r.kind === 'bubble');
  assert.deepEqual(
    rows.map((r) => (r.kind === 'bubble' ? r.source : null)),
    [
      { text: 'Add contacts row to usage page', askId: 'k_1' },
      { text: 'Said in PocketPane', askId: 'k_2' },
      { text: 'Said in PocketPane' },
    ],
  );
});

test('only whether it arrived is written: no network, not delivered, other side cannot receive are marked; delivered and sending are not', () => {
  assert.equal(deliveryOf({ dir: 'out', state: 'waiting' }), 'waiting');
  assert.equal(deliveryOf({ dir: 'out', state: 'failed' }), 'failed');
  assert.equal(deliveryOf({ dir: 'out', state: 'unreachable' }), 'failed');
  assert.equal(deliveryOf({ dir: 'out', state: 'sent' }), null);
  assert.equal(deliveryOf({ dir: 'out', state: 'sending' }), null);
  assert.equal(deliveryOf({ dir: 'in', state: 'in' }), null);
  assert.equal(reachLine('unreachable', 'Li', tr), 'Li can’t get your messages right now');
  assert.equal(reachLine('needs_update', 'Li', tr), 'Li needs to update OpenPeas to get this');
  assert.equal(reachLine('ok', 'Li', tr), null);
  assert.equal(fileSize(12 * 1024), '12 KB');
  assert.equal(fileSize(3.4 * 1024 * 1024), '3.4 MB');
});

test('the one with a valid signature but undecryptable: centred grey text "a message could not be received", not anyone\'s bubble', () => {
  const rows = buildRows([msg({ type: 'x.lost', unknown: true, text: undefined })], { now: NOW, peerName: 'Li' }, tr);
  assert.deepEqual(rows.filter((r) => r.kind !== 'time').map((r) => [r.kind, 'text' in r ? r.text : '']), [['note', 'A message couldn’t be received. Ask Li to send it again']]);
});


test('return 4, 1: the contact list\'s "last line": covered ones do not show the original, retracted ones say retracted, unviewable and undeliverable ones are written as is', () => {
  assert.deepEqual(lastLineOf(msg({ text: 'a bad word here', masked: true })), { kind: 'masked', byClone: undefined });
  assert.deepEqual(lastLineOf(msg({ text: 'a bad word here', masked: true, revealed: true })), { kind: 'text', text: 'a bad word here', byClone: undefined });
  assert.deepEqual(lastLineOf(msg({ dir: 'out', retracted: true, text: undefined })), { kind: 'retracted', mine: true });
  assert.deepEqual(lastLineOf(msg({ retracted: true, text: undefined })), { kind: 'retracted', mine: false });
  assert.deepEqual(lastLineOf(msg({ unknown: true, type: 'chat.poll', text: 'poll content' })), { kind: 'unknown' });
  assert.deepEqual(lastLineOf(msg({ type: 'x.lost', text: undefined })), { kind: 'lost' });
  assert.deepEqual(lastLineOf(undefined), { kind: 'none' });
});

test('added in the mainline: x.note is centred grey text; if sourceOf is given it is used as the line above the bubble, and tapping it still goes to that matter', () => {
  const rows = buildRows([msg({ msg_id: 'm_a', type: 'x.note', text: 'Li did not accept "Export"' }), msg({ msg_id: 'm_b', context: { ask_id: 'ask_1' } })], { now: NOW, peerName: 'Li', askTitle: () => 'Export', sourceOf: (id) => (id === 'm_b' ? 'Export · Li did not accept' : undefined) }, tr).filter((r) => r.kind !== 'time');
  assert.deepEqual(rows.map((r) => [r.kind, r.kind === 'note' ? r.text : r.kind === 'bubble' ? r.source : null]), [['note', 'Li did not accept "Export"'], ['bubble', { text: 'Export · Li did not accept', askId: 'ask_1' }]]);
});

test('a contact moved servers: one centred small grey line in the conversation, official writes "official server", others write the address; not counted as the last line', async () => {
  const { buildRows: build, lastLineOf: last, serverName } = await import('./chatView.ts');
  const tr = (k: string, o?: Record<string, unknown>) => (k === 'contactChat.officialServer' ? 'official server' : k === 'contactChat.moved' ? `${o?.name} moved to ${o?.where}` : k);
  const m = (server: string, id: string) => ({ msg_id: id, peer: 'ps_x', dir: 'in' as const, type: 'x.moved', text: server, state: 'in' as const, created_ms: 1, server_ms: null, sent_at: null, from_device: null, by: 'human' as const, retracted: false, revealed: false, masked: false });
  const rows = build([m('https://api.couchship.com', 'a') as never, m('https://chat.acme.com', 'b') as never], { now: 2, peerName: 'Wang' }, tr);
  assert.deepEqual(rows.filter((r) => r.kind === 'note').map((r) => (r as { text: string }).text), ['Wang moved to official server', 'Wang moved to chat.acme.com']);
  assert.deepEqual(last(m('https://api.couchship.com', 'a') as never), { kind: 'none' });
  assert.equal(serverName('https://x.example.org', tr, 'https://x.example.org'), 'official server');
});
