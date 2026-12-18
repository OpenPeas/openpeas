//! Where the core keeps its state: one SQLite file, `~/Library/Application
//! Support/CouchShip/core.sqlite`, readable by this user only.
//!
//! First batch: the engine's whole state is one row, written in one transaction after every step
//! that changed it; the task details are one row each beside it, written only when they changed
//! (2026-11-25). Since 2026-11-30 the state is one row per field too (`parts`): a step writes only
//! the fields that changed, and a store with only the old single row is read from it and moved over
//! on the first save. Ledgers are small (a few dozen tasks and cards); tables come when the 30-day
//! records do (operation log, usage), which grow.
//!
//! Since 2026-12-04 the big fields' items have a row each ([`ROWS`]): with 940 tasks the ledger was
//! 2 MB, written whole on every event of every window. Now an event writes the row of its task and
//! window and the few numbers that moved.

use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;

/// How a field's items are put together again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// `[item, …]`, in the order of [`RowChange::at`].
    List,
    /// `{"id": item, …}`.
    Map,
}

/// The items kept a row each: `(part, field, the key inside it or "" for the field itself, kind)`.
pub const ROWS: [(&str, &str, &str, Kind); 17] = [
    ("ledger/windows", "ledger", "windows", Kind::List),
    ("ledger/tasks", "ledger", "tasks", Kind::List),
    ("ledger/cards", "ledger", "cards", Kind::List),
    ("outbox", "outbox", "", Kind::List),
    ("inputs", "inputs", "", Kind::Map),
    ("dirs", "dirs", "", Kind::Map),
    ("usage/requests", "usage", "requests", Kind::Map),
    ("usage/official", "usage", "official", Kind::Map),
    ("usage/last_cost", "usage", "last_cost", Kind::Map),
    ("usage/tasks", "usage", "tasks", Kind::Map),
    ("usage/hours", "usage", "hours", Kind::Map),
    ("usage/official_hours", "usage", "official_hours", Kind::Map),
    ("record/days", "record", "days", Kind::Map),
    ("record/tips", "record", "tips", Kind::Map),
    ("record/commits", "record", "commits", Kind::Map),
    ("record/log", "record", "log", Kind::List),
    ("auto/items", "auto", "items", Kind::List),
];

/// One item's row: new or changed, or gone (`json` none).
#[derive(Debug, Clone, PartialEq)]
pub struct RowChange {
    /// Which of [`ROWS`].
    pub part: &'static str,
    /// The item's id there.
    pub id: String,
    /// Its place in a list.
    pub at: f64,
    /// The item.
    pub json: Option<String>,
}

/// What to write: the fields that changed and the items' rows that did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Dirty {
    /// Field → its JSON, without the items of [`ROWS`].
    pub fields: Vec<(&'static str, String)>,
    /// The items.
    pub rows: Vec<RowChange>,
}

impl Dirty {
    /// Nothing to write.
    pub fn is_empty(&self) -> bool {
        self.fields.is_empty() && self.rows.is_empty()
    }
    /// The fields touched, those of which only items changed too.
    pub fn touches(&self, field: &str) -> bool {
        self.fields.iter().any(|(k, _)| *k == field)
            || self
                .rows
                .iter()
                .any(|r| r.part.split('/').next() == Some(field))
    }
}

/// Keeps the engine's state.
pub trait Store: Send {
    /// The last state saved, if any.
    fn load(&mut self) -> Result<Option<String>, String>;
    /// The items' rows as they are: `(part, id, at, json)`, so that the first save writes only
    /// what differs and takes away what is gone.
    fn load_rows(&mut self) -> Result<Vec<(String, String, f64, String)>, String> {
        Ok(vec![])
    }
    /// Saves the state; when this returns, it is on disk.
    fn save(&mut self, state: &str) -> Result<(), String>;
    /// The task details, one row per task (2026-11-25: kept apart from the state so a step
    /// writes only the ones that changed).
    fn load_details(&mut self) -> Result<Vec<(String, String)>, String> {
        Ok(vec![])
    }
    /// Saves the state when given and the changed details (`None` removes one), together: when
    /// this returns, all of it is on disk or none of it.
    fn save_parts(
        &mut self,
        state: Option<&str>,
        details: &[(String, Option<String>)],
    ) -> Result<(), String> {
        let _ = details;
        match state {
            Some(s) => self.save(s),
            None => Ok(()),
        }
    }
    /// Reads one task's detail row from the side, for details not kept in memory; none when this
    /// store cannot.
    fn detail_reader(&self) -> Option<DetailReader> {
        None
    }
    /// Saves what changed of the state (`Engine::dirty`) and the changed details, together. A
    /// store without rows keeps the whole state: `whole` makes it.
    fn save_dirty(
        &mut self,
        dirty: &Dirty,
        details: &[(String, Option<String>)],
        whole: &dyn Fn() -> String,
    ) -> Result<(), String> {
        let state = (!dirty.is_empty()).then(whole);
        self.save_parts(state.as_deref(), details)
    }
}

