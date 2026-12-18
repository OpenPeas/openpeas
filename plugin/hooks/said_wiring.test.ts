// Wiring so progress remarks are not lost: Claude Code's default `updates` display streams the progress
// remarks written for the person inside a thinking block (real thinking has no text), and this step's
// `answer` is empty. The plugin must report it to the core as what this step said (a `text` event, with
// mid when before a tool call), or the Mac and the phone miss that line. Written like model_follow.test.ts.

import { expect, mock, test } from 'claude-code/testing'

const HELLO = { accept: true, core_version: '0.0.0', newer_plugin: false, reopen_cards: [] }

type Chunk = { kind: string; index?: number; text?: string }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function setup(on: any, chunks: Chunk[], answer: string, stopReason: string) {
  mock.env(on, { HOME: '/x/me' })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  // biome-ignore lint/suspicious/noExplicitAny: event bodies as sent
  const events: any[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string } }) => {
    const p = e.url.replace('http://couchship', '')
    if (p === '/v1/events') events.push(...(JSON.parse(e.init?.body ?? '{}').events ?? []))
    if (p.startsWith('/v1/next')) return { deny: 'ECONNREFUSED' }
    const body = p === '/v1/hello' ? HELLO : {}
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('session.root', () => ({ value: '/work/p' }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('ui.status', () => ({ value: undefined }))
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number }) {
    for (const c of chunks) yield c
    return { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason, usage: null }
  })
  return { clock, events }
}

async function drain(s: AsyncGenerator<unknown, unknown>) {
  for (;;) if ((await s.next()).done) return
}

const step = { turnId: 'u1', index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: 1 }

test('SW1 a progress remark with text in the thinking stream (empty answer, then a tool call): reported as what this step said, with mid', async ($, on) => {
  const { clock, events } = setup(
    on,
    [
      { kind: 'thinking', index: 0, text: 'The two old scripts are still running, ' },
      { kind: 'thinking', index: 0, text: 'please run them again in the demo user.' },
    ],
    '',
    'tool_use',
  )
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step(step))
  await clock.advance(1_000)
  expect(
    events.filter((e) => e.kind === 'text').map(({ turn_id, step, mid, text }) => ({ turn_id, step, mid, text })),
  ).toEqual([{ turn_id: 'u1', step: 0, mid: true, text: 'The two old scripts are still running, please run them again in the demo user.' }])
})

test('SW2 real thinking (the thinking block has no text): not reported, as before', async ($, on) => {
  const { clock, events } = setup(on, [{ kind: 'thinking', index: 0, text: '' }], '', 'tool_use')
  await $.session.start({ cwd: '/work/p', surface: 'desktop', isInteractive: true })
  await clock.advance(2_000)
  await drain($.turn.step(step))
  await clock.advance(1_000)
  expect(events.filter((e) => e.kind === 'text')).toEqual([])
})
