// "@name" typed at the start of a line in the window: recognising the name, handing it to the core, and the one-line notice. The core is a fake.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  type AtAnswer,
  AtLines,
  atLine,
  atNotice,
  callId,
  claim,
  type Here,
  outcomeOf,
  readRoster,
  SAME_LINE_MS,
} from './at.ts'
import { type Answer, AT_MS, type Call, Link } from './link.ts'
import type { Lang } from './switched.ts'

const sample = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../docs/protocol/samples/people/${name}.json`, import.meta.url), 'utf8'))
const LI_NAME = '李琴' // zh-ok: the name the shared protocol samples use
const HI = `@${LI_NAME} are you there`
const LI: Here = { contact_ref: 'cr_1', name: LI_NAME }
const WANG: Here = { contact_ref: 'cr_2', name: 'Bob' }
const typed = (text: string, more: Record<string, unknown> = {}) => ({ text, origin: { kind: 'composer' }, ...more })

test('AT1 recognising names: the same samples as the core, checked one by one (punctuation, full-width at sign, longer names compared first, file names do not count)', () => {
  const s = sample('window/at-lines')
  assert.ok(s.cases.length >= 35)
  for (const c of s.cases) {
    const got = atLine(c.line, c.names ?? s.names)
    assert.deepEqual(got ?? { name: null, text: undefined }, { name: c.name, text: c.text }, JSON.stringify(c.line))
  }
})

test('AT2 only lines the person typed in the composer and sent with Enter count: slash commands, ones the phone sent through the plugin, those of other sessions and of the system do not; with no roster nothing counts', () => {
  const here = [LI, WANG]
  assert.deepEqual(claim(typed(HI), here), {
    name: LI_NAME,
    contact_ref: 'cr_1',
    line: HI,
    attached: false,
  })
  assert.equal(claim(typed(HI, { command: { name: 'x', args: '' } }), here), undefined)
  assert.equal(claim(typed(HI, { isMeta: true }), here), undefined)
  for (const kind of ['plugin', 'peer', 'peer-send-message', 'sdk', 'bridge', 'task-notification', 'unclassified'])
    assert.equal(claim({ text: HI, origin: { kind } }, here), undefined, kind)
  assert.equal(claim(typed(HI), []), undefined)
})

test('AT3 roster: bad entries are dropped and the rest used; a wholly bad one counts as not sent; an empty roster really means nobody', () => {
  assert.deepEqual(readRoster({ rev: 'r1', list: [LI, null, { name: 'no ref' }, { contact_ref: 'x', name: '' }] }), {
    rev: 'r1',
    list: [LI],
  })
  assert.deepEqual(readRoster({ rev: '0', list: [] }), { rev: '0', list: [] })
  for (const v of [undefined, null, [], { list: [] }, { rev: '', list: [] }, { rev: 'r', list: {} }])
    assert.equal(readRoster(v), undefined)
  assert.deepEqual(readRoster(sample('bridge/hello.people_here').reply.people_here)?.list, [LI])
  assert.deepEqual(readRoster(sample('bridge/next.people').reply.people)?.list, [LI])
})

test('AT4 the notice follows the core\'s reply and only `sent` says it was sent; the Chinese text matches the core\'s sentence word for word', () => {
  const zh = (reply: Record<string, unknown>) => {
    const o = outcomeOf({ kind: 'reply', reply })
    return [o.what, atNotice('zh', o.what, LI_NAME), o.notice]
  }
  for (const f of ['people.at', 'people.at.waiting', 'people.at.key_changed', 'people.at.not_sent']) {
    const { reply } = sample(`bridge/${f}`)
    assert.equal(zh(reply)[1], reply.notice, f)
  }
  assert.equal(zh({ drop: true, state: 'waiting', why: 'terms' })[0], 'terms')
  // An unrecognised reason: it neither blames the network nor says it was sent
  assert.equal(zh({ drop: true, state: 'waiting', why: 'x' })[0], 'kept')
  for (const e of ['changed', 'ambiguous_name', 'empty', 'too_long', 'unreachable', 'limit', 'failed'])
    assert.deepEqual(outcomeOf({ kind: 'reply', reply: { drop: true, error: e, notice: ' one line\nnotice ' } }), {
      what: e,
      notice: 'one line notice',
    })
  assert.equal(zh({ drop: true, error: 'a new kind' })[0], 'failed')
  assert.equal(zh({ drop: false })[0], 'failed')
  for (const odd of [{}, { drop: true }, { drop: true, state: 'x' }, { state: 'sent' }])
    assert.equal(zh(odd)[0], 'unknown', JSON.stringify(odd))
  assert.equal(
    atNotice('zh', outcomeOf({ kind: 'away' }).what, LI_NAME),
    sample('bridge/prompt.submit.drop.fallback').reply.notice,
  )
  assert.equal(atNotice('zh', 'unknown', LI_NAME), `给${LI_NAME}的这句不知道发出去没有，在手机上看一眼`) // zh-ok: zh notice text
})

test('AT5 every sentence exists in all six languages with the name filled in; newlines and $& in a name do no harm', () => {
  const all = ['sent', 'waiting', 'key_changed', 'terms', 'kept', 'offline', 'unknown', 'attached'] as const
  const errors = ['not_in_window', 'ambiguous_name', 'empty', 'too_long', 'unreachable', 'limit', 'failed'] as const
  for (const l of ['zh', 'en', 'ja', 'ko', 'fr', 'es'] as Lang[]) {
    for (const o of [...all, ...errors]) {
      const s = atNotice(l, o, 'Ali$&\nce')
      assert.ok(s.includes('Ali$& ce') && !s.includes('{'), `${l} ${o}`)
    }
    assert.ok(atNotice(l, 'changed', 'x').length > 5)
  }
})

/** AtLines; the core's replies come from the test. */
function lines(answer: (n: number) => Promise<AtAnswer> | AtAnswer, lang: () => Promise<Lang> = async () => 'zh') {
  const sent: { line: string; ref: string; id: string }[] = []
  const clock = { now: 1_000 }
  const at = new AtLines({
    send: async (line, ref, id) => {
      sent.push({ line, ref, id })
      return answer(sent.length)
    },
    lang,
    now: () => clock.now,
    rand: Math.random,
  })
  return { at, sent, clock }
}
const c = (line: string, p: Here = LI) => claim(typed(line), [LI, WANG]) ?? assert.fail(`${line} ${p.name}`)
const SENT: AtAnswer = { kind: 'reply', reply: { drop: true, state: 'sent', notice: `发给${LI_NAME}了` } } // zh-ok: zh notice text

test('AT6 pressing Enter twice in a row sends only once and both presses see the same notice; typing the same line again after it was sent is a new line', async () => {
  let go: (a: AtAnswer) => void = () => {}
  const { at, sent } = lines((n) => (n === 1 ? new Promise<AtAnswer>((ok) => (go = ok)) : SENT))
  const one = at.deliver(c(HI))
  const two = at.deliver(c(HI))
  await Promise.resolve()
  go(SENT)
  assert.deepEqual(await Promise.all([one, two]), [`发给${LI_NAME}了`, `发给${LI_NAME}了`]) // zh-ok: zh notice text
  assert.equal(sent.length, 1)
  await at.deliver(c(HI))
  assert.equal(sent.length, 2)
  assert.notEqual(sent[0]?.id, sent[1]?.id)
  // Sent to two people at once: each goes its own way
  await Promise.all([at.deliver(c(`@${LI_NAME} ok`)), at.deliver(c('@Bob ok'))])
  assert.deepEqual(
    sent.slice(2).map((s) => s.ref),
    ['cr_1', 'cr_2'],
  )
})

test('AT7 not knowing whether it went out: the same line typed again within minutes uses the same id so the core does not send it twice; after too long, or once there is a definite answer, it is a new one', async () => {
  const { at, sent, clock } = lines((n) => (n === 2 ? SENT : { kind: 'unknown' }))
  assert.equal(await at.deliver(c(HI)), `给${LI_NAME}的这句不知道发出去没有，在手机上看一眼`) // zh-ok: zh notice text
  clock.now += 60_000
  assert.equal(await at.deliver(c(HI)), `发给${LI_NAME}了`) // zh-ok: zh notice text
  assert.equal(sent[0]?.id, sent[1]?.id)
  await at.deliver(c(HI))
  assert.notEqual(sent[1]?.id, sent[2]?.id)
  clock.now += SAME_LINE_MS + 1
  await at.deliver(c(HI))
  assert.notEqual(sent[2]?.id, sent[3]?.id)
})

test('AT8 two people with the same name, or a picture attached: nothing is sent and it says so clearly', async () => {
  const { at, sent } = lines(() => SENT)
  const twins = claim(typed(HI), [LI, { contact_ref: 'cr_9', name: LI_NAME }])
  assert.ok(twins)
  assert.equal(await at.deliver(twins), `这个窗口里有两个人都叫${LI_NAME}，这句没发出去，在手机上选一个再发`) // zh-ok: zh notice text
  const pic = claim(typed(`@${LI_NAME} see the picture`, { attachments: [{ type: 'image' }] }), [LI])
  assert.ok(pic)
  assert.equal(await at.deliver(pic), `这里只能发文字，这句没发给${LI_NAME}，图片和文件在手机上发`) // zh-ok: zh notice text
  assert.equal(sent.length, 0)
})

test('AT9 a line whose hook broke halfway: one already handed over says unknown, one not handed over says not sent; a language that cannot be found causes no delay', async () => {
  const { at } = lines(() => new Promise<AtAnswer>(() => {}))
  assert.equal(at.fallback(c(HI)), atNotice('en', 'offline', LI_NAME))
  void at.deliver(c(HI))
  await new Promise((ok) => setImmediate(ok))
  assert.equal(at.fallback(c(HI)), `给${LI_NAME}的这句不知道发出去没有，在手机上看一眼`) // zh-ok: zh notice text
  const noLang = lines(
    () => SENT,
    () => Promise.reject(new Error('x')),
  )
  assert.equal(await noLang.at.deliver(c(HI)), `Sent to ${LI_NAME}`)
})

test('AT10 the id is long enough and different every time', () => {
  const ids = new Set(Array.from({ length: 200 }, () => callId(Math.random)))
  assert.equal(ids.size, 200)
  for (const id of ids) assert.match(id, /^at_[0-9a-z]{24}$/)
  assert.equal(callId(() => 0).length, 27)
})

// ------------------------------------------------------------------ handing it to the core (link.ts)

type Reply = Answer | 'down' | 'hang'
const HELLO = { accept: true, people: true, people_here: { rev: 'r1', list: [LI] } }

/** A fake core; `hang` never replies and waits out the time limit. Time runs on the test's clock. */
function core(
  answer: (c: Call, n: number) => Reply,
  hello: (n: number) => Reply = () => ({ status: 200, json: HELLO }),
) {
  const seen: Call[] = []
  const clock = { now: 0 }
  let n = 0
  let hellos = 0
  const link = new Link({
    window: 'w1',
    now: () => clock.now,
    sleep: (ms) =>
      new Promise((ok) =>
        setImmediate(() => {
          if (hanging) {
            clock.now += ms
            ok()
          }
        }),
      ),
    wait: async (ms) => {
      clock.now += ms
    },
    randomId: () => 'i1',
    hello: { plugin_version: '1', cwd: '/p', people: true },
    request: async (c) => {
      seen.push(c)
      const a = c.path === '/v1/hello' ? hello(++hellos) : answer(c, ++n)
      if (a === 'down') throw new Error('ECONNREFUSED')
      if (a === 'hang') {
        hanging = true
        return new Promise<Answer>(() => {})
      }
      hanging = false
      return a
    },
  })
  let hanging = false
  const ats = () => seen.filter((c) => c.path === '/v1/people/at')
  return { link, seen, ats, clock }
}
const ok = (reply: unknown): Answer => ({ status: 200, json: reply })

test('AT11 handing it to the core: shaped like the sample, the words unchanged, with the person recognised; time limit 6 seconds', async () => {
  const s = sample('bridge/people.at')
  const { link, ats } = core(() => ok(s.reply))
  await link.start()
  assert.deepEqual(link.here(), [LI])
  const b = s.body
  assert.deepEqual(await link.peopleAt(b.text, b.contact_ref, b.call_id), { kind: 'reply', reply: s.reply })
  assert.deepEqual(ats(), [{ method: 'POST', path: '/v1/people/at', body: b, timeoutMs: AT_MS }])
})

test('AT12 no reply: send once more with the same id; still none means unknown, with a beginning and an end, not waiting forever', async () => {
  const twice = core((_c, n) => (n === 1 ? 'hang' : ok({ drop: true, state: 'sent' })))
  await twice.link.start()
  assert.equal((await twice.link.peopleAt(HI, 'cr_1', 'at_same')).kind, 'reply')
  assert.deepEqual(
    twice.ats().map((c) => (c.body as { call_id: string }).call_id),
    ['at_same', 'at_same'],
  )
  const never = core(() => 'hang')
  await never.link.start()
  await new Promise((r) => setImmediate(r)) // the hello's own time limit runs out first
  never.clock.now = 0
  assert.deepEqual(await never.link.peopleAt(HI, 'cr_1', 'at_1'), { kind: 'unknown' })
  assert.equal(never.ats().length, 2)
  assert.ok(never.clock.now <= 2 * AT_MS, `${never.clock.now}`)
})

test('AT13 the core took it, was killed midway and came back: say hello again first, send again with the same id, and say what the core definitely answers', async () => {
  const { link, seen } = core((_c, n) =>
    n === 1 ? 'down' : n === 2 ? { status: 409, json: { error: 'hello_first' } } : ok({ drop: true, state: 'sent' }),
  )
  await link.start()
  assert.equal((await link.peopleAt(HI, 'cr_1', 'at_1')).kind, 'reply')
  assert.deepEqual(
    seen.map((c) => c.path),
    ['/v1/hello', '/v1/people/at', '/v1/people/at', '/v1/hello', '/v1/people/at'],
  )
  // It was sent once and now cannot connect: it does not say it was not sent
  const gone = core(() => 'down')
  await gone.link.start()
  assert.deepEqual(await gone.link.peopleAt(HI, 'cr_1', 'at_1'), { kind: 'unknown' })
})

test('AT14 the core has long been away: say hello first; if it fails nothing was sent and it says exactly that; the roster is still kept', async () => {
  const { link, ats } = core(
    () => 'down',
    (n) => (n === 1 ? { status: 200, json: HELLO } : 'down'),
  )
  await link.start()
  await link.picture({ id: 'p', mime: 'image/png', data: '' }) // the previous call got no answer
  assert.deepEqual(await link.peopleAt(HI, 'cr_1', 'at_1'), { kind: 'away' })
  assert.equal(ats().length, 0)
  assert.deepEqual(link.here(), [LI])
  assert.equal(link.ready(), true) // no answer does not mean the core rejects this plugin
})

test('AT15 an old core without this endpoint (404), or hello fails again (after a 409): nothing was sent and it does not say it was', async () => {
  const old = core(() => ({ status: 404, json: null }))
  await old.link.start()
  assert.deepEqual(await old.link.peopleAt(HI, 'cr_1', 'at_1'), { kind: 'away' })
  const refused = core(
    () => ({ status: 409, json: null }),
    (n) => (n === 1 ? { status: 200, json: HELLO } : 'down'),
  )
  await refused.link.start()
  assert.deepEqual(await refused.link.peopleAt(HI, 'cr_1', 'at_1'), { kind: 'away' })
})

/** The long poll replies from `answers` one by one and stops when they run out. It returns the address of each request. */
async function polls(hello: unknown, answers: unknown[]): Promise<{ link: Link; paths: string[]; here: Here[][] }> {
  const paths: string[] = []
  const here: Here[][] = []
  let done: () => void = () => {}
  const all = new Promise<void>((r) => (done = r))
  const link: Link = new Link({
    window: 'w1',
    now: () => 0,
    sleep: () => new Promise((r) => setImmediate(r)),
    randomId: () => 'i1',
    hello: { plugin_version: '1', cwd: '/p', people: true },
    request: async (c) => {
      if (c.path === '/v1/hello') return { status: 200, json: hello }
      paths.push(c.path)
      here.push(link.here())
      if (answers.length === 0) {
        done()
        return new Promise<Answer>(() => {})
      }
      const a = answers.shift()
      return { status: 200, json: typeof a === 'function' ? await a(link) : a }
    },
  })
  // The sleep here would let the time limit come first: only the roster is tested, the time limit is AT12's job
  await link.start()
  link.serveCommands(async () => ({ outcome: 'delivered' }))
  await all
  link.stop()
  return { link, paths, here }
}

test('AT16 the roster changes with the long poll: it carries the mark of the one in hand; none carried means as before, an empty one means nobody', async () => {
  const { paths, here } = await polls({ accept: true, people: true }, [
    { cmd: null, people: { rev: 'r1', list: [LI] } },
    { cmd: null },
    { cmd: null, people: { rev: 'r2', list: 'x' } },
    { cmd: null, people: { rev: '0', list: [] } },
  ])
  assert.deepEqual(
    paths.map((p) => new URLSearchParams(p.split('?')[1]).get('people')),
    ['0', 'r1', 'r1', 'r1', '0'],
  )
  assert.deepEqual(here, [[], [LI], [LI], [LI], []])
})

test('AT17 asked first, arrives last: an old roster does not overwrite the new one got from hello', async () => {
  let hellos = 0
  const replies: ((a: Answer) => void)[] = []
  const link = new Link({
    window: 'w1',
    now: () => 0,
    sleep: () => new Promise(() => {}),
    randomId: () => 'i1',
    hello: { plugin_version: '1', cwd: '/p', people: true },
    request: (c) => {
      if (c.path === '/v1/hello') {
        const list = ++hellos === 1 ? [LI] : [LI, WANG]
        return Promise.resolve(ok({ accept: true, people: true, people_here: { rev: `h${hellos}`, list } }))
      }
      if (c.path === '/v1/people/at')
        return Promise.resolve(hellos === 1 ? { status: 409, json: null } : ok({ drop: true, state: 'sent' }))
      return new Promise((r) => replies.push(r))
    },
  })
  await link.start()
  link.serveCommands(async () => ({ outcome: 'delivered' }))
  await link.peopleAt(HI, 'cr_1', 'at_1')
  assert.deepEqual(link.here(), [LI, WANG])
  replies[0]?.(ok({ cmd: null, people: { rev: 'old', list: [] } }))
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(link.here(), [LI, WANG])
  link.stop()
})

test('AT18 a core without contacts, or an old core: the long poll is identical to before', async () => {
  const { paths } = await polls({ accept: true }, [{ cmd: null }])
  assert.equal(paths[0], '/v1/next?window=w1&instance=i1&wait=20000')
})
