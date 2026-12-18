// Gaps found by checking the clone requirements one by one (G2), server and web side: speaking the other side's language (CC-029), a "thinking about how to reply" line while each reply waits for approval (CC-012),
// the card made by the owner's rules (CC-049), a contact deleting their own intro page in the app (CC-032), renaming without wiping the one-liner (CC-113), reports carrying the latest messages (CC-439).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { POLICY_CACHE_MS } from '../src/clone/policy.ts'
import { Clock, dbQuery, deviceRequest, makeApp, resetDb, sleep, testWeb } from './helpers.ts'
import { inbox, makeOwner, makeVisitor, ok, openChat, type Owner, type Visitor } from './web-helpers.ts'

const rowsJs = (await import('../src/web/pages/assets/rows.js' as string)) as any
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock, { web: testWeb() })
})
after(async () => {
  await app?.close()
})
const flag = (on: boolean) =>
  dbQuery(
    "INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_auto_reply', $1, 1) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value",
    [String(on)],
  ).then(() => sleep(POLICY_CACHE_MS + 50))
const say = (o: Owner, t: string, b: Record<string, unknown>) => ok(app, o.pc, 'POST', `/v1/web/threads/${t}/replies`, { by: 'clone', ...b })

test('CC-029 the visitor\'s words carry the language of their page into the owner\'s computer; a page without one uses the browser\'s; it is not returned to the web page', async () => {
  const o = await makeOwner(app, 'g1', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'g1')
  const at = `/w/api/threads/${o.name}`
  await v.req('POST', `${at}/request`, { note: 'Hi, are you taking on work?' }, { 'x-lang': 'en' })
  // the page was opened with ?lang=ja while the browser is French: the page wins
  await v.req('POST', `${at}/messages`, { text: 'いくらですか' }, { 'x-lang': 'ja', 'accept-language': 'fr-FR' })
  await v.req('POST', `${at}/messages`, { text: 'Bonjour' }, { 'accept-language': 'fr-FR,fr;q=0.9' })
  // odd values are ignored: treated as not sent
  await v.req('POST', `${at}/messages`, { text: 'x' }, { 'x-lang': '<script>', 'accept-language': 'es' })
  await v.upload(o.name, 'a.txt', Buffer.from('hello'), { 'x-lang': 'ko' })
  assert.deepEqual((await inbox(app, o)).map((x) => x.plain.web.lang), ['en', 'ja', 'fr', 'es', 'ko'])
  const seen = await v.read(o)
  assert.ok(seen.items.length === 5 && seen.items.every((m: any) => !('lang' in m)), 'the language goes only to the owner\'s computer')
})

test('CC-029 for a request that waits for owner approval, the language is still there when it is delivered after approval', async () => {
  const o = await makeOwner(app, 'g1b', { online: true })
  const v = await makeVisitor(app, 'g1b')
  await v.req('POST', `/w/api/threads/${o.name}/request`, { note: 'Hola' }, { 'x-lang': 'es' })
  const r = (await ok(app, o.phone, 'GET', '/v1/contacts/requests')).items[0]
  await ok(app, o.phone, 'POST', `/v1/contacts/requests/${r.request_id}/accept`)
  assert.equal((await inbox(app, o)).find((x) => x.plain.text === 'Hola')?.plain.web.lang, 'es')
})

test('CC-029 the opening "what I can help with" follows the visitor\'s language; an old computer that sent only one language has it used as written; changing other settings leaves it alone', async () => {
  const o = await makeOwner(app, 'g2', { online: true, can_help: ['Answer questions about Ning'] })
  const v = await makeVisitor(app, 'g2')
  const help = async (lang: string) => (await v.req('GET', `/w/api/card/${o.name}`, undefined, { 'x-lang': lang })).body.can_help
  assert.deepEqual(await help('en'), ['Answer questions about Ning'])
  const by = { 'zh-CN': ['回答关于宁的问题'], en: ['Answer questions about Ning'], ja: ['宁さんについての質問に答える'], ko: ['a'], fr: ['b'], es: ['c'] } // zh-ok: per-language lists include Chinese on purpose
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { can_help_by_lang: by })
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { accept_files: false })
  assert.deepEqual(await help('en-US'), by.en)
  assert.deepEqual(await help('ja'), by.ja)
  assert.deepEqual(await help('zh-Hans'), by['zh-CN'])
  assert.deepEqual(await help('de'), by.en) // languages not provided fall back to English, same as the web page
})

