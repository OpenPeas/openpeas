//! Who is in a window's People list (protocol-people 6.1, architecture-people 5.2):
//! the people I added to one window or to a whole project, only on my own side. The other person
//! never learns of it: `self.task.people` goes to my own devices alone, and the window a sentence was
//! said in (`window` of a `chat.say`) only into the copies for them.
//!
//! - Every tap is one change (added or taken out, for one window or one project), kept with when I
//!   made it: the last one of a window's own and its project's says whether someone is in it, and the
//!   ones up to a moment say whether they were then. What they say or hand over after they were taken
//!   out does not come into the window any more (CC-191), what came before stays.
//! - [`window_of`]: which window a sentence belongs to. The phone has the same rule
//!   (`docs/protocol/samples/people/window/people.json`, tested on both sides).
//! - [`say_at`]: "@name ..." typed at the computer, in a window of Claude Code: to the person, never
//!   to Claude. [`Here`] is the list the plugin knows the names by.
//!
//! Nobody added anywhere: nothing is asked of the server, nothing is told to a window.

use crate::ask::{self, AskRow};
use crate::ask_send::contact_ref;
use crate::clone::words::{self, Lang, plain as fixed, t as say};
use crate::people::db::{Message, PeopleDb};
use crate::people::node::{Api, Node, Phones};
use crate::people_tool::Ctx;
use pocketpane_crypto::people::key32;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock, RwLock};

/// The message.
pub const TYPE: &str = "self.task.people";

/// How far someone was added.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// "This window".
    Window,
    /// "The whole project": its open windows, and the ones opened later.
    Project,
}

impl Scope {
    /// `scope` of `self.task.people`.
    fn wire(self) -> &'static str {
        match self {
            Scope::Window => "task",
            Scope::Project => "project",
        }
    }
    /// `scope` of `people_list`.
    pub fn word(self) -> &'static str {
        match self {
            Scope::Window => "window",
            Scope::Project => "project",
        }
    }
}

/// Whether someone is in a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// Never added.
    Never,
    /// In it, through the window or its project.
    In(Scope),
    /// Taken out, then.
    Out(i64),
}

impl State {
    /// In it.
    pub fn is_in(self) -> bool {
        matches!(self, State::In(_))
    }
}

/// One tap: someone added or taken out.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    /// Its message.
    pub msg_id: String,
    /// Who.
    pub peer: String,
    /// One window or a project.
    pub scope: Scope,
    /// The task's id, or the project's name.
    pub key: String,
    /// Added; else taken out.
    pub added: bool,
    /// When, by the clock of the device I tapped on.
    pub made_ms: i64,
    /// When the server took it; none: still to go.
    pub server_ms: Option<i64>,
    /// Added to a project: which one I picked (the same name may be on several computers).
    pub project_id: Option<String>,
    /// And on which computer.
    pub device_id: Option<String>,
}

impl Change {
    /// When it counts from: when I tapped, but never later than the server had it (a clock ahead
    /// wins nothing).
    pub fn at(&self) -> i64 {
        self.server_ms.map_or(self.made_ms, |s| self.made_ms.min(s))
    }
}

fn e(x: rusqlite::Error) -> String {
    x.to_string()
}

fn iso(ms: i64) -> String {
    pocketpane_ledger::iso(ms.max(0) as u64)
}

fn list<'a>(v: &'a Value, k: &str) -> Vec<&'a str> {
    v[k].as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|s| !s.is_empty())
        .collect()
}

// ================================================================ the changes kept

/// Keeps a `self.task.people` (mine as I send it, my other device's as it comes, a history's): the
/// people it names, nobody else. The same message again changes nothing but when the server took it.
pub fn record(
    db: &PeopleDb,
    msg_id: &str,
    plain: &Value,
    server_ms: Option<i64>,
    now: i64,
) -> Result<(), String> {
    let (scope, key) = match plain["scope"].as_str() {
        Some("task") => (Scope::Window, plain["task_id"].as_str()),
        Some("project") => (Scope::Project, plain["project"].as_str()),
        _ => return Ok(()),
    };
    let Some(key) = key.filter(|k| !k.is_empty()) else {
        return Ok(());
    };
    let made_ms = plain["created_at"]
        .as_str()
        .and_then(pocketpane_ledger::parse_iso)
        .map(|m| m as i64)
        .or(server_ms)
        .unwrap_or(now);
    db.with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(e)?;
        // Named in both: taken out (the careful one; a row is kept once).
        for (added, who) in [
            (false, list(plain, "removed")),
            (true, list(plain, "peers")),
        ] {
            for peer in who {
                tx.execute(
                    "INSERT INTO task_people (msg_id, peer, scope, key, added, made_ms, server_ms,
                       project_id, device_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                     ON CONFLICT(msg_id, peer) DO UPDATE
                       SET server_ms = coalesce(task_people.server_ms, excluded.server_ms)",
                    params![
                        msg_id,
                        peer,
                        scope.wire(),
                        key,
                        added,
                        made_ms,
                        server_ms,
                        plain["project_id"].as_str(),
                        plain["device_id"].as_str()
                    ],
                )
                .map_err(e)?;
            }
        }
        tx.commit().map_err(e)
    })
}

