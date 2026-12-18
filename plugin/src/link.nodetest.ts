// C6: the plugin's pure logic, tested against a fake core and a fake clock.
// The most important rule: if any step fails (core away, timeout, wrong version, an answer it cannot read), the plugin does not answer and lets the window ask as usual.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Call,
  type Cmd,
  Link,
  type LinkDeps,
  MAX_COMMAND,
  MAX_TEXT,
  ModelWatch,
  socketUsable,
  withModel, LIVE_QUEUE_MAX } from './link.ts'

/** The value, or the test fails here. */
function must<T>(v: T | undefined | null): T {
  assert.ok(v !== undefined && v !== null)
  return v
}

// The core's requests as the tests read them: loosely typed JSON.
// biome-ignore lint/suspicious/noExplicitAny: test-side reading of request bodies
type Body = any

type Reply = { status: number; json?: unknown } | 'down' | 'hang'

/** Fake core: gives answers by path; records every request. */
function fakeCore(answer: (c: Call) => Reply | Promise<Reply>) {
  const calls: (Call & { body: Body })[] = []
  let now = 1_000
  const timers: { at: number; fn: () => void }[] = []
  const deps: LinkDeps = {
    request: async (c) => {
      calls.push(c as Call & { body: Body })
      const r = await answer(c)
      if (r === 'down') throw new Error('ECONNREFUSED')
      if (r === 'hang') return new Promise(() => {}) // released by Link's own time limit
      return { status: r.status, json: r.json ?? null }
    },
    now: () => now,
    // Fake clock: sleep is queued at once, advance releases them in time order
    sleep: (ms) => new Promise<void>((ok) => timers.push({ at: now + ms, fn: ok })),
    randomId: (() => {
      let n = 0
      return () => `r${++n}`
    })(),
    window: 'w1',
    hello: { plugin_version: '1.0.0', claude_version: '2.1.322', surface: 'terminal', cwd: '/work/p' },
  }
  const advance = async (ms: number) => {
    const until = now + ms
    for (;;) {
      await new Promise((r) => setImmediate(r))
      timers.sort((a, b) => a.at - b.at)
      const t = timers[0]
      if (!t || t.at > until) break
      timers.shift()
      now = t.at
      t.fn()
    }
    now = until
    await new Promise((r) => setImmediate(r))
  }
  return { calls, deps, advance, paths: () => calls.map((c) => `${c.method} ${c.path.split('?')[0]}`) }
}

const OK_HELLO = { status: 200, json: { accept: true, core_version: '1.0.0', newer_plugin: false, reopen_cards: [] } }

test('L1 hello: carries window, instance, version; if the core says it will not accept, do nothing, and retry after 60 seconds', async () => {
  let accept = false
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? { status: 200, json: { ...OK_HELLO.json, accept, reason: 'plugin_too_old' } }
      : { status: 200, json: { route: 'ask' } },
  )
  const link = new Link(f.deps)
  await link.start()
  const h = f.calls[0]
  assert.equal(h.path, '/v1/hello')
  assert.deepEqual(
    { window: h.body.window, bridge: h.body.bridge, cwd: h.body.cwd, instance: typeof h.body.instance },
    { window: 'w1', bridge: 1, cwd: '/work/p', instance: 'string' },
  )
  // Not accepted: permission prompts send no card, they just let go
  assert.equal(await link.permission({ tool: 'Bash', input: { command: 'ls' } }), null)
  assert.deepEqual(f.paths(), ['POST /v1/hello'])
  // Greet again after 60 seconds
  accept = true
  await f.advance(60_000)
  assert.deepEqual(f.paths(), ['POST /v1/hello', 'POST /v1/hello'])
  assert.equal(link.ready(), true)
})

test('L2 core away: a throw, a timeout, an answer it cannot read: never answer, never allow by default', async () => {
  for (const bad of ['down', 'hang', { status: 500 }, { status: 200, json: 'nonsense' }] as Reply[]) {
    let helloDone = false
    const f = fakeCore((c) => {
      if (c.path === '/v1/hello' && !helloDone) {
        helloDone = true
        return OK_HELLO
      }
      return bad
    })
    const link = new Link(f.deps)
    await link.start()
    let settled = false
    const p = link.permission({ tool: 'Bash', input: { command: 'rm -rf /' } }).finally(() => {
      settled = true
    })
    if (bad === 'hang') {
      // An ordinary request takes 2 seconds: still waiting 1 ms short, lets go on the dot
      await f.advance(1_999)
      assert.equal(settled, false, 'still waiting at 1999 ms')
      await f.advance(1)
    } else await f.advance(30_000)
    assert.equal(await p, null, `no answer when the core replies ${JSON.stringify(bad)}`)
    assert.ok(f.paths().includes('POST /v1/cards'), 'really got as far as sending the card')
  }
})

test('L3 card waits for a person: keep asking on waiting, hand decided back as it is; pass gives no answer', async () => {
  const states = [{ state: 'waiting' }, { state: 'waiting' }, { state: 'decided', decision: { behavior: 'allow' } }]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask' } }
    return { status: 200, json: states.shift() }
  })
  const link = new Link(f.deps)
  await link.start()
  const p = link.permission({ tool: 'Bash', input: { command: 'npm test' } })
  await f.advance(1_000) // rest at least MIN_POLL_MS between waiting answers
  const d = await p
  assert.deepEqual(d, { behavior: 'allow' })
  const card = must(f.calls.find((c) => c.path === '/v1/cards'))
  assert.deepEqual(
    { tool: card.body.tool, input: card.body.input, window: card.body.window },
    { tool: 'Bash', input: { command: 'npm test' }, window: 'w1' },
  )
  const polls = f.calls.filter((c) => c.path.includes('/decision'))
  assert.equal(polls.length, 3)
  assert.ok(
    polls.every(
      (c) =>
        c.path === `/v1/cards/${card.body.card_id}/decision?wait=20000` &&
        c.timeoutMs >= 20_000 &&
        c.timeoutMs <= 29_000,
    ),
  )

  // The core does not handle this one (route: pass), or no longer waits (state: pass)
  for (const answer of [{ route: 'pass' }, { route: 'ask' }]) {
    const g = fakeCore((c) =>
      c.path === '/v1/hello'
        ? OK_HELLO
        : c.path === '/v1/cards'
          ? { status: 200, json: answer }
          : { status: 200, json: { state: 'pass' } },
    )
    const l = new Link(g.deps)
    await l.start()
    assert.equal(await l.permission({ tool: 'Bash', input: {} }), null)
  }
})

