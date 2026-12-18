// Pushes for the Dynamic Island and Lock Screen live activity (BE-68).
// - The phone registers tokens: PUT/DELETE /v1/live-activity/token (table live_activity_tokens, migration 014).
// - The computer reports a plaintext summary: POST /v1/push/live-activity. The summary lives only in memory (the latest one per computer), never in the database or logs.
// - Merges, per phone, the computers it is paired with; anything that looks like a secret is dropped again, then sent with APNs liveactivity pushes.
// The Android persistent notification no longer goes through the server (no FCM sending).

import type { FastifyInstance } from 'fastify'
import { countPush } from '../admin/extras.ts'
import { requireDeviceActor } from '../auth/actor.ts'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { bad, forbidden } from '../errors.ts'
import { checkInput, checkObject, type Field } from '../http-input.ts'
import { type LaContentState, type LaEvent, type LaPush, type LaTop, type PushResult, pushText } from './push.ts'
import { tokenPutLimit } from './routes.ts'
import { looksSecret, looksSecretText, textWidth } from './secret.ts'

/** No report for this long counts as offline (two 5-minute heartbeats both missed) */
export const LA_OFFLINE_MS = 12 * 60 * 1000
/** No report for this long and the whole summary is dropped (same as the longest a live activity stays) */
export const LA_DROP_MS = 8 * 3600 * 1000
/** At least this long between two pushes to the same phone; ones arriving in between push only the last */
export const LA_MIN_GAP_MS = 2000
/** How long after a start push no further start is sent (waiting for the phone to register that activity's update token) */
export const LA_START_GAP_MS = 60 * 1000
/** Most pushes per account per day; beyond that only push when the count changes, at most once per minute per phone */
export const LA_DAILY_MAX = 2000
export const LA_CAPPED_GAP_MS = 60 * 1000
/** stale-date: timestamp plus 1 hour (as in the draft's example) */
const STALE_SEC = 3600
const DAY_MS = 24 * 3600 * 1000

