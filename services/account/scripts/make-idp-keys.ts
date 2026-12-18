// Generates test identity-provider keys (stand-in Apple and Google). For tests only, never production.
// Output: a test private key (to sign stand-in id_tokens) and a public JWK (the server verifies signatures with it, through the same verification code as the real JWKS).
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const out = process.argv[2]
if (!out) throw new Error('usage: node scripts/make-idp-keys.ts <output file>')

function make(kid: string, audience: string) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, string>
  return {
    kid,
    audience,
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' },
  }
}

mkdirSync(dirname(out), { recursive: true })
writeFileSync(
  out,
  JSON.stringify(
    {
      apple: make('apple-test-1', 'com.couchship.app'),
      google: make('google-test-1', 'couchship-test-client.apps.googleusercontent.com'),
    },
    null,
    2,
  ),
  { mode: 0o600 },
)
console.log(`written to ${out} (test only)`)
