// Fake SMTP server for tests (BE-69): listens only on local 127.0.0.1, never reaches the external network.
// The certificate is generated with openssl at test run time (no keys in the repository).
// Supports two encryption modes: starttls (plain greeting first, the client sends STARTTLS and upgrades) and tls (TLS from the first byte, port 465 style).
// Records the commands received in each session (the AUTH content separately) and the mails received.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'

export interface TestCert {
  key: string
  cert: string
}

/** Generates a self-signed certificate on the fly (defaults to localhost and 127.0.0.1); the files are deleted after use and live only in memory. */
export function makeTestCert(san = 'DNS:localhost,IP:127.0.0.1'): TestCert {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pp-smtp-cert-'))
  try {
    const keyFile = path.join(dir, 'k.pem')
    const certFile = path.join(dir, 'c.pem')
    const r = spawnSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        keyFile,
        '-out',
        certFile,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        `subjectAltName=${san}`,
      ],
      { encoding: 'utf8' },
    )
    if (r.status !== 0) throw new Error(`openssl failed to generate the test certificate: ${r.stderr || r.error}`)
    return { key: readFileSync(keyFile, 'utf8'), cert: readFileSync(certFile, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export interface FakeSmtpOptions {
  mode: 'starttls' | 'tls'
  cert: TestCert
  /** In starttls mode, whether EHLO advertises STARTTLS (default yes). */
  offerStarttls?: boolean
  /** AUTH mechanisms advertised in EHLO, default 'PLAIN LOGIN'. An empty string advertises no AUTH. */
  authMechs?: string
  /** Accept only this one username/password pair. */
  user: string
  password: string
  /** Reply with this line on RCPT (for example `550 5.1.1 <x@y>: no such user`), 250 if not given. */
  rejectRcpt?: string
  /** Only mail addressed to this address is rejected like rejectRcpt (550), everything else is accepted */
  rejectTo?: string
  /** Reply with this line after the mail is received, 250 if not given. */
  rejectData?: string
  /** Say nothing at all after connecting (to test timeouts). */
  silent?: boolean
  /** Called after the mail is received and before the reply (the test looks at the database at that moment). */
  beforeDataReply?: (mail: FakeMail) => Promise<void>
}

export interface FakeMail {
  from: string
  to: string[]
  /** The raw text in DATA (with the trailing `.` and dot-stuffing removed). */
  data: string
}

export interface FakeSession {
  /** Commands received in order (the content after AUTH replaced by `***`). */
  commands: string[]
  /** Whether the connection was already encrypted when each command arrived. */
  secureAt: boolean[]
  authUser?: string
  authPassword?: string
  authed: boolean
}

export interface FakeSmtp {
  port: number
  mails: FakeMail[]
  /** Mails that were received completely but rejected per rejectData (to see what they said). */
  rejected: FakeMail[]
  sessions: FakeSession[]
  close(): Promise<void>
}

export async function startFakeSmtp(opts: FakeSmtpOptions): Promise<FakeSmtp> {
  const mails: FakeMail[] = []
  const rejected: FakeMail[] = []
  const sessions: FakeSession[] = []
  const sockets = new Set<net.Socket>()
  const tlsOpts = { key: opts.cert.key, cert: opts.cert.cert, minVersion: 'TLSv1.2' as const }

  const onConnection = (raw: net.Socket, startSecure: boolean) => {
    sockets.add(raw)
    raw.on('close', () => sockets.delete(raw))
    raw.on('error', () => {})
    const s: FakeSession = { commands: [], secureAt: [], authed: false }
    sessions.push(s)
    if (opts.silent) return
    let sock: net.Socket = raw
    let secure = startSecure
    let buf = ''
    let inData = false
    let from = ''
    let to: string[] = []
    let authStep: 'none' | 'login-user' | 'login-pass' = 'none'
    let loginUser = ''
    const send = (line: string) => sock.write(`${line}\r\n`)

    const checkAuth = (user: string, pass: string) => {
      s.authUser = user
      s.authPassword = pass
      s.authed = user === opts.user && pass === opts.password
      send(s.authed ? '235 2.7.0 ok' : '535 5.7.8 bad credentials')
    }

    const handleLine = (line: string): 'upgrade' | undefined => {
      if (authStep === 'login-user') {
        loginUser = Buffer.from(line, 'base64').toString('utf8')
        authStep = 'login-pass'
        send(`334 ${Buffer.from('Password:').toString('base64')}`)
        return
      }
      if (authStep === 'login-pass') {
        authStep = 'none'
        checkAuth(loginUser, Buffer.from(line, 'base64').toString('utf8'))
        return
      }
      const upper = line.toUpperCase()
      s.commands.push(upper.startsWith('AUTH ') ? `${line.split(' ').slice(0, 2).join(' ')} ***` : line)
      s.secureAt.push(secure)
      if (upper.startsWith('EHLO ') || upper.startsWith('HELO ')) {
        const ext: string[] = []
        if (opts.mode === 'starttls' && !secure && opts.offerStarttls !== false) ext.push('STARTTLS')
        const mechs = opts.authMechs ?? 'PLAIN LOGIN'
        if (mechs) ext.push(`AUTH ${mechs}`)
        ext.push('8BITMIME')
        const lines = ['fake.smtp.test', ...ext]
        for (const [i, l] of lines.entries()) send(`250${i === lines.length - 1 ? ' ' : '-'}${l}`)
      } else if (upper === 'STARTTLS') {
        if (opts.mode !== 'starttls' || secure || opts.offerStarttls === false) {
          send('502 5.5.1 not supported')
          return
        }
        send('220 2.0.0 go ahead')
        return 'upgrade'
      } else if (upper.startsWith('AUTH PLAIN')) {
        const arg = line.split(' ')[2] ?? ''
        const parts = Buffer.from(arg, 'base64').toString('utf8').split('\0')
        checkAuth(parts[1] ?? '', parts[2] ?? '')
      } else if (upper === 'AUTH LOGIN') {
        authStep = 'login-user'
        send(`334 ${Buffer.from('Username:').toString('base64')}`)
      } else if (upper.startsWith('MAIL FROM:')) {
        if (!s.authed) return void send('530 5.7.0 authentication required')
        from = line.slice(10).trim()
        to = []
        send('250 2.1.0 ok')
      } else if (upper.startsWith('RCPT TO:')) {
        if (opts.rejectRcpt) return void send(opts.rejectRcpt)
        if (opts.rejectTo && line.includes(opts.rejectTo)) return void send('550 5.1.1 no such user')
        to.push(line.slice(8).trim())
        send('250 2.1.5 ok')
      } else if (upper === 'DATA') {
        if (to.length === 0) return void send('503 5.5.1 no recipients')
        inData = true
        send('354 go ahead')
      } else if (upper === 'RSET') {
        from = ''
        to = []
        send('250 ok')
      } else if (upper === 'QUIT') {
        send('221 bye')
        sock.end()
      } else if (upper === 'NOOP') {
        send('250 ok')
      } else {
        send('500 5.5.2 unknown command')
      }
    }

    const onData = (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      for (;;) {
        if (inData) {
          // The raw mail keeps accumulating in buf until the end marker <CRLF>.<CRLF>, then it is processed
          const end = buf.indexOf('\r\n.\r\n')
          if (end < 0) return
          const whole = buf.slice(0, end)
          buf = buf.slice(end + 5)
          inData = false
          const data = whole
            .split('\r\n')
            .map((l) => (l.startsWith('..') ? l.slice(1) : l))
            .join('\r\n')
          const mail = { from, to, data }
          const reply = () => {
            if (opts.rejectData) {
              rejected.push(mail)
              send(opts.rejectData)
            } else {
              mails.push(mail)
              send('250 2.0.0 queued')
            }
          }
          if (opts.beforeDataReply) {
            opts.beforeDataReply(mail).then(reply, reply)
            return
          }
          reply()
          continue
        }
        const nl = buf.indexOf('\r\n')
        if (nl < 0) return
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 2)
        if (handleLine(line) === 'upgrade') {
          sock.removeListener('data', onData)
          const up = new tls.TLSSocket(sock, { isServer: true, ...tlsOpts })
          up.on('error', () => {})
          up.on('secure', () => {
            secure = true
          })
          sock = up
          buf = ''
          up.on('data', onData)
          return
        }
      }
    }
    sock.on('data', onData)
    send('220 fake.smtp.test ESMTP ready')
  }

  const server =
    opts.mode === 'tls'
      ? tls.createServer(tlsOpts, (sock) => onConnection(sock, true))
      : net.createServer((sock) => onConnection(sock, false))
  server.on('tlsClientError', () => {})
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  return {
    port,
    mails,
    rejected,
    sessions,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy()
        server.close(() => resolve())
      }),
  }
}

