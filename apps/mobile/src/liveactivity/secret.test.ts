// How the Dynamic Island recognizes things that look like secrets, matching the server's fallback rules.
// The rules are copied from services/account/src/push/secret.ts: the server must not be looser than the phone, and the phone recognizes the same way, so keeping both the same is simplest.
// All values below are fake; a few are written in pieces so the pre-commit secret scan does not take them for real.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { looksSecret, looksSecretText } from './secret.ts'
import { buildLaState } from './state.ts'
import type { Card, Ledger, Task } from '../sync/ledger.ts'
import { CI_FACTOR } from '../testing/ciTime.test-helper.ts'

const here = path.dirname(new URL(import.meta.url).pathname)

test('LA-SEC1 the phone also recognizes, on commands, the extra kinds the server recognizes', () => {
  for (const cmd of [
    'docker login -u bob -p hunter2 registry.example.com',
    'redis-cli -h db -a hunter2',
    `vault login ${'hvs.'}${'abcdefghijkl'}`,
    'sudo -S apt update',
    'htpasswd -b .htpasswd bob hunter2',
    'mysqldump -uroot -phunter2 db',
    `curl -u${'bob'}:${'hunter2'} https://x`,
    'curl -b session=abc https://x',
    'zip -P hunter2 a.zip a',
    'openssl enc -k hunter2 -in a',
    'kubectl create secret generic x --from-literal=pw=hunter2',
    'set -gx DB_PASSWORD hunter2',
    'echo hunter2 | sudo -S ls',
    'redis://:pw@host',
  ])
    assert.ok(looksSecret(cmd), cmd)
  for (const cmd of ['ls -la', 'pnpm test --filter mobile', 'git log --author=alex -5', 'node apps/mobile/scripts/dev-fake-pc.ts'])
    assert.ok(!looksSecret(cmd), `should not be a false positive: ${cmd}`)
})

test('LA-SEC2 descriptions and task names are plain language: the three rules meant only for commands, which prefer false positives, are not used', () => {
  for (const s of ['fix token refresh', 'test the -p option', 'echo this | take a look']) {
    assert.ok(looksSecret(s), `as a command it should be recognized: ${s}`)
    assert.ok(!looksSecretText(s), `as plain text it should not be recognized: ${s}`)
  }
  assert.ok(looksSecretText('export OPENAI_API_KEY=sk-abcdefghijklmnop'))
})

test('LA-SEC3 long pathological input does not hang (server within 100 ms per request; on the phone what hangs is the UI thread)', () => {
  for (const s of ['a'.repeat(16_000), '-p '.repeat(5000), 'curl '.repeat(3000) + '-u', 'x'.repeat(8000) + ':' + 'y'.repeat(8000), 'eyJ' + 'a-'.repeat(7000)]) {
    const t0 = performance.now()
    looksSecret(s)
    looksSecretText(s)
    assert.ok(performance.now() - t0 < 100 * CI_FACTOR, `too slow: ${s.slice(0, 20)}…`)
  }
})

const NOW_ISO = '2026-11-12T10:00:00Z'
const task = (id: string, name: string): Task => ({ id, name, project: 'p', stage: 'doing', busy: false, window: 'open', tier: 'ask', last_activity: NOW_ISO })
const ledgerOf = (cards: Card[], tasks: Task[]): Ledger => ({ cards, tasks }) as unknown as Ledger
const computers = [{ pc: 'pcA', label: 'Mac', online: true }] as any

test('LA-SEC4 the phone handles it locally by the server table too: a secret-looking description drops the description and command, a secret-looking task name becomes empty, a secret-looking option shows only open, a secret-looking latest is dropped', () => {
  const cmdCard = { id: 'pcA::c1', kind: 'permission', task_id: 'pcA::t1', since: NOW_ISO, choices: ['allow', 'deny'], command: 'npm test', title: `Run with ${'sk-'}${'abcdefghijkl'}` } as unknown as Card
  let s = buildLaState({ ledger: ledgerOf([cmdCard], [task('pcA::t1', 'Run tests')]), computers, plain: true })!
  assert.equal(s.top!.t, undefined)
  assert.equal(s.top!.cmd, undefined)
  assert.equal(s.top!.act, 'open')

  const ok = { ...cmdCard, title: 'Run tests' } as Card
  s = buildLaState({ ledger: ledgerOf([ok], [task('pcA::t1', `Deploy ${'ghp_'}${'abcdefghijklmnopqrstuvwxyz0123'}`)]), computers, plain: true })!
  assert.equal(s.top!.task, '')
  assert.equal(s.top!.act, 'open')
  assert.equal(s.top!.cmd, 'npm test', 'a secret-looking task name does not affect the command')

  const q = { id: 'pcA::c2', kind: 'question', task_id: 'pcA::t1', since: NOW_ISO, question: 'Which one', options: [{ id: 'a', label: 'sk-abcdefgh' }, { id: 'b', label: 'No' }] } as unknown as Card
  s = buildLaState({ ledger: ledgerOf([q], [task('pcA::t1', 'Pick')]), computers, plain: true })!
  assert.equal(s.top!.act, 'open')
  assert.equal(s.top!.opts, undefined)

  const run = { ...task('pcA::t2', `Change ${'sk-'}${'abcdefghijkl'}`), busy: true }
  s = buildLaState({ ledger: ledgerOf([], [run]), computers, plain: true })!
  assert.equal(s.latest, undefined)
})

test('LA-SEC5 the rules are word-for-word identical to the server copy (compared only when the server code is on this branch)', (t) => {
  const server = path.join(here, '../../../../services/account/src/push/secret.ts')
  if (!existsSync(server)) return t.skip('no server secret.ts')
  const body = (f: string) => readFileSync(f, 'utf8').slice(readFileSync(f, 'utf8').indexOf('export const MATCH_MAX'))
  assert.equal(body(path.join(here, 'secret.ts')), body(server), 'change one side and the other must follow')
})

test('SEC-L13 the description field t also goes through the secret check: a secret-looking question text, plan title, branch name or file name is dropped and only "Open" is shown', async () => {
  const { topOf } = await import('./state.ts')
  const secret = `token ${'ghp_'}${'abcdefghijklmnopqrstuvwxyz0123'}`
  const since = '2026-11-16T08:00:00Z'
  const cards: Card[] = [
    { id: 'c1', kind: 'question', task_id: 't1', since, question: `Use this? ${secret}`, options: [{ id: 'a', label: 'Yes' }] } as any,
    { id: 'c2', kind: 'plan', task_id: 't1', since, title: secret } as any,
    { id: 'c3', kind: 'merge', task_id: 't1', since, branch: secret, commits: 1 } as any,
    { id: 'c4', kind: 'permission', task_id: 't1', since, tool: 'edit', file: `/tmp/${secret}`, choices: ['allow', 'deny'] } as any,
  ]
  for (const c of cards) {
    const top = topOf(c, 'pc', c.id, 't1', 'Task', undefined)
    assert.equal(top.t, undefined, `t of ${c.kind} should be dropped`)
    assert.equal(top.act, 'open')
    assert.equal((top as any).opts, undefined)
  }
  const ok = topOf({ id: 'c5', kind: 'plan', task_id: 't1', since, title: 'Fix the login page first' } as any, 'pc', 'c5', 't1', 'Task', undefined)
  assert.equal(ok.t, 'Fix the login page first', 'a non-secret is written as is')
})
