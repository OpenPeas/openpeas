-- 017: when an account is deleted, device rows keep only id and status.
-- The device row stays as a revocation record (the same id cannot rejoin an account), but public keys, name, platform, last-seen and code-offer time are cleared.
-- Name and both public keys used to be NOT NULL; they may now be NULL, and only revoked devices may have NULLs, enforced in the database.
ALTER TABLE devices ALTER COLUMN label DROP NOT NULL;
ALTER TABLE devices ALTER COLUMN sign_public_key DROP NOT NULL;
ALTER TABLE devices ALTER COLUMN agree_public_key DROP NOT NULL;
ALTER TABLE devices ADD CONSTRAINT devices_cleared_only_revoked CHECK (
  status = 'revoked' OR (label IS NOT NULL AND sign_public_key IS NOT NULL AND agree_public_key IS NOT NULL)
);
-- Also clean up device rows left by earlier account deletions: revoked and not attached to any account (only account deletion leaves these;
-- removing a device keeps the account link, and an unbound computer has status unbound).
UPDATE devices SET label = NULL, platform = NULL, sign_public_key = NULL, agree_public_key = NULL,
  last_seen_ms = NULL, last_offer_ms = NULL, cred_expires_ms = NULL, session_family = NULL
  WHERE status = 'revoked' AND account_id IS NULL;
