// When the plugin itself fails inside the tool.call hook (waiting.toolEnded in register.tsx canonicalizes
// the input, and an input that cannot be written as JSON throws), the tool's result is still handed back
// to the window and later calls are still reported to the core. PermissionRequest and tool.check are
// covered by other tests.

import { expect, mock, test } from 'claude-code/testing'

type Seen = { path: string; body: Record<string, unknown> | undefined }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function core(on: any): Seen[] {
  const seen: Seen[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = e.url.replace('http://couchship', '')
    seen.push({ path, body: e.init?.body ? JSON.parse(e.init.body) : undefined })
    if (path !== '/v1/hello' && path !== '/v1/events') return { deny: 'ECONNREFUSED' }
    const body =
      path === '/v1/hello' ? { accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] } : {}
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  return seen
}

test('LR3H1 plugin fails inside tool.call (input cannot be written as JSON): the tool result is still handed back and later calls are still reported', async ($, on) => {
  mock.env(on, { HOME: '/x/me' })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const seen = core(on)
  let ran = 0
  on('tool.call', () => {
    ran++
    return { result: { output: `ran ${ran}` } }
  })
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.tool.call({ tool: 'Bash', command: 'ls', n: 10n } as never)
  expect(ran).toBe(1)
  expect(JSON.stringify(r).includes('ran 1')).toBe(true)
  const r2 = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(JSON.stringify(r2).includes('ran 2')).toBe(true)
  await clock.advance(1_000)
  // biome-ignore lint/suspicious/noExplicitAny: event bodies
  const ev: any[] = seen.flatMap((s) => (s.path === '/v1/events' ? ((s.body?.events ?? []) as unknown[]) : []))
  expect(ev.some((e) => e.kind === 'tool_start' && e.command === 'npm test')).toBe(true)
  expect(ev.some((e) => e.kind === 'tool_done')).toBe(true)
})
