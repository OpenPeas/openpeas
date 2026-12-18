//! The window of a matter, seen by both people:
//! everything in the task this computer opened for someone else's matter —
//! what I said, what Claude said, the commands with what they printed, the other steps — goes to
//! the person who entrusted it, a batch at a time (`ask.log`), and both see the same copy, in time
//! order, in the matter. Nothing of my other windows.
//!
//! One table (`ask_log`) holds it on both sides: on the taker's computer the lines this computer
//! numbered from its task ([`record`], sent by [`pump`]), on every other device the lines that came
//! ([`take_in`]). Lines are numbered by the taker's computer in the order first seen (`n`), a line
//! that changed later goes again under its number with a higher `v`; a receiver keeps the highest.
//! Holes (a device added later, a mailbox expired) are asked for again (`ask.log.want`).
//!
//! Before anything goes: long texts cut (the start and the end of an output kept), a line that
//! looks like a key, a token or a password ([`crate::outgoing::looks_secret`], the rule everything
//! sent to another person goes through) replaced whole, the task's folder made relative and the
//! home folder `~`. My own devices see that same copy.

use crate::ask::{self, AskRow};
use crate::ask_take::{Desk, auto_today, count_auto};
use crate::outgoing::looks_secret;
use crate::people::db::PeopleDb;
use crate::people::node::{Api, Node, Phones};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;

/// The batch.
pub const TYPE: &str = "ask.log";
/// Asked for again from a number on.
pub const WANT: &str = "ask.log.want";
/// What a device says when it takes both (protocol-people 1.2).
pub const CAP: &str = "asklog/1";
/// One matter's batches at most this often, while few went to that person in the last 24 hours.
pub const EVERY_MS: i64 = 15_000;
/// After [`SLOWER_AFTER`] batches in 24 hours, at most this often.
pub const SLOWER_MS: i64 = 60_000;
/// After [`SLOWEST_AFTER`], at most this often.
pub const SLOWEST_MS: i64 = 5 * 60_000;
/// See [`SLOWER_MS`].
pub const SLOWER_AFTER: usize = 150;
/// See [`SLOWEST_MS`].
pub const SLOWEST_AFTER: usize = 300;
/// Batches to one person in 24 hours at most (the server lets 1000 of `chat` and `ask` through a
/// day for two people; the rest is for what they say and the matter's own steps). What is left
/// waits, nothing is dropped.
pub const A_DAY: usize = 500;

/// How long a matter's next batch waits, by how many went to that person in the last 24 hours.
pub fn every(today: usize) -> i64 {
    if today >= SLOWEST_AFTER {
        SLOWEST_MS
    } else if today >= SLOWER_AFTER {
        SLOWER_MS
    } else {
        EVERY_MS
    }
}
/// The lines of one batch together, as JSON (an envelope holds about 42 KiB of plaintext).
pub const BATCH_BYTES: usize = 30_000;
/// Words said, at most.
pub const TEXT_MAX: usize = 6000;
/// A command, at most.
pub const COMMAND_MAX: usize = 2000;
/// An output keeps this much of its start and of its end.
pub const OUTPUT_HEAD: usize = 1500;
/// See [`OUTPUT_HEAD`].
pub const OUTPUT_TAIL: usize = 1500;
/// What a hidden line becomes.
pub const HIDDEN: &str = "••••••";
/// A hole is asked for at most this often by one device, and done at most this often.
pub const WANT_EVERY_MS: i64 = 10 * 60_000;
/// The day's batches are counted under this ([`count_auto`]).
const COUNTED: &str = "log";

/// The table (store.rs `PEOPLE_MIGRATIONS` step 9).
pub const TABLES: &str =
    "CREATE TABLE ask_log (ask_id TEXT NOT NULL, n INTEGER NOT NULL, v INTEGER NOT NULL,
        at TEXT NOT NULL, key TEXT, entry TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 1,
        rev INTEGER NOT NULL, PRIMARY KEY (ask_id, n));
     CREATE INDEX ask_log_key ON ask_log (ask_id, key);
     CREATE TABLE ask_log_state (ask_id TEXT PRIMARY KEY, last INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL DEFAULT 0, sent_ms INTEGER NOT NULL DEFAULT 0,
        want_ms INTEGER NOT NULL DEFAULT 0, wanted_ms INTEGER NOT NULL DEFAULT 0);";

