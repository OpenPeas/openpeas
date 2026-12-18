// SMTP sender (BE-69): the only one; self-hosted installs configure their own mail server, official hosting uses SES's SMTP endpoint.
// Encrypted connections only (BE-46): in starttls mode, if the server does not support STARTTLS nothing is sent (no downgrade to plaintext); in tls mode the connection is TLS from the start.
// The server certificate is always verified (system roots, or the root certificate from SMTP_CA_FILE), minimum TLS 1.2. Login (AUTH PLAIN or LOGIN) happens only after encryption.
// One mail per connection: connect, greeting, (upgrade), login, MAIL, RCPT, DATA, QUIT. The whole mail has an overall time limit; when it is reached the connection is dropped and the send fails.
// Error messages say only which step failed, the three-digit reply code or the system error code; never what the peer said (it often contains the recipient address), nor passwords or mail content.

import { randomBytes } from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'

export type SmtpSecurity = 'starttls' | 'tls'

export interface SmtpConfig {
  host: string
  port: number
  /** starttls: connect in plaintext, then upgrade (587); tls: TLS from the first byte (465). */
  security: SmtpSecurity
  user: string
  password: string
  /** Sender address (SMTP_FROM): just the address, no display name. */
  from: string
  /** Sender display name (SMTP_FROM_NAME, default CouchShip). Written in the header as `CouchShip <no-reply@…>`. */
  fromName?: string
  /** Root certificate (PEM, the content of SMTP_CA_FILE) used to verify the server certificate. If absent, the system roots are used. */
  ca?: string
  /** Overall time limit for one mail from connect to done, in ms. If absent, SMTP_TIMEOUT_MS. */
  timeoutMs?: number
}

export const SMTP_TIMEOUT_MS = 15_000

/** Sending failed. The message contains only the step and a numeric code, so it can go into logs. */
export class SmtpError extends Error {
  /** The whole mail service is broken (cannot connect, TLS, or an error before the login step, or the sender address is misconfigured), not just this mail: other mails would fail the same way */
  serviceDown = false
  constructor(stage: string, detail?: string | number) {
    super(`SMTP send failed: ${stage}${detail === undefined ? '' : ` (${detail})`}`)
    this.name = 'SmtpError'
  }
}

// Recipient and sender addresses must be in the unquoted form (RFC 5321 dot-atom and an ASCII domain):
// anything with commas, quotes, angle brackets, whitespace or non-ASCII is not sent, so no extra recipients can slip into a command or header.
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
export function isPlainAddress(addr: string): boolean {
  const at = addr.lastIndexOf('@')
  if (at <= 0 || addr.length > 254) return false
  const local = addr.slice(0, at)
  const domain = addr.slice(at + 1)
  if (local.length > 64 || !LOCAL.test(local)) return false
  const labels = domain.split('.')
  return (
    labels.length >= 2 &&
    domain.length <= 253 &&
    labels.every((l) => LABEL.test(l)) &&
    !/^\d+$/.test(labels.at(-1) ?? '')
  )
}

export interface OutgoingMail {
  to: string
  subject: string
  text: string
  /** If present, sent as multipart/alternative (plain text first, HTML second); the receiving client picks what it can show. */
  html?: string
  /** Extra mail headers (currently just the two unsubscribe ones, web/mail.ts). Neither names nor values may contain line breaks; values must be visible ASCII, so nothing can be smuggled into other headers */
  headers?: Record<string, string>
}

/** Display name: written as is if it has only letters, digits, spaces and . _ - ; anything else (CJK etc.) is RFC 2047 encoded. No control characters, quotes or angle brackets. */
export function fromHeader(from: string, name?: string): string {
  if (!name) return `<${from}>`
  if (/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name)) return `${name} <${from}>`
  return `=?UTF-8?B?${Buffer.from(name, 'utf8').toString('base64')}?= <${from}>`
}

interface Reply {
  code: number
  lines: string[]
}

