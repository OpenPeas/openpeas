// CouchShip admin web pages.
// No framework and no external scripts; all data goes into the page via textContent, never assembled as HTML.
// Every state-changing request carries X-PP-Admin: 1 (same origin; the browser adds Origin and the cookie itself).
import { countNoun, STRINGS } from './i18n.js'
import qrcode from './qrcode.js'

// ---------- Language (follows the browser language; a switch is remembered in this browser; the login card has its own switch at the top right) ----------
const LANG_KEY = 'pp-admin-lang'
function initialLang() {
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (saved === 'zh' || saved === 'en') return saved
  } catch {}
  return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}
const state = {
  lang: initialLang(),
  me: null,
  serverName: '',
  notice: null, // one-line notice at the top {key, vars}
  dialog: null, // description of the current dialog, used to redraw it when the language changes
  popup: null, // 'lang' | 'me' | 'admin' | 'action'
  returnTo: null,
  timers: [],
}
function t(key, vars = {}) {
  const s = STRINGS[state.lang][key] ?? STRINGS.zh[key] ?? key
  return s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`)
}

// ---------- Helpers ----------
const ICONS = {
  brand:
    '<svg width="32" height="32" viewBox="0 0 120 120" role="img" aria-label="CouchShip"><defs><clipPath id="ttb"><rect width="120" height="120" rx="27"/></clipPath><linearGradient id="btb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFB266"/><stop offset="1" stop-color="#F59A45"/></linearGradient><linearGradient id="ctb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#EE7E22"/><stop offset="1" stop-color="#D9640F"/></linearGradient></defs><g clip-path="url(#ttb)"><rect width="120" height="120" fill="#FFFFFF"/><rect width="120" height="28" fill="url(#btb)"/><circle cx="19" cy="14" r="4.3" fill="#FF5F57" stroke="#000" stroke-opacity=".2" stroke-width=".9"/><circle cx="31" cy="14" r="4.3" fill="#FEBC2E" stroke="#000" stroke-opacity=".2" stroke-width=".9"/><circle cx="43" cy="14" r="4.3" fill="#28C840" stroke="#000" stroke-opacity=".2" stroke-width=".9"/><path d="M30 74 L51 95 L91 54" fill="none" stroke="url(#ctb)" stroke-width="19" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
  dash: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></svg>',
  user: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8.2" r="3.7"/><path d="M4.8 20.2c.7-3.8 3.6-5.9 7.2-5.9s6.5 2.1 7.2 5.9"/></svg>',
  list: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.8" cy="6.5" r="1.7"/><circle cx="5.8" cy="12" r="1.7"/><circle cx="5.8" cy="17.5" r="1.7"/><path d="M10.5 6.5H20.5M10.5 12H20.5M10.5 17.5H17"/></svg>',
  globe:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.5 3.9 5.5 3.9 9s-1.3 6.5-3.9 9c-2.6-2.5-3.9-5.5-3.9-9s1.3-6.5 3.9-9z"/></svg>',
  chev: '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>',
  check:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  back: '<svg width="12" height="20" viewBox="0 0 12 20" fill="none" stroke="#B4530C" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2L2 10l8 8"/></svg>',
  copy: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="3"/><path d="M15.5 8.5V6.5a2.5 2.5 0 0 0-2.5-2.5H6.5A2.5 2.5 0 0 0 4 6.5V13a2.5 2.5 0 0 0 2.5 2.5h2"/></svg>',
  info: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#E2701A" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1"/></svg>',
  eye: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
}

/** Create an element: h('div', {class: 'x', onclick}, 'text', child...). Strings are always text, never HTML. */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'html')
      el.innerHTML = v // used only for the fixed icons above
    else if (k === 'value') el.value = v
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of kids.flat())
    if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  return el
}
const icon = (name, cls) => h('span', { class: cls ?? 'gl', html: ICONS[name] })
const pad = (n) => String(n).padStart(2, '0')
const fmtDate = (iso) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const fmtMin = (iso) => {
  const d = new Date(iso)
  return `${fmtDate(iso)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const fmtSec = (iso) => `${fmtMin(iso)}:${pad(new Date(iso).getSeconds())}`
const fmtClock = (iso) => {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function ago(iso) {
  if (!iso) return '—'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return t('justNow')
  if (s < 3600) return t('minAgo', { n: Math.floor(s / 60) })
  if (s < 86400) return t('hAgo', { n: Math.floor(s / 3600) })
  if (s < 2 * 86400) return t('yesterday')
  return t('dAgo', { n: Math.floor(s / 86400) })
}
const providerName = (p) => t({ apple: 'providerApple', google: 'providerGoogle', email: 'providerEmail' }[p] ?? p)
const platformName = (p) =>
  ({ macos: t('platformMac'), ios: t('platformIos'), android: t('platformAndroid') })[p] ?? p ?? ''
const who = (w) => (w === 'user' ? t('whoUser') : w === 'cli' ? t('cli') : w === '-' ? '—' : w)
// Reasons for taking down, disabling, restoring and re-enabling: choose from a list only, no free text (records cannot be deleted, so a typed name would stay forever)
const WHY = {
  takedown: ['inappropriate', 'impersonation', 'scam', 'harassment', 'other'],
  release: ['fine', 'mistake', 'other'],
  nameOff: ['inappropriate', 'impersonation', 'scam', 'harassment', 'other'],
  nameOn: ['fine', 'mistake', 'other'],
}
const whyText = (action, reason) =>
  reason === 'mistake' ? t(action === 'made_page.released' ? 'why.mistakeReport' : 'why.mistakeOff') : t(`why.${reason}`)
function actionText(e) {
  const d = e.detail || {}
  const key = `act.${e.action}`
  if (e.action === 'account.limits_changed') return t(key, { pcs: d.pcs ?? 5, phones: d.phones ?? 5 })
  if (e.action === 'account.device_removed') return t(key, { id: e.device_id ?? '' })
  if (e.action.startsWith('made_page.') || e.action.startsWith('public_name.')) {
    const text = t(key, { id: d.page_id ?? '' })
    return d.reason ? t('actWithReason', { text, reason: whyText(e.action, d.reason) }) : text
  }
  if (e.action.startsWith('admin.')) return t(key, { name: d.username ?? '' })
  if (e.action.startsWith('peer.')) return t(key, { origin: d.origin ?? '', mode: d.mode ? t(`peersMode.${d.mode}`) : '' })
  return STRINGS[state.lang][key] ? t(key) : e.action
}

// ---------- API ----------
class ApiError extends Error {
  constructor(status, code, body) {
    super(code)
    this.status = status
    this.code = code
    this.body = body
  }
}
async function api(method, path, body) {
  const headers = { 'X-PP-Admin': '1' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let res
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'offline')
  }
  let data = null
  if (res.status !== 204) {
    try {
      data = await res.json()
    } catch {
      data = null
    }
  }
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error?.code ?? 'error', data)
    // Session expired: go back to the login page, and return to the same page after login
    if (
      res.status === 401 &&
      err.code === 'unauthenticated' &&
      path !== '/admin/api/login' &&
      path !== '/admin/api/me'
    ) {
      expire()
    }
    throw err
  }
  return data
}
function expire() {
  if (!state.me) return
  state.me = null
  state.returnTo = location.hash || '#/dashboard'
  state.notice = { key: 'expired' }
  state.dialog = null
  location.hash = '#/login'
  render()
}

// ---------- Frame ----------
const root = () => document.getElementById('app')
function closePopups(e) {
  if (state.popup && !e.target.closest('.relative')) {
    state.popup = null
    render()
  }
}
document.addEventListener('click', closePopups)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (state.popup || state.dialog)) {
    state.popup = null
    state.dialog = null
    render()
  }
})

function langSwitch() {
  const open = state.popup === 'lang'
  return h(
    'div',
    { class: 'relative' },
    h(
      'button',
      {
        class: 'me lang',
        'aria-haspopup': 'listbox',
        'aria-expanded': String(open),
        'aria-label': t('language'),
        'data-test': 'lang',
        onclick: () => {
          state.popup = open ? null : 'lang'
          render()
        },
      },
      icon('globe'),
      STRINGS[state.lang].langName,
      h('span', { class: 'gl', html: ICONS.chev }),
    ),
    open &&
      h(
        'div',
        { class: 'pop', role: 'listbox' },
        ...['zh', 'en'].map((l) =>
          h(
            'button',
            {
              class: state.lang === l ? 'item on' : 'item',
              role: 'option',
              'aria-selected': String(state.lang === l),
              'data-test': `lang-${l}`,
              onclick: () => setLang(l),
            },
            STRINGS[l].langName,
            state.lang === l && h('span', { class: 'gl', html: ICONS.check }),
          ),
        ),
      ),
  )
}
function setLang(l) {
  state.lang = l
  state.popup = null
  try {
    localStorage.setItem(LANG_KEY, l)
  } catch {}
  render()
}

function topbar(active) {
  const nav = [
    ['#/dashboard', 'dash', 'navDashboard', 'dashboard'],
    ['#/accounts', 'user', 'navAccounts', 'accounts'],
    ['#/ids', 'list', 'navIds', 'ids'],
    ['#/peers', 'globe', 'navPeers', 'peers'],
    ['#/audit', 'list', 'navAudit', 'audit'],
    ['#/invite', 'user', 'navInvite', 'invite'],
  ]
  const meOpen = state.popup === 'me'
  return h(
    'header',
    { class: 'top' },
    h('div', { class: 'brand' }, h('span', { class: 'brandmark', html: ICONS.brand }), h('span', {}, t('admin'))),
    h(
      'nav',
      { class: 'nav', 'aria-label': t('nav') },
      ...nav.map(([href, ic, key, id]) =>
        h(
          'a',
          { href, class: active === id ? 'on' : null, 'aria-current': active === id ? 'page' : null },
          h('span', { class: 'gl', html: ICONS[ic] }),
          h('span', {}, t(key)),
        ),
      ),
    ),
    h(
      'div',
      { class: 'tr' },
      state.serverName && h('span', { class: 'srv' }, state.serverName),
      langSwitch(),
      h(
        'div',
        { class: 'relative' },
        h(
          'button',
          {
            class: 'me',
            'aria-haspopup': 'menu',
            'aria-expanded': String(meOpen),
            'data-test': 'me',
            onclick: () => {
              state.popup = meOpen ? null : 'me'
              render()
            },
          },
          h('span', { class: 'av', html: ICONS.user }),
          state.me?.username ?? '',
          h('span', { class: 'gl', html: ICONS.chev }),
        ),
        meOpen &&
          h(
            'div',
            { class: 'pop', role: 'menu' },
            h(
              'button',
              {
                class: 'item',
                role: 'menuitem',
                'data-test': 'change-password',
                onclick: () => {
                  state.popup = null
                  openDialog({ kind: 'password' })
                },
              },
              t('changePassword'),
            ),
            h('button', { class: 'item', role: 'menuitem', 'data-test': 'sign-out', onclick: signOut }, t('signOut')),
          ),
      ),
    ),
  )
}
async function signOut() {
  state.popup = null
  try {
    await api('POST', '/admin/api/logout')
  } catch {}
  state.me = null
  state.notice = null
  location.hash = '#/login'
  render()
}
function noticeBar() {
  if (!state.notice) return null
  return h(
    'div',
    { class: 'note top', role: 'status', 'data-test': 'notice' },
    h('span', { class: 'gl', html: ICONS.info }),
    h('span', {}, t(state.notice.key, state.notice.vars)),
  )
}

