// Wiring: the phone (or the Mac) changed the model and effort.
// Desktop window: the plugin runs `/model` and `/effort` (effective for this session only) to switch the window itself.
// Terminal window: it does not run them and adds one line under the prompt box.
// Switched on the computer itself: the official "model switched" notification is reported as soon as it arrives, without waiting for the next request. Written like launch_r2.test.ts (http.fetch plays the core).

import { expect, mock, test } from 'claude-code/testing'

const HELLO = { accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] }
const PICK = { cmd: { cmd_id: 'm1', kind: 'model', model: 'claude-opus-5-5', effort: 'max' } }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function setup(on: any, env: Record<string, string> = {}) {
  mock.env(on, { HOME: '/x/me', ...env })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const state = {
    cmds: [] as unknown[],
    sessionModel: 'claude-fable-5-2',
    refuse: 0,
    // While set, a run waits here (the window running the command).
    hold: undefined as Promise<void> | undefined,
  }
  // biome-ignore lint/suspicious/noExplicitAny: event bodies as sent
  const events: any[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string } }) => {
    const p = e.url.replace('http://couchship', '')
    if (p === '/v1/events') events.push(...(JSON.parse(e.init?.body ?? '{}').events ?? []))
    const body = p === '/v1/hello' ? HELLO : p.startsWith('/v1/next') ? state.cmds.shift() : {}
    if (body === undefined) return { deny: 'ECONNREFUSED' }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  const runs: { command: string; args: string }[] = []
  on('command.run', async (_: unknown, e: { command: string; args: string }) => {
    runs.push({ command: e.command, args: e.args })
    if (state.hold) await state.hold
    if (state.refuse > 0) {
      state.refuse--
      return { deny: 'refused inside a hook' }
    }
    if (e.command === 'model') state.sessionModel = e.args
    return { text: 'Set (this session only)' }
  })
  on('session.model', () => ({ value: state.sessionModel }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('session.root', () => ({ value: '/work/p' }))
  on('process.run', (_: unknown, e: { argv: string[] }) =>
    e.argv[0] === '/usr/bin/defaults'
      ? {
          value: {
            exitCode: 0,
            stdout: '(\n    "en-US"\n)\n',
            stderr: '',
            isStdoutTruncated: false,
            isStderrTruncated: false,
          },
        }
      : { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } },
  )
  const status: (string | undefined)[] = []
  on('ui.status', (_: unknown, e: { text: string | undefined }) => {
    status.push(e.text)
    return { value: undefined }
  })
  const asked: { model: string; effort?: string }[] = []
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number; model: string; effort?: string }) {
    asked.push({ model: e.model, effort: e.effort })
    yield { kind: 'text', index: 0, text: '' }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  return { clock, state, events, runs, status, asked }
}

const step = (turnId: string, model: string, effort: string) => ({
  turnId,
  index: 0,
  model,
  effort,
  messageCount: 1,
})
const done = (turnId: string) => ({ turnId, answer: '', durationMs: 5, isAborted: false, reason: 'answer' })

async function drain(s: AsyncGenerator<unknown, unknown>) {
  for (;;) if ((await s.next()).done) return
}

test('MFH1 desktop window: the phone picked Opus · Max and the plugin runs /model and /effort to switch this window; that switch does not count as one made on the computer, and the line is not added', async ($, on) => {
  const { clock, state, events, runs, status, asked } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(2_000)
  // A request comes first, so the window's own Fable · Medium is known.
  await drain($.turn.step({ turnId: 'u1', index: 0, model: 'claude-fable-5-2', effort: 'medium', messageCount: 1 }))
  state.cmds.push(PICK)
  await clock.advance(2_000)
  expect(runs).toEqual([
    { command: 'model', args: 'claude-opus-5-5' },
    { command: 'effort', args: 'max' },
  ])
  // The window's own is already the pick: the next request goes out as is, "switched on the computer" is not reported, and nothing runs again.
  await drain($.turn.step({ turnId: 'u2', index: 0, model: 'claude-opus-5-5', effort: 'max', messageCount: 1 }))
  expect(asked[1]).toEqual({ model: 'claude-opus-5-5', effort: 'max' })
  await clock.advance(1_000)
  const reported = events.filter((e) => e.kind === 'model').map((e) => [e.id, e.effort, e.pc_changed])
  expect(reported).toEqual([
    ['claude-fable-5-2', 'medium', false],
    ['claude-opus-5-5', 'max', false],
  ])
  expect(runs.length).toBe(2)
  expect(status.filter((s) => s !== undefined)).toEqual([])
  expect(events.filter((e) => e.kind === 'model_shown' && e.shown === false)).toEqual([])
})

