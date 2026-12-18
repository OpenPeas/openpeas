//! The contacts' rows in the core's ledger file (`core.sqlite`; tables in
//! [`crate::store::PEOPLE_MIGRATIONS`], architecture-people 5.2). Its own connection beside the
//! engine's: both wait for the other's write.
//!
//! What was said is kept whole here: the plaintext as it came, fields this build does not know
//! included (protocol-people 1.3: kept as they are, passed on to my other devices unchanged).

use pocketpane_crypto::people::Pin;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// One message as kept (`people_messages`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Message {
    /// Who sent it (me for what I sent, from any of my devices).
    pub from_account: String,
    /// `m_…`; with `from_account`, the key repeats are dropped by.
    pub msg_id: String,
    /// Whose conversation: the other person; me for my own devices' `self.*`; `web:{thread}` for
    /// the web channel.
    pub peer: String,
    /// `in` or `out`.
    pub dir: String,
    /// `chat`, `ask`, `contact`, `self`.
    pub kind: String,
    /// The plaintext's type; none when it could not be read.
    pub r#type: Option<String>,
    /// The sending device.
    pub from_device: Option<String>,
    /// When the server took it (orders everything).
    pub server_ms: Option<i64>,
    /// The sender's clock.
    pub sent_at: Option<String>,
    /// The matter it hangs on (`context.ask_id` of a `chat.say`, `ask_id` of an `ask.*`).
    pub ask_id: Option<String>,
    /// `human`, `clone`, `owner`.
    pub by: Option<String>,
    /// `ok`; `unreadable` (could not be opened: no content, only the line "a message could not be received");
    /// `retracted`; for what I send: `sending`, `sent`, `unreachable`, `failed`, `limit`,
    /// `terms_required`, `needs_update` (both kept, and sent later).
    pub status: String,
    /// The plaintext (what could not be read: `{"unreadable": code}`).
    pub plain: Option<Value>,
    /// The mailbox number (mine for what came in; the receiver's for what I sent).
    pub seq: Option<i64>,
    /// When this computer kept it.
    pub got_ms: i64,
}

/// One line of the security log: `(at, what, from_account, from_device, msg_id)`.
pub type SecurityLine = (i64, String, Option<String>, Option<String>, Option<String>);

/// One message waiting to go (`people_outbox`).
#[derive(Debug, Clone, PartialEq)]
pub struct Outgoing {
    /// `m_…`, kept over every try (the server keeps one per id).
    pub msg_id: String,
    /// The account it is for.
    pub to_account: String,
    /// `chat`, `ask`, `contact`, `self`.
    pub kind: String,
    /// The plaintext, JSON, sealed as it is.
    pub plain: String,
    /// `people_msg`, `none`, …
    pub push_class: String,
    /// Files it points to.
    pub blob_ids: Vec<String>,
    /// For `self.device.challenge` / `.welcome`: only to this one device of mine.
    pub only_device: Option<String>,
    /// This device's running number for `to_account`, fixed at the first try.
    pub dev_seq: Option<u64>,
    /// Tries so far.
    pub tries: i64,
    /// Not before this.
    pub next_ms: i64,
    /// Why the last try failed.
    pub last_error: Option<String>,
    /// When it was queued (the order they go in).
    pub created_ms: i64,
}

/// The contacts' rows.
pub struct PeopleDb {
    conn: std::sync::Mutex<Connection>,
    /// Something was put in the outbox.
    queued: std::sync::Arc<tokio::sync::Notify>,
}

fn e(x: rusqlite::Error) -> String {
    x.to_string()
}

fn insert_message(c: &Connection, m: &Message) -> Result<bool, String> {
    c.execute(
                "INSERT OR IGNORE INTO people_messages (from_account, msg_id, peer, dir, kind, type, from_device,
                   server_ms, sent_at, ask_id, by, status, plain, seq, got_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    m.from_account,
                    m.msg_id,
                    m.peer,
                    m.dir,
                    m.kind,
                    m.r#type,
                    m.from_device,
                    m.server_ms,
                    m.sent_at,
                    m.ask_id,
                    m.by,
                    m.status,
                    m.plain.as_ref().map(Value::to_string),
                    m.seq,
                    m.got_ms
                ],
            )
            .map(|n| n == 1)
            .map_err(e)
}

/// One `people_messages` row, its columns in [`PeopleDb::COLS`]'s order.
fn row_message(r: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    Ok(Message {
        from_account: r.get(0)?,
        msg_id: r.get(1)?,
        peer: r.get(2)?,
        dir: r.get(3)?,
        kind: r.get(4)?,
        r#type: r.get(5)?,
        from_device: r.get(6)?,
        server_ms: r.get(7)?,
        sent_at: r.get(8)?,
        ask_id: r.get(9)?,
        by: r.get(10)?,
        status: r.get(11)?,
        plain: r
            .get::<_, Option<String>>(12)?
            .and_then(|s| serde_json::from_str(&s).ok()),
        seq: r.get(13)?,
        got_ms: r.get(14)?,
    })
}

fn queue(c: &Connection, o: &Outgoing) -> Result<(), String> {
    c.execute(
                "INSERT INTO people_outbox (msg_id, to_account, kind, plain, push_class, blob_ids, only_device,
                   dev_seq, tries, next_ms, last_error, created_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    o.msg_id,
                    o.to_account,
                    o.kind,
                    o.plain,
                    o.push_class,
                    serde_json::to_string(&o.blob_ids).expect("json"),
                    o.only_device,
                    o.dev_seq.map(|n| n as i64),
                    o.tries,
                    o.next_ms,
                    o.last_error,
                    o.created_ms
                ],
            )
            .map(|_| ())
            .map_err(e)
}

