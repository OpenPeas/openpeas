// "@name" wired onto Claude Code's hooks (prompt.submit in register.tsx). Claude Code is not started:
// register.tsx is loaded with its types stripped, and `on` and `$` are a fake engine here that does what
// the official type files say: a hook that returns without calling next does not enter the session; when
// a hook throws or runs out of its own time its `.catch` is asked, and with no `.catch` it is let through.
// The copy that runs with the official test tools is hooks/at_wiring.test.ts.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

registerHooks({
  load: (url, context, next) =>
    url.endsWith('.tsx')
      ? {
          format: 'module',
          shortCircuit: true,
          source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8')),
        }
      : next(url, context),
})
const { register } = (await import(new URL('../hooks/register.tsx', import.meta.url).href)) as {
  register: (on: unknown) => void
}

// biome-ignore lint/suspicious/noExplicitAny: a stand-in for the engine
type Any = any
type Req = { path: string; body: Any }
type Reply = { status: number; body?: unknown } | 'down' | 'hang'

const HERE = [{ contact_ref: 'cr_1', name: 'Alice' }]
const HELLO = { accept: true, people: true, people_here: { rev: 'r1', list: HERE } }

async function engine(answer: (path: string, body: Any) => Reply, hello: Any = HELLO) {
  const hooks = new Map<string, { run: Any; failed?: Any }>()
  register((event: string, run: Any) => {
    const h: { run: Any; failed?: Any } = { run }
    hooks.set(event, h)
    return { catch: (f: Any) => (h.failed = f) }
  })
  const seen: Req[] = []
  const ran: string[] = []
  const timers: (() => void)[] = []
  const held: ((e: Error) => void)[] = []
  let gone = false
  const $ = {
    env: { get: async (k: string) => (k === 'HOME' ? '/x/me' : undefined) },
    session: { id: async () => 'w1', version: async () => ({ base: '2.1.345' }), root: async () => '/work/p' },
    tool: { register: async () => {} },
    clock: { after: (ms: number, f: () => void) => void (ms <= 50 ? setImmediate(f) : timers.push(f)) },
    process: {
      run: async (argv: string[]) => {
        ran.push(argv.join(' '))
        return { exitCode: 0, stdout: '(\n    "en-US"\n)\n' }
      },
    },
    ui: { status: () => {} },
    http: {
      fetch: (url: string, init: { body?: string }) => {
        const path = url.replace('http://couchship', '')
        const body = init.body ? JSON.parse(init.body) : undefined
        seen.push({ path, body })
        if (gone) return Promise.reject(new Error('ENOENT'))
        const a = path === '/v1/hello' ? { status: 200, body: hello } : answer(path, body)
        if (a === 'down') return Promise.reject(new Error('ECONNREFUSED'))
        if (a === 'hang') return new Promise((_, no) => held.push(no))
        return Promise.resolve({ status: a.status, text: JSON.stringify(a.body ?? {}) })
      },
    },
  }
  /** Every line that entered the session: what Claude can see. */
  const entered: string[] = []
  const dispatch = async (event: string, e: Any, below: (e: Any) => Any, overBudget?: Promise<never>) => {
    const h = hooks.get(event)
    if (!h) return below(e)
    const next: Any = async (x: Any) => {
      next.called = true
      next.answer ??= below(x)
      return next.answer
    }
    next.called = false
    next.signal = new AbortController().signal
    try {
      return await Promise.race([h.run($, e, next), ...(overBudget ? [overBudget] : [])])
    } catch (err) {
      return h.failed ? h.failed($, e, next, err) : next(e)
    }
  }
  const submit = (text: string, more: Any = {}, overBudget?: Promise<never>) =>
    dispatch(
      'prompt.submit',
      { text, origin: { kind: 'composer' }, wait: false, ...more },
      (x) => {
        entered.push(x.text)
        return { text: x.text }
      },
      overBudget,
    )
  await dispatch('session.start', { cwd: '/work/p', surface: 'terminal', isInteractive: true }, (x) => x)
  /** Quit CouchShip: the pending long poll drops and nothing connects afterwards. */
  const quit = async () => {
    gone = true
    for (const no of held.splice(0)) no(new Error('ECONNRESET'))
    await new Promise((ok) => setImmediate(ok))
  }
  const ats = () => seen.filter((r) => r.path === '/v1/people/at')
  const events = async () => {
    for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok))
    return seen.filter((r) => r.path === '/v1/events').flatMap((r) => r.body.events)
  }
  return { submit, entered, seen, ats, events, ran, quit }
}

const sent = (p: string): Reply =>
  p === '/v1/people/at'
    ? { status: 200, body: { drop: true, state: 'sent', notice: 'Sent to Alice' } }
    : p.startsWith('/v1/next')
      ? 'hang'
      : { status: 200, body: {} }

