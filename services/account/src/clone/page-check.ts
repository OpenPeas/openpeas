// Pre-publish check of pages the clone builds (S6b; architecture-people 10.6, 13.1, 13.5; protocol-people 8.5 "pre-publish check").
// All rules live in page-rules.json (the Rust version in the desktop core is tested against the same rules and the same fixtures in docs/protocol/samples/people/page-check/, both must agree);
// this file only holds how they are applied: first turn the page into several "seen through" forms (lowercased, entities and escapes decoded, concatenated strings joined, comments removed) and run every rule on each form;
// then, ignoring context, treat every `<letter` as a tag and split out its attributes (also inside comments, scripts and strings: better to over-block).
// Every step is a single pass from start to end (collapse whitespace before joining strings, comments are scanned by hand, no rule uses backtracking constructs), plus a few overall caps; hitting a cap stops the check and counts as failed;
// the whole thing also runs in a worker thread with a time and memory limit (page-check-pool.ts): no page, however hard to check, can stall others.
// It only guards against honest writing and common evasions, not deliberately twisted code; real network access is blocked by response headers and the outer page (page-shell.ts; which header covers what is in api-account.md 2.17).
import { readFileSync } from 'node:fs'

interface Rules {
  version: number
  max_bytes: number
  reasons: Record<string, { say: string; fix: string }>
  namespaces: string
  has_input: string
  css_url: string
  css_url_ok: string
  url_attrs: string[]
  url_value_ok: string
  link_tags: string[]
  link_value_ok: string
  meta_http_equiv_ok: string[]
  max_attributes: number
  max_tags: number
  max_depth: number
  max_attr_chars: number
  max_script_chars: number
  scan_factor: number
  no_depth: string[]
  words: { latin: string[]; cjk: string[]; skip: string[] }
  /** any: at least one of these strings must appear for the rule to possibly match (finding strings first is much faster); rules without it always run */
  rules: { reason: string; scope: 'page' | 'script' | 'input'; pattern: string; any?: string[] }[]
}
export const RULES: Rules = JSON.parse(readFileSync(new URL('page-rules.json', import.meta.url), 'utf8'))
export const PAGE_MAX_BYTES = RULES.max_bytes

export interface PageProblem {
  /** The fixed set, in the order of reasons in page-rules.json */
  reason: string
  /** One sentence saying what is wrong */
  say: string
  /** Tells the AI writing the page how to fix it */
  fix: string
  /** The matched snippet (at most 80 characters, already decoded and lowercased) */
  at?: string
}

const compiled = RULES.rules.map((r) => ({ ...r, re: new RegExp(r.pattern, 'u') }))
const NAMESPACES = new RegExp(RULES.namespaces, 'gu')
const HAS_INPUT = new RegExp(RULES.has_input, 'u')
const CSS_URL = new RegExp(RULES.css_url, 'gu')
const CSS_URL_OK = new RegExp(RULES.css_url_ok, 'u')
const URL_OK = new RegExp(RULES.url_value_ok, 'u')
const LINK_OK = new RegExp(RULES.link_value_ok, 'u')

