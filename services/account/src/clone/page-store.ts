// Where pages built by the clone are stored (S6b; architecture-people 10.6, 15.5). Two options, pick one:
// - S3 (official environment, MADE_PAGES_BUCKET): stored in a bucket and served straight from the CDN on a separate domain, so pages open even if the account service is down.
//   Containers on the machine cannot get the machine identity; the host writes temporary credentials into MADE_PAGES_CREDS_DIR on a schedule (three files: key, secret, token; same as deploy/aws/s3-creds.sh).
// - Local directory (self-hosted, MADE_PAGES_DIR): the account service serves pages itself on the MADE_PAGES_ORIGIN domain (GET /p/:slug in pages.ts).
// No AWS library: only put, get and delete are needed, so requests are signed by hand (SigV4).
import { createHash, createHmac } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PAGE_CACHE } from './page-shell.ts'

/** live: still open, auto-deleted from the bucket after 32 days (backstop); gone: the page after it has been taken down */
export type Tag = 'live' | 'gone'
export interface PageStore {
  /** Served by the account service itself (local directory): the taken-down page is rendered on demand, nothing to store */
  serves: boolean
  put(key: string, body: Buffer, type: string, tag: Tag): Promise<void>
  get(key: string): Promise<Buffer | null>
  del(key: string): Promise<void>
  /** Old files with no record (cleaned only for the local directory; in the bucket they expire automatically) */
  strays(olderThanMs: number): Promise<string[]>
  /** Is there room for this many bytes: the local directory must keep minFree bytes spare, the bucket does not care */
  room(bytes: number, minFree: number): Promise<boolean>
}

/**
 * v/{32 chars}: one wrapped full-page version (a new one per version, not public); s/{32 chars}: that version's screenshot (not public);
 * p/{32 chars}: the page as seen from outside, only exists in the bucket (the CDN serves it by URL), the local directory renders it on demand; gone: the page that has no owner card
 */
const KEY = /^(?:[pvs]\/[a-f0-9]{32}|gone)$/
const checked = (key: string): string => {
  if (!KEY.test(key)) throw new Error('Invalid page key format')
  return key
}

export class DirStore implements PageStore {
  serves = true
  dir: string
  constructor(dir: string) {
    this.dir = dir
  }
  file(key: string) {
    return path.join(this.dir, checked(key))
  }
  async put(key: string, body: Buffer) {
    const f = this.file(key)
    await mkdir(path.dirname(f), { recursive: true, mode: 0o700 })
    // Write next to it, then rename: someone viewing never gets a half-written file
    await writeFile(`${f}.tmp`, body, { mode: 0o600 })
    await rename(`${f}.tmp`, f)
  }
  async get(key: string) {
    return readFile(this.file(key)).catch((e) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
  }
  async del(key: string) {
    await rm(this.file(key), { force: true })
  }
  async strays(olderThanMs: number) {
    const out: string[] = []
    for (const d of ['v', 's'])
      for (const n of await readdir(path.join(this.dir, d)).catch(() => [] as string[])) {
        const s = await stat(path.join(this.dir, d, n)).catch(() => null)
        if (s && s.mtimeMs < olderThanMs) {
          if (KEY.test(`${d}/${n}`)) out.push(`${d}/${n}`)
          else await rm(path.join(this.dir, d, n), { force: true })
        }
      }
    return out
  }
  async room(bytes: number, minFree: number) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const fs = await statfs(this.dir)
    return Number(fs.bavail) * Number(fs.bsize) - bytes >= minFree
  }
}

export interface S3Config {
  bucket: string
  region: string
  /** Other S3-compatible services: https://host (path style). Unset means AWS */
  endpoint?: string
  credsDir: string
}
interface Creds {
  key: string
  secret: string
  token: string
}
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const mac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest()

/** S3 request signing (SigV4). All header names are lowercase; returns the authorization to add */
export function signS3(o: {
  method: string
  path: string
  headers: Record<string, string>
  region: string
  creds: Pick<Creds, 'key' | 'secret'>
}): string {
  const names = Object.keys(o.headers).sort()
  const at = o.headers['x-amz-date']
  const scope = `${at.slice(0, 8)}/${o.region}/s3/aws4_request`
  const canonical = [
    o.method,
    o.path,
    '',
    ...names.map((n) => `${n}:${o.headers[n].trim()}`),
    '',
    names.join(';'),
    o.headers['x-amz-content-sha256'],
  ].join('\n')
  const key = ['s3', 'aws4_request'].reduce<Buffer>((k, p) => mac(k, p), mac(mac(`AWS4${o.creds.secret}`, at.slice(0, 8)), o.region))
  const sig = mac(key, ['AWS4-HMAC-SHA256', at, scope, sha(canonical)].join('\n')).toString('hex')
  return `AWS4-HMAC-SHA256 Credential=${o.creds.key}/${scope},SignedHeaders=${names.join(';')},Signature=${sig}`
}

const S3_TIMEOUT_MS = 15_000
export class S3Store implements PageStore {
  serves = false
  cfg: S3Config
  constructor(cfg: S3Config) {
    this.cfg = cfg
  }
  private async creds(): Promise<Creds> {
    const read = (n: string) => readFile(path.join(this.cfg.credsDir, n), 'utf8').then((s) => s.trim())
    return { key: await read('key'), secret: await read('secret'), token: await read('token').catch(() => '') }
  }
  private async call(method: string, key: string, body?: Buffer, extra: Record<string, string> = {}): Promise<Response> {
    const { bucket, region, endpoint } = this.cfg
    const base = new URL(endpoint ? `${endpoint}/${bucket}/` : `https://${bucket}.s3.${region}.amazonaws.com/`)
    const url = new URL(checked(key), base)
    const creds = await this.creds()
    const headers: Record<string, string> = {
      ...extra,
      host: url.host,
      'x-amz-content-sha256': sha(body ?? ''),
      'x-amz-date': new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''),
      ...(creds.token ? { 'x-amz-security-token': creds.token } : {}),
    }
    const authorization = signS3({ method, path: url.pathname, headers, region, creds })
    const { host: _, ...send } = headers
    const r = await fetch(url, {
      method,
      headers: { ...send, authorization },
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.timeout(S3_TIMEOUT_MS),
      redirect: 'error',
    })
    if (r.ok || r.status === 404) return r
    await r.body?.cancel()
    throw new Error(`S3 ${method} returned ${r.status}`) // do not include the response body: it contains the bucket name and key id
  }
  async put(key: string, body: Buffer, type: string, tag: Tag) {
    const r = await this.call('PUT', key, body, {
      'content-type': type,
      'cache-control': PAGE_CACHE,
      'x-amz-tagging': `state=${tag}`,
    })
    await r.body?.cancel()
    if (!r.ok) throw new Error(`S3 PUT returned ${r.status}`)
  }
  async get(key: string) {
    const r = await this.call('GET', key)
    if (r.status === 404) {
      await r.body?.cancel()
      return null
    }
    return Buffer.from(await r.arrayBuffer())
  }
  async del(key: string) {
    await (await this.call('DELETE', key)).body?.cancel()
  }
  async strays() {
    return []
  }
  async room() {
    return true
  }
}
