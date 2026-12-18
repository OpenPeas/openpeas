// What the main loop is doing inside one model request, as it streams:
// the request went out (Claude is thinking: what it thinks is
// not shown, a signed block with no words, measured 2026-12-09), it began writing
// its answer (the words so far), or it began a tool call (the tool, and the file or command once
// the arguments say it). Before, the phone and the Mac saw nothing between a step's start and its
// end: a 22-second think and a long answer looked the same as a stuck window.
//
// Only `turn.step` stream chunks (the plugin API's own, kinds `text`, `thinking`, `tool`, `input`,
// `stop`); nothing read from Claude Code's files. The words the step ends with still come as the
// `text` event (src/said.ts): `live` is only the moment, the core drops it when the step ends.

/** A `live` event for the core (`live`). */
export type LiveEvent = {
  kind: 'live'
  turn_id: string
  step: number
  /** `thinking`: the request went out, nothing visible yet; `writing`: words are coming; `tool`: a tool call is being written; `done`: the step is over. */
  phase: 'thinking' | 'writing' | 'tool' | 'done'
  /** `tool`: the tool's name, as Claude Code names it (`Bash`, `Edit`, `mcp__server__tool`). */
  tool?: string
  /** `tool`: the file (its name), the command, the search, once the arguments say it. */
  what?: string
  /** `writing`: the words so far (the step's visible text, cut at LIVE_TEXT). */
  text?: string
  /** The words were cut at LIVE_TEXT: the rest comes with the step's end. */
  cut?: true
}

/**
 * Words so far sent at most this often (the core sends the phone fewer still). 600: each one is a
 * request to the core and, with the task open on the Mac, a whole detail to its window; every
 * window at work sends them (400 before).
 */
export const LIVE_GAP_MS = 600
/** The words so far sent at most this long; the rest come whole when the step ends. */
export const LIVE_TEXT = 4000
/** A command or search shown at most this long. */
const WHAT_MAX = 200
/** A tool call's arguments read at most this far for what it is about. */
const JSON_MAX = 16 * 1024

type Chunk = { kind?: unknown; text?: unknown; name?: unknown; json?: unknown; index?: unknown }

/**
 * Without half a character: a cut through an emoji (or a tool's arguments still arriving) leaves
 * half of its pair, the core refuses the whole batch of events as not JSON it reads, and the
 * step's words in the same batch are lost with it.
 */
export const whole = (s: string) =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')

/** One field of a tool call's arguments, from the JSON so far (partial: the string may not be closed yet). */
export function argOf(json: string, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(json)
    if (!m) continue
    let v = m[1]
    // A string cut in the middle of an escape: drop the half of it.
    v = v.replace(/\\(u[0-9a-fA-F]{0,3})?$/, '')
    try {
      v = JSON.parse(`"${v}"`)
    } catch {
      continue
    }
    const one = v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] ?? ''
    const all = whole(one).trim()
    if (all) return all.length > WHAT_MAX ? `${whole(all.slice(0, WHAT_MAX))}…` : all
  }
  return undefined
}

/** The file's name alone: the phone's line is narrow, the path is in the step afterwards. */
const base = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p

/** What a tool call is about, from its arguments so far. */
export function whatOf(tool: string, json: string): string | undefined {
  const file = argOf(json, ['file_path', 'notebook_path', 'path'])
  if (/^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return file ? base(file) : undefined
  if (tool === 'Bash') return argOf(json, ['description', 'command'])
  if (tool === 'Grep' || tool === 'Glob') return argOf(json, ['pattern'])
  if (tool === 'Agent' || tool === 'Task') return argOf(json, ['description'])
  if (tool === 'WebSearch') return argOf(json, ['query'])
  if (tool === 'WebFetch') return argOf(json, ['url'])
  return undefined
}

/**
 * One main-loop request's moments. A new `start` forgets the last; `chunk` and `end` of a request
 * that is not the one under way (it was overtaken) say nothing.
 */
export class Live {
  private turn = ''
  private step = -1
  private phase: LiveEvent['phase'] = 'done'
  private words = ''
  private block = -1
  private tool: string | undefined
  private toolIndex = -1
  private json = ''
  private what: string | undefined
  private sentAt = 0
  private sentKey = ''

  private gap: number

  constructor(gap = LIVE_GAP_MS) {
    this.gap = gap
  }

  private mine(turnId: string, step: number) {
    return this.phase !== 'done' && turnId === this.turn && step === this.step
  }

  /** The request goes out: Claude is thinking. Always an event (a request tried again says so again). */
  start(turnId: string, step: number, now: number): LiveEvent {
    this.turn = turnId
    this.step = step
    this.words = ''
    this.block = -1
    this.tool = undefined
    this.toolIndex = -1
    this.json = ''
    this.what = undefined
    const ev: LiveEvent = { kind: 'live', turn_id: turnId, step, phase: 'thinking' }
    this.phase = 'thinking'
    this.sentAt = now
    this.sentKey = JSON.stringify(ev)
    return ev
  }

  /** A chunk of the stream: an event to report now, or null (nothing new, or too soon). */
  chunk(turnId: string, step: number, c: unknown, now: number): LiveEvent | null {
    if (!this.mine(turnId, step) || typeof c !== 'object' || c === null) return null
    const x = c as Chunk
    const index = typeof x.index === 'number' ? x.index : -1
    if (x.kind === 'text' && typeof x.text === 'string') {
      // Each text block of one response is a paragraph of the same words. Past LIVE_TEXT nothing
      // more is shown (the rest comes with the step's end), so nothing more is kept.
      if (this.words.length <= LIVE_TEXT) {
        if (this.block !== -1 && index !== this.block && this.words) this.words += '\n\n'
        this.words += x.text
      }
      this.block = index
      if (!this.words.trim()) return null
      return this.say('writing', now, this.phase !== 'writing')
    }
    if (x.kind === 'tool' && typeof x.name === 'string') {
      this.tool = x.name
      this.toolIndex = index
      this.json = ''
      this.what = undefined
      return this.say('tool', now, true)
    }
    if (x.kind === 'input' && typeof x.json === 'string' && index === this.toolIndex && this.tool) {
      // What a call is about is in the first of its arguments: a file written whole is not kept.
      if (this.json.length > JSON_MAX) return null
      this.json += x.json
      const what = whatOf(this.tool, this.json)
      if (what === undefined) return null
      // The first time it is known: at once; a command still growing: at the gap (what was
      // held back goes with the next piece after it; one already sent is not sent again).
      const first = this.what === undefined
      this.what = what
      return this.say('tool', now, first)
    }
    return null
  }

  /** The step is over, stopped or failed (its words go as `text`, its tools as `tool_start`). */
  end(turnId: string, step: number, now: number): LiveEvent | null {
    if (!this.mine(turnId, step)) return null
    return this.say('done', now, true)
  }

  private say(phase: LiveEvent['phase'], now: number, force: boolean): LiveEvent | null {
    if (!force && now - this.sentAt < this.gap) return null
    const ev: LiveEvent = { kind: 'live', turn_id: this.turn, step: this.step, phase }
    if (phase === 'writing') {
      const cut = this.words.length > LIVE_TEXT
      ev.text = cut ? whole(this.words.slice(0, LIVE_TEXT)) : this.words
      if (cut) ev.cut = true
    }
    if (phase === 'tool' && this.tool) {
      ev.tool = this.tool
      if (this.what) ev.what = this.what
    }
    const key = JSON.stringify(ev)
    if (key === this.sentKey) return null
    this.phase = phase
    this.sentAt = now
    this.sentKey = key
    return ev
  }
}
