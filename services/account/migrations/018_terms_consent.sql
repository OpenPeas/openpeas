-- 018: record which version of the terms of service was accepted at sign-up.
-- Numbering skips the used 013-017 (and the admin console's 050-052).
-- terms_version: the terms version number (integer 1 to 10000) the app sends in requests that create an account; it increases with each /legal/terms revision.
-- terms_accepted_at_ms: the moment the account was created (ms). Both columns are written only on account creation; old accounts are not backfilled and stay empty (the accepted version is unknown).
ALTER TABLE accounts ADD COLUMN terms_version integer CHECK (terms_version BETWEEN 1 AND 10000);
ALTER TABLE accounts ADD COLUMN terms_accepted_at_ms bigint;
ALTER TABLE accounts ADD CONSTRAINT accounts_terms_pair CHECK ((terms_version IS NULL) = (terms_accepted_at_ms IS NULL));
