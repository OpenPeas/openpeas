// On any error, let go.
// When the core fails in any way the plugin decides nothing for the window: the permission request is left
// unanswered (the window asks as usual) and the pre-run check keeps the verdict beneath it.
// Written like register.test.ts: an http.fetch hook plays the core.

import { expect, mock, test } from 'claude-code/testing'

type Reply = { status: number; body?: unknown; raw?: string } | 'down'

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function core(on: any, answer: (path: string) => Reply) {
  on('http.fetch', (_: unknown, e: { url: string }) => {
    const a = answer(e.url.replace('http://couchship', ''))
    if (a === 'down') return { deny: 'ECONNREFUSED' }
    const text = a.raw ?? (a.body === undefined ? '' : JSON.stringify(a.body))
    return { value: { status: a.status, ok: a.status < 300, headers: {}, text } }
  })
}

const HELLO = { status: 200, body: { accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] } }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function window(on: any, env: Record<string, string> = { HOME: '/x/me' }) {
  mock.env(on, env)
  mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
}

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `$`
async function ask($: any) {
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  return $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf build' },
    permission_mode: 'default',
  })
}

// The core's various bad answers to a card: none may turn into allow (nor deny for the person), and the window asks as usual.
const BAD_DECISIONS: [string, Reply][] = [
  ['core replies 500 when the card is raised', { status: 500, body: { error: 'boom' } }],
  ['core reply is not JSON when the card is raised', { status: 200, raw: '<html>oops' }],
  ['core says no need to ask when the card is raised (route is not ask)', { status: 200, body: { route: 'auto' } }],
]
for (const [name, cardReply] of BAD_DECISIONS) {
  test(`LF1 ${name}: the permission request is not answered`, async ($, on) => {
    window(on)
    core(on, (p) =>
      p === '/v1/hello'
        ? HELLO
        : p === '/v1/cards'
          ? cardReply
          : { status: 200, body: { state: 'decided', decision: { behavior: 'allow' } } },
    )
    on('classic.PermissionRequest', () => ({}))
    expect((await ask($)).decision).toBeUndefined()
  })
}

const BAD_ANSWERS: [string, Reply][] = [
  ['core replies 500 while waiting for the answer', { status: 500 }],
  ['reply is not JSON while waiting for the answer', { status: 200, raw: 'not json' }],
  ['decided but the behavior is unknown', { status: 200, body: { state: 'decided', decision: { behavior: 'approve' } } }],
  ['decided but there is no decision', { status: 200, body: { state: 'decided' } }],
  [
    'decided but updatedInput is an array',
    { status: 200, body: { state: 'decided', decision: { behavior: 'allow', updatedInput: [1] } } },
  ],
  [
    'decided but the deny message is not a string',
    { status: 200, body: { state: 'decided', decision: { behavior: 'deny', message: 3 } } },
  ],
  ['state is unknown', { status: 200, body: { state: 'weird', decision: { behavior: 'allow' } } }],
]
for (const [name, decisionReply] of BAD_ANSWERS) {
  test(`LF2 ${name}: the permission request is not answered`, async ($, on) => {
    window(on)
    core(on, (p) =>
      p === '/v1/hello' ? HELLO : p === '/v1/cards' ? { status: 200, body: { route: 'ask' } } : decisionReply,
    )
    on('classic.PermissionRequest', () => ({}))
    expect((await ask($)).decision).toBeUndefined()
  })
}

test('LF3 the core refuses the hello (accept: false): no card, and the permission request is not answered', async ($, on) => {
  window(on)
  const paths: string[] = []
  on('http.fetch', (_: unknown, e: { url: string }) => {
    const p = e.url.replace('http://couchship', '')
    paths.push(p)
    const body =
      p === '/v1/hello' ? { accept: false } : { route: 'ask', state: 'decided', decision: { behavior: 'allow' } }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('classic.PermissionRequest', () => ({}))
  expect((await ask($)).decision).toBeUndefined()
  expect(paths.includes('/v1/cards')).toBe(false)
})

// Pre-run check: when the core fails the verdict beneath stays, neither blocking nor allowing.
for (const beneath of ['ask', 'allow'] as const) {
  test(`LF5 core /v1/check replies 500: the verdict beneath is kept (${beneath})`, async ($, on) => {
    window(on)
    core(on, (p) => (p === '/v1/hello' ? HELLO : { status: 500 }))
    on('tool.check', () => ({ decision: beneath }))
    await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
    const r = await $.tool.check({ tool: 'Bash', input: { command: 'git reset --hard' } })
    expect(r.decision).toBe(beneath)
  })
}
