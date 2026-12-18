// Wiring that is not tested anywhere else (register.tsx connects the rules in src/ to Claude Code).
// Written like launch_register.test.ts: the test's own hooks sit beneath the plugin and stand in for the engine; an http.fetch hook plays the core.
// Pitfall: a fake core answering /v1/next with 200 makes the plugin busy-wait and hangs the whole `claude plugin test`, so /v1/next always counts as the core being away.
// LWR11-LWR13: hello carries no model or permission_mode; plugin_too_old swaps the plugin when idle; there is no plugin_error.

import { expect, mock, test } from 'claude-code/testing'

type Seen = { path: string; body: Record<string, unknown> | undefined; socketPath?: string }
/** 'down' = the socket cannot connect; 'wait' = the core holds the long poll for 20 seconds (20 s on the fake clock) and then replies waiting. */
type Reply = { status: number; body?: unknown } | 'down' | 'wait'

const WAITING = { status: 200, ok: true, headers: {}, text: '{"state":"waiting"}' }

/** A fake core: answers by path and records every request. */
function core(
  // biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`, typed per event at each use
  on: any,
  answer: (path: string, socketPath?: string) => Reply,
  clock?: { sleep: (ms: number) => Promise<void> },
): Seen[] {
  const seen: Seen[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string; socketPath?: string } }) => {
    const path = e.url.replace('http://couchship', '')
    const body = e.init?.body ? JSON.parse(e.init.body) : undefined
    seen.push({ path, body, socketPath: e.init?.socketPath })
    const a = path.startsWith('/v1/next') ? 'down' : answer(path, e.init?.socketPath)
    if (a === 'down') return { deny: 'ECONNREFUSED' }
    // The test's own hook cannot call $.clock, so it uses mock.clock's sleep (which only moves when the test advances the clock)
    if (a === 'wait')
      return (clock ?? { sleep: () => new Promise<void>(() => {}) }).sleep(20_000).then(() => ({ value: WAITING }))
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
const OK = { status: 200, body: {} }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function window(on: any, env: Record<string, string> = { HOME: '/x/me' }) {
  mock.env(on, env)
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return clock
}

const START = { cwd: '/work/p', surface: 'terminal', isInteractive: true } as const

// biome-ignore lint/suspicious/noExplicitAny: test-side reading of event bodies
const events = (seen: Seen[]): any[] =>
  seen.flatMap((s) => (s.path === '/v1/events' ? ((s.body?.events ?? []) as unknown[]) : []))

/** The core holds while it takes a card and waits for the answer (replying waiting every 20 seconds); everything else is as usual. */
const cardsWait = (p: string): Reply =>
  p === '/v1/hello'
    ? HELLO
    : p === '/v1/cards'
      ? { status: 200, body: { route: 'ask' } }
      : p.includes('/decision')
        ? 'wait'
        : OK

const USAGE = {
  model: 'claude-haiku-4-5',
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 2,
  cache_creation_input_tokens: 1,
}

test('LWR1 turn.step: streamed chunks and the result pass down unchanged and a usage is reported at the end; a subtask\'s carries agent; no usage, nothing reported', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  const asked: { model: string; agentId?: string }[] = []
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number; model: string; agentId?: string }) {
    asked.push({ model: e.model, agentId: e.agentId })
    yield { kind: 'text', index: 0, text: 'a' }
    yield { kind: 'text', index: 0, text: 'b' }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'all good',
      toolUses: [],
      stopReason: 'end_turn',
      usage: e.index === 2 ? null : USAGE,
    }
  })
  await $.session.start(START)
  const read = async (s: AsyncGenerator<unknown, unknown>) => {
    const chunks: unknown[] = []
    for (;;) {
      const it = await s.next()
      if (it.done) return { chunks, result: it.value }
      chunks.push(it.value)
    }
  }
  const main = await read($.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-4-5', messageCount: 1 }))
  expect(main.chunks).toEqual([
    { kind: 'text', index: 0, text: 'a' },
    { kind: 'text', index: 0, text: 'b' },
  ])
  expect(main.result).toEqual({
    turnId: 'u1',
    index: 0,
    answer: 'all good',
    toolUses: [],
    stopReason: 'end_turn',
    usage: USAGE,
  })
  await read($.turn.step({ turnId: 'a-t1', index: 1, model: 'claude-haiku-4-5', messageCount: 1, agentId: 'a1' }))
  await read($.turn.step({ turnId: 'u1', index: 2, model: 'claude-haiku-4-5', messageCount: 2 }))
  // No model picked: the request passed down keeps its model
  expect(asked.map((a) => a.model)).toEqual(['claude-haiku-4-5', 'claude-haiku-4-5', 'claude-haiku-4-5'])
  await clock.advance(100)
  const usage = events(seen).filter((e) => e.kind === 'usage')
  expect(usage.length).toBe(2)
  expect(usage[0]).toMatchObject({
    model: 'claude-haiku-4-5',
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 2,
    cache_creation_input_tokens: 1,
  })
  expect(usage[0].agent).toBeUndefined()
  expect(usage[1].agent).toBe('a1')
})

