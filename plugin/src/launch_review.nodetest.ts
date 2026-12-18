// Supplementary tests: things that can be judged from link.ts's pure logic or by reading files.
// The fake core and fake clock follow link.nodetest.ts (its helpers are not exported, so a minimal copy is made here).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type Call, Link, type LinkDeps, ModelWatch, withModel } from './link.ts'

// biome-ignore lint/suspicious/noExplicitAny: test-side reading of request bodies
type Body = any
type Reply = { status: number; json?: unknown } | 'down'

const here = new URL('.', import.meta.url).pathname
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function fakeCore(answer: (c: Call) => Reply, ids?: () => string) {
  const calls: (Call & { body: Body })[] = []
  let now = 1_000
  const timers: { at: number; fn: () => void }[] = []
  let n = 0
  const deps: LinkDeps = {
    request: async (c) => {
      calls.push(c as Call & { body: Body })
      const r = answer(c)
      if (r === 'down') throw new Error('ECONNREFUSED')
      return { status: r.status, json: r.json ?? null }
    },
    now: () => now,
    sleep: (ms) => new Promise<void>((ok) => timers.push({ at: now + ms, fn: ok })),
    randomId: ids ?? (() => `r${++n}`),
    window: 'w1',
    hello: { plugin_version: '1.0.0', surface: 'terminal', cwd: '/work/p' },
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

test('LV1 unknown extra fields in the core answers: accepted as usual; hello, cards, waiting for answers and the pre-run check are unaffected', async () => {
  const extra = { future_field: { x: 1 }, another: [1, 2] }
  const f = fakeCore((c) => {
    if (c.path === '/v1/hello')
      return {
        status: 200,
        json: { accept: true, core_version: '9.9.9', newer_plugin: false, reopen_cards: [], ...extra },
      }
    if (c.path === '/v1/cards') return { status: 200, json: { route: 'ask', ...extra } }
    if (c.path.includes('/decision'))
      return { status: 200, json: { state: 'decided', decision: { behavior: 'deny', message: 'no' }, ...extra } }
    if (c.path === '/v1/check')
      return { status: 200, json: { verdict: 'deny', reason: 'base', rule_id: 'base.x', ...extra } }
    return { status: 200, json: {} }
  })
  const link = new Link(f.deps)
  await link.start()
  assert.equal(link.ready(), true)
  const p = link.permission({ tool: 'Bash', input: { command: 'rm -rf x' } })
  await f.advance(1_000)
  assert.equal((await p)?.behavior, 'deny')
  const v = await link.check({ tool: 'Bash', input: { command: 'git reset --hard' } })
  assert.equal(v.kind, 'deny')
})

test('LV3 each plugin load (a new Link) gets a new random instance; the same load keeps using the same one', async () => {
  let n = 0
  const ids = () => `id${++n}-${Math.random().toString(36).slice(2)}`
  const ok = (c: Call): Reply =>
    c.path === '/v1/hello' ? { status: 200, json: { accept: true, reopen_cards: [] } } : { status: 200, json: {} }
  const a = fakeCore(ok, ids)
  const b = fakeCore(ok, ids)
  const la = new Link(a.deps)
  const lb = new Link(b.deps)
  await la.start()
  await lb.start()
  la.report({ kind: 'turn_start', turn_id: 'u1' })
  await a.advance(100)
  const ia = a.calls.map((c) => c.body?.instance)
  assert.ok(ia[0], 'hello carries an instance')
  assert.ok(
    ia.every((x) => x === ia[0]),
    'one load keeps its instance',
  )
  assert.notEqual(b.calls[0]?.body?.instance, ia[0], '/reload-plugins or a new version: a new instance')
})

test('LV2 no feature depends on the Mods UI (banners, panels)', () => {
  // One exception only: the line under the terminal window's prompt box (`$.ui.status`).
  // The plugin status line is visible in a real terminal (interactive; expect opens a pseudo-terminal: the status bar shows hello 200);
  // it is only supplementary; switching the model itself still relies on swapping it on every request, not on this.
  const reg = read('../hooks/register.tsx').replaceAll('$.ui.status(text)', '')
  assert.equal((read('../hooks/register.tsx').match(/\$\.ui\.status\(/g) ?? []).length, 1, 'one status line only')
  for (const w of ['$.ui', '$.notice', '$.toast', '$.panel', '$.band', '$.statusline', '$.status.', '$.view']) {
    assert.ok(!reg.includes(w), `register.tsx uses ${w}`)
  }
  for (const f of ['link.ts', 'check.ts', 'cwd.ts', 'slash.ts', 'stopper.ts', 'usage.ts', 'waiting.ts']) {
    assert.ok(!/\$\.(ui|notice|toast|panel|band)\b/.test(read(f)), f)
  }
})

test('LV4 the user switches the model or effort on the computer (/model, /effort): the plugin drops what the phone chose and follows the computer', () => {
  // The logic is in link.ts ModelWatch, the wiring in launch_r2.test.ts LR2H3. This used to look for the old wording in register.tsx; now it tests behaviour.
  const w = new ModelWatch()
  const ask = (own: { model: string; effort: string }) => {
    const s = w.step(own)
    return { sent: withModel(own, s.pick, undefined), event: s.event }
  }
  const opus = { model: 'claude-opus-5-5', effort: 'medium' }
  const haiku = { model: 'claude-haiku-5-5', effort: 'low' }
  ask(opus)
  w.picked(haiku)
  assert.deepEqual(ask(opus).sent, haiku, 'the phone’s pick is used while the window’s own stays')
  // /model
  const sonnet = { model: 'claude-sonnet-5-5', effort: 'medium' }
  const switched = ask(sonnet)
  assert.deepEqual(switched.sent, sonnet, 'the window’s own model wins')
  assert.equal(switched.event?.pc_changed, true, 'the core is told the computer changed it')
  assert.deepEqual(ask(sonnet).sent, sonnet, 'the phone’s pick does not come back')
  // /effort
  w.picked(haiku)
  assert.deepEqual(ask(sonnet).sent, haiku)
  const harder = { ...sonnet, effort: 'high' }
  assert.deepEqual(ask(harder).sent, harder, 'the window’s own effort wins')
})

test('LV5 typing on the computer reports the prompt with attachment names (names only)', () => {
  const reg = read('../hooks/register.tsx')
  const sub = reg.slice(reg.indexOf("on('prompt.submit'"), reg.indexOf("on('turn.step'"))
  assert.match(sub, /attachments/, 'the prompt event carries no attachments')
})

test('LV6 plugin name couchship, description says CouchShip, no PocketPane', () => {
  const p = JSON.parse(read('../.claude-plugin/plugin.json'))
  assert.equal(p.name, 'couchship')
  assert.match(p.description, /CouchShip/)
  assert.doesNotMatch(JSON.stringify(p), /pocketpane/i)
})

test('LV7 the window.ts scenario script has valid syntax', () => {
  // Strip the types, then node --check (--check does not understand TypeScript type annotations itself).
  const src = readFileSync(`${here}../../crates/core/scenarios/window.ts`, 'utf8')
  const dir = mkdtempSync(join(tmpdir(), 'lv7-'))
  try {
    const out = join(dir, 'window.mjs')
    writeFileSync(out, stripTypeScriptTypes(src))
    execFileSync(process.execPath, ['--check', out], { stdio: 'pipe' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
