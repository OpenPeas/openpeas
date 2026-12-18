-- 012: the computer records the time of its latest code offer (BE-47).
-- Unbound computers are now deleted after 7 days without offering a code; codes are purged 24 hours after expiry, so a code alone cannot show whether one was offered within 7 days.
-- Written on every successful POST /v1/pc-offers. Existing unbound computers are backfilled with the migration time: the 7 days count from then, erring toward deleting late rather than early.
ALTER TABLE devices ADD COLUMN last_offer_ms bigint;
UPDATE devices SET last_offer_ms = (extract(epoch FROM clock_timestamp()) * 1000)::bigint
  WHERE kind = 'pc' AND status = 'unbound';