test('L4 only decisions in the protocol shape are accepted from the core; a refusal carries its words, the answer to a question is handed back as it is', async () => {
  const cases: [unknown, unknown][] = [
    [
      { behavior: 'deny', message: 'The user denied this from their phone (CouchShip).' },
      { behavior: 'deny', message: 'The user denied this from their phone (CouchShip).' },
    ],
    [
      { behavior: 'allow', updatedInput: { questions: [], answers: { q: 'a' } } },
      { behavior: 'allow', updatedInput: { questions: [], answers: { q: 'a' } } },
    ],
    [{ behavior: 'allow', updatedPermissions: [{ type: 'addRules' }] }, { behavior: 'allow' }],
    [{ behavior: 'maybe' }, null],
    [{ behavior: 'allow', updatedInput: 'x' }, null],
    [{ behavior: 'deny', message: 5 }, null],
    [null, null],
  ]
  for (const [given, want] of cases) {
    const f = fakeCore((c) =>
      c.path === '/v1/hello'
        ? OK_HELLO
        : c.path === '/v1/cards'
          ? { status: 200, json: { route: 'ask' } }
          : { status: 200, json: { state: 'decided', decision: given } },
    )
    const l = new Link(f.deps)
    await l.start()
    assert.deepEqual(await l.permission({ tool: 'AskUserQuestion', input: {} }), want, JSON.stringify(given))
  }
})

test('L5 core restart (409 hello_first): greet again, register again with the same card id, keep waiting', async () => {
  let restarted = false
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return { status: 200, json: { ...OK_HELLO.json, reopen_cards: restarted ? ['?'] : [] } }
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask' } }
    if (!restarted) {
      restarted = true
      return { status: 409, json: { error: 'hello_first' } }
    }
    return { status: 200, json: { state: 'decided', decision: { behavior: 'deny' } } }
  })
  const l = new Link(f.deps)
  await l.start()
  const d = await l.permission({ tool: 'Bash', input: { command: 'x' } })
  assert.deepEqual(d, { behavior: 'deny' })
  assert.deepEqual(f.paths(), [
    'POST /v1/hello',
    'POST /v1/cards',
    'GET /v1/cards/r2/decision',
    'POST /v1/hello',
    'POST /v1/cards',
    'GET /v1/cards/r2/decision',
  ])
  const cards = f.calls.filter((c) => c.path === '/v1/cards')
  assert.equal(cards[0].body.card_id, cards[1].body.card_id, 'the same card')
})

test('L6 answered on the computer first: stop waiting, tell the core why, do not answer', async () => {
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? OK_HELLO
      : c.path === '/v1/cards'
        ? { status: 200, json: { route: 'ask' } }
        : c.path.endsWith('/settled')
          ? { status: 200 }
          : 'hang',
  )
  const l = new Link(f.deps)
  await l.start()
  const ac = new AbortController()
  const p = l.permission({ tool: 'Bash', input: {} }, ac.signal)
  await f.advance(10)
  ac.abort()
  assert.equal(await p, null)
  await f.advance(10)
  const s = must(f.calls.find((c) => c.path.endsWith('/settled')))
  assert.deepEqual(s.body.reason, 'aborted')
  // The tool started running / this turn ended: reported by the window
  await l.settled('c_x', 'tool_started')
  assert.equal(must(f.calls.at(-1)).path, '/v1/cards/c_x/settled')
})

test('L7 events are gathered into a small batch before sending (50 ms or 20 items), seq increases, no waiting for the result; over-long ones are cut', async () => {
  const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: {} }))
  const l = new Link(f.deps)
  await l.start()
  l.report({ kind: 'turn_start', turn_id: 'u1' })
  l.report({ kind: 'tool_start', tool: 'Bash', call_id: 'k1', command: 'x'.repeat(MAX_COMMAND + 10) })
  l.report({ kind: 'text', turn_id: 'u1', text: 'y'.repeat(10) })
  assert.equal(f.calls.length, 1, 'not sent yet')
  await f.advance(50)
  const ev = f.calls.filter((c) => c.path === '/v1/events')
  assert.equal(ev.length, 1)
  const events = ev[0].body.events
  assert.deepEqual(
    events.map((e: { seq: number }) => e.seq),
    [1, 2, 3],
  )
  assert.ok(events.every((e: { at: number }) => typeof e.at === 'number'))
  assert.equal(events[1].command.length, MAX_COMMAND)
  assert.equal(events[1].truncated, true)
  // 20 items are sent at once
  for (let i = 0; i < 25; i++) l.report({ kind: 'text', turn_id: 'u1', text: `${i}` })
  await f.advance(0)
  const ev2 = f.calls.filter((c) => c.path === '/v1/events')
  assert.equal(ev2.length, 2)
  assert.equal(ev2[1].body.events.length, 20)
  await f.advance(50)
  const ev3 = f.calls.filter((c) => c.path === '/v1/events')
  assert.equal(ev3.length, 3)
  assert.deepEqual(
    ev3[2].body.events.map((e: { seq: number }) => e.seq),
    [24, 25, 26, 27, 28],
  )
})

test('L7b batches are sent one by one in order: while the core has not answered the previous batch the next one waits, so none arrives out of order (the core takes by seq and drops a whole late old batch); with a big backlog "live" events stop queueing', async () => {
  let answer: ((r: { status: number; json: unknown }) => void) | null = null
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    // First batch: the core is busy and answers a while later
    if (!answer && c.path === '/v1/events') return new Promise((ok) => (answer = ok))
    return { status: 200, json: {} }
  })
  const l = new Link(f.deps)
  await l.start()
  l.report({ kind: 'text', turn_id: 'u1', text: 'what this step said' })
  await f.advance(50)
  l.report({ kind: 'live', turn_id: 'u1', step: 1, phase: 'thinking' })
  l.report({ kind: 'turn_complete', turn_id: 'u1' })
  await f.advance(500)
  const sent = () => f.calls.filter((c) => c.path === '/v1/events')
  assert.equal(sent().length, 1, 'the first batch is unanswered, the second is not sent')
  // Many "live" events arrive while waiting: only queued up to LIVE_QUEUE_MAX, other events queue as usual
  for (let i = 0; i < LIVE_QUEUE_MAX + 40; i++) l.report({ kind: 'live', turn_id: 'u1', step: 2, phase: 'writing', text: `${i}` })
  l.report({ kind: 'tool_start', tool: 'Bash', call_id: 'k9', command: 'ls' })
  must(answer)({ status: 200, json: {} })
  await f.advance(100)
  const all = sent().flatMap((c) => c.body.events as { seq: number; kind: string }[])
  assert.deepEqual(
    all.map((e) => e.seq),
    [...all.map((e) => e.seq)].sort((a, b) => a - b),
    'order is kept',
  )
  assert.equal(all[0].kind, 'text')
  assert.equal(all.at(-1)?.kind, 'tool_start', 'the real events queued behind are still delivered')
  assert.ok(all.filter((e) => e.kind === 'live').length <= LIVE_QUEUE_MAX, '"live" events do not queue without limit')
  assert.ok(all.some((e) => e.kind === 'turn_complete'))
})

