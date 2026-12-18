-- 002: overall caps, trial period, Live Activity token registration (README sections 1, 4 and 5).

-- Trial period: for the first TRIAL_DAYS days a newly registered server has a daily limit of TRIAL_DAILY_LIMIT; it only gets 10,000 after the relay admin clears it (trial_cleared) or the period ends
ALTER TABLE servers ADD COLUMN trial_cleared boolean NOT NULL DEFAULT false;

-- Live Activity tokens: like regular push tokens, they must first be registered under this server's random device id before a push is allowed.
-- start: the start token; update: the update token. Only the latest of each is kept.
CREATE TABLE la_tokens (
  server_id      text NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  rid            text NOT NULL,
  slot           text NOT NULL CHECK (slot IN ('start', 'update')),
  env            text NOT NULL CHECK (env IN ('sandbox', 'production')),
  token          text NOT NULL,
  updated_at_ms  bigint NOT NULL,
  PRIMARY KEY (server_id, rid, slot)
);

-- Global count: tokens = total rows in devices and la_tokens (incremented with a conditional write on new registration, decremented by a trigger on delete)
CREATE TABLE totals (
  name   text PRIMARY KEY,
  value  bigint NOT NULL
);
INSERT INTO totals (name, value) VALUES ('tokens', (SELECT count(*) FROM devices));

CREATE FUNCTION totals_tokens_dec() RETURNS trigger AS $$
BEGIN
  UPDATE totals SET value = value - (SELECT count(*) FROM gone) WHERE name = 'tokens';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER devices_totals AFTER DELETE ON devices REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION totals_tokens_dec();
CREATE TRIGGER la_tokens_totals AFTER DELETE ON la_tokens REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION totals_tokens_dec();

-- Per UTC day across all servers: how many were sent and how many blocked (kept for 7 days)
CREATE TABLE global_daily (
  day       text PRIMARY KEY,
  count     integer NOT NULL,
  rejected  integer NOT NULL DEFAULT 0
);

-- Alert de-duplication: the same key (e.g. global-daily-80:2026-11-11) is reported only once (kept for 8 days)
CREATE TABLE alerts_sent (
  key         text PRIMARY KEY,
  sent_at_ms  bigint NOT NULL
);
