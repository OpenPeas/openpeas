// What Claude says while a turn runs, a step at a time.
// Each model request's result carries what it said in `answer` (Claude Code
// 2.1.333, measured 2026-12-01): the words before a tool call come
// with the step that calls it, so a long turn is no longer silent until it ends. `turn.complete`'s
// `answer` is the last step's words again: reported only when no step reported them.
//
// Words written in the thinking channel (2026-12-09): Claude Code
// Since 2.1.333 the default thinking display is `updates`: the progress lines Claude writes for the
// person ("the two old scripts are still running, please...") stream in thinking blocks, and real
// thinking has no text in that mode (signature block only). The desktop app shows them as body text,
// but `answer` holds only text blocks, so those lines were lost on the Mac and phone. The plugin
// collects the text-bearing part of this step's thinking stream (`notes`) and reports it together
// with the step's body, before it.

/** A `text` event for the core (`text`). */
export type SaidEvent = {
  kind: 'text'
  turn_id: string
  /** The step in the turn (`turn.step` `index`); none for the end-of-turn fallback. */
  step?: number
  /** Said before a tool call: the turn goes on after it. */
  mid?: true
  text: string
}

export class Said {
  /** The turn and the step's `answer` last reported from a step. */
  private last: { turn: string; text: string } | undefined

  /**
   * A main-loop step ended: its words, when it said any. `notes`: the words its thinking stream
   * carried (the progress lines of the `updates` display), said before its answer.
   */
  step(turnId: string, index: number, result: unknown, notes = ''): SaidEvent | null {
    const r = typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {}
    const answer = typeof r.answer === 'string' ? r.answer : ''
    const text = [notes, answer].filter((x) => x.trim() !== '').join('\n\n')
    if (text.trim() === '') return null
    this.last = { turn: turnId, text: answer }
    return {
      kind: 'text',
      turn_id: turnId,
      step: index,
      ...(r.stopReason === 'tool_use' ? { mid: true as const } : {}),
      text,
    }
  }

  /** The turn ended: its answer, unless the last step reported it already. */
  complete(turnId: string, answer: string | undefined): SaidEvent | null {
    const told = this.last?.turn === turnId && this.last.text === answer
    if (this.last?.turn === turnId) this.last = undefined
    if (!answer || told) return null
    return { kind: 'text', turn_id: turnId, text: answer }
  }
}

/** A `turn.step` stream chunk's thinking words, kept by block (`notes` of [`Said.step`]). */
export function noteThinking(notes: Map<number, string>, chunk: unknown): void {
  const c = typeof chunk === 'object' && chunk !== null ? (chunk as Record<string, unknown>) : {}
  if (c.kind !== 'thinking' || typeof c.text !== 'string' || c.text === '') return
  const i = typeof c.index === 'number' ? c.index : 0
  notes.set(i, (notes.get(i) ?? '') + c.text)
}

/** The step's thinking words in block order, each block's trimmed, blank ones left out. */
export function notesOf(notes: Map<number, string>): string {
  return [...notes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, t]) => t.trim())
    .filter(Boolean)
    .join('\n\n')
}
