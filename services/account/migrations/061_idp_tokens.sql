-- 061: nonces for Apple and Google sign-in, refresh tokens, revocation on account deletion.
-- Numbering starts at 060, see the top of 060_mail.sql.
--
-- account_identities.idp_refresh_enc: the refresh token obtained by exchanging the one-time authorization code at sign-in, encrypted with DATA_KEY (kept only to revoke authorization on account deletion, never used to call other APIs);
--   idp_client_id: the client_id used for the exchange (for Apple the id_token audience, i.e. the bundle ID; for Google the web client ID); revocation must use the same one.
--   Deleted with the account (cascade); moved into idp_revocations before deletion.
-- idp_nonces: nonces issued by this server, stored as SHA-256 only; deleted on use, expire in 10 minutes, and the scheduled cleanup deletes expired ones. Unrelated to accounts.
-- idp_revocations: refresh tokens (encrypted) awaiting revocation after account deletion, without account id; deleted once revoked, or after 7 days if still failing.
ALTER TABLE account_identities ADD COLUMN idp_refresh_enc text;
ALTER TABLE account_identities ADD COLUMN idp_client_id text;
ALTER TABLE account_identities ADD CONSTRAINT account_identities_idp_refresh_pair CHECK ((idp_refresh_enc IS NULL) = (idp_client_id IS NULL));

CREATE TABLE idp_nonces (
  nonce_hash    text PRIMARY KEY,
  expires_at_ms bigint NOT NULL
);
CREATE INDEX idp_nonces_expires ON idp_nonces (expires_at_ms);

CREATE TABLE idp_revocations (
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL CHECK (provider IN ('apple', 'google')),
  client_id     text NOT NULL,
  token_enc     text NOT NULL,
  attempts      integer NOT NULL DEFAULT 0,
  next_at_ms    bigint NOT NULL,
  created_at_ms bigint NOT NULL
);
CREATE INDEX idp_revocations_next ON idp_revocations (next_at_ms);
