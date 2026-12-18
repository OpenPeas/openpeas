// "To do at your computer" (in a turn started by a phone message, a step that must be done back at
// the computer: Claude spells it out in a paragraph of its own and a card goes with it).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AT_COMPUTER_TOOL, AT_COMPUTER_TOOL_SPEC, atComputerEvent, PHONE_TEXT, phoneNote } from './at_computer.ts'

test('AC1 the tool is named like mcp__couchship__ask and only requires "what to do"', () => {
  assert.equal(AT_COMPUTER_TOOL, 'mcp__couchship__at_computer')
  assert.deepEqual(AT_COMPUTER_TOOL_SPEC.inputSchema.required, ['what'])
  assert.equal(AT_COMPUTER_TOOL_SPEC.isDeferred, false)
})

test('AC2 main loop calls the tool: what and why are reported with surrounding blanks trimmed; no why, none carried', () => {
  assert.deepEqual(atComputerEvent({ what: ' Type the login password in the dialog the terminal shows ', why: 'The password can only be typed on this computer' }, undefined), {
    kind: 'at_computer',
    what: 'Type the login password in the dialog the terminal shows',
    why: 'The password can only be typed on this computer',
  })
  assert.deepEqual(atComputerEvent({ what: 'Plug in the phone' }, undefined), { kind: 'at_computer', what: 'Plug in the phone' })
})

test('AC3 no what given, or called by a subagent: not reported', () => {
  assert.equal(atComputerEvent({ what: '  ' }, undefined), undefined)
  assert.equal(atComputerEvent({ why: 'x' }, undefined), undefined)
  assert.equal(atComputerEvent({ what: 'Sign in' }, 'a1'), undefined)
})

test('AC4 too-long text is cut to 300 characters', () => {
  const e = atComputerEvent({ what: 'a'.repeat(500), why: 'b'.repeat(400) }, undefined)
  assert.equal(e?.what.length, 300)
  assert.equal(e?.why?.length, 300)
})

test('AC5 a phone message (the core marked from_phone): a note only Claude sees goes first; one from the Mac, or unmarked, gets none', () => {
  assert.deepEqual(phoneNote(true), { message: { type: 'user', content: [{ type: 'text', text: PHONE_TEXT }] } })
  assert.equal(phoneNote(undefined), undefined)
  assert.equal(phoneNote(false), undefined)
  assert.equal(phoneNote('true'), undefined)
})

test('AC7 that note: do it yourself first, write commands as a one-line command block, ask about choices as usual; only a step that truly needs the computer gets a paragraph of its own with a fixed bold start, at the end, one per paragraph, then call the tool', () => {
  assert.match(PHONE_TEXT, /Do all you can yourself first/)
  assert.match(PHONE_TEXT, /one-line shell command in its own fenced code block marked `bash`/)
  // A command block not marked bash gets no "Run" button on the phone or the Mac (runnable.ts), so the note has to say so
  assert.match(PHONE_TEXT, /only such a block gets a Run button/)
  // For a sign-in that would open a browser on the computer, first look for a way to finish it on the phone by tapping a link and typing a code
  assert.match(PHONE_TEXT, /device-code or no-browser option/)
  assert.match(AT_COMPUTER_TOOL_SPEC.description, /```bash block in your reply, which gets a Run button/)
  assert.match(PHONE_TEXT, /mcp__couchship__ask/)
  assert.match(PHONE_TEXT, /password/)
  assert.match(PHONE_TEXT, /browser/)
  assert.match(PHONE_TEXT, /system dialog/)
  assert.match(PHONE_TEXT, /End your reply with a paragraph of its own that starts in bold/)
  assert.match(PHONE_TEXT, /\*\*要在电脑上做：\*\*/) // zh-ok: Chinese heading in the prompt
  assert.match(PHONE_TEXT, /One step per paragraph/)
  assert.match(PHONE_TEXT, /mcp__couchship__at_computer/)
})
