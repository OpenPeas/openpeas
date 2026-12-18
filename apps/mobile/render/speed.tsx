// @ts-nocheck
// How long a tap takes to respond: Home, Today, Tasks, Me and one task's detail open at the same time, 900 tasks on the computer, measuring how long each step takes in the phone engine (Hermes).
// This work shares one queue with "handling your tap", so however long a step computes is how long a tap waits. Run: apps/mobile/render/speed.sh; exits with 1 if over the limit.
// Only compute time, without the system's layout and drawing time; the computer is faster than a phone, so the limit is set much lower than what is "noticeable".
import './prelude';
import React from 'react';
import { create } from 'react-test-renderer';
import { newKeyPair } from '../src/crypto/e2e.ts';
import { sealMessage } from '../src/sync/wire.ts';
import { startSync, sync, syncSnapshot } from '../src/sync/store.ts';
import { startLiveActivity } from '../src/liveactivity/liveActivity.ts';
import { SessionProvider } from '../src/services/session';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { ConfirmHost } from '../src/ui/kit';
import '../src/i18n';
import { fake } from './fakeLink';
import { FocusCtx as Focus } from './stub.js';
import { PaneScreen } from '../src/screens/pane/PaneScreen';
import { TodayScreen } from '../src/screens/today/TodayScreen';
import { TasksScreen } from '../src/screens/tasks/TasksScreen';
import { TaskDetailScreen } from '../src/screens/task/TaskDetailScreen';
import { MeScreen } from '../src/screens/me/MeScreen';

globalThis.Buffer = require('buffer').Buffer;
const g = globalThis, say = g.say;
g.IS_REACT_ACT_ENVIRONMENT = false;
// The command-line engine fires timers immediately however long they wait: both the every-second ones and the long-waiting ones are recorded and fired one by one at measuring time
const every = new Set(), later = new Set(), now0 = g.setTimeout;
g.setInterval = (f, ms) => { const x = { f, ms }; every.add(x); return x; };
g.clearInterval = (x) => void every.delete(x);
g.setTimeout = (f, ms = 0, ...a) => { if (ms < 40) return now0(f, ms, ...a); const x = { f: () => f(...a), ms }; later.add(x); return x; };
const clear0 = g.clearTimeout; g.clearTimeout = (x) => (typeof x === 'object' && x ? void later.delete(x) : clear0(x));
const runLater = (pick) => { for (const x of [...later]) if (pick(x.ms)) { later.delete(x); x.f(); } };
// Wait until all is computed; return the longest single stretch of computing (during which taps get no response)
const settle = async (n = 600) => { let top = 0, t = performance.now(); for (let i = 0; i < n; i++) { await new Promise((f) => now0(f, 0)); const x = performance.now(); top = Math.max(top, x - t); t = x; } return top; };

