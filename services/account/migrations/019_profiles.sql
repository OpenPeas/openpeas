-- 019: account profiles (clone and contacts S1; architecture-people.md section 1).
-- Numbered after 018. Note: a fresh database runs files in name order, so 019-024 run before 050-064; the production database already ran 050-064, so 019-024 run after them.
-- So these migrations use only tables and columns that exist from 001-018 (accounts, devices) and touch nothing added from 050 on, giving the same result in both orders (test/people-migrate.test.ts exercises both).
--
-- profile_sealed: the name and avatar shown to contacts; the server stores only ciphertext.
--   The plaintext {name, avatar_jpeg_b64, updated_at} is encrypted by the client with the account's profile key (AES-256-GCM); the profile key lives only on the person's and contacts' devices.
--   version only increases (changing name, avatar or profile key each adds one); ciphertext is base64, with the limit derived from the 96 KB request body (http-input.ts).
-- public_profiles: name, one-liner and avatar shown to strangers by people who turned on a clone address; plaintext (public anyway). The public name itself is in 025 (S6a).
-- Both tables are deleted with the account (ON DELETE CASCADE, architecture 15.6).
CREATE TABLE profile_sealed (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  ciphertext text NOT NULL CHECK (char_length(ciphertext) BETWEEN 1 AND 98304),
  updated_ms bigint NOT NULL
);

CREATE TABLE public_profiles (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 20),
  one_liner text CHECK (char_length(one_liner) <= 60),
  -- base64 of a JPEG, original <= 64 KB
  avatar_jpeg_b64 text CHECK (char_length(avatar_jpeg_b64) <= 87384),
  updated_ms bigint NOT NULL
);
