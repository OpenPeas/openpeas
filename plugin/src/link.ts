// The plugin's side of the local bridge to the CouchShip core, as plain
// logic: requests go through `deps.request` and time through `deps.now` / `deps.sleep`, so it is
// tested without Claude Code (link.test.ts) and wired to `$.http.fetch` and `$.clock` in
// hooks/register.tsx.
//
// The rule above all: the plugin never decides. Whenever anything goes wrong
// (the core is not there, does not answer in time, refuses this plugin, or answers something not in
// the protocol) it answers nothing, and Claude Code asks on the computer as usual.

import { type AtAnswer, NOBODY, type Roster, readRoster } from './at.ts'
import { CHECK_MS, type CheckResult, readVerdict } from './check.ts'
import type { PeopleToolName, ToolAnswer } from './people.ts'
import { readPeopleCard } from './people.ts'

/** One request to the core. `body` is sent as JSON. */
export type Call = { method: 'GET' | 'POST'; path: string; body?: unknown; timeoutMs: number }
export type Answer = { status: number; json: unknown }

export type LinkDeps = {
  /** Sends one request on the local socket. Throws when the core is not there. */
  request: (c: Call) => Promise<Answer>
  now: () => number
  sleep: (ms: number) => Promise<void>
  /**
   * A wait inside a hook that Claude Code does not count against the hook's own 10 seconds (see
   * HOLD_RETRY_MS); `sleep` when there is none (tests).
   */
  wait?: (ms: number) => Promise<void>
  randomId: () => string
  /** This window (`$.session.id()`). */
  window: string
  /** What hello says about this window besides its ids. */
  hello: {
    plugin_version: string
    claude_version?: string
    surface?: string
    cwd: string
    model?: string
    permission_mode?: string
    started_by?: string
    /** This plugin has the contacts tools and `people_card`. */
    people?: boolean
  }
}

/** The decision a `PermissionRequest` hook returns (the type file's `PermissionRequestDecision`). */
// `updatedPermissions` (rules to keep, "always allow") is the second batch: it is dropped here until
// each rule can be checked against Claude Code's own shape, so at worst an "always" is a "once".
/** The PermissionUpdate entries the plugin hands on (Claude Code 2.1.322 type file), C13. */
export type PermissionUpdate =
  | {
      type: 'addRules'
      rules: { toolName: string; ruleContent?: string }[]
      behavior: 'allow'
      destination: 'localSettings' | 'projectSettings' | 'session'
    }
  | { type: 'setMode'; mode: 'acceptEdits' | 'default' | 'plan'; destination: 'session' }

export type Decision =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] }
  | { behavior: 'deny'; message?: string }

const RULE_PLACES = new Set(['localSettings', 'projectSettings', 'session'])
const MODES = new Set(['acceptEdits', 'default', 'plan'])

/**
 * One entry of a decision's updatedPermissions, if it is one the plugin hands on: rules that allow,
 * kept in the project or this window (never the user's own settings), or this window's mode (never
 * bypassPermissions). Anything else from the core is dropped, not passed to Claude Code.
 */
function readUpdate(u: unknown): PermissionUpdate | null {
  if (!isObj(u)) return null
  if (u.type === 'addRules') {
    if (u.behavior !== 'allow' || typeof u.destination !== 'string' || !RULE_PLACES.has(u.destination)) return null
    if (!Array.isArray(u.rules) || u.rules.length === 0) return null
    const rules: { toolName: string; ruleContent?: string }[] = []
    for (const r of u.rules) {
      if (!isObj(r) || typeof r.toolName !== 'string') return null
      if (r.ruleContent !== undefined && typeof r.ruleContent !== 'string') return null
      rules.push(
        r.ruleContent === undefined ? { toolName: r.toolName } : { toolName: r.toolName, ruleContent: r.ruleContent },
      )
    }
    return { type: 'addRules', rules, behavior: 'allow', destination: u.destination as 'localSettings' }
  }
  if (u.type === 'setMode') {
    if (u.destination !== 'session' || typeof u.mode !== 'string' || !MODES.has(u.mode)) return null
    return { type: 'setMode', mode: u.mode as 'acceptEdits', destination: 'session' }
  }
  return null
}

export type Event = { kind: string; [field: string]: unknown }
export type Cmd =
  /** `from_phone`: a phone's words, not the Mac's. */
  /**
   * `people_card`: a matter's card handed in as material before the words (src/people.ts); with
   * it `text` may be left out (then the button's own words, "Let Claude continue").
   */
  | { cmd_id: string; kind: 'say'; text: string; from_phone?: boolean; people_card?: { ask_id: string; text: string } }
  /** A one-line command from Claude's reply, run here (src/run.ts). */
  | { cmd_id: string; kind: 'run'; command: string }
  | { cmd_id: string; kind: 'stop' }
  /** One piece of work left running in the background, by its id. */
  | { cmd_id: string; kind: 'stop_task'; task_id: string }
  | { cmd_id: string; kind: 'wake'; session: string; text?: string; mode?: string }
  | { cmd_id: string; kind: 'set_mode'; session: string; mode: string }
  | { cmd_id: string; kind: 'start'; cwd: string; text: string; mode: string; worktree: boolean; title?: string }
  | { cmd_id: string; kind: 'titles'; sessions?: string[] }
  | { cmd_id: string; kind: 'archive'; session: string }
  | { cmd_id: string; kind: 'model'; model?: string; effort?: string }
  /** A question or permission that went back to the window, answered from here. */
  | { cmd_id: string; kind: 'answer'; card_id: string; decision: Decision }
  /** Say when this window is ready for the person's first words (src/ready.ts). */
  | { cmd_id: string; kind: 'ready'; mode?: string }

