// Which commands in Claude's words get a "Run" button: the phone's
// `apps/mobile/src/ui/runnable.ts` and the Mac's `Runnable.swift`, rule for rule, held to the same
// cases (docs/protocol/samples/runnable/cases.json). The plugin counts them in what Claude says in
// its window, so that a "Run" for a command Claude never showed is asked about.

const SHELL = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'shellsession'])

function single(text: string): string | null {
  const t = text.trim()
  return t !== '' && !t.includes('\n') ? t : null
}

function bang(text: string): string | null {
  const t = text.trim()
  const spaced = /^!\s+(\S[\s\S]*)$/.exec(t)
  if (spaced) return single(spaced[1] ?? '')
  // With no space: a word like a command's name, and something after it (`!ls`, `!important`,
  // `!foo` read as code, not commands).
  // With no space: a command name (lower case, digits, - _ . /) and something after it, and none of
  // the marks of code, so `!isValid && x` and `!done ? a : b` are not commands.
  const tight = /^!([a-z0-9._/-]+[ \t]+\S.*)$/.exec(t)
  return tight && !/&&|\|\||\?|:|==|[()]/.test(t) ? single(tight[1] ?? '') : null
}

/** What a code block's "Run" runs, or null for none. */
export function runnableBlock(lang: string | undefined, text: string): string | null {
  const one = single(text)
  if (one === null) return null
  const b = bang(one)
  if (b !== null) return b
  if (!SHELL.has((lang ?? '').trim().toLowerCase())) return null
  const c = one.replace(/^\$\s+/, '')
  return c === '$' || c === '' ? null : c
}

/** What inline code's "Run" runs: only `! command`. */
export function runnableInline(text: string): string | null {
  return bang(text)
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/
const CODE = /(`+)([\s\S]+?)\1(?!`)/g

/** The commands a reply's "Run" buttons run, in order, each once (code blocks and inline code anywhere). */
export function commandsIn(text: string): string[] {
  const out: string[] = []
  const add = (c: string | null) => {
    if (c !== null && !out.includes(c)) out.push(c)
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let words: string[] = []
  const flush = () => {
    for (const part of words.join('\n').split(/\n\s*\n/)) for (const m of part.matchAll(CODE)) add(runnableInline(m[2] ?? ''))
    words = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const f = FENCE.exec(line)
    if (!f) {
      words.push(line)
      continue
    }
    flush()
    const mark = f[1] ?? '```'
    const body: string[] = []
    i++
    while (i < lines.length && !(lines[i] ?? '').trim().startsWith(mark)) body.push(lines[i++] ?? '')
    const code = body.join('\n').replace(/^\n+|\n+$/g, '')
    if (code.trim() !== '') add(runnableBlock(f[2] || undefined, code))
  }
  flush()
  return out
}

/** Commands Claude showed with a "Run" button in this window since the plugin loaded (the latest kept). */
export class Heard {
  private seen: string[] = []
  private readonly keep: number
  constructor(keep = 500) {
    this.keep = keep
  }
  note(text: string): void {
    for (const c of commandsIn(text)) {
      this.seen = this.seen.filter((x) => x !== c)
      this.seen.push(c)
    }
    if (this.seen.length > this.keep) this.seen = this.seen.slice(-this.keep)
  }
  has(command: string): boolean {
    return this.seen.includes(command.trim())
  }
}
