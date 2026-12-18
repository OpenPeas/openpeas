// The chat page couchship.com/u/{name}: state, sending and receiving, what happens on tap. Layout is in rows.js, drawing in view.js.
import { account, ApiError, blob, call, leave, NetError, refresh, signedIn, Switched, whenSignedOut, whenSwitched } from './api.js'
import { appIcon, avatar, el, empty, icon, link } from './dom.js'
import { loadStrings, only, t } from './i18n.js'
import { acked, draft, received, replaced } from './inbox.js'
import { askName, signIn } from './login.js'
import { makePictures } from './pictures.js'
import { lastSeqs, rows, wantsForget } from './rows.js'
import { closeSheet, openSheet, reportForm, reportSent } from './sheet.js'
import { httpsOrPath, makeView } from './view.js'
import { backoff, pause, visible } from './wait.js'

const D = document.documentElement.dataset
const app = document.getElementById('app')
const NOTE_MAX = 500
const TEXT_MAX = 4000
const FILE_MAX = 20 * 1024 * 1024
/** When reporting, "also send the latest lines to CouchShip" was ticked: how many lines */
const REPORT_LAST = 10
const ASK_KEEP_MS = 30 * 86_400_000
const ACCEPT = 'image/jpeg,image/png,image/gif,image/webp,image/heic,application/pdf,text/plain,text/csv,text/markdown,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx'

const s = {
  card: null,
  me: null,
  signedIn: false,
  canHelp: [],
  plays: D.plays ? D.plays.split(',') : [],
  items: [],
  /** How far fetching has got; only fetching may move it (inbox.js) */
  cursor: 0,
  /** Not yet on the server: id is the number used for resending: {id, text or file+blob or give: card id, status: login|name|sending|uploading|net|failed} */
  out: [],
  /** The purpose being sent: {id, of: which lines, note} */
  ask: null,
  /** Incremented every time the person changes: requests of the previous person that return late do not count */
  epoch: 0,
  state: 'none',
  online: false,
  over: false,
  /** Whether an e-mail can reach them when there is a reply (the server has an e-mail address that can receive, not unsubscribed) */
  mail: true,
  /** When each line waits for the owner's approval: now = the clone is thinking how to reply, owner = the owner will see this and reply */
  thinking: null,
  offReason: 'owner',
  reported: new Set(),
  deleted: new Set(),
  /** Cards handed over that the fetch has not yet brought back */
  handed: new Set(),
  /** Made pages (page_id -> GET /w/api/pages/:id) */
  pages: new Map(),
  openedMs: Date.now(),
  now: Date.now(),
  net: true,
}
let how = null
let ui = null

// ---------------------------------------------------------------- draw

