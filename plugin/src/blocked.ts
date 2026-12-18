// A step auto mode refused, asked about by the window once the turn is over (Claude Code 2.1.345,
// seen 2026-12-12): when the last call of a turn was refused, the window puts up its permission
// dialog for that call after the turn ends. No `PermissionRequest` hook runs for it, so the phone
// only knew that the window waits ("this question did not go through CouchShip") and the person could not go on.
//
// `classic.PermissionDenied` does tell of the refusal. This keeps the last one; if nothing was
// called after it when the turn ends, the core is told of it as a permission left to the window
// (`POST /v1/cards/{id}/left`), so the phone shows what is asked. The core shows the card only while
// `claude agents` says the window waits: a Claude Code that puts up no dialog shows nothing.
//
// Once it asked, it asks again at the end of later turns, except a stopped one: an answer from here
// is words put in, which take the dialog away without settling it. Measured 2026-12-12 (told
// "Deny", Claude answered "OK, I will not do it" and the same dialog came up again) and 2026-12-13 (allowed
// from the phone, the step done by a command written another way: up again all the same; the very
// same command done: not again).
// None of it is documented, so when it comes is not worked out here: `session.state` says that the
// window waits on a permission with no turn under way, and `dialogUp` says what to do about it. The
// refused call is kept across turns, and one the person already answered is closed from here: a
// word put in and its turn stopped at once.
//
// The answer goes in as the person's own words (they go in with the dialog up, and take it away). An allow names the step, which is what auto mode's
// check reads as an approval (Anthropic, permission modes); the check still runs, and nothing is
// allowed from here past it.

import type { CmdOutcome, Decision, LeftReq } from './link.ts'

/** How long the words may take to start a turn before the answer is said not to have gone in. */
export const ENTER_MS = 10_000
/** How much of a command without a description the words name. */
const MAX_NAMED = 300

/** Put in to take away a dialog for a step the person already answered; its turn is stopped at once. */
export const CLOSE_WORDS = 'I already answered the step that was just blocked. No need to ask again.'
/** The core's words before what the person wrote with a "Deny" (engine.rs `build_decision`). */
const SAID_INSTEAD = 'said instead: '
/** "Explain" comes as a refusal too, told by these words of the core's (engine.rs `EXPLAIN_ASK`). */
const EXPLAIN = 'tapped "Explain"'
const wantsExplained = (a: Decision) => a.behavior === 'deny' && a.message?.includes(EXPLAIN) === true

export type Denied = { id: string; tool: string; input: unknown; mode?: string }

export interface BlockedDeps {
  sleep(ms: number): Promise<void>
  /** Hands the words in as the person's; resolves with `drop` when the engine refused them. */
  submit(text: string): Promise<{ drop?: string }>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The step in words: what Claude said it does, or the command, the file, the tool's name. */
export function stepNamed(tool: string, input: unknown): string {
  const of = isObj(input) ? input : {}
  for (const k of ['description', 'command', 'file_path', 'url']) {
    const v = of[k]
    if (typeof v !== 'string' || v.trim() === '') continue
    const s = v.trim().replace(/\s+/g, ' ')
    return s.length > MAX_NAMED ? `${s.slice(0, MAX_NAMED)}…` : s
  }
  return tool
}

/** The answer as the person's words (like the core's own ALLOW_WORDS). */
export function answerWords(d: Denied, a: Decision): string {
  const step = stepNamed(d.tool, d.input)
  // The window's dialog may have been answered at the computer in the same moment: never twice.
  if (a.behavior === 'allow')
    return `I allow the step that was just blocked. Please do it again as it was: ${step}\nIf it has already been done, do not do it again.`
  // Asked again with a plainer description: refused again by auto mode, and a new card with it.
  if (wantsExplained(a))
    return `I did not understand the step that was just blocked and have not allowed it yet: ${step}\nPlease rewrite its description in plain words (what it does, why it is needed now, what happens if I allow or deny it), then ask for it again as it was so I can decide.`
  // Only what the person wrote: the core's own words around it are for a refused call's error.
  const at = a.message?.indexOf(SAID_INSTEAD) ?? -1
  const why = at < 0 ? '' : a.message?.slice(at + SAID_INSTEAD.length).trim()
  return `I do not allow the step that was just blocked. Do not do it: ${step}${why ? `\n${why}` : ''}`
}

export class Blocked {
  private d: BlockedDeps
  /** The main loop's latest call, and the latest one refused: both kept from turn to turn. */
  private last: string | undefined
  private denied: Denied | undefined
  /** The last refused call the window asked about after a turn: the one it goes on asking about. */
  private due: Denied | undefined
  /** The refused calls the person answered from here, allowed or not. */
  private settled = new Set<string>()
  /** The one the window asks about now, by its card. */
  private asked: { card: string; step: Denied } | undefined
  private entered: (() => void) | undefined
  /** The next turn is only there to take a dialog away. */
  private closing = false
  /** A dialog was taken away and nothing was done since: one still up then is shown, not closed again. */
  private closed = false

