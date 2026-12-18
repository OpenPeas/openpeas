-- 034: registry of short IDs (docs/architecture-identity.md sections 4 and 5).
-- Names stay in public_names (025); one server has one name table, so there are no two places saying different things:
--   one person has at most 3, and the one with empty old_ms is the current one; old names are kept after a change, and old links still find them;
--   person_id: for people on other servers who claimed here (account_id is empty, and directory_people has them); this server's own people are still identified only by account_id.
ALTER TABLE public_names DROP CONSTRAINT public_names_account_id_key;
ALTER TABLE public_names ADD COLUMN old_ms bigint;
ALTER TABLE public_names ADD COLUMN person_id text CHECK (person_id ~ '^ps_[a-z2-7]{32}$');
CREATE UNIQUE INDEX public_names_one_now ON public_names (account_id) WHERE old_ms IS NULL AND account_id IS NOT NULL;
CREATE UNIQUE INDEX public_names_person_now ON public_names (person_id) WHERE old_ms IS NULL AND person_id IS NOT NULL;
CREATE INDEX public_names_account ON public_names (account_id);
CREATE INDEX public_names_person ON public_names (person_id);

-- directory_people: people who claimed in the registry, one row each, deleted with the account.
--   email_hash: the email verified when claiming (+suffix removed, Gmail dots removed, keyed hash); one claim per email;
--   email_enc, records, home: only for people on other servers (own people's are in account_identities and people_identities);
--   mail_domain (not written for public mail providers), server_site, net_hash (cleared after 30 days): used in the back office to review and suspend mass squatting in batches;
--   warned_ms: unused for 90 days, a "will be reclaimed" mail was sent.
CREATE TABLE directory_people (
  person_id text PRIMARY KEY CHECK (person_id ~ '^ps_[a-z2-7]{32}$'),
  account_id text UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  email_hash text NOT NULL UNIQUE,
  email_enc text,
  records text CHECK (char_length(records) <= 65536),
  home text CHECK (char_length(home) <= 4096),
  platform text NOT NULL CHECK (platform IN ('ios', 'android', 'test')),
  mail_domain text,
  server_site text,
  net_hash text,
  claimed_ms bigint NOT NULL,
  warned_ms bigint
);
CREATE INDEX directory_people_claimed ON directory_people (claimed_ms);

-- id_tickets: tickets for claiming an ID, 10 minutes. Own people get one directly with a device signature; people on other servers verify their email first (code_hash).
--   Only the ticket hash is stored; used_ms set = already claimed.
CREATE TABLE id_tickets (
  id text PRIMARY KEY,
  ticket_hash text UNIQUE,
  account_id text REFERENCES accounts(id) ON DELETE CASCADE,
  email_hash text NOT NULL,
  email_enc text,
  mail_domain text,
  code_hash text,
  attempts integer NOT NULL DEFAULT 0,
  expires_ms bigint NOT NULL,
  used_ms bigint
);
CREATE INDEX id_tickets_expires ON id_tickets (expires_ms);

-- id_settings: "anyone who knows my ID can send me a request" and "publish my name and avatar"; with no row both are on. renamed_ms is the latest ID change.
CREATE TABLE id_settings (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  add_by_id boolean NOT NULL DEFAULT true,
  card_public boolean NOT NULL DEFAULT true,
  renamed_ms bigint
);

-- one-switch tightening (architecture section 5, layer 8)
ALTER TABLE server_flags DROP CONSTRAINT server_flags_known;
ALTER TABLE server_flags ADD CONSTRAINT server_flags_known CHECK (
  (name = 'clone_auto_reply' AND value IN ('true', 'false'))
  OR (name = 'clone_build' AND value IN ('on', 'off', 'screenshot_only'))
  OR (name = 'ids_strict' AND value IN ('true', 'false'))
);
