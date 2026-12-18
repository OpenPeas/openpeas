-- 032: the name and small avatar the sender attaches to a contact request (architecture-people.md 2.3).
-- card_enc: JSON {name, avatar_jpeg_b64?}, encrypted with the server key like the note, and opened only for the recipient on their request card.
--   Supplied by the sender; the server does not look up their profile and does not respond differently depending on whether the recipient exists.
-- Cleared as soon as the request leaves pending (accepted, rejected, expired, voided by block): done with a trigger so every path that changes the status clears it, including old code still running during a deploy.
-- After 30 days the scheduled cleanup marks it expired (people/sweep.ts); deleted with the account (cascades in both directions). Nullable: old data and requests sent by old phone versions have none.
ALTER TABLE contact_requests ADD COLUMN card_enc text;

CREATE FUNCTION contact_requests_drop_card() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state <> 'pending' THEN
    NEW.card_enc := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER contact_requests_card_gone BEFORE INSERT OR UPDATE ON contact_requests
  FOR EACH ROW EXECUTE FUNCTION contact_requests_drop_card();
