// The "computer" as seen by the sync scenario tests (tests only, the app does not reference it):
// scenario tests deal with the computer only through this interface: say what happened on the computer side, look at what the computer shows from outside,
// and never touch the computer's internal ledger. That way the same set of scenarios can first run against the fake computer (fakePc.ts) and then against the Rust core.
// The interface is all async: the Rust core is another process, and messages and commands go through a pipe.

import { FakePc } from './fakePc.ts'
import type { AutoState, Card, DailyBatch, DailyRecap, Project, Task, TaskDetail, TaskDiff } from './ledger.ts'
import type { Me, Peer } from './wire.ts'

/**
 * Computer features the scenarios use, grouped by batch.
 * For a computer that has not reached that batch yet, scenarios using the feature are skipped (not counted as passed).
 */
export type PcFeature =
  | 'sync' // batch 1: ledger, catch-up, heartbeat, acknowledgement and dedup, permission cards and single-choice question cards, speech, stop, detail
  | 'new' // batch 2: task.new
  | 'daily' // batch 2: daily suggestions moved into the core
  | 'resume' // batch 2: task.say with resume, calling the window back
  | 'fork' // batch 2
  | 'plan' // batch 2: plan card
  | 'tier' // batch 3: auto-allow tier
  | 'auto' // batch 3: auto-allow, action log
  | 'verify' // batch 3: I have verified it
  | 'diff' // batch 3: changes page, daily.recap
  | 'file' // batch 3: phone sends files

const FEATURE_BATCH: Record<PcFeature, 1 | 2 | 3> = {
  sync: 1,
  new: 2,
  daily: 2,
  resume: 2,
  fork: 2,
  plan: 2,
  tier: 3,
  auto: 3,
  verify: 3,
  diff: 3,
  file: 3,
}

/** The situation set up on the computer. Every item is something that can really appear on a computer (windows and cards reported by the plugin, details read, etc.). */
export type PcState = {
  cards?: Card[]
  tasks?: Task[]
  projects?: Project[]
  details?: Record<string, TaskDetail>
  daily?: DailyBatch | null
  recap?: DailyRecap | null
  diffs?: Record<string, TaskDiff>
  /** Previews of pictures pasted in the conversation: picture id -> base64 (only the fake computer recognizes this). */
  images?: Record<string, string>
  auto?: AutoState
  /** Projects never trusted on the computer: opening a new task replies not_trusted. */
  untrusted?: string[]
  /** Sending files: where the computer fetches chunks from and where received files go (on a real computer, the account service and the project's .phone-inbox/). */
  blobs?: {
    fetch: (blobId: string, index: number) => Promise<Uint8Array | null>
    save: (name: string, data: Uint8Array) => string
  }
}

/** The plaintext of a message sent by the phone and executed by the computer. */
export type HandledMessage = { type: string; [field: string]: unknown }

export interface PcUnderTest {
  /** The relay delivers a message sent by the phone to the computer. */
  receive(raw: string): Promise<void>
  /** Set up the situation on the computer, sending no message (only visible once the phone connects and asks for a full snapshot). */
  given(state: PcState): Promise<void>
  /** The computer sends a heartbeat. */
  heartbeat(): Promise<void>
  /** A new card appears in a window (reported by the plugin), and the computer pushes a delta. */
  cardAppears(card: Card): Promise<void>
  /** The user answers this card on the computer first, and the computer withdraws the card (answered_on_pc). */
  answeredOnPc(cardId: string): Promise<void>
  /** The computer sends the daily suggestions to the phone (the daily-suggestion pipeline produced a new batch). */
  sendDaily(daily: DailyBatch | null): Promise<void>
  /** true: the computer disconnects from the relay (everything received is dropped and not acknowledged); false: reconnect. */
  setDeaf(deaf: boolean): Promise<void>
  /** The computer restarts and the ledger is rebuilt: change epoch, version number restarts from the beginning, state after the rebuild, and push a full snapshot. */
  restartFresh(state: PcState): Promise<void>
  /** The phone messages the computer really executed (dedup and expired ones do not count), in the order received. */
  handled(type: string): Promise<HandledMessage[]>
  /** The computer ledger's current version number. */
  version(): Promise<number>
  /** Cleanup after the test (the Rust core needs its process stopped). */
  close(): Promise<void>
}