/** The model and effort a phone or the Mac picked for this window. */
export type Pick = { model?: string; effort?: string }

/**
 * A main-loop request's model and effort with the pick applied (turn.step, measured 2026-11-12:
 * `next({ ...e, model, effort })`); a subagent's request (`agentId` set) is left as it is.
 */
export function withModel<T extends { model?: string; effort?: string }>(
  e: T,
  pick: Pick | undefined,
  agentId: string | undefined,
): T {
  if (agentId !== undefined || !pick) return e
  return { ...e, ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) }
}
/** A `model` event. */
export type ModelEvent = { kind: 'model'; id: string; effort: string | undefined; pc_changed: boolean }

/** The same model, a context suffix (`[1m]`) aside. */
export function sameModel(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  const bare = (s: string) => s.replace(/\[[^\]]*\]$/, '')
  return bare(a) === bare(b)
}

/**
 * The main loop's model and effort. Each request's own model
 * and effort (before the pick is applied) is the window's; when that changes, the person typed
 * `/model` or `/effort` on the computer (or Claude Code switched by itself, which looks the same):
 * the pick from a phone or the Mac is dropped and the window's own wins. What is actually sent is
 * reported when it changes.
 *
 * In a desktop app window the plugin also switches the window itself to the pick (`toSwitch`,
 * `/model`, `/effort` there are for this session only): the window's own then moving to the
 * pick is this plugin's doing, not the person's, and keeps the pick. Elsewhere, and while such a
 * switch has not taken, `unshown` says which pick the window does not show (the line under the
 * prompt, src/switched.ts, and the phone's and the Mac's note on the task).
 */
export class ModelWatch {
  private seen = false
  private ownModel: string | undefined
  private ownEffort: string | undefined
  private sent: string | undefined
  private pick: Pick | undefined
  /** The pick this plugin switches the window itself to: the window's own moving to it is not the person's. */
  private switching: Pick | undefined
  /** The pick switches were tried for, and how many times. */
  private tried: string | undefined
  private attempts = 0
  /** A switch's commands are on their way. */
  private inFlight = false
  /** A switch went through: no other until a request shows what the window has now. */
  private awaitStep = false
  /** A switch did not take (refused, or a request after it still had the window's old own). */
  private missed = false

  /** A phone or the Mac picked (the core's `model` command). */
  picked(p: Pick) {
    this.pick = { model: p.model ?? this.pick?.model, effort: p.effort ?? this.pick?.effort }
    // Picked again (even the same): switched again from the first try.
    this.tried = undefined
  }

  /**
   * A main-loop request: the pick to apply, and the event to report, if any. `coreHere` false: the
   * core is away, so the window's own model is sent; the pick is kept for when the core is back.
   */
  step(
    e: { model?: string; effort?: string | number },
    coreHere = true,
  ): { pick: Pick | undefined; event?: ModelEvent } {
    // A number is an internal budget on the engine's own requests, not the window's level.
    if (typeof e.effort === 'number') return { pick: coreHere ? this.pick : undefined }
    const ownEffort = e.effort
    const modelMoved = this.seen && !sameModel(e.model, this.ownModel)
    const effortMoved = this.seen && ownEffort !== this.ownEffort
    // Moved only to what this plugin switched the window to: its own doing, the pick stays.
    const s = this.switching
    const ours =
      s !== undefined &&
      (!modelMoved || (s.model !== undefined && sameModel(e.model, s.model))) &&
      (!effortMoved || (s.effort !== undefined && ownEffort === s.effort))
    const pcChanged = (modelMoved || effortMoved) && !ours
    this.seen = true
    this.ownModel = e.model
    this.ownEffort = ownEffort
    if (pcChanged) this.forget()
    else if (this.pick && this.shows(this.pick)) this.missed = false
    else if (this.pick && this.awaitStep) this.missed = true
    this.awaitStep = false
    const pick = coreHere ? this.pick : undefined
    const model = pick?.model ?? e.model
    const effort = pick?.effort ?? ownEffort
    if (!model) return { pick }
    const key = `${model}|${effort ?? ''}`
    if (key === this.sent && !pcChanged) return { pick }
    this.sent = key
    return { pick, event: { kind: 'model', id: model, effort, pc_changed: pcChanged } }
  }

  /** The person's own change: the pick and everything about switching to it go. */
  private forget() {
    this.pick = undefined
    this.switching = undefined
    this.tried = undefined
    this.attempts = 0
    this.missed = false
    this.awaitStep = false
  }

  /** The window's own (last request) shows `p`: every field it names. */
  private shows(p: Pick): boolean {
    return (
      (p.model === undefined || sameModel(this.ownModel, p.model)) &&
      (p.effort === undefined || this.ownEffort === p.effort)
    )
  }

  /**
   * What to switch the window itself to now (a desktop app window): the fields of the pick its own
   * differs in. Asked only when no hook is waited on (a slash command run from one is refused):
   * the core's `model` command, or after a turn. None until a request showed the window's own (a
   * plugin just reloaded), while a switch is on its way or went through and no request followed
   * yet, when the window shows the pick already, or after SWITCH_TRIES tries for this pick.
   */
  toSwitch(): Pick | undefined {
    const p = this.pick
    if (!p || !this.seen || this.inFlight || this.awaitStep || this.shows(p)) return undefined
    const key = `${p.model ?? ''}|${p.effort ?? ''}`
    if (this.tried !== key) {
      this.tried = key
      this.attempts = 0
      this.missed = false
    }
    if (this.attempts >= SWITCH_TRIES) return undefined
    this.attempts++
    this.inFlight = true
    this.switching = { ...p }
    const model = p.model !== undefined && !sameModel(this.ownModel, p.model) ? p.model : undefined
    const effort = p.effort !== undefined && this.ownEffort !== p.effort ? p.effort : undefined
    return { model, effort }
  }