fn rows(db: &PeopleDb, filter: &str, p: impl rusqlite::Params) -> Vec<Change> {
    db.with_conn(|c| {
        let sql = format!(
            "SELECT msg_id, peer, scope, key, added, made_ms, server_ms, project_id, device_id FROM task_people {filter}
             ORDER BY min(made_ms, coalesce(server_ms, made_ms)), made_ms, msg_id"
        );
        let Ok(mut q) = c.prepare(&sql) else {
            return vec![];
        };
        q.query_map(p, |r| {
            Ok(Change {
                msg_id: r.get(0)?,
                peer: r.get(1)?,
                scope: if r.get::<_, String>(2)? == "project" {
                    Scope::Project
                } else {
                    Scope::Window
                },
                key: r.get(3)?,
                added: r.get(4)?,
                made_ms: r.get(5)?,
                server_ms: r.get(6)?,
                project_id: r.get(7)?,
                device_id: r.get(8)?,
            })
        })
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default()
    })
}

/// Every change, in the order they count.
pub fn all(db: &PeopleDb) -> Vec<Change> {
    rows(db, "", [])
}

/// Those of one window: its own and its project's.
fn of_window(db: &PeopleDb, task: &str, project: Option<&str>) -> Vec<Change> {
    rows(
        db,
        "WHERE (scope = 'task' AND key = ?1) OR (scope = 'project' AND key = ?2)",
        params![task, project.unwrap_or("")],
    )
}

/// Someone's state among a window's changes (in their order), as of `at` (none: now).
fn state_in(changes: &[Change], peer: &str, at: Option<i64>) -> State {
    let mut last = None;
    let mut by_project = false;
    for c in changes
        .iter()
        .filter(|c| c.peer == peer && at.is_none_or(|t| c.at() <= t))
    {
        last = Some(c);
        if c.scope == Scope::Project {
            by_project = c.added;
        }
    }
    match last {
        None => State::Never,
        Some(c) if !c.added => State::Out(c.at()),
        Some(_) if by_project => State::In(Scope::Project),
        Some(_) => State::In(Scope::Window),
    }
}

/// Whether someone is in a window now, or was at `at`.
pub fn state(
    db: &PeopleDb,
    task: &str,
    project: Option<&str>,
    peer: &str,
    at: Option<i64>,
) -> State {
    state_in(&of_window(db, task, project), peer, at)
}

/// Everyone in a window (now, or at `at`): who, and how far they were added; the longest there first.
pub fn people(
    db: &PeopleDb,
    task: &str,
    project: Option<&str>,
    at: Option<i64>,
) -> Vec<(String, Scope)> {
    let changes = of_window(db, task, project);
    in_window(&changes, at)
}

fn in_window(changes: &[Change], at: Option<i64>) -> Vec<(String, Scope)> {
    let mut seen: Vec<&str> = vec![];
    let mut out = vec![];
    for c in changes {
        if seen.contains(&c.peer.as_str()) {
            continue;
        }
        seen.push(&c.peer);
        if let State::In(s) = state_in(changes, &c.peer, at) {
            out.push((c.peer.clone(), s));
        }
    }
    out
}

fn of_project(db: &PeopleDb, project: &str, peer: &str) -> Vec<Change> {
    if project.is_empty() {
        return vec![];
    }
    rows(
        db,
        "WHERE scope = 'project' AND key = ?1 AND peer = ?2",
        params![project, peer],
    )
}

/// Whether this person was added to a project of that name, on whichever computer of mine.
pub fn in_project(db: &PeopleDb, project: &str, peer: &str) -> bool {
    of_project(db, project, peer)
        .last()
        .is_some_and(|c| c.added)
}

/// Whether this person was added to this very project, on this very computer (`id`: none, its id is
/// not known here): the only one a matter of theirs is opened in without my tap (architecture 9.4,
/// limit 1). One that only has the same name, or an adding that does not say which, is not it.
pub fn in_this_project(
    db: &PeopleDb,
    project: &str,
    device: &str,
    id: Option<&str>,
    peer: &str,
) -> bool {
    // Since they were last taken out (that counts for every project of the name).
    of_project(db, project, peer)
        .iter()
        .rev()
        .take_while(|c| c.added)
        .any(|c| {
            c.device_id.as_deref() == Some(device)
                && c.project_id.is_some()
                && id.is_none_or(|i| c.project_id.as_deref() == Some(i))
        })
}

/// Whether this very window was ever given someone, or had them taken out, by a change of its own.
fn touched(db: &PeopleDb, task: &str, peer: &str) -> bool {
    !rows(
        db,
        "WHERE scope = 'task' AND key = ?1 AND peer = ?2",
        params![task, peer],
    )
    .is_empty()
}

// ================================================================ changing it

/// The `self.task.people` of one tap. `at`: when I tapped; moved past the last change known for the
/// same people there, so a tap on a device whose clock is behind counts too.
pub fn plain(
    db: &PeopleDb,
    scope: Scope,
    key: &str,
    add: &[&str],
    take_out: &[&str],
    at: i64,
) -> Value {
    let last = all(db)
        .iter()
        .filter(|c| add.contains(&c.peer.as_str()) || take_out.contains(&c.peer.as_str()))
        .map(Change::at)
        .max();
    let mut p = json!({
        "type": TYPE, "schema": 1, "created_at": iso(last.map_or(at, |l| at.max(l + 1))),
        "scope": scope.wire(), "peers": add, "removed": take_out,
    });
    p[if scope == Scope::Project {
        "project"
    } else {
        "task_id"
    }] = json!(key);
    p
}

