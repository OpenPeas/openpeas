// Web pages for the clone (W6, architecture-people 10.1-10.3, 13.1):
//   GET  /u/:name                chat page (opens straight into the chat, no card page; the share preview is only in <head>)
//   GET  /u/report               report a page the clone made (linked from the "report" link on that separate domain)
//   GET  /u/login, POST /u/login Apple and Google login redirect back here (Google puts the result after the #, Apple POSTs a form)
//   GET  /u/assets/:file         scripts, styles, text
//   GET  /w/key-reset-cancel     cancel link in the "someone is resetting your contact key" e-mail (the token is after the #, never reaches the server)
// Plain HTML and JS, no build step: pages/*.html, pages/assets/*, strings/*.json are read into memory at startup, and only the listed files are served.
// No inline scripts or inline styles on the pages; what scripts need is written in data- attributes on <html> (escaped).
// A 404 coming through the website CDN would be replaced by the site's not-found page, so web/edge.ts turns 404 into 410.
import { idSettings } from '../../ids/settings.ts'
import { ownerOfName } from '../../ids/routes.ts'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { accountByPublicName, nameOf } from '../../clone/names.ts'
import { clonePolicy } from '../../clone/policy.ts'
import { cloneState } from '../../clone/settings.ts'
import type { Ctx } from '../../context.ts'
import { rateHit } from '../../db.ts'
import { ApiError, notFound } from '../../errors.ts'
import { checkInput } from '../../http-input.ts'
import { escapeHtml, MAIL_LANGS, type MailLang, mailLangOf, mailLangOfTag } from '../../mail/templates.ts'
import { getPublic } from '../../profiles/store.ts'
import { hasWebHint } from '../auth.ts'
import { webOf, webOrigin } from '../config.ts'
import { makeEdge } from '../edge.ts'
import { PUBLIC_PER_MIN } from '../visitor-routes.ts'

const SITE = 'https://openpeas.com'
/** The privacy policy and terms exist on the website in six languages, each opened in its own; ones not listed open in English. Other pages only exist in Chinese and English */
export const LEGAL_PREFIX: Record<string, string> = { en: '', 'zh-CN': '/zh', ja: '/ja', ko: '/ko', fr: '/fr', es: '/es' }
const IOS_APP = 'https://apps.apple.com/app/couchship/id6842396885'
const ANDROID_APP = 'https://play.google.com/store/apps/details?id=com.contrarian.couchship'

const TYPES: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
}

export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ')

/** None of these may be embedded in other sites or have their type sniffed; outbound links carry no referrer */
function secure(reply: FastifyReply): FastifyReply {
  return reply
    .header('Content-Security-Policy', PAGE_CSP)
    .header('X-Frame-Options', 'DENY')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Referrer-Policy', 'same-origin')
    .header('Cross-Origin-Resource-Policy', 'same-origin')
}

