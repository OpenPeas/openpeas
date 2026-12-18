// Images that can be shared: the quiz score, the card after the chat. Drawn on this device, never through the server.
import { initial } from './dom.js'
import { t } from './i18n.js'
import qrcode from './qrcode.js'

const W = 1080
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans', 'Apple SD Gothic Neo', 'Noto Sans CJK SC', 'Helvetica Neue', sans-serif"

/** Black cells of the QR code, with 4 white cells left on each side */
export function qrCells(text) {
  const q = qrcode(0, 'M')
  q.addData(text)
  q.make()
  const n = q.getModuleCount()
  const cells = []
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) cells.push([x + 4, y + 4])
  return { size: n + 8, cells }
}
export function drawQr(g, text, x, y, w) {
  const { size, cells } = qrCells(text)
  g.fillStyle = '#FFFFFF'
  g.fillRect(x, y, w, w)
  g.fillStyle = '#1D1C1A'
  const u = w / size
  for (const [cx, cy] of cells) g.fillRect(x + Math.floor(cx * u), y + Math.floor(cy * u), Math.ceil(u), Math.ceil(u))
}

/** Wrap by width: Chinese breaks after every character, other languages at spaces */
function wrap(g, text, width, max) {
  const parts = text.match(/[A-Za-z0-9'’.,:;!?@/_-]+\s*|\s+|./gu) ?? []
  const lines = ['']
  for (const p of parts) {
    const last = lines[lines.length - 1]
    if (last && g.measureText(last + p.trimEnd()).width > width) lines.push(p)
    else lines[lines.length - 1] = last + p
  }
  if (lines.length <= max) return lines
  const cut = lines.slice(0, max)
  let last = cut[max - 1]
  while (last && g.measureText(`${last}…`).width > width) last = [...last].slice(0, -1).join('')
  cut[max - 1] = `${last}…`
  return cut
}

const load = (src) =>
  new Promise((ok, no) => {
    const i = new Image()
    i.onload = () => ok(i)
    i.onerror = no
    i.src = src
  })
async function face(g, name, photo, x, y, r) {
  g.save()
  g.beginPath()
  g.arc(x + r, y + r, r, 0, Math.PI * 2)
  g.clip()
  const img = photo ? await load(photo).catch(() => null) : null
  if (img) g.drawImage(img, x, y, r * 2, r * 2)
  else {
    g.fillStyle = '#E6EDFA'
    g.fillRect(x, y, r * 2, r * 2)
    g.fillStyle = '#2552A3'
    g.font = `600 ${Math.round(r * 0.84)}px ${FONT}`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(initial(name), x + r, y + r + r * 0.04)
  }
  g.restore()
}

/** Draw one: title one line, big one line of big text (the score), lines a few rows, below it the owner's avatar, name and QR code */
export async function shareImage({ title, big, sub, lines = [], owner, photo, url }) {
  const c = document.createElement('canvas')
  const g = c.getContext('2d')
  g.font = `600 60px ${FONT}`
  const head = wrap(g, title, W - 200, 3)
  g.font = `400 46px ${FONT}`
  const body = lines.flatMap((l) => {
    const w = wrap(g, l, W - 280, 3)
    return w.map((x, i) => [x, i === w.length - 1])
  })
  const bodyH = body.reduce((h, [, end]) => h + 66 + (end ? 26 : 0), 0)
  const H = 100 + head.length * 80 + (big ? 170 : 0) + (sub ? 80 : 0) + (body.length ? bodyH + 60 : 20) + 330
  c.width = W
  c.height = H
  g.fillStyle = '#F4F2EE'
  g.fillRect(0, 0, W, H)
  g.fillStyle = '#FFFFFF'
  g.beginPath()
  if (g.roundRect) g.roundRect(40, 40, W - 80, H - 80, 64)
  else g.rect(40, 40, W - 80, H - 80) // iOS 15 has no rounded rectangle
  g.fill()
  let y = 100
  g.textAlign = 'left'
  g.textBaseline = 'top'
  g.fillStyle = '#1D1C1A'
  g.font = `600 60px ${FONT}`
  for (const l of head) {
    g.fillText(l, 100, y)
    y += 80
  }
  if (big) {
    g.fillStyle = '#B4530C'
    g.font = `700 108px ${FONT}`
    g.fillText(big, 100, y + 20, W - 200)
    y += 170
  }
  if (sub) {
    g.fillStyle = '#6E6B65'
    g.font = `400 44px ${FONT}`
    g.fillText(sub, 100, y, W - 200)
    y += 80
  }
  if (body.length) {
    y += 30
    g.font = `400 46px ${FONT}`
    g.fillStyle = '#1D1C1A'
    for (const [l, end] of body) {
      g.fillText(l, 100, y)
      y += 66 + (end ? 26 : 0)
    }
  }
  const fy = H - 320
  await face(g, owner, photo, 100, fy + 60, 56)
  g.fillStyle = '#1D1C1A'
  g.textAlign = 'left'
  g.textBaseline = 'top'
  g.font = `600 46px ${FONT}`
  g.fillText(owner, 236, fy + 66, 460)
  g.fillStyle = '#6E6B65'
  g.font = `400 34px ${FONT}`
  const hint = wrap(g, t('img.scan', { owner }), 480, 2)
  hint.forEach((l, i) => g.fillText(l, 236, fy + 126 + i * 46))
  drawQr(g, url, W - 100 - 230, fy, 230)
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('canvas'))), 'image/png'))
}
