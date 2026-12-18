// "The window asks you" from the desktop app's next-step box (a question like "Has the trash been
// emptied?" asked in the window showed nothing on the phone or the Mac, and it stayed stuck while the
// person was away from the computer).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askEvent, NEXT_STEP_TOOL } from './ask.ts'

test('A1 the next-step box with a question and reply buttons: the question and the buttons\' own text are reported', () => {
  const e = askEvent(
    NEXT_STEP_TOOL,
    { recap: 'The new version is not built yet', ask: 'Has the trash been emptied?', actions: [{ label: 'Emptied, start building' }] },
    undefined,
  )
  assert.deepEqual(e, { kind: 'ask', question: 'Has the trash been emptied?', options: ['Emptied, start building'], recap: 'The new version is not built yet' })
})

test('A2 the desktop app\'s own buttons: commit, open PR and merge are carried in their original places and marked, others are not; an old core still only sees reply buttons', () => {
  const e = askEvent(
    NEXT_STEP_TOOL,
    {
      ask: 'Save a note?',
      actions: [{ action: 'commit', label: 'Commit' }, { label: 'Not now' }, { action: 'archive' }, { action: 'merge' }],
    },
    undefined,
  )
  assert.deepEqual(e?.options, ['Not now'])
  assert.deepEqual(e?.buttons, [{ app: 'commit' }, { label: 'Not now' }, { app: 'merge' }])
  assert.equal(e?.recap, undefined)
  const plain = askEvent(NEXT_STEP_TOOL, { ask: 'Which one?', actions: [{ label: 'a' }] }, undefined)
  assert.equal(plain?.buttons, undefined, 'no extra buttons without the desktop app own')
})

test('A3 a recap with no question, another tool, or one inside a subtask: none reported', () => {
  assert.equal(askEvent(NEXT_STEP_TOOL, { recap: 'done' }, undefined), undefined)
  assert.equal(askEvent(NEXT_STEP_TOOL, { ask: '   ' }, undefined), undefined)
  assert.equal(askEvent('Bash', { ask: 'Want it?' }, undefined), undefined)
  assert.equal(askEvent(NEXT_STEP_TOOL, { ask: 'Want it?' }, 'agent-1'), undefined)
})

test('A4 malformed buttons cause no error: only ones with text are taken, at most 4', () => {
  const e = askEvent(
    NEXT_STEP_TOOL,
    {
      ask: 'Which one?',
      actions: [
        'x',
        null,
        { label: '' },
        { label: 'a' },
        { label: 'b' },
        { label: 'c' },
        { label: 'd' },
        { label: 'e' },
      ],
    },
    undefined,
  )
  assert.deepEqual(e?.options, ['a', 'b', 'c', 'd'])
})

import { ASK_SECTION_ID, ASK_TEXT, ASK_TOOL, ASK_TOOL_SPEC, askToolEvent, withAsk } from './ask.ts'

test('A5 the window registers it itself (terminal windows and ones called back from the background have no next-step box): the question and the replies\' own text, at most 4', () => {
  assert.equal(ASK_TOOL, 'mcp__couchship__ask')
  assert.deepEqual(askToolEvent({ question: ' Merge it? ', replies: ['Merge', ' ', 'Not yet'] }, undefined), {
    kind: 'ask',
    question: 'Merge it?',
    options: ['Merge', 'Not yet'],
  })
  assert.deepEqual(askToolEvent({ question: 'Which?', replies: ['a', 'b', 'c', 'd', 'e'] }, undefined)?.options, [
    'a',
    'b',
    'c',
    'd',
  ])
  assert.equal(askToolEvent({ question: '' }, undefined), undefined)
  assert.equal(askToolEvent({ question: 'Want it?' }, 'agent-1'), undefined, 'one inside a subtask does not count')
  assert.deepEqual(ASK_TOOL_SPEC.inputSchema.required, ['question'])
  assert.equal(ASK_TOOL_SPEC.isDeferred, false, 'listed to the model from the start')
})

test('A6 the note is added only once, at the end, and says to use the next-step box when there is one', () => {
  const once = withAsk([{ id: 'x', text: 'x' }])
  assert.equal(once.at(-1)?.id, ASK_SECTION_ID)
  assert.equal(withAsk(once).length, once.length)
  assert.match(ASK_TEXT, /mcp__ccd_turn__wrap_up/)
  assert.match(ASK_TEXT, /mcp__couchship__ask/)
})
