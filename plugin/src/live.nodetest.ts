// What the request is doing right now:
// Once sent it is "thinking"; once text arrives it is "writing" with how far it got; once a tool call starts it is "tool" with the file or command; the end of a step reports done.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { argOf, LIVE_GAP_MS, LIVE_TEXT, Live, whatOf, whole } from './live.ts'

test('LV1 sent: thinking; the first text is reported at once, later ones only after a while; the end reports done', () => {
  const l = new Live()
  assert.deepEqual(l.start('t1', 0, 1000), { kind: 'live', turn_id: 't1', step: 0, phase: 'thinking' })
  // The thinking has only a signature and no text: still thinking, not reported
  assert.equal(l.chunk('t1', 0, { kind: 'thinking', index: 0, text: '' }, 1100), null)
  assert.equal(l.chunk('t1', 0, { kind: 'engine', ref: 3 }, 1200), null)
  assert.deepEqual(l.chunk('t1', 0, { kind: 'text', index: 1, text: 'First ' }, 5000), {
    kind: 'live',
    turn_id: 't1',
    step: 0,
    phase: 'writing',
    text: 'First ',
  })
  assert.equal(l.chunk('t1', 0, { kind: 'text', index: 1, text: 'look at ' }, 5000 + LIVE_GAP_MS - 1), null)
  assert.deepEqual(l.chunk('t1', 0, { kind: 'text', index: 1, text: 'the code.' }, 5000 + LIVE_GAP_MS), {
    kind: 'live',
    turn_id: 't1',
    step: 0,
    phase: 'writing',
    text: 'First look at the code.',
  })
  assert.deepEqual(l.end('t1', 0, 6000), { kind: 'live', turn_id: 't1', step: 0, phase: 'done' })
  assert.equal(l.end('t1', 0, 6001), null)
  // Chunks after the end are not reported any more
  assert.equal(l.chunk('t1', 0, { kind: 'text', index: 1, text: 'x' }, 9000), null)
})

test('LV2 tool call: the tool name is reported first, and the file name read from the arguments is reported at once; blank-only text does not count as writing', () => {
  const l = new Live()
  l.start('t2', 3, 0)
  assert.equal(l.chunk('t2', 3, { kind: 'text', index: 0, text: '\n ' }, 10), null)
  assert.deepEqual(l.chunk('t2', 3, { kind: 'tool', index: 1, id: 'c1', name: 'Edit' }, 20), {
    kind: 'live',
    turn_id: 't2',
    step: 3,
    phase: 'tool',
    tool: 'Edit',
  })
  assert.equal(l.chunk('t2', 3, { kind: 'input', index: 1, json: '{"file_path": "/work/a/pro' }, 30)?.what, 'pro')
  // The path is still growing: report again after a while
  assert.equal(l.chunk('t2', 3, { kind: 'input', index: 1, json: 'j/src/app.ts", "old_' }, 40), null)
  assert.equal(l.chunk('t2', 3, { kind: 'input', index: 1, json: 'string": "a' }, 40 + LIVE_GAP_MS)?.what, 'app.ts')
  // Arguments of other blocks do not count
  assert.equal(l.chunk('t2', 3, { kind: 'input', index: 2, json: '{"file_path":"/x/y.ts"}' }, 2000), null)
})

test('LV3 a very long text sends only the first LIVE_TEXT characters and is marked cut; paragraphs are separated by a blank line', () => {
  const l = new Live(0)
  l.start('t3', 0, 0)
  l.chunk('t3', 0, { kind: 'text', index: 0, text: 'Part one' }, 1)
  assert.equal(l.chunk('t3', 0, { kind: 'text', index: 2, text: 'Part two' }, 2)?.text, 'Part one\n\nPart two')
  const big = l.chunk('t3', 0, { kind: 'text', index: 2, text: 'x'.repeat(LIVE_TEXT) }, 3)
  assert.equal(big?.text?.length, LIVE_TEXT)
  assert.equal(big?.cut, true)
  // After the cut, more text sends the same thing: not reported again
  assert.equal(l.chunk('t3', 0, { kind: 'text', index: 2, text: 'y' }, 4), null)
})

