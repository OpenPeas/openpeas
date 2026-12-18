// Cards the plugin is waiting on, and when to stop waiting (see waiting.nodetest.ts for why).
//
// A card is matched to its tool call by tool name, subagent and the input as written: the
// PermissionRequest hook carries no tool_use_id (Claude Code 2.1.322 type file: tool_name,
// tool_input, permission_suggestions and the common agent_id only).

export type Reason = 'tool_started' | 'turn_ended' | 'aborted'

interface Card {
  ac: AbortController
  tool: string
  agent: string | undefined
  input: string
}

/** JSON with the keys sorted, so the same input written in another key order compares equal. */
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : x,
  ) ?? ''

export class Waiting {
  private cards = new Map<number, Card>()
  private next = 0

  /**
   * A card raised for a call of `tool` with `input` (in `agent`, a subagent): its signal aborts
   * when the computer answered first; `done()` when the hook ends.
   */
  add(tool: string, input?: unknown, agent?: string): { signal: AbortSignal; done: () => void } {
    const id = this.next++
    const ac = new AbortController()
    this.cards.set(id, { ac, tool, agent, input: canon(input) })
    return { signal: ac.signal, done: () => this.cards.delete(id) }
  }

  /**
   * A call of `tool` with `input` is over (it ran, or was refused): its waiting card was answered
   * on the computer. Only the card with the same input goes. None goes when no card has it: the
   * call that ended may never have raised one (a rule let it run), so a card still waiting for
   * the phone is never taken back; a card whose input another hook rewrote waits for the turn's end.
   */
  toolEnded(tool: string, input?: unknown, agent?: string, failed = false) {
    const key = canon(input)
    for (const [id, w] of this.cards) {
      if (w.tool !== tool || w.agent !== agent || w.input !== key) continue
      // Ended in an error (the window stopped, the call interrupted or refused): not an answer the
      // person gave on the computer, so the core waits a moment for the window's end (2026-11-25).
      w.ac.abort(failed ? 'aborted' : 'tool_started')
      this.cards.delete(id)
      return
    }
  }

  /** The turn is over: nothing is waited on any more. */
  turnEnded() {
    for (const [id, w] of this.cards) {
      w.ac.abort('turn_ended')
      this.cards.delete(id)
    }
  }

  size(): number {
    return this.cards.size
  }
}
