// Group M: migration 008 (pairing v3) on a database that holds v2 data. Uses a temporary database: run 001-007, insert v2-shaped data, then run 008.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { testEnv } from './helpers.ts'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')

test('M1 migration 008: v2 waiting-for-approval phones become active, every PC in the account gets one phone_join request; PC switches default on; approvals and pc_attestations are dropped; status no longer accepts pending', async () => {
  const base = new URL(testEnv().DATABASE_URL!)
  const name = `pp_mig_${process.pid}`
  const adminUrl = new URL(base)
  adminUrl.pathname = '/postgres'
  const admin = new pg.Pool({ connectionString: adminUrl.toString() })
  await admin.query(`DROP DATABASE IF EXISTS ${name}`)
  await admin.query(`CREATE DATABASE ${name}`)
  const url = new URL(base)
  url.pathname = `/${name}`
  const db = new pg.Pool({ connectionString: url.toString() })
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
    assert.ok(files.includes('008_pairing_v3.sql'))
    for (const f of files.filter((f) => f < '008')) await db.query(readFileSync(join(dir, f), 'utf8'))
    const k = 'A'.repeat(43) + '='
    await db.query("INSERT INTO accounts (id, created_at_ms) VALUES ('a_1', 1)")
    await db.query(
      `INSERT INTO devices (id, account_id, kind, label, sign_public_key, agree_public_key, status, created_at_ms) VALUES
       ('d_pc', 'a_1', 'pc', 'Mac', $1, $1, 'active', 1),
       ('d_pc_gone', 'a_1', 'pc', 'Removed Mac', $1, $1, 'revoked', 1),
       ('d_ph1', 'a_1', 'phone', 'Old phone', $1, $1, 'active', 1),
       ('d_ph2', 'a_1', 'phone', 'Phone awaiting approval', $1, $1, 'pending', 2)`,
      [k],
    )
    await db.query(
      "INSERT INTO pairings (account_id, pc_device_id, phone_device_id, status, created_at_ms) VALUES ('a_1', 'd_pc', 'd_ph1', 'active', 1)",
    )
    await db.query(
      "INSERT INTO approvals (id, account_id, phone_device_id, status, requested_at_ms, expires_at_ms) VALUES ('ap_1', 'a_1', 'd_ph2', 'pending', 2, 3)",
    )
    await db.query(readFileSync(join(dir, '008_pairing_v3.sql'), 'utf8'))

    const devs = Object.fromEntries(
      (await db.query('SELECT id, status, require_approval FROM devices')).rows.map((r) => [r.id, r]),
    )
    assert.equal(devs.d_ph2.status, 'active')
    assert.equal(devs.d_ph1.status, 'active')
    assert.equal(devs.d_pc.require_approval, true)
    const reqs = (await db.query('SELECT id, pc_device_id, phone_device_id, origin, status FROM access_requests')).rows
    assert.equal(reqs.length, 1, 'only the waiting phone, only for PCs still in the account, get a request')
    assert.equal(reqs[0].pc_device_id, 'd_pc')
    assert.equal(reqs[0].phone_device_id, 'd_ph2')
    assert.equal(reqs[0].origin, 'phone_join')
    assert.equal(reqs[0].status, 'pending')
    assert.match(reqs[0].id, /^ar_[a-f0-9]{24}$/)
    assert.equal(
      (await db.query("SELECT status FROM pairings WHERE phone_device_id = 'd_ph1'")).rows[0].status,
      'active',
      'existing pairings are untouched',
    )
    for (const t of ['approvals', 'pc_attestations']) {
      assert.equal((await db.query('SELECT to_regclass($1) AS t', [t])).rows[0].t, null, `${t} should be dropped`)
    }
    await assert.rejects(db.query("UPDATE devices SET status = 'pending' WHERE id = 'd_ph1'"), /devices_status_check/)
  } finally {
    await db.end()
    await admin.query(`DROP DATABASE IF EXISTS ${name}`)
    await admin.end()
  }
})
