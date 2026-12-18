// The wrapper around a clone-made page, and the page shown once it has been taken down (clone and contacts S6b, architecture-people 10.6 and 10.7).
// The model's whole page goes into an iframe with no permissions (scripts only); the outer page handles the notice on top and the byline and report link below. Sending data out is blocked in three layers:
// 1. Response-header CSP (SHELL_CSP below): the iframe inherits it, which blocks network access, forms, and outside images and scripts; the outer page's frame-src 'none' stops the iframe from navigating away
//    (changing location, clicking links, meta refresh): the request is blocked before it is sent (verified in Chrome 158 and WebKit on 2026-12-12, see the test log).
// 2. The iframe's sandbox="allow-scripts": no same-origin, popups, forms, top navigation or downloads.
// 3. The script at the very start of the iframe (page-guard.ts): closes the entry points that headers cannot cover, such as peer-to-peer connections and preconnecting to other sites.
// The text here comes in six languages (the page picks one by the browser language); the page is prepared ahead of time as one copy and cannot be rendered per visitor.
import { defuse, PAGE_GUARD } from './page-guard.ts'
import { W, type Words } from './i18n/page-shell.ts'
import { DOWNLOAD_URL, escapeHtml, MAIL_LANGS, type MailLang } from '../mail/templates.ts'

/** Used by both the page and the taken-down page. deploy/aws/made-pages/main.tf has a copy too; a test checks that the two are identical. */
export const SHELL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  'trusted-types default',
  'sandbox allow-scripts',
].join('; ')

/**
  * Connection-Allowlist (honoured from Chrome 158; other browsers ignore it): apart from the listed origins, this page and the frame inside it may not open any connection at all,
  * including DNS resolution, preconnect and peer-to-peer connections. It covers what frame-src 'none' cannot: when a script changes location the request is blocked, but Chrome still resolves the domain and opens a connection first.
  * The list holds only our own site, so the byline, report and download links below still work.
 */
export const allowlist = (origins: string[]): string => `(${[...new Set(origins)].map((o) => `"${o}/*"`).join(' ')})`
export const shellHeaders = (webOrigin: string | null): Record<string, string> => ({
  ...SHELL_HEADERS,
  'connection-allowlist': allowlist([...(webOrigin ? [webOrigin] : []), new URL(DOWNLOAD_URL).origin]),
})

/** Everything except connection-allowlist (which depends on where the main site is, see shellHeaders) */
export const SHELL_HEADERS: Record<string, string> = {
  'content-security-policy': SHELL_CSP,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-dns-prefetch-control': 'off',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy':
    'accelerometer=(), bluetooth=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), serial=(), usb=(), web-share=(), xr-spatial-tracking=()',
  'strict-transport-security': 'max-age=31536000',
}
/** How long the CDN and browsers keep it: after a page is taken down, withdrawn or replaced by a screenshot, it takes at most this long until nobody can see the original. The emergency stop must finish within 5 minutes, so this is short */
export const PAGE_CACHE = 'public, max-age=60'

export type GoneWhy = 'expired' | 'deleted' | 'taken_down'
export interface PageOwner {
  name: string
  /** Public name; absent if no address was chosen or the address is disabled */
  publicName: string | null
  /** Back to chatting with their clone: openpeas.com/u/{name}; absent if there is no address or it is disabled */
  chatUrl: string | null
  avatarB64: string | null
}

export const SHELL_LANGS = MAIL_LANGS

/** The whole page inside the iframe: our script first, then the model's. The doctype comes first so the page does not fall into quirks mode */
export const innerDoc = (html: string): string =>
  `<!doctype html><script>${PAGE_GUARD}</script>${defuse(html.replace(/^\s*<!doctype[^>]*>/i, ''))}`

/** JSON for use inside <script>: it cannot close the script tag */
const inScript = (v: unknown) =>
  JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

/** Swap the data-t texts by the browser language. {o} becomes the owner's name and the product name is bolded; with scripts off the English default stays */
const pickLang = (owner: PageOwner | null) => `(function(){
var T=${inScript(W)},o=${inScript(owner?.name ?? '')},l=null;
(navigator.languages||[navigator.language||'']).some(function(x){x=String(x).toLowerCase();var k=x.indexOf('zh')===0?'zh-CN':x.slice(0,2);if(T[k]){l=k;return true}return false});
l=l||'en';document.documentElement.lang=l;
window.say=function(el,k){el.textContent='';T[l][k].split(/(\\{o\\}|OpenPeas)/).forEach(function(p){if(p==='OpenPeas'){var b=document.createElement('b');b.textContent=p;el.appendChild(b)}else if(p)el.appendChild(document.createTextNode(p==='{o}'?o:p))})};
document.querySelectorAll('[data-t]').forEach(function(e){window.say(e,e.getAttribute('data-t'))})
})();`

const words = (key: keyof Words, owner: PageOwner | null): string =>
  escapeHtml(W.en[key])
    .replace('OpenPeas', '<b>OpenPeas</b>')
    .replace('{o}', () => escapeHtml(owner?.name ?? ''))
const say = (tag: string, key: keyof Words, owner: PageOwner | null, attrs = '') =>
  `<${tag}${attrs} data-t="${key}">${words(key, owner)}</${tag}>`