  /** The commands for `toSwitch` ran (`ok`), or one was refused or did not take (tried again later). */
  switchDone(ok: boolean) {
    this.inFlight = false
    this.awaitStep = ok
    this.missed = !ok
  }

  /**
   * The pick in use that the window's own setting does not show: none when the core is away (the
   * pick is not applied then), or, where the window is switched itself (`switches`), unless that did
   * not take.
   */
  unshown(coreHere: boolean, switches: boolean): Pick | undefined {
    const p = this.pick
    if (!coreHere || !p || (p.model === undefined && p.effort === undefined)) return undefined
    if (this.seen && this.shows(p)) return undefined
    if (switches && !this.missed) return undefined
    return p
  }

  /**
   * The window's own model switched, told by Claude Code's own notice (`PostModelSwitch`) before
   * its next request: a person's choice (`/model`, the model picker, the desktop app's) is reported
   * at once instead of with that request (measured 2026-12-08: the notice
   * came 0.02 s after `/model`, the next request 12 s later), and drops the pick as a change seen on
   * a request does. A switch to what this plugin switches the window to is its own doing; a
   * fallback or a resume is left to the next request, as before. `/effort` raises no notice.
   */
  modelSwitched(to: string, source: string): ModelEvent | undefined {
    if (source !== 'command' && source !== 'picker' && source !== 'sdk') return undefined
    if (sameModel(to, this.ownModel)) return undefined
    const s = this.switching
    this.ownModel = to
    if (s?.model !== undefined && sameModel(to, s.model)) return undefined
    this.forget()
    this.sent = `${to}|${this.ownEffort ?? ''}`
    return { kind: 'model', id: to, effort: this.ownEffort, pc_changed: true }
  }

  /** A phone or the Mac picked, and the person has not changed the window's own since. */
  picking(): boolean {
    return this.pick !== undefined
  }

  /** The window's own model as its last request had it. */
  own(): string | undefined {
    return this.ownModel
  }
}

/** How many times a desktop app window is switched to one pick before only the note is left. */
export const SWITCH_TRIES = 3

/** Longest socket path used, in UTF-8 bytes (the core checks the same). */
export const MAX_SOCKET_PATH = 100

/** The socket path is short enough to use; over it the core is away. */
export function socketUsable(path: string): boolean {
  return new TextEncoder().encode(path).length <= MAX_SOCKET_PATH
}

export type CmdOutcome = { outcome: string; message?: string }

export const BRIDGE = 1
/** Time limits on the plugin's side. */
export const NORMAL_MS = 2_000
/** A picture's time limit: the core makes its preview before answering. */
export const PICTURE_MS = 15_000
/** A contacts tool call: the core writes to its ledger and answers (drafts, checks run later). */
export const PEOPLE_MS = 10_000
/** A line for a person ("@name ..."): the core waits for the server up to 3 s of it. */
export const AT_MS = 6_000
/** Before that line goes again after the line to the core broke (macOS starts a core that died). */
export const AT_AGAIN_MS = 1_000
export const WAIT_MS = 20_000
/** A long poll gets the wait plus room for the answer; the Mod's fetch gives up at 30 s. */
export const POLL_MS = 25_000
export const HELLO_RETRY_MS = 60_000
/** A command's result goes again this many times (about ten minutes in all) while the core is away. */
export const RESULT_TRIES = 25
/**
 * A window opened while the core is away for a moment (a new version put in place): hello again
 * this often for the first MAX_BACK_MS, then every HELLO_RETRY_MS. Before 2026-12-04 it was
 * every HELLO_RETRY_MS, and what such a window asked in its first minute never came here.
 */
export const HELLO_SOON_MS = 5_000
/**
 * A card already with the core, and the core goes away while the plugin waits for its answer (it
 * crashed and macOS starts it again): how long the plugin keeps trying to get it back before it
 * lets the window ask as usual.
 */
export const COME_BACK_MS = 15_000
/**
 * A card the core said to hold (`hold: true`, on hello for the window and on each card): the plugin
 * never lets the question go because the core went away, however long. Held are background
 * sessions, where nobody sees Claude Code's own dialog (2026-11-23), and since 2026-12-04 every
 * window with a dialog of its own (a terminal, the Claude app): the dialog is up at the same time,
 * whoever answers first counts, so waiting costs nothing and the phone can always answer. After
 * COME_BACK_MS of tries every second it tries every HOLD_RETRY_MS, until the core is back or the
 * hook is cancelled.
 *
 * The waits between tries go through `deps.wait`: Claude Code drops a hook once its own time is
 * over 10 seconds, and a timer's wait counts as its own time (measured 2026-12-04: every wait
 * below ended after 10 seconds of tries, whatever it was meant to be, and the question was left to
 * the window). A `$` call in flight does not count.
 */
export const HOLD_RETRY_MS = 5_000
/**
 * A core stopping on purpose to come back (a new version put in place) says how long to wait:
 * `away` with `back_in_ms` (the core's RESTART_BACK_MS, 2 minutes). At most this, whatever it says
 * (15 s was too short for a swap, and the question went back to the window).
 */
export const MAX_BACK_MS = 300_000
/** This many requests in a row with no answer: the core is away, a phone's model pick is not applied. */
export const AWAY_FAILS = 5
export const BATCH_MS = 50
export const BATCH_MAX = 20
/** With this many events waiting to go, `live` ones are not added (three batches). */
export const LIVE_QUEUE_MAX = 60
/** What one event may carry. */
export const MAX_COMMAND = 4 * 1024
/** `tool_paths` events kept for a core that is away. */
export const OWED_MAX = 200
export const MAX_TEXT = 8 * 1024
/** A longer answer goes in pieces of MAX_TEXT (the core joins a turn's pieces); past this many, cut. */
export const MAX_TEXT_PIECES = 64
/**
 * The least time between two long polls: a core that answers `waiting`, or `{ cmd: null }`,
 * at once (a bug, or a turn's end letting the poll go) is not asked again in a tight loop.
 */
