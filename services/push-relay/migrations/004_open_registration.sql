-- 004: usable right after registration (README 4.2).
-- Removes "waiting for approval" (pending): a server is active as soon as it registers, and an unapproved one gets a small quota (UNAPPROVED_DAILY_LIMIT per day,
-- at most UNAPPROVED_TOKEN_CAP tokens); only after approval (approved) does it get 10,000 per day. Rows that were pending become active (they have no tokens,
-- take no global token quota; once active, registering tokens takes quota as usual).
UPDATE servers SET status = 'active' WHERE status = 'pending';
ALTER TABLE servers DROP CONSTRAINT servers_status_check;
ALTER TABLE servers ADD CONSTRAINT servers_status_check CHECK (status IN ('active', 'blocked'));