function shell() {
  const view = makeView(s, act)
  const V = { owner: s.card.display_name }
  const status = el('span.status', {})
  const name = el('span.title', {})
  const top = el('button.owner', { onclick: ownerMenu })
  const liner = el('p.liner', {})
  // "AI" is always shown under the name (the clone's opening no longer says "I am so-and-so's clone, an AI")
  const aiNote = el('p.ainote', {})
  const list = el('div.list', { role: 'log', 'aria-live': 'polite' })
  const scroll = el('main.scroll', { onscroll: () => { near = atBottom() } }, list)
  const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140
  const toast = el('p.toast', { role: 'status' })
  const input = el('textarea', { rows: 1, 'aria-label': t('say.placeholder', V), placeholder: t('say.placeholder', V), enterkeyhint: 'enter' })
  const send = el('button.send', { type: 'submit', 'aria-label': t('say.send'), disabled: true }, icon('send'))
  const pick = el('input', { type: 'file', class: 'gone', tabindex: '-1', accept: ACCEPT, onchange: () => { const f = pick.files[0]; pick.value = ''; if (f) sendFile(f) } })
  const plus = el('button.round.plus', { 'aria-label': t('say.file'), onclick: () => pick.click() }, icon('plus'))
  const form = el('form.say', {}, plus, pick, input, send)
  // While waiting for the owner to agree this bar takes the input box's place: typing is not possible, and when approved it switches back to the input box by itself
  const waitBar = el('div.waitbar', { role: 'status' }, el('span.hour', { 'aria-hidden': 'true' }, '⏳'), el('span', {}, ''))
  const net = el('p.netline', { role: 'status' })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    submit()
  })
  const fit = () => {
    send.disabled = !input.value.trim()
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 140)}px`
  }
  input.addEventListener('input', fit)
  // On a computer Enter sends and Shift+Enter makes a new line; Enter while a pinyin composition is unfinished does not count. On a phone keyboard Enter still makes a new line, and the button sends
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || !matchMedia('(hover: hover)').matches) return
    e.preventDefault()
    submit()
  })
  input.addEventListener('blur', () => {
    if (!input.value) input.placeholder = t('say.placeholder', V)
  })
  // Unified ID: on a phone only the top bar changes: "Add {name} in the app, chat anytime", button "Add {name}", opening the app.
  // On a computer the app cannot be opened, so as before "Download the app, chat with me anytime" goes to the download page (as specified)
  const who = D.shown || D.name
  const phone = appUrl() !== D.desktop
  // link() only accepts https: the couchship:// that opens the app is made into an <a> by itself
  const banner = phone
    ? el('a.banner', {
        href: `couchship://u/${encodeURIComponent(D.name)}`,
        rel: 'noopener noreferrer',
        // If the app is not installed, tapping does nothing: if the page is still there after 1.5 seconds, go to the store (same as the card page, as specified, not tested)
        onclick: () => {
          const at = Date.now()
          setTimeout(() => {
            if (document.visibilityState === 'visible' && Date.now() - at < 3000) location.href = appUrl()
          }, 1500)
        },
      }, appIcon(36), el('span.words', {}, el('span.b', {}, 'OpenPeas'), el('span.s', {}, t('banner.addSub', { name: who }))), el('span.get', {}, t('banner.add', { name: who })))
    : link('.banner', appUrl(), appIcon(36), el('span.words', {}, el('span.b', {}, 'OpenPeas'), el('span.s', {}, t('banner.sub'))), el('span.get', {}, t('banner.get')))
  empty(app, banner, el('header.who-is', {}, top, aiNote, liner), scroll, el('footer.foot', {}, net, toast, form, waitBar))
  const drawn = new Map()
  let timer = 0
  let near = true
  /** Stay at the latest line. If nothing has been said yet, do not move: on a short screen with long text the "I am an AI" line must not be pushed out as soon as it opens */
  const toEnd = () => {
    if (s.items.length || s.out.length) scroll.scrollTop = scroll.scrollHeight
  }
  ui = {
    input,
    fit,
    toast(text) {
      clearTimeout(timer)
      toast.textContent = text
      toast.classList.add('on')
      timer = setTimeout(() => toast.classList.remove('on'), 1800)
    },
    draw(stick = false) {
      near = stick || atBottom()
      empty(top, avatar(48, V.owner, httpsOrPath(s.card.avatar_url), V.owner), name, status)
      name.textContent = t('clone.of', V)
      aiNote.textContent = t('clone.aiNote', V)
      const waiting = s.state === 'waiting_owner'
      form.hidden = waiting
      waitBar.hidden = !waiting
      waitBar.lastChild.textContent = t('ask.waitBar', V)
      app.classList.toggle('waiting', waiting)
      liner.textContent = s.card.one_liner ?? ''
      liner.hidden = !s.card.one_liner
      status.className = `status ${s.online ? 'on' : 'off'}`
      empty(status, el('i', { 'aria-hidden': 'true' }), t(s.online ? 'status.online' : 'status.offline'))
      top.disabled = !s.signedIn || !s.me
      plus.hidden = !(s.card.accept_files && s.state === 'open')
      form.classList.toggle('has-plus', !plus.hidden)
      net.textContent = !s.net && s.out.some((o) => o.status === 'net') ? t('net.off') : ''
      s.now = Date.now()
      // Compare row by row: unchanged ones are not redrawn, and an option being ticked or an image being viewed is not wiped out
      const seen = new Set()
      let at = list.firstChild
      for (const r of rows(s)) {
        seen.add(r.k)
        const sig = JSON.stringify([r, s.me?.avatar_url, s.me?.display_name])
        let d = drawn.get(r.k)
        if (!d || d.sig !== sig) {
          const n = view(r)
          if (d) {
            if (at === d.n) at = n
            d.n.replaceWith(n)
          }
          d = { sig, n }
          drawn.set(r.k, d)
        }
        if (d.n === at) at = at.nextSibling
        else list.insertBefore(d.n, at)
      }
      for (const [k, d] of drawn)
        if (!seen.has(k)) {
          d.n.remove()
          drawn.delete(k)
        }
      if (near) toEnd()
    },
    /** Images fetched make the content taller: one that was at the bottom stays at the bottom */
    settled() {
      if (near) toEnd()
    },
    bottom: toEnd,
  }
  fit()
}
const draw = (stick) => ui?.draw(stick)