export const MIN_POLL_MS = 250

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The core's decision, if it is one the protocol allows; anything else is no decision. */
export function readDecision(v: unknown): Decision | null {
  if (!isObj(v)) return null
  if (v.behavior === 'deny') {
    if (v.message !== undefined && typeof v.message !== 'string') return null
    return v.message === undefined ? { behavior: 'deny' } : { behavior: 'deny', message: v.message }
  }
  if (v.behavior === 'allow') {
    if (v.updatedInput !== undefined && !isObj(v.updatedInput)) return null
    const d: Decision = { behavior: 'allow' }
    if (v.updatedInput) d.updatedInput = v.updatedInput
    if (Array.isArray(v.updatedPermissions)) {
      const ups = v.updatedPermissions.map(readUpdate).filter((u): u is PermissionUpdate => u !== null)
      if (ups.length) d.updatedPermissions = ups
    }
    return d
  }
  return null
}

/** UTF-8 bytes of a string (the bridge's limits count in bytes). */
const bytes = (s: string) => new TextEncoder().encode(s).length

/** The longest start of `s` that is at most `max` UTF-8 bytes, never splitting a character. */
function head(s: string, max: number): string {
  let n = 0
  let end = 0
  for (const ch of s) {
    const b = bytes(ch)
    if (n + b > max) break
    n += b
    end += ch.length
  }
  return s.slice(0, end)
}

const cut = (s: unknown, max: number) => (typeof s === 'string' && bytes(s) > max ? head(s, max) : null)

/** `text` in pieces of at most `max` UTF-8 bytes, never splitting a character. */
function pieces(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > 0) {
    const p = head(rest, max)
    if (p.length === 0) break
    out.push(p)
    rest = rest.slice(p.length)
  }
  return out
}

/** What became of registering a card. */
type Raised = 'ask' | 'no' | 'away'

/** A permission or question the hook let go of, as `POST /v1/cards/{id}/left` tells it. */
export type LeftReq = {
  tool: string
  input: unknown
  suggestions?: unknown
  permission_mode?: string
  agent?: string | null
}

export class Link {
  private d: LinkDeps
  private instance: string
  private accepted = false
  /** The core said at hello it has contacts (`people: true`). */
  private people = false
  hasPeople(): boolean {
    return this.people
  }
  /** Who is in this window's people list; kept while the core is away. */
  private roster: Roster = NOBODY
  /** Requests that may bring the list, counted as they go out, and the one `roster` came with. */
  private rosterAsks = 0
  private rosterFrom = 0
  /** The core said to hold this window's cards (HOLD_RETRY_MS). */
  private held = false
  /** The last hello got an answer (accepted or not): the core is there. */
  private helloAnswered = false
  /** Requests in a row that got no answer at all. */
  private fails = 0
  /** The core has a newer plugin in the app (C21): reload once when the window is idle. */
  newerPlugin = false
  private reloaded = false
  private seq = 0
  private queue: Event[] = []
  private timer = false
  private serving = false
  /** The conversation is over: nothing more is said for it. */
  private stopped = false
  /**
   * Dialogs left to the window that the core has not heard of yet (it was away, restarting, or had
   * not taken this plugin back when they were asked): told at the next hello the core takes, while
   * the dialog is still up (a question asked a few seconds after CouchShip
   * restarted stayed "this question did not go through CouchShip" on the phone for good).
   */
  private lefts = new Map<string, { req: LeftReq; open: () => boolean }>()
  private tellingLefts = false

  constructor(deps: LinkDeps) {
    this.d = deps
    this.instance = deps.randomId()
  }

  /** The core accepted this plugin. */
  ready(): boolean {
    return this.accepted
  }

  /**
   * The core is here: it accepted this plugin and has not missed AWAY_FAILS requests in a row (a
   * core that is gone fails every poll, about one a second; a live one answers each long poll).
   */
  coreHere(): boolean {
    return this.accepted && this.fails < AWAY_FAILS
  }

