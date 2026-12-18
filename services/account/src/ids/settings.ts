// "Anyone who knows my ID can send me a request" and "make my name and avatar public". Anything never changed is on.
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { type Db, one, q } from '../db.ts'
import { getPublic, type PublicProfile } from '../profiles/store.ts'

export interface IdSettings {
  add_by_id: boolean
  card_public: boolean
}
export async function idSettings(db: Db | pg.PoolClient, accountId: string): Promise<IdSettings> {
  const r = await one<IdSettings>(db, 'SELECT add_by_id, card_public FROM id_settings WHERE account_id = $1', [accountId])
  return r ?? { add_by_id: true, card_public: true }
}
export async function saveIdSettings(ctx: Ctx, accountId: string, s: Partial<IdSettings>): Promise<IdSettings> {
  await q(
    ctx.db,
    `INSERT INTO id_settings (account_id, add_by_id, card_public) VALUES ($1, COALESCE($2, true), COALESCE($3, true))
     ON CONFLICT (account_id) DO UPDATE SET add_by_id = COALESCE($2, id_settings.add_by_id), card_public = COALESCE($3, id_settings.card_public)`,
    [accountId, s.add_by_id ?? null, s.card_public ?? null],
  )
  return idSettings(ctx.db, accountId)
}
/** The name and avatar a stranger sees when opening the link: null if the person turned off "make my name and avatar public" */
export async function openCard(ctx: Ctx, accountId: string): Promise<PublicProfile | null> {
  return (await idSettings(ctx.db, accountId)).card_public ? getPublic(ctx.db, accountId) : null
}