/// The sender of a matter in the People list of the task it became: the change to send, none when
/// they are in already or I took them out of this very task.
pub fn with_sender(
    db: &PeopleDb,
    task: &str,
    project: Option<&str>,
    peer: &str,
    at: i64,
) -> Option<Value> {
    match state(db, task, project, peer, None) {
        State::In(_) => None,
        State::Out(_) if touched(db, task, peer) => None,
        _ => Some(plain(db, Scope::Window, task, &[peer], &[], at)),
    }
}

/// I sent a draft a window's Claude wrote, `sent_ms`: the person comes into that window (CC-345).
/// None when they are in, or I changed it since (my phone did this itself, or I took them out again).
pub fn after_sent(
    db: &PeopleDb,
    task: &str,
    project: Option<&str>,
    peer: &str,
    sent_ms: i64,
) -> Option<Value> {
    let changes = of_window(db, task, project);
    if state_in(&changes, peer, None).is_in()
        || changes.iter().any(|c| c.peer == peer && c.at() >= sent_ms)
    {
        return None;
    }
    Some(plain(db, Scope::Window, task, &[peer], &[], sent_ms))
}

// ================================================================ which window a sentence is in

/// The window a matter belongs to on my side: the one I sent it from, or the task it became here;
/// and that window's project.
pub fn window_of_matter(db: &PeopleDb, ask_id: &str) -> Option<String> {
    let row = ask::get(db, ask_id)?;
    let told = db
        .self_meta(&format!("self.ask.links|{ask_id}"))
        .unwrap_or(Value::Null);
    let link = ask::task_link(db, ask_id).unwrap_or_default();
    let (mine, key) = if row.role == "sender" {
        (link.origin_task_id, "origin_task_id")
    } else {
        (link.task_id, "task_id")
    };
    mine.or_else(|| told[key].as_str().map(String::from))
}

/// The window a sentence of a conversation is shown in (protocol-people 6.1); none: only in
/// the contacts pages. `project_of`: a task's project; `matter`: a matter's window.
pub fn window_of(
    db: &PeopleDb,
    me: &str,
    m: &Message,
    project_of: &dyn Fn(&str) -> Option<String>,
    matter: &dyn Fn(&str) -> Option<String>,
) -> Option<String> {
    window_at(db, me, m, project_of, matter, REPLIES_DEEP)
}

/// An answer to an answer to …: followed back this far.
const REPLIES_DEEP: usize = 8;

fn window_at(
    db: &PeopleDb,
    me: &str,
    m: &Message,
    project_of: &dyn Fn(&str) -> Option<String>,
    matter: &dyn Fn(&str) -> Option<String>,
    deep: usize,
) -> Option<String> {
    let p = m.plain.as_ref()?;
    if m.r#type.as_deref() != Some("chat.say") || m.peer.starts_with("web:") {
        return None;
    }
    // Said there by me: there, whatever came after. Only my own word for it counts.
    if m.from_account == me
        && let Some(t) = p["window"]["task_id"].as_str()
    {
        return Some(t.into());
    }
    let task = match p["context"]["ask_id"].as_str() {
        Some(a) => matter(a)?,
        None => {
            let to = p["reply_to"].as_str()?;
            let asked = db
                .message(me, to)
                .or_else(|| db.message(&m.peer, to))
                .filter(|x| x.peer == m.peer)?;
            window_at(db, me, &asked, project_of, matter, deep.checked_sub(1)?)?
        }
    };
    let at = m.server_ms.unwrap_or(m.got_ms);
    state(db, &task, project_of(&task).as_deref(), &m.peer, Some(at))
        .is_in()
        .then_some(task)
}

// ================================================================ for a new device of mine

/// What a new device of mine needs to know who is in which window (protocol-people 6.1):
/// every change the server has, and each matter's window, as `self.history.batch` items.
pub fn history(db: &PeopleDb, me: &str, device: &str) -> Vec<Value> {
    let mut by_msg: BTreeMap<(i64, String), Value> = BTreeMap::new();
    for c in all(db) {
        let Some(server) = c.server_ms else { continue };
        let item = by_msg.entry((server, c.msg_id.clone())).or_insert_with(|| {
            let mut p = json!({
                "type": TYPE, "schema": 1, "created_at": iso(c.made_ms), "scope": c.scope.wire(),
                "peers": [], "removed": [],
            });
            p[if c.scope == Scope::Project {
                "project"
            } else {
                "task_id"
            }] = json!(c.key);
            for (k, v) in [("project_id", &c.project_id), ("device_id", &c.device_id)] {
                if let Some(v) = v {
                    p[k] = json!(v);
                }
            }
            json!({ "msg_id": c.msg_id, "server_ms": server, "from_account": me,
                        "from_device": device, "plain": p })
        });
        let k = if c.added { "peers" } else { "removed" };
        if let Some(v) = item["plain"][k].as_array_mut() {
            v.push(json!(c.peer));
        }
    }
    let mut out: Vec<Value> = by_msg.into_values().collect();
    for row in ask::list(db, None) {
        if row.peer.starts_with("web:") {
            continue;
        }
        let link = ask::task_link(db, &row.ask_id).unwrap_or_default();
        let mut p = db
            .self_meta(&format!("self.ask.links|{}", row.ask_id))
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        p["type"] = json!("self.ask.links");
        p["schema"] = json!(1);
        p["ask_id"] = json!(row.ask_id);
        for (k, v) in [
            ("task_id", link.task_id),
            ("origin_task_id", link.origin_task_id),
            ("project", link.project),
        ] {
            if let Some(v) = v {
                p[k] = json!(v);
            }
        }
        if !p["task_id"].is_string() && !p["origin_task_id"].is_string() {
            continue;
        }
        let at = row.last_event_ms.unwrap_or(0);
        p["created_at"] = json!(iso(at));
        let id = id_from("m", &format!("links|{}", p));
        out.push(json!({ "msg_id": id, "server_ms": at, "from_account": me,
                         "from_device": device, "plain": p }));
    }
    out
}

