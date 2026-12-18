-- 025: public names (clone address couchship.com/u/{name}; clone and contacts S6a; architecture-people.md 1.3).
-- Uses only tables that exist from 001-024 (see the note at the top of 019: the production database already ran 050-064, these run after them, and the result must be the same).
--
-- public_names: one per account, cannot be changed once set.
--   name_key is the form used for duplicate checks (lowercase, with . _ - removed), so li.qin and liqin count as the same; name is the form they chose (lowercase).
--   On account deletion the row is **not deleted**: account_id is set to NULL (foreign key ON DELETE SET NULL) and the name stays taken, so nobody can grab it to impersonate (15.6).
--   disabled_ms: the operator disabled this name (written by admin A6); /u/{name} returns 404 as if the name did not exist, and the name stays taken.
-- reserved_public_names: words that cannot be chosen (in name_key form). When a new fixed path is added under /u/, add its word in the same migration.
--   Celebrity, company, product names and profanity are in two txt files under src/clone/, shipped with the code and not in the database.
CREATE TABLE public_names (
  name_key text PRIMARY KEY CHECK (name_key ~ '^[a-z0-9]{1,30}$'),
  name text NOT NULL UNIQUE CHECK (name ~ '^[a-z0-9][a-z0-9._-]{4,28}[a-z0-9]$'),
  account_id text UNIQUE REFERENCES accounts(id) ON DELETE SET NULL,
  created_ms bigint NOT NULL,
  disabled_ms bigint
);

CREATE TABLE reserved_public_names (
  name_key text PRIMARY KEY CHECK (name_key ~ '^[a-z0-9]{1,30}$')
);
INSERT INTO reserved_public_names (name_key) VALUES
  -- fixed paths under /u/: /u/report (report page), /u/:name/avatar, and likely future ones
  ('report'), ('reports'), ('avatar'), ('assets'), ('static'), ('public'), ('robots'), ('robotstxt'), ('favicon'), ('faviconico'),
  -- words for site, API and sign-in
  ('admin'), ('administrator'), ('api'), ('app'), ('apps'), ('www'), ('u'), ('w'), ('p'), ('web'), ('mail'), ('email'),
  ('login'), ('logout'), ('signin'), ('signout'), ('signup'), ('register'), ('account'), ('accounts'), ('password'), ('settings'),
  ('help'), ('support'), ('about'), ('contact'), ('contacts'), ('terms'), ('privacy'), ('legal'), ('security'), ('abuse'),
  ('download'), ('downloads'), ('status'), ('billing'), ('payment'), ('payments'), ('pricing'), ('blog'), ('news'), ('docs'),
  ('official'), ('verified'), ('moderator'), ('moderation'), ('system'), ('root'), ('staff'), ('team'), ('service'), ('services'),
  ('customerservice'), ('customersupport'), ('helpdesk'), ('noreply'), ('postmaster'), ('webmaster'), ('hostmaster'),
  ('null'), ('undefined'), ('anonymous'), ('everyone'), ('unsubscribe'), ('clone'), ('clones'), ('couch'), ('couchclone'),
  -- our own and Claude's brands (names containing these words are also refused, src/clone/names.ts)
  ('couchship'), ('claude'), ('claudecode'), ('anthropic');
