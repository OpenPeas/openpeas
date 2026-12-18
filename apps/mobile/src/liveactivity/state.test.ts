// Tests of the Dynamic Island display rules, covering the part of the LA cases that can be judged in Node (what is shown, which buttons, locked and plaintext off).
// What the Dynamic Island itself looks like and what the system does when it is tapped has to be checked on the simulator and a real device.
// These samples are also what the computer side has to match when it implements this.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Ledger } from '../sync/ledger.ts'
import type { ComputerView } from '../sync/multi.ts'
import { mergeLedgers } from '../sync/multi.ts'
import { buildLaState, cardQid, cmdHead, type LaState, looksSecret, optionsFit } from './state.ts'
import { androidCollapsed, laView } from './view.ts'
import { waitingCount } from '../sync/counts.ts'

const here = path.dirname(new URL(import.meta.url).pathname)
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../i18n/locales/${l}.json`), 'utf8'))
const en = load('en')
// zh-ok: the option-width cases below use Chinese option labels (CJK width)
// Same as i18n/index.ts: n is used as count, and English uses _one for 1
const trOf =
  (d: any, one = false) =>
  (key: string, opts: Record<string, unknown> = {}) => {
    const get = (k: string) => k.split('.').reduce((o, x) => o?.[x], d)
    const v = (one && opts.n === 1 && typeof get(`${key}_one`) === 'string' ? get(`${key}_one`) : get(key)) as unknown
    if (typeof v !== 'string') throw new Error(`missing copy ${key}`)
    return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]))
  }
const tr = trOf(en, true)
const tren = tr

const NOW = Date.parse('2026-11-09T10:14:00Z')
const _one = (online = true): ComputerView[] => [
  { pc: 'pcA', label: 'MacBook Pro', computer: null, online, lastSeen: 1, loaded: true },
]
const task = (id: string, name: string, busy: boolean, last = '2026-11-09T10:00:00Z') =>
  ({ id, name, project: 'p', stage: 'doing', busy, window: 'open', tier: 'ask', last_activity: last }) as any
const ledger = (cards: any[], tasks: any[]): Ledger => ({ epoch: 'e', version: 1, computer: null, cards, tasks })
const merged = (entries: { pc: string; label: string; cards: any[]; tasks: any[]; online?: boolean }[]) => {
  const m = mergeLedgers(
    entries.map((e) => ({
      pc: e.pc,
      label: e.label,
      ledger: ledger(e.cards, e.tasks),
      online: e.online ?? true,
      lastSeen: 1,
    })),
  )
  return { ledger: m.ledger, computers: m.computers }
}
const cmdCard = (id: string, since: string, command: string, title = '') => ({
  id,
  kind: 'permission',
  task_id: 't1',
  title,
  command,
  since,
  choices: ['allow', 'deny'],
})

test('LA-D2 collapsed right side: with items waiting it shows the count (yellow); with only running ones it shows the running count (green)', () => {
  const m = merged([
    {
      pc: 'pcA',
      label: 'Mac',
      cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')],
      tasks: [task('t1', 'Relay disconnect test', true), task('t2', 'b', true)],
    },
  ])
  const s = buildLaState({ ...m, plain: true })!
  assert.deepEqual(laView(s, tr).compact, { tone: 'waiting', n: 1 })
  const r = buildLaState({
    ...merged([{ pc: 'pcA', label: 'Mac', cards: [], tasks: [task('t1', 'a', true), task('t2', 'b', true)] }]),
    plain: true,
  })!
  assert.deepEqual(laView(r, tr).compact, { tone: 'running', n: 2 }, 'LA-D5 the small circle likewise: only running puts a green dot plus the count')
})

test('with neither it is dismissed (returns null)', () => {
  assert.equal(
    buildLaState({ ...merged([{ pc: 'pcA', label: 'Mac', cards: [], tasks: [task('t1', 'a', false)] }]), plain: true }),
    null,
  )
  assert.equal(buildLaState({ ledger: null, computers: [], plain: true }), null)
})

test('run command: first line is the task name (no wait time); description same as Pane; start of the command; deny, allow; bottom line', () => {
  const cmd = 'node chaos.mjs --drop 0.3 --duration 60 --reconnect-every 5 --seed 42 --out ./logs/chaos-run.json --verbose'
  const m = merged([
    {
      pc: 'pcA',
      label: 'MacBook Pro',
      cards: [
        cmdCard('c1', '2026-11-09T10:00:00Z', cmd, 'Test whether messages survive a dropped connection'),
        cmdCard('c2', '2026-11-09T09:50:00Z', 'ls'),
      ],
      // The one with a card waiting counts as waiting, not running: add another one that is really running
      tasks: [task('t1', 'Relay disconnect test', true), task('t9', 'Another one', true)],
    },
  ])
  const v = laView(buildLaState({ ...m, plain: true })!, tr).full
  assert.equal(v.title, 'Relay disconnect test', 'with a single computer the computer name is not written')
  assert.equal(v.desc, 'Run: Test whether messages survive a dropped connection')
  assert.equal([...v.cmd!].length, 100)
  assert.ok(v.cmd!.endsWith('…'))
  assert.deepEqual(
    v.buttons.map((b) => b.label),
    ['Deny', 'Allow'],
  )
  assert.equal(v.foot, '1 more · 1 running')
})

test('when Claude wrote no description, the description line says the generic "wants to run a command" text', () => {
  const m = merged([
    { pc: 'pcA', label: 'Mac', cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')], tasks: [task('t1', 'x', false)] },
  ])
  const v = laView(buildLaState({ ...m, plain: true })!, tr).full
  assert.equal(v.desc, 'Wants to run a command')
  assert.equal(v.foot, undefined, 'the missing half is not written; with neither half the whole line is not written')
})

test('a command that looks like it carries a secret: no command line, the button is only "Open"', () => {
  // All values below are fake; two are written in pieces so the pre-commit secret scan (gitleaks) does not take them for real
  for (const cmd of [
    `curl -H "Authorization: Bearer ${'abcdefgh'}${'12345678'}" https://api.example.com`,
    'export OPENAI_API_KEY=sk-abcdefghijklmnop',
    'mysql -uroot -pS3cret db',
    'git clone https://bob:hunter2@github.com/x/y.git',
    'psql --password=abc',
    'echo ghp_abcdefghijklmnopqrstuvwxyz0123',
    'DB_PASSWORD=x npm start',
    `aws configure set aws_secret_access_key ${'AKIA'}${'ABCDEFGHIJKLMNOP'}`,
  ]) {
    assert.ok(looksSecret(cmd), cmd)
    const m = merged([
      {
        pc: 'pcA',
        label: 'Mac',
        cards: [cmdCard('c1', '2026-11-09T10:00:00Z', cmd, 'Deploy to the test server')],
        tasks: [task('t1', 'Deploy test', false)],
      },
    ])
    const s = buildLaState({ ...m, plain: true })!
    assert.equal(s.top!.cmd, undefined, cmd)
    assert.equal(s.top!.act, 'open')
    const v = laView(s, tr).full
    assert.equal(v.desc, 'Run: Deploy to the test server', 'description as written')
    assert.deepEqual(
      v.buttons.map((b) => b.label),
      ['Open'],
    )
  }
  for (const cmd of [
    'ls -la',
    'pnpm test --filter mobile',
    'git log --author=alex -5',
    'node apps/mobile/scripts/dev-fake-pc.ts',
  ])
    assert.ok(!looksSecret(cmd), `should not be a false positive: ${cmd}`)
})