/// Reads a task's stored detail by its id.
pub type DetailReader = Box<dyn Fn(&str) -> Option<String> + Send>;

/// The whole state's JSON from its fields and their items' rows (`(part, id, json)`, a list's in
/// order). A field as older versions kept it, its items inside, has no rows and stays as it is.
pub fn join(fields: &[(String, String)], rows: &[(String, String, String)]) -> String {
    let mut items: std::collections::HashMap<&str, String> = Default::default();
    for (part, id, json) in rows {
        let Some((_, _, _, kind)) = ROWS.iter().find(|r| r.0 == part) else {
            continue;
        };
        let t = items.entry(part).or_default();
        if !t.is_empty() {
            t.push(',');
        }
        if *kind == Kind::Map {
            t.push_str(&serde_json::to_string(id).expect("a string serializes"));
            t.push(':');
        }
        t.push_str(json);
    }
    let wrap = |kind: Kind, t: &str| match kind {
        Kind::List => format!("[{t}]"),
        Kind::Map => format!("{{{t}}}"),
    };
    let mut out: Vec<String> = vec![];
    for (k, v) in fields {
        // Fields whose items are rows hold the rest of the field, or nothing but a mark.
        if let Some((part, _, _, kind)) = ROWS.iter().find(|r| r.1 == k && r.2.is_empty()) {
            let t = items.get(part).map(String::as_str).unwrap_or_default();
            out.push(match v.as_str() {
                ROWS_MARK => format!("\"{k}\":{}", wrap(*kind, t)),
                _ => format!("\"{k}\":{v}"),
            });
            continue;
        }
        let inside: Vec<String> = match v.starts_with(BASE_MARK) {
            true => ROWS
                .iter()
                .filter(|r| r.1 == k)
                .map(|(part, _, key, kind)| {
                    let t = items.get(part).map(String::as_str).unwrap_or_default();
                    format!("\"{key}\":{}", wrap(*kind, t))
                })
                .collect(),
            false => vec![],
        };
        out.push(match inside.is_empty() {
            true => format!("\"{k}\":{v}"),
            false => {
                let rest = &v[BASE_MARK.len()..v.len() - 1];
                let comma = if rest.is_empty() { "" } else { "," };
                format!("\"{k}\":{{{}{comma}{rest}}}", inside.join(","))
            }
        });
    }
    format!("{{{}}}", out.join(","))
}

/// What the field itself holds when all of it is items' rows.
pub const ROWS_MARK: &str = "\"rows\"";
/// How a field starts whose items are rows: the mark says they were taken out (a field of an older
/// version, its items inside, starts otherwise).
pub const BASE_MARK: &str = "{\"_\":0,";

/// A field without the items that are rows, from its JSON object.
pub fn base(json: &str) -> String {
    format!("{BASE_MARK}{}", &json[1..])
}