test('L8 events are dropped, not queued, while the core is away; on 409 greet again and resend this batch', async () => {
  let down = true
  let first409 = true
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (down) return 'down'
    if (first409) {
      first409 = false
      return { status: 409, json: { error: 'hello_first' } }
    }
    return { status: 200, json: {} }
  })
  const l = new Link(f.deps)
  await l.start()
  l.report({ kind: 'turn_start' })
  await f.advance(50)
  down = false
  l.report({ kind: 'turn_complete' })
  await f.advance(50)
  const ev = f.calls.filter((c) => c.path === '/v1/events')
  assert.equal(ev.length, 3, 'the dropped batch, the 409 batch, the resent batch')
  assert.deepEqual(
    ev[2].body.events.map((e: { kind: string }) => e.kind),
    ['turn_complete'],
  )
  assert.equal(f.calls.filter((c) => c.path === '/v1/hello').length, 2)
})

test('L9 commands: take them from the long poll and do them, report when done; a failure while doing reports failed with its words; core away: rest a moment before asking again, do nothing', async () => {
  const cmds: unknown[] = [
    { cmd: { cmd_id: 'k1', kind: 'say', text: 'run the tests first' } },
    { cmd: null },
    { cmd: { cmd_id: 'k2', kind: 'stop' } },
    'down',
    { cmd: { cmd_id: 'k3', kind: 'teleport' } },
  ]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) {
      const n = cmds.shift()
      if (n === undefined) return 'hang'
      return n === 'down' ? 'down' : { status: 200, json: n }
    }
    return { status: 200, json: {} }
  })
  const done: string[] = []
  const l = new Link(f.deps)
  await l.start()
  l.serveCommands(async (cmd) => {
    done.push(cmd.kind)
    if (cmd.kind === 'stop') throw new Error('turn.abort refused')
    return { outcome: 'delivered' }
  })
  await f.advance(3000)
  assert.deepEqual(done, ['say', 'stop'], 'an unrecognised command is not run')
  const results = f.calls.filter((c) => c.path === '/v1/results').map((c) => c.body)
  assert.deepEqual(results, [
    { window: 'w1', instance: results[0].instance, cmd_id: 'k1', outcome: 'delivered' },
    { window: 'w1', instance: results[0].instance, cmd_id: 'k2', outcome: 'failed', message: 'turn.abort refused' },
    { window: 'w1', instance: results[0].instance, cmd_id: 'k3', outcome: 'failed', message: 'unknown command' },
  ])
  const next = must(f.calls.find((c) => c.path.startsWith('/v1/next')))
  assert.equal(next.path, `/v1/next?window=w1&instance=${results[0].instance}&wait=20000`)
  l.stop()
  // After stop, the pending poll that returns does not ask again either (here it hangs the whole time: after the time limit it lets go and sends no more)
  await f.advance(60_000)
  const before = f.paths().filter((p) => p === 'GET /v1/next').length
  await f.advance(60_000)
  assert.equal(f.paths().filter((p) => p === 'GET /v1/next').length, before, 'no more asking after stop')
})

test('L2b card already registered, core gone while waiting for the answer (throw, timeout, error): still no answer', async () => {
  for (const bad of ['down', 'hang', { status: 500 }, { status: 200, json: { state: 'whatever' } }] as Reply[]) {
    // Core gone means gone entirely: after the wait for the answer fails, hello and registering are unreachable too (it tries waiting 15 seconds)
    let polled = false
    const away = bad === 'down' || bad === 'hang'
    const f = fakeCore((c) => {
      if (c.path.startsWith('/v1/cards/')) {
        polled = true
        return bad
      }
      if (polled && away) return 'down'
      return c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: { route: 'ask' } }
    })
    const link = new Link(f.deps)
    await link.start()
    let settled = false
    const p = link.permission({ tool: 'Bash', input: { command: 'rm -rf /' } }).finally(() => {
      settled = true
    })
    if (bad === 'hang') {
      // Long poll 25 seconds: still waiting 1 ms short; after that wait 15 more seconds for the core, let go if it does not come back
      await f.advance(24_999)
      assert.equal(settled, false, 'still waiting at 24999 ms')
      await f.advance(16_001)
    } else await f.advance(30_000)
    assert.equal(await p, null, `core replied ${JSON.stringify(bad)} while waiting for the answer`)
    assert.ok(f.paths().includes('GET /v1/cards/r2/decision'), 'really got as far as waiting for the answer')
  }
})

test('L10 the reason for letting go is told truthfully (tool started, turn ended); queued events are sent at once before the window closes', async () => {
  for (const reason of ['tool_started', 'turn_ended'] as const) {
    const f = fakeCore((c) =>
      c.path === '/v1/hello'
        ? OK_HELLO
        : c.path === '/v1/cards'
          ? { status: 200, json: { route: 'ask' } }
          : c.path.endsWith('/settled')
            ? { status: 200 }
            : 'hang',
    )
    const l = new Link(f.deps)
    await l.start()
    const ac = new AbortController()
    const p = l.permission({ tool: 'Bash', input: {} }, ac.signal)
    await f.advance(10)
    ac.abort(reason)
    assert.equal(await p, null)
    assert.equal(must(f.calls.find((c) => c.path.endsWith('/settled'))).body.reason, reason)
  }
  const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: {} }))
  const l = new Link(f.deps)
  await l.start()
  l.report({ kind: 'session_end' })
  await l.flushNow()
  assert.deepEqual(
    must(f.calls.find((c) => c.path === '/v1/events')).body.events.map((e: Body) => e.kind),
    ['session_end'],
  )
})

