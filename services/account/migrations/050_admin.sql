-- 050: admins, console sessions, admin action log (BE-50).
-- Admins are not product accounts: fully separate from accounts and sessions, and can be created, reset and deleted only from the command line (src/admin/cli.ts).
-- Columns on accounts such as status and per-account limits are added when suspension and limit changes are built (from migration 051).

CREATE TABLE admins (
  id               text PRIMARY KEY,                  -- adm_ + 24 hex characters
  username         text NOT NULL UNIQUE,
  password_hash    text NOT NULL,                     -- scrypt, same scheme as user passwords (auth/password.ts)
  failed_count     integer NOT NULL DEFAULT 0,
  locked_until_ms  bigint,
  last_login_at_ms bigint,
  created_at_ms    bigint NOT NULL
);

-- Console sessions: tokens stored as hashes only. Deleted together with the admin.
CREATE TABLE admin_sessions (
  token_hash      text PRIMARY KEY,
  admin_id        text NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at_ms   bigint NOT NULL,
  last_used_at_ms bigint NOT NULL,
  expires_at_ms   bigint NOT NULL
);
CREATE INDEX admin_sessions_admin ON admin_sessions (admin_id);

-- Admin action log: append-only. Records the username rather than the id (so who it was is visible even after the admin is deleted); the command line records 'cli'.
-- Accounts are recorded by id only, not email; detail never holds emails, tokens or passwords.
-- Update and delete permissions are withdrawn in BE-54 (the database account gets only INSERT and SELECT).
CREATE TABLE admin_audit (
  id          bigserial PRIMARY KEY,
  admin_name  text NOT NULL,
  action      text NOT NULL,
  account_id  text,
  device_id   text,
  detail      jsonb,
  ip          text,
  at_ms       bigint NOT NULL
);
CREATE INDEX admin_audit_account ON admin_audit (account_id, at_ms);
CREATE INDEX admin_audit_at ON admin_audit (at_ms);