/** Takes the body out of the raw mail (UTF-8 encoded as base64). */
export function mailBody(data: string): string {
  return mailPart(data, 'text/plain') ?? ''
}

/** The HTML part of the mail (the text/html part of multipart/alternative), undefined if there is none. */
export function mailHtml(data: string): string | undefined {
  return mailPart(data, 'text/html')
}

// Takes the body of one type out of the mail and decodes it. Single-part mail: if the type matches it is the whole body; multipart: split on the boundary and find that part (mails carry HTML).
function mailPart(data: string, type: string): string | undefined {
  const sep = data.indexOf('\r\n\r\n')
  const head = data.slice(0, sep).replace(/\r\n[ \t]+/g, ' ')
  const body = data.slice(sep + 4)
  const decode = (h: string, b: string) =>
    /content-transfer-encoding:\s*base64/i.test(h) ? Buffer.from(b.replace(/\s+/g, ''), 'base64').toString('utf8') : b
  const ct = /^content-type:\s*([^;\r\n]+)(.*)$/im.exec(head)
  const mime = (ct?.[1] ?? 'text/plain').trim().toLowerCase()
  if (!mime.startsWith('multipart/')) return mime === type ? decode(head, body) : undefined
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(ct?.[2] ?? '')?.[1]
  if (!boundary) return undefined
  for (const chunk of body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break
    const part = chunk.replace(/^\r\n/, '')
    const psep = part.indexOf('\r\n\r\n')
    const ph = part.slice(0, psep)
    if (new RegExp(`^content-type:\\s*${type.replace('/', '\\/')}`, 'im').test(ph))
      return decode(ph, part.slice(psep + 4))
  }
  return undefined
}

/** Takes one item from the mail headers (no decoding beyond line unfolding). */
export function mailHeader(data: string, name: string): string | undefined {
  const head = data.slice(0, data.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ')
  const m = new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head)
  return m?.[1]
}