test('LV4 file, command, search read from the arguments: only the first line is taken, escapes are decoded, a half escape is dropped', () => {
  assert.equal(argOf('{"command": "git log --oneline\\nls"', ['command']), 'git log --oneline')
  assert.equal(argOf('{"command": "echo \\"hi\\" \\u00e9', ['command']), 'echo "hi" é')
  assert.equal(argOf('{"command": "echo \\', ['command']), 'echo')
  assert.equal(argOf('{"command": "echo \\u00', ['command']), 'echo')
  assert.equal(argOf('{"other": 1}', ['command']), undefined)
  assert.equal(whatOf('Bash', '{"command":"npm test","description":"Run the tests"}'), 'Run the tests')
  assert.equal(whatOf('Bash', '{"command":"npm test"'), 'npm test')
  assert.equal(whatOf('Write', '{"file_path":"/a/b/README.md","content":"..."}'), 'README.md')
  assert.equal(whatOf('Grep', '{"pattern":"heartbeat"}'), 'heartbeat')
  assert.equal(whatOf('Agent', '{"description":"look at code","prompt":"..."}'), 'look at code')
  assert.equal(whatOf('mcp__x__y', '{"a":"b"}'), undefined)
  assert.equal(whatOf('Bash', `{"command":"${'a'.repeat(300)}"}`)?.length, 201)
})

// A half emoji got into an event, and the background on the computer drops the whole batch as unreadable, and the sentence in the same batch with it.
const halves = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

test('LV5 cut and not-yet-complete arguments never keep half a character', () => {
  assert.equal(whole('x\uD83D'), 'x')
  assert.equal(whole('\uDE00x'), 'x')
  assert.equal(whole('x😀'), 'x😀')
  // Cut right in the middle of an emoji
  const l = new Live(0)
  l.start('t5', 0, 0)
  const ev = l.chunk('t5', 0, { kind: 'text', index: 0, text: `${'x'.repeat(LIVE_TEXT - 1)}😀and more` }, 1)
  assert.equal(ev?.cut, true)
  assert.equal(halves(ev?.text ?? ''), false)
  assert.equal(ev?.text?.length, LIVE_TEXT - 1)
  // The emoji in the arguments has only half arrived (\ud83d is there, \ude00 is not yet)
  const what = argOf('{"command": "echo \\ud83d', ['command'])
  assert.equal(what, 'echo')
  // The command is cut to 200 characters, right in the middle of an emoji
  const cut = argOf(`{"command": "${'a'.repeat(199)}😀b"}`, ['command'])
  assert.equal(halves(cut ?? ''), false)
  // Every one survives a strict encoding round trip unchanged
  for (const s of [ev?.text ?? '', what ?? '', cut ?? ''])
    assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(s)), s)
})

test('LV6 resending the same step still reports thinking; for one pushed out by a later request, late chunks and the end are not reported', () => {
  const l = new Live()
  assert.equal(l.start('t6', 0, 0).phase, 'thinking')
  // Retry before any text came: still one "thinking", not empty
  assert.deepEqual(l.start('t6', 0, 10), { kind: 'live', turn_id: 't6', step: 0, phase: 'thinking' })
  // The next step has started, the tail of the previous step arrives late
  l.start('t6', 1, 20)
  assert.equal(l.chunk('t6', 0, { kind: 'text', index: 0, text: 'old' }, 30), null)
  assert.equal(l.end('t6', 0, 40), null)
  assert.equal(l.chunk('t6', 1, { kind: 'text', index: 0, text: 'new' }, 50)?.text, 'new')
  assert.deepEqual(l.end('t6', 1, 60), { kind: 'live', turn_id: 't6', step: 1, phase: 'done' })
  // Never started: not reported
  assert.equal(new Live().end('t', 0, 1), null)
})

test('LV7 very large arguments (a whole file) are not kept piling up', () => {
  const l = new Live(0)
  l.start('t7', 0, 0)
  l.chunk('t7', 0, { kind: 'tool', index: 0, id: 'c', name: 'Write' }, 1)
  assert.equal(l.chunk('t7', 0, { kind: 'input', index: 0, json: '{"file_path":"/a/big.txt","content":"' }, 2)?.what, 'big.txt')
  for (let i = 0; i < 200; i++) assert.equal(l.chunk('t7', 0, { kind: 'input', index: 0, json: 'x'.repeat(1024) }, 3 + i), null)
  assert.ok((l as unknown as { json: string }).json.length < 20 * 1024)
})
