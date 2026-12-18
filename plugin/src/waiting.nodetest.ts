// C8 real window (Claude Code 2.1.322): `tool.call` begins before the permission is asked, and when
// the person answers the terminal's own dialog the plugin's PermissionRequest hook is not cancelled.
// So a card still waiting when its tool call ends was answered on the computer. These are the rules
// of which waiting card that is.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Waiting } from './waiting.ts'

test('V1 a tool call ends: only the card of that same tool is released, with the reason "answered on the computer first"', () => {
  const w = new Waiting()
  const bash = w.add('Bash')
  const edit = w.add('Edit')
  w.toolEnded('Bash')
  assert.equal(bash.signal.aborted, true)
  assert.equal(bash.signal.reason, 'tool_started')
  assert.equal(edit.signal.aborted, false, 'the card of another tool is still waiting')
  assert.equal(w.size(), 1)
})

test('V2 the turn ends: all the rest are released, with the reason "this turn ended"', () => {
  const w = new Waiting()
  const a = w.add('Bash')
  const b = w.add('Write')
  w.turnEnded()
  assert.deepEqual([a.signal.reason, b.signal.reason], ['turn_ended', 'turn_ended'])
  assert.equal(w.size(), 0)
})

test('V3 the phone answered (the hook ends by itself): removed from the waiting list, and the tool ending later is not reported either', () => {
  const w = new Waiting()
  const a = w.add('Bash')
  a.done()
  w.toolEnded('Bash')
  assert.equal(a.signal.aborted, false)
  assert.equal(w.size(), 0)
})

// The PermissionRequest input has no tool_use_id (checked in the official type file 2.1.322:
// only tool_name, tool_input, permission_suggestions and the common agent_id), so cards are matched by tool name + sub-task + the raw input.
test('V4 two Bash commands at once: one is allowed by a rule and finishes first, only the card with the same input is withdrawn, the other still waits for the phone', () => {
  const w = new Waiting()
  const slow = w.add('Bash', { command: 'npm publish' })
  w.toolEnded('Bash', { command: 'ls' })
  assert.equal(slow.signal.aborted, false, 'the one that finished is ls; the npm publish waiting for the phone must not be withdrawn')
  w.toolEnded('Bash', { command: 'npm publish' })
  assert.equal(slow.signal.reason, 'tool_started')
  assert.equal(w.size(), 0)
})

test('V5 withdrawn when the raw input is the same, key order does not matter; a sub-task card is not withdrawn by a same-named tool of the main loop', () => {
  const w = new Waiting()
  const a = w.add('Edit', { file_path: '/a', old_string: 'x', new_string: 'y' })
  const b = w.add('Edit', { file_path: '/b', old_string: 'x', new_string: 'y' })
  const sub = w.add('Bash', { command: 'make' }, 'agent_1')
  w.toolEnded('Edit', { new_string: 'y', old_string: 'x', file_path: '/b' })
  assert.deepEqual([a.signal.aborted, b.signal.aborted], [false, true])
  w.toolEnded('Bash', { command: 'make' })
  assert.equal(sub.signal.aborted, false, 'make of the main loop ended; the card in the sub-task is not withdrawn')
  w.toolEnded('Bash', { command: 'make' }, 'agent_1')
  assert.equal(sub.signal.aborted, true)
})

test('V6 the input does not match (the call that ended never issued a card, or its input was rewritten by another hook): none is withdrawn, they stay until the turn ends', () => {
  const w = new Waiting()
  const only = w.add('Bash', { command: 'rm -rf build' })
  w.toolEnded('Bash', { command: 'rm -rf ./build' })
  assert.equal(only.signal.aborted, false, 'even a single card with the same name is not withdrawn: the call that ended may never have issued a card')
  w.turnEnded()
  assert.equal(only.signal.reason, 'turn_ended')
})

test('V9 a tool ends with an error (window stopped, call aborted): reported as cancelled, not as answered on the computer', () => {
  const w = new Waiting()
  const q = w.add('AskUserQuestion', { questions: [] })
  w.toolEnded('AskUserQuestion', { questions: [] }, undefined, true)
  assert.equal(q.signal.reason, 'aborted')
  const b = w.add('Bash', { command: 'ls' })
  w.toolEnded('Bash', { command: 'ls' })
  assert.equal(b.signal.reason, 'tool_started', 'a normal finish is unchanged')
})
