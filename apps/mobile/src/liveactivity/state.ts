// What the Dynamic Island, lock screen Live Activity and Android ongoing notification show.
// Pure functions, tested in Node. While the app is open the phone computes it from the local ledger; while the app is not open the computer computes it and sends it via the push relay,
// so both sides must follow the same rules: the computer side implements this, see state.test.ts for samples.
// Field names are the field names of PPActivityAttributes.ContentState in the iOS widget (ios/CouchShipLiveActivity/PPActivityAttributes.swift); change both sides together.
import type { Card, Ledger } from '../sync/ledger.ts'
import type { ComputerView } from '../sync/multi.ts'
import { qid } from '../sync/multi.ts'
import { askedIds, runsNow, waitingCount, waitingInWindow, waitsOnYou } from '../sync/counts.ts'
import { looksSecret, looksSecretText } from './secret.ts'

/** What kind of thing the description line is about (the UI composes the same sentence as the Pane card by kind). */
export type LaKind = 'cmd' | 'web' | 'tool' | 'edit' | 'question' | 'plan' | 'merge' | 'release' | 'other'
/** What buttons to show: deny and allow / the options of a single choice / only "Open" */
export type LaAct = 'allow' | 'options' | 'open'

export type LaTop = {
  pc_id: string // Which computer (the answer is sent to it)
  card: string // Card id (the computer's own)
  task_id: string // Task id (the computer's own); "Open" goes to the task detail
  task: string // Task name
  pc?: string // Computer name: omitted when there is only one computer (same as Pane)
  since: number // When the wait started, in seconds
  k: LaKind
  t?: string // Raw text used to compose the description: command description, tool name, file name, question, plan title, branch, project
  n?: number // Merge card: number of commits
  f?: number // Merge card: number of files changed
  cmd?: string // The first part of the command (about 100 characters); omitted if it looks like it carries a secret
  act: LaAct
  opts?: { id: string; label: string }[] // Options of a single choice, at most 3
}

/** How that item looks after a tap and before it is dismissed (phone-local only, does not go through the server). */
export type LaUi = {
  s: 'sending' | 'queued' | 'failed' | 'expired' | 'handled'
  card: string
  c?: string
  title?: string
}

export type LaState = {
  v: 1
  w: number // Number waiting on you
  r: number // Number running
  plain: boolean // false: plaintext content is turned off, write counts only
  top?: LaTop // The most recently asked item (most recent first; it used to be the longest waiting)
  latest?: string // Only when something is running: the name of the most recently active task
  off?: string[] // Names of offline computers; when only one is connected or plaintext is off write ['*'] (the UI says "computer offline"). While locked the UI always says only "computer offline"
  ui?: LaUi
}

/** Maximum characters of the command start (the expanded Dynamic Island can fit two lines, 60 became 100). Change the computer background and the account service's same-named limits together. */
export const CMD_HEAD_MAX = 100
/** Maximum number of options for a single choice. */
export const OPTIONS_MAX = 3
/**
 * How wide each option may be to count as "about 4 characters or fewer": a CJK character counts 2, others count 1, total at most 8.
 * This is estimated for "3 in a row, about 110 wide each"; the limit for Latin letters such as English has not been fine-tuned.
 */
export const OPTION_WIDTH_MAX = 8

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u

export function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += WIDE.test(ch) ? 2 : 1
  return w
}

/** The start of the command: whitespace (including newlines) is collapsed into one space, and anything over 100 characters is cut and gets "…". */
export function cmdHead(cmd: string, max = CMD_HEAD_MAX): string {
  const flat = cmd.replace(/\s+/g, ' ').trim()
  const chars = [...flat]
  return chars.length <= max ? flat : `${chars.slice(0, max - 1).join('')}…`
}

// What looks like a secret, password or token (once recognized, not one character is pushed, only the description and "Open").
// The recognition of secret-looking text is the same set as the server's fallback (secret.ts, copied from services/account/src/push/secret.ts): commands use looksSecret (all rules),
// descriptions, task names, options and the latest task name use looksSecretText (without the three command-only rules that prefer false positives).
export { looksSecret, looksSecretText }