test('start of the command: newlines collapse into spaces, within 100 characters it stays as is', () => {
  assert.equal(cmdHead('a\n  b'), 'a b')
  assert.equal(cmdHead('x'.repeat(100)), 'x'.repeat(100))
  assert.equal([...cmdHead('中'.repeat(101))].length, 100) // zh-ok: CJK option width
})

test('single-choice question: up to 3 options, each about 4 characters or fewer, are shown as options; more or longer shows only "Open"', () => {
  const q = (opts: string[], extra: Record<string, unknown> = {}) => ({
    id: 'q1',
    kind: 'question',
    task_id: 't1',
    question: 'Which background color for the home page?',
    options: opts.map((l, i) => ({ id: `o${i}`, label: l })),
    since: '2026-11-09T10:11:00Z',
    ...extra,
  })
  const view = (c: any) =>
    laView(
      buildLaState({
        ...merged([{ pc: 'pcA', label: 'Mac', cards: [c], tasks: [task('t1', 'Home page redesign', false)] }]),
        plain: true,
      })!,
      tr,
      NOW,
    ).full
  const v = view(q(['暖白', '浅灰', '跟系统'])) // zh-ok: CJK option width
  assert.equal(v.desc, 'Which background color for the home page?', 'a question shows the question itself')
  assert.deepEqual(
    v.buttons.map((b) => [b.label, b.kind]),
    [
      ['暖白', 'option'], // zh-ok: CJK option width
      ['浅灰', 'option'], // zh-ok: CJK option width
      ['跟系统', 'option'], // zh-ok: CJK option width
    ],
  )
  assert.deepEqual(
    view(q(['a', 'b', 'c', 'd'])).buttons.map((b) => b.label),
    ['Open'],
    '4 options',
  )
  assert.deepEqual(
    view(q(['先跑全部测试再说'])).buttons.map((b) => b.label), // zh-ok: CJK option width
    ['Open'],
    'long',
  )
  assert.deepEqual(
    view(q(['暖白', '浅灰'], { multi: true })).buttons.map((b) => b.label), // zh-ok: CJK option width
    ['Open'],
    'multi-select',
  )
  assert.deepEqual(
    view(q(['暖白', '浅灰'], { free_text: true })).buttons.map((b) => b.label), // zh-ok: CJK option width
    ['Open'],
    'free text',
  )
  assert.ok(optionsFit([{ label: 'Warm' }, { label: 'Gray' }]))
})

