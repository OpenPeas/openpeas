// Samples for the first batch of the sync protocol (docs/protocol/samples/sync/); the desktop crates/protocol tests check against the same files.
// Sent by the computer: the phone can put them in the ledger and display them; sent by the phone: same fields as the samples (the computer reads per the samples).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { newKeyPair } from '../crypto/e2e.ts'
import { SyncCore } from './core.ts'
import { applyMore, applyPatch, applySnapshot, keepWaiting } from './ledger.ts'
import { openMessage, parseEnvelope } from './wire.ts'

const sample = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../../docs/protocol/samples/sync/${name}.json`, import.meta.url), 'utf8'))

test('S1 the computer\'s full snapshot and delta: the phone puts them into the ledger as-is', () => {
  const snap = sample('ledger.snapshot')
  const l = applySnapshot(snap)
  assert.equal(l.version, 42)
  assert.deepEqual(
    l.cards.map((c) => c.kind),
    ['permission', 'permission', 'question'],
  )
  assert.equal(l.computer?.quota.d7, null)
  assert.equal(l.computer?.quota.h5?.pct, 62)
  const r = applyPatch(l, sample('ledger.patch'))
  assert.equal(r.needSync, false)
  assert.equal(r.ledger.version, 43)
  assert.deepEqual(
    r.ledger.cards.map((c) => c.id),
    ['c_9f2b', 'c_9f2c', 'c_a001'],
  )
  assert.deepEqual(
    r.removed.find((x) => x.coll === 'cards'),
    { coll: 'cards', id: 'c_9f2a', reason: 'answered_on_pc' },
  )
  assert.equal(r.ledger.tasks.find((t) => t.id === 't_41b0')?.busy, false)
  assert.equal(r.ledger.computer?.today_tokens, null)
})

test('S1b one page when the ledger is too large (ledger.more): merged into the ledger in hand; the phone asks for the rest and says what it has on connecting, fields same as the samples', () => {
  const snap = { ...sample('ledger.snapshot'), more: 2 }
  let l = applySnapshot(snap)
  const before = l.tasks.length
  assert.equal(l.more, 2)
  l = applyMore(l, sample('ledger.more'), { cards: new Set(), tasks: new Set() })
  assert.equal(l.tasks.length, before + 2)
  assert.equal(l.more, undefined, 'the sample is the last page')
  // The two the phone sends
  const phoneKeys = newKeyPair()
  const pcKeys = newKeyPair()
  const out: Record<string, unknown>[] = []
  const phone = new SyncCore({
    me: { id: 'd_phone_4b20', agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: 'd_pc_7c1e', agreePub: pcKeys.publicKey },
    topicToPc: 'pp/v1/d/d_pc_7c1e/from/d_phone_4b20/ctl',
    publish: (_t, p) => {
      out.push(openMessage({ id: 'd_pc_7c1e', agreePriv: pcKeys.privateKey }, pcKeys.publicKey, { id: 'd_phone_4b20', agreePub: phoneKeys.publicKey }, parseEnvelope(p)))
      return true
    },
    now: () => Date.parse('2026-12-04T08:20:00.500Z'),
  })
  phone.importState({ ledger: applySnapshot(snap), lastSeen: 0, pending: [] })
  phone.onConnected()
  const strip = (m: Record<string, unknown>) => Object.fromEntries(Object.entries(m).filter(([k]) => !['created_at', 'connects'].includes(k)))
  const more = out.find((m) => m.type === 'ledger.more.request')!
  assert.deepEqual(strip(more), strip(sample('ledger.more.request')))
  const sync = out.find((m) => m.type === 'ledger.sync.request')!
  assert.deepEqual(strip(sync), strip(sample('ledger.sync.request.have')))
})

test('S1c what is still waiting on you now (ledger.waiting): read as the sample, those not on the list are cleared', () => {
  const l = { ...applySnapshot(sample('ledger.snapshot')), version: 41 }
  const w = sample('ledger.waiting')
  const next = keepWaiting({ ...l, epoch: w.epoch }, w)
  assert.ok(next.cards.every((c) => w.cards.includes(c.id)))
  assert.ok(next.tasks.every((t) => w.tasks.includes(t.id) || !t.in_window))
  assert.ok(next.tasks.every((t) => w.busy.includes(t.id) || !t.busy))
  assert.equal(next.tasks.length, l.tasks.length, 'no task lost')
})

/** The plaintext the phone actually sent (the envelope it sent, opened). */
function phoneSends(act: (p: SyncCore) => void): any {
  const phoneKeys = newKeyPair()
  const pcKeys = newKeyPair()
  const out: string[] = []
  const phone = new SyncCore({
    me: { id: 'd_phone_4b20', agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: 'd_pc_7c1e', agreePub: pcKeys.publicKey },
    topicToPc: 'x',
    publish: (_t, p) => (out.push(p), true),
    now: () => Date.parse('2026-11-10T08:22:00Z'),
  })
  act(phone)
  const env = parseEnvelope(out.at(-1)!)
  return openMessage(
    { id: 'd_pc_7c1e', agreePriv: pcKeys.privateKey },
    pcKeys.publicKey,
    { id: 'd_phone_4b20', agreePub: phoneKeys.publicKey },
    env,
  )
}

const keys = (o: object) => Object.keys(o).sort()

test('S2 what the phone sends: same fields as the samples', () => {
  assert.deepEqual(keys(phoneSends((p) => p.answer('c_9f2b', 'allow'))), keys(sample('card.answer')))
  assert.deepEqual(keys(phoneSends((p) => p.say('t_41b0', 'run the tests first'))), keys(sample('task.say')))
  // When it does not yet have this task's detail it carries no seq (the sample shows the case where it already has sequence 7)
  assert.deepEqual(keys(phoneSends((p) => p.requestDetail('t_41b0'))), keys(sample('task.detail.request')).filter((k) => k !== 'seq'))
  assert.deepEqual(keys(phoneSends((p) => p.stop('t_41b0'))), keys(sample('task.stop')))
  assert.deepEqual(keys(phoneSends((p) => p.onConnected())), keys(sample('ledger.sync.request')))
})
