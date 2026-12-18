-- 003: the phone's endorsement of the computer's public key.
-- The server only stores and relays: the signature is made with the phone's own private key, so the server cannot sign it or swap the public key inside.
CREATE TABLE pc_attestations (
  pc_device_id     text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  signer_device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  signature        text NOT NULL,
  created_at_ms    bigint NOT NULL,
  PRIMARY KEY (pc_device_id, signer_device_id)
);
