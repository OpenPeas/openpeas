-- 064: linking another sign-in method; suspension notes stay out of the action log.
-- email_challenges.link_account_id: which account the code sent for "link an email to the account" belongs to. Normal sign-up and forgot-password do not carry it;
--   one that carries it can be used only at /v1/account/link/email/verify, not to register or reset a password. Deleted with the account (cascade).
-- admin_audit: when an account was suspended the admin's note was stored verbatim in detail and kept after the account was deleted (the privacy policy says notes are kept until deletion).
--   From this version only {"has_note": true} is recorded; the note text lives only in accounts.disabled_note (deleted with the account); what was written here earlier is cleared.
--   admin_audit has an append-only trigger (051); here the table owner disables it temporarily and re-enables it, changing only the detail of this kind of record.
ALTER TABLE email_challenges ADD COLUMN link_account_id text REFERENCES accounts(id) ON DELETE CASCADE;

ALTER TABLE admin_audit DISABLE TRIGGER admin_audit_no_update_delete;
UPDATE admin_audit SET detail = '{"has_note": true}'::jsonb WHERE action = 'account.disabled' AND detail ? 'note';
ALTER TABLE admin_audit ENABLE TRIGGER admin_audit_no_update_delete;