interface Asset {
  body: Buffer
  type: string
  etag: string
}
const asset = (file: string, body: Buffer): Asset => ({
  body,
  type: TYPES[file.split('.').pop() as string] as string,
  etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`,
})

export type Strings = Record<string, string>
const dir = (path: string) => new URL(path, import.meta.url)
export const STRINGS = Object.fromEntries(
  MAIL_LANGS.map((l) => [l, JSON.parse(readFileSync(dir(`../strings/${l}.json`), 'utf8')) as Strings]),
) as Record<MailLang, Strings>

function loadAssets(): Map<string, Asset> {
  const out = new Map<string, Asset>()
  for (const f of readdirSync(dir('assets/')))
    if (/^[a-z0-9-]{1,40}\.(js|css)$/.test(f)) out.set(f, asset(f, readFileSync(dir(`assets/${f}`))))
  for (const l of MAIL_LANGS) {
    const f = `${l.toLowerCase()}.json`
    out.set(f, asset(f, Buffer.from(JSON.stringify(STRINGS[l]))))
  }
  return out
}

/** Of the abilities the owner shows, the opening shows at most two (mock-up): quiz me + the first thing that can be built on the spot. When the master switch for building on the spot is off none is shown, quiz me included. */
export const PLAYS = ['quiz', 'game', 'page', 'intro'] as const
export function openingPlays(kinds: string, build: string): string[] {
  if (build === 'off') return []
  const on = new Set(kinds.split(','))
  const made = PLAYS.slice(1).find((k) => on.has(k))
  return [...(on.has('quiz') ? ['quiz'] : []), ...(made ? [made] : [])]
}

export const langOf = (req: FastifyRequest): MailLang => {
  // Needed before the fields are checked (the error page must also be in the right language), so first check by ourselves whether it is a string
  const asked = (req.query as { lang?: unknown } | undefined)?.lang
  return (typeof asked === 'string' ? mailLangOfTag(asked) : null) ?? mailLangOf(req.headers['accept-language'])
}

export function registerPages(app: FastifyInstance, ctx: Ctx): void {
  const assets = loadAssets()
  const html = {
    chat: readFileSync(dir('chat.html'), 'utf8'),
    card: readFileSync(dir('card.html'), 'utf8'),
    report: readFileSync(dir('report.html'), 'utf8'),
    login: readFileSync(dir('login.html'), 'utf8'),
    keyReset: readFileSync(dir('key-reset-cancel.html'), 'utf8'),
  }
  const edge = makeEdge(webOf(ctx).edgeKey)

  /** {{name}} in the template is replaced by the escaped value; nothing outside the template gets in */
  const fill = (page: string, values: Record<string, string>): string =>
    page.replace(/\{\{(\w+)\}\}/g, (_, k: string) => escapeHtml(values[k] ?? ''))
  const common = (req: FastifyRequest) => {
    const lang = langOf(req)
    const zh = lang === 'zh-CN' ? '/zh' : ''
    const legal = `${SITE}${LEGAL_PREFIX[lang] ?? ''}/legal`
    return {
      lang,
      strings: `${lang.toLowerCase()}.json`,
      terms: ctx.config.termsUrl ?? `${legal}/terms`,
      privacy: ctx.config.privacyUrl ?? `${legal}/privacy-policy`,
      home: `${SITE}${zh}/`,
      ios: ctx.config.downloads?.ios ?? IOS_APP,
      android: ctx.config.downloads?.android ?? ANDROID_APP,
      desktop: `${SITE}${zh}/download`,
    }
  }
  const send = (reply: FastifyReply, page: string, status = 200) =>
    secure(reply)
      .code(status)
      .header('Cache-Control', 'no-store')
      .header('Vary', 'Accept-Language')
      .type('text/html; charset=utf-8')
      .send(page)

  // Endpoint errors return JSON, but pages people open must not: not found and too many opens still give the web page, and the page writes the sentence
  app.get('/u/:name', async (req, reply) => {
    const c = common(req)
    const t = STRINGS[c.lang]
    // No such ID (bad name format, none, deactivated, deleted): the same page as the card page "no such ID"
    const noId = () =>
      send(
        reply,
        fill(html.card, { ...c, state: 'none', name: '', shown: '', photo: '', hidden: '', title: t['gone.noId'] as string, url: '', image: `${SITE}/share/og-${c.lang === 'zh-CN' ? 'zh' : 'en'}.png` }),
        edge.status(req, 404),
      )
    const gone = (state: 'none' | 'busy') =>
      state === 'none' ? noId() : send(
        reply,
        fill(html.chat, { ...c, state, title: t[`gone.${state}`] as string }),
        429,
      )
    try {
      checkInput(req)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return gone('none')
      throw e
    }
    const hit = await rateHit(ctx.db, `ip-web-page:${ctx.clientIp(req)}`, PUBLIC_PER_MIN, 60_000, ctx.now())
    if (!hit.allowed) return gone('busy')
    const origin = webOrigin(ctx) ?? ''
    // Unified ID: this name is an ID. Ones without a clone (and people on other servers) get the card page; ones with a clone remain the chat page, only the top line changes
    const asked = (req.params as { name: string }).name
    const owner = await accountByPublicName(ctx.db, asked)
    const name = owner ? (await nameOf(ctx.db, owner))?.name : undefined
    const card = (o: { id: string; shown: string; photo: string; hidden: boolean } | null) =>
      send(
        reply,
        fill(html.card, {
          ...c,
          state: o ? 'card' : 'none',
          name: o?.id ?? '',
          shown: o?.shown ?? '',
          photo: o?.photo ?? '',
          hidden: o?.hidden ? '1' : '',
          // The preview sent into chat apps has only the product name and the ID, no name or avatar (as specified)
          title: o ? (t['card.title'] as string).replace('{id}', () => o.id) : (t['gone.noId'] as string),
          url: o ? `${origin}/u/${o.id}` : '',
          image: `${SITE}/share/og-${c.lang === 'zh-CN' ? 'zh' : 'en'}.png`,
        }),
        o ? 200 : edge.status(req, 404),
      )
    if (!owner || !name) {
      const far = await ownerOfName(ctx, asked)
      // A person on another server: name and avatar are given by their server (connected in block 3), here there is only the ID
      return card(far ? { id: far.name, shown: far.name, photo: '', hidden: true } : null)
    }
    const [profile, s, policy, st] = await Promise.all([getPublic(ctx.db, owner), cloneState(ctx, owner), clonePolicy(ctx), idSettings(ctx.db, owner)])
    const shown = profile?.display_name ?? name
    if (!s?.awake || !webOf(ctx).keys) {
      const open = st.card_public && profile
      return card({ id: name, shown: open ? shown : name, photo: open && profile.has_avatar ? `${origin}/u/${name}/avatar` : '', hidden: !open })
    }
    return send(
      reply,
      fill(html.chat, {
        ...c,
        state: 'chat',
        name,
        shown: st.card_public ? shown : name,
        title: (t['clone.of'] as string).replace('{owner}', () => (st.card_public ? shown : name)),
        about: s?.card_one_liner ?? profile?.one_liner ?? (t['banner.sub'] as string),
        url: `${origin}/u/${name}`,
        // Those who never uploaded an avatar use the website's image, so a shared link is not empty
        image: profile?.has_avatar && st.card_public ? `${origin}/u/${name}/avatar` : `${SITE}/share/og-${c.lang === 'zh-CN' ? 'zh' : 'en'}.png`,
        plays: openingPlays(s?.builds_enabled_kinds ?? '', policy.build).join(','),
        in: hasWebHint(req) ? '1' : '',
      }),
    )
  })

  app.get('/u/report', async (req, reply) => {
    checkInput(req)
    const c = common(req)
    const { page } = req.query as { page?: string }
    const title = STRINGS[c.lang]['report.page'] as string
    return send(reply, fill(html.report, { ...c, title, page: page ?? '', in: hasWebHint(req) ? '1' : '' }))
  })

  // Someone without the app scanned the in-person code with the camera (couchship.com/add#... is forwarded here by the website, what follows # stays in the browser and is not sent to the server):
  // "After installing CouchShip, scan again", with download links below. Continuing to add automatically after installing is not done (architecture-identity 6.1)
  app.get('/w/add', async (req, reply) => {
    checkInput(req)
    const c = common(req)
    const t = STRINGS[c.lang]
    return send(reply, fill(html.card, { ...c, state: 'add', name: '', shown: '', photo: '', hidden: '', title: t['add.title'] as string, url: '', image: `${SITE}/share/og-${c.lang === 'zh-CN' ? 'zh' : 'en'}.png` }))
  })

  app.get('/w/key-reset-cancel', async (req, reply) => {
    checkInput(req)
    const c = common(req)
    return send(reply, fill(html.keyReset, { ...c, title: STRINGS[c.lang]['key.title'] as string }))
  })

  app.get('/u/assets/:file', async (req, reply) => {
    checkInput(req)
    const a = assets.get((req.params as { file: string }).file)
    if (!a) throw notFound()
    // Ask every time, 304 if unchanged: after a new release a new page is never paired with an old script
    secure(reply).header('Cache-Control', 'no-cache').header('ETag', a.etag)
    if (req.headers['if-none-match'] === a.etag) return reply.code(304).send()
    return reply.type(a.type).send(a.body)
  })

  // Login redirect. The page only hands the result to the web page that opened it (same-origin broadcast), which checks state and the one-time random value; nothing is logged in or stored here.
  // Apple only returns e-mail and name by POSTing a form. Form parsing is only enabled on this one route (a separate layer, not affecting other endpoints).
  app.register(async (scope) => {
    scope.removeContentTypeParser('application/x-www-form-urlencoded')
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_r, body, done) =>
      done(null, Object.fromEntries(new URLSearchParams(body as string))),
    )
    const login = async (req: FastifyRequest, reply: FastifyReply) => {
      checkInput(req)
      const c = common(req)
      const b = (req.body ?? {}) as { state?: string; id_token?: string; code?: string; user?: string }
      return send(
        reply,
        fill(html.login, {
          ...c,
          title: 'OpenPeas',
          state: b.state ?? '',
          token: b.id_token ?? '',
          // Apple's one-time authorization code: handed to the server with the login to exchange for a refresh token, and used to revoke authorization when the account is deleted
          code: b.code ?? '',
          user: b.user ?? '',
        }),
      )
    }
    scope.get('/u/login', login)
    scope.post('/u/login', login)
  })
}
