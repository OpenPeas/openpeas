-- 014: push tokens for the Dynamic Island and Lock Screen live activity (BE-68).
-- One row per phone: the token that starts the island (push-to-start) and the update token of the activity already started; only the latest of each is kept.
-- Stores only tokens and the few items needed to send pushes (APNs environment, language for alert text, this phone's plaintext switch), never any content:
-- the summary sent by the computer lives only in memory. Deleted when the device leaves the account, the account is deleted, or APNs says the token is invalid.
CREATE TABLE live_activity_tokens (
  device_id      text PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  start_token    text,                   -- start token, may be empty
  update_token   text,                   -- update token, may be empty
  activity       text,                   -- activity id the update token belongs to
  env            text NOT NULL CHECK (env IN ('sandbox', 'production')),
  lang           text NOT NULL,
  plain          boolean NOT NULL,       -- this phone's "show task name and command" switch
  updated_at_ms  bigint NOT NULL
);
