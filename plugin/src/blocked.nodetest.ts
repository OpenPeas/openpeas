// The last step auto mode refused: after the turn the window pops up its own dialog and no hook can hear it (Claude Code 2.1.345).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerWords, Blocked, CLOSE_WORDS, stepNamed } from './blocked.ts'

const STEP = { id: 't2', tool: 'Bash', input: { command: 'send.sh hi', description: 'Send the result to the customer' }, mode: 'auto' }

/** One window: the words put in, what became of them, and the timers that fire when due. */
function made(drop?: string) {
  const said: string[] = []
  const late: (() => void)[] = []
  const b = new Blocked({
    sleep: () => new Promise<void>((ok) => late.push(ok)),
    submit: async (t) => {
      said.push(t)
      return drop === undefined ? {} : { drop }
    },
  })
  return { b, said, late }
}

function blocked(drop?: string) {
  const m = made(drop)
  m.b.turnStarted()
  m.b.called('t1')
  m.b.called('t2')
  m.b.refused(STEP)
  const left = m.b.turnEnded(false, 'c1')
  return { ...m, left }
}

test('BL1 the last step of the turn is refused: at turn end that step is given as it was; once the next turn starts it no longer counts', () => {
  const { b, left } = blocked()
  assert.deepEqual(left, { tool: 'Bash', input: STEP.input, permission_mode: 'auto', agent: null })
  assert.equal(b.open('c1'), true)
  b.turnStarted()
  assert.equal(b.open('c1'), false)
})

test('BL2 something else was done after the refusal, nothing was refused, or the turn was stopped: the window shows no dialog and nothing is given', () => {
  const a = made().b
  a.called('t2')
  a.refused(STEP)
  a.called('t3')
  assert.equal(a.turnEnded(false, 'c1'), undefined)
  a.turnStarted()
  a.called('t4')
  assert.equal(a.turnEnded(false, 'c1'), undefined)
  a.called('t2')
  a.refused(STEP)
  assert.equal(a.turnEnded(true, 'c1'), undefined)
})

test('BL3 allowed on the phone: put in as the person\'s own words naming the step; it counts as answered only once a new turn starts', async () => {
  const { b, said } = blocked()
  let done = false
  const r = b.answer('c1', { behavior: 'allow' }).then((x) => {
    done = true
    return x
  })
  await new Promise((ok) => setImmediate(ok))
  assert.equal(done, false, 'the words were handed over but nothing started yet, so it cannot be called answered')
  assert.match(said[0] ?? '', /I allow.*Send the result to the customer/)
  b.turnStarted()
  assert.deepEqual(await r, { outcome: 'answered' })
  assert.equal(await b.answer('c1', { behavior: 'allow' }), undefined, 'answered only once')
  assert.equal(said.length, 1)
})

test('BL4 did not go in (the window refuses it, or nothing happens when time is up): say honestly it failed, the card stays and can be answered again', async () => {
  const no = blocked('stopped')
  assert.deepEqual(await no.b.answer('c1', { behavior: 'allow' }), { outcome: 'failed', message: 'stopped' })
  assert.equal(no.b.open('c1'), true)
  const slow = blocked()
  const r = slow.b.answer('c1', { behavior: 'allow' })
  await new Promise((ok) => setImmediate(ok))
  for (const f of slow.late) f()
  assert.equal((await r)?.outcome, 'failed')
})

test('BL5 deny: say which step not to do, with the reason written', () => {
  const t = answerWords(STEP, {
    behavior: 'deny',
    message: 'The user did not allow this from their phone (CouchShip) and said instead: hold off sending',
  })
  assert.match(t, /do not allow.*Send the result to the customer/)
  assert.match(t, /hold off sending/)
  assert.doesNotMatch(t, /The user/, 'the English sentence from the core stays out of the conversation')
  assert.doesNotMatch(answerWords(STEP, { behavior: 'deny', message: 'Not allowed.' }), /Not allowed/)
})

test('BL6 another card is not answered here; a command without a description uses the command itself, and a too-long one is shortened', async () => {
  assert.equal(await blocked().b.answer('c9', { behavior: 'allow' }), undefined)
  assert.equal(stepNamed('Bash', { command: 'ls\n -la' }), 'ls -la')
  assert.equal(stepNamed('Bash', { command: 'x'.repeat(999) }).length, 301)
  assert.equal(stepNamed('mcp__a__b', {}), 'mcp__a__b')
})

test('BL7 not answered, talked about something else, and this turn did nothing more: the window pops up for the same step again, and a new card is given', () => {
  const { b } = blocked()
  assert.equal(b.turnStarted(), false)
  assert.equal(typeof b.turnEnded(false, 'c2'), 'object')
  assert.equal(b.open('c2'), true)
  assert.equal(b.open('c1'), false)
})

