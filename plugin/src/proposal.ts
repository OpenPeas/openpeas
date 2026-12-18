// "Suggest a new task": the Claude desktop app's main loop offers
// to split work off into a new session with `mcp__ccd_session__start_session`. The app shows its
// card on the computer only, and starts the session only on a click there or on words the person
// typed in that window (words this plugin hands in are refused, measured 2026-12-07 and 12-08).
// So the offer goes to the core, which shows it on the phone and the Mac and starts the task its
// own way when picked there. This plugin calls nothing for it: the window is told in words.
//
// - `own_initiative`: the call returns at once with the app's id for its card
//   ("… (task_id: task_a8aae322) …", measured 2026-12-08); the card waits until it is picked.
// - `offer`: the call waits for the person to pick on the computer ("New session" / "Do it here").
//   Nothing here can pick for them, so the core only says the window waits on the computer; the
//   offer is over when the call comes back.
// - `mcp__ccd_session__dismiss_task` with a `task_id`: the window withdrew one.

export const START_TOOL = 'mcp__ccd_session__start_session'
export const DISMISS_TOOL = 'mcp__ccd_session__dismiss_task'

export type ProposalEvent = {
  kind: 'proposal'
  id: string
  title: string
  prompt: string
  worktree?: boolean
  wait?: boolean
}

export type ProposalGoneEvent = { kind: 'proposal_gone'; id: string }

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** The app's id for its card, from the tool's result. */
export function proposalIdOf(result: string): string | undefined {
  return result.match(/\btask_id:\s*(task_[A-Za-z0-9]+)/)?.[1]
}

/**
 * What the offer says, for a main-loop call of the tool that offers rather than starts: the kind
 * (`own_initiative` or `offer`) and the fields the card shows. Undefined for anything else (a
 * subagent's call, `user_asked`, starting a proposal by its id).
 */
export function offerOf(
  tool: string,
  fields: Record<string, unknown>,
  agent: string | undefined,
): { initiation: 'own_initiative' | 'offer'; title: string; prompt: string; worktree?: boolean } | undefined {
  if (tool !== START_TOOL || agent !== undefined) return undefined
  const initiation = fields.initiation
  if (initiation !== 'own_initiative' && initiation !== 'offer') return undefined
  if (text(fields.proposal_id)) return undefined
  const title = text(fields.title)
  const brief = text(fields.prompt)
  const background = text(fields.background)
  const prompt = background ? (brief ? `${brief}\n\n${background}` : background) : brief
  if (!title && !prompt) return undefined
  const worktree = typeof fields.use_worktree === 'boolean' ? fields.use_worktree : undefined
  return worktree === undefined ? { initiation, title, prompt } : { initiation, title, prompt, worktree }
}

/** The `proposal` event once an `own_initiative` call came back with its id; none otherwise. */
export function proposalEvent(
  tool: string,
  fields: Record<string, unknown>,
  agent: string | undefined,
  result: string,
  failed: boolean,
): ProposalEvent | undefined {
  const o = offerOf(tool, fields, agent)
  if (!o || o.initiation !== 'own_initiative' || failed) return undefined
  const id = proposalIdOf(result)
  if (!id) return undefined
  const e: ProposalEvent = { kind: 'proposal', id, title: o.title, prompt: o.prompt }
  if (o.worktree !== undefined) e.worktree = o.worktree
  return e
}

/** The `proposal` event as an `offer` call starts waiting (keyed by the call's id); none otherwise. */
export function waitingOfferEvent(
  tool: string,
  fields: Record<string, unknown>,
  agent: string | undefined,
  callId: string | undefined,
): ProposalEvent | undefined {
  const o = offerOf(tool, fields, agent)
  if (!o || o.initiation !== 'offer' || !callId) return undefined
  return { kind: 'proposal', id: callId, title: o.title, prompt: o.prompt, wait: true }
}

/** The window withdrew an offer (a main-loop `dismiss_task` that did not fail). */
export function dismissedEvent(
  tool: string,
  fields: Record<string, unknown>,
  agent: string | undefined,
  failed: boolean,
): ProposalGoneEvent | undefined {
  if (tool !== DISMISS_TOOL || agent !== undefined || failed) return undefined
  const id = text(fields.task_id)
  return id ? { kind: 'proposal_gone', id } : undefined
}
