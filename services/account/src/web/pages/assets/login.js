// Login at send time, and the first-login "What's your name?" (screens web-clone-chat and profile-setup).
// The e-mail screens follow the app's existing flow: login; sign-up and forgot-password are both "e-mail + password -> receive a 6-digit code".
import { ApiError, call, NetError, open, take } from './api.js'
import { avatar, el, icon } from './dom.js'
import { legalLinks, rich, t } from './i18n.js'
import { field, openSheet } from './sheet.js'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RESEND_SEC = 60
/** Opened inside WeChat: a new window usually cannot be opened, so Apple and Google do not work, and e-mail comes first */
const WECHAT = /MicroMessenger/i.test(navigator.userAgent)

function why(e) {
  if (e instanceof NetError) return t('err.net')
  if (!(e instanceof ApiError)) return t('err.other')
  if (e.code === 'weak_password') return t(`err.${['too_short', 'too_long', 'too_common'].includes(e.body?.reason) ? e.body.reason : 'too_common'}`)
  const k = { invalid_credentials: 'err.credentials', invalid_code: 'err.code', expired: 'err.codeExpired', rate_limited: 'err.rate', invalid_request: 'err.email', account_disabled: 'err.disabled' }[e.code]
  return t(k ?? 'err.other')
}

/**
 * Login panel. card: card data; back: coming from "chatted before?"; confirm: log in again before deleting to confirm it is them; done({how, name, email}): logged in (the token is already stored).
 */
