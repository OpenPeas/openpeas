// BE-24 load test preparation (runs in the e2e container, not in selfcheck): creates ACCOUNTS accounts through the reverse proxy,
// each with one phone and PCS_PER_ACCOUNT computers (following the real flow: phone signs up -> computer shows a code -> phone scans and claims, which pairs that phone and computer).
// The preparation phase is not timed; per-IP rate limits (30 codes per hour, 20 sign-ups per hour, ...) are bypassed by the outer script, which keeps clearing rate_counters meanwhile,
// and not cleared during the load phase (then each computer does only what a real computer does).
// Each account prints one JSON line (device ids and private-key PEM, passed only between containers of this test and removed with the volume afterwards).
import { randomBytes } from 'node:crypto'
import { makeDeviceKeys } from '../helpers.ts'
import { api, registerPhone, signup, testEmail } from './remote.ts'

const ACCOUNTS = Number(process.env.ACCOUNTS ?? 200)
const PCS = Number(process.env.PCS_PER_ACCOUNT ?? 5)
const PARALLEL = Number(process.env.SETUP_PARALLEL ?? 8)

const pem = (k: import('node:crypto').KeyObject) => k.export({ format: 'pem', type: 'pkcs8' }).toString()

async function retry<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (i >= 20) throw new Error(`${what}: ${(e as Error).message}`)
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
}

async function oneAccount(n: number): Promise<string> {
  const access = await retry('signup', () => signup(testEmail(`load${n}`)))
  const phone = await retry('phone', () => registerPhone(access))
  const pcs = []
  for (let i = 0; i < PCS; i++) {
    const keys = makeDeviceKeys()
    const id = `d_${randomBytes(12).toString('hex')}`
    const offer = await retry('offer', async () => {
      const r = await api('POST', '/v1/pc-offers', {
        body: {
          pc_device_id: id,
          sign_public_key: keys.signPub,
          agree_public_key: keys.agreePub,
          label: `Load PC ${n}-${i}`,
          platform: 'macos',
        },
      })
      if (r.status !== 201) throw new Error(`offer ${r.status} ${r.raw}`)
      return r.body.offer_id as string
    })
    await retry('claim', async () => {
      const r = await api('POST', `/v1/pc-offers/${offer}/claim`, {
        token: access,
        body: { phone_device_id: phone.id },
      })
      if (r.status !== 200) throw new Error(`claim ${r.status} ${r.raw}`)
    })
    pcs.push({ id, sign: pem(keys.signPriv) })
  }
  return JSON.stringify({ phone: { id: phone.id, sign: pem(phone.keys.signPriv) }, pcs })
}

let next = 0
let done = 0
const t0 = Date.now()
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    while (next < ACCOUNTS) {
      const n = next++
      process.stdout.write(`${await oneAccount(n)}\n`)
      done++
      if (done % 20 === 0)
        process.stderr.write(`preparing: ${done}/${ACCOUNTS} accounts (${Math.round((Date.now() - t0) / 1000)} s)\n`)
    }
  }),
)
process.stderr.write(
  `prepared: ${ACCOUNTS} accounts, ${ACCOUNTS * PCS} computers, ${ACCOUNTS} phones, ${Math.round((Date.now() - t0) / 1000)} s\n`,
)
