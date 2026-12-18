-- 060: email.
-- Numbering starts at 060: 013-018 and 050-052 are used, skipped to avoid clashes.
--
-- accounts.mail_lang: the language this account receives mail in (used for sign-in alert mail; code mail uses the language of that request).
--   Written from the request's Accept-Language when the account is created, when the right code is submitted, and on email-password sign-in; one of six, others are not accepted. English is sent when empty.
-- mail_suppressions: addresses we no longer mail. The key is a keyed email hash (same kind as account_identities.email_hash); the plaintext email is not stored.
--   Hard bounces (SES Permanent bounce) and complaints (Complaint) come in; rows are only added, never auto-deleted (the address itself is bad, or the recipient clearly does not want our mail).
--   Unrelated to accounts; not deleted when an account is deleted.
ALTER TABLE accounts ADD COLUMN mail_lang text CHECK (mail_lang IN ('zh-CN', 'en', 'ja', 'ko', 'fr', 'es'));

CREATE TABLE mail_suppressions (
  email_hash    text PRIMARY KEY,
  reason        text NOT NULL CHECK (reason IN ('bounce', 'complaint')),
  created_at_ms bigint NOT NULL
);
