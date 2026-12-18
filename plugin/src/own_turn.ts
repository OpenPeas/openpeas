// Whether a turn was started by the person: typed at the computer, sent through the Remote Control
// bridge or by the host, or handed in by a plugin as their words (CouchShip's own from the phone).
// Claude Code runs every other turn (another session's message, a background notice, a schedule) in
// the asking mode whatever the window's own mode is (measured 2026-12-07), so those say nothing of
// the mode the person picked.

const OWN = new Set(['composer', 'bridge', 'sdk', 'auto-continuation'])

export function isOwnTurn(origin: unknown): boolean {
  if (typeof origin !== 'object' || origin === null) return true
  const o = origin as { kind?: unknown; asUser?: unknown }
  if (typeof o.kind !== 'string') return true
  return OWN.has(o.kind) || (o.kind === 'plugin' && o.asUser === true)
}
