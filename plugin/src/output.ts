// What a command of the main loop printed, for the person who sees the window of a matter they
// entrusted (protocol-bridge `tool_output`,
// `ask.log`). Told to the core just before the call's `tool_done`; the core
// keeps it only for a task opened for someone else's matter. Cut here already: the start and the
// end, a line `…` between (the core cuts again to what goes out, and hides what looks like a key).

/** Characters kept of the start and of the end. */
export const OUTPUT_KEEP = 2000

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The output as Claude saw it: the result's text, or its stdout and stderr. None when empty. */
export function commandOutputOf(r: unknown): string | undefined {
  if (!isObj(r)) return undefined
  let out = typeof r.text === 'string' ? r.text : ''
  if (!out && isObj(r.result)) {
    const parts = [r.result.stdout, r.result.stderr].filter((x): x is string => typeof x === 'string' && x !== '')
    out = parts.join('\n')
  }
  if (!out && typeof r.result === 'string') out = r.result
  if (!out.trim()) return undefined
  const chars = [...out]
  if (chars.length <= OUTPUT_KEEP * 2) return out
  return `${chars.slice(0, OUTPUT_KEEP).join('')}\n…\n${chars.slice(chars.length - OUTPUT_KEEP).join('')}`
}

/** The `tool_output` event for a call, or none: only Bash of the main loop that printed something. */
export function toolOutputEvent(
  tool: string,
  agentId: string | undefined,
  callId: string | undefined,
  r: unknown,
): { kind: 'tool_output'; call_id: string; output: string } | undefined {
  if (tool !== 'Bash' || agentId !== undefined || !callId) return undefined
  const output = commandOutputOf(r)
  return output === undefined ? undefined : { kind: 'tool_output', call_id: callId, output }
}
