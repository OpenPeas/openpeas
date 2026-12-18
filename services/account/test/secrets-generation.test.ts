// services/account/scripts/gen-secrets.sh (secrets-init of compose). Run for real locally with /out replaced by a temporary directory and chown/chmod removed:
//   first run generates; a second run does not overwrite (values unchanged); each volume gets only its own items (broker only broker_admin_password, postgres has no data_key etc.);
//   the same value is identical in two volumes; data_key is 32 bytes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'gen-secrets.sh')
const dir = mkdtempSync(join(tmpdir(), 'lt1-secrets-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const out = join(dir, 'out')
const local = join(dir, 'gen.sh')
writeFileSync(
  local,
  readFileSync(SCRIPT, 'utf8')
    .replaceAll('/out/', `${out}/`)
    .replaceAll('/app/scripts/', `${dirname(SCRIPT)}/`)
    .replace(/^chown .*$/gm, ':')
    .replace(/^chmod .*$/gm, ':'),
)
const run = () => execFileSync('sh', [local], { encoding: 'utf8', env: { PATH: process.env.PATH! } })
const read = (vol: string, f: string) => readFileSync(join(out, vol, f), 'utf8')

test('LT1-SEC1 the first run generates, each volume has only its own items; a second run does not overwrite', () => {
  run()
  assert.deepEqual(readdirSync(join(out, 'account')).sort(), [
    'broker_admin_password',
    'broker_service_password',
    'data_key',
    'postgres_app_password',
    'relay_key', // server identity for connecting to the push relay
  ])
  assert.match(read('account', 'relay_key'), /BEGIN PRIVATE KEY/)
  assert.deepEqual(readdirSync(join(out, 'migrate')).sort(), ['postgres_app_password', 'postgres_password'])
  assert.deepEqual(readdirSync(join(out, 'postgres')).sort(), ['pgbackrest_cipher_pass', 'postgres_password'])
  assert.deepEqual(readdirSync(join(out, 'broker')).sort(), ['broker_admin_password'])
  assert.equal(read('account', 'broker_admin_password'), read('broker', 'broker_admin_password'), 'the same value was copied into two volumes')
  assert.equal(read('migrate', 'postgres_password'), read('postgres', 'postgres_password'))
  assert.equal(Buffer.from(read('account', 'data_key'), 'base64').length, 32, 'data_key is 32 bytes')
  const before = [
    'account/data_key',
    'account/relay_key',
    'account/relay_key',
    'postgres/pgbackrest_cipher_pass',
    'broker/broker_admin_password',
  ].map((p) => readFileSync(join(out, p), 'utf8'))
  const again = run()
  assert.ok(!again.includes('generated'), `the second run must not generate again: ${again}`)
  const after2 = [
    'account/data_key',
    'account/relay_key',
    'account/relay_key',
    'postgres/pgbackrest_cipher_pass',
    'broker/broker_admin_password',
  ].map((p) => readFileSync(join(out, p), 'utf8'))
  assert.deepEqual(after2, before, 'a second run does not overwrite existing keys')
})