impl PeopleDb {
    /// The ledger file at `path` (made by the engine's store; its tables brought up to date here too).
    pub fn open(path: &Path) -> Result<PeopleDb, String> {
        let db = Connection::open(path).map_err(e)?;
        db.busy_timeout(std::time::Duration::from_secs(10))
            .map_err(e)?;
        crate::store::migrate_people(&db)?;
        Ok(PeopleDb {
            conn: std::sync::Mutex::new(db),
            queued: Default::default(),
        })
    }

    /// In memory (tests).
    pub fn memory() -> Result<PeopleDb, String> {
        let db = Connection::open_in_memory().map_err(e)?;
        crate::store::migrate_people(&db)?;
        Ok(PeopleDb {
            conn: std::sync::Mutex::new(db),
            queued: Default::default(),
        })
    }

    fn c(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The connection, for the modules that keep their own rows in the same file beside these
    /// (a matter's cache and its runs, `crate::ask`).
    pub fn with_conn<R>(&self, f: impl FnOnce(&Connection) -> R) -> R {
        f(&self.c())
    }

    // ------------------------------------------------------------ small values

    /// A value kept under `key` (`people_kv`).
    pub fn kv(&self, key: &str) -> Option<Value> {
        self.c()
            .query_row(
                "SELECT json FROM people_kv WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
    }

    /// Keeps `v` under `key`.
    pub fn set_kv(&self, key: &str, v: &Value) -> Result<(), String> {
        self.c().execute(
                "INSERT INTO people_kv (key, json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET json = excluded.json",
                params![key, v.to_string()],
            )
            .map(|_| ())
            .map_err(e)
    }

    // ------------------------------------------------------------ device lists

    /// An account's last verified device list and what this computer remembers of it.
    pub fn device_list(&self, account: &str) -> Option<(Value, Pin)> {
        self.c()
            .query_row(
                "SELECT list, pin FROM people_device_lists WHERE account_id = ?1",
                params![account],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|(l, p)| {
                Some((
                    serde_json::from_str(&l).ok()?,
                    serde_json::from_str(&p).ok()?,
                ))
            })
    }

    /// The pin alone (also when the list was refused: the key first seen stays).
    pub fn pin(&self, account: &str) -> Option<Pin> {
        self.device_list(account).map(|(_, p)| p)
    }

    /// Keeps a verified list and its pin.
    pub fn set_device_list(
        &self,
        account: &str,
        list: &Value,
        pin: &Pin,
        now: i64,
    ) -> Result<(), String> {
        self.c().execute(
                "INSERT INTO people_device_lists (account_id, list, pin, updated_ms) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(account_id) DO UPDATE SET list = excluded.list, pin = excluded.pin, updated_ms = excluded.updated_ms",
                params![account, list.to_string(), serde_json::to_string(pin).expect("json"), now],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// Forgets an account's list and pin (the person accepted a new account key).
    pub fn forget_device_list(&self, account: &str) -> Result<(), String> {
        self.c()
            .execute(
                "DELETE FROM people_device_lists WHERE account_id = ?1",
                params![account],
            )
            .map(|_| ())
            .map_err(e)
    }

    // ------------------------------------------------------------ contacts

    /// What this computer keeps of a contact (`{profile_key, profile_version, caps, …}`) and its
    /// key warning (0 none, 1 "the other side's device key changed", 2 "{name} changed phone or reset their keys").
    pub fn contact(&self, account: &str) -> Option<(Value, i64)> {
        self.c()
            .query_row(
                "SELECT json, key_warning FROM people_contacts WHERE account_id = ?1",
                params![account],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
            .map(|(j, w)| (serde_json::from_str(&j).unwrap_or(Value::Null), w))
    }

    /// Changes what is kept of a contact.
    pub fn update_contact(
        &self,
        account: &str,
        now: i64,
        f: impl FnOnce(&mut serde_json::Map<String, Value>),
    ) -> Result<(), String> {
        let mut m = match self.contact(account) {
            Some((Value::Object(m), _)) => m,
            _ => serde_json::Map::new(),
        };
        f(&mut m);
        self.c().execute(
                "INSERT INTO people_contacts (account_id, json, updated_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(account_id) DO UPDATE SET json = excluded.json, updated_ms = excluded.updated_ms",
                params![account, Value::Object(m).to_string(), now],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// Every contact kept: `(account, what is kept)`.
    pub fn contacts(&self) -> Vec<(String, Value)> {
        let c = self.c();
        let Ok(mut q) =
            c.prepare("SELECT account_id, json FROM people_contacts ORDER BY account_id")
        else {
            return vec![];
        };
        q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map(|it| {
                it.filter_map(Result::ok)
                    .map(|(a, j)| (a, serde_json::from_str(&j).unwrap_or(Value::Null)))
                    .collect()
            })
            .unwrap_or_default()
    }

    // ------------------------------------------------------------ held while a key is not accepted

    /// Keeps a mailbox item from a contact's new account key until the person accepts it.
    pub fn hold(
        &self,
        from_account: &str,
        msg_id: &str,
        item: &Value,
        now: i64,
    ) -> Result<(), String> {
        self.c()
            .execute(
                "INSERT OR IGNORE INTO people_held (from_account, msg_id, item, got_ms) VALUES (?1, ?2, ?3, ?4)",
                params![from_account, msg_id, item.to_string(), now],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// What is held from an account, in the order it came: `(msg_id, item)`.
    pub fn held(&self, from_account: &str) -> Vec<(String, Value)> {
        let c = self.c();
        let Ok(mut q) = c.prepare(
            "SELECT msg_id, item FROM people_held WHERE from_account = ?1 ORDER BY got_ms, rowid",
        ) else {
            return vec![];
        };
        q.query_map(params![from_account], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map(|it| {
            it.filter_map(Result::ok)
                .filter_map(|(m, j)| Some((m, serde_json::from_str(&j).ok()?)))
                .collect()
        })
        .unwrap_or_default()
    }

    /// Accounts something is held from.
    pub fn held_accounts(&self) -> Vec<String> {
        let c = self.c();
        let Ok(mut q) = c.prepare("SELECT DISTINCT from_account FROM people_held") else {
            return vec![];
        };
        q.query_map([], |r| r.get::<_, String>(0))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default()
    }

    /// Done with a held item.
    pub fn unhold(&self, from_account: &str, msg_id: &str) -> Result<(), String> {
        self.c()
            .execute(
                "DELETE FROM people_held WHERE from_account = ?1 AND msg_id = ?2",
                params![from_account, msg_id],
            )
            .map(|_| ())
            .map_err(e)
    }

    // ------------------------------------------------------------ a server's id becomes the person's

    /// Who a server's own account id (`a_…`) turned out to be.
    pub fn person_was(&self, was: &str) -> Option<String> {
        self.kv(&format!("was|{was}"))?.as_str().map(String::from)
    }

    /// A sealed name and picture, as of now or from before its owner had a person id (it was
    /// sealed under the server's id then, until they change it or update).
    pub fn open_profile(
        &self,
        key: &[u8; 32],
        account: &str,
        version: i64,
        ciphertext: &str,
    ) -> Option<Value> {
        use pocketpane_crypto::people::open_profile;
        if let Some(p) = open_profile(key, account, version, ciphertext) {
            return Some(p);
        }
        let was: Vec<String> = {
            let c = self.c();
            let mut q = c
                .prepare("SELECT substr(key, 5) FROM people_kv WHERE substr(key, 1, 4) = 'was|' AND json = ?1")
                .ok()?;
            let who = Value::String(account.into()).to_string();
            q.query_map(params![who], |r| r.get(0))
                .ok()?
                .filter_map(Result::ok)
                .collect()
        };
        was.iter()
            .find_map(|w| open_profile(key, w, version, ciphertext))
    }

    /// Every `a_…` in what is kept of people, matters, windows and the clone becomes `ps_…`: in
    /// keys, columns and inside JSON (architecture-identity 10). An account id is 24 random hex
    /// digits, so it is replaced as it stands. What others signed stays as it is. Their device
    /// list moves along, so the account key first seen still has to lead to the one their list
    /// has now: a server that names somebody else is stopped there. Two rows for one person
    /// already: the newer id's stays. False: done before, or two different keys are kept.
    pub fn rename_person(&self, was: &str, person: &str, now: i64) -> Result<bool, String> {
        let hex = was.strip_prefix("a_").unwrap_or("");
        if hex.len() != 24
            || !hex.bytes().all(|c| c.is_ascii_hexdigit())
            || self.person_was(was).is_some()
        {
            return Ok(false);
        }
        if let (Some(a), Some(b)) = (self.pin(was), self.pin(person))
            && a.account_sign_pub != b.account_sign_pub
        {
            self.log_security(now, "rename_key_mismatch", Some(person), None, None);
            return Ok(false);
        }
        {
            let mut c = self.c();
            let tx = c.transaction().map_err(e)?;
            let tables: Vec<String> = tx
                .prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'people\\_%' ESCAPE '\\'
                     OR name LIKE 'ask%' OR name LIKE 'clone\\_%' ESCAPE '\\' OR name = 'task_people')",
                )
                .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
                .map_err(e)?;
            for t in tables {
                let cols: Vec<(String, String)> = tx
                    .prepare(&format!("PRAGMA table_info({t})"))
                    .and_then(|mut q| q.query_map([], |r| Ok((r.get(1)?, r.get(2)?)))?.collect())
                    .map_err(e)?;
                for (col, ty) in cols {
                    let signed = matches!(
                        (t.as_str(), col.as_str()),
                        ("people_device_lists", "list") | ("people_held", "item")
                    );
                    if ty != "TEXT" || signed {
                        continue;
                    }
                    tx.execute(
                        &format!("UPDATE OR IGNORE {t} SET {col} = replace({col}, ?1, ?2) WHERE instr({col}, ?1) > 0"),
                        params![was, person],
                    )
                    .map_err(e)?;
                    tx.execute(
                        &format!("DELETE FROM {t} WHERE instr({col}, ?1) > 0"),
                        params![was],
                    )
                    .map_err(e)?;
                }
            }
            tx.commit().map_err(e)?;
        }
        self.set_kv(&format!("was|{was}"), &Value::String(person.into()))?;
        Ok(true)
    }

    /// Every text in the contacts' tables, one big string (tests: no secret may be in it).
    #[doc(hidden)]
    pub fn all_text(&self) -> String {
        let c = self.c();
        let mut out = String::new();
        let tables: Vec<String> = c
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'people_%'")
            .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
            .unwrap_or_default();
        for t in tables {
            if let Ok(mut q) = c.prepare(&format!("SELECT * FROM {t}")) {
                let n = q.column_count();
                let _ = q
                    .query_map([], |r| {
                        let mut line = String::new();
                        for i in 0..n {
                            if let Ok(v) = r.get::<_, rusqlite::types::Value>(i)
                                && let rusqlite::types::Value::Text(s) = v
                            {
                                line.push_str(&s);
                                line.push('\n');
                            }
                        }
                        Ok(line)
                    })
                    .map(|it| {
                        for l in it.flatten() {
                            out.push_str(&l);
                        }
                    });
            }
        }
        out
    }

    /// Sets a contact's key warning (never lowers it but to 0, the person's "Got it").
    pub fn set_key_warning(&self, account: &str, level: i64, now: i64) -> Result<(), String> {
        self.update_contact(account, now, |_| {})?;
        self.c().execute(
                "UPDATE people_contacts SET key_warning = CASE WHEN ?2 = 0 THEN 0 ELSE max(key_warning, ?2) END
                 WHERE account_id = ?1",
                params![account, level],
            )
            .map(|_| ())
            .map_err(e)
    }

    // ------------------------------------------------------------ messages

    /// Whether this message is kept already.
    pub fn has_message(&self, from_account: &str, msg_id: &str) -> bool {
        self.c()
            .query_row(
                "SELECT 1 FROM people_messages WHERE from_account = ?1 AND msg_id = ?2",
                params![from_account, msg_id],
                |_| Ok(()),
            )
            .optional()
            .ok()
            .flatten()
            .is_some()
    }

    /// Keeps a message; false when it was kept already (nothing changes then).
    pub fn insert_message(&self, m: &Message) -> Result<bool, String> {
        insert_message(&self.c(), m)
    }

    /// What was said in a conversation leaves this computer (matters handed over in it stay).
    pub fn drop_chat(&self, peer: &str) -> Result<(), String> {
        let c = self.c();
        for sql in [
            "DELETE FROM people_messages WHERE peer = ?1 AND kind IN ('chat', 'local')",
            "DELETE FROM clone_turns WHERE peer = ?1",
        ] {
            c.execute(sql, params![peer]).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Forgets what is kept of a contact (keys, profile key, warning) after removing or blocking
    /// them here; they come back with a new `contact.hello`.
    pub fn forget_contact(&self, account: &str) -> Result<(), String> {
        self.c()
            .execute(
                "DELETE FROM people_contacts WHERE account_id = ?1",
                params![account],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// A message still in the outbox tried at once; false when it is not there.
    pub fn retry_now(&self, msg_id: &str, now: i64) -> Result<bool, String> {
        self.c()
            .execute(
                "UPDATE people_outbox SET next_ms = ?2 WHERE msg_id = ?1",
                params![msg_id, now],
            )
            .map(|n| n == 1)
            .map_err(e)
    }

    /// One page of a conversation, oldest first: the `limit` before `before` (the server's time,
    /// or when it was kept for what is not sent yet), or the `limit` after `after`, or the last
    /// `limit`. Only what is shown in it (`chat`; a matter's own events are not lines here).
    pub fn page(
        &self,
        peer: &str,
        before: Option<i64>,
        after: Option<i64>,
        limit: usize,
    ) -> Vec<Message> {
        let at = "coalesce(server_ms, got_ms)";
        let (cond, order, edge) = match (before, after) {
            (Some(b), _) => (format!("AND {at} < ?2"), "DESC", b),
            (None, Some(a)) => (format!("AND {at} > ?2"), "ASC", a),
            (None, None) => ("AND ?2 = ?2".to_string(), "DESC", 0),
        };
        let sql = format!(
            "SELECT from_account, msg_id, peer, dir, kind, type, from_device, server_ms, sent_at,
               ask_id, by, status, plain, seq, got_ms FROM people_messages
             WHERE peer = ?1 AND kind = 'chat' {cond} ORDER BY {at} {order}, rowid {order} LIMIT ?3"
        );
        let c = self.c();
        let Ok(mut q) = c.prepare(&sql) else {
            return vec![];
        };
        let mut rows: Vec<Message> = q
            .query_map(params![peer, edge, limit as i64], row_message)
            .map(|r| r.flatten().collect())
            .unwrap_or_default();
        if order == "DESC" {
            rows.reverse();
        }
        rows
    }

    /// Whether there is anything said before this time in a conversation.
    pub fn said_before(&self, peer: &str, at: i64) -> bool {
        self.c()
            .query_row(
                "SELECT 1 FROM people_messages WHERE peer = ?1 AND kind = 'chat'
                   AND coalesce(server_ms, got_ms) < ?2 LIMIT 1",
                params![peer, at],
                |_| Ok(()),
            )
            .is_ok()
    }

    /// The last line of each conversation with someone (not my own `self.*`), by person.
    pub fn last_lines(&self) -> BTreeMap<String, Message> {
        let c = self.c();
        let Ok(mut q) = c.prepare(
            "SELECT from_account, msg_id, peer, dir, kind, type, from_device, server_ms, sent_at,
               ask_id, by, status, plain, seq, got_ms FROM people_messages m
             WHERE kind = 'chat' AND rowid = (SELECT rowid FROM people_messages x
               WHERE x.peer = m.peer AND x.kind = 'chat'
               ORDER BY coalesce(x.server_ms, x.got_ms) DESC, x.rowid DESC LIMIT 1)",
        ) else {
            return BTreeMap::new();
        };
        q.query_map([], row_message)
            .map(|r| r.flatten().map(|m| (m.peer.clone(), m)).collect())
            .unwrap_or_default()
    }

    /// How many of their sentences in each conversation came after it was last looked at here or
    /// on a device of mine. What came over in history from another device never counts (only what
    /// this computer read off its own mailbox has a `seq`), and neither does what was taken back.
    pub fn unread(&self) -> BTreeMap<String, i64> {
        let c = self.c();
        let Ok(mut q) = c.prepare(
            "SELECT m.peer, count(*) FROM people_messages m LEFT JOIN people_reads r ON r.peer = m.peer
             WHERE m.dir = 'in' AND m.kind = 'chat' AND m.type = 'chat.say' AND m.seq IS NOT NULL
               AND m.status = 'ok' AND coalesce(m.server_ms, m.got_ms) > coalesce(r.upto_ms, 0)
             GROUP BY m.peer",
        ) else {
            return BTreeMap::new();
        };
        q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map(|r| r.flatten().collect())
            .unwrap_or_default()
    }

    /// Looked at up to this sentence (here or on a device of mine): never goes back. A sentence not
    /// here yet is kept by its id and counted once it comes ([`PeopleDb::settle_reads`]).
    pub fn read_upto(&self, peer: &str, msg_id: &str, now: i64) -> Result<bool, String> {
        let c = self.c();
        let at: Option<i64> = c
            .query_row(
                "SELECT coalesce(server_ms, got_ms) FROM people_messages WHERE peer = ?1 AND msg_id = ?2",
                params![peer, msg_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(e)?;
        let was: i64 = c
            .query_row(
                "SELECT upto_ms FROM people_reads WHERE peer = ?1",
                params![peer],
                |r| r.get(0),
            )
            .optional()
            .map_err(e)?
            .unwrap_or(0);
        match at {
            Some(t) if t <= was => Ok(false),
            Some(t) => c
                .execute(
                    "INSERT INTO people_reads (peer, upto_ms, upto_msg_id, updated_ms) VALUES (?1, ?2, NULL, ?3)
                     ON CONFLICT(peer) DO UPDATE SET upto_ms = excluded.upto_ms, upto_msg_id = NULL,
                       updated_ms = excluded.updated_ms",
                    params![peer, t, now],
                )
                .map(|_| true)
                .map_err(e),
            None => c
                .execute(
                    "INSERT INTO people_reads (peer, upto_ms, upto_msg_id, updated_ms) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(peer) DO UPDATE SET upto_msg_id = excluded.upto_msg_id,
                       updated_ms = excluded.updated_ms",
                    params![peer, was, msg_id, now],
                )
                .map(|_| false)
                .map_err(e),
        }
    }

    /// A sentence looked at elsewhere that has come here since: counted now. True when any did.
    pub fn settle_reads(&self, now: i64) -> Result<bool, String> {
        let waiting: Vec<(String, String)> = {
            let c = self.c();
            let mut q = c
                .prepare("SELECT peer, upto_msg_id FROM people_reads WHERE upto_msg_id IS NOT NULL")
                .map_err(e)?;
            q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(e)?
                .flatten()
                .collect()
        };
        let mut any = false;
        for (peer, id) in waiting {
            any |= self.read_upto(&peer, &id, now)?;
        }
        Ok(any)
    }

    /// What was written to someone and not sent yet (this computer only).
    pub fn draft(&self, peer: &str) -> Option<String> {
        self.c()
            .query_row(
                "SELECT text FROM people_drafts WHERE peer = ?1",
                params![peer],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    /// Keeps it; empty takes it away.
    pub fn set_draft(&self, peer: &str, text: &str, now: i64) -> Result<(), String> {
        let c = self.c();
        if text.trim().is_empty() {
            c.execute("DELETE FROM people_drafts WHERE peer = ?1", params![peer])
        } else {
            c.execute(
                "INSERT INTO people_drafts (peer, text, updated_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(peer) DO UPDATE SET text = excluded.text, updated_ms = excluded.updated_ms",
                params![peer, text, now],
            )
        }
        .map(|_| ())
        .map_err(e)
    }

    /// Everyone something is written to and not sent.
    pub fn drafted(&self) -> Vec<String> {
        let c = self.c();
        let Ok(mut q) = c.prepare("SELECT peer FROM people_drafts") else {
            return vec![];
        };
        q.query_map([], |r| r.get(0))
            .map(|r| r.flatten().collect())
            .unwrap_or_default()
    }

    /// One of the server's lists as last fetched (`contacts`, `requests`, `blocks`, `code`).
    pub fn list(&self, name: &str) -> Option<(Value, i64)> {
        self.c()
            .query_row(
                "SELECT json, updated_ms FROM people_lists WHERE name = ?1",
                params![name],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
            .map(|(j, at)| (serde_json::from_str(&j).unwrap_or(Value::Null), at))
    }

    /// Keeps one; true when it is not what was kept.
    pub fn set_list(&self, name: &str, v: &Value, now: i64) -> Result<bool, String> {
        if self.list(name).is_some_and(|(x, _)| &x == v) {
            return Ok(false);
        }
        self.c()
            .execute(
                "INSERT INTO people_lists (name, json, updated_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(name) DO UPDATE SET json = excluded.json, updated_ms = excluded.updated_ms",
                params![name, v.to_string(), now],
            )
            .map(|_| true)
            .map_err(e)
    }

    /// Where a file of a conversation was kept on this computer: `(path, state)`.
    pub fn file(&self, blob_id: &str) -> Option<(Option<String>, String)> {
        self.c()
            .query_row(
                "SELECT path, state FROM people_files WHERE blob_id = ?1",
                params![blob_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .ok()
            .flatten()
    }

    /// Keeps where one is (`state`: `kept`, `expired`).
    #[allow(clippy::too_many_arguments)]
    pub fn set_file(
        &self,
        blob_id: &str,
        msg_id: &str,
        peer: &str,
        path: Option<&str>,
        meta: &Value,
        state: &str,
        now: i64,
    ) -> Result<(), String> {
        self.c()
            .execute(
                "INSERT INTO people_files (blob_id, msg_id, path, meta, got_ms, peer, state)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(blob_id) DO UPDATE SET path = excluded.path, state = excluded.state,
                   got_ms = excluded.got_ms",
                params![blob_id, msg_id, path, meta.to_string(), now, peer, state],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// The files kept of one conversation, or of one sentence of it; their rows go.
    pub fn take_files(&self, peer: &str, msg_id: Option<&str>) -> Vec<String> {
        let c = self.c();
        let (sql, by): (&str, &str) = match msg_id {
            Some(m) => (
                "SELECT path FROM people_files WHERE peer = ?1 AND msg_id = ?2",
                m,
            ),
            None => (
                "SELECT path FROM people_files WHERE peer = ?1 AND ?2 = ?2",
                "",
            ),
        };
        let paths: Vec<String> = c
            .prepare(sql)
            .and_then(|mut q| {
                q.query_map(params![peer, by], |r| r.get::<_, Option<String>>(0))
                    .map(|r| r.flatten().flatten().collect())
            })
            .unwrap_or_default();
        let del = match msg_id {
            Some(_) => "DELETE FROM people_files WHERE peer = ?1 AND msg_id = ?2",
            None => "DELETE FROM people_files WHERE peer = ?1 AND ?2 = ?2",
        };
        let _ = c.execute(del, params![peer, by]);
        paths
    }

    /// Everything a person at this computer had of contacts goes (signed out, the last phone
    /// removed): the files' paths, to delete.
    pub fn all_files(&self) -> Vec<String> {
        let c = self.c();
        c.prepare("SELECT path FROM people_files WHERE path IS NOT NULL")
            .and_then(|mut q| {
                q.query_map([], |r| r.get::<_, String>(0))
                    .map(|r| r.flatten().collect())
            })
            .unwrap_or_default()
    }

    /// Sets a kept message's status, and its plaintext when given.
    pub fn set_message_status(
        &self,
        from_account: &str,
        msg_id: &str,
        status: &str,
        plain: Option<&Value>,
    ) -> Result<(), String> {
        match plain {
            Some(p) => self.c().execute(
                "UPDATE people_messages SET status = ?3, plain = ?4 WHERE from_account = ?1 AND msg_id = ?2",
                params![from_account, msg_id, status, p.to_string()],
            ),
            None => self.c().execute(
                "UPDATE people_messages SET status = ?3 WHERE from_account = ?1 AND msg_id = ?2",
                params![from_account, msg_id, status],
            ),
        }
        .map(|_| ())
        .map_err(e)
    }

    /// What the server answered for something I sent.
    pub fn set_sent(&self, me: &str, msg_id: &str, seq: i64, server_ms: i64) -> Result<(), String> {
        self.c().execute(
                "UPDATE people_messages SET status = 'sent', seq = ?3, server_ms = ?4 WHERE from_account = ?1 AND msg_id = ?2",
                params![me, msg_id, seq, server_ms],
            )
            .map(|_| ())
            .map_err(e)
    }

    fn rows(&self, sql: &str, p: impl rusqlite::Params) -> Vec<Message> {
        let c = self.c();
        let Ok(mut q) = c.prepare(sql) else {
            return vec![];
        };
        q.query_map(p, row_message)
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default()
    }

    const COLS: &'static str = "from_account, msg_id, peer, dir, kind, type, from_device, server_ms, sent_at, ask_id, by, status, plain, seq, got_ms";

    /// One message.
    pub fn message(&self, from_account: &str, msg_id: &str) -> Option<Message> {
        self.rows(
            &format!(
                "SELECT {} FROM people_messages WHERE from_account = ?1 AND msg_id = ?2",
                Self::COLS
            ),
            params![from_account, msg_id],
        )
        .pop()
    }

    /// A conversation, oldest first: in the server's order; what the server has not taken yet (or
    /// never will) where it was written.
    pub fn conversation(&self, peer: &str) -> Vec<Message> {
        self.rows(
            &format!(
                "SELECT {} FROM people_messages WHERE peer = ?1
                 ORDER BY coalesce(server_ms, got_ms), got_ms, rowid",
                Self::COLS
            ),
            params![peer],
        )
    }

    /// Everything that hangs on one matter with one person: what was said about it and its events
    /// (the one copy the window and the contacts both show, CC-182, CC-405). By person and matter:
    /// a web visitor's thread (`web:…`) and a contact never share a matter, whatever its id.
    pub fn about(&self, peer: &str, ask_id: &str) -> Vec<Message> {
        self.rows(
            &format!(
                "SELECT {} FROM people_messages WHERE peer = ?1 AND ask_id = ?2
                 ORDER BY coalesce(server_ms, got_ms), got_ms, rowid",
                Self::COLS
            ),
            params![peer, ask_id],
        )
    }

    /// What a new device of mine gets as history (`self.history.batch`): what was said and the
    /// matters' events, readable, since `since_ms`, in the server's order.
    pub fn history(&self, since_ms: i64) -> Vec<Message> {
        self.rows(
            &format!(
                "SELECT {} FROM people_messages WHERE kind IN ('chat', 'ask', 'contact')
                   AND status IN ('ok', 'sent') AND server_ms IS NOT NULL AND server_ms >= ?1
                   AND peer NOT LIKE 'web:%'
                 ORDER BY peer, server_ms, got_ms, rowid",
                Self::COLS
            ),
            params![since_ms],
        )
    }

    // ------------------------------------------------------------ the outbox

    /// Told each time something is put in the outbox: the runtime sends it then, not at its next
    /// look at the clock (checkpoint A: every message of this computer waited up to 5 s).
    pub fn queued(&self) -> std::sync::Arc<tokio::sync::Notify> {
        self.queued.clone()
    }

    /// Queues a message to send.
    pub fn queue(&self, o: &Outgoing) -> Result<(), String> {
        queue(&self.c(), o)?;
        self.queued.notify_one();
        Ok(())
    }

    /// Queues a message and keeps it in its conversation, both or neither: a stop in between would
    /// send what is not in the conversation, or show what never goes.
    pub fn queue_said(&self, o: &Outgoing, m: &Message) -> Result<(), String> {
        self.queue_said_with(o, m, &|_| Ok(()))
    }

    /// [`PeopleDb::queue_said`] with `also` in the same transaction: an error there, and nothing is
    /// queued or kept either.
    pub(crate) fn queue_said_with(
        &self,
        o: &Outgoing,
        m: &Message,
        also: &dyn Fn(&Connection) -> Result<(), String>,
    ) -> Result<(), String> {
        let c = self.c();
        let tx = c.unchecked_transaction().map_err(e)?;
        queue(&tx, o)?;
        insert_message(&tx, m)?;
        also(&tx)?;
        tx.commit().map_err(e)?;
        self.queued.notify_one();
        Ok(())
    }

    /// Everything waiting, in the order queued.
    pub fn outbox(&self) -> Vec<Outgoing> {
        let c = self.c();
        let Ok(mut q) = c.prepare(
            "SELECT msg_id, to_account, kind, plain, push_class, blob_ids, only_device, dev_seq, tries, next_ms,
               last_error, created_ms FROM people_outbox ORDER BY created_ms, rowid",
        ) else {
            return vec![];
        };
        q.query_map([], |r| {
            Ok(Outgoing {
                msg_id: r.get(0)?,
                to_account: r.get(1)?,
                kind: r.get(2)?,
                plain: r.get(3)?,
                push_class: r.get(4)?,
                blob_ids: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
                only_device: r.get(6)?,
                dev_seq: r.get::<_, Option<i64>>(7)?.map(|n| n as u64),
                tries: r.get(8)?,
                next_ms: r.get(9)?,
                last_error: r.get(10)?,
                created_ms: r.get(11)?,
            })
        })
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default()
    }

    /// After a failed try.
    pub fn retry_later(
        &self,
        msg_id: &str,
        tries: i64,
        next_ms: i64,
        why: &str,
    ) -> Result<(), String> {
        self.c().execute(
                "UPDATE people_outbox SET tries = ?2, next_ms = ?3, last_error = ?4 WHERE msg_id = ?1",
                params![msg_id, tries, next_ms, why],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// Fixes the running number at the first try.
    pub fn set_outgoing_seq(&self, msg_id: &str, dev_seq: u64) -> Result<(), String> {
        self.c()
            .execute(
                "UPDATE people_outbox SET dev_seq = ?2 WHERE msg_id = ?1",
                params![msg_id, dev_seq as i64],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// Done with a queued message (sent, or given up).
    pub fn unqueue(&self, msg_id: &str) -> Result<(), String> {
        self.c()
            .execute(
                "DELETE FROM people_outbox WHERE msg_id = ?1",
                params![msg_id],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// This device's next running number for `to_account` (from 1).
    pub fn next_out_seq(&self, to_account: &str) -> Result<u64, String> {
        self.next_out_seq_from(to_account, 0)
    }

    /// The number [`PeopleDb::next_out_seq_from`] would give, without taking it.
    pub fn peek_out_seq(&self, to_account: &str, floor: u64) -> u64 {
        self.c()
            .query_row(
                "SELECT last FROM people_out_seq WHERE to_account = ?1",
                params![to_account],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .ok()
            .flatten()
            .map_or(floor, |n| n as u64)
            + 1
    }

    /// The next running number for `to_account`; with no row (the ledger was lost) it goes on
    /// after `floor`, the end of the block kept in the keychain (protocol-people 6,
    /// send numbers never go backwards).
    pub fn next_out_seq_from(&self, to_account: &str, floor: u64) -> Result<u64, String> {
        self.c()
            .query_row(
                "INSERT INTO people_out_seq (to_account, last) VALUES (?1, ?2 + 1)
                 ON CONFLICT(to_account) DO UPDATE SET last = last + 1 RETURNING last",
                params![to_account, floor as i64],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n as u64)
            .map_err(e)
    }

    /// Gives `n` back when it is the last one taken for `to_account` (a message given up before
    /// the server took it).
    pub fn release_out_seq(&self, to_account: &str, n: u64) -> Result<(), String> {
        self.c()
            .execute(
                "UPDATE people_out_seq SET last = last - 1 WHERE to_account = ?1 AND last = ?2",
                params![to_account, n as i64],
            )
            .map(|_| ())
            .map_err(e)
    }

    // ------------------------------------------------------------ the mailbox cursor and running numbers

    /// How far this device read its mailbox.
    pub fn cursor(&self, device: &str) -> i64 {
        self.c()
            .query_row(
                "SELECT seq FROM people_cursor WHERE device_id = ?1",
                params![device],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
            .unwrap_or(0)
    }

    /// Read up to `seq`.
    pub fn set_cursor(&self, device: &str, seq: i64) -> Result<(), String> {
        self.c()
            .execute(
                "INSERT INTO people_cursor (device_id, seq) VALUES (?1, ?2)
                 ON CONFLICT(device_id) DO UPDATE SET seq = max(seq, excluded.seq)",
                params![device, seq],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// The highest running number seen from `from_device` to `to_account`, and the numbers skipped
    /// (number → when the skip was seen; negative once its line was written); none: never seen.
    pub fn dev_seq(
        &self,
        from_device: &str,
        to_account: &str,
    ) -> Option<(u64, BTreeMap<u64, i64>)> {
        self.c().query_row(
                "SELECT max_seq, missing FROM people_dev_seq WHERE from_device = ?1 AND to_account = ?2",
                params![from_device, to_account],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
            .map(|(m, s)| {
                let missing: BTreeMap<String, i64> = serde_json::from_str(&s).unwrap_or_default();
                (
                    m as u64,
                    missing
                        .into_iter()
                        .filter_map(|(k, v)| Some((k.parse().ok()?, v)))
                        .collect(),
                )
            })
    }

    /// Keeps the highest number and the skipped ones; `peer`: whose conversation a skip shows in.
    pub fn set_dev_seq(
        &self,
        from_device: &str,
        to_account: &str,
        max: u64,
        missing: &BTreeMap<u64, i64>,
        peer: &str,
    ) -> Result<(), String> {
        let m: BTreeMap<String, i64> = missing.iter().map(|(k, v)| (k.to_string(), *v)).collect();
        self.c().execute(
                "INSERT INTO people_dev_seq (from_device, to_account, max_seq, missing, peer) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(from_device, to_account) DO UPDATE SET max_seq = excluded.max_seq,
                   missing = excluded.missing, peer = excluded.peer",
                params![from_device, to_account, max as i64, serde_json::to_string(&m).expect("json"), peer],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// Every skip still open: `(from_device, to_account, peer, number, seen at)`.
    pub fn gaps(&self) -> Vec<(String, String, String, u64, i64)> {
        let c = self.c();
        let Ok(mut q) = c.prepare(
            "SELECT from_device, to_account, coalesce(peer, ''), missing FROM people_dev_seq WHERE missing != '{}'",
        ) else {
            return vec![];
        };
        let rows: Vec<(String, String, String, String)> = q
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default();
        let mut out = vec![];
        for (d, a, p, s) in rows {
            let m: BTreeMap<String, i64> = serde_json::from_str(&s).unwrap_or_default();
            for (k, at) in m {
                if let Ok(n) = k.parse() {
                    out.push((d.clone(), a.clone(), p.clone(), n, at));
                }
            }
        }
        out
    }

    // ------------------------------------------------------------ my own devices' shared data

    /// Keeps a `self.*` value under `key` unless a newer one is kept (the server's time decides).
    pub fn put_self_meta(&self, key: &str, v: &Value, server_ms: i64) -> Result<bool, String> {
        self.c()
            .execute(
                "INSERT INTO people_self_meta (key, json, server_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET json = excluded.json, server_ms = excluded.server_ms
                 WHERE excluded.server_ms >= people_self_meta.server_ms",
                params![key, v.to_string(), server_ms],
            )
            .map(|n| n == 1)
            .map_err(e)
    }

    /// A `self.*` value.
    pub fn self_meta(&self, key: &str) -> Option<Value> {
        self.c()
            .query_row(
                "SELECT json FROM people_self_meta WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
    }

    /// Every `self.*` value whose key starts with `prefix`.
    pub fn self_meta_like(&self, prefix: &str) -> Vec<(String, Value)> {
        let c = self.c();
        let Ok(mut q) = c.prepare("SELECT key, json FROM people_self_meta WHERE substr(key, 1, length(?1)) = ?1 ORDER BY key")
        else {
            return vec![];
        };
        q.query_map(params![prefix], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map(|it| {
            it.filter_map(Result::ok)
                .filter_map(|(k, j)| Some((k, serde_json::from_str(&j).ok()?)))
                .collect()
        })
        .unwrap_or_default()
    }

    // ------------------------------------------------------------ the security log

    /// One line (no content, never: architecture 13.1 line 10).
    pub fn log_security(
        &self,
        now: i64,
        what: &str,
        from_account: Option<&str>,
        from_device: Option<&str>,
        msg_id: Option<&str>,
    ) {
        let _ = self.c().execute(
            "INSERT INTO people_security_log (at_ms, what, from_account, from_device, msg_id) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![now, what, from_account, from_device, msg_id],
        );
    }

    /// The security log, oldest first: `(at, what, from_account, from_device, msg_id)`.
    pub fn security_log(&self) -> Vec<SecurityLine> {
        let c = self.c();
        let Ok(mut q) = c.prepare(
            "SELECT at_ms, what, from_account, from_device, msg_id FROM people_security_log ORDER BY rowid",
        ) else {
            return vec![];
        };
        q.query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default()
    }

    // ------------------------------------------------------------ new devices asking for the keys

    /// A join as this computer keeps it.
    pub fn join(&self, id: &str) -> Option<Value> {
        self.c()
            .query_row(
                "SELECT json FROM people_joins WHERE join_msg_id = ?1",
                params![id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
    }

    /// Keeps a join.
    pub fn set_join(&self, id: &str, v: &Value, now: i64) -> Result<(), String> {
        self.c().execute(
                "INSERT INTO people_joins (join_msg_id, json, updated_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(join_msg_id) DO UPDATE SET json = excluded.json, updated_ms = excluded.updated_ms",
                params![id, v.to_string(), now],
            )
            .map(|_| ())
            .map_err(e)
    }

    /// Every join, oldest first.
    pub fn joins(&self) -> Vec<Value> {
        let c = self.c();
        let Ok(mut q) = c.prepare("SELECT json FROM people_joins ORDER BY updated_ms") else {
            return vec![];
        };
        q.query_map([], |r| r.get::<_, String>(0))
            .map(|it| {
                it.filter_map(Result::ok)
                    .filter_map(|s| serde_json::from_str(&s).ok())
                    .collect()
            })
            .unwrap_or_default()
    }
}
