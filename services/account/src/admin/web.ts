// The admin web pages (apps/admin/public) are served by the account service under /admin, no separate service.
// Only the files listed at startup are served (paths are never built from the request, so no way to read outside); other sites cannot embed it and no external scripts are loaded.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Ctx } from '../context.ts'
import { notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'

const here = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_WEB_DIR = resolve(here, '..', '..', '..', '..', 'apps', 'admin', 'public')

const TYPES: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
}

export const ADMIN_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

function secure(reply: FastifyReply): FastifyReply {
  return reply
    .header('Content-Security-Policy', ADMIN_CSP)
    .header('X-Frame-Options', 'DENY')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Referrer-Policy', 'no-referrer')
}

export function registerAdminWeb(admin: FastifyInstance, ctx: Ctx): void {
  const dir = ctx.config.adminWebDir ?? DEFAULT_WEB_DIR
  let index: Buffer | null = null
  const assets = new Map<string, Buffer>()
  try {
    index = readFileSync(join(dir, 'index.html'))
    for (const f of readdirSync(join(dir, 'assets')))
      if (/^[a-z0-9-]{1,40}\.(js|css|svg)$/.test(f)) assets.set(f, readFileSync(join(dir, 'assets', f)))
  } catch {
    // No web files (only the API was deployed): /admin returns 404, the API works as usual
    index = null
  }

  const page = async (req: any, reply: FastifyReply) => {
    checkInput(req)
    if (!index) throw notFound('Admin web pages are not deployed')
    return secure(reply).type('text/html; charset=utf-8').send(index)
  }
  admin.get('/admin', page)
  admin.get('/admin/', page)
  admin.get('/admin/assets/:file', async (req, reply) => {
    checkInput(req)
    const { file } = req.params as { file: string }
    const body = assets.get(file)
    if (!body) throw notFound()
    return secure(reply).type(TYPES[file.split('.').pop()!]!).send(body)
  })
}