test('others (edit file, plan, release) show only "Open", description same as Pane; "done" does not go on the Dynamic Island', () => {
  const view = (c: any) =>
    laView(
      buildLaState({
        ...merged([{ pc: 'pcA', label: 'Mac', cards: [c], tasks: [task('t1', 'x', false)] }]),
        plain: true,
      })!,
      tr,
      NOW,
    ).full
  const edit = view({
    id: 'e',
    kind: 'permission',
    tool: 'edit',
    file: 'App.tsx',
    task_id: 't1',
    since: '2026-11-09T10:00:00Z',
    choices: ['allow', 'deny'],
  })
  assert.equal(edit.desc, 'Edit App.tsx')
  assert.deepEqual(
    edit.buttons.map((b) => b.kind),
    ['open'],
  )
  const plan = view({
    id: 'p',
    kind: 'plan',
    title: 'Split the ledger',
    task_id: 't1',
    since: '2026-11-09T10:00:00Z',
    choices: [],
  })
  assert.equal(plan.desc, 'Approve plan: Split the ledger')
  assert.deepEqual(
    plan.buttons.map((b) => b.kind),
    ['open'],
  )
  // "Done" (merge card) does not count as waiting and does not go on the Dynamic Island
  const onlyMerge = buildLaState({
    ...merged([
      {
        pc: 'pcA',
        label: 'Mac',
        cards: [{ id: 'm', kind: 'merge', branch: 'feat/a', commits: 3, files: 5, task_id: 't1', since: '2026-11-09T10:00:00Z', choices: ['merge'] } as any],
        tasks: [task('t1', 'x', false)],
      },
    ]),
    plain: true,
  })
  assert.equal(onlyMerge, null, 'only "done" and nothing running: the whole block is dismissed')
  const web = view({
    id: 'w',
    kind: 'permission',
    tool: 'web_fetch',
    url: 'https://x',
    task_id: 't1',
    since: '2026-11-09T10:00:00Z',
    choices: ['allow', 'deny'],
  })
  assert.equal(web.desc, 'Read a web page')
  assert.deepEqual(
    web.buttons.map((b) => b.kind),
    ['deny', 'allow'],
    'reading a web page, using other tools: deny, allow',
  )
})

