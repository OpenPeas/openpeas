// "@name" wired onto Claude Code, run with the official test tools (written like people_wiring.test.ts).
// The bottom-most prompt.submit hook in the test stands in for the engine: when it is called, the line
// entered the session and Claude will see it.
// Finer-grained tests are in ../src/at.nodetest.ts and ../src/at_wiring.nodetest.ts (no claude needed).

import { expect, mock, test } from 'claude-code/testing'

type Seen = { path: string; body: Record<string, unknown> | undefined }

// biome-ignore lint/suspicious/noExplicitAny: the test kit's `on`
function setUp(on: any, at: unknown | 'down', list: unknown[] = [{ contact_ref: 'cr_1', name: 'Alice' }]) {
  mock.env(on, { HOME: '/x/me' })
  mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.register', () => ({ value: {} }))
  on('process.run', () => ({
    value: {
      exitCode: 0,
      stdout: '(\n    "en-US"\n)\n',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  const seen: Seen[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = e.url.replace('http://couchship', '')
    seen.push({ path, body: e.init?.body ? JSON.parse(e.init.body) : undefined })
    const reply = (body: unknown) => ({
      value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) },
    })
    if (path === '/v1/hello') return reply({ accept: true, people: true, people_here: { rev: 'r1', list } })
    if (path === '/v1/people/at' && at !== 'down') return reply(at)
    if (path === '/v1/events') return reply({})
    return { deny: 'ECONNREFUSED' }
  })
  const entered: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    entered.push(e.text)
    return { text: e.text }
  })
  return { entered, ats: () => seen.filter((s) => s.path === '/v1/people/at') }
}

test('ATH1 "@Alice ...": returns drop, Claude cannot see it, the words and the recognised person go to the core; the same when typed while Claude is working', async ($, on) => {
  const w = setUp(on, { drop: true, state: 'sent', notice: 'Sent to Alice' })
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.prompt.submit({ text: '@Alice change item 3 to keep 7 days', origin: { kind: 'composer' } })
  expect(r.drop).toBe('Sent to Alice')
  const mid = await $.prompt.submit({ text: '@Alice do not merge yet', origin: { kind: 'composer' }, turnId: 't9' })
  expect(mid.drop).toBe('Sent to Alice')
  expect(w.entered).toEqual([])
  expect(w.ats().map((s) => [s.body?.text, s.body?.contact_ref])).toEqual([
    ['@Alice change item 3 to keep 7 days', 'cr_1'],
    ['@Alice do not merge yet', 'cr_1'],
  ])
})

test('ATH2 what is not for a person enters the session as usual', async ($, on) => {
  const w = setUp(on, { drop: true, state: 'sent' })
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const plain = ['ask @Alice if that is ok', '@src/app.ts take a look', '@Carol are you there', '@Alicetomorrow']
  for (const text of plain) await $.prompt.submit({ text, origin: { kind: 'composer' } })
  await $.prompt.submit({ text: '@Alice another session', origin: { kind: 'peer' } })
  expect(w.entered).toEqual([...plain, '@Alice another session'])
  expect(w.ats()).toEqual([])
})

test('ATH3 the core is gone: swallowed, not leaked to Claude, and it does not say it was sent', async ($, on) => {
  const w = setUp(on, 'down')
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.prompt.submit({ text: '@Alice are you there', origin: { kind: 'composer' } })
  expect(typeof r.drop).toBe('string')
  expect(String(r.drop).startsWith('Sent to')).toBe(false)
  expect(w.entered).toEqual([])
})

test('ATH4 no contacts: @ is an ordinary character', async ($, on) => {
  const w = setUp(on, 'down', [])
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const r = await $.prompt.submit({ text: '@Alice are you there', origin: { kind: 'composer' } })
  expect(r.drop).toBe(undefined)
  expect(w.entered).toEqual(['@Alice are you there'])
  expect(w.ats()).toEqual([])
})

test('ATH5 after /clear: the people list follows the new conversation and people from the old one are no longer recognised', async ($, on) => {
  const list = [{ contact_ref: 'cr_1', name: 'Alice' }]
  const w = setUp(on, { drop: true, state: 'sent', notice: 'Sent to Alice' }, list)
  on('session.root', () => ({ value: '/work/p' }))
  on('session.end', () => ({ sessionId: 'w2' }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  expect((await $.prompt.submit({ text: '@Alice are you there', origin: { kind: 'composer' } })).drop).toBe('Sent to Alice')
  // Nobody is added in the new conversation yet; without waiting for SessionStart, this @ line says hello by itself
  list.length = 0
  await $.session.end({ reason: 'clear', sessionId: 'w1', resume: { id: 'w1' } })
  const r = await $.prompt.submit({ text: '@Alice are you there', origin: { kind: 'composer' } })
  expect(r.drop).toBe(undefined)
  expect(w.entered).toEqual(['@Alice are you there'])
  expect(w.ats().length).toBe(1)
})

test('ATH9 sent to them: the line in the composer is cleared (otherwise pressing Enter again would send it again); one not sent stays; one the person kept typing on is left alone', async ($, on) => {
  let box = ''
  const fills: string[] = []
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_: unknown, e: { text: string }) => {
    fills.push(e.text)
    box = e.text
    return { isFilled: true }
  })
  let at: unknown = { drop: true, state: 'sent', notice: 'Sent to Alice' }
  mock.env(on, { HOME: '/x/me' })
  const clock = mock.clock(on, { now: 1_000 })
  on('session.id', () => ({ value: 'w1' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.register', () => ({ value: {} }))
  on('process.run', () => ({ deny: 'no' }))
  on('http.fetch', (_: unknown, e: { url: string }) => {
    const path = e.url.replace('http://couchship', '')
    const reply = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (path === '/v1/hello')
      return reply({
        accept: true,
        people: true,
        people_here: { rev: 'r1', list: [{ contact_ref: 'cr_1', name: 'Alice' }] },
      })
    if (path === '/v1/people/at') return reply(at)
    return { deny: 'ECONNREFUSED' }
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await $.session.start({ cwd: '/work/p', surface: 'terminal', isInteractive: true })
  const enter = async (text: string, then = text) => {
    await $.prompt.submit({ text, origin: { kind: 'composer' } })
    // the engine puts the line that did not enter the session back into the composer
    box = then
    await clock.advance(200)
  }
  await enter('@Alice hello')
  expect(fills).toEqual([''])
  await enter('@Alice how are you', '@Alice how are you and more')
  expect(fills).toEqual([''])
  at = { error: 'unreachable' }
  await enter('@Alice are you there')
  expect(box).toBe('@Alice are you there')
  expect(fills).toEqual([''])
})
