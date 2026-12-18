// The small first-screen slice: save, load, unknown version, after sign-out; the home screen drawn from the picked part matches the full one;
// it never rolls back when the full copy is older; when the launch screen may close. Data is fabricated (fakeCache.ts), not a real ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils';
import { CACHE_V, clearAllCache, FIRST_V, loadCache, loadFirst, pruneCache, saveCache, saveFirst, type FirstCache } from './cache.ts';
import { FIRST_CARDS, FIRST_MAX, firstScreen, launchWait, overlayFirst, pickShown, trimLedger } from './firstScreen.ts';
import { fakeCache } from './fakeCache.ts';
import type { Card, Ledger, Task } from './ledger.ts';
import { aboveIds, homeRecent, homeRunning } from '../screens/pane/home.ts';
import { laterCards, laterWindows, waitingCards, waitingCount, waitingInWindow } from '../screens/pane/model.ts';
import { splitParents } from '../screens/tasks/split.ts';

const NOW = Date.parse('2026-12-07T15:30:00');
const memStore = () => {
  const data = new Map<string, string>();
  return { data, get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: string) => void data.set(k, v), remove: async (ks: string[]) => ks.forEach((k) => data.delete(k)), keys: async () => [...data.keys()] };
};
const tr = (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`;
const utf8 = (s: string) => new TextEncoder().encode(s).length;

test('first-screen slice: saved then loaded back identical; only ciphertext on disk; one per computer', async () => {
  const key = randomBytes(32);
  const store = memStore();
  const c = fakeCache({ tasks: 300, now: NOW });
  const first = firstScreen(c.ledger, c.daily, c.lastSeen, NOW);
  assert.equal(await saveFirst(store, key, 'd_pc', first), true);
  assert.deepEqual(await loadFirst(store, key, 'd_pc'), first);
  const raw = [...store.data.values()].join('');
  assert.ok(!raw.includes('Task card design') && !raw.includes('message-click'), 'plaintext is not written to disk');
  assert.equal(await loadFirst(store, key, 'd_other'), null, 'other computers have none');
  // Saved in chunks with rests (does not block taps while the app is open); loads back identical; stopping midway writes nothing
  const store2 = memStore();
  let rests = 0;
  assert.equal(await saveFirst(store2, key, 'd_pc', first, { pause: async () => void rests++ }), true);
  assert.ok(rests > 0, 'really was chunked');
  assert.deepEqual(await loadFirst(store2, key, 'd_pc'), first);
  const store3 = memStore();
  assert.equal(await saveFirst(store3, key, 'd_pc', first, { stop: () => true }), false);
  assert.equal(store3.data.size, 0);
});

test('first-screen slice: unknown version, changed key, tampered, passed off as another computer\'s, wrong shape are all treated as absent', async () => {
  const key = randomBytes(32);
  const c = fakeCache({ tasks: 50, now: NOW });
  const first = firstScreen(c.ledger, c.daily, c.lastSeen, NOW);
  // Saved by a later version: this version does not recognize it
  const newer = memStore();
  await saveFirst(newer, key, 'd_pc', { ...first, v: FIRST_V + 1 });
  assert.equal(await loadFirst(newer, key, 'd_pc'), null);
  // Key changed (a new key is generated after sign-out)
  const store = memStore();
  await saveFirst(store, key, 'd_pc', first);
  assert.equal(await loadFirst(store, randomBytes(32), 'd_pc'), null);
  // One character tampered with
  const k = [...store.data.keys()][0];
  const text = store.data.get(k)!;
  const at = text.length - 20;
  store.data.set(k, text.slice(0, at) + (text[at] === 'A' ? 'B' : 'A') + text.slice(at + 1));
  assert.equal(await loadFirst(store, key, 'd_pc'), null);
  // Move this computer's slice under another computer
  store.data.set(k.replace('d_pc', 'd_other'), text);
  assert.equal(await loadFirst(store, key, 'd_other'), null);
  // Put the full-copy format into this slot (mixed with another copy)
  const mixed = memStore();
  await saveCache(mixed, key, 'd_pc', { v: CACHE_V, ...c });
  mixed.data.set(k, mixed.data.get('pp.cache.d_pc')!);
  assert.equal(await loadFirst(mixed, key, 'd_pc'), null);
  // Malformed ledger
  const bad = memStore();
  await saveFirst(bad, key, 'd_pc', { ...first, ledger: { epoch: 'e', version: 3 } as unknown as Ledger });
  assert.equal(await loadFirst(bad, key, 'd_pc'), null);
  // Before the app closed it saw offline and the server's last-online time: stored together, next launch writes by it first
  const off = memStore();
  await saveFirst(off, key, 'd_pc', { ...first, off: true, seen: NOW - 3600_000 });
  assert.deepEqual(await loadFirst(off, key, 'd_pc'), { ...first, off: true, seen: NOW - 3600_000 });
  // Without a ledger (only the daily suggestion stored) it still loads
  const none = memStore();
  await saveFirst(none, key, 'd_pc', firstScreen(null, c.daily, 7, NOW));
  assert.deepEqual(await loadFirst(none, key, 'd_pc'), { v: FIRST_V, at: NOW, ledger: null, lastSeen: 7, daily: c.daily } satisfies FirstCache);
});

test('sign-out and removal clear the first-screen slice too; a computer that is no longer connected loses its slice, a connected one keeps it', async () => {
  const key = randomBytes(32);
  const store = memStore();
  const c = fakeCache({ tasks: 20, now: NOW });
  for (const pc of ['d_a', 'd_b']) {
    await saveCache(store, key, pc, { v: CACHE_V, ...c });
    await saveFirst(store, key, pc, firstScreen(c.ledger, c.daily, c.lastSeen, NOW));
  }
  store.data.set('other.setting', 'x');
  await pruneCache(store, ['d_a']);
  assert.ok(await loadFirst(store, key, 'd_a'), 'the still-connected computer keeps its slice (if pruneCache did not recognize this copy, it would be cleared on every launch)');
  assert.ok(await loadCache(store, key, 'd_a', NOW));
  assert.equal(await loadFirst(store, key, 'd_b'), null);
  await clearAllCache(store);
  assert.equal(await loadFirst(store, key, 'd_a'), null);
  assert.deepEqual([...store.data.keys()], ['other.setting'], 'only clears its own');
});

test('the picked part is small, and the home screen drawn from it is identical to one drawn from the full copy (900 tasks)', () => {
  const { ledger } = fakeCache({ tasks: 900, now: NOW });
  const small = trimLedger(ledger, NOW);
  assert.ok(small.tasks.length <= FIRST_MAX + 5, `${small.tasks.length} tasks`);
  assert.ok(utf8(JSON.stringify(small)) < 150_000, `${utf8(JSON.stringify(small))} bytes`);
  assert.ok(utf8(JSON.stringify(small)) < utf8(JSON.stringify(ledger)) / 4);
  assert.equal(small.version, ledger.version);
  assert.equal(small.computer, ledger.computer, 'the quota line at the top');
  assert.equal(small.projects, ledger.projects);
  for (const t of small.tasks) assert.ok(ledger.tasks.includes(t), 'tasks as-is, no fields dropped');

  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  const home = (l: Ledger) => {
    const tasks = l.tasks.filter((t) => !(t as Task & { archived?: boolean }).archived);
    const running = homeRunning(tasks, l.cards, NOW, tr);
    const decide = [...waitingCards(l.cards).map((c) => c.task_id), ...waitingInWindow(l.tasks, l.cards).map((t) => t.id)];
    // Same algorithm as the home screen (home.ts aboveIds): needs you, later (cards plus ones parked waiting in the window), all running (including those inside "N more");
    // The home screen has no "new result" block any more; unseen ones are under "recent tasks"
    const shown = aboveIds(decide, l.tasks, l.cards, ids(running));
    const recent = homeRecent(tasks, l.cards, shown, NOW, tr);
    return {
      waiting: ids(waitingCards(l.cards)),
      later: ids(laterCards(l.cards)),
      inWindow: ids(waitingInWindow(l.tasks, l.cards)),
      laterWin: ids(laterWindows(l.tasks, l.cards)),
      badge: waitingCount(l.tasks, l.cards),
      running: running.map((r) => [r.id, r.status]),
      // "Recent tasks" (10): auto-repeating ones fold into one row showing "ran N times today"; unseen ones show "new result"
      recent: recent.map((r) => [r.id, r.row?.status ?? r.card?.label ?? r.repeat?.line, r.repeat?.usage]),
      parents: [...splitParents(l.tasks)].filter(([id]) => shown.has(id) || recent.some((r) => r.id === id)),
    };
  };
  const [a, b] = [home(ledger), home(small)];
  assert.ok(a.waiting.length > 0 && a.later.length > 0 && a.running.length > 0 && a.recent.length === 10, 'the fabricated data has something in every block');
  assert.ok(a.recent.some((r) => String(r[1]).includes('tasks.stFresh')), 'unseen ones are under "recent tasks"');
  assert.ok(a.recent.some((r) => String(r[0]).startsWith('repeat:')), 'there is the auto-repeating row');
  assert.deepEqual(b, a);
});

test('with very many cards keep the latest; tasks with cards, running, waiting in the window or pinned are never dropped, parent included', () => {
  const { ledger } = fakeCache({ tasks: 400, now: NOW });
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const many: Card[] = Array.from({ length: FIRST_CARDS + 30 }, (_, i) => ({ id: `q${i}`, kind: 'question', task_id: ledger.tasks[300 + (i % 90)].id, question: '?', options: [], since: ago(i) }) as unknown as Card);
  const tasks = ledger.tasks.map((t, i) => (i === 399 ? { ...t, pinned: true } : i === 398 ? ({ ...t, in_window: { since: ago(5) } } as Task) : i === 397 ? { ...t, busy: true, parent: ledger.tasks[396].id } : t));
  const small = trimLedger({ ...ledger, cards: many, tasks, more: 12 }, NOW);
  assert.equal(small.cards.length, FIRST_CARDS);
  assert.deepEqual(small.cards.map((c) => c.id), many.slice(0, FIRST_CARDS).map((c) => c.id), 'the latest ones, order unchanged');
  const got = new Set(small.tasks.map((t) => t.id));
  for (const c of small.cards) assert.ok(got.has(c.task_id), 'every task with a card is present');
  for (const i of [399, 398, 397, 396]) assert.ok(got.has(tasks[i].id), `task ${i}`);
  for (let i = 0; i < 8; i++) assert.ok(got.has(tasks[i].id), 'all running ones are present');
  assert.equal('more' in small, false, 'no "not fully fetched" marker');
  assert.equal(firstScreen({ ...ledger, version: -1 }, [], 0, NOW).ledger, null, 'no ledger is stored when there is none yet');
});

test('which copy the UI reads: the first-screen slice first, yielding when the full copy arrives; never rolls back when the full copy is older, waiting for the computer\'s newer content', () => {
  const { ledger } = fakeCache({ tasks: 200, now: NOW });
  const first = trimLedger(ledger, NOW);
  // First paint on open: only the first-screen slice
  assert.deepEqual(pickShown(null, first), { ledger: first, first, overlay: false });
  assert.deepEqual(pickShown(null, null), { ledger: null, first: null, overlay: false });
  // The full copy loaded, same version: switch to the full copy
  assert.deepEqual(pickShown(ledger, first), { ledger, first: null, overlay: false });
  // Newer content from the computer, or a new generation: both yield
  const newer = { ...ledger, version: ledger.version + 3 };
  assert.equal(pickShown(newer, first).ledger, newer);
  const reborn = { ...ledger, epoch: 'e2', version: 1 };
  assert.deepEqual(pickShown(reborn, first), { ledger: reborn, first: null, overlay: false });

  // The full copy was stored a minute ago (5 versions old): since then a card was answered, one task finished a round and a new task was opened; the first-screen slice has all of that
  const old: Ledger = { ...ledger, version: ledger.version - 5 };
  const doneId = ledger.tasks[0].id;
  const nowTasks = [{ ...ledger.tasks[0], busy: false, unseen: true }, ...ledger.tasks.slice(1), { ...ledger.tasks[1], id: 't-new', name: 'just opened' }];
  const fresh = trimLedger({ ...ledger, cards: ledger.cards.slice(1), tasks: nowTasks, computer: { ...ledger.computer!, today_usd: 301 } }, NOW);
  const p = pickShown(old, fresh);
  assert.equal(p.overlay, true);
  assert.equal(p.first, fresh, 'keep it, waiting for the computer\'s new content');
  const shown = p.ledger!;
  assert.deepEqual(shown.cards.map((c) => c.id), ledger.cards.slice(1).map((c) => c.id), 'the answered card does not come back');
  assert.equal(shown.tasks.find((t) => t.id === doneId)!.busy, false, 'the task uses the newer one');
  assert.ok(shown.tasks.some((t) => t.id === 't-new'), 'tasks opened afterwards are present too');
  assert.equal(shown.tasks.length, old.tasks.length + 1, 'the long tail in the full copy is still there (the task page lists everything)');
  assert.equal(shown.computer!.today_usd, 301);
  assert.equal(shown.version, fresh.version, 'storing the first-screen slice again keeps this newer version');
  assert.deepEqual(overlayFirst(old, fresh), shown);
  // The computer's new content caught up: yield
  const caught = { ...old, version: fresh.version };
  assert.deepEqual(pickShown(caught, fresh), { ledger: caught, first: null, overlay: false });
});

test('when the launch screen closes: close once there is content from last time; also when this device truly has none; otherwise wait up to the limit', () => {
  const pc = (has: boolean, peeked: boolean, loaded: boolean) => ({ has, peeked, loaded });
  const w = (pcs: ReturnType<typeof pc>[], waited = 100) => launchWait({ pcs, waited, maxMs: 2500 });
  assert.equal(w([]), 'wait', 'do not yet know which computer is connected');
  assert.equal(w([pc(false, false, false)]), 'wait', 'the first-screen slice has not been read yet');
  assert.equal(w([pc(true, true, false)]), 'content', 'returning user: the first-screen slice was read, no waiting for the full copy');
  assert.equal(w([pc(false, true, false)]), 'wait', 'no first-screen slice (just upgraded): wait for the full copy');
  assert.equal(w([pc(true, true, true)]), 'content', 'the full copy was read');
  assert.equal(w([pc(false, true, true)]), 'empty', 'this device truly has nothing (just paired, reinstalled): close, home says which step of connecting it is on');
  assert.equal(w([pc(true, true, false), pc(false, false, false)]), 'wait', 'two computers: the other one is not read yet, wait a moment');
  assert.equal(w([pc(true, true, false), pc(false, true, false)]), 'content', 'two computers: show once one has content');
  assert.equal(w([pc(false, true, false)], 2500), 'timeout', 'stop waiting once long enough');
  assert.equal(w([], 2500), 'timeout');
});
