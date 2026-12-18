// Conversion between external ids and local ids happens here (docs/architecture-identity.md section 10).
//
// Externally people are identified by the person id ps_… (lifelong, unchanged when changing servers) and devices by dk_… (computable by the device itself);
// the database still uses local account ids a_… and device ids d_…. Conversion happens once at the API edge, so the code inside need not know there are two sets:
//   incoming: in path parameters and request bodies of the contacts, clone and web conversation endpoints, values that are exactly ps_… become a_…, and device-keyed dk_… such as copies become d_…;
//   outgoing: only if the calling device registered people/2 (old versions still see a_…), a_… becomes ps_…; those without identity records (web visitors, people not yet upgraded) stay a_….
// Only values that are exactly one id are converted; ids that happen to appear inside text are left alone. Signed things (device lists, identity records, envelopes) are not changed by a single character.
import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, q } from '../db.ts'
import { DEVICE_KEY_ID, deviceKeyId, PERSON_ID } from './identity-format.ts'

/** Capability to speak in person ids: devices that registered it see ps_… everywhere in the API */
export const PERSON_CAP = 'people/2'
const ACCOUNT = /^a_[a-f0-9]{24}$/
/** Which endpoints convert (the contacts part) */
const ROUTES = /^\/v1\/(contacts|blocks|people|profile|clone|web|reports)(\/|$)/
/** Signed, and must keep local ids as they are: not converted */
// person: the person id carried in the code when adding a person on another server (unified ID); must be passed unchanged to his server for lookup
const VERBATIM = new Set(['device_list', 'identity', 'envelope', 'record', 'records', 'home', 'was', 'person'])

type Json = unknown
function walk(v: Json, f: (s: string) => string, key?: (s: string) => string): Json {
  if (typeof v === 'string') return f(v)
  if (Array.isArray(v)) return v.map((x) => walk(x, f, key))
  if (v && typeof v === 'object') {
    const out: Record<string, Json> = {}
    for (const [k, x] of Object.entries(v)) out[key ? key(k) : k] = VERBATIM.has(k) ? x : walk(x, f, key)
    return out
  }
  return v
}
function collect(v: Json, re: RegExp, into: Set<string>): void {
  walk(v, (s) => {
    if (re.test(s)) into.add(s)
    return s
  })
}

/** Account -> person id; accounts without identity records are not in the result */
export async function personsOf(db: Db | pg.PoolClient, accounts: Iterable<string>): Promise<Map<string, string>> {
  const ids = [...new Set(accounts)]
  if (ids.length === 0) return new Map()
  const rows = await q<{ account_id: string; person_id: string }>(
    db,
    'SELECT account_id, person_id FROM people_identities WHERE account_id = ANY ($1)',
    [ids],
  )
  return new Map(rows.map((r) => [r.account_id, r.person_id]))
}

/** Replace all account ids in content meant for new-version devices with person ids */
export async function toPersons<T>(db: Db | pg.PoolClient, v: T): Promise<T> {
  const found = new Set<string>()
  collect(v, ACCOUNT, found)
  const map = await personsOf(db, found)
  return map.size === 0 ? v : (walk(v, (s) => map.get(s) ?? s) as T)
}

/**
 * A person this server does not know: replaced by an account id that cannot exist, so later it follows the "no such account" path.
 * Do not leave ps_… to collide with the field format (that would answer 400, different from the answer for "exists but not shown to you", telling him something)
 */
const nobody = (person: string): string =>
  `a_${createHash('sha256').update(`nobody|${person}`).digest('hex').slice(0, 24)}`

/** Whether this device speaks person ids (registered people/2) */
const speaksPersons = new WeakMap<FastifyRequest, boolean>()
export async function noteCaps(ctx: Ctx, req: FastifyRequest, deviceId: string): Promise<void> {
  if (!ROUTES.test(req.routeOptions.url ?? '')) return
  const rows = await q<{ caps: string[] }>(ctx.db, 'SELECT caps FROM people_devices WHERE device_id = $1', [deviceId])
  speaksPersons.set(req, rows[0]?.caps.includes(PERSON_CAP) ?? false)
}
export const personSpeaker = (req: FastifyRequest): boolean => speaksPersons.get(req) === true

export function registerIdHooks(app: FastifyInstance, ctx: Ctx): void {
  app.addHook('preHandler', async (req) => {
    if (!ROUTES.test(req.routeOptions.url ?? '')) return
    const people = new Set<string>()
    collect(req.params, PERSON_ID, people)
    // The whole device list is signed (it contains its own person_id), not a single character is changed
    // The person ids in the contact list handed over when moving (unified ID) must also stay as they are: this server may not know them
    const signed = (req.method === 'PUT' && req.routeOptions.url === '/v1/people/device-list') || req.routeOptions.url === '/v1/people/move/contacts'
    const plain =
      !signed &&
      req.body !== null &&
      typeof req.body === 'object' &&
      Object.getPrototypeOf(req.body) === Object.prototype
    if (plain) collect(req.body, PERSON_ID, people)
    if (people.size > 0) {
      const rows = await q<{ account_id: string; person_id: string }>(
        ctx.db,
        'SELECT account_id, person_id FROM people_identities WHERE person_id = ANY ($1)',
        [[...people]],
      )
      const map = new Map(rows.map((r) => [r.person_id, r.account_id]))
      const f = (s: string) => (PERSON_ID.test(s) ? (map.get(s) ?? nobody(s)) : s)
      req.params = walk(req.params, f)
      if (plain) req.body = walk(req.body, f)
    }
  })
  app.addHook('preSerialization', async (req, _reply, payload) =>
    personSpeaker(req) ? toPersons(ctx.db, payload) : payload,
  )
}

/** In copies, keys of the form dk_… are replaced by local device ids; unknown ones are left as they are (later rejected as "not in the list") */
export function byLocalDevice<T>(
  copies: Record<string, T> | undefined,
  devices: { device_id: string; sign_pub?: string }[],
): Record<string, T> {
  const map = new Map(
    devices.flatMap((d): [string, string][] => (d.sign_pub ? [[deviceKeyId(d.sign_pub), d.device_id]] : [])),
  )
  return Object.fromEntries(
    Object.entries(copies ?? {}).map(([k, v]) => [DEVICE_KEY_ID.test(k) ? (map.get(k) ?? k) : k, v]),
  )
}
