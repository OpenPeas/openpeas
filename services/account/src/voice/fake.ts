// Fake speech recognition (only allowed with APP_ENV=development or test; startup-guard.ts refuses to start in production).
// No external network. The result depends on the first bytes of the recording, so the phone dev build and tests can produce various cases:
//   starts with "FAKE:EMPTY" → empty string (no speech heard, VO10)
//   starts with "FAKE:FAIL"  → provider error (VO11)
//   starts with "FAKE:SLOW"  → wait 3 seconds, then return the fixed text
//   starts with "FAKE:TEXT:" → return the text that follows (UTF-8)
//   anything else (a real recording) → a fixed text
import { ProviderError, type TranscribeInput, type TranscribeResult, type VoiceProvider } from './provider.ts'

export const FAKE_TEXT = 'Change the max attempts of relay retry to 3'

export class FakeVoiceProvider implements VoiceProvider {
  displayName = 'Fake STT'
  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    const head = input.audio.subarray(0, 256).toString('utf8')
    if (head.startsWith('FAKE:EMPTY')) return { text: '' }
    if (head.startsWith('FAKE:FAIL')) throw new ProviderError('fake: simulated failure')
    if (head.startsWith('FAKE:SLOW')) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 3000)
        input.signal.addEventListener('abort', () => {
          clearTimeout(t)
          reject(new ProviderError('fake: timeout'))
        })
      })
    }
    if (head.startsWith('FAKE:TEXT:')) return { text: input.audio.toString('utf8').slice('FAKE:TEXT:'.length).trim() }
    return { text: FAKE_TEXT, audioMs: input.durationMs }
  }
}