test('LWR2 session.measure: reports one measure (quota, money spent) and hands the result back unchanged', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  on('session.measure', (_: unknown, e: { changed: string[] }) => ({ changed: e.changed }))
  await $.session.start(START)
  const r = await $.session.measure({
    context: { window: 200_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 42, resetsAt: '2026-11-16T20:00:00Z' },
      { kind: 'seven_day', percentUsed: 7 },
    ],
    cost: { usd: 1.25 },
    changed: ['rateLimits', 'cost'],
  })
  expect(r).toEqual({ changed: ['rateLimits', 'cost'] })
  await clock.advance(100)
  const m = events(seen).filter((e) => e.kind === 'measure')
  expect(m.length).toBe(1)
  expect(m[0].rate_limits).toEqual([
    { kind: 'five_hour', percent_used: 42, resets_at: '2026-11-16T20:00:00Z' },
    { kind: 'seven_day', percent_used: 7 },
  ])
  expect(m[0].cost_usd).toBe(1.25)
})

test(
  'LWR3 next.signal cancelled (the hook above decided first): the plugin stops waiting, reports settled aborted and asks for the answer no more',
  {
    plugins: [
      {
        name: 'answers-first',
        tier: 'prepend',
        register(on) {
          // Standing above the plugin: it answers first after 100 ms, and the hook beneath that is still waiting is cancelled (next.signal).
          on('classic.PermissionRequest', async ($, e, next) => {
            void next(e)
            await new Promise<void>((ok) => void $.clock.after(100, ok))
            return {}
          })
        },
      },
    ],
  },
  async ($, on) => {
    const clock = window(on)
    const seen = core(on, cardsWait, clock)
    on('classic.PermissionRequest', () => ({}))
    await $.session.start(START)
    const pending = $.classic.PermissionRequest({
      tool_name: 'Bash',
      tool_input: { command: 'npm publish' },
      permission_mode: 'default',
    })
    await clock.settle()
    expect(seen.filter((s) => s.path === '/v1/cards').length).toBe(1)
    await clock.advance(150)
    expect((await pending).decision).toBeUndefined()
    await clock.advance(60_000)
    const settled = seen.filter((s) => s.path.endsWith('/settled'))
    expect(settled.map((s) => s.body?.reason)).toEqual(['aborted'])
    expect(seen.filter((s) => s.path.includes('/decision')).length).toBe(1)
  },
)

test('LWR4 main-loop turn.complete: withdraws the cards this window still has up (settled turn_ended) without answering; a subtask\'s turn ending withdraws nothing', async ($, on) => {
  const clock = window(on)
  const seen = core(on, cardsWait, clock)
  on('classic.PermissionRequest', () => ({}))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await $.turn.start({ text: 'release', turnId: 'u1' })
  const pending = $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'npm publish' },
    permission_mode: 'default',
  })
  await clock.settle()
  expect(seen.filter((s) => s.path === '/v1/cards').length).toBe(1)
  await $.turn.complete({
    turnId: 'a-t1',
    agentId: 'a1',
    answer: '',
    durationMs: 5,
    isAborted: false,
    reason: 'answer',
  })
  await clock.settle()
  expect(seen.some((s) => s.path.endsWith('/settled'))).toBe(false)
  await $.turn.complete({ turnId: 'u1', answer: '', durationMs: 5, isAborted: false, reason: 'answer' })
  expect((await pending).decision).toBeUndefined()
  await clock.settle()
  expect(seen.filter((s) => s.path.endsWith('/settled')).map((s) => s.body?.reason)).toEqual(['turn_ended'])
})

