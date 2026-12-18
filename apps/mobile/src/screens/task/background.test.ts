// Work left in the background says clearly which one
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { backgroundLine, pieceLabel, stoppable } from './background.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const mk = (dict: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const get = (k: string) => k.split('.').reduce((o: any, x) => o?.[x], dict);
  const v = (opts.count === 1 ? get(`${key}_one`) : undefined) ?? get(key);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = mk(load('en'));

test('BG1 by kind: background command, helper, watching, a workflow; the description uses the window\'s plain-language line', () => {
  assert.equal(pieceLabel({ kind: 'shell', what: 'run all tests' }, tr), 'Background command: run all tests');
  assert.equal(pieceLabel({ kind: 'subagent', what: 'sync docs' }, tr), 'Helper working on: sync docs');
  assert.equal(pieceLabel({ kind: 'monitor', what: 'build log' }, tr), 'Watching: build log');
  assert.equal(pieceLabel({ kind: 'workflow', what: 'release' }, tr), 'Workflow running: release');
  assert.equal(pieceLabel({ kind: 'shell', what: null }, tr), 'A command is running in the background');
  assert.equal(pieceLabel({ kind: 'something_new', what: 'other' }, tr), 'In the background: other');
});

test('BG2 the kind that watches a published web page: writes "watching a web page for changes", not the raw text it reported', () => {
  assert.equal(pieceLabel({ kind: 'artifact_live_subscribe', what: 'wss://…' }, tr), 'Watching a web page for changes');
  assert.equal(pieceLabel({ kind: 'live', what: null }, tr), 'Watching a web page for changes');
});

test('BG3 the line: one item writes that item; several write the count plus the first; old backgrounds without per-item info stay as before', () => {
  assert.equal(backgroundLine({ n: 1, items: [{ id: 'b1', kind: 'shell', what: 'run all tests' }] }, tr), 'Background command: run all tests');
  assert.equal(
    backgroundLine({ n: 3, items: [{ id: 'b1', kind: 'subagent', what: 'sync docs' }, { id: 'b2', kind: 'shell', what: 'build' }] }, tr),
    '3 things in the background · Helper working on: sync docs',
  );
  assert.equal(backgroundLine({ n: 2, what: 'xcodebuild' }, tr), 'Working · background');
  assert.equal(backgroundLine(null, tr), '');
});

test('BG4 only numbered ones can be stopped one by one', () => {
  assert.deepEqual(
    stoppable({ n: 2, items: [{ id: 'b1', kind: 'shell' }, { kind: 'shell' }] }).map((p) => p.id),
    ['b1'],
  );
  assert.deepEqual(stoppable(undefined), []);
});

test('BG5 English has wording for both several and one', () => {
  const en = mk(load('en'));
  assert.match(backgroundLine({ n: 2, items: [{ id: 'a', kind: 'shell', what: 'tests' }] }, en), /^2 things in the background · Background command: tests$/);
});