// ---------- Routing ----------
let view = null // the current page object {render(): Node, destroy?()}
function route() {
  const hash = location.hash || '#/dashboard'
  const [, page, arg] = hash.match(/^#\/([a-z]+)(?:\/(.+))?/) ?? []
  return { page: page || 'dashboard', arg: arg ? decodeURIComponent(arg) : null }
}
function clearTimers() {
  for (const id of state.timers) clearInterval(id)
  state.timers = []
}
window.addEventListener('hashchange', () => {
  clearTimers()
  view = null
  state.dialog = null
  state.popup = null
  render()
})

// Redraw the whole page when the language changes or a dialog opens or closes, putting back whatever was typed into the inputs
function render() {
  const keep = {}
  for (const el of document.querySelectorAll('input[id], textarea[id]'))
    keep[el.id] = { value: el.value, focus: document.activeElement === el }
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en'
  document.title = t('appTitle')
  const r = route()
  const app = root()
  app.replaceChildren(renderPage(r))
  if (state.dialog) app.append(renderDialog())
  for (const [id, v] of Object.entries(keep)) {
    const el = document.getElementById(id)
    if (el && el.value === '') el.value = v.value
    if (el && v.focus) el.focus()
  }
}

function renderPage(r) {
  if (!state.me || r.page === 'login') return loginPage()
  const pages = {
    dashboard: dashboardPage,
    accounts: accountsPage,
    account: accountPage,
    audit: auditPage,
    ids: idsPage,
    peers: peersPage,
    invite: invitePage,
  }
  const make = pages[r.page] ?? dashboardPage
  if (!view || view.key !== `${r.page}/${r.arg}`) {
    clearTimers()
    view = make(r.arg)
    view.key = `${r.page}/${r.arg}`
  }
  const active = r.page === 'account' ? 'accounts' : r.page in pages ? r.page : 'dashboard'
  return h('div', { class: 'pg' }, h('div', { class: 'wrap' }, topbar(active), noticeBar(), view.render()))
}

// ---------- Login ----------
// step: null = enter username and password; 'setup' = bind an authenticator; 'codes' = save recovery codes; 'totp' = enter a verification code; 'recovery' = use a recovery code
const login = {
  setup: null,
  error: null,
  busy: false,
  show: false,
  step: null,
  secret: null,
  uri: null,
  codes: null,
  left: null,
}
function loginPage() {
  if (login.setup === null) {
    login.setup = 'loading'
    api('GET', '/admin/api/setup')
      .then((r) => {
        login.setup = r.has_admin ? 'ok' : 'none'
        render()
      })
      .catch(() => {
        login.setup = 'ok'
        login.error = 'offline'
        render()
      })
  }
  const head = h(
    'div',
    { class: 'login-head' },
    h('span', { class: 'brandmark lg', html: ICONS.brand.replace('width="32" height="32"', 'width="64" height="64"') }),
    h('h1', {}, t('appTitle')),
    state.serverName && h('p', { class: 'sub' }, t('server', { name: state.serverName })),
  )
  let body
  if (login.step) {
    body = twoFactorBody()
  } else if (login.setup === 'none') {
    const cmd = `couchship-admin create ${t('yourUsername')}`
    body = [
      h('h2', {}, t('noAdminTitle')),
      h('p', { class: 'sub' }, t('noAdminBody')),
      h('div', { class: 'cmd' }, h('code', { 'data-test': 'setup-cmd' }, cmd), copyButton(cmd)),
    ]
  } else {
    body = [
      h(
        'form',
        { onsubmit: submitLogin, novalidate: true },
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'u' }, t('username')),
          h('input', { id: 'u', class: 'in', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false' }),
        ),
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'p' }, t('password')),
          h(
            'div',
            { class: 'inbox' },
            h('input', {
              id: 'p',
              class: 'in',
              type: login.show ? 'text' : 'password',
              autocomplete: 'current-password',
            }),
            h(
              'button',
              {
                type: 'button',
                class: 'btn s sec',
                'aria-pressed': String(login.show),
                'data-test': 'show',
                onclick: () => {
                  login.show = !login.show
                  render()
                },
              },
              h('span', { class: 'gl', html: ICONS.eye }),
              t(login.show ? 'hide' : 'show'),
            ),
          ),
        ),
        login.error && h('p', { class: 'err', role: 'alert', 'data-test': 'login-error' }, t(login.error)),
        h(
          'button',
          { type: 'submit', class: 'btn pri full mt4', disabled: login.busy, 'data-test': 'sign-in' },
          t('signIn'),
        ),
      ),
    ]
  }
  return h(
    'div',
    { class: 'pg' },
    h(
      'div',
      { class: 'wrap' },
      h('div', { class: 'langbar' }, langSwitch()),
      noticeBar(),
      h(
        'div',
        { class: 'login' },
        h('div', { class: 'card login-card' }, head, ...body),
        login.setup !== 'none' && !login.step && h('p', { class: 'hint center' }, t('loginFoot')),
      ),
    ),
  )
}

// ---------- Two-step verification ----------
function qrSvg(text) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const n = qr.getModuleCount()
  const m = 4 // margin around the QR code
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', `0 0 ${n + 2 * m} ${n + 2 * m}`)
  svg.setAttribute('width', '200')
  svg.setAttribute('height', '200')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', t('tfaSetupTitle'))
  svg.setAttribute('shape-rendering', 'crispEdges')
  const bg = document.createElementNS(ns, 'rect')
  bg.setAttribute('width', String(n + 2 * m))
  bg.setAttribute('height', String(n + 2 * m))
  bg.setAttribute('fill', '#FFFFFF')
  svg.append(bg)
  let d = ''
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', d)
  path.setAttribute('fill', '#1D1C1A')
  svg.append(path)
  return svg
}
const groupKey = (k) => k.replace(/(.{4})(?=.)/g, '$1 ')
function resetLogin() {
  Object.assign(login, {
    step: null,
    secret: null,
    uri: null,
    codes: null,
    left: null,
    error: null,
    busy: false,
    loading: false,
  })
}
async function otherAccount() {
  try {
    await api('POST', '/admin/api/logout')
  } catch {}
  resetLogin()
  render()
}
function tfaFail(err, wrongKey) {
  login.busy = false
  if (err.status === 429) {
    resetLogin()
    login.error = 'tfaLocked'
  } else if (err.status === 401 && err.code === 'unauthenticated') {
    resetLogin()
    state.notice = { key: 'tfaExpired' }
  } else if (err.status === 401) login.error = wrongKey
  else login.error = 'offline'
  render()
}
async function loadSetup() {
  try {
    const r = await api('POST', '/admin/api/2fa/setup')
    login.secret = r.secret
    login.uri = r.otpauth_uri
  } catch (err) {
    login.loading = false
    tfaFail(err, 'tfaWrongSetup')
    return
  }
  login.loading = false
  render()
}
async function finishLogin() {
  state.me = await api('GET', '/admin/api/me')
  const left = login.left
  resetLogin()
  login.show = false
  state.notice = left == null ? null : { key: left <= 3 ? 'tfaLeftLow' : 'tfaLeft', vars: { n: left } }
  const to = state.returnTo && state.returnTo !== '#/login' ? state.returnTo : '#/dashboard'
  state.returnTo = null
  view = null
  if (location.hash === to) render()
  else location.hash = to
}
function codeInput(id, label, opts = {}) {
  return h(
    'div',
    { class: 'fld' },
    h('label', { for: id }, label),
    h('input', {
      id,
      class: 'in mono',
      autocomplete: opts.otp ? 'one-time-code' : 'off',
      inputmode: opts.otp ? 'numeric' : null,
      maxlength: opts.otp ? '6' : '9',
      autocapitalize: 'off',
      spellcheck: 'false',
    }),
  )
}
function twoFactorBody() {
  const err = login.error && h('p', { class: 'err', role: 'alert', 'data-test': 'tfa-error' }, t(login.error))
  const other = h(
    'button',
    { type: 'button', class: 'linkbtn center', 'data-test': 'tfa-other', onclick: otherAccount },
    t('tfaOtherAccount'),
  )
  if (login.step === 'setup') {
    if (!login.secret && !login.loading) {
      login.loading = true
      loadSetup()
    }
    const submit = async (e) => {
      e.preventDefault()
      login.busy = true
      login.error = null
      try {
        const r = await api('POST', '/admin/api/2fa/enable', { code: document.getElementById('tfa-code').value.trim() })
        login.codes = r.recovery_codes
        login.step = 'codes'
        login.busy = false
        render()
      } catch (err) {
        tfaFail(err, 'tfaWrongSetup')
        const el = document.getElementById('tfa-code')
        if (el) el.value = ''
      }
    }
    return [
      h('h2', {}, t('tfaSetupTitle')),
      h('p', { class: 'sub' }, t('tfaSetupBody')),
      login.uri
        ? h('div', { class: 'qr', 'data-test': 'tfa-qr' }, qrSvg(login.uri))
        : h('div', { class: 'qr loading' }, '…'),
      login.secret &&
        h(
          'div',
          { class: 'fld' },
          h('p', { class: 'hint' }, t('tfaManual')),
          h(
            'div',
            { class: 'cmd' },
            h('code', { 'data-test': 'tfa-secret' }, groupKey(login.secret)),
            copyButton(login.secret),
          ),
        ),
      h(
        'form',
        { onsubmit: submit, novalidate: true },
        codeInput('tfa-code', t('tfaCode'), { otp: true }),
        err,
        h(
          'button',
          { type: 'submit', class: 'btn pri full', disabled: login.busy || !login.secret, 'data-test': 'tfa-enable' },
          t('tfaEnable'),
        ),
      ),
      other,
    ]
  }
  if (login.step === 'codes') {
    const text = login.codes.join('\n')
    const download = () => {
      const a = h('a', {
        href: URL.createObjectURL(new Blob([`CouchShip ${state.serverName || ''}\n${text}\n`], { type: 'text/plain' })),
        download: 'couchship-admin-recovery-codes.txt',
      })
      document.body.append(a)
      a.click()
      a.remove()
    }
    return [
      h('h2', {}, t('tfaSaveTitle')),
      h('p', { class: 'sub' }, t('tfaSaveBody')),
      h('div', { class: 'codes mono', 'data-test': 'tfa-codes' }, ...login.codes.map((c) => h('span', {}, c))),
      h(
        'div',
        { class: 'row' },
        copyButton(text),
        h('button', { type: 'button', class: 'btn xs sec', onclick: download }, t('tfaDownload')),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'btn pri full',
          'data-test': 'tfa-saved',
          onclick: () =>
            finishLogin().catch(() => {
              login.error = 'offline'
              render()
            }),
        },
        t('tfaSaved'),
      ),
    ]
  }
  const recovery = login.step === 'recovery'
  const submit = async (e) => {
    e.preventDefault()
    login.busy = true
    login.error = null
    const v = document.getElementById('tfa-code').value.trim().toLowerCase()
    try {
      const r = await api('POST', '/admin/api/2fa/verify', recovery ? { recovery_code: v } : { code: v })
      login.left = recovery ? (r?.recovery_left ?? null) : null
      await finishLogin()
    } catch (err) {
      tfaFail(err, recovery ? 'tfaWrongRecovery' : 'tfaWrong')
      const el = document.getElementById('tfa-code')
      if (el) el.value = ''
    }
  }
  return [
    h('h2', {}, t(recovery ? 'tfaRecoveryTitle' : 'tfaTitle')),
    h('p', { class: 'sub' }, t(recovery ? 'tfaRecoveryBody' : 'tfaBody')),
    h(
      'form',
      { onsubmit: submit, novalidate: true },
      codeInput('tfa-code', t(recovery ? 'tfaRecoveryCode' : 'tfaCode'), { otp: !recovery }),
      err,
      h(
        'button',
        { type: 'submit', class: 'btn pri full', disabled: login.busy, 'data-test': 'tfa-submit' },
        t('signIn'),
      ),
    ),
    h(
      'div',
      { class: 'row center' },
      h(
        'button',
        {
          type: 'button',
          class: 'linkbtn',
          'data-test': 'tfa-switch',
          onclick: () => {
            login.step = recovery ? 'totp' : 'recovery'
            login.error = null
            render()
          },
        },
        t(recovery ? 'tfaUseCode' : 'tfaUseRecovery'),
      ),
      other,
    ),
  ]
}
async function submitLogin(e) {
  e.preventDefault()
  const u = document.getElementById('u').value.trim()
  const p = document.getElementById('p')
  login.busy = true
  login.error = null
  try {
    // A correct password is only the first step: next, bind an authenticator or enter a verification code
    const r = await api('POST', '/admin/api/login', { username: u, password: p.value })
    state.notice = null
    login.busy = false
    login.step = r?.next === 'totp_setup' ? 'setup' : 'totp'
    render()
  } catch (err) {
    login.busy = false
    login.error = err.status === 429 ? 'tooMany' : err.status === 0 || err.status >= 500 ? 'offline' : 'loginFailed'
    p.value = ''
    render()
    document.getElementById('p').value = ''
  }
}
function copyButton(text) {
  const b = h(
    'button',
    { class: 'btn xs sec', type: 'button', 'data-test': 'copy' },
    h('span', { class: 'gl', html: ICONS.copy }),
    t('copy'),
  )
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {}
    b.className = 'btn xs ok'
    b.replaceChildren(h('span', { class: 'gl', html: ICONS.check }), t('copied'))
  })
  return b
}

