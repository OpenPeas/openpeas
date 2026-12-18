// "Suggest a new task" (the card in the desktop app where a window proposes opening another task; not visible on the phone at all).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DISMISS_TOOL,
  dismissedEvent,
  offerOf,
  proposalEvent,
  proposalIdOf,
  START_TOOL,
  waitingOfferEvent,
} from './proposal.ts'

// The tool's result as the app gave it, 2026-12-08.
const RESULT =
  'Proposed "For testing: read the first line of the README (can be closed)" (task_id: task_a8aae322). The user sees a card and nothing runs until they start it — with a click, or by telling you (then call start_session with proposal_id task_a8aae322 and nothing else).'

const OWN = {
  initiation: 'own_initiative',
  title: 'Read the first line of the README',
  prompt: 'Read the first line of `README.md`.',
  background: 'This is a test, read only.',
  context: 'fresh',
  use_worktree: false,
}

test('P1 proposed by the main conversation itself: reports the id, title, task description (with background), and whether a separate folder is wanted', () => {
  assert.equal(proposalIdOf(RESULT), 'task_a8aae322')
  assert.deepEqual(proposalEvent(START_TOOL, OWN, undefined, RESULT, false), {
    kind: 'proposal',
    id: 'task_a8aae322',
    title: 'Read the first line of the README',
    prompt: 'Read the first line of `README.md`.\n\nThis is a test, read only.',
    worktree: false,
  })
})

test('P2 not reported: those in sub-tasks, opened directly, opened by id, failed, or without an id', () => {
  assert.equal(proposalEvent(START_TOOL, OWN, 'agent-1', RESULT, false), undefined)
  assert.equal(proposalEvent(START_TOOL, { ...OWN, initiation: 'user_asked' }, undefined, RESULT, false), undefined)
  assert.equal(proposalEvent(START_TOOL, { proposal_id: 'task_a8aae322' }, undefined, RESULT, false), undefined)
  assert.equal(proposalEvent(START_TOOL, OWN, undefined, RESULT, true), undefined)
  assert.equal(proposalEvent(START_TOOL, OWN, undefined, 'Refused.', false), undefined)
  assert.equal(proposalEvent('Bash', OWN, undefined, RESULT, false), undefined)
})

test('P3 the pick-one kind (offer): when waiting starts it is reported by call id as "waiting for you to choose on the computer"; ones it proposed itself do not count', () => {
  const offer = { initiation: 'offer', title: 'Split out the login page' }
  assert.deepEqual(waitingOfferEvent(START_TOOL, offer, undefined, 'toolu_01'), {
    kind: 'proposal',
    id: 'toolu_01',
    title: 'Split out the login page',
    prompt: '',
    wait: true,
  })
  assert.equal(waitingOfferEvent(START_TOOL, OWN, undefined, 'toolu_01'), undefined)
  assert.equal(waitingOfferEvent(START_TOOL, offer, 'agent-1', 'toolu_01'), undefined)
  assert.equal(waitingOfferEvent(START_TOOL, offer, undefined, undefined), undefined)
})

test('P4 the window withdrew the card: reported as dismissed; failed ones and sub-task ones are not reported', () => {
  assert.deepEqual(dismissedEvent(DISMISS_TOOL, { task_id: 'task_a8aae322' }, undefined, false), {
    kind: 'proposal_gone',
    id: 'task_a8aae322',
  })
  assert.equal(dismissedEvent(DISMISS_TOOL, { task_id: 'task_a8aae322' }, undefined, true), undefined)
  assert.equal(dismissedEvent(DISMISS_TOOL, { task_id: 'task_a8aae322' }, 'agent-1', false), undefined)
  assert.equal(dismissedEvent(DISMISS_TOOL, {}, undefined, false), undefined)
})

test('P5 only a background and no description; title and description both empty', () => {
  assert.equal(offerOf(START_TOOL, { initiation: 'own_initiative', background: 'only background' }, undefined)?.prompt, 'only background')
  assert.equal(offerOf(START_TOOL, { initiation: 'own_initiative' }, undefined), undefined)
})
