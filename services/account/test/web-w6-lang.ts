// Language of the web page tests. English is the base; W6_LANG=zh runs the same tests and clicks again in Chinese to check the Chinese layout.
// UI text is mapped from src/web/strings/en.json to zh-CN.json; the fake people and data through test/i18n/web-w6-zh.ts.
// Anything without a translation is left as is and listed at the end (missing).
import nodeAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { APPLE_NAME_ZH, DATA, PATTERNS, RE } from './i18n/web-w6-zh.ts'
import { Visitor } from './web-helpers.ts'

export const ZH_RUN = process.env.W6_LANG === 'zh'
export const LOCALE = ZH_RUN ? 'zh-CN' : 'en-US'
/** The name the fake Apple sign-in sends */
export const APPLE_NAME = ZH_RUN ? APPLE_NAME_ZH : { firstName: 'Lin', lastName: 'Xiao' }

const strings = (l: string) => JSON.parse(readFileSync(new URL(`../src/web/strings/${l}.json`, import.meta.url), 'utf8')) as Record<string, string>
const plain = (s: string) => s.replace(/<\/?\w+>/g, '')
const en = strings('en')
const zh = strings('zh-CN')
/** A UI string by key in the language of this run (for the few English strings that map to more than one Chinese one) */
export const ui = (key: string): string => plain((ZH_RUN ? zh : en)[key])

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const FORMS = ZH_RUN
  ? Object.entries(en)
      .map(([k, v]) => {
        const names: string[] = []
        const re = plain(v)
          .split(/(\{\w+\})/)
          .map((p) => (/^\{\w+\}$/.test(p) ? (names.push(p.slice(1, -1)), '(.+?)') : esc(p)))
          .join('')
        return { re: new RegExp(`^${re}$`), names, to: plain(zh[k] ?? ''), size: plain(v).replace(/\{\w+\}/g, '').length }
      })
      // A template that is only placeholders would match anything
      .filter((f) => f.size > 1 && f.to)
      .sort((a, b) => b.size - a.size)
  : []

/** Looks like text a person reads (not a code, selector, URL or number), so a missing translation is worth reporting */
const prose = (s: string) => /[A-Za-z]{2}/.test(s) && !/[/@<>=_#]/.test(s) && (/\s/.test(s) || /^[A-Z][a-z]/.test(s))

export const missing = new Set<string>()
const say = (s: string): string => {
  if (s.startsWith('https://openpeas.com/') && !s.startsWith('https://openpeas.com/zh/')) return s.replace('https://openpeas.com/', 'https://openpeas.com/zh/')
  if (DATA[s]) return DATA[s]
  if (s.endsWith('\n')) return `${say(s.slice(0, -1))}\n`
  for (const f of FORMS) {
    const m = f.re.exec(s)
    if (m) return f.to.replace(/\{(\w+)\}/g, (_, k) => say(m[f.names.indexOf(k) + 1] ?? ''))
  }
  for (const [re, to] of PATTERNS) {
    const m = re.exec(s)
    if (m) return to(m, say)
  }
  if (prose(s)) missing.add(s)
  return s
}
/** Into the language of this run; the base (English) run returns it unchanged */
export function tr<T>(x: T): T {
  if (!ZH_RUN || x === null || x === undefined) return x
  if (typeof x === 'string') return say(x) as T
  if (x instanceof RegExp) return (RE[x.source] ?? x) as T
  if (Array.isArray(x)) return x.map(tr) as T
  if (typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, tr(v)])) as T
  return x
}

/** Translates the expected side of comparisons */
export const assert: typeof nodeAssert = !ZH_RUN
  ? nodeAssert
  : (Object.assign((...a: [unknown]) => nodeAssert(...a), nodeAssert, {
      equal: (a: unknown, b: unknown, ...m: []) => nodeAssert.equal(a, tr(b), ...m),
      notEqual: (a: unknown, b: unknown, ...m: []) => nodeAssert.notEqual(a, tr(b), ...m),
      deepEqual: (a: unknown, b: unknown, ...m: []) => nodeAssert.deepEqual(a, tr(b), ...m),
    }) as unknown as typeof nodeAssert)

/** What the test looks for and types in English is translated at the browser step */
export function localize(page: any): void {
  if (!ZH_RUN) return
  const one = (proto: any, name: string, f: (...a: any[]) => any[]) => {
    const real = proto[name]
    if (!real || real.w6) return
    proto[name] = Object.assign(function (this: any, ...a: any[]) {
      return real.apply(this, f(...a))
    }, { w6: true })
  }
  const words = (o: any) => (o && typeof o === 'object' ? { ...o, ...(o.name === undefined ? {} : { name: tr(o.name) }), ...(o.hasText === undefined ? {} : { hasText: tr(o.hasText) }) } : o)
  for (const proto of [page, page.locator('a'), page.frameLocator('iframe')].map((x) => Object.getPrototypeOf(x))) {
    one(proto, 'getByText', (t, o) => [tr(t), o])
    one(proto, 'getByRole', (r, o) => [r, words(o)])
    one(proto, 'locator', (s, o) => [s, words(o)])
  }
  const P = Object.getPrototypeOf(page)
  one(P, 'fill', (s, t, ...o) => [s, tr(t), ...o])
  one(P, 'waitForFunction', (f, a, ...o) => [f, tr(a), ...o])
  one(P, 'setInputFiles', (s, f, ...o) => [s, f?.name ? { ...f, name: tr(f.name) } : f, ...o])
  one(Visitor.prototype, 'req', (m, u, b, ...o) => [m, u, tr(b), ...o])
}