// ---------- Dashboard ----------
function dashboardPage() {
  const s = { data: null, error: false }
  const load = () =>
    api('GET', '/admin/api/stats')
      .then((d) => {
        s.data = d
        s.error = false
        render()
      })
      .catch((e) => {
        if (e.status !== 401) {
          s.error = true
          render()
        }
      })
  load()
  state.timers.push(setInterval(load, 30_000))
  return {
    render: () => {
      const n = (v) => (s.error || !s.data ? '—' : String(v))
      return h(
        'div',
        { class: 'wrap' },
        h(
          'div',
          { class: 'hd' },
          h('h1', {}, t('dashTitle')),
          s.error
            ? h('span', { class: 'err', 'data-test': 'stats-error' }, t('statError'))
            : s.data && h('span', { class: 'hint' }, t('updated', { time: fmtClock(s.data.at) })),
        ),
        h(
          'div',
          { class: 'stats' },
          h(
            'section',
            { class: 'card stat' },
            h('h2', {}, t('statAccounts')),
            h('div', { class: 'big', 'data-test': 'accounts-total' }, n(s.data?.accounts_total)),
            h('p', { class: 'hint' }, t('statAccountsSub')),
            s.data && !s.error && s.data.accounts_total === 0 && h('p', { class: 'hint' }, t('statZero')),
          ),
          h(
            'section',
            { class: 'card stat' },
            h('h2', {}, t('statPcs')),
            h('div', { class: 'big', 'data-test': 'pcs-online' }, n(s.data?.pcs_online)),
            h('p', { class: 'hint' }, t('statPcsSub')),
          ),
        ),
        // three totals that do not identify anyone
        h('h2', { class: 'mt8' }, t('todayUtc')),
        h(
          'div',
          { class: 'stats three' },
          ...[
            ['statPairings', 'pairings'],
            ['statActive', 'active_accounts'],
            ['statPushes', 'pushes'],
          ].map(([k, f]) =>
            h(
              'section',
              { class: 'card stat' },
              h('h2', {}, t(k)),
              h('div', { class: 'big', 'data-test': `today-${f}` }, n(s.data?.today?.[f])),
              h('p', { class: 'hint' }, t('yesterdayN', { n: n(s.data?.days?.[1]?.[f]) })),
            ),
          ),
        ),
        s.data &&
          !s.error &&
          h(
            'section',
            { class: 'card' },
            h('h3', {}, t('last7')),
            h(
              'div',
              { class: 'tablewrap' },
              h(
                'table',
                { class: 'tbl', 'data-test': 'days' },
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    h('th', {}, t('colDate')),
                    h('th', {}, t('statPairings')),
                    h('th', {}, t('statActive')),
                    h('th', {}, t('statPushes')),
                  ),
                ),
                h(
                  'tbody',
                  {},
                  ...s.data.days.map((d) =>
                    h(
                      'tr',
                      {},
                      h('td', { class: 'mono' }, d.day),
                      h('td', {}, String(d.pairings)),
                      h('td', {}, String(d.active_accounts)),
                      h('td', {}, String(d.pushes)),
                    ),
                  ),
                ),
              ),
            ),
          ),
        s.data && !s.error && relayCard(s.data.relay),
      )
    },
  }
}
function relayCard(r) {
  if (!r) return null
  const st =
    r.mode !== 'relay'
      ? ['off', 'relayOff']
      : ({ ok: ['ok', 'relayOk'], limited: ['warn', 'relayLimited'], blocked: ['bad', 'relayBlocked'] }[r.state] ?? [
          'off',
          'relayUnknown',
        ])
  let right
  if (r.mode === 'relay') {
    const pct = r.daily_limit ? Math.min(100, Math.round(((r.used_today ?? 0) / r.daily_limit) * 100)) : 0
    right = h(
      'div',
      { class: 'relay-r' },
      h(
        'p',
        { class: 'idrow' },
        t('relayId'),
        h('span', { class: 'mono', 'data-test': 'relay-id' }, r.server_id),
        copyButton(r.server_id),
      ),
      h(
        'p',
        { 'data-test': 'relay-used' },
        r.used_today == null ? t('relayUsedUnknown') : t('relayUsed', { used: r.used_today, limit: r.daily_limit }),
      ),
      h('progress', { max: '100', value: String(pct), 'aria-label': t('relayTitle') }),
      r.url && h('p', { class: 'hint' }, t('relayUrl', { url: r.url })),
    )
  } else right = h('div', { class: 'relay-r' }, h('p', {}, t(r.mode === 'apns' ? 'relayApns' : 'relayNone')))
  return h(
    'section',
    { class: 'card relay', 'data-test': 'relay' },
    h('h2', {}, t('relayTitle')),
    h(
      'div',
      { class: 'relay-row' },
      h('p', { class: 'relay-l' }, h('span', { class: `sdot ${st[0]}` }), t(st[1])),
      right,
    ),
  )
}

// ---------- Invite members ----------
function inviteText(d, lang) {
  const dl = d.downloads
  const m = d.login_methods.filter((x) => x !== 'email')
  if (lang === 'zh') {
    const how = m.length
      ? `再用 ${[...m.map((x) => ({ apple: 'Apple', google: 'Google' })[x]), '邮箱'].join('、').replace(/、邮箱$/, ' 或邮箱')}登录`  // zh-ok: Chinese invite template
      : '再用邮箱登录'  // zh-ok: Chinese invite template
    if (d.official)
      return `我们用 CouchShip。手机和 Mac 都装上 CouchShip（iPhone ${dl.ios}，安卓 ${dl.android}，Mac ${dl.mac}），Mac 上装好 Claude Code，打开 Mac 上的 CouchShip，用手机登录后扫它出的码就行。`  // zh-ok: Chinese invite template
    return `我们用自己的 CouchShip 服务器「${d.server_name}」。照下面三步连上：\n\n1. 装三样\n   - 手机：CouchShip（iPhone ${dl.ios}，安卓 ${dl.android}）\n   - Mac：CouchShip（${dl.mac}）\n   - Mac：Claude Code（已经装了就不用）\n\n2. 电脑上填地址\n   Mac 上打开 CouchShip，选「用自己的服务器」，填：\n   ${d.server_url}\n\n3. 手机扫码\n   手机打开 CouchShip，登录页点「用自己的服务器」，扫电脑上 CouchShip 第 3 步出的码，${how}。\n\n想换回官方服务器：电脑上「设置 › 设备 › 换服务器」选官方；手机退出登录后，在登录页点「换回官方服务器」。`  // zh-ok: Chinese invite template
  }
  const how = m.length
    ? `then sign in with ${[...m.map((x) => ({ apple: 'Apple', google: 'Google' })[x]), 'email'].join(', ').replace(/, email$/, ' or email')}`
    : 'then sign in with email'
  if (d.official)
    return `We use CouchShip. Install CouchShip on your phone (iPhone ${dl.ios}, Android ${dl.android}) and your Mac (${dl.mac}), install Claude Code on the Mac, open CouchShip on the Mac, sign in on your phone and scan the code it shows.`
  return `We run our own CouchShip server, "${d.server_name}". Three steps to connect:\n\n1. Install three things\n   - Phone: CouchShip (iPhone ${dl.ios}, Android ${dl.android})\n   - Mac: CouchShip (${dl.mac})\n   - Mac: Claude Code (skip if you already have it)\n\n2. Enter the server address on your Mac\n   Open CouchShip on your Mac, choose "Use My Own Server", and enter:\n   ${d.server_url}\n\n3. Scan the code with your phone\n   Open CouchShip on your phone, tap "Use My Own Server" on the sign-in screen, scan the code CouchShip shows in step 3 on your Mac, ${how}.\n\nTo switch back to the official server: on your Mac, go to Settings › Devices › Change Server and pick the official one; on your phone, sign out and tap "Switch back to the official server" on the sign-in screen.`
}
function invitePage() {
  const s = { d: null, error: false, lang: null }
  const load = () =>
    api('GET', '/admin/api/invite')
      .then((d) => {
        s.d = d
        s.error = false
        render()
      })
      .catch((e) => {
        if (e.status !== 401) {
          s.error = true
          render()
        }
      })
  load()
  return {
    render: () => {
      const lang = s.lang ?? state.lang
      if (s.error)
        return h(
          'div',
          { class: 'wrap' },
          h('h1', {}, t('inviteTitle')),
          h(
            'section',
            { class: 'card' },
            h(
              'div',
              { class: 'empty' },
              h('p', {}, t('inviteError')),
              h('button', { class: 'btn s sec', onclick: load }, t('retry')),
            ),
          ),
        )
      if (!s.d) return h('div', { class: 'wrap' }, h('h1', {}, t('inviteTitle')), h('div', { class: 'loading' }, '…'))
      const d = s.d
      const text = inviteText(d, lang)
      const step = (n, k, body, extra) =>
        h(
          'div',
          { class: 'step' },
          h('span', { class: 'num' }, String(n)),
          h('div', {}, h('h3', {}, t(k)), h('p', {}, t(body)), extra),
        )
      return h(
        'div',
        { class: 'wrap' },
        h('div', { class: 'hd' }, h('h1', {}, t('inviteTitle'))),
        h('p', { class: 'sub' }, t(d.official ? 'inviteOfficial' : 'inviteBody')),
        h(
          'section',
          { class: 'card p28' },
          h('h2', {}, t('inviteAddr')),
          h(
            'div',
            { class: 'idrow' },
            h('span', { class: 'mono big-url', 'data-test': 'invite-url' }, d.server_url),
            copyButton(d.server_url),
          ),
          h('p', { class: 'hint' }, t('inviteServerName', { name: d.server_name })),
        ),
        h(
          'section',
          { class: 'card p28' },
          h(
            'div',
            { class: 'titlerow spread' },
            h('h2', {}, t('inviteText')),
            h(
              'div',
              { class: 'row' },
              copyButton(text),
              h(
                'button',
                {
                  class: 'btn xs sec',
                  'data-test': 'invite-lang',
                  onclick: () => {
                    s.lang = lang === 'zh' ? 'en' : 'zh'
                    render()
                  },
                },
                t(lang === 'zh' ? 'inviteToEn' : 'inviteToZh'),
              ),
            ),
          ),
          h(
            'textarea',
            {
              class: 'in invite-text',
              readonly: true,
              rows: '18',
              'data-test': 'invite-text',
              'aria-label': t('inviteText'),
            },
            text,
          ),
        ),
        h(
          'section',
          { class: 'card p28 steps' },
          step(
            1,
            'inviteStep1',
            'inviteS1',
            h(
              'p',
              { class: 'hint' },
              `iPhone ${d.downloads.ios} · Android ${d.downloads.android} · Mac ${d.downloads.mac}`,
            ),
          ),
          !d.official && step(2, 'inviteStep2', 'inviteS2'),
          !d.official && step(3, 'inviteStep3', 'inviteS3'),
        ),
        !d.official &&
          h('section', { class: 'card back-official' }, h('h3', {}, t('inviteBack')), h('p', {}, t('inviteBackBody'))),
      )
    },
  }
}

