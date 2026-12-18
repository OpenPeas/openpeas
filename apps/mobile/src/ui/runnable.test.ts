// Which code carries "Run", and what a tap runs. The examples are shared with Mac (docs/protocol/samples/runnable/cases.json).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from './md.ts';
import { runnableBlock, runnableIn, runnableInline, runPlan } from './runnable.ts';

type Cases = { blocks: { lang: string; text: string; run: string | null }[]; inline: { text: string; run: string | null }[]; messages: { text: string; run: string[] }[] };
const cases: Cases = JSON.parse(readFileSync(new URL('../../../../docs/protocol/samples/runnable/cases.json', import.meta.url), 'utf8'));

test('RN1 code block: one marked as a command and only one line carries it; several lines, unmarked, or marked as something else do not; "! command" always carries it whether marked or not, and runs the command after the exclamation mark', () => {
  for (const c of cases.blocks) assert.equal(runnableBlock(c.lang, c.text), c.run, JSON.stringify(c));
});

test('RN2 inline code: only one written as "! command" carries it', () => {
  for (const c of cases.inline) assert.equal(runnableInline(c.text), c.run, JSON.stringify(c));
});

test('RN3 the language marker of a code block is kept when laying out, and the check uses it', () => {
  const b = parse('Run this:\n\n```bash\nnpm test\n```\n\n```\nnpm test\n```');
  const codes = b.filter((x) => x.kind === 'code');
  assert.deepEqual(codes, [
    { kind: 'code', text: 'npm test', lang: 'bash' },
    { kind: 'code', text: 'npm test' },
  ]);
  assert.equal(runnableBlock(codes[0].kind === 'code' ? codes[0].lang : undefined, 'npm test'), 'npm test');
});

test('RN4 within one reply: paragraphs, headings, lists, quotes, tables and code blocks all count, the same command carries only one button, at the place where it first appears', () => {
  for (const c of cases.messages) assert.deepEqual(runnableIn(parse(c.text)), c.run, c.text);
});

test('RN5 work out first which one each place carries: by position, the same command only at the earliest position; the same result however many times it is computed', () => {
  const blocks = parse(
    'Run `! npm test`.\n\n```bash\nnpm test\n```\n\n> or `!make lint`\n\n| step | how |\n|---|---|\n| a | `! npm test` |\n| b | `!make check now` |',
  );
  const plan = runPlan(blocks);
  assert.deepEqual([...plan.entries()], [
    ['0:1', 'npm test'],
    ['2:1', 'make lint'],
    ['3:r1:c1:0', 'make check now'],
  ]);
  assert.deepEqual([...runPlan(blocks).entries()], [...plan.entries()], 'same result when computed again');
  assert.deepEqual(runnableIn(blocks), ['npm test', 'make lint', 'make check now']);
});
