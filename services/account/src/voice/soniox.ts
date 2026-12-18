// Soniox whole-recording transcription (async file API, not the real-time WebSocket). Official docs https://docs.soniox.com/stt/async/async-transcription
// Flow: upload the file (POST /v1/files) → create a transcription (POST /v1/transcriptions, model stt-async-v6) → poll status → fetch the text → delete the transcription and the file.
// The Soniox async API keeps files and transcriptions until we delete them (auto-deleted after 30 days otherwise), so each is deleted right after transcribing; failed deletions are cleaned up later by sweepLeftovers.
// The docs state that audio and text are not used for training (docs.soniox.com/security-and-privacy), and there is no switch to turn off.
// Temporary keys work only for the real-time WebSocket, not for file transcription, so the key lives only on the server.
import {
  languageHints,
  ProviderError,
  type TranscribeInput,
  type TranscribeResult,
  type VoiceProvider,
} from './provider.ts'

export interface SonioxOptions {
  apiKey: string
  /** Defaults to https://api.soniox.com; for data in the EU, Japan or India use api.eu / api.jp / api.in.soniox.com (enable it in the console first). */
  baseUrl?: string
  model?: string
  fetch?: typeof fetch
  /** Polling interval in milliseconds. Lowered in tests. */
  pollMs?: number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

const DEFAULT_MODEL = 'stt-async-v6'
// The file name carries no user information
const FILE_NAME = 'voice.m4a'

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError('timeout'))
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new ProviderError('timeout'))
      },
      { once: true },
    )
  })

export class SonioxProvider implements VoiceProvider {
  displayName = 'Soniox'
  private base: string
  private model: string
  private f: typeof fetch
  private pollMs: number
  private sleep: (ms: number, signal: AbortSignal) => Promise<void>

  private opts: SonioxOptions

  constructor(opts: SonioxOptions) {
    this.opts = opts
    this.base = (opts.baseUrl ?? 'https://api.soniox.com').replace(/\/+$/, '')
    this.model = opts.model ?? DEFAULT_MODEL
    this.f = opts.fetch ?? fetch
    this.pollMs = opts.pollMs ?? 400
    this.sleep = opts.sleep ?? defaultSleep
  }

  private async call(
    method: string,
    path: string,
    init: { body?: BodyInit; json?: unknown; signal?: AbortSignal } = {},
  ): Promise<any> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.opts.apiKey}` }
    let body = init.body
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(init.json)
    }
    let res: Response
    try {
      res = await this.f(`${this.base}${path}`, { method, headers, body, signal: init.signal })
    } catch (e) {
      throw new ProviderError(init.signal?.aborted ? 'timeout' : `cannot reach Soniox (${(e as Error).name})`)
    }
    if (res.status === 204) return null
    const text = await res.text()
    if (!res.ok) {
      // Record only the status code and error type, not the original error text (some contain content from the request)
      let type = ''
      try {
        type = String(JSON.parse(text)?.error_type ?? '')
      } catch {}
      throw new ProviderError(
        `Soniox ${method} ${path.replace(/[0-9a-f-]{36}/g, '{id}')} returned ${res.status}${type ? ` ${type.slice(0, 40)}` : ''}`,
      )
    }
    try {
      return text ? JSON.parse(text) : null
    } catch {
      throw new ProviderError('Soniox did not return JSON')
    }
  }

  private async remove(path: string): Promise<boolean> {
    try {
      await this.call('DELETE', path, { signal: AbortSignal.timeout(10_000) })
      return true
    } catch (e) {
      // Already gone also counts as deleted
      return /returned 404/.test((e as Error).message)
    }
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(input.audio)], { type: 'audio/mp4' }), FILE_NAME)
    let fileId: string | undefined
    let transcriptionId: string | undefined
    try {
      const file = await this.call('POST', '/v1/files', { body: form, signal: input.signal })
      fileId = typeof file?.id === 'string' ? file.id : undefined
      if (!fileId) throw new ProviderError('Soniox file upload returned no id')
      const created = await this.call('POST', '/v1/transcriptions', {
        json: { model: this.model, file_id: fileId, language_hints: languageHints(input.lang) },
        signal: input.signal,
      })
      transcriptionId = typeof created?.id === 'string' ? created.id : undefined
      if (!transcriptionId) throw new ProviderError('Soniox transcription creation returned no id')
      let audioMs: number | undefined
      for (;;) {
        const st = await this.call('GET', `/v1/transcriptions/${transcriptionId}`, { signal: input.signal })
        const status = String(st?.status ?? '')
        if (status === 'completed') {
          if (Number.isFinite(st?.audio_duration_ms)) audioMs = Number(st.audio_duration_ms)
          break
        }
        // The docs show both spellings: error, failed
        if (status === 'error' || status === 'failed')
          throw new ProviderError(`Soniox transcription failed ${String(st?.error_type ?? '').slice(0, 40)}`)
        await this.sleep(this.pollMs, input.signal)
      }
      const tr = await this.call('GET', `/v1/transcriptions/${transcriptionId}/transcript`, { signal: input.signal })
      const text = typeof tr?.text === 'string' ? tr.text.trim() : ''
      return { text, audioMs }
    } finally {
      // Delete the transcription first, then the file (deleting the file before the transcription ends would make it fail, but by then it is not wanted anyway). Failed deletions are left to sweepLeftovers.
      if (transcriptionId) await this.remove(`/v1/transcriptions/${transcriptionId}`)
      if (fileId) await this.remove(`/v1/files/${fileId}`)
    }
  }

  /**
   * Scheduled cleanup: list the transcriptions and files created on Soniox before cutoffMs (millisecond timestamp) and delete them. Returns how many were deleted.
   * This deletes all old files in this Soniox project, so CouchShip must use a separate Soniox project and key.
   */
  async sweepLeftovers(cutoff: number): Promise<number> {
    let n = 0
    for (const kind of ['transcriptions', 'files'] as const) {
      let cursor: string | null = null
      for (let page = 0; page < 20; page++) {
        const qs: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
        const res: any = await this.call('GET', `/v1/${kind}${qs}`, { signal: AbortSignal.timeout(15_000) })
        const items: any[] = Array.isArray(res?.[kind]) ? res[kind] : []
        for (const it of items) {
          const at = Date.parse(String(it?.created_at ?? ''))
          if (
            typeof it?.id === 'string' &&
            Number.isFinite(at) &&
            at < cutoff &&
            (await this.remove(`/v1/${kind}/${it.id}`))
          )
            n += 1
        }
        cursor = typeof res?.next_page_cursor === 'string' && res.next_page_cursor ? res.next_page_cursor : null
        if (!cursor) break
      }
    }
    return n
  }
}
