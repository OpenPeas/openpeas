-- 021: contact relationships (clone and contacts S1; architecture-people.md section 2).
-- Uses only tables that exist from 001-018 (see the note at the top of 019). All deleted with the account (foreign keys in both directions, ON DELETE CASCADE, architecture 15.6).
--
-- contacts: one row per direction (me -> them). Two rows are created after consent.
--   Deleting or blocking removes only the "me -> them" row and leaves theirs (they get no notification and only learn "you currently cannot reach this person" the next time they send;
--   in GET /v1/contacts their row has reach = unreachable). See the top of services/account/src/contacts/routes.ts.
--   notify: all / decisions / muted; the client sets it from "mute notifications" and the level, and the server uses it when sending pushes (11.1, S2).
-- contact_requests: requests to add someone. via: email / code / public_name / public_link (from the web, S6a).
--   note_enc is the reason given from the web (written by S6a), stored encrypted by the server. A pair of people has at most one pending request at a time (partial unique index).
--   A request expires after 30 days unhandled (computed at read time; the scheduled cleanup marks it expired).
-- blocks: whom I have blocked.
-- contact_codes: the codes in "my code", 22 characters; when the code is replaced the old one gets revoked_ms and is invalid immediately; an account has only one valid code at a time.
CREATE TABLE contacts (
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  peer_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  since_ms bigint NOT NULL,
  notify text NOT NULL DEFAULT 'all' CHECK (notify IN ('all', 'decisions', 'muted')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active')),
  PRIMARY KEY (owner_account, peer_account),
  CHECK (owner_account <> peer_account)
);
CREATE INDEX contacts_peer ON contacts (peer_account);

CREATE TABLE contact_requests (
  id text PRIMARY KEY,
  from_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  to_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  via text NOT NULL CHECK (via IN ('email', 'code', 'public_name', 'public_link')),
  note_enc text,
  created_ms bigint NOT NULL,
  updated_ms bigint NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'declined', 'expired')),
  CHECK (from_account <> to_account)
);
CREATE UNIQUE INDEX contact_requests_one_pending ON contact_requests (from_account, to_account) WHERE state = 'pending';
CREATE INDEX contact_requests_to ON contact_requests (to_account, state, created_ms);
-- Requests between a pair of people (rejected within 30 days, an opposing pending request, voided on block) are all looked up by these two columns
CREATE INDEX contact_requests_pair ON contact_requests (from_account, to_account);

CREATE TABLE blocks (
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  blocked_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_ms bigint NOT NULL,
  -- If I already knew their email when blocking (they were a contact, sent me a request, or I added them by email): the block list returns the email; otherwise only the public profile
  knew_email boolean NOT NULL DEFAULT false,
  PRIMARY KEY (owner_account, blocked_account),
  CHECK (owner_account <> blocked_account)
);
CREATE INDEX blocks_blocked ON blocks (blocked_account);

CREATE TABLE contact_codes (
  code text PRIMARY KEY CHECK (code ~ '^[a-z0-9]{22}$'),
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_ms bigint NOT NULL,
  revoked_ms bigint
);
CREATE UNIQUE INDEX contact_codes_one_active ON contact_codes (account_id) WHERE revoked_ms IS NULL;
