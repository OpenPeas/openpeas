// Each time the plugin connects to the core, and before each turn.step, it takes from the core the
// model and effort this session should use now. When the core is away the plugin changes nothing and the
// window's own request goes out. Written like launch_register.test.ts: an http.fetch hook plays the core,
// /v1/next first gives one model command, and then coreUp is watched.

import { expect, mock, test } from 'claude-code/testing'

const HELLO = { accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function setup(on: any) {
  mock.env(on, { HOME: '/x/me' })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const state = {
    coreUp: true,
    cmds: [{ cmd: { cmd_id: 'm1', kind: 'model', model: 'claude-sonnet-5-5', effort: 'high' } }],
  }
  on('http.fetch', (_: unknown, e: { url: string }) => {
    const p = e.url.replace('http://couchship', '')
    if (!state.coreUp) return { deny: 'ECONNREFUSED' }
    const body = p === '/v1/hello' ? HELLO : p.startsWith('/v1/next') ? state.cmds.shift() : {}
    if (body === undefined) return { deny: 'ECONNREFUSED' }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  const asked: { model: string; effort?: string }[] = []
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number; model: string; effort?: string }) {
    asked.push({ model: e.model, effort: e.effort })
    yield { kind: 'text', index: 0, text: '' }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  return { clock, state, asked }
}

async function drain(s: AsyncGenerator<unknown, unknown>) {
  for (;;) if ((await s.next()).done) return
}

test('LR2H1 core is up: the model and effort picked on the phone apply to the main loop\'s next request', async ($, on) => {
  const { clock, asked } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step({ turnId: 'u1', index: 0, model: 'claude-haiku-4-5', messageCount: 1 }))
  expect(asked[0]).toEqual({ model: 'claude-sonnet-5-5', effort: 'high' })
})

test('LR2H2 after the core exits: the plugin stops changing the model and the window\'s own request goes out', async ($, on) => {
  const { clock, state, asked } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000)
  state.coreUp = false
  // The core is gone: the plugin's long poll and heartbeat cannot connect (give it a few rounds to notice)
  await clock.advance(70_000)
  await drain($.turn.step({ turnId: 'u2', index: 0, model: 'claude-haiku-4-5', messageCount: 1 }))
  expect(asked[0]?.model).toBe('claude-haiku-4-5')
})

test('LR2H3 the user switched model on the computer: from that request on the computer\'s choice goes out and the phone\'s pick is no longer used', async ($, on) => {
  const { clock, asked } = setup(on)
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  await clock.advance(2_000)
  const step = async (turnId: string, model: string) =>
    drain($.turn.step({ turnId, index: 0, model, effort: 'medium', messageCount: 1 }))
  await step('u1', 'claude-haiku-4-5')
  await step('u2', 'claude-opus-5-5')
  await step('u3', 'claude-opus-5-5')
  expect(asked).toEqual([
    { model: 'claude-sonnet-5-5', effort: 'high' },
    { model: 'claude-opus-5-5', effort: 'medium' },
    { model: 'claude-opus-5-5', effort: 'medium' },
  ])
})
