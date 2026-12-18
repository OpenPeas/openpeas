// The plugin wired onto Claude Code (claude plugin test plugin).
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

test('W1 say hello as soon as the window opens: over the socket under HOME, with the window id and folder', async ($, on) => {
  window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : 'down'))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const hello = seen.find((s) => s.path === '/v1/hello')
  expect(hello?.socketPath).toBe('/x/me/Library/Application Support/CouchShip/run/plugin.sock')
  expect(hello?.body?.window).toBe('w1')
  expect(hello?.body?.cwd).toBe('/work/p')
  expect(hello?.body?.bridge).toBe(1)
})

test('W2 COUCHSHIP_DATA_DIR moves the socket (for tests and development)', async ($, on) => {
  window(on, { HOME: '/x/me', COUCHSHIP_DATA_DIR: '/tmp/ppc' })
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : 'down'))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  expect(seen[0]?.socketPath).toBe('/tmp/ppc/run/plugin.sock')
})

test('W3 permission request: a card is raised only when the user\'s own hooks did not decide; allowed on the phone, allow is handed back', async ($, on) => {
  window(on)
  const seen = core(on, (p) => {
    if (p === '/v1/hello') return HELLO
    if (p === '/v1/cards') return { status: 200, body: { route: 'ask' } }
    if (p.includes('/decision')) return { status: 200, body: { state: 'decided', decision: { behavior: 'allow' } } }
    return 'down'
  })
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'npm test' },
    permission_mode: 'default',
  })
  expect(r.decision).toEqual({ behavior: 'allow' })
  const card = seen.find((s) => s.path === '/v1/cards')
  expect(card?.body?.tool).toBe('Bash')
  expect(card?.body?.input).toEqual({ command: 'npm test' })
  expect(seen.some((s) => s.path.endsWith('/left'))).toBe(false)
})

test('W3b the core says hand it back to the window (the allow was lost, no card): the window asks by itself, and the core is told to make a card the phone can answer', async ($, on) => {
  window(on)
  const seen = core(on, (p) => {
    if (p === '/v1/hello') return HELLO
    if (p === '/v1/cards') return { status: 200, body: { route: 'ask' } }
    if (p.includes('/decision')) return { status: 200, body: { state: 'pass' } }
    if (p.endsWith('/left')) return { status: 200, body: {} }
    return 'down'
  })
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'sqlite3 -readonly t.db .tables' },
    permission_mode: 'manual',
  })
  expect(r.decision).toBeUndefined()
  const card = seen.find((s) => s.path === '/v1/cards')
  const left = seen.find((s) => s.path.endsWith('/left'))
  expect(left?.path).toBe(`/v1/cards/${card?.body?.card_id}/left`)
  expect(left?.body?.tool).toBe('Bash')
  expect(left?.body?.input).toEqual({ command: 'sqlite3 -readonly t.db .tables' })
  expect(left?.body?.window).toBe('w1')
})

test('W4 the user\'s own hook already decided: follow it, no card', async ($, on) => {
  window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : { status: 200, body: { route: 'ask' } }))
  on('classic.PermissionRequest', () => ({ decision: { behavior: 'deny', message: 'my own rule' } }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /' },
    permission_mode: 'default',
  })
  expect(r.decision).toEqual({ behavior: 'deny', message: 'my own rule' })
  expect(seen.some((s) => s.path === '/v1/cards')).toBe(false)
})

test('W5 the core is away: the permission request is not answered at all and the window asks as usual (wait a few minutes, and the window\'s own dialog is still open)', async ($, on) => {
  const clock = window(on)
  core(on, () => 'down')
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const asked = $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /' },
    permission_mode: 'default',
  })
  for (let i = 0; i < 85; i++) await clock.advance(5_000)
  const r = await asked
  expect(r.decision).toBeUndefined()
})

test('W6 the core took the card, vanished while waiting for the answer and did not come back in 15 seconds: still not answered', async ($, on) => {
  const clock = window(on)
  let up = true
  core(on, (p) =>
    p === '/v1/hello' ? (up ? HELLO : 'down') : p === '/v1/cards' ? { status: 200, body: { route: 'ask' } } : 'down',
  )
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  up = false
  const asked = $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /' },
    permission_mode: 'default',
  })
  for (let i = 0; i < 17; i++) await clock.advance(1_000)
  const r = await asked
  expect(r.decision).toBeUndefined()
})

test('W7b words said midway through a turn are reported step by step, and the last step\'s, once reported, is not reported again when the turn ends', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  const says = ['Let me look at the folder first.', '', 'There are 2 files.']
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number; agentId?: string }) {
    const text = e.agentId ? 'helper words' : (says[e.index] ?? '')
    yield { kind: 'text', index: 0, text }
    const last = e.index === says.length - 1
    return {
      turnId: e.turnId,
      index: e.index,
      answer: text,
      toolUses: [],
      stopReason: last ? 'end_turn' : 'tool_use',
      usage: null,
    }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'how many files are there', turnId: 'u1' })
  for (let i = 0; i < says.length; i++) {
    const s = $.turn.step({ turnId: 'u1', index: i, model: 'claude-haiku-5-5', messageCount: 1 })
    for (;;) if ((await s.next()).done) break
  }
  // What a subtask says is not what this window says
  const sub = $.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'a1' })
  for (;;) if ((await sub.next()).done) break
  await $.turn.complete({ turnId: 'u1', answer: 'There are 2 files.', durationMs: 5, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  const texts = seen
    .flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
    .filter((e) => e.kind === 'text')
    .map(({ seq: _s, at: _a, ...e }) => e)
  expect(texts).toEqual([
    { kind: 'text', turn_id: 'u1', step: 0, mid: true, text: 'Let me look at the folder first.' },
    { kind: 'text', turn_id: 'u1', step: 2, text: 'There are 2 files.' },
  ])
})