// ---------- Accounts ----------
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const NAME_OK = /^[a-z0-9][a-z0-9._-]{4,28}[a-z0-9]$/i
/** What was typed: an id and URL are recognised even when a whole line or sentence is pasted in. Returns null if nothing is recognised */
function readQuery(raw) {
  const page = /pg_[a-f0-9]{24}/i.exec(raw)?.[0] ?? /(?:\/p\/|^)([a-f0-9]{32})(?![a-f0-9])/i.exec(raw)?.[1]
  if (page) return { kind: 'page', q: page.toLowerCase() }
  // The chat page URL is handed to the server unchanged to look up the name
  const link = /\/u\/[a-z0-9._-]+/i.exec(raw)
  if (link) return { kind: 'name', q: link[0] }
  if (/rpt_[a-f0-9]{24}/i.test(raw)) return null
  const id = /(?:^|[^a-z0-9])([ad]_[a-f0-9]{24})(?![a-f0-9])/i.exec(raw)?.[1]
  if (id) return { kind: 'id', q: id.toLowerCase() }
  if (EMAIL_OK.test(raw)) return { kind: 'email', q: raw }
  if (NAME_OK.test(raw)) return { kind: 'name', q: raw }
  return null
}
function accountsPage() {
  const s = {
    q: '',
    typed: '', // text in the box: kept as typed when nothing is recognised, so it can be edited
    kind: null,
    status: '',
    items: null,
    page: null, // when looking for a page made by the clone: the page found; false if not found
    next: null,
    error: false,
    bad: null,
    searched: false,
    loading: false,
  }
  const loadPage = async () => {
    const q = s.q
    s.page = null
    s.error = false
    render()
    try {
      const p = await api('GET', `/admin/api/made-pages/${q}`)
      if (s.q !== q) return
      s.page = p
      s.typed = p.id
    } catch (e) {
      if (e.status === 401 || s.q !== q) return
      if (e.status === 404) s.page = false
      else s.error = true
    }
    render()
  }
  const load = async (more = false) => {
    if (s.kind === 'page') return loadPage()
    s.loading = true
    const p = new URLSearchParams()
    if (s.q) p.set('q', s.q)
    if (s.status) p.set('status', s.status)
    if (more && s.next) p.set('cursor', s.next)
    try {
      const r = await api('GET', `/admin/api/accounts${p.size ? `?${p}` : ''}`)
      s.items = more ? [...s.items, ...r.items] : r.items
      s.next = r.next_cursor
      s.error = false
    } catch (e) {
      if (e.status === 401) return
      s.error = true
    }
    s.loading = false
    render()
  }
  load()
  const doSearch = (e) => {
    e?.preventDefault()
    const raw = document.getElementById('q').value.trim()
    const found = raw ? readQuery(raw) : { kind: null, q: '' }
    if (!found) {
      s.bad = /rpt_[a-f0-9]{24}/i.test(raw) ? 'badReportId' : 'badQuery'
      s.typed = raw
      // Clear the page found last time: leaving it around makes it easy to take down the wrong one
      if (s.kind === 'page') s.page = undefined
      render()
      return
    }
    s.bad = null
    s.q = s.typed = found.q
    s.kind = found.kind
    s.searched = !!raw
    state.notice = null
    load()
  }
  const chip = (val, key) =>
    h(
      'button',
      {
        class: s.status === val ? 'chip on' : 'chip',
        'aria-pressed': String(s.status === val),
        'data-test': `filter-${val || 'all'}`,
        onclick: () => {
          s.status = val
          load()
        },
      },
      t(key),
    )
  const devicesText = (x) =>
    state.lang === 'en'
      ? t('deviceCounts', {
          pcs: countNoun('en', x.pcs, 'computer', 'computers'),
          phones: countNoun('en', x.phones, 'phone', 'phones'),
        })
      : t('deviceCounts', { pcs: x.pcs, phones: x.phones })
  return {
    render: () => {
      let body
      if (s.error)
        body = h(
          'div',
          { class: 'empty' },
          h('p', {}, t(s.kind === 'page' ? 'pageError' : 'accountsError')),
          h('button', { class: 'btn s sec', onclick: () => load() }, t('retry')),
        )
      else if (s.kind === 'page')
        body =
          s.page === undefined
            ? null
            : s.page === null
              ? h('div', { class: 'loading' }, '…')
              : s.page
                ? madePage(s.page, (p) => {
                    if (p) s.page = p
                    else loadPage()
                  })
                : h('div', { class: 'empty', 'data-test': 'page-empty' }, h('p', {}, t('pageNotFound')))
      else if (!s.items) body = h('div', { class: 'loading' }, '…')
      else if (s.items.length === 0)
        body = h(
          'div',
          { class: 'empty', 'data-test': 'accounts-empty' },
          h('div', { class: 'ic', html: ICONS.user }),
          h('p', {}, s.searched ? t(s.kind === 'name' ? 'nameNotFound' : 'notFound') : t('noAccounts')),
        )
      else
        body = h(
          'div',
          { class: 'scroll' },
          h(
            'table',
            { class: 't', 'data-test': 'accounts-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                ...['colEmail', 'colProviders', 'colDevices', 'colCreated', 'colLastActive', 'colStatus'].map((k) =>
                  h('th', {}, t(k)),
                ),
              ),
            ),
            h(
              'tbody',
              {},
              ...s.items.map((x) =>
                h(
                  'tr',
                  {
                    class: 'rowlink',
                    'data-test': 'account-row',
                    tabindex: '0',
                    onclick: () => {
                      location.hash = `#/account/${x.id}`
                    },
                    onkeydown: (e) => {
                      if (e.key === 'Enter') location.hash = `#/account/${x.id}`
                    },
                  },
                  h('td', {}, h('a', { href: `#/account/${x.id}` }, x.email ?? t('noEmail'))),
                  h('td', {}, x.providers.map(providerName).join(t('listJoin'))),
                  h('td', {}, devicesText(x)),
                  h('td', { class: 'mute' }, fmtDate(x.created_at)),
                  h('td', { class: 'mute' }, ago(x.last_active_at)),
                  h('td', {}, x.status === 'disabled' ? h('span', { class: 'tag' }, t('disabledTag')) : ''),
                ),
              ),
            ),
          ),
        )
      return h(
        'div',
        { class: 'wrap' },
        h('div', { class: 'hd' }, h('h1', {}, t('accountsTitle'))),
        h(
          'section',
          { class: 'card' },
          h(
            'form',
            { class: 'searchrow', onsubmit: doSearch, novalidate: true },
            h(
              'div',
              { class: 'fld' },
              h('label', { class: 'sr', for: 'q' }, t('searchPlaceholder')),
              h(
                'div',
                { class: s.bad ? 'inbox bad' : 'inbox' },
                h('input', {
                  id: 'q',
                  class: 'in',
                  type: 'search',
                  placeholder: t('searchPlaceholder'),
                  autocomplete: 'off',
                  spellcheck: 'false',
                  value: s.typed,
                }),
                s.typed &&
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'clear',
                      'aria-label': t('clearSearch'),
                      onclick: () => {
                        document.getElementById('q').value = ''
                        s.q = s.typed = ''
                        s.kind = null
                        s.searched = false
                        s.bad = null
                        load()
                      },
                    },
                    '×',
                  ),
              ),
              s.bad
                ? h('p', { class: 'err', 'data-test': 'bad-query' }, t(s.bad))
                : h('p', { class: 'hint' }, t('searchHint')),
            ),
            h('button', { type: 'submit', class: 'btn pri', 'data-test': 'search' }, t('search')),
          ),
          s.kind !== 'page' &&
            h(
              'div',
              { class: 'filters' },
              chip('', 'filterAll'),
              chip('active', 'filterActive'),
              chip('disabled', 'filterDisabled'),
            ),
          body,
          s.kind !== 'page' &&
            s.next &&
            h(
              'div',
              { class: 'foot' },
              h('button', { class: 'btn s sec', 'data-test': 'next-page', onclick: () => load(true) }, t('nextPage')),
            ),
        ),
      )
    },
  }
}

