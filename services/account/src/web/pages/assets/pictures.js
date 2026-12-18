// Fetch images: queued, at most two at a time (the server only gives one person four at once, and downloads take a slot too); if the server says too fast, wait as long as it says and fetch again; also retry a few times if the network drops.
// If it cannot be fetched it throws, and the drawing side gives a "tap to fetch again" button; another tap starts over.
import { pause } from './wait.js'

export function makePictures(fetchBlob, { max = 2, tries = 5, wait = pause, url = (b) => URL.createObjectURL(b), drop = (u) => URL.revokeObjectURL(u) } = {}) {
  const got = new Map() // id -> the address being fetched or already fetched
  const line = []
  let busy = 0
  const next = () => {
    if (busy >= max || line.length === 0) return
    busy += 1
    line.shift()()
  }
  const turn = () =>
    new Promise((ok) => {
      line.push(ok)
      next()
    })
  const done = () => {
    busy -= 1
    next()
  }
  async function load(id) {
    for (let n = 0; ; n++) {
      await turn()
      let err
      try {
        return url(await fetchBlob(id))
      } catch (e) {
        err = e
      } finally {
        done()
      }
      // While waiting give the slot to other images
      const again = err.code === undefined || err.code === 'rate_limited'
      if (!again || n + 1 >= tries) throw err
      await wait(n, err.retryAfter)
    }
  }
  return {
    get(id) {
      if (!got.has(id)) {
        const p = load(id)
        got.set(id, p)
        p.catch(() => got.delete(id))
      }
      return got.get(id)
    },
    clear() {
      for (const p of got.values()) p.then(drop, () => {})
      got.clear()
    },
  }
}
