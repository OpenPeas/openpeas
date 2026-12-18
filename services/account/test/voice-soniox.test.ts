// Request formats of the two integrations, Soniox and OpenAI-compatible (no outside network, a fake fetch is used):
// whole-file API (upload file -> create transcription -> poll -> fetch text), model stt-async-v6, with language hints; the provider-side transcription and file are deleted whether it succeeds or fails;
// error messages never carry the provider’s raw reply; they are deleted on timeout too.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OpenAiCompatProvider } from '../src/voice/openai.ts'
import { languageHints, ProviderError } from '../src/voice/provider.ts'
import { SonioxProvider } from '../src/voice/soniox.ts'

const FID = '11111111-1111-1111-1111-111111111111'
const TID = '22222222-2222-2222-2222-222222222222'
type Call = { method: string; url: string; auth?: string; json?: any; form?: FormData }

function fakeSoniox(
  script: { createStatus?: number; statuses?: string[]; transcriptText?: string; hang?: boolean } = {},
) {
  const calls: Call[] = []
  const statuses = [...(script.statuses ?? ['queued', 'processing', 'completed'])]
  const f = (async (url: string, init: any) => {
    const u = new URL(url)
    const c: Call = { method: init.method, url: u.pathname + u.search, auth: init.headers?.authorization }
    if (typeof init.body === 'string') c.json = JSON.parse(init.body)
    if (init.body instanceof FormData) c.form = init.body
    calls.push(c)
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    if (u.pathname === '/v1/files' && init.method === 'POST') return json(201, { id: FID })
    if (u.pathname === '/v1/transcriptions' && init.method === 'POST') {
      if (script.createStatus)
        return json(script.createStatus, { error_type: 'invalid_request', error_message: 'secret user content leak-me' })
      return json(201, { id: TID, status: 'queued' })
    }
    if (u.pathname === `/v1/transcriptions/${TID}`) {
      if (script.hang) {
        return new Promise((_, reject) =>
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
        )
      }
      const s = statuses.length > 1 ? statuses.shift()! : statuses[0]
      return json(200, {
        id: TID,
        status: s,
        audio_duration_ms: s === 'completed' ? 7804 : null,
        error_type: s === 'error' ? 'audio_decode_error' : null,
      })
    }
    if (u.pathname === `/v1/transcriptions/${TID}/transcript`)
      return json(200, { id: TID, text: `  ${script.transcriptText ?? 'Hello world'}  `, tokens: [] })
    return json(404, { error_type: 'not_found' })
  }) as unknown as typeof fetch
  return { calls, f }
}
const noSleep = async () => {}
const input = (signal = AbortSignal.timeout(5000)) => ({
  audio: Buffer.from('m4a-bytes'),
  format: 'm4a' as const,
  durationMs: 7800,
  lang: 'zh',
  signal,
})

test('SX1 whole-file API: upload the file, create the transcription (stt-async-v6, zh+en hint), poll until completed, fetch the text, delete the transcription then the file', async () => {
  const { calls, f } = fakeSoniox()
  const p = new SonioxProvider({ apiKey: 'k-test', fetch: f, sleep: noSleep })
  const out = await p.transcribe(input())
  assert.deepEqual(out, { text: 'Hello world', audioMs: 7804 })
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      'POST /v1/files',
      'POST /v1/transcriptions',
      `GET /v1/transcriptions/${TID}`,
      `GET /v1/transcriptions/${TID}`,
      `GET /v1/transcriptions/${TID}`,
      `GET /v1/transcriptions/${TID}/transcript`,
      `DELETE /v1/transcriptions/${TID}`,
      `DELETE /v1/files/${FID}`,
    ],
  )
  assert.ok(calls.every((c) => c.auth === 'Bearer k-test'))
  assert.deepEqual(calls[1].json, { model: 'stt-async-v6', file_id: FID, language_hints: ['zh', 'en'] })
  const file = calls[0].form!.get('file') as File
  assert.equal(file.name, 'voice.m4a')
  assert.equal(Buffer.from(await file.arrayBuffer()).toString(), 'm4a-bytes')
})

test('SX2 creating the transcription fails: ProviderError carries only the status code and error type, not the provider’s raw reply; the uploaded file is still deleted', async () => {
  const { calls, f } = fakeSoniox({ createStatus: 400 })
  const p = new SonioxProvider({ apiKey: 'k', fetch: f, sleep: noSleep })
  await assert.rejects(
    p.transcribe(input()),
    (e: Error) => e instanceof ProviderError && /400 invalid_request/.test(e.message) && !e.message.includes('leak-me'),
  )
  assert.equal(calls.at(-1)!.method + ' ' + calls.at(-1)!.url, `DELETE /v1/files/${FID}`)
})