/** The page found from the id in an abuse report (a mini game, web page or intro page made by the clone). changed(p): swap in the new state after an action; without it, fetch again */
function madePage(p, changed) {
  const live = p.state === 'live'
  const now = live && p.held ? 'pageHeld' : live && p.paused ? 'pagePaused' : `pageState.${p.state}`
  const act = (kind) => () => openDialog({ kind, page: p, reload: changed })
  const kv = (k, ...v) => h('div', {}, h('span', {}, t(k)), h('b', {}, ...v))
  return h(
    'div',
    { class: 'made', 'data-test': 'made-page' },
    h('h2', {}, p.title),
    h(
      'p',
      { class: 'now', 'data-test': 'page-state' },
      h('span', { class: `sdot ${!live ? '' : p.held || p.paused ? 'warn' : 'ok'}` }),
      t(now),
    ),
    !p.synced && h('p', { class: 'hint', 'data-test': 'page-unsynced' }, t('pageUnsynced')),
    p.taken_down_by &&
      h(
        'p',
        { class: 'hint' },
        t('pageTakenBy', {
          time: fmtMin(p.taken_down_at),
          admin: who(p.taken_down_by),
          reason: whyText('made_page.taken_down', p.taken_down_reason),
        }),
      ),
    h(
      'div',
      { class: 'kv' },
      kv('pageId', h('span', { class: 'mono' }, p.id)),
      kv('pageOwner', h('a', { href: `#/account/${p.owner_account}`, class: 'mono' }, p.owner_account)),
      kv('pageMade', fmtMin(p.created_at)),
      live && kv('pageUntil', fmtMin(p.expires_at)),
    ),
    live &&
      h(
        'div',
        { class: 'row' },
        p.url &&
          h(
            'a',
            { class: 'btn sec', href: p.url, target: '_blank', rel: 'noopener noreferrer', 'data-test': 'open-page' },
            t('pageOpen'),
          ),
        p.held && h('button', { class: 'btn sec', 'data-test': 'release', onclick: act('release') }, t('releaseBtn')),
        h('button', { class: 'btn dng', 'data-test': 'takedown', onclick: act('takedown') }, t('takedownBtn')),
      ),
  )
}

// ---------- Account details ----------
function accountPage(id) {
  const s = { a: null, error: false, gone: false, events: [], eventsNext: null }
  const load = async () => {
    try {
      s.a = await api('GET', `/admin/api/accounts/${encodeURIComponent(id)}`)
      const ev = await api('GET', `/admin/api/accounts/${encodeURIComponent(id)}/events`)
      s.events = ev.items
      s.eventsNext = ev.next_cursor
      s.error = false
      s.gone = false
    } catch (e) {
      if (e.status === 401) return
      if (e.status === 404) s.gone = true
      else s.error = true
    }
    render()
  }
  const moreEvents = async () => {
    try {
      const ev = await api(
        'GET',
        `/admin/api/accounts/${encodeURIComponent(id)}/events?cursor=${encodeURIComponent(s.eventsNext)}`,
      )
      s.events.push(...ev.items)
      s.eventsNext = ev.next_cursor
    } catch {}
    render()
  }
  load()
  const label = () => s.a.email ?? s.a.id
  const back = () =>
    h(
      'button',
      {
        class: 'back',
        onclick: () => {
          location.hash = '#/accounts'
        },
      },
      h('span', { class: 'gl', html: ICONS.back }),
      t('backAccounts'),
    )
  const devRow = (d) =>
    h(
      'div',
      { class: 'dev', 'data-test': 'device' },
      h(
        'div',
        { class: 'nm' },
        h('b', {}, d.label ?? d.id),
        h('small', {}, `${platformName(d.platform)} · `, h('span', { class: 'mono' }, d.id)),
      ),
      d.online
        ? h('span', { class: 'c' }, h('span', { class: 'dot' }), t('online'))
        : h('span', { class: 'c mute' }, d.last_seen_at ? t('onlineAgo', { ago: ago(d.last_seen_at) }) : '—'),
      h('span', { class: 'c mute' }, t('added', { date: fmtDate(d.created_at) })),
      h('span', { class: 'c' }, d.kind === 'pc' ? t(d.require_approval ? 'approvalOn' : 'approvalOff') : ''),
      h(
        'button',
        {
          class: 'btn s dng',
          'data-test': 'remove-device',
          onclick: () => openDialog({ kind: 'remove', account: s.a, device: d, reload: load }),
        },
        t('remove'),
      ),
    )
  return {
    render: () => {
      if (s.gone)
        return h(
          'div',
          { class: 'wrap' },
          back(),
          h(
            'section',
            { class: 'card' },
            h(
              'div',
              { class: 'empty', 'data-test': 'account-gone' },
              h('div', { class: 'ic', html: ICONS.user }),
              h('h2', {}, t('goneTitle')),
              h('p', {}, t('goneBody')),
              h(
                'button',
                {
                  class: 'btn s sec',
                  onclick: () => {
                    location.hash = '#/accounts'
                  },
                },
                t('goneBack'),
              ),
            ),
          ),
        )
      if (s.error)
        return h(
          'div',
          { class: 'wrap' },
          back(),
          h(
            'section',
            { class: 'card' },
            h(
              'div',
              { class: 'empty' },
              h('p', {}, t('accountError')),
              h('button', { class: 'btn s sec', onclick: load }, t('retry')),
            ),
          ),
        )
      if (!s.a) return h('div', { class: 'wrap' }, back(), h('div', { class: 'loading' }, '…'))
      const a = s.a
      const pcs = a.devices.filter((d) => d.kind === 'pc' && d.status !== 'revoked')
      const phones = a.devices.filter((d) => d.kind === 'phone' && d.status !== 'revoked')
      const disabled = a.status === 'disabled'
      const kv = (k, v) => h('div', {}, h('span', {}, k), h('b', {}, v))
      return h(
        'div',
        { class: 'wrap' },
        back(),
        h(
          'section',
          { class: 'card p28' },
          h(
            'div',
            { class: 'titlerow' },
            h('h1', { 'data-test': 'account-email' }, a.email ?? t('noEmail')),
            disabled && h('span', { class: 'tag', 'data-test': 'disabled-tag' }, t('disabledTag')),
          ),
          h(
            'div',
            { class: 'kv' },
            kv(t('accountId'), h('span', { class: 'idrow' }, h('span', { class: 'mono' }, a.id), copyButton(a.id))),
            kv(t('providers'), a.providers.map(providerName).join(t('listJoin')) || '—'),
            kv(t('createdAt'), fmtMin(a.created_at)),
            kv(t('lastActive'), ago(a.last_active_at)),
            kv(
              t('limits'),
              h(
                'span',
                {},
                t('limitsValue', { pcs: a.limits.pcs, phones: a.limits.phones }),
                a.limits.custom ? ` · ${t('custom')}` : '',
              ),
            ),
            kv(' ', h('span', { 'data-test': 'sessions' }, t('sessions', { n: a.sessions }))),
            a.public_name &&
              kv(
                t('publicName'),
                h(
                  'span',
                  { class: 'idrow pubname', 'data-test': 'public-name' },
                  a.public_name.url?.replace(/^https?:\/\//, '') ?? a.public_name.name,
                  a.public_name.disabled_at && h('span', { class: 'tag' }, t('disabledTag')),
                ),
              ),
            a.public_name?.disabled_by &&
              kv(
                ' ',
                t('nameOffBy', {
                  time: fmtMin(a.public_name.disabled_at),
                  admin: who(a.public_name.disabled_by),
                  reason: whyText('public_name.disabled', a.public_name.disabled_reason),
                }),
              ),
            disabled && kv(' ', t('disabledBy', { time: fmtMin(a.disabled_at), admin: who(a.disabled_by ?? '—') })),
            disabled && a.disabled_note && kv(' ', t('reason', { reason: a.disabled_note })),
          ),
        ),
        h(
          'section',
          { class: 'card p28 tight' },
          h('h2', {}, t('devices')),
          h('h3', { class: 'mt4' }, t('computers')),
          ...(pcs.length ? pcs.map(devRow) : [h('p', { class: 'hint' }, t('noPcs'))]),
          h('h3', { class: 'mt8' }, t('phones')),
          ...(phones.length ? phones.map(devRow) : [h('p', { class: 'hint' }, t('noPhones'))]),
        ),
        h(
          'section',
          { class: 'card p28' },
          h('h2', {}, t('actions')),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                class: 'btn sec',
                'data-test': 'sign-out-all',
                onclick: () => openDialog({ kind: 'signout', account: a, reload: load }),
              },
              t('signOutAll'),
            ),
            h(
              'button',
              {
                class: 'btn sec',
                'data-test': 'change-limits',
                onclick: () => openDialog({ kind: 'limits', account: a, reload: load }),
              },
              t('changeLimits'),
            ),
            disabled
              ? h(
                  'button',
                  {
                    class: 'btn sec',
                    'data-test': 'enable',
                    onclick: () => openDialog({ kind: 'enable', account: a, reload: load }),
                  },
                  t('enableAccount'),
                )
              : h(
                  'button',
                  {
                    class: 'btn sec',
                    'data-test': 'disable',
                    onclick: () => openDialog({ kind: 'disable', account: a, reload: load }),
                  },
                  t('disableAccount'),
                ),
            a.public_name &&
              h(
                'button',
                {
                  class: 'btn sec',
                  'data-test': a.public_name.disabled_at ? 'name-on' : 'name-off',
                  onclick: () =>
                    openDialog({
                      kind: a.public_name.disabled_at ? 'nameOn' : 'nameOff',
                      name: a.public_name,
                      reload: load,
                    }),
                },
                t(a.public_name.disabled_at ? 'nameOnBtn' : 'nameOffBtn'),
              ),
          ),
          h(
            'div',
            { class: 'pt14' },
            h(
              'button',
              {
                class: 'btn dng',
                'data-test': 'delete',
                onclick: () => openDialog({ kind: 'delete', account: a, reload: load }),
              },
              t('deleteForUser'),
            ),
          ),
        ),
        // User requests for their data
        h(
          'section',
          { class: 'card p28', 'data-test': 'data-requests' },
          h('h2', {}, t('dataTitle')),
          h('p', { class: 'hint' }, t('dataBody')),
          a.email
            ? h(
                'div',
                { class: 'row' },
                h(
                  'button',
                  {
                    class: 'btn sec',
                    'data-test': 'verify',
                    onclick: () => openDialog({ kind: 'verifySend', account: a, reload: load }),
                  },
                  t('verifyBtn'),
                ),
                a.verified_at
                  ? h(
                      'button',
                      {
                        class: 'btn sec',
                        'data-test': 'export',
                        onclick: () => openDialog({ kind: 'export', account: a, reload: load }),
                      },
                      t('exportBtn'),
                    )
                  : h('button', { class: 'btn off', disabled: true, 'data-test': 'export' }, t('exportBtn')),
                h(
                  'span',
                  { class: 'hint' },
                  a.verified_at
                    ? t('verifiedBy', { time: fmtMin(a.verified_at), admin: who(a.verified_by) })
                    : t('verifyFirst'),
                ),
              )
            : h('p', { class: 'hint', 'data-test': 'no-email-verify' }, t('noEmailVerify')),
        ),
        h(
          'section',
          { class: 'card p28 log' },
          h('h2', {}, t('accountActivity')),
          h(
            'div',
            { class: 'evlist', 'data-test': 'events' },
            ...s.events.map((e) =>
              h(
                'div',
                { class: 'ev' },
                h('time', {}, fmtMin(e.at)),
                h('span', { class: 'who' }, who(e.who)),
                h('span', {}, actionText(e)),
              ),
            ),
          ),
          s.eventsNext &&
            h('div', { class: 'foot' }, h('button', { class: 'btn s sec', onclick: moreEvents }, t('more'))),
        ),
      )
    },
  }
}

