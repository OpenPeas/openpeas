// Listen address (HOST, METRICS_HOST): unset, empty or all whitespace counts as unset, and only localhost is listened on.
// With the old ?? an empty value like HOST= made the service listen on all addresses (BE-48 "safe by default").
export function listenHostFrom(v: string | undefined): string {
  const t = (v ?? '').trim()
  return t === '' ? '127.0.0.1' : t
}

// Listen port (PORT): unset, empty or all whitespace uses the default; otherwise it must be an integer from 1 to 65535, and a wrong value fails at startup.
export function listenPortFrom(name: string, v: string | undefined, fallback: number): number {
  const t = (v ?? '').trim()
  if (t === '') return fallback
  if (!/^\d+$/.test(t) || Number(t) < 1 || Number(t) > 65535) throw new Error(`${name} must be an integer from 1 to 65535`)
  return Number(t)
}
