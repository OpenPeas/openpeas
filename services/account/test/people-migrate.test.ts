// Migrations of clone and contacts S1 (019, 020, 021, 024) and S2 (022, 023, added 2026-12-10) upgrading a production database: production is already at 064 (numbers 019-049 are empty),
// and the new files have numbers lower than what already ran, so the migrator runs them as "not yet applied". As in migrate.test.ts this uses a temporary database:
// run everything except 019-024 first and insert old data, then run 019-024; the structure must equal what a fresh database built in filename order gives, old data is untouched,
// the new tables are deleted with the account (reports are kept), and several constraints hold.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { testEnv } from './helpers.ts'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')
// 065 (L2) changes the tables of 026 and 024, and 066 (phone and PC do not ring twice) changes the table of 023, so they are applied along with them
const S1 = /^0(19|[23]\d|4\d|65|66)_/
const NEW_TABLES = [
  'blocks',
  'contact_codes',
  'contact_requests',
  'contacts',
  'people_account_keys',
  'people_device_lists',
  'people_devices',
  'profile_sealed',
  'public_profiles',
  'reports',
  // S2: person-to-person mailbox, de-duplication, daily counters, file grants, dedicated tokens, claims, presence
  'mailbox_counters',
  'mailbox_items',
  'mailbox_copies',
  'mailbox_cursors',
  'mailbox_sent',
  'people_daily',
  'blob_grants',
  'notify_tokens',
  'ask_claims',
  'pc_presence',
  // 066: pushes held back, which message was seen
  'people_push_held',
  'people_push_seen',
]
// S6a: public names (a placeholder is left after deletion), clone settings and counters, master switch, web conversations, mail (025-027, 029)
const S6A_TABLES = [
  'clone_settings',
  'clone_counters',
  'clone_daily',
  'web_threads',
  'web_messages',
  'web_cards',
  'visitor_files',
  'web_mail_queue',
  'web_mail_sent',
  'web_mail_optouts',
]

async function tempDb(name: string) {
  const base = new URL(testEnv().DATABASE_URL!)
  const adminUrl = new URL(base)
  adminUrl.pathname = '/postgres'
  const admin = new pg.Pool({ connectionString: adminUrl.toString() })
  await admin.query(`DROP DATABASE IF EXISTS ${name}`)
  await admin.query(`CREATE DATABASE ${name}`)
  const url = new URL(base)
  url.pathname = `/${name}`
  const db = new pg.Pool({ connectionString: url.toString() })
  return {
    db,
    drop: async () => {
      await db.end()
      await admin.query(`DROP DATABASE IF EXISTS ${name}`)
      await admin.end()
    },
  }
}

