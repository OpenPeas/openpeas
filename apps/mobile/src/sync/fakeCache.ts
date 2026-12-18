// A fabricated "locally stored content" copy, with size and shape following a heavy user's: used to measure how long reading the local copy takes when the app opens (render/restore.tsx),
// and also used by tests (firstScreen.test.ts). Not real data: real ledgers and conversations are neither measured nor tested with.
// The shape follows the one in render/speed.tsx: several hundred tasks, most of them the same thing run automatically over and over; a few cards waiting for you; recently viewed conversations are the bulk (up to 30 items, 300 lines each).
import type { Card, DailyBatch, Ledger, Task, TaskDetail } from './ledger.ts';

export type FakeCache = { ledger: Ledger; lastSeen: number; pending: []; usage: Record<string, never>; daily: DailyBatch[]; talks: Record<string, TaskDetail> };

const STAGE = ['doing', 'committed', 'merged', 'no_change', 'merged'] as const;

export function fakeCache(o: { tasks: number; talks?: number; msgs?: number; now: number }): FakeCache {
  const ago = (min: number) => new Date(o.now - min * 60_000).toISOString();
  const task = (i: number, more: Partial<Task> = {}): Task =>
    ({
      id: `t-${i}-0de931abcd`,
      name: `Task card design: quote first, guesses only as hints ${i}`,
      project: `2611${i % 14}-project`,
      branch: `claude/message-click-${i}`,
      stage: STAGE[i % 5],
      busy: i < 8,
      window: i < 40 ? 'open' : 'closed',
      tier: 'ask',
      mode: 'default',
      last_activity: ago(i * 20 + 1),
      started_at: ago(i * 20 + 30),
      last_turn_at: ago(i * 20 + 12),
      committed_at: ago(i * 20 + 9),
      merged_at: i % 5 === 2 ? ago(i * 20 + 3) : null,
      main_branch: 'main',
      commits: i % 5,
      uncommitted: i % 3,
      in_copy: true,
      asked: `In our app, tapping where those messages are takes a very long time to respond ${i}`,
      model: 'claude-opus-5-5',
      model_label: 'Opus 5.5',
      effort: 'medium',
      usage: { tokens: 1_234_567 * i, usd: i * 1.3 },
      windows: [`w-${i}-8f1c2d3e4a5b`],
      turn_since: i < 8 ? ago(20) : null,
      unseen: i >= 8 && i < 14,
      parent: i === 3 ? 't-200-0de931abcd' : null,
      ...more,
    }) as Task;
  // What a heavy user's PC looks like: most are the same thing run automatically over and over (once every fifteen minutes, interleaved with other tasks), folded into one line in the list
  const tasks = Array.from({ length: o.tasks }, (_, i) => (i >= 12 && i % 10 < 6 && i % 5 !== 1 ? task(i, { name: 'Is it still alive? (every 15 minutes)', project: '261105-scheduled', asked: null, stage: 'doing', commits: 0, unseen: true }) : task(i)));
  const cards = [
    ...[20, 21, 22, 23, 24].filter((i) => i < tasks.length).map((i) => ({ id: `c${i}`, kind: 'question', task_id: tasks[i].id, question: 'Commit now and push to main?', text: 'The changes from the two windows were merged together with no conflicts.'.repeat(8), options: [{ id: '1', label: 'Record these changes' }, { id: '2', label: 'Let me look first' }], since: ago(400 + i), ...(i === 24 ? { later: true } : {}) })),
    ...tasks.slice(25, 27).map((t, i) => ({ id: `p${i}`, kind: 'permission', task_id: t.id, title: 'Run a command', command: 'pnpm --filter @pocketpane/mobile test -- src/sync/cache.test.ts', since: ago(30 + i), choices: ['allow', 'always', 'deny'] })),
  ] as unknown as Card[];
  const projects = Array.from({ length: 14 }, (_, i) => ({ id: `p${i}`, name: `2611${i}-project`, path: `~/code/2611${i}-project`, git: true, exists: true, last_used: ago(i * 300) }));
  const ledger: Ledger = { epoch: 'e1', version: 4321, computer: { label: 'Mac', quota: { h5: { pct: 60, reset_at: ago(-60) }, d7: { pct: 70, reset_at: ago(-900) } }, today_tokens: 5e8, today_usd: 300 }, cards, tasks, projects };

  const say = (i: number) => (i % 3 ? `Line ${i}. ` + 'This part says what was changed and why it was changed this way, and how it was tried; which places were not tested and only show up on the phone are all written down too.'.repeat(3 + (i % 7)) : `Line ${i}. Change this spot again: the text is too tight, move the button down.`);
  const talks: Record<string, TaskDetail> = {};
  for (let k = 0; k < (o.talks ?? 0) && k < tasks.length; k++) {
    const n = o.msgs ?? 300;
    talks[tasks[k].id] = {
      task_id: tasks[k].id,
      started_at: ago(900),
      turn_started_at: ago(20),
      changes: { committed: false, files: Array.from({ length: 12 }, (_, j) => ({ path: `apps/mobile/src/screens/pane/a${j}.tsx`, add: 9, del: 3 })) },
      messages: Array.from({ length: n }, (_, i) => ({ who: i % 3 ? 'claude' : 'you', via: 'pc', text: say(i), at: ago(n - i) })) as TaskDetail['messages'],
      commands: Array.from({ length: n }, (_, i) => ({ command: `cd apps/mobile && node --test src/sync/cache.test.ts # ${i}`, at: ago(n - i) })),
      steps: Array.from({ length: n * 2 }, (_, i) => ({ kind: i % 2 ? 'edit' : 'read', file: `apps/mobile/src/screens/pane/a${i % 40}.tsx`, at: ago(n - i / 2) })),
      earlier: 120,
    };
  }
  const daily = [
    {
      batch_id: 'b1',
      revision: 2,
      day: new Date(o.now).toISOString().slice(0, 10),
      status: 'ok',
      valid_until: ago(-600),
      source: { generated_at: ago(300), windows_read: 40, windows_empty: 3 },
      suggestions: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, stable_key: `k${i}`, title: `Merge the pieces left unmerged yesterday ${i}`, why: 'You said yesterday it should go out today; all three windows are done, only your tap is left.'.repeat(2), source_quote: '"Ship it first thing tomorrow morning"' })),
      revisit: [],
    },
  ] as unknown as DailyBatch[];
  return { ledger, lastSeen: o.now - 90_000, pending: [], usage: {}, daily, talks };
}
