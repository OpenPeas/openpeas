// The three "switch mode" updates the core sends are handed over as they are;
// other modes (bypassPermissions, auto) and anything not written to the session only are dropped (link.ts readUpdate).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readDecision } from './link.ts'

const allowWith = (u: unknown) => readDecision({ behavior: 'allow', updatedPermissions: [u] })

test('LR2-1 setMode acceptEdits, default, plan (session only) are handed over as they are', () => {
  for (const mode of ['acceptEdits', 'default', 'plan']) {
    const d = allowWith({ type: 'setMode', mode, destination: 'session' })
    assert.deepEqual(d, {
      behavior: 'allow',
      updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }],
    })
  }
})

test('LR2-2 setMode with bypassPermissions or auto, or written outside the session: dropped, only this one allowance remains', () => {
  for (const u of [
    { type: 'setMode', mode: 'bypassPermissions', destination: 'session' },
    { type: 'setMode', mode: 'auto', destination: 'session' },
    { type: 'setMode', mode: 'plan', destination: 'userSettings' },
    { type: 'setMode', mode: 'default', destination: 'localSettings' },
  ]) {
    const d = allowWith(u)
    assert.equal(d?.behavior, 'allow', JSON.stringify(u))
    const ups = d && 'updatedPermissions' in d ? (d.updatedPermissions ?? []) : []
    assert.deepEqual(ups, [], JSON.stringify(u))
  }
})
