// Dynamic Island and lock screen Live Activities (iOS 17.2+), Android ongoing notification: the in-app half.
// - While the app is open: work out what to show from the local ledger (state.ts) and hand it to the native module PPLiveActivity to start, update and dismiss.
// - While the app is not open: the computer reports a summary to the account service, which merges it and pushes it to the Dynamic Island, so the two push tokens the system provides are registered with the account service here.
//   Only on iOS and only when the server api_version >= 3 (tokenPolicy.ts); the Android ongoing notification does not go through the server.
// - Tapping "Allow" or an option on the Dynamic Island: the system wakes the app in the background, the native module hands it over, and it goes the same way as answering a Pane card (sync.answer: encrypt, confirm, resend),
//   with the same result hints as Pane (answer.ts). If the app was killed by the system: native starts React Native in the background (no UI, AppDelegate.reactRootView),
//   and this waits for the ledger to restore and the relay to connect before answering (COLD_WAIT_MS); if it is still too late, native writes "not delivered to the computer, tap again".
// - Android: the ongoing notification, text composed here (view.ts) and handed to native, same rules as the Dynamic Island (section 4a).
// None of this has been tested on real devices; a token registration failure is not reported and does not affect anything else.

import AsyncStorage from '@react-native-async-storage/async-storage'
import i18n from 'i18next'
import { listenAppUrls } from '../links/appLinks.ts'
import { AppState, NativeEventEmitter, NativeModules, Platform, Settings } from 'react-native'
import { type AnswerState, reduceAnswer } from '../decisions/answer.ts'
import { langOf } from '../i18n/lang.ts'
import { deleteLiveActivityToken, isActivePhone, uploadLiveActivityToken } from '../pairing/store.ts'
import { getServerConfig } from '../services/api.ts'
import { qid } from '../sync/multi.ts'
import { onSecond, onSyncChange, sync, syncSnapshot } from '../sync/store.ts'
import { laTokenApi } from './tokenPolicy.ts'
import { BACK_URL, type LaTarget, PANE_URL, parseLaUrl, taskUrl } from './url.ts'
import { buildLaState, type LaState, type LaTop, type LaUi, sameLaState } from './state.ts'
import { androidCollapsed, laView } from './view.ts'

const Native: any = NativeModules.PPLiveActivity ?? null
const emitter = Native ? new NativeEventEmitter(Native) : null

const ENABLED_KEY = 'pp.liveActivity.enabled'
const PLAIN_KEY = 'pp.liveActivity.plain'
/** How long an answer tapped on the Dynamic Island waits at most when the app has just been woken and the ledger is not restored yet (native waits 25 seconds on a cold start) */
const COLD_WAIT_MS = 20_000
/** Answered on the computer first, or expired: the hint stays a few seconds, then is dismissed (same as the Pane gray bar) */
const LINGER_MS = 5000

export type LaSupport = { supported: boolean; systemEnabled: boolean }

let started = false
let enabled = true // The "Show on Dynamic Island and lock screen" switch in Me, on by default
let userPlain = true // The plaintext switch "Show task name and command" in Me, on by default
let serverPlain = true // Server config live_activity_plain, treated as true if absent
let serverApi: number | undefined // Server config api_version, treated as an old server if unavailable
const tokenApi = () => laTokenApi({ os: Platform.OS, apiVersion: serverApi })
let last: LaState | null = null
let lastMinute = -1
let unsub: (() => void) | null = null
// The item answered on the Dynamic Island: keep showing the hint until it is dismissed (when it was answered on the computer first or expired, it is no longer in the ledger, so the top recorded at answer time holds it up)
let pending: {
  cardQid: string
  card: string
  label: string
  msgId: string | null
  state: AnswerState
  lingerUntil?: number
  title?: string
  top?: LaTop
} | null = null
const listeners = new Set<() => void>()

export async function liveActivitySupport(): Promise<LaSupport> {
  if (!Native) return { supported: false, systemEnabled: false }
  try {
    const r = await Native.support()
    return { supported: !!r?.supported, systemEnabled: !!r?.enabled }
  } catch {
    return { supported: false, systemEnabled: false }
  }
}

