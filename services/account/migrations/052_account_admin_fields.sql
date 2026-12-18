-- 052: account status and per-account device limits (BE-55, BE-53).
-- status: active / disabled (disabled by an admin). The effect of disabling is implemented on the user API side (BE-53); only the columns are added here.
-- max_pcs, max_phones: empty = default 5 (MAX_PCS, MAX_PHONES in pairings/service.ts).
ALTER TABLE accounts ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'));
ALTER TABLE accounts ADD COLUMN disabled_at_ms bigint;
ALTER TABLE accounts ADD COLUMN disabled_note text CHECK (char_length(disabled_note) <= 200);
ALTER TABLE accounts ADD COLUMN max_pcs integer CHECK (max_pcs BETWEEN 1 AND 50);
ALTER TABLE accounts ADD COLUMN max_phones integer CHECK (max_phones BETWEEN 1 AND 50);
CREATE INDEX accounts_created ON accounts (created_at_ms, id);
