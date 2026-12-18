// Sync scenario tests plugged into the Rust core: start a `couchship-core test-stdio` process,
// each API call is one line of JSON commands, and the core replies with one line: the envelope to send to the phone for this step, and the values wanted.
// The core uses the test's clock (every command carries now), and the plugin uses the stand-ins in the core (answers taken at once, speech delivered, stops stopped).
// For tests only (PP_TEST_PC=rust); the app does not reference it.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Card, DailyBatch } from '../src/sync/ledger.ts'
import type { HandledMessage, PcState, PcUnderTest, PcUnderTestOptions } from '../src/sync/pcUnderTest.ts'

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')

/** The core program: PP_RUST_CORE, or the one built by cargo build in the repo. */
function corePath(): string {
  const p = process.env.PP_RUST_CORE ?? new URL('../../../target/debug/couchship-core', import.meta.url).pathname
  if (!existsSync(p)) throw new Error(`no Rust core ${p}: run cargo build -p pocketpane-core first`)
  return p
}

export async function createRustPc(o: PcUnderTestOptions): Promise<PcUnderTest> {
  const pc = new RustPc(o)
  await pc.call('init', {
    me: { id: o.me.id, agree_priv: b64(o.me.agreePriv) },
    phone: { id: o.phone.id, agree_pub: b64(o.phone.agreePub) },
  })
  return pc
}

class RustPc implements PcUnderTest {
  private child
  private waiting: ((line: string) => void)[] = []
  private deaf = false
  private o: PcUnderTestOptions
  /** Block storage set up by the test (file sending): when the core wants the chunks of a file, the answer says files, and this fetches them and hands them back. */
  private blobs: PcState['blobs']

  constructor(o: PcUnderTestOptions) {
    this.o = o
    this.child = spawn(corePath(), ['test-stdio'], { stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface({ input: this.child.stdout }).on('line', (l) => this.waiting.shift()?.(l))
    this.idle()
  }

  // In tests many "computers" are never closed explicitly: when idle, do not let this process hold up the test process from exiting; only hold it while a command is waiting.
  private idle() {
    this.child.unref()
    ;(this.child.stdout as unknown as { unref(): void }).unref()
    ;(this.child.stdin as unknown as { unref(): void }).unref()
  }
  private busy() {
    this.child.ref()
    ;(this.child.stdout as unknown as { ref(): void }).ref()
    ;(this.child.stdin as unknown as { ref(): void }).ref()
  }

  async call(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
    this.busy()
    const line = await new Promise<string>((resolve) => {
      this.waiting.push(resolve)
      this.child.stdin.write(`${JSON.stringify({ op, now: this.o.now(), ...args })}\n`)
    })
    if (!this.waiting.length) this.idle()
    const r = JSON.parse(line) as {
      out?: string[]
      value?: unknown
      error?: string
      files?: { blob_id: string; parts: number }[]
    }
    if (r.error) throw new Error(`Rust core: ${r.error}`)
    for (const p of r.out ?? []) this.o.publish(this.o.topicToPhone, p)
    // The core receives task.file: fetch all chunks from the test's block storage and hand them over; it decrypts, checks and stores them; what it stores is handed to the test's save.
    for (const f of r.files ?? []) {
      const blobs = this.blobs
      if (!blobs) continue
      const parts: (string | null)[] = []
      for (let i = 0; i < f.parts; i++) {
        const d = await blobs.fetch(f.blob_id, i)
        parts.push(d ? b64(d) : null)
      }
      const saved = (await this.call('file_parts', { blob_id: f.blob_id, parts })) as { name: string; data: string } | null
      if (saved) blobs.save(saved.name, new Uint8Array(Buffer.from(saved.data, 'base64')))
    }
    return r.value
  }

  async receive(raw: string) {
    if (this.deaf) return
    await this.call('receive', { raw })
  }
  async given(state: PcState) {
    // Functions cannot pass through the pipe: the block storage stays on this side, and the core is only told it exists.
    if (state.blobs) this.blobs = state.blobs
    await this.call('given', { state: { ...state, blobs: state.blobs ? true : undefined } })
  }
  async heartbeat() {
    await this.call('heartbeat')
  }
  async cardAppears(card: Card) {
    await this.call('card_appears', { card })
  }
  async answeredOnPc(cardId: string) {
    await this.call('answered_on_pc', { card_id: cardId })
  }
  async sendDaily(daily: DailyBatch | null) {
    if (daily) await this.call('send_daily', { daily })
  }
  async setDeaf(deaf: boolean) {
    this.deaf = deaf
  }
  async restartFresh(state: PcState) {
    await this.call('restart_fresh', { state })
  }
  async handled(type: string) {
    return (await this.call('handled', { type })) as HandledMessage[]
  }
  async version() {
    return (await this.call('version')) as number
  }
  async close() {
    this.child.stdin.end()
  }
}
