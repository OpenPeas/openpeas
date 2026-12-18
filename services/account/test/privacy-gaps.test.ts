// Privacy policy Sign-in table "email stored encrypted": account_identities.email_enc and email_challenges.email_enc are ciphertext, there is no plain email anywhere in the database;
// the server itself can decrypt it with DATA_KEY (needed at pairing to tell the computer whose account it joined, pairings/service.ts).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { vaultDecrypt } from '../src/security/crypto.ts'
import { Clock, dbQuery, emailSignup, makeApp, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

test('LT1-P1 email stored encrypted: email_enc is not plain text, it decrypts with DATA_KEY; the plain email cannot be found anywhere in the database', async () => {
  const email = 'lt1-enc-marker@example.com'
  const u = await emailSignup(app, email)
  const ids = await dbQuery<{ email_enc: string | null }>(
    'SELECT email_enc FROM account_identities WHERE account_id = $1',
    [u.accountId],
  )
  assert.equal(ids.length, 1)
  const enc = ids[0].email_enc
  assert.ok(enc, 'email login must store the encrypted email')
  assert.ok(!enc.includes(email) && !enc.includes('lt1-enc-marker'), 'email_enc must not be plain text')
  assert.equal(vaultDecrypt(testEnv().DATA_KEY!, enc), email, 'the server decrypts it with DATA_KEY')
  const tables = await dbQuery<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  )
  const hits: string[] = []
  for (const { table_name } of tables) {
    const rows = await dbQuery(`SELECT * FROM "${table_name}"`)
    if (JSON.stringify(rows).includes('lt1-enc-marker')) hits.push(table_name)
  }
  assert.deepEqual(hits, [], `the database holds a plain email: ${hits.join(', ')}`)
})
