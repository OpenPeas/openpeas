// A picture Claude draws for the person: the plugin takes the short name and the content from the drawing tool's input and reports them to the computer when the call ends.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drawingOf, isDrawTool, MAX_DRAWING, MAX_TITLE } from './drawing.ts'

const TOOL = 'mcp__visualize__show_widget'
const SVG =
  '<svg width="100%" viewBox="0 0 680 120" role="img"><title>t</title><rect class="c-blue" x="40" y="40" width="200" height="44" rx="8"/></svg>'

test('D1 the drawing tool is recognised by name: the desktop app\'s name, and a renamed one too; other tools are not', () => {
  assert.equal(isDrawTool(TOOL), true)
  assert.equal(isDrawTool('mcp__imagine__show_widget'), true)
  assert.equal(isDrawTool('show_widget'), false)
  assert.equal(isDrawTool('mcp__visualize__read_me'), false)
  assert.equal(isDrawTool('Bash'), false)
})

test('D2 short name and content are taken as they are, unchanged', () => {
  assert.deepEqual(drawingOf(TOOL, { title: 'card_dot_layout', widget_code: SVG, loading_messages: ['a'] }), {
    title: 'card_dot_layout',
    code: SVG,
  })
})

test('D3 no short name: still sent; a name that is too long is cut to 120 characters', () => {
  assert.deepEqual(drawingOf(TOOL, { widget_code: SVG }), { title: undefined, code: SVG })
  assert.equal(drawingOf(TOOL, { title: 'x'.repeat(500), widget_code: SVG })?.title?.length, MAX_TITLE)
})

test('D4 over 16 KB: only "there is a picture, too big" is sent, without the content', () => {
  const big = `<div>${'图'.repeat(MAX_DRAWING / 3 + 1)}</div>` // zh-ok: multi-byte size test
  assert.deepEqual(drawingOf(TOOL, { title: 'big_one', widget_code: big }), { title: 'big_one', too_big: true })
  // Exactly 16 KB is sent (counted in UTF-8 bytes, not characters)
  const edge = 'a'.repeat(MAX_DRAWING)
  assert.equal(drawingOf(TOOL, { widget_code: edge })?.code, edge)
})

test('D5 other tools, calls inside a helper, calls without content: not reported', () => {
  assert.equal(drawingOf('Bash', { widget_code: SVG }), undefined)
  assert.equal(drawingOf(TOOL, { title: 't', widget_code: SVG }, 'agent-1'), undefined)
  assert.equal(drawingOf(TOOL, { title: 't' }), undefined)
  assert.equal(drawingOf(TOOL, { title: 't', widget_code: '   ' }), undefined)
  assert.equal(drawingOf(TOOL, { title: 't', widget_code: 42 }), undefined)
})
