-- 006: a new-device request carries the sign-in method used this time.
-- Needed by the notification pushed to existing devices and the approval sheet. The value is taken by the server from this sign-in's session (see 007), never trusted from the client; sessions from before the migration have none and stay empty.
ALTER TABLE approvals ADD COLUMN login_method text;
