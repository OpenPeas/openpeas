-- 004: temporary storage for file chunks sent by the phone.
-- Ciphertext only: the key is inside the end-to-end envelope, so the server cannot read it. Only devices in the same account can fetch; deleted after 24 hours.
CREATE TABLE blobs (
  blob_id          text PRIMARY KEY,
  account_id       text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  uploader_device  text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  parts            integer NOT NULL DEFAULT 0,
  bytes            bigint NOT NULL DEFAULT 0,
  created_at_ms    bigint NOT NULL,
  expires_at_ms    bigint NOT NULL
);
CREATE INDEX blobs_expires ON blobs (expires_at_ms);
