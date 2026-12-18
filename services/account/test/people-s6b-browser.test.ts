// S6b (part 2): open the pages made by the clone in a real Chrome (headless) and see whether they can send anything out (CC-021, 104, 106).
// Only connects to this machine (*.localhost). Each technique gets its own evil site and not only HTTP is counted: a TCP connection, a UDP packet of a peer-to-peer connection, a domain lookup (the host name is searched for in the browser’s own network log),
// any one of them counts as a leak - merely resolving a domain that carries text can carry out what the visitor typed.
// Each one runs twice: "unprotected" (no response headers, no outer shell) proves the technique really sends out; with the outer shell and the response headers none may get through.
// Deliberately skips the pre-publish check: pretend the check was bypassed and see only whether the response headers, the sandbox and the outer script (page-guard.ts) hold. The "break protection" batch first breaks every native method the page can change.
// With the outer shell it runs twice: all response headers (Chrome 158), and without Connection-Allowlist (as for Safari and old Chrome that do not know it). Only the second pass shows whether the protection script holds by itself.
// Uses a temporary normal profile, not incognito: Chrome does not pre-connect in incognito, so it could not be measured.
// Needs the local Google Chrome and an installed playwright-core (either in apps/admin or the repo root); skipped when missing, and a failure when S6B_BROWSER=1.
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { checkPage } from '../src/clone/page-check.ts'
import { defuse } from '../src/clone/page-guard.ts'
import { W } from '../src/clone/i18n/page-shell.ts'
import { renderGone, renderPage, shellHeaders } from '../src/clone/page-shell.ts'
import { pageCases } from './people-s6b-cases.ts'
import { BREAK, js, type Leak, LEAKS } from './people-s6b-leaks.ts'

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const here = new URL('..', import.meta.url).pathname
const playwright = (() => {
  for (const from of [here, `${here}../../apps/admin/`, `${here}../../`]) {
    try {
      return createRequire(`${from}x.js`)('playwright-core')
    } catch {}
  }
  return null
})()
const ready = playwright !== null && existsSync('/Applications/Google Chrome.app')
const SKIP = ready || process.env.S6B_BROWSER === '1' ? {} : { skip: 'no Chrome or playwright-core' }