test('LWR5 the plugin itself throws inside the permission hook: the verdict beneath stands (no answer, the window asks as usual), and later cards are handled as usual', async ($, on) => {
  window(on)
  const seen = core(on, (p) =>
    p === '/v1/hello' ? HELLO : p === '/v1/cards' ? { status: 200, body: { route: 'pass' } } : 'down',
  )
  on('classic.PermissionRequest', () => ({}))
  await $.session.start(START)
  // An input that cannot be written as JSON: JSON.stringify throws when the plugin compares cards (the plugin's own code fails, not the core).
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'ls', n: 10n } as never,
    permission_mode: 'default',
  })
  expect(r.decision).toBeUndefined()
  expect(seen.some((s) => s.path === '/v1/cards')).toBe(false)
  const r2 = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'ls' },
    permission_mode: 'default',
  })
  expect(r2.decision).toBeUndefined()
  expect(seen.filter((s) => s.path === '/v1/cards').length).toBe(1)
})

test('LWR6 the pre-run check hook fails and is skipped: the verdict beneath is kept and the core is asked as usual afterwards', async ($, on) => {
  // The only thing that can throw in the plugin's tool.check is the JSON.stringify that builds the /v1/check body, which runs after next(e). The engine pins tool.check's input (an input that cannot be written as JSON is refused on the spot at next(e)), so here the hook is made
  // to fail this way: the hook is skipped and the verdict beneath stays (type file EngineEventOf: a hook that throws is skipped and the result of its last next counts).
  window(on)
  let verdict: unknown = { verdict: 'none' }
  const seen = core(on, (p) =>
    p === '/v1/hello' ? HELLO : p === '/v1/check' ? { status: 200, body: verdict } : 'down',
  )
  on('tool.check', () => ({ decision: 'ask' }))
  await $.session.start(START)
  const r = await $.tool.check({ tool: 'Bash', input: { command: 'ls', n: 10n } as never })
  expect(r.decision).toBe('ask')
  verdict = { verdict: 'deny', reason: 'The user refuses it', rule_id: 'r1' }
  const r2 = await $.tool.check({ tool: 'Bash', input: { command: 'git reset --hard' } })
  expect(r2.decision).toBe('deny')
  expect(r2.reason).toBe('The user refuses it')
  expect(seen.filter((s) => s.path === '/v1/check').length).toBe(1)
})

