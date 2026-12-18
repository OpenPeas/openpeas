// Extra wiring tests, written like launch_wiring.test.ts: the test's own hooks stand in for the engine
// under the plugin, and an http.fetch hook plays the core. The core counts as away for everything except
// /v1/hello and /v1/events (a 200 from /v1/next would make the plugin busy-wait and hang the whole
// claude plugin test).

import { expect, mock, test } from 'claude-code/testing'

type Seen = { path: string; body: Record<string, unknown> | undefined }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`, typed per event at each use
function core(on: any): Seen[] {
  const seen: Seen[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = e.url.replace('http://couchship', '')
    const body = e.init?.body ? JSON.parse(e.init.body) : undefined
    seen.push({ path, body })
    if (path === '/v1/hello')
      return {
        value: {
          status: 200,
          ok: true,
          headers: {},
          text: JSON.stringify({ accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] }),
        },
      }
    if (path === '/v1/events') return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
    return { deny: 'ECONNREFUSED' }
  })
  return seen
}

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function window(on: any) {
  mock.env(on, { HOME: '/x/me' })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return clock
}

const START = { cwd: '/work/p', surface: 'terminal', isInteractive: true } as const

// biome-ignore lint/suspicious/noExplicitAny: test-side reading of event bodies
const events = (seen: Seen[]): any[] =>
  seen.flatMap((s) => (s.path === '/v1/events' ? ((s.body?.events ?? []) as unknown[]) : []))

const drain = async (s: AsyncGenerator<unknown, unknown>) => {
  for (;;) if ((await s.next()).done) return
}

test('LRV1 the window\'s model changed (the user ran /model on the computer): one model event with the id is reported; no change, nothing reported', async ($, on) => {
  const clock = window(on)
  const seen = core(on)
  // biome-ignore lint/correctness/useYield: a step that ends at once, with nothing streamed
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number }) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  await $.session.start(START)
  await drain($.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-5-5', messageCount: 1 }))
  await drain($.turn.step({ turnId: 'u1', index: 1, model: 'claude-haiku-5-5', messageCount: 2 }))
  await drain($.turn.step({ turnId: 'u2', index: 0, model: 'claude-sonnet-5-5', messageCount: 3 }))
  await clock.advance(100)
  const models = events(seen).filter((e) => e.kind === 'model')
  expect(models.map((e) => e.id)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5'])
})

test('LRV2 window closed: session_end carries the reason it closed', async ($, on) => {
  window(on)
  const seen = core(on)
  on('session.end', () => ({ sessionId: 'w1' }))
  await $.session.start(START)
  await $.session.end({ reason: 'clear' })
  const ends = events(seen).filter((e) => e.kind === 'session_end')
  expect(ends.map((e) => e.reason)).toEqual(['clear'])
})

test('LRV3 pre-run check, body of POST /v1/check: window, instance, tool, input, permission_mode', async ($, on) => {
  window(on)
  const seen = core(on)
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.UserPromptSubmit', () => ({}))
  await $.session.start(START)
  // The permission mode is not in tool.check's input (checked against Claude Code 2.1.335's types and a real window); it comes from the classic hook
  await $.classic.UserPromptSubmit({ prompt: 'take a look', permission_mode: 'default' })
  // /v1/check is only asked after the core has said hello; here /v1/check counts as the core being away (the window goes on as usual)
  await $.tool.check({ tool: 'Bash', input: { command: 'ls' } })
  const check = seen.find((s) => s.path === '/v1/check')?.body ?? {}
  expect(check.window).toBe('w1')
  expect(typeof check.instance).toBe('string')
  expect(check.tool).toBe('Bash')
  expect(check.input).toEqual({ command: 'ls' })
  expect(check.permission_mode).toBe('default')
})
