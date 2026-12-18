// Push-to-file stand-in (environment variable APNS_OUTBOX, BE-68).
// Non-production modes only (APP_ENV=development or test, BE-41): does not connect to APNs, and writes each request the server would send to APNs as one line (JSON line) to a file,
// so the phone side can check headers, body and target token outside the simulator. Requests are built by the same code as ApnsPusher (alertRequest, liveActivityRequest),
// so what is in the file is exactly what would be sent, minus authorization (there is no key here).
// The file holds tokens and push content: permissions 0600, append-only; not one word goes to the log. Once written it counts as delivered (sent).
import { appendFileSync, chmodSync, closeSync, openSync } from 'node:fs'
import {
  ApnsPusher,
  type ApnsRequest,
  type LaPush,
  type LaTarget,
  type LiveActivityPusher,
  type Pusher,
  type PushMessage,
  type PushResult,
  type PushTarget,
} from './push.ts'

type OutboxOptions = {
  file: string
  /** APNS_TOPIC (the app's bundle id), used to build apns-topic */
  topic: string
  now?: () => number
}

export class OutboxPusher implements Pusher, LiveActivityPusher {
  private o: OutboxOptions
  constructor(o: OutboxOptions) {
    this.o = o
    // Created at startup (fails on the spot if it cannot be created); an existing file is also tightened to owner-only read and write
    closeSync(openSync(o.file, 'a', 0o600))
    chmodSync(o.file, 0o600)
  }
  private write(
    kind: 'alert' | 'liveactivity',
    at: number,
    r: ApnsRequest,
    extra: Record<string, unknown>,
  ): PushResult {
    const line = {
      at,
      time: new Date(at).toISOString(),
      kind,
      ...extra,
      token: r.token,
      env: r.env,
      path: r.path,
      headers: r.headers,
      payload: JSON.parse(r.body),
    }
    try {
      appendFileSync(this.o.file, `${JSON.stringify(line)}\n`, { mode: 0o600 })
      return 'sent'
    } catch {
      return 'failed'
    }
  }
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    const at = (this.o.now ?? Date.now)()
    const r = ApnsPusher.alertRequest(this.o.topic, target, msg, at)
    if (!r) return 'disabled'
    return this.write('alert', at, r, { device_id: target.device_id })
  }
  async sendLiveActivity(target: LaTarget, push: LaPush): Promise<PushResult> {
    const at = (this.o.now ?? Date.now)()
    const r = ApnsPusher.liveActivityRequest(this.o.topic, target, push, at)
    return this.write('liveactivity', at, r, {
      event: push.event,
      device_id: target.device_id,
      token_kind: target.kind,
    })
  }
}