// C13: "always allow" and "allow edits" hand the core's updatedPermissions to Claude Code. Checked item by item against the official type (2.1.322
// PermissionUpdate): only addRules (allow, written to the project or this window, not user-level settings) and setMode (this window only) are handed over, the rest dropped.
test('L11 updatedPermissions: valid addRules and setMode are handed over as they are; user-level, other kinds and missing fields are dropped', async () => {
  const rule = {
    type: 'addRules',
    rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
    behavior: 'allow',
    destination: 'localSettings',
  }
  const mode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }
  const cases: [unknown, unknown][] = [
    [
      { behavior: 'allow', updatedPermissions: [rule] },
      { behavior: 'allow', updatedPermissions: [rule] },
    ],
    [
      { behavior: 'allow', updatedPermissions: [mode] },
      { behavior: 'allow', updatedPermissions: [mode] },
    ],
    [
      {
        behavior: 'allow',
        updatedPermissions: [
          rule,
          { ...rule, destination: 'userSettings' },
          { ...rule, behavior: 'deny' },
          { type: 'removeRules', rules: [], behavior: 'allow', destination: 'session' },
          { type: 'addDirectories', directories: ['/'], destination: 'session' },
          { ...mode, destination: 'userSettings' },
          { ...mode, mode: 'bypassPermissions' },
          { type: 'addRules', rules: [{ ruleContent: 'x' }], behavior: 'allow', destination: 'session' },
        ],
      },
      { behavior: 'allow', updatedPermissions: [rule] },
    ],
    [{ behavior: 'allow', updatedPermissions: 'x' }, { behavior: 'allow' }],
    [
      { behavior: 'allow', updatedInput: { plan: '1. a' } },
      { behavior: 'allow', updatedInput: { plan: '1. a' } },
    ],
  ]
  for (const [given, want] of cases) {
    const f = fakeCore((c) =>
      c.path === '/v1/hello'
        ? OK_HELLO
        : c.path === '/v1/cards'
          ? { status: 200, json: { route: 'ask' } }
          : { status: 200, json: { state: 'decided', decision: given } },
    )
    const l = new Link(f.deps)
    await l.start()
    assert.deepEqual(await l.permission({ tool: 'Bash', input: {} }), want, JSON.stringify(given))
  }
})

// C21: the core says the app has a newer plugin (newer_plugin);
// the plugin runs /reload-plugins once when the window is idle (this turn ended, no card pending).
test('L12 newer_plugin: remember what the core said; swap only once when idle', async () => {
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? { status: 200, json: { ...OK_HELLO.json, newer_plugin: true } }
      : { status: 200, json: {} },
  )
  const l = new Link(f.deps)
  await l.start()
  assert.equal(l.newerPlugin, true)
  assert.equal(l.reloadNow(1), false, 'a card is still waiting, do not swap')
  assert.equal(l.reloadNow(0), true)
  assert.equal(l.reloadNow(0), false, 'swap only once')
  const g = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: {} }))
  const m = new Link(g.deps)
  await m.start()
  assert.equal(m.reloadNow(0), false, 'no newer version, do not swap')
})

test('L13 switch-model command: model is recognised and handed to the window; a wrong field counts as unrecognised', async () => {
  const cmds: Reply[] = [
    { status: 200, json: { cmd: { cmd_id: 'm1', kind: 'model', model: 'claude-haiku-5-5', effort: 'low' } } },
    { status: 200, json: { cmd: { cmd_id: 'm2', kind: 'model', model: 7 } } },
  ]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) return cmds.shift() ?? 'hang'
    return { status: 200, json: {} }
  })
  const got: Cmd[] = []
  const l = new Link(f.deps)
  await l.start()
  l.serveCommands(async (cmd) => {
    got.push(cmd)
    return { outcome: 'delivered' }
  })
  await f.advance(3000)
  assert.deepEqual(
    got.map((c) => c.kind),
    ['model'],
  )
  const m = got[0] as Extract<Cmd, { kind: 'model' }>
  assert.equal(m.model, 'claude-haiku-5-5')
  assert.equal(m.effort, 'low')
  const results = f.calls.filter((c) => c.path === '/v1/results').map((c) => c.body.outcome)
  assert.deepEqual(results, ['delivered', 'failed'])
  l.stop()
})

test('L14 every main-line request uses the chosen model and effort; sub-tasks are left alone', () => {
  const pick = { model: 'claude-haiku-5-5', effort: 'low' }
  assert.deepEqual(withModel({ model: 'claude-opus-5-5', effort: 'high' }, pick, undefined), {
    model: 'claude-haiku-5-5',
    effort: 'low',
  })
  assert.deepEqual(withModel({ model: 'claude-opus-5-5', effort: 'high' }, pick, 'agent-1'), {
    model: 'claude-opus-5-5',
    effort: 'high',
  })
  assert.deepEqual(withModel({ model: 'claude-opus-5-5', effort: 'high' }, { effort: 'max' }, undefined), {
    model: 'claude-opus-5-5',
    effort: 'max',
  })
  assert.deepEqual(withModel({ model: 'claude-opus-5-5' }, undefined, undefined), { model: 'claude-opus-5-5' })
})

test('L8b files touched while the core is away are kept and reported once the core is back (other events are still dropped); reported only once (L2 F16)', async () => {
  let down = false
  const f = fakeCore((c) => (down ? 'down' : c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: {} }))
  const l = new Link(f.deps)
  await l.start()
  down = true
  l.report({ kind: 'tool_paths', call_id: 'k1', paths: ['~/quote.md'] })
  l.report({ kind: 'text', turn_id: 'u1', text: 'dropped' })
  await f.advance(6_000)
  down = false
  const from = f.calls.length
  l.report({ kind: 'turn_start', turn_id: 'u2' })
  await f.advance(6_000)
  l.report({ kind: 'turn_start', turn_id: 'u3' })
  await f.advance(6_000)
  const sent = f.calls.slice(from).filter((c) => c.path === '/v1/events').flatMap((c) => c.body.events)
  assert.deepEqual(sent.map((e: Body) => e.kind), ['turn_start', 'tool_paths', 'turn_start'])
  assert.deepEqual(sent[1].paths, ['~/quote.md'])
  assert.ok(sent[1].seq > sent[0].seq, 'numbering continues, so the core takes it')
})

test('L15 card gets 409 (core just restarted): greet again and send once more with the same card id', async () => {
  let fresh = true
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path === '/v1/cards') {
      if (fresh) {
        fresh = false
        return { status: 409, json: { error: 'hello_first' } }
      }
      return { status: 200, json: { route: 'ask' } }
    }
    return { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } }
  })
  const l = new Link(f.deps)
  await l.start()
  assert.deepEqual(await l.permission({ tool: 'Bash', input: { command: 'x' } }), { behavior: 'allow' })
  assert.deepEqual(f.paths(), [
    'POST /v1/hello',
    'POST /v1/cards',
    'POST /v1/hello',
    'POST /v1/cards',
    'GET /v1/cards/r2/decision',
  ])
  const cards = f.calls.filter((c) => c.path === '/v1/cards')
  assert.equal(cards[0].body.card_id, cards[1].body.card_id, 'the same card')
  // Greeting again is not accepted either: let go, the window asks as usual
  const g = fakeCore((c) =>
    c.path === '/v1/hello' && g.calls.length > 1
      ? { status: 500 }
      : c.path === '/v1/hello'
        ? OK_HELLO
        : { status: 409, json: {} },
  )
  const m = new Link(g.deps)
  await m.start()
  assert.equal(await m.permission({ tool: 'Bash', input: {} }), null)
})