test('only running: "{M} tasks running" plus the name of the most recently active task, no buttons, bottom line not written', () => {
  const m = merged([
    {
      pc: 'pcA',
      label: 'Mac',
      cards: [],
      tasks: [task('t1', 'Old task', true, '2026-11-09T09:00:00Z'), task('t2', 'Home page redesign', true, '2026-11-09T10:05:00Z')],
    },
  ])
  const v = laView(buildLaState({ ...m, plain: true })!, tr).full
  assert.equal(v.title, '2 tasks running')
  assert.equal(v.desc, 'Home page redesign')
  assert.deepEqual(v.buttons, [])
  assert.equal(v.foot, undefined)
  assert.equal(laView(buildLaState({ ...m, plain: true })!, tren, NOW).full.title, '2 tasks running')
  const m1 = merged([{ pc: 'pcA', label: 'Mac', cards: [], tasks: [task('t2', 'Home page redesign', true)] }])
  assert.equal(laView(buildLaState({ ...m1, plain: true })!, tren, NOW).full.title, '1 task running', 'singular for 1')
})

test('LA-S1 locked: only the counts of waiting and running, no task name, computer name or description; the button is only "Open"', () => {
  const m = merged([
    {
      pc: 'pcA',
      label: 'MacBook Pro',
      cards: [
        cmdCard('c1', '2026-11-09T10:00:00Z', 'ls', 'List files'),
        cmdCard('c2', '2026-11-09T09:59:00Z', 'ls'),
        cmdCard('c3', '2026-11-09T09:58:00Z', 'ls'),
      ],
      // The one with a card waiting counts as waiting, not running: add another one that is really running
      tasks: [task('t1', 'Relay disconnect test', true), task('t9', 'Another one', true)],
    },
  ])
  const lk = laView(buildLaState({ ...m, plain: true })!, tr).locked
  assert.deepEqual(lk.lines, ['3 need you', '1 running'])
  assert.deepEqual(
    lk.buttons.map((b) => b.label),
    ['Open'],
  )
  const all = JSON.stringify(lk)
  for (const secret of ['Relay disconnect test', 'MacBook', 'List files', 'ls']) assert.ok(!all.includes(secret), secret)
  assert.deepEqual(laView(buildLaState({ ...m, plain: true })!, tren, NOW).locked.lines, ['3 need you', '1 running'])
})

test('LA-S7 plaintext turned off: the state carries no task name, description or command (the push does not either), expanded shows counts only, and only "Open"', () => {
  const m = merged([
    {
      pc: 'pcA',
      label: 'Mac',
      cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls', 'List files')],
      tasks: [task('t1', 'Relay disconnect test', true)],
    },
  ])
  const s = buildLaState({ ...m, plain: false })!
  assert.deepEqual(Object.keys(s).sort(), ['plain', 'r', 'v', 'w'])
  const v = laView(s, tr).full
  assert.equal(v.title, '1 needs you')
  assert.deepEqual(
    v.buttons.map((b) => b.label),
    ['Open'],
  )
  assert.ok(!JSON.stringify(v).includes('Relay disconnect test'))
  const r = buildLaState({
    ...merged([{ pc: 'pcA', label: 'Mac', cards: [], tasks: [task('t1', 'Relay disconnect test', true)] }]),
    plain: false,
  })!
  assert.equal(r.latest, undefined, 'the task name is not written when only running either')
})

