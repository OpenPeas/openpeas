-- 063: the dashboard's three daily totals, and admin verification of who sent a message.
-- daily_stats: one row per UTC day with just three numbers, no account. pushes is incremented when a push is sent; pairings and active_accounts are written each round of the scheduled cleanup with today's computed number. Kept 90 days.
-- account_verifications: the verification code an admin mailed to an account's email (stored as SHA-256 only), the time it was verified and the admin. Deleted with the account (cascade).
CREATE TABLE daily_stats (
  day             date PRIMARY KEY,
  pairings        integer NOT NULL DEFAULT 0,
  active_accounts integer NOT NULL DEFAULT 0,
  pushes          bigint NOT NULL DEFAULT 0,
  updated_at_ms   bigint NOT NULL
);

CREATE TABLE account_verifications (
  account_id     text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  code_hash      text,
  attempts       integer NOT NULL DEFAULT 0,
  sent_at_ms     bigint NOT NULL,
  expires_at_ms  bigint NOT NULL,
  verified_at_ms bigint,
  verified_by    text
);