/// One item of such a batch, from my other device; whether it was one of these two kinds.
pub fn from_history(db: &PeopleDb, item: &Value, now: i64) -> Result<bool, String> {
    let p = &item["plain"];
    let (Some(id), Some(server)) = (item["msg_id"].as_str(), item["server_ms"].as_i64()) else {
        return Ok(false);
    };
    match p["type"].as_str() {
        Some(TYPE) => record(db, id, p, Some(server), now).map(|()| true),
        Some("self.ask.links") => {
            let Some(a) = p["ask_id"].as_str() else {
                return Ok(false);
            };
            db.put_self_meta(&format!("self.ask.links|{a}"), p, server)
        }
        _ => Ok(false),
    }
}

fn id_from(prefix: &str, x: &str) -> String {
    format!(
        "{prefix}_{}",
        pocketpane_crypto::people::hex(&Sha256::digest(x.as_bytes())[..12])
    )
}

// ================================================================ names

/// What is kept of a contact's row when the server no longer lists them (I deleted or blocked them).
pub const GONE: &str = "gone";

/// Whether someone is a contact of mine still.
pub fn is_contact(db: &PeopleDb, peer: &str) -> bool {
    db.contact(peer).is_some_and(|(c, _)| c[GONE] != true) && crate::ask_take::is_contact(db, peer)
}

/// What I call a contact, as my phone shows them: my note, the name they gave themselves, else the
/// part of their address before the @. One line, 40 characters.
pub fn name_of(db: &PeopleDb, peer: &str) -> String {
    let c = db.contact(peer).map(|(c, _)| c).unwrap_or(Value::Null);
    let word = |v: &Value| {
        // A name only, never an address (people_list goes to the window's Claude).
        v.as_str()
            .and_then(|s| s.split('@').next())
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|s| !s.is_empty())
    };
    db.self_meta(&format!("self.contact.meta|{peer}"))
        .and_then(|m| word(&m["remark"]))
        .or_else(|| word(&c["remark"]))
        .or_else(|| word(&c["profile"]["name"]))
        .or_else(|| word(&c["name"]))
        .or_else(|| word(&c["email_name"]))
        .map_or_else(
            || fixed(words::owner(db), words::k("Someone")),
            |n| n.chars().take(40).collect(),
        )
}

/// The list of contacts looked at again this often.
pub const NAMES_EVERY_MS: i64 = 10 * 60_000;
/// A contact without a name yet: asked again after this, doubled each time up to the other.
pub const NO_NAME_AGAIN_MS: i64 = 60_000;
/// Names fetched at once at most (the rest next time).
const NAMES_AT_ONCE: usize = 20;
const NAMES_AT: &str = "task_people:names_at";

