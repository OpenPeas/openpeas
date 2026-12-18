-- 066: computers follow a move (unified ID block 4, docs/architecture-identity.md 8.1, api-account.md 2.22).
-- When the phone moves to this server it signs, with the account key, a "follow ticket" for each computer it trusts and hands them over (device_follow_tickets);
-- the computer takes a one-time nonce (device_follow_challenges, 60 seconds), signs it with its pairing signing key and claims; once claimed it is registered into the account and the ticket is voided (used_ms).
-- Only one ticket per account per computer is kept (handing over again replaces the unused one); expires within 30 days, and the scheduled cleanup deletes expired ones and ones used 30 days ago.
CREATE TABLE device_follow_tickets (
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL CHECK (device_id ~ '^d_[a-f0-9]{24}$'),
  body text NOT NULL,
  expires_ms bigint NOT NULL,
  used_ms bigint,
  created_ms bigint NOT NULL,
  PRIMARY KEY (account_id, device_id)
);
CREATE INDEX device_follow_tickets_expires ON device_follow_tickets (expires_ms);

CREATE TABLE device_follow_challenges (
  nonce text PRIMARY KEY,
  device_id text NOT NULL,
  expires_ms bigint NOT NULL,
  used boolean NOT NULL DEFAULT false
);
CREATE INDEX device_follow_challenges_expires ON device_follow_challenges (expires_ms);

-- The old server answers "where did the person who moved away go" (GET /v1/ids/person, no sign-in) by looking up identity.moved_away per account: this table used to have only the primary key and the whole table was scanned (security review item 4)
CREATE INDEX audit_events_account_event ON audit_events (account_id, event);
