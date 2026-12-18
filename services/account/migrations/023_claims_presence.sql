-- 023: which computer a task belongs to (claims table) and whether a computer is online (clone and contacts S2; architecture-people.md 4.6).
-- All deleted with the account (ON DELETE CASCADE); when a device is removed its claims are released and its presence record deleted (peopleDeviceRemoved in people/mailbox.ts).
--
-- ask_claims: ask_ref = first 16 bytes (32 lowercase hex chars) of HMAC-SHA256(claim key, ask_id); the claim key lives only on my own devices,
--   so neither the server nor contacts can tell which task it is. A task belongs to one device at a time (primary key). transfer_to: handed over to another device, waiting for it to confirm (it must claim again for the handover to count).
-- pc_presence: the computer reports online every 60 seconds, online only (not whether someone is using it; "which one was used recently" is exchanged end to end between one's own devices).
CREATE TABLE ask_claims (
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ask_ref text NOT NULL CHECK (ask_ref ~ '^[a-f0-9]{32}$'),
  device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  claimed_ms bigint NOT NULL,
  reason text NOT NULL CHECK (reason IN ('sent', 'received', 'transfer')),
  transfer_to text REFERENCES devices(id) ON DELETE SET NULL,
  PRIMARY KEY (account_id, ask_ref)
);
CREATE INDEX ask_claims_device ON ask_claims (device_id);

CREATE TABLE pc_presence (
  device_id text PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  last_seen_ms bigint NOT NULL
);
CREATE INDEX pc_presence_account ON pc_presence (account_id);
