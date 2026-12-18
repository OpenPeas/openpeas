// What a call names on the disk (`tool_paths`, L2 F16): the core tells from it whether a task opened
// for someone else's matter touched anything outside its project. It stops nothing; a delivery then
// waits for the person. Only sent to a core with contacts.

import type { Event } from './link.ts'

/** A long command goes in pieces (one batch of events stays well under the core's 1 MB), cut at a space. */
export const PIECE = 8 * 1024
const MAX_PIECES = 16
const MAX_PATHS = 40
const MAX_PATH = 4096

/** The fields that name a file or a folder, whatever the tool. */
const NAMED = /^(?:file|files|path|paths|file_?paths?|notebook_path|dir|directory|folder|cwd|root|source|destination)$/i

function pieces(s: string): string[] {
  const o: string[] = []
  for (let rest = s; rest && o.length < MAX_PIECES; ) {
    if (rest.length <= PIECE) return [...o, rest]
    const at = Math.max(rest.lastIndexOf('\n', PIECE), rest.lastIndexOf(' ', PIECE))
    const end = at > 0 ? at : PIECE
    o.push(rest.slice(0, end))
    rest = rest.slice(end)
  }
  return o
}

/** The call's paths and command; none when it has neither. */
export function looked(tool: string, call_id: unknown, input: Record<string, unknown>): Event[] {
  const paths: string[] = []
  const add = (v: unknown) => {
    if (typeof v === 'string' && v && v.length <= MAX_PATH && !v.includes('\n') && paths.length < MAX_PATHS) paths.push(v)
  }
  for (const [k, v] of Object.entries(input)) {
    if (NAMED.test(k)) for (const x of Array.isArray(v) ? v : [v]) add(x)
    // Any tool's other words, when they begin as a path does (`Glob`'s pattern, another server's tool).
    else if (typeof v === 'string' && /^(?:[~/]|\.\.(?:\/|$)|file:\/\/)/.test(v) && !(tool === 'Grep' && k === 'pattern'))
      add(v)
  }
  const id = typeof call_id === 'string' ? { call_id } : {}
  const o: Event[] = paths.length ? [{ kind: 'tool_paths', ...id, paths }] : []
  if (typeof input.command === 'string')
    for (const script of pieces(input.command)) o.push({ kind: 'tool_paths', ...id, script })
  return o
}

/** The call was refused: what it named was not touched. */
export function notLooked(call_id: unknown): Event | null {
  return typeof call_id === 'string' ? { kind: 'tool_paths', call_id, refused: true } : null
}
