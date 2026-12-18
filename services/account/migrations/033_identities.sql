-- 033: foundation of the unified ID (docs/architecture-identity.md sections 2 and 3).
--
-- people_identities: one identity record per account that has an account key.
--   person_id: hash of the first identity record (ps_ plus 32 base32 chars), never changes, used to identify a person externally; the account id a_... is used only inside this server.
--   records: the identity records chained together (JSON array, in order), as sent by the client and verified by the server; append-only, never changed or deleted.
--   home: "which server I am on now" signed by the person's device; only a larger version is accepted.
CREATE TABLE people_identities (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  person_id text NOT NULL UNIQUE CHECK (person_id ~ '^ps_[a-z2-7]{32}$'),
  records text NOT NULL CHECK (char_length(records) <= 65536),
  home text NOT NULL CHECK (char_length(home) <= 4096),
  created_ms bigint NOT NULL,
  updated_ms bigint NOT NULL
);