// Reads and writes on one connection: accumulate replies line by line; a multi-line reply (250-…) counts as one reply only once its last line (250 …) is read.
class Wire {
  private buf = ''
  private waiting: ((r: Reply | Error) => void) | undefined
  private queue: (Reply | Error)[] = []
  private lines: string[] = []
  private sock: net.Socket
  constructor(sock: net.Socket) {
    this.sock = sock
    this.attach(sock)
  }
  private onData = (chunk: Buffer) => {
    this.buf += chunk.toString('latin1')
    if (this.buf.length > 64 * 1024) return this.push(new SmtpError('Peer reply too long'))
    for (let nl = this.buf.indexOf('\n'); nl >= 0; nl = this.buf.indexOf('\n')) {
      const line = this.buf.slice(0, nl).replace(/\r$/, '')
      this.buf = this.buf.slice(nl + 1)
      const m = /^(\d{3})([ -])(.*)$/.exec(line)
      if (!m) return this.push(new SmtpError('Peer reply malformed'))
      this.lines.push(m[3] ?? '')
      if (m[2] === ' ') {
        const r = { code: Number(m[1]), lines: this.lines }
        this.lines = []
        this.push(r)
      }
    }
  }
  private onEnd = () => this.push(new SmtpError('Peer closed the connection'))
  private onError = (e: NodeJS.ErrnoException) => this.push(new SmtpError('Connection error', e.code ?? e.name))
  private attach(sock: net.Socket) {
    sock.on('data', this.onData)
    sock.on('end', this.onEnd)
    sock.on('error', this.onError)
  }
  private push(r: Reply | Error) {
    const w = this.waiting
    if (w) {
      this.waiting = undefined
      w(r)
    } else this.queue.push(r)
  }
  read(): Promise<Reply> {
    const r = this.queue.shift()
    if (r) return r instanceof Error ? Promise.reject(r) : Promise.resolve(r)
    return new Promise((resolve, reject) => {
      this.waiting = (x) => (x instanceof Error ? reject(x) : resolve(x))
    })
  }
  write(s: string) {
    this.sock.write(s)
  }
  /** Before the STARTTLS handshake, release the plaintext connection: anything extra received during the plaintext phase is dropped (prevents command injection). */
  release() {
    this.sock.removeListener('data', this.onData)
    this.sock.removeListener('end', this.onEnd)
    this.sock.removeListener('error', this.onError)
    this.buf = ''
    this.lines = []
    this.queue = []
  }
  /** Attach to the encrypted connection once the handshake is done. */
  swap(sock: net.Socket) {
    this.sock = sock
    this.attach(sock)
  }
}

function tlsOptions(cfg: SmtpConfig): tls.ConnectionOptions {
  return {
    host: cfg.host,
    ...(net.isIP(cfg.host) ? {} : { servername: cfg.host }),
    ...(cfg.ca ? { ca: cfg.ca } : {}),
    minVersion: 'TLSv1.2',
  }
}

function secureConnect(opts: tls.ConnectionOptions, track: (s: net.Socket) => void): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const s = tls.connect(opts, () => {
      s.removeListener('error', onErr)
      resolve(s)
    })
    const onErr = (e: NodeJS.ErrnoException) => {
      s.destroy()
      reject(new SmtpError('TLS handshake failed', e.code ?? e.name))
    }
    s.once('error', onErr)
    track(s)
  })
}

function plainConnect(host: string, port: number, track: (s: net.Socket) => void): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port }, () => {
      s.removeListener('error', onErr)
      resolve(s)
    })
    const onErr = (e: NodeJS.ErrnoException) => {
      s.destroy()
      reject(new SmtpError('Cannot connect', e.code ?? e.name))
    }
    s.once('error', onErr)
    track(s)
  })
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const wrap76 = (s: string) => s.replace(/.{1,76}/g, (x) => `${x}\r\n`)

/**
  * Build the mail: UTF-8, base64 body (so no line starts with . and none is too long).
  * Plain text only is text/plain; with HTML it is multipart/alternative, plain text first, HTML second (RFC 2046: the later part is the "better" one).
  * The boundary is a random 32-digit hex string, which cannot appear in a base64 body.
 */