function wholePage(state) {
  ui = null
  stopPoll()
  closeSheet()
  empty(app, only(t(`gone.${state}`), t(`gone.${state}Sub`), state === 'net' ? null : link('.btn.soft', D.home, t('gone.home'))))
}

/** Phones go to their own stores, computers go to the website's download page */
function appUrl() {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return D.ios
  return /Android/.test(ua) ? D.android : D.desktop
}

// ---------------------------------------------------------------- send

const cid = () => `c_${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`

function submit() {
  const text = ui.input.value.trim()
  if (!text) return
  if (s.state === 'open' && wantsForget(text)) return confirmDelete(() => clearInput())
  if (say(text)) clearInput()
}
function clearInput() {
  ui.input.value = ''
  ui.input.placeholder = t('say.placeholder', { owner: s.card.display_name })
  ui.fit()
}

/** Say a line (typed text, tapped options, and trial buttons all go through here). If it is not accepted (still waiting for approval, too long) return false and the text stays in the box */
function say(text) {
  if (s.state === 'waiting_owner' && !askAgain()) {
    ui.toast(t('ask.already'))
    return false
  }
  const max = s.state === 'open' ? TEXT_MAX : NOTE_MAX
  // Before the chat has started, unsent lines are merged into one purpose, so the length is counted together
  const before = s.state === 'open' ? 0 : s.out.reduce((n, o) => n + (o.text ? o.text.length + 1 : 0), 0)
  if (before + text.length > max) {
    ui.toast(t('say.tooLong', { n: max }))
    return false
  }
  s.out.push({ id: cid(), text, status: 'sending' })
  draw(true)
  flush(true)
  return true
}
/** A request the owner never answers expires after 30 days, and after it expires it can be sent again */
const askAgain = () => {
  const last = s.items.filter((m) => m.from === 'visitor').pop()
  return last !== undefined && Date.now() - last.server_ms > ASK_KEEP_MS
}

/** The login and name-setting panel that is open. While open nobody may reopen it: switching away to fetch a code or coming back on another network keeps what was half written */
let panel = null
function openLogin(back, confirmed) {
  if (panel) return
  panel = 'login'
  signIn({
    card: s.card,
    back,
    confirm: confirmed !== undefined,
    done: (who) => {
      panel = null
      ;(confirmed ?? signedInNow)(who)
    },
    onClose: () => {
      panel = null
      draw()
    },
  })
}
function openName() {
  if (panel) return
  panel = 'name'
  askName({
    card: s.card,
    me: s.me,
    how,
    done: (me) => {
      panel = null
      s.me = me
      flush(true)
    },
  })
}

let flushing = false
let retry = 0
let retryTimer = 0
const waiting = () => s.out.filter((o) => o.status !== 'failed')
const take = (o) => {
  s.out = s.out.filter((x) => x !== o)
}
/**
 * Send the unsent ones in order: if not logged in, log in first; if no name or the current terms not accepted, go through that screen first; the first line before any chat is the purpose.
 * asked: they just tapped send, so open the panel for whatever is missing; own retries and reconnecting are not their tap, so only say it clearly under that line, no panel.
 */
async function flush(asked = false) {
  if (!ui || flushing || waiting().length === 0) return
  clearTimeout(retryTimer)
  const mark = (status) => {
    for (const o of waiting()) o.status = status
    draw(asked)
  }
  if (!s.signedIn) {
    mark('login')
    if (asked) openLogin(false)
    return
  }
  if (!s.me) return // Do not yet know who it is or how far the chat got: begin() will come back once it is clear
  if (!s.me.display_name || s.me.terms_version < s.me.terms_current) {
    mark('name')
    if (asked) openName()
    return
  }
  flushing = true
  const at = s.epoch
  try {
    for (let o = waiting()[0]; o; o = waiting()[0]) {
      // After login it turns out they had asked before and the owner has not answered: this line is not sent again, it goes back into the input box
      if (s.state === 'waiting_owner' && !s.ask && !askAgain()) {
        handBack(t('ask.already'))
        break
      }
      o.status = o.file ? 'uploading' : 'sending'
      draw()
      if (s.state !== 'open' && o.text) await request()
      else if (s.state !== 'open') take(o) // The conversation is gone (the owner deleted it): nowhere to hand files and cards
      else await sendOne(o)
      if (at !== s.epoch) return
      s.net = true
      retry = 0
    }
  } catch (e) {
    if (at === s.epoch) sendFailed(e, asked)
  } finally {
    if (at === s.epoch) {
      flushing = false
      draw()
    }
  }
}
/** Put the unsent text back in the input box */
function handBack(msg) {
  const text = [ui.input.value, ...s.out.filter((o) => o.text && !o.landed).map((o) => o.text)].filter(Boolean).join('\n')
  s.out = s.out.filter((o) => !o.text)
  ui.input.value = text
  ui.fit()
  if (msg) ui.toast(msg)
}

