-- 027: web sign-in and chat with web visitors (clone and contacts S6a; architecture-people.md section 10).
--
-- devices.kind gains web: one per web sign-in, with no keys, no relay account, not in the device list and not shown in the device list UI; the whole row is deleted on sign-out or session expiry.
-- sessions.client: whether this session is from the app or the web. A web token can call only /w/api/*; an app token cannot (10.2).
-- web_threads: one conversation between an owner and a visitor. state: waiting (waiting for the owner's approval), open (can chat).
--   next_seq: the numbering within this thread; each message the visitor can see gets one number (incremented in the transaction that locks this row, no gaps).
--   visitor_seen_ms: when the visitor was last on the page (long polling); offline_msg_ms: the visitor's latest message while the clone was offline (30-minute blocks, only the first one rings, 11.3).
--   forget_ms: the visitor asked the clone to forget them and deletion is not finished (cleared when done).
--   retry_ms, retry_n: when to retry and how many times when words have not been delivered to the owner's mailbox (waits longer each time; undeliverable ones do not hold up those ahead).
-- web_messages: each message. The body (text, card, file reference, system event) is one JSON, stored encrypted with the web chat key; the server can decrypt it (16.18 item 61).
--   state: shown (visible to the visitor, has a seq), pending_owner (written by the clone while the master switch is off, waiting for the owner's nod, no seq).
--   delivered: whether it reached the owner's mailbox (if the owner had no device able to receive at the time it is just noted and retried on a schedule).
--   hidden: what a visitor said after being blocked by the owner. Shown only to the visitor (it looks normal to them); absent on the owner's side and in the summarized originals.
--   asked_seq: how many messages the conversation had when the message awaiting the owner's nod was written; if the visitor or the owner speaks again later, it is stale and is not sent even if approved.
--   client_id: an id chosen by the sending side; a resend after a dropped connection is not stored twice.
-- web_cards: how far the card prepared by the clone (the "hand over to {owner}" card) has progressed.
-- visitor_files: files handed in by the visitor or sent to the visitor by the clone; the file itself is stored encrypted in VISITOR_FILES_DIR (not in blobs); here only id, type and size;
--   the file name is also encrypted. Deleted after 30 days. A row is reserved before receiving starts (ready = false, size is the size from the request header, counted into the owner's total); it only counts once received;
--   unfinished ones are cleaned after an hour. hidden as above.
-- web_forget_outbox: the entry telling the owner's computer to forget a visitor who deleted their account. No foreign key (the visitor account is gone); deleted once delivered to the owner's mailbox; undeliverable ones push next_ms back.
ALTER TABLE devices DROP CONSTRAINT devices_kind_check;
ALTER TABLE devices ADD CONSTRAINT devices_kind_check CHECK (kind IN ('pc', 'phone', 'web'));
ALTER TABLE devices DROP CONSTRAINT devices_cleared_only_revoked;
ALTER TABLE devices ADD CONSTRAINT devices_cleared_only_revoked CHECK (
  status = 'revoked' OR kind = 'web'
  OR (label IS NOT NULL AND sign_public_key IS NOT NULL AND agree_public_key IS NOT NULL)
);
ALTER TABLE sessions ADD COLUMN client text NOT NULL DEFAULT 'app' CHECK (client IN ('app', 'web'));

CREATE TABLE web_threads (
  id text PRIMARY KEY,
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('waiting', 'open')),
  next_seq bigint NOT NULL DEFAULT 0,
  created_ms bigint NOT NULL,
  last_ms bigint NOT NULL,
  last_from text,
  visitor_seen_ms bigint NOT NULL DEFAULT 0,
  offline_msg_ms bigint NOT NULL DEFAULT 0,
  forget_ms bigint,
  retry_ms bigint NOT NULL DEFAULT 0,
  retry_n integer NOT NULL DEFAULT 0,
  UNIQUE (owner_account, visitor_account),
  CHECK (owner_account <> visitor_account)
);
CREATE INDEX web_threads_visitor ON web_threads (visitor_account);

CREATE TABLE web_messages (
  id text PRIMARY KEY,
  thread_id text NOT NULL REFERENCES web_threads(id) ON DELETE CASCADE,
  seq bigint,
  from_who text NOT NULL CHECK (from_who IN ('visitor', 'clone', 'owner', 'system')),
  body_enc text NOT NULL,
  state text NOT NULL DEFAULT 'shown' CHECK (state IN ('shown', 'pending_owner')),
  over_quota boolean NOT NULL DEFAULT false,
  hidden boolean NOT NULL DEFAULT false,
  asked_seq bigint,
  delivered boolean NOT NULL DEFAULT true,
  file_ids text[] NOT NULL DEFAULT '{}',
  client_id text,
  server_ms bigint NOT NULL,
  UNIQUE (thread_id, seq),
  CHECK ((state = 'shown') = (seq IS NOT NULL))
);
CREATE UNIQUE INDEX web_messages_client ON web_messages (thread_id, from_who, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX web_messages_undelivered ON web_messages (server_ms) WHERE NOT delivered;

CREATE TABLE web_cards (
  card_id text PRIMARY KEY,
  thread_id text NOT NULL REFERENCES web_threads(id) ON DELETE CASCADE,
  message_id text NOT NULL REFERENCES web_messages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ask_card', 'intro_card')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handed', 'accepted', 'declined')),
  status_note_enc text,
  updated_ms bigint NOT NULL
);
CREATE INDEX web_cards_thread ON web_cards (thread_id);

CREATE TABLE visitor_files (
  id text PRIMARY KEY,
  thread_id text NOT NULL REFERENCES web_threads(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('from_visitor', 'to_visitor')),
  name_enc text NOT NULL,
  mime text NOT NULL DEFAULT '',
  size integer NOT NULL CHECK (size > 0),
  sha256 text NOT NULL DEFAULT '',
  ready boolean NOT NULL DEFAULT false,
  hidden boolean NOT NULL DEFAULT false,
  created_ms bigint NOT NULL,
  expires_ms bigint NOT NULL
);
CREATE INDEX visitor_files_thread ON visitor_files (thread_id);
CREATE INDEX visitor_files_expires ON visitor_files (expires_ms);

CREATE TABLE web_forget_outbox (
  id text PRIMARY KEY,
  owner_account text NOT NULL,
  visitor_account text NOT NULL,
  thread_id text NOT NULL,
  created_ms bigint NOT NULL,
  next_ms bigint NOT NULL DEFAULT 0,
  tries integer NOT NULL DEFAULT 0
);
CREATE INDEX web_forget_outbox_next ON web_forget_outbox (next_ms);
