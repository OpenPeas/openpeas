// Paths through the register.tsx wiring that register.test.ts does not cover. Helpers are copied from register.test.ts.
// The test's own hooks sit beneath the plugin and stand in for the engine: an http.fetch hook plays the core, and session.id, the environment variables and the clock are all fake.

import { expect, mock, test } from 'claude-code/testing'

type Seen = { path: string; method?: string; body: Record<string, unknown> | undefined; socketPath?: string }
type Reply = { status: number; body?: unknown } | 'down'

/** A fake core: answers by path and records every request. 'down' = the socket cannot connect. */
// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`, typed per event at each use
function core(on: any, answer: (path: string, body: Record<string, unknown> | undefined) => Reply): Seen[] {
  const seen: Seen[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { method?: string; body?: string; socketPath?: string } }) => {
    const path = e.url.replace('http://couchship', '')
    const body = e.init?.body ? JSON.parse(e.init.body) : undefined
    seen.push({ path, method: e.init?.method, body, socketPath: e.init?.socketPath })
    const a = answer(path, body)
    if (a === 'down') return { deny: 'ECONNREFUSED' }
    return {
      value: {
        status: a.status,
        ok: a.status < 300,
        headers: {},
        text: a.body === undefined ? '' : JSON.stringify(a.body),
      },
    }
  })
  return seen
}

const HELLO = { status: 200, body: { accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] } }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function window(on: any, env: Record<string, string> = { HOME: '/x/me' }) {
  mock.env(on, env)
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return clock
}

test('LW12 no verdict before it, the core says none or is away: the plugin adds no allow', async ($, on) => {
  window(on)
  let up = true
  core(on, (p) => (p === '/v1/hello' ? HELLO : up ? { status: 200, body: { verdict: 'none' } } : 'down'))
  on('tool.check', () => ({ decision: 'ask' })) // nothing decided before (left to the window to ask)
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'ls' } })).decision === 'allow').toBe(false)
  up = false
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'ls' } })).decision === 'allow').toBe(false)
})

test('LW14 the reply while waiting for the answer is not JSON: not answered', async ($, on) => {
  window(on)
  on('http.fetch', (_: unknown, e: { url: string }) => {
    const p = e.url.replace('http://couchship', '')
    const text = p === '/v1/hello' ? JSON.stringify(HELLO.body) : p === '/v1/cards' ? '{"route":"ask"}' : '<html>oops'
    return { value: { status: 200, ok: true, headers: {}, text } }
  })
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /' },
    permission_mode: 'default',
  })
  expect(r.decision).toBeUndefined()
})

test('LW15 the tool ended / the turn ended while the card was still waiting: tell the core it was answered on the computer first, and do not answer', async ($, on) => {
  // There is at least 250 ms (on the fake clock) between two asks for the answer, so the clock has to be advanced for it to reach the next round and see the card withdrawn
  const clock = window(on)
  const seen = core(on, (p) =>
    p === '/v1/hello'
      ? HELLO
      : p === '/v1/cards'
        ? { status: 200, body: { route: 'ask' } }
        : p.includes('/decision')
          ? { status: 200, body: { state: 'waiting' } }
          : { status: 200, body: {} },
  )
  on('classic.PermissionRequest', () => ({}))
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const pending = $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'npm publish' },
    permission_mode: 'default',
  })
  await $.tool.call({ tool: 'Bash', command: 'npm publish' })
  await clock.advance(300)
  expect((await pending).decision).toBeUndefined()
  expect(seen.find((s) => s.path.endsWith('/settled'))?.body?.reason).toBe('tool_started')
  // Write one with turn.complete likewise and assert the reason is turn_ended; write another with a different tool_input and assert there is no settled
})

test('LW16 the card carries suggestions, permission_mode and the subtask id', async ($, on) => {
  window(on)
  const seen = core(on, (p) =>
    p === '/v1/hello' ? HELLO : p === '/v1/cards' ? { status: 200, body: { route: 'pass' } } : 'down',
  )
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const sugg = [
    {
      type: 'addRules',
      rules: [{ toolName: 'Bash', ruleContent: 'node -e' }],
      behavior: 'allow',
      destination: 'localSettings',
    },
  ]
  await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'node -e 1' },
    permission_mode: 'default',
    permission_suggestions: sugg,
    agent_id: 'a1',
  })
  const card = seen.find((s) => s.path === '/v1/cards')
  expect(card?.body?.suggestions).toEqual(sugg)
  expect(card?.body?.permission_mode).toBe('default')
  expect(card?.body?.agent).toBe('a1') // the current register.tsx does not pass it, so this would fail
})

