// Do only one run per key at a time (used for refreshing the session).
// A refresh token can be used only once: when the app reopens, several requests notice at the same moment that the token is about to expire and each exchange the same refresh token; the server treats the second as a replay and returns 401,
// and the app is kicked back to the sign-in page (seen in a walkthrough; server logs showed the two refreshes 2 ms apart). So:
//   - while an exchange is in flight, later callers wait for its result;
//   - right after an exchange, callers still holding the old token (read from the keychain before the exchange) use this result directly and do not exchange the old token again (within keepMs);
//   - a failure is not remembered; the next try goes ahead as usual.

export function sharedBy<K, T>(fn: (k: K) => Promise<T>, opts: { keepMs?: number; now?: () => number } = {}): (k: K) => Promise<T> {
  const keepMs = opts.keepMs ?? 60_000
  const now = opts.now ?? Date.now
  const inflight = new Map<K, Promise<T>>()
  const done = new Map<K, { value: T; at: number }>()
  return (k: K) => {
    const d = done.get(k)
    if (d && now() - d.at < keepMs) return Promise.resolve(d.value)
    const running = inflight.get(k)
    if (running) return running
    const p = fn(k).then(
      (value) => {
        inflight.delete(k)
        for (const [key, v] of done) if (now() - v.at >= keepMs) done.delete(key)
        done.set(k, { value, at: now() })
        return value
      },
      (e) => {
        inflight.delete(k)
        throw e
      },
    )
    inflight.set(k, p)
    return p
  }
}