// ---------- Dialogs ----------
function openDialog(d) {
  state.dialog = { ...d, error: null, busy: false }
  render()
  setTimeout(() => document.querySelector('.dlg input, .dlg textarea, .dlg button')?.focus(), 0)
}
function closeDialog() {
  state.dialog = null
  render()
}
async function runDialog(fn) {
  const d = state.dialog
  d.busy = true
  d.error = null
  render()
  try {
    await fn()
  } catch (e) {
    if (e.status === 401) return
    if (state.dialog !== d) return
    d.busy = false
    d.error = e.errorKey ?? errorKey(d.kind, e)
    if (e.refresh) d.reload?.()
    render()
    return
  }
}
function errorKey(kind, e) {
  if (e.status === 0 || e.status >= 500) return { key: 'offline' }
  if (kind === 'disable' && e.status === 409) return { key: 'errDisabledConflict' }
  if (kind === 'enable' && e.status === 409) return { key: 'errEnabledConflict' }
  if (kind in WHY && e.status === 409) return { key: `err.${kind}` }
  if (kind in WHY && e.status === 404)
    return { key: kind === 'takedown' || kind === 'release' ? 'pageNotFound' : 'nameNotFound' }
  if (kind === 'remove' && e.status === 404) return { key: 'errDeviceGone' }
  if (kind === 'delete' && e.status === 400) return { key: 'errIdMismatch' }
  if (kind === 'limits' && e.status === 422)
    return { key: 'limitsTooLow', vars: { n: Math.max(e.body?.pcs ?? 0, e.body?.phones ?? 0) } }
  if (kind === 'password' && e.status === 401) return { key: 'pwWrongOld' }
  if (e.status === 404) return { key: 'goneTitle' }
  return { key: 'offline' }
}
const done = (d, notice) => {
  state.dialog = null
  state.notice = notice
  d.reload?.()
  render()
}
function renderDialog() {
  const d = state.dialog
  const a = d.account
  const name = a ? (a.email ?? a.id) : ''
  const err =
    d.error && h('p', { class: 'err', role: 'alert', 'data-test': 'dialog-error' }, t(d.error.key, d.error.vars))
  const cancel = h('button', { class: 'btn sec full', type: 'button', onclick: closeDialog }, t('cancel'))
  let content
  if (d.kind === 'password') {
    const submit = async (e) => {
      e.preventDefault()
      const o = document.getElementById('pw-old').value
      const n1 = document.getElementById('pw-new').value
      const n2 = document.getElementById('pw-new2').value
      if ([...n1].length < 12) {
        d.error = { key: 'pwMin' }
        render()
        return
      }
      if (n1 !== n2) {
        d.error = { key: 'pwMismatch' }
        render()
        return
      }
      await runDialog(async () => {
        await api('POST', '/admin/api/password', { old_password: o, new_password: n1 })
        done(d, { key: 'pwDone' })
      })
    }
    content = [
      h('h2', {}, t('pwTitle')),
      h(
        'form',
        { class: 'acts', onsubmit: submit, novalidate: true },
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'pw-old' }, t('pwOld')),
          h('input', { id: 'pw-old', class: 'in', type: 'password', autocomplete: 'current-password' }),
        ),
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'pw-new' }, t('pwNew')),
          h('input', { id: 'pw-new', class: 'in', type: 'password', autocomplete: 'new-password' }),
          h('p', { class: 'hint' }, t('pwMin')),
        ),
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'pw-new2' }, t('pwConfirm')),
          h('input', { id: 'pw-new2', class: 'in', type: 'password', autocomplete: 'new-password' }),
        ),
        err,
        h(
          'button',
          { class: 'btn pri full', type: 'submit', disabled: d.busy, 'data-test': 'pw-submit' },
          t('pwSubmit'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind in WHY) {
    // Taking down or restoring a page, disabling or restoring a public name: a reason must be chosen, and the confirm button works only after choosing one
    const vars = d.page ? { title: d.page.title } : { name: d.name.name }
    const stop = d.kind === 'takedown' || d.kind === 'nameOff'
    const [path, action] = {
      takedown: () => [`made-pages/${d.page.id}/takedown`, 'made_page.taken_down'],
      release: () => [`made-pages/${d.page.id}/release`, 'made_page.released'],
      nameOff: () => [`public-names/${d.name.name}/disable`, 'public_name.disabled'],
      nameOn: () => [`public-names/${d.name.name}/enable`, 'public_name.enabled'],
    }[d.kind]()
    content = [
      h('h2', {}, t(`${d.kind}Title`, vars)),
      h('p', { class: 'b' }, t(`${d.kind}Body`)),
      h(
        'fieldset',
        { class: 'why' },
        h('legend', {}, t('whyTitle')),
        ...WHY[d.kind].map((w) =>
          h(
            'label',
            {},
            h('input', {
              type: 'radio',
              name: 'why',
              value: w,
              checked: d.reason === w,
              'data-test': `why-${w}`,
              onchange: () => {
                d.reason = w
                document.querySelector('[data-test=confirm-why]').disabled = false
              },
            }),
            whyText(action, w),
          ),
        ),
      ),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: stop ? 'btn dng full' : 'btn pri full',
            disabled: d.busy || !d.reason,
            'data-test': 'confirm-why',
            onclick: () =>
              runDialog(async () => {
                let r
                try {
                  r = await api('POST', `/admin/api/${path}`, { reason: d.reason })
                } catch (e) {
                  if (e.status === 409) e.refresh = true
                  throw e
                }
                state.dialog = null
                state.notice = { key: `done.${d.kind}`, vars }
                // Swap the page card directly for the returned state instead of fetching again (fetching again would log another "viewed" record)
                d.reload?.(d.page ? r : undefined)
                render()
              }),
          },
          t(`${d.kind}Confirm`),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'disable') {
    content = [
      h('h2', {}, t('disableTitle', { email: name })),
      h('p', { class: 'b' }, t('disableBody')),
      h(
        'div',
        { class: 'fld' },
        h('label', { for: 'dis-note' }, t('disableReason')),
        h('textarea', { id: 'dis-note', class: 'in', maxlength: '200' }),
      ),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn dng full',
            disabled: d.busy,
            'data-test': 'confirm-disable',
            onclick: () =>
              runDialog(async () => {
                const note = document.getElementById('dis-note').value.trim()
                try {
                  await api('POST', `/admin/api/accounts/${a.id}/disable`, note ? { note } : {})
                } catch (e) {
                  if (e.status === 409) e.refresh = true
                  throw e
                }
                done(d, { key: 'doneDisabled' })
              }),
          },
          t('disableBtn'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'enable') {
    content = [
      h('h2', {}, t('enableTitle', { email: name })),
      h('p', { class: 'b' }, t('enableBody')),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn pri full',
            disabled: d.busy,
            'data-test': 'confirm-enable',
            onclick: () =>
              runDialog(async () => {
                try {
                  await api('POST', `/admin/api/accounts/${a.id}/enable`)
                } catch (e) {
                  if (e.status === 409) e.refresh = true
                  throw e
                }
                done(d, { key: 'doneEnabled' })
              }),
          },
          t('enableBtn'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'signout') {
    content = [
      h('h2', {}, t('signOutTitle', { email: name })),
      h('p', { class: 'b' }, t('signOutBody', { n: a.sessions })),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn pri full',
            disabled: d.busy,
            'data-test': 'confirm-sign-out',
            onclick: () =>
              runDialog(async () => {
                await api('POST', `/admin/api/accounts/${a.id}/sign-out`)
                done(d, { key: 'doneSignedOut' })
              }),
          },
          t('signOutBtn'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'remove') {
    content = [
      h('h2', {}, t('removeTitle', { device: d.device.label ?? d.device.id })),
      h('p', { class: 'b' }, t('removeBody')),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn dng full',
            disabled: d.busy,
            'data-test': 'confirm-remove',
            onclick: () =>
              runDialog(async () => {
                await api('DELETE', `/admin/api/accounts/${a.id}/devices/${d.device.id}`)
                done(d, { key: 'doneRemoved', vars: { device: d.device.label ?? d.device.id } })
              }),
          },
          t('removeBtn'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'limits') {
    const have = (kind) => a.devices.filter((x) => x.kind === kind && x.status !== 'revoked').length
    const val = (id) => {
      const v = document.getElementById(id).value.trim()
      return v === '' ? null : Number(v)
    }
    const save = () => {
      const pcs = val('lim-pcs')
      const phones = val('lim-phones')
      for (const v of [pcs, phones])
        if (v != null && (!Number.isInteger(v) || v < 1 || v > 50)) {
          d.error = { key: 'limitsRange' }
          render()
          return
        }
      const tooLow = Math.max(
        (pcs ?? 5) < have('pc') ? have('pc') : 0,
        (phones ?? 5) < have('phone') ? have('phone') : 0,
      )
      if (tooLow) {
        d.error = { key: 'limitsTooLow', vars: { n: tooLow } }
        render()
        return
      }
      runDialog(async () => {
        await api('PATCH', `/admin/api/accounts/${a.id}/limits`, {
          pcs: pcs === 5 && !a.limits.custom ? null : pcs,
          phones: phones === 5 && !a.limits.custom ? null : phones,
        })
        done(d, { key: 'doneLimits' })
      })
    }
    content = [
      h('h2', {}, t('limitsTitle')),
      h(
        'div',
        { class: 'two' },
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'lim-pcs' }, t('limitsPcs')),
          h('input', { id: 'lim-pcs', class: 'in', type: 'number', min: '1', max: '50', value: String(a.limits.pcs) }),
        ),
        h(
          'div',
          { class: 'fld' },
          h('label', { for: 'lim-phones' }, t('limitsPhones')),
          h('input', {
            id: 'lim-phones',
            class: 'in',
            type: 'number',
            min: '1',
            max: '50',
            value: String(a.limits.phones),
          }),
        ),
      ),
      h(
        'button',
        {
          class: 'linkbtn',
          type: 'button',
          onclick: () => {
            document.getElementById('lim-pcs').value = ''
            document.getElementById('lim-phones').value = ''
            runDialog(async () => {
              await api('PATCH', `/admin/api/accounts/${a.id}/limits`, { pcs: null, phones: null })
              done(d, { key: 'doneLimits' })
            })
          },
        },
        t('limitsReset'),
      ),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          { class: 'btn pri full', disabled: d.busy, 'data-test': 'confirm-limits', onclick: save },
          t('limitsSave'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'delete') {
    const pcs = a.devices.filter((x) => x.kind === 'pc' && x.status !== 'revoked').length
    const btn = h(
      'button',
      {
        class: 'btn full off',
        disabled: true,
        'data-test': 'confirm-delete',
        onclick: () =>
          runDialog(async () => {
            await api('POST', `/admin/api/accounts/${a.id}/delete`, {
              confirm: document.getElementById('del-id').value.trim(),
            })
            state.dialog = null
            state.notice = { key: 'deletedNote', vars: { email: name } }
            location.hash = '#/accounts'
          }),
      },
      t('deleteBtn'),
    )
    const sync = () => {
      const ok = document.getElementById('del-id')?.value.trim() === a.id
      btn.disabled = !ok || d.busy
      btn.className = ok ? 'btn dng full' : 'btn full off'
    }
    content = [
      h('h2', {}, t('deleteTitle', { email: name })),
      h('p', { class: 'b' }, t('deleteBody', { n: pcs })),
      h(
        'div',
        { class: 'fld' },
        h('label', { for: 'del-id' }, t('deleteConfirm')),
        h('input', {
          id: 'del-id',
          class: 'in mono',
          autocomplete: 'off',
          spellcheck: 'false',
          placeholder: a.id,
          oninput: sync,
        }),
      ),
      err,
      h('div', { class: 'acts' }, btn, cancel),
    ]
    setTimeout(sync, 0)
  }
  if (d.kind === 'verifySend') {
    const langs = [
      ['zh-CN', '中文'],  // zh-ok: language's own name
      ['en', 'English'],
      ['ja', '日本語'],  // zh-ok: language's own name
      ['ko', '한국어'],
      ['fr', 'Français'],
      ['es', 'Español'],
    ]
    const def = a.mail_lang ?? (state.lang === 'zh' ? 'zh-CN' : 'en')
    content = [
      h('h2', {}, t('verifySendTitle', { email: name })),
      h('p', { class: 'b' }, t('verifySendBody')),
      h(
        'div',
        { class: 'fld' },
        h('label', { for: 'ver-lang' }, t('verifyLang')),
        h(
          'select',
          { id: 'ver-lang', class: 'in' },
          ...langs.map(([v, l]) => h('option', { value: v, selected: v === def }, l)),
        ),
      ),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn pri full',
            disabled: d.busy,
            'data-test': 'confirm-verify-send',
            onclick: () =>
              runDialog(async () => {
                try {
                  await api('POST', `/admin/api/accounts/${a.id}/verify/send`, {
                    lang: document.getElementById('ver-lang').value,
                  })
                } catch (e) {
                  if (e.status === 429) e.errorKey = { key: 'verifyTooSoon' }
                  throw e
                }
                state.dialog = { kind: 'verifyCode', account: a, reload: d.reload, error: null, busy: false }
                render()
              }),
          },
          t('verifySend'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'verifyCode') {
    content = [
      h('h2', {}, t('verifyCodeTitle')),
      h(
        'div',
        { class: 'fld' },
        h('label', { for: 'ver-code' }, t('verifyCodeTitle')),
        h('input', { id: 'ver-code', class: 'in mono', inputmode: 'numeric', maxlength: '6', autocomplete: 'off' }),
      ),
      h('p', { class: 'hint' }, t('verifyResend', { n: 1 })),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn pri full',
            disabled: d.busy,
            'data-test': 'confirm-verify',
            onclick: () =>
              runDialog(async () => {
                try {
                  await api('POST', `/admin/api/accounts/${a.id}/verify`, {
                    code: document.getElementById('ver-code').value.trim(),
                  })
                } catch (e) {
                  if (e.status === 401) e.errorKey = { key: 'verifyWrong' }
                  if (e.status === 410) e.errorKey = { key: 'verifyExpired' }
                  if (e.status === 401 && e.code === 'unauthenticated') throw Object.assign(e, { errorKey: undefined })
                  throw e
                }
                done(d, { key: 'verifyDone' })
              }),
          },
          t('verifyCodeBtn'),
        ),
        cancel,
      ),
    ]
  } else if (d.kind === 'export') {
    content = [
      h('h2', {}, t('exportTitle', { email: name })),
      h('p', { class: 'b' }, t('exportBody')),
      err,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn pri full',
            disabled: d.busy,
            'data-test': 'confirm-export',
            onclick: () =>
              runDialog(async () => {
                let res
                try {
                  res = await fetch(`/admin/api/accounts/${a.id}/export`, {
                    credentials: 'same-origin',
                    headers: { 'X-PP-Admin': '1' },
                  })
                } catch {
                  throw new ApiError(0, 'offline')
                }
                if (!res.ok) throw new ApiError(res.status, 'error')
                const blob = await res.blob()
                const link = h('a', { href: URL.createObjectURL(blob), download: `couchship-account-${a.id}.json` })
                document.body.append(link)
                link.click()
                link.remove()
                done(d, null)
              }),
          },
          t('exportDownload'),
        ),
        cancel,
      ),
    ]
  }
  return h(
    'div',
    {
      class: 'scrim',
      onclick: (e) => {
        if (e.target.classList.contains('scrim')) closeDialog()
      },
    },
    h('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'data-test': `dialog-${d.kind}` }, ...content),
  )
}