// ================================================================ shaping one line

/// The first `max` characters.
fn chars(s: &str, max: usize) -> (String, bool) {
    if s.chars().count() <= max {
        (s.to_string(), false)
    } else {
        (s.chars().take(max).collect(), true)
    }
}

/// The start and the end of an output, a line `…` between.
fn ends(s: &str) -> (String, bool) {
    let n = s.chars().count();
    if n <= OUTPUT_HEAD + OUTPUT_TAIL {
        return (s.to_string(), false);
    }
    let head: String = s.chars().take(OUTPUT_HEAD).collect();
    let tail: String = s.chars().skip(n - OUTPUT_TAIL).collect();
    (format!("{head}\n…\n{tail}"), true)
}

/// Each line that looks like a secret, hidden whole; how many were.
pub fn mask(s: &str) -> (String, u32) {
    if !looks_secret(s) {
        return (s.to_string(), 0);
    }
    let mut hidden = 0;
    let lines: Vec<&str> = s
        .split('\n')
        .map(|l| {
            if looks_secret(l) {
                hidden += 1;
                HIDDEN
            } else {
                l
            }
        })
        .collect();
    // Something only the whole says (a key cut over two lines): all of it.
    if hidden == 0 {
        return (HIDDEN.to_string(), s.split('\n').count() as u32);
    }
    (lines.join("\n"), hidden)
}