const LANGS = new Set(['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) // same as push/routes.ts
const KINDS = new Set(['cmd', 'web', 'tool', 'edit', 'question', 'plan', 'merge', 'release', 'other'])
const ALLOW_KINDS = new Set(['cmd', 'web', 'tool'])
const ACTS = new Set(['allow', 'options', 'open'])
const ID = /^[A-Za-z0-9_.:-]+$/
const CMD_MAX = 100 // about 100 characters (by Unicode characters)
// Display text longer than this is truncated with "…" (by Unicode characters). Longer is only truncated, not rejected (the 16 KB request body limit still applies)
export const TASK_MAX = 80
export const T_MAX = 200
export const LATEST_MAX = 80
const OPTIONS_MAX = 3
const OPTION_WIDTH_MAX = 8

const s = (max: number, more: Partial<Field> = {}): Field => ({ type: 'string', max, ...more })
const int = (min: number, max: number, required = false): Field => ({ type: 'integer', min, max, required })
// fields inside top (opts is checked separately)
const TOP_FIELDS: Record<string, Field> = {
  card: s(64, { required: true, pattern: ID }),
  task_id: s(64, { required: true, pattern: ID }),
  task: { type: 'string', required: true },
  since: int(0, 4102444800, true),
  k: s(10, { required: true }),
  t: { type: 'string' },
  n: int(0, 1_000_000),
  f: int(0, 1_000_000),
  cmd: { type: 'string' },
  act: s(8, { required: true }),
}
const OPT_FIELDS: Record<string, Field> = {
  id: s(32, { required: true, pattern: ID }),
  label: s(64, { required: true }),
}

type TopIn = Omit<LaTop, 'pc_id' | 'pc'>
interface Report {
  seq: number
  waiting: number
  running: number
  quiet: boolean
  top?: TopIn
  latest?: string
  at: number
  bye: boolean
  /** Whether it counted as offline at the last evaluation (for the scheduled check: recompute only when it changed) */
  wasOffline: boolean
}
interface PhoneState {
  lastJson?: string
  lastAt: number
  lastW: number
  lastR: number
  startAt: number
  pending?: { due: number; alert: boolean; accountId: string }
}
interface PhoneRow {
  device_id: string
  start_token: string | null
  update_token: string | null
  env: string
  lang: string
  plain: boolean
}

// Text shown on the Dynamic Island is accepted leniently (what the computer produces from state.ts as is must fit):
// whitespace (including newline and tab; U+2028 and U+2029 also count) is merged into one space, other control characters and Cf characters (other than U+200D) are removed, and leading and trailing whitespace is trimmed.
const INVISIBLE_G = /(?!\u200d)[\p{Cc}\p{Cf}\u2028\u2029]/gu
export function cleanText(x: string): string {
  return x.replace(/\s+/gu, ' ').replace(INVISIBLE_G, '').trim()
}
/** Truncates beyond max characters, replacing the last character with "…" */
export function cut(x: string, max: number): string {
  const chars = [...x]
  return chars.length <= max ? x : `${chars.slice(0, max - 1).join('')}…`
}
function cleanField(o: Record<string, unknown>, key: string): void {
  const x = o[key]
  if (typeof x === 'string') o[key] = cleanText(x)
}

/** Validates the top handed over by the computer (checkInput only checked it is an object); a wrong structure gives 400. Text is cleaned but not truncated (truncation happens after the secret check). Returns a copy in canonical order. */
function parseTop(v: unknown): TopIn {
  const { opts, ...raw } = (v ?? {}) as Record<string, unknown>
  const rest = { ...raw }
  for (const key of ['task', 't', 'cmd']) cleanField(rest, key)
  // An empty description or command counts as absent (state.ts gives '' for a file-change card without a file name or an empty tool name); an empty task name is accepted
  if (rest.t === '') delete rest.t
  if (rest.cmd === '') delete rest.cmd
  const o = checkObject('top', TOP_FIELDS, rest) as Record<string, unknown>
  const k = o.k as string
  const act = o.act as string
  if (!KINDS.has(k)) throw bad('top.k is not recognized')
  if (!ACTS.has(act)) throw bad('top.act is not recognized')
  if ((o.n !== undefined || o.f !== undefined) && k !== 'merge') throw bad('top.n and top.f are allowed only on a merge card (k is merge)')
  if (o.cmd !== undefined && k !== 'cmd') throw bad('top.cmd is allowed only on a command card (k is cmd)')
  if (act === 'allow' && !ALLOW_KINDS.has(k)) throw bad('top.act allow is allowed only for cmd, web, tool')
  let options: { id: string; label: string }[] | undefined
  if (act === 'options') {
    if (k !== 'question') throw bad('top.act options is allowed only for question')
    if (!Array.isArray(opts) || opts.length < 1 || opts.length > OPTIONS_MAX) throw bad('top.opts must be 1 to 3 options')
    options = opts.map((x) => {
      const copy = typeof x === 'object' && x !== null && !Array.isArray(x) ? { ...(x as Record<string, unknown>) } : x
      if (typeof copy === 'object' && copy !== null && !Array.isArray(copy))
        cleanField(copy as Record<string, unknown>, 'label')
      const one = checkObject('top.opts', OPT_FIELDS, copy) as { id: string; label: string }
      if (textWidth(one.label) > OPTION_WIDTH_MAX) throw bad('top.opts.label is too wide')
      return { id: one.id, label: one.label }
    })
  } else if (opts !== undefined) throw bad('top.opts is allowed only when act is options')
  // Canonical order (both the pushed content-state and "do not push if identical" rely on it)
  const top: TopIn = {
    card: o.card as string,
    task_id: o.task_id as string,
    task: o.task as string,
    since: o.since as number,
    k,
    ...(o.t !== undefined ? { t: o.t as string } : {}),
    ...(o.n !== undefined ? { n: o.n as number } : {}),
    ...(o.f !== undefined ? { f: o.f as number } : {}),
    ...(o.cmd !== undefined ? { cmd: o.cmd as string } : {}),
    act: act as LaTop['act'],
    ...(options ? { opts: options } : {}),
  }
  return top
}

/** Whether a field looks like a secret: both the original and the cleaned text count (for the differential test; cmd uses all rules, others use the plain-language set) */
export function secretInField(field: 'cmd' | 'text', raw: string): boolean {
  const f = field === 'cmd' ? looksSecret : looksSecretText
  return f(raw) || f(cleanText(raw))
}

type RawSecret = { cmd: boolean; t: boolean; task: boolean; label: boolean }
/**
 * Whether each field looks like a secret, judged on the original text the computer handed over (secretInField counts both original and cleaned; rounds 4 and 5: the phone judges on the original,
 * and cleaning removes characters like NUL and U+200B and changes word boundaries, so counting only the cleaned text would be looser than the phone). The differential test exercises this function.
 */
function rawSecret(v: unknown): RawSecret {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  const str = (x: unknown) => (typeof x === 'string' ? x : '')
  const opts = Array.isArray(o.opts) ? o.opts : []
  return {
    cmd: secretInField('cmd', str(o.cmd)),
    t: secretInField('text', str(o.t)),
    task: secretInField('text', str(o.task)),
    label: opts.some((x) => secretInField('text', str((x as Record<string, unknown> | null)?.label))),
  }
}

/** Drops anything that looks like a secret (not one character of this command is pushed, only the description and "Open"; description, task name and options are handled most conservatively). */
function scrubTop(top: TopIn, raw: RawSecret): TopIn {
  const out: TopIn = { ...top }
  const close = () => {
    out.act = 'open'
    delete out.opts
  }
  if (out.cmd !== undefined && raw.cmd) {
    delete out.cmd
    close()
  }
  // Description looks like a secret: neither description nor command is carried (same as the phone's state.ts: if the description looks like a secret, not one character of the command is carried)
  if (out.t !== undefined && raw.t) {
    delete out.t
    delete out.cmd
    close()
  }
  if (raw.task) {
    out.task = ''
    close()
  }
  if (out.opts && raw.label) close()
  // An option is empty after cleaning: it cannot be shown, only "Open" is shown
  if (out.opts?.some((x) => x.label === '')) close()
  // Truncate after the secret check (the full text before truncation is recognized more accurately)
  out.task = cut(out.task, TASK_MAX)
  if (out.t !== undefined) out.t = cut(out.t, T_MAX)
  if (out.cmd !== undefined) out.cmd = cut(out.cmd, CMD_MAX)
  return out
}

export class LiveActivityHub {
  private ctx: Ctx
  /** Account -> computer -> latest summary (memory only) */
  private reports = new Map<string, Map<string, Report>>()
  private phones = new Map<string, PhoneState>()
  private daily = new Map<string, { day: number; count: number }>()
  /** Accounts being deleted: summaries reported by computers meanwhile are not accepted or pushed (send end first, then delete tokens; no plaintext may be pushed in between) */
  private deleting = new Set<string>()
  constructor(ctx: Ctx) {
    this.ctx = ctx
  }

  private plainServer(): boolean {
    return this.ctx.config.liveActivityPlain !== false
  }
  private offline(r: Report, now: number): boolean {
    return r.bye || now - r.at > LA_OFFLINE_MS
  }
  private phone(id: string): PhoneState {
    let st = this.phones.get(id)
    if (!st) {
      st = { lastAt: -Infinity, lastW: 0, lastR: 0, startAt: -Infinity }
      this.phones.set(id, st)
    }
    return st
  }
  /** Drops summaries not reported for over 8 hours; returns whether any was dropped */
  private prune(accountId: string, now: number): boolean {
    const m = this.reports.get(accountId)
    if (!m) return false
    let changed = false
    for (const [pc, r] of m)
      if (now - r.at > LA_DROP_MS) {
        m.delete(pc)
        changed = true
      }
    if (m.size === 0) this.reports.delete(accountId)
    return changed
  }

  /** Recomputes each phone of this account (after a computer leaves the account: phones paired only with that computer get end, others get a version without it) */
  async refreshAccount(accountId: string): Promise<void> {
    await this.dispatch(accountId, { newItem: false })
  }
  /** Recomputes only this phone (it changed its plaintext switch) */
  async refreshPhone(accountId: string, phoneId: string, force = false): Promise<void> {
    await this.dispatch(accountId, { newItem: false, only: new Set([phoneId]), force })
  }
  /**
 * Phone is leaving the account or the account is being deleted: for those with an update token, send end at once (without waiting for the 2-second interval, not counting toward the daily limit), so no last plaintext stays on the lock screen;
 * then drop the send record. The token is deleted by the caller. A failed send does not block removal.
   */
  async endPhones(phoneIds: string[], clearUpdate = false): Promise<void> {
    if (phoneIds.length === 0) return
    const rows = await q<PhoneRow>(
      this.ctx.db,
      'SELECT device_id, start_token, update_token, env, lang, plain FROM live_activity_tokens WHERE device_id = ANY($1) AND update_token IS NOT NULL',
      [phoneIds],
    )
    const ts = Math.floor(this.ctx.now() / 1000)
    for (const row of rows) {
      const push: LaPush = {
        event: 'end',
        contentState: { v: 1, w: 0, r: 0, plain: this.plainServer() && row.plain },
        timestamp: ts,
        staleDate: ts + STALE_SEC,
        dismissalDate: ts,
        priority: 5,
      }
      await this.ctx.laPush
        .sendLiveActivity(
          { device_id: row.device_id, token: row.update_token as string, env: row.env, kind: 'update', lang: row.lang },
          push,
        )
        .catch((): PushResult => 'failed')
      // The phone is still in the account (the computer was removed): that activity has been dismissed and the update token is invalid
      if (clearUpdate)
        await q(
          this.ctx.db,
          'UPDATE live_activity_tokens SET update_token = NULL, activity = NULL WHERE device_id = $1 AND update_token = $2',
          [row.device_id, row.update_token],
        )
    }
    for (const id of phoneIds) this.phones.delete(id)
  }

  /** Device leaves the account: drop the computer's summary and the phone's send record */
  forgetDevice(id: string): void {
    this.phones.delete(id)
    for (const [acc, m] of this.reports) {
      m.delete(id)
      if (m.size === 0) this.reports.delete(acc)
    }
  }
  /** Deletion starts: first block this account's pushes and summaries, then send end and delete tokens */
  beginAccountDelete(accountId: string): void {
    this.deleting.add(accountId)
    this.reports.delete(accountId)
  }
  /** Deletion ends (success or failure): unblock. On success the account and devices are already gone, so no more summaries arrive */
  finishAccountDelete(accountId: string): void {
    this.deleting.delete(accountId)
  }
  forgetAccount(accountId: string): void {
    this.reports.delete(accountId)
    this.daily.delete(accountId)
  }

  /** A computer reports a summary (already past checkInput). */
  async report(
    accountId: string,
    pcId: string,
    body: Record<string, unknown>,
  ): Promise<{ sent: number; throttled: boolean }> {
    const now = this.ctx.now()
    if (this.deleting.has(accountId)) return { sent: 0, throttled: false }
    const seq = body.seq as number
    const bye = body.bye === true
    let m = this.reports.get(accountId)
    const prev = m?.get(pcId)
    if (bye) {
      for (const k of Object.keys(body)) if (k !== 'seq' && k !== 'bye') throw bad('With bye only seq may be added')
    } else {
      if (body.waiting === undefined) throw bad('Missing field waiting')
      if (body.running === undefined) throw bad('Missing field running')
      if (body.top !== undefined && body.waiting === 0) throw bad('top is not allowed when waiting is 0')
    }
    const top = !bye && body.top !== undefined ? scrubTop(parseTop(body.top), rawSecret(body.top)) : undefined
    if (prev && !prev.bye && seq < prev.seq) return { sent: 0, throttled: false } // out of order: drop it
    let newItem = false
    if (bye) {
      if (!prev) return { sent: 0, throttled: false }
      prev.bye = true
      prev.seq = seq
      prev.at = now
    } else {
      const waiting = body.waiting as number
      const quiet = body.quiet === true
      // latest accepted leniently (a documented exception): clean, empty counts as absent, truncate after the secret check
      const lt = typeof body.latest === 'string' ? cleanText(body.latest) : ''
      const ltSecret = typeof body.latest === 'string' && secretInField('text', body.latest)
      const latest = lt !== '' && !ltSecret ? cut(lt, LATEST_MAX) : undefined
      newItem = !quiet && waiting > (prev && !prev.bye ? prev.waiting : 0)
      if (!m) {
        m = new Map()
        this.reports.set(accountId, m)
      }
      m.set(pcId, {
        seq,
        waiting,
        running: body.running as number,
        quiet,
        ...(top ? { top } : {}),
        ...(latest !== undefined ? { latest } : {}),
        at: now,
        bye: false,
        wasOffline: false,
      })
    }
    this.prune(accountId, now)
    return this.dispatch(accountId, { newItem })
  }

  /** Scheduled: resend the one merged away during the 2 seconds; check computers that just reached 12 minutes (offline) or 8 hours (dropped), and recompute on change. */
  async tick(): Promise<void> {
    const now = this.ctx.now()
    const due = new Map<string, Set<string>>()
    for (const [id, st] of this.phones) {
      if (st.pending && st.pending.due <= now) {
        const set = due.get(st.pending.accountId) ?? new Set<string>()
        set.add(id)
        due.set(st.pending.accountId, set)
      }
    }
    const changed = new Set<string>()
    for (const acc of [...this.reports.keys()]) {
      if (this.prune(acc, now)) changed.add(acc)
      for (const r of this.reports.get(acc)?.values() ?? []) {
        const off = this.offline(r, now)
        if (off !== r.wasOffline) {
          r.wasOffline = off
          changed.add(acc)
        }
      }
    }
    for (const acc of changed) {
      due.delete(acc)
      await this.dispatch(acc, { newItem: false })
    }
    for (const [acc, ids] of due) await this.dispatch(acc, { newItem: false, only: ids })
  }

  /** Merge per phone of this account and decide whether to send. only: process just these phones (resend). */
  private async dispatch(
    accountId: string,
    o: { newItem: boolean; only?: Set<string>; force?: boolean },
  ): Promise<{ sent: number; throttled: boolean }> {
    const now = this.ctx.now()
    if (this.deleting.has(accountId)) return { sent: 0, throttled: false }
    const rows = await q<PhoneRow>(
      this.ctx.db,
      `SELECT t.device_id, t.start_token, t.update_token, t.env, t.lang, t.plain
       FROM live_activity_tokens t JOIN devices d ON d.id = t.device_id
       WHERE d.account_id = $1 AND d.status = 'active' AND d.kind = 'phone'`,
      [accountId],
    )
    // The phone to resend was not processed this time (token deleted, no paired computer reported): the resend is void, so it is not checked again every second
    const dropPending = (ids: Iterable<string>) => {
      for (const id of ids) {
        const st = this.phones.get(id)
        if (st) st.pending = undefined
      }
    }
    if (o.only) {
      const have = new Set(rows.map((r) => r.device_id))
      dropPending([...o.only].filter((id) => !have.has(id)))
    }
    if (rows.length === 0) return { sent: 0, throttled: false }
    const pairs = await q<{ phone_device_id: string; pc_device_id: string; label: string }>(
      this.ctx.db,
      `SELECT p.phone_device_id, p.pc_device_id, pc.label FROM pairings p JOIN devices pc ON pc.id = p.pc_device_id
       WHERE p.account_id = $1 AND p.status = 'active' AND pc.status = 'active' ORDER BY p.created_at_ms, p.pc_device_id`,
      [accountId],
    )
    const reports = this.reports.get(accountId) ?? new Map<string, Report>()
    for (const r of reports.values()) r.wasOffline = this.offline(r, now)
    let sent = 0
    let throttled = false
    for (const row of rows) {
      if (o.only && !o.only.has(row.device_id)) continue
      const paired = new Map<string, string>()
      for (const p of pairs) if (p.phone_device_id === row.device_id) paired.set(p.pc_device_id, p.label)
      // No paired computer has ever reported and the server never pushed to this phone either (not paired, or the service just restarted): push nothing, not even end.
      // One pushed before (its computer was removed later, or dropped after 8 hours) counts as usual: if all counts are 0 send end, so the last plaintext does not hang on the lock screen forever
      if (![...paired.keys()].some((pc) => reports.has(pc)) && this.phones.get(row.device_id)?.lastJson === undefined) {
        dropPending([row.device_id])
        continue
      }
      const plain = this.plainServer() && row.plain
      const cs = this.merge(paired, reports, plain, now)
      const res = await this.consider(accountId, row, cs, o.newItem, now, o.force === true)
      if (res === 'sent') sent++
      if (res === 'throttled') throttled = true
    }
    return { sent, throttled }
  }

  /** The version one phone sees (merging only the computers paired with it). */
  private merge(
    paired: Map<string, string>,
    reports: Map<string, Report>,
    plain: boolean,
    now: number,
  ): LaContentState {
    let w = 0
    let r = 0
    let best: { top: TopIn; pc: string; label: string } | undefined
    let latest: { text: string; at: number } | undefined
    const off: string[] = []
    for (const [pc, label] of paired) {
      const rep = reports.get(pc)
      if (!rep) continue
      const gone = this.offline(rep, now)
      w += rep.waiting
      // An offline computer does not count as "running" (the lid is closed or it quit, and the lock screen saying "1 running" would be wrong):
      // ones waiting for you still count and say "computer offline"; if nothing is waiting for you the whole activity is dismissed. The phone home page's "Running" follows the same rule (apps/mobile/src/sync/counts.ts)
      if (!gone) r += rep.running
      if (gone) off.push(label)
      // Among several computers pick the one asked most recently (most recent first, same as the home page)
      if (rep.top && (!best || rep.top.since > best.top.since)) best = { top: rep.top, pc, label }
      if (!gone && rep.latest !== undefined && (!latest || rep.at > latest.at)) latest = { text: rep.latest, at: rep.at }
    }
    const multi = paired.size > 1
    const cs: LaContentState = { v: 1, w, r, plain }
    if (plain) {
      if (w > 0 && best) {
        const { card, task_id, task, since, k, act, ...more } = best.top
        cs.top = {
          pc_id: best.pc,
          card,
          task_id,
          task,
          ...(multi ? { pc: best.label } : {}),
          since,
          k,
          ...(more.t !== undefined ? { t: more.t } : {}),
          ...(more.n !== undefined ? { n: more.n } : {}),
          ...(more.f !== undefined ? { f: more.f } : {}),
          ...(more.cmd !== undefined ? { cmd: more.cmd } : {}),
          act,
          ...(more.opts ? { opts: more.opts } : {}),
        }
      } else if (w === 0 && latest) cs.latest = latest.text
    }
    if (off.length > 0) cs.off = plain && multi ? off : ['*']
    return cs
  }

  private async consider(
    accountId: string,
    row: PhoneRow,
    cs: LaContentState,
    newItem: boolean,
    now: number,
    force = false,
  ): Promise<'sent' | 'throttled' | 'skip' | 'failed'> {
    const st = this.phone(row.device_id)
    const total = cs.w + cs.r
    // An end sent when all counts are 0 carries only counts: no latest, no off
    if (total === 0) cs = { v: 1, w: 0, r: 0, plain: cs.plain }
    let event: LaEvent
    let token: string
    if (row.update_token) {
      event = total > 0 ? 'update' : 'end'
      token = row.update_token
    } else if (total > 0 && row.start_token) {
      event = 'start'
      token = row.start_token
    } else {
      st.pending = undefined
      return 'skip'
    }
    const json = JSON.stringify(cs)
    if (json === st.lastJson) {
      st.pending = undefined
      return 'skip' // just a heartbeat
    }
    const alertWanted = (newItem || !!st.pending?.alert) && cs.w > st.lastW
    // force (the phone just turned plaintext off): do not wait 2 seconds or check the daily limit, replace the old plaintext right away
    if (!force && now - st.lastAt < LA_MIN_GAP_MS) {
      st.pending = { due: st.lastAt + LA_MIN_GAP_MS, alert: alertWanted, accountId }
      return 'throttled'
    }
    if (event === 'start' && now - st.startAt < LA_START_GAP_MS) {
      st.pending = undefined
      return 'skip'
    }
    const day = Math.floor(now / DAY_MS)
    let d = this.daily.get(accountId)
    if (!d || d.day !== day) {
      d = { day, count: 0 }
      this.daily.set(accountId, d)
    }
    const max = this.ctx.config.liveActivityDailyMax ?? LA_DAILY_MAX
    if (!force && d.count >= max) {
      st.pending = undefined
      if (cs.w === st.lastW && cs.r === st.lastR) return 'throttled'
      if (now - st.lastAt < LA_CAPPED_GAP_MS) return 'throttled'
    }
    st.pending = undefined
    // Reserve the slot before awaiting (it used to check, wait for the database, then write, so several simultaneous requests all passed the 2-second interval and the daily limit)
    const prevAt = st.lastAt
    const prevStart = st.startAt
    d.count++
    st.lastAt = now
    if (event === 'start') st.startAt = now
    if (this.ctx.config.liveActivityHook) await this.ctx.config.liveActivityHook('reserved', row.device_id)
    const release = () => {
      d.count--
      if (st.lastAt === now) st.lastAt = prevAt
      if (st.startAt === now) st.startAt = prevStart
    }
    // Confirm per device once more before sending: the token is still there and the device is still in the account (when this collides with removing the device, the removed phone no longer receives plaintext)
    const [still] = await q<{ plain: boolean }>(
      this.ctx.db,
      `SELECT t.plain FROM live_activity_tokens t JOIN devices d ON d.id = t.device_id
       WHERE t.device_id = $1 AND d.status = 'active' AND (t.update_token = $2 OR t.start_token = $2)`,
      [row.device_id, token],
    )
    // Computed with plaintext, and the phone turned plaintext off meanwhile: this one is not sent (turning plaintext off registers and pushes at once with the new setting)
    // Account being deleted: no more pushes
    if (!still || (cs.plain && !still.plain) || this.deleting.has(accountId)) {
      release()
      return 'skip'
    }
    const ts = Math.floor(now / 1000)
    const push: LaPush = {
      event,
      contentState: cs,
      timestamp: ts,
      staleDate: ts + STALE_SEC,
      priority: alertWanted ? 10 : 5,
      ...(event === 'end' ? { dismissalDate: ts } : {}),
      ...(alertWanted
        ? { alert: pushText(row.lang, { kind: 'need_you', args: { n: String(Math.min(cs.w, 99)) }, data: {} }) }
        : {}),
    }
    const res: PushResult = await this.ctx.laPush
      .sendLiveActivity(
        { device_id: row.device_id, token, env: row.env, kind: event === 'start' ? 'start' : 'update', lang: row.lang },
        push,
      )
      .catch((): PushResult => 'failed')
    if (res === 'sent') countPush(this.ctx) // dashboard daily push volume
    if (res === 'gone') {
      const col = event === 'start' ? 'start_token' : 'update_token'
      await q(
        this.ctx.db,
        `UPDATE live_activity_tokens SET ${col} = NULL${col === 'update_token' ? ', activity = NULL' : ''} WHERE device_id = $1 AND ${col} = $2`,
        [row.device_id, token],
      )
      await q(
        this.ctx.db,
        'DELETE FROM live_activity_tokens WHERE device_id = $1 AND start_token IS NULL AND update_token IS NULL',
        [row.device_id],
      )
      this.ctx.relayForget.kick()
      return 'failed'
    }
    if (res !== 'sent') return 'failed'
    st.lastJson = json
    st.lastW = cs.w
    st.lastR = cs.r
    // After end was sent: that activity has been dismissed and the update token is invalid; next time use the start token
    if (event === 'end')
      await q(
        this.ctx.db,
        'UPDATE live_activity_tokens SET update_token = NULL, activity = NULL WHERE device_id = $1 AND update_token = $2',
        [row.device_id, token],
      )
    return 'sent'
  }
}

export function registerLiveActivityRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.put('/v1/live-activity/token', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'phone') throw forbidden('Only a phone can register live activity tokens')
    const b = req.body as { kind: string; token: string; env: string; lang?: string; plain: boolean; activity?: string }
    if (b.kind !== 'start' && b.kind !== 'update') throw bad('kind must be start or update')
    if (b.env !== 'sandbox' && b.env !== 'production') throw bad('env must be sandbox or production')
    if (b.kind === 'update' && b.activity === undefined) throw bad('activity is required when kind is update')
    if (b.kind === 'start' && b.activity !== undefined) throw bad('activity is not allowed when kind is start')
    const lang = b.lang !== undefined && LANGS.has(b.lang) ? b.lang : 'en'
    // At most this many registrations per phone per hour
    await tokenPutLimit(ctx, `la-token:${actor.device_id}`)
    const now = ctx.now()
    const [old] = await q<{ plain: boolean }>(ctx.db, 'SELECT plain FROM live_activity_tokens WHERE device_id = $1', [
      actor.device_id,
    ])
    if (b.kind === 'start') {
      await q(
        ctx.db,
        `INSERT INTO live_activity_tokens (device_id, start_token, env, lang, plain, updated_at_ms) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (device_id) DO UPDATE SET start_token = $2, env = $3, lang = $4, plain = $5, updated_at_ms = $6`,
        [actor.device_id, b.token, b.env, lang, b.plain, now],
      )
    } else {
      await q(
        ctx.db,
        `INSERT INTO live_activity_tokens (device_id, update_token, activity, env, lang, plain, updated_at_ms) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (device_id) DO UPDATE SET update_token = $2, activity = $3, env = $4, lang = $5, plain = $6, updated_at_ms = $7`,
        [actor.device_id, b.token, b.activity, b.env, lang, b.plain, now],
      )
    }
    // Plaintext switch changed: push once at once with the new setting (after switching to count-only, do not wait for the computer's next report). A failed send does not affect registration
    // Changed from true to false: do not wait 2 seconds or check the daily limit (the old plaintext must not stay)
    if (old && old.plain !== b.plain)
      await ctx.liveActivity.refreshPhone(actor.account_id, actor.device_id, b.plain === false).catch(() => {})
    return reply.code(204).send()
  })

  app.delete('/v1/live-activity/token', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'phone') throw forbidden('Only a phone can delete live activity tokens')
    await q(ctx.db, 'DELETE FROM live_activity_tokens WHERE device_id = $1', [actor.device_id])
    ctx.relayForget.kick() // delete at the push relay too (BE-33, migration 016)
    // Keep no last content pushed to this phone either
    ctx.liveActivity.forgetDevice(actor.device_id)
    return reply.code(204).send()
  })

  app.post('/v1/push/live-activity', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer can report live activity summaries')
    const r = await ctx.liveActivity.report(actor.account_id, actor.device_id, req.body as Record<string, unknown>)
    return reply.code(202).send(r)
  })
}
