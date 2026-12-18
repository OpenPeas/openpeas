// A failure while stopping is reported truthfully.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Stopper } from './stopper.ts'

const base = { abortTurn: async () => {}, sleep: async () => {}, listAgents: async () => [] }

test('LS1 TaskStop throws: counts as not stopped, message carries the original text', async () => {
  const s = new Stopper({
    ...base,
    taskStop: async () => {
      throw new Error('boom')
    },
  })
  s.noteToolResult({ result: { backgroundTaskId: 'b1' } })
  assert.deepEqual(await s.stop(undefined), { outcome: 'failed', message: 'could not stop: b1 (Error: boom)' })
})

test('LS2 ending this turn throws: stop throws (serveCommands turns it into failed, tested in L9), a background command is never quietly counted as stopped', async () => {
  const stopped: string[] = []
  const s = new Stopper({
    ...base,
    abortTurn: async () => {
      throw new Error('no turn')
    },
    taskStop: async (id) => {
      stopped.push(id)
      return { ok: true }
    },
  })
  s.noteToolResult({ result: { backgroundTaskId: 'b1' } })
  await assert.rejects(s.stop('t1'), /no turn/)
  assert.deepEqual(stopped, [])
})
