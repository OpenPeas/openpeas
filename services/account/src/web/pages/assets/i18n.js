// Text: the server decides which file to use from the browser's language (or ?lang=), written on <html data-strings>.
import { el, link } from './dom.js'

const root = document.documentElement
export const lang = root.lang || 'en'
let S = {}
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
export async function loadStrings() {
  const r = await fetch(`/u/assets/${root.dataset.strings}`)
  if (!r.ok) throw new Error('strings')
  S = await r.json()
}
/** Replace {name} with the value. It does not matter if the value is text written by someone else: it is only used as text. */
export const t = (key, vars = {}) =>
  (S[key] ?? key).replace(/\{(\w+)\}/g, (whole, k) => (has(vars, k) ? String(vars[k]) : whole))

/** A line with markers like <terms>...</terms>: each marker is replaced by the element make[marker](inner text) gives; only markers written in the language file are recognized. */
export function rich(key, make, vars) {
  const out = []
  let at = 0
  const s = S[key] ?? key
  const fill = (x) => x.replace(/\{(\w+)\}/g, (w, k) => (vars && has(vars, k) ? String(vars[k]) : w))
  for (const m of s.matchAll(/<(\w+)>(.*?)<\/\1>/g)) {
    out.push(fill(s.slice(at, m.index)), make[m[1]]?.(fill(m[2])) ?? fill(m[2]))
    at = m.index + m[0].length
  }
  out.push(fill(s.slice(at)))
  return out
}
export const legalLinks = () => ({
  terms: (s) => link('', root.dataset.terms, s),
  privacy: (s) => link('', root.dataset.privacy, s),
})

/** Short date: Chinese style, "Dec 4", "4 déc." */
export function day(ms) {
  const d = new Date(ms)
  if (lang.startsWith('zh')) return `${d.getMonth() + 1} 月 ${d.getDate()} 日` // zh-ok: Chinese date format
  return new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' }).format(d)
}
export function bytes(n) {
  const mb = n >= 1024 * 1024
  const v = mb ? n / 1024 / 1024 : Math.max(1, n / 1024)
  const unit = lang === 'fr' ? (mb ? 'Mo' : 'Ko') : mb ? 'MB' : 'KB'
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: mb && v < 10 ? 1 : 0 }).format(v)} ${unit}`
}

/** A page that says one thing: one big line, one small line, at most one button */
export function only(title, sub, action) {
  return el(
    'div.only',
    {},
    el('h1', {}, title),
    sub ? el('p', {}, sub) : null,
    action ?? null,
  )
}
