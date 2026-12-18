// Tables of the phone's local DB people.db. Upgrade forward only: a new version only adds tables and columns and never changes the meaning of an old column (same rule as the protocol).
// The DB itself (op-sqlite + SQLCipher, DB key stored in the keychain) is wired in separately: this package installs no dependency, it fixes the tables and the upgrade framework first,
// and runs the upgrade test on Node's built-in SQLite (people/db/migrate.test.ts), to make sure the SQL really runs on SQLite.
export type Migration = { version: number; name: string; sql: string[] };

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'contacts-and-keys',
    sql: [
      // Contacts: name and avatar are the decrypted ones; nickname and tier sync only between my own devices (the server cannot see them)
      `CREATE TABLE contacts (
        account_id TEXT PRIMARY KEY,
        email TEXT,
        name TEXT,
        avatar_b64 TEXT,
        public_name TEXT,
        remark TEXT,
        tier TEXT NOT NULL DEFAULT 'self',
        notify TEXT NOT NULL DEFAULT 'all',
        reach TEXT NOT NULL DEFAULT 'ok',
        since_ms INTEGER NOT NULL,
        last_at_ms INTEGER,
        unread INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE profile_keys (
        account_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        profile_key TEXT NOT NULL,
        PRIMARY KEY (account_id, version)
      )`,
      // For each contact (and me): the latest device list, the highest version recorded locally, the account key fingerprint, and whether it has been verified (verified automatically for those added by scanning)
      `CREATE TABLE device_lists (
        account_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        body TEXT NOT NULL,
        account_fpr TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0,
        key_changed INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE messages (
        msg_id TEXT PRIMARY KEY,
        peer TEXT NOT NULL,
        dir TEXT NOT NULL CHECK (dir IN ('in', 'out')),
        kind TEXT NOT NULL,
        server_ms INTEGER,
        sent_at TEXT,
        state TEXT NOT NULL DEFAULT 'sent',
        body TEXT NOT NULL,
        ask_id TEXT,
        project TEXT,
        task TEXT,
        by_clone INTEGER NOT NULL DEFAULT 0,
        masked INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX messages_peer ON messages (peer, server_ms)`,
      `CREATE TABLE asks (
        ask_id TEXT PRIMARY KEY,
        peer TEXT NOT NULL,
        state TEXT NOT NULL,
        folded TEXT NOT NULL,
        updated_ms INTEGER NOT NULL
      )`,
      `CREATE TABLE ask_events (
        ask_id TEXT NOT NULL,
        msg_id TEXT NOT NULL,
        server_ms INTEGER,
        body TEXT NOT NULL,
        PRIMARY KEY (ask_id, msg_id)
      )`,
      `CREATE TABLE files (
        blob_id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        file_key TEXT NOT NULL,
        name TEXT,
        size INTEGER
      )`,
      `CREATE TABLE outbox (
        msg_id TEXT PRIMARY KEY,
        to_account TEXT NOT NULL,
        kind TEXT NOT NULL,
        body TEXT NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0,
        next_ms INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE inbox_cursor (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`,
      `CREATE TABLE self_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_ms INTEGER NOT NULL)`,
      // Server-side cache: received add requests and blocked people (shown first when the contacts page opens, without a full-page spinner)
      `CREATE TABLE requests (
        request_id TEXT PRIMARY KEY,
        from_account TEXT NOT NULL,
        from_email TEXT,
        via TEXT NOT NULL,
        note TEXT,
        public_profile TEXT,
        created_ms INTEGER NOT NULL
      )`,
      `CREATE TABLE blocks (account_id TEXT PRIMARY KEY, email TEXT, public_profile TEXT, created_ms INTEGER)`,
    ],
  },
  {
    // Send and receive. Only adds tables and columns.
    version: 2,
    name: 'messaging',
    sql: [
      // The full local shape of this contact row (JSON of ContactView: name, avatar, last message, unread count, ...); the columns above are still filled, to ease querying by column later
      `ALTER TABLE contacts ADD COLUMN view TEXT`,
      // A message: from_device is the sending device; dev_seq its increasing number; created_ms local time (those not yet delivered are ordered by it);
      // retracted = retracted; revealed = a covered or blurred one that was opened; unknown = a type this version does not understand
      `ALTER TABLE messages ADD COLUMN seq INTEGER`,
      `ALTER TABLE messages ADD COLUMN from_device TEXT`,
      `ALTER TABLE messages ADD COLUMN dev_seq INTEGER`,
      `ALTER TABLE messages ADD COLUMN created_ms INTEGER`,
      `ALTER TABLE messages ADD COLUMN retracted INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE messages ADD COLUMN revealed INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE messages ADD COLUMN unknown INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX messages_peer_created ON messages (peer, created_ms)`,
      // Outbox: dev_seq is assigned on the first real send and reused for resends (resending the same msg_id makes the server keep only one copy)
      `ALTER TABLE outbox ADD COLUMN dev_seq INTEGER`,
      `ALTER TABLE outbox ADD COLUMN push_class TEXT NOT NULL DEFAULT 'people_msg'`,
      `ALTER TABLE outbox ADD COLUMN blob_ids TEXT`,
      `ALTER TABLE outbox ADD COLUMN created_ms INTEGER NOT NULL DEFAULT 0`,
      // How far we have numbered what is sent to each recipient account (this device -> that account)
      `CREATE TABLE dev_seq_out (to_account TEXT PRIMARY KEY, last INTEGER NOT NULL)`,
      // Received: for each sender device -> recipient account, the largest number; gap ranges and when each was first noticed (if not filled within 10 minutes, write "may have missed one")
      `CREATE TABLE seq_in (from_device TEXT NOT NULL, to_account TEXT NOT NULL, max INTEGER NOT NULL, PRIMARY KEY (from_device, to_account))`,
      `CREATE TABLE seq_gap (from_device TEXT NOT NULL, to_account TEXT NOT NULL, lo INTEGER NOT NULL, hi INTEGER NOT NULL, since_ms INTEGER NOT NULL, peer TEXT NOT NULL, PRIMARY KEY (from_device, to_account, lo))`,
      // msg_ids already received (not every kind goes into messages: profile keys and nickname sync also need dedupe)
      `CREATE TABLE seen (msg_id TEXT PRIMARY KEY, at_ms INTEGER NOT NULL)`,
      // Security record: bad signature, list failed verification, account key changed (local only, used later by the "Security record" on the profile page)
      `CREATE TABLE security_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at_ms INTEGER NOT NULL, peer TEXT, what TEXT NOT NULL, detail TEXT)`,
      // The web visitor path (from_device = svc:web) is stored separately, by web conversation, not mixed with contact conversations
      `CREATE TABLE web_messages (msg_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, from_account TEXT NOT NULL, server_ms INTEGER, type TEXT NOT NULL, body TEXT NOT NULL)`,
    ],
  },
  {
    // Added after review. Only adds tables.
    version: 3,
    name: 'raw-and-held',
    sql: [
      // self.* and contact.* that this version does not recognize (or this package does not handle): stored as is, not displayed; carried along when forwarding history later, so a newer version can use them
      `CREATE TABLE raw_events (msg_id TEXT PRIMARY KEY, peer TEXT NOT NULL, from_account TEXT NOT NULL, kind TEXT NOT NULL, type TEXT NOT NULL, server_ms INTEGER, body TEXT NOT NULL)`,
      // The peer's account key changed and I have not tapped "Got it": envelopes they send meanwhile are kept as is (not verified, not decrypted), and re-verified and accepted after the tap
      `CREATE TABLE held (seq INTEGER PRIMARY KEY, account TEXT NOT NULL, server_ms INTEGER, sealed_by TEXT NOT NULL, envelope TEXT NOT NULL)`,
    ],
  },
  {
    // The name and small avatar the sender carries on a request card. Only adds columns.
    version: 4,
    name: 'request-card',
    sql: [`ALTER TABLE requests ADD COLUMN card TEXT`],
  },
  {
    // The task window opened for a task: the computer that took over sends it in batches (ask.log).
    // Stored by number n, only the entry with the largest version v is kept per entry; not in messages, not in ask_events (it is not a step of the task). Only adds a table.
    version: 5,
    name: 'ask-log',
    sql: [
      `CREATE TABLE ask_log (ask_id TEXT NOT NULL, n INTEGER NOT NULL, v INTEGER NOT NULL, at TEXT NOT NULL, entry TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (ask_id, n))`,
      // last: the largest number the taking-over computer has said; rev: this device's change counter for the task; want_ms: when this device last asked the peer for the missing entries
      `CREATE TABLE ask_log_state (ask_id TEXT PRIMARY KEY, last INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 0, want_ms INTEGER NOT NULL DEFAULT 0)`,
    ],
  },
];

export const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;
