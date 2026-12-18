// The command list that pops up when typing "/" in the input box
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { slashFill, slashMatches as match, slashTyping } from './slashCommands.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const zh = load('zh-CN');
const DESCRIBED = Object.keys(load('en').slash.cmd);
const slashMatches = (d: string, c: Parameters<typeof match>[1]) => match(d, c, DESCRIBED);

// Some of the commands built into Claude Code 2.1.339, in the order it lists them (read 2026-12-08)
const CMDS = [
  { name: 'deep-research' },
  { name: 'design' },
  { name: 'heapdump' },
  { name: 'clear', aliases: ['reset', 'new'] },
  { name: 'color' },
  { name: 'compact' },
  { name: 'context' },
  { name: 'rename', aliases: ['name'] },
  { name: 'usage', aliases: ['cost', 'stats'] },
  { name: 'recap' },
];

test('only pops up when it starts with "/" and no space has been typed yet', () => {
  assert.equal(slashTyping('/'), '');
  assert.equal(slashTyping('/Co'), 'co');
  assert.equal(slashTyping('/compact '), null);
  assert.equal(slashTyping('look /compact'), null);
  assert.equal(slashTyping(''), null);
  assert.equal(slashMatches('hello', CMDS), null);
  assert.equal(slashMatches('/', undefined), null);
  assert.equal(slashMatches('/', []), null);
});

test('just typed "/": common commands with a description come first, at most 6 rows, with a line below saying how many more', () => {
  const m = slashMatches('/', CMDS)!;
  assert.deepEqual(m.rows.map((r) => r.name), ['compact', 'usage', 'context', 'rename', 'recap', 'clear']);
  assert.equal(m.rows.every((r) => r.described), true);
  assert.equal(m.more, 4);
});

test('typing on filters: those whose start matches come first, those containing it in the name after; aliases also match', () => {
  assert.deepEqual(slashMatches('/co', CMDS)!.rows.map((r) => r.name), ['compact', 'usage', 'context', 'color']);
  assert.deepEqual(slashMatches('/cost', CMDS)!.rows.map((r) => r.name), ['usage']);
  assert.deepEqual(slashMatches('/dump', CMDS)!.rows, [{ name: 'heapdump', described: false }]);
  assert.equal(slashMatches('/zzz', CMDS), null);
});

test('tapping fills it into the input box with a trailing space, and the list closes', () => {
  assert.equal(slashFill('rename'), '/rename ');
  assert.equal(slashMatches(slashFill('rename'), CMDS), null);
});

test('every described command has a Chinese description', () => {
  for (const n of ['compact', 'usage', 'context', 'rename', 'recap', 'clear']) assert.ok(zh.slash.cmd[n]);
});
