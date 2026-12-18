// The persistence files of the broker hold nothing of the user's.
// On the full compose stack of the deploy tests: register an account, the phone gets relay credentials, connects once with a persistent session, and after the broker saves to disk
// read all files under /mosquitto/data of the mosquitto container: they must not contain the account email or the relay credential password in clear.
// (Message contents are end-to-end encrypted ciphertext anyway; the broker stores the bytes the client gave it, so nothing is asserted about them here.)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { containerOf, credentials, registerPhone, relayConnect, signup, testEmail } from './remote.ts'

test('LT1-BP1 the persistence files of the broker (/mosquitto/data) hold no email and no relay credential password in clear', async () => {
  const email = testEmail('lt1bp')
  const access = await signup(email)
  const phone = await registerPhone(access)
  const cred = await credentials(phone)
  // Connect once with a persistent session: the broker writes this device session into the persistence files
  const c = await relayConnect(cred.mqtt_username, cred.mqtt_password, { clean: false })
  await c.subscribeAsync(`pp/v1/d/${phone.id}/#`, { qos: 1 })
  await c.endAsync(true).catch(() => {})
  const box = containerOf('mosquitto')
  // autosave_interval 60: wait for one save to disk
  await new Promise((r) => setTimeout(r, 65_000))
  const dump = execFileSync('docker', ['exec', box, 'sh', '-c', 'cat /mosquitto/data/* 2>/dev/null || true'], {
    encoding: 'latin1',
    maxBuffer: 256 * 1024 * 1024,
  })
  assert.ok(dump.length > 0, 'persistence files cannot be read')
  assert.ok(!dump.includes(email), 'the persistence files contain the email')
  assert.ok(!dump.includes(cred.mqtt_password), 'the persistence files contain the relay credential password in clear')
})