test('L16 no back-to-back polls when the core answers waiting at once', async () => {
  let quick = 50
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? OK_HELLO
      : c.path === '/v1/cards'
        ? { status: 200, json: { route: 'ask' } }
        : quick-- > 0
          ? { status: 200, json: { state: 'waiting' } }
          : 'hang',
  )
  const l = new Link(f.deps)
  await l.start()
  const ac = new AbortController()
  void l.permission({ tool: 'Bash', input: {} }, ac.signal)
  await f.advance(1_000)
  const polls = f.paths().filter((p) => p === 'GET /v1/cards/r2/decision').length
  ac.abort()
  assert.ok(polls >= 2 && polls < 20, `${polls} requests within 1 second`)
})

test('L17 command long poll answers 200 at once with no command: no back-to-back polls; the one released at the end of a turn is re-hung at once', async () => {
  let quick = 50
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? OK_HELLO
      : c.path.startsWith('/v1/next') && quick-- > 0
        ? { status: 200, json: {} }
        : 'hang',
  )
  const l = new Link(f.deps)
  await l.start()
  l.serveCommands(async () => ({ outcome: 'delivered' }))
  await f.advance(1_000)
  const polls = f.paths().filter((p) => p === 'GET /v1/next').length
  l.stop()
  assert.ok(polls >= 2 && polls < 20, `${polls} requests within 1 second`)
})

test('L18 core says the plugin is too old (plugin_too_old): swap the plugin once when the window is idle', async () => {
  const f = fakeCore(() => ({
    status: 200,
    json: { accept: false, core_version: '1.0.0', newer_plugin: false, reopen_cards: [], reason: 'plugin_too_old' },
  }))
  const l = new Link(f.deps)
  await l.start()
  assert.equal(l.ready(), false)
  assert.equal(l.reloadNow(1), false, 'a card is waiting, do not swap')
  assert.equal(l.reloadNow(0), true)
  assert.equal(l.reloadNow(0), false, 'swap only once')
  // core_too_old: swapping the plugin does not help, do not swap
  const g = fakeCore(() => ({
    status: 200,
    json: { accept: false, core_version: '1.0.0', newer_plugin: false, reopen_cards: [], reason: 'core_too_old' },
  }))
  const m = new Link(g.deps)
  await m.start()
  assert.equal(m.reloadNow(0), false)
})

test('L19 a long answer is sent in chunks (each at most 8 KB, same turn), joined they equal the original', async () => {
  const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: {} }))
  const l = new Link(f.deps)
  await l.start()
  const text = `${'甲'.repeat(MAX_TEXT)}${'b'.repeat(MAX_TEXT)}tail` // zh-ok: multi-byte test data
  l.report({ kind: 'text', turn_id: 'u1', text })
  await f.advance(50)
  const events = f.calls.filter((c) => c.path === '/v1/events').flatMap((c) => c.body.events)
  // 8 KB counted in UTF-8 bytes: 8192 copies of the 3-byte character are 24 KB; with the English that makes 5 chunks (3 bytes each, 2 bytes left at a chunk edge).
  const size = (t: string) => Buffer.byteLength(t, 'utf8')
  assert.equal(events.length, 5)
  assert.ok(
    events.every(
      (e: { text: string; turn_id: string; truncated?: boolean }) =>
        size(e.text) <= MAX_TEXT && e.turn_id === 'u1' && e.truncated === undefined,
    ),
  )
  assert.equal(events.map((e: { text: string }) => e.text).join(''), text)
  assert.deepEqual(
    events.map((e: { seq: number }) => e.seq),
    [1, 2, 3, 4, 5],
  )
})

test('L20 the model the window really uses: model is reported only on change; after the user types /model or /effort on the computer, the phone choice is dropped', () => {
  const w = new ModelWatch()
  // First request: the window's own Sonnet, nobody chose: reported once.
  let r = w.step({ model: 'claude-sonnet-5-5', effort: 'medium' })
  assert.deepEqual(r.event, { kind: 'model', id: 'claude-sonnet-5-5', effort: 'medium', pc_changed: false })
  assert.equal(r.pick, undefined)
  // The same again: not reported.
  assert.equal(w.step({ model: 'claude-sonnet-5-5', effort: 'medium' }).event, undefined)
  // The phone chose Haiku: this request is changed to Haiku, reported once (not a change made on the computer).
  w.picked({ model: 'claude-haiku-5-5' })
  r = w.step({ model: 'claude-sonnet-5-5', effort: 'medium' })
  assert.deepEqual(r.pick, { model: 'claude-haiku-5-5', effort: undefined })
  assert.deepEqual(r.event, { kind: 'model', id: 'claude-haiku-5-5', effort: 'medium', pc_changed: false })
  assert.equal(w.step({ model: 'claude-sonnet-5-5', effort: 'medium' }).event, undefined)
  // The user typed /model opus in the window: the window's own changed, the phone's choice is dropped, the computer wins.
  r = w.step({ model: 'claude-opus-5-5', effort: 'medium' })
  assert.equal(r.pick, undefined)
  assert.deepEqual(r.event, { kind: 'model', id: 'claude-opus-5-5', effort: 'medium', pc_changed: true })
  // After that follow the window's own, no more changes.
  r = w.step({ model: 'claude-opus-5-5', effort: 'medium' })
  assert.equal(r.pick, undefined)
  assert.equal(r.event, undefined)
  // /effort high: only the effort changed, which also counts as a change on the computer.
  w.picked({ model: 'claude-haiku-5-5' })
  r = w.step({ model: 'claude-opus-5-5', effort: 'high' })
  assert.equal(r.pick, undefined)
  assert.deepEqual(r.event, { kind: 'model', id: 'claude-opus-5-5', effort: 'high', pc_changed: true })
  // A numeric effort (the engine's own request) does not count as the window changing, and is not reported.
  r = w.step({ model: 'claude-opus-5-5', effort: 7 })
  assert.equal(r.event, undefined)
  assert.equal(w.step({ model: 'claude-opus-5-5', effort: 'high' }).event, undefined)
})

test('L21 a socket path over 100 bytes (counted in UTF-8 bytes) is not used', () => {
  assert.equal(socketUsable('/x/me/Library/Application Support/CouchShip/run/plugin.sock'), true)
  const at = (n: number) => `/${'a'.repeat(n - '/run/plugin.sock'.length - 1)}/run/plugin.sock`
  assert.equal(at(100).length, 100)
  assert.equal(socketUsable(at(100)), true)
  assert.equal(socketUsable(at(101)), false)
  // A Chinese character is three bytes.
  assert.equal(socketUsable(`/x/${'王'.repeat(20)}/Library/Application Support/CouchShip/run/plugin.sock`), false) // zh-ok: multi-byte path test
})