test('MFH4 the plugin just reloaded and the picked model arrives first: no command is run inside the request hook (the engine would refuse it), the switch happens when this turn ends and the window is idle', async ($, on) => {
  const { clock, state, runs, asked } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  // After the reload the core hands it over again, ahead of this window's first request.
  state.cmds.push(PICK)
  await clock.advance(2_000)
  expect(runs).toEqual([])
  await drain($.turn.step(step('u1', 'claude-fable-5-2', 'medium')))
  expect(asked[0]).toEqual({ model: 'claude-opus-5-5', effort: 'max' })
  await clock.advance(1_000)
  expect(runs).toEqual([])
  await $.turn.complete(done('u1'))
  await clock.advance(10)
  expect(runs).toEqual([
    { command: 'model', args: 'claude-opus-5-5' },
    { command: 'effort', args: 'max' },
  ])
})

test('MFH5 the switch failed: the line for the phone and the Mac (reported to the core) appears, the switch is retried when the next turn ends and the line disappears once it works; if it never works it is tried at most 3 times', async ($, on) => {
  const { clock, state, events, runs } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step(step('u1', 'claude-fable-5-2', 'medium')))
  state.refuse = 1
  state.cmds.push(PICK)
  await clock.advance(2_000)
  expect(runs.map((r) => r.command)).toEqual(['model'])
  const shown = () => events.filter((e) => e.kind === 'model_shown').map((e) => e.shown)
  // On receipt it counts as going to work (still switching); only a refusal says it did not switch.
  expect(shown()).toEqual([true, false])
  // The next turn goes out with the pick, the switch is retried after it ends, and this time it worked.
  await drain($.turn.step(step('u2', 'claude-fable-5-2', 'medium')))
  await $.turn.complete(done('u2'))
  await clock.advance(1_000)
  expect(runs.map((r) => r.command)).toEqual(['model', 'model', 'effort'])
  await drain($.turn.step(step('u3', 'claude-opus-5-5', 'max')))
  await clock.advance(1_000)
  expect(shown()).toEqual([true, false, true])

  // Pick a new one that is refused every time: only 3 tries in total.
  state.refuse = 99
  state.cmds.push({ cmd: { cmd_id: 'm2', kind: 'model', model: 'claude-haiku-5-5', effort: 'low' } })
  await clock.advance(2_000)
  for (const t of ['u4', 'u5', 'u6', 'u7']) {
    await drain($.turn.step(step(t, 'claude-opus-5-5', 'max')))
    await $.turn.complete(done(t))
    await clock.advance(1_000)
  }
  expect(runs.filter((r) => r.args === 'claude-haiku-5-5').length).toBe(3)
  expect(shown().at(-1)).toBe(false)
})

test('MFH2 terminal window: /model and /effort are not run; every request uses the pick and one line is added under the prompt box (in the Mac\'s language); switching on the computer itself clears it', async ($, on) => {
  const { clock, state, runs, status, asked } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step({ turnId: 'u1', index: 0, model: 'claude-fable-5-2', effort: 'medium', messageCount: 1 }))
  state.cmds.push(PICK)
  await clock.advance(2_000)
  await drain($.turn.step({ turnId: 'u2', index: 0, model: 'claude-fable-5-2', effort: 'medium', messageCount: 1 }))
  expect(asked[1]).toEqual({ model: 'claude-opus-5-5', effort: 'max' })
  expect(runs).toEqual([])
  expect(status.at(-1)).toBe('OpenPeas switched this task to Opus 5.5 · effort Max; this window’s own setting is unchanged')
  // The user runs /model sonnet in the terminal: the computer wins and that line is cleared.
  await drain($.turn.step({ turnId: 'u3', index: 0, model: 'claude-sonnet-5-5', effort: 'medium', messageCount: 1 }))
  expect(asked[2]).toEqual({ model: 'claude-sonnet-5-5', effort: 'medium' })
  expect(status.at(-1)).toBe(undefined)
})