test('LA-S3 computer offline: the bottom line adds "computer offline"; with several computers it writes "{computer name} offline"', () => {
  const m = {
    ...merged([
      {
        pc: 'pcA',
        label: 'Mac',
        cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')],
        tasks: [task('t1', 'x', false)],
        online: false,
      },
    ]),
  }
  const s = buildLaState({ ...m, plain: true })!
  assert.deepEqual(s.off, ['*'])
  assert.equal(laView(s, tr).full.foot, 'Computer offline')
  const m2 = merged([
    {
      pc: 'pcA',
      label: 'MacBook Pro',
      cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')],
      tasks: [task('t1', 'x', false), task('t5', 'z', true)],
    },
    // The running one on the offline computer does not count as running; the 1 running is on the online one
    { pc: 'pcB', label: 'Mac mini', cards: [], tasks: [task('t9', 'y', true)], online: false },
  ])
  assert.equal(laView(buildLaState({ ...m2, plain: true })!, tr).full.foot, '1 running · Mac mini offline')
})

test('LA-S1 + LA-S3 one computer offline while locked: only "computer offline" is written, not which one; with plaintext off the push does not carry the computer name either', () => {
  const m2 = merged([
    {
      pc: 'pcA',
      label: 'MacBook Pro',
      cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')],
      tasks: [task('t1', 'x', false), task('t5', 'z', true)],
    },
    // The running one on the offline computer does not count as running; the 1 running is on the online one
    { pc: 'pcB', label: 'Mac mini', cards: [], tasks: [task('t9', 'y', true)], online: false },
    { pc: 'pcC', label: 'iMac', cards: [], tasks: [], online: false },
  ])
  const lk = laView(buildLaState({ ...m2, plain: true })!, tr).locked
  assert.deepEqual(lk.lines, ['1 needs you', '1 running', 'Computer offline'], 'two computers offline are still written once as "Computer offline"')
  for (const name of ['Mac mini', 'iMac', 'MacBook']) assert.ok(!JSON.stringify(lk).includes(name), name)
  assert.deepEqual(laView(buildLaState({ ...m2, plain: true })!, tren, NOW).locked.lines, [
    '1 needs you',
    '1 running',
    'Computer offline',
  ])
  const off = buildLaState({ ...m2, plain: false })!
  assert.deepEqual(off.off, ['*'], 'plaintext off: the state carries no computer name')
  assert.equal(laView(off, tr).full.foot, '1 running · Computer offline')
  // The old format from a push (with a name but plaintext off) does not write the name either
  assert.equal(laView({ v: 1, w: 1, r: 0, plain: false, off: ['Mac mini'] }, tr).full.foot, 'Computer offline')
})

test('two computers: counts are added together, the most recently asked item shows the computer name, and the answer goes to that computer', () => {
  const m = merged([
    {
      pc: 'pcA',
      label: 'MacBook Pro',
      cards: [cmdCard('c1', '2026-11-09T10:05:00Z', 'ls')],
      // The one with a card waiting counts as waiting, not running: add another one that is really running
      tasks: [task('t1', 'A', true), task('t9', 'C', true)],
    },
    {
      pc: 'pcB',
      label: 'Mac mini',
      cards: [cmdCard('c1', '2026-11-09T10:09:00Z', 'pwd'), cmdCard('c2', '2026-11-09T10:01:00Z', 'pwd')],
      tasks: [task('t1', 'B', false)],
    },
  ])
  const s = buildLaState({ ...m, plain: true })!
  assert.equal(s.w, 3)
  assert.equal(s.r, 1)
  assert.equal(s.top!.pc_id, 'pcB')
  assert.equal(s.top!.card, 'c1')
  assert.equal(s.top!.task_id, 't1')
  assert.equal(cardQid(s.top!), 'pcB::c1')
  assert.equal(laView(s, tr).full.title, 'B · Mac mini')
})

