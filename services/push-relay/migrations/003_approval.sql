-- 003: registration needs approval, token count per server, global quota covers only unapproved servers (README sections 4.2 and 5).
-- status gains a pending value: registered but not yet approved by the relay admin (in approval mode all new registrations are pending and cannot register tokens or push).
ALTER TABLE servers DROP CONSTRAINT servers_status_check;
ALTER TABLE servers ADD CONSTRAINT servers_status_check CHECK (status IN ('pending', 'active', 'blocked'));
-- Whether approved (formerly trial_cleared). Approved servers are not subject to the global quota; the daily limit is 10,000 (or the individually adjusted value)
ALTER TABLE servers RENAME COLUMN trial_cleared TO approved;
-- How many tokens this server stores (devices + la_tokens): the application adds one on new registration, a trigger subtracts on delete
ALTER TABLE servers ADD COLUMN tokens integer NOT NULL DEFAULT 0;
UPDATE servers s SET tokens = (SELECT count(*) FROM devices d WHERE d.server_id = s.id) + (SELECT count(*) FROM la_tokens l WHERE l.server_id = s.id);
-- totals.tokens now counts only tokens of "unapproved, non-blocked" servers (the global quota covers only them)
UPDATE totals SET value = (SELECT coalesce(sum(tokens), 0) FROM servers WHERE NOT approved AND status = 'active') WHERE name = 'tokens';

CREATE OR REPLACE FUNCTION totals_tokens_dec() RETURNS trigger AS $$
BEGIN
  -- If the server row is already deleted (deleting a server also deletes its tokens), its quota was returned before the server was deleted (src/admin.ts); if it cannot be found here, do not subtract
  UPDATE totals SET value = value - (
    SELECT count(*) FROM gone g JOIN servers s ON s.id = g.server_id WHERE NOT s.approved AND s.status = 'active'
  ) WHERE name = 'tokens';
  UPDATE servers s SET tokens = s.tokens - c.n
    FROM (SELECT server_id, count(*) AS n FROM gone GROUP BY server_id) c WHERE s.id = c.server_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