/** Whether a single choice's options can go directly on the Dynamic Island (at most 3, each about 4 characters or fewer). */
export function optionsFit(opts: { label: string }[]): boolean {
  return opts.length > 0 && opts.length <= OPTIONS_MAX && opts.every((o) => textWidth(o.label) <= OPTION_WIDTH_MAX)
}

/**
 * The description and buttons of one card on the Dynamic Island. If the description t (question text, plan title, branch name, file name, tool name) looks like it carries a secret,
 * t, options and command are all dropped and only "Open" is shown, as strict as the server fallback.
 */
export function topOf(
  c: Card,
  pcId: string,
  cardId: string,
  taskId: string,
  task: string,
  pcLabel: string | undefined,
): LaTop {
  const top = rawTop(c, pcId, cardId, taskId, task, pcLabel)
  if (top.t && looksSecretText(top.t)) {
    const { t: _t, opts: _o, cmd: _c, ...rest } = top as LaTop & { opts?: unknown; cmd?: unknown }
    return { ...rest, act: 'open' } as LaTop
  }
  return top
}

function rawTop(
  c: Card,
  pcId: string,
  cardId: string,
  taskId: string,
  task: string,
  pcLabel: string | undefined,
): LaTop {
  const since = Math.floor(Date.parse(c.since) / 1000) || 0
  const base = { pc_id: pcId, card: cardId, task_id: taskId, task, ...(pcLabel ? { pc: pcLabel } : {}), since }
  const allowable = (choices: unknown) => Array.isArray(choices) && choices.includes('allow')
  switch (c.kind) {
    case 'permission': {
      const p = c as Extract<Card, { kind: 'permission' }>
      const tool = p.tool ?? (p.command ? 'bash' : '')
      if (tool === 'edit' || tool === 'write') return { ...base, k: 'edit', t: p.file ?? '', act: 'open' }
      const act: LaAct = allowable(p.choices) ? 'allow' : 'open'
      if (tool === 'web_fetch') return { ...base, k: 'web', act }
      if (tool !== 'bash') return { ...base, k: 'tool', t: tool, act }
      const cmd = p.command ?? ''
      // Command looks like it carries a secret: the description is written, the command not one character, only "Open"
      // Description looks like a secret: neither the description nor the command (table in section 2.9)
      if (p.title && looksSecretText(p.title)) return { ...base, k: 'cmd', act: 'open' }
      if (looksSecret(cmd)) return { ...base, k: 'cmd', ...(p.title ? { t: p.title } : {}), act: 'open' }
      return { ...base, k: 'cmd', ...(p.title ? { t: p.title } : {}), ...(cmd ? { cmd: cmdHead(cmd) } : {}), act }
    }
    case 'question': {
      const q = c as Extract<Card, { kind: 'question' }>
      const opts = (q.options ?? []).map((o) => ({ id: o.id, label: o.label }))
      // A question asked in the window shows only "Open" on the lock screen
      const single = !q.multi && !q.free_text && !q.closing
      return single && optionsFit(opts) && !opts.some((o) => looksSecretText(o.label))
        ? { ...base, k: 'question', t: q.question, act: 'options', opts }
        : { ...base, k: 'question', t: q.question, act: 'open' }
    }
    case 'plan':
      return { ...base, k: 'plan', t: (c as Extract<Card, { kind: 'plan' }>).title, act: 'open' }
    case 'merge': {
      const m = c as Extract<Card, { kind: 'merge' }>
      return {
        ...base,
        k: 'merge',
        // No branch name: the description line says "done, N files changed, waiting for your confirmation"
        ...(m.files !== undefined ? { f: m.files } : {}),
        act: 'open',
      }
    }
    case 'release':
      return { ...base, k: 'release', t: (c as Extract<Card, { kind: 'release' }>).project, act: 'open' }
    default:
      return { ...base, k: 'other', act: 'open' }
  }
}