const pk = newKeyPair(), ck = newKeyPair(), PH = 'd_' + 'a'.repeat(24), PC = 'd_' + 'b'.repeat(24);
const b64 = (u) => Buffer.from(u).toString('base64');
const sealed = (m) => JSON.stringify(sealMessage({ id: PC, agreePriv: ck.privateKey }, { id: PH, agreePub: pk.publicKey }, { schema: 1, created_at: new Date().toISOString(), ...m, device_id: PC }, { now: Date.now(), ttlMs: 600_000 }));
const hear = (raw) => fake.o.onMessage(`pp/v1/d/${PH}/from/${PC}/ctl`, raw);
const nav = { navigate() {}, push() {}, goBack() {}, setOptions() {}, setParams() {}, addListener: () => () => {}, getState: () => ({ routes: [] }), isFocused: () => true, canGoBack: () => true, popToTop() {}, replace() {}, dispatch() {}, getParent: () => nav };
const el = (C, params = {}, focused = true) => <Focus.Provider value={focused}><ThemeProvider><SessionProvider><ConfirmHost><C navigation={nav} route={{ params, name: 'x', key: 'x' }} /></ConfirmHost></SessionProvider></ThemeProvider></Focus.Provider>;

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const N = 900, STAGE = ['doing', 'committed', 'merged', 'no_change', 'merged'];
const task = (i, more = {}) => ({ id: `t-${i}-0de931abcd`, name: `Task card design: verbatim first, guesses only as hints ${i}`, project: `2611${i % 14}-project`, branch: `claude/message-click-${i}`, stage: STAGE[i % 5], busy: i < 8, window: i < 40 ? 'open' : 'closed', tier: 'ask', last_activity: ago(i * 20 + 1), committed_at: ago(i * 20 + 9), merged_at: i % 5 === 2 ? ago(i * 20 + 3) : null, main_branch: 'main', commits: i % 5, uncommitted: i % 3, in_copy: true, asked: `In our app it takes a long time to respond when I tap where that information is ${i}`, model: 'claude-opus-5-5', model_label: 'Opus 5.5', effort: 'medium', usage: { tokens: 1_234_567 * i, usd: i * 1.3 }, windows: [`w-${i}`], turn_since: i < 8 ? ago(20) : null, ...more });
// What a heavy user's computer looks like: mostly the same thing running automatically over and over, folded into one row in the list
const tasks = Array.from({ length: N }, (_, i) => (i >= 60 && i % 10 < 6 && i % 5 !== 1 ? task(i, { name: 'Check it is alive (every 15 minutes)', project: '261105-timer', asked: null, stage: 'doing', commits: 0 }) : task(i)));
const cards = [
  ...[0, 1, 2, 3, 4].map((i) => ({ id: `c${i}`, kind: 'question', task_id: tasks[i].id, question: 'Commit and push to main now?', text: 'The changes from the two windows are combined, with no conflicts.'.repeat(8), options: [{ id: '1', label: 'Save these changes' }, { id: '2', label: 'Let me look first' }], since: ago(400 + i) })),
  ...tasks.filter((t) => t.stage === 'committed').map((t) => ({ id: `m-${t.id}`, kind: 'merge', task_id: t.id, branch: 'x', choices: ['merge', 'later'], title: 'x', commits: 2, subjects: ['fixed this', 'fixed that'], files: 5, file_names: ['a.ts', 'b.ts'], last_words: 'Done, all tests pass.'.repeat(10), since: t.committed_at })),
];
const talk = (i) => ({ who: i % 3 ? 'claude' : 'you', via: 'pc', text: `Message ${i}. ` + 'This explains what was changed, why it was changed, and how it was tried. '.repeat(6), at: ago(400 - i) });
const detail = { type: 'task.detail', task_id: tasks[5].id, started_at: ago(900), seq: 1, running: [{ command: 'npm test', since: ago(3) }], turn_started_at: ago(20), changes: { committed: false, files: Array.from({ length: 12 }, (_, k) => ({ path: `src/a${k}.ts`, add: 9, del: 3 })) }, messages: Array.from({ length: 100 }, (_, i) => talk(i)), commands: Array.from({ length: 80 }, (_, i) => ({ command: `npm run build ${i}`, at: ago(400 - i * 4) })), steps: Array.from({ length: 80 }, (_, i) => ({ kind: 'edit', file: `a${i}.ts`, at: ago(399 - i * 4) })) };

// Limit: the longest single stretch of computing (ms). Normally under a third of it on the dev machine; it can double when the machine is busy, so there is some slack
const LIMIT = { tick: 30, beat: 30, patch: 100, burst: 250, save: 200, open: 150, detail: 400, reopen: 150, append: 120, answer: 40 };
const over = [];
async function time(name, max, n, f) {
  let sum = 0, block = 0;
  for (let i = 0; i < n; i++) { const prep = f(i); await settle(5); const t = performance.now(); const done = prep(); const first = performance.now() - t; const gap = await settle(); sum += performance.now() - t; block += Math.max(first, gap); if (typeof done === 'function') { done(); await settle(); } }
  say(`${name}: total ${(sum / n).toFixed(1)} ms, longest stretch ${(block / n).toFixed(1)}${max ? ` (limit ${max})` : ''}`);
  if (max && block / n > max) over.push(name);
}