const avatar = (o: PageOwner, size: number): string =>
  o.avatarB64
    ? `<img class="av" width="${size}" height="${size}" alt="" src="data:image/jpeg;base64,${o.avatarB64}">`
    : `<span class="av" aria-hidden="true" style="width:${size}px;height:${size}px;line-height:${size}px;font-size:${Math.round(size * 0.45)}px">${escapeHtml([...o.name][0] ?? '')}</span>`

const HEAD = (title: string, css: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light"><title>${escapeHtml(title)}</title><style>
*{box-sizing:border-box}html,body{margin:0;height:100%}body{background:#f4f2ee;color:#1d1c1a;font:15px/21px -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}b{font-weight:600}.av{border-radius:50%;flex:none;display:block;object-fit:cover;background:#f6d9bf;color:#8a3f08;text-align:center;font-weight:600}
${css}</style></head><body>`

export interface ShellInput {
  title: string
  owner: PageOwner
  /** Where the report page is (openpeas.com/u/report?page=…&u=…); absent for servers without a web address */
  reportUrl: string | null
  /** The whole page, or just a screenshot (the operator switched it to screenshot_only; no jpeg = no screenshot was kept for that page) */
  content: { html: string } | { jpegB64: string | null }
}

export function renderPage(p: ShellInput): string {
  const { owner } = p
  const by = `${avatar(owner, 24)}${say('span', 'by', owner)}`
  const sign = owner.chatUrl ? `<a class="by" href="${escapeHtml(owner.chatUrl)}">${by}</a>` : `<span class="by">${by}</span>`
  const made =
    'html' in p.content
      ? `<iframe id="made" title="${escapeHtml(p.title)}" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtml(innerDoc(p.content.html))}"></iframe>`
      : `<div id="made" class="shot">${
          p.content.jpegB64 ? `<img alt="${escapeHtml(p.title)}" src="data:image/jpeg;base64,${p.content.jpegB64}">` : ''
        }${say('p', p.content.jpegB64 ? 'shotOnly' : 'noShot', owner)}</div>`
  return `${HEAD(
    p.title,
    `body{display:flex;flex-direction:column;height:100vh;height:100dvh}.tip{margin:0;padding:5px 20px;padding-top:max(5px,env(safe-area-inset-top));font-size:12px;line-height:16px;color:#6e6b65;text-align:center}
#made{flex:1;min-height:0;width:100%;border:0;background:#fff;display:block}.shot,.stop{overflow:auto;text-align:center;color:#6e6b65}.shot img{max-width:100%;display:block;margin:0 auto}.shot p{padding:16px 20px;margin:0}
.stop{display:flex!important;align-items:center;justify-content:center;padding:20px}footer{min-height:56px;padding:8px 20px;padding-bottom:max(8px,env(safe-area-inset-bottom));display:flex;align-items:center;justify-content:space-between;gap:16px;font-size:13px;line-height:18px;color:#6e6b65}
.left{min-width:0}.by{display:flex;align-items:center;gap:8px;min-height:32px}.note{margin:0 0 4px 32px;font-size:12px;line-height:16px}.by b{color:#1d1c1a}.rp{flex:none;padding:11px 0 11px 12px}`,
  )}
${say('p', 'tip', owner, ' class="tip"')}
${made}
<footer><div class="left">${sign}${say('p', 'note', owner, ' class="note"')}</div>${
    p.reportUrl ? say('a', 'report', owner, ` class="rp" href="${escapeHtml(p.reportUrl)}"`) : ''
  }</footer>
<script>${pickLang(owner)}
(function(){var f=document.getElementById('made'),n=0;if(f.tagName!=='IFRAME')return;f.addEventListener('load',function(){if(++n<2)return;var d=document.createElement('div');d.id='made';d.className='stop';window.say(d,'blocked');f.replaceWith(d)})})()</script>
</body></html>`
}

/** The page shown after it was taken down. owner is null when the owner's account is gone or disabled: no card, just that one sentence */
export function renderGone(why: GoneWhy, owner: PageOwner | null): string {
  const card = owner
    ? `<div class="card">${avatar(owner, 64)}<p class="name">${escapeHtml(owner.name)}</p>${
        owner.chatUrl ? say('a', 'chat', owner, ` class="go" href="${escapeHtml(owner.chatUrl)}"`) : ''
      }</div>`
    : ''
  return `${HEAD(
    'OpenPeas',
    `body{display:flex;flex-direction:column;align-items:center;min-height:100vh;min-height:100dvh;height:auto;padding:24px;text-align:center}main{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;width:100%}
h1{margin:0;font-size:22px;line-height:28px;font-weight:700}.card{margin-top:28px;width:100%;max-width:320px;display:flex;flex-direction:column;align-items:center}.name{margin:10px 0 18px;font-size:17px;line-height:22px;font-weight:600;max-width:100%;overflow-wrap:anywhere}
.go{display:block;width:100%;padding:14px 20px;border-radius:25px;background:#b4530c;color:#fff;font-size:17px;line-height:22px;font-weight:600}.make{padding:12px;font-size:13px;line-height:18px;color:#6e6b65}`,
  )}
<main>${say('h1', why, owner)}${card}</main>
${say('a', 'make', owner, ` class="make" href="${DOWNLOAD_URL}"`)}
<script>${pickLang(owner)}</script>
</body></html>`
}