test('MFH3 the model was switched on the computer itself (the official PostModelSwitch notification): reported to the core at once with pc_changed, without waiting for the next request', async ($, on) => {
  const { clock, state, events } = setup(on)
  on('classic.PostModelSwitch', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step({ turnId: 'u1', index: 0, model: 'claude-fable-5-2', effort: 'medium', messageCount: 1 }))
  state.cmds.push(PICK)
  await clock.advance(2_000)
  await $.classic.PostModelSwitch({
    from_model: 'claude-fable-5-2',
    to_model: 'claude-haiku-5-5',
    requested_model: 'haiku',
    source: 'command',
    context_tokens: 0,
    prompt_cache_warm: false,
    cache_ttl: '5m',
    estimated_cache_write_usd: 0,
    pricing: 'catalog',
  })
  await clock.advance(1_000)
  const last = events.filter((e) => e.kind === 'model').at(-1)
  expect([last?.id, last?.effort, last?.pc_changed]).toEqual(['claude-haiku-5-5', 'medium', true])
})

test('MFH6 "not shown" is reported again for every pick: the core clears that line on receiving a new pick, and if the terminal window still does not show it after the next pick it must be reported once more', async ($, on) => {
  const { clock, state, events } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step(step('u1', 'claude-fable-5-2', 'medium')))
  state.cmds.push(PICK)
  await clock.advance(2_000)
  state.cmds.push({ cmd: { cmd_id: 'm2', kind: 'model', model: 'claude-opus-5-5', effort: 'max' } })
  await clock.advance(2_000)
  state.cmds.push({ cmd: { cmd_id: 'm3', kind: 'model', model: 'claude-sonnet-5-5' } })
  await clock.advance(2_000)
  expect(events.filter((e) => e.kind === 'model_shown').map((e) => e.shown)).toEqual([false, false, false])
})

test('MFH7 switch turned off (SWITCH_DESKTOP set to false, here via COUCHSHIP_DESKTOP_SWITCH=0): the desktop window is not switched for it, "not shown" is reported like a terminal and one line is added', async ($, on) => {
  const { clock, state, events, runs, status } = setup(on, { COUCHSHIP_DESKTOP_SWITCH: '0' })
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step(step('u1', 'claude-fable-5-2', 'medium')))
  state.cmds.push(PICK)
  await clock.advance(2_000)
  await $.turn.complete(done('u1'))
  await clock.advance(1_000)
  expect(runs).toEqual([])
  expect(events.filter((e) => e.kind === 'model_shown').map((e) => e.shown)).toEqual([false])
  expect(status.at(-1)).toBe('OpenPeas switched this task to Opus 5.5 · effort Max; this window’s own setting is unchanged')
})

test('MFH8 a pick arrives while the window is busy: the switch waits until this turn is done; the turn start and end caused by the plugin\'s own /model and /effort are not reported to the core', async ($, on) => {
  const { clock, state, events, runs } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(2_000)
  await $.turn.start({ turnId: 'u1' })
  await drain($.turn.step(step('u1', 'claude-fable-5-2', 'medium')))
  state.cmds.push(PICK)
  await clock.advance(2_000)
  expect(runs).toEqual([])
  let release = () => {}
  state.hold = new Promise<void>((ok) => {
    release = ok
  })
  await $.turn.complete(done('u1'))
  await clock.advance(10)
  expect(runs.map((r) => r.command)).toEqual(['model'])
  // The command is still running: the turn the window starts for it, and its end, do not count as work.
  await $.turn.start({ turnId: 'c1' })
  await $.turn.complete(done('c1'))
  await $.turn.complete(done('c2'))
  state.hold = undefined
  release()
  await clock.advance(1_000)
  expect(runs.map((r) => r.command)).toEqual(['model', 'effort'])
  // A turn the person really sends afterwards is reported as usual.
  await $.turn.start({ turnId: 'u2' })
  await $.turn.complete(done('u2'))
  await clock.advance(1_000)
  const turns = events
    .filter((e) => e.kind === 'turn_start' || e.kind === 'turn_complete')
    .map((e) => [e.kind, e.turn_id])
  expect(turns).toEqual([
    ['turn_start', 'u1'],
    ['turn_complete', 'u1'],
    ['turn_start', 'u2'],
    ['turn_complete', 'u2'],
  ])
})
