-- 035: interoperation between servers (unified ID block 3, docs/architecture-identity.md section 7).
--
-- A person on another server has a stand-in account on this server: one row in accounts, with home_server saying which server they are really on.
-- The "other side" in contacts, requests, blocks and mailbox tables still points to accounts, so that code does not need to know which server they are on;
-- delivery and contact requests are routed by home_server at the moment they go out and come in (peer/). A stand-in has no sign-in method and no device, cannot sign in, and cannot be found by email.
-- (architecture-identity section 10 originally said "the other side points to a new people table"; it became a stand-in when implemented, reasons in section 13 item 14.)
ALTER TABLE accounts ADD COLUMN home_server text CHECK (home_server IS NULL OR home_server ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?$');
CREATE INDEX accounts_remote ON accounts (home_server) WHERE home_server IS NOT NULL;

-- people: people on other servers. account_id is their stand-in here; records and home are the identity records and "which server I am on" they signed,
-- device_list is the device list they signed (used to seal envelopes when delivering), card_enc is the name and small avatar they brought (stored encrypted, shown only to those who added them).
CREATE TABLE people (
  person_id text PRIMARY KEY CHECK (person_id ~ '^ps_[a-z2-7]{32}$'),
  server text NOT NULL,
  account_id text NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  records text NOT NULL CHECK (char_length(records) <= 65536),
  home text NOT NULL CHECK (char_length(home) <= 4096),
  device_list text CHECK (char_length(device_list) <= 65536),
  card_enc text,
  updated_ms bigint NOT NULL
);
CREATE INDEX people_server ON people (server);

-- peer_servers: other servers seen. keys is its public server keys (old and new published together for 7 days, JSON array), fetched_ms is the last fetch time;
--   first_seen_ms decides whether it is "newly seen" (within 30 days only 20 contact requests a day are accepted); blocked_ms not null = the whole server is blocked; reports is how many times it was reported.
CREATE TABLE peer_servers (
  origin text PRIMARY KEY,
  site text NOT NULL,
  keys text NOT NULL,
  first_seen_ms bigint NOT NULL,
  fetched_ms bigint NOT NULL,
  blocked_ms bigint,
  -- allowed: when this server is set to "accept only those on the list", the servers on that list
  allowed boolean NOT NULL DEFAULT false,
  reports integer NOT NULL DEFAULT 0
);
CREATE INDEX peer_servers_site ON peer_servers (site);

-- peer_nonces: nonces of received requests; the same nonce from the same server is accepted only once within 5 minutes (anti-replay), deleted after expiry
CREATE TABLE peer_nonces (
  origin text NOT NULL,
  nonce text NOT NULL,
  expires_ms bigint NOT NULL,
  PRIMARY KEY (origin, nonce)
);
CREATE INDEX peer_nonces_expires ON peer_nonces (expires_ms);

-- peer_outbox: items to deliver to other servers (contact requests, approvals, envelopes, move notices). Undeliverable ones retry: from 1 minute, doubling, at most every 6 hours, given up after 7 days;
--   from_account is the sender on this server (deleted with them if they delete their account); a row with msg_id is an envelope, and the sender's device keeps it until the other side has accepted it.
CREATE TABLE peer_outbox (
  id text PRIMARY KEY,
  to_server text NOT NULL,
  path text NOT NULL,
  body text NOT NULL CHECK (char_length(body) <= 1048576),
  from_account text REFERENCES accounts(id) ON DELETE CASCADE,
  msg_id text,
  tries integer NOT NULL DEFAULT 0,
  next_ms bigint NOT NULL,
  created_ms bigint NOT NULL,
  last_error text
);
CREATE INDEX peer_outbox_next ON peer_outbox (next_ms);
CREATE INDEX peer_outbox_server ON peer_outbox (to_server);

-- peer_seen: envelopes already accepted (origin server, sender, msg_id); redeliveries do not enter the mailbox again. Kept 8 days (a bit longer than the 7 days after which the sending side gives up)
CREATE TABLE peer_seen (
  origin text NOT NULL,
  from_person text NOT NULL,
  msg_id text NOT NULL,
  at_ms bigint NOT NULL,
  PRIMARY KEY (origin, from_person, msg_id)
);
CREATE INDEX peer_seen_at ON peer_seen (at_ms);

-- peer_blobs: files sent by someone on another server still sit on their server: which file, for whom here, on which server, who sent it. When the recipient's device fetches, this server fetches it from there on their behalf (signed),
--   and that server allows it per the grant recorded for the recipient's stand-in. Deleted with the recipient
CREATE TABLE peer_blobs (
  blob_id text NOT NULL,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  origin text NOT NULL,
  from_person text NOT NULL,
  created_ms bigint NOT NULL,
  PRIMARY KEY (blob_id, account_id)
);

-- self-hosting admin: accept all requests from other servers, accept only the list, or accept none (architecture-identity 7.3)
ALTER TABLE server_flags DROP CONSTRAINT server_flags_known;
ALTER TABLE server_flags ADD CONSTRAINT server_flags_known CHECK (
  (name = 'clone_auto_reply' AND value IN ('true', 'false'))
  OR (name = 'clone_build' AND value IN ('on', 'off', 'screenshot_only'))
  OR (name = 'ids_strict' AND value IN ('true', 'false'))
  OR (name = 'peer_mode' AND value IN ('open', 'list', 'closed'))
);
