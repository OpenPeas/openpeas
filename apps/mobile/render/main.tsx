// @ts-nocheck
// Actually draws every page in the phone engine (Hermes): no data, data trickling in, all data in, and data changing constantly while the page is open. Any error not caught anywhere would crash the release build.
// Run: apps/mobile/render/run.sh
import './prelude';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { newKeyPair } from '../src/crypto/e2e.ts';
import { sealMessage } from '../src/sync/wire.ts';
import { startSync, syncSnapshot } from '../src/sync/store.ts';
import { startLiveActivity } from '../src/liveactivity/liveActivity.ts';
import { fakeUsage } from '../src/sync/fakeUsage.ts';
import { SessionProvider } from '../src/services/session';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { ConfirmHost } from '../src/ui/kit';
import '../src/i18n';
import { fake } from './fakeLink';
import * as D from './data';
import { PaneScreen } from '../src/screens/pane/PaneScreen';
import { ReleaseScreen } from '../src/screens/pane/ReleaseScreen';
import { TodayScreen } from '../src/screens/today/TodayScreen';
import { SuggestionScreen } from '../src/screens/today/SuggestionScreen';
import { RevisitScreen, DailySourceScreen } from '../src/screens/today/MoreScreens';
import { RecapListScreen, RecapTaskScreen } from '../src/screens/today/RecapBlock';
import { TasksScreen } from '../src/screens/tasks/TasksScreen';
import { HiddenTasksScreen, RepeatTasksScreen, ProjectScreen, ProjectsScreen, StuckScreen } from '../src/screens/tasks/ListScreens';
import { RulesScreen } from '../src/screens/tasks/RulesScreen';
import { TaskDetailScreen } from '../src/screens/task/TaskDetailScreen';
import { DiffScreen } from '../src/screens/task/DiffScreen';
import { MeScreen } from '../src/screens/me/MeScreen';
import { AutoScreen, LogScreen, SettingsScreen } from '../src/screens/me/SubScreens';
import { UsagePcScreen, UsageScreen } from '../src/screens/me/UsageScreen';
import { UsageHowScreen, UsageMonthScreen, UsageTaskScreen, UsageTasksScreen } from '../src/screens/me/UsageMore';
import { NewTaskScreen } from '../src/screens/newtask/NewTaskScreen';

globalThis.Buffer = require('buffer').Buffer;
const say = globalThis.say;
const pk = newKeyPair(), ck = newKeyPair(), PH = 'd_' + 'a'.repeat(24), PC = 'd_' + 'b'.repeat(24);
const b64 = (u) => Buffer.from(u).toString('base64');
const says = (m) => fake.o.onMessage(`pp/v1/d/${PH}/from/${PC}/ctl`, JSON.stringify(sealMessage({ id: PC, agreePriv: ck.privateKey }, { id: PH, agreePub: pk.publicKey }, { schema: 1, created_at: new Date().toISOString(), ...m, device_id: PC }, { now: Date.now(), ttlMs: 600_000 })));
const nav = { navigate() {}, push() {}, goBack() {}, setOptions() {}, setParams() {}, addListener: () => () => {}, getState: () => ({ routes: [] }), isFocused: () => true, canGoBack: () => true, popToTop() {}, replace() {}, dispatch() {}, getParent: () => nav };
const el = (C, params = {}) => <ThemeProvider><SessionProvider><ConfirmHost><C navigation={nav} route={{ params, name: 'x', key: 'x' }} /></ConfirmHost></SessionProvider></ThemeProvider>;
const bad = new Map();
const note = (where, e) => { const k = where.split(' ')[0] + '：' + String(e?.message ?? e).slice(0, 300); if (!bad.has(k)) bad.set(k, { n: 0, where, stack: String(e?.stack ?? '').split('\n').slice(1, 7).join('\n') }); bad.get(k).n++; };
let drawn = 0;
const rest = () => new Promise((f) => setTimeout(f, 0));
const cost = new Map(); const took = (w, t) => { const k = w.split(' ').slice(0, 2).join(' '); const c = cost.get(k) ?? [0, 0, 0]; const d = Date.now() - t; cost.set(k, [c[0] + d, c[1] + 1, Math.max(c[2], d)]); };
async function open(where, C, params) { drawn++; const t = Date.now(); try { return await open0(where, C, params); } finally { took(where, t); } }
async function open0(where, C, params) { let r = null; try { await act(async () => { r = create(el(C, params)); }); } catch (e) { note(where, e); } return r; }
async function close(where, r) { if (r) try { await act(async () => r.unmount()); } catch (e) { note(where + ' close', e); } }
async function draw(where, C, params, then) { const r = await open(where, C, params); if (then) try { await act(async () => then()); await act(rest); } catch (e) { note(where + ' data arrived', e); } await close(where, r); }
const TABS = [['Home', PaneScreen], ['Today', TodayScreen], ['Tasks', TasksScreen], ['Me', MeScreen], ['Auto-allow', AutoScreen], ['Activity log', LogScreen], ['Usage', UsageScreen], ['New task', NewTaskScreen]];

