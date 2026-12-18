-- Pre-launch security self-check, L2 second round.
-- clone_daily.stranger_msgs: how many messages visitors who are not the owner's contacts exchanged in total during a day (they may use at most 60% of the daily total; contacts' messages do not count).
ALTER TABLE clone_daily ADD COLUMN stranger_msgs integer NOT NULL DEFAULT 0;
-- reports.same_key: keyed hash of who reported what; the same person reporting the same item counts once per day. Not set for signed-out reporters.
ALTER TABLE reports ADD COLUMN same_key text;
CREATE INDEX reports_same_key ON reports (same_key, created_ms) WHERE same_key IS NOT NULL;