export type LaInput = {
  ledger: Ledger | null // Merged (multi.ts), ids carry the computer prefix
  computers: ComputerView[]
  plain: boolean // Plaintext switch: not turned off by the server and not by the user either
}

function splitId(q: string): { pc: string; id: string } {
  const i = q.indexOf('::')
  return i < 0 ? { pc: '', id: q } : { pc: q.slice(0, i), id: q.slice(i + 2) }
}

/**
 * The phone computes from the local ledger what the Dynamic Island should show. If there is neither (nothing waiting and nothing running) it returns null: the whole block is dismissed.
 * One block for the whole account, all computers computed together.
 */
export function buildLaState(x: LaInput): LaState | null {
  const l = x.ledger
  if (!l) return null
  // "Waiting" and "running" use the same rules as the home page and the tab bar (sync/counts.ts; the lock screen writes "2 waiting · 1 running", the home page has none).
  // It used to compute this itself: an item set to "later" that was still stuck in the window dialog counted as one waiting, and a window still running counted as one running; the computer core was changed to the same rules.
  const w = waitingCount(l.tasks, l.cards)
  // The item shown is picked only from cards that can be answered here: the questions sent back to the window (from_window) are not answered on the lock screen, but count in the totals and show the task name
  const waits = l.cards.filter((c) => waitsOnYou(c) && !c.from_window)
  const inDialog = [
    ...l.cards.filter((c) => waitsOnYou(c) && c.from_window).flatMap((c) => l.tasks.filter((t) => t.id === c.task_id)),
    ...waitingInWindow(l.tasks, l.cards),
  ]
  const asked = askedIds(l.cards)
  const running = l.tasks.filter((t) => runsNow(t, asked))
  const r = running.length
  if (w === 0 && r === 0) return null
  const s: LaState = { v: 1, w, r, plain: x.plain }
  const multi = x.computers.length > 1
  const offline = x.computers.filter((c) => !c.online && !c.connecting && !c.noLink) // Ones still connecting, or that the phone itself has not connected to, are not written as computer offline (sync/phase.ts)
  // When plaintext is off even the computer name is omitted (the push goes through Apple), only "computer offline" is written (the draft and the app were unified into a name list, ['*'] meaning no name)
  if (offline.length) s.off = multi && x.plain ? offline.map((c) => c.label) : ['*']
  if (!x.plain) return s // Plaintext off: counts only
  // What is waiting is only items stuck in their own window dialog (no card on this side; measured on a real device: it used to still fetch "the latest card", and with none it errored and the whole page crashed):
  // there are no options on a card to show, so write that task's name and tap "Open"
  if (waits.length > 0) {
    const c = [...waits].sort((a, b) => Date.parse(b.since) - Date.parse(a.since))[0]
    const task = l.tasks.find((t) => t.id === c.task_id)
    const { pc, id } = splitId(c.id)
    const name = task?.name ?? ''
    const top = topOf(c, pc, id, splitId(c.task_id).id, name, multi ? task?.pc_label : undefined)
    // Task name looks like a secret: replace with empty and show only "Open" (table in section 2.9)
    s.top = looksSecretText(name) ? (({ opts: _o, ...rest }) => ({ ...rest, task: '', act: 'open' as const }))(top) : top
  } else {
    const latest = inDialog[0] ?? [...running].sort((a, b) => Date.parse(b.last_activity) - Date.parse(a.last_activity))[0]
    if (latest && !looksSecretText(latest.name)) s.latest = latest.name
  }
  return s
}

/** "Allow" or an option tapped on the Dynamic Island: the id of that item in the merged ledger. */
export function cardQid(top: Pick<LaTop, 'pc_id' | 'card'>): string {
  return top.pc_id ? qid(top.pc_id, top.card) : top.card
}

/** Two identical contents within the same block need no update (saves power and Apple update quota). Identical means same since and same ui. */
export function sameLaState(a: LaState | null, b: LaState | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
