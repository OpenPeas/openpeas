-- 008: pairing protocol v3.
-- A new phone signs straight into the account (no more pending); each computer has a require_approval switch; each computer approves for itself (access_requests);
-- the first time a new phone enters the account, other devices get a login notice (login_notices); drops v2's approvals and pc_attestations.

-- Computer switch "a new phone needs my approval", on by default. Phones have this column too but do not use it and never expose it.
ALTER TABLE devices ADD COLUMN require_approval boolean NOT NULL DEFAULT true;
-- Which login session (family) registered this phone: sign-out with full cleanup (forget_device_id) trusts only it; when the session calls /v1/access or /v1/notices it finds "this phone" by it.
-- When the same phone signs out and in again, or calls POST /v1/phones again, it is changed to the new session.
ALTER TABLE devices ADD COLUMN session_family text;

-- Access requests: one computer x one phone. Only that computer can sign to allow it (pp-pcallow-v1).
CREATE TABLE access_requests (
  id              text PRIMARY KEY,
  seq             bigserial NOT NULL,   -- creation order (distinguishable within the same millisecond), used for sorting
  account_id      text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pc_device_id    text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  phone_device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  origin          text NOT NULL CHECK (origin IN ('phone_join', 'pc_join', 'reopen')),
  status          text NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'cancelled')),
  requested_at_ms bigint NOT NULL,
  decided_at_ms   bigint,
  pc_signature    text,
  login_method    text
);
-- At most one pending per computer-phone pair
CREATE UNIQUE INDEX access_requests_one_pending ON access_requests (pc_device_id, phone_device_id) WHERE status = 'pending';
CREATE INDEX access_requests_pc ON access_requests (pc_device_id, status, requested_at_ms);
CREATE INDEX access_requests_phone ON access_requests (phone_device_id);

-- Login notices: one row per receiving device (only those sent to this device in the last 7 days are returned). seq is the cursor.
CREATE TABLE login_notices (
  seq                 bigserial PRIMARY KEY,
  id                  text NOT NULL UNIQUE,
  account_id          text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  phone_device_id     text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  login_method        text,
  created_at_ms       bigint NOT NULL
);
CREATE INDEX login_notices_recipient ON login_notices (recipient_device_id, seq);

-- Phones waiting for approval under v2: turned into active, and each computer in the account gets a phone_join request (under v2 they were not paired with any computer).
INSERT INTO access_requests (id, account_id, pc_device_id, phone_device_id, origin, status, requested_at_ms, login_method)
SELECT 'ar_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24), ph.account_id, pc.id, ph.id, 'phone_join', 'pending',
       (extract(epoch from now()) * 1000)::bigint, NULL
FROM devices ph JOIN devices pc ON pc.account_id = ph.account_id AND pc.kind = 'pc' AND pc.status IN ('active', 'disabled')
WHERE ph.kind = 'phone' AND ph.status = 'pending' AND ph.account_id IS NOT NULL;
UPDATE devices SET status = 'active' WHERE status = 'pending';

ALTER TABLE devices DROP CONSTRAINT devices_status_check;
ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('unbound', 'active', 'disabled', 'revoked'));

DROP TABLE IF EXISTS approvals;
DROP TABLE IF EXISTS pc_attestations;
