// Field lists of the admin endpoints (the BE-45 mechanism, src/http-input.ts). Admin routes are not written into http-input.ts (that file belongs to the user endpoints);
// they are defined here and merged into the same table when the admin routes are mounted: registration still passes assertListed and handling still uses checkInput.
import { type Field, INPUT, type InputSpec, PUBLIC_NAME } from '../http-input.ts'

const s = (max: number, more: Omit<Field, 'type' | 'max'> = {}): Field => ({ type: 'string', max, ...more })
const r = (max: number, more: Omit<Field, 'type' | 'max' | 'required'> = {}): Field =>
  s(max, { required: true, ...more })

const hexId = (prefix: string) => new RegExp(`^${prefix}_[a-f0-9]{24}$`)
// Account id in a path: a bad format returns 404 (it does not say whether the format or the existence is wrong)
const P_ACCOUNT = { id: { pattern: hexId('a'), status: 404 } } as const
// Page made by the clone: a pg_ id, or the string from the URL (both are accepted when looking)
const PAGE_ID = hexId('pg')
const P_PUBLIC_NAME = { name: { pattern: PUBLIC_NAME, status: 404 } } as const
// Why it is being touched: choose only, no free text (admin/clone.ts explains why at the top)
const WHY_STOP: Field = r(16, { pattern: /^(inappropriate|impersonation|scam|harassment|other)$/ })
const WHY_BACK: Field = r(16, { pattern: /^(fine|mistake|other)$/ })
// Device limit: 1 to 50, null = back to the default (required, checked in the route)
const LIMIT: Field = { type: 'integer', nullable: true, min: 1, max: 50 }
// Paging: id of the last item on the previous page (decimal)
const CURSOR: Field = s(18, { pattern: /^[1-9]\d{0,17}$/ })

