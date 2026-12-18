// A one-line command from Claude's reply, run from the phone or the Mac.
// Typed `! cmd` from a plugin is not Claude Code's bash
// mode (measured 2026-12-08): the words go to Claude. So the plugin runs the command with
// the window's own Bash tool, word for word, then says the command and what it printed as the
// person, so Claude sees it and carries on.
//
// A plugin's own `$.tool.call` is not held to the person's permission rules (only managed deny
// rules; measured the same day: a command a deny rule covers ran). So Claude Code's check is asked
// first (`$.tool.check`): `allow` runs it, `deny` does not, `ask` is a card for the person, as the
// window's own permission dialog would be, and only their allow runs it.
//
// Only what Claude said: a command Claude did not show
// with a "Run" button in this window since the plugin loaded (a phone sending any words, or a plugin that
// reloaded and forgot) is always a card, whatever the mode or the rules say. The person's own hooks
// (PreToolUse) still run on the call and can refuse it (measured 2026-12-08 11:13).

/** Longest output said back; the rest is cut and the words say so. */
export const OUTPUT_MAX = 8_000

export type RunCheck = { decision: 'allow' | 'ask' | 'deny'; reason?: string; rule?: string }
export type RunAnswer = 'allow' | 'deny' | 'none'
export type RunBash = { text: string; failed: boolean; deny?: string }

export type RunDeps = {
  /** Claude Code's permission check for this command (`$.tool.check`). */
  check: (command: string) => Promise<RunCheck>
  /** A card for the person on the phone and the Mac (the permission card); `none`: nobody answered.
   *  `mustAsk` when Claude did not show the command: the core then lets no automatic tier answer it. */
  ask: (command: string, mustAsk: boolean) => Promise<RunAnswer>
  /** The window's own Bash tool (`$.tool.call`). */
  bash: (command: string) => Promise<RunBash>
  /** Said as the person (`$.prompt.submit`); `drop` when the window would not take it. */
  submit: (text: string) => Promise<{ drop?: string }>
  /** Claude showed this command with a "Run" button in this window since the plugin loaded. */
  heard: (command: string) => boolean
}

export type RunOutcome = { outcome: 'delivered' | 'refused' | 'ran_not_handed' | 'failed'; message?: string }

/** The command as it goes to Bash: one line, no surrounding blanks. Anything else is not run. */
export function oneLine(command: string): string | null {
  const c = command.trim()
  return c !== '' && !/[\r\n]/.test(c) ? c : null
}

/** Backticks longer than any run of them in `text`, at least `min`. */
function ticks(text: string, min: number): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  return '`'.repeat(Math.max(min, longest + 1))
}

/** `text` as inline code, whatever backticks it holds. */
function code(text: string): string {
  const t = ticks(text, 1)
  return t.length === 1 ? `${t}${text}${t}` : `${t} ${text} ${t}`
}

/** What Claude is told, as the person: the command, whether it failed, and what it printed (cut). */
export function wordsFor(command: string, out: string, failed: boolean): string {
  const cut = out.length > OUTPUT_MAX
  const shown = cut ? out.slice(0, OUTPUT_MAX) : out
  const lines = [`I ran this command from CouchShip: ${code(command)}`]
  if (failed) lines.push('It ended with an error.')
  if (shown.trim() === '') {
    lines.push('It printed nothing.')
  } else {
    const f = ticks(shown, 3)
    lines.push('Output:', f, shown, f)
  }
  if (cut) lines.push(`(Output cut: the first ${OUTPUT_MAX} of ${out.length} characters.)`)
  return lines.join('\n')
}

export async function runCommand(command: string, d: RunDeps): Promise<RunOutcome> {
  const c = oneLine(command)
  if (c === null) return { outcome: 'failed', message: 'not a one-line command' }
  const k = await d.check(c)
  if (k.decision === 'deny') return { outcome: 'refused', message: k.rule ? `rule: ${k.rule}` : `check: ${k.reason ?? 'denied'}` }
  // Not shown by Claude: the core must ask a person, whatever its tier would say.
  const unheard = !d.heard(c)
  if (k.decision === 'ask' || unheard) {
    const a = await d.ask(c, unheard)
    if (a === 'deny') return { outcome: 'refused', message: 'person' }
    if (a === 'none') return { outcome: 'refused', message: 'no_answer' }
  }
  const r = await d.bash(c)
  if (r.deny !== undefined) return { outcome: 'refused', message: `check: ${r.deny}` }
  const s = await d.submit(wordsFor(c, r.text, r.failed))
  // Ran, but the window would not take the words (stopped on the computer): it ran, and the person
  // sees what it printed, since Claude did not.
  if (s.drop !== undefined) return { outcome: 'ran_not_handed', message: r.text.slice(0, OUTPUT_MAX) }
  return { outcome: 'delivered' }
}
