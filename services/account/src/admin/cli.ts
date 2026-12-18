// couchship-admin: create, reset, delete and list admins on the machine that runs the account service (BE-50).
// Connects straight to the database (DATABASE_URL), not through the web. The password is read only from the prompt (not echoed in a terminal); no argument carrying a password is accepted, so it stays out of shell history.
// When not a terminal (scripts, tests) it reads from stdin line by line.
// Run: node src/admin/cli.ts <command> [username]
import pg from 'pg'
import { AdminError, createAdmin, listAdmins, removeAdmin, resetAdminPassword, resetAdminTwoFactor } from './admins.ts'
import { CLI_ACTOR } from './audit.ts'

const USAGE = `Usage:
  couchship-admin create <username>           create an admin (type the password twice at the prompt)
  couchship-admin reset-password <username>   reset the password, revoke all of the admin's sessions and clear the lock
  couchship-admin remove <username>           delete the admin and revoke all sessions
  couchship-admin reset-2fa <username>        clear two-step verification (phone lost and recovery codes used up); it must be set up again at the next sign-in
  couchship-admin list                        list admins
The password cannot be given as a command argument. The environment variable DATABASE_URL is required.`

class UsageError extends Error {}

// ---------- Read the password ----------
let pipedLines: string[] | null = null

async function readPiped(): Promise<string[]> {
  if (pipedLines) return pipedLines
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  pipedLines = Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
  return pipedLines
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    process.stderr.write(prompt)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let buf = ''
    const done = (err?: Error) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener('data', onData)
      process.stderr.write('\n')
      if (err) reject(err)
      else resolve(buf)
    }
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') return done()
        if (ch === '\u0003' || ch === '\u0004') return done(new UsageError('Cancelled'))
        if (ch === '\u007f' || ch === '\b') buf = [...buf].slice(0, -1).join('')
        else buf += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function ask(prompt: string): Promise<string> {
  if (process.stdin.isTTY) return readHidden(prompt)
  const lines = await readPiped()
  const line = lines.shift()
  if (line === undefined || (line === '' && lines.length === 0)) throw new UsageError('No password read')
  return line
}

async function askNewPassword(): Promise<string> {
  const a = await ask('New password (at least 12 characters): ')
  const b = await ask('Type it again: ')
  if (a !== b) throw new UsageError('The two entries differ, nothing changed')
  return a
}

// ---------- Commands ----------
function fmt(ms: number | null): string {
  return ms == null ? 'never' : new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + 'Z'
}

function oneName(args: string[]): string {
  // Accepts exactly one username; extra arguments might be a password, never echoed
  if (args.length !== 1) throw new UsageError(args.length === 0 ? 'Missing username' : 'Too many arguments (the password cannot be given as an argument)')
  const name = args[0]!
  if (name.startsWith('-')) throw new UsageError('Unknown option (the password cannot be given as an argument)')
  return name
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv
  if (!cmd || !['create', 'reset-password', 'reset-2fa', 'remove', 'list'].includes(cmd))
    throw new UsageError(cmd ? 'Unknown command' : 'Missing command')
  if (cmd === 'list' && rest.length > 0) throw new UsageError('list takes no arguments')
  const name = cmd === 'list' ? '' : oneName(rest)

  const url = process.env.DATABASE_URL
  if (!url) {
    process.stderr.write('The environment variable DATABASE_URL is required\n')
    return 2
  }
  // Read the password before connecting to the database, so the connection does not time out while typing
  const password = cmd === 'create' || cmd === 'reset-password' ? await askNewPassword() : ''
  const db = new pg.Pool({ connectionString: url, max: 1 })
  try {
    const now = Date.now()
    if (cmd === 'create') {
      await createAdmin(db, CLI_ACTOR, name, password, now)
      process.stdout.write(`Created admin ${name}\n`)
    } else if (cmd === 'reset-password') {
      await resetAdminPassword(db, CLI_ACTOR, name, password, now)
      process.stdout.write(`Reset the password of ${name}; all their admin sessions are revoked and the lock is cleared\n`)
    } else if (cmd === 'reset-2fa') {
      await resetAdminTwoFactor(db, CLI_ACTOR, name, now)
      process.stdout.write(`Cleared two-step verification of ${name}; all their admin sessions are revoked and it must be set up again at the next sign-in\n`)
    } else if (cmd === 'remove') {
      await removeAdmin(db, CLI_ACTOR, name, now)
      process.stdout.write(`Deleted admin ${name}\n`)
    } else {
      const rows = await listAdmins(db, now)
      process.stdout.write(['username', 'created', 'last_login', 'locked'].join('\t') + '\n')
      for (const r of rows)
        process.stdout.write(
          [r.username, fmt(r.createdAt), fmt(r.lastLoginAt), r.locked ? 'yes' : 'no'].join('\t') + '\n',
        )
    }
    return 0
  } finally {
    await db.end()
  }
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (e) {
  if (e instanceof UsageError) {
    process.stderr.write(`${e.message}\n\n${USAGE}\n`)
    process.exitCode = 2
  } else if (e instanceof AdminError) {
    process.stderr.write(`${e.message}\n`)
    process.exitCode = 1
  } else {
    // Any other error (database unreachable etc.): print only the type and message, never the arguments
    process.stderr.write(`Error: ${(e as Error).message}\n`)
    process.exitCode = 1
  }
}