async function main() {
  startSync({ url: 'x', phone: { id: PH, username: 'u', password: 'p', agree_priv: b64(pk.privateKey), agree_pub: b64(pk.publicKey) }, pcs: [{ id: PC, agree_pub: b64(ck.publicKey), label: 'Mac' }] });
  fake.o.onStatus(true); await startLiveActivity(); await settle();
  let v = 1; const epoch = 'e1';
  hear(sealed({ type: 'ledger.snapshot', epoch, version: v, computer: { label: 'Mac', quota: { h5: { pct: 60, reset_at: ago(-60) }, d7: { pct: 70, reset_at: ago(-900) } }, today_tokens: 5e8, today_usd: 300 }, cards, tasks: tasks.slice(0, 60), projects: [], more: N - 60 }));
  hear(sealed({ type: 'ledger.more', epoch, version: v, seq: 0, last: true, tasks: tasks.slice(60) }));
  await settle();
  const open = async (C, p, focused, must) => { const r = create(el(C, p, focused)); await settle(); if (!JSON.stringify(r.toJSON() ?? '').includes(must)) throw new Error('not drawn: ' + must + JSON.stringify(r.toJSON() ?? 'null').slice(0, 1500) + [...g.warns.keys()].slice(0,3).join('|') + String(syncSnapshot().ledger?.cards.length)); return r; };
  const id = syncSnapshot().ledger.tasks[5].id;
  await open(PaneScreen, {}, true, 'Commit and push to'); await open(TodayScreen, {}, false, 'Today’s suggestions'); /* The Today page no longer has a big "Today" title, and looking for those two characters kept this step red */ await open(TasksScreen, {}, false, tasks[7].name); await open(MeScreen, {}, false, 'Settings');
  runLater((ms) => ms < 1000); await settle();
  const patch = (ops) => { const m = sealed({ type: 'ledger.patch', epoch, base_version: v, version: v + 1, ops }); v++; return m; };
  const flush = () => runLater((ms) => ms < 1000);
  say('-- staying on Home');
  await time('nothing happened, one second passed', LIMIT.tick, 5, () => () => { for (const x of every) if (x.ms <= 1000) x.f(); });
  await time('computer reports "I am still here" once', LIMIT.beat, 5, () => { const m = sealed({ type: 'pc.heartbeat' }); return () => hear(m); });
  await time('one task has news', LIMIT.patch, 8, (i) => { const m = patch([{ op: 'upsert', coll: 'tasks', item: task(3, { last_activity: ago(0), uncommitted: i }) }]); return () => { hear(m); flush(); }; });
  await time('10 news items arrive at once', LIMIT.burst, 3, (k) => { const ms = Array.from({ length: 10 }, (_, i) => patch([{ op: 'upsert', coll: 'tasks', item: task(i % 8, { last_activity: ago(0), uncommitted: i + k }) }])); return () => { ms.forEach(hear); flush(); }; });
  await time('save data on this device (longest single stall)', LIMIT.save, 2, (i) => { hear(patch([{ op: 'upsert', coll: 'tasks', item: task(4, { uncommitted: 20 + i }) }])); flush(); return () => runLater((ms) => ms >= 1000); });
  say('-- tapping a card');
  await time('open task detail (first time, content not yet here)', LIMIT.open, 1, () => () => void create(el(TaskDetailScreen, { id }), { unstable_isConcurrent: true }));
  await time('detail content arrived (100 messages, 160 steps)', LIMIT.detail, 1, () => { const m = sealed(detail); return () => { hear(m); flush(); }; });
  await time('open again (content already there)', LIMIT.reopen, 3, () => () => { const r = create(el(TaskDetailScreen, { id }), { unstable_isConcurrent: true }); return () => r.unmount(); });
  let seq = 1;
  await time('detail is open, the window says one more thing', LIMIT.append, 5, (i) => { const m = sealed({ type: 'task.detail.append', task_id: tasks[5].id, base: seq, seq: ++seq, messages: { drop: 1, keep: 99, add: [talk(100 + i)] } }); return () => { hear(m); flush(); }; });
  await time('tap to answer', LIMIT.answer, 3, (i) => () => void sync.answer(syncSnapshot().ledger.cards[i].id, '1'));
  if (over.length) say('over the limit: ' + over.join(', '));
  throw over.length ? 'SPEED FAILED' : 'SPEED OK';
}
main().catch((e) => say(String(e), e?.stack ?? ''));
