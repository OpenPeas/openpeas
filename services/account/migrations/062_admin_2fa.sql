-- 062: two-step verification (TOTP) for the admin console, and lockout on wrong attempts per "username + IP".
-- admins.totp_secret_enc: the bound secret (20 bytes, encrypted with DATA_KEY); totp_pending_enc: the secret being bound, whose first code has not been entered correctly yet.
-- admins.totp_last_step: the last time step used (30-second steps); a code from the same step cannot be used twice.
-- admins.failed_count, locked_until_ms count only wrong two-step codes from this version on (the password must already be right to get here); wrong passwords are recorded in admin_login_fails instead.
-- admin_sessions.stage: password = password correct but two-step not passed yet (5 minutes, can call only the two-step API); full = a proper session.
-- admin_recovery_codes: recovery codes stored only as SHA-256, with the time used.
-- admin_login_fails: consecutive wrong passwords, locked separately per admin and source IP (5 consecutive failures from one IP lock that IP for 15 minutes); other IPs are unaffected.
ALTER TABLE admins ADD COLUMN totp_secret_enc text;
ALTER TABLE admins ADD COLUMN totp_pending_enc text;
ALTER TABLE admins ADD COLUMN totp_last_step bigint;
ALTER TABLE admins ADD COLUMN totp_enabled_at_ms bigint;
ALTER TABLE admin_sessions ADD COLUMN stage text NOT NULL DEFAULT 'full' CHECK (stage IN ('password', 'full'));

CREATE TABLE admin_recovery_codes (
  admin_id   text NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at_ms bigint,
  PRIMARY KEY (admin_id, code_hash)
);

CREATE TABLE admin_login_fails (
  admin_id        text NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  ip              text NOT NULL,
  failed_count    integer NOT NULL,
  locked_until_ms bigint,
  last_try_ms     bigint NOT NULL,
  PRIMARY KEY (admin_id, ip)
);
