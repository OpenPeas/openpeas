// Creates or updates the account service's runtime database identity after migrations (src/db-app-role.ts). Run with the superuser DATABASE_URL.
// Reads PP_APP_DB_USER (default pp_app); password PP_APP_DB_PASSWORD, else postgres_app_password under PP_SECRETS_DIR (default /run/pp-secrets).
// Usage: node scripts/migrate.ts && node scripts/db-app-role.ts (migrate in deploy/compose.yaml)
import { readFileSync } from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { ensureAppRole } from '../src/db-app-role.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL (superuser) is required')
const role = process.env.PP_APP_DB_USER || 'pp_app'
const password =
  process.env.PP_APP_DB_PASSWORD ||
  readFileSync(path.join(process.env.PP_SECRETS_DIR || '/run/pp-secrets', 'postgres_app_password'), 'utf8').trim()
const client = new pg.Client({ connectionString: url })
await client.connect()
try {
  await ensureAppRole(client, role, password)
  console.log(`Application database role ${role} is ready`)
} finally {
  await client.end()
}
