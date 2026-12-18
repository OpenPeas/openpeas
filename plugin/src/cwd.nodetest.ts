// The desktop app first opens a session in a spare folder and then switches to the chosen folder, so the
// directory session.start gives cannot be trusted. The plugin looks at the directory on classic.CwdChanged
// and at the start of every turn ($.session.root()) and reports it once when it changed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CwdWatch } from './cwd.ts'

test('CW1 directory changed: cwd reported once; unchanged: not reported; switched back: reported again', () => {
  const w = new CwdWatch('/tmp/claude-spare/spare-9WNphy')
  assert.equal(w.seen('/tmp/claude-spare/spare-9WNphy'), null, 'same as at hello: not reported')
  assert.deepEqual(w.seen('/private/tmp/pp-c22-work'), { kind: 'cwd', cwd: '/private/tmp/pp-c22-work' })
  assert.equal(w.seen('/private/tmp/pp-c22-work'), null, 'the same directory is reported once')
  assert.equal(w.seen('/private/tmp/pp-c22-work/'), null, 'a trailing slash is not a change')
  assert.deepEqual(w.seen('/private/tmp/other'), { kind: 'cwd', cwd: '/private/tmp/other' })
})

test('CW2 not a directory (empty, not an absolute path, not a string): not reported', () => {
  const w = new CwdWatch('/a')
  assert.equal(w.seen(''), null)
  assert.equal(w.seen('relative/path'), null)
  assert.equal(w.seen(undefined), null)
  assert.equal(w.seen(42), null)
})
