// What is said in the middle of a turn: in each step's result `answer` is what this step said
// (measured on 2.1.333: the line before a tool call comes with that step, `stopReason` is `tool_use`); the `answer` at the end of a turn
// is the last step's words, and once the last step has reported it, it is not reported again.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notesOf, noteThinking, Said } from './said.ts'

test('SD1 words said before a tool call are marked as mid-turn; the last step is not marked; a step that said nothing is not reported', () => {
  const s = new Said()
  assert.deepEqual(s.step('t1', 0, { answer: 'I will list the folder.', stopReason: 'tool_use' }), {
    kind: 'text',
    turn_id: 't1',
    step: 0,
    mid: true,
    text: 'I will list the folder.',
  })
  assert.equal(s.step('t1', 1, { answer: '', stopReason: 'tool_use' }), null)
  assert.equal(s.step('t1', 2, { answer: '  \n', stopReason: 'tool_use' }), null)
  assert.equal(s.step('t1', 3, { stopReason: 'tool_use' }), null)
  assert.equal(s.step('t1', 4, null), null)
  assert.deepEqual(s.step('t1', 5, { answer: 'There are 2 files.', stopReason: 'end_turn' }), {
    kind: 'text',
    turn_id: 't1',
    step: 5,
    text: 'There are 2 files.',
  })
})

test('SD2 end of a turn: what the last step reported is not reported again; what was never reported (old results have no answer) is reported', () => {
  const s = new Said()
  s.step('t1', 0, { answer: 'Done.', stopReason: 'end_turn' })
  assert.equal(s.complete('t1', 'Done.'), null)
  // No step reported: reported when the turn ends
  assert.deepEqual(s.complete('t2', 'All done.'), { kind: 'text', turn_id: 't2', text: 'All done.' })
  // The last step said something different from the end (the mid-turn line was reported, the last step said nothing): report the one at the end
  s.step('t3', 0, { answer: 'Looking.', stopReason: 'tool_use' })
  assert.deepEqual(s.complete('t3', 'Found it.'), { kind: 'text', turn_id: 't3', text: 'Found it.' })
  assert.equal(s.complete('t4', undefined), null)
  assert.equal(s.complete('t4', ''), null)
})

test('SD3 words reported in the previous turn do not block the same words in the next turn', () => {
  const s = new Said()
  s.step('t1', 0, { answer: 'OK.', stopReason: 'end_turn' })
  assert.equal(s.complete('t1', 'OK.'), null)
  assert.deepEqual(s.complete('t2', 'OK.'), { kind: 'text', turn_id: 't2', text: 'OK.' })
})

// Progress lines: Claude Code's default `updates` display puts the progress lines written for the person in
// thinking blocks (real thinking has no text) and `answer` is empty, so the Mac and phone were missing the line.
test('SD4 text in the thinking stream (progress lines) counts as what this step said, placed before the body; signature blocks without text do not count', () => {
  const notes = new Map<number, string>()
  noteThinking(notes, { kind: 'thinking', index: 0, text: '' })
  noteThinking(notes, { kind: 'thinking', index: 0, text: 'The two old scripts are still running, ' })
  noteThinking(notes, { kind: 'thinking', index: 0, text: 'please run them again.' })
  noteThinking(notes, { kind: 'text', index: 1, text: 'does not count' })
  noteThinking(notes, { kind: 'engine', ref: 3 })
  assert.equal(notesOf(notes), 'The two old scripts are still running, please run them again.')
  assert.equal(notesOf(new Map([[0, '  ']])), '')

  const s = new Said()
  // Only progress lines, then a tool call: reported as mid-turn words
  assert.deepEqual(s.step('t1', 0, { answer: '', stopReason: 'tool_use' }, notesOf(notes)), {
    kind: 'text',
    turn_id: 't1',
    step: 0,
    mid: true,
    text: 'The two old scripts are still running, please run them again.',
  })
  // Both progress lines and body: progress lines first
  assert.deepEqual(s.step('t1', 1, { answer: 'Tell me when it is done.', stopReason: 'end_turn' }, 'Look at the log first.'), {
    kind: 'text',
    turn_id: 't1',
    step: 1,
    text: 'Look at the log first.\n\nTell me when it is done.',
  })
  // The answer at the end of a turn is the last step's body: already reported, not reported again
  assert.equal(s.complete('t1', 'Tell me when it is done.'), null)
  // Thinking without text (real thinking) and no body: not reported
  assert.equal(s.step('t2', 0, { answer: '', stopReason: 'tool_use' }, ''), null)
})