test('BL8 denied before, and the window pops up for the same step again: no card, it is closed from here (one word put in, that turn stopped at once); a later refusal of something else is asked about as usual', async () => {
  const { b, said } = blocked()
  const r = b.answer('c1', { behavior: 'deny' })
  assert.equal(b.turnStarted(), false, 'the turn that carries the answer goes on as usual')
  assert.deepEqual(await r, { outcome: 'answered' })
  assert.equal(b.turnEnded(false, 'c2'), undefined, 'closed only when the dialog really came up (when the window state can be heard)')
  assert.equal(b.dialogUp('c2'), 'close')
  assert.equal(b.dialogUp('c2'), undefined, 'already closing, not closed twice')
  await b.close()
  assert.equal(said.at(-1), CLOSE_WORDS)
  assert.equal(b.turnStarted(CLOSE_WORDS), true, 'this turn only serves to close the dialog')
  assert.equal(b.turnEnded(true, 'c3'), undefined)
  assert.equal(b.turnStarted(), false)
  b.called('t9')
  b.refused({ ...STEP, id: 't9' })
  assert.equal(typeof b.turnEnded(false, 'c4'), 'object')
})

test('BL9 the closing words did not go in: the next turn is someone else\'s and must not be stopped', async () => {
  const { b } = blocked('stopped')
  await b.close()
  assert.equal(b.turnStarted(), false)
})

test('BL10 "Explain" is not deny: it asks Claude to say it in plain words and ask again, and the next time a card comes up all the same', async () => {
  const { b, said } = blocked()
  const r = b.answer('c1', { behavior: 'deny', message: 'The user tapped "Explain" in CouchShip: …' })
  b.turnStarted()
  await r
  assert.match(said[0] ?? '', /did not understand.*not allowed it yet/)
  assert.equal(typeof b.turnEnded(false, 'c2'), 'object')
})

/** Allowed on the phone, Claude did it with a different call and checked a few more steps; after the turn the window still pops up for that step. */
async function allowedAndDone() {
  const m = blocked()
  const r = m.b.answer('c1', { behavior: 'allow' })
  m.b.turnStarted(m.said[0])
  assert.deepEqual(await r, { outcome: 'answered' })
  m.b.called('t5')
  m.b.called('t6')
  assert.equal(m.b.turnEnded(false, 'c2'), undefined)
  return m
}

test('BL11 allowed and already done, and the window pops up for that step again: the person is not asked, it is closed from here; if the window shows no dialog, nothing is said', async () => {
  const { b, said } = await allowedAndDone()
  assert.equal(said.length, 1, 'no dialog, no words')
  assert.equal(b.dialogUp('c2'), 'close')
  await b.close()
  assert.equal(b.turnStarted(said[1]), true)
  // Each later turn that ends with the dialog up again is closed the same way.
  assert.equal(b.turnStarted('next thing'), false)
  assert.equal(b.turnEnded(false, 'c3'), undefined)
  assert.equal(b.dialogUp('c3'), 'close')
})

test('BL12 not answered, said something else, and Claude did a few more steps: the window pops up again, and the phone still gets a card with content', () => {
  const { b } = blocked()
  b.turnStarted('do something else first')
  b.called('t5')
  assert.equal(b.turnEnded(false, 'c2'), undefined)
  assert.deepEqual(b.dialogUp('c2'), { tool: 'Bash', input: STEP.input, permission_mode: 'auto', agent: null })
  assert.equal(b.open('c2'), true)
  assert.equal(b.dialogUp('c3'), undefined, 'one dialog gets only one card')
})

test('BL13 another step was refused after allowing: the new step is asked about, not closed as already answered', async () => {
  const { b } = await allowedAndDone()
  b.turnStarted('carry on')
  b.called('t9')
  b.refused({ ...STEP, id: 't9', input: { command: 'rm x' } })
  b.called('t10')
  assert.equal(b.turnEnded(false, 'c4'), undefined)
  const left = b.dialogUp('c4')
  assert.deepEqual(typeof left === 'object' && left.input, { command: 'rm x' })
})

test('BL14 closed and it is still there: not closed back and forth, a card is raised for the person', async () => {
  const { b } = await allowedAndDone()
  assert.equal(b.dialogUp('c2'), 'close')
  await b.close()
  b.turnStarted(CLOSE_WORDS)
  assert.equal(typeof b.dialogUp('c3'), 'object')
})

test('BL15 the person spoke while the dialog was being closed: the person\'s turn started first and is not stopped', async () => {
  const { b } = await allowedAndDone()
  b.dialogUp('c2')
  await b.close()
  assert.equal(b.turnStarted('look at something else for me'), false)
  assert.equal(b.turnStarted(`look at something else for me\n${CLOSE_WORDS}`), false, "a merged one is the person's too")
  assert.equal(b.turnStarted(CLOSE_WORDS), true)
})

test('BL16 nothing was refused: the window waits on some other permission, not handled here; an old version that cannot hear the window state closes as before', async () => {
  assert.equal(made().b.dialogUp('c1'), undefined)
  const { b } = blocked()
  const r = b.answer('c1', { behavior: 'deny' })
  b.turnStarted()
  await r
  assert.equal(b.turnEnded(false, 'c2', false), 'close')
})
