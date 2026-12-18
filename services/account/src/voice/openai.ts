// OpenAI-compatible whole-recording transcription (POST {base}/audio/transcriptions, multipart: file, model).
// For self-hosted servers that want another provider: OpenAI itself, any service compatible with this endpoint, or a self-deployed Whisper service (such as faster-whisper-server) all connect this way.
// The official server does not use it; this path has not been tested against a real service.
import { ProviderError, type TranscribeInput, type TranscribeResult, type VoiceProvider } from './provider.ts'

export interface OpenAiCompatOptions {
  /** Up to /v1, e.g. https://api.openai.com/v1 */
  baseUrl: string
  apiKey?: string
  model: string
  displayName?: string
  fetch?: typeof fetch
}

export class OpenAiCompatProvider implements VoiceProvider {
  displayName: string
  private f: typeof fetch
  private opts: OpenAiCompatOptions
  constructor(opts: OpenAiCompatOptions) {
    this.opts = opts
    this.displayName = opts.displayName ?? 'OpenAI'
    this.f = opts.fetch ?? fetch
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(input.audio)], { type: 'audio/mp4' }), 'voice.m4a')
    form.append('model', this.opts.model)
    form.append('response_format', 'json')
    const headers: Record<string, string> = {}
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`
    let res: Response
    try {
      res = await this.f(`${this.opts.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`, {
        method: 'POST',
        headers,
        body: form,
        signal: input.signal,
      })
    } catch (e) {
      throw new ProviderError(input.signal.aborted ? 'timeout' : `cannot reach the speech service (${(e as Error).name})`)
    }
    const body = await res.text()
    if (!res.ok) throw new ProviderError(`speech service returned ${res.status}`)
    let text = ''
    try {
      const j = JSON.parse(body)
      text = typeof j?.text === 'string' ? j.text : ''
    } catch {
      throw new ProviderError('speech service did not return JSON')
    }
    return { text: text.trim() }
  }
}
