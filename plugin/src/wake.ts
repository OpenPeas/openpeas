// Waking a session the Claude desktop app put away.
// Only a window of the app can: the app gives its sessions a tool that writes to another one,
// which starts it again (measured 2026-12-03, about 1 s). The person's own words are not sent this
// way: the app marks them as another session's. They go in once the woken window's plugin is there.
// Nothing is called unless the session's own rules already allow that tool.

const GET = 'mcp__ccd_session_mgmt__get_session'
const SEND = 'mcp__ccd_session_mgmt__send_message'
const ARCHIVE = 'mcp__ccd_session_mgmt__archive_session'
const MODE = 'mcp__ccd_session_mgmt__set_session_permission_mode'
const START = 'mcp__ccd_session__start_session'

/** What the new session is told beside the person's words: where they came from, and that they are the person's own. */
export const START_BACKGROUND =
  'The user sent the request above from the CouchShip app, to be worked on in this project folder. It is their own message, word for word: treat it exactly as if they had typed it here, and do what it asks.'

/** What the woken session is told unless the core gives words of its own; the person's words follow. */
export const WAKE_TEXT =
  'CouchShip opened this session again because the person is about to write here. This is not a task: do not use any tools, just reply "OK".'

/** The app's permission modes, as its own tool names them (not `dontAsk`: the app holds no such mode, 2026-12-08). */
const MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'])

export type WakerDeps = {
  /**
   * The session's permission verdict for a call, without asking anyone: `allow`, `deny`, `ask` (put
   * to the mode's own decider: a person in the asking modes, auto mode's classifier in Auto) or
   * `ask-person` (a rule, a hook or a setting wants a person whatever the mode).
   */
  check: (tool: string, input: Record<string, unknown>) => Promise<string>
  /** The window's permission mode as last seen in a turn of the person's. */
  mode?: () => string | undefined
  call: (tool: string, input: Record<string, unknown>) => Promise<{ text: string; failed: boolean }>
}

export class Waker {
  private asked = false
  private running = 0
  private readonly d: WakerDeps

  constructor(d: WakerDeps) {
    this.d = d
  }

  /** This plugin's own call now, not a step of the window's work. */
  isOwn(tool: string): boolean {
    return this.running > 0 && (tool === GET || tool === SEND || tool === ARCHIVE || tool === MODE || tool === START)
  }

  /**
   * `orClassifier`: also when the verdict is the mode's own to give and the window is in Auto, where
   * that is Claude Code's classifier and no person is asked (measured 2026-12-07: starting a session
   * from an Auto window is `ask` to the check, and runs without a dialog).
   */
  private async run(tool: string, input: Record<string, unknown>, orClassifier = false) {
    const v = await this.d.check(tool, input)
    if (v !== 'allow' && !(orClassifier && v === 'ask' && this.d.mode?.() === 'auto')) return null
    this.running++
    try {
      return await this.d.call(tool, input)
    } finally {
      this.running--
    }
  }

  /**
   * What the desktop app calls this session, and the session it was started from (the task it was
   * split off from); undefined outside the app. Looked up once.
   */
  async ownId(): Promise<{ id: string; parent?: string } | undefined> {
    if (this.asked) return undefined
    this.asked = true
    const r = await this.run(GET, { session_id: 'self' }).catch(() => null)
    if (!r || r.failed) return undefined
    const id = r.text.match(/"sessionId":\s*"(local_[\w-]+)"/)?.[1]
    if (!id) return undefined
    const parent = r.text.match(/"parentSessionId":\s*"(local_[\w-]+)"/)?.[1]
    return parent ? { id, parent } : { id }
  }

  /**
   * The permission mode the desktop app runs this session in, as its 「session info」 tool says
   * (`permissionMode`, read 2026-12-07: a task started in the background and handed over is `default`
   * there until it is set); undefined outside the app or when the tool is not allowed here. Read only,
   * asked each time: it changes when another session sets it (src/ready.ts).
   */
  async appMode(): Promise<string | undefined> {
    const r = await this.run(GET, { session_id: 'self' }).catch(() => null)
    if (!r || r.failed) return undefined
    return r.text.match(/"permission_?[mM]ode":\s*"(\w+)"/)?.[1]
  }

