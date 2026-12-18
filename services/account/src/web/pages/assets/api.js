// Talking to the server (/w/api/*, usage in api-account.md 2.16).
// The access token lives only in a variable in this file and is gone when the page closes; the refresh token is in an HttpOnly cookie that scripts cannot touch.
// People who never logged in do not get a pointless refresh on open: the server states on <html data-in> whether this browser has a session (its own cs_in cookie, lasting as long as the session).
let access = null
let expires = 0
let who = null // which account it is now
let refreshing = null
let onSignedOut = () => {}
let onSwitched = () => {}
export const whenSignedOut = (f) => {
  onSignedOut = f
}
/** If another tab in the same browser logged in as someone else, a refresh here yields the other person's session */
export const whenSwitched = (f) => {
  onSwitched = f
}
export const signedIn = () => access !== null
export const account = () => who

/** The server says explicitly it is not allowed: look at code, not the status code (the website's CDN rewrites 403 and 404) */
export class ApiError extends Error {
  constructor(code, body, retryAfter) {
    super(code)
    this.code = code
    this.body = body
    this.retryAfter = retryAfter
  }
}
/** Not connected: offline, timeout, or an intermediate machine answered with a page that is not ours */
export class NetError extends Error {}
/** The person changed: what was to be done this time was not done and will not be done */
export class Switched extends Error {}

/** Store the session obtained from login */
export function take(session, id) {
  access = session.access_token
  expires = Date.parse(session.access_expires_at)
  who = id
}
function drop() {
  const had = access !== null
  access = null
  if (had) onSignedOut()
}

/** The account was deleted: this page is treated as never logged in, and anyone may log in again */
export function leave() {
  drop()
  who = null
}

/** How long one request waits at most; the one hanging for new messages is waited on by the server itself for 25 seconds */
const HANG_MAX = 20_000
const WAIT_MAX = 45_000
async function raw(method, path, { body, file, name, clientId, signal, bearer } = {}) {
  // Which language this page is in (may be specified by ?lang=, different from the browser's): the clone says its fixed lines in it
  const headers = { 'X-Lang': document.documentElement.lang || 'en' }
  if (method !== 'GET') headers['X-CouchShip-Web'] = '1'
  if (bearer && access) headers.Authorization = `Bearer ${access}`
  if (file) {
    headers['Content-Type'] = 'application/octet-stream'
    headers['X-File-Name'] = encodeURIComponent(name)
    headers['X-Client-Id'] = clientId
  } else if (body !== undefined) headers['Content-Type'] = 'application/json'
  // When the network drops uncleanly a request can hang, neither succeeding nor failing: after the deadline count it as not connected so it can be retried. File uploads and downloads depend on network speed, so no deadline
  const stop = new AbortController()
  if (signal?.aborted) stop.abort()
  signal?.addEventListener('abort', () => stop.abort(), { signal: stop.signal })
  if (!path.includes('/files')) setTimeout(() => stop.abort(), /[?&]wait=[1-9]/.test(path) ? WAIT_MAX : HANG_MAX)
  try {
    return await fetch(`/w/api${path}`, {
      method,
      headers,
      body: file ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: stop.signal,
      credentials: 'same-origin',
      redirect: 'error',
    })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new NetError(String(e))
  }
}
async function read(r) {
  if (r.status === 204) return null
  const json = await r.json().catch(() => null)
  if (r.ok) {
    if (json === null) throw new NetError('not json')
    return json
  }
  const code = json?.error?.code
  if (!code || code === 'internal') throw new NetError(`http ${r.status}`)
  throw new ApiError(code, json, Number(r.headers.get('Retry-After')) || 0)
}

/** Exchange the cookie for a new access token. If it cannot be exchanged the user is not logged in, return false; offline errors are still thrown and not treated as logout; throw Switched if the person changed. */
export function refresh() {
  refreshing ??= raw('POST', '/session/refresh', { body: {} })
    .then(read)
    .then(
      (b) => {
        const before = who
        take(b.session, b.account.id)
        if (before === null || before === who) return true
        onSwitched()
        throw new Switched()
      },
      (e) => {
        if (!(e instanceof ApiError) || e.code === 'rate_limited') throw e
        drop()
        return false
      },
    )
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

/** Endpoints that need login. Refresh the token first if it is about to expire; if the server says not logged in, refresh once and retry. */
async function authed(send) {
  if (access && Date.now() > expires - 60_000) await refresh()
  const r = await send()
  if (r.status !== 401) return r
  if (access === null || !(await refresh())) return r
  return send()
}
export async function call(method, path, opts = {}) {
  try {
    return await read(await authed(() => raw(method, path, { ...opts, bearer: true })))
  } catch (e) {
    if (e instanceof ApiError && e.code === 'unauthenticated') drop()
    throw e
  }
}
/** Endpoints that need no login */
export const open = async (method, path, body) => read(await raw(method, path, { body }))

/** Files and images: they need the token, so they are fetched and turned into a blob */
export async function blob(id) {
  const r = await authed(() => raw('GET', `/files/${encodeURIComponent(id)}`, { bearer: true }))
  if (!r.ok) await read(r)
  return r.blob()
}