test('W7c what is happening right now inside a request: sent reports thinking, text coming out reports writing (with the text), a tool call reports the tool and file, a finished step reports the words first and then done; a helper\'s is not reported', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number; agentId?: string }) {
    yield { kind: 'thinking', index: 0, text: '' }
    yield { kind: 'text', index: 1, text: 'Let me make the edit first.' }
    yield { kind: 'tool', index: 2, id: 'c1', name: 'Edit' }
    yield { kind: 'input', index: 2, json: '{"file_path":"/work/p/src/app.ts","old_string":"a"' }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'Let me make the edit first.',
      toolUses: [],
      stopReason: 'tool_use',
      usage: null,
    }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(100)
  await $.turn.start({ text: 'make an edit', turnId: 'u1' })
  const s = $.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-5-5', messageCount: 1 })
  for (;;) if ((await s.next()).done) break
  const sub = $.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'a1' })
  for (;;) if ((await sub.next()).done) break
  await clock.advance(100)
  const got = seen
    .flatMap((x) => (x.path === '/v1/events' ? (x.body?.events as Record<string, unknown>[]) : []))
    .filter((e) => e.kind === 'live' || e.kind === 'text')
    .map(({ seq: _s, at: _a, ...e }) => e)
  expect(got).toEqual([
    { kind: 'live', turn_id: 'u1', step: 0, phase: 'thinking' },
    { kind: 'live', turn_id: 'u1', step: 0, phase: 'writing', text: 'Let me make the edit first.' },
    { kind: 'live', turn_id: 'u1', step: 0, phase: 'tool', tool: 'Edit' },
    { kind: 'live', turn_id: 'u1', step: 0, phase: 'tool', tool: 'Edit', what: 'app.ts' },
    { kind: 'text', turn_id: 'u1', step: 0, mid: true, text: 'Let me make the edit first.' },
    { kind: 'live', turn_id: 'u1', step: 0, phase: 'done' },
  ])
})

test('W7d a request stopped midway: every chunk received is handed on unchanged, and the "right now" state is cleared all the same', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  // Claude Code itself guards the shape of chunks (a chunk with a missing field never reaches the plugin, and the test tools block it the same way)
  const odd = [
    { kind: 'thinking', index: 0, text: '' },
    { kind: 'text', index: 1, text: 'halfway through writing' },
  ]
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number }) {
    for (const c of odd) yield c
    // Stop here and go no further: the outside asks for no next chunk
    await new Promise(() => {})
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(100)
  await $.turn.start({ text: 'make an edit', turnId: 'u1' })
  const s = $.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-5-5', messageCount: 1 })
  const chunks: unknown[] = []
  for (let i = 0; i < odd.length; i++) chunks.push((await s.next()).value)
  expect(chunks).toEqual(odd)
  // The person pressed stop: this request is read no further
  void s.return?.(undefined)
  await clock.advance(100)
  const got = seen
    .flatMap((x) => (x.path === '/v1/events' ? (x.body?.events as Record<string, unknown>[]) : []))
    .filter((e) => e.kind === 'live')
    .map((e) => e.phase)
  expect(got).toEqual(['thinking', 'writing', 'done'])
})

