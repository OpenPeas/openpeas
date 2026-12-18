// Asking the core before PreToolUse.
// Most important: the plugin refuses only when the core says deny outright (a deny rule the user added);
// any error neither refuses nor allows, and the window carries on as usual.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHECK_MS } from './check.ts'
import { type Call, Link, type LinkDeps } from './link.ts'

type Reply = { status: number; json?: unknown } | 'down' | 'hang'

function core(answer: (c: Call) => Reply) {
  const calls: Call[] = []
  let now = 0
  const timers: { at: number; fn: () => void }[] = []
  const deps: LinkDeps = {
    request: async (c) => {
      calls.push(c)
      const r = answer(c)
      if (r === 'down') throw new Error('ECONNREFUSED')
      if (r === 'hang') return new Promise(() => {})
      return { status: r.status, json: r.json ?? null }
    },
    now: () => now,
    sleep: (ms) => new Promise<void>((ok) => timers.push({ at: now + ms, fn: ok })),
    randomId: () => 'r1',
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
  return { calls, deps, advance }
}

const HELLO = { status: 200, json: { accept: true, core_version: '1.0.0', newer_plugin: false, reopen_cards: [] } }

test('K1 core says deny: refuse with the reason; says none: carry on as usual', async () => {
  let verdict: unknown = { verdict: 'deny', reason: 'The user refuses it', rule_id: 'r1' }
  const f = core((c) => (c.path === '/v1/hello' ? HELLO : { status: 200, json: verdict }))
  const link = new Link(f.deps)
  await link.start()
  const r = await link.check({ tool: 'Bash', input: { command: 'git reset --hard' } })
  assert.deepEqual(r, { kind: 'deny', reason: 'The user refuses it' })
  const body = f.calls.find((c) => c.path === '/v1/check')?.body as Record<string, unknown>
  assert.equal(body.window, 'w1')
  assert.equal(body.tool, 'Bash')
  verdict = { verdict: 'none' }
  assert.deepEqual(await link.check({ tool: 'Bash', input: { command: 'ls' } }), { kind: 'none' })
})

test('K2 core away, no reply in 300 ms, or an unreadable reply: treated as the core being away (window carries on), never as allow', async () => {
  for (const reply of [
    'down',
    { status: 500 },
    { status: 200, json: { verdict: 'allow' } },
    { status: 200, json: { verdict: 'deny' } },
  ] as Reply[]) {
    const f = core((c) => (c.path === '/v1/hello' ? HELLO : reply))
    const link = new Link(f.deps)
    await link.start()
    assert.deepEqual(await link.check({ tool: 'Bash', input: {} }), { kind: 'away' }, JSON.stringify(reply))
  }
  const f = core((c) => (c.path === '/v1/hello' ? HELLO : 'hang'))
  const link = new Link(f.deps)
  await link.start()
  const p = link.check({ tool: 'Bash', input: {} })
  await f.advance(CHECK_MS)
  assert.deepEqual(await p, { kind: 'away' })
  // No hello yet: counts as away too
  const g = core(() => ({ status: 200, json: { accept: false } }))
  const l2 = new Link(g.deps)
  await l2.start()
  assert.deepEqual(await l2.check({ tool: 'Bash', input: {} }), { kind: 'away' })
})
