-- 066: phone and computer do not ring twice (contacts on Mac).
-- All deleted with the account (ON DELETE CASCADE). Only the latest value is kept, no history; content is never stored.
--
-- pc_presence.hold_push: this computer's latest online report said "someone is at the computer, don't push the phone yet". An old computer does not send it = false.
--   If any computer in the account has hold_push true and reported within 90 seconds, the four kinds of contact push are not sent yet and are recorded in people_push_held.
-- people_push_held: pushes held back. Holds only the account, mailbox number (none for contact_request), push kind, the number of the related task (ask_ref, empty if none),
--   the sender (several messages from the same person are merged into one when pushed later; set to NULL if the sender deletes their account), which phones to push to, and when it was held. No content. Kept at most 24 hours.
-- people_push_seen: how far this account's devices say they have seen (mailbox number, only the largest kept); numbers not above it are not pushed later.
ALTER TABLE pc_presence ADD COLUMN hold_push boolean NOT NULL DEFAULT false;

CREATE TABLE people_push_held (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  seq bigint,
  kind text NOT NULL CHECK (kind IN ('people_msg', 'people_decide', 'people_event', 'contact_request')),
  ask_ref text CHECK (ask_ref ~ '^[a-f0-9]{32}$'),
  from_account text REFERENCES accounts(id) ON DELETE SET NULL,
  arg_v text CHECK (arg_v IN ('accepted')),
  device_ids text[] NOT NULL,
  held_ms bigint NOT NULL
);
CREATE INDEX people_push_held_account ON people_push_held (account_id);
CREATE INDEX people_push_held_time ON people_push_held (held_ms);

CREATE TABLE people_push_seen (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  upto_seq bigint NOT NULL,
  updated_ms bigint NOT NULL
);