test('LA-A3 after a tap: "sending" replaces the buttons; on failure the buttons come back, the hint is under the description and the bottom line is not written; offline, expired, answered on the computer first', () => {
  const m = merged([
    {
      pc: 'pcA',
      label: 'Mac',
      cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls'), cmdCard('c2', '2026-11-09T09:59:00Z', 'ls')],
      // The one with a card waiting counts as waiting, not running: add another one that is really running
      tasks: [task('t1', 'x', true), task('t9', 'y', true)],
    },
  ])
  const base = buildLaState({ ...m, plain: true })!
  const at = (ui: LaState['ui']) => laView({ ...base, ui }, tr).full
  const sending = at({ s: 'sending', card: 'c1', c: 'Allow' })
  assert.equal(sending.notice!.text, 'Sending “Allow”…')
  assert.deepEqual(sending.buttons, [])
  assert.equal(sending.foot, '1 more · 1 running')
  const failed = at({ s: 'failed', card: 'c1', c: 'Allow' })
  assert.equal(failed.notice!.text, 'Couldn’t reach the computer. You can tap again.')
  assert.equal(failed.notice!.tone, 'error')
  assert.deepEqual(
    failed.buttons.map((b) => b.label),
    ['Deny', 'Allow'],
  )
  assert.equal(failed.foot, undefined)
  assert.equal(at({ s: 'queued', card: 'c1', c: 'Allow' }).notice!.text, 'Answered “Allow” · will send when the computer is back')
  assert.equal(at({ s: 'expired', card: 'c1' }).notice!.text, 'Expired; the window did not run it')
  assert.equal(
    at({ s: 'handled', card: 'c1', title: 'Wants to run a command' }).notice!.text,
    'Handled on computer · Wants to run a command',
  )
  assert.equal(at({ s: 'sending', card: 'other', c: 'Allow' }).notice, undefined, 'the hint follows only that one; it is not carried when the next one steps up')
})

test('section 4a: the collapsed line of the Android ongoing notification', () => {
  const s: LaState = { v: 1, w: 3, r: 1, plain: true }
  assert.equal(androidCollapsed(s, tr), '3 need you · 1 running')
  assert.equal(androidCollapsed({ ...s, w: 0 }, tr), '1 running')
  assert.equal(androidCollapsed({ ...s, r: 0, w: 1 }, tren), '1 needs you')
})

test('copy exists in all six languages (la group)', () => {
  const zh = load('zh-CN')
  const keys = Object.keys(zh.la)
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const d = load(l)
    for (const k of keys) assert.equal(typeof d.la[k], 'string', `${l} is missing la.${k}`)
  }
})

test('LA-UT1 when the task name is blanked (looks like a secret) the title says "an untitled task", and with two computers the computer name still follows', () => {
  const s: LaState = { v: 1, w: 1, r: 0, plain: true, top: { pc_id: 'pcA', card: 'c1', task_id: 't1', task: '', since: NOW / 1000 - 60, k: 'cmd', act: 'open' } }
  assert.equal(laView(s, tr).full.title, 'A task')
  assert.equal(laView(s, tren, NOW).full.title, 'A task')
  assert.equal(laView({ ...s, top: { ...s.top!, task: '  ', pc: 'Mac mini' } }, tr).full.title, 'A task · Mac mini')
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) assert.ok(load(l).la.untitledTask, `${l} is missing la.untitledTask`)
  // The widget (drawn by push while the app is not open) must recognize it too: Swift uses the same key
  const swift = readFileSync(path.resolve(here, '../../ios/CouchShipLiveActivity/LiveActivityViews.swift'), 'utf8')
  assert.match(swift, /la\.untitledTask/)
  assert.ok(!/Text\(top\.task\)/.test(swift), 'Swift must not show top.task directly')
})

