// Operating config for clone and contacts (environment variables are read in configFromEnv in config.ts, so the BE-48 overview table can check them).
// A separate file that does not import route code: importing it from config.ts creates no circular import.
import type { Ctx } from '../context.ts'
import { parseVersion } from '../server-config/min-version.ts'

/**
 * Limits and settings the operator can change (environment variables: see peopleConfigFromEnv in configFromEnv; defaults apply if unset).
 * Numbers follow architecture 14.3 and 2.2.
 */
export interface PeopleConfig {
  /** Version number of the current terms of use (TERMS_CURRENT_VERSION, default TERMS_CURRENT_DEFAULT). Accounts below it get 428 terms_required from the contacts API */
  termsCurrentVersion?: number
  /**
   * Where report mail goes (REPORT_MAIL_TO). If unset: our own server sends to hello@openpeas.com;
   * self-hosted servers get null and send nothing (the mail quotes the reported content verbatim and must not be mailed to us); a warning is shown at startup, reports stay in the database and are sent once configured
   */
  reportMailTo?: string | null
  /** Max add-person requests per account per day (PEOPLE_LIMIT_REQUESTS_DAY, default 50) */
  requestsPerDay?: number
  /** Max add-person requests per account per hour (PEOPLE_LIMIT_REQUESTS_HOUR, default 20) */
  requestsPerHour?: number
  /** Max reports per account per day (PEOPLE_LIMIT_REPORTS_DAY, default 20) */
  reportsPerDay?: number
  /** Minimum time before an add-person request replies (milliseconds; waits this long whether or not the person exists, so timing cannot reveal who registered; default 300, shortened in tests) */
  requestMinMs?: number
  /** Person-to-person mailbox (S2, architecture 3.8): max chat + ask messages per pair of people per day (PEOPLE_LIMIT_MSG_PEER_DAY, default 1000) */
  msgPeerPerDay?: number
  /** Max contact messages per pair of people per day (PEOPLE_LIMIT_MSG_CONTACT_DAY, default 20) */
  msgContactPerDay?: number
  /** Max messages sent per account per day (excluding self; PEOPLE_LIMIT_MSG_TOTAL_DAY, default 5000) */
  msgTotalPerDay?: number
  /** Max messages per device per minute (including self; PEOPLE_LIMIT_MSG_DEVICE_MINUTE, default 60) */
  msgDevicePerMinute?: number
  /** Max MB stored into mailboxes per account per day (including self messages to its own devices; PEOPLE_LIMIT_MSG_MB_DAY, default 300) */
  msgMbPerDay?: number
  /** The four contact push kinds: max per recipient account per day (PEOPLE_PUSH_ACCOUNT_DAY, default 500; counted separately from the login-alert push) */
  pushPerAccountDay?: number
  /** The four contact push kinds: max times the same sender may make one recipient account ring per day (PEOPLE_PUSH_SENDER_DAY, default 100) */
  pushPerSenderDay?: number
  /** Minimum client versions required by the contacts feature (PEOPLE_MIN_APP_VERSION_IOS, _ANDROID, _MAC), passed through unchanged by server-config */
  minAppVersion?: { ios: string | null; android: string | null; mac: string | null }
}

/** Terms of use version after the "zero tolerance" clause was added (previously 1; the TERMS_VERSION = 1 that the app sent at sign-up). */
export const TERMS_CURRENT_DEFAULT = 2
export const REPORT_MAIL_TO_DEFAULT = 'hello@openpeas.com'
export const REQUESTS_PER_DAY_DEFAULT = 50
export const REQUESTS_PER_HOUR_DEFAULT = 20
export const REPORTS_PER_DAY_DEFAULT = 20
export const REQUEST_MIN_MS_DEFAULT = 300

export const peopleOf = (ctx: Ctx): PeopleConfig => ctx.config.people ?? {}
export const termsCurrent = (ctx: Ctx): number => peopleOf(ctx).termsCurrentVersion ?? TERMS_CURRENT_DEFAULT