export function liveActivityEnabled(): boolean {
  return enabled
}
/** An admin turned plaintext off on a self-hosted server (the plaintext switch in Me shows off and cannot be tapped) */
export function adminTurnedOffPlain(): boolean {
  return !serverPlain
}
/** The "Show task name and command" switch itself (when an admin turned it off the UI shows it off, but this keeps the user's own choice) */
export function liveActivityPlain(): boolean {
  return userPlain
}
export function onLiveActivityPrefs(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The switch in Me. Turning it off: dismiss, delete the server-side tokens, push goes on as usual. */
export async function setLiveActivityEnabled(on: boolean): Promise<void> {
  enabled = on
  await AsyncStorage.setItem(ENABLED_KEY, on ? '1' : '0').catch(() => {})
  for (const l of listeners) l()
  if (!Native) return
  await Native.setEnabled(on).catch(() => {})
  if (!on) {
    last = null
    await Native.sync(null).catch(() => {})
    if (tokenApi()) await deleteLiveActivityToken().catch(() => {})
  } else {
    void Native.refreshTokens?.().catch(() => {})
    refresh(true)
  }
}

/**
 * "Show task name and command": when off, only counts are written. While the app is not open the server pushes the content,
 * so this phone's choice must be re-registered with the token (plain; on the switch from on to off the server immediately pushes once with counts only).
 */
export async function setLiveActivityPlain(on: boolean): Promise<void> {
  userPlain = on
  await AsyncStorage.setItem(PLAIN_KEY, on ? '1' : '0').catch(() => {})
  for (const l of listeners) l()
  if (!Native) return
  void Native.refreshTokens?.().catch(() => {})
  refresh(true)
}

function tr(key: string, opts?: Record<string, unknown>): string {
  return i18n.t(key, opts as any) as unknown as string
}

async function uploadToken(kind: 'start' | 'update', token: string, activity?: string): Promise<void> {
  if (!enabled || !isActivePhone() || !token || !tokenApi()) return
  const env = (await Native?.environment?.().catch(() => 'sandbox')) ?? 'sandbox'
  // A failure is not reported; register again the next time a token arrives
  await uploadLiveActivityToken({
    kind,
    token,
    env,
    lang: langOf(i18n.language),
    plain: plainNow(),
    ...(activity ? { activity } : {}),
  }).catch((e) => {
    if (__DEV__) console.log('[la] token registration failed', kind, String(e?.message ?? e))
  })
}

function uiOf(): LaUi | undefined {
  if (!pending) return undefined
  const s = pending.state
  const base = { card: pending.card, c: pending.label }
  switch (s.kind) {
    case 'sending':
    case 'slow': // Not confirmed after 5 seconds: the Dynamic Island still says "sending"; only after 30 seconds without confirmation does it say not delivered
    case 'taken':
    case 'sent': // Computer confirmed receipt but the item is not yet dismissed: still says "sending"
      return { s: 'sending', ...base }
    case 'queued':
      return { s: 'queued', ...base }
    case 'failed':
      return { s: 'failed', ...base }
    case 'expired':
      return { s: 'expired', ...base }
    case 'handled':
      return { s: 'handled', ...base, title: pending.title }
    default:
      return undefined
  }
}

/** Follows the sync core to advance that item's answer state (the same reduceAnswer as DecisionCard). */
function stepPending(now: number): void {
  if (!pending) return
  const v = syncSnapshot()
  if (pending.lingerUntil && now >= pending.lingerUntil) {
    pending = null
    return
  }
  let s = reduceAnswer(pending.state, { type: 'tick', now })
  const st = pending.msgId ? sync.statusOf(pending.msgId) : undefined
  if (st?.kind === 'acked') s = reduceAnswer(s, { type: 'ack', now })
  else if (st?.kind === 'expired') s = reduceAnswer(s, { type: 'expire' })
  else if (st?.kind === 'done') {
    const o = st.result.outcome
    s =
      o === 'applied'
        ? reduceAnswer(s, { type: 'ack', now })
        : o === 'handled_on_pc' || o === 'handled_by_other_phone'
          ? reduceAnswer(s, { type: 'handled' })
          : reduceAnswer(s, { type: 'expire' })
  }
  const stillThere = !!v.ledger?.cards.some((c) => c.id === pending!.cardQid)
  if (!stillThere && s.kind !== 'handled' && s.kind !== 'expired') {
    const why = sync.removedReason(pending.cardQid)
    if ((why === 'answered_on_pc' || why === 'answered_by_other_phone') && s.kind !== 'sent')
      s = reduceAnswer(s, { type: 'handled' })
    else {
      // The computer ran it, so dismiss this item and the next one steps up
      pending = null
      return
    }
  }
  if ((s.kind === 'handled' || s.kind === 'expired') && !pending.lingerUntil) pending.lingerUntil = now + LINGER_MS
  pending.state = s
}

function plainNow(): boolean {
  return serverPlain && userPlain
}

/** Recompute from the local ledger and hand it to native only if it changed (force: the switch was just turned on, or the app returned to the foreground). */
function refresh(force = false): void {
  if (!Native || !enabled) return
  const now = Date.now()
  stepPending(now)
  settleIfDone()
  const v = syncSnapshot()
  if (!v.configured) return
  let s = buildLaState({ ledger: v.ledger, computers: v.computers, plain: plainNow() })
  const ui = uiOf()
  if (ui && pending?.top && (ui.s === 'handled' || ui.s === 'expired') && s?.top?.card !== pending.card) {
    // That item is already dismissed: the hint stays a few seconds (dismissed after a few seconds, then the next steps up), and until then it is held up by it
    s = { ...(s ?? { v: 1, w: 0, r: 0, plain: plainNow() }), top: pending.top }
  }
  if (s && ui) s = { ...s, ui }
  const minute = Math.floor(now / 60_000) // "How long it has waited" advances by minute: update once a minute
  if (!force && sameLaState(s, last) && minute === lastMinute) return
  last = s
  lastMinute = minute
  const payload = s ? { state: s, android: Platform.OS === 'android' ? androidPayload(s) : undefined } : null
  Native.sync(payload ? JSON.stringify(payload) : null).catch((e: unknown) => {
    if (__DEV__) console.log('[la] native update failed', String(e))
  })
}

/** Android ongoing notification: text is composed here (section 4a). While locked the system shows the locked version (counts only, only "Open"). */
function androidPayload(s: LaState) {
  const v = laView(s, tr)
  const top = s.plain ? s.top : undefined
  return {
    collapsed: androidCollapsed(s, tr),
    locked: v.locked,
    full: v.full,
    // Where "Open" goes
    openUrl: top ? taskUrl(qid(top.pc_id, top.task_id)) : PANE_URL,
    paneUrl: PANE_URL,
    // Tapping the notification itself (not "Open"): stay on the page it was on
    backUrl: BACK_URL,
    pcId: top?.pc_id ?? '',
    card: top?.card ?? '',
    // "How long it has waited": time kept by the system (the notification's when), keeps running while the app is not open
    sinceMs: top ? top.since * 1000 : 0,
    // Notification channel name shown in system settings
    channelName: tr('la.channel'),
    // The two lines native writes itself after a tap, before JS takes over
    sendingTpl: tr('pane.sending', { choice: '{choice}' }),
    failedText: tr('pane.failed'),
  }
}

/**
 * "Allow" or an option tapped on the Dynamic Island or notification (handed over by native).
 * When the app is woken in the background the system gives it only a short while: native waits until here says "there is a result" (no longer sending) before letting go, ten-odd seconds at most;
 * if it cannot be handed over (JS did not start, or the ledger has no such item), native writes "not delivered to the computer, tap again".
 */
type AnswerEvent = { pc_id?: string; card?: string; choice?: string; label?: string; req?: string }
let waitingReq: string | null = null
/** The app was just woken (by an answer tapped on the Dynamic Island): the ledger is still restoring from cache and the relay is not connected yet, so store it first and answer once the ledger is there */
let deferred: { e: AnswerEvent; until: number }[] = []
function onAnswer(e: AnswerEvent): void {
  sync.wake()
  const r = handleAnswer(e)
  if (r === 'later') {
    deferred.push({ e, until: Date.now() + COLD_WAIT_MS })
    return
  }
  if (!r) {
    Native?.answerReceived?.(e.req ?? '', false)
    return
  }
  waitingReq = e.req ?? null
  settleIfDone()
}
function retryDeferred(): void {
  if (!deferred.length) return
  const now = Date.now()
  const list = deferred
  deferred = []
  for (const d of list) {
    if (now > d.until) Native?.answerReceived?.(d.e.req ?? '', false)
    else onAnswer(d.e)
  }
}
function settleIfDone(): void {
  if (!waitingReq || (pending && (pending.state.kind === 'sending' || pending.state.kind === 'slow'))) return
  Native?.answerReceived?.(waitingReq, true)
  waitingReq = null
}

function handleAnswer(e: AnswerEvent): boolean | 'later' {
  if (!e.card || !e.choice) return false
  const cardQid = e.pc_id ? qid(e.pc_id, e.card) : e.card
  const v = syncSnapshot()
  if (!v.ledger) return 'later'
  const card = v.ledger?.cards.find((c) => c.id === cardQid)
  const label = e.label ?? e.choice
  const now = Date.now()
  if (!card) {
    // Just woken and the relay is not connected yet: the cached ledger may not have this item yet (it was pushed while the app was not open); wait until connected and the latest ledger arrives
    if (!v.relayUp) return 'later'
    // Connected and still not there: most likely answered on the computer first. Write it as answered on the computer first, dismissed a few seconds later
    pending = {
      cardQid,
      card: e.card,
      label,
      msgId: null,
      state: { kind: 'handled' },
      lingerUntil: now + LINGER_MS,
      top: last?.top?.card === e.card ? last.top : undefined,
    }
    refresh(true)
    return true
  }
  const computer =
    v.computers.find((c) => c.pc === (e.pc_id ?? '')) ?? (v.computers.length === 1 ? v.computers[0] : undefined)
  // Just woken with the relay not connected, so it is unknown whether the computer is online: assume it is, go the "sending" way, and write "not delivered" if it cannot be delivered (do not write "delivered once the computer is online", which would mislead)
  const online = !v.relayUp || (computer?.online ?? false)
  // Tapping the same one again: resend the same message, and the computer executes it only once (same as Pane)
  if (
    pending &&
    pending.cardQid === cardQid &&
    pending.state.kind === 'failed' &&
    pending.label === label &&
    pending.msgId
  )
    sync.resendNow(pending.msgId)
  else {
    if (pending?.msgId) sync.cancel(pending.msgId)
    pending = {
      cardQid,
      card: e.card,
      label,
      msgId: sync.answer(cardQid, e.choice),
      state: { kind: 'idle' },
      top: last?.top?.card === e.card ? last.top : undefined,
    }
  }
  if (!pending.msgId) return false
  pending.state = reduceAnswer({ kind: 'idle' }, { type: 'tap', choice: label, now, computerOnline: online })
  pending.lingerUntil = undefined
  pending.title = undefined
  refresh(true)
  return true
}

/** The block on the lock screen is gone: delete the update token on the server and re-register the start token (called only when native has no blocks left). */
async function forgetEndedActivity(): Promise<void> {
  if (!Native || !enabled || !tokenApi() || !isActivePhone()) return
  last = null // Next time the local ledger shows something to do, start a new block as usual
  await deleteLiveActivityToken().catch(() => {})
  void Native.refreshTokens?.().catch(() => {})
}

/** Call once after login and connect (together with startPush). */
export async function startLiveActivity(): Promise<void> {
  if (!Native) return
  const saved = await AsyncStorage.getItem(ENABLED_KEY).catch(() => null)
  enabled = saved !== '0'
  userPlain = (await AsyncStorage.getItem(PLAIN_KEY).catch(() => null)) !== '0'
  try {
    const c = await getServerConfig()
    serverPlain = c.live_activity_plain !== false
    serverApi = c.api_version
  } catch {
    serverPlain = true
    serverApi = undefined
  }
  for (const l of listeners) l()
  await Native.setEnabled(enabled).catch(() => {})
  if (!started && emitter) {
    started = true
    emitter.addListener('startToken', (tok: string) => void uploadToken('start', tok))
    emitter.addListener(
      'updateToken',
      (e: { token: string; activity: string }) => void uploadToken('update', e.token, e.activity),
    )
    emitter.addListener('answer', onAnswer)
    // A new block appeared on the lock screen (started by push, may carry the server's old counts or collide with the app's own): when the app is open, re-reconcile against the local ledger
    emitter.addListener('activityChanged', () => refresh(true))
    // No blocks left (the system's 8 hours ran out, or the person swiped it away on the lock screen): invalidate the update token of that block on the server and re-register the start token,
    // so that while the app is not open the server starts a new block instead of keeping on updating one that no longer exists
    emitter.addListener('activityGone', () => void forgetEndedActivity())
    const step = () => {
      retryDeferred()
      refresh()
    }
    const offs = [
      onSyncChange(step),
      // Check every second only while an item is sending, holding for a few seconds, or waiting for the ledger; otherwise check only on change
      onSecond(() => {
        if (pending || deferred.length || waitingReq) step()
      }),
    ]
    // Back in the foreground: whatever is currently on the lock screen (the version pushed by the server while the app was away), reconcile against the local ledger again (it was not dismissed in time)
    const fg = AppState.addEventListener('change', (st) => st === 'active' && refresh(true))
    unsub = () => {
      offs.forEach((f) => f())
      fg.remove()
    }
  }
  // On cold start: the answer tapped on the Dynamic Island may arrive before JS, and native keeps it first
  const early = await Native.takePendingAnswers?.().catch(() => null)
  if (Array.isArray(early)) for (const e of early) onAnswer(e)
  if (enabled) void Native.refreshTokens?.().catch(() => {})
  refresh(true)
}

/** Sign out or removed: dismiss and delete tokens. */
export async function stopLiveActivity(): Promise<void> {
  last = null
  pending = null
  for (const d of deferred) Native?.answerReceived?.(d.e.req ?? '', false)
  deferred = []
  unsub?.()
  unsub = null
  started = false
  emitter?.removeAllListeners('startToken')
  emitter?.removeAllListeners('updateToken')
  emitter?.removeAllListeners('answer')
  emitter?.removeAllListeners('activityChanged')
  emitter?.removeAllListeners('activityGone')
  if (!Native) return
  await Native.sync(null).catch(() => {})
  if (tokenApi()) await deleteLiveActivityToken().catch(() => {})
}

/** Dev builds: couchship://la/demo?n=... switches the Dynamic Island to a state (demo.ts) for simulator screenshot comparison. Release builds do not recognize it. */
function demo(url: string | null | undefined): boolean {
  if (!__DEV__ || !Native || !url?.startsWith('couchship://la/demo')) return false
  const n = /[?&]n=([^&]+)/.exec(url)?.[1] ?? '1'
  const { DEMO_STATES } = require('./demo.ts') as typeof import('./demo.ts')
  const d = DEMO_STATES[n]
  const payload = d
    ? { state: d.state, android: Platform.OS === 'android' ? androidPayload(d.state) : undefined }
    : null
  console.log('[la] demo', n, d?.note ?? 'collapse')
  Native.setEnabled(true).catch(() => {})
  Native.sync(payload ? JSON.stringify(payload) : null).catch((e: unknown) => console.log('[la] demo failed', String(e)))
  return true
}

/** The address the app is opened with from the Dynamic Island or a notification (the cold-start one, and later ones) is handed to go. */
export function listenLaUrls(go: (r: LaTarget) => void): () => void {
  // Dev builds: also recognize the launch argument -laDemo N (simctl openurl shows an "Open in CouchShip?" prompt that cannot be tapped from the command line)
  if (__DEV__ && Platform.OS === 'ios') {
    const n = Settings.get('laDemo')
    if (n !== undefined && n !== null) demo(`couchship://la/demo?n=${n}`)
  }
  return listenAppUrls((url) => {
    if (demo(url)) return
    const r = parseLaUrl(url)
    if (r) go(r)
  })
}