test('W7 what happens in the window is reported to the core: a turn starting, a command run, this turn\'s answer, the end', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'fix it', turnId: 'u1' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await $.turn.complete({ turnId: 'u1', answer: 'all good', durationMs: 5, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  const kinds = seen
    .filter((s) => s.path === '/v1/events')
    .flatMap((s) => ((s.body?.events ?? []) as { kind: string }[]).map((e) => e.kind))
  expect(kinds).toEqual(['turn_start', 'tool_start', 'tool_done', 'text', 'turn_complete'])
  const tool = seen
    .flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
    .find((e) => e.kind === 'tool_start')
  expect(tool?.command).toBe('npm test')
})

test('W8 the window changed directory (the desktop app first opens a session in a spare folder): cwd is reported once before a turn starts and once on CwdChanged, and not when unchanged', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  let root = '/tmp/claude-spare/spare-9WNphy'
  on('session.root', () => ({ value: root }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('classic.CwdChanged', () => ({}))
  await $.session.start({ cwd: '/tmp/claude-spare/spare-9WNphy', surface: 'desktop', isInteractive: true })
  root = '/private/tmp/pp-c22-work'
  await $.turn.start({ text: 'first line', turnId: 'u1' })
  await $.turn.start({ text: 'second line', turnId: 'u2' })
  await $.classic.CwdChanged({ old_cwd: '/private/tmp/pp-c22-work', new_cwd: '/private/tmp/other' })
  await clock.advance(100)
  const events = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  expect(events.map((e) => e.kind)).toEqual(['cwd', 'turn_start', 'turn_start', 'cwd'])
  expect(events.filter((e) => e.kind === 'cwd').map((e) => e.cwd)).toEqual([
    '/private/tmp/pp-c22-work',
    '/private/tmp/other',
  ])
})

test('W9 the core is asked before a tool runs: when it says deny (a deny rule you added) the call is refused with the reason; none goes on as usual', async ($, on) => {
  window(on)
  let verdict: unknown = { verdict: 'deny', reason: 'The user refuses it', rule_id: 'r1' }
  const seen = core(on, (p) =>
    p === '/v1/hello' ? HELLO : p === '/v1/check' ? { status: 200, body: verdict } : 'down',
  )
  on('tool.check', () => ({ decision: 'ask' })) // Nothing decided before: if the plugin adds an allow itself it will be caught
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.tool.check({ tool: 'Bash', input: { command: 'git reset --hard' } })
  expect(r.decision).toBe('deny')
  expect(r.reason).toBe('The user refuses it')
  const asked = seen.find((s) => s.path === '/v1/check')
  expect(asked?.body?.tool).toBe('Bash')
  expect(asked?.body?.window).toBe('w1')
  verdict = { verdict: 'none' }
  const ok = await $.tool.check({ tool: 'Bash', input: { command: 'ls' } })
  expect(ok.decision).toBe('ask')
})

test('W10 the core is away: neither block nor allow, the verdict beneath stays, and no extra program is started', async ($, on) => {
  window(on)
  core(on, () => 'down')
  const runs: unknown[] = []
  on('process.run', (_: unknown, e: unknown) => {
    runs.push(e)
    return { deny: 'not here' }
  })
  let beneath: 'allow' | 'ask' = 'ask'
  on('tool.check', () => ({ decision: beneath }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const check = () => $.tool.check({ tool: 'Bash', input: { command: 'git push -f' } })
  expect((await check()).decision).toBe('ask')
  beneath = 'allow'
  expect((await check()).decision).toBe('allow')
  expect(runs).toEqual([])
})

test('W11 the user\'s own rule or hook already refused: the core is not asked', async ($, on) => {
  window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : { status: 200, body: { verdict: 'none' } }))
  on('tool.check', () => ({ decision: 'deny', reason: 'user rule' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.tool.check({ tool: 'Bash', input: { command: 'rm x' } })
  expect(r).toEqual({ decision: 'deny', reason: 'user rule' })
  expect(seen.some((s) => s.path === '/v1/check')).toBe(false)
})

test('W12 a subtask\'s card carries the subtask id as agent; the main loop\'s card has agent null', async ($, on) => {
  window(on)
  const seen = core(on, (p) => {
    if (p === '/v1/hello') return HELLO
    if (p === '/v1/cards') return { status: 200, body: { route: 'ask' } }
    return { status: 200, body: { state: 'decided', decision: { behavior: 'deny' } } }
  })
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'a' },
    permission_mode: 'default',
    agent_id: 'a1',
  })
  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'b' }, permission_mode: 'default' })
  const cards = seen.filter((s) => s.path === '/v1/cards')
  expect(cards[0]?.body?.agent).toBe('a1')
  expect(cards[1]?.body?.agent).toBe(null)
})

test('W13 hello carries the Claude Code version and who opened the window', async ($, on) => {
  window(on)
  on('session.version', () => ({ value: { version: '2.1.322', base: '2.1.322' } }))
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : 'down'))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const hello = seen.find((s) => s.path === '/v1/hello')
  expect(hello?.body?.claude_version).toBe('2.1.322')
  expect(hello?.body?.started_by).toBe('user')
})

test('W14 hello goes out even when the version cannot be had; a window run with -p is bg', async ($, on) => {
  window(on)
  on('session.version', () => ({ deny: 'no version here' }))
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : 'down'))
  await $.session.start({ cwd: '/work/p', surface: null, isInteractive: false })
  const hello = seen.find((s) => s.path === '/v1/hello')
  expect(hello?.body?.claude_version).toBe(undefined)
  expect(hello?.body?.started_by).toBe('bg')
})

test('W15 event fields follow the protocol: files read and written, the id of a task moved to the background, how a turn ended and how long it took', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('tool.call', (_: unknown, e: { tool: string }) =>
    e.tool === 'Bash' ? { result: { backgroundTaskId: 'bg7' } } : { result: {} },
  )
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'fix it', turnId: 'u1' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/p/a.ts', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  await $.tool.call({ tool: 'Agent', description: 'look up some material', prompt: 'a very long brief' })
  await $.tool.call({ tool: 'WebSearch', query: 'swiftui timeline' })
  await $.turn.complete({ turnId: 'u1', answer: '', durationMs: 4200, isAborted: false, reason: 'answer' })
  await clock.advance(100)
  const ev = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  expect(ev.find((e) => e.kind === 'tool_start' && e.tool === 'Edit')?.file).toBe('/work/p/a.ts')
  // What a helper was sent to do, what was searched for; not the helper's whole brief.
  expect(ev.find((e) => e.kind === 'tool_start' && e.tool === 'Agent')?.what).toBe('look up some material')
  expect(ev.find((e) => e.kind === 'tool_start' && e.tool === 'WebSearch')?.what).toBe('swiftui timeline')
  expect(ev.find((e) => e.kind === 'tool_start' && e.tool === 'Edit')?.what).toBe(undefined)
  expect(ev.find((e) => e.kind === 'tool_done' && e.tool === 'Bash')?.background_task).toBe('bg7')
  expect(ev.find((e) => e.kind === 'tool_done' && e.tool === 'Edit')?.background_task).toBe(undefined)
  const done = ev.find((e) => e.kind === 'turn_complete')
  expect(done?.reason).toBe('answer')
  expect(done?.ms).toBe(4200)
})

