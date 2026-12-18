-- 011: the wrong-password counter records the time of the latest attempt (BE-47:
-- it also resets after 7 days without any attempt). Only pwfail-email: rows write this column; other keys stay empty.
-- Existing pwfail-email: rows are backfilled with the migration time: the 7 days count from then, erring toward resetting late rather than early.
ALTER TABLE rate_counters ADD COLUMN last_try_ms bigint;
UPDATE rate_counters SET last_try_ms = (extract(epoch FROM clock_timestamp()) * 1000)::bigint
  WHERE left(key, length('pwfail-email:')) = 'pwfail-email:';