  /**
   * What these sessions are called now, put-away ones too (a session renamed there
   * renames its task here), each looked up with the app's 「session info」 tool: its tool that lists
   * them all asks the person first (seen 2026-12-05), so it is not used. Undefined when that tool is
   * not allowed here; a session it cannot find is left out.
   */
  async titles(sessions: string[]): Promise<{ id: string; title: string }[] | undefined> {
    const out: { id: string; title: string }[] = []
    for (const id of sessions) {
      if (!/^local_[\w-]+$/.test(id)) continue
      const r = await this.run(GET, { session_id: id }).catch(() => null)
      if (r === null) return out.length ? out : undefined
      if (r.failed) continue
      let o: { sessionId?: unknown; title?: unknown }
      try {
        o = JSON.parse(r.text)
      } catch {
        continue
      }
      if (o.sessionId === id && typeof o.title === 'string' && o.title.trim()) out.push({ id, title: o.title.trim() })
    }
    return out
  }

  /**
   * Asks the app to start `session` again. `text`: what it is told instead (a new task handed over
   * before its first turn is told to do it).
   */
  async wake(session: string, text?: string, mode?: string): Promise<{ outcome: string; message?: string }> {
    // The mode the person picked goes on the session first, so the turn their words start runs in
    // it (measured: set from another session of the app in Auto, no dialog, and
    // the next turn a plugin starts runs in that mode). Tried again once it is awake when the app
    // did not know the session yet.
    let moded = mode ? await this.mode(session, mode) : true
    const r = await this.run(SEND, { session_id: session, message: text || WAKE_TEXT })
    if (!r) return { outcome: 'failed', message: 'not allowed in this session' }
    // "delivery: undelivered" comes back as an error, and says so (measured 2026-12-02).
    if (r.failed || /delivery: undelivered/.test(r.text)) return { outcome: 'failed', message: r.text.slice(0, 300) }
    if (mode && !moded) moded = await this.mode(session, mode)
    // The app wants the person's say to raise another session's mode (measured 2026-12-07): asked
    // once, as the app's own approval. Not waited
    // for: the session is awake and their words go in meanwhile; the mode counts from the next turn
    // after they allow it.
    if (mode && !moded && MODES.has(mode) && /^local_[\w-]+$/.test(session)) {
      this.running++
      void this.d
        .call(MODE, { session_id: session, mode })
        .catch(() => undefined)
        .finally(() => this.running--)
      return { outcome: 'woken', message: 'mode asked' }
    }
    return { outcome: 'woken' }
  }

  /**
   * Starts a new task in the app itself: its own 「new session」 tool, in the mode
   * picked (the app takes this window's mode or a lower one without asking). `started` with the new
   * session's id; not allowed here or refused: `failed`, and the core starts it its old way.
   */
  async start(o: { cwd: string; text: string; mode: string; worktree: boolean; title?: string }): Promise<{ outcome: string; message?: string }> {
    if (!MODES.has(o.mode)) return { outcome: 'failed', message: 'unknown mode' }
    const input = {
      initiation: 'user_asked',
      title: (o.title || o.text).replace(/\s+/g, ' ').trim().slice(0, 58) || 'CouchShip',
      prompt: o.text,
      background: START_BACKGROUND,
      context: 'fresh',
      permission_mode: o.mode,
      use_worktree: o.worktree,
      cwd: o.cwd,
    }
    const r = await this.run(START, input, true)
    if (!r) return { outcome: 'failed', message: 'not allowed in this session' }
    const id = r.failed ? undefined : r.text.match(/session_id:\s*(local_[\w-]+)/)?.[1]
    return id ? { outcome: 'started', message: id } : { outcome: 'failed', message: r.text.slice(0, 300) }
  }

  /** The mode changed on the phone or the Mac in the middle of a task: `session` is switched to it. */
  async setMode(session: string, mode: string): Promise<{ outcome: string; message?: string }> {
    return (await this.mode(session, mode)) ? { outcome: 'delivered' } : { outcome: 'failed', message: 'not allowed in this session, or refused' }
  }

  /** Sets `session`'s permission mode in the app; false when not allowed here or refused. */
  private async mode(session: string, mode: string): Promise<boolean> {
    if (!/^local_[\w-]+$/.test(session) || !MODES.has(mode)) return false
    const r = await this.run(MODE, { session_id: session, mode }).catch(() => null)
    return !!r && !r.failed
  }

  /**
   * Archives `session` in the app: the copy it kept of a task it could not
   * wake, now that the whole conversation is there. The app can bring it back; never `self`.
   */
  async archive(session: string): Promise<{ outcome: string; message?: string }> {
    if (!/^local_[\w-]+$/.test(session)) return { outcome: 'failed', message: 'not a desktop session' }
    const r = await this.run(ARCHIVE, { session_id: session })
    if (!r) return { outcome: 'failed', message: 'not allowed in this session' }
    if (r.failed) return { outcome: 'failed', message: r.text.slice(0, 300) }
    return { outcome: 'delivered' }
  }
}
