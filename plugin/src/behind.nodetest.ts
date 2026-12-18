// Work still running in the window when a turn stops (the window was clearly busy but the home screen no
// longer showed it). Claude Code's Stop hook carries background_tasks: background commands, subtasks,
// monitors, workflows; the plugin reports this list to the computer.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backgroundEvent, helperBrief, helperReport, NOTHING_BEHIND, withoutTask } from './behind.ts'

test('B1 an old Claude Code does not carry this list: not reported, the computer stays as it was', () => {
  assert.equal(backgroundEvent({ hook_event_name: 'Stop' }), undefined)
  assert.equal(backgroundEvent(undefined), undefined)
})

test('B2 the list is empty: 0 items are reported and the computer clears "still running in the background"', () => {
  assert.deepEqual(backgroundEvent({ background_tasks: [] }), { kind: 'background', n: 0, tasks: [] })
})

test('B3 the window\'s own plain-language description is used, falling back to the first line of the command or the helper type; the id is carried; finished ones do not count', () => {
  const e = backgroundEvent({
    background_tasks: [
      { id: 'b1', type: 'shell', status: 'running', description: 'build', command: 'xcodebuild -scheme App\n--quiet' },
      { id: 'a1', type: 'subagent', status: 'running', description: 'Search the repo', agent_type: 'Explore' },
      { id: 'b2', type: 'shell', status: 'completed', description: 'done', command: 'ls' },
    ],
  })
  assert.deepEqual(e, {
    kind: 'background',
    n: 2,
    tasks: [
      { id: 'b1', type: 'shell', what: 'build' },
      { id: 'a1', type: 'subagent', what: 'Search the repo' },
    ],
  })
})

test('B4 at most 5 are carried, n is the total count; too-long text is shortened and Claude Code\'s truncation mark is removed', () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    id: `t${i}`,
    type: 'shell',
    status: 'running',
    command: `run ${i}`,
  }))
  const e = backgroundEvent({ background_tasks: many })
  assert.equal(e?.n, 7)
  assert.equal(e?.tasks.length, 5)
  const long = backgroundEvent({
    background_tasks: [{ type: 'shell', status: 'running', command: `${'x'.repeat(300)}... [+40 chars]` }],
  })
  assert.equal(long?.tasks[0]?.what.length, 200)
  assert.ok(long?.tasks[0]?.what.endsWith('…'))
  const marked = backgroundEvent({
    background_tasks: [{ type: 'monitor', status: 'pending', description: 'watch logs... [+12 chars]' }],
  })
  assert.equal(marked?.tasks[0]?.what, 'watch logs')
})

test('B5 "nothing left" reported after the phone stops it', () => {
  assert.deepEqual(NOTHING_BEHIND, { kind: 'background', n: 0, tasks: [] })
})

test('B6 a background command with no description falls back to the command\'s first line; task_id from Claude Code is accepted too', () => {
  const e = backgroundEvent({
    background_tasks: [{ task_id: 'x9', type: 'shell', status: 'running', command: 'npm test\n--all' }],
  })
  assert.deepEqual(e?.tasks, [{ id: 'x9', type: 'shell', what: 'npm test' }])
})

test('B7 the phone or the Mac stops one: it is removed from the list and the count drops by one; one not in the list leaves the count alone', () => {
  const e = {
    kind: 'background' as const,
    n: 2,
    tasks: [
      { id: 'a', type: 'shell', what: 'one' },
      { id: 'b', type: 'monitor', what: 'two' },
    ],
  }
  assert.deepEqual(withoutTask(e, 'a'), { kind: 'background', n: 1, tasks: [{ id: 'b', type: 'monitor', what: 'two' }] })
  assert.deepEqual(withoutTask(e, 'zz'), e)
  assert.deepEqual(withoutTask({ kind: 'background', n: 1, tasks: [{ id: 'a', type: 'shell', what: 'one' }] }, 'a'), {
    kind: 'background',
    n: 0,
    tasks: [],
  })
})

// What a helper was told to do (its own words) and the result it handed back, reported to the computer for the "still running in the background" detail page
test('what a helper was told to do: only the prompt of Agent / Task, cut to 4000 characters', () => {
  assert.equal(helperBrief('Agent', { prompt: '  check the list item by item  ' }), 'check the list item by item')
  assert.equal(helperBrief('Task', { prompt: 'x'.repeat(5000) })?.length, 4000)
  assert.equal(helperBrief('Bash', { prompt: 'no' }), undefined)
  assert.equal(helperBrief('Agent', {}), undefined)
})

test('the result a helper hands back: id, status and own text, cut to 8000 characters; no id, not reported', () => {
  assert.deepEqual(helperReport({ agentId: 'a1', status: 'completed', text: 'done' }), {
    kind: 'helper_report',
    agent: 'a1',
    status: 'completed',
    text: 'done',
  })
  assert.equal(helperReport({ agentId: 'a2', status: 'failed', text: 'y'.repeat(9000) })?.text.length, 8000)
  assert.equal(helperReport({ status: 'completed', text: 'x' }), undefined)
})
