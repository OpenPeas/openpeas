// What the window asks the person as its turn ends ("the window asks you"): the desktop
// app's next-step box is a tool call, `mcp__ccd_turn__wrap_up`, whose `ask` is one question and
// whose `actions` are its buttons. A reply button (no `action`) is the person's words back to the
// window, so the phone can send its label as is. An app button (`action`: commit, create_pr, merge)
// is the desktop app's own: it goes too, marked, and the core shows it in plain words and asks the
// window to do it when picked; the other app
// buttons are left off. The box's `recap` goes with it, shown under the question.

export const NEXT_STEP_TOOL = 'mcp__ccd_turn__wrap_up'

/** A button in its order: a reply's words, or the desktop app's own (`app`). */
export type AskButton = { label?: string; app?: string }

export type AskEvent = {
  kind: 'ask'
  question: string
  /** The replies only, for a core older than `buttons`. */
  options: string[]
  /** All buttons in order, sent when one of them is the desktop app's own. */
  buttons?: AskButton[]
  /** The round's short summary. */
  recap?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The desktop app's buttons CouchShip can show in plain words. */
const APP_BUTTONS = new Set(['commit', 'create_pr', 'merge'])

/** The `ask` event for a tool call, or none: only the main loop's next-step box with a question. */
export function askEvent(
  tool: string,
  fields: Record<string, unknown>,
  agent: string | undefined,
): AskEvent | undefined {
  if (tool !== NEXT_STEP_TOOL || agent !== undefined) return undefined
  const question = typeof fields.ask === 'string' ? fields.ask.trim() : ''
  if (!question) return undefined
  const actions = Array.isArray(fields.actions) ? fields.actions : []
  const buttons: AskButton[] = actions
    .filter(isObj)
    .map((a): AskButton | undefined => {
      const app = typeof a.action === 'string' ? a.action : ''
      if (app) return APP_BUTTONS.has(app) ? { app } : undefined
      const label = typeof a.label === 'string' ? a.label.trim() : ''
      return label ? { label } : undefined
    })
    .filter((b): b is AskButton => b !== undefined)
    .slice(0, 4)
  const options = buttons.flatMap((b) => (b.label ? [b.label] : []))
  const e: AskEvent = { kind: 'ask', question, options }
  if (buttons.some((b) => b.app)) e.buttons = buttons
  const recap = typeof fields.recap === 'string' ? fields.recap.trim() : ''
  if (recap) e.recap = recap
  return e
}

// Windows with no next-step box (a terminal window; a background session CouchShip brought back
// to say the phone's words, measured 2026-11-25: the desktop app's tools are not there) register
// the question with CouchShip's own tool instead. It costs the person a few lines of their own usage each turn.

/** The tool's short name; the model calls it as `mcp__couchship__ask`. */
export const ASK_TOOL_NAME = 'ask'
export const ASK_TOOL = `mcp__couchship__${ASK_TOOL_NAME}`

export const ASK_TOOL_SPEC = {
  name: ASK_TOOL_NAME,
  description:
    "Leave the one question your turn ends on with CouchShip, so the user can answer it from their phone or Mac when they are away from this computer. Call it once, just before your final message, only when you stop to wait for the user's reply or decision. Do not call it when nothing waits on the user, and not when the desktop next-step tool (mcp__ccd_turn__wrap_up) is available: its `ask` does this already.",
  inputSchema: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description:
          "The question, in the user's language, short and complete on its own (they may read it on a phone without this conversation).",
      },
      replies: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 4,
        description:
          'Up to 4 short replies, each written as the user\'s own words back to you (for example "Yes, merge it"); tapping one sends it to you as is. Leave out when only a free answer fits.',
      },
    },
    required: ['question'],
  },
  isDeferred: false,
} as const

/** The `ask` event for a call of CouchShip's own tool, or none when it has no question. */
export function askToolEvent(input: Record<string, unknown>, agent: string | undefined): AskEvent | undefined {
  if (agent !== undefined) return undefined
  const question = typeof input.question === 'string' ? input.question.trim() : ''
  if (!question) return undefined
  const replies = Array.isArray(input.replies) ? input.replies : []
  const options = replies
    .map((r) => (typeof r === 'string' ? r.trim() : ''))
    .filter((r) => r.length > 0)
    .slice(0, 4)
  return { kind: 'ask', question, options }
}

export const ASK_SECTION_ID = 'couchship:ask-before-you-stop'

export const ASK_TEXT = [
  '# Questions the user answers from their phone',
  'The user may be away from this computer and answer you from the CouchShip app on their phone.',
  `When your turn ends waiting on the user (a decision, a go-ahead, or a reply you need before going on), leave that question with them: if the desktop next-step tool \`mcp__ccd_turn__wrap_up\` is available, put it in its \`ask\` with reply buttons as usual; otherwise call \`${ASK_TOOL}\` once, just before your final message, with the question and up to 4 short replies.`,
  'Do neither when nothing waits on the user.',
].join('\n')

/** The sections with ours added last (session side), once. */
export function withAsk<T extends { id: string; text: string; scope?: string }>(
  sections: readonly T[],
): (T | { id: string; text: string; scope: 'session' })[] {
  if (sections.some((s) => s.id === ASK_SECTION_ID)) return [...sections]
  return [...sections, { id: ASK_SECTION_ID, text: ASK_TEXT, scope: 'session' as const }]
}