test('W16 socket path over 100 bytes: the plugin does not try to connect and treats the core as away; the permission request is let go as usual', async ($, on) => {
  window(on, { HOME: `/x/${'x'.repeat(66)}` })
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : { status: 200, body: { route: 'ask' } }))
  on('classic.PermissionRequest', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'ls' },
    permission_mode: 'default',
  })
  expect(r.decision).toBe(undefined)
  expect(seen.length).toBe(0)
})

test('W17 the pre-run check carries the window\'s permission mode', async ($, on) => {
  window(on)
  const seen = core(on, (p) =>
    p === '/v1/hello'
      ? HELLO
      : p === '/v1/check'
        ? { status: 200, body: { verdict: 'none' } }
        : { status: 200, body: {} },
  )
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.UserPromptSubmit', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.classic.UserPromptSubmit({ prompt: 'fix it', permission_mode: 'acceptEdits' })
  await $.tool.check({ tool: 'Bash', input: { command: 'ls' } })
  const asked = seen.find((s) => s.path === '/v1/check')
  expect(asked?.body?.permission_mode).toBe('acceptEdits')
  expect(asked?.body?.window).toBe('w1')
  expect(asked?.body?.tool).toBe('Bash')
})

test('W17b the permission mode changed midway through a turn (Shift+Tab, or switching to no-asking after a plan is approved): the next command\'s pre-run check carries the new one; a subtask\'s does not count as the window\'s', async ($, on) => {
  window(on)
  const seen = core(on, (p) =>
    p === '/v1/hello'
      ? HELLO
      : p === '/v1/check'
        ? { status: 200, body: { verdict: 'none' } }
        : { status: 200, body: {} },
  )
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.UserPromptSubmit', () => ({}))
  on('classic.PostToolBatch', () => ({}))
  on('classic.Stop', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const check = () => $.tool.check({ tool: 'Bash', input: { command: 'ls' } })
  await $.classic.UserPromptSubmit({ prompt: 'fix it', permission_mode: 'plan' })
  await check()
  await $.classic.PostToolBatch({ tool_calls: [], permission_mode: 'auto' })
  await check()
  await $.classic.PostToolBatch({ tool_calls: [], permission_mode: 'default', agent_id: 'a1' })
  await check()
  // Changed at the end of a turn: the next turn, even one not started by typing (woken by a finished background command), carries the new one too.
  await $.classic.Stop({ stop_hook_active: false, permission_mode: 'acceptEdits' })
  await check()
  const modes = seen.filter((s) => s.path === '/v1/check').map((s) => s.body?.permission_mode)
  expect(modes).toEqual(['plan', 'auto', 'auto', 'acceptEdits'])
})

// The order in a real window (the permission level shown on top of the conversation page differed from the window's actual one): first prompt.submit
// says who started this turn, then comes the hook carrying the mode. Every turn the person started records the mode; one from another session or opened by a background notification does not.
test('W17d every turn the person sent (typed on the computer, or sent from the phone through the plugin) records the window\'s mode; a turn opened by another session\'s line does not', async ($, on) => {
  window(on)
  const seen = core(on, (p) =>
    p === '/v1/hello'
      ? HELLO
      : p === '/v1/check'
        ? { status: 200, body: { verdict: 'none' } }
        : { status: 200, body: {} },
  )
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.UserPromptSubmit', () => ({}))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  const check = () => $.tool.check({ tool: 'Bash', input: { command: 'ls' } })
  await $.prompt.submit({ text: 'fix it', origin: { kind: 'composer' } })
  await $.classic.UserPromptSubmit({ prompt: 'fix it', permission_mode: 'auto' })
  await check()
  // Switched a level in the window, then typed another line.
  await $.prompt.submit({ text: 'carry on', origin: { kind: 'composer' } })
  await $.classic.UserPromptSubmit({ prompt: 'carry on', permission_mode: 'acceptEdits' })
  await check()
  // A line sent by another session: Claude Code runs this turn on "Ask every time", which is not the window's own mode.
  await $.prompt.submit({ text: 'words from another session', origin: { kind: 'peer' } })
  await $.classic.UserPromptSubmit({ prompt: 'words from another session', permission_mode: 'default' })
  await check()
  // Words sent from the phone (put in by the plugin on the person's behalf).
  await $.prompt.submit({ text: 'words from the phone', origin: { kind: 'plugin', name: 'couchship', asUser: true } })
  await $.classic.UserPromptSubmit({ prompt: 'words from the phone', permission_mode: 'auto' })
  await check()
  const modes = seen.filter((s) => s.path === '/v1/check').map((s) => s.body?.permission_mode)
  expect(modes).toEqual(['auto', 'acceptEdits', 'acceptEdits', 'auto'])
})

// Switched to "Allow all" while Claude is thinking about the next step: look at whether this step asks the person at all.
const refuses = (p: string, b: Record<string, unknown> | undefined) =>
  p === '/v1/hello'
    ? HELLO
    : p === '/v1/check'
      ? {
          status: 200,
          body: ['auto', 'bypassPermissions'].includes(String(b?.permission_mode))
            ? { verdict: 'deny', reason: 'The user refuses git reset' }
            : { verdict: 'none' },
        }
      : { status: 200, body: {} }

test('W17c a step that was allowed directly without asking, no rule, and not read-only (switched to no-asking midway through a turn): checked as no-asking; one allowed by a rule and read-only ones stay as before', async ($, on) => {
  window(on)
  const seen = core(on, refuses)
  let verdict: { decision: 'allow' | 'ask'; rule?: string } = { decision: 'allow' }
  on('tool.check', () => verdict)
  on('classic.UserPromptSubmit', () => ({}))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.classic.UserPromptSubmit({ prompt: 'ok', permission_mode: 'default' })
  const check = () => $.tool.check({ tool: 'Bash', input: { command: 'git reset --hard' } })
  const r = await check()
  expect(r.decision).toBe('deny')
  expect(r.reason).toBe('The user refuses git reset')
  verdict = { decision: 'allow', rule: 'Bash(git reset:*)' }
  expect((await check()).decision).toBe('allow')
  verdict = { decision: 'ask' }
  expect((await check()).decision).toBe('ask')
  expect(seen.filter((s) => s.path === '/v1/check').map((s) => s.body?.permission_mode)).toEqual([
    'bypassPermissions',
    'default',
    'default',
  ])
  // What is shown on the task only follows what the window reports itself: the stand-in "Allow all" does not count as the window's mode
  // (the window was clearly in auto, yet the top of the conversation page said "Allow all").
  expect(seen.filter((s) => s.path === '/v1/check').map((s) => s.body?.window_mode)).toEqual([
    'default',
    'default',
    'default',
  ])
})

test('W18 text typed on the computer with attachments: the prompt event carries the attachment names', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : { status: 200, body: {} }))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({
    text: 'take a look at this picture',
    origin: { kind: 'composer' },
    attachments: [
      { type: 'image', mediaType: 'image/png', filename: 'shot.png', id: 'm1' },
      { type: 'image', mediaType: 'image/png', id: 'm2' },
    ],
  })
  await clock.advance(100)
  const ev = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  const p = ev.find((e) => e.kind === 'prompt')
  expect(p?.text).toBe('take a look at this picture')
  expect(p?.attachments).toEqual(['shot.png', 'image'])
})

