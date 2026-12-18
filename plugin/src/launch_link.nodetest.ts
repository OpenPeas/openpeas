// Every exception that makes the plugin let go, exact time limits, and every path of the command long poll.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readVerdict } from './check.ts'
import {
  type Call,
  COME_BACK_MS,
  HELLO_RETRY_MS,
  HELLO_SOON_MS,
  Link,
  type LinkDeps,
  NORMAL_MS,
  POLL_MS,
} from './link.ts'

// biome-ignore lint/suspicious/noExplicitAny: test-side reading of request bodies
type Body = any
type Reply = { status: number; json?: unknown } | 'down' | 'hang'

function fakeCore(answer: (c: Call) => Reply) {
  const calls: (Call & { body: Body })[] = []
  let now = 1_000
  const timers: { at: number; fn: () => void }[] = []
  const deps: LinkDeps = {
    request: async (c) => {
      calls.push(c as Call & { body: Body })
      const r = answer(c)
      if (r === 'down') throw new Error('ECONNREFUSED')
      if (r === 'hang') return new Promise(() => {})
      return { status: r.status, json: r.json ?? null }
    },
    now: () => now,
    sleep: (ms) => new Promise<void>((ok) => timers.push({ at: now + ms, fn: ok })),
    randomId: (() => {
      let n = 0
      return () => `r${++n}`
    })(),
    window: 'w1',
    hello: { plugin_version: '1.0.0', cwd: '/work/p' },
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
const ALLOW = { status: 200, json: { state: 'decided', decision: { behavior: 'allow' } } }

test('LL1 let go only when the card gets no answer after 2 seconds (not earlier, not later)', async () => {
  const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : 'hang'))
  const l = new Link(f.deps)
  await l.start()
  let out: unknown = 'pending'
  const p = l.permission({ tool: 'Bash', input: { command: 'rm -rf /' } }).then((d) => {
    out = d
  })
  await f.advance(NORMAL_MS - 1)
  assert.equal(out, 'pending')
  await f.advance(1)
  await p
  assert.equal(out, null)
  assert.deepEqual(f.paths(), ['POST /v1/hello', 'POST /v1/cards'])
})

test('LL2 no answer after waiting 25 seconds and the core is unreachable: wait 15 more seconds, let go if it does not come back', async () => {
  let polled = false
  const f = fakeCore((c) => {
    if (c.path.startsWith('/v1/cards/')) {
      polled = true
      return 'hang'
    }
    if (polled) return 'down'
    return c.path === '/v1/hello' ? OK_HELLO : { status: 200, json: { route: 'ask' } }
  })
  const l = new Link(f.deps)
  await l.start()
  let out: unknown = 'pending'
  const p = l.permission({ tool: 'Bash', input: {} }).then((d) => {
    out = d
  })
  await f.advance(POLL_MS - 1)
  assert.equal(out, 'pending')
  await f.advance(1 + COME_BACK_MS + 1_000)
  await p
  assert.equal(out, null)
})

test('LL3 card answered with 413, route decided, an unknown route, or 200 that is not JSON: never answer, never fetch the decision (409 is LL3b)', async () => {
  const bads: Reply[] = [
    { status: 413, json: { error: 'too_large' } },
    { status: 200, json: { route: 'decided', decision: { behavior: 'allow' } } },
    { status: 200, json: { route: 'whatever' } },
    { status: 200, json: null },
  ]
  for (const bad of bads) {
    const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : c.path === '/v1/cards' ? bad : ALLOW))
    const l = new Link(f.deps)
    await l.start()
    assert.equal(await l.permission({ tool: 'Bash', input: { command: 'rm -rf /' } }), null, JSON.stringify(bad))
    assert.ok(f.paths().includes('POST /v1/cards'), 'the card really was sent')
    assert.ok(!f.paths().includes('GET /v1/cards/r2/decision'), 'does not fetch allow')
  }
})

// Except 409 (greet again): when the card gets 409 the plugin greets again and sends once more with the same card_id
test('LL3b card answered with 409: greet again and send once more with the same card_id; if the new registration holds, wait for the answer as usual', async () => {
  let cards = 0
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path === '/v1/cards')
      return ++cards === 1 ? { status: 409, json: { error: 'hello_first' } } : { status: 200, json: { route: 'ask' } }
    return ALLOW
  })
  const l = new Link(f.deps)
  await l.start()
  const d = await l.permission({ tool: 'Bash', input: { command: 'npm test' } })
  assert.deepEqual(d, { behavior: 'allow' })
  const sent = f.calls.filter((c) => c.path === '/v1/cards').map((c) => c.body)
  assert.deepEqual(f.paths(), [
    'POST /v1/hello',
    'POST /v1/cards',
    'POST /v1/hello',
    'POST /v1/cards',
    `GET /v1/cards/${sent[0].card_id}/decision`,
  ])
  assert.equal(sent.length, 2)
  assert.equal(sent[0].card_id, sent[1].card_id, 'the second send uses the same card_id')
  assert.deepEqual(sent[1].input, { command: 'npm test' })
})