async function round(seed) {
  const r = D.rng(seed); const N = 20 + r.n(300), C = r.n(14); let v = 1; const epoch = 'e' + seed;
  const tasks = Array.from({ length: N }, (_, i) => D.task(r, i)), cards = Array.from({ length: C }, (_, i) => D.card(r, i, N));
  const tabs = []; for (const [n, S] of TABS) tabs.push([n, await open(n + ' open-waiting-for-data', S)]);
  const tell = async (m) => { const t = Date.now(); try { await act(async () => says(m)); } catch (e) { note(`received ${m.type}`, e); } took('received ' + m.type, t); };
  // Deltas arrive first when there is no ledger (the case where the ledger is too large to get in full)
  if (seed % 2) for (let i = 0; i < 12; i++) await tell({ type: 'ledger.patch', epoch, base_version: 900 + i, version: 901 + i, ops: [{ op: 'upsert', coll: 'tasks', item: tasks[i] }] });
  await tell({ type: 'ledger.snapshot', epoch, version: v, computer: r.p(0.9) ? D.computer(r) : null, cards, tasks: tasks.slice(0, 20), projects: r.p(0.9) ? D.projects(r) : undefined, more: N - 20 });
  await tell({ type: 'ledger.more', epoch, version: v, seq: 0, last: true, tasks: tasks.slice(20) });
  for (const m of D.others(r)) await tell(m);
  for (const range of ['week', 'month']) await tell({ type: 'usage', ...fakeUsage(r.of(['study', 'office', 'empty', 'unpriced']), Date.now(), range) });
  // With the page open, data keeps changing: cards come and go, tasks disappear, the computer's quota changes
  for (let i = 0; i < 40; i++) {
    const ops = Array.from({ length: 1 + r.n(4) }, () => r.n(6) === 0 ? { op: 'remove', coll: 'tasks', id: `t_${r.n(N)}` } : r.n(3) === 0 ? { op: 'remove', coll: 'cards', id: `c_${r.n(C + 10)}`, reason: r.of(['answered_on_pc', 'answered_on_phone', 'answered_by_other_phone', 'expired', 'window_gone', undefined]) } : r.n(2) ? { op: 'upsert', coll: 'cards', item: D.card(r, r.n(C + 10), N) } : r.n(5) ? { op: 'upsert', coll: 'tasks', item: D.task(r, r.n(N)) } : { op: 'set', coll: 'computer', item: D.computer(r) });
    await tell({ type: 'ledger.patch', epoch, base_version: v, version: v + 1, ops }); v++;
    if (i % 8 === 0) { const t = tabs[r.n(tabs.length)]; await close(t[0], t[1]); t[1] = await open(t[0] + ' switching-around', TABS.find((x) => x[0] === t[0])[1]); }
    if (i === 20) for (const m of D.others(r)) await tell(m);
  }
  for (const [n, x] of tabs) await close(n, x);
  const s = syncSnapshot(), L = s.ledger; if (!L) throw new Error('did not get the ledger'); const pc = s.computers[0].pc;
  for (const [n, S] of [['Stuck', StuckScreen], ['Ignored', HiddenTasksScreen], ['Repeating', RepeatTasksScreen], ['Projects', ProjectsScreen], ['Settings', SettingsScreen], ['Usage how', UsageHowScreen], ['Suggestion source', DailySourceScreen]]) await draw(n, S, { pc });
  for (const p of (L.projects ?? []).slice(0, 2)) { await draw('Project page', ProjectScreen, { project: p.name, pc }); await draw('Rules', RulesScreen, { project: p.name, projectId: p.id }); await draw('New task', NewTaskScreen, { projectId: p.id }); }
  for (const range of ['week', 'month']) await draw('Usage task table', UsageTasksScreen, { pc, range });
  await draw('Usage month', UsageMonthScreen, { pc }); await draw('Usage computer', UsagePcScreen, { pc }); await draw('Usage single task', UsageTaskScreen, { pc, taskId: 't_1' });
  for (const period of ['day', 'week', 'all']) for (const kind of ['done', 'merges', 'releases', 'files', 'commands', 'claude', 'auto', 'phone', 'usage']) await draw('Recap', RecapListScreen, { period, kind });
  for (let i = 0; i < 3; i++) { await draw('Suggestion', SuggestionScreen, { itemId: `s${i}`, n: i }); await draw('Revisit', RevisitScreen, { itemId: `r${i}` }); }
  for (const c of L.cards.filter((x) => x.kind === 'release')) await draw('Release', ReleaseScreen, { cardId: c.id });
  const ids = [...new Set([...L.cards.map((c) => c.task_id), ...L.tasks.slice(0, 10).map((t) => t.id)])];
  for (const id of ids) { const raw = id.split(':').pop(); await draw('Task detail', TaskDetailScreen, { id }, () => { says(D.detail(r, L.tasks[0] && id.includes('t_') ? 't_' + id.split('t_')[1] : raw)); }); await draw('Task detail', TaskDetailScreen, { id }); await draw('Recap task', RecapTaskScreen, { id: 't_1', name: 'x' }); await draw('Changes', DiffScreen, { id, taskId: id, name: 'x' }, () => says(D.diff(r, 't_' + id.split('t_')[1]))); }
}
async function main() {
  startSync({ url: 'x', phone: { id: PH, username: 'u', password: 'p', agree_priv: b64(pk.privateKey), agree_pub: b64(pk.publicKey) }, pcs: [{ id: PC, agree_pub: b64(ck.publicKey), label: 'Mac' }] });
  fake.o.onStatus(true); await startLiveActivity();
  for (const [n, S] of TABS) await draw(n + ' no data', S);
  const rounds = globalThis.ROUNDS ?? 3; for (let i = 1; i <= rounds; i++) { try { await round(i); } catch (e) { note('round ' + i, e); } }
  say(`drew ${drawn} times, ${bad.size} kinds of errors`); for (const [k, x] of bad) say(`✗ ${k}(${x.n} times, ${x.where})\n${x.stack}`);
  say('Slowest: ' + [...cost].sort((a, b) => b[1][0] - a[1][0]).slice(0, 12).map(([k, c]) => `${k} total ${c[0]}ms/${c[1]} times/longest ${c[2]}`).join('; '));
  const w = [...globalThis.warns].filter(([k]) => /unique "key"|Maximum update|change in the order of Hooks|NaN|not wrapped/.test(k)); for (const [k, n] of w.slice(0, 12)) say(`warning ${n}× ${k}`);
  throw bad.size ? 'RENDER FAILED' : 'RENDER OK';
}
const t0 = Date.now();
main().catch((e) => { say(`took ${Math.round((Date.now() - t0) / 1000)} s`); say(String(e), e?.stack ?? ""); });