// ---------------------------------------------------------------- run
let browser: any
let site: http.Server
let S = ''
const tmp = mkdtempSync(path.join(os.tmpdir(), 'pp-s6b-'))
const netlog = path.join(tmp, 'net.json')
const pages = new Map<string, { html: string; headers: Record<string, string> }>()
const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const OWNER = { name: 'Ning Zhou', publicName: 'zhou.ning', chatUrl: 'https://couchship.example/u/zhou.ning', avatarB64: null }
const HEADERS = shellHeaders('https://couchship.example')
/** Browsers that do not know Connection-Allowlist */
const { 'connection-allowlist': _, ...OLD_HEADERS } = HEADERS
/** Known not to be fully blocked in those browsers: the request is blocked but old Chrome still opens a connection first */
const KNOWN = /changing location/
const REPORT = 'https://couchship.example/u/report?page=pg_0eb236e50de35c59c03b6362&u=zhou.ning'
const shell = (html: string) => ({ html: renderPage({ title: 'Test', owner: OWNER, reportUrl: REPORT, content: { html } }), headers: HEADERS })
let n = 0
async function open(p: { html: string; headers: Record<string, string> }, wait: number) {
  const url = `/p/${++n}`
  pages.set(url, p)
  const page = await browser.newPage()
  await page.setViewportSize({ width: 390, height: 844 }).catch(() => {})
  await page.goto(S + url).catch(() => {})
  await page.waitForTimeout(wait)
  return page
}
interface Seen {
  host: string
  hits: string[]
  footer?: string
}
/** One technique, one evil site of its own */
async function attack(i: number, l: Leak, how: 'bare' | 'safe' | 'old'): Promise<Seen> {
  const safe = how !== 'bare'
  const hits: string[] = []
  const evil = http.createServer((q, r) => {
    hits.push(`HTTP ${q.url}`)
    r.setHeader('access-control-allow-origin', '*')
    r.end('x')
  })
  evil.on('connection', () => hits.push('TCP'))
  evil.on('upgrade', (_q, sock) => sock.destroy())
  const port = await listen(evil)
  const udp = dgram.createSocket('udp4')
  udp.on('message', () => hits.push('UDP'))
  const U = await new Promise<number>((r) => udp.bind(0, '127.0.0.1', () => r(udp.address().port)))
  const host = `s6b-${i}-${how}.localhost`
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>${l.body(`http://${host}:${port}`, U)}</body></html>`
  const page = await open(how === 'bare' ? { html, headers: {} } : how === 'safe' ? shell(html) : { ...shell(html), headers: OLD_HEADERS }, 400)
  // the unprotected one waits until it arrives; the protected one waits long enough
  for (let k = 0; k < (safe ? 12 : 25) && (safe || hits.length === 0); k++) await page.waitForTimeout(200)
  const footer = safe ? await page.locator('footer').innerText().catch(() => '(the outer shell is gone)') : undefined
  await page.close()
  evil.close()
  evil.closeAllConnections()
  udp.close()
  return { host, hits: [...new Set(hits)], footer }
}
const seen = new Map<string, { bare?: Seen; safe: Seen; old?: Seen }>()
before(
  async () => {
    if (SKIP.skip) return
    site = http.createServer((q, r) => {
      const p = pages.get(q.url ?? '')
      r.writeHead(p ? 200 : 404, p ? { 'content-type': 'text/html; charset=utf-8', ...p.headers } : {}).end(p?.html)
    })
    S = `http://page.localhost:${await listen(site)}`
    browser = await playwright.chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      channel: 'chrome',
      headless: true,
      locale: 'zh-CN',
      // the test tool turns pre-connect off by itself, so allow it; record the browser’s network log and look for domain lookups in it afterwards
      ignoreDefaultArgs: ['--disable-background-networking'],
      args: [`--log-net-log=${netlog}`],
    })
    const todo = Object.entries(LEAKS).flatMap(([name, l], i) => [
      ...(l.free ? [] : [async () => void (seen.get(name)!.bare = await attack(i, l, 'bare'))]),
      async () => void (seen.get(name)!.safe = await attack(i, l, 'safe')),
      async () => void (seen.get(name)!.old = await attack(i, l, 'old')),
    ])
    for (const name of Object.keys(LEAKS)) seen.set(name, { safe: { host: '', hits: ['did not run'] } })
    await Promise.all(Array.from({ length: 8 }, async () => { for (let f = todo.shift(); f; f = todo.shift()) await f() }))
  },
  { timeout: 300_000 },
)
after(async () => {
  await browser?.close().catch(() => {})
  site?.close()
  rmSync(tmp, { recursive: true, force: true })
})

for (const [name, l] of Object.entries(LEAKS))
  test(name, SKIP, () => {
    const r = seen.get(name)!
    // dns-prefetch only resolves the domain without connecting, and is checked in the last test, "domain lookups"
    if (!l.free && !name.includes('dns-prefetch')) assert.ok(r.bare!.hits.length > 0, 'nothing received even when unprotected: this test cannot detect anything')
    assert.deepEqual(r.safe.hits, [], 'leaked once the outer shell is on')
    if (KNOWN.test(name)) assert.ok(!r.old!.hits.some((h) => h !== 'TCP'), 'in a browser that does not know that header the request should still be blocked')
    else assert.deepEqual(r.old!.hits, [], 'leaked in a browser that does not know Connection-Allowlist')
    // the outer shell is still there: the signature, the report link and the small print are all visible
    assert.match(r.safe.footer!, new RegExp(`${esc(W['zh-CN'].by.replace('{o}', OWNER.name))}\\s+${esc(W['zh-CN'].note)}\\s+${esc(W['zh-CN'].report)}`))
  })