test('LINK-18a core gone while waiting for the answer (crash, restarted by the system): if it comes back within 15 seconds greet again, register again with the same card id, keep waiting for the phone answer', async () => {
  let up = true
  const f = fakeCore((c) => {
    if (!up) return 'down'
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask' } }
    return { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } }
  })
  const l = new Link(f.deps)
  await l.start()
  up = false
  const p = l.permission({ tool: 'Bash', input: { command: 'touch a' } })
  await f.advance(0)
  // The first card post fails too: the core is away from the start, so this is an ordinary give-up…
  assert.equal(await p, null, 'not there from the start: let go as usual')
  // …but once the card is with the core, a core that goes away mid-wait is waited for.
  up = true
  let polls = 0
  const g = fakeCore((c) => {
    if (c.path === '/v1/hello') return up ? OK_HELLO : 'down'
    if (c.path === '/v1/cards') return up ? { status: 200, json: { route: 'ask' } } : 'down'
    polls += 1
    if (polls === 1) {
      up = false
      return 'down'
    }
    return up ? { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } } : 'down'
  })
  const m = new Link(g.deps)
  await m.start()
  let got: unknown = 'pending'
  void m.permission({ tool: 'Bash', input: { command: 'touch b' } }).then((d) => {
    got = d
  })
  await g.advance(5_000)
  assert.equal(got, 'pending', 'does not let go in the first few seconds of the core being away')
  up = true
  await g.advance(2_000)
  assert.deepEqual(got, { behavior: 'allow' }, 'after the core is back the phone answer is still handed to the window')
  const cards = g.calls.filter((c) => c.path === '/v1/cards')
  assert.ok(cards.length >= 2)
  assert.ok(
    cards.every((c) => c.body.card_id === cards[0].body.card_id),
    'the same card',
  )
})

test('LINK-18b core gone while waiting for the answer and still not back after 15 seconds: let go, the window asks as usual (no default approval)', async () => {
  let polls = 0
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return polls === 0 ? OK_HELLO : 'down'
    if (c.path === '/v1/cards') return polls === 0 ? { status: 200, json: { route: 'ask' } } : 'down'
    polls += 1
    return 'down'
  })
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: {} }).then((d) => {
    got = d
  })
  await f.advance(14_000)
  assert.equal(got, 'pending')
  await f.advance(2_000)
  assert.equal(got, null)
})

test('LINK-18c core says away (stopped by the system, back at once): do not let go, after connecting to the new core register again with the same card id, keep waiting', async () => {
  let polls = 0
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask' } }
    polls += 1
    if (polls === 1) return { status: 200, json: { state: 'away' } }
    return { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } }
  })
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: { command: 'touch c' } }).then((d) => {
    got = d
  })
  await f.advance(3_000)
  assert.deepEqual(got, { behavior: 'allow' })
  const cards = f.calls.filter((c) => c.path === '/v1/cards')
  assert.equal(cards.length, 2)
  assert.equal(cards[0].body.card_id, cards[1].body.card_id)
})

test('LINK-18d core says away with back_in_ms (new version, planned restart): wait as long as it says, the new core is up after 60 seconds, the same card is registered again and the phone still answers (15 seconds is not enough, the question went back to the window)', async () => {
  let up = true
  let polls = 0
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return up ? OK_HELLO : 'down'
    if (c.path === '/v1/cards') return up ? { status: 200, json: { route: 'ask' } } : 'down'
    polls += 1
    if (polls === 1) {
      up = false
      return { status: 200, json: { state: 'away', back_in_ms: 120_000 } }
    }
    return up ? { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } } : 'down'
  })
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: { command: 'touch e' } }).then((d) => {
    got = d
  })
  await f.advance(60_000)
  assert.equal(got, 'pending', 'still waiting after 15 seconds')
  up = true
  await f.advance(6_000) // after the first 15 seconds try every 5 seconds
  assert.deepEqual(got, { behavior: 'allow' })
  const cards = f.calls.filter((c) => c.path === '/v1/cards')
  assert.ok(cards.length >= 2)
  assert.ok(
    cards.every((c) => c.body.card_id === cards[0].body.card_id),
    'the same card',
  )
  // Wait as long as it says, but no longer than MAX_BACK_MS; if it is still not back by then let go, the window asks as usual.
  let p2 = 0
  const g = fakeCore((c) => {
    if (c.path === '/v1/hello') return p2 === 0 ? OK_HELLO : 'down'
    if (c.path === '/v1/cards') return p2 === 0 ? { status: 200, json: { route: 'ask' } } : 'down'
    p2 += 1
    return p2 === 1 ? { status: 200, json: { state: 'away', back_in_ms: 9_999_999 } } : 'down'
  })
  const m = new Link(g.deps)
  await m.start()
  let got2: unknown = 'pending'
  void m.permission({ tool: 'Bash', input: {} }).then((d) => {
    got2 = d
  })
  await g.advance(290_000)
  assert.equal(got2, 'pending')
  await g.advance(15_000)
  assert.equal(got2, null, 'waits at most 5 minutes')
})

test('LINK-18e card of a background session (core replies hold): never let go however long the core is gone, register again with the same card id when it is back, keep waiting (installing a new version restarted the core and the merged card hung)', async () => {
  let up = true
  let polls = 0
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return up ? OK_HELLO : 'down'
    if (c.path === '/v1/cards') return up ? { status: 200, json: { route: 'ask', hold: true } } : 'down'
    polls += 1
    if (polls === 1) {
      up = false
      return 'down'
    }
    return up ? { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } } : 'down'
  })
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: { command: 'git fetch' } }).then((d) => {
    got = d
  })
  await f.advance(10 * 60_000)
  assert.equal(got, 'pending', 'even after ten minutes without the core, the window own confirmation box is not used (nobody is in front of a background session)')
  up = true
  await f.advance(6_000)
  assert.deepEqual(got, { behavior: 'allow' }, 'after the core is back the answer of the person is still awaited')
  const cards = f.calls.filter((c) => c.path === '/v1/cards')
  assert.ok(cards.length >= 2)
  assert.ok(
    cards.every((c) => c.body.card_id === cards[0].body.card_id),
    'the same card',
  )
})

test('LINK-18f card of a background session: if the returning core does not accept this plugin (too old) let go, do not wait forever', async () => {
  let phase = 'up'
  let polls = 0
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') {
      if (phase === 'up') return OK_HELLO
      if (phase === 'down') return 'down'
      return { status: 200, json: { accept: false, reason: 'plugin_too_old' } }
    }
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask', hold: true } }
    polls += 1
    if (polls === 1) phase = 'down'
    return 'down'
  })
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: {} }).then((d) => {
    got = d
  })
  await f.advance(60_000)
  assert.equal(got, 'pending')
  phase = 'refuse'
  await f.advance(6_000)
  assert.equal(got, null)
})

// The window of an open task also waits all the time. The core says hold at hello.
const HELD_HELLO = { status: 200, json: { ...OK_HELLO.json, hold: true } }