export function signIn({ card, back, confirm, done, onClose }) {
  let popup = null
  const sheet = openSheet({
    lift: true,
    onClose: () => {
      popup?.stop()
      onClose()
    },
  })
  const V = { owner: card.display_name }
  const finish = (r, how) => {
    take(r.session, r.account.id)
    popup?.stop()
    sheet.close(true)
    done(how)
  }

  /** A form that can be submitted: the button cannot be tapped again while spinning, errors are written above the button */
  function form(fields, label, submit, ...after) {
    const err = el('p.err', { role: 'alert' })
    const go = el('button.btn.main.wide.tall', { type: 'submit' }, label)
    const f = el('form.stack', { novalidate: true }, ...fields.map((x) => x.el ?? x), err, go, ...after)
    f.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (go.disabled) return
      go.disabled = true
      err.textContent = ''
      try {
        await submit()
      } catch (x) {
        err.textContent = typeof x === 'string' ? x : why(x)
      }
      go.disabled = false
    })
    return { el: f, err }
  }
  const emailField = (v = '') =>
    field(t('login.emailLabel'), { type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'none', spellcheck: 'false', name: 'email', maxlength: 254, value: v })
  const cleanEmail = (f) => {
    const v = f.input.value.trim()
    if (!EMAIL.test(v)) throw t('err.email')
    return v
  }

  function start() {
    const key = confirm ? 'confirm' : back ? 'back' : card.approval_required ? 'needFriend' : 'direct'
    const err = el('p.err', { role: 'alert' })
    const byEmail = el('button.btn.gray.tall.wide', { onclick: () => withEmail() }, t('login.email'))
    const btn = (kind, ...kids) => el(`button.btn.tall.wide.${kind}`, { onclick: () => provider(kind, err) }, ...kids)
    // The result comes back from the new window by same-origin broadcast; old browsers without that ability (before iOS 15.4) keep only e-mail
    const others = 'BroadcastChannel' in window
      ? [card.login.apple && btn('apple', icon('apple'), t('login.apple')), card.login.google && btn('google', icon('google'), t('login.google'))].filter(Boolean)
      : []
    sheet.set(t(`login.${key}`, V), [
      el('p.sub', {}, t(`login.${key}Sub`, V)),
      el(
        'div.stack.ways',
        {},
        ...(WECHAT ? [byEmail, ...others, others.length ? el('p.tiny', {}, t('login.wechat')) : null] : [...others, byEmail]),
      ),
      err,
      ...(confirm
        ? []
        : [
            el('p.center', {}, ...rich('login.noAccount', { a: (x) => el('button.plain', { onclick: () => withCode('signup') }, x) })),
            el('p.legal', {}, ...rich('login.agree', legalLinks())),
          ]),
    ])
  }

  function withEmail(v) {
    const email = emailField(v)
    const pw = field(t('login.pw'), { type: 'password', autocomplete: 'current-password', name: 'password', maxlength: 1024 })
    const f = form(
      [email, pw],
      t('login.go'),
      async () => {
        const address = cleanEmail(email)
        if (!pw.input.value) throw t('err.credentials')
        const r = await open('POST', '/auth/email/login', { email: address, password: pw.input.value, client: 'web' }).catch((e) => {
          throw e instanceof ApiError && e.code === 'rate_limited' ? t('err.locked') : e
        })
        finish(r, { how: 'email', email: address })
      },
      el(
        'div.foot2',
        {},
        el('button.plain', { onclick: () => withCode('reset', email.input.value) }, t('login.forgot')),
        confirm ? null : el('button.plain', { onclick: () => withCode('signup', email.input.value) }, t('login.signup')),
      ),
    )
    sheet.set(t('login.email'), [el('p.sub', {}, t('login.own')), f.el], { back: start })
  }

  function withCode(kind, v) {
    const signup = kind === 'signup'
    const email = emailField(v)
    const pw = field(t(signup ? 'login.newPw' : 'login.newPw2'), { type: 'password', autocomplete: 'new-password', name: 'new-password', maxlength: 1024 })
    const f = form(
      [email, pw, el('p.hint', {}, t('login.pwRule'))],
      t('login.next'),
      async () => {
        const address = cleanEmail(email)
        const password = pw.input.value
        await open('POST', '/auth/password/check', { password, client: 'web' })
        const ch = await open('POST', '/auth/email/start', { email: address, client: 'web' })
        code({ address, password, id: ch.challenge_id, kind })
      },
      el('p.legal', {}, ...rich('login.agreeNext', legalLinks())),
    )
    sheet.set(t(signup ? 'login.signup' : 'login.reset'), [el('p.sub', {}, t(signup ? 'login.own' : 'login.resetSub')), f.el], {
      back: () => withEmail(email.input.value),
    })
  }

  function code({ address, password, id, kind }) {
    const c = field(t('login.codeLabel'), { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, name: 'code', pattern: '[0-9]*' })
    c.input.classList.add('code')
    const err = el('p.err', { role: 'alert' })
    let busy = false
    c.input.addEventListener('input', async () => {
      c.input.value = c.input.value.replace(/\D/g, '').slice(0, 6)
      if (c.input.value.length < 6 || busy) return
      busy = true
      err.textContent = ''
      try {
        const r = await open('POST', '/auth/email/verify', { challenge_id: id, code: c.input.value, password, client: 'web' })
        return finish(r, { how: 'email', email: address })
      } catch (e) {
        // Code used, too many wrong tries, or expired: get a new one
        err.textContent = e instanceof ApiError && e.code === 'unauthenticated' ? t('err.codeExpired') : why(e)
        c.input.value = ''
        c.input.focus()
      }
      busy = false
    })
    const again = el('button.plain', { disabled: true })
    let left = RESEND_SEC
    const tick = () => {
      if (!again.isConnected) return clearInterval(timer)
      left -= 1
      again.disabled = left > 0
      again.textContent = left > 0 ? t('login.resendIn', { n: left }) : t('login.resend')
    }
    again.textContent = t('login.resendIn', { n: left })
    again.addEventListener('click', async () => {
      again.disabled = true
      err.textContent = ''
      try {
        id = (await open('POST', '/auth/email/start', { email: address, client: 'web' })).challenge_id
        left = RESEND_SEC
      } catch (e) {
        err.textContent = why(e)
        left = 5
      }
    })
    sheet.set(
      t('login.code'),
      [el('p.sub', {}, t('login.codeSent', { email: address })), el('div.stack', {}, c.el, err, el('p.center', {}, again))],
      { back: () => withCode(kind, address) },
    )
    const timer = setInterval(tick, 1000)
  }

  // ---------- Apple、Google ----------
  // Their scripts are not loaded: open a new window at their login page, which redirects back to /u/login after login, and that page hands the result back by same-origin broadcast. The chat page stays open, so typed text need not be saved.
  async function provider(kind, err) {
    err.textContent = ''
    popup?.stop()
    // The window must be opened inside the tap itself; opening after the API returns gets blocked by the browser
    const w = window.open('about:blank', '_blank')
    if (!w) {
      err.textContent = t('login.popupBlocked')
      return
    }
    w.opener = null
    const state = random()
    const bus = new BroadcastChannel('couchship-login')
    popup = {
      stop() {
        bus.close()
        popup = null
      },
    }
    try {
      const { nonce } = await open('POST', '/auth/nonce', { client: 'web' })
      const claim = await sha256(`couchship-idp-v1\n${card.login.nonce_origin}\n${nonce}`)
      bus.onmessage = async ({ data }) => {
        if (data?.state !== state) return
        popup?.stop()
        if (typeof data.token !== 'string' || !data.token) {
          err.textContent = t('err.other')
          return
        }
        try {
          const r = await open('POST', `/auth/${kind}`, {
            id_token: data.token,
            nonce,
            client: 'web',
            ...(kind === 'apple' && typeof data.code === 'string' && data.code ? { authorization_code: data.code } : {}),
          })
          finish(r, { how: kind, ...whoFrom(kind, data) })
        } catch (e) {
          err.textContent = e instanceof NetError ? t('err.net') : t('err.other')
        }
      }
      const back = `${location.origin}/u/login`
      const url = new URL(kind === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://appleid.apple.com/auth/authorize')
      const q = {
        client_id: card.login[`${kind}_client_id`],
        redirect_uri: back,
        state,
        nonce: claim,
        ...(kind === 'google'
          ? { response_type: 'id_token', scope: 'openid email profile', prompt: 'select_account' }
          : { response_type: 'code id_token', response_mode: 'form_post', scope: 'name email' }),
      }
      for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v)
      w.location = url.href
      err.textContent = t('login.waiting')
    } catch (e) {
      w.close()
      popup?.stop()
      err.textContent = why(e)
    }
  }

  start()
  return sheet
}