test('W18b a pasted image cannot be read (in the test $.prompt.media gives no content): the words and attachment names are reported as usual and /v1/images is not called', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : { status: 200, body: {} }))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({
    text: 'take a look at this picture',
    origin: { kind: 'composer' },
    attachments: [{ type: 'image', mediaType: 'image/png', filename: 'shot.png', id: 'm1' }],
  })
  await clock.advance(100)
  const ev = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  const p = ev.find((e) => e.kind === 'prompt')
  expect(p?.text).toBe('take a look at this picture')
  expect(p?.attachments).toEqual(['shot.png'])
  expect(p?.images).toBe(undefined)
  expect(seen.some((s) => s.path === '/v1/images')).toBe(false)
})

// A question handed back to the window, answered from the phone (src/asked.ts).
test('W19 the core sends an answer after the question was handed back to the window: this tool call returns at once with the answer and does not wait for the window\'s own dialog', async ($, on) => {
  const clock = window(on)
  const questions = [{ question: 'Which?', header: 'W', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }]
  let card = ''
  let sent = false
  const seen = core(on, (p, body) => {
    if (p === '/v1/hello') return HELLO
    if (p === '/v1/cards') {
      card = String(body?.card_id)
      return { status: 200, body: { route: 'ask' } }
    }
    if (p.includes('/decision')) return { status: 200, body: { state: 'pass' } }
    if (p.startsWith('/v1/next') && card && !sent) {
      sent = true
      const decision = { behavior: 'allow', updatedInput: { answers: { 'Which?': 'B' } } }
      return { status: 200, body: { cmd: { cmd_id: 'k1', kind: 'answer', card_id: card, decision } } }
    }
    return { status: 200, body: {} }
  })
  on('classic.PermissionRequest', () => ({}))
  // The window's own dialog: nobody ever answers
  on('tool.call', async () => {
    await $.classic.PermissionRequest({
      tool_name: 'AskUserQuestion',
      tool_input: { questions },
      permission_mode: 'default',
    })
    return new Promise(() => {})
  })
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const call = $.tool.call({ tool: 'AskUserQuestion', questions } as never)
  await clock.advance(2_000)
  const r = (await call) as { result?: unknown }
  expect(r.result).toEqual({ questions, answers: { 'Which?': 'B' } })
  expect(seen.find((s) => s.path === '/v1/results')?.body?.outcome).toBe('answered')
})

