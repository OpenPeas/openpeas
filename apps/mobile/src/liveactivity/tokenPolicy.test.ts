// When to register and delete the Dynamic Island token (version 3 API; Android does not register here).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { laTokenApi } from './tokenPolicy.ts'

test('LA-TOK1 only iOS with server api_version >= 3 calls the three endpoints', () => {
  assert.equal(laTokenApi({ os: 'ios', apiVersion: 3 }), true)
  assert.equal(laTokenApi({ os: 'ios', apiVersion: 4 }), true)
  assert.equal(laTokenApi({ os: 'ios', apiVersion: 2 }), false, 'an old server does not have these endpoints')
  assert.equal(laTokenApi({ os: 'ios', apiVersion: undefined }), false, 'no version given is treated as an old server')
  assert.equal(laTokenApi({ os: 'android', apiVersion: 3 }), false, 'the Android ongoing notification does not go through the server, and env accepts only sandbox / production')
})
