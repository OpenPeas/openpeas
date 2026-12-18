// BE-09: the step that fetches Apple's and Google's official key sets must limit response size and time.
// A temporary local HTTP server simulates various abnormal responses; no outside network is used.
// The production defaultJwksFetch is makeJwksFetch(5 s, 64 KB); small timeouts are used here to run fast.
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import * as idp from '../src/auth/idp.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => void
let server: Server
let base = ''
let handler: Handler = (_req, res) => res.end()
let sentBytes = 0

before(async () => {
  server = createServer((req, res) => handler(req, res))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(async () => {
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

type Fetch = (url: string) => Promise<{ status: number; cacheControl: string | null; body: string }>
function make(timeoutMs: number, maxBytes: number): Fetch {
  const f = (idp as Record<string, unknown>).makeJwksFetch as
    | ((o: { timeoutMs: number; maxBytes: number }) => Fetch)
    | undefined
  assert.ok(f, 'idp.ts should export makeJwksFetch({ timeoutMs, maxBytes })')
  return f({ timeoutMs, maxBytes })
}

async function rejectsWithin(p: Promise<unknown>, ms: number, name: string) {
  const t0 = Date.now()
  await assert.rejects(p, name)
  const took = Date.now() - t0
  assert.ok(took < ms, `${name}: failed after ${took} ms, should be within ${ms} ms`)
}

// Writes forever without a length: reading should stop at the cap and fail, not read until timeout, and certainly not buffer it all in memory
function endless(): Handler {
  return (_req, res) => {
    sentBytes = 0
    res.writeHead(200, { 'content-type': 'application/json' })
    const chunk = Buffer.alloc(16 * 1024, 'a')
    const pump = () => {
      while (!res.destroyed && res.write(chunk)) sentBytes += chunk.length
      if (!res.destroyed) res.once('drain', pump)
    }
    pump()
  }
}

test('BE-09 key fetch size limit: the production defaultJwksFetch stops at the 64 KB cap on an endless response, without waiting for the timeout', async () => {
  handler = endless()
  await rejectsWithin(idp.defaultJwksFetch(`${base}/endless`), 2000, 'endless write')
})

// Key set body of exactly n bytes (valid JSON)
function bodyOf(n: number): string {
  const head = '{"keys":[],"pad":"'
  const tail = '"}'
  return head + 'a'.repeat(n - head.length - tail.length) + tail
}

test('BE-09 key fetch size limit: the defaultJwksFetch cap is exactly 64 KB (65536 bytes works, 65537 fails; same with or without Content-Length)', async () => {
  for (const [n, ok] of [
    [64 * 1024, true],
    [64 * 1024 + 1, false],
  ] as const) {
    const body = bodyOf(n)
    assert.equal(Buffer.byteLength(body), n)
    // With Content-Length (a single res.end adds it automatically)
    handler = (_req, res) => res.end(body)
    // Without Content-Length: written in chunks
    const chunked: Handler = (_req, res) => {
      res.writeHead(200)
      for (let i = 0; i < body.length; i += 4096) res.write(body.slice(i, i + 4096))
      res.end()
    }
    for (const [name, h] of [
      ['with Content-Length', handler],
      ['chunked', chunked],
    ] as const) {
      handler = h
      const p = idp.defaultJwksFetch(`${base}/size-${n}`)
      if (ok) assert.equal((await p).body, body, `${n} bytes ${name}`)
      else await assert.rejects(p, `${n} bytes ${name}`)
    }
  }
})

test('BE-09 key fetch time limit: the defaultJwksFetch timeout is 5 seconds (no response at all fails between 4.5 and 6 seconds)', async () => {
  handler = () => {}
  const t0 = Date.now()
  await assert.rejects(idp.defaultJwksFetch(`${base}/silent-default`))
  const took = Date.now() - t0
  assert.ok(took >= 4500 && took < 6000, `failed after ${took} ms, should be around 5 seconds`)
})

test('BE-09 key fetch size limit: a Content-Length over the cap is not read; with no length it stops at the cap; counted in bytes, not characters', async () => {
  const f = make(2000, 1024)
  handler = (_req, res) => {
    res.writeHead(200, { 'content-length': String(10 * 1024 * 1024) })
    res.write('{')
  }
  await rejectsWithin(f(`${base}/big`), 1000, 'Content-Length too large')

  handler = endless()
  await rejectsWithin(f(`${base}/endless`), 1000, 'no length')
  assert.ok(sentBytes < 8 * 1024 * 1024, `it should disconnect at the cap, the other side had already written ${sentBytes} bytes`)

  // 600 CJK characters = 1800 bytes, over the 1024-byte cap (only just over six hundred by character count).
  // Written in chunks without Content-Length, taking the count-while-reading path
  const multi = JSON.stringify({ keys: [], x: '钥'.repeat(600) }) // zh-ok: multibyte characters to test byte counting
  assert.ok(multi.length < 1024 && Buffer.byteLength(multi) > 1024)
  handler = (_req, res) => {
    res.writeHead(200)
    for (let i = 0; i < multi.length; i += 100) res.write(multi.slice(i, i + 100))
    res.end()
  }
  await assert.rejects(f(`${base}/multibyte`))
  // Control: also written in chunks, with a byte count within the cap, it can be fetched
  const small = JSON.stringify({ keys: [], x: '钥'.repeat(300) }) // zh-ok: multibyte characters to test byte counting
  assert.ok(Buffer.byteLength(small) < 1024)
  handler = (_req, res) => {
    res.writeHead(200)
    for (let i = 0; i < small.length; i += 100) res.write(small.slice(i, i + 100))
    res.end()
  }
  assert.equal((await f(`${base}/multibyte-ok`)).body, small)

  // Exactly within the cap: returns as usual
  const body = JSON.stringify({ keys: [] })
  handler = (_req, res) => {
    res.writeHead(200, { 'cache-control': 'public, max-age=600' })
    res.end(body)
  }
  assert.deepEqual(await f(`${base}/ok`), { status: 200, cacheControl: 'public, max-age=600', body })
})

test('BE-09 key fetch time limit: no response, headers without a body, and a body that stops halfway all fail after the timeout', async () => {
  const f = make(300, 64 * 1024)
  handler = () => {}
  await rejectsWithin(f(`${base}/silent`), 1500, 'no response')
  handler = (_req, res) => {
    res.writeHead(200)
    res.flushHeaders()
  }
  await rejectsWithin(f(`${base}/headers-only`), 1500, 'headers only')
  handler = (_req, res) => {
    res.writeHead(200)
    res.write('{"keys":[')
  }
  await rejectsWithin(f(`${base}/half`), 1500, 'stops halfway')
})

test('BE-09 key fetch does not follow redirects: the official address redirected elsewhere (where a valid key set lives) also fails', async () => {
  const keys = JSON.stringify({ keys: [] })
  const seen: string[] = []
  handler = (req, res) => {
    seen.push(req.url ?? '')
    if (req.url === '/redirect') {
      res.writeHead(302, { location: `${base}/ok` })
      res.end()
    } else res.end(keys)
  }
  // Control: the redirect target itself can be fetched
  assert.equal((await idp.defaultJwksFetch(`${base}/ok`)).body, keys)
  seen.length = 0
  for (const f of [make(1000, 64 * 1024), idp.defaultJwksFetch]) {
    await assert.rejects(f(`${base}/redirect`))
  }
  assert.deepEqual(seen, ['/redirect', '/redirect'], 'must not fetch the redirect target')
})
