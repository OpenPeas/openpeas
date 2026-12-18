-- Initial schema for the account service. Times are in milliseconds (bigint), aligned with the app clock so tests can fast-forward.
-- No plaintext: emails are stored encrypted (email_enc); sessions and codes are stored as hashes only.

CREATE TABLE accounts (
  id            text PRIMARY KEY,
  created_at_ms bigint NOT NULL
);

-- Sign-in methods. email_hash is used for automatic merging; a hidden (relay) email has an empty email_hash and is never merged.
CREATE TABLE account_identities (
  provider      text NOT NULL CHECK (provider IN ('email', 'apple', 'google')),
  subject       text NOT NULL,
  account_id    text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email_hash    text,
  email_enc     text,
  created_at_ms bigint NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX account_identities_email_hash ON account_identities (email_hash);

-- Email code challenges. Only code_hash is stored; email_enc is the encrypted email, used to create the account after verification.
CREATE TABLE email_challenges (
  id            text PRIMARY KEY,
  email_hash    text NOT NULL,
  email_enc     text NOT NULL,
  code_hash     text NOT NULL,
  attempts      integer NOT NULL DEFAULT 0,
  expires_at_ms bigint NOT NULL,
  consumed      boolean NOT NULL DEFAULT false,
  created_at_ms bigint NOT NULL
);

-- Person sessions. Tokens are stored as hashes only; one login chain is a family, and on theft detection the whole chain is invalidated.
CREATE TABLE sessions (
  id                 text PRIMARY KEY,
  account_id         text REFERENCES accounts(id) ON DELETE CASCADE,
  family_id          text NOT NULL,
  access_hash        text NOT NULL UNIQUE,
  refresh_hash       text NOT NULL UNIQUE,
  access_expires_ms  bigint NOT NULL,
  refresh_expires_ms bigint NOT NULL,
  auth_at_ms         bigint NOT NULL,
  rotated_at_ms      bigint,
  revoked_at_ms      bigint,
  created_at_ms      bigint NOT NULL
);
CREATE INDEX sessions_family ON sessions (family_id);

-- Devices. status: unbound (phone just submitted a request, not yet confirmed), active, disabled (credential expired, can recover via a new challenge), revoked (cannot recover).
CREATE TABLE devices (
  id               text PRIMARY KEY,
  account_id       text REFERENCES accounts(id) ON DELETE SET NULL,
  kind             text NOT NULL CHECK (kind IN ('pc', 'phone')),
  label            text NOT NULL,
  platform         text,
  sign_public_key  text NOT NULL,
  agree_public_key text NOT NULL,
  status           text NOT NULL CHECK (status IN ('unbound', 'active', 'disabled', 'revoked')),
  cred_expires_ms  bigint,
  last_seen_ms     bigint,
  created_at_ms    bigint NOT NULL
);
CREATE INDEX devices_account ON devices (account_id);

-- Device challenges (one-time, 60 seconds). Shared by credentials and result lookups; they sign different content (different prefixes), so neither can be replayed as the other.
CREATE TABLE device_challenges (
  nonce         text PRIMARY KEY,
  device_id     text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  expires_at_ms bigint NOT NULL,
  used          boolean NOT NULL DEFAULT false
);

-- Pairings. pending (awaiting request or confirmation), confirmed, rejected, expired, revoked.
CREATE TABLE pairings (
  id               text PRIMARY KEY,
  account_id       text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pc_device_id     text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  phone_device_id  text REFERENCES devices(id) ON DELETE SET NULL,
  status           text NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected', 'expired', 'revoked')),
  reject_reason    text,
  proof_attempts   integer NOT NULL DEFAULT 0,
  expires_at_ms    bigint NOT NULL,
  confirmed_at_ms  bigint,
  revoked_at_ms    bigint,
  created_at_ms    bigint NOT NULL
);
CREATE INDEX pairings_account ON pairings (account_id);

-- Requests submitted by the phone (at most one pending per pairing). The phone's public key is in the devices table.
CREATE TABLE pairing_requests (
  pairing_id       text PRIMARY KEY REFERENCES pairings(id) ON DELETE CASCADE,
  phone_device_id  text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  proof            text NOT NULL,
  received_at_ms   bigint NOT NULL
);

-- Idempotency records: for the same account and key, the first result is returned for 24 hours.
CREATE TABLE idempotency_keys (
  account_id    text NOT NULL,
  key           text NOT NULL,
  route         text NOT NULL,
  status        integer NOT NULL,
  body          jsonb NOT NULL,
  created_at_ms bigint NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- Rate-limit counters (fixed window).
CREATE TABLE rate_counters (
  key             text PRIMARY KEY,
  window_start_ms bigint NOT NULL,
  count           integer NOT NULL
);

-- Audit: records only event type and time, never email, tokens or device names.
CREATE TABLE audit_events (
  id            bigserial PRIMARY KEY,
  account_id    text,
  event         text NOT NULL,
  at_ms         bigint NOT NULL
);
