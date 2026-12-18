// Where the avatar in the public profile is (S6a, architecture-people 1.1, 1.4):
// people with a public name use /u/{name}/avatar; web visitors have no name and use /w/api/avatar/{id}-{check}: image URLs cannot carry a login,
// and the check is a keyed hash, so nobody can guess someone else's. Both only serve the one in the public profile (the avatar on a card is public anyway) and carry nothing else.
import { idSettings } from '../ids/settings.ts'
import type pg from 'pg'
import type { FastifyReply } from 'fastify'
import { accountByPublicName, nameOf } from '../clone/names.ts'
import type { Ctx } from '../context.ts'
import { type Db, one } from '../db.ts'
import { notFound } from '../errors.ts'
import { keyedHash, safeEqual } from '../security/crypto.ts'

const sigOf = (ctx: Ctx, hex: string) => keyedHash(ctx.config.dataKey, `web-avatar:${hex}`).slice(0, 32)
export const avatarPath = (ctx: Ctx, account: string): string => {
  const hex = account.slice(2)
  return `/w/api/avatar/${hex}-${sigOf(ctx, hex)}`
}
/** Avatar URL shown to others: use the name-based one if there is a usable public name */
export async function avatarUrl(ctx: Ctx, account: string, db: Db | pg.PoolClient = ctx.db): Promise<string> {
  const n = await nameOf(db, account)
  return n && !n.disabled ? `/u/${n.name}/avatar` : avatarPath(ctx, account)
}

async function send(ctx: Ctx, reply: FastifyReply, account: string | null): Promise<FastifyReply> {
  const r = account
    ? await one<{ avatar: string | null }>(
        ctx.db,
        `SELECT p.avatar_jpeg_b64 AS avatar FROM public_profiles p JOIN accounts a ON a.id = p.account_id AND a.status = 'active'
         WHERE p.account_id = $1`,
        [account],
      )
    : undefined
  if (!r?.avatar) throw notFound()
  return reply
    .code(200)
    .header('Content-Type', 'image/jpeg')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
    .header('Cross-Origin-Resource-Policy', 'cross-origin')
    .header('Cache-Control', 'public, max-age=300')
    .send(Buffer.from(r.avatar, 'base64'))
}
/** If "make my name and avatar public" is off: same as having no avatar */
export const sendAvatarByName = async (ctx: Ctx, reply: FastifyReply, name: string) => {
  const owner = await accountByPublicName(ctx.db, name)
  return send(ctx, reply, owner && (await idSettings(ctx.db, owner)).card_public ? owner : null)
}
export const sendAvatarByToken = (ctx: Ctx, reply: FastifyReply, token: string) => {
  const [hex, sig] = token.split('-')
  return send(ctx, reply, safeEqual(sig, sigOf(ctx, hex)) ? `a_${hex}` : null)
}