// tables, columns, types, nullability, defaults, and the definitions of constraints and indexes: the two databases are compared on this
async function shape(db: pg.Pool) {
  const cols = await db.query(
    `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' ORDER BY table_name, column_name`,
  )
  const cons = await db.query(
    `SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace ORDER BY t, conname`,
  )
  const idx = await db.query(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname`)
  return { cols: cols.rows, cons: cons.rows, idx: idx.rows }
}

test('S1 migrations 019-024: applied on a production database already at 064, the structure equals a fresh one, old data is untouched; the new tables are deleted with the account and reports are kept; constraints hold', async () => {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  const s1 = files.filter((f) => S1.test(f))
  assert.deepEqual(s1, [
    '019_profiles.sql',
    '020_people_keys.sql',
    '021_contacts.sql',
    '022_mailbox.sql',
    '023_claims_presence.sql',
    '024_reports.sql',
    '025_public_names.sql',
    '026_clone.sql',
    '027_web_chat.sql',
    '028_made_pages.sql',
    '029_web_mail.sql',
    '030_build_allowed.sql',
    '031_contact_by_code.sql',
    '032_request_card.sql',
    '033_identities.sql',
    '034_short_ids.sql',
    '035_peer.sql',
    '036_id_recoveries.sql',
    '040_clone_words.sql',
    '041_request_note_gone.sql',
    '042_forget_thread_deleted.sql',
    '065_l2_limits.sql',
    // unified ID block 4 also numbered a 066 (the PC moves along), the same number as the mainline 066, and the regex picks both up
    '066_device_follow.sql',
    '066_push_hold.sql',
  ])
  const fresh = await tempDb(`pp_mig_s1_fresh_${process.pid}`)
  const upg = await tempDb(`pp_mig_s1_upg_${process.pid}`)
  try {
    for (const f of files) await fresh.db.query(readFileSync(join(dir, f), 'utf8'))
    for (const f of files.filter((f) => !S1.test(f))) await upg.db.query(readFileSync(join(dir, f), 'utf8'))
    await upg.db.query(
      "INSERT INTO accounts (id, created_at_ms, terms_version, terms_accepted_at_ms) VALUES ('a_old1', 1, 1, 1), ('a_old2', 2, NULL, NULL)",
    )
    await upg.db.query(
      `INSERT INTO devices (id, account_id, kind, label, sign_public_key, agree_public_key, status, created_at_ms)
       VALUES ('d_old1', 'a_old1', 'phone', 'Phone', 'k', 'k', 'active', 1)`,
    )
    for (const f of s1) await upg.db.query(readFileSync(join(dir, f), 'utf8'))

    assert.deepEqual(await shape(upg.db), await shape(fresh.db), 'the applied structure must equal a fresh database run in order')
    const tables = (
      await upg.db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name")
    ).rows.map((r) => r.table_name)
    for (const t of [...NEW_TABLES, ...S6A_TABLES, 'clone_build_allowed', 'public_names', 'reserved_public_names', 'server_flags', 'web_forget_outbox']) assert.ok(tables.includes(t), `missing table ${t}`)
    // old data is untouched: the version an old account accepted is still 1 (current is 2, the contacts endpoints return 428 so he accepts again), one who never accepted is still empty
    const accts = (await upg.db.query('SELECT id, terms_version FROM accounts ORDER BY id')).rows
    assert.deepEqual(accts, [
      { id: 'a_old1', terms_version: 1 },
      { id: 'a_old2', terms_version: null },
    ])
    assert.equal((await upg.db.query('SELECT 1 FROM devices')).rows.length, 1)

    // new tables are deleted with the account, reports stay (no foreign key)
    const q = (sql: string) => upg.db.query(sql)
    await q("INSERT INTO accounts (id, created_at_ms) VALUES ('a_x', 3), ('a_y', 4)")
    await q("INSERT INTO devices (id, account_id, kind, label, sign_public_key, agree_public_key, status, created_at_ms) VALUES ('d_x', 'a_x', 'phone', 'x', 'k', 'k', 'active', 1)")
    await q("INSERT INTO profile_sealed (account_id, version, ciphertext, updated_ms) VALUES ('a_x', 1, 'Y2lw', 1)")
    await q("INSERT INTO public_profiles (account_id, display_name, updated_ms) VALUES ('a_x', 'Ning', 1)")
    await q("INSERT INTO people_account_keys (account_id, sign_pub, set_ms) VALUES ('a_x', 'k', 1)")
    await q("INSERT INTO people_devices (device_id, account_id, box_pub, sign_pub, caps, app_version, registered_ms, updated_ms) VALUES ('d_x', 'a_x', 'b', 's', '{people/1}', '1.2.0', 1, 1)")
    await q("INSERT INTO people_device_lists (account_id, version, body, updated_ms) VALUES ('a_x', 1, '{}', 1)")
    await q("INSERT INTO contacts (owner_account, peer_account, since_ms) VALUES ('a_x', 'a_y', 1), ('a_y', 'a_x', 1)")
    await q("INSERT INTO contact_requests (id, from_account, to_account, via, created_ms, updated_ms, state) VALUES ('req_1', 'a_y', 'a_x', 'email', 1, 1, 'declined')")
    await q("INSERT INTO blocks (owner_account, blocked_account, created_ms) VALUES ('a_y', 'a_x', 1)")
    await q("INSERT INTO contact_codes (code, account_id, created_ms) VALUES ('abcdefghijkmnpqrstuvwx', 'a_x', 1)")
    await q("INSERT INTO reports (id, reporter_account, target_account, reason, created_ms) VALUES ('rpt_1', 'a_y', 'a_x', 'harassment', 1)")
    // S2 tables: what a_x received and sent, counters, grants, tokens, claims, presence
    await q("INSERT INTO devices (id, account_id, kind, label, sign_public_key, agree_public_key, status, created_at_ms) VALUES ('d_y', 'a_y', 'phone', 'y', 'k', 'k', 'active', 1)")
    await q("INSERT INTO blobs (blob_id, account_id, uploader_device, created_at_ms, expires_at_ms) VALUES ('b_y', 'a_y', 'd_y', 1, 9)")
    await q("INSERT INTO mailbox_counters (account_id, next_seq) VALUES ('a_x', 1), ('a_y', 1)")
    await q(
      `INSERT INTO mailbox_items (account_id, seq, msg_id, from_account, from_device, to_account, kind, size, copies_total, server_ms, expires_ms)
       VALUES ('a_x', 1, 'm_000000000000000000000001', 'a_y', 'd_y', 'a_x', 'chat', 10, 1, 1, 9),
              ('a_y', 1, 'm_000000000000000000000002', 'a_x', 'd_x', 'a_y', 'chat', 10, 1, 1, 9)`,
    )
    await q("INSERT INTO mailbox_copies (account_id, seq, device_id, body) VALUES ('a_x', 1, 'd_x', '{}')")
    await q("INSERT INTO mailbox_cursors (account_id, device_id, acked_seq, updated_ms) VALUES ('a_x', 'd_x', 0, 1)")
    await q("INSERT INTO mailbox_sent (from_account, msg_id, to_account, seq, server_ms, kind) VALUES ('a_x', 'm_000000000000000000000002', 'a_y', 1, 1, 'chat')")
    await q("INSERT INTO people_daily (account_id, peer_account, day, bucket, sent_count) VALUES ('a_x', 'a_y', '2026-12-10', 'msg', 1)")
    await q("INSERT INTO blob_grants (blob_id, account_id, seq, granted_ms) VALUES ('b_y', 'a_x', 1, 1)")
    await q("INSERT INTO notify_tokens (token_hash, account_id, device_id, created_ms, expires_ms) VALUES ('h', 'a_x', 'd_x', 1, 9)")
    await q("INSERT INTO ask_claims (account_id, ask_ref, device_id, claimed_ms, reason) VALUES ('a_x', 'ef2d64132ea33bf4e079d41246488cb2', 'd_x', 1, 'sent')")
    await q("INSERT INTO pc_presence (device_id, account_id, last_seen_ms, hold_push) VALUES ('d_x', 'a_x', 1, true)")
    await q("INSERT INTO people_push_held (account_id, seq, kind, from_account, device_ids, held_ms) VALUES ('a_x', 1, 'people_msg', 'a_y', '{d_x}', 1)")
    await q("INSERT INTO people_push_held (account_id, seq, kind, from_account, device_ids, held_ms) VALUES ('a_y', 1, 'people_msg', 'a_x', '{d_y}', 1)")
    await q("INSERT INTO people_push_seen (account_id, upto_seq, updated_ms) VALUES ('a_x', 1, 1)")
    await q("DELETE FROM accounts WHERE id = 'a_x'")
    // a_y's own row (its id row) stays; everything else is deleted along with a_x (the message a_y received was sent by a_x, so it goes too)
    const left = async (t: string) =>
      (await q(`SELECT 1 FROM ${t}`)).rows.length - (t === 'mailbox_counters' ? 1 : 0) -
      // the one held for a_y that a_x sent stays, only the sender is nulled
      (t === 'people_push_held' ? Number((await q("SELECT 1 FROM people_push_held WHERE account_id = 'a_y' AND from_account IS NULL")).rows.length) : 0)
    for (const t of NEW_TABLES.filter((t) => t !== 'reports')) assert.equal(await left(t), 0, `${t} is fully deleted with the account`)
    assert.equal((await q('SELECT 1 FROM reports')).rows.length, 1, 'reports stay')

    // constraints: only one pending per pair, the code format, notify values, cannot add oneself
    await q("INSERT INTO contact_requests (id, from_account, to_account, via, created_ms, updated_ms) VALUES ('req_2', 'a_old1', 'a_old2', 'email', 1, 1)")
    await assert.rejects(
      q("INSERT INTO contact_requests (id, from_account, to_account, via, created_ms, updated_ms) VALUES ('req_3', 'a_old1', 'a_old2', 'email', 1, 1)"),
      /contact_requests_one_pending/,
    )
    await assert.rejects(q("INSERT INTO contact_codes (code, account_id, created_ms) VALUES ('BAD', 'a_old1', 1)"), /contact_codes_code_check/)
    await assert.rejects(
      q("INSERT INTO contacts (owner_account, peer_account, since_ms, notify) VALUES ('a_old1', 'a_old2', 1, 'loud')"),
      /contacts_notify_check/,
    )
    await assert.rejects(q("INSERT INTO contacts (owner_account, peer_account, since_ms) VALUES ('a_old1', 'a_old1', 1)"), /contacts_check/)
  } finally {
    await fresh.drop()
    await upg.drop()
  }
})

test('S6a migrations 025-027, 029: upgrading from 024 (S1 and S2 already ran, with data), the structure equals a fresh run; old sessions count as App ones, old devices are untouched; deleted with the account, a public name leaves a placeholder; constraints hold', async () => {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  // 034, 035, 040, 042, 065 change the tables built by 025, 026, 027, so they are applied along with them; 036 changes the tables built by 034, 035 and goes too
  const s6a = files.filter((f) => /^0(25|26|27|29|34|35|36|40|42|65)_/.test(f))
  assert.equal(s6a.length, 10)
  const fresh = await tempDb(`pp_mig_s6a_fresh_${process.pid}`)
  const upg = await tempDb(`pp_mig_s6a_upg_${process.pid}`)
  try {
    for (const f of files) await fresh.db.query(readFileSync(join(dir, f), 'utf8'))
    // production order: 050-064 ran long ago, 019-024 were added later, and the S6a ones come last
    for (const f of files.filter((f) => !s6a.includes(f))) await upg.db.query(readFileSync(join(dir, f), 'utf8'))
    const q = (sql: string) => upg.db.query(sql)
    await q("INSERT INTO accounts (id, created_at_ms) VALUES ('a_o', 1), ('a_v', 1)")
    await q(
      "INSERT INTO devices (id, account_id, kind, label, sign_public_key, agree_public_key, status, created_at_ms) VALUES ('d_o', 'a_o', 'pc', 'PC', 'k', 'k', 'active', 1)",
    )
    await q(
      "INSERT INTO sessions (id, account_id, family_id, access_hash, refresh_hash, access_expires_ms, refresh_expires_ms, auth_at_ms, created_at_ms) VALUES ('s_1', 'a_o', 'f_1', 'x', 'y', 9, 9, 1, 1)",
    )
    await q("INSERT INTO contact_requests (id, from_account, to_account, via, note_enc, created_ms, updated_ms) VALUES ('req_1', 'a_v', 'a_o', 'public_link', 'enc', 1, 1)")
    for (const f of s6a) await upg.db.query(readFileSync(join(dir, f), 'utf8'))
    assert.deepEqual(await shape(upg.db), await shape(fresh.db))
    assert.deepEqual((await q('SELECT client FROM sessions')).rows, [{ client: 'app' }])
    assert.equal((await q('SELECT 1 FROM contact_requests')).rows.length, 1)
    for (const w of ['report', 'avatar', 'admin', 'support', 'couchship'])
      assert.equal((await q(`SELECT 1 FROM reserved_public_names WHERE name_key = '${w}'`)).rows.length, 1, w)

    // constraints
    await q("INSERT INTO devices (id, account_id, kind, status, created_at_ms) VALUES ('d_w', 'a_v', 'web', 'active', 1)")
    await assert.rejects(q("INSERT INTO devices (id, account_id, kind, status, created_at_ms) VALUES ('d_x', 'a_v', 'phone', 'active', 1)"), /devices_cleared_only_revoked/)
    await assert.rejects(q("INSERT INTO devices (id, account_id, kind, label, sign_public_key, agree_public_key, status, created_at_ms) VALUES ('d_y', 'a_v', 'tv', 'x', 'k', 'k', 'active', 1)"), /devices_kind_check/)
    await q("INSERT INTO public_names (name_key, name, account_id, created_ms) VALUES ('ningdev', 'ning.dev', 'a_o', 1)")
    await assert.rejects(q("INSERT INTO public_names (name_key, name, account_id, created_ms) VALUES ('ningdev', 'ningdev', 'a_v', 1)"), /public_names_pkey/)
    await assert.rejects(q("INSERT INTO public_names (name_key, name, account_id, created_ms) VALUES ('another', 'another', 'a_o', 1)"), /public_names_one_now/, 'an account has only one current name')
    await assert.rejects(q("INSERT INTO public_names (name_key, name, created_ms) VALUES ('short', 'short', 1)"), /public_names_name_check/)
    await q("INSERT INTO web_threads (id, owner_account, visitor_account, state, created_ms, last_ms) VALUES ('thr_1', 'a_o', 'a_v', 'open', 1, 1)")
    await assert.rejects(q("INSERT INTO web_messages (id, thread_id, seq, from_who, body_enc, state, server_ms) VALUES ('rpl_0', 'thr_1', 1, 'clone', 'x', 'pending_owner', 1)"), /web_messages_check/, 'one waiting for approval has no id')

    // deleted with the account
    await q("INSERT INTO clone_settings (account_id, home_device_id, created_ms, updated_ms) VALUES ('a_o', 'd_o', 1, 1)")
    await q("INSERT INTO clone_counters (owner_account, visitor_account, day, msgs) VALUES ('a_o', 'a_v', '2026-12-12', 1)")
    await q("INSERT INTO clone_daily (owner_account, day, msgs) VALUES ('a_o', '2026-12-12', 1)")
    await q("INSERT INTO web_messages (id, thread_id, seq, from_who, body_enc, server_ms) VALUES ('rpl_1', 'thr_1', 1, 'clone', 'x', 1)")
    await q("INSERT INTO web_cards (card_id, thread_id, message_id, kind, updated_ms) VALUES ('card_1', 'thr_1', 'rpl_1', 'ask_card', 1)")
    await q("INSERT INTO visitor_files (id, thread_id, direction, name_enc, mime, size, sha256, created_ms, expires_ms) VALUES ('vf_1', 'thr_1', 'from_visitor', 'x', 'text/plain', 1, 'x', 1, 9)")
    await q("INSERT INTO web_mail_queue (visitor_account, owner_account, kind, first_ms) VALUES ('a_v', 'a_o', 'reply', 1)")
    await q("INSERT INTO web_mail_sent (visitor_account, owner_account, last_ms) VALUES ('a_v', 'a_o', 1)")
    await q("INSERT INTO web_mail_optouts (visitor_account, owner_account, created_ms) VALUES ('a_v', 'a_o', 1)")
    for (const t of S6A_TABLES) assert.equal((await q(`SELECT 1 FROM ${t}`)).rows.length, 1, t)
    await q("DELETE FROM accounts WHERE id = 'a_o'")
    for (const t of S6A_TABLES) assert.equal((await q(`SELECT 1 FROM ${t}`)).rows.length, 0, `${t} is fully deleted with the account`)
    assert.deepEqual((await q('SELECT name, account_id FROM public_names')).rows, [{ name: 'ning.dev', account_id: null }])
  } finally {
    await fresh.drop()
    await upg.drop()
  }
})

test('S6b migration 028: upgrading from a database where S6a is done and has reports, the structure equals a fresh run; old reports are untouched, reports without login can be stored; pages are deleted with the owner, and when the person they were made for deletes the account it is only nulled; constraints hold', async () => {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  const own = files.filter((f) => f.startsWith('028_'))
  assert.deepEqual(own, ['028_made_pages.sql'])
  const fresh = await tempDb(`pp_mig_s6b_fresh_${process.pid}`)
  const upg = await tempDb(`pp_mig_s6b_upg_${process.pid}`)
  try {
    for (const f of files) await fresh.db.query(readFileSync(join(dir, f), 'utf8'))
    for (const f of files.filter((f) => !own.includes(f))) await upg.db.query(readFileSync(join(dir, f), 'utf8'))
    const q = (sql: string) => upg.db.query(sql)
    await q("INSERT INTO accounts (id, created_at_ms) VALUES ('a_o', 1), ('a_v', 1)")
    await q("INSERT INTO reports (id, reporter_account, target_account, reason, created_ms) VALUES ('rpt_1', 'a_v', 'a_o', 'scam', 1)")
    for (const f of own) await upg.db.query(readFileSync(join(dir, f), 'utf8'))
    assert.deepEqual(await shape(upg.db), await shape(fresh.db))
    assert.deepEqual((await q('SELECT id, reporter_account, reporter_email_enc FROM reports')).rows, [{ id: 'rpt_1', reporter_account: 'a_v', reporter_email_enc: null }])
    await q("INSERT INTO reports (id, target_account, reason, created_ms) VALUES ('rpt_2', 'a_o', 'scam', 1)")
    const page = (id: string, slug: string, more = "'game', 'Test', 'live'") =>
      q(`INSERT INTO made_pages (id, slug, file, owner_account, visitor_account, kind, title, state, created_ms, updated_ms, expires_ms) VALUES ('${id}', '${slug}', '${'f'.repeat(32)}', 'a_o', 'a_v', ${more}, 1, 1, 9)`)
    const [id, slug] = [`pg_${'0'.repeat(24)}`, 'a'.repeat(32)]
    await page(id, slug)
    await assert.rejects(page(`pg_${'1'.repeat(24)}`, slug), /made_pages_slug_key/)
    await assert.rejects(page('pg_short', 'b'.repeat(32)), /made_pages_id_check/)
    await assert.rejects(page(`pg_${'1'.repeat(24)}`, '../../etc'), /made_pages_slug_check/)
    await assert.rejects(page(`pg_${'1'.repeat(24)}`, 'b'.repeat(32), "'virus', 'Test', 'live'"), /made_pages_kind_check/)
    await assert.rejects(page(`pg_${'1'.repeat(24)}`, 'b'.repeat(32), "'game', 'Test', 'gone'"), /made_pages_state_check/)
    await q("DELETE FROM accounts WHERE id = 'a_v'")
    assert.deepEqual((await q('SELECT visitor_account FROM made_pages')).rows, [{ visitor_account: null }])
    await q("DELETE FROM accounts WHERE id = 'a_o'")
    assert.equal((await q('SELECT 1 FROM made_pages')).rows.length, 0)
  } finally {
    await fresh.drop()
    await upg.drop()
  }
})