/// My contacts as the server has them: who is one still, and the name each gave themselves (their
/// sealed profile, opened here), fetched when it is new or changed. Nothing is asked without a
/// contact. The contacts' runtime is not held up: it is locked to look and to keep, never while
/// the server is asked.
pub async fn refresh_names<A: Api, P: Phones, C: Api>(
    node: &tokio::sync::Mutex<Node<A, P>>,
    api: &C,
    now: i64,
) {
    let have = {
        let n = node.lock().await;
        if n.status() != crate::people::node::Status::Ready || !names_due(n.db(), now) {
            return;
        }
        n.db().contacts()
    };
    let items = match api.call("GET", "/v1/contacts", None).await {
        Ok(r) if r.status == 200 && r.body["items"].is_array() => {
            // The same list everything else goes by.
            let n = node.lock().await;
            if let Err(e) = crate::ask_take::take_contacts(n.db(), &r.body["items"], now) {
                eprintln!("task_people: the contacts not kept: {e}");
            }
            r.body["items"].clone()
        }
        Ok(r) => return eprintln!("task_people: the contacts: answered {}", r.status),
        Err(e) => return eprintln!("task_people: the contacts: {e}"),
    };
    let mut fetched = 0;
    for (account, c) in have {
        let it = items
            .as_array()
            .into_iter()
            .flatten()
            .find(|i| i["account_id"].as_str() == Some(&account));
        let email_name = it
            .and_then(|i| i["email"].as_str()?.split('@').next())
            .map(String::from);
        let gone = it.is_none();
        let version = it.and_then(|i| i["sealed_profile_version"].as_i64());
        let mut profile = None;
        if !gone
            && fetched < NAMES_AT_ONCE
            && (!c["profile"]["name"].is_string() || c["profile"]["version"].as_i64() != version)
            && let Some(key) = c["profile_key"].as_str().and_then(key32)
        {
            fetched += 1;
            profile = name_from(node, api, &account, &key)
                .await
                .map(|name| json!({ "name": name, "version": version }));
        }
        if profile.is_none()
            && (c[GONE] == true) == gone
            && (gone || c["email_name"].as_str() == email_name.as_deref())
        {
            continue;
        }
        let n = node.lock().await;
        let r = n.db().update_contact(&account, now, |m| {
            // They became a contact again while the server was asked: its answer is the older one.
            let back = m.get(HELLO_MS).and_then(Value::as_i64) >= Some(now);
            if gone && !back {
                m.insert(GONE.into(), json!(true));
                m.insert(GONE_MS.into(), json!(now));
            } else if !gone {
                m.remove(GONE);
            }
            if let Some(x) = email_name {
                m.insert("email_name".into(), json!(x));
            }
            if let Some(p) = profile {
                m.insert("profile".into(), p);
            }
        });
        if let Err(e) = r {
            eprintln!("task_people: a name not kept: {e}");
        }
    }
}

/// Whether it is time to ask; when it is, written down as asked.
fn names_due(db: &PeopleDb, now: i64) -> bool {
    let have = db.contacts();
    if have.is_empty() {
        return false;
    }
    let nameless = have
        .iter()
        .filter(|(_, c)| {
            c[GONE] != true && c["profile_key"].is_string() && !c["profile"]["name"].is_string()
        })
        .count();
    let last = db.kv(NAMES_AT).unwrap_or(Value::Null);
    // Someone new: asked at once, not after the waits the others had.
    let tries = match last["nameless"].as_u64() {
        Some(k) if k == nameless as u64 => last["tries"].as_u64().unwrap_or(0),
        _ => 0,
    };
    let wait = match (nameless, tries) {
        (0, _) => NAMES_EVERY_MS,
        (_, 0) => 0,
        (_, t) => (NO_NAME_AGAIN_MS << (t - 1).min(10)).min(NAMES_EVERY_MS),
    };
    if last["at"].as_i64().is_some_and(|at| now - at < wait) {
        return false;
    }
    let mark = json!({ "at": now, "nameless": nameless, "tries": tries + 1 });
    db.set_kv(NAMES_AT, &mark)
        .inspect_err(|e| eprintln!("task_people: {e}"))
        .is_ok()
}

/// The name in someone's sealed profile.
async fn name_from<A: Api, P: Phones, C: Api>(
    node: &tokio::sync::Mutex<Node<A, P>>,
    api: &C,
    account: &str,
    key: &[u8; 32],
) -> Option<String> {
    let path = format!("/v1/profile/sealed/{account}");
    let r = api.call("GET", &path, None).await.ok()?;
    let p = node.lock().await.db().open_profile(
        key,
        account,
        r.body["version"].as_i64()?,
        r.body["ciphertext"].as_str()?,
    )?;
    p["name"].as_str().map(String::from)
}

/// When this computer saw them gone, and when their last `contact.hello` came.
const GONE_MS: &str = "gone_ms";
const HELLO_MS: &str = "hello_ms";

/// Their `contact.hello` came: we are contacts (again) as of now, not at the next look at the list;
/// and that look comes soon. One sent before they were gone changes nothing.
pub fn contact_back(db: &PeopleDb, peer: &str, sent_ms: i64, now: i64) -> Result<(), String> {
    let gone_ms = db.contact(peer).and_then(|(c, _)| c[GONE_MS].as_i64());
    if gone_ms.is_some_and(|g| g >= sent_ms) {
        return Ok(());
    }
    db.update_contact(peer, now, |c| {
        c.remove(GONE);
        c.insert(HELLO_MS.into(), json!(now));
    })?;
    crate::ask_take::contact_back(db, peer, sent_ms)
}

/// The list of contacts looked at again the next time there is a moment.
pub fn look_again(db: &PeopleDb) {
    if let Err(e) = db.set_kv(NAMES_AT, &Value::Null) {
        eprintln!("task_people: {e}");
    }
}

// ================================================================ what a window is told: who is here

/// Who is in a window, as its plugin knows them (protocol-bridge 10.2).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Here {
    /// Changes with the list; `"0"`: nobody.
    pub rev: String,
    /// The people.
    pub list: Vec<Person>,
}

/// One of them: a name, and what stands for the account.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Person {
    /// `cr_…`.
    pub contact_ref: String,
    /// What I call them.
    pub name: String,
}

/// Every window's people at once, for the socket's threads (they do not wait for the contacts'
/// runtime, which may be on the network).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Roster {
    changes: Vec<Change>,
    people: BTreeMap<String, Person>,
}

