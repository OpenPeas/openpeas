// The "ask first when unsure" note is only for windows CouchShip started (the core adds it when opening
// the window), not for windows you open yourself on the computer. The plugin manages every window, so
// this confirms it never adds the note to them on the side.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ASK_TEXT, withAsk } from './ask.ts'
import { PLAIN_TEXT, withPlain } from './plain.ts'

test('AF1 the two notes the plugin adds to every window do not contain the "ask first when unsure" note', () => {
  const added = withAsk(withPlain([])).map((s) => s.text)
  assert.deepEqual(added, [PLAIN_TEXT, ASK_TEXT])
  for (const t of added) {
    assert.doesNotMatch(t, /AskUserQuestion|is the task clear|Before carrying on|Before starting/)
  }
})

test('AF2 the plugin code opens no window and carries no --append-system-prompt or that note', () => {
  const src = ['../hooks/register.tsx', './link.ts', './ask.ts', './plain.ts']
    .map((f) => readFileSync(new URL(f, import.meta.url), 'utf8'))
    .join('\n')
  assert.doesNotMatch(src, /append-system-prompt|Before starting: is the task clear|Before carrying on/)
})
