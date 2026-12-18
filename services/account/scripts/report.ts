// Converts TAP output to a Markdown results table. Usage: node scripts/report.ts <tap file> <output md>
import { readFileSync, writeFileSync } from 'node:fs'

const [tapFile, outFile] = process.argv.slice(2)
const lines = readFileSync(tapFile, 'utf8').split('\n')
const rows: { ok: boolean; name: string; skip: boolean }[] = []
for (const line of lines) {
  const m = /^(not )?ok \d+ - (.*)$/.exec(line)
  if (m) rows.push({ ok: !m[1], name: m[2].replace(/ # (SKIP|TODO).*$/, ''), skip: / # SKIP/.test(line) })
}
const pass = rows.filter((r) => r.ok && !r.skip).length
const fail = rows.filter((r) => !r.ok).length
const skip = rows.filter((r) => r.skip).length
const md = [
  `# Account service self-check results ${new Date().toISOString().slice(0, 10)}`,
  '',
  'Real dependencies: PostgreSQL 16, Mosquitto 2.1.2 (dynamic security plugin). External service stand-ins: email (file), Apple and Google (id_tokens signed with test keys; the verification code is the same as for the real JWKS).',
  '',
  '| Result | Check |',
  '|------|------|',
  ...rows.map((r) => `| ${r.skip ? 'skipped' : r.ok ? 'passed' : '**failed**'} | ${r.name} |`),
  '',
  `Total: ${pass} passed, ${fail} failed, ${skip} skipped.`,
  '',
].join('\n')
writeFileSync(outFile, md)
console.log(`passed ${pass}, failed ${fail}, skipped ${skip}`)