// Auto mode refuses the last step and the window only pops up its dialog after the turn: no PermissionRequest (src/blocked.ts).
test('W20 the last step is refused by auto mode: after this turn\'s events are reported that step is handed to the core; allowed on the phone, it is put into the window as the person\'s own words', async ($, on) => {
  const clock = window(on)
  let card = ''
  let sent = false
  const said: { text: string; asUser?: true }[] = []
  const seen = core(on, (p) => {
    if (p === '/v1/hello') return HELLO
    const left = /^\/v1\/cards\/(.+)\/left$/.exec(p)
    if (left) {
      card = left[1] ?? ''
      return { status: 200, body: {} }
    }
    if (p.startsWith('/v1/next') && card && !sent) {
      sent = true
      return {
        status: 200,
        body: { cmd: { cmd_id: 'k1', kind: 'answer', card_id: card, decision: { behavior: 'allow' } } },
      }
    }
    return { status: 200, body: {} }
  })
  const input = { command: 'send.sh hi', description: 'Send the result to the customer' }
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.PermissionDenied', () => ({}))
  on('prompt.submit', (_: unknown, e: { text: string; origin: { kind: string; asUser?: true } }) => {
    said.push({ text: e.text, asUser: e.origin.asUser })
    void $.turn.start({ turnId: 'T2' } as never)
    return { text: e.text }
  })
  on('tool.call', async (_: unknown, e: { tool_use_id?: string }) => {
    await $.classic.PermissionDenied({
      tool_name: 'Bash',
      tool_input: input,
      tool_use_id: e.tool_use_id,
      reason: '[Unsanctioned Communication]',
      permission_mode: 'auto',
    } as never)
    return { deny: 'denied by auto mode' }
  })
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await $.turn.start({ turnId: 'T1' } as never)
  await $.tool.call({ tool: 'Bash', ...input } as never)
  await $.turn.complete({ turnId: 'T1', isAborted: false, answer: 'Not sent yet.' } as never)
  await clock.advance(3_000)
  const left = seen.findIndex((s) => s.path.endsWith('/left'))
  expect(seen[left]?.body?.tool).toBe('Bash')
  expect(seen[left]?.body?.input).toEqual(input)
  const ended = seen.findIndex((s) => s.path === '/v1/events' && JSON.stringify(s.body).includes('turn_complete'))
  expect(ended >= 0 && ended < left).toBe(true)
  expect(said.length).toBe(1)
  expect(said[0]?.text.includes('Send the result to the customer')).toBe(true)
  expect(seen.find((s) => s.path === '/v1/results')?.body?.outcome).toBe('answered')
})

/** Refused -> allowed on the phone -> done with a different call -> after the turn the window is still on the allow dialog. */
async function askedAgain($: any, on: any, answer: 'allow' | undefined) {
  const clock = window(on)
  const cards: string[] = []
  let sent = false
  const said: string[] = []
  const stopped: string[] = []
  const seen = core(on, (p) => {
    if (p === '/v1/hello') return HELLO
    const left = /^\/v1\/cards\/(.+)\/left$/.exec(p)
    if (left) {
      cards.push(left[1] ?? '')
      return { status: 200, body: {} }
    }
    if (p.startsWith('/v1/next') && cards.length && answer && !sent) {
      sent = true
      const cmd = { cmd_id: 'k1', kind: 'answer', card_id: cards[0], decision: { behavior: answer } }
      return { status: 200, body: { cmd } }
    }
    return { status: 200, body: {} }
  })
  const input = { command: 'git push', description: 'merge into the main line' }
  let refuse = true
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.abort', (_: unknown, e: { turnId: string }) => {
    stopped.push(e.turnId)
    return { value: undefined }
  })
  on('session.state', (_: unknown, e: { status: string }) => ({ status: e.status }))
  on('classic.PermissionDenied', () => ({}))
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    said.push(e.text)
    void $.turn.start({ turnId: `S${said.length}`, text: e.text })
    return { text: e.text }
  })
  on('tool.call', async (_: unknown, e: { tool_use_id?: string }) => {
    if (!refuse) return { result: 'ok' }
    await $.classic.PermissionDenied({
      tool_name: 'Bash',
      tool_input: input,
      tool_use_id: e.tool_use_id,
      reason: '[Destructive]',
      permission_mode: 'auto',
    })
    return { deny: 'denied by auto mode' }
  })
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await $.session.state({ status: 'busy' })
  await $.turn.start({ turnId: 'T1', text: 'merge' })
  await $.tool.call({ tool: 'Bash', ...input })
  await $.turn.complete({ turnId: 'T1', isAborted: false, answer: 'Refused.' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(3_000)
  expect(cards.length).toBe(1)
  refuse = false
  if (!answer) await $.turn.start({ turnId: 'S1', text: 'do something else first' })
  await $.session.state({ status: 'busy' })
  await $.tool.call({ tool: 'Bash', command: 'git push --all' })
  await $.tool.call({ tool: 'Bash', command: 'git log' })
  await $.turn.complete({ turnId: 'S1', isAborted: false, answer: 'All good.' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(3_000)
  return { seen, cards, said, stopped }
}

test('W20b a step allowed on the phone and already done, and the window pops up again: it is closed from here, no card is raised, and it is not reported as a new turn', async ($, on) => {
  const { seen, cards, said, stopped } = await askedAgain($, on, 'allow')
  expect(cards.length).toBe(1)
  expect(said.length).toBe(2)
  expect(said[1]?.includes('already answered')).toBe(true)
  expect(stopped).toEqual(['S2'])
  expect(seen.some((s) => s.path === '/v1/events' && JSON.stringify(s.body).includes('"S2"'))).toBe(false)
})

test('W20c the dialog was not answered, something else was said and a few more steps done, and the window pops up again: the phone gets another card with content', async ($, on) => {
  const { seen, cards, said } = await askedAgain($, on, undefined)
  expect(cards.length).toBe(2)
  expect(said.length).toBe(0)
  expect(seen.filter((s) => s.path.endsWith('/left')).at(-1)?.body?.input).toEqual({
    command: 'git push',
    description: 'merge into the main line',
  })
})

test('W-DRAW a picture Claude draws for the person: the content is reported to the computer when this call ends; failed ones and ones inside a helper are not reported', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('tool.call', (_: unknown, e: { title?: string }) =>
    e.title === 'broken' ? { result: {}, isError: true } : { result: {} },
  )
  on('turn.complete', () => ({ text: '' }))
  const svg = '<svg width="100%" viewBox="0 0 680 120" role="img"><title>t</title></svg>'
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'draw it', turnId: 'u1' })
  await $.tool.call({
    tool: 'mcp__visualize__show_widget',
    tool_use_id: 'd1',
    title: 'two_layouts',
    widget_code: svg,
    loading_messages: ['x'],
  })
  await $.tool.call({ tool: 'mcp__visualize__show_widget', tool_use_id: 'd2', title: 'broken', widget_code: svg })
  await $.tool.call({
    tool: 'mcp__visualize__show_widget',
    tool_use_id: 'd3',
    title: 'helper',
    widget_code: svg,
    agentId: 'a1',
  })
  await $.tool.call({ tool: 'Edit', tool_use_id: 'e1', file_path: '/work/p/a.ts', old_string: 'a', new_string: 'b' })
  await $.turn.complete({ turnId: 'u1', answer: '', isAborted: false })
  await clock.advance(100)
  const ev = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  const done = (id: string) => ev.find((e) => e.kind === 'tool_done' && e.call_id === id)
  expect(done('d1')?.drawing).toEqual({ title: 'two_layouts', code: svg })
  expect(done('d2')?.drawing).toBe(undefined)
  expect(done('d3')?.drawing).toBe(undefined)
  expect(done('e1')?.drawing).toBe(undefined)
  // The tool-start event carries no content: the picture is reported once
  expect(JSON.stringify(ev.filter((e) => e.kind === 'tool_start'))).not.toContain('viewBox')
})

