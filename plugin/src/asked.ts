// A question or a permission that went back to the window (the core quit or let it go), answered from
// the phone after all. The window's own dialog
// is up inside the tool call; the plugin's `tool.call` hook is around that call, and one that returns
// while `next` is pending takes the dialog away (the type file; measured 2026-12-04 in a terminal
// and in a window hosted as the Claude app does).
//
// A question: the answer is returned as the tool's result, the turn goes on. Anything that runs (a
// command, a file, a plan): the call is refused with the person's word, and Claude makes the same
// call again, which the core allows once. Not run from here: a second `next` would leave the first
// dialog up until the command ends, and a click on it would run the command twice (measured).

import type { CmdOutcome, Decision } from './link.ts'
import { canon } from './waiting.ts'

const ASK = 'AskUserQuestion'

/** What Claude reads when the person allowed, from here, a step whose dialog was still up. */
export const AGAIN =
  'The user allowed this from CouchShip while it was waiting. It has not run yet: make exactly the same tool call again now, with the same input.'

type Given = { result: unknown } | { deny: string }

interface Call {
  tool: string
  agent: string | undefined
  input: string | undefined
  raw: Record<string, unknown>
  give: (g: Given) => void
}

/** The input to compare by; one that cannot be written as JSON matches nothing. */
const key = (v: unknown): string | undefined => {
  try {
    return canon(v)
  } catch {
    return undefined
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export class Asked {
  private calls = new Map<string, Call>()
  /** card id → the tool, subagent and input it was raised for. */
  private cards = new Map<string, { tool: string; agent: string | undefined; input: string | undefined }>()

  /** A tool call begins: `given` resolves when the person's answer to its dialog came from here. */
  begin(
    id: string,
    tool: string,
    raw: Record<string, unknown>,
    agent?: string,
  ): { given: Promise<Given>; done(): void } {
    let give: (g: Given) => void = () => {}
    const given = new Promise<Given>((ok) => {
      give = ok
    })
    const call: Call = { tool, agent, input: key(raw), raw, give }
    this.calls.set(id, call)
    return {
      given,
      done: () => {
        this.calls.delete(id)
        for (const [card, c] of this.cards) {
          if (c.tool === call.tool && c.agent === call.agent && c.input === call.input) this.cards.delete(card)
        }
      },
    }
  }

  /**
   * A call of this tool, subagent and input is still under way: its dialog may still be up (the
   * same matching as `answer`: the same input, or the only call of that tool when another hook
   * rewrote it).
   */
  open(tool: string, input: unknown, agent?: string): boolean {
    const of = [...this.calls.values()].filter((x) => x.tool === tool && x.agent === agent)
    const k = key(input)
    return of.some((x) => x.input !== undefined && x.input === k) || of.length === 1
  }

  /** A call whose permission was asked is still under way: its own dialog may be the one up. */
  anyUp(): boolean {
    const raised = [...this.cards.values()]
    return [...this.calls.values()].some((x) => raised.some((c) => c.tool === x.tool && c.agent === x.agent))
  }

  /** A card was raised for a call's permission. */
  raised(card: string, tool: string, input: unknown, agent?: string) {
    this.cards.set(card, { tool, agent, input: key(input) })
  }

  /**
   * The core's `answer`: `answered`; `not_waiting`, the call of that card is over; or `unknown_card`,
   * a card this load of the plugin never raised.
   */
  answer(card: string, d: Decision): CmdOutcome {
    const c = this.cards.get(card)
    if (!c) return { outcome: 'unknown_card' }
    const of = [...this.calls].filter(([, x]) => x.tool === c.tool && x.agent === c.agent)
    // The same input; or, when another hook rewrote it, the only call of that tool waiting.
    const hit =
      of.find(([, x]) => x.input !== undefined && x.input === c.input) ?? (of.length === 1 ? of[0] : undefined)
    if (!hit) return { outcome: 'not_waiting' }
    const [id, call] = hit
    let g: Given
    if (d.behavior === 'deny') g = { deny: d.message ?? 'The user denied this from CouchShip.' }
    else if (call.tool === ASK) {
      const answers = d.updatedInput?.answers
      if (!isObj(answers)) return { outcome: 'failed', message: 'no answers' }
      g = { result: { questions: call.raw.questions, answers } }
    } else g = { deny: AGAIN }
    this.calls.delete(id)
    this.cards.delete(card)
    call.give(g)
    return { outcome: 'answered' }
  }
}
