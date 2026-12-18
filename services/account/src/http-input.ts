// Request field lists (BE-45).
// One per route: which body fields and query parameters are accepted, and for each field its type, whether it is required, and its limit.
// Any field or query parameter not in the list gets 400; the body must be a JSON object (not an array, null, string or number).
// A route handler calls checkInput first thing after authentication (public endpoints call it right at entry): authenticate first, validate second (BE-43).
// A route not in the list fails at registration (assertListed, called in the onRoute hook in app.ts), so a new route cannot be missed.
// This only covers "present or not, what type, how long", whether strings contain control characters, and whether path parameters look like ids;
// the format of the field itself (email, device id, whether a public key is 32 bytes, etc.) is still checked in each route.
import { Readable } from 'node:stream'
import type { FastifyRequest } from 'fastify'
import { bad, notFound } from './errors.ts'

// object: only checks that it is a JSON object; if fields is given the inner fields are checked by the same rules, otherwise the route checks it itself with checkObject (BE-68 top)
// array: a JSON array, max is the maximum number of items, item is the rule for each item (clone and contacts, architecture 15.1 item 2)
// map: a JSON object keyed by id, key is the key format, max is the maximum number of keys, value is the rule for each value (used by copies in S2)
export type FieldType = 'string' | 'boolean' | 'integer' | 'object' | 'array' | 'map'
export interface Field {
  type: FieldType
  required?: boolean
  /** May be null (treated as absent) */
  nullable?: boolean
  /** String: maximum number of characters; integer: maximum value */
  max?: number
  /** Integer: minimum value */
  min?: number
  pattern?: RegExp
  /** For things shown to people, like a device name: additionally reject bidirectional control characters and zero-width characters */
  plainText?: boolean
  /**
   * Text for display is cleaned by the route itself (latest of the BE-68 Live Activity): control characters are not a reason to reject here,
   * the route collapses whitespace to spaces and strips control characters before using it. Only the listed exceptions may use this; it goes neither to the database nor to logs.
   */
  display?: boolean
  /** object: its fields (an unknown key gets 400); array: also used when each item is an object */
  fields?: Record<string, Field>
  /** array: the rule for each item */
  item?: Field
  /** map: the key format */
  key?: RegExp
  /** map: the rule for each value */
  value?: Field
}
/** Path parameter: a bad format returns 404 not_found (it does not say whether the format or the existence is wrong); file chunks return 400 (as before) */
export interface Param {
  pattern: RegExp
  status: 400 | 404
}
export interface InputSpec {
  /** Not given = no request body accepted (it must be absent, or an empty object {}) */
  body?: Record<string, Field>
  /** Not given = no query parameters accepted. Query parameters are all strings */
  query?: Record<string, Field>
  /** Only for web pages that people open directly and that get forwarded: unknown query parameters are dropped (also deleted from req.query so later code never sees them) instead of returning 400 */
  dropUnknownQuery?: true
  /** The request body is the file itself (application/octet-stream, the parser in app.ts passes the unread stream through as is): fields are not checked. A JSON body is still checked as "no fields accepted" */
  raw?: boolean
  /** Every parameter in the path (:id etc.) must be listed */
  params?: Record<string, Param>
}

const str = (max: number, more: Omit<Field, 'type' | 'max'> = {}): Field => ({ type: 'string', max, ...more })
const req = (max: number, more: Omit<Field, 'type' | 'max' | 'required'> = {}): Field =>
  str(max, { required: true, ...more })

