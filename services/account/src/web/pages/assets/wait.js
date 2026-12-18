// How long to wait before retrying: longer each time, with some randomness (so many people dropping and reconnecting together do not all come in the same second); no retry while the page is not visible.
export const backoff = (n, { base = 1000, cap = 60_000 } = {}) => Math.min(cap, base * 2 ** Math.min(n, 10)) * (0.5 + Math.random() / 2)
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
/** Only returns once the page is visible */
export const visible = () =>
  new Promise((ok) => {
    if (!document.hidden) return ok()
    const on = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', on)
      ok()
    }
    document.addEventListener('visibilitychange', on)
  })
/** The n-th failure (counting from 0): wait a while and retry. If the server said how many seconds to wait (Retry-After) wait at least that long */
export async function pause(n, afterSec = 0) {
  await sleep(Math.max(backoff(n), afterSec * 1000 * (1 + Math.random() / 5)))
  await visible()
}