test('LWR7 stop wiring: only the main loop\'s current turn is stopped and it is not stopped again after the turn ends; a refused or failing TaskStop is reported as failed', async ($, on) => {
  const clock = window(on)
  const cmds = [{ cmd: { cmd_id: 'k1', kind: 'stop' } }, { cmd: { cmd_id: 'k2', kind: 'stop' } }]
  let release: (() => void) | undefined
  const results: Record<string, unknown>[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string } }) => {
    const p = e.url.replace('http://couchship', '')
    const reply = (b: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(b) } })
    if (p === '/v1/hello') return reply(HELLO.body)
    if (p === '/v1/results') {
      results.push(JSON.parse(e.init?.body ?? '{}'))
      return reply({})
    }
    if (p.startsWith('/v1/next')) {
      // Commands are given one at a time: the test lets one through before the next is given, and the rest of the time it holds (replying empty after 20 s on the fake clock).
      const next = cmds[0]
      if (next && release === undefined)
        return new Promise((ok) => {
          release = () => {
            cmds.shift()
            ok(reply(next))
          }
        })
      return clock.sleep(20_000).then(() => ({ deny: 'ECONNREFUSED' }))
    }
    return reply({})
  })
  const aborted: string[] = []
  on('turn.abort', (_: unknown, e: { turnId: string }) => {
    aborted.push(e.turnId)
    return { value: undefined }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({
    value: [
      { id: 'a1', status: 'running', description: 'subtask', type: 'general-purpose', prompt: 'x' },
      { id: 'a2', status: 'completed', description: 'done', type: 'general-purpose', prompt: 'y' },
    ],
  }))
  const stops: string[] = []
  on('tool.call', (_: unknown, e: { tool: string; task_id?: string }) => {
    if (e.tool === 'TaskStop') {
      stops.push(e.task_id ?? '')
      if (e.task_id === 'b1') return { deny: 'permission denied' }
      return { result: {}, isError: true, text: 'boom' }
    }
    return { result: { backgroundTaskId: 'b1' } }
  })
  await $.session.start(START)
  await $.turn.start({ text: 'get it running', turnId: 'u1' })
  await $.turn.start({ text: 'subtask', turnId: 'a-t1', agentId: 'a1' })
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  // First stop: stops the main loop u1 (not the subtask's a-t1); the background command b1 is refused and the subtask a1 errors -> failed
  release?.()
  await clock.advance(1_000)
  expect(aborted).toEqual(['u1'])
  expect(stops).toEqual(['b1', 'a1'])
  expect(results[0]?.cmd_id).toBe('k1')
  expect(results[0]?.outcome).toBe('failed')
  expect(String(results[0]?.message)).toContain('b1 (permission denied)')
  expect(String(results[0]?.message)).toContain('a1 (boom)')
  // This turn has ended: stopping again no longer stops u1
  await $.turn.complete({ turnId: 'u1', answer: '', durationMs: 5, isAborted: true, reason: 'aborted' })
  // The pending long poll replies "not here" after 20 s, the plugin rests 1 s and asks again, and only then is the second one given
  release = undefined
  await clock.advance(21_000)
  expect(release).toBeDefined()
  release?.()
  await clock.advance(1_000)
  expect(aborted).toEqual(['u1'])
  expect(results[1]?.cmd_id).toBe('k2')
})

const LONG_HOME = `/Users/${'a'.repeat(100)}`

test('LWR8 socket path over 100 bytes (the engine refuses it): treated as the core being away, the permission request is not answered and the pre-run check keeps the verdict beneath', async ($, on) => {
  const clock = window(on, { HOME: LONG_HOME })
  // The engine refuses a socketPath over about 100 bytes (type file HttpInit.socketPath: "near 100 B at most"), and here it is refused the same way.
  core(on, (p, sock) => ((sock ?? '').length > 100 ? 'down' : cardsWait(p)), clock)
  on('classic.PermissionRequest', () => ({}))
  on('tool.check', () => ({ decision: 'ask' }))
  await $.session.start(START)
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf build' },
    permission_mode: 'default',
  })
  expect(r.decision).toBeUndefined()
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'ls' } })).decision).toBe('ask')
})

test('LWR9 socket path over 100 bytes: the plugin does not try to connect to this socket (neither the core nor the plugin uses sockets)', async ($, on) => {
  const clock = window(on, { HOME: LONG_HOME })
  const seen = core(
    on,
    (p) =>
      p.includes('/decision')
        ? { status: 200, body: { state: 'decided', decision: { behavior: 'deny' } } }
        : cardsWait(p),
    clock,
  )
  on('classic.PermissionRequest', () => ({}))
  await $.session.start(START)
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf build' },
    permission_mode: 'default',
  })
  expect(seen.filter((s) => (s.socketPath ?? '').length > 100).map((s) => s.path)).toEqual([])
  expect(r.decision).toBeUndefined()
})

