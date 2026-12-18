// Red line: the plugin does not touch credentials, the keychain, ~/.claude, or conversation records.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

test('LR1 plugin code does not touch credentials, the keychain, ~/.claude, or conversation records', () => {
  const files = [
    ...readdirSync(new URL('.', import.meta.url))
      .filter((f) => f.endsWith('.ts') && !f.includes('test'))
      .map((f) => new URL(f, import.meta.url)),
    new URL('../hooks/register.tsx', import.meta.url),
  ]
  for (const f of files) {
    const src = readFileSync(f, 'utf8')
    for (const bad of [/\.claude\//, /keychain|security find-/i, /\.jsonl/, /credentials/i, /ANTHROPIC_API_KEY/]) {
      assert.ok(!bad.test(src), `${f.pathname} contains ${bad}`)
    }
  }
})
