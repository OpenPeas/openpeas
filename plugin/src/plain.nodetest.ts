import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PLAIN_SECTION_ID, PLAIN_TEXT, withPlain } from './plain.ts'

test('adds the plain-description section last, on the session side, once', () => {
  const base = [{ id: 'intro', text: 'x', scope: 'shared' }]
  const once = withPlain(base)
  assert.equal(once.length, 2)
  assert.deepEqual(once[1], { id: PLAIN_SECTION_ID, text: PLAIN_TEXT, scope: 'session' })
  assert.equal(withPlain(once).length, 2)
})

test('the text asks for plain words without command names', () => {
  assert.match(PLAIN_TEXT, /does not write code/)
  assert.match(PLAIN_TEXT, /Do not put command names/)
})