// ---------- Action log ----------
const GROUPS = [
  ['groupLogin', ['admin.login', 'admin.login_failed', 'admin.logout', 'admin.2fa_failed', 'admin.recovery_code_used']],
  ['groupDisable', ['account.disabled', 'account.enabled']],
  [
    'groupClone',
    ['made_page.viewed', 'made_page.taken_down', 'made_page.released', 'public_name.disabled', 'public_name.enabled'],
  ],
  ['groupPeers', ['peer.mode', 'peer.allowed', 'peer.unallowed', 'peer.blocked', 'peer.unblocked']],
  ['groupRemove', ['account.device_removed']],
  ['groupLimits', ['account.limits_changed']],
  ['groupDelete', ['account.deleted']],
  ['groupViewed', ['account.viewed', 'accounts.listed', 'account.verify_sent', 'account.verified', 'account.exported']],
  [
    'groupAdmins',
    [
      'admin.created',
      'admin.password_reset',
      'admin.removed',
      'admin.password_changed',
      'admin.2fa_enabled',
      'admin.2fa_reset',
    ],
  ],
]
// ---------- Short IDs ----------
// View how many were claimed in recent days by other server, email domain or network address, and disable a whole group in bulk; one-click tighten (one ID per phone, without disabling claiming).
function idsPage() {
  const s = { by: 'site', days: 1, data: null, error: false, busy: null }
  const load = async () => {
    try {
      s.data = await api('GET', `/admin/api/ids/stats?by=${s.by}&days=${s.days}`)
      s.error = false
    } catch (e) {
      if (e.status === 401) return
      s.error = true
    }
    render()
  }
  load()
  const stop = async (key) => {
    if (!window.confirm(t('idsStopAsk', { key }))) return
    s.busy = key
    render()
    try {
      const r = await api('POST', '/admin/api/ids/disable', { by: s.by, key, days: s.days, reason: 'scam' })
      state.notice = { key: 'idsStopped', vars: { n: r.disabled } }
    } catch {
      state.notice = { key: 'idsFailed' }
    }
    s.busy = null
    load()
  }
  const strict = async (on) => {
    s.busy = 'strict'
    render()
    try {
      await api('PUT', '/admin/api/ids/strict', { on })
    } catch {
      state.notice = { key: 'idsFailed' }
    }
    s.busy = null
    load()
  }
  const tab = (id, key) =>
    h('button', { type: 'button', class: s.by === id ? 'btn s pri' : 'btn s sec', 'aria-pressed': String(s.by === id), onclick: () => ((s.by = id), load()) }, t(key))
  const day = (n, key) =>
    h('button', { type: 'button', class: s.days === n ? 'btn s pri' : 'btn s sec', 'aria-pressed': String(s.days === n), onclick: () => ((s.days = n), load()) }, t(key))
  return {
    render() {
      const d = s.data
      return h(
        'div',
        { class: 'col' },
        h('h1', {}, t('navIds')),
        h('p', { class: 'sub' }, t('idsIntro')),
        d &&
          h(
            'div',
            { class: 'card' },
            h('p', {}, t('idsRate', { hour: d.last_hour, avg: d.hourly_avg_7d })),
            h('p', { class: 'sub' }, t(d.strict ? 'idsStrictOn' : 'idsStrictOff')),
            h('button', { type: 'button', class: d.strict ? 'btn s sec' : 'btn s pri', disabled: s.busy === 'strict', 'data-test': 'ids-strict', onclick: () => strict(!d.strict) }, t(d.strict ? 'idsStrictUndo' : 'idsStrictDo')),
          ),
        h('div', { class: 'row gap' }, tab('site', 'idsBySite'), tab('domain', 'idsByDomain'), tab('net', 'idsByNet'), day(1, 'idsToday'), day(7, 'idsWeek')),
        s.error
          ? h('p', { class: 'err' }, t('idsFailed'))
          : !d
            ? h('p', { class: 'sub' }, '…')
            : d.groups.length === 0
              ? h('p', { class: 'sub' }, t('idsNone'))
              : h(
                  'table',
                  { class: 'tbl' },
                  h('thead', {}, h('tr', {}, h('th', {}, t('idsGroup')), h('th', {}, t('idsCount')), h('th', {}, t('idsDisabled')), h('th', {}))),
                  h(
                    'tbody',
                    {},
                    ...d.groups.map((g) =>
                      h(
                        'tr',
                        {},
                        h('td', { class: 'mono' }, s.by === 'net' ? `${g.key.slice(0, 12)}…` : g.key),
                        h('td', {}, String(g.n)),
                        h('td', {}, String(g.disabled)),
                        h('td', {}, g.disabled < g.n ? h('button', { type: 'button', class: 'btn xs sec', disabled: s.busy === g.key, 'data-test': 'ids-stop', onclick: () => stop(g.key) }, t('idsStop')) : null),
                      ),
                    ),
                  ),
                ),
      )
    },
  }
}