test('W-OFFER the window offers to open another task: one it proposed reports the id and description, the either-or kind is reported while waiting and cleared when it comes back; a withdrawn card reports being cleared', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('tool.call', (_: unknown, e: { tool: string; initiation?: string }) =>
    e.tool === 'mcp__ccd_session__start_session' && e.initiation === 'own_initiative'
      ? {
          result:
            'Proposed "Read README" (task_id: task_a8aae322). The user sees a card and nothing runs until they start it.',
        }
      : { result: 'ok' },
  )
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'take a look', turnId: 'u1' })
  await $.tool.call({
    tool: 'mcp__ccd_session__start_session',
    tool_use_id: 's1',
    initiation: 'own_initiative',
    title: 'Read README',
    prompt: 'read the first line',
    background: 'a read-only trial',
    use_worktree: false,
  })
  await $.tool.call({
    tool: 'mcp__ccd_session__start_session',
    tool_use_id: 's2',
    initiation: 'offer',
    title: 'Split the sign-in page',
  })
  await $.tool.call({ tool: 'mcp__ccd_session__dismiss_task', tool_use_id: 's3', task_id: 'task_a8aae322' })
  await $.turn.complete({ turnId: 'u1', answer: '', isAborted: false })
  await clock.advance(100)
  const ev = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  const mine = ev.filter((e) => e.kind === 'proposal' || e.kind === 'proposal_gone')
  const plain = mine.map(({ kind, id, title, prompt, worktree, wait }) =>
    JSON.parse(JSON.stringify({ kind, id, title, prompt, worktree, wait })),
  )
  expect(plain).toEqual([
    { kind: 'proposal', id: 'task_a8aae322', title: 'Read README', prompt: 'read the first line\n\na read-only trial', worktree: false },
    { kind: 'proposal', id: 's2', title: 'Split the sign-in page', prompt: '', wait: true },
    { kind: 'proposal_gone', id: 's2' },
    { kind: 'proposal_gone', id: 'task_a8aae322' },
  ])
})