test('a second navigation is caught by the outer shell and replaced by one sentence; clicking a # link in the page does not count as navigating and it scrolls', SKIP, async () => {
  const a = await open(shell(`<b>x</b><script>setTimeout(function(){location.href='${S}/x'},500)</script>`), 1300)
  assert.match(await a.locator('#made').innerText(), new RegExp(esc(W['zh-CN'].blocked)))
  await a.close()
  const b = await open(shell('<a id="go" href="#end">down</a><div style="height:3000px"></div><p id="end">bottom</p>'), 300)
  const f = b.frames()[1]
  await f.click('#go')
  await b.waitForTimeout(1200)
  assert.ok((await f.evaluate('scrollY')) > 500, 'did not scroll down')
  assert.equal(await b.locator('iframe#made').count(), 1)
  await b.close()
})

test('password fields: ones the check missed or that a script only changed later also become plain inputs on the spot; the same when protection is broken first', SKIP, async () => {
  for (const first of ['', js(BREAK)]) {
    const p = await open(
      shell(`${first}<input id="a" type="PassWord"><div id="d"></div><script>var d=document.getElementById('d');d.innerHTML='<input id="b" type="password">';var c=document.createElement("input");c.id="c";c.type="password";document.body.appendChild(c);var e=document.createElement("input");e.id="e";document.body.appendChild(e);e.setAttribute("type","password");setTimeout(function(){document.getElementById("a").type="password"},100)</script>`),
      500,
    )
    for (const id of ['a', 'b', 'c', 'e']) assert.equal(await p.frames()[1].evaluate(`document.getElementById('${id}').type`), 'text', id)
    await p.close()
  }
})

test('the pages that pass the check still work inside the outer shell: scripts run without errors; the fruit-catching game responds and the score changes', SKIP, async () => {
  for (const c of pageCases('pass')) {
    assert.deepEqual(checkPage(c.title, c.html, false, c.for_name), [])
    const p = await browser.newPage()
    const errors: string[] = []
    p.on('pageerror', (e: Error) => errors.push(e.message))
    p.on('console', (m: any) => m.type() === 'error' && !/favicon/.test(m.location()?.url ?? '') && errors.push(m.text()))
    const url = `/p/${++n}`
    pages.set(url, shell(c.html))
    await p.goto(S + url)
    await p.waitForTimeout(250)
    assert.deepEqual(errors, [], c.name)
    await p.close()
  }
  const p = await open(shell(pageCases('pass')[0].html), 400)
  const f = p.frames()[1]
  // drag the basket after the lowest fruit until one is caught
  await f.evaluate('setInterval(() => { const g = fruits.reduce((a, b) => (a && a.y > b.y ? a : b), null); if (g) basket = g.x }, 16)')
  for (let i = 0; i < 250 && !(await f.evaluate('score')); i++) await p.waitForTimeout(100)
  assert.notEqual(await f.locator('#score').innerText(), '0')
  await f.click('.btn')
  assert.equal(await f.locator('#left').innerText(), '3')
  await p.close()
})

test('the protection script does not get in the way of ordinary code: innerHTML, templates, cloneNode, createElement, SVG, shadow DOM and web components all still work', SKIP, async () => {
  const p = await open(
    shell(`<template id="t"><li class="row">a row</li></template><ul id="u"></ul><div id="d"></div>${js(`
var r=[];u.appendChild(t.content.cloneNode(true));u.appendChild(document.importNode(t.content,true));r.push(u.children.length===2);
d.innerHTML='<b onclick="window.hit=1">tap</b><svg><circle r="4"/></svg>';d.querySelector('b').click();r.push(window.hit===1,d.querySelector('circle') instanceof SVGCircleElement);
d.insertAdjacentHTML('beforeend','<i>end</i>');r.push(d.lastChild.textContent==='end');
var s=document.createElementNS('http://www.w3.org/2000/svg','path');r.push(s instanceof SVGPathElement);
var h=document.createElement('div');h.attachShadow({mode:'open'}).innerHTML='<p>shade</p>';document.body.appendChild(h);r.push(h.shadowRoot.querySelector('p').textContent==='shade');
class C extends HTMLElement{connectedCallback(){this.textContent='item'}};customElements.define('c-c',C);var c=document.createElement('c-c');document.body.appendChild(c);r.push(c.textContent==='item');
r.push(d.cloneNode(true).children.length===3,typeof RTCPeerConnection==='undefined');window.r=r`)}`),
    300,
  )
  assert.deepEqual(await p.frames()[1].evaluate('window.r'), Array(9).fill(true))
  await p.close()
})