test('LW17 phone speech: ordinary words go in as asUser; a refusal returns window_stopped with the original text; /compact goes through command.run; /model in a terminal is not run', async ($, on) => {
  const clock = window(on)
  const cmds = [
    { cmd: { cmd_id: 'k1', kind: 'say', text: 'run the tests first' } },
    { cmd: { cmd_id: 'k2', kind: 'say', text: 'run it once more' } },
    { cmd: { cmd_id: 'k3', kind: 'say', text: '/compact keep plan' } },
    { cmd: { cmd_id: 'k4', kind: 'say', text: '/model haiku' } },
  ]
  const seen = core(on, (p) =>
    p === '/v1/hello'
      ? HELLO
      : p.startsWith('/v1/next')
        ? cmds.length
          ? { status: 200, body: cmds.shift() }
          : 'down'
        : { status: 200, body: {} },
  )
  const submits: unknown[] = []
  const runs: unknown[] = []
  on('prompt.submit', (_: unknown, e: { text: string; asUser?: boolean }) => {
    submits.push(e)
    return e.text === 'run it once more' ? { drop: 'stopped on the computer' } : { text: e.text }
  })
  on('command.run', (_: unknown, e: unknown) => {
    runs.push(e)
    return {}
  })
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(5_000)
  const results = seen
    .filter((s) => s.path === '/v1/results')
    .map((s) => [s.body?.cmd_id, s.body?.outcome, s.body?.message])
  expect(results).toEqual([
    ['k1', 'delivered', undefined],
    ['k2', 'window_stopped', 'stopped on the computer'],
    ['k3', 'delivered', undefined],
    ['k4', 'failed', 'In a terminal window /model needs a key press on the computer, so it is not run from the phone.'],
  ])
  const first = submits[0] as { text: string; origin?: { asUser?: boolean } }
  expect(first.text).toBe('run the tests first')
  expect(first.origin?.asUser).toBe(true)
  expect(runs.length).toBe(1)
  const run = runs[0] as { command: string; args: string }
  expect([run.command, run.args]).toEqual(['compact', 'keep plan'])
})

// biome-ignore lint/suspicious/noExplicitAny: test-side reading of event bodies
const events = (seen: Seen[]): any[] =>
  seen.flatMap((s) => (s.path === '/v1/events' ? ((s.body?.events ?? []) as unknown[]) : []))

test('LW18 text typed on the computer is reported as a prompt (origin pc); lines the plugin sent itself and slash commands are not', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: 'typed on the computer', origin: { kind: 'composer' } })
  await $.prompt.submit({ text: '/compact', origin: { kind: 'composer' }, command: { name: 'compact', args: '' } })
  await $.prompt.submit({ text: 'words from the phone', origin: { kind: 'plugin', name: 'pocketpane', asUser: true } })
  await clock.advance(100)
  const prompts = events(seen).filter((e) => e.kind === 'prompt')
  expect(prompts.map((e) => [e.origin, e.text])).toEqual([['pc', 'typed on the computer']])
})

test('LW19 a subtask\'s turn start and end are not reported as the main loop and do not clear the main loop\'s turnId', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'main loop', turnId: 'u1' })
  await $.turn.start({ text: 'subtask', turnId: 'a-t1', agentId: 'a1' })
  await $.turn.complete({
    turnId: 'a-t1',
    agentId: 'a1',
    answer: 'subtask done',
    durationMs: 5,
    isAborted: false,
    reason: 'answer',
  })
  await clock.advance(100)
  const ev = events(seen)
  expect(ev.filter((e) => e.kind === 'turn_start').map((e) => e.turn_id)).toEqual(['u1'])
  expect(ev.some((e) => e.kind === 'turn_complete' || e.kind === 'text')).toBe(false)
})

test('LW20 session.root fails: cwd is not reported and the turn starts as usual', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('session.root', () => ({ deny: 'no root' }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.turn.start({ text: 'start', turnId: 'u1' })
  expect(r.turnId).toBe('u1')
  await clock.advance(100)
  expect(events(seen).map((e) => e.kind)).toEqual(['turn_start'])
})

test('LW21 the core says a new plugin exists: when a turn ends with no card waiting, run /reload-plugins once, and a failed run does not block the window', async ($, on) => {
  const clock = window(on)
  core(on, (p) =>
    p === '/v1/hello'
      ? { status: 200, body: { ...HELLO.body, newer_plugin: true } }
      : p === '/v1/events'
        ? { status: 200, body: {} }
        : 'down',
  )
  const runs: string[] = []
  on('command.run', (_: unknown, e: { command: string }) => {
    runs.push(e.command)
    return { deny: 'reload failed' }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'a', turnId: 'u1' })
  await $.turn.complete({ turnId: 'u1', answer: '', durationMs: 5, isAborted: false, reason: 'answer' })
  await $.turn.start({ text: 'b', turnId: 'u2' })
  await $.turn.complete({ turnId: 'u2', answer: '', durationMs: 5, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  expect(runs).toEqual(['reload-plugins'])
})
