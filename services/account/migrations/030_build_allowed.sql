-- 030: the owner's nod to let this person build once more (clone and contacts C5c; api-account.md 2.17).
-- One row per owner and visitor pair. allowed: the total number they may build up to, not per day; only useful if larger than the owner's "total per person" setting, and if the owner later sets a higher limit that one wins.
-- client_id: id of the card on the computer that waited for the nod, so a resend of the same nod after a dropped connection does not grant extra.
CREATE TABLE clone_build_allowed (
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  allowed integer NOT NULL CHECK (allowed >= 0),
  client_id text NOT NULL,
  updated_ms bigint NOT NULL,
  PRIMARY KEY (owner_account, visitor_account)
);
CREATE INDEX clone_build_allowed_visitor ON clone_build_allowed (visitor_account);