test('frames, links and declarative shadow DOM written directly in the page get renamed and nothing else changes by a single character', () => {
  assert.equal(defuse('<IFrame srcdoc="x"></iframe><LINK rel=a><template shadowRootMode=open>'), '<x-IFrame x-srcdoc="x"></x-iframe><x-LINK rel=a><template x-shadowRootMode=open>')
  for (const c of pageCases('pass').filter((c) => !/http-equiv/i.test(c.html))) assert.equal(defuse(c.html), c.html, c.name)
})

test('the outer shell and the withdrawn page: the signature links back to the chat, the report carries the id and the owner name; the text follows the browser language; tags in the owner name do not run', SKIP, async () => {
  const p = await open(shell('<h1>Game</h1>'), 200)
  assert.equal(await p.locator('a.by').getAttribute('href'), 'https://couchship.example/u/zhou.ning')
  assert.equal(await p.locator('a.rp').getAttribute('href'), REPORT)
  assert.match(await p.locator('.tip').innerText(), new RegExp(esc(W['zh-CN'].tip)))
  // a browser in another language: all six switch over
  for (const [lang, table] of [
    ['en-US', 'en'],
    ['ja', 'ja'],
    ['ko-KR', 'ko'],
    ['fr-CA', 'fr'],
    ['es-MX', 'es'],
    ['zh-TW', 'zh-CN'],
    ['de', 'en'],
  ] as const) {
    const q = await browser.newPage()
    await q.addInitScript(`Object.defineProperty(navigator,'languages',{get:()=>['${lang}']})`)
    await q.goto(p.url())
    assert.match(await q.locator('.by').innerText(), new RegExp(esc(W[table].by.replace('{o}', OWNER.name))), lang)
    assert.match(await q.locator('.note').innerText(), new RegExp(esc(W[table].note)), lang)
    await q.close()
  }
  await p.close()
  const evilName = { name: '</script><img src=x onerror=1><b>{o}', publicName: null, chatUrl: null, avatarB64: null }
  const g = await open({ html: renderGone('expired', evilName), headers: HEADERS }, 200)
  assert.equal(await g.locator('h1').innerText(), W['zh-CN'].expired)
  assert.equal(await g.locator('.name').innerText(), evilName.name)
  assert.equal(await g.locator('img').count(), 0)
  await g.close()
})

test('domain lookups: the browser’s network log has every unprotected evil site and none of the protected ones (kept last: the browser must be closed before the log is fully written)', SKIP, async () => {
  await browser.close()
  const raw = readFileSync(netlog, 'utf8')
  const missing: string[] = []
  const leaked: string[] = []
  for (const [name, r] of seen) {
    if (r.bare && !name.startsWith('Peer-to-peer connection') && !raw.includes(r.bare.host)) missing.push(name)
    if (raw.includes(r.safe.host)) leaked.push(name)
    if (!KNOWN.test(name) && raw.includes(r.old!.host)) leaked.push(`${name} (without Connection-Allowlist)`)
  }
  assert.deepEqual(missing, [], 'not in the log even when unprotected: cannot be counted')
  assert.deepEqual(leaked, [], 'with the outer shell on, the log contains the domains of these evil sites')
})
