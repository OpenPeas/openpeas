// Before a tool runs (`tool.check`, C25c): ask the core whether a
// refusal the person added stops it. Only a clear `deny` refuses; anything else goes on as usual,
// and so does everything when the core is not there (or does not answer in 300 ms): CouchShip
// refuses nothing by itself. Never an allow from here.

/** How long the hook waits for the core before it lets the verdict beneath stand. */
export const CHECK_MS = 300

export type CheckResult = { kind: 'deny'; reason: string } | { kind: 'none' } | { kind: 'away' }

/** The core's answer, if it is one the plugin acts on. */
export function readVerdict(v: unknown): CheckResult | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (o.verdict === 'deny' && typeof o.reason === 'string' && o.reason) return { kind: 'deny', reason: o.reason }
  if (o.verdict === 'none') return { kind: 'none' }
  return null
}

/** Whether a window in this permission mode asks a person (as the core reads it); one never seen counts as asking. */
export function asks(mode: string | undefined): boolean {
  return mode === undefined || mode === 'default' || mode === 'plan'
}
