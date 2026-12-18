// Small tools for the deploy tests (run in the e2e container): really send HTTP through the reverse proxy, really connect WSS, then look at and kill containers with the docker CLI.
// Not run in selfcheck (selfcheck runs only test/*.test.ts, this directory does not count).
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mqtt from 'mqtt'
import { challengeMessage, type DeviceKeys, makeDeviceKeys, signWith, sleep } from '../helpers.ts'

const need = (k: string) => {
  const v = process.env[k]
  if (!v) throw new Error(`missing environment variable ${k}, run it with deploy/test/run.sh`)
  return v
}
export const BASE = () => need('PP_BASE_URL')
export const HTTP_BASE = () => need('PP_HTTP_URL')
export const RELAY = () => need('PP_RELAY_URL')
const PROJECT = () => need('PP_COMPOSE_PROJECT')

export interface Res {
  status: number
  body: any
  headers: Headers
  raw: string
}

export async function api(
  method: string,
  path: string,
  opts: {
    body?: unknown
    token?: string
    headers?: Record<string, string>
    base?: string
    redirect?: RequestRedirect
  } = {},
): Promise<Res> {
  const res = await fetch(`${opts.base ?? BASE()}${path}`, {
    method,
    redirect: opts.redirect ?? 'manual',
    headers: {
      ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const raw = await res.text()
  let body: any
  try {
    body = raw ? JSON.parse(raw) : undefined
  } catch {
    body = undefined
  }
  return { status: res.status, body, headers: res.headers, raw }
}

// Read the mail stand-in written by the account service (test mode) and take the last verification code for this mailbox
export function lastCode(email: string): string {
  const lines = readFileSync(need('EMAIL_OUTBOX'), 'utf8').trim().split('\n').filter(Boolean)
  const mine = lines.map((l) => JSON.parse(l)).filter((m) => m.to === email)
  if (mine.length === 0) throw new Error('no mail was sent to this mailbox')
  return mine[mine.length - 1].code
}

export const testEmail = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@couchship.test`

export async function signup(email: string): Promise<string> {
  const s = await api('POST', '/v1/auth/email/start', { body: { email } })
  if (s.status !== 202) throw new Error(`email/start ${s.status} ${s.raw}`)
  const v = await api('POST', '/v1/auth/email/verify', {
    body: { challenge_id: s.body.challenge_id, code: lastCode(email), password: 'pp-deploy-test-pw-1' },
  })
  if (v.status !== 200) throw new Error(`email/verify ${v.status} ${v.raw}`)
  return v.body.session.access_token as string
}

export interface Device {
  id: string
  keys: DeviceKeys
}

export async function registerPhone(access: string): Promise<Device> {
  const keys = makeDeviceKeys()
  const id = `d_${randomBytes(12).toString('hex')}`
  const r = await api('POST', '/v1/phones', {
    token: access,
    body: {
      device_id: id,
      sign_public_key: keys.signPub,
      agree_public_key: keys.agreePub,
      label: 'deploy test phone',
      platform: 'ios',
    },
  })
  if (r.status !== 201) throw new Error(`register phone ${r.status} ${r.raw}`)
  return { id, keys }
}

// The device fetches relay credentials (challenge -> signature -> token) through the reverse proxy
export async function credentials(dev: Device): Promise<{ mqtt_username: string; mqtt_password: string }> {
  const c = await api('POST', `/v1/devices/${dev.id}/challenge`)
  if (c.status !== 200) throw new Error(`challenge ${c.status} ${c.raw}`)
  const t = await api('POST', `/v1/devices/${dev.id}/token`, {
    body: { nonce: c.body.nonce, signature: signWith(dev.keys.signPriv, challengeMessage(dev.id, c.body.nonce)) },
  })
  if (t.status !== 200) throw new Error(`token ${t.status} ${t.raw}`)
  return t.body
}

// Connect to the relay via wss://domain/mqtt. reconnectPeriod is not 0: it reconnects by itself after a drop (like the app)
export async function relayConnect(
  username: string,
  password: string,
  opts: { clean?: boolean; reconnectPeriod?: number; clientId?: string } = {},
): Promise<mqtt.MqttClient> {
  // A device may only connect with its bound clientId: the phone uses the device id (everything registered here is a phone), a computer uses pc-<device id>
  return mqtt.connectAsync(RELAY(), {
    username,
    password,
    protocolVersion: 5,
    clean: opts.clean ?? true,
    clientId: opts.clientId ?? username,
    reconnectPeriod: opts.reconnectPeriod ?? 0,
    connectTimeout: 5000,
    ...(opts.clean === false ? { properties: { sessionExpiryInterval: 3600 } } : {}),
  })
}

// The internal-network broker (1883, plain MQTT, only on the compose internal network): the account service own identity publishes from here
export async function internalConnect(username: string, password: string): Promise<mqtt.MqttClient> {
  return mqtt.connectAsync(process.env.PP_INTERNAL_BROKER_URL || 'mqtt://mosquitto:1883', {
    username,
    password,
    protocolVersion: 5,
    clean: true,
    clientId: `e2e-int-${randomBytes(4).toString('hex')}`,
    reconnectPeriod: 0,
    connectTimeout: 5000,
  })
}

// The internal port of the account service (/metrics, /healthz, only on the compose internal network)
export const INTERNAL = () => process.env.PP_ACCOUNT_INTERNAL_URL || 'http://account:9464'

export async function internalGet(path: string): Promise<{ status: number; text: string }> {
  const r = await fetch(`${INTERNAL()}${path}`)
  return { status: r.status, text: await r.text() }
}

export const secret = (name: string) => readFileSync(`/run/pp-secrets/${name}`, 'utf8').trim()

// ---------- docker: read-only on this project's containers ----------
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

export function containerOf(service: string): string {
  const ids = docker(
    'ps',
    '-aq',
    '--filter',
    `label=com.docker.compose.project=${PROJECT()}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
  )
    .split('\n')
    .filter(Boolean)
  if (ids.length !== 1) throw new Error(`${service} should have exactly one container, now ${ids.length}`)
  return ids[0]
}

export function inspect(service: string): {
  restarts: number
  health: string
  status: string
  image: string
  ports: string
} {
  const out = docker(
    'inspect',
    '-f',
    '{{.RestartCount}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.State.Status}}|{{.Image}}|{{json .HostConfig.PortBindings}}',
    containerOf(service),
  )
  const [restarts, health, status, image, ports] = out.split('|')
  return { restarts: Number(restarts), health, status, image, ports }
}

export function projectServices(): string[] {
  return docker(
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${PROJECT()}`,
    '--format',
    '{{.Label "com.docker.compose.service"}}',
  )
    .split('\n')
    .filter(Boolean)
}

/** Kill the main process in a container (simulates a crash, not docker stop: a manually stopped container is not restarted automatically). */
export function crash(service: string, processName: string): void {
  docker('exec', containerOf(service), 'pkill', '-KILL', '-x', processName)
}

export async function waitFor(what: string, check: () => boolean | Promise<boolean>, ms = 120_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      if (await check()) return
    } catch {
      // not ready yet
    }
    await sleep(1000)
  }
  throw new Error(`waited ${ms / 1000} seconds, ${what} is not ready`)
}