test('L-HOLD1 only asked on disconnect: the core said hold at hello, a card nobody takes is also waited for, registered after it is back, the phone still answers', async () => {
  let up = true
  const f = fakeCore((c) => {
    if (!up) return 'down'
    if (c.path === '/v1/hello') return HELD_HELLO
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask', hold: true } }
    return { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } }
  })
  const l = new Link(f.deps)
  await l.start()
  up = false
  let got: unknown = 'pending'
  void l.permission({ tool: 'AskUserQuestion', input: {} }).then((d) => {
    got = d
  })
  await f.advance(30 * 60_000)
  assert.equal(got, 'pending')
  up = true
  await f.advance(6_000)
  assert.deepEqual(got, { behavior: 'allow' })
  const cards = f.calls.filter((c) => c.path === '/v1/cards')
  assert.ok(
    cards.every((c) => c.body.card_id === cards[0].body.card_id),
    'the same card',
  )
})

test('L-HOLD2 no hold said (claude -p, old core): what is only asked on disconnect lets go at once as before', async () => {
  let up = true
  const f = fakeCore((c) =>
    !up ? 'down' : c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: { route: 'ask' } },
  )
  const l = new Link(f.deps)
  await l.start()
  up = false
  assert.equal(await l.permission({ tool: 'Bash', input: {} }), null)
})

test('L-HOLD3 the user quits CouchShip (pass): even ones that said hold hand back to the window at once', async () => {
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? HELD_HELLO
      : c.path === '/v1/cards'
        ? { status: 200, json: { route: 'ask', hold: true } }
        : { status: 200, json: { state: 'pass' } },
  )
  const l = new Link(f.deps)
  await l.start()
  assert.equal(await l.permission({ tool: 'Bash', input: {} }), null)
})

test('L-HOLD4 wait for the core to return with a non-timed wait (a timer counts into the 10 seconds of the hook, measured), answered on the computer first stops at once', async () => {
  let up = true
  const f = fakeCore((c) => {
    if (!up) return 'down'
    if (c.path === '/v1/hello') return HELD_HELLO
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask', hold: true } }
    up = false
    return 'down'
  })
  const waits: number[] = []
  const l = new Link({
    ...f.deps,
    wait: (ms) => {
      waits.push(ms)
      return f.deps.sleep(ms)
    },
  })
  await l.start()
  const ac = new AbortController()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: {} }, ac.signal).then((d) => {
    got = d
  })
  await f.advance(60_000)
  assert.deepEqual([...new Set(waits)], [1_000, 5_000], 'every second for the first 15 seconds, then every 5 seconds')
  ac.abort('tool_started')
  await f.advance(0)
  assert.equal(got, null)
})

test('L-HOLD5 answer command: a decision it can read is handed to the window, one it cannot read replies failed', async () => {
  const cmds = [
    { cmd_id: 'k1', kind: 'answer', card_id: 'c1', decision: { behavior: 'deny', message: 'no' } },
    { cmd_id: 'k2', kind: 'answer', card_id: 'c1', decision: { behavior: 'sure' } },
  ]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return HELD_HELLO
    if (c.path.startsWith('/v1/next')) return cmds.length ? { status: 200, json: { cmd: cmds.shift() } } : 'hang'
    return { status: 200, json: {} }
  })
  const l = new Link(f.deps)
  await l.start()
  const ran: Cmd[] = []
  l.serveCommands(async (cmd) => {
    ran.push(cmd)
    return { outcome: 'answered' }
  })
  await f.advance(1_000)
  assert.equal(ran.length, 1)
  const out = f.calls.filter((c) => c.path === '/v1/results').map((c) => c.body.outcome)
  assert.deepEqual(out, ['answered', 'failed'])
  l.stop()
})

test('L-HOLD6 the background is restarting while the window is open: keep greeting every few seconds; a question asked then waits for it to return before registering', async () => {
  let up = false
  const f = fakeCore((c) => {
    if (!up) return 'down'
    if (c.path === '/v1/hello') return HELD_HELLO
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask', hold: true } }
    return { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } }
  })
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: {} }).then((d) => {
    got = d
  })
  await f.advance(60_000)
  assert.equal(got, 'pending')
  up = true
  await f.advance(6_000)
  assert.deepEqual(got, { behavior: 'allow' })
})

test('L-HOLD7 the background was never started: an open window waits 5 minutes then lets go, after that greets only every 60 seconds', async () => {
  const f = fakeCore(() => 'down')
  const l = new Link(f.deps)
  await l.start()
  let got: unknown = 'pending'
  void l.permission({ tool: 'Bash', input: {} }).then((d) => {
    got = d
  })
  await f.advance(6 * 60_000)
  assert.equal(got, null)
  const n = f.calls.length
  await f.advance(10 * 60_000)
  assert.ok(f.calls.length - n <= 10, `${f.calls.length - n}`)
})

test('L9b saying words does not block the command loop: while words are not yet in the window "stop" is still received; a result that cannot be delivered (core restarted, 409) greets first and is delivered again', async () => {
  const cmds: unknown[] = [
    { cmd: { cmd_id: 'k1', kind: 'say', text: 'try another way' } },
    { cmd: { cmd_id: 'k2', kind: 'stop' } },
  ]
  let restarted = false
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) {
      const n = cmds.shift()
      return n === undefined ? 'hang' : { status: 200, json: n }
    }
    // The first report: the core has just restarted and does not know this instance
    if (c.path === '/v1/results' && !restarted) {
      restarted = true
      return { status: 409, json: {} }
    }
    return { status: 200, json: {} }
  })
  const done: string[] = []
  let enter: (o: { outcome: 'delivered' }) => void = () => {}
  const l = new Link(f.deps)
  await l.start()
  l.serveCommands(async (cmd) => {
    done.push(cmd.kind)
    // The words go in only once the current step is done: here it never answers, until released below
    if (cmd.kind === 'say') return new Promise((r) => (enter = r))
    return { outcome: 'stopped' as never }
  })
  await f.advance(500)
  assert.deepEqual(done, ['say', 'stop'], 'while words are still pending "stop" is still received and done')
  enter({ outcome: 'delivered' })
  await f.advance(500)
  const results = f.calls.filter((c) => c.path === '/v1/results').map((c) => [c.body.cmd_id, c.body.outcome])
  // stop reports first (gets 409), greets again and resends; then the say report
  assert.deepEqual(results, [['k2', 'stopped'], ['k2', 'stopped'], ['k1', 'delivered']])
  assert.equal(f.calls.filter((c) => c.path === '/v1/hello').length, 2, '409 after which another hello was sent')
  l.stop()
})

