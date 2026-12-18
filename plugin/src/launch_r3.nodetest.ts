// Both ends of a long answer sent in chunks: at most 64 chunks, anything more is cut, the last chunk carries truncated;
// each chunk is at most 8 KB. L19 only made 3 chunks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Call, Link, type LinkDeps, MAX_TEXT, MAX_TEXT_PIECES } from './link.ts'

// biome-ignore lint/suspicious/noExplicitAny: test-side reading of request bodies
type Body = any

function fakeCore() {
  const calls: (Call & { body: Body })[] = []
  let now = 1_000
  const timers: { at: number; fn: () => void }[] = []
  const deps: LinkDeps = {
    request: async (c) => {
      calls.push(c as Call & { body: Body })
      if (c.path === '/v1/hello')
        return { status: 200, json: { accept: true, core_version: '1.0.0', newer_plugin: false, reopen_cards: [] } }
      if (c.path === '/v1/events') return { status: 200, json: {} }
      throw new Error('ECONNREFUSED')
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
  const texts = () =>
    calls
      .filter((c) => c.path === '/v1/events')
      .flatMap((c) => c.body.events)
      .filter((e: { kind: string }) => e.kind === 'text')
  return { deps, advance, texts }
}

type Piece = { text: string; turn_id: string; truncated?: boolean; seq: number }

test('LR3-1 exactly 64 chunks: all sent, joined they equal the original, no chunk carries truncated', async () => {
  const f = fakeCore()
  const l = new Link(f.deps)
  await l.start()
  const text = 'a'.repeat(MAX_TEXT * MAX_TEXT_PIECES)
  l.report({ kind: 'text', turn_id: 'u1', text })
  await l.flushNow()
  await f.advance(100)
  const got: Piece[] = f.texts()
  assert.equal(MAX_TEXT_PIECES, 64)
  assert.equal(got.length, 64)
  assert.equal(got.map((e) => e.text).join(''), text)
  assert.ok(got.every((e) => e.truncated === undefined && e.turn_id === 'u1'))
})

test('LR3-2 more than 64 chunks: only the first 64 are sent, the last carries truncated: true and no other does; sequence numbers are consecutive', async () => {
  const f = fakeCore()
  const l = new Link(f.deps)
  await l.start()
  const text = 'b'.repeat(MAX_TEXT * MAX_TEXT_PIECES) + 'the cut part'
  l.report({ kind: 'text', turn_id: 'u1', text })
  await l.flushNow()
  await f.advance(100)
  const got: Piece[] = f.texts()
  assert.equal(got.length, 64)
  assert.equal(got.map((e) => e.text).join(''), 'b'.repeat(MAX_TEXT * MAX_TEXT_PIECES))
  assert.equal(got[63].truncated, true)
  assert.ok(got.slice(0, 63).every((e) => e.truncated === undefined))
  const seqs = got.map((e) => e.seq)
  assert.deepEqual(
    seqs,
    seqs.map((_, i) => seqs[0] + i),
  )
})

test('LR3-3 each chunk is at most 8 KB: a Chinese answer counted in UTF-8 bytes also stays within 8192', async () => { // zh-ok: Chinese byte-size test
  const f = fakeCore()
  const l = new Link(f.deps)
  await l.start()
  const text = '甲'.repeat(MAX_TEXT * 2) // zh-ok: multi-byte test data
  l.report({ kind: 'text', turn_id: 'u1', text })
  await l.flushNow()
  await f.advance(100)
  const got: Piece[] = f.texts()
  assert.equal(got.map((e) => e.text).join(''), text)
  const big = got.map((e) => Buffer.byteLength(e.text, 'utf8')).filter((n) => n > 8 * 1024)
  assert.deepEqual(big, [], `${big.length} chunk(s) over 8 KB (UTF-8 bytes): ${big.slice(0, 3).join(', ')}…`)
})
