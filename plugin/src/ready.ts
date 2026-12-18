// Ready for the person's first words. A new task CouchShip started in the background is handed to the Claude desktop app and
// woken there by another session's note. That note used to tell it to do the request, so the work
// ran in the note's turn: not a turn of the person's, and the app still had the session as Manual
// (the mode is set from the other session only once its note has gone). Now the note asks for
// nothing but "OK", and the core hands the person's first words in again as theirs
// (`$.prompt.submit({ asUser: true })`, the road every later sentence from the phone takes), once
// this says the window is ready:
// - the turn the note started is over, so the words start a turn of their own;
// - with a mode asked for: the desktop app runs this session in it, as the app itself says (its
//   「session info」 tool, read only).
// Both have a time limit: the words go in late rather than never. Nothing here sets a mode or
// allows anything: it only waits and looks.

/** How long the note's turn is waited for before the words go in anyway. */
export const TURN_WAIT_MS = 30_000
/** No turn begun or ended this long after the question: the note's turn is not coming (or is long over). */
export const NO_TURN_MS = 8_000
/**
 * How long the mode is waited for. Set from a window in Auto it takes a few seconds (auto mode's own
 * check); from any other the app asks the person once,
 * who has this long to answer before the task starts in the mode the app has.
 */
export const MODE_WAIT_MS = 30_000
/** The same when the app will not say what mode the session is in: nothing to see, a short wait. */
export const BLIND_WAIT_MS = 10_000
const TURN_POLL_MS = 200
const MODE_POLL_MS = 1_500

export type ReadyDeps = {
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** A main-loop turn is under way. */
  turnRunning: () => boolean
  /** How many main-loop turns ended since this plugin started. */
  turnsEnded: () => number
  /** The mode the desktop app runs this session in; undefined when it cannot be read here. */
  appMode: () => Promise<string | undefined>
}

/** What the core is told: why the wait ended, for its log. */
export type ReadyOutcome = { outcome: 'delivered'; message: string }

/**
 * Waits until this window is ready for the person's words; `mode`: the one the session was asked to
 * be set to (none, or `default`: only the turn is waited for).
 */
export async function ready(d: ReadyDeps, mode?: string): Promise<ReadyOutcome> {
  const t0 = d.now()
  const waited = () => d.now() - t0
  let turn = 'turn over'
  for (;;) {
    const running = d.turnRunning()
    if (!running && d.turnsEnded() > 0) break
    if (!running && waited() >= NO_TURN_MS) {
      turn = 'no turn seen'
      break
    }
    if (waited() >= TURN_WAIT_MS) {
      turn = 'turn still running'
      break
    }
    await d.sleep(TURN_POLL_MS)
  }
  if (!mode || mode === 'default') return { outcome: 'delivered', message: `${turn}; no mode asked` }
  const m0 = d.now()
  for (;;) {
    const seen = await d.appMode().catch(() => undefined)
    if (seen === mode) return { outcome: 'delivered', message: `${turn}; mode ${seen}` }
    const sinceAsked = d.now() - m0
    if (seen === undefined && sinceAsked >= BLIND_WAIT_MS)
      return { outcome: 'delivered', message: `${turn}; mode not readable` }
    if (sinceAsked >= MODE_WAIT_MS) return { outcome: 'delivered', message: `${turn}; mode still ${seen}` }
    await d.sleep(MODE_POLL_MS)
  }
}
