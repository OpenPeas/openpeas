// Database identity of the account service at runtime (security review: least database privilege).
// Called once after the migrations, run by the superuser (scripts/db-app-role.ts, migrate in deploy/compose.yaml): creates or updates the application role, granting only select/insert/update/delete on the application tables.
// Not granted: creating or altering tables (DDL), superuser, creating databases or roles, COPY … PROGRAM, reading server files, the migration table, connecting to other databases, creating temporary tables. Tables created by later migrations are granted automatically through default privileges,
// and every deploy also grants once more across the board.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import type pg from 'pg'

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/

/**
 * Here the password is computed into a PostgreSQL SCRAM-SHA-256 verifier (RFC 5802, 7677; this is the format PostgreSQL's pg_authid stores),
 * then written into ALTER ROLE … PASSWORD: the plain password never appears in SQL, so even if the database logs a failed statement the password is not visible.
 * Whether it is computed correctly: the PostgreSQL in the deploy tests uses scram authentication, and the test really connects with the new password (be-60-db-app-role.test.ts).
 */
export function scramVerifier(password: string, salt = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256')
  const clientKey = createHmac('sha256', salted).update('Client Key').digest()
  const storedKey = createHash('sha256').update(clientKey).digest()
  const serverKey = createHmac('sha256', salted).update('Server Key').digest()
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`
}

const VERIFIER = /^SCRAM-SHA-256\$\d+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/

export async function ensureAppRole(db: pg.Pool | pg.Client, role: string, password: string): Promise<void> {
  if (!ROLE_NAME.test(role)) throw new Error('The application role name may only use lowercase letters, digits and underscores')
  if (password.length < 16) throw new Error('The application role password is too short')
  const verifier = scramVerifier(password)
  // The verifier contains only base64 and the characters $ : so it can go straight into single quotes
  if (!VERIFIER.test(verifier)) throw new Error('SCRAM verifier has a bad format')
  const pw = `'${verifier}'`
  const exists = (await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount
  const opts = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT'
  await db.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${role} WITH ${opts} PASSWORD ${pw}`)
  const dbName = (await db.query<{ d: string }>('SELECT current_database() AS d')).rows[0].d
  const ident = (await db.query<{ q: string }>('SELECT quote_ident($1::text) AS q', [dbName])).rows[0].q
  // On every database (including postgres, template1) revoke CONNECT, TEMPORARY, CREATE from PUBLIC: the application role can connect only to its own database.
  // The superuser is unaffected; databases created later inherit this revoke from template1 (template1 itself was revoked too).
  const dbs = await db.query<{ q: string }>(
    "SELECT quote_ident(datname) AS q FROM pg_database WHERE datname <> 'template0'",
  )
  for (const d of dbs.rows) await db.query(`REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE ${d.q} FROM PUBLIC`)
  for (const sql of [
    `GRANT CONNECT ON DATABASE ${ident} TO ${role}`,
    'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
    `GRANT USAGE ON SCHEMA public TO ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
    `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${role}`,
  ]) {
    await db.query(sql)
  }
  if (
    (await db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'schema_migrations'")).rowCount
  ) {
    await db.query(`REVOKE ALL ON TABLE schema_migrations FROM ${role}`)
  }
  // The admin audit log can only be read and appended to (BE-54; it used to be the separate src/admin/db-grants.sql, now merged here):
  // the update and delete granted across the board above are revoked. The table owner (the superuser that runs migrations) is still stopped by the trigger from migration 051.
  if ((await db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'admin_audit'")).rowCount) {
    await db.query(`REVOKE ALL ON TABLE admin_audit FROM ${role}`)
    await db.query(`GRANT SELECT, INSERT ON TABLE admin_audit TO ${role}`)
    await db.query(`REVOKE ALL ON SEQUENCE admin_audit_id_seq FROM ${role}`)
    await db.query(`GRANT USAGE ON SEQUENCE admin_audit_id_seq TO ${role}`)
  }
}