/** Request a chat with the purpose. At the first send, fix "which lines in total and their numbers": a resend after a dropped connection is still the same set, and ones written later are sent separately */
async function request() {
  if (!s.ask) {
    const of = s.out.filter((o) => o.text && o.status !== 'failed')
    s.ask = { id: of[0].id, of, note: of.map((o) => o.text).join('\n').slice(0, NOTE_MAX) }
  }
  const ask = s.ask
  const at = s.epoch
  const r = await call('POST', `/threads/${s.card.name}/request`, { body: { note: ask.note, client_id: ask.id } })
  if (at !== s.epoch) return
  s.ask = null
  s.state = r.state
  for (const o of ask.of) take(o)
  // The line just sent is put in place at once, and the official one (with a number) replaces it on fetch. Start waiting for a reply whether or not it can be fetched
  draft(s, ask.note, Date.now())
  draw(true)
  poll()
}

async function sendOne(o) {
  const path = `/threads/${s.card.name}`
  const at = s.epoch
  if (o.give) {
    await call('POST', `${path}/cards/${o.give}/hand-over`, { body: { client_id: o.id } })
    if (at !== s.epoch) return
    // What the collapsed row looks like must be kept until the fetch brings back "handed over"
    s.handed.add(o.give)
    take(o)
    return
  }
  const r = o.file
    ? await call('POST', `${path}/files`, { file: o.blob, name: o.file.name, clientId: o.id })
    : await call('POST', `${path}/messages`, { body: { text: o.text, client_id: o.id } })
  if (at !== s.epoch) return
  take(o)
  acked(s, { seq: r.seq, from: 'visitor', ...(o.file ? { files: [r.file] } : { text: o.text }), server_ms: r.server_ms })
  const wasOnline = s.online
  s.online = r.online
  s.over = r.over_quota
  // Offline has two kinds (PC off, owner chose offline) and it can change: when offline, ask again which kind
  if (wasOnline !== r.online || !r.online) reCard()
  draw(true)
}

/** Send again by itself after a while: longer each time, not while the page is not visible */
function later(sec = 0) {
  const at = s.epoch
  clearTimeout(retryTimer)
  retryTimer = setTimeout(async () => {
    await visible()
    if (at === s.epoch) flush()
  }, Math.max(backoff(retry++, { base: 2000 }), sec * 1000 * (1 + Math.random() / 5)))
}

/** Errors of receiving files: the server says which kind in reason */
const FILE_WHY = { too_big: 'file.tooBig', kind: 'file.kind', full: 'file.full', day: 'file.day', owner_day: 'file.ownerDay' }
function sendFailed(e, asked) {
  const o = waiting()[0]
  if (!o || e instanceof Switched) return
  if (!(e instanceof ApiError)) {
    s.net = false
    for (const x of waiting()) x.status = 'net'
    return later()
  }
  const V = { owner: s.card.display_name }
  const back = (msg) => {
    // This line was not sent: put back in the input box (if the box already has text it stays where it is, with a note that it was not sent); the card is spread out again; the file is removed
    ui.toast(msg)
    if (s.ask) {
      o.text = s.ask.note
      s.out = [o, ...s.out.filter((x) => !s.ask.of.includes(x))]
      s.ask = null
    }
    if (o.text && ui.input.value) o.status = 'failed'
    else {
      take(o)
      if (o.text) {
        ui.input.value = o.text
        ui.fit()
      }
    }
    // If there are more unsent ones, keep sending
    if (waiting().length) later()
  }
  const why = o.file ? FILE_WHY[e.body?.reason] : undefined
  if (why) return back(t(why, V))
  switch (e.code) {
    case 'unauthenticated':
      s.signedIn = false
      setTimeout(() => flush(asked), 0)
      return
    case 'terms_required':
    case 'profile_required':
      return again(o, asked)
    case 'waiting_owner':
      s.state = e.body?.state ?? 'waiting_owner'
      if (s.state === 'none') return later()
      return back(t('ask.already'))
    case 'rate':
      ui.toast(t('err.fast'))
      return later(e.retryAfter || 5)
    case 'rate_limited':
      // Too many files transferring at once (busy): wait a moment before sending
      if (o.file) return later(e.retryAfter || 5)
      return back(t('err.day'))
    case 'own_daily_limit':
      return back(t(o.give ? 'err.asks' : 'err.day'))
    case 'owner_unreachable':
      return back(t('err.unreachable'))
    case 'files_off':
      s.card.accept_files = false
      return back(t('file.off', V))
    case 'conflict':
      return back(t(o.give ? 'err.other' : 'err.self'))
    case 'not_found':
      if (o.give) {
        reCard()
        return back(t('err.other'))
      }
      return wholePage('none')
    default:
      return back(t('err.other'))
  }
}
/** The protocol was updated or the name is gone: ask who I am again, show the screen for whatever is missing, and continue sending and handing over once passed */
async function again(o, asked) {
  if (o.again) {
    o.status = 'failed'
    return draw()
  }
  o.again = true
  try {
    s.me = await call('GET', '/me')
  } catch (e) {
    return sendFailed(e, asked)
  }
  flush(asked)
}

