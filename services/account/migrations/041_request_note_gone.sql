-- 041: the note written when adding someone is cleared as soon as the request leaves pending, like the name and small avatar (G3; architecture-people.md 2.3).
-- It used to stay 30 days with the request after handling, though nothing uses it any more: the line to say after approval has its own copy in the conversation.
-- Same trigger as 032 with the function replaced so both are cleared; old requests already handled are cleared too.
CREATE OR REPLACE FUNCTION contact_requests_drop_card() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state <> 'pending' THEN
    NEW.card_enc := NULL;
    NEW.note_enc := NULL;
  END IF;
  RETURN NEW;
END $$;
UPDATE contact_requests SET note_enc = NULL WHERE state <> 'pending' AND note_enc IS NOT NULL;