impl Roster {
    /// As the ledger has it now.
    pub fn of(db: &PeopleDb, me: &str) -> Roster {
        let changes = all(db);
        let mut people = BTreeMap::new();
        for c in &changes {
            if !people.contains_key(&c.peer) && is_contact(db, &c.peer) {
                people.insert(
                    c.peer.clone(),
                    Person {
                        contact_ref: contact_ref(me, &c.peer),
                        name: name_of(db, &c.peer),
                    },
                );
            }
        }
        Roster { changes, people }
    }

    /// Who is in this window.
    pub fn here(&self, task: &str, project: Option<&str>) -> Here {
        let of: Vec<Change> = self
            .changes
            .iter()
            .filter(|c| match c.scope {
                Scope::Window => c.key == task,
                Scope::Project => Some(c.key.as_str()) == project,
            })
            .cloned()
            .collect();
        let list: Vec<Person> = in_window(&of, None)
            .into_iter()
            .filter_map(|(p, _)| self.people.get(&p).cloned())
            .collect();
        let rev = if list.is_empty() {
            "0".into()
        } else {
            let all: String = list
                .iter()
                .map(|p| format!("{}|{}\n", p.contact_ref, p.name))
                .collect();
            pocketpane_crypto::people::hex(&Sha256::digest(all.as_bytes())[..6])
        };
        Here { rev, list }
    }
}

static ROSTER: RwLock<Option<Arc<Roster>>> = RwLock::new(None);
static CHANGED: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

/// Run when someone's windows changed: the windows' waiting requests look again.
pub fn on_change(f: impl Fn() + Send + Sync + 'static) {
    let _ = CHANGED.set(Box::new(f));
}

/// Puts out who is where, when it changed. `me`: my account, as this computer last knew it. Nobody
/// was ever added: that is known without it, and said so (an empty list).
pub fn publish(db: &PeopleDb, me: Option<&str>) {
    let now = match me {
        Some(me) => Roster::of(db, me),
        None if all(db).is_empty() => Roster::default(),
        None => return,
    };
    {
        let mut r = ROSTER.write().unwrap_or_else(|e| e.into_inner());
        if r.as_deref() == Some(&now) {
            return;
        }
        *r = Some(Arc::new(now));
    }
    if let Some(f) = CHANGED.get() {
        f();
    }
}

/// Who is in a window and how far they were added, contacts only (the Mac's task list and
/// "..." menu). None: the core does not know yet.
pub fn who(task: &str, project: Option<&str>) -> Option<Vec<(String, Scope)>> {
    let r = ROSTER.read().unwrap_or_else(|e| e.into_inner()).clone()?;
    let of: Vec<Change> = r
        .changes
        .iter()
        .filter(|c| match c.scope {
            Scope::Window => c.key == task,
            Scope::Project => Some(c.key.as_str()) == project,
        })
        .cloned()
        .collect();
    Some(
        in_window(&of, None)
            .into_iter()
            .filter(|(p, _)| r.people.contains_key(p))
            .collect(),
    )
}

/// Who is in a window, for its plugin. None: the core does not know yet (the plugin keeps the list
/// it has: an empty one would let a sentence for a person through to Claude).
pub fn here(task: &str, project: Option<&str>) -> Option<Here> {
    let r = ROSTER.read().unwrap_or_else(|e| e.into_inner()).clone();
    r.map(|r| r.here(task, project))
}

// ================================================================ "@name ..." typed in a window

/// `POST /v1/people/at` (protocol-bridge 10.2).
#[derive(Debug, Clone, Deserialize)]
pub struct At {
    /// The window.
    pub window: String,
    /// The plugin instance.
    #[serde(default)]
    pub instance: String,
    /// One press of Enter.
    pub call_id: String,
    /// The whole line, "@name" and all.
    pub text: String,
    /// Whom the plugin took it for.
    #[serde(default)]
    pub contact_ref: Option<String>,
}

/// The longest sentence.
pub const MAX_TEXT: usize = 10_000;
/// How long the window waits for the server to have it.
pub const SEND_WAIT: std::time::Duration = std::time::Duration::from_secs(3);
/// How long it waits for the contacts' runtime to be free.
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// The shortest `call_id`: shorter ones could come twice by chance.
pub const CALL_ID_MIN: usize = 16;

/// What ends a name besides a blank; `.`, `/`, `-` do not (a file's name).
const AFTER_NAME: &str = "，。：；！？、,:;!?";

/// Whose name a line starts with (the plugin has the same rule, `window/at-lines.json`): `@` or `＠`
/// (after blanks), one of `names`, then a blank, one of [`AFTER_NAME`] or the end; the longest name
/// first. Gives which of `names` (more than one: the same name twice) and the rest, without the
/// marks right after the name.
pub fn at_line<'a>(line: &'a str, names: &[&str]) -> Option<(Vec<usize>, &'a str)> {
    let rest = line.trim_start().strip_prefix(['@', '＠'])?;
    let mut by_len: Vec<&str> = names.iter().copied().filter(|n| !n.is_empty()).collect();
    by_len.sort_by_key(|n| std::cmp::Reverse(n.chars().count()));
    for n in by_len {
        let Some(after) = rest.strip_prefix(n) else {
            continue;
        };
        let mark = |c: char| AFTER_NAME.contains(c);
        let text = if after.starts_with(mark) {
            after.trim_start_matches(|c| mark(c) || c.is_whitespace())
        } else if after.is_empty() || after.starts_with(char::is_whitespace) {
            after
        } else {
            continue;
        };
        let who = (0..names.len()).filter(|&i| names[i] == n).collect();
        return Some((who, text.trim()));
    }
    None
}