function sendFile(f) {
  if (f.size > FILE_MAX) return ui.toast(t('file.tooBig'))
  if (f.size === 0) return ui.toast(t('file.empty'))
  s.out.push({ id: cid(), file: { name: f.name.slice(-120), size: f.size, mime: f.type }, blob: f, status: 'uploading' })
  draw(true)
  flush(true)
}

// ---------------------------------------------------------------- receive

function got(items, after) {
  const known = new Set(s.items.map((m) => m.seq))
  received(s, items, after)
  for (const m of items) {
    // Their own line is still on the way and the fetch brought it back first: do not show the one on the way
    if (m.from === 'visitor' && !known.has(m.seq)) {
      const f = m.files?.[0]
      const o = s.out.find((x) => !x.landed && (f ? x.file?.size === f.size : m.text && x.text === m.text) && x.status !== 'failed')
      if (o) o.landed = true
    }
    // The clone issued a new card: what has not been handed over is the old one, so stop and let them look at the new one before tapping
    const c = m.card
    if (c?.card_id && !known.has(m.seq)) s.out = s.out.filter((o) => o.give !== c.card_id || o.status === 'sending')
  }
  pagesOf()
}
/** The intro page written for them: ask once whether they can delete it */
function pagesOf() {
  for (const { card: c } of s.items) {
    if (c?.kind !== 'build_done' || c.page_kind !== 'intro' || (c.page_state ?? 'live') !== 'live' || c.expires_ms <= Date.now() || s.pages.has(c.page_id)) continue
    s.pages.set(c.page_id, null)
    const at = s.epoch
    call('GET', `/pages/${encodeURIComponent(c.page_id)}`).then(
      (p) => {
        if (at !== s.epoch) return
        s.pages.set(c.page_id, p)
        draw()
      },
      (e) => {
        // Not connected: ask again on the next fetch
        if (at === s.epoch && !(e instanceof ApiError)) s.pages.delete(c.page_id)
      },
    )
  }
}

function status(r) {
  const was = s.online
  s.state = r.state
  s.online = r.online
  s.over = r.over_quota
  s.thinking = r.thinking ?? null
  s.mail = r.mail !== false
  return was !== r.online
}
/** Fetch from the start (at most 100 at a time, until there is nothing more) */
async function load() {
  const at = s.epoch
  const all = []
  let r
  do {
    r = await call('GET', `/threads/${s.card.name}/messages?after=${all.length ? all[all.length - 1].seq : 0}&wait=0`)
    all.push(...r.items)
  } while (r.more && r.items.length > 0)
  if (at !== s.epoch) return
  replaced(s, all)
  pagesOf()
  if (status(r)) reCard()
  draw(true)
}

