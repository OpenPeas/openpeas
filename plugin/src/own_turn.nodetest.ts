import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isOwnTurn } from './own_turn.ts'

test('typed, bridged and handed-in words are the person\'s own turn', () => {
  for (const o of [{ kind: 'composer' }, { kind: 'bridge' }, { kind: 'sdk' }, { kind: 'plugin', name: 'couchship', asUser: true }, undefined])
    assert.equal(isOwnTurn(o), true)
})

test('another session, a notice, a schedule or a framed plugin message are not', () => {
  for (const o of [{ kind: 'peer' }, { kind: 'task-notification' }, { kind: 'scheduled-trigger' }, { kind: 'plugin', name: 'x' }, { kind: 'unclassified' }])
    assert.equal(isOwnTurn(o), false)
})
