// Look up a person on another server by ID (unified ID, architecture-identity 6.3):
//   - with server given (scanned or opened https://chat.acme.com/u/{name}): ask that server's GET /v1/ids/{name}
//   - without: first look at this server (the official registry has people with a short ID who live on another server); a self-hosted server then asks the official registry (IDS_DIRECTORY_URL)
// The returned identity records can be verified on their own (the person id is computed from the first record, and home is signed by him), so the server need not be trusted. Once accepted, it becomes his stand-in on this server.
import type { Ctx } from '../context.ts'
import { ownerOfName } from '../ids/routes.ts'
import { peerFetch } from './fetch.ts'
import { NotThem, standIn } from './people.ts'
import { selfOrigin } from './servers.ts'

export async function remoteByName(ctx: Ctx, name: string, server?: string): Promise<string | null> {
  const me = selfOrigin(ctx)
  let found: { records: unknown; home: { server?: string } } | null = null
  if (server && server !== me) {
    found = await ask(server, name)
    // Whichever server we asked, he must be on that server (security review)
    if (found && found.home?.server !== server) found = null
  }
  if (!found && !server) {
    const o = await ownerOfName(ctx, name)
    if (o && !o.account_id) found = { records: o.records, home: o.home }
    const dir = process.env.IDS_DIRECTORY_URL
    if (!found && !o && dir && dir !== me) found = await ask(dir, name)
  }
  const at = found?.home?.server
  if (!found || typeof at !== 'string' || at === me) return null
  try {
    return (await standIn(ctx, { origin: at, records: found.records, home: found.home })).account
  } catch (e) {
    if (e instanceof NotThem) return null
    throw e
  }
}

async function ask(server: string, name: string): Promise<{ records: unknown; home: { server?: string } } | null> {
  try {
    const r = await peerFetch(server, { method: 'GET', path: `/v1/ids/${encodeURIComponent(name)}`, headers: { accept: 'application/json' } })
    if (r.status !== 200) return null
    const b = JSON.parse(r.body.toString('utf8')) as { identity?: { records?: unknown; home?: { server?: string } } }
    return b.identity?.records && b.identity.home ? { records: b.identity.records, home: b.identity.home } : null
  } catch {
    return null
  }
}

/** Scanned the in-person code of a person on another server (the code carries his server and person id): fetch his identity records from that server and accept the stand-in */
export async function remoteByPerson(ctx: Ctx, server: string, person: string): Promise<string | null> {
  if (server === selfOrigin(ctx)) return null
  try {
    const r = await peerFetch(server, { method: 'GET', path: `/v1/ids/person/${person}`, headers: { accept: 'application/json' } })
    if (r.status !== 200) return null
    const b = JSON.parse(r.body.toString('utf8')) as { identity?: { records?: unknown; home?: { server?: string } } }
    if (!b.identity?.records || b.identity.home?.server !== server) return null
    const s = await standIn(ctx, { origin: server, records: b.identity.records, home: b.identity.home })
    return s.person === person ? s.account : null
  } catch {
    return null
  }
}
