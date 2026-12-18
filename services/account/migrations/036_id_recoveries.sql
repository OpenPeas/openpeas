-- 036: all devices lost and the original server gone; recover the ID at the registry with the email used to claim it (unified ID block 4, docs/architecture-identity.md section 9 row 4).
-- Exists only on the registry (official, DIRECTORY=on). The person recovering first signs in normally to a new account on the official server, then:
--   state = code: enter the ID and the email used to claim it; a code is sent. A mismatch still creates a row (person_id empty, code that nobody can guess) with an identical response, so it does not reveal whether the email is right;
--     email_enc is kept only during these 10 minutes (cleared once verified), to send the "someone is recovering" mail after verification;
--   state = waiting: verified, waiting 24 hours (due_ms). base_hash is the hash of the identity records the registry held at that time; if it changed by the due time (they still hold the key and changed address) the recovery is voided;
--     cancel_hash is the hash of the cancel-link token in the mail;
--   state = done / cancelled: recovered / voided.
CREATE TABLE id_recoveries (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id text CHECK (person_id IS NULL OR person_id ~ '^ps_[a-z2-7]{32}$'),
  name text,
  email_hash text NOT NULL,
  email_enc text,
  code_hash text,
  attempts integer NOT NULL DEFAULT 0,
  code_expires_ms bigint NOT NULL,
  base_hash text,
  due_ms bigint,
  cancel_hash text UNIQUE,
  state text NOT NULL CHECK (state IN ('code', 'waiting', 'done', 'cancelled')),
  why text,
  created_ms bigint NOT NULL,
  updated_ms bigint NOT NULL
);
-- one person and one account can have only one waiting at a time
CREATE UNIQUE INDEX id_recoveries_person_waiting ON id_recoveries (person_id) WHERE state = 'waiting';
CREATE UNIQUE INDEX id_recoveries_account_waiting ON id_recoveries (account_id) WHERE state = 'waiting';
CREATE INDEX id_recoveries_account ON id_recoveries (account_id);
CREATE INDEX id_recoveries_created ON id_recoveries (created_ms);

-- Added after a security review:
-- server: the person's original server when waiting began; probes: how many times "definitely unreachable" was probed while waiting, last_probe_ms is the time of the last probe (a scheduled job probes at intervals;
--   if it answered even once in between, the recovery is voided; at the due time enough probes are required to release).
ALTER TABLE id_recoveries ADD COLUMN server text;
ALTER TABLE id_recoveries ADD COLUMN probes integer NOT NULL DEFAULT 0;
ALTER TABLE id_recoveries ADD COLUMN last_probe_ms bigint;
-- the last time a request with a valid signature arrived from the other server: if the original server sent a request during the wait, it is still alive, so the recovery is voided
ALTER TABLE peer_servers ADD COLUMN seen_ms bigint;
-- keyed hash of the email used to claim the ID exactly as typed (only lowercased, + and dots kept): both forms must match at recovery (matching only the "several spellings count as one" form
--   would let someone enter victim+x@ and still match, while the code goes to the address they typed). Only for people on other servers
ALTER TABLE directory_people ADD COLUMN email_exact_hash text;
-- Changed after a follow-up security review: "definitely unreachable" is accepted only from the scheduled job's probes, recording each time (ms, JSON array, latest 48 kept);
--   at the due time there must be one probe in every 2.5 hours of the last 24 hours to release (unclear or unprobed periods postpone it); finish does not probe and does not add to the count.
ALTER TABLE id_recoveries ADD COLUMN downs text NOT NULL DEFAULT '[]';
-- the highest device list version seen, submitted by the person's own device saying "I'm still here": older lists are not accepted (deleted devices or phones missing from an old list cannot block the real owner)
ALTER TABLE directory_people ADD COLUMN list_version integer;
