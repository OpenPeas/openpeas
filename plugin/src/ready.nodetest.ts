// After a new task just handed to the desktop app is woken up, your first words wait until the waking turn is over and the desktop app has recorded this session in the mode you chose, and only then are handed in by this task's own plugin
// as if you had said them. Only the "wait" step is tested here; all data is made up.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BLIND_WAIT_MS, MODE_WAIT_MS, NO_TURN_MS, ready, TURN_WAIT_MS } from './ready.ts'
import { Waker } from './wake.ts'

/** A clock that only moves when the code sleeps, and what happens at which time. */
const world = (o: {
  /** The note's turn: when it starts and ends (ms after the question); none: no turn at all. */
  turn?: [number, number]
  /** The mode the app says at a time; undefined: it cannot be read. */
  mode?: (t: number) => string | undefined
}) => {
  let t = 0
  let reads = 0
  const d = {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms
    },
    turnRunning: () => !!o.turn && t >= o.turn[0] && t < o.turn[1],
    turnsEnded: () => (o.turn && t >= o.turn[1] ? 1 : 0),
    appMode: async () => {
      reads++
      return o.mode?.(t)
    },
  }
  return { d, at: () => t, reads: () => reads }
}

test('the waking turn is not over: say ready only after it ends, never ahead of it', async () => {
  // The question comes with the hello, before the note's turn has even begun.
  const w = world({ turn: [600, 2_400] })
  const r = await ready(w.d)
  assert.equal(r.outcome, 'delivered')
  assert.match(r.message, /^turn over/)
  assert.ok(w.at() >= 2_400, `said too early: ${w.at()}`)
  assert.ok(w.at() < 3_000, `waited too long: ${w.at()}`)
})

test('Auto was chosen: while the desktop app still remembers Manual keep waiting, release only once it is recorded as Auto', async () => {
  // Set from the other session a few seconds after its note went (measured order, 2026-12-07).
  const w = world({ turn: [300, 1_500], mode: (t) => (t >= 6_000 ? 'auto' : 'default') })
  const r = await ready(w.d, 'auto')
  assert.equal(r.message, 'turn over; mode auto')
  assert.ok(w.at() >= 6_000, `released while still Manual: ${w.at()}`)
  assert.ok(w.at() < 6_000 + 2_000)
})

test('already Auto: release at once when this turn ends, no needless waiting', async () => {
  const w = world({ turn: [300, 1_500], mode: () => 'auto' })
  const r = await ready(w.d, 'auto')
  assert.equal(r.message, 'turn over; mode auto')
  assert.ok(w.at() < 2_000)
  assert.equal(w.reads(), 1)
})

test('ask-each-time (Manual) chosen, or nothing chosen: do not look at the mode, do not wait for it, and never end up as Auto', async () => {
  for (const mode of [undefined, 'default']) {
    const w = world({ turn: [300, 1_500], mode: () => 'default' })
    const r = await ready(w.d, mode)
    assert.equal(r.message, 'turn over; no mode asked')
    assert.equal(w.reads(), 0, 'the mode was never asked')
    assert.ok(w.at() < 2_000)
  }
})

test('needs a person to tap approve and nobody does: release when the wait runs out, do not hold the task forever', async () => {
  const w = world({ turn: [300, 1_500], mode: () => 'default' })
  const r = await ready(w.d, 'auto')
  assert.equal(r.message, 'turn over; mode still default')
  assert.ok(w.at() >= 1_500 + MODE_WAIT_MS)
  assert.ok(w.at() < 1_500 + MODE_WAIT_MS + 2_000)
})

test('the desktop app does not show the mode: wait only a short while', async () => {
  const w = world({ turn: [300, 1_500], mode: () => undefined })
  const r = await ready(w.d, 'auto')
  assert.equal(r.message, 'turn over; mode not readable')
  assert.ok(w.at() >= 1_500 + BLIND_WAIT_MS)
  assert.ok(w.at() < 1_500 + BLIND_WAIT_MS + 2_000)
})

test('no turn ever starts (the waking line is long past): release after a short wait', async () => {
  const w = world({})
  const r = await ready(w.d)
  assert.match(r.message, /^no turn seen/)
  assert.ok(w.at() >= NO_TURN_MS && w.at() < NO_TURN_MS + 1_000)
})

test('the waking turn does not end for a long time: release at the time limit, the words go in once this step finishes by Claude Code own rules', async () => {
  const w = world({ turn: [300, 10 * 60_000] })
  const r = await ready(w.d)
  assert.match(r.message, /^turn still running/)
  assert.ok(w.at() >= TURN_WAIT_MS && w.at() < TURN_WAIT_MS + 1_000)
})

test('reading the mode the desktop app recorded for this session: only reads session info, and cannot read it when not allowed', async () => {
  const calls: [string, Record<string, unknown>][] = []
  const waker = (verdict: string, text: string, failed = false) =>
    new Waker({
      check: async () => verdict,
      call: async (tool, input) => {
        calls.push([tool, input])
        return { text, failed }
      },
    })
  const info = '{\n  "sessionId": "local_5093e8e7-4519",\n  "title": "x",\n  "permissionMode": "auto"\n}'
  assert.equal(await waker('allow', info).appMode(), 'auto')
  assert.deepEqual(calls, [['mcp__ccd_session_mgmt__get_session', { session_id: 'self' }]])
  // Asked each time (it changes when another session sets it), unlike the session's id.
  const w = waker('allow', info.replace('auto', 'default'))
  assert.equal(await w.appMode(), 'default')
  assert.equal(await w.appMode(), 'default')
  // Not allowed here, failed, or nothing about the mode in what came back: not known.
  const before = calls.length
  assert.equal(await waker('ask', info).appMode(), undefined)
  assert.equal(calls.length, before, 'one that needs asking a person is not called')
  assert.equal(await waker('allow', 'boom', true).appMode(), undefined)
  assert.equal(await waker('allow', '{"sessionId": "local_a"}').appMode(), undefined)
})
