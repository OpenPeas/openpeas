// What people see when they open your ID link couchship.com/u/{name} (mock-ups id-v1/5-link, 6-link-hidden).
// People without a clone only have this page (those with one still get the chat page chat.js): avatar, name, ID; "Add {name} in the app"; below it "Don't have CouchShip yet?".
// If "make my name and avatar public" is off: a grey silhouette, the ID where the name goes, and "name and avatar are not public".
// "Add in the app": if installed, open the app (couchship://u/{name}); if the page is still there after 1.5 seconds it is not installed, and the download line below wiggles (as specified, not tested).
// In a desktop browser: the button is replaced by a QR code of this page's URL, saying "scan with your phone camera" (as specified, not drawn).
import { appIcon, avatar, el, empty, link, stranger } from './dom.js'
import { loadStrings, only, t } from './i18n.js'
import qrcode from './qrcode.js'

const D = document.documentElement.dataset
const app = document.getElementById('app')

const phone = () => /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
function store() {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return D.ios
  return /Android/.test(ua) ? D.android : D.desktop
}

function qr(url) {
  const q = qrcode(0, 'M')
  q.addData(url)
  q.make()
  const n = q.getModuleCount()
  const box = el('div.id-qr', { role: 'img', 'aria-label': t('card.scan') })
  const size = 6
  const c = document.createElement('canvas')
  c.width = c.height = (n + 8) * size
  const g = c.getContext('2d')
  g.fillStyle = '#FFFFFF'
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#1F1D1A'
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) g.fillRect((k + 4) * size, (r + 4) * size, size, size)
  box.append(c)
  return box
}

function draw() {
  if (D.state === 'none') return empty(app, only(t('gone.noId'), t('gone.noIdSub'), link('.btn.soft', D.home, t('gone.home'))))
  if (D.state === 'add') return empty(app, only(t('add.title'), t('add.sub'), link('.btn.main', store(), t('banner.get'))))
  const id = D.name
  const hidden = D.hidden === '1'
  const shown = hidden ? id : D.shown || id
  const face = hidden ? stranger(88) : avatar(88, shown, D.photo || null, shown)
  const get = link('.id-get', store(), appIcon(36), el('span.words', {}, el('span.b', {}, t('card.noApp')), el('span.s', {}, t('card.again'))), el('span.get', {}, t('banner.get')))
  const open = () => {
    location.href = `couchship://u/${encodeURIComponent(id)}`
    const at = Date.now()
    setTimeout(() => {
      if (document.visibilityState === 'visible' && Date.now() - at < 3000) {
        get.classList.remove('nudge')
        void get.offsetWidth
        get.classList.add('nudge')
      }
    }, 1500)
  }
  const action = phone()
    ? el('button.btn.main', { type: 'button', onclick: open }, t('card.add', { name: shown }))
    : el('div.id-desk', {}, qr(location.href), el('p.small', {}, t('card.scan')))
  empty(
    app,
    el(
      'main.id-card',
      {},
      face,
      el('h1.id-name', {}, shown),
      hidden ? el('p.small', {}, t('card.hidden')) : el('p.id-line', {}, el('span.host', {}, `${location.host}/u/`), el('span.id', {}, id)),
      action,
      el('p.small', {}, t('card.after')),
    ),
    get,
  )
}

loadStrings().then(draw, () => empty(app, only(t('gone.net'), t('gone.netSub'))))
