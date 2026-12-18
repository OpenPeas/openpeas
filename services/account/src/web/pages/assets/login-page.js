// Apple and Google login redirect back here (the new window opened by login.js). Only hands the result to the chat page by same-origin broadcast, then closes; nothing is logged in or stored here.
// Google's result is after the #; Apple's comes as a form POST and the server writes it on <html data-*>.
import { empty } from './dom.js'
import { loadStrings, only, t } from './i18n.js'

const D = document.documentElement.dataset
const hash = new URLSearchParams(location.hash.slice(1))
history.replaceState(null, '', location.pathname)
const state = D.state || hash.get('state') || ''
const token = D.token || hash.get('id_token') || ''
const bus = new BroadcastChannel('couchship-login')
// code only exists for Apple (from the form): one-time, nothing can be exchanged without the server's key
bus.postMessage({ state, token, code: D.code || null, user: D.user || null })
bus.close()

loadStrings().then(() => {
  empty(document.getElementById('app'), only(t(token ? 'login.doneWindow' : 'login.failWindow')))
  if (token) setTimeout(() => window.close(), 300)
})