test('LWR10 tool_start carries file (the path read or written)', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(START)
  await $.tool.call({ tool: 'Read', file_path: '/work/p/a.ts' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/p/b.ts', old_string: 'x', new_string: 'y' })
  await $.tool.call({ tool: 'Write', file_path: '/work/p/c.ts', content: 'z' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(100)
  const starts = events(seen).filter((e) => e.kind === 'tool_start')
  expect(starts.map((e) => [e.tool, e.file])).toEqual([
    ['Read', '/work/p/a.ts'],
    ['Edit', '/work/p/b.ts'],
    ['Write', '/work/p/c.ts'],
    ['Bash', undefined],
  ])
})

test('LWR10b the window\'s own checklist: the desktop plan listing, moving one step on and the wrap-up ticking are all reported as checklist; a subtask\'s is not', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(START)
  await $.tool.call({
    tool: 'mcp__ccd_turn__update_plan',
    items: [
      { content: 'Work out the integration details', status: 'in_progress' },
      { content: 'Backend: send the code', status: 'pending' },
    ],
  })
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', advance: true, agentId: 'a1' })
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', advance: true })
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'done' })
  await clock.advance(100)
  const lists = events(seen).filter((e) => e.kind === 'checklist')
  expect(lists.map(({ seq: _s, at: _a, ...e }) => e)).toEqual([
    {
      kind: 'checklist',
      items: [
        { text: 'Work out the integration details', status: 'in_progress' },
        { text: 'Backend: send the code', status: 'pending' },
      ],
    },
    { kind: 'checklist', advance: true },
    { kind: 'checklist', wrap_up: true },
  ])
})

test('LWR10c a wrap-up is not completion: when the turn ends with a helper still running nothing is ticked, and only with none is it ticked', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  let agents = [{ id: 'a1', status: 'running', description: 'edit the README', type: 'general-purpose', prompt: 'x' }]
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({ value: agents }))
  const end = (turnId: string) =>
    $.turn.complete({ turnId, answer: 'still working', durationMs: 5, isAborted: false, reason: 'answer' })
  await $.session.start(START)
  // Wrap-up midway: a helper is still running in the background.
  await $.turn.start({ text: 'edit', turnId: 'u1' })
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'still working' })
  await end('u1')
  await clock.advance(100)
  const done = () => events(seen).filter((e) => e.kind === 'checklist' && e.all_done === true).length
  expect(done()).toBe(0)
  // The helpers are all done, and wrapping up again ticks it.
  agents = [{ id: 'a1', status: 'completed', description: 'edit the README', type: 'general-purpose', prompt: 'x' }]
  await $.turn.start({ text: 'carry on', turnId: 'u2' })
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'done' })
  await end('u2')
  await clock.advance(100)
  expect(done()).toBe(1)
  // A turn without a wrap-up is not ticked.
  await $.turn.start({ text: 'ask again', turnId: 'u3' })
  await end('u3')
  await clock.advance(100)
  expect(done()).toBe(1)
})

test('LWR10d the desktop plan ends without a wrap-up call (done, yet stuck at 0/1): when the turn ends normally with no helper running turn_done is reported; a stopped turn and a terminal window\'s list are not reported', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  let agents: { id: string; status: string; description: string; type: string; prompt: string }[] = []
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({ value: agents }))
  const end = (turnId: string, isAborted = false) =>
    $.turn.complete({ turnId, answer: 'installed', durationMs: 5, isAborted, reason: 'answer' })
  const plan = () =>
    $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'Install on the tablet', status: 'in_progress' }] })
  const done = () => events(seen).filter((e) => e.kind === 'checklist' && e.turn_done === true).length
  await $.session.start(START)
  // Only a plan was listed and then the answer came, with no wrap-up call.
  await $.turn.start({ text: 'install', turnId: 'u1' })
  await plan()
  await end('u1')
  await clock.advance(100)
  expect(done()).toBe(1)
  // A stopped turn does not count as done.
  await $.turn.start({ text: 'install again', turnId: 'u2' })
  await plan()
  await end('u2', true)
  await clock.advance(100)
  expect(done()).toBe(1)
  // A helper is still running.
  agents = [{ id: 'a1', status: 'running', description: 'edit the README', type: 'general-purpose', prompt: 'x' }]
  await $.turn.start({ text: 'install again', turnId: 'u3' })
  await plan()
  await end('u3')
  await clock.advance(100)
  expect(done()).toBe(1)
  // The turn after the helpers finished lists no plan again: it is still the desktop plan and is reported as before.
  agents = []
  await $.turn.start({ text: 'carry on', turnId: 'u4' })
  await end('u4')
  await clock.advance(100)
  expect(done()).toBe(2)
  // Switched to a terminal window's list (TodoWrite): it marks its own completion and is not ticked for it.
  await $.turn.start({ text: 'list a checklist', turnId: 'u5' })
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'one', status: 'in_progress' }] })
  await end('u5')
  await clock.advance(100)
  expect(done()).toBe(2)
})

