-- 029: email notifications for web visitors (clone and contacts S6a; architecture-people.md 11.4). 028 is reserved for S6b (made pages).
--
-- web_mail_queue: emails to send and not yet sent. "replied to you" mails from the same owner to the same visitor merge into one row (count says how many);
--   "the owner sent a notice to people who visited" also merges into one row; the others (approved, accepted, unable to accept) get one row each, with ref being the id of that card.
--   tries, next_ms: how many times this mail failed on its own (address rejects it, card cannot be opened) and when to retry; once the limit is reached it is no longer sent, so it does not delay other mail.
--   Mail never carries chat content (requirement 16.18 item 35, people-notify.md section 5), so none is stored here either.
-- web_mail_sent: when the last "replied to you" mail for this pair was sent (at most one per hour, notices count too); last_broadcast_ms: the last notice mail (at most one per pair per 7 days).
-- web_mail_optouts: visitor unsubscribes. owner_account empty = unsubscribed from all CouchShip notification mail.
CREATE TABLE web_mail_queue (
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reply', 'request', 'ask_accepted', 'ask_declined', 'broadcast')),
  ref text NOT NULL DEFAULT '',
  first_ms bigint NOT NULL,
  count integer NOT NULL DEFAULT 1,
  tries integer NOT NULL DEFAULT 0,
  next_ms bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (visitor_account, owner_account, kind, ref)
);
CREATE INDEX web_mail_queue_owner ON web_mail_queue (owner_account);
CREATE INDEX web_mail_queue_first ON web_mail_queue (first_ms);

CREATE TABLE web_mail_sent (
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  last_ms bigint NOT NULL,
  last_broadcast_ms bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (visitor_account, owner_account)
);
CREATE INDEX web_mail_sent_owner ON web_mail_sent (owner_account);

CREATE TABLE web_mail_optouts (
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_account text REFERENCES accounts(id) ON DELETE CASCADE,
  created_ms bigint NOT NULL
);
CREATE UNIQUE INDEX web_mail_optouts_one ON web_mail_optouts (visitor_account, COALESCE(owner_account, ''));
CREATE INDEX web_mail_optouts_owner ON web_mail_optouts (owner_account);