let polling = null
/** If logged in and the chat has started, keep hanging for new ones; put it down when the page goes to the background (so that a reply leads to an e-mail) */
async function poll() {
  if (polling || !ui || !s.signedIn || s.state === 'none' || document.hidden) return
  const stop = new AbortController()
  polling = stop
  let bad = 0
  let idle = 0
  while (polling === stop) {
    const began = Date.now()
    const after = s.cursor
    try {
      const r = await call('GET', `/threads/${s.card.name}/messages?after=${after}&wait=25`, { signal: stop.signal })
      if (polling !== stop) return
      bad = 0
      got(r.items, after)
      const turned = status(r)
      if (!s.net) {
        s.net = true
        retry = 0
        flush()
      }
      if (turned || !r.online) reCard()
      draw()
      if (r.state === 'none') {
        // The owner deleted this conversation
        polling = null
        s.items = []
        s.cursor = 0
        draw(true)
        return
      }
      // It came back empty without waiting: rest a moment, and if it keeps happening rest longer and longer
      if (r.items.length === 0 && Date.now() - began < 1000) await pause(idle++)
      else idle = 0
    } catch (e) {
      if (polling !== stop) return
      if (e instanceof Switched) return
      if (e instanceof ApiError && e.code === 'not_found') return wholePage('none')
      if (e instanceof ApiError && (e.code === 'unauthenticated' || e.code === 'forbidden')) {
        polling = null
        return
      }
      await pause(bad++, e.retryAfter)
    }
  }
}
const stopPoll = () => {
  polling?.abort()
  polling = null
}
let hiddenAt = 0
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now()
    return stopPoll()
  }
  s.openedMs = Date.now()
  if (!ui) return
  draw()
  reCard()
  // After being away for a long time, compare from the start: in between the owner may have deleted it and started chatting again
  const long = s.signedIn && s.me && s.state !== 'none' && Date.now() - hiddenAt > 5 * 60_000
  if (long) load().catch(() => {}).then(poll)
  else poll()
})
addEventListener('online', () => {
  if (!ui) return
  retry = 0
  flush()
  stopPoll()
  poll()
})

/** Online or not, why not, whether files are accepted: fetch the card data again */
async function reCard() {
  const at = s.epoch
  try {
    const card = await call('GET', `/card/${s.card.name}`)
    if (at !== s.epoch || !ui) return
    s.card = card
    s.online = card.online
    s.offReason = card.offline_reason ?? 'owner'
    draw()
  } catch (e) {
    if (at === s.epoch && e instanceof ApiError && e.code === 'not_found') wholePage('none')
  }
}

// ---------------------------------------------------------------- login

/** Which account was shown on this page originally */
let shown = null
async function signedInNow(who) {
  how = who
  // The previous person's session expired and someone else logged in: the previous person's conversation is put away first
  if (shown !== null && shown !== account()) forgetAll()
  s.signedIn = true
  draw()
  if (await begin()) flush(true)
}
/**
 * Logged in: who am I, what we chatted before. If not connected keep trying with longer and longer waits; stop if the owner is deactivated or the login is gone.
 * Do not speak before this is clear (we do not know how far the chat got). Returns true = it is clear.
 */
async function begin() {
  const at = s.epoch
  for (let n = 0; s.signedIn && ui && at === s.epoch; n++) {
    try {
      const me = await call('GET', '/me')
      await reCard()
      if (!ui || at !== s.epoch) return false
      await load()
      if (at !== s.epoch) return false
      shown = account()
      s.me = me
      s.net = true
      draw()
      poll()
      return true
    } catch (e) {
      if (e instanceof Switched) return false
      if (e instanceof ApiError && e.code === 'not_found') {
        wholePage('none')
        return false
      }
      if (e instanceof ApiError && e.code === 'unauthenticated') return false
      s.net = false
      await pause(n, e.retryAfter)
    }
  }
  return false
}
whenSignedOut(() => {
  s.signedIn = false
  s.me = null
  stopPoll()
  draw()
})

/** Put everything of this person away from the page */
function forgetAll() {
  s.epoch += 1
  stopPoll()
  clearTimeout(retryTimer)
  flushing = false
  retry = 0
  pictures.clear()
  Object.assign(s, { me: null, items: [], cursor: 0, state: 'none', over: false, mail: true, thinking: null, ask: null })
  for (const x of [s.reported, s.deleted, s.handed]) x.clear()
  s.pages.clear()
}
// Another tab logged in as someone else: reopen the whole page as the current person; unsent text stays in the input box and is not sent for them
whenSwitched(() => {
  if (!ui) return
  if (s.ask) s.ask = null
  handBack()
  const words = ui.input.value
  s.out = []
  panel = null
  closeSheet()
  forgetAll()
  how = null
  shell()
  ui.input.value = words
  ui.fit()
  ui.toast(t('switched'))
  s.signedIn = true
  draw(true)
  begin()
})

// ---------------------------------------------------------------- tap actions

