// The cancel link in the "someone is resetting your contact key" e-mail (/w/key-reset-cancel#token=...).
// The same page also handles the cancel link of the e-mail "someone is using your ID e-mail to recover the ID" (#token=...&for=id, ids/recover.ts).
// Opening does not cancel on the spot, a tap is needed: mail clients and antivirus software open links in advance. The token is after the #, and is only put into the request body on tap.
import { el, empty, link } from './dom.js'
import { loadStrings, only, t } from './i18n.js'

const app = document.getElementById('app')
const hash = new URLSearchParams(location.hash.slice(1))
const token = hash.get('token') ?? ''
const forId = hash.get('for') === 'id'
// Write both sets of text in full (the check script finds used keys by literal text)
const T = forId
  ? { title: 'idrec.title', sub: 'idrec.sub', go: 'idrec.go', done: 'idrec.done', doneSub: 'idrec.doneSub', bad: 'idrec.bad', badSub: 'idrec.badSub' }
  : { title: 'key.title', sub: 'key.sub', go: 'key.go', done: 'key.done', doneSub: 'key.doneSub', bad: 'key.bad', badSub: 'key.badSub' }
const endpoint = forId ? '/v1/ids/recover/cancel' : '/v1/people/account-key/reset/cancel'
// No token is left in the address bar
history.replaceState(null, '', location.pathname + location.search)

const home = () => link('.btn.soft', document.documentElement.dataset.home, t('gone.home'))
const bad = () => empty(app, only(t(T.bad), t(T.badSub), home()))

async function start() {
  await loadStrings()
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return bad()
  const err = el('p.err', { role: 'alert' })
  const go = el('button.btn.main.tall.wide', { onclick: cancel }, t(T.go))
  async function cancel() {
    go.disabled = true
    err.textContent = ''
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        credentials: 'omit',
      })
      if (r.status === 204) return empty(app, only(t(T.done), t(T.doneSub)))
      if (r.status === 401) return bad()
      err.textContent = t('err.other')
    } catch {
      err.textContent = t('err.net')
    }
    go.disabled = false
  }
  empty(app, el('main.plainpage', {}, el('h1', {}, t(T.title)), el('p.sub', {}, t(T.sub)), err, go))
}
start()