/// `path` wherever it stands whole in `s` (not the start of a longer name): `path/x` becomes
/// `{inside}x`, `path` alone `{alone}`.
fn swap_path(s: &str, path: &str, inside: &str, alone: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find(path) {
        let after = &rest[i + path.len()..];
        let next = after.chars().next();
        let whole = next.is_none_or(|c| !(c.is_alphanumeric() || "._-".contains(c)));
        out.push_str(&rest[..i]);
        if !whole {
            out.push_str(path);
            rest = after;
        } else if next == Some('/') {
            out.push_str(inside);
            rest = &after[1..];
        } else {
            out.push_str(alone);
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// `folder` (a project's) made relative wherever it stands whole in `s`.
pub fn plain_path(s: &str, folder: &str) -> String {
    let f = folder.trim_end_matches('/');
    if f.len() > 1 {
        swap_path(s, f, "", ".")
    } else {
        s.to_string()
    }
}

/// Paths of this computer: the task's folder relative, the home folder `~`.
fn paths(s: &str, folder: Option<&str>, home: Option<&str>) -> String {
    let mut out = s.to_string();
    if let Some(f) = folder
        .map(|f| f.trim_end_matches('/'))
        .filter(|f| f.len() > 1)
    {
        out = swap_path(&out, f, "", ".");
    }
    if let Some(h) = home
        .map(|h| h.trim_end_matches('/'))
        .filter(|h| h.len() > 1)
    {
        out = swap_path(&out, h, "~/", "~");
    }
    out
}

/// A line of the window as it goes out: cut, hidden, its paths made plain. Fields it does not know
/// are left out.
pub fn shape(raw: &Value, folder: Option<&str>, home: Option<&str>) -> Value {
    let mut e = json!({ "at": raw["at"], "who": raw["who"] });
    let mut cut = false;
    let mut hidden = 0;
    let mut text = |k: &str, e: &mut Value, max: Option<usize>| {
        let Some(s) = raw[k].as_str() else { return };
        let s = paths(s, folder, home);
        let (s, c) = match max {
            Some(m) => chars(&s, m),
            None => ends(&s),
        };
        let (s, h) = mask(&s);
        cut |= c;
        hidden += h;
        e[k] = json!(s);
    };
    text("text", &mut e, Some(TEXT_MAX));
    text("command", &mut e, Some(COMMAND_MAX));
    text("output", &mut e, None);
    text("file", &mut e, Some(COMMAND_MAX));
    text("what", &mut e, Some(COMMAND_MAX));
    for k in ["via", "mid", "kind", "outcome", "ms", "error", "running"] {
        if !raw[k].is_null() {
            e[k] = raw[k].clone();
        }
    }
    if let Some(fs) = raw["files"].as_array() {
        let names: Vec<Value> = fs
            .iter()
            .filter_map(Value::as_str)
            .map(|f| {
                let (f, h) = mask(&chars(f, 200).0);
                hidden += h;
                json!(f)
            })
            .collect();
        e["files"] = json!(names);
    }
    if cut {
        e["cut"] = json!(true);
    }
    if hidden > 0 {
        e["masked"] = json!(hidden);
    }
    e
}

/// What tells a line from the others while it changes (a command gets its output, a helper comes
/// back): who, when, and what it is.
fn key_of(e: &Value) -> String {
    let what = ["text", "command", "file", "what", "kind"]
        .iter()
        .find_map(|k| e[*k].as_str())
        .unwrap_or("");
    let what: String = what.chars().take(200).collect();
    format!(
        "{}|{}|{}",
        e["who"].as_str().unwrap_or(""),
        e["at"].as_str().unwrap_or(""),
        what
    )
}

// ================================================================ the table

fn bump(c: &rusqlite::Connection, ask_id: &str) -> rusqlite::Result<i64> {
    c.execute(
        "INSERT INTO ask_log_state (ask_id, rev) VALUES (?1, 1)
         ON CONFLICT(ask_id) DO UPDATE SET rev = rev + 1",
        params![ask_id],
    )?;
    c.query_row(
        "SELECT rev FROM ask_log_state WHERE ask_id = ?1",
        params![ask_id],
        |r| r.get(0),
    )
}

/// What is kept of one matter's window: the biggest number heard of, the change count, when a batch
/// last went, when a hole was last asked for, when one was last done.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct State {
    /// The biggest number the taker's computer had.
    pub last: i64,
    /// Changes here.
    pub rev: i64,
    /// A batch went at.
    pub sent_ms: i64,
    /// I asked for a hole at.
    pub want_ms: i64,
    /// I sent again what was asked for at.
    pub wanted_ms: i64,
}

/// [`State`].
pub fn state(db: &PeopleDb, ask_id: &str) -> State {
    db.with_conn(|c| {
        c.query_row(
            "SELECT last, rev, sent_ms, want_ms, wanted_ms FROM ask_log_state WHERE ask_id = ?1",
            params![ask_id],
            |r| {
                Ok(State {
                    last: r.get(0)?,
                    rev: r.get(1)?,
                    sent_ms: r.get(2)?,
                    want_ms: r.get(3)?,
                    wanted_ms: r.get(4)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or_default()
    })
}

fn set_state(db: &PeopleDb, ask_id: &str, col: &str, v: i64) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            &format!(
                "INSERT INTO ask_log_state (ask_id, {col}) VALUES (?1, ?2)
                 ON CONFLICT(ask_id) DO UPDATE SET {col} = excluded.{col}"
            ),
            params![ask_id, v],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
}

/// My task's lines as they are now ([`crate::engine::Engine::ask_transcript`]), shaped and numbered:
/// a new one gets the next number, one that changed its next version; both wait to go. How many.
pub fn record(
    db: &PeopleDb,
    ask_id: &str,
    raw: &[Value],
    folder: Option<&str>,
    home: Option<&str>,
) -> Result<usize, String> {
    let lines: Vec<Value> = raw.iter().map(|r| shape(r, folder, home)).collect();
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let mut kept: HashMap<String, (i64, i64, String)> = HashMap::new();
        {
            let mut q = tx.prepare("SELECT key, n, v, entry FROM ask_log WHERE ask_id = ?1")?;
            let rows = q.query_map(params![ask_id], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?;
            for (k, n, v, e) in rows.flatten() {
                if let Some(k) = k {
                    kept.insert(k, (n, v, e));
                }
            }
        }
        let mut last: i64 = tx
            .query_row(
                "SELECT coalesce(max(n), 0) FROM ask_log WHERE ask_id = ?1",
                params![ask_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let mut moved = 0;
        for e in &lines {
            let key = key_of(e);
            let body = e.to_string();
            let at = e["at"].as_str().unwrap_or("");
            match kept.get(&key) {
                Some((_, _, old)) if *old == body => {}
                Some((n, v, _)) => {
                    let rev = bump(&tx, ask_id)?;
                    tx.execute(
                        "UPDATE ask_log SET v = ?3, entry = ?4, at = ?5, sent = 0, rev = ?6
                         WHERE ask_id = ?1 AND n = ?2",
                        params![ask_id, n, v + 1, body, at, rev],
                    )?;
                    kept.insert(key, (*n, v + 1, body));
                    moved += 1;
                }
                None => {
                    last += 1;
                    let rev = bump(&tx, ask_id)?;
                    tx.execute(
                        "INSERT INTO ask_log (ask_id, n, v, at, key, entry, sent, rev)
                         VALUES (?1, ?2, 1, ?3, ?4, ?5, 0, ?6)",
                        params![ask_id, last, at, key, body, rev],
                    )?;
                    kept.insert(key, (last, 1, body));
                    moved += 1;
                }
            }
        }
        if moved > 0 {
            tx.execute(
                "UPDATE ask_log_state SET last = max(last, ?2) WHERE ask_id = ?1",
                params![ask_id, last],
            )?;
        }
        tx.commit()?;
        Ok(moved)
    })
    .map_err(|e: rusqlite::Error| e.to_string())
}

fn with_number(n: i64, v: i64, entry: &str) -> Option<Value> {
    let mut e: Value = serde_json::from_str(entry).ok()?;
    let m = e.as_object_mut()?;
    m.insert("n".into(), json!(n));
    m.insert("v".into(), json!(v));
    Some(e)
}

/// The lines waiting to go, oldest number first, as many as fit in one batch (at least one).
pub fn batch(db: &PeopleDb, ask_id: &str) -> Vec<Value> {
    let rows: Vec<(i64, i64, String)> = db.with_conn(|c| {
        c.prepare(
            "SELECT n, v, entry FROM ask_log WHERE ask_id = ?1 AND sent = 0 ORDER BY n LIMIT 500",
        )
        .and_then(|mut q| {
            q.query_map(params![ask_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map(|r| r.flatten().collect())
        })
        .unwrap_or_default()
    });
    let mut out = vec![];
    let mut size = 0;
    for (n, v, entry) in rows {
        let Some(e) = with_number(n, v, &entry) else {
            continue;
        };
        let len = e.to_string().len() + 1;
        if !out.is_empty() && size + len > BATCH_BYTES {
            break;
        }
        size += len;
        out.push(e);
    }
    out
}

/// These went (as these versions: one changed meanwhile waits on).
fn sent(db: &PeopleDb, ask_id: &str, lines: &[Value]) -> Result<(), String> {
    db.with_conn(|c| {
        for e in lines {
            c.execute(
                "UPDATE ask_log SET sent = 1 WHERE ask_id = ?1 AND n = ?2 AND v = ?3",
                params![ask_id, e["n"].as_i64(), e["v"].as_i64()],
            )?;
        }
        Ok(())
    })
    .map_err(|e: rusqlite::Error| e.to_string())
}

/// The biggest number held with none missing below it.
pub fn have(db: &PeopleDb, ask_id: &str) -> i64 {
    let ns: Vec<i64> = db.with_conn(|c| {
        c.prepare("SELECT n FROM ask_log WHERE ask_id = ?1 ORDER BY n")
            .and_then(|mut q| {
                q.query_map(params![ask_id], |r| r.get(0))
                    .map(|r| r.flatten().collect())
            })
            .unwrap_or_default()
    });
    let mut h = 0;
    for n in ns {
        if n == h + 1 {
            h = n;
        } else if n > h + 1 {
            break;
        }
    }
    h
}

/// A batch that came (`ask.log`), from the taker or from another device of mine: each line kept
/// unless a newer version of it is here. `Some(from)`: a hole before this batch, to ask for.
pub fn take_in(db: &PeopleDb, ask_id: &str, plain: &Value) -> Result<Option<i64>, String> {
    let lines = plain["entries"].as_array().cloned().unwrap_or_default();
    let last = plain["last"].as_i64().unwrap_or(0);
    let before = have(db, ask_id);
    let first = lines.iter().filter_map(|e| e["n"].as_i64()).min();
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        for e in &lines {
            let (Some(n), Some(v)) = (e["n"].as_i64(), e["v"].as_i64()) else {
                continue;
            };
            if n < 1 || v < 1 || !e["at"].is_string() || !e["who"].is_string() {
                continue;
            }
            let old: Option<i64> = tx
                .query_row(
                    "SELECT v FROM ask_log WHERE ask_id = ?1 AND n = ?2",
                    params![ask_id, n],
                    |r| r.get(0),
                )
                .optional()?;
            if old.is_some_and(|o| o >= v) {
                continue;
            }
            let mut body = e.clone();
            if let Some(m) = body.as_object_mut() {
                m.remove("n");
                m.remove("v");
            }
            let rev = bump(&tx, ask_id)?;
            tx.execute(
                "INSERT INTO ask_log (ask_id, n, v, at, key, entry, sent, rev)
                 VALUES (?1, ?2, ?3, ?4, NULL, ?5, 1, ?6)
                 ON CONFLICT(ask_id, n) DO UPDATE SET v = excluded.v, at = excluded.at,
                   entry = excluded.entry, rev = excluded.rev",
                params![ask_id, n, v, e["at"].as_str(), body.to_string(), rev],
            )?;
        }
        tx.execute(
            "INSERT INTO ask_log_state (ask_id, last) VALUES (?1, ?2)
             ON CONFLICT(ask_id) DO UPDATE SET last = max(last, excluded.last)",
            params![ask_id, last],
        )?;
        tx.commit()
    })
    .map_err(|e| e.to_string())?;
    Ok(first.filter(|f| *f > before + 1).map(|_| before + 1))
}

/// The other side asked from `from` on again: all of it waits to go again. Done at most once in
/// [`WANT_EVERY_MS`] for a matter.
pub fn want_in(db: &PeopleDb, ask_id: &str, from: i64, now: i64) -> Result<bool, String> {
    let w = state(db, ask_id).wanted_ms;
    if w > 0 && now - w < WANT_EVERY_MS {
        return Ok(false);
    }
    db.with_conn(|c| {
        c.execute(
            "UPDATE ask_log SET sent = 0 WHERE ask_id = ?1 AND n >= ?2 AND key IS NOT NULL",
            params![ask_id, from.max(1)],
        )
    })
    .map_err(|e| e.to_string())?;
    set_state(db, ask_id, "wanted_ms", now)?;
    Ok(true)
}

/// Every line here changed since `since` (0: all), in time order; the matter's [`State`] and how far
/// it is held with no hole.
pub fn since(db: &PeopleDb, ask_id: &str, since: i64) -> (Vec<Value>, State, i64) {
    let rows: Vec<(i64, i64, String)> = db.with_conn(|c| {
        c.prepare("SELECT n, v, entry FROM ask_log WHERE ask_id = ?1 AND rev > ?2 ORDER BY at, n")
            .and_then(|mut q| {
                q.query_map(params![ask_id, since], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .map(|r| r.flatten().collect())
            })
            .unwrap_or_default()
    });
    let lines = rows
        .into_iter()
        .filter_map(|(n, v, e)| with_number(n, v, &e))
        .collect();
    (lines, state(db, ask_id), have(db, ask_id))
}

/// How many lines, and when the newest was: none when nothing is here.
pub fn summary(db: &PeopleDb, ask_id: &str) -> Option<(i64, String)> {
    db.with_conn(|c| {
        c.query_row(
            "SELECT count(*), max(at) FROM ask_log WHERE ask_id = ?1",
            params![ask_id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .ok()
    })
    .and_then(|(n, at)| Some((n, at?)))
    .filter(|(n, _)| *n > 0)
}

/// Whether any device of this person takes the window's lines.
pub fn takes(db: &PeopleDb, peer: &str) -> bool {
    db.device_list(peer).is_some_and(|(l, _)| {
        l["devices"].as_array().into_iter().flatten().any(|d| {
            d["caps"]
                .as_array()
                .is_some_and(|cs| cs.iter().any(|c| c == CAP))
        })
    })
}

// ================================================================ sending

/// What goes with every `ask.*` (protocol-people 4.1).
fn plain(row: &AskRow, r#type: &str, extra: Value) -> Value {
    let mut p = json!({
        "type": r#type, "ask_id": row.ask_id, "by": "clone", "role": row.role,
        "seen_event_id": row.folded.last_event_id(),
    });
    if let Value::Object(m) = extra {
        for (k, v) in m {
            p[k] = v;
        }
    }
    p
}

/// A matter of mine to do on this computer: what its task did since the last look is noted, and a
/// batch goes when it is time ([`every`], [`A_DAY`] a day for one person). Nothing for a
/// matter whose task is not here, a web visitor's, or a person none of whose devices takes it.
/// Once the matter is over, what its window says next is not taken; what was taken still goes.
pub fn pump<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    desk: &dyn Desk,
    ask_id: &str,
    now: i64,
) -> Result<(), String> {
    let Some(row) = ask::get(n.db(), ask_id) else {
        return Ok(());
    };
    if row.role != "taker" || row.peer.starts_with("web:") {
        return Ok(());
    }
    let Some(task) = ask::task_link(n.db(), ask_id).and_then(|l| l.task_id) else {
        return Ok(());
    };
    if !takes(n.db(), &row.peer) {
        return Ok(());
    }
    if row.is_open()
        && let Some(raw) = desk.transcript(&task)
    {
        let folder = desk.folder(&task).map(|f| f.to_string_lossy().into_owned());
        let home = std::env::var("HOME").ok();
        record(n.db(), ask_id, &raw, folder.as_deref(), home.as_deref())?;
    }
    send_due(n, &row, now)
}

/// A batch of what waits, if it is time.
fn send_due<A: Api, P: Phones>(n: &mut Node<A, P>, row: &AskRow, now: i64) -> Result<(), String> {
    let st = state(n.db(), &row.ask_id);
    let today = auto_today(n.db(), &row.peer, COUNTED, now).len();
    if now - st.sent_ms < every(today) || today >= A_DAY {
        return Ok(());
    }
    let lines = batch(n.db(), &row.ask_id);
    if lines.is_empty() {
        return Ok(());
    }
    let p = plain(row, TYPE, json!({ "last": st.last, "entries": lines }));
    n.queue(&row.peer, p, "none", vec![], None, now)?;
    sent(n.db(), &row.ask_id, &lines)?;
    count_auto(n.db(), &row.peer, COUNTED, now)?;
    set_state(n.db(), &row.ask_id, "sent_ms", now)
}

/// A hole here: asked for once in [`WANT_EVERY_MS`] (only by the one who entrusted it).
pub fn want<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    ask_id: &str,
    from: i64,
    now: i64,
) -> Result<bool, String> {
    let Some(row) = ask::get(n.db(), ask_id) else {
        return Ok(false);
    };
    if row.role != "sender" || row.peer.starts_with("web:") {
        return Ok(false);
    }
    let w = state(n.db(), ask_id).want_ms;
    if w > 0 && now - w < WANT_EVERY_MS {
        return Ok(false);
    }
    let p = plain(&row, WANT, json!({ "from": from.max(1) }));
    n.queue(&row.peer, p, "none", vec![], None, now)?;
    set_state(n.db(), ask_id, "want_ms", now)?;
    Ok(true)
}

/// The page is open: a hole up to what the taker said it has is asked for (once in
/// [`WANT_EVERY_MS`]).
pub fn look<A: Api, P: Phones>(n: &mut Node<A, P>, ask_id: &str, now: i64) {
    let st = state(n.db(), ask_id);
    let h = have(n.db(), ask_id);
    if h < st.last
        && let Err(e) = want(n, ask_id, h + 1, now)
    {
        eprintln!("ask_log: not asked again: {e}");
    }
}

// ================================================================ coming in

/// What came of a batch or a want (`ask.log`, `ask.log.want`), from the other person or from my own
/// other device. Only from who may: a batch from the matter's taker (or my own device when I am),
/// a want from the matter's sender to me as its taker. Never a step of the matter.
pub fn arrived<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    from_account: &str,
    mine: bool,
    plain: &Value,
    now: i64,
) -> Result<(), String> {
    let Some(ask_id) = plain["ask_id"].as_str() else {
        return Ok(());
    };
    let Some(row) = ask::get(n.db(), ask_id) else {
        return Ok(());
    };
    let t = plain["type"].as_str().unwrap_or("");
    let from_taker = if mine {
        row.role == "taker"
    } else {
        row.role == "sender" && row.peer == from_account
    };
    match t {
        TYPE if from_taker => {
            // This computer numbers them itself when it does the matter.
            if mine && row.local["claimed_by"] == n.device_id() {
                return Ok(());
            }
            if let Some(from) = take_in(n.db(), ask_id, plain)?
                && !mine
            {
                want(n, ask_id, from, now)?;
            }
        }
        WANT if !mine && row.role == "taker" && row.peer == from_account => {
            let from = plain["from"].as_i64().unwrap_or(1);
            if want_in(n.db(), ask_id, from, now)? {
                crate::ask_take::wake();
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> (PeopleDb, std::path::PathBuf) {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("pp-asklog-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (PeopleDb::open(&dir.join("core.sqlite")).unwrap(), dir)
    }

    #[test]
    fn a_line_is_cut_hidden_and_its_paths_made_plain() {
        let raw = json!({ "at": "2026-12-17T01:00:00.000Z", "who": "cmd",
            "command": "cat /srv/hd/shop/.env && ls /srv/hd/shop-old",
            "output": format!("ok\nAPI_KEY=sk-abcdefghijklmnop\n{}\nend", "x".repeat(4000)),
            "error": true, "unknown": "dropped" });
        let e = shape(&raw, Some("/srv/hd/shop"), Some("/srv/hd"));
        assert_eq!(e["command"], "cat .env && ls ~/shop-old");
        let out = e["output"].as_str().unwrap();
        assert!(out.starts_with("ok\n••••••\nxxx"), "{out}");
        assert!(out.contains("\n…\n") && out.ends_with("x\nend"));
        assert_eq!(
            (&e["cut"], &e["masked"], &e["error"]),
            (&json!(true), &json!(1), &json!(true))
        );
        assert!(e.get("unknown").is_none());
        // Nothing to cut nor hide: no marks.
        let e = shape(
            &json!({ "at": "t", "who": "claude", "text": "Done", "mid": true }),
            None,
            None,
        );
        assert_eq!(
            e,
            json!({ "at": "t", "who": "claude", "text": "Done", "mid": true })
        );
        assert_eq!(swap_path("/a/b /a/bc /a/b/c", "/a/b", "", "."), ". /a/bc c");
    }

    #[test]
    fn lines_are_numbered_once_and_a_change_goes_again() {
        let (db, dir) = db();
        let one =
            json!({ "at": "2026-12-17T01:00:00.000Z", "who": "you", "text": "Run the tests" });
        let cmd = json!({ "at": "2026-12-17T01:00:05.000Z", "who": "cmd", "command": "npm test", "running": true });
        assert_eq!(
            record(&db, "ask_1", &[one.clone(), cmd.clone()], None, None).unwrap(),
            2
        );
        assert_eq!(
            record(&db, "ask_1", &[one.clone(), cmd.clone()], None, None).unwrap(),
            0
        );
        let b = batch(&db, "ask_1");
        assert_eq!(
            b.iter()
                .map(|e| (e["n"].as_i64(), e["v"].as_i64()))
                .collect::<Vec<_>>(),
            [(Some(1), Some(1)), (Some(2), Some(1))]
        );
        sent(&db, "ask_1", &b).unwrap();
        assert!(batch(&db, "ask_1").is_empty());
        // The command ended: the same number, its next version; a new line the next number.
        let done = json!({ "at": "2026-12-17T01:00:05.000Z", "who": "cmd", "command": "npm test", "output": "41 passed" });
        let said =
            json!({ "at": "2026-12-17T01:00:09.000Z", "who": "claude", "text": "They pass" });
        assert_eq!(
            record(&db, "ask_1", &[one, done, said], None, None).unwrap(),
            2
        );
        let b = batch(&db, "ask_1");
        assert_eq!(
            b.iter()
                .map(|e| (e["n"].as_i64(), e["v"].as_i64()))
                .collect::<Vec<_>>(),
            [(Some(2), Some(2)), (Some(3), Some(1))]
        );
        assert_eq!(b[0]["output"], "41 passed");
        assert!(b[0].get("running").is_none());
        assert_eq!(state(&db, "ask_1").last, 3);
        // Asked again from 2: those go again, at most once in ten minutes.
        sent(&db, "ask_1", &b).unwrap();
        assert!(want_in(&db, "ask_1", 2, 1_000).unwrap());
        assert_eq!(batch(&db, "ask_1").len(), 2);
        assert!(!want_in(&db, "ask_1", 1, 2_000).unwrap());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_batch_fits_in_one_envelope() {
        let (db, dir) = db();
        let lines: Vec<Value> = (0..40)
            .map(|i| {
                json!({ "at": format!("2026-12-17T01:00:{i:02}.000Z"), "who": "claude",
                "text": "长".repeat(TEXT_MAX + 10) }) // zh-ok: three bytes a character
            })
            .collect();
        record(&db, "ask_1", &lines, None, None).unwrap();
        let mut seen = 0;
        loop {
            let b = batch(&db, "ask_1");
            if b.is_empty() {
                break;
            }
            let size: usize = b.iter().map(|e| e.to_string().len()).sum();
            assert!(size <= BATCH_BYTES, "{size}");
            assert!(b.iter().all(|e| e["cut"] == true));
            seen += b.len();
            sent(&db, "ask_1", &b).unwrap();
        }
        assert_eq!(seen, 40);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn what_came_is_kept_once_in_order_and_holes_are_seen() {
        let (db, dir) = db();
        let line = |n: i64, v: i64, text: &str| {
            json!({ "n": n, "v": v,
            "at": format!("2026-12-17T01:00:{n:02}.000Z"), "who": "claude", "text": text })
        };
        // Lines 3 and 4 first: 1 and 2 are missing.
        let b2 = json!({ "last": 4, "entries": [line(3, 1, "three"), line(4, 1, "four")] });
        assert_eq!(take_in(&db, "ask_1", &b2).unwrap(), Some(1));
        assert_eq!((have(&db, "ask_1"), state(&db, "ask_1").last), (0, 4));
        // The first batch late, then again (resent): kept once.
        let b1 = json!({ "last": 2, "entries": [line(1, 1, "one"), line(2, 1, "two")] });
        assert_eq!(take_in(&db, "ask_1", &b1).unwrap(), None);
        assert_eq!(take_in(&db, "ask_1", &b1).unwrap(), None);
        assert_eq!((have(&db, "ask_1"), state(&db, "ask_1").last), (4, 4));
        // A newer version replaces, an older one does not.
        take_in(
            &db,
            "ask_1",
            &json!({ "last": 4, "entries": [line(2, 3, "two, changed")] }),
        )
        .unwrap();
        take_in(
            &db,
            "ask_1",
            &json!({ "last": 4, "entries": [line(2, 2, "two, old")] }),
        )
        .unwrap();
        let (all, st, h) = since(&db, "ask_1", 0);
        let texts: Vec<&str> = all.iter().map(|e| e["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["one", "two, changed", "three", "four"]);
        assert_eq!((h, all[1]["v"].as_i64()), (4, Some(3)));
        // Only what changed since.
        let (newer, ..) = since(&db, "ask_1", st.rev);
        assert!(newer.is_empty());
        take_in(
            &db,
            "ask_1",
            &json!({ "last": 5, "entries": [line(5, 1, "five")] }),
        )
        .unwrap();
        let (newer, ..) = since(&db, "ask_1", st.rev);
        assert_eq!(newer.len(), 1);
        assert_eq!(summary(&db, "ask_1").map(|s| s.0), Some(5));
        std::fs::remove_dir_all(dir).ok();
    }
}
