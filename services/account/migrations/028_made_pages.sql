-- 028: pages made by the clone, and visitors' "stop receiving" (clone and contacts S6b; architecture-people.md 10.6, 14.3, 13.4, 15.6, 9.5).
-- The pages themselves are not in the database; they are in the S3 bucket or MADE_PAGES_DIR (clone/page-store.ts); here only id, name, who it was made for, and progress.
--
-- made_pages: one row per page.
--   slug is the string in the URL (/p/{slug}, 128-bit random): only those who know it can open it, which is the owner and the person it was made for; reporting, takedown and edits use the id.
--   Revising the same page (revises) adds no row: rev increases, the URL stays, and it is kept another 30 days. client_id is an id chosen by the computer; a resend after a dropped connection is not rebuilt.
--   file: where the current version's file (the packaged page, screenshot) is stored, a new one per version: write the new one first, then swap it in a short transaction, without holding the row lock while storing. bytes is its size.
--   state: live (open); expired (past its time); deleted (by the owner or the person); taken_down (taken down by us).
--   view: what is currently visible outside: page (clickable) or shot (screenshot only). Which one is decided by the master switch and held_ms; mismatches are switched by the scheduled job.
--   synced, ver: what changed in the database (ver increases each time) and whether the outside copy has been written to match; failures record next_ms and tries and are pushed back.
--   held_ms: when the same version is reported by 3 different accounts it is switched to screenshot only and awaits review. cleared_rev: which revision we reviewed and released; that revision is no longer switched automatically.
--   visitor_account: who it was made for. When they delete their account: the introduction page (written about them) is deleted entirely; others belong to the owner and stay until they expire, with this set to NULL (15.6).
-- made_page_trash: files no longer needed but not yet deleted (from deleted accounts, replaced previous versions). Holds only where the file is, with no foreign key.
CREATE TABLE made_pages (
  id text PRIMARY KEY CHECK (id ~ '^pg_[a-f0-9]{24}$'),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-f0-9]{32}$'),
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  visitor_account text REFERENCES accounts(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('game', 'page', 'intro')),
  title text NOT NULL CHECK (char_length(title) <= 60),
  rev integer NOT NULL DEFAULT 1,
  client_id text,
  file text NOT NULL CHECK (file ~ '^[a-f0-9]{32}$'),
  bytes integer NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  held_ms bigint,
  cleared_rev integer NOT NULL DEFAULT 0,
  view text NOT NULL DEFAULT 'page' CHECK (view IN ('page', 'shot')),
  has_shot boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'live' CHECK (state IN ('live', 'expired', 'deleted', 'taken_down')),
  ver integer NOT NULL DEFAULT 1,
  synced boolean NOT NULL DEFAULT true,
  next_ms bigint NOT NULL DEFAULT 0,
  tries integer NOT NULL DEFAULT 0,
  created_ms bigint NOT NULL,
  updated_ms bigint NOT NULL,
  expires_ms bigint NOT NULL
);
CREATE INDEX made_pages_owner ON made_pages (owner_account, created_ms DESC);
CREATE INDEX made_pages_visitor ON made_pages (visitor_account);
CREATE INDEX made_pages_live ON made_pages (expires_ms) WHERE state = 'live';
CREATE INDEX made_pages_due ON made_pages (next_ms) WHERE state = 'live' OR NOT synced;
CREATE UNIQUE INDEX made_pages_client ON made_pages (owner_account, client_id) WHERE client_id IS NOT NULL;

CREATE TABLE made_page_trash (
  key text PRIMARY KEY,
  created_ms bigint NOT NULL,
  next_ms bigint NOT NULL DEFAULT 0,
  tries integer NOT NULL DEFAULT 0
);

-- A visitor clicked "stop receiving": the owner's future broadcasts skip them (the owner's one-to-one replies are unaffected). A separate table: it still counts if they delete the chat and come back
CREATE TABLE web_no_broadcast (
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_ms bigint NOT NULL,
  PRIMARY KEY (owner_account, visitor_account)
);
CREATE INDEX web_no_broadcast_visitor ON web_no_broadcast (visitor_account);

-- Reports about made pages need no sign-in (pages get forwarded): a reporter who is not signed in has no reporter id and may leave an email (stored encrypted, like attached text)
ALTER TABLE reports ALTER COLUMN reporter_account DROP NOT NULL;
ALTER TABLE reports ADD COLUMN reporter_email_enc text;
-- which revision of the page was reported: counted afresh after edits. held: no separate email was sent for this one (5 emails for the same revision were already sent that day); a digest goes out the next day; mailed is true only once the digest was sent
ALTER TABLE reports ADD COLUMN page_rev integer;
ALTER TABLE reports ADD COLUMN held boolean NOT NULL DEFAULT false;
CREATE INDEX reports_context ON reports (context, created_ms);