export const ADMIN_INPUT: Record<string, InputSpec> = {
  'GET /admin/api/setup': {},
  'POST /admin/api/login': { body: { username: r(64), password: r(1024) } },
  'POST /admin/api/logout': {},
  // Two-step verification
  'POST /admin/api/2fa/setup': {},
  'POST /admin/api/2fa/enable': { body: { code: r(6, { pattern: /^\d{6}$/ }) } },
  'POST /admin/api/2fa/verify': {
    body: { code: s(6, { pattern: /^\d{6}$/ }), recovery_code: s(9, { pattern: /^[a-z0-9]{4}-[a-z0-9]{4}$/ }) },
  },
  // Invite members (5.7), verify owner and export (5.8)
  'GET /admin/api/invite': {},
  'POST /admin/api/accounts/:id/verify/send': {
    params: P_ACCOUNT,
    body: { lang: r(5, { pattern: /^(zh-CN|en|ja|ko|fr|es)$/ }) },
  },
  'POST /admin/api/accounts/:id/verify': { params: P_ACCOUNT, body: { code: r(6, { pattern: /^\d{6}$/ }) } },
  'GET /admin/api/accounts/:id/export': { params: P_ACCOUNT },
  'GET /admin/api/me': {},
  'POST /admin/api/password': { body: { old_password: r(1024), new_password: r(1024) } },
  'GET /admin/api/audit': {
    query: {
      admin: s(64, { pattern: /^[a-z0-9._-]{1,64}$/ }),
      action: s(400, { pattern: /^[a-z0-9_.]+(,[a-z0-9_.]+)*$/ }),
      cursor: CURSOR,
    },
  },
  'GET /admin/api/audit/admins': {},
  // Admin web pages (apps/admin/public), no session needed
  'GET /admin': {},
  'GET /admin/': {},
  'GET /admin/assets/:file': { params: { file: { pattern: /^[a-z0-9-]{1,40}\.(js|css|svg)$/, status: 404 } } },
  // Dashboard, accounts (5.2 to 5.5)
  'GET /admin/api/stats': {},
  'GET /admin/api/accounts': {
    query: {
      q: s(254),
      status: s(10, { pattern: /^(active|disabled)$/ }),
      cursor: s(60, { pattern: /^\d{1,16}\.a_[a-f0-9]{24}$/ }),
    },
  },
  'GET /admin/api/accounts/:id': { params: P_ACCOUNT },
  'GET /admin/api/accounts/:id/events': {
    params: P_ACCOUNT,
    query: { cursor: s(60, { pattern: /^\d{1,16}\.[01]\.[1-9]\d{0,17}$/ }) },
  },
  'POST /admin/api/accounts/:id/disable': {
    params: P_ACCOUNT,
    body: { note: s(200, { nullable: true, plainText: true }) },
  },
  'POST /admin/api/accounts/:id/enable': { params: P_ACCOUNT },
  'POST /admin/api/accounts/:id/sign-out': { params: P_ACCOUNT },
  'DELETE /admin/api/accounts/:id/devices/:device_id': {
    params: { ...P_ACCOUNT, device_id: { pattern: hexId('d'), status: 404 } },
  },
  'PATCH /admin/api/accounts/:id/limits': { params: P_ACCOUNT, body: { pcs: LIMIT, phones: LIMIT } },
  'POST /admin/api/accounts/:id/delete': { params: P_ACCOUNT, body: { confirm: r(40) } },
  // Handle reported clone pages and public names (5.9)
  'GET /admin/api/made-pages/:id': { params: { id: { pattern: /^(pg_[a-f0-9]{24}|[a-f0-9]{32})$/, status: 404 } } },
  'POST /admin/api/made-pages/:id/takedown': {
    params: { id: { pattern: PAGE_ID, status: 404 } },
    body: { reason: WHY_STOP },
  },
  'POST /admin/api/made-pages/:id/release': {
    params: { id: { pattern: PAGE_ID, status: 404 } },
    body: { reason: WHY_BACK },
  },
  'POST /admin/api/public-names/:name/disable': { params: P_PUBLIC_NAME, body: { reason: WHY_STOP } },
  'POST /admin/api/public-names/:name/enable': { params: P_PUBLIC_NAME, body: { reason: WHY_BACK } },
  // Bulk view, bulk disable and one-click tightening of short IDs (5.10). key is the group value: a domain, the registrable domain of a server, or a network-address hash
  'GET /admin/api/ids/stats': { query: { by: r(6, { pattern: /^(site|domain|net)$/ }), days: s(1, { pattern: /^[17]$/ }) } },
  'POST /admin/api/ids/disable': {
    body: {
      by: r(6, { pattern: /^(site|domain|net)$/ }),
      key: r(255, { pattern: /^[A-Za-z0-9._:-]+$/ }),
      days: { type: 'integer', required: true, min: 1, max: 7 },
      reason: WHY_STOP,
    },
  },
  'PUT /admin/api/ids/strict': { body: { on: { type: 'boolean', required: true } } },
  // Other servers (5.11)
  'GET /admin/api/peers': {},
  'POST /admin/api/peers/block': { body: { origin: r(200, { pattern: /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/ }), on: { type: 'boolean', required: true } } },
  'POST /admin/api/peers/listed': { body: { origin: r(200, { pattern: /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/ }), on: { type: 'boolean', required: true } } },
  'PUT /admin/api/peers/mode': { body: { mode: r(6, { pattern: /^(open|list|closed)$/ }) } },
}

/** Call before mounting the admin routes (routes.ts). When admin is off nothing is merged, so the user endpoints' list still matches one to one. */
export function installAdminInput(): void {
  for (const [k, v] of Object.entries(ADMIN_INPUT)) {
    if (Object.hasOwn(INPUT, k)) {
      if (INPUT[k] === v) continue // a second app installed in the same process
      throw new Error(`Admin route ${k} clashes with the user endpoints' field list`)
    }
    INPUT[k] = v
  }
}
