// Generates the fixed pairing test data docs/protocol/vectors/pairing-v3.json.
// The keys are fixed test values, not real keys. Re-run only when the protocol changes; normally the phone and desktop (Rust core) tests read this file to check against.
// Usage: node apps/mobile/scripts/make-pairing-vectors.ts
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ed25519, x25519 } from '@noble/curves/ed25519'
import {
  actionMessage,
  challengeMessage,
  commitValue,
  pcAllowMessage,
  safetyCode,
  sign,
} from '../src/pairing/identity.ts'
import { encodePairPayload } from '../src/pairing/payload.ts'
import { b64encode } from '../src/sync/wire.ts'

const fill = (n: number) => new Uint8Array(32).map((_, i) => (i * 11 + n) & 0xff)
const dev = (id: string, a: number, b: number) => {
  const signPriv = fill(a)
  const agreePriv = fill(b)
  return {
    id,
    signPriv: b64encode(signPriv),
    signPub: b64encode(ed25519.getPublicKey(signPriv)),
    agreePriv: b64encode(agreePriv),
    agreePub: b64encode(x25519.getPublicKey(agreePriv)),
  }
}
const pc = dev('d_0123456789abcdef01234567', 3, 4)
const phone = dev('d_89abcdef0123456789abcdef', 5, 6)
const requestId = 'ar_0f1e2d3c4b5a69788796a5b4'
const phoneNonce = b64encode(new Uint8Array(16).map((_, i) => i + 1))
const pcNonce = b64encode(new Uint8Array(16).map((_, i) => 200 - i))
const deviceNonce = 'n_5f4e3d2c1b0a'

const signed = (by: typeof pc, name: string, message: string) => ({
  name,
  by: by.id,
  message,
  signature: sign(by, message),
})

const out = {
  note: 'Fixed test data, not real keys. Rules are in docs/protocol.md; the phone and desktop tests must compute the same values. Signatures are Ed25519 (deterministic), so recomputing must match byte for byte.',
  pc,
  phone,
  signed: [
    signed(
      pc,
      'pp-action-v1 (device-signed request, path without query)',
      actionMessage(pc.id, deviceNonce, 'GET', '/v1/access-requests'),
    ),
    signed(pc, 'pp-challenge-v1 (exchange for a relay credential)', challengeMessage(pc.id, deviceNonce)),
    signed(
      pc,
      'pp-pcallow-v1 (the computer lets one phone in)',
      pcAllowMessage(requestId, pc.id, phone.id, phone.signPub, phone.agreePub),
    ),
    signed(
      phone,
      'pp-action-v1 (phone, an ordinary path)',
      actionMessage(phone.id, deviceNonce, 'POST', '/v1/access-requests'),
    ),
  ],
  check: {
    request_id: requestId,
    phone_nonce: phoneNonce,
    pc_nonce: pcNonce,
    phone_commit: commitValue(requestId, phone.signPub, phone.agreePub, phoneNonce),
    safety_code: safetyCode(requestId, phone.signPub, phone.agreePub, pc.signPub, pc.agreePub, phoneNonce, pcNonce),
  },
  payload: {
    fields: {
      v: 1,
      s: 'https://account.example.com',
      o: 'po_7a6b5c4d3e2f1a0b9c8d7e6f',
      d: pc.id,
      n: 'Office MacBook Pro',
      sk: pc.signPub,
      ak: pc.agreePub,
      e: 1794300000,
    },
    text: '',
  },
}
out.payload.text = encodePairPayload(out.payload.fields as Parameters<typeof encodePairPayload>[0])

const file = path.resolve(new URL('.', import.meta.url).pathname, '../../../docs/protocol/vectors/pairing-v3.json')
mkdirSync(path.dirname(file), { recursive: true })
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`)
console.log('wrote', file, out.check.safety_code)
