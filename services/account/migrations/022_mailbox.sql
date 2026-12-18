-- 022: the mailbox between people (clone and contacts S2; architecture-people.md section 3, protocol-people.md sections 2 and 8).
-- Uses only tables that exist from 001-021. All deleted with the account (ON DELETE CASCADE, architecture 15.6).
--
-- mailbox_counters: one row per receiving account, for numbering. Numbers are issued with UPDATE ... RETURNING in the same transaction (row lock),
--   so numbers for one receiving account are strictly increasing with no gaps (the V1 pitfall: with an auto-increment sequence, concurrent commit order and numbers do not line up and gaps appear).
-- mailbox_items: one item under a receiving account (seq is that account's own number). The server sees only these columns (the table in section 0.3):
--   who sent it (account, device), kind (4 kinds), push category, size, time. The content is in mailbox_copies: one envelope (ciphertext) per receiving device.
--   from_account is deleted with the sending account (on deletion, "sent by me to others and not yet fetched" are deleted too, 15.6).
--   to_account: whom this was originally sent to (when I send to someone, a copy is kept under my own account with to_account set to the recipient; recall and de-duplication look it up by this).
--   copies_total: how many devices had a copy when stored; at cleanup, "confirmed by at least one" = fewer copies remain than this (3.5).
--   (from_account, msg_id) is unique within one account: resending the same message is not stored again and returns the original seq (3.9).
-- mailbox_copies: one envelope per receiving device (JSON sealed by the sending device for this device, stored as is, never opened). Deleted once the device confirms receipt.
-- mailbox_cursors: how far each device has confirmed (acked_seq).
-- people_daily: counts per UTC date (the table in 3.8). bucket: msg (chat + ask for a pair), contact (contact for a pair),
--   total (total sent by one account, with peer_account set to '*'). On account deletion, rows where peer_account is this account are deleted separately (accounts/routes.ts).
-- blob_grants: which file I uploaded another account may fetch (3.7). One row per mailbox item (under the other account) that references the file;
--   seq has no foreign key: after they fetch and the item is deleted, the grant remains so they can download later (deleted together when the file expires, see mailbox.ts).
-- mailbox_sent: ids of messages already sent (for de-duplication, 3.9). After the recipient fetches and the item is deleted the sender may still resend (the 200 was not received);
--   this lets it return the original seq without storing or counting again. Kept 30 days (scheduled cleanup deletes), deleted with the sending account; on recipient account deletion deleted separately (accounts/routes.ts).
-- notify_tokens: dedicated "fetch one item only" tokens for the notification extension (11.1, 5.1); only a keyed hash is stored; bound to one phone, 30 days.
-- devices.removed_ms: when this device was removed from the account (4.3 step 7: if the new list has not arrived within 10 minutes, this account pauses sending person-to-person messages).
--   Recorded on the devices table (it also applies to devices removed after signing out first, or whose contact registration was already revoked); scheduled cleanup clears it after one day (cleared counts the same as "removed long ago"),
--   so removed device rows keep nothing extra long term; cleared together with the other columns on account deletion.
CREATE TABLE mailbox_counters (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  next_seq bigint NOT NULL DEFAULT 0 CHECK (next_seq >= 0)
);

CREATE TABLE mailbox_items (
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  seq bigint NOT NULL CHECK (seq >= 1),
  msg_id text NOT NULL CHECK (msg_id ~ '^m_[a-f0-9]{24}$'),
  from_account text REFERENCES accounts(id) ON DELETE CASCADE,
  from_device text NOT NULL,
  to_account text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('chat', 'ask', 'contact', 'self')),
  sealed_by text NOT NULL DEFAULT 'e2e' CHECK (sealed_by IN ('e2e', 'server')),
  push_class text NOT NULL DEFAULT 'none',
  size integer NOT NULL CHECK (size >= 0),
  copies_total integer NOT NULL CHECK (copies_total >= 0),
  server_ms bigint NOT NULL,
  expires_ms bigint NOT NULL,
  PRIMARY KEY (account_id, seq),
  UNIQUE (account_id, from_account, msg_id)
);
CREATE INDEX mailbox_items_from ON mailbox_items (from_account, msg_id);
CREATE INDEX mailbox_items_server_ms ON mailbox_items (server_ms);

CREATE TABLE mailbox_copies (
  account_id text NOT NULL,
  seq bigint NOT NULL,
  device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) <= 65536),
  PRIMARY KEY (account_id, seq, device_id),
  FOREIGN KEY (account_id, seq) REFERENCES mailbox_items(account_id, seq) ON DELETE CASCADE
);
CREATE INDEX mailbox_copies_device ON mailbox_copies (device_id, account_id, seq);

CREATE TABLE mailbox_cursors (
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  acked_seq bigint NOT NULL DEFAULT 0,
  updated_ms bigint NOT NULL,
  PRIMARY KEY (account_id, device_id)
);

CREATE TABLE people_daily (
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  peer_account text NOT NULL,
  day text NOT NULL CHECK (day ~ '^\d{4}-\d{2}-\d{2}$'),
  bucket text NOT NULL CHECK (bucket IN ('msg', 'contact', 'total')),
  sent_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, peer_account, day, bucket)
);
CREATE INDEX people_daily_peer ON people_daily (peer_account);
CREATE INDEX people_daily_day ON people_daily (day);

CREATE TABLE blob_grants (
  blob_id text NOT NULL REFERENCES blobs(blob_id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  granted_ms bigint NOT NULL,
  PRIMARY KEY (blob_id, account_id, seq)
);
CREATE INDEX blob_grants_item ON blob_grants (account_id, seq);

CREATE TABLE mailbox_sent (
  from_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  msg_id text NOT NULL,
  to_account text NOT NULL,
  seq bigint NOT NULL,
  server_ms bigint NOT NULL,
  -- recall is allowed only for chat (recalling an ask would desync the task state); after the recipient fetches and the item is deleted, recall still finds the other side's number and file grants through this row
  kind text NOT NULL CHECK (kind IN ('chat', 'ask', 'contact', 'self')),
  PRIMARY KEY (from_account, msg_id)
);
CREATE INDEX mailbox_sent_to ON mailbox_sent (to_account);
CREATE INDEX mailbox_sent_server_ms ON mailbox_sent (server_ms);

CREATE TABLE notify_tokens (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_ms bigint NOT NULL,
  expires_ms bigint NOT NULL
);
CREATE INDEX notify_tokens_device ON notify_tokens (device_id);

ALTER TABLE devices ADD COLUMN removed_ms bigint;
