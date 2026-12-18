// Pure logic of the project's auto-approve rules page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addResult, recentCommands, rulesOf } from './rulesModel.ts';
import type { AutoItem, Card, Task } from '../../sync/ledger.ts';

const task = (id: string, project: string): Task => ({ id, name: id, project, stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '2026-11-11T08:00:00Z' });
const auto = (over: Partial<AutoItem>): AutoItem => ({ id: 'a', at: '2026-11-11T08:00:00Z', verdict: 'allow', command: 'npm test', project: 'couchship', ...over });
const card = (over: Record<string, unknown>): Card => ({ id: 'c', kind: 'permission', task_id: 't1', since: '2026-11-11T09:00:00Z', choices: ['allow', 'deny'], command: 'pnpm build', ...over }) as Card;

test('RU1 recently used commands: this project\'s, newest first, deduplicated, at most 10', () => {
  const tasks = [task('t1', 'couchship'), task('t2', 'site')];
  const items = [
    auto({ id: 'a1', at: '2026-11-11T07:00:00Z', command: 'npm test' }),
    auto({ id: 'a2', at: '2026-11-11T08:30:00Z', command: 'git status' }),
    auto({ id: 'a3', at: '2026-11-11T08:40:00Z', command: 'npm test' }),
    auto({ id: 'a4', at: '2026-11-11T08:50:00Z', command: 'ls', project: 'site' }),
  ];
  const cards = [card({ id: 'c1', task_id: 't1', since: '2026-11-11T09:00:00Z', command: 'pnpm build' }), card({ id: 'c2', task_id: 't2', command: 'rm -rf dist' })];
  assert.deepEqual(recentCommands({ items, cards, tasks, project: 'couchship' }), ['pnpm build', 'npm test', 'git status']);
  const many = Array.from({ length: 15 }, (_, i) => auto({ id: `m${i}`, at: `2026-11-11T08:${String(i).padStart(2, '0')}:00Z`, command: `cmd ${i}` }));
  const r = recentCommands({ items: many, cards: [], tasks, project: 'couchship' });
  assert.equal(r.length, 10);
  assert.equal(r[0], 'cmd 14');
});

test('RU2 cards that are not commands (file edits, web reads, etc.) do not count; whitespace around a command is trimmed, empty ones are dropped', () => {
  const tasks = [task('t1', 'couchship')];
  const cards = [card({ id: 'c1', tool: 'edit', command: undefined, file: 'a.ts' }), card({ id: 'c2', command: '  npm run lint  ' }), card({ id: 'c3', command: '   ' })];
  assert.deepEqual(recentCommands({ items: [], cards, tasks, project: 'couchship' }), ['npm run lint']);
});

test('RU3 result of adding a rule: added / hit an "always asks you" item with the reason / not added / sending / not delivered', () => {
  assert.deepEqual(addResult(undefined), { kind: 'idle' });
  assert.deepEqual(addResult({ kind: 'sending', tries: 1 }), { kind: 'sending' });
  assert.deepEqual(addResult({ kind: 'acked' }), { kind: 'sending' });
  assert.deepEqual(addResult({ kind: 'done', result: { type: 'auto.result', outcome: 'applied' } }), { kind: 'applied' });
  assert.deepEqual(addResult({ kind: 'done', result: { type: 'auto.result', outcome: 'hits_baseline', rule: 'force push' } }), { kind: 'baseline', rule: 'force push' });
  assert.deepEqual(addResult({ kind: 'done', result: { type: 'auto.result', outcome: 'hits_baseline' } }), { kind: 'baseline', rule: null });
  assert.deepEqual(addResult({ kind: 'done', result: { type: 'auto.result', outcome: 'failed' } }), { kind: 'failed' });
  assert.deepEqual(addResult({ kind: 'expired' }), { kind: 'unsent' });
});

test('RU4 two PCs connected: the project name carries no PC name, log and cards are matched by the original name', () => {
  const tasks = [task('t1', 'couchship')];
  const items = [auto({ id: 'a1', project: 'couchship', command: 'npm test' })];
  const cards = [card({ id: 'c1', task_id: 't1', command: 'pnpm build' })];
  assert.deepEqual(recentCommands({ items, cards, tasks, project: 'couchship' }), ['pnpm build', 'npm test']);
});

test('RU5 B8: the rule list the PC returns, this project\'s first; a too-broad rule returns too_broad with its own message', () => {
  const rules = [
    { id: 'r_1', project_id: 'p1', kind: 'allow' as const, pattern: 'npm test' },
    { id: 'r_2', project_id: 'p2', kind: 'deny' as const, pattern: 'npm publish' },
    { id: 'r_3', project_id: 'p1', kind: 'deny' as const, pattern: 'git push' },
  ];
  assert.deepEqual(rulesOf(rules, 'p1').map((r) => r.id), ['r_1', 'r_3']);
  assert.deepEqual(rulesOf(undefined, 'p1'), []);
  const st = (outcome: string) => ({ kind: 'done', result: { outcome } }) as never;
  assert.deepEqual(addResult(st('too_broad')), { kind: 'tooBroad' });
});
