// What is written at each position of the Dynamic Island, lock screen card and Android ongoing notification. Pure functions, tested in Node.
// The Android ongoing notification uses the text composed here directly; the iOS widget (Swift, ios/CouchShipLiveActivity/LiveActivityViews.swift) composes it itself by the same rules,
// because while the app is not open the content is pushed straight to the widget and does not pass through here. A change on one side must be mirrored on the other.
import { shortProject, toolName } from '../ui/fmt.ts'
import type { LaState, LaTop } from './state.ts'

type Tr = (key: string, opts?: Record<string, unknown>) => string

export type LaButton = { id: string; label: string; kind: 'deny' | 'allow' | 'option' | 'open' }

export type LaView = {
  /** Right side of the collapsed Dynamic Island, small circle: with items waiting it shows the count (yellow); with only running ones a green dot plus the count */
  compact: { tone: 'waiting' | 'running'; n: number }
  /** Locked (person not recognized yet), or plaintext turned off: only counts, and only "Open" */
  locked: { lines: string[]; buttons: LaButton[] }
  /** Lock screen card after the person is recognized, expanded Dynamic Island */
  full: {
    title: string // Task name (· computer name); when only running it is "{M} tasks running"
    titleTone: 'normal' | 'running'
    desc: string // One-line description; when only running it is the name of the most recently active task
    cmd?: string // The start of the command (monospace)
    notice?: { text: string; tone: 'muted' | 'error' } // Hint after a tap
    buttons: LaButton[]
    foot?: string // Bottom line
  }
}

/** The description line: the same text as the Pane card. */
export function laDesc(top: LaTop, tr: Tr): string {
  switch (top.k) {
    case 'cmd':
      return top.t ? tr('pane.runCommandTitle', { title: top.t }) : tr('pane.runOneCommand')
    case 'web':
      return tr('pane.readWeb')
    case 'tool':
      return tr('pane.useTool', { tool: toolName(top.t ?? '') })
    case 'edit':
      return tr('pane.editFile', { file: top.t ?? '' })
    case 'question':
      return top.t ?? ''
    case 'plan':
      return tr('pane.planTitle', { title: top.t ?? '' })
    case 'merge':
      return top.f !== undefined ? tr('pane.mergeShort', { n: top.f }) : (top.t ?? '')
    case 'release':
      return tr('pane.releaseTitle', { project: shortProject(top.t) })
    default:
      return tr('pane.unknownCard')
  }
}

export function laButtons(top: LaTop | undefined, tr: Tr): LaButton[] {
  const open: LaButton = { id: 'open', label: tr('la.open'), kind: 'open' }
  if (!top) return []
  if (top.act === 'allow')
    return [
      { id: 'deny', label: tr('pane.deny'), kind: 'deny' },
      { id: 'allow', label: tr('pane.allow'), kind: 'allow' },
    ]
  if (top.act === 'options' && top.opts?.length)
    return top.opts.map((o) => ({ id: o.id, label: o.label, kind: 'option' as const }))
  return [open]
}

/** Bottom line: "{N} more waiting · {M} running"; a missing half is not written; computer offline is added at the end (sections 2.2 and 4). */
export function laFoot(s: LaState, tr: Tr): string | undefined {
  const parts: string[] = []
  if (s.w > 1) parts.push(tr('la.more', { n: s.w - 1 }))
  if (s.r > 0) parts.push(tr('la.running', { n: s.r }))
  parts.push(...offParts(s, tr))
  return parts.length ? parts.join(' · ') : undefined
}

/** Locked: only counts; computer offline is written only as "computer offline" without saying which one, even with several computers. */
function lockedLines(s: LaState, tr: Tr): string[] {
  const lines: string[] = []
  if (s.w > 0) lines.push(tr('la.needYou', { n: s.w }))
  if (s.r > 0) lines.push(tr('la.running', { n: s.r }))
  if (s.off?.length) lines.push(tr('la.offline'))
  return lines
}

/** The offline half: with plaintext off the computer name is not written (the push does not carry it anyway, this is a second guard). */
function offParts(s: LaState, tr: Tr): string[] {
  if (!s.off?.length) return []
  if (!s.plain) return [tr('la.offline')]
  return s.off.map((name) => (name === '*' ? tr('la.offline') : tr('la.offlineNamed', { name })))
}

export function laView(s: LaState, tr: Tr): LaView {
  const compact = s.w > 0 ? { tone: 'waiting' as const, n: s.w } : { tone: 'running' as const, n: s.r }
  const open: LaButton = { id: 'open', label: tr('la.open'), kind: 'open' }
  const locked = { lines: lockedLines(s, tr), buttons: s.w > 0 ? [open] : [] }
  const top = s.plain ? s.top : undefined
  if (!top) {
    // Only running (or plaintext off): the first three items become "{M} tasks running" plus the name of the most recently active task, no buttons, bottom line not written
    if (s.w === 0) {
      const off = offParts(s, tr)
      return {
        compact,
        locked,
        full: {
          title: tr('la.tasksRunning', { n: s.r }),
          titleTone: 'running',
          desc: s.plain ? (s.latest ?? '') : '',
          buttons: [],
          foot: off.length ? off.join(' · ') : undefined,
        },
      }
    }
    // Plaintext off: expanded and lock screen cards write only counts, and the button is only "Open"
    return {
      compact,
      locked,
      full: {
        title: tr('la.needYou', { n: s.w }),
        titleTone: 'normal',
        desc: '',
        buttons: [open],
        foot: laFoot({ ...s, w: 1 }, tr),
      },
    }
  }
  const full: LaView['full'] = {
    // When the task name is blanked (looks like a secret, blanked by the server or the phone) write "an untitled task"
    title: top.pc ? `${taskName(top, tr)} · ${top.pc}` : taskName(top, tr),
    titleTone: 'normal',
    desc: laDesc(top, tr),
    ...(top.k === 'cmd' && top.cmd ? { cmd: top.cmd } : {}),
    buttons: laButtons(top, tr),
    foot: laFoot(s, tr),
  }
  const ui = s.ui && s.ui.card === top.card ? s.ui : undefined
  if (ui) {
    // The hint replaces the button position; on "not delivered" the buttons come back, the hint goes under the description, and the bottom line is not written then
    const choice = ui.c ?? ''
    if (ui.s === 'failed')
      return { compact, locked, full: { ...full, notice: { text: tr('pane.failed'), tone: 'error' }, foot: undefined } }
    const text =
      ui.s === 'sending'
        ? tr('pane.sending', { choice })
        : ui.s === 'queued'
          ? tr('pane.queued', { choice })
          : ui.s === 'expired'
            ? tr('pane.expired')
            : tr('pane.handledOnPc', { title: ui.title ?? full.desc })
    return { compact, locked, full: { ...full, notice: { text, tone: 'muted' }, buttons: [] } }
  }
  return { compact, locked, full }
}

/** The collapsed line of the Android ongoing notification: "{N} waiting · {M} running" (section 4a); a missing half is not written. */
export function androidCollapsed(s: LaState, tr: Tr): string {
  const parts: string[] = []
  if (s.w > 0) parts.push(tr('la.needYou', { n: s.w }))
  if (s.r > 0) parts.push(tr('la.running', { n: s.r }))
  return parts.join(' · ')
}

/** The task name in the Dynamic Island title: when empty write "an untitled task" */
export function taskName(top: Pick<LaTop, 'task'>, tr: Tr): string {
  return top.task.trim() || tr('la.untitledTask')
}
