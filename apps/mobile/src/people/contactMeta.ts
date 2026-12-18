// How the few things I record for a contact (remark name, which tier, scanned fingerprints, how work they send me is let through) merge across my own devices (self.contact.meta, protocol-people section 6):
// - A message changes only the fields it carries; absent fields are untouched. For remark and tier, null clears; for fingerprints, [] means stop comparing (deleting or blocking the person clears all three; adding them back starts from scratch).
// - Each field remembers when it changed (at, server time). A just-arrived message goes by arrival order, the later one wins; a copy filled in by a new phone only fills what is missing and what is newer than what we have.
// Pure functions, testable in Node (contactMeta.test.ts); the computer has the same logic (crates/core/src/people/contact_meta.rs).
export type MetaField = 'remark' | 'tier' | 'scanned_fpr' | 'take_mode';
/** How work they send me is let through: automatic / edit files without asking / ask at every step; absent if never chosen, ask once on accept */
export type TakeMode = 'auto' | 'edits' | 'ask';
export const TAKE_MODES: TakeMode[] = ['auto', 'edits', 'ask'];
export type ContactMeta = { remark?: string | null; tier?: 'me' | 'receive' | 'receive_work' | null; scanned_fpr?: string[]; take_mode?: TakeMode | null; at?: Partial<Record<MetaField, number>> };
export const META_FIELDS: MetaField[] = ['remark', 'tier', 'scanned_fpr', 'take_mode'];
const TIERS = ['me', 'receive', 'receive_work'];

/** The fields carried in one message; unknown or malformed ones count as absent */
export function metaOf(p: Record<string, unknown>): ContactMeta {
  const out: ContactMeta = {};
  if (p.remark === null || typeof p.remark === 'string') out.remark = (p.remark as string | null) || null;
  if (p.tier === null || TIERS.includes(p.tier as string)) out.tier = p.tier as ContactMeta['tier'];
  if (p.take_mode === null || TAKE_MODES.includes(p.take_mode as TakeMode)) out.take_mode = p.take_mode as ContactMeta['take_mode'];
  if (Array.isArray(p.scanned_fpr)) out.scanned_fpr = p.scanned_fpr.filter((x): x is string => typeof x === 'string').slice(0, 20);
  const at = p.at as Record<string, unknown> | undefined;
  if (at && typeof at === 'object') out.at = Object.fromEntries(META_FIELDS.filter((f) => Number.isFinite(at[f])).map((f) => [f, at[f] as number]));
  return out;
}

/** Merge into the copy at hand: returns the new copy and which fields actually changed. at: when the server received this message; history: filled in when switching devices */
export function mergeMeta(cur: ContactMeta, got: ContactMeta, at: number, history = false): { meta: ContactMeta; changed: MetaField[] } {
  const meta: ContactMeta = { ...cur, at: { ...cur.at } };
  const changed: MetaField[] = [];
  for (const f of META_FIELDS) {
    if (got[f] === undefined) continue;
    const t = history ? Math.min(got.at?.[f] ?? at, at) : at;
    // Filled in: if we have it and it is not older than this, leave it
    if (history && cur[f] !== undefined && (cur.at?.[f] ?? Infinity) >= t) continue;
    (meta as Record<string, unknown>)[f] = got[f];
    meta.at![f] = t;
    changed.push(f);
  }
  return { meta, changed };
}
