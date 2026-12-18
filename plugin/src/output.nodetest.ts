import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandOutputOf, OUTPUT_KEEP, toolOutputEvent } from './output.ts'

test('TO-1 a command run by Bash on the main line: its output is carried as it is', () => {
  assert.deepEqual(toolOutputEvent('Bash', undefined, 'c1', { text: 'ok\n2 passed' }), {
    kind: 'tool_output',
    call_id: 'c1',
    output: 'ok\n2 passed',
  })
})

test('TO-2 run inside a helper, not Bash, without an id, without output: not reported', () => {
  assert.equal(toolOutputEvent('Bash', 'agent-1', 'c1', { text: 'x' }), undefined)
  assert.equal(toolOutputEvent('Read', undefined, 'c1', { text: 'x' }), undefined)
  assert.equal(toolOutputEvent('Bash', undefined, undefined, { text: 'x' }), undefined)
  assert.equal(toolOutputEvent('Bash', undefined, 'c1', { text: '  \n' }), undefined)
})

test('TO-3 when the result has only stdout and stderr, they are joined', () => {
  assert.equal(commandOutputOf({ result: { stdout: 'a', stderr: 'b' } }), 'a\nb')
  assert.equal(commandOutputOf({ result: 'plain' }), 'plain')
  assert.equal(commandOutputOf(null), undefined)
})

test('TO-4 too long: keep the start and the end, a line … in between', () => {
  const long = 'a'.repeat(OUTPUT_KEEP) + 'm'.repeat(10) + 'z'.repeat(OUTPUT_KEEP)
  const out = commandOutputOf({ text: long }) ?? ''
  assert.ok(out.startsWith('a'.repeat(OUTPUT_KEEP) + '\n…\n'))
  assert.ok(out.endsWith('z'.repeat(OUTPUT_KEEP)))
  assert.ok(!out.includes('m'))
})
