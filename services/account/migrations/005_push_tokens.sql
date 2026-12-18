-- 005: the phone's push tokens.
-- Stores only device id, platform, token and language (push text is written in the phone's language); never message content. Deleted when the device leaves the account.
CREATE TABLE push_tokens (
  device_id      text PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  platform       text NOT NULL,          -- ios、android
  token          text NOT NULL,
  env            text NOT NULL,          -- APNs: sandbox (dev build) or production; Android uses fcm
  lang           text NOT NULL,          -- zh-CN、en、ja、ko
  updated_at_ms  bigint NOT NULL
);
