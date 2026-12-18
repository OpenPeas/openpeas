-- 013: de-duplication records for "quota almost used up" pushes (BE-31).
-- A given quota is pushed only once before it resets. One row per account + quota kind: the reset time the computer reported at the last push.
-- While the recorded reset time has not passed, no more pushes; once it has, the next push overwrites it. At most two rows per account, so no scheduled cleanup is needed.
-- Does not store percentages, projects or computers. Deleted with the account.
CREATE TABLE push_quota_alerts (
  account_id    text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  quota         text NOT NULL CHECK (quota IN ('5h', '7d')),
  resets_at_ms  bigint NOT NULL,         -- reset time reported by the computer at the last push
  sent_at_ms    bigint NOT NULL,         -- time of the last push, used to enforce at least 1 hour between two pushes for the same quota
  PRIMARY KEY (account_id, quota)
);
