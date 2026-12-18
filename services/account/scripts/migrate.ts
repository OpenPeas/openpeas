// Runs migrations/*.sql in file name order, one transaction per file; files already applied are skipped.

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = dirname(fileURLToPath(import.meta.url))
const dir = join(here, '..', 'migrations')
const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required')

const pool = new pg.Pool({ connectionString: url })
try {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  )
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name))
  for (const name of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    if (done.has(name)) continue
    const sql = readFileSync(join(dir, name), 'utf8')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // Changing an old table needs a brief exclusive lock. If it cannot be had, give up (the whole deploy stops and the old version keeps running); it must not queue behind a long transaction and block every request behind itself
      await client.query("SET LOCAL lock_timeout = '5s'")
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name])
      await client.query('COMMIT')
      console.log(`Applied ${name}`)
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
    }
  }
} finally {
  await pool.end()
}
