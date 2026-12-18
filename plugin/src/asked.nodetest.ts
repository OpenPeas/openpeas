// Questions and permissions handed back to the window, answered from the phone.
// The window's own dialog pops up inside the tool call; once the plugin's tool.call hook returns first,
// the dialog closes (measured).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGAIN, Asked } from './asked.ts'

const Q = { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }] }

test('AS1 a question: the answer is the result of this tool call, with the original question', async () => {
  const a = new Asked()
  const call = a.begin('t1', 'AskUserQuestion', Q)
  a.raised('c1', 'AskUserQuestion', { questions: Q.questions })
  const d = { behavior: 'allow' as const, updatedInput: { answers: { 'Which colour?': 'Green' } } }
  assert.deepEqual(a.answer('c1', d), { outcome: 'answered' })
  assert.deepEqual(await call.given, { result: { questions: Q.questions, answers: { 'Which colour?': 'Green' } } })
  assert.deepEqual(a.answer('c1', d), { outcome: 'unknown_card' }, 'answered only once')
})

test('AS2 a command: allow does not run it here but tells Claude to try the same again (the old dialog stays until the command finishes, and tapping again would run it twice); deny carries the person\'s own words', async () => {
  const a = new Asked()
  const one = a.begin('t1', 'Bash', { command: 'npm test' })
  a.raised('c1', 'Bash', { command: 'npm test' })
  assert.deepEqual(a.answer('c1', { behavior: 'allow' }), { outcome: 'answered' })
  assert.deepEqual(await one.given, { deny: AGAIN })
  const two = a.begin('t2', 'Bash', { command: 'npm test' })
  a.raised('c2', 'Bash', { command: 'npm test' })
  a.answer('c2', { behavior: 'deny', message: 'no' })
  assert.deepEqual(await two.given, { deny: 'no' })
})

test('AS3 already answered on the computer (that call ended): do nothing', () => {
  const a = new Asked()
  const call = a.begin('t1', 'AskUserQuestion', Q)
  a.raised('c1', 'AskUserQuestion', Q)
  call.done()
  assert.notEqual(a.answer('c1', { behavior: 'allow', updatedInput: { answers: {} } }).outcome, 'answered')
})

test('AS4 several at once: only the matching one is answered; subtask and main loop are kept apart', async () => {
  const a = new Asked()
  let wrong = false
  for (const [id, cmd, agent] of [
    ['t1', 'one', undefined],
    ['t3', 'two', 'agent'],
  ] as const)
    void a.begin(id, 'Bash', { command: cmd }, agent).given.then(() => {
      wrong = true
    })
  const two = a.begin('t2', 'Bash', { command: 'two' })
  a.raised('c2', 'Bash', { command: 'two' })
  a.answer('c2', { behavior: 'deny', message: 'x' })
  assert.deepEqual(await two.given, { deny: 'x' })
  assert.equal(wrong, false)
})

test('AS5 an unreadable answer or a card this plugin did not raise: the dialog is left alone', () => {
  const a = new Asked()
  a.begin('t1', 'AskUserQuestion', Q)
  a.raised('c1', 'AskUserQuestion', Q)
  assert.equal(a.answer('c1', { behavior: 'allow' }).outcome, 'failed')
  assert.equal(a.answer('c9', { behavior: 'allow' }).outcome, 'unknown_card')
})

test('AS6 another hook rewrote the input: only one call of the same tool is waiting, so it is that one', async () => {
  const a = new Asked()
  const call = a.begin('t1', 'Bash', { command: 'npm test' })
  a.raised('c1', 'Bash', { command: 'rtk npm test' })
  assert.equal(a.answer('c1', { behavior: 'allow' }).outcome, 'answered')
  assert.deepEqual(await call.given, { deny: AGAIN })
})

test('AS-OPEN is the dialog still open (used to re-submit a question handed back to the window after the core restarts): a call of the same tool, helper and content that has not finished counts as open; a finished one does not', () => {
  const a = new Asked()
  assert.equal(a.open('AskUserQuestion', Q), false, 'not started yet')
  const call = a.begin('t1', 'AskUserQuestion', Q)
  assert.equal(a.open('AskUserQuestion', { questions: Q.questions }), true)
  assert.equal(a.open('AskUserQuestion', Q, 'helper-1'), false, 'a helper one does not count')
  assert.equal(a.open('Bash', { command: 'ls' }), false, 'another tool does not count')
  call.done()
  assert.equal(a.open('AskUserQuestion', Q), false, 'call finished')
})