// ---------- decoding ----------
/** Anything that looks like a space counts as a space (inside scripts they are whitespace too) */
const spaces = (s: string) => s.replace(/[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g, ' ')
const lower = (s: string) => s.replace(/[A-Z]+/g, (x) => x.toLowerCase())
/** Code point to character: newline, tab and other control characters become nothing (browsers drop them when reading URLs); uppercase becomes lowercase */
const charOf = (n: number): string =>
  !Number.isFinite(n) || n < 0x20 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? '' : spaces(lower(String.fromCodePoint(n)))
const NAMED: Record<string, string> = {
  tab: '', newline: '', nbsp: ' ', colon: ':', sol: '/', bsol: '\\', period: '.', comma: ',', semi: ';', lpar: '(', rpar: ')',
  lsqb: '[', lbrack: '[', rsqb: ']', rbrack: ']', lcub: '{', lbrace: '{', rcub: '}', rbrace: '}', quot: '"', apos: "'", grave: '`',
  lt: '<', gt: '>', amp: '&', equals: '=', plus: '+', num: '#', lowbar: '_', hyphen: '-', dash: '-', quest: '?', excl: '!',
  commat: '@', dollar: '$', percnt: '%', ast: '*', midast: '*', vert: '|', verbar: '|',
}
const entities = (s: string) =>
  s
    .replace(/&#x([0-9a-f]{1,8});?/g, (_, h) => charOf(Number.parseInt(h, 16)))
    .replace(/&#([0-9]{1,8});?/g, (_, d) => charOf(Number(d)))
    .replace(/&([a-z]{2,8});/g, (m, n) => NAMED[n] ?? m)
    .replace(/&(lt|gt|amp|quot)\b/g, (_, n) => NAMED[n])
const jsEscapes = (s: string) =>
  s
    .replace(/\\u\{([0-9a-f]{1,6})\}/g, (_, h) => charOf(Number.parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/g, (_, h) => charOf(Number.parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/g, (_, h) => charOf(Number.parseInt(h, 16)))
    .replace(/\\([0-7]{2,3})/g, (_, o) => charOf(Number.parseInt(o, 8)))
    .replace(/\\(\r\n|\n|\r)/g, '')
    .replace(/\\\//g, '/')
    .replace(/\\[bfnrtv]/g, '')
    .replace(/\\([acdeg-mo-qsw-z])/g, '$1')
const cssEscapes = (s: string) =>
  s.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/g, (_, h) => charOf(Number.parseInt(h, 16))).replace(/\\([^0-9a-f\s])/g, '$1')
/** Decode repeatedly until nothing changes, at most three passes (for nested encodings) */
function decode(s: string): string {
  for (let i = 0; i < 3; i++) {
    const next = jsEscapes(entities(s))
    if (next === s) break
    s = next
  }
  return s
}
/** Steps taken or characters collected exceeded the cap: stop checking, count as failed */
class Tangled extends Error {}
/** Remove block comments: from an unterminated opener on, the rest is kept as is (nothing after it could close it either) */
function dropComments(s: string): string {
  let out = ''
  let from = 0
  for (;;) {
    const open = s.indexOf('/*', from)
    const close = open < 0 ? -1 : s.indexOf('*/', open + 2)
    if (close < 0) break
    out += s.slice(from, open)
    from = close + 2
  }
  return (out + s.slice(from)).replace(/(^|[\s;,{}()])\/\/[^\n]*/g, '$1')
}
const isQuote = (c: string) => c === '"' || c === "'" || c === '`'
/** ['ht','tps'].join('') → "https". Whitespace is already collapsed, at most one space between. An unmatched [ is skipped after a one-char look-ahead; total steps are capped */
function joinArrays(s: string): string {
  if (!s.includes('.join(') && !s.includes('. join(')) return s
  const max = s.length * 4 + 4096
  let steps = 0
  let out = ''
  let from = 0
  for (let at = s.indexOf('['); at >= 0; at = s.indexOf('[', Math.max(at + 1, from))) {
    let i = at + 1
    const skip = () => {
      if (s[i] === ' ') i++
    }
    const parts: string[] = []
    let ok = false
    for (;;) {
      skip()
      if (s[i] === ']') {
        ok = parts.length > 0
        i++
        break
      }
      if (!isQuote(s[i])) break
      const close = s.indexOf(s[i], i + 1)
      steps += (close < 0 ? s.length : close) - i + 1
      if (steps > max) throw new Tangled()
      if (close < 0) break
      parts.push(s.slice(i + 1, close))
      i = close + 1
      skip()
      if (s[i] === ',') i++
      else if (s[i] !== ']') break
    }
    if (!ok) continue
    const tail = /^ ?\. ?join\( ?(?:""|''|``) ?\)/.exec(s.slice(i, i + 16))
    if (!tail) continue
    out += `${s.slice(from, at)}"${parts.join('')}"`
    from = i + tail[0].length
  }
  return out + s.slice(from)
}
/** Join split-up strings back together: 'loc' + 'ation', ['ht','tps'].join(''), `${'loc'}ation`, 'loc'.concat('ation'). Comments must be removed and whitespace collapsed first */
function join(s: string): string {
  for (let i = 0; i < 2; i++) {
    s = joinArrays(s)
      .replace(/\$\{ ?["'`]([^"'`{}]*)["'`] ?\}/g, '$1')
      .replace(/["'`] ?\. ?concat\( ?["'`]/g, '')
      .replace(/["'`] ?\)? ?\+ ?\(? ?["'`]/g, '')
  }
  return s
}
/** Collapse runs of whitespace into one space: \s in the rules then only ever meets one, so a huge block of spaces cannot slow them down */
const squash = (s: string) => s.replace(/[ \t\n\r\f]+/g, ' ')
const noNamespaces = (s: string) => s.replace(NAMESPACES, '$2')

/** The several readings of the same code, each one is checked */
function views(src: string): string[] {
  const raw = lower(spaces(src))
  const decoded = decode(raw)
  const all = [squash(raw), squash(decoded), join(squash(dropComments(decoded))), squash(cssEscapes(raw))].map(noNamespaces)
  return all.filter((v, i) => all.indexOf(v) === i)
}

// ---------- splitting tags ----------
interface Tag {
  name: string
  attrs: [string, string][]
  /** Where the tag ends (just after `>`) */
  end: number
}
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'
/** Splitting a whole page: how many characters were examined and how many characters of attribute values were collected; every `<` is split onward and nested ones re-read the same text, so a total is needed */
interface Work {
  left: number
  attrs: number
}
/** Split one tag from the `<` at position at; returns null if it is not a tag; 'too_many' if there are too many attributes */
function tagAt(s: string, at: number, work: Work): Tag | 'too_many' | null {
  let i = at + 1
  while (i < s.length && i - at <= 40 && /[a-z0-9:_-]/.test(s[i])) i++
  const name = s.slice(at + 1, i)
  if (!/^[a-z]/.test(name) || (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>')) return null
  const attrs: [string, string][] = []
  for (;;) {
    while (i < s.length && (isSpace(s[i]) || s[i] === '/')) i++
    if (i >= s.length) return { name, attrs, end: i }
    if (s[i] === '>') return { name, attrs, end: i + 1 }
    if (attrs.length >= RULES.max_attributes) return 'too_many'
    const began = i
    const from = i++
    while (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>' && s[i] !== '=') i++
    const key = s.slice(from, i)
    while (i < s.length && isSpace(s[i])) i++
    let value = ''
    if (s[i] === '=') {
      i++
      while (i < s.length && isSpace(s[i])) i++
      const quote = s[i]
      if (quote === '"' || quote === "'") {
        const close = s.indexOf(quote, i + 1)
        value = s.slice(i + 1, close < 0 ? s.length : close)
        i = close < 0 ? s.length : close + 1
      } else {
        const start = i
        while (i < s.length && !isSpace(s[i]) && s[i] !== '>') i++
        value = s.slice(start, i)
      }
    }
    attrs.push([key, value])
    work.left -= i - began
    work.attrs -= value.length
    if (work.left < 0 || work.attrs < 0) throw new Tangled()
  }
}
/** URL form: entities decoded, newlines and tabs removed, leading spaces removed, same as how browsers read a URL */
const urlValue = (v: string) => entities(v).replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '')

// ---------- words ----------
/** Same comparison as the mobile one (maskHit in apps/mobile/src/people/moderation/words.ts): NFKC then lowercase; Latin words match as whole words, CJK words match after removing whitespace and punctuation */
const norm = (s: string) => s.normalize('NFKC').toLowerCase()
const tokens = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const LATIN = RULES.words.latin.map((w) => tokens(norm(w)).join(' '))
const CJK = RULES.words.cjk.map((w) => norm(w).replace(/[\s\p{P}\p{S}_]+/gu, ''))
/** Whether a short piece of text contains a forbidden word; returns the word that matched */
export function badWord(text: string): string | null {
  const n = norm(text)
  const padded = ` ${tokens(n).join(' ')} `
  const latin = LATIN.find((w) => padded.includes(` ${w} `) || (w.includes(' ') && padded.includes(` ${w.replace(/ /g, '')} `)))
  if (latin) return latin
  const sq = squeeze(n)
  return CJK.find((w) => sq.includes(w)) ?? null
}
const squeeze = (n: string) => n.replace(/[\s\p{P}\p{S}_]+/gu, '')
/** The whole page: after decoding entities and escapes, split at tags, quotes and newlines and compare piece by piece, so two words separated by a tag cannot join into one. Check first whether the page contains these words at all; if not, no need to split */
function badWordIn(html: string): string | null {
  const text = jsEscapes(entities(html))
  const n = norm(text)
  const sq = squeeze(n)
  if (!LATIN.some((w) => n.includes(w.split(' ')[0])) && !CJK.some((w) => sq.includes(w))) return null
  let last = ''
  for (const part of text.split(/[<>"'`\n\r]+/)) {
    if (part.length < 2 || part === last) continue
    last = part
    const w = badWord(part)
    if (w) return w
  }
  return null
}

/**
 * The name of the person it is built for is let through: when the name happens to be a listed word (Dick), occurrences written like their name and standing alone do not count, while "dick" still blocks.
 * CJK words are not let through (nobody is really called that). The Rust version in the desktop core does the same (without_name in page_check.rs).
 */
function withoutName(text: string, name: string): string {
  const n = name.trim()
  if (!n || !text.includes(n)) return text
  const sq = squeeze(norm(n))
  if (CJK.some((w) => sq.includes(w))) return text
  const word = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c)
  let out = ''
  let from = 0
  for (let at = text.indexOf(n); at >= 0; at = text.indexOf(n, from)) {
    const end = at + n.length
    out += text.slice(from, at) + (word(text[at - 1]) || word(text[end]) ? n : ' ')
    from = end
  }
  return out + text.slice(from)
}

const BAD_CHARS = /[\u0000-\u0008\u000b\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const around = (s: string, at: number) => s.slice(Math.max(0, at - 10), at + 70).trim()

/** Check one page. No problems returns an empty array; otherwise all problems are reported at once so the AI writing the page can fix them in one pass. noAny is for tests only: skips the "find strings first" step. name: who the page is built for */
export function checkPage(title: string, html: string, noAny = false, name = ''): PageProblem[] {
  const found = new Map<string, string | undefined>()
  const hit = (reason: string, at?: string) => {
    if (!found.has(reason)) found.set(reason, at?.slice(0, 80))
  }
  try {
    look(title, html, hit, (r) => found.has(r), noAny, name)
  } catch (e) {
    if (!(e instanceof Tangled)) throw e
    hit('too_tangled')
  }
  return Object.entries(RULES.reasons)
    .filter(([r]) => found.has(r))
    .map(([reason, t]) => ({ reason, ...t, ...(found.get(reason) ? { at: found.get(reason) } : {}) }))
}
/** Could not finish (timeout, out of memory): counts as failed, used by page-check-pool.ts */
export const tooTangled = (): PageProblem[] => [{ reason: 'too_tangled', ...RULES.reasons.too_tangled }]

const NO_DEPTH = new Set(RULES.no_depth)
const URL_ATTRS = new Set(RULES.url_attrs)

function look(title: string, html: string, hit: (reason: string, at?: string) => void, seen: (reason: string) => boolean, noAny: boolean, name: string): void {
  // Too large: not checked further
  if (Buffer.byteLength(html, 'utf8') > RULES.max_bytes) return hit('too_big')
  if (BAD_CHARS.test(html) || /\p{Surrogate}/u.test(html)) hit('bad_chars')
  const low = lower(html)
  if (!/<[a-z]/.test(low)) hit('not_a_page')

  // Every `<letter` is split as a tag. On hitting the overall cap, stop: it can no longer be let through and the later rules need not run
  const scripts: string[] = []
  const work: Work = { left: low.length * RULES.scan_factor + 65_536, attrs: RULES.max_attr_chars }
  let room = RULES.max_script_chars
  const keep = (s: string) => {
    room -= s.length
    if (room < 0) throw new Tangled()
    scripts.push(s)
  }
  let tags = 0
  let depth = 0
  // How far the script has been collected: nested <script is not collected twice, so a page full of unclosed <script cannot keep growing
  let taken = 0
  for (let at = low.indexOf('<'); at >= 0; at = low.indexOf('<', at + 1)) {
    if (low[at + 1] === '/') {
      if (depth > 0 && !NO_DEPTH.has(/^[a-z0-9:-]{0,40}/.exec(low.slice(at + 2, at + 42))![0])) depth--
      continue
    }
    const t = tagAt(low, at, work)
    if (t === null) continue
    if (t === 'too_many') return hit('obfuscated', around(low, at))
    if (++tags > RULES.max_tags) return hit('too_big', around(low, at))
    if (!NO_DEPTH.has(t.name) && low[t.end - 2] !== '/' && ++depth > RULES.max_depth) throw new Tangled()
    if (t.name === 'script' && t.end >= taken) {
      const close = low.indexOf('</script', t.end)
      taken = close < 0 ? html.length : close
      keep(html.slice(t.end, taken))
    }
    const link = RULES.link_tags.includes(t.name)
    for (const [key, raw] of t.attrs) {
      if (/^on[a-z]/.test(key)) keep(entities(raw))
      if (t.name === 'meta' && key === 'http-equiv' && !RULES.meta_http_equiv_ok.includes(urlValue(raw).trim())) hit('refresh', around(low, at))
      if (key === 'attributename' && /^(xlink:)?href$/.test(urlValue(raw).trim())) hit('navigation', around(low, at))
      if (URL_ATTRS.has(key)) {
        const v = urlValue(raw)
        if (!(link ? LINK_OK : URL_OK).test(v)) hit(/^(javascript|vbscript):/.test(v) ? 'dynamic_code' : 'external_url', around(low, at))
      }
    }
  }

  const page = views(html)
  const script = views(scripts.join('\n;\n'))
  const input = page.some((v) => HAS_INPUT.test(v))
  for (const r of compiled) {
    if (seen(r.reason) || (r.scope === 'input' && !input)) continue
    for (const v of r.scope === 'script' ? script : page) {
      if (!noAny && r.any && !r.any.some((w) => v.includes(w))) continue
      const m = r.re.exec(v)
      if (m) {
        hit(r.reason, around(v, m.index))
        break
      }
    }
  }
  if (!seen('external_url'))
    for (const v of page)
      for (const m of v.matchAll(CSS_URL))
        if (!CSS_URL_OK.test(v.slice(m.index + m[0].length, m.index + m[0].length + 60))) {
          hit('external_url', around(v, m.index))
          break
        }

  const word = badWord(withoutName(title, name)) ?? badWordIn(withoutName(html, name))
  if (word) hit('bad_words', word)
}