fn not_sent(error: &str, notice: String) -> Value {
    json!({ "drop": true, "error": error, "notice": notice })
}

/// Whom the plugin took it for is not whom it is for by what is known here: to nobody.
fn changed(l: Lang) -> Value {
    not_sent(
        "changed",
        fixed(
            l,
            words::k("The people in this window just changed. Check again. This wasn’t sent"),
        ),
    )
}

/// The matter a sentence said in this window hangs on when I picked none (CC-201, CC-405): of the
/// matters of this window with this person that are not over, the one entrusted last.
pub fn matter_here(db: &PeopleDb, task: &str, peer: &str) -> Option<AskRow> {
    ask::list(db, Some(peer))
        .into_iter()
        .filter(|r| {
            r.is_open()
                && ask::task_link(db, &r.ask_id).is_some_and(|l| {
                    let w = if r.role == "sender" {
                        l.origin_task_id
                    } else {
                        l.task_id
                    };
                    w.as_deref() == Some(task)
                })
        })
        .max_by_key(|r| {
            ask::events_of(db, &r.peer, &r.ask_id)
                .iter()
                .filter(|e| e.body["type"] == "ask.brief")
                .map(|e| e.server_ms)
                .min()
        })
}

/// The message one press of Enter becomes: the same one however often it is asked for.
pub fn at_msg_id(window: &str, call_id: &str) -> String {
    id_from("m", &format!("people_at|{window}|{call_id}"))
}

/// Takes a line for a person: kept and queued once ([`at_msg_id`]); the answer as of now
/// ([`at_answer`] again once the server had its time). `Err`: nothing was kept, this is the answer.
pub fn say_at<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    a: &At,
    ctx: &Ctx,
    now: i64,
) -> Result<String, Value> {
    let l = words::window(n.db());
    let (Some(me), Some(task)) = (n.me().map(String::from), ctx.task_id.as_deref()) else {
        return Err(match &a.contact_ref {
            Some(_) => not_sent(
                "failed",
                fixed(
                    l,
                    words::k("This wasn’t sent. Try again when OpenPeas is ready"),
                ),
            ),
            None => json!({ "drop": false }),
        });
    };
    let msg_id = at_msg_id(&a.window, &a.call_id);
    if n.db().has_message(&me, &msg_id) {
        return Ok(msg_id);
    }
    let here: Vec<(String, String)> = people(n.db(), task, ctx.project.as_deref(), None)
        .into_iter()
        .filter(|(p, _)| is_contact(n.db(), p))
        .map(|(p, _)| {
            let name = name_of(n.db(), &p);
            (p, name)
        })
        .collect();
    let names: Vec<&str> = here.iter().map(|(_, x)| x.as_str()).collect();
    let Some((who, text)) = at_line(&a.text, &names) else {
        // The plugin took it for someone who is not here any more: never to Claude.
        let Some(r) = &a.contact_ref else {
            return Err(json!({ "drop": false }));
        };
        // Here, under another name than the plugin had.
        if here.iter().any(|(p, _)| &contact_ref(&me, p) == r) {
            return Err(changed(l));
        }
        let name = crate::ask_send::account_of_ref(n.db(), &me, r)
            .map_or_else(|| fixed(l, words::k("Someone")), |p| name_of(n.db(), &p));
        return Err(not_sent(
            "not_in_window",
            say(
                l,
                words::k("{name} is no longer in this window. This wasn’t sent"),
                &[("name", &name)],
            ),
        ));
    };
    let [one] = who.as_slice() else {
        return Err(not_sent(
            "ambiguous_name",
            say(
                l,
                words::k(
                    "Two people in this window are called {name}. This wasn’t sent. Pick one on your phone",
                ),
                &[("name", names[who[0]])],
            ),
        ));
    };
    let (peer, name) = &here[*one];
    // The plugin's list was another one: it showed me someone else.
    if a.contact_ref
        .as_ref()
        .is_some_and(|r| r != &contact_ref(&me, peer))
    {
        return Err(changed(l));
    }
    if text.is_empty() {
        return Err(not_sent(
            "empty",
            say(
                l,
                words::k(
                    "That’s only the name, so nothing went to {name}. Add a space and your message",
                ),
                &[("name", name)],
            ),
        ));
    }
    if text.chars().count() > MAX_TEXT {
        return Err(not_sent(
            "too_long",
            say(
                l,
                words::k("Too long, so it didn’t go to {name}. Keep it under {n} characters"),
                &[("name", name), ("n", &MAX_TEXT.to_string())],
            ),
        ));
    }
    let mut context = json!({});
    if let Some(m) = matter_here(n.db(), task, peer) {
        context["ask_id"] = json!(m.ask_id);
    }
    if let Some(p) = &ctx.project {
        context["project_name"] = json!(p);
    }
    let p = json!({
        "type": "chat.say", "text": text, "by": "human", "context": context,
        "window": { "task_id": task },
    });
    n.queue_as(Some(&msg_id), peer, p, "people_msg", vec![], None, now)
        .map_err(|e| {
            eprintln!("task_people: a sentence not kept: {e}");
            not_sent(
                "failed",
                say(l, "This didn’t go to {name}. Try again", &[("name", name)]),
            )
        })
}