// ---------- Other servers (peers) ----------
// The card above controls whether this server accepts IDs from other servers (accept all, accept only those on the list, accept none); below are the servers seen so far, each of which can be added to or removed from the list, blocked or unblocked.
// Always ask first and say clearly what will happen right away; blocking is by registered domain (peer/servers.ts), and the prompt says it includes the addresses under it.
function peersPage() {
  const s = { data: null, error: false, busy: null }
  const load = async () => {
    try {
      s.data = await api('GET', '/admin/api/peers')
      s.error = false
    } catch (e) {
      if (e.status === 401) return
      s.error = true
    }
    render()
  }
  load()
  const listed = () => (s.data?.items ?? []).filter((x) => x.allowed && !x.blocked).length
  const setMode = async (mode) => {
    if (!s.data || mode === s.data.mode) return
    const name = t(`peersMode.${mode}`)
    if (!window.confirm(t('peersModeAsk', { mode: name, effect: t(`peersEffect.${mode}`, { n: listed() }) }))) return
    s.busy = 'mode'
    render()
    try {
      await api('PUT', '/admin/api/peers/mode', { mode })
      state.notice = { key: 'peersModeDone', vars: { mode: name } }
    } catch {
      state.notice = { key: 'peersFailed' }
    }
    s.busy = null
    load()
  }
  const toggle = async (x, what, on) => {
    const vars = { origin: x.origin, site: x.site ?? x.origin, mode: t(`peersMode.${s.data.mode}`) }
    const ask =
      what === 'block'
        ? on
          ? 'peersBlockAsk'
          : 'peersUnblockAsk'
        : !on && s.data.mode === 'list'
          ? 'peersUnlistAsk'
          : null
    if (ask && !window.confirm(t(ask, vars))) return
    s.busy = `${what}:${x.origin}`
    render()
    try {
      await api('POST', `/admin/api/peers/${what}`, { origin: x.origin, on })
      state.notice = { key: `peersDone.${what}.${on ? 'on' : 'off'}`, vars }
    } catch {
      state.notice = { key: 'peersFailed' }
    }
    s.busy = null
    load()
  }
  const stateTag = (x) =>
    x.blocked
      ? h('span', { class: 'tag peer-blocked', 'data-test': 'peer-state' }, t('peersStateBlocked'))
      : x.allowed
        ? h('span', { class: 'tag peer-listed', 'data-test': 'peer-state' }, t('peersStateListed'))
        : h('span', { class: 'mute', 'data-test': 'peer-state' }, t('peersStateOff'))
  return {
    render() {
      const d = s.data
      const modeCard =
        d &&
        h(
          'section',
          { class: 'card', 'data-test': 'peer-mode' },
          h('h2', {}, t('peersModeTitle')),
          h(
            'div',
            { class: 'filters', role: 'radiogroup', 'aria-label': t('peersModeTitle') },
            ...['open', 'list', 'closed'].map((m) =>
              h(
                'button',
                {
                  type: 'button',
                  class: d.mode === m ? 'chip on' : 'chip',
                  role: 'radio',
                  'aria-checked': String(d.mode === m),
                  disabled: s.busy === 'mode',
                  'data-test': `peer-mode-${m}`,
                  onclick: () => setMode(m),
                },
                t(`peersMode.${m}`),
              ),
            ),
          ),
          h('p', { class: 'sub', 'data-test': 'peer-mode-now' }, t(`peersNow.${d.mode}`, { n: listed() })),
          d.mode === 'list' && listed() === 0 && h('p', { class: 'err', 'data-test': 'peer-list-empty' }, t('peersListEmpty')),
        )
      let body
      if (s.error)
        body = h(
          'div',
          { class: 'empty' },
          h('p', {}, t('peersLoadFailed')),
          h('button', { class: 'btn s sec', onclick: () => load() }, t('retry')),
        )
      else if (!d) body = h('div', { class: 'loading' }, '…')
      else if (d.items.length === 0) body = h('div', { class: 'empty', 'data-test': 'peers-empty' }, h('p', {}, t('peersNone')))
      else
        body = h(
          'div',
          { class: 'scroll' },
          h(
            'table',
            { class: 't', 'data-test': 'peers-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                ...['peersColOrigin', 'peersColFirst', 'peersColToday', 'peersColReports', 'peersColPeople', 'peersColState'].map((k) =>
                  h('th', {}, t(k)),
                ),
                h('th', {}),
              ),
            ),
            h(
              'tbody',
              {},
              ...d.items.map((x) =>
                h(
                  'tr',
                  { 'data-test': 'peer-row' },
                  h('td', { class: 'mono' }, x.origin.replace(/^https:\/\//, '')),
                  h('td', { class: 'mute' }, fmtDate(x.first_seen_ms)),
                  h('td', {}, String(x.requests_today)),
                  h('td', {}, String(x.reports)),
                  h('td', {}, String(x.people)),
                  h('td', {}, stateTag(x)),
                  h(
                    'td',
                    {},
                    h(
                      'div',
                      { class: 'row peer-acts' },
                      !x.blocked &&
                        h(
                          'button',
                          {
                            type: 'button',
                            class: x.allowed ? 'btn xs sec' : 'btn xs pri',
                            disabled: s.busy === `listed:${x.origin}`,
                            'data-test': x.allowed ? 'peer-unlist' : 'peer-list',
                            onclick: () => toggle(x, 'listed', !x.allowed),
                          },
                          t(x.allowed ? 'peersListOff' : 'peersListOn'),
                        ),
                      h(
                        'button',
                        {
                          type: 'button',
                          class: x.blocked ? 'btn xs sec' : 'btn xs dng',
                          disabled: s.busy === `block:${x.origin}`,
                          'data-test': x.blocked ? 'peer-unblock' : 'peer-block',
                          onclick: () => toggle(x, 'block', !x.blocked),
                        },
                        t(x.blocked ? 'peersUnblock' : 'peersBlock'),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        )
      return h(
        'div',
        { class: 'wrap' },
        h('div', {}, h('h1', {}, t('navPeers')), h('p', { class: 'sub' }, t('peersIntro'))),
        modeCard,
        h('section', { class: 'card' }, h('h2', {}, t('peersSeen')), body),
      )
    },
  }
}

function auditPage() {
  const s = { admin: '', group: '', admins: [], items: null, next: null, error: false }
  const load = async (more = false) => {
    const p = new URLSearchParams()
    if (s.admin) p.set('admin', s.admin)
    const g = GROUPS.find(([k]) => k === s.group)
    if (g) p.set('action', g[1].join(','))
    if (more && s.next) p.set('cursor', s.next)
    try {
      const r = await api('GET', `/admin/api/audit${p.size ? `?${p}` : ''}`)
      s.items = more ? [...s.items, ...r.items] : r.items
      s.next = r.next_cursor
      s.error = false
    } catch (e) {
      if (e.status === 401) return
      s.error = true
    }
    render()
  }
  api('GET', '/admin/api/audit/admins')
    .then((r) => {
      s.admins = r.items
      render()
    })
    .catch(() => {})
  load()
  const dropdown = (id, labelKey, current, options, pick) => {
    const open = state.popup === id
    return h(
      'div',
      { class: 'dd relative' },
      h('span', {}, t(labelKey)),
      h(
        'button',
        {
          class: open ? 'ddb open' : 'ddb',
          'aria-haspopup': 'listbox',
          'aria-expanded': String(open),
          'data-test': `dd-${id}`,
          onclick: () => {
            state.popup = open ? null : id
            render()
          },
        },
        options.find(([v]) => v === current)?.[1] ?? t('filterAll'),
        h('span', { class: 'gl', html: ICONS.chev }),
      ),
      open &&
        h(
          'div',
          { class: 'pop', role: 'listbox' },
          ...options.map(([v, text]) =>
            h(
              'button',
              {
                class: v === current ? 'item on' : 'item',
                role: 'option',
                'data-test': `opt-${id}-${v || 'all'}`,
                onclick: () => {
                  state.popup = null
                  pick(v)
                  load()
                },
              },
              text,
              v === current && h('span', { class: 'gl', html: ICONS.check }),
            ),
          ),
        ),
    )
  }
  return {
    render: () => {
      let body
      if (s.error)
        body = h(
          'div',
          { class: 'empty' },
          h('p', {}, t('auditError')),
          h('button', { class: 'btn s sec', onclick: () => load() }, t('retry')),
        )
      else if (!s.items) body = h('div', { class: 'loading' }, '…')
      else if (s.items.length === 0)
        body = h('div', { class: 'empty', 'data-test': 'audit-empty' }, h('p', {}, t('auditEmpty')))
      else
        body = h(
          'div',
          { class: 'scroll' },
          h(
            'table',
            { class: 't', 'data-test': 'audit-table' },
            h(
              'thead',
              {},
              h('tr', {}, ...['colTime', 'colAdmin', 'colWhat', 'colAccount', 'colIp'].map((k) => h('th', {}, t(k)))),
            ),
            h(
              'tbody',
              {},
              ...s.items.map((x) =>
                h(
                  'tr',
                  { 'data-test': 'audit-row' },
                  h('td', { class: 'mute' }, fmtSec(x.at)),
                  h('td', {}, who(x.admin)),
                  h('td', { class: 'what' }, actionText({ action: x.action, detail: x.detail, device_id: x.device_id })),
                  h(
                    'td',
                    {},
                    !x.account_id
                      ? '—'
                      : x.account_exists
                        ? h(
                            'button',
                            {
                              class: 'acct mono',
                              onclick: () => {
                                location.hash = `#/account/${x.account_id}`
                              },
                            },
                            x.account_id,
                          )
                        : h('span', { class: 'acct gone mono' }, x.account_id),
                  ),
                  h('td', { class: 'mute mono' }, x.ip ?? '—'),
                ),
              ),
            ),
          ),
        )
      const adminOpts = [['', t('filterAll')], ...s.admins.map((n) => [n, who(n)])]
      if (!s.admins.includes('cli')) adminOpts.push(['cli', t('cli')])
      const actionOpts = [['', t('filterAll')], ...GROUPS.map(([k]) => [k, t(k)])]
      return h(
        'div',
        { class: 'wrap' },
        h('div', {}, h('h1', {}, t('auditTitle')), h('p', { class: 'sub' }, t('auditSub'))),
        h(
          'section',
          { class: 'card' },
          h(
            'div',
            { class: 'filters-row' },
            dropdown('admin', 'filterAdmin', s.admin, adminOpts, (v) => {
              s.admin = v
            }),
            dropdown('action', 'filterAction', s.group, actionOpts, (v) => {
              s.group = v
            }),
          ),
          body,
          s.next &&
            h(
              'div',
              { class: 'foot' },
              h('button', { class: 'btn s sec', 'data-test': 'next-page', onclick: () => load(true) }, t('nextPage')),
            ),
        ),
      )
    },
  }
}

// ---------- Start ----------
async function boot() {
  fetch('/v1/server-config', { credentials: 'omit' })
    .then((r) => r.json())
    .then((c) => {
      state.serverName = typeof c?.name === 'string' ? c.name : ''
      render()
    })
    .catch(() => {})
  try {
    state.me = await api('GET', '/admin/api/me')
    if (!location.hash || location.hash === '#/login') location.hash = '#/dashboard'
  } catch {
    state.me = null
    if (location.hash && location.hash !== '#/login') state.returnTo = location.hash
  }
  render()
}
boot()
