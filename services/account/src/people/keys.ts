// Keys for contacts (architecture section 4, server half; api-account.md 2.15):
//   PUT  /v1/people/keys                         this device registers two public keys and its capabilities (registered public keys cannot be replaced)
//   PUT  /v1/people/account-key                  the first device registers the account-key public key (accepted only when none exists, or after a reset cleared it)
//   PUT  /v1/people/device-list                  upload a signed device list (verified per 4.2 a-d), only the latest two versions are kept
//   GET  /v1/people/device-list/:account_id      fetch own or a contact's list
//   POST /v1/people/account-key/reset            reset: first send an email code, then start with the code; takes effect only after 24 hours
//   POST /v1/people/account-key/reset/cancel     cancel the reset: any device in the account, or the one-time token in the email
//   POST /v1/people/account-key/reset/finish     the initiating device replaces the account key after 24 hours
// The server stores only public keys; signing private keys and the profile key stay on devices (if the server swaps a public key, client signature checks and fingerprints reveal it, 4.2).
import { randomInt } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { DeviceActor } from '../auth/actor.ts'
import type { Ctx } from '../context.ts'
import { keyB64 } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { renderDeviceAddedMail, renderKeyResetCodeMail, renderKeyResetMail } from '../mail/people-templates.ts'
import { isSuppressed } from '../mail/send.ts'
import { MAIL_LANGS, type MailLang } from '../mail/templates.ts'
import { maySeeSealed } from '../profiles/store.ts'
import { pushToAccount } from '../push/push.ts'
import { canonical, keyedHash, randomToken, safeEqual, verifyEd25519 } from '../security/crypto.ts'
import { appendReset, identityOf } from './identity.ts'
import { inTx } from './tx.ts'
import { DAY_MS, HOUR_MS, accountEmail, accountMailTo, peopleActor, rateKey } from './common.ts'

export const DEVICE_LIST_BODY_LIMIT = 64 * 1024
export const DEVICE_LIST_MAX = 20
/** How long a reset waits before taking effect (4.3 step 4) */
export const RESET_WAIT_MS = 24 * HOUR_MS
/** "Just signed in": within 5 minutes of login (4.3 step 4, the existing login) */
export const RESET_RECENT_LOGIN_MS = 5 * 60_000
/** Resetting is not allowed while another device supporting contacts that was online within 30 days exists */
export const RESET_OTHER_DEVICE_MS = 30 * DAY_MS
export const RESET_CODE_TTL_MS = 10 * 60_000
export const RESET_CODE_MAX_TRIES = 5
export const RESET_CODES_PER_HOUR = 5
/** Max "a device was added" reminder emails per account per day (push is still sent every time, with its own limit) */
export const DEVICE_MAILS_PER_DAY = 10

const PEOPLE_CAP = 'people/1'

interface ListDevice {
  device_id: string
  kind: string
  name: string
  box_pub: string
  sign_pub: string
  caps: string[]
  added_at: string
}
interface DeviceList {
  type: string
  schema: number
  account_id: string
  /** Lists signed after an identity record exists all carry this (architecture-identity 2.4) */
  person_id?: string
  version: number
  issued_at: string
  account_sign_pub: string
  devices: ListDevice[]
  sig: string
}

const isKey32 = (v: string): boolean => {
  const raw = Buffer.from(v, 'base64')
  return raw.length === 32 && raw.toString('base64') === v
}

function checkCaps(caps: string[], where: string): void {
  if (new Set(caps).size !== caps.length) throw bad(`${where} has duplicate capabilities`)
}

async function accountKeyRow(ctx: Ctx, accountId: string) {
  return one<{
    sign_pub: string | null
    reset_count: number
    reset_code_hash: string | null
    reset_code_expires_ms: string | null
    reset_code_attempts: number
    reset_pending_until_ms: string | null
    reset_device_id: string | null
  }>(ctx.db, 'SELECT * FROM people_account_keys WHERE account_id = $1', [accountId])
}