test('CC-012 while each reply waits for the owner\'s approval: shows "thinking about how to reply"; after "don\'t send" and 10 minutes it becomes "saw it, will reply"; a new message starts over; with auto-reply on there is no such line', async () => {
  const o = await makeOwner(app, 'g3', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'g3')
  const t = await openChat(app, o, v)
  const now = async () => (await v.read(o)).thinking
  assert.equal(await now(), undefined, 'the clone replies directly')
  await flag(false)
  try {
    assert.equal(await now(), 'now')
    const r = await say(o, t, { text: 'Sure, what do you want to build?' })
    assert.equal(r.state, 'pending_owner')
    const seen = await v.read(o)
    assert.equal(seen.thinking, 'now', 'written and waiting for approval, to him it still looks like thinking')
    assert.ok(!JSON.stringify(seen).includes('pending'), 'does not say it is waiting for the owner')
    // the owner tapped "don't send"
    await ok(app, o.phone, 'DELETE', `/v1/web/replies/${r.reply_id}`, undefined, 204)
    assert.equal(await now(), 'owner')
    // a new message: think again
    await v.say(o, 'How much would it cost?')
    assert.equal(await now(), 'now')
    // the one written for the earlier message was discarded, which does not affect the new one
    const r2 = await say(o, t, { text: 'Depends on what you build' })
    await v.say(o, 'Just a small app')
    await ok(app, o.phone, 'DELETE', `/v1/web/replies/${r2.reply_id}`, undefined, 204)
    assert.equal(await now(), 'now')
    clock.advance(10 * 60_000)
    await ok(app, o.pc, 'POST', '/v1/people/presence', {}, 204)
    assert.equal(await now(), 'owner', 'not approved for 10 minutes')
    // approved and sent: this line is gone
    await v.say(o, 'Are you there?')
    const r3 = await say(o, t, { text: 'Yes' })
    await ok(app, o.phone, 'POST', `/v1/web/replies/${r3.reply_id}/approve`, {})
    assert.equal(await now(), undefined)
  } finally {
    await dbQuery('DELETE FROM server_flags')
    await sleep(POLICY_CACHE_MS + 50)
  }
})

test('CC-012 the line on the web page: shown only when the last message is his; offline and full chats use those two lines', () => {
  const s = (x: Record<string, unknown>) => ({
    items: [{ seq: 1, from: 'visitor', text: 'Are you there?', server_ms: 1 }], out: [], plays: [], canHelp: [], signedIn: true, state: 'open', online: true,
    over: false, offReason: 'owner', reported: new Set(), deleted: new Set(), handed: new Set(), pages: new Map(), openedMs: 1, now: 2, ...x,
  })
  const last = (x: Record<string, unknown>) => rowsJs.rows(s(x)).at(-1).key
  assert.equal(last({ thinking: 'now' }), 'think.now')
  assert.equal(last({ thinking: 'owner' }), 'think.owner')
  assert.equal(last({ thinking: 'now', online: false }), 'off.owner')
  assert.equal(last({ thinking: 'now', over: true }), 'quota.over')
  assert.notEqual(last({ thinking: null }), 'think.now')
  const answered = [{ seq: 1, from: 'visitor', text: 'Are you there?', server_ms: 1 }, { seq: 2, from: 'clone', text: 'Yes', server_ms: 2 }]
  assert.notEqual(last({ thinking: 'now', items: answered }), 'think.now')
})

