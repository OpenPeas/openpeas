-- 010: email sign-in becomes email plus password.
-- Only the row with provider = 'email' has a password. Stores the scrypt result (scrypt$15$8$1$salt$hash), never the plaintext.
-- Email logins created earlier with a code have no password (NULL); "forgot password" sets one.
ALTER TABLE account_identities ADD COLUMN password_hash text;
ALTER TABLE account_identities ADD CONSTRAINT account_identities_password_email_only CHECK (password_hash IS NULL OR provider = 'email');