test('W-PHONE words sent from the phone: before they go in, a note for Claude only saying "the person is away from the computer" is put in; words from the Mac get none', async ($, on) => {
  const clock = window(on)
  const cmds = [
    { cmd: { cmd_id: 'k1', kind: 'say', text: 'install the new version', from_phone: true } },
    { cmd: { cmd_id: 'k2', kind: 'say', text: 'sent from the Mac' } },
  ]
  core(on, (p) =>
    p === '/v1/hello'
      ? HELLO
      : p.startsWith('/v1/next')
        ? cmds.length
          ? { status: 200, body: cmds.shift() }
          : 'down'
        : { status: 200, body: {} },
  )
  const order: string[] = []
  // biome-ignore lint/suspicious/noExplicitAny: the test kit's next
  on('session.append', (_: unknown, e: { message: { type: string; content: { text: string }[] } }, next: any) => {
    order.push(`note:${e.message.type}:${e.message.content[0]?.text ?? ''}`)
    return next(e)
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    order.push(`say:${e.text}`)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(5_000)
  expect(order.length).toBe(3)
  expect(order[0]?.startsWith('note:user:# The user sent this message from their phone')).toBe(true)
  expect(order[0]).toContain('**要在电脑上做：**') // zh-ok: Chinese heading in the prompt
  expect(order[0]).toContain('mcp__couchship__at_computer')
  expect(order.slice(1)).toEqual(['say:install the new version', 'say:sent from the Mac'])
})

test('W-ATPC Claude registers a step to do at the computer: it is reported to the core without asking permission; one called by a subagent is not reported', async ($, on) => {
  const clock = window(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  const registered: string[] = []
  on('tool.register', (_: unknown, e: { name: string }) => {
    registered.push(e.name)
    return { value: {} }
  })
  on('tool.call', () => ({ result: 'ran beneath' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.tool.call({
    tool: 'mcp__couchship__at_computer',
    tool_use_id: 't1',
    what: 'Type the login password in the dialog that pops up',
    why: 'The password can only be typed on this computer',
  })
  await $.tool.call({ tool: 'mcp__couchship__at_computer', tool_use_id: 't2', what: 'Plug in the phone', agentId: 'a1' })
  await clock.advance(100)
  expect(registered).toContain('at_computer')
  expect(JSON.stringify(r)).toContain('Left with CouchShip')
  const ev = seen.flatMap((s) => (s.path === '/v1/events' ? (s.body?.events as Record<string, unknown>[]) : []))
  expect(ev.filter((e) => e.kind === 'at_computer').map(({ kind, what, why }) => ({ kind, what, why }))).toEqual([
    { kind: 'at_computer', what: 'Type the login password in the dialog that pops up', why: 'The password can only be typed on this computer' },
  ])
  expect(ev.some((e) => e.kind === 'tool_start' && e.tool === 'mcp__couchship__at_computer')).toBe(false)
})

// After /clear, /resume or /branch in the window the process keeps running with a new session id, and Claude Code no longer fires session.start.
// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function changing(on: any) {
  const at = { id: 'w1' }
  mock.env(on, { HOME: '/x/me' })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: at.id }))
  on('session.root', () => ({ value: '/work/p' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: at.id }))
  on('classic.SessionStart', () => ({}))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  return { at, clock }
}
// biome-ignore lint/suspicious/noExplicitAny: test-side reading of request bodies
const told = (seen: Seen[]): any[] =>
  seen
    .filter((s) => s.path === '/v1/events')
    // biome-ignore lint/suspicious/noExplicitAny: test-side reading of request bodies
    .flatMap((s) => ((s.body?.events ?? []) as any[]).map((e) => ({ ...e, window: s.body?.window })))

test('W-CLEAR clear, or switching conversation in the window: the old one is reported closed, hello is said again at once with the new id, and everything after counts as new', async ($, on) => {
  const { at, clock } = changing(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  // A SessionStart also comes when the window opens: it is still this conversation, so hello is not repeated
  await $.classic.SessionStart({ source: 'startup', session_id: 'w1', cwd: '/work/p' })
  expect(seen.filter((s) => s.path === '/v1/hello').length).toBe(1)
  await $.turn.start({ turnId: 'u1', text: '' })
  await $.session.end({ reason: 'clear', sessionId: 'w1', resume: { id: 'w1' } })
  // At the moment of `/resume` $.session.id() is still the old one: the session_id in the event is trusted
  await $.classic.SessionStart({ source: 'clear', session_id: 'w2', cwd: '/work/q' })
  at.id = 'w2'
  await $.turn.start({ turnId: 'u2', text: '' })
  await clock.advance(100)

  const hellos = seen.filter((s) => s.path === '/v1/hello').map((s) => s.body)
  expect(hellos.map((h) => [h?.window, h?.cwd, h?.surface, h?.started_by])).toEqual([
    ['w1', '/work/p', 'terminal', 'user'],
    ['w2', '/work/q', 'terminal', 'user'],
  ])
  expect(hellos[0]?.instance === hellos[1]?.instance).toBe(false)
  const order = told(seen).filter((e) => ['turn_start', 'session_end'].includes(e.kind))
  expect(order.map((e) => [e.window, e.kind, e.turn_id ?? e.reason])).toEqual([
    ['w1', 'turn_start', 'u1'],
    ['w1', 'session_end', 'clear'],
    ['w2', 'turn_start', 'u2'],
  ])
})

test('W-CLEAR2 no SessionStart came after the clear: before the next line or the next turn it says hello by itself with the new id', async ($, on) => {
  const { at, clock } = changing(on)
  const seen = core(on, (p) => (p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down'))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'clear', sessionId: 'w1', resume: { id: 'w1' } })
  at.id = 'w2'
  await $.prompt.submit({ text: 'again', origin: { kind: 'composer' }, wait: true })
  await $.turn.start({ turnId: 'u2', text: '' })
  await clock.advance(100)
  expect(seen.filter((s) => s.path === '/v1/hello').map((s) => s.body?.window)).toEqual(['w1', 'w2'])
  expect(
    told(seen)
      .filter((e) => ['prompt', 'turn_start'].includes(e.kind))
      .map((e) => [e.window, e.kind]),
  ).toEqual([
    ['w2', 'prompt'],
    ['w2', 'turn_start'],
  ])
})

test('W-CLEAR3 the core was away at the clear: once it is back hello is said only with the new id and the old one does not reappear', async ($, on) => {
  const { at, clock } = changing(on)
  let up = false
  const seen = core(on, (p) =>
    !up ? 'down' : p === '/v1/hello' ? HELLO : p === '/v1/events' ? { status: 200, body: {} } : 'down',
  )
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'clear', sessionId: 'w1', resume: { id: 'w1' } })
  await $.classic.SessionStart({ source: 'clear', session_id: 'w2', cwd: '/work/p' })
  at.id = 'w2'
  up = true
  seen.length = 0
  await clock.advance(20_000)
  expect(seen.filter((s) => s.path === '/v1/hello').map((s) => s.body?.window)).toEqual(['w2'])
})
