// Words from the phone starting with / are slash commands; the plugin runs them with $.command.run.
// In a terminal window /model needs a key press on the computer and also changes the global default (measured), so one from the phone is not run and replies failed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autoReloadAllowed, parseSlash, slashRefused } from './slash.ts'

test('SL1 recognises slash commands: the name and the arguments after it; ordinary words, a lone slash and paths do not count', () => {
  assert.deepEqual(parseSlash('/compact'), { command: 'compact', args: '' })
  assert.deepEqual(parseSlash('  /compact keep the test plan  '), { command: 'compact', args: 'keep the test plan' })
  assert.deepEqual(parseSlash('/model sonnet'), { command: 'model', args: 'sonnet' })
  assert.equal(parseSlash('run the tests'), null)
  assert.equal(parseSlash('/'), null)
  assert.equal(parseSlash('/usr/bin/env is broken, look at it'), null)
})

test('SL2 /model is not run from the phone in a terminal window; the desktop app and other commands run as usual', () => {
  assert.match(String(slashRefused({ command: 'model', args: 'sonnet' }, 'terminal')), /computer/)
  assert.equal(slashRefused({ command: 'model', args: 'sonnet' }, 'desktop'), null)
  assert.equal(slashRefused({ command: 'compact', args: '' }, 'terminal'), null)
})

test('S9 only terminal windows swap in the new plugin themselves: desktop windows refuse and it shows up in the conversation', () => {
  assert.equal(autoReloadAllowed('terminal'), true)
  assert.equal(autoReloadAllowed('desktop'), false)
  assert.equal(autoReloadAllowed(undefined), false)
})
