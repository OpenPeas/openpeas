// Relay admin commands (README section 6). Usage:
//   node scripts/server-admin.ts list
//   node scripts/server-admin.ts approve s_…        approve: 10,000 per day (an unapproved server works right after registering, but with only a small quota)
//   node scripts/server-admin.ts block s_…  /  unblock s_…
//   node scripts/server-admin.ts delete s_…         delete this server together with the tokens it registered
//   node scripts/server-admin.ts limit s_… 50000    adjust the daily limit individually (write default to restore the default)
import { approve, block, deleteServer, listServers, setLimit, unblock } from '../src/admin.ts'
import { makePool } from '../src/db.ts'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required')
const [cmd, id, arg] = process.argv.slice(2)
const db = makePool(url)
const done = (ok: boolean) => console.log(ok ? 'updated' : 'no such server')
try {
  if (cmd === 'list') {
    for (const s of await listServers(db, Date.now()))
      console.log(
        `${s.id}  ${s.status}${s.approved ? '  approved' : ''}  today ${s.today}  limit ${s.daily_limit ?? 'default'}  tokens ${s.tokens}`,
      )
  } else if (cmd === 'approve' && id) done(await approve(db, id))
  else if (cmd === 'block' && id) done(await block(db, id))
  else if (cmd === 'unblock' && id) done(await unblock(db, id))
  else if (cmd === 'delete' && id) done(await deleteServer(db, id))
  else if (cmd === 'limit' && id && arg) done(await setLimit(db, id, arg === 'default' ? null : Number(arg)))
  else {
    console.log('usage: list | approve <id> | block <id> | unblock <id> | delete <id> | limit <id> <count|default>')
    process.exitCode = 2
  }
} finally {
  await db.end()
}