/** Whether this phone just logged in (its login session logged in within 5 minutes). Computers have no login session and never count. */
async function recentlyLoggedIn(ctx: Ctx, actor: DeviceActor): Promise<boolean> {
  const family = actor.device.session_family as string | null
  if (!family || actor.device.kind !== 'phone') return false
  const row = await one<{ at: string | null }>(
    ctx.db,
    'SELECT max(auth_at_ms) AS at FROM sessions WHERE family_id = $1 AND account_id = $2 AND revoked_at_ms IS NULL',
    [family, actor.account_id],
  )
  return row?.at != null && ctx.now() - Number(row.at) <= RESET_RECENT_LOGIN_MS
}

/** Whether the account has another device that supports contacts and was online within 30 days (if so, the only way is to tap allow on that device, 4.3 step 4). */
async function otherCapableDevice(ctx: Ctx, actor: DeviceActor): Promise<boolean> {
  const row = await one(
    ctx.db,
    `SELECT 1 FROM people_devices pd JOIN devices d ON d.id = pd.device_id
     WHERE pd.account_id = $1 AND d.account_id = $1 AND d.id <> $2 AND d.status IN ('active', 'disabled')
       AND $3 = ANY (pd.caps) AND d.last_seen_ms > $4 LIMIT 1`,
    [actor.account_id, actor.device_id, PEOPLE_CAP, ctx.now() - RESET_OTHER_DEVICE_MS],
  )
  return row !== undefined
}

async function accountLang(ctx: Ctx, accountId: string): Promise<MailLang> {
  const row = await one<{ mail_lang: string | null }>(ctx.db, 'SELECT mail_lang FROM accounts WHERE id = $1', [accountId])
  const v = row?.mail_lang
  return v && (MAIL_LANGS as readonly string[]).includes(v) ? (v as MailLang) : 'en'
}

/** Web page for cancelling a reset (the link in the email). The page belongs to the later web bundle (architecture 15.1 lists no route for it; left for S6a / W6); the token is placed after # so it stays out of server logs. */
export function cancelLink(ctx: Ctx, token: string): string {
  const base = ctx.config.accountPublicUrl ?? 'https://couchship.com'
  return `${base.replace(/\/$/, '')}/w/key-reset-cancel#token=${token}`
}