/// The contacts' tables (2026-12, architecture-people 5.2; read and written by crate::people),
/// one step per entry, applied in order and counted in `people_schema`: a version only adds
/// tables and columns, never changes what an old one means (as the protocols). Later packages
/// (a matter's events, people in a window, the clone) add their steps after these.
pub const PEOPLE_MIGRATIONS: &[&str] = &[
    // 1 (C2): contacts, their device lists, what was said, what is to be sent, how far the mailbox
    // was read, the senders' running numbers, my own devices' shared data, the security log, and
    // new devices asking this computer for the keys.
    "CREATE TABLE people_contacts (account_id TEXT PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}',
        key_warning INTEGER NOT NULL DEFAULT 0, updated_ms INTEGER NOT NULL);
     CREATE TABLE people_device_lists (account_id TEXT PRIMARY KEY, list TEXT NOT NULL, pin TEXT NOT NULL,
        updated_ms INTEGER NOT NULL);
     CREATE TABLE people_messages (from_account TEXT NOT NULL, msg_id TEXT NOT NULL, peer TEXT NOT NULL,
        dir TEXT NOT NULL, kind TEXT NOT NULL, type TEXT, from_device TEXT, server_ms INTEGER, sent_at TEXT,
        ask_id TEXT, by TEXT, status TEXT NOT NULL, plain TEXT, seq INTEGER, got_ms INTEGER NOT NULL,
        PRIMARY KEY (from_account, msg_id));
     CREATE INDEX people_messages_peer ON people_messages (peer, server_ms);
     CREATE INDEX people_messages_ask ON people_messages (ask_id) WHERE ask_id IS NOT NULL;
     CREATE TABLE people_files (blob_id TEXT PRIMARY KEY, msg_id TEXT NOT NULL, path TEXT, meta TEXT NOT NULL,
        got_ms INTEGER NOT NULL);
     CREATE TABLE people_outbox (msg_id TEXT PRIMARY KEY, to_account TEXT NOT NULL, kind TEXT NOT NULL,
        plain TEXT NOT NULL, push_class TEXT NOT NULL, blob_ids TEXT NOT NULL DEFAULT '[]', only_device TEXT,
        dev_seq INTEGER, tries INTEGER NOT NULL DEFAULT 0, next_ms INTEGER NOT NULL, last_error TEXT,
        created_ms INTEGER NOT NULL);
     CREATE TABLE people_cursor (device_id TEXT PRIMARY KEY, seq INTEGER NOT NULL);
     CREATE TABLE people_dev_seq (from_device TEXT NOT NULL, to_account TEXT NOT NULL, max_seq INTEGER NOT NULL,
        missing TEXT NOT NULL DEFAULT '{}', peer TEXT, PRIMARY KEY (from_device, to_account));
     CREATE TABLE people_out_seq (to_account TEXT PRIMARY KEY, last INTEGER NOT NULL);
     CREATE TABLE people_self_meta (key TEXT PRIMARY KEY, json TEXT NOT NULL, server_ms INTEGER NOT NULL);
     CREATE TABLE people_security_log (at_ms INTEGER NOT NULL, what TEXT NOT NULL, from_account TEXT,
        from_device TEXT, msg_id TEXT);
     CREATE TABLE people_joins (join_msg_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_ms INTEGER NOT NULL);
     CREATE TABLE people_kv (key TEXT PRIMARY KEY, json TEXT NOT NULL);",
    // 2 (C2, returned by the dispatcher): what came from a contact's new device after their account
    // key changed, while the person has not accepted it (kept as it came, checked again then).
    "CREATE TABLE people_held (from_account TEXT NOT NULL, msg_id TEXT NOT NULL, item TEXT NOT NULL,
        got_ms INTEGER NOT NULL, PRIMARY KEY (from_account, msg_id));",
    // 3 (C3a, crate::ask): a matter folded from its events (the events themselves are the
    // `kind = 'ask'` rows of people_messages, kept whole by C2: not copied again), what is only
    // mine about it (ignored, done, stopped), each background run and what it cost, the tasks it
    // became and the window it was sent from, and which of the people's own words were read for a
    // change of the requirements. A matter's id belongs to the first person it came with (another
    // contact using the same id is refused, crate::ask::refold). The ledger had events before
    // this step: all of them folded once when the contacts start (`ask.refold_all`).
    "CREATE TABLE asks (ask_id TEXT PRIMARY KEY, peer TEXT NOT NULL, role TEXT NOT NULL,
        sender TEXT NOT NULL, taker TEXT NOT NULL, parent_ask_id TEXT, state TEXT, version INTEGER NOT NULL,
        folded TEXT NOT NULL, local TEXT NOT NULL DEFAULT '{}', last_event_ms INTEGER, updated_ms INTEGER NOT NULL,
        brief_device TEXT);
     INSERT OR REPLACE INTO people_kv (key, json) VALUES ('ask.refold_all', 'true');
     CREATE INDEX asks_peer ON asks (peer, last_event_ms);
     CREATE INDEX asks_parent ON asks (parent_ask_id) WHERE parent_ask_id IS NOT NULL;
     CREATE TABLE ask_runs (run_id TEXT PRIMARY KEY, ask_id TEXT, peer TEXT, purpose TEXT NOT NULL,
        model TEXT NOT NULL, outcome TEXT NOT NULL, tok_in INTEGER NOT NULL DEFAULT 0,
        tok_out INTEGER NOT NULL DEFAULT 0, tok_cr INTEGER NOT NULL DEFAULT 0, tok_cw INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL, ms INTEGER NOT NULL DEFAULT 0, at_ms INTEGER NOT NULL);
     CREATE INDEX ask_runs_ask ON ask_runs (ask_id) WHERE ask_id IS NOT NULL;
     CREATE INDEX ask_runs_at ON ask_runs (at_ms);
     CREATE TABLE ask_task_links (ask_id TEXT PRIMARY KEY, task_id TEXT, origin_task_id TEXT, project TEXT,
        updated_ms INTEGER NOT NULL);
     CREATE TABLE ask_reads (from_account TEXT NOT NULL, msg_id TEXT NOT NULL, ask_id TEXT, result TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '{}', at_ms INTEGER NOT NULL, PRIMARY KEY (from_account, msg_id));",
    // 4 (C4, crate::task_people): every time I added someone to a window or a project or took them
    // out (`self.task.people`, mine and my other devices'), all kept: who is there now and who was
    // there when something was said both come from it.
    "CREATE TABLE task_people (msg_id TEXT NOT NULL, peer TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL,
        added INTEGER NOT NULL, made_ms INTEGER NOT NULL, server_ms INTEGER, project_id TEXT, device_id TEXT,
        PRIMARY KEY (msg_id, peer));
     CREATE INDEX task_people_key ON task_people (scope, key);",
    // 5 (C5a, crate::clone): my clone, only on this computer: who I am, how I talk, what it may talk
    // about (one row); the files it may answer from, their text as last read; what it remembers of
    // each person it talked with; which of their sentences it took (and how many count for the
    // day: `counted`, one more for each run); what it asked me, what waits for my nod, who asked to
    // be forgotten (what they said before is never read for them again), the web replies on their
    // way or just sent (`tries` -1), and which of the messages in the outbox it wrote without my
    // nod (looked at again before they go).
    "CREATE TABLE clone_profile (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL,
        updated_ms INTEGER NOT NULL);
     CREATE TABLE clone_materials (path TEXT PRIMARY KEY, root TEXT NOT NULL, name TEXT NOT NULL,
        size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, text TEXT, given INTEGER NOT NULL DEFAULT 0);
     CREATE INDEX clone_materials_root ON clone_materials (root);
     CREATE TABLE clone_people (peer TEXT PRIMARY KEY, visitor_ref TEXT NOT NULL UNIQUE, account TEXT NOT NULL,
        name TEXT, summary TEXT NOT NULL DEFAULT '', facts TEXT NOT NULL DEFAULT '[]',
        promised TEXT NOT NULL DEFAULT '[]', last_seen_ms INTEGER NOT NULL, talked_ms INTEGER NOT NULL DEFAULT 0,
        kept_ms INTEGER NOT NULL DEFAULT 0, logged_ms INTEGER NOT NULL DEFAULT 0);
     CREATE TABLE clone_turns (from_account TEXT NOT NULL, msg_id TEXT NOT NULL, peer TEXT NOT NULL,
        at_ms INTEGER NOT NULL, state TEXT NOT NULL, counted INTEGER NOT NULL DEFAULT 0,
        tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (from_account, msg_id));
     CREATE INDEX clone_turns_peer ON clone_turns (peer, at_ms);
     CREATE TABLE clone_questions (question_id TEXT PRIMARY KEY, peer TEXT NOT NULL, name TEXT NOT NULL,
        text TEXT NOT NULL, state TEXT NOT NULL, answer TEXT, at_ms INTEGER NOT NULL);
     CREATE TABLE clone_pending (pending_id TEXT PRIMARY KEY, peer TEXT NOT NULL, text TEXT NOT NULL,
        sources TEXT NOT NULL DEFAULT '[]', reason TEXT NOT NULL, reply_to TEXT, state TEXT NOT NULL,
        at_ms INTEGER NOT NULL);
     CREATE TABLE clone_forgotten (peer TEXT PRIMARY KEY, at_ms INTEGER NOT NULL, to_tell INTEGER NOT NULL DEFAULT 0);
     CREATE TABLE clone_unsent (id INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT NOT NULL, json TEXT NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0, next_ms INTEGER NOT NULL);
     CREATE TABLE clone_auto (msg_id TEXT PRIMARY KEY);",
    // 6 (C5b, crate::clone's cards, learn, reach): the cards it wrote for people (a card that comes
    // back is believed for its number only; `first_ms`: when it was first written; `ask_id`: the one
    // matter it became), what I said it
    // may answer everyone, what several people asked or it lacked (`who`: hashes, never names) for
    // the day's one card, whom it asks again about what and how often it did, who does not want to
    // be told things, each person a word to everyone is still for (`wait`) or went to (`sent`); and
    // what goes with a sentence waiting for my nod or on its way (a card, the
    // files to give).
    "ALTER TABLE clone_pending ADD COLUMN extra TEXT NOT NULL DEFAULT '{}';
     ALTER TABLE clone_auto ADD COLUMN extra TEXT NOT NULL DEFAULT '{}';
     CREATE TABLE clone_cards (card_id TEXT PRIMARY KEY, peer TEXT NOT NULL, kind TEXT NOT NULL,
        json TEXT NOT NULL, state TEXT NOT NULL, first_ms INTEGER NOT NULL, at_ms INTEGER NOT NULL, ask_id TEXT);
     CREATE INDEX clone_cards_peer ON clone_cards (peer, at_ms);
     CREATE TABLE clone_learned (learned_id TEXT PRIMARY KEY, question TEXT NOT NULL, answer TEXT NOT NULL,
        at_ms INTEGER NOT NULL);
     CREATE TABLE clone_gaps (gap_id TEXT PRIMARY KEY, text TEXT NOT NULL, who TEXT NOT NULL DEFAULT '[]',
        missing INTEGER NOT NULL DEFAULT 0, asked INTEGER NOT NULL DEFAULT 0, last_ms INTEGER NOT NULL);
     CREATE TABLE clone_follow_ups (follow_id TEXT PRIMARY KEY, peer TEXT NOT NULL, about TEXT NOT NULL,
        say TEXT NOT NULL, times INTEGER NOT NULL DEFAULT 0, due_ms INTEGER NOT NULL,
        sent_ms INTEGER NOT NULL DEFAULT 0, at_ms INTEGER NOT NULL, state TEXT NOT NULL);
     CREATE INDEX clone_follow_ups_peer ON clone_follow_ups (peer);
     CREATE TABLE clone_unsubscribed (peer TEXT PRIMARY KEY, at_ms INTEGER NOT NULL);
     CREATE TABLE clone_told (told_id TEXT NOT NULL, peer TEXT NOT NULL, text TEXT NOT NULL, whom TEXT NOT NULL,
        state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next_ms INTEGER NOT NULL DEFAULT 0,
        at_ms INTEGER NOT NULL, PRIMARY KEY (told_id, peer));",
    // 7 (C5c, crate::clone::build): the things it makes on the spot, in line, being made and made
    // (`who`: a hash, what is counted by; `peer`, `account`, what they wanted and the page itself are
    // cleared when they are forgotten; `revises`: the page it changes, such a one is not counted;
    // `extra`: one more than theirs, nodded to; `reported`: the server was told that it came to
    // nothing; `client_id`: handed in under it and not answered yet, `html` and `shot` are that page
    // then), how each came out until they have it, and what goes on with one person: what is being asked before it is made ("quiz me").
    "CREATE TABLE clone_builds (build_id TEXT PRIMARY KEY, peer TEXT NOT NULL, account TEXT NOT NULL,
        who TEXT NOT NULL, want TEXT NOT NULL, state TEXT NOT NULL, revises TEXT,
        extra INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, page_id TEXT,
        client_id TEXT, html TEXT NOT NULL DEFAULT '', shot BLOB, expires_ms INTEGER, reported INTEGER NOT NULL DEFAULT 0,
        at_ms INTEGER NOT NULL, done_ms INTEGER NOT NULL DEFAULT 0);
     CREATE INDEX clone_builds_state ON clone_builds (state, who);
     CREATE INDEX clone_builds_page ON clone_builds (page_id);
     CREATE TABLE clone_build_owed (build_id TEXT PRIMARY KEY, peer TEXT NOT NULL, client_id TEXT NOT NULL,
        text TEXT NOT NULL, card TEXT NOT NULL, files TEXT NOT NULL DEFAULT '[]', at_ms INTEGER NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0, next_ms INTEGER NOT NULL DEFAULT 0);
     CREATE TABLE clone_play (peer TEXT PRIMARY KEY, json TEXT NOT NULL, at_ms INTEGER NOT NULL);",
    // 8 (mac-contacts, crate::people::desk): the person at this computer using contacts themselves.
    // How far each conversation was looked at (here or on a device of mine: `upto_ms`, the server's
    // time of the last sentence looked at; `upto_msg_id` until it is here), what was written and not
    // sent yet (this computer only), the lists the server keeps for me (contacts, requests, blocked,
    // my code; one row each, as last fetched), and the files of a conversation: where one was
    // kept on this computer (`people_files` of step 1 gets who and which sentence it is in, and
    // how far it came).
    "CREATE TABLE people_reads (peer TEXT PRIMARY KEY, upto_ms INTEGER NOT NULL DEFAULT 0, upto_msg_id TEXT,
        updated_ms INTEGER NOT NULL);
     CREATE TABLE people_drafts (peer TEXT PRIMARY KEY, text TEXT NOT NULL, updated_ms INTEGER NOT NULL);
     CREATE TABLE people_lists (name TEXT PRIMARY KEY, json TEXT NOT NULL, updated_ms INTEGER NOT NULL);
     ALTER TABLE people_files ADD COLUMN peer TEXT;
     ALTER TABLE people_files ADD COLUMN state TEXT NOT NULL DEFAULT 'kept';",
    // 9 (crate::ask_log): the window of a matter both people
    // see, line by line, and how far it went or came.
    crate::ask_log::TABLES,
];