export function buildMessage(from: string, mail: OutgoingMail, now = new Date(), fromName?: string): string {
  const domain = from.slice(from.lastIndexOf('@') + 1)
  const headers = [
    `From: ${fromHeader(from, fromName)}`,
    `To: <${mail.to}>`,
    `Subject: =?UTF-8?B?${b64(mail.subject)}?=`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    // Automatically generated mail (RFC 3834): other auto-responders see it and do not reply (vacation auto-replies etc.)
    'Auto-Submitted: auto-generated',
  ]
  for (const [k, v] of Object.entries(mail.headers ?? {})) {
    if (!/^[A-Za-z][A-Za-z-]{1,60}$/.test(k) || !/^[\x20-\x7e]{1,900}$/.test(v)) throw new Error(`Bad mail header ${k}`)
    headers.push(`${k}: ${v}`)
  }
  const part = (s: string) => wrap76(b64(s.replace(/\r?\n/g, '\r\n')))
  if (mail.html === undefined) {
    headers.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64')
    return `${headers.join('\r\n')}\r\n\r\n${part(mail.text)}`
  }
  const boundary = `cs-${randomBytes(16).toString('hex')}`
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`)
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    part(mail.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    part(mail.html),
    `--${boundary}--`,
    '',
  ].join('\r\n')
  return `${headers.join('\r\n')}\r\n\r\n${body}`
}

/** Send one mail. It counts as sent only if the peer's last reply is 250; every other outcome throws SmtpError. */
export async function smtpSend(cfg: SmtpConfig, mail: OutgoingMail): Promise<void> {
  if (!isPlainAddress(mail.to)) throw new SmtpError('Recipient address would need escaping, not sending')
  if (!isPlainAddress(cfg.from)) {
    const e = new SmtpError('Bad sender address')
    e.serviceDown = true
    throw e
  }
  let loggedIn = false
  // The connected socket (including during handshakes): disconnect on timeout, error, or when done.
  const open = new Set<net.Socket>()
  const track = (s: net.Socket) => open.add(s)
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      for (const s of open) s.destroy()
      reject(new SmtpError('Timeout'))
    }, cfg.timeoutMs ?? SMTP_TIMEOUT_MS)
  })
  const run = async () => {
    const sock =
      cfg.security === 'tls'
        ? await secureConnect({ ...tlsOptions(cfg), port: cfg.port }, track)
        : await plainConnect(cfg.host, cfg.port, track)
    const w = new Wire(sock)
    const expect = async (stage: string, ok: number[]): Promise<Reply> => {
      const r = await w.read()
      if (!ok.includes(r.code)) throw new SmtpError(stage, r.code)
      return r
    }
    const cmd = (line: string, stage: string, ok: number[]) => {
      w.write(`${line}\r\n`)
      return expect(stage, ok)
    }
    const ehloName = cfg.from.slice(cfg.from.lastIndexOf('@') + 1)
    await expect('Greeting', [220])
    let ehlo = await cmd(`EHLO ${ehloName}`, 'EHLO', [250])
    if (cfg.security === 'starttls') {
      if (!ehlo.lines.slice(1).some((l) => /^STARTTLS\b/i.test(l)))
        throw new SmtpError('Server does not support STARTTLS, not sending in plaintext')
      await cmd('STARTTLS', 'STARTTLS', [220])
      w.release()
      w.swap(await secureConnect({ ...tlsOptions(cfg), socket: sock }, track))
      ehlo = await cmd(`EHLO ${ehloName}`, 'EHLO', [250])
    }
    const authLine = ehlo.lines.slice(1).find((l) => /^AUTH[ =]/i.test(l)) ?? ''
    const mechs = authLine.toUpperCase().split(/[ =]+/).slice(1)
    if (mechs.includes('PLAIN')) {
      await cmd(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.password}`)}`, 'Login', [235])
    } else if (mechs.includes('LOGIN')) {
      await cmd('AUTH LOGIN', 'Login', [334])
      await cmd(b64(cfg.user), 'Login', [334])
      await cmd(b64(cfg.password), 'Login', [235])
    } else {
      throw new SmtpError('Server does not support AUTH PLAIN or LOGIN')
    }
    loggedIn = true
    await cmd(`MAIL FROM:<${cfg.from}>`, 'MAIL', [250])
    await cmd(`RCPT TO:<${mail.to}>`, 'RCPT', [250, 251])
    await cmd('DATA', 'DATA', [354])
    await cmd(`${buildMessage(cfg.from, mail, new Date(), cfg.fromName)}.`, 'Send', [250])
    w.write('QUIT\r\n')
  }
  try {
    await Promise.race([run(), timeout])
  } catch (e) {
    if (e instanceof SmtpError && !loggedIn) e.serviceDown = true
    throw e
  } finally {
    clearTimeout(timer)
    for (const s of open) s.destroy()
  }
}
