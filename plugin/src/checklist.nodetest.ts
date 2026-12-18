// The window's own checklist (Claude's window listed 6 steps and CouchShip
// only said "thinking").

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allDoneAtTurnEnd, checklistEvent, NEXT_STEP_BOX, PLAN_TOOL } from './checklist.ts'

test('K1 desktop lists the whole plan: every step\'s own words and status are carried', () => {
  const e = checklistEvent(
    PLAN_TOOL,
    {
      items: [
        { content: 'Work out the CAPTCHA 2.0 integration details and existing dependencies', status: 'completed' },
        { content: 'Backend: CAPTCHA login code sending + human check + close loopholes + tests', status: 'in_progress' },
        { content: 'Website: CAPTCHA login on the sign-in page', status: 'pending' },
      ],
      scope: 'first_task',
    },
    { text: 'Plan shown (3 steps).' },
    undefined,
  )
  assert.deepEqual(e, {
    kind: 'checklist',
    items: [
      { text: 'Work out the CAPTCHA 2.0 integration details and existing dependencies', status: 'completed' },
      { text: 'Backend: CAPTCHA login code sending + human check + close loopholes + tests', status: 'in_progress' },
      { text: 'Website: CAPTCHA login on the sign-in page', status: 'pending' },
    ],
  })
})

test('K2 desktop moves one step on, finishes and starts by number', () => {
  assert.deepEqual(checklistEvent(PLAN_TOOL, { advance: true }, {}, undefined), { kind: 'checklist', advance: true })
  assert.deepEqual(checklistEvent(PLAN_TOOL, { done: [2], start: 4 }, {}, undefined), {
    kind: 'checklist',
    done: [2],
    start: 4,
  })
  assert.equal(checklistEvent(PLAN_TOOL, {}, {}, undefined), undefined, 'nothing changed: not reported')
})

test('K3 the wrap-up "next step" box only reports the wrap-up and does not tick the list directly', () => {
  assert.deepEqual(checklistEvent(NEXT_STEP_BOX, { recap: 'done' }, {}, undefined), {
    kind: 'checklist',
    wrap_up: true,
  })
})

test('K3b the list is ticked only when the turn really ended and no helper runs in the background; a wrap-up midway does not tick it', () => {
  const done = { kind: 'checklist', all_done: true }
  assert.deepEqual(allDoneAtTurnEnd(true, false, []), done, 'wrapped up, turn ended, no helper running')
  assert.deepEqual(allDoneAtTurnEnd(true, false, [{ status: 'completed' }, { status: 'failed' }]), done)
  assert.equal(allDoneAtTurnEnd(true, false, [{ status: 'running' }]), undefined, '4 helpers still running')
  assert.equal(allDoneAtTurnEnd(true, false, [{ status: 'pending' }]), undefined)
  assert.equal(allDoneAtTurnEnd(false, false, []), undefined, 'this turn did not wrap up')
  assert.equal(allDoneAtTurnEnd(true, true, []), undefined, 'a stopped one does not count as done')
})

test('K3c desktop plan: the turn ended normally without a wrap-up call, the step in progress is ticked too (it was done yet stuck at 0/1)', () => {
  const step = { kind: 'checklist', turn_done: true }
  assert.deepEqual(allDoneAtTurnEnd(false, false, [], true), step, 'no wrap-up, turn ended, no helper running')
  assert.deepEqual(allDoneAtTurnEnd(false, false, [{ status: 'completed' }], true), step)
  assert.equal(allDoneAtTurnEnd(false, false, [{ status: 'running' }], true), undefined, 'helper still running')
  assert.equal(allDoneAtTurnEnd(false, true, [], true), undefined, 'a stopped one does not count as done')
  assert.equal(allDoneAtTurnEnd(false, false, [], false), undefined, 'a terminal window marks its own list done; not ticked for it')
  assert.deepEqual(allDoneAtTurnEnd(true, false, [], true), { kind: 'checklist', all_done: true }, 'a wrapped-up one is ticked as before')
})

test('K4 a subtask\'s list and failed calls do not count', () => {
  assert.equal(checklistEvent(PLAN_TOOL, { advance: true }, {}, 'agent-1'), undefined)
  assert.equal(checklistEvent(PLAN_TOOL, { advance: true }, { isError: true }, undefined), undefined)
  assert.equal(checklistEvent('Bash', { command: 'ls' }, {}, undefined), undefined)
})

test('K5 terminal window: create a step (the id is in the result), change status, delete, list the whole thing once', () => {
  assert.deepEqual(
    checklistEvent(
      'TaskCreate',
      { subject: 'Write a.txt', description: '' },
      { result: { task: { id: '1', subject: 'Write a.txt' } } },
      undefined,
    ),
    { kind: 'checklist', add: { id: '1', text: 'Write a.txt' } },
  )
  assert.deepEqual(
    checklistEvent(
      'TaskUpdate',
      { taskId: '1' },
      { result: { taskId: '1', statusChange: { from: 'pending', to: 'in_progress' } } },
      undefined,
    ),
    { kind: 'checklist', update: { id: '1', status: 'in_progress' } },
  )
  assert.deepEqual(checklistEvent('TaskUpdate', { taskId: '3', status: 'deleted' }, {}, undefined), {
    kind: 'checklist',
    update: { id: '3', status: 'deleted' },
  })
  assert.deepEqual(
    checklistEvent(
      'TaskList',
      {},
      { result: { tasks: [{ id: '1', subject: 'Write a.txt', status: 'completed', blockedBy: [] }] } },
      undefined,
    ),
    { kind: 'checklist', items: [{ id: '1', text: 'Write a.txt', status: 'completed' }] },
  )
  assert.equal(checklistEvent('TaskCreate', { subject: 'x' }, { result: {} }, undefined), undefined, 'no id: not reported')
})

test('K6 the old TodoWrite, whole list', () => {
  assert.deepEqual(
    checklistEvent('TodoWrite', { todos: [{ content: 'a', status: 'pending', activeForm: 'A-ing' }] }, {}, undefined),
    { kind: 'checklist', items: [{ text: 'a', status: 'pending' }] },
  )
})
