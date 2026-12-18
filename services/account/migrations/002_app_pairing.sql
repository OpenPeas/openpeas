-- 002: app-based pairing. The computer does not sign in; the phone scans a code. If the account already has devices, an existing device must allow the new phone.
-- No production data yet, so the old pairing tables (pairings, pairing_requests) are replaced outright.

DROP TABLE IF EXISTS pairing_requests;
DROP TABLE IF EXISTS pairings;

-- New device status pending (new phone waiting for approval).
ALTER TABLE devices DROP CONSTRAINT devices_status_check;
ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('unbound', 'pending', 'active', 'disabled', 'revoked'));

-- Codes issued by the computer. Each computer has at most one open code at a time; issuing a new one marks the old one cancelled.
CREATE TABLE pc_offers (
  id                text PRIMARY KEY,
  pc_device_id      text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  status            text NOT NULL CHECK (status IN ('open', 'claimed', 'cancelled')),
  expires_at_ms     bigint NOT NULL,
  claimed_phone_id  text REFERENCES devices(id) ON DELETE SET NULL,
  claimed_at_ms     bigint,
  created_at_ms     bigint NOT NULL
);
CREATE INDEX pc_offers_pc ON pc_offers (pc_device_id, status);

-- Approval records for a new phone joining the account (10 minutes). signature is an existing device's signature over the new phone's public key.
CREATE TABLE approvals (
  id                 text PRIMARY KEY,
  account_id         text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phone_device_id    text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  status             text NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
  approver_device_id text REFERENCES devices(id) ON DELETE SET NULL,
  approval_signature text,
  requested_at_ms    bigint NOT NULL,
  expires_at_ms      bigint NOT NULL,
  decided_at_ms      bigint
);
CREATE INDEX approvals_account ON approvals (account_id, status);
CREATE INDEX approvals_phone ON approvals (phone_device_id);

-- Computer-phone pairings (the broker inbox ACL is generated from this table). One row per pair, status active or revoked.
CREATE TABLE pairings (
  account_id      text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pc_device_id    text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  phone_device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  status          text NOT NULL CHECK (status IN ('active', 'revoked')),
  created_at_ms   bigint NOT NULL,
  revoked_at_ms   bigint,
  PRIMARY KEY (pc_device_id, phone_device_id)
);
CREATE INDEX pairings_account ON pairings (account_id);