const UINT = /^\d{1,6}$/
const intEnv = (name: string, v: string | undefined, min: number, max: number): number | undefined => {
  if (v === undefined || v === '') return undefined
  if (!UINT.test(v) || Number(v) < min || Number(v) > max) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return Number(v)
}
const versionEnv = (name: string, v: string | undefined): string | null => {
  const raw = (v ?? '').trim()
  if (raw === '') return null
  if (!parseVersion(raw)) throw new Error(`${name} must be a three-part version number (e.g. 1.1.0)`)
  return raw
}
/** Our own domains: couchship.com, and openpeas.com, which hosts the clone web pages from 2026-12-15 (product renamed OpenPeas) */
const OUR_DOMAINS = ['couchship.com', 'openpeas.com']
/** Whether this is our own server: the address used by web or phone is under couchship.com or openpeas.com */
const ours = (url: string | undefined): boolean => {
  try {
    const h = new URL(url ?? '').hostname
    return OUR_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`))
  } catch {
    return false
  }
}
/** Recipient of report mail; null = none, nothing is sent */
export const reportMailTo = (ctx: Ctx): string | null => {
  const to = peopleOf(ctx).reportMailTo
  return to === undefined ? REPORT_MAIL_TO_DEFAULT : to
}
const MAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/

/** Read from environment variables (called by configFromEnv in config.ts). A malformed value fails startup. */
export function peopleConfigFromEnv(env: NodeJS.ProcessEnv): PeopleConfig {
  const to = env.REPORT_MAIL_TO?.trim()
  if (to && !MAIL.test(to)) throw new Error('REPORT_MAIL_TO must be an email address')
  return {
    termsCurrentVersion: intEnv('TERMS_CURRENT_VERSION', env.TERMS_CURRENT_VERSION, 1, 10000),
    reportMailTo: to || (ours(env.ACCOUNT_PUBLIC_URL) || ours(env.WEB_ORIGIN) ? REPORT_MAIL_TO_DEFAULT : null),
    requestsPerDay: intEnv('PEOPLE_LIMIT_REQUESTS_DAY', env.PEOPLE_LIMIT_REQUESTS_DAY, 1, 100000),
    requestsPerHour: intEnv('PEOPLE_LIMIT_REQUESTS_HOUR', env.PEOPLE_LIMIT_REQUESTS_HOUR, 1, 100000),
    reportsPerDay: intEnv('PEOPLE_LIMIT_REPORTS_DAY', env.PEOPLE_LIMIT_REPORTS_DAY, 1, 100000),
    msgPeerPerDay: intEnv('PEOPLE_LIMIT_MSG_PEER_DAY', env.PEOPLE_LIMIT_MSG_PEER_DAY, 1, 1000000),
    msgContactPerDay: intEnv('PEOPLE_LIMIT_MSG_CONTACT_DAY', env.PEOPLE_LIMIT_MSG_CONTACT_DAY, 1, 1000000),
    msgTotalPerDay: intEnv('PEOPLE_LIMIT_MSG_TOTAL_DAY', env.PEOPLE_LIMIT_MSG_TOTAL_DAY, 1, 1000000),
    msgDevicePerMinute: intEnv('PEOPLE_LIMIT_MSG_DEVICE_MINUTE', env.PEOPLE_LIMIT_MSG_DEVICE_MINUTE, 1, 100000),
    msgMbPerDay: intEnv('PEOPLE_LIMIT_MSG_MB_DAY', env.PEOPLE_LIMIT_MSG_MB_DAY, 1, 2000),
    pushPerAccountDay: intEnv('PEOPLE_PUSH_ACCOUNT_DAY', env.PEOPLE_PUSH_ACCOUNT_DAY, 1, 1000000),
    pushPerSenderDay: intEnv('PEOPLE_PUSH_SENDER_DAY', env.PEOPLE_PUSH_SENDER_DAY, 1, 1000000),
    minAppVersion: {
      ios: versionEnv('PEOPLE_MIN_APP_VERSION_IOS', env.PEOPLE_MIN_APP_VERSION_IOS),
      android: versionEnv('PEOPLE_MIN_APP_VERSION_ANDROID', env.PEOPLE_MIN_APP_VERSION_ANDROID),
      mac: versionEnv('PEOPLE_MIN_APP_VERSION_MAC', env.PEOPLE_MIN_APP_VERSION_MAC),
    },
  }
}