const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('')
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
/** Name and e-mail are only used to prefill, not trusted: the server verifies whether it is really that person */
function whoFrom(kind, data) {
  try {
    const part = data.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))))
    let name = claims.name
    if (kind === 'apple') {
      const n = data.user ? JSON.parse(data.user).name : null
      name = n ? [n.lastName, n.firstName].filter(Boolean).join(/[一-鿿぀-ヿ가-힯]/.test(`${n.lastName}${n.firstName}`) ? '' : ' ') : undefined
      if (n && !/[一-鿿぀-ヿ가-힯]/.test(name)) name = [n.firstName, n.lastName].filter(Boolean).join(' ')
    }
    return { name: typeof name === 'string' ? name : undefined, email: claims.email, hidden: String(claims.is_private_email) === 'true' }
  } catch {
    return {}
  }
}

const NAME_MAX = 20
/** "What's your name?": the name is required, the avatar can be skipped; those who have not accepted the current terms must tick. It cannot be skipped, so there is no X. */
export function askName({ card, me, how, done }) {
  const sheet = openSheet({ close: false, lift: true })
  let photo = null
  const needTerms = me.terms_version < me.terms_current
  let hint = null
  let name = me.display_name ?? ''
  if (!name && how?.name) {
    name = how.name
    hint = how.how === 'apple' ? 'name.fromApple' : 'name.fromGoogle'
  } else if (!name && how?.hidden) name = t('name.newFriend')
  else if (!name && how?.email) {
    name = how.email.split('@')[0]
    hint = 'name.fromEmail'
  }
  // The API counts length as 20 characters of the string; emoji are not cut in the middle
  while (name.length > NAME_MAX) name = [...name].slice(0, -1).join('')

  const pic = el('span', {}, avatar(88, name, me.avatar_url))
  const draw = () => pic.replaceChildren(avatar(88, f.input.value, photo ? `data:image/jpeg;base64,${photo}` : me.avatar_url))
  const err = el('p.err', { role: 'alert' })
  const pick = el('input', {
    type: 'file',
    accept: 'image/*',
    class: 'gone',
    tabindex: '-1',
    onchange: async () => {
      const file = pick.files[0]
      pick.value = ''
      if (!file) return
      err.textContent = ''
      try {
        photo = await squeeze(file)
        choose.textContent = t('name.change')
        draw()
      } catch {
        err.textContent = t('name.photoBad')
      }
    },
  })
  const choose = el('button.plain', { onclick: () => pick.click() }, t(me.avatar_url ? 'name.change' : 'name.add'))
  const clear = el('button.round.clear', { 'aria-label': t('name.clear'), onclick: () => { f.input.value = ''; f.input.focus(); sync() } }, icon('close'))
  const f = field(t('name.label'), { autocomplete: 'name', value: name, oninput: () => sync() }, clear)
  const small = el('p.hint', {}, hint ? t(hint) : null)
  const box = el('input', { type: 'checkbox', class: 'sr', onchange: () => sync() })
  const agree = needTerms
    ? el('div.agree', {}, el('label', {}, box, icon('box'), el('span', {}, ...rich('name.agree', legalLinks()))), el('p.hint', {}, t('name.rule')))
    : null
  const go = el('button.btn.main.wide.tall', { onclick: submit }, t('name.done'))
  let busy = false
  const value = () => f.input.value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim()
  const okName = () => value() !== '' && value().length <= NAME_MAX
  function sync() {
    const long = value().length > NAME_MAX
    small.textContent = long ? t('name.tooLong') : hint && f.input.value === name ? t(hint) : ''
    small.classList.toggle('bad', long)
    clear.hidden = f.input.value === ''
    if (agree) agree.querySelector('svg').replaceWith(icon(box.checked ? 'boxOn' : 'box'))
    go.setAttribute('aria-disabled', String(busy || !okName() || (needTerms && !box.checked)))
    if (!photo) draw()
  }
  async function submit() {
    if (busy || !okName()) return
    if (needTerms && !box.checked) {
      agree.classList.remove('shake')
      void agree.offsetWidth
      agree.classList.add('shake')
      return
    }
    busy = true
    err.textContent = ''
    sync()
    try {
      if (needTerms) await call('POST', '/terms/accept', { body: { terms_version: me.terms_current } })
      const got = await call('PUT', '/me/profile', { body: { display_name: value(), ...(photo ? { avatar_jpeg_b64: photo } : {}) } })
      sheet.close(true)
      done(got)
    } catch (e) {
      err.textContent = t(e instanceof NetError ? 'err.net' : 'err.other')
      busy = false
      sync()
    }
  }
  sheet.set(t('name.title'), [
    el('p.sub', {}, t('name.sub', { owner: card.display_name })),
    el('div.photo', {}, pic, choose, pick),
    f.el,
    small,
    agree,
    err,
    go,
  ])
  sync()
}

/** The photo is cropped on this device into a 256x256 JPEG (<= 64 KB) before uploading; the original never leaves */
async function squeeze(file) {
  const img = await createImageBitmap(file)
  const side = Math.min(img.width, img.height)
  const c = el('canvas', { width: 256, height: 256 })
  const g = c.getContext('2d')
  g.fillStyle = '#FFFFFF'
  g.fillRect(0, 0, 256, 256)
  g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256)
  img.close()
  for (const q of [0.85, 0.7, 0.5, 0.3]) {
    const b64 = c.toDataURL('image/jpeg', q).split(',')[1]
    if (b64.length <= 87_000) return b64
  }
  throw new Error('too big')
}