test('LL3c card answered with 409, and 409 again after greeting again: send only once more, then let go without answering', async () => {
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? OK_HELLO
      : c.path === '/v1/cards'
        ? { status: 409, json: { error: 'hello_first' } }
        : ALLOW,
  )
  const l = new Link(f.deps)
  await l.start()
  assert.equal(await l.permission({ tool: 'Bash', input: { command: 'rm -rf /' } }), null)
  assert.equal(f.paths().filter((p) => p === 'POST /v1/cards').length, 2, 'only one more send')
  assert.equal(f.paths().filter((p) => p === 'POST /v1/hello').length, 2)
  assert.ok(!f.paths().some((p) => p.startsWith('GET /v1/cards/')), 'does not fetch allow')
})

test('LL3d card answered with 409 and greeting again fails (core away): do not send the card again, let go', async () => {
  let hellos = 0
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? ++hellos === 1
        ? OK_HELLO
        : 'down'
      : c.path === '/v1/cards'
        ? { status: 409, json: { error: 'hello_first' } }
        : ALLOW,
  )
  const l = new Link(f.deps)
  await l.start()
  assert.equal(await l.permission({ tool: 'Bash', input: {} }), null)
  assert.equal(f.paths().filter((p) => p === 'POST /v1/cards').length, 1)
})

test('LL4 waiting for the answer gets 200 that is not JSON (register parsing fails with null): no answer', async () => {
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? OK_HELLO
      : c.path === '/v1/cards'
        ? { status: 200, json: { route: 'ask' } }
        : { status: 200, json: null },
  )
  const l = new Link(f.deps)
  await l.start()
  assert.equal(await l.permission({ tool: 'Bash', input: {} }), null)
  assert.ok(f.paths().includes('GET /v1/cards/r2/decision'))
})

test('LL5 409 while waiting for the answer, and greeting again fails or registering again fails: no answer', async () => {
  for (const after of ['hello-down', 'cards-500'] as const) {
    let restarted = false
    const f = fakeCore((c) => {
      if (c.path === '/v1/hello') return restarted && after === 'hello-down' ? 'down' : OK_HELLO
      if (c.path === '/v1/cards')
        return restarted && after === 'cards-500' ? { status: 500 } : { status: 200, json: { route: 'ask' } }
      restarted = true
      return { status: 409, json: { error: 'hello_first' } }
    })
    const l = new Link(f.deps)
    await l.start()
    assert.equal(await l.permission({ tool: 'Bash', input: {} }), null, after)
    assert.equal(f.paths().filter((p) => p === 'POST /v1/hello').length, 2, after)
  }
})

test('LL6 the hook is already cancelled when it starts: do not fetch the decision, do not answer, tell the core aborted', async () => {
  const f = fakeCore((c) =>
    c.path === '/v1/hello'
      ? OK_HELLO
      : c.path === '/v1/cards'
        ? { status: 200, json: { route: 'ask' } }
        : c.path.endsWith('/settled')
          ? { status: 200 }
          : ALLOW,
  )
  const l = new Link(f.deps)
  await l.start()
  const ac = new AbortController()
  ac.abort()
  assert.equal(await l.permission({ tool: 'Bash', input: {} }, ac.signal), null)
  assert.ok(!f.paths().some((p) => p.endsWith('/decision')))
  assert.equal(f.calls.find((c) => c.path.endsWith('/settled'))?.body.reason, 'aborted')
})

test('LL7 core away at hello: unattended (claude -p) permissions let go, retry after 5 seconds, no more greeting once accepted', async () => {
  let up = false
  const f = fakeCore((c) =>
    c.path === '/v1/hello' ? (up ? OK_HELLO : 'down') : { status: 200, json: { route: 'ask' } },
  )
  const l = new Link(f.deps)
  await l.start()
  assert.equal(l.ready(), false)
  assert.equal(await l.permission({ tool: 'Bash', input: {} }), null)
  assert.deepEqual(f.paths(), ['POST /v1/hello'])
  await f.advance(HELLO_SOON_MS - 1)
  assert.equal(f.paths().length, 1)
  up = true
  await f.advance(1)
  assert.equal(l.ready(), true)
  await f.advance(10 * HELLO_RETRY_MS)
  assert.equal(f.paths().filter((p) => p === 'POST /v1/hello').length, 2)
})