  /** One request with this side's time limit; `null` for every kind of failure. */
  private async call(
    method: Call['method'],
    path: string,
    body: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Answer | null> {
    const stops: Promise<null>[] = [this.d.sleep(timeoutMs).then(() => null)]
    if (signal)
      stops.push(
        new Promise((ok) =>
          signal.aborted ? ok(null) : signal.addEventListener('abort', () => ok(null), { once: true }),
        ),
      )
    let r: Answer | null = null
    try {
      r = await Promise.race([this.d.request({ method, path, body, timeoutMs }), ...stops])
    } catch {
      r = null
    }
    if (r) this.fails = 0
    else if (!signal?.aborted) this.fails += 1
    return r
  }

  private ids() {
    return { window: this.d.window, instance: this.instance }
  }

  /** `POST /v1/hello`. True when accepted. */
  private async hello(): Promise<boolean> {
    // A retry left from before `stop`: the core would take the conversation as open again.
    if (this.stopped) {
      this.helloAnswered = true
      this.accepted = false
      return false
    }
    const ask = ++this.rosterAsks
    const r = await this.call('POST', '/v1/hello', { ...this.ids(), bridge: BRIDGE, ...this.d.hello }, NORMAL_MS)
    this.helloAnswered = r !== null
    this.accepted = r?.status === 200 && isObj(r.json) && r.json.accept === true
    if (this.accepted && isObj(r?.json)) {
      this.newerPlugin = r.json.newer_plugin === true
      this.held = r.json.hold === true
      this.people = r.json.people === true
      this.takeRoster(r.json.people_here, ask)
    }
    if (this.accepted && this.lefts.size > 0) void this.tellLefts()
    if (this.accepted) this.payOwed()
    // Refused as too old: the app holds a newer plugin; take it once the
    // window is idle (`reloadNow`). Until then nothing is answered here: the window asks as usual.
    if (!this.accepted && isObj(r?.json) && r.json.reason === 'plugin_too_old') this.newerPlugin = true
    return this.accepted
  }

  /** Who is in this window's people list, as the core last said. */
  here(): Roster['list'] {
    return this.roster.list
  }

  /**
   * The list with an answer, the whole of it. None in the answer: the core does not know (yet), what
   * is here stays (emptied, a line for a person would go to Claude). One that was asked for before
   * the list here was is older: left out, the next long poll says its `rev` and gets the new one.
   */
  private takeRoster(v: unknown, ask: number) {
    const r = readRoster(v)
    if (!r || ask < this.rosterFrom) return
    this.roster = r
    this.rosterFrom = ask
  }

  /** Whether to run `/reload-plugins` now: a newer plugin, nothing waiting (`waiting` cards), once. */
  reloadNow(waiting: number): boolean {
    if (!this.newerPlugin || this.reloaded || waiting > 0) return false
    this.reloaded = true
    return true
  }

  /** At `session.start`: hello now, and again until the core takes it (HELLO_SOON_MS). */
  async start(): Promise<void> {
    if (await this.hello()) return
    void (async () => {
      for (let waited = 0; !this.accepted; ) {
        // A core that answers and does not take this plugin is not away: no hurry.
        const ms = !this.helloAnswered && waited < MAX_BACK_MS ? HELLO_SOON_MS : HELLO_RETRY_MS
        await this.d.sleep(ms)
        waited += ms
        if (this.stopped || this.accepted || (await this.hello())) return
      }
    })()
  }

  // ------------------------------------------------------------------ events

  /** Something happened in the window. Batched, sent without waiting; dropped when the core is away. */
  report(e: Event) {
    if (this.stopped) return
    if (e.kind === 'text' && typeof e.text === 'string' && bytes(e.text) > MAX_TEXT) {
      // A long answer goes in pieces of 8 KB, the core joins a turn's pieces.
      const all = pieces(e.text, MAX_TEXT)
      const some = all.slice(0, MAX_TEXT_PIECES)
      for (const [i, text] of some.entries()) {
        this.report({ ...e, text, ...(i === some.length - 1 && all.length > some.length ? { truncated: true } : {}) })
      }
      return
    }
    // The moment is the least of what is told: with this much waiting to go (the core is slow to
    // answer), it is left out, and what happened goes first.
    if (e.kind === 'live' && this.queue.length + this.held_back >= LIVE_QUEUE_MAX) return
    const ev: Event = { ...e }
    const c = cut(ev.command, MAX_COMMAND)
    if (c !== null) Object.assign(ev, { command: c, truncated: true })
    this.seq += 1
    this.queue.push({ ...ev, seq: this.seq, at: this.d.now() })
    if (this.queue.length >= BATCH_MAX) {
      void this.flush()
      return
    }
    if (!this.timer) {
      this.timer = true
      void this.d.sleep(BATCH_MS).then(() => {
        this.timer = false
        void this.flush()
      })
    }
  }

  /** Sends what is batched now (before the window closes). */
  async flushNow() {
    while (this.queue.length) await this.flush()
    await this.sending
  }

  /**
   * One batch on its way at a time, in the order things happened. Each batch was
   * sent as soon as it was full or 50 ms old, whether the one before had been answered or not; the
   * core takes a window's events by their `seq` and skips any not newer than the last it took, so
   * a batch that overtook a slower one (a core busy for half a second) made the core drop the
   * slower one whole: a step's words, a command, a turn's end. Rare while batches were seconds
   * apart; what Claude is doing this moment (`live`) adds one or two a second.
   */
  private sending: Promise<void> = Promise.resolve()
  /** Events taken off the queue into a batch that has not gone yet (it waits for the one before). */
  private held_back = 0

  /** The batch is made now, as it always was; only its going waits for the batch before it. */
  private flush(): Promise<void> {
    const events = this.queue.splice(0, BATCH_MAX)
    if (!events.length) return this.sending
    this.held_back += events.length
    const run = this.sending.then(() => this.post(events))
    this.sending = run.catch(() => {})
    return run
  }

  private async post(events: Event[]) {
    try {
      const send = () => this.call('POST', '/v1/events', { ...this.ids(), events }, NORMAL_MS)
      let r = await send()
      if (r?.status === 409 && (await this.hello())) r = await send()
      if (r && r.status < 300) this.payOwed()
      else this.owed = [...this.owed, ...events.filter((e) => e.kind === 'tool_paths')].slice(-OWED_MAX)
    } finally {
      this.held_back -= events.length
    }
  }

  /**
   * What the window touched while the core was away (a new version put in place): told once it is
   * back. Everything else that happened then is dropped; this decides whether a delivery waits.
   */
  private owed: Event[] = []
  private payOwed() {
    const owed = this.owed
    this.owed = []
    for (const { seq: _s, at: _a, ...e } of owed) this.report(e as Event)
  }

  // ------------------------------------------------------------------ cards

  /**
   * A `PermissionRequest` the user's own hooks left undecided. Raises a card and waits for a
   * person; `null` means "not decided here": the window asks as usual. `signal` is the hook's
   * cancellation (the computer answered first); the core is told and nothing is answered.
   * `raised` is told the card's id before it goes out.
   */
  async permission(
    req: {
      tool: string
      input: unknown
      suggestions?: unknown
      permission_mode?: string
      agent?: string | null
      must_ask?: boolean
    },
    signal?: AbortSignal,
    raised?: (card_id: string) => void,
  ): Promise<Decision | null> {
    // The card's id first, also when nothing is registered now: a dialog let go of is told to the
    // core by it once the core takes this plugin again (`left`).
    const card_id = this.d.randomId()
    raised?.(card_id)
    // Never taken yet. A core that answered and refused is left alone; one not there may be about
    // to be (opened during a restart): a window with a dialog of its own waits a few minutes.
    const unmet = !this.accepted
    if (unmet && (this.helloAnswered || !this.d.hello.surface)) return null
    const body = { ...req, card_id }
    // Once the core says hold, it stays so for this card (a restarted core may not have looked yet).
    let hold = this.held
    /** `ask`: a person is asked; `no`: the core will not take it; `away`: the core is not there. */
    const raise = async (again = true): Promise<Raised> => {
      const r = await this.call('POST', '/v1/cards', { ...this.ids(), ...body }, NORMAL_MS, signal)
      if (!r || r.status >= 500) return 'away'
      // A core that just restarted does not know this instance (409): hello again, then the same
      // card once more (409 is the one error that is not "the core is away").
      if (r.status === 409 && again && !signal?.aborted) {
        if (await this.hello()) return raise(false)
        return this.helloAnswered ? 'no' : 'away'
      }
      const ask = r.status === 200 && isObj(r.json) && r.json.route === 'ask'
      if (ask && isObj(r.json) && r.json.hold === true) hold = true
      return ask ? 'ask' : 'no'
    }
    /** The core is not there: waits for it when the card is held, or was already with it. */
    const back = async (backMs?: number) => this.comeBack(raise, () => hold, signal, backMs)
    const first = unmet ? 'away' : await raise()
    // Asked just as the core was away (a new version put in place): a held window waits for it too.
    if (first === 'no' || (first === 'away' && !((hold || unmet) && (await back(unmet ? MAX_BACK_MS : undefined)))))
      return this.giveUp(card_id, signal)
    for (;;) {
      if (signal?.aborted) return this.giveUp(card_id, signal)
      const asked = this.d.now()
      const r = await this.call('GET', `/v1/cards/${card_id}/decision?wait=${WAIT_MS}`, undefined, POLL_MS, signal)
      if (!r || (hold && r.status >= 500)) {
        // The core went away: wait for it, then register the same card again.
        if (!(await back())) return this.giveUp(card_id, signal)
        continue
      }
      if (r.status === 409) {
        // The core restarted: hello again and register the same card, then go on waiting.
        const again = (await this.hello()) ? await raise() : this.helloAnswered ? 'no' : 'away'
        if (again === 'no' || (again === 'away' && !(hold && (await back())))) return this.giveUp(card_id, signal)
        continue
      }
      if (r.status !== 200 || !isObj(r.json)) return this.giveUp(card_id, signal)
      if (r.json.state === 'waiting') {
        await this.pace(asked)
        continue
      }
      if (r.json.state === 'decided') return readDecision(r.json.decision)
      if (r.json.state === 'away') {
        // Stopped to come back: as if it had gone away, for as long as it said.
        const said = r.json.back_in_ms
        const ms = typeof said === 'number' && said > 0 ? Math.min(said, MAX_BACK_MS) : COME_BACK_MS
        if (!(await back(ms))) return this.giveUp(card_id, signal)
        continue
      }
      return null
    }
  }

  /**
   * Tries to say hello to a core that went away and register the card again: every second for
   * COME_BACK_MS, then every HOLD_RETRY_MS, for at most `backMs` (what a planned restart said). False when it did not come back in time or the hook was cancelled:
   * the window then asks as usual, nothing is answered here. A held card (HOLD_RETRY_MS) has no
   * time limit: only the hook's cancellation, or a core back that will not take the card, ends it.
   */
  private async comeBack(
    raise: (again?: boolean) => Promise<Raised>,
    hold: () => boolean,
    signal?: AbortSignal,
    backMs: number = COME_BACK_MS,
  ): Promise<boolean> {
    // Counted by the waits as well as by the clock: a wait and the clock may not be the same one.
    const until = this.d.now() + backMs
    for (let waited = 0; ; ) {
      if (signal?.aborted) return false
      if (waited >= backMs && !hold()) return false
      const ms = waited < COME_BACK_MS ? 1_000 : HOLD_RETRY_MS
      await this.rest(ms, signal)
      waited += ms
      if (signal?.aborted || (!hold() && this.d.now() > until)) return false
      if (await this.hello()) {
        const r = await raise(false)
        if (r === 'ask') return true
        if (r === 'no' || !hold()) return false
        continue
      }
      // A core that answers and still will not take this plugin (too old, …) is not away: let go.
      if ((hold() || !this.accepted) && this.helloAnswered) return false
    }
  }

  /** `deps.wait`, let go at once when the hook is cancelled. */
  private async rest(ms: number, signal?: AbortSignal) {
    const wait = (this.d.wait ?? this.d.sleep)(ms)
    if (!signal) return wait
    let stop = () => {}
    const aborted = new Promise<void>((ok) => {
      stop = ok
      signal.addEventListener('abort', stop, { once: true })
    })
    await Promise.race([wait, aborted])
    signal.removeEventListener('abort', stop)
  }

  /** Waits out the rest of MIN_POLL_MS since `since`. */
  private async pace(since: number) {
    const left = MIN_POLL_MS - (this.d.now() - since)
    if (left > 0) await this.d.sleep(left)
  }

  private async giveUp(card_id: string, signal?: AbortSignal): Promise<null> {
    if (signal?.aborted) {
      // Why the window stopped waiting, when the caller said; otherwise the hook was cancelled.
      const why = signal.reason === 'tool_started' || signal.reason === 'turn_ended' ? signal.reason : 'aborted'
      await this.settled(card_id, why)
    }
    return null
  }

  /**
   * Before a tool runs (`POST /v1/check`, C25c): `deny` with the reason for Claude, `none` to go on,
   * or `away` when the core is not there, did not answer in time, or answered something else (the
   * call then goes on as usual). Never an allow.
   */
  async check(req: {
    tool: string
    input: unknown
    permission_mode?: string
    /** The window's own mode, never the stand-in `permission_mode` may be: what its task shows. */
    window_mode?: string
  }): Promise<CheckResult> {
    if (!this.accepted) return { kind: 'away' }
    const r = await this.call('POST', '/v1/check', { ...this.ids(), ...req }, CHECK_MS)
    if (r?.status !== 200) return { kind: 'away' }
    return readVerdict(r.json) ?? { kind: 'away' }
  }

  /**
   * A call of one of CouchShip's contacts tools: `POST /v1/people/tool`, answered by the core.
   * Never answered here: with the core away, or one that has no contacts, the call says so and does
   * nothing (src/people.ts). `call_id` is the tool call's id, for the core to take a call it already
   * did only once.
   * `away` only when nothing went out: this plugin was not taken, or the core looked gone and a hello
   * now did not get through, or the core said 409 (not taken: hello first) and the hello again failed.
   * Once the call went out, no answer (timed out, the line broke) is `unknown`: it may have been done.
   */
  async peopleTool(tool: PeopleToolName, input: Record<string, unknown>, call_id: string): Promise<ToolAnswer> {
    if ((!this.accepted || !this.coreHere()) && !(await this.hello())) return { kind: 'away' }
    if (!this.people) return { kind: 'unsupported' }
    const send = () => this.call('POST', '/v1/people/tool', { ...this.ids(), tool, input, call_id }, PEOPLE_MS)
    let r = await send()
    if (r?.status === 409) {
      if (!(await this.hello())) return { kind: 'away' }
      if (!this.people) return { kind: 'unsupported' }
      r = await send()
    }
    if (!r) return { kind: 'unknown' }
    if (r.status === 404) return { kind: 'unsupported' }
    const j = isObj(r.json) ? r.json : {}
    if (typeof j.error === 'string' && j.error !== '')
      return { kind: 'error', error: j.error, message: typeof j.message === 'string' ? j.message : undefined }
    if (r.status !== 200 || !('output' in j)) return { kind: 'error', error: `status_${r.status}` }
    return { kind: 'output', output: j.output }
  }

  /**
   * A line for a person in this window (`POST /v1/people/at`, protocol-bridge 10.2), sent at most once
   * however often it goes: the core does a `call_id` once. With no answer it goes a second time.
   * `away` only when nothing can have been taken; `unknown` when it went out and no answer came.
   */
  async peopleAt(text: string, contact_ref: string, call_id: string): Promise<AtAnswer> {
    const greet = async () => {
      const was = this.accepted
      const ok = await this.hello()
      // No answer at all is not a refusal: what the core last said of this plugin stands, as after
      // any other request it missed.
      if (!ok && !this.helloAnswered) this.accepted = was
      return ok
    }
    // The last request went unanswered: whether the core is there is asked first, so that "not sent"
    // can be said for certain when it is not.
    if ((!this.accepted || this.fails > 0) && !(await greet())) return { kind: 'away' }
    const send = () => this.call('POST', '/v1/people/at', { ...this.ids(), call_id, text, contact_ref }, AT_MS)
    let wentOut = false
    for (let i = 0; i < 2; i++) {
      const asked = this.d.now()
      let r = await send()
      if (r?.status === 409) {
        if (!(await greet())) return { kind: wentOut ? 'unknown' : 'away' }
        r = await send()
      }
      if (r?.status === 200 && isObj(r.json)) return { kind: 'reply', reply: r.json }
      // Refused as a request (an older core without it, …): not taken.
      if (r && r.status >= 400 && r.status < 500) return { kind: wentOut ? 'unknown' : 'away' }
      wentOut = true
      if (i === 0 && this.d.now() - asked < AT_AGAIN_MS) await this.rest(AT_AGAIN_MS)
    }
    return { kind: 'unknown' }
  }

  /** A picture pasted on the computer (`POST /v1/images`); dropped when the core is away. */
  async picture(p: { id: string; mime: string; data: string }) {
    if (!this.accepted) return
    await this.call('POST', '/v1/images', { id: p.id, mime: p.mime, data: p.data }, PICTURE_MS)
  }

  /**
   * The hook let go of a permission with no decision and the window asks in its own dialog (the
   * core passed, was away, or its decision was lost): the core makes it a card answerable from the
   * phone (`POST /v1/cards/{id}/left`). With `open` (the dialog is still
   * up), one the core did not get now (away, restarting, this plugin not taken back yet) is told
   * at the next hello it takes, as long as `open` says so; without it, nothing when the core is away.
   */
  async left(card_id: string, req: LeftReq, open?: () => boolean) {
    if (open) this.lefts.set(card_id, { req, open })
    if (!this.accepted) return
    await this.tellLeft(card_id, req)
  }

  /** One `left`; kept for the next hello unless the core took it (or said it is not its). */
  private async tellLeft(card_id: string, req: LeftReq) {
    const r = await this.call('POST', `/v1/cards/${card_id}/left`, { ...this.ids(), ...req, card_id }, NORMAL_MS)
    // Away (none, 5xx) or restarted (409, hello first): the next hello the core takes tells it.
    if (r && r.status < 500 && r.status !== 409) this.lefts.delete(card_id)
  }

  /** The dialogs left to the window still up, told to a core that just took this plugin. */
  private async tellLefts() {
    if (this.tellingLefts) return
    this.tellingLefts = true
    try {
      for (const [id, l] of [...this.lefts]) {
        if (!l.open()) {
          this.lefts.delete(id)
          continue
        }
        if (!this.accepted) return
        await this.tellLeft(id, l.req)
      }
    } finally {
      this.tellingLefts = false
    }
  }

  /** The plugin stopped waiting for a card: `tool_started`, `turn_ended` or `aborted`. */
  async settled(card_id: string, reason: 'tool_started' | 'turn_ended' | 'aborted') {
    await this.call('POST', `/v1/cards/${card_id}/settled`, { ...this.ids(), reason }, NORMAL_MS)
  }

  // ------------------------------------------------------------------ commands

  /** Waits for commands from the core and runs them one at a time, until `stop()`. */
  serveCommands(run: (cmd: Cmd) => Promise<CmdOutcome>) {
    if (this.serving) return
    this.serving = true
    void (async () => {
      while (this.serving) {
        const asked = this.d.now()
        const ask = ++this.rosterAsks
        // The list's mark, for a core with contacts: it answers at once when its own is another one.
        const people = this.people ? `&people=${encodeURIComponent(this.roster.rev)}` : ''
        const r = await this.call(
          'GET',
          `/v1/next?window=${encodeURIComponent(this.d.window)}&instance=${encodeURIComponent(this.instance)}&wait=${WAIT_MS}${people}`,
          undefined,
          POLL_MS,
        )
        if (!this.serving) return
        if (!r || (r.status !== 200 && r.status !== 409)) {
          await this.d.sleep(1_000)
          continue
        }
        if (r.status === 409) {
          if (!(await this.hello())) await this.d.sleep(1_000)
          continue
        }
        if (isObj(r.json)) this.takeRoster(r.json.people, ask)
        const cmd = isObj(r.json) ? r.json.cmd : null
        if (!isObj(cmd) || typeof cmd.cmd_id !== 'string') {
          await this.pace(asked)
          continue
        }
        let out: CmdOutcome
        const opt = (v: unknown) => v === undefined || v === null || typeof v === 'string'
        const known =
          (cmd.kind === 'say' &&
            (typeof cmd.text === 'string' ||
              (cmd.text === undefined && readPeopleCard(cmd.people_card) !== undefined)) &&
            (cmd.people_card === undefined || readPeopleCard(cmd.people_card) !== undefined)) ||
          (cmd.kind === 'run' && typeof cmd.command === 'string' && cmd.command.trim() !== '') ||
          cmd.kind === 'stop' ||
          (cmd.kind === 'stop_task' && typeof cmd.task_id === 'string' && cmd.task_id !== '') ||
          (cmd.kind === 'titles' &&
            (cmd.sessions === undefined ||
              (Array.isArray(cmd.sessions) && cmd.sessions.every((x) => typeof x === 'string')))) ||
          (cmd.kind === 'wake' && typeof cmd.session === 'string' && opt(cmd.text) && opt(cmd.mode)) ||
          (cmd.kind === 'archive' && typeof cmd.session === 'string') ||
          (cmd.kind === 'set_mode' && typeof cmd.session === 'string' && typeof cmd.mode === 'string') ||
          (cmd.kind === 'start' &&
            typeof cmd.cwd === 'string' &&
            typeof cmd.text === 'string' &&
            typeof cmd.mode === 'string' &&
            typeof cmd.worktree === 'boolean' &&
            opt(cmd.title)) ||
          (cmd.kind === 'model' && opt(cmd.model) && opt(cmd.effort)) ||
          (cmd.kind === 'ready' && opt(cmd.mode)) ||
          (cmd.kind === 'answer' && typeof cmd.card_id === 'string' && readDecision(cmd.decision) !== null)
        const runIt = async (): Promise<CmdOutcome> => {
          try {
            return await run(cmd as Cmd)
          } catch (e) {
            return { outcome: 'failed', message: e instanceof Error ? e.message : String(e) }
          }
        }
        const cmdId = cmd.cmd_id
        // Words wait in the engine till the tool call under way is done (`wait: false`): meanwhile
        // the loop goes on, so a stop still gets here ("stop and say first") and a restarted core is greeted
        // again at once, not after the words went in.
        // Waiting to be ready for the first words (`ready`) is waited for the same way: a stop still
        // gets here meanwhile. So is a command run from a reply, which may wait on its card.
        if (known && (cmd.kind === 'say' || cmd.kind === 'ready' || cmd.kind === 'run')) {
          void runIt().then((o) => this.postResult(cmdId, o))
          continue
        }
        out = known ? await runIt() : { outcome: 'failed', message: 'unknown command' }
        await this.postResult(cmdId, out)
      }
    })()
  }

  /**
   * `POST /v1/results`, again while the core is away or restarted (409: hello first): an answer lost
   * on the way would leave the phone saying "not sent" for words that went in.
   */
  private async postResult(cmd_id: string, out: CmdOutcome): Promise<void> {
    for (let i = 0; i < RESULT_TRIES; i++) {
      const r = await this.call('POST', '/v1/results', { ...this.ids(), cmd_id, ...out }, NORMAL_MS)
      if (r && r.status < 500 && r.status !== 409) return
      if (r?.status === 409 && !this.stopped) await this.hello()
      else await this.d.sleep(Math.min(30_000, 1_000 * 2 ** i))
    }
  }

  /** The conversation ended. A command it was given still has its result told. */
  stop() {
    this.serving = false
    this.stopped = true
  }
}