/// Whether it waits for me to accept their new account key ("{name} changed phone or reset their keys").
fn waits_for_key(db: &PeopleDb, m: &Message) -> bool {
    db.contact(&m.peer).is_some_and(|(_, warning)| warning >= 2)
        || db
            .outbox()
            .iter()
            .any(|o| o.msg_id == m.msg_id && o.last_error.as_deref() == Some("key_changed"))
}

/// What became of a line taken ([`say_at`]): what the window is told, never more than is so.
pub fn at_answer<A: Api, P: Phones>(n: &Node<A, P>, msg_id: &str) -> Value {
    let m = n.me().and_then(|me| {
        let m = n.db().message(me, msg_id)?;
        Some((contact_ref(me, &m.peer), m))
    });
    let l = words::window(n.db());
    let Some((to, m)) = m else {
        return not_sent("failed", fixed(l, words::k("This wasn’t sent. Try again")));
    };
    let name = name_of(n.db(), &m.peer);
    let told = |zh: &str| say(l, zh, &[("name", &name)]);
    let text = m.plain.as_ref().map(|p| p["text"].clone());
    let taken = |state: &str, notice: String| {
        json!({ "drop": true, "to_people": { "contact_ref": to, "text": text },
                "state": state, "notice": notice })
    };
    let why = |why: &str, notice: String| {
        let mut v = taken("waiting", notice);
        v["why"] = json!(why);
        v
    };
    match m.status.as_str() {
        "sent" | "ok" | "retracted" => taken("sent", told(words::k("Sent to {name}"))),
        // My tap is waited for, not the network.
        "sending" if waits_for_key(n.db(), &m) => why(
            "key_changed",
            told(words::k(
                "Saved for {name}. First confirm {name}’s new device on your phone",
            )),
        ),
        "sending" => taken(
            "waiting",
            told(words::k(
                "Saved for {name}. It goes out when you’re back online",
            )),
        ),
        "terms_required" => why(
            "terms",
            told(words::k(
                "Saved for {name}. First accept the new terms on your phone",
            )),
        ),
        "needs_update" => why(
            "needs_update",
            told(words::k(
                "Saved for {name}. It arrives once {name} updates OpenPeas",
            )),
        ),
        "unreachable" => not_sent(
            "unreachable",
            told(words::k(
                "{name} can’t get your messages right now. This wasn’t delivered",
            )),
        ),
        "limit" => not_sent(
            "limit",
            told(words::k(
                "You’ve sent a lot today, so this didn’t go to {name}. Try again tomorrow",
            )),
        ),
        _ => not_sent(
            "failed",
            told(words::k("This didn’t go to {name}. Try again")),
        ),
    }
}

/// `POST /v1/people/at` on the desktop: `None` (409 `hello_first`) as for the window's tools.
pub async fn route(core: &Arc<crate::plugins::Core>, a: At) -> Option<Value> {
    if !core.read(|e| e.events_ok(&a.window, &a.instance)) {
        return None;
    }
    let ctx = crate::people_tool::ctx_of(core, &a.window)?;
    let Some(node) = crate::people::DESKTOP.get() else {
        return Some(match &a.contact_ref {
            Some(_) => not_sent("failed", String::new()),
            None => json!({ "drop": false }),
        });
    };
    let core2 = core.clone();
    Some(take_at(node, &a, &ctx, move || core2.now() as i64).await)
}

/// Keeps the line, gives the server [`SEND_WAIT`] to take it, and says how it stands.
pub async fn take_at<A: Api + 'static, P: Phones + 'static>(
    node: &Arc<tokio::sync::Mutex<Node<A, P>>>,
    a: &At,
    ctx: &Ctx,
    now: impl Fn() -> i64 + Send + 'static,
) -> Value {
    let (id, kept) = {
        // Busy on the network for long: nothing was kept, and that is what is said.
        // No ledger to ask for the language: the plugin says it in its own words.
        let Ok(mut n) = tokio::time::timeout(LOCK_WAIT, node.lock()).await else {
            return not_sent("failed", String::new());
        };
        match say_at(&mut n, a, ctx, now()) {
            Ok(id) => {
                let kept = at_answer(&n, &id);
                (id, kept)
            }
            Err(v) => return v,
        }
    };
    // The same press again, gone already (or given up).
    if kept["state"] != "waiting" {
        return kept;
    }
    // Sent on its own: a window that stops waiting does not cut it off.
    let n2 = node.clone();
    let sent = tokio::spawn(async move {
        let mut n = n2.lock().await;
        n.flush(now()).await;
    });
    let _ = tokio::time::timeout(SEND_WAIT, sent).await;
    // Still on the network: kept, not known to have gone.
    match tokio::time::timeout(std::time::Duration::from_millis(500), node.lock()).await {
        Ok(n) => at_answer(&n, &id),
        Err(_) => kept,
    }
}