const pictures = makePictures(blob)
const act = {
  canShare: typeof navigator.share === 'function',
  appUrl,
  say: (text) => {
    say(text)
  },
  write(key) {
    ui.input.placeholder = t(key)
    ui.input.focus()
  },
  /** "Stop receiving this kind of notice": what is sent is an action, the same in every language */
  async stopNews(e) {
    const b = e.currentTarget
    b.disabled = true
    try {
      await call('POST', `/threads/${s.card.name}/no-broadcast`, { body: {} })
    } catch (x) {
      ui?.toast(t(x instanceof NetError ? 'err.net' : x.code === 'owner_unreachable' ? 'err.unreachable' : 'err.other'))
      b.disabled = false
    }
  },
  signInBack: () => openLogin(true),
  poke(id) {
    const o = s.out.find((x) => x.id === id)
    if (!o) return
    if (o.status === 'failed') {
      o.status = 'sending'
      o.again = false
    }
    flush(true)
  },
  picture: (f) => pictures.get(f.file_id),
  settled: () => ui?.settled(),
  async download(f, btn) {
    btn.disabled = true
    try {
      // Always treated as a download, never opened in the page: even if a file from the other side contains a web page or script, it cannot run
      save(new Blob([await blob(f.file_id)], { type: 'application/octet-stream' }), f.name)
    } catch (e) {
      if (!(e instanceof Switched)) ui?.toast(t(e instanceof NetError ? 'err.net' : e.code === 'rate_limited' ? 'err.rate' : 'file.gone'))
    }
    btn.disabled = false
  },
  /** "Hand to {owner}": on tap it collapses into one row at once, in the same queue as sending (a dropped connection retries by itself, a protocol update goes through that screen first); if it fails it spreads out again */
  give(id) {
    if (s.out.some((o) => o.give === id)) return flush(true)
    s.out.push({ id: cid(), give: id, status: 'sending' })
    draw()
    flush(true)
  },
  report(seq, text) {
    const sheet = openSheet()
    sheet.set(
      t('report.this'),
      reportForm({
        sub: t('report.thisSub', { owner: s.card.display_name }),
        quote: text,
        recent: REPORT_LAST,
        send: ({ recent, ...b }) => call('POST', '/reports', { body: { ...b, context: { owner: s.card.name, seq }, ...(recent ? { attach_seqs: lastSeqs(s.items, REPORT_LAST) } : {}) } }),
        done: () => {
          s.reported.add(seq)
          draw()
          sheet.set(t('report.this'), reportSent(() => sheet.close()))
        },
      }),
    )
  },
  removePage(id) {
    const sheet = openSheet()
    const err = el('p.err', { role: 'alert' })
    const yes = el('button.btn.danger', {
      onclick: async () => {
        yes.disabled = true
        try {
          await call('DELETE', `/pages/${encodeURIComponent(id)}`)
          s.deleted.add(id)
          sheet.close()
          draw()
        } catch (e) {
          err.textContent = t(e instanceof NetError ? 'err.net' : 'err.other')
          yes.disabled = false
        }
      },
    }, t('build.del'))
    sheet.set(t('build.delTitle'), [el('p.sub', {}, t('build.delSub')), err, el('div.two', {}, el('button.btn.gray', { onclick: () => sheet.close() }, t('forget.no')), yes)])
  },
  qr() {
    const c = el('canvas.qr', { width: 168, height: 168, 'aria-hidden': 'true' })
    import('./image.js').then((m) => m.drawQr(c.getContext('2d'), pageUrl(), 0, 0, 168))
    return c
  },
  image: (kind, r) => makeImage(kind, r).then((b) => saveImage(b), () => ui.toast(t('err.other'))),
  async share(r) {
    try {
      const b = await makeImage('recap', r)
      const file = new File([b], 'couchship.png', { type: 'image/png' })
      const data = navigator.canShare?.({ files: [file] }) ? { files: [file] } : { title: t('recap.title', { owner: s.card.display_name }), url: pageUrl() }
      await navigator.share(data)
    } catch (e) {
      if (e?.name !== 'AbortError') ui.toast(t('err.other'))
    }
  },
}
const pageUrl = () => `${location.origin}/u/${s.card.name}`
async function makeImage(kind, r) {
  const { shareImage } = await import('./image.js')
  const owner = s.card.display_name
  const base = { owner, photo: httpsOrPath(s.card.avatar_url), url: pageUrl() }
  return kind === 'quiz'
    ? shareImage({ ...base, title: t('quiz.image', { owner }), big: t('quiz.got', { n: r.score }), sub: r.total ? t('quiz.of', { n: r.total }) : null, lines: r.note ? [r.note] : [] })
    : shareImage({ ...base, title: t('recap.title', { owner }), lines: r.lines })
}
/** On phones use the system share (which has "Save image"), on computers download directly */
async function saveImage(b) {
  const file = new File([b], 'couchship.png', { type: 'image/png' })
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {})
    return
  }
  save(b, 'couchship.png')
}
function save(b, name) {
  const url = URL.createObjectURL(b)
  const a = el('a', { href: url, download: name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** The "{owner}'s clone" line at the top: a small panel. There is something to delete only once the chat has started; once logged in the account can be deleted */
function ownerMenu() {
  const sheet = openSheet()
  const row = (key, go) => el('button.btn.gray.tall.wide', { onclick: go }, t(key))
  sheet.set(t('clone.of', { owner: s.card.display_name }), [
    el('div.stack', {}, ...(s.state === 'open' ? [row('del.chat', () => confirmDelete())] : []), row('del.account', confirmLeave)),
  ])
}
/** The ask-once-then-do kind: title, a few lines of explanation, "think again" and one light button with red text. If run throws, the error is written above the button and the panel stays */
function askOnce(title, subs, label, run) {
  const sheet = openSheet()
  const err = el('p.err', { role: 'alert' })
  const yes = el('button.btn.danger', {
    onclick: async () => {
      yes.disabled = true
      err.textContent = ''
      try {
        await run(sheet)
      } catch (e) {
        if (e instanceof Switched) return
        err.textContent = t(e instanceof NetError ? 'err.net' : 'err.other')
        yes.disabled = false
      }
    },
  }, t(label))
  sheet.set(title, [...subs.map((x) => el('p.sub', {}, x)), err, el('div.two', {}, el('button.btn.gray', { onclick: () => sheet.close() }, t('forget.no')), yes)])
}
/** Delete this conversation, and the clone forgets them too (saying "forget me" also ends up here) */
function confirmDelete(after) {
  const V = { owner: s.card.display_name }
  askOnce(t('del.chatTitle'), [t('del.chatSub', V)], 'build.del', async (sheet) => {
    await call('DELETE', `/threads/${s.card.name}`)
    sheet.close()
    after?.()
    const me = s.me
    forgetAll()
    Object.assign(s, { me, out: [] })
    draw(true)
    ui?.toast(t('del.chatDone'))
  })
}
/** Delete the account. The server needs a login within 5 minutes: if not, log in again, and if the same account logs in continue deleting without asking again */
function confirmLeave() {
  const mine = account()
  const gone = (sheet) => {
    sheet?.close()
    leave()
    forgetAll()
    s.out = []
    shown = null
    how = null
    draw(true)
    ui?.toast(t('del.accountDone'))
  }
  const go = () => call('POST', '/account/delete', { body: { confirm: 'DELETE' } })
  askOnce(t('del.accountTitle'), [t('del.accountSub'), ...(s.me?.app ? [t('del.accountApp')] : [])], 'del.accountYes', async (sheet) => {
    try {
      await go()
      gone(sheet)
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'reauth_required') throw e
      openLogin(false, async (who) => {
        // Logged in as a different account: that account must not be touched, so this page switches to them
        if (account() !== mine) {
          await signedInNow(who)
          return ui?.toast(t('del.accountOther'))
        }
        try {
          await go()
          gone()
        } catch (x) {
          ui?.toast(t(x instanceof NetError ? 'err.net' : 'err.other'))
        }
      })
    }
  })
}

// ---------------------------------------------------------------- open

/** When the iPhone keyboard pops up the web page does not get shorter: lay out by the visible part so the input box is not covered by the keyboard */
function fitScreen() {
  const v = window.visualViewport
  if (!v) return
  const set = () => {
    if (v.scale > 1.01) return // Do not follow while pinch-zoomed
    document.documentElement.style.setProperty('--h', `${Math.round(v.height)}px`)
    document.documentElement.style.setProperty('--top', `${Math.round(v.offsetTop)}px`)
  }
  v.addEventListener('resize', () => {
    set()
    ui?.bottom()
  })
  v.addEventListener('scroll', set)
  set()
}

/** Keep trying until it succeeds; not connected waits longer and longer, no trying while the page is not visible. failed: put something up first if it did not succeed */
async function keep(f, failed) {
  for (let n = 0; ; n++) {
    try {
      return await f()
    } catch (e) {
      if (e instanceof ApiError) throw e
      failed?.()
      await pause(n)
    }
  }
}
async function start() {
  await keep(loadStrings)
  if (D.state !== 'chat') return wholePage(D.state)
  fitScreen()
  const net = () => wholePage('net')
  try {
    if (D.in) await keep(refresh, net)
    s.signedIn = signedIn()
    s.card = await keep(() => call('GET', `/card/${D.name}`), net)
  } catch (e) {
    return wholePage(e.code === 'rate_limited' ? 'busy' : 'none')
  }
  if (!s.card.ready) return wholePage('notReady')
  s.online = s.card.online
  s.offReason = s.card.offline_reason ?? 'owner'
  s.canHelp = s.card.can_help ?? []
  shell()
  draw(true)
  if (s.signedIn) begin()
}
start()