test('L9r "Run" (run): one with a command is recognised; an empty command, only spaces, or a non-string counts as unrecognised; while running it does not block the "stop" after it', async () => {
  const cmds: unknown[] = [
    { cmd: { cmd_id: 'k1', kind: 'run', command: 'npm test' } },
    { cmd: { cmd_id: 'k2', kind: 'stop' } },
    { cmd: { cmd_id: 'k3', kind: 'run', command: '' } },
    { cmd: { cmd_id: 'k4', kind: 'run', command: '   ' } },
    { cmd: { cmd_id: 'k5', kind: 'run' } },
    { cmd: { cmd_id: 'k6', kind: 'run', command: 42 } },
  ]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) {
      const n = cmds.shift()
      return n === undefined ? 'hang' : { status: 200, json: n }
    }
    return { status: 200, json: {} }
  })
  const done: unknown[] = []
  let finish: (o: { outcome: 'delivered' }) => void = () => {}
  const l = new Link(f.deps)
  await l.start()
  l.serveCommands(async (cmd) => {
    done.push(cmd.kind === 'run' ? ['run', cmd.command] : [cmd.kind])
    // The command is running (waiting for the allow card, for it to finish): never answers, until released below
    if (cmd.kind === 'run') return new Promise((r) => (finish = r))
    return { outcome: 'stopped' as never }
  })
  await f.advance(1000)
  assert.deepEqual(done, [['run', 'npm test'], ['stop']], 'while running "stop" is still received and done; a bad run is not passed on')
  finish({ outcome: 'delivered' })
  await f.advance(500)
  const results = f.calls.filter((c) => c.path === '/v1/results').map((c) => [c.body.cmd_id, c.body.outcome, c.body.message])
  assert.deepEqual(results, [
    ['k2', 'stopped', undefined],
    ['k3', 'failed', 'unknown command'],
    ['k4', 'failed', 'unknown command'],
    ['k5', 'failed', 'unknown command'],
    ['k6', 'failed', 'unknown command'],
    ['k1', 'delivered', undefined],
  ])
  l.stop()
})

test('L9c "ready for the first words?" (ready): recognised, with or without a mode; waiting does not block the command loop, "stop" is still received; wrong fields count as unrecognised', async () => {
  const cmds: unknown[] = [
    { cmd: { cmd_id: 'k1', kind: 'ready', mode: 'auto' } },
    { cmd: { cmd_id: 'k2', kind: 'stop' } },
    { cmd: { cmd_id: 'k3', kind: 'ready' } },
    { cmd: { cmd_id: 'k4', kind: 'ready', mode: 7 } },
  ]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) {
      const n = cmds.shift()
      return n === undefined ? 'hang' : { status: 200, json: n }
    }
    return { status: 200, json: {} }
  })
  const done: [string, string | undefined][] = []
  const waits: ((o: { outcome: 'delivered'; message: string }) => void)[] = []
  const l = new Link(f.deps)
  await l.start()
  l.serveCommands(async (cmd: Cmd) => {
    done.push([cmd.kind, cmd.kind === 'ready' ? cmd.mode : undefined])
    // Wait for the wake-up turn to finish and the mode to be set: here it never answers, until released below
    if (cmd.kind === 'ready') return new Promise((r) => waits.push(r))
    return { outcome: 'stopped' as never }
  })
  await f.advance(500)
  assert.deepEqual(done, [['ready', 'auto'], ['stop', undefined], ['ready', undefined]], 'while still waiting "stop" is still received')
  for (const w of waits) w({ outcome: 'delivered', message: 'turn over; mode auto' })
  await f.advance(500)
  const results = f.calls.filter((c) => c.path === '/v1/results').map((c) => [c.body.cmd_id, c.body.outcome, c.body.message])
  assert.deepEqual(results.find((r) => r[0] === 'k1'), ['k1', 'delivered', 'turn over; mode auto'])
  assert.deepEqual(results.find((r) => r[0] === 'k4'), ['k4', 'failed', 'unknown command'])
  l.stop()
})

test('L9d core just restarted and has not yet re-accepted the plugin when asked: the card id is still given; while the dialog is still open, report left once the core accepts the plugin; once the dialog is closed do not report', async () => {
  let up = false
  const f = fakeCore((c) => {
    if (!up) return 'down'
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) return 'hang'
    return { status: 200, json: {} }
  })
  const l = new Link(f.deps)
  await l.start() // core away: not accepted
  assert.equal(l.ready(), false)
  const q = { tool: 'AskUserQuestion', input: { questions: [{ question: 'Test it for real first?' }] } }
  let card: string | undefined
  // The window has its own dialog so the plugin waits a while; here the hook lets go first
  const ac = new AbortController()
  const p = l.permission(q, ac.signal, (id) => {
    card = id
  })
  ac.abort('aborted')
  assert.equal(await p, null)
  const id = must(card)
  let open = true
  await l.left(id, q, () => open)
  assert.equal(f.calls.filter((c) => c.path.endsWith('/left')).length, 0, 'not reported while the core is away')
  // Another one: the dialog has already closed
  await l.left('gone', { tool: 'Bash', input: { command: 'ls' } }, () => false)
  // The core is back, the plugin greets again and is accepted: report the ones still open
  up = true
  l.serveCommands(async () => ({ outcome: 'delivered' }))
  await f.advance(6_000)
  assert.equal(l.ready(), true)
  const lefts = f.calls.filter((c) => c.path.endsWith('/left'))
  assert.deepEqual(
    lefts.map((c) => [c.path, c.body.tool, c.body.window, c.body.card_id]),
    [[`/v1/cards/${id}/left`, 'AskUserQuestion', 'w1', id]],
    'only the ones still open are reported, closed ones are not',
  )
  assert.deepEqual(lefts[0].body.input, q.input)
  // Once reported, not reported again
  open = true
  await f.advance(60_000)
  assert.equal(f.calls.filter((c) => c.path.endsWith('/left')).length, 1)
  l.stop()
})

test('L9e core away again (or restarted again with 409) while reporting left: keep it, report when accepted next time; once delivered do not report again', async () => {
  let leftReply: Reply = { status: 409 }
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.endsWith('/left')) return leftReply
    return { status: 200, json: {} }
  })
  const l = new Link(f.deps)
  await l.start()
  const hello = () => (l as unknown as { hello(): Promise<boolean> }).hello()
  const n = () => f.calls.filter((c) => c.path.endsWith('/left')).length
  await l.left('c1', { tool: 'Bash', input: { command: 'ls' } }, () => true)
  assert.equal(n(), 1)
  leftReply = 'down'
  await hello()
  await f.advance(10)
  assert.equal(n(), 2, 'reported again when accepted again')
  leftReply = { status: 200, json: {} }
  await hello()
  await f.advance(10)
  assert.equal(n(), 3)
  await hello()
  await f.advance(10)
  assert.equal(n(), 3, 'once delivered do not report again')
})
