-- 007: a session records which method was used to sign in.
-- While a new phone waits for approval, the sign-in method shown in the notification and approval sheet pushed to existing devices is taken by the server from the session, not from the client;
-- this notification guards against account theft, and a thief could claim any method the user commonly uses. approvals.login_method from 006 is now written here. Kept when a refresh token is used.
ALTER TABLE sessions ADD COLUMN provider text;