test('SX3 transcription fails (both the error and failed spellings): raises an error and deletes the transcription and file', async () => {
  for (const s of ['error', 'failed']) {
    const { calls, f } = fakeSoniox({ statuses: [s] })
    const p = new SonioxProvider({ apiKey: 'k', fetch: f, sleep: noSleep })
    await assert.rejects(p.transcribe(input()), ProviderError)
    assert.deepEqual(
      calls.slice(-2).map((c) => c.method),
      ['DELETE', 'DELETE'],
    )
  }
})

test('SX4 timeout: give up and delete the provider-side transcription and file', async () => {
  const { calls, f } = fakeSoniox({ hang: true })
  const p = new SonioxProvider({ apiKey: 'k', fetch: f, sleep: noSleep })
  await assert.rejects(
    p.transcribe(input(AbortSignal.timeout(50))),
    (e: Error) => e instanceof ProviderError && /timeout/.test(e.message),
  )
  assert.deepEqual(
    calls.slice(-2).map((c) => `${c.method} ${c.url}`),
    [`DELETE /v1/transcriptions/${TID}`, `DELETE /v1/files/${FID}`],
  )
})

test('SX5 the regional endpoint and the model can be changed (self-hosted or data kept in the EU)', async () => {
  const urls: string[] = []
  const { f } = fakeSoniox()
  const wrapped = ((url: string, init: any) => (urls.push(url), f(url, init))) as typeof fetch
  await new SonioxProvider({
    apiKey: 'k',
    baseUrl: 'https://api.eu.soniox.com/',
    model: 'stt-async-v7',
    fetch: wrapped,
    sleep: noSleep,
  }).transcribe(input())
  assert.ok(urls.every((u) => u.startsWith('https://api.eu.soniox.com/v1/')))
})

test('SX6 catch-up deletion: only transcriptions and files created before the cutoff are deleted, across pages', async () => {
  const deleted: string[] = []
  const old = '2026-11-01T00:00:00Z'
  const fresh = '2026-11-12T12:00:00Z'
  const f = (async (url: string, init: any) => {
    const u = new URL(url)
    if (init.method === 'DELETE') return (deleted.push(u.pathname), new Response(null, { status: 204 }))
    const page2 = u.searchParams.get('cursor') === 'c2'
    if (u.pathname === '/v1/transcriptions')
      return new Response(
        JSON.stringify(
          page2
            ? { transcriptions: [{ id: 't-old-2', created_at: old }], next_page_cursor: null }
            : {
                transcriptions: [
                  { id: 't-old', created_at: old },
                  { id: 't-new', created_at: fresh },
                ],
                next_page_cursor: 'c2',
              },
        ),
      )
    return new Response(
      JSON.stringify({
        files: [
          { id: 'f-old', created_at: old },
          { id: 'f-new', created_at: fresh },
        ],
        next_page_cursor: null,
      }),
    )
  }) as unknown as typeof fetch
  const n = await new SonioxProvider({ apiKey: 'k', fetch: f }).sweepLeftovers(Date.parse('2026-11-12T00:00:00Z'))
  assert.equal(n, 3)
  assert.deepEqual(deleted, ['/v1/transcriptions/t-old', '/v1/transcriptions/t-old-2', '/v1/files/f-old'])
})

test('SX7 OpenAI-compatible: POST {base}/audio/transcriptions, multipart with file and model, returns text', async () => {
  let seen: { url: string; auth?: string; model?: unknown } = { url: '' }
  const f = (async (url: string, init: any) => {
    seen = { url, auth: init.headers?.authorization, model: (init.body as FormData).get('model') }
    return new Response(JSON.stringify({ text: ' Hello ' }))
  }) as unknown as typeof fetch
  const out = await new OpenAiCompatProvider({
    baseUrl: 'https://stt.example.com/v1/',
    apiKey: 'k2',
    model: 'whisper-1',
    displayName: 'Self-hosted Whisper',
    fetch: f,
  }).transcribe(input())
  assert.deepEqual(out, { text: 'Hello' })
  assert.deepEqual(seen, {
    url: 'https://stt.example.com/v1/audio/transcriptions',
    auth: 'Bearer k2',
    model: 'whisper-1',
  })
  const bad = (async () => new Response('{"error":"secret"}', { status: 500 })) as unknown as typeof fetch
  await assert.rejects(
    new OpenAiCompatProvider({ baseUrl: 'https://x/v1', model: 'm', fetch: bad }).transcribe(input()),
    (e: Error) => e.message === 'speech service returned 500',
  )
})

test('SX8 language hints: the UI language comes first and English is always included; unknown ones fall back to Chinese plus English', () => {
  assert.deepEqual(languageHints('zh'), ['zh', 'en'])
  assert.deepEqual(languageHints('en'), ['en', 'zh'])
  assert.deepEqual(languageHints('ja'), ['ja', 'en'])
  assert.deepEqual(languageHints(undefined), ['zh', 'en'])
  assert.deepEqual(languageHints('de'), ['zh', 'en'])
})
