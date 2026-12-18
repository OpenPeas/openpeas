-- 024: reports (clone and contacts S1; architecture-people.md 13.4).
-- Numbering follows architecture 15.2: 022 and 023 are reserved for S2 (mailbox, claims), 025 onward for S6a and S6b. Uses only tables that exist from 001-018 (see the note at the top of 019).
--
-- Reporter and reported account ids have **no foreign key**: they are not deleted early on account deletion (needed for handling abuse) but after 90 days (REPORT_KEEP_MS in sweep.ts).
-- This is stated in the privacy policy (architecture 15.6, last line). The email in the admin mailbox is not managed by the server.
-- context: where it came from (thread / ask_id / page_id), ids only.
-- attached_enc: the messages the user chose to attach (plaintext after the client decrypts them), stored encrypted by the server with DATA_KEY (vaultEncrypt).
-- note_enc: the sentence written when the reason "none of these, write my own" is chosen, also stored encrypted.
CREATE TABLE reports (
  id text PRIMARY KEY,
  reporter_account text NOT NULL,
  target_account text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('harassment', 'scam', 'impersonation', 'inappropriate', 'other')),
  context text NOT NULL DEFAULT '{}' CHECK (char_length(context) <= 1024),
  note_enc text,
  attached_enc text,
  mailed boolean NOT NULL DEFAULT false,
  created_ms bigint NOT NULL
);
CREATE INDEX reports_created ON reports (created_ms);
