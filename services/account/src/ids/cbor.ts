// Minimal CBOR decoder: only the types Apple's phone check needs (positive and negative integers, byte strings, text, arrays, maps, booleans, null).
// Anything unknown, with a wrong length, or nested too deeply throws; callers treat it as "check failed".
export type Cbor = number | bigint | string | Buffer | boolean | null | Cbor[] | Map<string | number, Cbor>

/** Decode one item starting at at; returns it and the position of the next byte */
export function decodeAt(b: Buffer, at: number, depth = 0): { value: Cbor; next: number } {
  if (depth > 8) throw new Error('cbor: nested too deeply')
  const need = (n: number) => {
    if (n > b.length) throw new Error('cbor: incomplete')
  }
  need(at + 1)
  const head = b[at]
  const major = head >> 5
  const small = head & 31
  let p = at + 1
  let n: number
  if (small < 24) n = small
  else if (small <= 26) {
    const size = 1 << (small - 24)
    need(p + size)
    n = b.readUIntBE(p, size)
    p += size
  } else throw new Error('cbor: unknown length')
  if (major === 0) return { value: n, next: p }
  if (major === 1) return { value: -1 - n, next: p }
  if (major === 2 || major === 3) {
    need(p + n)
    const raw = b.subarray(p, p + n)
    return { value: major === 2 ? raw : raw.toString('utf8'), next: p + n }
  }
  if (major === 4) {
    if (n > 64) throw new Error('cbor: too many items')
    const out: Cbor[] = []
    for (let i = 0; i < n; i++) {
      const r = decodeAt(b, p, depth + 1)
      out.push(r.value)
      p = r.next
    }
    return { value: out, next: p }
  }
  if (major === 5) {
    if (n > 64) throw new Error('cbor: too many items')
    const out = new Map<string | number, Cbor>()
    for (let i = 0; i < n; i++) {
      const k = decodeAt(b, p, depth + 1)
      if (typeof k.value !== 'string' && typeof k.value !== 'number') throw new Error('cbor: invalid key')
      if (out.has(k.value)) throw new Error('cbor: duplicate key')
      const v = decodeAt(b, k.next, depth + 1)
      out.set(k.value, v.value)
      p = v.next
    }
    return { value: out, next: p }
  }
  if (major === 7 && small === 20) return { value: false, next: p }
  if (major === 7 && small === 21) return { value: true, next: p }
  if (major === 7 && small === 22) return { value: null, next: p }
  throw new Error('cbor: unknown type')
}

/** The whole block is exactly one item */
export function decode(b: Buffer): Cbor {
  const r = decodeAt(b, 0)
  if (r.next !== b.length) throw new Error('cbor: trailing data')
  return r.value
}
