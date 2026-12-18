// Red line: connect only in the ways Anthropic's documentation describes.
// The plugin imports only from the official 'claude-code' (Mod types and interfaces), node: built-ins and its own files;
// it does not touch login credentials, `.claude` (with or without a slash), conversation records (transcript, .jsonl), the keychain, and does not read files itself ($.fs, node:fs).
// LR1 (launch_redline.nodetest.ts) checks only five regexes; this fills in the rest. The core's half is in crates/core/tests/launch_r2_static.rs.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

/** The source files the plugin really runs: .ts under src that are not tests, plus hooks/register.tsx. */
const files = [
  ...readdirSync(here)
    .filter((f) => f.endsWith('.ts') && !f.includes('test'))
    .map((f) => resolve(here, f)),
  resolve(root, 'hooks/register.tsx'),
]

test('RL2-1 the plugin imports only claude-code, node: built-ins and its own files; no dynamic import, no require', () => {
  assert.ok(files.length >= 8, `source files found: ${files}`)
  for (const f of files) {
    const src = readFileSync(f, 'utf8')
    const specs = [...src.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map((m) => m[1])
    specs.push(...[...src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]))
    for (const s of specs) {
      const ok =
        s === 'claude-code' ||
        s.startsWith('claude-code/') ||
        s.startsWith('node:') ||
        ((s.startsWith('./') || s.startsWith('../')) && resolve(dirname(f), s).startsWith(`${root}/`))
      assert.ok(ok, `${f} imports ${s}`)
    }
    assert.ok(!/\bimport\s*\(/.test(src), `${f} has a dynamic import`)
    assert.ok(!/\brequire\s*\(/.test(src), `${f} has a require`)
  }
})

test('RL2-2 the plugin does not touch login credentials, .claude, conversation records or the keychain, and does not read files itself', () => {
  const bad: [RegExp, string][] = [
    [/\.claude(?![\w-])/, '.claude directory (with or without a slash)'],
    [/transcript/i, 'conversation records (transcript_path)'],
    [/\.jsonl/i, 'conversation record files'],
    [/keychain|security\s+find|find-generic-password|SecItem/i, 'keychain'],
    [/credential|oauth|apiKeyHelper|ANTHROPIC_(API_KEY|AUTH_TOKEN)/i, 'login credentials'],
    [/\$\.fs\b|_\$\.fs\b|node:fs|['"]fs['"]|fs\/promises/, 'reading or writing files itself'],
  ]
  for (const f of files) {
    const src = readFileSync(f, 'utf8')
    for (const [re, what] of bad) assert.ok(!re.test(src), `${f} touched ${what} (${re})`)
  }
})

test('RL2-3 self-check: the check itself catches things (.claude without a slash, $.fs, transcript_path, dynamic import)', () => {
  const samples = ["const p = home + '/.claude'", 'await $.fs.read(p)', 'e.transcript_path', "await import('x')"]
  const res = [/\.claude(?![\w-])/, /\$\.fs\b/, /transcript/i, /\bimport\s*\(/]
  for (const [i, s] of samples.entries()) assert.ok(res[i].test(s), s)
  assert.ok(!/\.claude(?![\w-])/.test("from 'claude-code'"), 'claude-code does not count')
})