test('lock screen "running" uses the same rules as the home page: swiped-away ones, ones waiting in the window and ones with a card waiting do not count as running; ones waiting in the window count as waiting', () => {
  const hidden = { ...task('t2', 'Hidden one', true), hidden: true }
  const inDialog = { ...task('t3', 'Waiting in window', true), waiting_in_window: true }
  const m = merged([
    {
      pc: 'pcA',
      label: 'Mac',
      cards: [cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')],
      tasks: [task('t1', 'Waiting on a card', true), hidden, inDialog, task('t4', 'Really running', true)],
    },
  ])
  const s = buildLaState({ ...m, plain: true })!
  assert.equal(s.r, 1)
  assert.equal(s.w, 2)
})

test('waiting only in a window dialog (no card): no error, the task name is written and it counts as one waiting', () => {
  const inDialog = { ...task('t3', 'Waiting in window', true), waiting_in_window: true }
  const m = merged([{ pc: 'pcA', label: 'Mac', cards: [], tasks: [inDialog, task('t4', 'Really running', true)] }])
  const s = buildLaState({ ...m, plain: true })!
  assert.equal(s.w, 1)
  assert.equal(s.r, 1)
  assert.equal(s.latest, 'Waiting in window')
  assert.equal(s.top, undefined)
})

test('lock screen counts equal the home page and tab bar: ones set to "later" that are still stuck in the window and ones set to "not now" in the window count neither as waiting nor as running; ones in archived projects do not count as running', () => {
  // It used to say "2 waiting · 1 running" on the lock screen while the home page had none. The computer core live_activity.rs has a same-named sample
  const laterCard = { ...cmdCard('c1', '2026-11-09T10:00:00Z', 'ls'), later: true }
  const putOff = { ...task('t1', 'Set to later', true), waiting_in_window: true }
  const iw = { waits_for: 'permission', place: 'terminal', since: '2026-11-09T10:00:00Z', why: 'not_here', can_open: true, can_stop: true }
  const notNow = (later: boolean) => ({ ...task('t2', 'Set to not now', false), in_window: { ...iw, ...(later ? { later: true } : {}) } })
  const old = { ...task('t3', 'In an archived project', true), project: 'old' }
  const build = (later: boolean) =>
    mergeLedgers([
      {
        pc: 'pcA',
        label: 'Mac',
        ledger: { ...ledger([laterCard], [putOff, notNow(later), old]), computer: { archived_projects: ['old'] } as any },
        online: true,
        lastSeen: 1,
      },
    ])
  const m = build(true)
  assert.equal(waitingCount(m.ledger!.tasks, m.ledger!.cards), 0)
  assert.equal(buildLaState({ ledger: m.ledger, computers: m.computers, plain: true }), null, 'nothing waiting and nothing running: the whole block is dismissed')
  // The same window where "not now" was not tapped: counts as one waiting, still not as running
  const m2 = build(false)
  const s = buildLaState({ ledger: m2.ledger, computers: m2.computers, plain: true })!
  assert.equal(s.w, waitingCount(m2.ledger!.tasks, m2.ledger!.cards))
  assert.equal(s.w, 1)
  assert.equal(s.r, 0)
})

test('when a computer is offline its tasks do not count as running, waiting ones still count and "computer offline" is written; with nothing waiting the whole block is dismissed; ones still connecting count as usual', () => {
  const two = (online: boolean, connecting = false) =>
    mergeLedgers([
      { pc: 'pcA', label: 'Mac', ledger: ledger([cmdCard('c1', '2026-11-09T10:00:00Z', 'ls')], [task('t1', 'Waiting on a card', true), task('t4', 'Running one', true)]), online, connecting, lastSeen: 1 },
      { pc: 'pcB', label: 'Home', ledger: ledger([], [task('t9', 'Running at home', true)]), online: true, lastSeen: 1 },
    ])
  const off = two(false)
  const s = buildLaState({ ledger: off.ledger, computers: off.computers, plain: true })!
  assert.equal(s.w, 1, 'the waiting ones on the offline computer still count')
  assert.equal(s.r, 1, 'only the running ones on the online computer count')
  assert.deepEqual(s.off, ['Mac'])
  const connecting = two(false, true)
  assert.equal(buildLaState({ ledger: connecting.ledger, computers: connecting.computers, plain: true })!.r, 2, 'ones still connecting are not offline')
  // only one computer and only running ones: once offline the whole block is dismissed
  const one = mergeLedgers([{ pc: 'pcA', label: 'Mac', ledger: ledger([], [task('t4', 'Running one', true)]), online: false, lastSeen: 1 }])
  assert.equal(buildLaState({ ledger: one.ledger, computers: one.computers, plain: true }), null)
})