export type PcUnderTestOptions = {
  me: Me
  myAgreePub: Uint8Array
  phone: Peer
  topicToPhone: string
  publish: (topic: string, payload: string) => void
  now: () => number
}

/** Which computer to run against: PP_TEST_PC=fake (default, the fake computer) or rust (the Rust core, scripts/rust-pc.ts, first cargo build -p pocketpane-core). */
// This file is also read by the app's type check (it is not .test.ts), and the app has no Node types, so take it from globalThis.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}
export const PC_KIND = env.PP_TEST_PC ?? 'fake'

/** Which batch this computer has reached. */
const PC_BATCH: Record<string, 1 | 2 | 3> = { fake: 3, rust: 1 }
/** When a whole batch is not finished, the items already done. */
// Rust: batches 2 and 3 are all done (diff, file, auto are also on: test-stdio can set up auto-allow records, "you did it",
// and block storage), skipping 0.
const PC_EXTRA: Record<string, PcFeature[]> = { rust: ['plan', 'new', 'daily', 'resume', 'fork', 'verify', 'tier', 'diff', 'file', 'auto'] }

/** The skip for node:test: when this computer has not reached these features, returns the reason for skipping. */
export function needs(...features: PcFeature[]): { skip?: string } {
  const have = PC_BATCH[PC_KIND]
  if (have === undefined) throw new Error(`unknown PP_TEST_PC: ${PC_KIND}`)
  const extra = PC_EXTRA[PC_KIND] ?? []
  const missing = features.filter((f) => FEATURE_BATCH[f] > have && !extra.includes(f))
  return missing.length
    ? { skip: `${PC_KIND} has not reached: ${missing.map((f) => `${f} (batch ${FEATURE_BATCH[f]})`).join(', ')}` }
    : {}
}

export async function createPcUnderTest(o: PcUnderTestOptions): Promise<PcUnderTest> {
  if (PC_KIND === 'fake') return new FakePcUnderTest(o)
  if (PC_KIND === 'rust') {
    // The path is not written as a literal: the app's type check does not follow scripts/ (that needs Node types).
    const path = '../../scripts/rust-pc.ts'
    const m = (await import(path)) as { createRustPc: (o: PcUnderTestOptions) => Promise<PcUnderTest> }
    return m.createRustPc(o)
  }
  throw new Error(`unknown PP_TEST_PC: ${PC_KIND}`)
}

/** The fake computer is plugged into this interface. */
class FakePcUnderTest implements PcUnderTest {
  private pc: FakePc
  constructor(o: PcUnderTestOptions) {
    this.pc = new FakePc(o)
  }
  async receive(raw: string) {
    this.pc.receive('', raw)
  }
  async given(s: PcState) {
    const pc = this.pc
    if (s.cards) pc.cards = [...s.cards]
    if (s.tasks) pc.tasks = [...s.tasks]
    if (s.projects) pc.projects = [...s.projects]
    if (s.details) for (const [k, v] of Object.entries(s.details)) pc.details.set(k, v)
    if (s.daily !== undefined) pc.daily = s.daily
    if (s.recap !== undefined) pc.recap = s.recap
    if (s.diffs) for (const [k, v] of Object.entries(s.diffs)) pc.diffs.set(k, v)
    if (s.images) for (const [k, v] of Object.entries(s.images)) pc.images.set(k, v)
    if (s.auto) pc.auto = s.auto
    if (s.untrusted) pc.untrusted = new Set(s.untrusted)
    if (s.blobs) {
      pc.fetchBlob = s.blobs.fetch
      pc.saveFile = s.blobs.save
    }
  }
  async heartbeat() {
    this.pc.heartbeat()
  }
  async cardAppears(card: Card) {
    this.pc.addCard(card)
  }
  async answeredOnPc(cardId: string) {
    this.pc.answerOnPc(cardId)
  }
  async sendDaily(daily: DailyBatch | null) {
    this.pc.daily = daily
    this.pc.sendDaily()
  }
  async setDeaf(deaf: boolean) {
    this.pc.deaf = deaf
  }
  async restartFresh(s: PcState) {
    const pc = this.pc
    pc.epoch = Math.random().toString(36).slice(2, 10)
    pc.version = 1
    pc.cards = []
    pc.tasks = []
    await this.given(s)
    pc.snapshot()
  }
  async handled(type: string): Promise<HandledMessage[]> {
    return this.pc.executed.filter((m) => m.type === type)
  }
  async version() {
    return this.pc.version
  }
  async close() {}
}
