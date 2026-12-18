// Checks on the clone’s public web pages that need no browser (W6): security headers, no inline scripts, no code that parses strings as HTML,
// no external resources, whether the keys of all six languages are complete, jargon, the range of served files, share previews, 404s coming through the CDN, and how a conversation is laid out (rows.js).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { openingPlays, PAGE_CSP, STRINGS } from '../src/web/pages/routes.ts'
import { Clock, dbQuery, makeApp, resetDb, testWeb, WEB_ORIGIN } from './helpers.ts'
import { makeOwner, ok, type Owner } from './web-helpers.ts'

const PAGES = new URL('../src/web/pages/', import.meta.url)
const read = (f: string) => readFileSync(new URL(f, PAGES), 'utf8')
const OURS = readdirSync(new URL('assets/', PAGES)).filter((f) => f.endsWith('.js') && f !== 'qrcode.js')
const load = async (f: string) => (await import(new URL(`assets/${f}`, PAGES).href)) as any
const HTML = ['chat.html', 'report.html', 'login.html', 'key-reset-cancel.html']
const EDGE = 'e'.repeat(40)
const rowsJs = (await import(new URL('assets/rows.js', PAGES).href)) as any

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
let o: Owner
const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { 'x-forwarded-proto': 'https', ...headers } })
before(async () => {
  await resetDb()
  app = await makeApp(clock, { web: testWeb({ edgeKey: EDGE }), clone: { autoReply: true, build: 'on' } })
  o = await makeOwner(app, 'static', { online: true, builds_enabled_kinds: 'game,quiz' })
})
after(async () => {
  await app?.close()
})