/** Send a reminder to the account email when the device list gains a device (like the login alert: not sent if no email is stored or the address bounced; a failure to send is only logged) */
async function sendDeviceAddedMail(ctx: Ctx, accountId: string, names: string, at: number): Promise<void> {
  try {
    const email = await accountMailTo(ctx.db, ctx.config.dataKey, accountId)
    if (!email || (await isSuppressed(ctx, email))) return
    // Adding and removing the same device back and forth can swap hundreds of list versions per minute: sending mail for each version would let one account exhaust the mail service quota so others get no verification codes
    const hit = await rateHit(ctx.db, rateKey(ctx, 'device-mail-d:', accountId), DEVICE_MAILS_PER_DAY, DAY_MS, at)
    if (!hit.allowed) return
    const lang = await accountLang(ctx, accountId)
    // The device name is chosen by the client: strip . / : @ \ so the receiving end does not render it as a link or an email address
    const deviceName = names.replace(/[./:@\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
    const m = renderDeviceAddedMail({ deviceName, at, lang })
    await ctx.mailer.send({ to: email, ...m, kind: 'device_added', lang, at })
  } catch {
    ctx.warn?.('reminder email for a device added to the device list was not sent')
  }
}

/** How long a device that is "registered but not yet in the list" stays valid (protocol-people 3.2 addendum item 1) */
export const PENDING_DEVICE_MS = 24 * HOUR_MS

/**
 * Devices in the own account that registered keys, within 24 hours, still in the account (active, disabled), and not in the latest list, each marked pending: true.
 * Also those in the list whose registered key differs from the list entry (the same phone registering again with a new key after logout: my other devices see it
 * and add it back to the list through the 6-digit check).
 * The mailbox (people/mailbox.ts) also uses it for kind=self: allowed recipient devices = those in the list + these (protocol-people 3.2 addendum).
 */
export async function pendingDevices(ctx: Ctx, accountId: string, list: Pick<DeviceList, 'devices'>) {
  const listed = new Map(list.devices.map((d) => [d.device_id, d]))
  const rows = await q<{
    device_id: string
    kind: string
    label: string | null
    box_pub: string
    sign_pub: string
    caps: string[]
    registered_ms: string
  }>(
    ctx.db,
    `SELECT pd.device_id, d.kind, d.label, pd.box_pub, pd.sign_pub, pd.caps, pd.registered_ms
       FROM people_devices pd JOIN devices d ON d.id = pd.device_id AND d.account_id = pd.account_id
      WHERE pd.account_id = $1 AND d.status IN ('active', 'disabled') AND pd.registered_ms > $2
      ORDER BY pd.registered_ms`,
    [accountId, ctx.now() - PENDING_DEVICE_MS],
  )
  return rows
    .filter((r) => {
      const d = listed.get(r.device_id)
      return !d || d.box_pub !== r.box_pub || d.sign_pub !== r.sign_pub
    })
    .map((r) => ({
    device_id: r.device_id,
    kind: r.kind,
    name: r.label ?? '',
    box_pub: r.box_pub,
    sign_pub: r.sign_pub,
    caps: r.caps,
    registered_ms: Number(r.registered_ms),
    pending: true as const,
  }))
}

/** With device signature headers: authenticate as the device; without them, look at the email token in the body */
function hasDeviceHeaders(req: FastifyRequest): boolean {
  return req.headers['x-device-id'] !== undefined || req.headers['x-signature'] !== undefined
}

export function registerPeopleKeyRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.put('/v1/people/keys', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const body = req.body as { box_pub: string; sign_pub: string; caps: string[]; app_version: string }
    keyB64(body, 'box_pub')
    keyB64(body, 'sign_pub')
    checkCaps(body.caps, 'caps')
    const now = ctx.now()
    const row = await one<{ box_pub: string; sign_pub: string }>(
      ctx.db,
      `INSERT INTO people_devices (device_id, account_id, box_pub, sign_pub, caps, app_version, registered_ms, updated_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
       ON CONFLICT (device_id) DO UPDATE SET caps = $5, app_version = $6, updated_ms = $7
         WHERE people_devices.box_pub = $3 AND people_devices.sign_pub = $4 AND people_devices.account_id = $2
       RETURNING box_pub, sign_pub`,
      [actor.device_id, actor.account_id, body.box_pub, body.sign_pub, body.caps, body.app_version, now],
    )
    // Registered with a different public key: not allowed to replace it (a new public key = a new device, which should take the new-device path)
    if (!row) throw conflict('This device\'s keys are already registered and cannot be replaced')
    return reply.code(200).send({ device_id: actor.device_id, caps: body.caps, app_version: body.app_version })
  })

  app.put('/v1/people/account-key', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const body = req.body as { account_sign_pub: string }
    keyB64(body, 'account_sign_pub')
    const now = ctx.now()
    // After a reset completes the key is empty: only the device that started the reset may register, so another device (or someone who stole one) cannot register first;
    // if that device is no longer in the account (logged out, removed), whoever registers first wins
    const row = await inTx(ctx, async (c) => {
      const put = await one<{ sign_pub: string }>(
        c,
        `INSERT INTO people_account_keys (account_id, sign_pub, set_ms) VALUES ($1, $2, $3)
         ON CONFLICT (account_id) DO UPDATE SET sign_pub = $2, set_ms = $3, reset_device_id = NULL
           WHERE people_account_keys.sign_pub IS NULL
             AND (people_account_keys.reset_device_id IS NULL OR people_account_keys.reset_device_id = $4
                  OR NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = people_account_keys.reset_device_id
                                   AND d.account_id = $1 AND d.status IN ('active', 'disabled')))
         RETURNING sign_pub`,
        [actor.account_id, body.account_sign_pub, now, actor.device_id],
      )
      // New key after a reset by email: still the same person, so one record is appended to the identity records (contacts must have a person confirm before accepting)
      if (put) await appendReset(ctx, c, actor.account_id, body.account_sign_pub)
      return put
    })
    if (!row) {
      const cur = await accountKeyRow(ctx, actor.account_id)
      // The same key sent again: accept it (the first device retrying)
      if (cur?.sign_pub === body.account_sign_pub) return reply.code(200).send({ account_sign_pub: body.account_sign_pub })
      if (cur && cur.sign_pub === null) throw conflict('The device that reset the contacts key must register the new key first')
      throw conflict('The account already has a contacts key')
    }
    return reply.code(200).send({ account_sign_pub: body.account_sign_pub })
  })

  app.put('/v1/people/device-list', { bodyLimit: DEVICE_LIST_BODY_LIMIT }, async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const list = req.body as DeviceList
    if (list.type !== 'device_list') throw bad('type must be device_list')
    if (list.account_id !== actor.account_id) throw bad('account_id must be your own account')
    if (!isKey32(list.account_sign_pub)) throw bad('account_sign_pub is not a 32-byte public key')
    if (list.person_id !== undefined && list.person_id !== (await identityOf(ctx.db, actor.account_id))?.person_id)
      throw bad('person_id differs from the registered identity records')
    const key = await accountKeyRow(ctx, actor.account_id)
    // (a) the signature matches the registered account key
    if (!key?.sign_pub || key.sign_pub !== list.account_sign_pub) throw bad('account_sign_pub differs from the registered account key')
    const { sig, ...unsigned } = list
    if (!verifyEd25519(key.sign_pub, canonical(unsigned), sig)) throw bad('sig does not match')
    // (c)(d) every entry is a device currently in use in this account, its public keys match what it registered, kind is only phone or pc
    if (list.devices.length > DEVICE_LIST_MAX) throw bad('devices has at most 20 entries')
    const ids = list.devices.map((d) => d.device_id)
    if (new Set(ids).size !== ids.length) throw bad('devices contains a duplicate device')
    const rows = await q<{ id: string; kind: string; status: string; box_pub: string | null; sign_pub: string | null }>(
      ctx.db,
      `SELECT d.id, d.kind, d.status, pd.box_pub, pd.sign_pub FROM devices d
       LEFT JOIN people_devices pd ON pd.device_id = d.id AND pd.account_id = d.account_id
       WHERE d.id = ANY ($1) AND d.account_id = $2`,
      [ids, actor.account_id],
    )
    const byId = new Map(rows.map((r) => [r.id, r]))
    for (const d of list.devices) {
      if (d.kind !== 'phone' && d.kind !== 'pc') throw bad('kind in devices must be phone or pc')
      checkCaps(d.caps, `caps of ${d.device_id} in devices`)
      const r = byId.get(d.device_id)
      // Devices disabled by the schedule for expired credentials (disabled) are still in the account and may be in the list (S2 rework item 1)
      if (!r || (r.status !== 'active' && r.status !== 'disabled')) throw bad(`${d.device_id} is not a device currently in use in this account`)
      if (r.kind !== d.kind) throw bad(`kind of ${d.device_id} is wrong`)
      if (r.box_pub !== d.box_pub || r.sign_pub !== d.sign_pub) throw bad(`public keys of ${d.device_id} differ from what it registered`)
    }
    const now = ctx.now()
    const client = await ctx.db.connect()
    let previous: DeviceList | null = null
    try {
      await client.query('BEGIN')
      await client.query('SELECT 1 FROM people_account_keys WHERE account_id = $1 FOR UPDATE', [actor.account_id])
      const cur = await one<{ version: number; body: string }>(
        client,
        'SELECT version, body FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 1',
        [actor.account_id],
      )
      // (b) version is greater than the current one
      if (cur && list.version <= cur.version)
        throw new ApiError(409, 'conflict', `version must be greater than the current ${cur.version}`, undefined, { version: cur.version })
      previous = cur ? (JSON.parse(cur.body) as DeviceList) : null
      await client.query('INSERT INTO people_device_lists (account_id, version, body, updated_ms) VALUES ($1, $2, $3, $4)', [
        actor.account_id,
        list.version,
        canonical(list),
        now,
      ])
      // Keep only the latest version and the previous one
      await client.query(
        `DELETE FROM people_device_lists WHERE account_id = $1 AND version < (
           SELECT min(version) FROM (SELECT version FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 2) t)`,
        [actor.account_id],
      )
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
    // 4.4 third barrier: when the list gains a device, the account's other devices each get a reminder (the first list does not count as "gaining")
    if (previous) {
      const before = new Set(previous.devices.map((d) => d.device_id))
      const added = list.devices.filter((d) => !before.has(d.device_id))
      if (added.length > 0) {
        // Push borrows the login-alert wording for now (its own wording waits for S2); also sends the login-alert style email, stating it is "a device was added"
        await pushToAccount(ctx, actor.account_id, actor.device_id, { kind: 'login_notice', args: {}, data: {} }).catch(() => {
          ctx.warn?.('reminder push for a device added to the device list was not sent')
        })
        // The list has no names (contacts can read it); take the name from the account's own devices
        const labels = await q<{ label: string | null }>(ctx.db, 'SELECT label FROM devices WHERE id = ANY ($1) AND account_id = $2 ORDER BY created_at_ms', [
          added.map((d) => d.device_id),
          actor.account_id,
        ])
        await sendDeviceAddedMail(ctx, actor.account_id, labels.map((d) => d.label ?? '').filter(Boolean).join(', '), now)
      }
    }
    return reply.code(200).send({ version: list.version })
  })

  app.get('/v1/people/device-list/:account_id', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { account_id } = req.params as { account_id: string }
    // Self and contacts (who have added me) may fetch; with only a pending request, not given (giving it would tell the requester that the other person registered)
    if (!(await maySeeSealed(ctx.db, actor.account_id, account_id))) throw notFound()
    const row = await one<{ body: string }>(
      ctx.db,
      'SELECT body FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 1',
      [account_id],
    )
    if (!row) throw notFound()
    const list = JSON.parse(row.body) as DeviceList
    // Response: {device_list: the whole signed list (unchanged)}; fetching one's own adds pending_devices (protocol-people 3.2 addendum item 1):
    // devices that registered keys, are still in the account, within 24 hours, and not yet in the list; old devices use it to verify the join signature and seal the challenge and welcome for it. Other accounts cannot fetch it.
    const identity = (await identityOf(ctx.db, account_id)) ?? undefined
    if (account_id !== actor.account_id) return reply.code(200).send({ device_list: list, identity })
    const pending_devices = await pendingDevices(ctx, account_id, list)
    return reply.code(200).send({ device_list: list, identity, pending_devices })
  })

  app.post('/v1/people/account-key/reset', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { email_code } = req.body as { email_code?: string }
    const key = await accountKeyRow(ctx, actor.account_id)
    if (!key?.sign_pub) throw conflict('No contacts key yet, nothing to reset')
    const now = ctx.now()
    if (key.reset_pending_until_ms !== null)
      throw new ApiError(409, 'conflict', 'Already resetting', undefined, {
        reset_pending_until_ms: Number(key.reset_pending_until_ms),
      })
    if (await otherCapableDevice(ctx, actor))
      throw new ApiError(409, 'use_other_device', 'Tap allow on your other device')
    if (!(await recentlyLoggedIn(ctx, actor))) throw new ApiError(403, 'reauth_required', 'Sign in again before resetting')
    const email = await accountEmail(ctx.db, ctx.config.dataKey, actor.account_id)
    // Accounts with no stored email (only Apple hidden email or untrusted Google login): the "signed in again within 5 minutes" above verifies the person,
    // no verification code is sent and the 24-hour wait starts directly (the wait stays, only there is no cancel email, so it can be cancelled only on a signed-in device)
    if (!email) {
      if (email_code !== undefined) throw bad('This account has no stored email, no verification code is needed')
      const until = now + RESET_WAIT_MS
      const started = await q(
        ctx.db,
        `UPDATE people_account_keys SET reset_code_hash = NULL, reset_code_expires_ms = NULL, reset_code_attempts = 0,
           reset_pending_until_ms = $2, reset_device_id = $3, reset_cancel_hash = NULL
         WHERE account_id = $1 AND reset_pending_until_ms IS NULL AND sign_pub IS NOT NULL RETURNING 1 AS x`,
        [actor.account_id, until, actor.device_id],
      )
      if (started.length === 0) throw conflict('Already resetting')
      await pushToAccount(ctx, actor.account_id, actor.device_id, { kind: 'login_notice', args: {}, data: {} }).catch(() => {
        ctx.warn?.('reminder for the contacts key reset was not pushed')
      })
      return reply.code(200).send({ reset_pending_until_ms: until })
    }

    if (email_code === undefined) {
      // Step one: send a verification code to the account email
      const r = await rateHit(ctx.db, rateKey(ctx, 'key-reset-mail:', actor.account_id), RESET_CODES_PER_HOUR, HOUR_MS, now)
      if (!r.allowed) throw new ApiError(429, 'rate_limited', 'Too many verification codes sent, try again later', r.resetSec)
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      await q(
        ctx.db,
        `UPDATE people_account_keys SET reset_code_hash = $2, reset_code_expires_ms = $3, reset_code_attempts = 0
         WHERE account_id = $1`,
        [actor.account_id, keyedHash(ctx.config.dataKey, `key-reset:${actor.account_id}:${code}`), now + RESET_CODE_TTL_MS],
      )
      if (!(await isSuppressed(ctx, email))) {
        const lang = await accountLang(ctx, actor.account_id)
        const m = renderKeyResetCodeMail({ code, ttlMinutes: RESET_CODE_TTL_MS / 60_000, lang })
        await ctx.mailer.send({ to: email, ...m, kind: 'key_reset_code', lang, at: now, code })
      }
      return reply.code(202).send({ code_sent: true })
    }

    // Step two: verify the code, start the 24-hour wait
    if (!key.reset_code_hash || key.reset_code_expires_ms === null || Number(key.reset_code_expires_ms) <= now)
      throw new ApiError(410, 'expired', 'The verification code expired, request a new one')
    // Take an attempt first, then compare (backend-rules section 3: counting must be atomic): add one only if the count is below 5; not added = attempts used up
    const took = await q(
      ctx.db,
      `UPDATE people_account_keys SET reset_code_attempts = reset_code_attempts + 1
       WHERE account_id = $1 AND reset_code_hash = $2 AND reset_code_attempts < $3 RETURNING 1 AS x`,
      [actor.account_id, key.reset_code_hash, RESET_CODE_MAX_TRIES],
    )
    if (took.length === 0) throw new ApiError(410, 'expired', 'Too many wrong attempts, request a new code')
    const want = keyedHash(ctx.config.dataKey, `key-reset:${actor.account_id}:${email_code}`)
    if (!safeEqual(want, key.reset_code_hash)) throw new ApiError(401, 'invalid_code', 'Wrong verification code')
    const token = randomToken(32)
    const until = now + RESET_WAIT_MS
    const started = await q(
      ctx.db,
      `UPDATE people_account_keys SET reset_code_hash = NULL, reset_code_expires_ms = NULL, reset_code_attempts = 0,
         reset_pending_until_ms = $2, reset_device_id = $3, reset_cancel_hash = $4
       WHERE account_id = $1 AND reset_pending_until_ms IS NULL AND reset_code_hash = $5 RETURNING 1 AS x`,
      [actor.account_id, until, actor.device_id, keyedHash(ctx.config.dataKey, `key-reset-cancel:${token}`), key.reset_code_hash],
    )
    if (started.length === 0) throw conflict('Already resetting')
    // Push to all devices in the account and send an email: "takes effect in 24 hours; if this was not you, click here to cancel"
    await pushToAccount(ctx, actor.account_id, actor.device_id, { kind: 'login_notice', args: {}, data: {} }).catch(() => {
      ctx.warn?.('reminder for the contacts key reset was not pushed')
    })
    try {
      if (!(await isSuppressed(ctx, email))) {
        const lang = await accountLang(ctx, actor.account_id)
        const m = renderKeyResetMail({ deviceName: String(actor.device.label ?? ''), until, cancelUrl: cancelLink(ctx, token), lang })
        await ctx.mailer.send({ to: email, ...m, kind: 'key_reset', lang, at: now })
      }
    } catch {
      ctx.warn?.('email for the contacts key reset was not sent')
    }
    return reply.code(200).send({ reset_pending_until_ms: until })
  })

  // Cancel: with a device signature, authenticate as the device (any device in use in the account); without it, look at the one-time token in the body (the link in the email, no login needed)
  app.post('/v1/people/account-key/reset/cancel', async (req, reply) => {
    if (hasDeviceHeaders(req)) {
      const actor = await peopleActor(ctx, req)
      checkInput(req)
      const rows = await q(
        ctx.db,
        `UPDATE people_account_keys SET reset_pending_until_ms = NULL, reset_device_id = NULL, reset_cancel_hash = NULL
         WHERE account_id = $1 AND reset_pending_until_ms IS NOT NULL RETURNING 1 AS x`,
        [actor.account_id],
      )
      if (rows.length === 0) throw notFound('No reset in progress')
      return reply.code(204).send()
    }
    checkInput(req)
    const { token } = (req.body ?? {}) as { token?: string }
    if (!token) throw unauth()
    const rows = await q(
      ctx.db,
      `UPDATE people_account_keys SET reset_pending_until_ms = NULL, reset_device_id = NULL, reset_cancel_hash = NULL
       WHERE reset_cancel_hash = $1 AND reset_pending_until_ms IS NOT NULL RETURNING 1 AS x`,
      [keyedHash(ctx.config.dataKey, `key-reset-cancel:${token}`)],
    )
    if (rows.length === 0) throw unauth()
    return reply.code(204).send()
  })

  app.post('/v1/people/account-key/reset/finish', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const key = await accountKeyRow(ctx, actor.account_id)
    if (!key || key.reset_pending_until_ms === null || key.reset_device_id !== actor.device_id) throw notFound('No reset in progress')
    const until = Number(key.reset_pending_until_ms)
    if (ctx.now() < until) throw new ApiError(409, 'too_early', 'Not yet time', undefined, { reset_pending_until_ms: until })
    const client = await ctx.db.connect()
    try {
      await client.query('BEGIN')
      // reset_device_id stays: while the key is empty only this device may register a new one (cleared once PUT account-key succeeds)
      const r = await client.query(
        `UPDATE people_account_keys SET sign_pub = NULL, set_ms = NULL, reset_count = reset_count + 1,
           reset_pending_until_ms = NULL, reset_cancel_hash = NULL
         WHERE account_id = $1 AND reset_device_id = $2 AND reset_pending_until_ms <= $3 RETURNING reset_count`,
        [actor.account_id, actor.device_id, ctx.now()],
      )
      if ((r.rowCount ?? 0) === 0) throw notFound('No reset in progress')
      await client.query('DELETE FROM people_device_lists WHERE account_id = $1', [actor.account_id])
      await client.query('COMMIT')
      return reply.code(200).send({ reset_count: r.rows[0].reset_count })
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
  })
}
