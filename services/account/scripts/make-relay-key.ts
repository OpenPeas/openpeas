// Generates this server's identity for connecting to the push relay (BE-33): an Ed25519 private key written as PEM (PKCS#8),
// readable only by its owner (0600). Run once when installing the server, and put the path in PUSH_RELAY_KEY_FILE; it registers itself on the first connection to the relay.
// Usage: node scripts/make-relay-key.ts <output file>
// If a file of that name exists it fails and does not overwrite (a new key means a new server identity, and every phone registered at the relay would have to register again).
// Prints only the server id, never the private key.
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { relayPublicRaw, relayServerId } from '../src/push/relay.ts'

const out = process.argv[2]
if (!out) {
  console.error('usage: node scripts/make-relay-key.ts <output file>')
  process.exit(2)
}
const { privateKey } = generateKeyPairSync('ed25519')
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
try {
  // wx: fail if the file already exists; mode takes effect only on creation
  writeFileSync(out, pem, { flag: 'wx', mode: 0o600 })
} catch (e) {
  console.error(`cannot write ${out} (${(e as NodeJS.ErrnoException).code ?? 'error'}): an existing file is not overwritten`)
  process.exit(1)
}
console.log(
  `Generated. Server id: ${relayServerId(relayPublicRaw(privateKey))}. Set PUSH_RELAY_KEY_FILE to this file's path.`,
)