test('W6S-1 security headers: only own-site scripts, styles, images and APIs; no embedding, no inline code, outgoing links carry no referrer', async () => {
  for (const u of [`/u/${o.name}`, '/u/report', '/u/login', '/w/key-reset-cancel', '/u/assets/chat.js', '/u/nobody.here']) {
    const r = await get(u)
    const h = r.headers
    assert.equal(h['content-security-policy'], PAGE_CSP, u)
    assert.equal(h['x-frame-options'], 'DENY', u)
    assert.equal(h['x-content-type-options'], 'nosniff', u)
    assert.equal(h['referrer-policy'], 'same-origin', u)
    assert.equal(h['set-cookie'], undefined, u)
  }
  assert.ok(!/unsafe|https?:|\*/.test(PAGE_CSP), PAGE_CSP)
  for (const d of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(PAGE_CSP.includes(d))
})

test('W6S-2 the page has no inline scripts, inline styles or external resources; the scripts neither parse strings as HTML nor use local storage', () => {
  for (const f of HTML) {
    const s = read(f)
    assert.ok(!/<script(?![^>]*\ssrc=)/i.test(s), f)
    assert.ok(!/\son[a-z]+=|\sstyle=|<style|javascript:/i.test(s), f)
    for (const m of s.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(m[1], /^(\/u\/assets\/[a-z0-9.-]+|data:,)$/, `${f} ${m[1]}`)
  }
  const BAD =
    /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|\beval\(|new Function|srcdoc|localStorage|sessionStorage|indexedDB|setAttribute\('(on|style)/
  for (const f of OURS) {
    const s = read(`assets/${f}`)
    assert.ok(!BAD.test(s), `${f}：${BAD.exec(s)?.[0]}`)
    for (const m of s.matchAll(/https?:\/\/[^\s'"`/]+/g))
      assert.ok(['http://www.w3.org', 'https://accounts.google.com', 'https://appleid.apple.com'].includes(m[0]) || m[0].startsWith('https:\\'), `${f} ${m[0]}`)
  }
  assert.ok(!/innerHTML\s*=|document\.write|\beval\(/.test(read('assets/qrcode.js').replace(/\/\*[\s\S]*?\*\//g, '')))
  assert.ok(!/@import|url\(/.test(read('assets/web.css')))
})

test('W6S-3 all six languages have the same keys and placeholders; every key used by the scripts exists and none is unused; no jargon', () => {
  const zh = STRINGS['zh-CN']
  const marks = (s: string) => [...new Set(s.match(/\{\w+\}|<\/?\w+>/g) ?? [])].sort().join()
  for (const [l, s] of Object.entries(STRINGS)) {
    assert.deepEqual(Object.keys(s), Object.keys(zh), l)
    for (const k of Object.keys(zh)) {
      assert.ok(s[k].trim() !== '', `${l} ${k}`)
      assert.equal(marks(s[k]), marks(zh[k]), `${l} ${k}`)
    }
  }
  const all = [...OURS.map((f) => read(`assets/${f}`)), read('routes.ts')].join('\n')
  const literal = new Set([...all.matchAll(/'([a-zA-Z]+\.[a-zA-Z_]+)'/g)].map((m) => m[1]))
  const made = (k: string) => [...all.matchAll(/`([a-z]+)\.\$\{[^}]*\}(Sub)?`/g)].some((m) => k.startsWith(`${m[1]}.`) && (!m[2] || k.endsWith(m[2])))
  const unused = Object.keys(zh).filter((k) => !literal.has(k) && !made(k) && !new RegExp(`['\`]${k}['\`]`).test(all))
  assert.deepEqual(unused, [])
  const missing = [...all.matchAll(/\b(?:t|rich)\('([a-zA-Z.]+)'/g)].map((m) => m[1]).filter((k) => !(k in zh))
  assert.deepEqual(missing, [])
  const words = JSON.parse(readFileSync(new URL('../../../scripts/plain_words.json', import.meta.url), 'utf8'))
  for (const [k, v] of Object.entries(zh))
    for (const w of words.zh as string[])
      assert.ok(!(/^[\x20-\x7e]+$/.test(w) ? new RegExp(`(?<![A-Za-z])${w}(?![A-Za-z])`).test(v) : v.includes(w)), `${k} contains "${w}"`)
  for (const [k, v] of Object.entries(STRINGS.en)) for (const w of words.en as string[]) assert.ok(!new RegExp(w, 'i').test(v), `${k}: ${w}`)
})

test('W6S-4 only listed files are served; unchanged gives 304; out-of-range and missing ones give 404', async () => {
  const a = await get('/u/assets/chat.js')
  assert.match(String(a.headers['content-type']), /text\/javascript/)
  assert.equal(a.headers['cache-control'], 'no-cache')
  const again = await get('/u/assets/chat.js', { 'if-none-match': String(a.headers.etag) })
  assert.deepEqual([again.statusCode, again.body], [304, ''])
  assert.match(String((await get('/u/assets/zh-cn.json')).headers['content-type']), /application\/json/)
  for (const u of ['/u/assets/nope.js', '/u/assets/routes.ts', '/u/assets/..%2Froutes.ts', '/u/assets/chat.html', '/u/assets/CHAT.js'])
    assert.equal((await get(u)).statusCode, 404, u)
})

test('W6S-5 share preview: title, avatar and one-liner are all escaped; without an avatar the website image is used', async () => {
  await ok(app, o.phone, 'PUT', '/v1/profile/public', { display_name: '"><script>', one_liner: "a'b<i>" })
  const s = (await get(`/u/${o.name.toUpperCase()}`)).body
  const ogTitle = (l: 'zh-CN' | 'en') => `<meta property="og:title" content="${STRINGS[l]['clone.of'].replace('{owner}', '&quot;&gt;&lt;script&gt;')}">`
  assert.ok(s.includes(ogTitle('zh-CN')) || s.includes(ogTitle('en')), s.slice(0, 900))
  assert.ok(!s.includes('"><script>') && !s.includes("a'b<i>"))
  assert.ok(s.includes(`<meta property="og:url" content="${WEB_ORIGIN}/u/${o.name}">`))
  assert.match(s, /og:image" content="(https:\/\/openpeas\.com\/share\/og-(zh|en)\.png|https:\/\/web\.couchship\.test\/u\/[^"]+\/avatar)"/)
  // language: ?lang= overrides the browser’s; an unknown language falls back to English
  assert.match((await get(`/u/${o.name}`, { 'accept-language': 'zh-TW,zh;q=0.9' })).body, /<html lang="zh-CN" data-strings="zh-cn\.json"/)
  assert.match((await get(`/u/${o.name}?lang=ja`, { 'accept-language': 'zh-CN' })).body, /<html lang="ja"/)
  assert.match((await get(`/u/${o.name}`, { 'accept-language': 'de' })).body, /<html lang="en"/)
})

test('W6S-6 a name that does not exist, is disabled or is deleted: the same page and status; through the website CDN it becomes 410, otherwise it would be replaced by the website’s page', async () => {
  const none = await get('/u/nobody.here')
  assert.equal(none.statusCode, 404)
  assert.match(String(none.headers['content-type']), /text\/html/)
  assert.equal((await get('/u/nobody.here', { 'x-couchship-edge-key': EDGE, 'x-couchship-viewer-ip': '203.0.113.9' })).statusCode, 410)
  const gone = await makeOwner(app, 'gone')
  await dbQuery('UPDATE public_names SET disabled_ms = 1 WHERE account_id = $1', [gone.accountId])
  const r = await get(`/u/${gone.name}`)
  assert.deepEqual([r.statusCode, r.body], [404, none.body], 'cannot tell whether it does not exist or is disabled')
})

test('W6S-7 which two buttons open the chat: quiz me plus the first thing that can be made on the spot; none when the master switch for making things is off', () => {
  assert.deepEqual(openingPlays('game,page,intro,quiz', 'on'), ['quiz', 'game'])
  assert.deepEqual(openingPlays('intro,page', 'on'), ['page'])
  assert.deepEqual(openingPlays('quiz,game', 'off'), [])
  assert.deepEqual(openingPlays('', 'on'), [])
})

test('W6S-8 sign-in return page: the Apple form is accepted on this one route only and its contents are escaped; other endpoints still do not accept forms', async () => {
  const form = (url: string, body: string) =>
    app.inject({ method: 'POST', url, payload: body, headers: { 'x-forwarded-proto': 'https', 'content-type': 'application/x-www-form-urlencoded' } })
  const r = await form('/u/login', new URLSearchParams({ state: 'abc', code: 'c"0', id_token: 'x"><script>1</script>', user: '{"name":{}}' }).toString())
  assert.equal(r.statusCode, 200)
  assert.ok(r.body.includes('data-token="x&quot;&gt;&lt;script&gt;1&lt;/script&gt;"'))
  // Apple authorization code: handed to that page escaped, then passed to the server with the sign-in (used to revoke the authorization on deletion; W6-07 clicks through it for real)
  assert.ok(r.body.includes('data-code="c&quot;0"'), r.body.slice(0, 300))
  const js = (await app.inject({ method: 'GET', url: '/u/assets/login.js', headers: { 'x-forwarded-proto': 'https' } })).body
  assert.match(js, /authorization_code: data\.code/)
  assert.equal((await form('/u/login', 'nope=1')).statusCode, 400)
  assert.equal((await form('/w/api/session/refresh', 'a=1')).statusCode, 400)
})

// ---------------------------------------------------------------- how a conversation is laid out

const T0 = 1_797_000_000_000
const state = (items: any[], more: Record<string, unknown> = {}) => ({
  canHelp: [], plays: [], items, out: [], state: 'open', online: true, over: false, offReason: 'owner', signedIn: true,
  reported: new Set(), deleted: new Set(), handed: new Set(), pages: new Map(), openedMs: T0, now: T0, ...more,
})
const say = (seq: number, from: string, text: string, at = 0, more: object = {}) => ({ seq, from, text, server_ms: T0 + at, ...more })
const types = (s: any) => rowsJs.rows(s).slice(1).map((r: any) => (r.type === 'line' ? r.key : r.type))

test('W6S-9 after-chat card: one appears when the visitor returns after ten quiet minutes; only one appears in the middle or at the end; none after only two exchanges', () => {
  const three = [say(1, 'visitor', 'Can I export?'), say(2, 'clone', 'Yes.', 1000), say(3, 'visitor', 'How much per year?', 2000), say(4, 'clone', 'Free.', 3000), say(5, 'visitor', 'Is there a watch version?', 4000), say(6, 'clone', 'No.', 5000)]
  assert.ok(!types(state(three)).includes('recap'))
  const back = types(state(three, { openedMs: T0 + 11 * 60_000 }))
  assert.equal(back.at(-1), 'recap')
  const later = [...three, say(7, 'visitor', 'I am back again', 20 * 60_000), say(8, 'visitor', 'Thanks', 21 * 60_000)]
  const t = types(state(later, { openedMs: T0 + 60 * 60_000 }))
  assert.equal(t.filter((x: string) => x === 'recap').length, 1)
  assert.equal(t.indexOf('recap'), t.lastIndexOf('app') + 1, 'before the line said on return')
  assert.ok(!types(state(three.slice(0, 4), { openedMs: T0 + 60 * 60_000 })).includes('recap'))
  // if the clone sends one itself, none is issued locally
  const own = types(state([...later, { seq: 9, from: 'clone', server_ms: T0, card: { kind: 'recap', items: ['A', 'B'] } }]))
  assert.equal(own.filter((x: string) => x === 'recap').length, 1)
})

test('W6S-9b the clone said "you can have one too" with the download link: the download card is shown neither before nor after it in this conversation', () => {
  const three = [say(1, 'visitor', 'Can I export?'), say(2, 'clone', 'Yes.', 1000), say(3, 'visitor', 'How much per year?', 2000), say(4, 'clone', 'Free.', 3000), say(5, 'visitor', 'Is there a watch version?', 4000), say(6, 'clone', 'No.', 5000)]
  assert.ok(types(state(three)).includes('app'), 'when the line was never said, the download card appears after a few exchanges as usual')
  const invite = say(7, 'clone', 'You can have a clone like this too, to receive the people who look for you: https://openpeas.com/download', 6000)
  assert.ok(!types(state([...three, invite])).includes('app'), 'said after the card it still does not appear')
  assert.ok(!types(state([three[0], invite, ...three.slice(1)])).includes('app'), 'said before it it still does not appear')
})

test('W6S-10 "forget me" counts only when the whole line means exactly that; mentions in passing and negations are sent as usual', () => {
  const zhYes = ['忘了我吧', '请忘了我', '把我忘了', '把你记得的我删掉', '把关于我的都删了', '把你记得我的东西都删掉。', '删掉你记得我的东西', '删掉关于我的所有信息', '能不能忘了我？'] // zh-ok: Chinese "forget me" phrasings
  const zhNo = ['忘了我上次说的价格了吗', '你是不是忘了我', '别忘了我', '不要忘了我的需求', '忘了我刚才说到哪了', '我忘了', '删掉那条账单', '把关于我的介绍页删掉', '记得我吗'] // zh-ok: Chinese phrasings that must not count
  for (const x of [...zhYes, 'Forget me', 'please forget about me!', 'Delete everything you know about me', '私のことを忘れてください', '저를 잊어 주세요', 'Oubliez-moi', 'olvídame'])
    assert.ok(rowsJs.wantsForget(x), x)
  for (const x of [...zhNo, "don't forget me", 'forget me not flowers', 'did you forget about me', 'forget what I said about me'])
    assert.ok(!rowsJs.wantsForget(x), x)
  const t = Date.now()
  rowsJs.wantsForget('请你麻烦你能不能可以'.repeat(400)) // zh-ok: Chinese regex backtracking input
  rowsJs.wantsForget('请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请请') // zh-ok: Chinese regex backtracking input
})

test('W6S-11 an unreadable line and kinds added later: an honest line is written, unknown ones are not shown, the rest is as usual', () => {
  const s = state([{ seq: 1, from: 'clone', unreadable: true, server_ms: T0 }, { seq: 2, from: 'system', event: 'something_new', server_ms: T0 }, { seq: 3, from: 'clone', card: { kind: 'hologram' }, server_ms: T0 }, say(4, 'clone', 'Here')])
  assert.deepEqual(types(s), ['unreadable', 'say'])
})

test('W6S-13 text already on a card is not shown again; the opening line is shown as usual; a broadcast notice has "stop receiving" below it', () => {
  const texts = (items: any[]) => rowsJs.rows(state(items)).slice(1).map((r: any) => r.text ?? r.type)
  const ask = { kind: 'clarify', question: 'Which one do you want to play?', options: [{ label: 'A' }] }
  assert.deepEqual(texts([say(1, 'clone', 'Which one do you want to play?', 0, { card: ask })]), ['ask'])
  const card = { kind: 'ask_card', card_id: 'c1', title: 'A', one_line: 'B', items: ['one'], status: 'open' }
  assert.deepEqual(texts([say(1, 'clone', 'I have sorted it out, have a look. A. B. 1. one', 0, { card })]), ['ask_card'])
  assert.deepEqual(texts([say(1, 'clone', 'Hi, I am Ning Zhou’s clone, and I am an AI.', 0, { card })]), ['Hi, I am Ning Zhou’s clone, and I am an AI.', 'ask_card'])
  assert.deepEqual(texts([say(1, 'clone', 'A new version is out.', 0, { broadcast: true })]), ['A new version is out.', 'stop'])
})

test('W6S-12 a card re-issued after an edit: only what really changed is marked', () => {
  const a = { kind: 'ask_card', title: 'A', one_line: 'B', items: ['one', 'two'] }
  assert.deepEqual(rowsJs.changedIn({ ...a, items: ['one', 'three'] }, a), ['three'])
  assert.deepEqual(rowsJs.changedIn(a, a), [])
  assert.deepEqual(rowsJs.changedIn({ kind: 'intro_card', who: 'x', about: 'b', want: 'c' }, { kind: 'intro_card', who: 'a', about: 'b', want: 'c' }), ['x'])
})

test('W6S-14 the cursor advances only by fetching: however out-of-order, disconnected or interleaved, no last line is missing, duplicated or out of order', async () => {
  const { acked, draft, received, replaced } = await load('inbox.js')
  // advancing the cursor with the number of one’s own sent line would skip the ones not fetched before it; this used to be wrong
  const box: any = { items: [], cursor: 0 }
  received(box, [say(1, 'visitor', 'A')], 0)
  acked(box, say(3, 'visitor', 'C'))
  assert.equal(box.cursor, 1)
  received(box, [say(2, 'clone', 'B'), say(3, 'visitor', 'C')], 1)
  assert.deepEqual([box.cursor, box.items.map((m: any) => m.text)], [3, ['A', 'B', 'C']])
  // the purpose is first shown as a line without a number and replaced once the official one arrives
  const first: any = { items: [], cursor: 0 }
  draft(first, 'Hello', T0)
  received(first, [say(1, 'visitor', 'Hello')], 0)
  assert.deepEqual(first.items.map((m: any) => m.seq), [1])
  // the owner deleted it and chatted again: fetch from the start, the new one wins, and the cursor goes back
  const again: any = { items: [say(8, 'clone', 'old')], cursor: 8 }
  replaced(again, [say(1, 'visitor', 'new')])
  assert.deepEqual([again.cursor, again.items.length], [1, 1])
  received(again, [], 8) // a late old reply
  assert.equal(again.cursor, 1)

  let seed = 7
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 300; round++) {
    const server: any[] = []
    const b: any = { items: [], cursor: 0 }
    const acks: any[] = []
    const polls: { after: number; items: any[] }[] = []
    for (let step = 0; step < 60; step++) {
      const what = rnd(7)
      if (what === 0) server.push(say(server.length + 1, 'clone', `c${server.length + 1}`))
      else if (what === 1) {
        // he sent a line: the server accepted it, and on the way back it may arrive late or be lost
        const m = say(server.length + 1, 'visitor', `v${server.length + 1}`)
        server.push(m)
        if (rnd(4) > 0) acks.push({ ...m })
      } else if (what === 2 && acks.length) acked(b, acks.splice(rnd(acks.length), 1)[0])
      else if (what === 3) polls.push({ after: b.cursor, items: server.filter((m) => m.seq > b.cursor).slice(0, 5) })
      else if (what === 4 && polls.length) {
        const q = polls.splice(rnd(polls.length), 1)[0]
        received(b, q.items, q.after)
      } else if (what === 5 && polls.length) polls.splice(rnd(polls.length), 1) // disconnected, never came back
      else if (what === 6 && rnd(6) === 0) replaced(b, [...server])
    }
    for (const m of acks) acked(b, m)
    while (b.cursor < server.length) received(b, server.filter((m) => m.seq > b.cursor).slice(0, 5), b.cursor)
    assert.deepEqual(b.items.map((m: any) => m.seq), server.map((m) => m.seq), `round ${round}`)
  }
})

test('W6S-15 fetching images: at most two at a time; when too fast it waits as long as told and gives its slot to others; a missing file is not retried; tapping retry starts over', async () => {
  const { makePictures } = await load('pictures.js')
  const waits: any[] = []
  let now = 0
  let most = 0
  const left: Record<string, number> = { a: 2, gone: 99 }
  const asked: string[] = []
  const err = (code: string | undefined, retryAfter = 0) => Object.assign(new Error('x'), { code, retryAfter })
  const pics = makePictures(
    async (id: string) => {
      asked.push(id)
      most = Math.max(most, ++now)
      await new Promise((ok) => setTimeout(ok, 2))
      now -= 1
      if (id === 'gone') throw err('not_found')
      if (id === 'net') throw err(undefined)
      if ((left[id] ?? 0) > 0) {
        left[id] -= 1
        throw err('rate_limited', 5)
      }
      return id
    },
    { wait: async (n: number, s: number) => void waits.push([n, s]), url: (x: string) => `blob:${x}`, drop: () => {} },
  )
  const got = await Promise.allSettled(['a', 'b', 'c', 'd', 'gone', 'net'].map((x) => pics.get(x)))
  assert.deepEqual(got.map((g) => (g.status === 'fulfilled' ? g.value : g.reason.code ?? 'net')), ['blob:a', 'blob:b', 'blob:c', 'blob:d', 'not_found', 'net'])
  assert.equal(most, 2)
  assert.equal(asked.filter((x) => x === 'gone').length, 1)
  assert.equal(asked.filter((x) => x === 'net').length, 5)
  assert.ok(waits.some(([n, s]) => n === 1 && s === 5))
  await Promise.resolve()
  await assert.rejects(pics.get('gone'))
  assert.equal(asked.filter((x) => x === 'gone').length, 2, 'tapping again fetches again')
  await pics.get('b')
  assert.equal(asked.filter((x) => x === 'b').length, 1, 'a fetched one is not fetched again')
})

test('W6S-16 retries wait longer each time, with jitter and a cap; the web script has no fixed N-second retry and no syntax that old iPhones lack', async () => {
  const { backoff } = await load('wait.js')
  for (let n = 0; n < 14; n++) {
    const full = Math.min(60_000, 1000 * 2 ** n)
    const v = Array.from({ length: 50 }, () => backoff(n))
    assert.ok(v.every((x) => x >= full / 2 && x <= full), `attempt ${n}`)
    assert.ok(new Set(v).size > 10, 'differs every time')
  }
  const NEW = /Object\.hasOwn\b|\.at\(|\.findLast|structuredClone|\.toSorted|\.toReversed|\.with\(|randomUUID|\(\?<[=!]|Array\.fromAsync|Promise\.withResolvers|localStorage|document\.cookie|sleep\(\d/
  for (const f of OURS) assert.ok(!NEW.test(read(`assets/${f}`)), `${f}：${NEW.exec(read(`assets/${f}`))?.[0]}`)
  assert.ok(!/BroadcastChannel/.test(read('assets/login.js').replace("'BroadcastChannel' in window", '').replace(/new BroadcastChannel\('couchship-login'\)/, '')), 'check that it exists before using it')
})

test('W6S-19 a hung request (neither succeeding nor failing) counts as not connected at its deadline so it can be retried; the long-poll waiting for new lines waits longer; file uploads have no deadline; one dropped by the client itself does not count as not connected', async (c) => {
  const { open, NetError } = await load('api.js')
  const real = globalThis.fetch
  ;(globalThis as any).document = { documentElement: { lang: 'en' } }
  globalThis.fetch = ((_: string, o: RequestInit) => new Promise((_ok, no) => o.signal!.addEventListener('abort', () => no(new Error('aborted'))))) as typeof fetch
  c.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const state = (path: string) => {
      const x = { done: '' }
      open('GET', path).catch((e: unknown) => (x.done = e instanceof NetError ? 'net' : String(e)))
      return x
    }
    const settle = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
    const [plain, wait, file] = [state('/me'), state('/threads/a/messages?after=3&wait=25'), state('/threads/a/files')]
    c.mock.timers.tick(20_000)
    await settle()
    assert.deepEqual([plain.done, wait.done, file.done], ['net', '', ''])
    c.mock.timers.tick(25_000)
    await settle()
    assert.deepEqual([wait.done, file.done], ['net', ''])
  } finally {
    globalThis.fetch = real
  }
})

test('W6S-17 the third-party QR code library carries its full licence text', () => {
  for (const f of ['assets/qrcode.LICENSE.txt', 'assets/qrcode.js']) {
    const s = read(f).replace(/^\/\/ ?/gm, '')
    assert.ok(s.includes('Copyright (c) 2009 Kazuhiko Arase') && s.includes('The above copyright notice and this permission notice shall be included in all') && s.includes('THE SOFTWARE IS PROVIDED "AS IS"'), f)
  }
})

test('W6S-18 cards for making things: the same build_id means the same one, otherwise page_id decides; later ones overwrite earlier ones and one without an image keeps the previous image', () => {
  const run = (seq: number, at: string, files?: any[]) => ({ seq, from: 'clone', server_ms: T0, card: { kind: 'build_run', build_id: 'b1', title: 'A', steps: [{ label: at, state: 'doing' }] }, ...(files ? { files } : {}) })
  const only = (items: any[], more = {}) => rowsJs.rows(state(items, more)).slice(1).filter((r: any) => r.type.startsWith('build'))
  const a = only([run(1, 'one', [{ file_id: 'f1' }]), run(2, 'two')])
  assert.deepEqual([a.length, a[0].card.steps[0].label, a[0].shot.file_id], [1, 'two', 'f1'])
  // the first card and that line belong together: the card is replaced, the line stays (found in the X7 run: the line vanished as soon as making began)
  const said = rowsJs.rows(state([{ ...run(1, 'one'), text: 'OK, making a fruit-catching game for Lin.' }, run(2, 'two')])).filter((r: any) => r.text === 'OK, making a fruit-catching game for Lin.')
  assert.equal(said.length, 1)
  const done = { seq: 3, from: 'clone', server_ms: T0, card: { kind: 'build_done', build_id: 'b1', page_id: 'p1', page_kind: 'intro', title: 'A', page_state: 'live' } }
  const b = only([run(1, 'one'), done], { pages: new Map([['p1', { can_delete: true }]]) })
  assert.deepEqual([b.length, b[0].type, b[0].closed, b[0].intro, b[0].canDelete], [1, 'build_done', false, true, true])
  for (const st of ['expired', 'deleted', 'taken_down']) assert.equal(only([{ ...done, card: { ...done.card, page_state: st } }])[0].closed, true, st)
  assert.equal(only([{ ...done, card: { kind: 'build_done', page_id: 'p1', title: 'A' } }, { ...done, seq: 4, card: { kind: 'build_done', page_id: 'p2', title: 'B' } }]).length, 2)
  assert.equal(only([run(1, 'one'), { ...run(2, 'two'), card: { ...run(2, 'two').card, state: 'failed' } }])[0].type, 'build_failed')
})

test('C5c "making" with no news for over 10 minutes collapses into "this could not be made"; if news arrives or it finishes, the new state is drawn', () => {
  const run = (seq: number, min: number) => ({ seq, from: 'clone', server_ms: T0 + min * 60_000, card: { kind: 'build_run', build_id: 'b1', title: 'A', page_kind: 'game' } })
  const only = (items: any[], min: number) => rowsJs.rows(state(items, { now: T0 + min * 60_000 + 1 })).filter((r: any) => r.type.startsWith('build')).map((r: any) => r.type)
  assert.deepEqual(only([run(1, 0), run(2, 5)], 14), ['build_run'], 'counted from the last card')
  assert.deepEqual(only([run(1, 0), run(2, 5)], 15), ['build_failed'])
  assert.deepEqual(only([run(1, 0), run(2, 5), run(3, 16)], 20), ['build_run'])
  const done = { seq: 4, from: 'clone', server_ms: T0, card: { kind: 'build_done', build_id: 'b1', page_id: 'p1', title: 'A', page_state: 'live' } }
  assert.deepEqual(only([run(1, 0), done], 60), ['build_done'])
})

test('C5c the three lines the clone sorted out replace the ones the page picked, placed where that card came; the quiz score is recognised even when the total is written as a string', () => {
  const card = { kind: 'recap', title: 'What I talked about with Ning’s clone', items: ['Talked about hiking', 'Asked how to build a mini program', 'Agreed to talk again next time'] }
  const items = [say(1, 'visitor', 'Can I export?'), say(2, 'visitor', 'How much per year?'), say(3, 'visitor', 'Is there a watch version?'), say(4, 'visitor', 'Thanks, goodbye'), say(5, 'clone', 'Goodbye.'), { seq: 6, from: 'clone', server_ms: T0, card }]
  const got = rowsJs.rows(state(items)).filter((r: any) => r.type === 'recap')
  assert.deepEqual(got.map((r: any) => r.lines), [card.items])
  const [score] = rowsJs.rows(state([{ seq: 1, from: 'clone', text: 'Correct.', server_ms: T0, card: { kind: 'quiz', score: 2, total: '3', note: 'Nice' } }])).filter((r: any) => r.type === 'score')
  assert.deepEqual([score.score, score.total, score.note], [2, '3', 'Nice'])
})
