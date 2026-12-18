// The phone "Stop" stops running commands, background commands and sub-tasks together.
// How (measured): first end the turn (a running command is moved to the background),
// wait a moment for the moved command to report its id, then call the official TaskStop for each background command and each sub-task still running.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backgroundIdOf, type StopDeps, Stopper } from './stopper.ts'

function deps(over: Partial<StopDeps> = {}) {
  const calls: string[] = []
  const d: StopDeps = {
    abortTurn: async (id) => void calls.push(`abort ${id}`),
    sleep: async (ms) => void calls.push(`sleep ${ms}`),
    listAgents: async () => [],
    taskStop: async (id) => {
      calls.push(`stop ${id}`)
      return { ok: true }
    },
    ...over,
  }
  return { d, calls }
}

test('S1 a turn is running: end the turn first, wait a moment, then stop the background commands and the sub-tasks still running', async () => {
  const { d, calls } = deps({
    listAgents: async () => [
      { id: 'a_run', status: 'running' },
      { id: 'a_wait', status: 'waiting' },
      { id: 'a_done', status: 'completed' },
      { id: 'a_idle', status: 'idle' },
    ],
  })
  const s = new Stopper(d)
  s.noteToolResult({ result: { backgroundTaskId: 'b1' } })
  assert.deepEqual(await s.stop('turn_1'), { outcome: 'stopped' })
  assert.deepEqual(calls, ['abort turn_1', 'sleep 300', 'stop b1', 'stop a_run', 'stop a_wait'])
})

test('S2 a running command moved to the background by ending the turn: the id reported during the wait is stopped too', async () => {
  let s!: Stopper
  const { d, calls } = deps({
    // After the turn ends, Claude Code moves the foreground command to the background, and this tool call returns with the background id
    abortTurn: async () =>
      void s.noteToolResult({ result: { backgroundTaskId: 'moved', backgroundedByTurnAbort: true } }),
  })
  s = new Stopper(d)
  assert.deepEqual(await s.stop('turn_1'), { outcome: 'stopped' })
  assert.deepEqual(calls, ['sleep 300', 'stop moved'])
})

test('S3 no turn is running but there are still background commands: stop them anyway and reply stopped; reply not_running only when there is nothing', async () => {
  const { d, calls } = deps()
  const s = new Stopper(d)
  assert.deepEqual(await s.stop(undefined), { outcome: 'not_running' })
  assert.deepEqual(calls, [])
  s.noteToolResult({ result: { backgroundTaskId: 'b2' } })
  assert.deepEqual(await s.stop(undefined), { outcome: 'stopped' })
  assert.deepEqual(calls, ['stop b2'])
  assert.deepEqual(await s.stop(undefined), { outcome: 'not_running' }, 'ones already stopped are no longer remembered')
})

test('S4 some cannot be stopped: reply failed, and message says truthfully which were not stopped; ones already finished (the official tool says not found) do not count as unstoppable', async () => {
  const { d } = deps({
    taskStop: async (id) =>
      id === 'gone'
        ? { ok: false, error: 'No task found with ID: gone' }
        : id === 'stuck'
          ? { ok: false, error: 'permission denied' }
          : { ok: true },
  })
  const s = new Stopper(d)
  for (const id of ['ok', 'gone', 'stuck']) s.noteToolResult({ result: { backgroundTaskId: id } })
  assert.deepEqual(await s.stop(undefined), { outcome: 'failed', message: 'could not stop: stuck (permission denied)' })
})

test('S5 an error listing sub-tasks does not block stopping: background commands are still stopped', async () => {
  const { d, calls } = deps({
    listAgents: async () => {
      throw new Error('no agents')
    },
  })
  const s = new Stopper(d)
  s.noteToolResult({ result: { backgroundTaskId: 'b3' } })
  assert.deepEqual(await s.stop('t'), { outcome: 'stopped' })
  assert.ok(calls.includes('stop b3'))
})

test('S6 the background id is recognised from a tool call result: the one in result, the outer one, the one written in text', () => {
  assert.equal(backgroundIdOf({ result: { backgroundTaskId: 'x1' } }), 'x1')
  assert.equal(backgroundIdOf({ backgroundTaskId: 'x2' }), 'x2')
  assert.equal(backgroundIdOf({ text: 'Command running in background with ID: bx3abc' }), 'bx3abc')
  assert.equal(backgroundIdOf({ result: { stdout: 'hi' } }), undefined)
  assert.equal(backgroundIdOf(null), undefined)
})

test('ST-one stopping one background job: TaskStop is called for that one only; one that is already gone counts as stopped; other errors are reported as they are', async () => {
  const called: string[] = []
  const mk = (answer: { ok: boolean; error?: string }) =>
    new Stopper({
      abortTurn: async () => {},
      sleep: async () => {},
      listAgents: async () => [],
      taskStop: async (id) => {
        called.push(id)
        return answer
      },
    })
  assert.deepEqual(await mk({ ok: true }).stopOne('b1'), { outcome: 'stopped' })
  assert.deepEqual(called, ['b1'])
  assert.deepEqual(await mk({ ok: false, error: 'No task found with ID b2' }).stopOne('b2'), { outcome: 'stopped' })
  assert.deepEqual(await mk({ ok: false, error: 'permission denied' }).stopOne('b3'), {
    outcome: 'failed',
    message: 'permission denied',
  })
})

test('a helper moved to the background: take the agentId from the Agent result', () => {
  assert.equal(backgroundIdOf({ result: { status: 'async_launched', agentId: 'ag1', prompt: 'p' } }), 'ag1')
  assert.equal(backgroundIdOf({ result: { status: 'completed', agentId: 'ag2' } }), undefined)
})

test('a command moved to the background: its output file is recognised from the result', async () => {
  const { backgroundOutputOf } = await import('./stopper.ts')
  const text = 'Command running in background with ID: b4yla27oj. Output is being written to: /private/tmp/claude-501/x/tasks/b4yla27oj.output. You will be notified when it completes'
  assert.equal(backgroundOutputOf({ text }), '/private/tmp/claude-501/x/tasks/b4yla27oj.output')
  assert.equal(backgroundOutputOf({ text: 'Output is being written to: notes.txt' }), undefined, 'an output file that is not a background task is not recognised')
  assert.equal(backgroundOutputOf({ text: 'Output is being written to: tasks/a.output' }), undefined, 'a relative path is not recognised')
  assert.equal(backgroundOutputOf({ result: {} }), undefined)
  assert.equal(backgroundOutputOf(null), undefined)
})
