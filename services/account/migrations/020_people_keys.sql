-- 020: contact keys and device lists (clone and contacts S1; architecture-people.md section 4, protocol-people.md section 3).
-- Uses only tables that exist from 001-018 (see the note at the top of 019).
--
-- people_account_keys: the public half of each account's account key (Ed25519), used only to verify device list signatures.
--   sign_pub empty = not registered yet, or a reset has finished (reset/finish clears it); the next device re-registers with PUT /v1/people/account-key.
--   Reset (4.3 step 4): first collect the email code (reset_code_*), then start waiting 24 hours (reset_pending_until_ms);
--   the initiating device is stored in reset_device_id, and the cancel token in the email is stored only as a hash (reset_cancel_hash).
-- people_devices: the two public keys (X25519 for decryption, Ed25519 for signing) and capabilities registered by each contact-capable device.
--   The device row itself (devices) keeps only its id after account deletion, so this table links to the account separately and is deleted with it.
-- people_device_lists: device lists signed by the account key; only the latest and previous versions are kept (body is the client's JSON text as sent, and the signature was verified against it).
CREATE TABLE people_account_keys (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  sign_pub text,
  set_ms bigint,
  reset_count integer NOT NULL DEFAULT 0 CHECK (reset_count >= 0),
  reset_code_hash text,
  reset_code_expires_ms bigint,
  reset_code_attempts integer NOT NULL DEFAULT 0,
  reset_pending_until_ms bigint,
  reset_device_id text,
  reset_cancel_hash text
);

CREATE TABLE people_devices (
  device_id text PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  box_pub text NOT NULL,
  sign_pub text NOT NULL,
  -- capabilities: people/1, ask/1, clone/1, made/1 (protocol-people 1.2); later additions are accepted as they come
  caps text[] NOT NULL DEFAULT '{}',
  app_version text CHECK (char_length(app_version) <= 32),
  registered_ms bigint NOT NULL,
  updated_ms bigint NOT NULL
);
CREATE INDEX people_devices_account ON people_devices (account_id);

CREATE TABLE people_device_lists (
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  body text NOT NULL CHECK (char_length(body) <= 65536),
  updated_ms bigint NOT NULL,
  PRIMARY KEY (account_id, version)
);
