// Which files the window touched with tools this time, reported to the core.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { looked, notLooked, PIECE } from './looked.ts'

test('LK1 what is reported for reading files, finding files and command lines; anything else is not reported', () => {
  const one = (tool: string, input: Record<string, unknown>) => looked(tool, 'k1', input)
  const paths = (...p: string[]) => [{ kind: 'tool_paths', call_id: 'k1', paths: p }]
  assert.deepEqual(one('Read', { file_path: '/a/b.ts', limit: 5 }), paths('/a/b.ts'))
  assert.deepEqual(one('NotebookEdit', { notebook_path: '/a/b.ipynb', new_source: 'x' }), paths('/a/b.ipynb'))
  assert.deepEqual(one('Grep', { pattern: '/etc/hosts', path: '~/x' }), paths('~/x'), 'the search text is not a path')
  assert.deepEqual(one('Glob', { pattern: '~/x/**/*.md' }), paths('~/x/**/*.md'))
  assert.deepEqual(one('mcp__fs__read', { paths: ['/a', '/b'], where: '../c' }), paths('/a', '/b', '../c'))
  assert.deepEqual(one('Write', { file_path: '/a/b.ts', content: '/** note */\nx' }), paths('/a/b.ts'), 'written content does not count')
  assert.deepEqual(one('Bash', { command: 'cat ~/x', description: 'take a look' }), [{ kind: 'tool_paths', call_id: 'k1', script: 'cat ~/x' }])
  assert.deepEqual(one('WebSearch', { query: 'swift' }), [])
})

test('LK2 a very long command is cut into pieces, none lost; withdrawn when refused', () => {
  const command = `echo ${'w '.repeat(PIECE)}; cat ~/quote.md`
  const got = looked('Bash', 'k1', { command })
  assert.ok(got.length > 1 && got.every((e) => String(e.script).length <= PIECE && e.call_id === 'k1'))
  assert.equal(got.map((e) => e.script).join(''), command)
  assert.deepEqual(notLooked('k1'), { kind: 'tool_paths', call_id: 'k1', refused: true })
  assert.equal(notLooked(undefined), null)
})