  constructor(d: BlockedDeps) {
    this.d = d
  }

  /** A call of the main loop begins. */
  called(id: string) {
    this.last = id
  }

  /** Auto mode refused a call of the main loop. */
  refused(step: Denied) {
    this.denied = step
  }

  /**
   * A turn of the main loop starts with `text`; true when it is this plugin's own, to be stopped at
   * once. Never one with other words in it: that is the person's, put in at the same moment.
   */
  turnStarted(text?: string): boolean {
    this.asked = undefined
    this.entered?.()
    const own = text ? text.trim() === CLOSE_WORDS : this.closing
    this.closing = false
    if (!own) this.closed = false
    return own
  }

  /**
   * The turn is over. Its last call was refused: the window asks about it now, as a card to tell
   * the core of (which shows it only while the window waits). One the person already answered is
   * left to `dialogUp`; `close` only where the window's state is never heard (`stateHeard` false).
   */
  turnEnded(aborted: boolean, card: string, stateHeard = true): LeftReq | 'close' | undefined {
    const step = this.denied
    if (aborted || !step || step.id !== this.last) return undefined
    this.due = step
    if (this.settled.has(step.id)) return stateHeard ? undefined : 'close'
    return this.ask(step, card)
  }

  /**
   * The window waits on a permission with no turn under way and no card of its own for it: the
   * dialog for a refused step. The step as a card; `close` when the person already answered it; or
   * none, when its card is out already or no refusal is known.
   */
  dialogUp(card: string): LeftReq | 'close' | undefined {
    if (this.asked || this.closing) return undefined
    const steps = [this.due, this.denied].filter((s) => s !== undefined)
    const open = steps.find((s) => !this.settled.has(s.id))
    if (open) return this.ask(open, card)
    const step = steps[0]
    if (!step) return undefined
    if (this.closed) return this.ask(step, card)
    // From now on, not from `close`: looked at twice in the same moment, it is closed once.
    this.closing = true
    return 'close'
  }

  private ask(step: Denied, card: string): LeftReq {
    this.asked = { card, step }
    return { tool: step.tool, input: step.input, permission_mode: step.mode, agent: null }
  }

  /** Takes the dialog away: words in, their turn stopped as it starts (`turnStarted`). */
  async close() {
    this.closing = true
    this.closed = true
    const r = await this.d.submit(CLOSE_WORDS).catch(() => ({ drop: 'failed' }))
    if (r.drop !== undefined) this.closing = false
  }

  /** The window may still be asking for this card: no turn started since. */
  open(card: string): boolean {
    return this.asked?.card === card
  }

  /** The answer from the phone or the Mac, or `undefined` when the card is not one of these. */
  async answer(card: string, a: Decision): Promise<CmdOutcome | undefined> {
    if (this.asked?.card !== card) return undefined
    const { step } = this.asked
    const started = new Promise<'in'>((ok) => {
      this.entered = () => ok('in')
    })
    try {
      const first = await Promise.race([
        started,
        // Refused outright, or handed over: then still wait for the turn it starts.
        this.d.submit(answerWords(step, a)).then(async (r) => (r.drop !== undefined ? { drop: r.drop } : started)),
        this.d.sleep(ENTER_MS).then(() => 'late' as const),
      ])
      if (first === 'in') {
        // Asked about again from now on: taken away. Not after "Explain", which answers nothing yet.
        if (!wantsExplained(a)) this.settled.add(step.id)
        return { outcome: 'answered' }
      }
      if (first === 'late') return { outcome: 'failed', message: 'the window did not take the answer' }
      return { outcome: 'failed', message: first.drop }
    } finally {
      this.entered = undefined
    }
  }
}