test('ATW1 @Alice at the start of a line: it does not enter the session, the words go to the core as typed, only one line "Sent to Alice" is added, and it is not reported as said to Claude', async () => {
  const w = await engine(sent)
  assert.deepEqual(await w.submit('@Alice change item 3 to keep 7 days, and add the date to the export too'), { drop: 'Sent to Alice' })
  assert.deepEqual(w.entered, [])
  assert.equal(w.ats().length, 1)
  const b = w.ats()[0]?.body
  assert.deepEqual([b.window, b.text, b.contact_ref], ['w1', '@Alice change item 3 to keep 7 days, and add the date to the export too', 'cr_1'])
  assert.ok(b.call_id.length >= 16)
  assert.deepEqual(await w.events(), [])
  assert.equal(
    w.seen.some((r) => r.path === '/v1/people/tool'),
    false,
  )
})

test('ATW2 what is not for a person enters the session and is reported as usual: an @ in the middle, file syntax, an unknown name, a name stuck to other text, slash commands, and ones from the phone or other sessions', async () => {
  const w = await engine(sent)
  const plain = ['ask @Alice if that is ok', '@src/app.ts take a look', '@Carol are you there', '@Alicetomorrow', '@Alice.md take a look']
  for (const t of plain) assert.deepEqual(await w.submit(t), { text: t })
  await w.submit('@Alice x', { command: { name: 'x', args: '' } })
  await w.submit('@Alice typed on the phone', { origin: { kind: 'plugin', name: 'couchship', asUser: true } })
  await w.submit('@Alice another session', { origin: { kind: 'peer' } })
  assert.equal(w.entered.length, plain.length + 3)
  assert.equal(w.ats().length, 0)
  assert.deepEqual(
    (await w.events()).filter((e: Any) => e.kind === 'prompt').map((e: Any) => e.text),
    plain,
  )
})

test('ATW3 a user with no contacts: nothing changes, no extra round trip and no extra system-language lookup', async () => {
  const run = async (hello: Any) => {
    const w = await engine(sent, hello)
    await w.submit('@Alice are you there')
    await w.submit('carry on')
    await w.events()
    return [w.entered, w.seen.map((r) => r.path.replace(/&people=0$/, '').replace(/instance=[^&]*/, '')), w.ran]
  }
  const none = await run({ accept: true, people: true, people_here: { rev: '0', list: [] } })
  assert.deepEqual(none, await run({ accept: true }))
  assert.deepEqual(none[0], ['@Alice are you there', 'carry on'])
  assert.deepEqual(none[2], [])
})

test('ATW4 core not running, an unreadable reply, or "not for a person": all swallowed, never leaked to Claude', async () => {
  const down = await engine(() => 'down')
  await new Promise((ok) => setImmediate(ok)) // the long poll dropped once first
  down.seen.length = 0
  const r = await down.submit('@Alice are you there')
  assert.match(r.drop, /Alice/)
  assert.doesNotMatch(r.drop, /^Sent to/)
  for (const body of [{}, { drop: false }, 'x', null]) {
    const w = await engine((p) => (p === '/v1/people/at' ? { status: 200, body } : 'hang'))
    const d = await w.submit('@Alice are you there')
    assert.ok(d.drop && !d.drop.startsWith('Sent to'), JSON.stringify(body))
    assert.deepEqual(w.entered, [])
  }
  assert.deepEqual(down.entered, [])
})

test('ATW4b CouchShip quit: one definite sentence, "not sent, send again once CouchShip is running", and nothing was delivered; other words go on as usual', async () => {
  const w = await engine(sent)
  await w.quit()
  assert.deepEqual(await w.submit('@Alice are you there'), { drop: 'This was for Alice and was not sent. Send it again once CouchShip is running' })
  assert.equal(w.ats().length, 0)
  await w.submit('carry on')
  assert.deepEqual(w.entered, ['carry on'])
})

test('ATW5 the core never replies and the hook runs out of time: `.catch` swallows it and says it is not known whether it was sent; other words that error still enter the session', async () => {
  const w = await engine(() => 'hang')
  let over: (e: Error) => void = () => {}
  const r = w.submit('@Alice are you there', {}, new Promise<never>((_, no) => (over = no)))
  await w.events()
  over(new Error('over budget'))
  assert.deepEqual(await r, { drop: 'Not sure whether your message to Alice went out. Take a look on your phone' })
  assert.deepEqual(w.entered, [])
  const normal = w.submit('carry on', {}, Promise.reject(new Error('boom')))
  assert.deepEqual(await normal, { text: 'carry on' })
  assert.deepEqual(w.entered, ['carry on'])
})

test('ATW6 lines typed while Claude is working are intercepted too: no stop and no message is made, that turn goes on as before; pressing twice in a row sends only once', async () => {
  const w = await engine(sent)
  // `$.turn` and `$.prompt` do not exist in the fake engine: touching one throws and falls into .catch
  const two = await Promise.all([
    w.submit('@Alice do not merge yet', { turnId: 't9' }),
    w.submit('@Alice do not merge yet', { turnId: 't9' }),
  ])
  assert.deepEqual(two, [{ drop: 'Sent to Alice' }, { drop: 'Sent to Alice' }])
  assert.equal(w.ats().length, 1)
  assert.deepEqual(w.entered, [])
})
