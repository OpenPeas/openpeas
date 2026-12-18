-- 015: devices the push relay must be told to delete (BE-33).
-- The relay stores only a random device id and push token, deleted on unpairing. Local push tokens (push_tokens) are deleted in several paths
-- (phone turns off notifications, device removed, account deleted, APNs or the relay says the token is invalid, and later the admin console), so a trigger is used:
-- whenever a push_tokens row is deleted, the device id is recorded in this table and the account service immediately asks the relay to delete it (DELETE /v1/devices/{random id});
-- if the relay is unreachable the row stays and is retried on a schedule. If the device registered a token again by retry time (notifications turned off then on), nothing is deleted and the row is just crossed out.
-- Recorded even when no relay is configured; the scheduled cleanup simply crosses it out. Stores only the device id and the time recorded.
-- Every recording (including a second token deletion for the same device) gets a new seq: when deleting at the relay or crossing the row out, only the occurrence that was read is crossed out;
-- if it was recorded again meanwhile (e.g. removing a phone deletes the push token first, then the live activity token during processing) the row stays for the next round.
CREATE SEQUENCE push_relay_forget_seq;
CREATE TABLE push_relay_forget (
  device_id      text PRIMARY KEY,       -- no foreign key: the relay must still be told to delete even after the device record is gone
  queued_at_ms   bigint NOT NULL,        -- time of the last recording
  seq            bigint NOT NULL         -- sequence number of the last recording
);

CREATE FUNCTION push_relay_forget_queue() RETURNS trigger AS $$
BEGIN
  INSERT INTO push_relay_forget (device_id, queued_at_ms, seq)
  VALUES (OLD.device_id, (extract(epoch FROM clock_timestamp()) * 1000)::bigint, nextval('push_relay_forget_seq'))
  ON CONFLICT (device_id) DO UPDATE SET queued_at_ms = EXCLUDED.queued_at_ms, seq = EXCLUDED.seq;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER push_tokens_relay_forget AFTER DELETE ON push_tokens
  FOR EACH ROW EXECUTE FUNCTION push_relay_forget_queue();