test('CC-049 a card made by the rules: a title, rows, and "subject to the person\'s own confirmation" are all required; no total or price rows allowed; the web page still draws it', async () => {
  const o = await makeOwner(app, 'g4', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'g4')
  const t = await openChat(app, o, v)
  const card = { kind: 'sheet', title: 'Sign-up', rows: [{ label: 'Name', text: 'Lin Xiao' }, { label: 'People', text: '3 people' }], note: 'Subject to Ning\'s own confirmation' }
  await say(o, t, { text: 'Written as you said, take a look.', actions: card })
  const seen = (await v.read(o)).items.at(-1)
  assert.deepEqual(seen.card, card)
  const rows = rowsJs.rows({
    items: [seen], out: [], plays: [], canHelp: [], signedIn: true, state: 'open', online: true, over: false, reported: new Set(), deleted: new Set(), handed: new Set(), pages: new Map(), openedMs: 1, now: 2,
  })
  assert.ok(rows.some((r: any) => r.type === 'sheet' && r.card.rows.length === 2))
  const bad = async (actions: unknown) => (await deviceRequest(app, o.pc, 'POST', `/v1/web/threads/${t}/replies`, { by: 'clone', actions })).status
  assert.equal(await bad({ ...card, total: '5000 yuan' }), 400)
  assert.equal(await bad({ ...card, rows: [] }), 400)
  assert.equal(await bad({ ...card, note: undefined }), 400)
  assert.equal(await bad({ ...card, rows: [{ label: 'Name', text: 'Lin Xiao', amount: '1 yuan' }] }), 400)
  // a card with no words: an old phone version can still see what was written
  await say(o, t, { actions: card })
  const copy = (await inbox(app, o, 'phone')).at(-1)!.plain
  assert.match(copy.text, /Sign-up[\s\S]*Lin Xiao[\s\S]*Subject to Ning's own confirmation/)
})

test('CC-113 renaming or changing the avatar sends the public part: a missing one-liner is kept, and the web page shows the new one right away', async () => {
  const o = await makeOwner(app, 'g5', { online: true })
  const v = await makeVisitor(app, 'g5')
  const before = (await v.req('GET', `/w/api/card/${o.name}`)).body
  await ok(app, o.phone, 'PUT', '/v1/profile/public', { display_name: 'Ningning' })
  const card = (await v.req('GET', `/w/api/card/${o.name}`)).body
  assert.equal(card.display_name, 'Ningning')
  assert.equal(card.one_liner, before.one_liner)
  assert.equal(card.avatar_url, undefined, 'no avatar sent means none')
})

test('CC-439 a report of one message carries the latest 10: only what people and the clone said counts, grey system text does not; fewer than 10 sends what there is', () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ seq: i + 1, from: i === 12 ? 'system' : i % 2 ? 'clone' : 'visitor', text: 'x' }))
  assert.deepEqual(rowsJs.lastSeqs(items, 10), [4, 5, 6, 7, 8, 9, 10, 11, 12, 14])
  assert.deepEqual(rowsJs.lastSeqs(items.slice(0, 2), 10), [1, 2])
})

test('CC-439 the web report sheet: the checkbox is off by default and only attaches when ticked', async () => {
  const { readFileSync } = await import('node:fs')
  const sheet = readFileSync(new URL('../src/web/pages/assets/sheet.js', import.meta.url), 'utf8')
  assert.match(sheet, /let attach = false/)
  assert.match(sheet, /\.\.\.\(attach \? \{ recent: true \} : \{\}\)/)
  const v = await makeVisitor(app, 'g6')
  const o = await makeOwner(app, 'g6', { approval_required: false, online: true })
  const t = await openChat(app, o, v, 'First message')
  const r = await say(o, t, { text: 'This is what the clone said' })
  await v.ok('POST', '/w/api/reports', { reason: 'scam', context: { owner: o.name, seq: r.seq }, attach_seqs: [1, 2] }, 202)
  const mail = readFileSync(process.env.EMAIL_OUTBOX as string, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((m) => m.kind === 'report').at(-1)
  assert.match(mail.text, /First message[\s\S]*This is what the clone said/)
})