/// Brings the contacts' tables up to [`PEOPLE_MIGRATIONS`], each step in its own transaction.
pub fn migrate_people(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS people_schema (version INTEGER NOT NULL)")
        .map_err(|e| e.to_string())?;
    let have: i64 = db
        .query_row(
            "SELECT coalesce(max(version), 0) FROM people_schema",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    for (i, step) in PEOPLE_MIGRATIONS.iter().enumerate() {
        let version = i as i64 + 1;
        if version <= have {
            continue;
        }
        let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(step)
            .map_err(|e| format!("contacts' tables, step {version}: {e}"))?;
        tx.execute(
            "INSERT INTO people_schema (version) VALUES (?1)",
            params![version],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The SQLite file.
pub struct SqliteStore {
    db: Connection,
    path: std::path::PathBuf,
}

impl SqliteStore {
    /// Opens or creates the file (mode 600, its folder 700).
    pub fn open(path: &Path) -> Result<SqliteStore, String> {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
        }
        // Created by us with 600 before SQLite opens it, so it is never readable by others.
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| e.to_string())?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
        let db = Connection::open(path).map_err(|e| e.to_string())?;
        // From before the items had rows: the first save moves them over, and a version from before
        // cannot read it then. The file as it was stays beside it, once.
        let table = |name: &str| {
            db.query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![name],
                |r| r.get::<_, i64>(0),
            )
            .is_ok_and(|n| n > 0)
        };
        if table("parts") && !table("rows") {
            let keep = path.with_extension("sqlite.before-rows");
            std::fs::copy(path, &keep).map_err(|e| format!("keeping a copy: {e}"))?;
            std::fs::set_permissions(&keep, std::fs::Permissions::from_mode(0o600))
                .map_err(|e| e.to_string())?;
        }
        db.execute_batch(
            "PRAGMA journal_mode = DELETE;
             PRAGMA synchronous = FULL;
             CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS details (task_id TEXT PRIMARY KEY, json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS parts (name TEXT PRIMARY KEY, json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS rows (part TEXT NOT NULL, id TEXT NOT NULL, at REAL NOT NULL, json TEXT NOT NULL, PRIMARY KEY (part, id));",
        )
        .map_err(|e| e.to_string())?;
        // The contacts runtime (crate::people) writes the same file from its own connection: wait
        // for the other's write instead of failing at once.
        db.busy_timeout(std::time::Duration::from_secs(10))
            .map_err(|e| e.to_string())?;
        // Contacts' tables that cannot be brought up to date turn contacts off (the runtime's own
        // opening fails and says why); the rest of the core opens the ledger as before.
        if let Err(e) = migrate_people(&db) {
            eprintln!("store: contacts' tables not ready, contacts are off: {e}");
        }
        Ok(SqliteStore {
            db,
            path: path.to_path_buf(),
        })
    }
}

impl Store for SqliteStore {
    fn load_rows(&mut self) -> Result<Vec<(String, String, f64, String)>, String> {
        let mut q = self
            .db
            .prepare("SELECT part, id, at, json FROM rows")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    fn load(&mut self) -> Result<Option<String>, String> {
        // One row per field when there are any; else the old single row.
        let mut q = self
            .db
            .prepare("SELECT name, json FROM parts ORDER BY rowid")
            .map_err(|e| e.to_string())?;
        let fields = q
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if !fields.is_empty() {
            let mut q = self
                .db
                .prepare("SELECT part, id, json FROM rows ORDER BY part, at")
                .map_err(|e| e.to_string())?;
            let rows = q
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            return Ok(Some(join(&fields, &rows)));
        }
        self.db
            .query_row("SELECT json FROM state WHERE id = 1", [], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())
    }

    fn save(&mut self, state: &str) -> Result<(), String> {
        self.save_parts(Some(state), &[])
    }

    fn load_details(&mut self) -> Result<Vec<(String, String)>, String> {
        let mut q = self
            .db
            .prepare("SELECT task_id, json FROM details")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    fn save_parts(
        &mut self,
        state: Option<&str>,
        details: &[(String, Option<String>)],
    ) -> Result<(), String> {
        let tx = self.db.transaction().map_err(|e| e.to_string())?;
        if let Some(s) = state {
            tx.execute(
                "INSERT INTO state (id, json) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
                params![s],
            )
            .map_err(|e| e.to_string())?;
        }
        for (id, json) in details {
            match json {
                Some(j) => tx.execute(
                    "INSERT INTO details (task_id, json) VALUES (?1, ?2) ON CONFLICT(task_id) DO UPDATE SET json = excluded.json",
                    params![id, j],
                ),
                None => tx.execute("DELETE FROM details WHERE task_id = ?1", params![id]),
            }
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    fn detail_reader(&self) -> Option<DetailReader> {
        let db =
            Connection::open_with_flags(&self.path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .ok()?;
        let db = std::sync::Mutex::new(db);
        Some(Box::new(move |id: &str| {
            let db = db.lock().unwrap_or_else(|e| e.into_inner());
            db.query_row(
                "SELECT json FROM details WHERE task_id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
        }))
    }

    fn save_dirty(
        &mut self,
        dirty: &Dirty,
        details: &[(String, Option<String>)],
        _whole: &dyn Fn() -> String,
    ) -> Result<(), String> {
        let fields = &dirty.fields;
        let tx = self.db.transaction().map_err(|e| e.to_string())?;
        for r in &dirty.rows {
            match &r.json {
                Some(j) => tx
                    .prepare_cached("INSERT INTO rows (part, id, at, json) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(part, id) DO UPDATE SET at = excluded.at, json = excluded.json")
                    .and_then(|mut q| q.execute(params![r.part, r.id, r.at, j])),
                None => tx
                    .prepare_cached("DELETE FROM rows WHERE part = ?1 AND id = ?2")
                    .and_then(|mut q| q.execute(params![r.part, r.id])),
            }
            .map_err(|e| e.to_string())?;
        }
        for (name, json) in fields {
            tx.execute(
                "INSERT INTO parts (name, json) VALUES (?1, ?2) ON CONFLICT(name) DO UPDATE SET json = excluded.json",
                params![name, json],
            )
            .map_err(|e| e.to_string())?;
        }
        if !fields.is_empty() {
            // Moved over: the old single row would only be out of date.
            tx.execute("DELETE FROM state", [])
                .map_err(|e| e.to_string())?;
        }
        for (id, json) in details {
            match json {
                Some(j) => tx.execute(
                    "INSERT INTO details (task_id, json) VALUES (?1, ?2) ON CONFLICT(task_id) DO UPDATE SET json = excluded.json",
                    params![id, j],
                ),
                None => tx.execute("DELETE FROM details WHERE task_id = ?1", params![id]),
            }
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }
}