// ---------------------------------------------------------------- hello, swapping the plugin, letting go on error, event fields

test('LWR11 hello carries claude_version and started_by; model and permission_mode are not in hello', async ($, on) => {
  window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  on('session.version', () => ({ value: { version: '2.1.325', base: '2.1.325' } }))
  on('session.model', () => ({ value: 'claude-haiku-4-5' }))
  await $.session.start(START)
  const hello = seen.find((s) => s.path === '/v1/hello')?.body ?? {}
  expect(hello.claude_version).toBe('2.1.325')
  expect(hello.started_by).toBe('user')
  // model and permission_mode are not sent in hello: the model is in each request's usage and the permission mode is on each card
  expect(hello.model).toBeUndefined()
  expect(hello.permission_mode).toBeUndefined()
})
test('LWR12 the core replies plugin_too_old: when the window is idle (the turn ended, no card waiting) /reload-plugins is run once', async ($, on) => {
  const clock = window(on)
  core(on, (p) => (p === '/v1/hello' ? { status: 200, body: { accept: false, reason: 'plugin_too_old' } } : 'down'))
  const runs: string[] = []
  on('command.run', (_: unknown, e: { command: string }) => {
    runs.push(e.command)
    return {}
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await clock.advance(1_000)
  expect(runs).toEqual([])
  await $.turn.start({ text: 'a', turnId: 'u1' })
  await $.turn.complete({ turnId: 'u1', answer: '', durationMs: 5, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  expect(runs).toEqual(['reload-plugins'])
})
test('LWR12b a desktop window (not a terminal) does not run /reload-plugins itself even with a new plugin: it would be refused there, and a refusal surfaces in the person\'s conversation as if they had typed it', async ($, on) => {
  const clock = window(on)
  core(on, (p) => (p === '/v1/hello' ? { status: 200, body: { accept: true, newer_plugin: true } } : OK))
  const runs: string[] = []
  on('command.run', (_: unknown, e: { command: string }) => {
    runs.push(e.command)
    return {}
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ ...START, surface: 'desktop' })
  await $.turn.start({ text: 'a', turnId: 'u1' })
  await $.turn.complete({ turnId: 'u1', answer: '', durationMs: 5, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  expect(runs).toEqual([])
})
test('LWR13 the plugin itself fails inside a hook: that step lets go as if the core were away (no answer) and no plugin_error event is sent', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? OK : 'down'))
  on('classic.PermissionRequest', () => ({}))
  await $.session.start(START)
  // The input the engine gives is one the plugin cannot handle (as if the official interface changed): JSON.stringify throws when the plugin compares cards, and the hook is skipped
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'ls', n: 10n } as never,
    permission_mode: 'default',
  })
  await clock.advance(100)
  expect(r.decision).toBeUndefined()
  expect(events(seen).some((e) => e.kind === 'plugin_error')).toBe(false)
})
test('LWR14 turn_complete carries reason and ms', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await $.turn.start({ text: 'fix it', turnId: 'u1' })
  await $.turn.complete({ turnId: 'u1', answer: 'all good', durationMs: 1234, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  const done = events(seen).find((e) => e.kind === 'turn_complete')
  expect(done?.aborted).toBe(false)
  expect(done?.reason).toBe('answer')
  expect(done?.ms).toBe(1234)
})

test('LWR15 tool_done carries background_task (the id of the task moved to the background)', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : OK))
  on('tool.call', () => ({ result: { backgroundTaskId: 'b7' } }))
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  await clock.advance(100)
  const done = events(seen).find((e) => e.kind === 'tool_done')
  expect(done?.background_task).toBe('b7')
})
