// Speech-to-text providers.
// The account service hands the whole recording to the provider in memory and returns the text to the phone; recordings are not written to disk or the database, and the text is not logged.
// Switching providers only changes the implementation here: Soniox (used by the official server), OpenAI-compatible /v1/audio/transcriptions (a self-hosted server can connect another provider or its own deployment),
// and a fake for tests and local development (fake.ts, non-production only).

export interface TranscribeInput {
  audio: Buffer
  /** Recording format. Currently only m4a (AAC). */
  format: 'm4a'
  durationMs: number
  /** The phone's UI language, used only as a hint. */
  lang?: string
  /** For timeouts: give up when time is up, and try to delete what was already uploaded to the provider. */
  signal: AbortSignal
}

export interface TranscribeResult {
  /** The transcribed text with leading and trailing whitespace removed; empty string = no speech heard. */
  text: string
  /** Recording duration computed by the provider (present only if available); used for quota accounting, otherwise the phone's reported value is used. */
  audioMs?: number
}

/** A provider error. message holds only a reason for developers (status code, error code), never the recording or text. */
export class ProviderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderError'
  }
}

export interface VoiceProvider {
  /** Human-readable name, filled into VO12 "what you say is sent to {provider} to be turned into text". */
  displayName: string
  transcribe(input: TranscribeInput): Promise<TranscribeResult>
  /** Scheduled cleanup (sweep.ts): delete recordings and transcripts the provider still holds from a failed deletion. Providers with no such thing do not implement it. */
  sweepLeftovers?(cutoffMs: number): Promise<number>
}

/** Phone UI language → recognition hint. A Chinese UI also mixes in English, so en is always included. */
export function languageHints(lang: string | undefined): string[] {
  const base = (lang ?? '').slice(0, 2).toLowerCase()
  const known = ['zh', 'en', 'ja', 'ko', 'fr', 'es']
  if (!known.includes(base)) return ['zh', 'en']
  return base === 'en' ? ['en', 'zh'] : [base, 'en']
}