// The accepted terms-of-use version: stored only when creating an account
export const TERMS_VERSION_MAX = 10000
const TERMS: Field = { type: 'integer', min: 1, max: TERMS_VERSION_MAX }
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
// Seconds of long polling: a non-negative integer; anything above 25 is treated as 25 (clamped in each route)
const WAIT: Field = str(3, { pattern: /^\d{1,3}$/ })
const SINCE: Field = str(16, { pattern: /^[a-f0-9]{16}$/ })
const PUBKEY = req(64)
const DEVICE = req(40)
// Device name (phone registration, computer showing a code, rename)
const LABEL = (required: boolean): Field => str(40, { required, plainText: true })
// Path parameter: follows the id format generated in code (randomId in security/crypto.ts: prefix + 24 lowercase hex digits)
const hexId = (prefix: string) => new RegExp(`^${prefix}_[a-f0-9]{24}$`)
const P_DEVICE = { id: { pattern: hexId('d'), status: 404 } } as const
const P_OFFER = { id: { pattern: hexId('o'), status: 404 } } as const
const P_REQUEST = { id: { pattern: hexId('ar'), status: 404 } } as const
const P_BLOB = { blob: { pattern: hexId('b'), status: 400 } } as const
// Clone and contacts (api-account.md 2.15): account id, add-person request id
const P_ACCOUNT = { account_id: { pattern: hexId('a'), status: 404 } } as const
const P_CONTACT_REQ = { id: { pattern: hexId('req'), status: 404 } } as const
// Standard base64 of a 32-byte public key (44 characters, one =); 64-byte signature (88 characters, two =). The byte count is checked again in the route
const KEY32 = /^[A-Za-z0-9+/]{43}=$/
const SIG64 = /^[A-Za-z0-9+/]{86}==$/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
// Capabilities: like people/1, ask/1, clone/1; at most 16
const CAPS: Field = { type: 'array', required: true, max: 16, item: { type: 'string', max: 24, pattern: /^[a-z]{1,16}\/\d{1,3}$/ } }
// Person-to-person mailbox (S2): message id m_ plus 24 lowercase hex digits; the id of a task ask_ref is 32 lowercase hex digits; the mailbox id is a positive integer (a digit string in query parameters)
const MSG_ID = /^m_[a-f0-9]{24}$/
const ASK_REF = /^[a-f0-9]{32}$/
const SEQ = /^\d{1,16}$/
// The code in an add-person request (the one in the QR code, 22 lowercase letters and digits, contacts/codes.ts)
export const CONTACT_CODE = /^[a-z0-9]{22}$/
// Public name (the clone address, architecture 1.3): only the shape; the rules are checked in clone for S6a
export const PUBLIC_NAME = /^[a-z0-9._-]{6,30}$/i
// One device in the device list (architecture 4.2, protocol-people 3.1)
const LIST_DEVICE: Field = {
  type: 'object',
  fields: {
    device_id: req(40, { pattern: hexId('d') }),
    kind: req(5),
    // Contacts can read the list; new versions write only phone, pc (same as kind); one without this column is accepted too
    name: str(40, { plainText: true }),
    box_pub: req(44, { pattern: KEY32 }),
    sign_pub: req(44, { pattern: KEY32 }),
    caps: CAPS,
    added_at: req(30, { pattern: ISO_TIME }),
  },
}
// Unified ID: the first identity record, signature verified in the route
const PERSON = /^ps_[a-z2-7]{32}$/
// Device: the id of this machine, or a dk_… the device can compute itself (envelope version 2)
const ANY_DEVICE = /^(d_[a-f0-9]{24}|dk_[a-z2-7]{32})$/
// Follow credential (the phone signs with the account key and names one computer)
const FOLLOW_TICKET: Field = {
  type: 'object',
  fields: {
    type: req(13),
    schema: { type: 'integer', required: true, min: 1, max: 1 },
    person_id: req(40, { pattern: PERSON }),
    server: req(200),
    account_id: req(40, { pattern: hexId('a') }),
    device_id: req(40, { pattern: hexId('d') }),
    sign_pub: req(44, { pattern: KEY32 }),
    agree_pub: req(44, { pattern: KEY32 }),
    phones: { type: 'array', required: true, max: 5, item: str(40, { pattern: hexId('d') }) },
    issued_at: req(30, { pattern: ISO_TIME }),
    expires_at: req(30, { pattern: ISO_TIME }),
    sig: req(88, { pattern: SIG64 }),
  },
}
const IDENTITY_RECORD: Field = {
  type: 'object',
  fields: {
    type: req(24),
    schema: { type: 'integer', required: true, min: 1, max: 1 },
    account_sign_pub: req(44, { pattern: KEY32 }),
    recovery_pub: str(44, { pattern: KEY32, nullable: true }),
    created_at: req(30, { pattern: ISO_TIME }),
    nonce: req(24, { pattern: BASE64 }),
    sig: req(88, { pattern: SIG64 }),
  },
}
// "Which server am I on" (architecture-identity section 3); signature and address are verified in the route
const HOME_RECORD: Field = {
  type: 'object',
  required: true,
  fields: {
    type: req(13),
    schema: { type: 'integer', required: true, min: 1, max: 1 },
    person_id: req(40, { pattern: PERSON }),
    version: { type: 'integer', required: true, min: 1, max: 2_000_000_000 },
    server: req(200),
    account_id: req(40, { pattern: hexId('a') }),
    identity_seq: { type: 'integer', required: true, min: 0, max: 1000 },
    issued_at: req(30, { pattern: ISO_TIME }),
    sig: req(88, { pattern: SIG64 }),
  },
}
// The sentence attached to a report: the decrypted original text, which may contain line breaks (display: not rejected for control characters; the route strips control characters other than line break and tab)
const REPORT_MESSAGE: Field = {
  type: 'object',
  fields: {
    msg_id: req(40, { pattern: /^[A-Za-z0-9_-]{1,40}$/ }),
    text: { type: 'string', required: true, max: 4000, display: true },
    sent_at: req(30, { pattern: ISO_TIME }),
  },
}
// The source of a report: which conversation (the other party's account id), which task, which page; at most one
const REPORT_CONTEXT: Field = {
  type: 'object',
  required: true,
  fields: {
    thread: str(40, { pattern: hexId('a') }),
    ask_id: str(40, { pattern: /^[A-Za-z0-9_-]{1,40}$/ }),
    page_id: str(40, { pattern: hexId('pg') }),
  },
}
// ---------- Public names, clone settings, web visitors (S6a, architecture-people 15.1) ----------
const P_NAME = { name: { pattern: PUBLIC_NAME, status: 404 } } as const
/** A web visitor looks up the owner by name: :owner has only one meaning, "the owner's public name" */
const P_OWNER = { owner: { pattern: PUBLIC_NAME, status: 404 } } as const
const CARD_ID = hexId('card')
const P_OWNER_CARD = { ...P_OWNER, card_id: { pattern: CARD_ID, status: 404 } } as const
const P_THREAD = { id: { pattern: hexId('thr'), status: 404 } } as const
const P_THREAD_CARD = { ...P_THREAD, card_id: { pattern: CARD_ID, status: 404 } } as const
const P_REPLY = { id: { pattern: hexId('rpl'), status: 404 } } as const
const P_VFILE = { id: { pattern: hexId('vf'), status: 404 } } as const
// Pages made by the clone (S6b)
const P_PAGE = { id: { pattern: hexId('pg'), status: 404 } } as const
const P_AVATAR = { token: { pattern: /^[a-f0-9]{24}-[a-f0-9]{32}$/, status: 404 } } as const
// Spoken text: may contain line breaks (display); the route strips control characters other than line break and tab
const SAID = (max: number, required = false): Field => ({ type: 'string', max, required, display: true })
/** An id chosen by the sending side: resending the same sentence after a network drop is not stored twice */
const CLIENT_ID = str(40, { pattern: /^[A-Za-z0-9_-]{8,40}$/ })
/** The web sign-in endpoints may all carry client: "web" (protocol-people section 9; which route is called already says it is the web, so carrying it or not is the same) */
const CLIENT_WEB = { client: str(3, { pattern: /^web$/ }) }
const LIMIT = (max: number): Field => ({ type: 'integer', min: 0, max, nullable: true })
// The card the clone sends with a reply: which fields each kind may carry are looked up in CARD_FIELDS in web/threads.ts
/** The "what I can help with" lines of the web opening */
const CAN_HELP: Field = { type: 'array', max: 4, item: str(120, { plainText: true }) }
const WEB_ACTIONS: Field = {
  type: 'object',
  fields: {
    kind: req(12),
    card_id: str(40, { pattern: CARD_ID }),
    title: str(80, { plainText: true }),
    one_line: str(200, { plainText: true }),
    items: { type: 'array', max: 30, item: str(300, { plainText: true }) },
    question: str(200, { plainText: true }),
    options: {
      type: 'array',
      max: 8,
      item: { type: 'object', fields: { label: req(80, { plainText: true }), note: str(160, { plainText: true }) } },
    },
    multi: { type: 'boolean' },
    who: str(200, { plainText: true }),
    about: str(300, { plainText: true }),
    want: str(300, { plainText: true }),
    // A copy made by the rules the owner wrote (kind: sheet, G2): lines of "which item: content"
    rows: {
      type: 'array',
      max: 20,
      item: { type: 'object', fields: { label: req(60, { plainText: true }), text: req(300, { plainText: true }) } },
    },
    lines: {
      type: 'array',
      max: 30,
      item: { type: 'object', fields: { label: req(120, { plainText: true }), amount: req(40, { plainText: true }) } },
    },
    total: { type: 'string', max: 40, plainText: true },
    valid_until: str(30, { pattern: ISO_TIME }),
    score: { type: 'integer', min: 0, max: 100 },
    note: str(300, { plainText: true }),
    // Making something on the spot (S6b): how far the "making" build_run has got step by step, and which page the "made" build_done is
    build_id: str(40, { pattern: /^[A-Za-z0-9_-]{8,40}$/ }),
    steps: {
      type: 'array',
      max: 8,
      item: {
        type: 'object',
        fields: { label: req(80, { plainText: true }), state: req(5, { pattern: /^(done|doing|todo)$/ }), note: str(160, { plainText: true }) },
      },
    },
    page_id: str(40, { pattern: hexId('pg') }),
    page_kind: str(5, { pattern: /^(game|page|intro)$/ }),
    state: str(6, { pattern: /^(doing|failed)$/ }),
    // The recap card after a chat: the owner's clone address (the web draws the code itself and does not use it)
    url: str(200, { pattern: /^https:\/\/[^\s"'<>]+$/ }),
  },
}
const P_BLOB_PART = { ...P_BLOB, index: { pattern: /^\d{1,2}$/, status: 400 } } as const
// Characters not accepted in strings: C0 control characters (including line break and tab) and DEL.
const hasControl = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return true
  }
  return false
}
// A device name additionally rejects Unicode categories Cc (control, including C1 such as U+0085) and Cf (format: bidirectional controls U+061C, U+200E, U+200F, U+202A–U+202E,
// U+2066–U+2069, zero-width U+200B, U+200C, U+2060, U+FEFF, soft hyphen U+00AD, U+180E, U+FFF9–U+FFFB, tag characters U+E0001–U+E007F etc.),
// and lets through only U+200D (zero-width joiner, which emoji such as 👨‍💻 depend on).
// It also rejects the line and paragraph separators U+2028, U+2029 (not in Cc or Cf, but they make a name wrap in pop-ups and alerts, hiding the text after them).
const INVISIBLE = /(?!\u200d)[\p{Cc}\p{Cf}\u2028\u2029]/u
// A device name is rejected if nothing is left after removing these (it would display as blank): whitespace (White_Space), U+200D, and a few filler characters displayed as blank:
// U+034F (combining grapheme joiner), U+115F, U+1160, U+3164, U+FFA0 (Hangul fillers), U+17B4, U+17B5 (Khmer inherent vowels),
// U+180B–U+180D, U+FE00–U+FE0F (variation selectors), U+2800 (braille blank).
const BLANK_CODES = new Set([0x200d, 0x034f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x17b4, 0x17b5, 0x2800])
const WHITE_SPACE = /^\p{White_Space}$/u
const isBlankChar = (ch: string): boolean => {
  const c = ch.codePointAt(0) ?? 0
  return WHITE_SPACE.test(ch) || BLANK_CODES.has(c) || (c >= 0x180b && c <= 0x180d) || (c >= 0xfe00 && c <= 0xfe0f)
}
const onlyBlank = (s: string): boolean => [...s].every(isBlankChar)
// File chunk: 1 MB of plaintext plus nonce and authentication tag (PART_MAX in blobs/routes.ts), the length after base64
export const BLOB_DATA_MAX = Math.ceil((1024 * 1024 + 64) / 3) * 4

export const INPUT: Record<string, InputSpec> = {
  'GET /v1/server-config': {},
  // Human sign-in
  'POST /v1/auth/password/check': { body: { password: req(1024) } },
  'POST /v1/auth/email/start': { body: { email: req(254) } },
  'POST /v1/auth/email/verify': {
    // create_only: create a new account only (used when moving); if this email already has an account return 409, do not reset
    body: { challenge_id: req(80, { pattern: hexId('c') }), code: req(6), password: req(1024), terms_version: TERMS, create_only: { type: 'boolean' } },
  },
  'POST /v1/auth/email/login': { body: { email: req(254), password: req(1024) } },
  'POST /v1/auth/password': { body: { current_password: req(1024), new_password: req(1024) } },
  // device_name in the request: accepted but not used
  // nonce (required), one-time authorization code (optional): added in api_version 7
  'POST /v1/auth/nonce': {},
  'POST /v1/auth/apple': {
    body: {
      id_token: req(8192),
      nonce: req(43, { pattern: BASE64URL }),
      authorization_code: str(1024),
      device_name: str(40),
      terms_version: TERMS,
    },
  },
  'POST /v1/auth/google': {
    body: {
      id_token: req(8192),
      nonce: req(43, { pattern: BASE64URL }),
      server_auth_code: str(1024),
      device_name: str(40),
      terms_version: TERMS,
    },
  },
  'POST /v1/auth/refresh': { body: { refresh_token: req(200) } },
  'POST /v1/auth/logout': { body: { forget_device_id: str(40, { nullable: true }) } },
  'GET /v1/me': {},
  // Link another sign-in method (api_version 8)
  'POST /v1/account/link/apple': {
    body: { id_token: req(8192), nonce: req(43, { pattern: BASE64URL }), authorization_code: str(1024) },
  },
  'POST /v1/account/link/google': {
    body: { id_token: req(8192), nonce: req(43, { pattern: BASE64URL }), server_auth_code: str(1024) },
  },
  // Confirm it is the owner again with Apple or Google (api_version 9): confirm only, no account is created
  'POST /v1/account/reauth/apple': { body: { id_token: req(8192), nonce: req(43, { pattern: BASE64URL }) } },
  'POST /v1/account/reauth/google': { body: { id_token: req(8192), nonce: req(43, { pattern: BASE64URL }) } },
  'POST /v1/account/link/email/start': { body: { email: req(254) } },
  'POST /v1/account/link/email/verify': {
    body: { challenge_id: req(80), code: req(6, { pattern: /^\d{6}$/ }), password: req(1024) },
  },
  // Devices
  'POST /v1/phones': {
    body: {
      device_id: DEVICE,
      sign_public_key: PUBKEY,
      agree_public_key: PUBKEY,
      label: LABEL(true),
      platform: str(20, { nullable: true }),
    },
  },
  'GET /v1/devices': {},
  'PATCH /v1/devices/:id': { params: P_DEVICE, body: { label: LABEL(false), require_approval: { type: 'boolean' } } },
  'DELETE /v1/devices/:id': { params: P_DEVICE },
  'POST /v1/devices/:id/challenge': { params: P_DEVICE },
  // Computers move along (architecture-identity 8.1): the credential's signature, phone and expiry are checked in the route
  'PUT /v1/devices/follow-tickets': { body: { tickets: { type: 'array', required: true, max: 5, item: FOLLOW_TICKET } } },
  'POST /v1/devices/follow/challenge': { body: { device_id: req(40, { pattern: hexId('d') }) } },
  'POST /v1/devices/follow': {
    body: {
      device_id: req(40, { pattern: hexId('d') }),
      account_id: req(40, { pattern: hexId('a') }),
      person_id: req(40, { pattern: PERSON }),
      nonce: req(64, { pattern: BASE64URL }),
      signature: req(88, { pattern: SIG64 }),
      label: LABEL(true),
      platform: str(20, { nullable: true }),
    },
  },
  'POST /v1/devices/:id/token': {
    params: P_DEVICE,
    body: { nonce: req(64, { pattern: BASE64URL }), signature: req(128, { pattern: BASE64 }) },
  },
  // Pairing
  'POST /v1/pc-offers': {
    body: {
      pc_device_id: DEVICE,
      sign_public_key: PUBKEY,
      agree_public_key: PUBKEY,
      label: LABEL(true),
      platform: str(20, { nullable: true }),
    },
  },
  'GET /v1/pc-offers/:id': { params: P_OFFER, query: { wait: WAIT } },
  'POST /v1/pc-offers/:id/claim': { params: P_OFFER, body: { phone_device_id: DEVICE } },
  'GET /v1/access-requests': { query: { wait: WAIT, since: SINCE } },
  'POST /v1/access-requests/:id/commit': { params: P_REQUEST, body: { phone_commit: req(64) } },
  'POST /v1/access-requests/:id/pc-nonce': { params: P_REQUEST, body: { pc_nonce: req(64) } },
  'POST /v1/access-requests/:id/reveal': { params: P_REQUEST, body: { phone_nonce: req(64) } },
  'POST /v1/access-requests': { body: { phone_device_id: DEVICE } },
  'POST /v1/access-requests/:id/allow': { params: P_REQUEST, body: { signature: req(128, { pattern: BASE64 }) } },
  'POST /v1/access-requests/:id/deny': { params: P_REQUEST },
  'GET /v1/access': { query: { wait: WAIT, since: SINCE } },
  'GET /v1/notices': { query: { wait: WAIT, after: str(18, { pattern: /^\d{1,18}$/ }) } },
  // Account deletion
  'POST /v1/account/delete': { body: { confirm: req(6) } },
  // Send the Mac download link to the account's email: takes nothing
  'POST /v1/account/download-link': {},
  // File chunks
  'PUT /v1/blobs/:blob/:index': { params: P_BLOB_PART, body: { data: req(BLOB_DATA_MAX, { pattern: BASE64 }) } },
  'GET /v1/blobs/:blob/:index': { params: P_BLOB_PART },
  'DELETE /v1/blobs/:blob': { params: P_BLOB },
  // Push
  'PUT /v1/push-token': { body: { platform: req(10), token: req(400), env: req(12), lang: str(16) } },
  'POST /v1/push/notify': { body: { count: { type: 'integer', required: true, min: 1, max: 99 } } },
  // Result ready, reminder, quota almost used up: the values, and whether quota and resets_at are carried, are checked in the route
  'POST /v1/push/event': { body: { kind: req(16), quota: str(2), resets_at: str(40), task_id: str(80, { pattern: /^[A-Za-z0-9_:.-]+$/ }), task: str(200) } },
  'DELETE /v1/push-token': {},
  // Live Activity (BE-68): the values, combinations and the fields in top are checked in the route
  'PUT /v1/live-activity/token': {
    body: {
      kind: req(6),
      // Same as the push relay: 64 to 200 lowercase hex digits
      token: req(200, { pattern: /^[0-9a-f]{64,200}$/ }),
      env: req(12),
      lang: str(16),
      plain: { type: 'boolean', required: true },
      activity: str(100, { pattern: /^[A-Za-z0-9_.:-]+$/ }),
    },
  },
  'DELETE /v1/live-activity/token': {},
  'POST /v1/push/live-activity': {
    body: {
      seq: { type: 'integer', required: true, min: 0, max: Number.MAX_SAFE_INTEGER },
      waiting: { type: 'integer', min: 0, max: 9999 },
      running: { type: 'integer', min: 0, max: 9999 },
      quiet: { type: 'boolean' },
      top: { type: 'object' },
      latest: { type: 'string', display: true },
      bye: { type: 'boolean' },
    },
  },
  // SES bounce and complaint notifications (the envelope pushed by SNS). Field names follow AWS capitalization;
  // Message contains line breaks (the subscription confirmation text) and must be taken as is for signature verification, so it is accepted as display (not rejected for control characters; the route neither cleans nor alters it, only verifies the signature and parses JSON)
  'POST /v1/mail/ses-events': {
    body: {
      Type: req(40),
      MessageId: req(100),
      Token: str(2048),
      TopicArn: req(300),
      Subject: str(200, { display: true }),
      Message: { type: 'string', required: true, max: 200_000, display: true },
      SubscribeURL: str(2048),
      UnsubscribeURL: str(2048),
      Timestamp: req(40),
      SignatureVersion: req(2),
      Signature: req(1024),
      SigningCertURL: req(2048),
      MessageAttributes: { type: 'object' },
    },
  },
  // Clone and contacts (api_version 10, api-account.md 2.15, architecture 15.1)
  // Name and avatar: ciphertext (the server cannot decrypt it), version only goes up
  'PUT /v1/profile/sealed': {
    body: {
      version: { type: 'integer', required: true, min: 1, max: 2_000_000_000 },
      ciphertext: req(96_000, { pattern: BASE64 }),
    },
  },
  'GET /v1/profile/sealed/:account_id': { params: P_ACCOUNT },
  // Public profile: used only by people who have a clone address; avatar JPEG ≤ 64 KB
  'PUT /v1/profile/public': {
    body: {
      display_name: req(20, { plainText: true }),
      one_liner: str(60, { plainText: true }),
      avatar_jpeg_b64: str(87_384, { pattern: BASE64 }),
    },
  },
  // The Mac shows its own email (the existing GET /v1/me accepts only sign-in sessions, which computers do not have)
  'GET /v1/me/profile': {},
  'POST /v1/terms/accept': { body: { terms_version: { ...TERMS, required: true } } },
  // Adding a person: which later field matches by is checked in the route
  'POST /v1/contacts/requests': {
    body: {
      by: req(12),
      email: str(254),
      code: str(22, { pattern: CONTACT_CODE }),
      name: str(30, { pattern: PUBLIC_NAME }),
      // Unified ID block 3 (api_version 13): the other party is on another server -- his server (an https domain); a QR-code add also carries his person id
      server: str(200, { pattern: /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/ }),
      person: str(40, { pattern: PERSON }),
      // A line about the purpose (protocol-people 8.4)
      note: str(200, { plainText: true }),
      // The sender's own name and small avatar (JPEG ≤ 8 KB), shown only to the recipient of the request (CC-400)
      card_name: str(20, { plainText: true }),
      card_avatar_b64: str(10_924, { pattern: BASE64 }),
    },
  },
  'GET /v1/contacts/requests': {},
  'POST /v1/contacts/requests/:id/accept': { params: P_CONTACT_REQ },
  'POST /v1/contacts/requests/:id/decline': { params: P_CONTACT_REQ },
  'GET /v1/contacts': {},
  'PATCH /v1/contacts/:account_id': { params: P_ACCOUNT, body: { notify: req(9), by_owner: { type: 'boolean' } } },
  'DELETE /v1/contacts/:account_id': { params: P_ACCOUNT },
  'GET /v1/contacts/code': {},
  'POST /v1/contacts/code/rotate': {},
  'GET /v1/blocks': {},
  'POST /v1/blocks': { body: { account_id: req(40, { pattern: hexId('a') }) } },
  'DELETE /v1/blocks/:account_id': { params: P_ACCOUNT },
  // Report: five reasons (checked in the route), note is a sentence the reporter wrote, attach_messages are the lines he ticked to attach
  'POST /v1/reports': {
    body: {
      target_account: req(40, { pattern: hexId('a') }),
      reason: req(16),
      note: str(500, { plainText: true }),
      context: REPORT_CONTEXT,
      attach_messages: { type: 'array', max: 20, item: REPORT_MESSAGE },
    },
  },
  // Keys (architecture 4.2 to 4.4)
  'PUT /v1/people/account-key': { body: { account_sign_pub: req(44, { pattern: KEY32 }) } },
  // Without email_code: send a verification code to the account email; with it: start the reset
  'POST /v1/people/account-key/reset': { body: { email_code: str(6, { pattern: /^\d{6}$/ }) } },
  // Device signature, or a one-time token in the email (token, can cancel without signing in)
  'POST /v1/people/account-key/reset/cancel': { body: { token: str(64, { pattern: BASE64URL }) } },
  'POST /v1/people/account-key/reset/finish': {},
  'PUT /v1/people/keys': {
    body: {
      box_pub: req(44, { pattern: KEY32 }),
      sign_pub: req(44, { pattern: KEY32 }),
      caps: CAPS,
      app_version: req(32, { pattern: /^\d{1,4}\.\d{1,4}\.\d{1,4}$/ }),
    },
  },
  // The whole signed device list (protocol-people 3.1): signature, version and each device are checked in the route
  'PUT /v1/people/device-list': {
    body: {
      type: req(11),
      schema: { type: 'integer', required: true, min: 1, max: 1 },
      account_id: req(40, { pattern: hexId('a') }),
      person_id: str(40, { pattern: PERSON }),
      version: { type: 'integer', required: true, min: 1, max: 2_000_000_000 },
      issued_at: req(30, { pattern: ISO_TIME }),
      account_sign_pub: req(44, { pattern: KEY32 }),
      devices: { type: 'array', required: true, max: 20, item: LIST_DEVICE },
      sig: req(88, { pattern: SIG64 }),
    },
  },
  // Unified ID (api_version 11): record is submitted only the first time; home is carried every time
  'PUT /v1/people/identity': { body: { record: IDENTITY_RECORD, records: { type: 'array', max: 100, item: { type: 'object' } }, home: HOME_RECORD } },
  // Moving (unified ID block 4): hand over contacts and blocks; tell the old server that this one has moved away
  'POST /v1/people/move/contacts': { body: { items: { type: 'array', required: true, max: 500, item: { type: 'object' } } } },
  'POST /v1/people/move/away': { body: { home: HOME_RECORD } },
  'GET /v1/people/identity': {},
  // Unified ID block 4: later come key rotation and storing recovery codes (the format and signature of each are verified in the route)
  'POST /v1/people/identity/append': { body: { records: { type: 'array', required: true, max: 4, item: { type: 'object' } } } },
  'GET /v1/people/ids': {},
  'GET /v1/people/device-list/:account_id': { params: P_ACCOUNT },
  // Person-to-person mailbox (S2, protocol-people 8.1, 8.2): copies are keyed by device id, each base64 envelope ≤ 77 KiB;
  // the values and pairing of kind and push_class, the list version and whether each envelope is right are checked in the route (people/mailbox.ts)
  'POST /v1/people/send': {
    body: {
      to_account: req(40, { pattern: hexId('a') }),
      msg_id: req(26, { pattern: MSG_ID }),
      kind: req(7),
      device_list_version: { type: 'integer', required: true, min: 0, max: 2_000_000_000 },
      copies: { type: 'map', required: true, max: 20, key: ANY_DEVICE, value: { type: 'string', max: 78_848, pattern: BASE64 } },
      self_copies: { type: 'map', max: 19, key: ANY_DEVICE, value: { type: 'string', max: 78_848, pattern: BASE64 } },
      blob_ids: { type: 'array', max: 10, item: { type: 'string', max: 26, pattern: hexId('b') } },
      push_class: req(15),
      ask_ref: str(32, { pattern: ASK_REF }),
    },
  },
  'GET /v1/people/inbox': { query: { after: str(16, { pattern: SEQ }), limit: str(3, { pattern: /^\d{1,3}$/ }) } },
  // Notification extension: accepts only the dedicated token (X-Notify-Token), not device signatures
  'GET /v1/people/inbox/item': { query: { seq: req(16, { pattern: SEQ }) } },
  'POST /v1/people/inbox/ack': {
    body: { upto_seq: { type: 'integer', required: true, min: 0, max: Number.MAX_SAFE_INTEGER } },
  },
  'POST /v1/people/retract': { body: { to_account: req(40, { pattern: hexId('a') }), msg_id: req(26, { pattern: MSG_ID }) } },
  'POST /v1/people/notify-token': {},
  // Which computer a task belongs to (architecture-people 4.6): reason is only sent or received (checked in the route)
  'POST /v1/people/claims': {
    body: { ask_ref: req(32, { pattern: ASK_REF }), reason: req(8), for_device: str(40, { pattern: hexId('d') }) },
  },
  'GET /v1/people/claims/:ask_ref': { params: { ask_ref: { pattern: ASK_REF, status: 404 } } },
  'POST /v1/people/claims/transfer': {
    body: { ask_ref: req(32, { pattern: ASK_REF }), to_device: req(40, { pattern: hexId('d') }) },
  },
  // hold_push: the person is at the computer, do not push to the phone yet (an old computer that does not send it = false). push-seen: which item this account's device has seen (mailbox id; peer = count only the conversation with this person)
  'POST /v1/people/presence': { body: { hold_push: { type: 'boolean' } } },
  'POST /v1/people/push-seen': {
    body: {
      upto_seq: { type: 'integer', required: true, min: 0, max: Number.MAX_SAFE_INTEGER },
      peer: str(40, { pattern: hexId('a') }),
    },
  },
  // Short ID (api_version 12, architecture-identity sections 4 and 5). name accepts anything (up to 64 characters); whether it can be used is decided by clone/names.ts
  // name is required, checked in the route (the field tests send only the one query parameter under test)
  'GET /v1/ids/check': { query: { name: str(64), words: str(120) } },
  'POST /v1/ids/ticket': {},
  'POST /v1/ids/email/start': { body: { email: req(254) } },
  'POST /v1/ids/email/verify': { body: { challenge_id: req(40, { pattern: hexId('idt') }), code: req(6, { pattern: /^\d{6}$/ }) } },
  'POST /v1/ids/claim': {
    body: {
      ticket: req(43, { pattern: BASE64URL }),
      name: req(64),
      // The phone check result (ids/phone.ts): which items must be carried depends on platform
      phone: {
        type: 'object',
        fields: {
          platform: req(7, { pattern: /^(ios|android|test)$/ }),
          key_id: str(64, { pattern: BASE64 }),
          attestation: str(16_384, { pattern: BASE64 }),
          device_token: str(8192, { pattern: BASE64 }),
          integrity_token: str(16_384, { pattern: /^[A-Za-z0-9._-]+$/ }),
          phone: str(64, { pattern: /^[a-z0-9-]{1,64}$/ }),
        },
      },
      // Only for a person on another server: the identity record, the server he is on, and this claim signed with the account key (signature and format verified in the route)
      identity: { type: 'array', max: 100, item: { type: 'object' } },
      home: { ...HOME_RECORD, required: false },
      sig: str(88, { pattern: SIG64 }),
    },
  },
  'POST /v1/ids/rename': { body: { name: req(64) } },
  'GET /v1/ids/me': {},
  'PUT /v1/ids/settings': { body: { add_by_id: { type: 'boolean' }, card_public: { type: 'boolean' } } },
  'GET /v1/ids/person/:person_id': { params: { person_id: { pattern: PERSON, status: 404 } } },
  // Unified ID block 4: for someone who claimed a short ID and whose person has moved to another server, the registry follows (identity record and home signature verified in the route)
  'POST /v1/ids/home': { body: { identity: { type: 'object', required: true } } },
  // All devices lost and the original server gone: get it back from the registry with the email used to claim the ID (ids/recover.ts)
  'POST /v1/ids/recover/start': { body: { name: req(64), email: req(254) } },
  'POST /v1/ids/recover/verify': { body: { challenge_id: req(40, { pattern: hexId('idr') }), code: req(6, { pattern: /^\d{6}$/ }) } },
  'GET /v1/ids/recover': {},
  'POST /v1/ids/recover/finish': { body: { home: HOME_RECORD } },
  'POST /v1/ids/recover/cancel': { body: { token: str(64, { pattern: BASE64URL }) } },
  // His own device says "I'm still here": the list and signature are verified in the route
  'POST /v1/ids/recover/object': {
    body: {
      person_id: req(40, { pattern: PERSON }),
      at: req(30, { pattern: ISO_TIME }),
      list: { type: 'object', required: true },
      device_sign_pub: req(44, { pattern: KEY32 }),
      sig: req(88, { pattern: SIG64 }),
    },
  },
  // Between servers (unified ID block 3, peer/routes.ts): the details of the fields are verified in the route (signature, identity record, list)
  'GET /.well-known/couchship': {},
  'POST /v1/peer/requests': {
    body: {
      kind: req(8, { pattern: /^(request|accept|remove|moved|still)$/ }),
      from: { type: 'object', required: true },
      to_person: req(40, { pattern: PERSON }),
      via: str(12, { pattern: /^(public_name|code)$/ }),
      code: str(22, { pattern: CONTACT_CODE }),
      note: str(200, { plainText: true }),
      card: { type: 'object' },
    },
  },
  'GET /v1/peer/blobs/:blob/:index/:person': { params: { ...P_BLOB_PART, person: { pattern: PERSON, status: 404 } } },
  'GET /v1/peer/profile/:person/:for': { params: { person: { pattern: PERSON, status: 404 }, for: { pattern: PERSON, status: 404 } } },
  'POST /v1/peer/deliver': {
    body: {
      from: { type: 'object', required: true },
      items: { type: 'array', required: true, max: 100, item: { type: 'object' } },
    },
  },
  'GET /v1/ids/:name': { params: { name: { pattern: /^[A-Za-z0-9._-]{1,64}$/, status: 404 } } },
  // Public name, the clone's settings on the server (S6a). name accepts anything (up to 64 characters); whether it can be used is decided by clone/names.ts
  'GET /v1/clone/address/check': { query: { name: req(64) } },
  'POST /v1/clone/address': { body: { name: req(64) } },
  'GET /v1/clone/settings': {},
  'PUT /v1/clone/settings': {
    body: {
      online: { type: 'boolean' },
      approval_required: { type: 'boolean' },
      // null = no limit
      visitor_daily_limit: LIMIT(1_000_000),
      total_daily_limit: LIMIT(1_000_000),
      build_per_visitor: LIMIT(1000),
      build_daily_limit: LIMIT(1000),
      builds_enabled_kinds: { type: 'string', max: 200, pattern: /^([a-z_]{1,20}(,[a-z_]{1,20}){0,9})?$/ },
      accept_files: { type: 'boolean' },
      card_one_liner: str(60),
      // C5a addition: carried the one time after waking up, from then on the clone lives on this machine; the "what I can help with" lines of the web opening; the clone's name (empty string = not set)
      become_home: { type: 'boolean' },
      can_help: CAN_HELP,
      // G2 addition: the same lines in six languages, the web picks by the visitor's language
      can_help_by_lang: {
        type: 'object',
        fields: { 'zh-CN': CAN_HELP, en: CAN_HELP, ja: CAN_HELP, ko: CAN_HELP, fr: CAN_HELP, es: CAN_HELP },
      },
      clone_name: str(20),
    },
  },
  'PUT /v1/clone/online': { body: { online: { type: 'boolean', required: true } } },
  // Pages made by the clone (S6b). html is relaxed to 1.5 million characters: above 512 KB returns 422 too_big, so the computer knows to write something shorter
  'POST /v1/clone/pages': {
    body: {
      visitor_account: req(40, { pattern: hexId('a') }),
      kind: req(8),
      title: req(60, { plainText: true }),
      html: { type: 'string', required: true, max: 1_500_000, display: true },
      revises: str(40, { pattern: hexId('pg'), nullable: true }),
      failed_attempts: { type: 'integer', required: true, min: 0, max: 100 },
      shot_jpeg_b64: str(546_136, { pattern: BASE64 }),
      client_id: CLIENT_ID,
      visitor_name: str(40, { plainText: true }),
    },
  },
  'POST /v1/clone/builds/allow': {
    body: { visitor_account: req(40, { pattern: hexId('a') }), client_id: { ...CLIENT_ID, required: true } },
  },
  'GET /v1/clone/pages': {},
  'DELETE /v1/clone/pages/:id': { params: P_PAGE },
  // Pages on that separate domain (when self-deployed and kept in a local directory, served by the account service). A bad format also returns the "closed" page and is not blocked here
  'GET /p/:slug': { params: { slug: { pattern: /^[\s\S]{1,300}$/, status: 404 } } },
  // Web conversation, the owner's side (S6a)
  'GET /v1/web/threads': {},
  'POST /v1/web/threads/:id/replies': {
    params: P_THREAD,
    body: {
      text: SAID(8000),
      by: req(5),
      actions: WEB_ACTIONS,
      files: { type: 'array', max: 10, item: str(40, { pattern: hexId('vf') }) },
      // C5a addition: which materials the clone answered from, file names only
      sources: { type: 'array', max: 10, item: str(200, { plainText: true }) },
      broadcast: { type: 'boolean' },
      client_id: CLIENT_ID,
    },
  },
  // text: the words after the owner "edits"; DELETE: not sent
  'POST /v1/web/replies/:id/approve': { params: P_REPLY, body: { text: SAID(8000) } },
  'DELETE /v1/web/replies/:id': { params: P_REPLY },
  'POST /v1/web/threads/:id/files': {
    params: P_THREAD,
    raw: true, // same as the visitor file upload below
  },
  'GET /v1/web/files/:id': { params: P_VFILE },
  'POST /v1/web/threads/:id/cards/:card_id/status': { params: P_THREAD_CARD, body: { status: req(8), note: SAID(500) } },
  'POST /v1/web/threads/:id/forgotten': { params: P_THREAD },
  'DELETE /v1/web/threads/:id': { params: P_THREAD },
  // Web visitors (S6a)
  // The web pages themselves (W6, web/pages/routes.ts). Chat page links get forwarded everywhere, and WeChat, Facebook and others append tracking parameters on their own: drop them without looking, so nobody opens an error page
  'GET /u/:name': { params: P_NAME, query: { lang: str(8) }, dropUnknownQuery: true },
  'GET /u/report': { query: { page: str(40, { pattern: /^[A-Za-z0-9_-]+$/ }), u: str(30, { pattern: PUBLIC_NAME }), lang: str(8) } },
  'GET /u/assets/:file': { params: { file: { pattern: /^[a-z0-9-]{1,40}\.(js|css|json)$/, status: 404 } } },
  // After Apple or Google sign-in redirects back: Google uses GET (the result is after the #), Apple uses a form POST
  'GET /u/login': { query: { lang: str(8) } },
  'POST /u/login': {
    body: { state: str(64), code: str(1024), id_token: str(8192), user: str(1000), error: str(80) },
  },
  'GET /w/key-reset-cancel': { query: { lang: str(8) } },
  // Someone without the App scanned an in-person code with the camera (unified ID, forwarded from the website /add)
  'GET /w/add': { query: { lang: str(8) }, dropUnknownQuery: true },
  'GET /u/:name/avatar': { params: P_NAME },
  'GET /w/api/avatar/:token': { params: P_AVATAR },
  'GET /w/api/card/:name': { params: P_NAME },
  // Sign-in: the same handler as /v1/auth/* (auth/routes.ts)
  'POST /w/api/auth/password/check': { body: { password: req(1024), ...CLIENT_WEB } },
  'POST /w/api/auth/email/start': { body: { email: req(254), ...CLIENT_WEB } },
  'POST /w/api/auth/email/verify': {
    body: {
      challenge_id: req(80, { pattern: hexId('c') }),
      code: req(6),
      password: req(1024),
      terms_version: TERMS,
      ...CLIENT_WEB,
    },
  },
  'POST /w/api/auth/email/login': { body: { email: req(254), password: req(1024), ...CLIENT_WEB } },
  'POST /w/api/auth/nonce': { body: { ...CLIENT_WEB } },
  'POST /w/api/auth/apple': {
    body: {
      id_token: req(8192),
      nonce: req(43, { pattern: BASE64URL }),
      authorization_code: str(1024),
      terms_version: TERMS,
      ...CLIENT_WEB,
    },
  },
  'POST /w/api/auth/google': {
    body: {
      id_token: req(8192),
      nonce: req(43, { pattern: BASE64URL }),
      server_auth_code: str(1024),
      terms_version: TERMS,
      ...CLIENT_WEB,
    },
  },
  'POST /w/api/session/refresh': {},
  'POST /w/api/session/logout': {},
  'GET /w/api/me': {},
  'POST /w/api/account/delete': { body: { confirm: req(6) } },
  'PUT /w/api/me/profile': {
    body: {
      display_name: req(20, { plainText: true }),
      one_liner: str(60),
      avatar_jpeg_b64: str(87_384, { pattern: BASE64 }),
    },
  },
  'POST /w/api/terms/accept': { body: { terms_version: { ...TERMS, required: true } } },
  'POST /w/api/threads/:owner/request': { params: P_OWNER, body: { note: SAID(500, true), client_id: CLIENT_ID } },
  'GET /w/api/threads/:owner/messages': { params: P_OWNER, query: { after: str(16, { pattern: SEQ }), wait: WAIT } },
  'POST /w/api/threads/:owner/messages': { params: P_OWNER, body: { text: SAID(4000, true), client_id: CLIENT_ID } },
  'DELETE /w/api/threads/:owner': { params: P_OWNER },
  'DELETE /w/api/threads/:owner/memory': { params: P_OWNER },
  // "Stop receiving": from now on the owner's broadcasts are not sent to me (S6b)
  'POST /w/api/threads/:owner/no-broadcast': { params: P_OWNER },
  'POST /w/api/threads/:owner/cards/:card_id/hand-over': { params: P_OWNER_CARD, body: { client_id: CLIENT_ID } },
  // Submit a file: the body is the file itself, the file name is in X-File-Name
  'POST /w/api/threads/:owner/files': { params: P_OWNER, raw: true },
  'GET /w/api/files/:id': { params: P_VFILE },
  // Pages made by the clone: what the report page needs, the owner deletes the intro page, report (a page can be reported without signing in; what the clone says in chat needs sign-in, and attach_seqs are the ids of the lines he ticked to attach)
  'GET /w/api/pages/:id': { params: P_PAGE },
  'DELETE /w/api/pages/:id': { params: P_PAGE },
  'POST /w/api/reports': {
    body: {
      reason: req(16),
      context: {
        type: 'object',
        required: true,
        fields: {
          page_id: str(40, { pattern: hexId('pg') }),
          owner: str(30, { pattern: PUBLIC_NAME }),
          seq: { type: 'integer', min: 1, max: Number.MAX_SAFE_INTEGER },
        },
      },
      note: str(500, { plainText: true }),
      email: str(254, { nullable: true }),
      attach_seqs: { type: 'array', max: 20, item: { type: 'integer', min: 1, max: Number.MAX_SAFE_INTEGER } },
    },
  },
  // Unsubscribe: the credential is t in the link
  'GET /w/api/mail/unsubscribe': { query: { t: req(1024, { pattern: BASE64URL }) } },
  'POST /w/api/mail/unsubscribe': { query: { t: req(1024, { pattern: BASE64URL }) } },
  // Voice input: the limit of audio follows VOICE_AUDIO_B64_MAX in voice/routes.ts, duration 1000 to 120500 milliseconds
  'POST /v1/voice/transcribe': {
    body: {
      audio: req(1_000_000, { pattern: BASE64 }),
      // format is only m4a; the shape of lang is checked in the route (voice/routes.ts)
      format: req(8),
      duration_ms: { type: 'integer', required: true, min: 1000, max: 120_500 },
      lang: str(16),
    },
  },
}

// HEAD comes automatically with GET and follows GET
function specOf(method: string, url: string): InputSpec | undefined {
  return INPUT[`${method} ${url}`] ?? (method === 'HEAD' ? INPUT[`GET ${url}`] : undefined)
}

/** Called when a route is registered: if it is not in the list, fail (the service cannot start), as a reminder to add the fields to the list and the API doc. */
export function assertListed(method: string, url: string): void {
  const spec = specOf(method, url)
  if (!spec) throw new Error(`Route ${method} ${url} is not in the field list (src/http-input.ts, docs/api-account.md section 2.3)`)
  for (const m of url.matchAll(/:(\w+)/g))
    if (!spec.params || !Object.hasOwn(spec.params, m[1]))
      throw new Error(
        `Path parameter ${m[1]} of route ${method} ${url} is not in the field list (src/http-input.ts, docs/api-account.md section 2.3)`,
      )
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// An unknown key name comes from the other side and has no length limit: the error message carries only the first 64 characters, with an ellipsis added if longer
const KEY_SHOWN = 64
const shownKey = (k: string) => (k.length > KEY_SHOWN ? `${k.slice(0, KEY_SHOWN)}…` : k)

function checkField(where: string, name: string, f: Field, v: unknown): void {
  if (v === undefined) {
    if (f.required) throw bad(`Missing ${where} ${name}`)
    return
  }
  if (v === null && f.nullable && !f.required) return
  const typeOk =
    f.type === 'string'
      ? typeof v === 'string'
      : f.type === 'boolean'
        ? typeof v === 'boolean'
        : f.type === 'object' || f.type === 'map'
          ? isObject(v)
          : f.type === 'array'
            ? Array.isArray(v)
            : Number.isInteger(v)
  if (!typeOk) throw bad(`${name} has the wrong type`)
  if (f.type === 'object' && f.fields) checkObject(name, f.fields, v)
  if (f.type === 'array') {
    const a = v as unknown[]
    if (f.max !== undefined && a.length > f.max) throw bad(`${name} has too many items`)
    if (f.item) a.forEach((x, i) => checkField(where, `${name}[${i}]`, { ...f.item!, required: true }, x))
  }
  if (f.type === 'map') {
    const keys = Object.keys(v as object)
    if (f.max !== undefined && keys.length > f.max) throw bad(`${name} has too many keys`)
    for (const k of keys) {
      if (f.key && !f.key.test(k)) throw bad(`Key ${shownKey(k)} in ${name} has a bad format`)
      if (f.value) checkField(where, `${name}.${shownKey(k)}`, { ...f.value, required: true }, (v as Record<string, unknown>)[k])
    }
  }
  if (f.type === 'string') {
    const s = v as string
    if (f.max !== undefined && s.length > f.max) throw bad(`${name} is too long`)
    if (!f.display && hasControl(s)) throw bad(`${name} contains control characters`)
    if (f.plainText && INVISIBLE.test(s)) throw bad(`${name} contains invisible control characters`)
    if (f.plainText && onlyBlank(s)) throw bad(`${name} cannot be only whitespace`)
    if (f.pattern && !f.pattern.test(s)) throw bad(`${name} has a bad format`)
  }
  if (f.type === 'integer') {
    const n = v as number
    if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) throw bad(`${name} is out of range`)
  }
}

/**
 * Nested objects in the request body (top in BE-68, each item in opts): checked by the same rules as the body -- not an object, unknown field,
 * wrong type, missing required field, too long, control characters all give 400. name goes into the error message (such as top.task).
 * Exception: top.task, top.t, top.cmd, top.opts[].label are display text; push/live-activity.ts
 * strips control characters before calling this, so what is seen here already has none; task, t, cmd have no character limit (they are only truncated).
 */
export function checkObject(name: string, fields: Record<string, Field>, v: unknown): Record<string, unknown> {
  if (!isObject(v)) throw bad(`${name} must be a JSON object`)
  for (const k of Object.keys(v)) if (!Object.hasOwn(fields, k)) throw bad(`Unknown field ${shownKey(k)} in ${name}`)
  for (const [k, f] of Object.entries(fields)) checkField('field', `${name}.${k}`, f, v[k])
  return v
}

/** Check the request body and query parameters by this route's list. A route handler calls it after authentication. */
export function checkInput(req: FastifyRequest): void {
  const spec = specOf(req.routeOptions.method as string, req.routeOptions.url ?? '')
  if (!spec) throw new Error(`Route ${req.routeOptions.method} ${req.routeOptions.url} is not in the field list`)

  // Path parameters: an id with a bad format never reaches the database (things like %00 cannot be stored by PostgreSQL and would become a 500)
  const params = (req.params ?? {}) as Record<string, unknown>
  for (const [k, p] of Object.entries(spec.params ?? {})) {
    const v = params[k]
    if (typeof v === 'string' && p.pattern.test(v)) continue
    throw p.status === 404 ? notFound() : bad(`Path parameter ${k} has a bad format`)
  }

  const query = (req.query ?? {}) as Record<string, unknown>
  const queryFields = spec.query ?? {}
  for (const k of Object.keys(query)) {
    if (Object.hasOwn(queryFields, k)) continue
    if (!spec.dropUnknownQuery) throw bad(`Unknown query parameter ${shownKey(k)}`)
    delete query[k]
  }
  for (const [k, f] of Object.entries(queryFields)) checkField('query parameter', k, f, query[k])

  const body = req.body
  if (spec.raw && body instanceof Readable) return
  if (body === undefined) {
    for (const [k, f] of Object.entries(spec.body ?? {})) checkField('field', k, f, undefined)
    return
  }
  if (!isObject(body)) throw bad('Request body must be a JSON object')
  const bodyFields = spec.body ?? {}
  for (const k of Object.keys(body)) if (!Object.hasOwn(bodyFields, k)) throw bad(`Unknown field ${shownKey(k)}`)
  for (const [k, f] of Object.entries(bodyFields)) checkField('field', k, f, body[k])
}