test('LL8 core accepts at hello but never replies: start waits at most 2 seconds and does not hold the window', async () => {
  const f = fakeCore(() => 'hang')
  const l = new Link(f.deps)
  let done = false
  const p = l.start().then(() => {
    done = true
  })
  await f.advance(NORMAL_MS - 1)
  assert.equal(done, false)
  await f.advance(1)
  await p
  assert.equal(l.ready(), false)
})

test('LL9 report returns at once while the core hangs; flushNow takes at most 2 seconds per batch', async () => {
  let hang = false
  const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : hang ? 'hang' : { status: 200, json: {} }))
  const l = new Link(f.deps)
  await l.start()
  hang = true
  // Fewer than 20: a full 20 sends a batch by itself right away, leaving flushNow only a remainder
  for (let i = 0; i < 15; i++) assert.equal(l.report({ kind: 'text', text: `${i}` }), undefined)
  let flushed = false
  const p = l.flushNow().then(() => {
    flushed = true
  })
  await f.advance(NORMAL_MS - 1)
  assert.equal(flushed, false)
  await f.advance(1)
  await p
  assert.equal(flushed, true, 'a batch takes at most 2 seconds; N batches queued take N x 2 seconds')
})

test('LL10 command long poll: 409 greets again; 500 rests 1 second; a missing cmd_id or a non-string text is not run; no more polling after stop', async () => {
  const replies: Reply[] = [
    { status: 409, json: { error: 'hello_first' } },
    { status: 500 },
    { status: 200, json: { cmd: { kind: 'say', text: 'no id' } } },
    { status: 200, json: { cmd: { cmd_id: 'k0', kind: 'say', text: 5 } } },
    { status: 200, json: { cmd: { cmd_id: 'k1', kind: 'say', text: 'hi' } } },
  ]
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello') return OK_HELLO
    if (c.path.startsWith('/v1/next')) return replies.shift() ?? 'hang'
    return { status: 200, json: {} }
  })
  const l = new Link(f.deps)
  await l.start()
  const ran: string[] = []
  l.serveCommands(async (cmd) => {
    ran.push(cmd.cmd_id)
    return { outcome: 'delivered' }
  })
  await f.advance(5_000)
  assert.deepEqual(ran, ['k1'])
  assert.equal(f.paths().filter((p) => p === 'POST /v1/hello').length, 2)
  assert.deepEqual(
    f.calls.filter((c) => c.path === '/v1/results').map((c) => [c.body.cmd_id, c.body.outcome]),
    [
      ['k0', 'failed'],
      ['k1', 'delivered'],
    ],
  )
  l.stop()
  const n = f.paths().filter((p) => p === 'GET /v1/next').length
  await f.advance(10 * POLL_MS)
  assert.equal(f.paths().filter((p) => p === 'GET /v1/next').length, n, 'no more polling after stop')
})

test('LL11 no back-to-back polls when the core answers waiting at once (no busy wait)', async () => {
  // Only 50 immediate waiting answers, then hang: otherwise the current code would spin in microtasks, setImmediate would never run, and the test would hang instead of fail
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
  const p = l.permission({ tool: 'Bash', input: {} }, ac.signal)
  await f.advance(1_000)
  const polls = f.paths().filter((p) => p === 'GET /v1/cards/r2/decision').length
  ac.abort()
  void p // the hanging request is never released by the fake core; do not wait for it
  // The current code uses up all 50 at once; this passes once it rests at least a moment after each waiting. Noted as a known issue for now.
  assert.ok(polls < 20, `${polls} requests within 1 second`)
})

// Pre-run check

test('LK1 core answers 200 that is not JSON, null, a string, an array, an empty reason, or uppercase DENY: treat as core away, never refuse, never allow', async () => {
  for (const json of [
    null,
    'deny',
    [{ verdict: 'deny', reason: 'x' }],
    { verdict: 'deny', reason: '' },
    { verdict: 'DENY', reason: 'x' },
  ]) {
    const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : { status: 200, json }))
    const l = new Link(f.deps)
    await l.start()
    assert.deepEqual(await l.check({ tool: 'Bash', input: {} }), { kind: 'away' }, JSON.stringify(json))
  }
  assert.equal(readVerdict({ verdict: 'deny', reason: '' }), null)
})

test('LK2 core answers 409: treat as core away (the window goes on as usual), do not greet again here', async () => {
  const f = fakeCore((c) => (c.path === '/v1/hello' ? OK_HELLO : { status: 409, json: { error: 'hello_first' } }))
  const l = new Link(f.deps)
  await l.start()
  assert.deepEqual(await l.check({ tool: 'Bash', input: { command: 'git reset --hard' } }), { kind: 'away' })
  assert.equal(f.paths().filter((p) => p === 'POST /v1/hello').length, 1)
})

test('LL12 command long poll answers 200 at once with no command: no back-to-back polls (no busy wait)', async () => {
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
  assert.ok(polls < 20, `${polls} requests within 1 second`)
})
