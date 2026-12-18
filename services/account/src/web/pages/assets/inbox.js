// Receiving messages (box = {items, cursor}). There is only one rule: **the cursor only advances by fetching**.
// For a line the user just sent the server returns a number, but before that number there may be lines the clone just said that have not been fetched yet; advancing the cursor with it would make those lines unfetchable forever.
const bySeq = (a, b) => a.seq - b.seq

function put(box, m) {
  const at = box.items.findIndex((x) => x.seq === m.seq)
  if (at >= 0) box.items[at] = m
  else box.items.push(m)
}
/** Sent, and the server returned a number: put it in place without moving the cursor. When fetching, it comes around again and the same number is replaced with the official one */
export function acked(box, m) {
  if (!box.items.some((x) => x.seq === m.seq)) {
    box.items.push({ ...m, mine: true })
    box.items.sort(bySeq)
  }
}
/** A purpose line whose number is not known yet is put in place first; replaced when the official one arrives */
export const draft = (box, text, now) => box.items.push({ seq: 0, from: 'visitor', text, server_ms: now })

/** Result of a fetch: after is where this fetch started from. Late old responses (after greater than the current cursor, refetched in between) must not advance the cursor */
export function received(box, items, after) {
  for (const m of items) {
    put(box, m)
    if (m.from === 'visitor') box.items = box.items.filter((x) => x.seq !== 0)
  }
  box.items.sort(bySeq)
  const last = items.reduce((n, m) => Math.max(n, m.seq), 0)
  if (after <= box.cursor) box.cursor = Math.max(box.cursor, last)
}
/** Fetched from the start again: that is authoritative. Keep only the few lines sent while fetching that were not fetched yet */
export function replaced(box, items) {
  const last = items.reduce((n, m) => Math.max(n, m.seq), 0)
  box.items = [...items, ...box.items.filter((m) => m.mine && m.seq > last)].sort(bySeq)
  box.cursor = last
}
