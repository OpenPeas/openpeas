-- 026: the small part of the clone kept on the server (clone and contacts S6a; architecture-people.md 9.2, 14.3, 14.4).
-- Holds only the numbers and switches the server uses to block; what can be discussed, profile, tone and memory live only on the owner's computer.
--
-- clone_settings: one row per account, created on the first upload from the computer that wakes the clone (home_device_id).
--   An empty limit = unlimited. online is the owner's chosen "online"; whether it is really online also depends on that computer reporting online within 3 minutes (pc_presence).
--   online_since_ms: the moment of the latest switch from offline to online, empty when offline (the computer uses it: what visitors said while the owner was deliberately offline is not answered afterwards).
-- can_help, clone_name: the "I can help" lines on the web opening page and the clone's name (uploaded by the computer as set when the owner woke it, C5a).
-- contacts.quiet_by_clone: this person's notifications were turned down by the clone's home computer while the clone was handling them (notify = decisions), not the owner's own "mute notifications".
--   When that computer is off or asleep the clone is absent and the server rings for every message as usual; the owner's own mute is left alone (11.3).
-- clone_counters: one row per visitor per day (UTC date): messages chatted, things built, failed builds.
--   "total builds per person" is the sum of builds_total over all days, so rows with builds are not cleaned (src/web/sweep.ts).
-- clone_daily: daily totals over all visitors.
-- server_flags: operator master switches (written by deploy/aws/clone-policy.sh): clone_auto_reply = true | false,
--   clone_build = on | off | screenshot_only. If a row is missing, the environment variables CLONE_AUTO_REPLY and CLONE_BUILD apply.
CREATE TABLE clone_settings (
  account_id text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  home_device_id text REFERENCES devices(id) ON DELETE SET NULL,
  online boolean NOT NULL DEFAULT true,
  online_since_ms bigint,
  approval_required boolean NOT NULL DEFAULT true,
  visitor_daily_limit integer DEFAULT 50 CHECK (visitor_daily_limit >= 0),
  total_daily_limit integer DEFAULT 500 CHECK (total_daily_limit >= 0),
  build_per_visitor integer DEFAULT 3 CHECK (build_per_visitor >= 0),
  build_daily_limit integer DEFAULT 20 CHECK (build_daily_limit >= 0),
  builds_enabled_kinds text NOT NULL DEFAULT '' CHECK (char_length(builds_enabled_kinds) <= 200),
  accept_files boolean NOT NULL DEFAULT true,
  card_one_liner text CHECK (char_length(card_one_liner) <= 60),
  can_help text[] NOT NULL DEFAULT '{}',
  clone_name text NOT NULL DEFAULT '' CHECK (char_length(clone_name) <= 20),
  created_ms bigint NOT NULL,
  updated_ms bigint NOT NULL
);

CREATE TABLE clone_counters (
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  visitor_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day text NOT NULL CHECK (day ~ '^\d{4}-\d{2}-\d{2}$'),
  msgs integer NOT NULL DEFAULT 0,
  builds_total integer NOT NULL DEFAULT 0,
  failed_builds integer NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_account, visitor_account, day)
);
CREATE INDEX clone_counters_visitor ON clone_counters (visitor_account);
CREATE INDEX clone_counters_day ON clone_counters (day);

CREATE TABLE clone_daily (
  owner_account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day text NOT NULL CHECK (day ~ '^\d{4}-\d{2}-\d{2}$'),
  msgs integer NOT NULL DEFAULT 0,
  builds integer NOT NULL DEFAULT 0,
  failed_builds integer NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_account, day)
);
CREATE INDEX clone_daily_day ON clone_daily (day);

ALTER TABLE contacts ADD COLUMN quiet_by_clone boolean NOT NULL DEFAULT false;

CREATE TABLE server_flags (
  name text PRIMARY KEY,
  value text NOT NULL,
  updated_ms bigint NOT NULL,
  CONSTRAINT server_flags_known CHECK (
    (name = 'clone_auto_reply' AND value IN ('true', 'false'))
    OR (name = 'clone_build' AND value IN ('on', 'off', 'screenshot_only'))
  )
);
