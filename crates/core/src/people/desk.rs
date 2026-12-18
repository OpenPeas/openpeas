//! The person at this computer using contacts themselves: the `people` part of the Mac's state, and every `people.*` action. The phone's own
//! `people/core.ts`, `store.ts`, `ops.ts` and `rotate.ts` do the same on a phone; the rules are
//! theirs, tested with the same samples.
//!
//! - What is shown is facts, never sentences (the Mac says them). A conversation's lines are never in
//!   the state: each person carries `rev`, and the Mac fetches the one it shows (`people.thread`).
//! - What changes something is kept here first and answered at once; what has to reach the server
//!   (removing someone, a request, …) waits in a small queue of its own (`desk.ops` in the ledger) and
//!   goes when it can, the way the phone's `ops.ts` does: the Mac never waits for the network.
//! - Whatever the phone and this computer both do goes through the same functions of
//!   [`super::node::Node`] and [`super::contacts`].

use super::contact_meta;
use super::db::{Message, PeopleDb};
use super::node::{Api, Change, Node, Phones, Status};
use super::{contacts, files};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tokio::sync::{Mutex, Notify};

/// A sentence can be taken back this long after it went (17.9; the node's own rule).
pub const RETRACT_MS: i64 = super::node::RETRACT_WITHIN_MS;
/// A conversation's page at most.
pub const PAGE_MAX: usize = 200;
/// The terms version this build agrees to (the phone's `TERMS_VERSION`).
pub const TERMS_VERSION: i64 = 2;
/// A queued server step is tried again after this, doubled each time up to an hour.
const OPS_AGAIN_MS: i64 = 30_000;
/// The latest sentences a report may carry.
const REPORT_RECENT: usize = 10;

const OPS: &str = "desk.ops";
/// What was said before still comes over from my other devices this long after it was asked.
const HISTORY_FILLS_MS: i64 = 5 * 60_000;
const CLIENT: &str = "desk.client|";

// ---------------------------------------------------------------- what the Mac is shown

static VIEW: StdMutex<Option<Value>> = StdMutex::new(None);
static VIEWED: AtomicU64 = AtomicU64::new(0);
static REVS: StdMutex<Option<HashMap<String, u64>>> = StdMutex::new(None);
static STIRRED: OnceLock<Notify> = OnceLock::new();
/// What to ring for, not yet shown by the Mac: `(id, item)`.
static RINGS: StdMutex<Vec<(String, Value)>> = StdMutex::new(Vec::new());
/// A sentence that may ring: its id, whose, when the server took it, what was said, by whom.
type RingRow = (String, String, Option<i64>, Option<String>, Option<String>);
/// What came in before this is never rung for (what piled up while it slept or was off: only the
/// numbers).
static RING_FROM: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(i64::MAX);
/// Requests already rung for (or there when it started).
static RUNG_REQUESTS: StdMutex<Option<std::collections::HashSet<String>>> = StdMutex::new(None);
/// The Mac can show notifications now: its window is there, the system lets it, and the "Show
/// notifications on this computer" switch is on (`people.hold`).
static MAC_CAN_RING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// A sentence rung for only this soon after it came (a later one only counts).
const RING_WITHIN_MS: i64 = 2 * 60_000;

fn stirred() -> &'static Notify {
    STIRRED.get_or_init(Notify::new)
}

/// Something shown may have changed outside the node (a list fetched, the network): looked at soon.
pub fn stir() {
    stirred().notify_one();
}

/// The `people` part of the state; none before contacts start (the Mac then says why itself).
pub fn view() -> Option<Value> {
    VIEW.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// How many times [`view`] changed.
pub fn viewed() -> u64 {
    VIEWED.load(Ordering::SeqCst)
}

fn publish(v: Value) -> bool {
    let mut g = VIEW.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref() == Some(&v) {
        return false;
    }
    *g = Some(v);
    VIEWED.fetch_add(1, Ordering::SeqCst);
    true
}

fn bump(peer: &str) {
    let mut g = REVS.lock().unwrap_or_else(|e| e.into_inner());
    *g.get_or_insert_with(HashMap::new)
        .entry(peer.to_string())
        .or_insert(0) += 1;
}

fn rev(peer: &str) -> u64 {
    REVS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|m| m.get(peer).copied())
        .unwrap_or(0)
}

/// Takes what changed in the node, and shows what is now. Called with the node held: after each
/// round of the contacts' loop and after each action here.
pub fn look<A: Api, P: Phones>(n: &mut Node<A, P>, now: i64) -> bool {
    for c in n.take_changes() {
        match c {
            Change::Conversation(p) => bump(&p),
            // Looked at on a phone of mine: counted here too.
            Change::SelfMeta(k) if k.starts_with("self.read|") => {
                if let Some(v) = n.db().self_meta(&k)
                    && let (Some(p), Some(m)) = (v["peer"].as_str(), v["upto_msg_id"].as_str())
                {
                    let _ = n.db().read_upto(p, m, now);
                    unring_upto(n.db(), p);
                    bump(p);
                }
            }
            Change::SelfMeta(k) if k.starts_with(contact_meta::TYPE) => {
                if let Some((_, p)) = k.split_once('|') {
                    bump(p);
                }
            }
            Change::Contact(p) => bump(&p),
            _ => {}
        }
    }
    if n.db().settle_reads(now).unwrap_or(false) {
        // A sentence looked at elsewhere came here only now.
        for p in n.db().unread().keys() {
            bump(p);
        }
    }
    note_rings(n.db(), now);
    publish(build(n, now))
}

/// Whether the Mac said it can ring (window there, allowed, switched on).
pub fn mac_can_ring() -> bool {
    MAC_CAN_RING.load(Ordering::SeqCst)
}

/// New sentences of theirs and new requests since the last look, for the Mac to ring for.
fn note_rings(db: &PeopleDb, now: i64) {
    let from = RING_FROM.load(Ordering::SeqCst);
    if from == i64::MAX {
        // Started now: nothing before rings.
        RING_FROM.store(now, Ordering::SeqCst);
        let ids = requests_now(db);
        *RUNG_REQUESTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(ids);
        return;
    }
    let mut rings = RINGS.lock().unwrap_or_else(|e| e.into_inner());
    let rows: Vec<RingRow> = db.with_conn(|c| {
        c.prepare(
            "SELECT msg_id, peer, server_ms, plain, by FROM people_messages
             WHERE dir = 'in' AND kind = 'chat' AND type = 'chat.say' AND seq IS NOT NULL
               AND status = 'ok' AND got_ms > ?1 ORDER BY got_ms, rowid",
        )
        .and_then(|mut q| {
            q.query_map(rusqlite::params![from], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map(|r| r.flatten().collect())
        })
        .unwrap_or_default()
    });
    RING_FROM.store(now, Ordering::SeqCst);
    for (id, peer, at, plain, by) in rows {
        if at.is_some_and(|t| now - t > RING_WITHIN_MS) || peer.starts_with("web:") {
            continue;
        }
        let p: Value = plain
            .and_then(|x| serde_json::from_str(&x).ok())
            .unwrap_or(Value::Null);
        let mut v = json!({ "id": id, "kind": "msg", "peer": peer, "at": at, "by": by });
        if let Some(t) = p["text"].as_str() {
            v["text"] = json!(
                t.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(200)
                    .collect::<String>()
            );
        }
        if let Some(f) = p["files"].as_array().and_then(|f| f.first()) {
            v["file"] = f["name"].clone();
            v["image"] = json!(f["mime"].as_str().is_some_and(|m| m.starts_with("image/")));
        }
        rings.push((id, v));
    }
    let ids = requests_now(db);
    let mut rung = RUNG_REQUESTS.lock().unwrap_or_else(|e| e.into_inner());
    let seen = rung.get_or_insert_with(Default::default);
    for r in db
        .list("requests")
        .and_then(|(v, _)| v.as_array().cloned())
        .unwrap_or_default()
    {
        let Some(id) = s(&r, "request_id") else {
            continue;
        };
        if seen.insert(id.clone()) {
            rings.push((
                format!("req:{id}"),
                json!({ "id": format!("req:{id}"), "kind": "request", "request": id,
                    "name": r["card"]["name"], "email": r["from_email"] }),
            ));
        }
    }
    seen.retain(|x| ids.contains(x));
    // At most the last 20 wait to be shown.
    let over = rings.len().saturating_sub(20);
    rings.drain(..over);
}

fn requests_now(db: &PeopleDb) -> std::collections::HashSet<String> {
    db.list("requests")
        .and_then(|(v, _)| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|r| s(r, "request_id"))
        .collect()
}

/// Looked at elsewhere (here or on my phone): no ring for it any more.
fn unring_upto(db: &PeopleDb, peer: &str) {
    let upto = db.with_conn(|c| {
        c.query_row(
            "SELECT upto_ms FROM people_reads WHERE peer = ?1",
            rusqlite::params![peer],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
    });
    RINGS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(_, v)| v["peer"] != json!(peer) || v["at"].as_i64().unwrap_or(i64::MAX) > upto);
}

fn status_word<A: Api, P: Phones>(n: &Node<A, P>) -> &'static str {
    match n.status() {
        Status::Ready => "ready",
        Status::NeedKeys if n.my_join_code().is_some() => "joining",
        Status::NeedKeys => "need_keys",
        Status::KeysTaken => "key_clash",
        Status::ServerTooOld => "old_server",
        Status::NotSignedIn => "signed_out",
        Status::Off => "starting",
    }
}

/// Who said a line, as the Mac shows it: `me`, `my_clone`, `them`, `their_clone`.
fn who(m: &Message) -> &'static str {
    let clone = m.by.as_deref() == Some("clone");
    match (m.dir == "out", clone) {
        (true, true) => "my_clone",
        (true, false) => "me",
        (false, true) => "their_clone",
        (false, false) => "them",
    }
}

/// A line's kind: `text`, `image`, `file`, `card`, `retracted`, `unreadable`, `other`.
fn line_kind(m: &Message) -> &'static str {
    let p = m.plain.as_ref().unwrap_or(&Value::Null);
    if m.status == "retracted" || p["retracted"] == true {
        return "retracted";
    }
    if m.status == "unreadable" || p.get("unreadable").is_some() {
        return "unreadable";
    }
    if m.r#type.as_deref() != Some("chat.say") {
        return "other";
    }
    let text = p["text"].as_str().is_some_and(|t| !t.trim().is_empty());
    if let Some(f) = p["files"].as_array().and_then(|f| f.first())
        && !text
    {
        let pic = f["mime"].as_str().is_some_and(|m| m.starts_with("image/"));
        return if pic { "image" } else { "file" };
    }
    if !text && p.get("card").is_some() {
        return "card";
    }
    "text"
}

/// The state a sentence of mine is in, as the Mac shows it: `sending`, `sent`, `failed`,
/// `unreachable`, `update` (they have to update), `terms` (I have to agree first), `uploading`.
fn send_state(m: &Message) -> Option<&'static str> {
    if m.dir != "out" {
        return None;
    }
    Some(match m.status.as_str() {
        "sending" => "sending",
        "uploading" => "uploading",
        "unreachable" => "unreachable",
        "needs_update" => "update",
        "terms_required" => "terms",
        "failed" | "limit" => "failed",
        _ => "sent",
    })
}

fn at_of(m: &Message) -> i64 {
    m.server_ms.unwrap_or(m.got_ms)
}

fn last_line(m: &Message) -> Value {
    let p = m.plain.as_ref().unwrap_or(&Value::Null);
    let text: String = p["text"].as_str().unwrap_or("").chars().take(120).collect();
    let mut v = json!({
        "who": who(m), "kind": line_kind(m), "at": at_of(m),
    });
    if !text.is_empty() && line_kind(m) == "text" {
        v["text"] = json!(text);
    }
    if let Some(f) = p["files"].as_array().and_then(|f| f.first()) {
        v["file"] = json!(f["name"].as_str().unwrap_or(""));
    }
    if let Some(s) = send_state(m) {
        v["state"] = json!(s);
    }
    v
}

pub(super) fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(String::from)
}

fn str_list(v: Option<Value>) -> Vec<String> {
    v.and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// The whole `people` part.
fn build<A: Api, P: Phones>(n: &Node<A, P>, _now: i64) -> Value {
    let db = n.db();
    let me = n.me().map(String::from);
    let server = db.list("contacts").map(|(v, _)| v);
    let kept: BTreeMap<String, Value> = db.contacts().into_iter().collect();
    let lasts = db.last_lines();
    let unread = db.unread();
    let drafts = db.drafted();
    let muted = str_list(db.kv("clone_muted_by_me"));
    let blocked: Vec<String> = db
        .list("blocks")
        .and_then(|(v, _)| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|b| s(b, "account_id"))
        .collect();
    // Who is a contact: the server's list as last fetched; before it ever was, those kept here
    // and not gone.
    let mut ids: Vec<(String, Value)> = match &server {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(|i| Some((s(i, "account_id")?, i.clone())))
            .collect(),
        _ => kept
            .iter()
            .filter(|(_, c)| c[crate::task_people::GONE] != true)
            .map(|(k, _)| (k.clone(), Value::Null))
            .collect(),
    };
    ids.retain(|(id, _)| Some(id) != me.as_ref() && !blocked.contains(id));
    let mut people = vec![];
    for (id, it) in &ids {
        let c = kept.get(id).cloned().unwrap_or(Value::Null);
        let meta = db
            .self_meta(&format!("{}|{id}", contact_meta::TYPE))
            .unwrap_or(Value::Null);
        let notify = it["notify"].as_str().map(String::from).unwrap_or_else(|| {
            if muted.contains(id) {
                "decisions".into()
            } else {
                "all".into()
            }
        });
        let mut p = json!({
            "id": id,
            "name": c["profile"]["name"],
            "remark": meta["remark"],
            "email": it["email"],
            "face": c["face"]["path"],
            "tier": meta["tier"].as_str().unwrap_or("receive"),
            // How what they entrust runs; none: never picked, the accept asks once.
            "take_mode": contact_meta::take_mode(db, id),
            // When I moved between the tiers (contact_meta `tier_log`): grey lines in the conversation.
            "tier_log": meta.get("tier_log").cloned().unwrap_or_else(|| json!([])),
            "notify": notify,
            "reach": it["reach"].as_str().unwrap_or("ok"),
            "since": it["since_ms"],
            "unread": unread.get(id).copied().unwrap_or(0),
            "rev": rev(id),
        });
        if c[crate::task_people::GONE] == true {
            p["gone"] = json!(true);
        }
        match db.contact(id).map(|(_, w)| w).unwrap_or(0) {
            0 => {}
            1 => p["key_warning"] = json!("device"),
            _ => p["key_warning"] = json!("account"),
        }
        if !c["profile_key"].is_string() {
            // Not said hello yet: no name, no picture (the email shows).
            p["no_hello"] = json!(true);
        }
        if let Some(caps) = c["caps"].as_array() {
            p["can_ask"] = json!(caps.iter().any(|x| x == "ask/1"));
        }
        if let Some(m) = lasts.get(id) {
            p["last"] = last_line(m);
        }
        if drafts.contains(id) {
            p["draft"] = json!(true);
        }
        people.push(p);
    }
    let requests: Vec<Value> = db
        .list("requests")
        .and_then(|(v, _)| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .map(|r| {
            json!({
                "id": r["request_id"], "account": r["from_account"], "email": r["from_email"],
                "name": r["card"]["name"], "face": r["face"], "note": r["note"],
                "via": r["via"], "at": r["created_ms"],
                "public_name": r["public_profile"]["display_name"],
            })
        })
        .collect();
    let joins: Vec<Value> = n
        .joins_waiting()
        .into_iter()
        .map(|(id, device, code)| json!({ "id": id, "device": device, "code": code }))
        .collect();
    let code = db
        .list("code")
        .and_then(|(v, _)| v.as_str().map(String::from));
    let fpr = n.own_fpr();
    let page = db
        .kv(crate::clone::ADDRESS)
        .and_then(|a| a.as_str().map(String::from));
    let url = code
        .as_deref()
        .map(|c| code_url(c, fpr.as_deref(), page.as_deref()));
    let named = db
        .kv(crate::clone::MY_PROFILE)
        .is_some_and(|p| p["name"].as_str().is_some_and(|x| !x.trim().is_empty()));
    let total: i64 = people.iter().filter_map(|p| p["unread"].as_i64()).sum();
    let mut v = json!({
        "status": status_word(n),
        "terms_needed": contacts::terms_needed(),
        "online": contacts::online(),
        "me": {
            "id": me, "email": n.own_email(), "code": code, "code_url": url,
            "code_needs_app": page.is_none(), "named": named,
        },
        "unread": total,
        "contacts": people,
        "requests": requests,
        "joins": joins,
        "blocked": blocked.len(),
        "ring": RINGS.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|(_, v)| v.clone()).collect::<Vec<_>>(),
        // Matters and drafts as facts.
        "cards": super::desk_ask::cards(n),
    });
    if let Some(c) = n.my_join_code() {
        v["join_code"] = json!(c);
    }
    v
}

/// My code as a link (the phone's `contactCodeUrl`): my web page's when I have one (anyone can
/// open it), the App's otherwise.
pub fn code_url(code: &str, fpr: Option<&str>, page: Option<&str>) -> String {
    let code = code.to_lowercase();
    match (page, fpr) {
        (Some(p), Some(f)) => format!("{}#c={code}&f={f}", crate::clone::page_url(p)),
        (Some(p), None) => format!("{}#c={code}", crate::clone::page_url(p)),
        (None, Some(f)) => format!("couchship://c/{code}#{f}"),
        (None, None) => format!("couchship://c/{code}"),
    }
}

// ---------------------------------------------------------------- a conversation's lines

/// One line as the Mac shows it (no keys: a file's own key stays here).
pub(super) fn line(db: &PeopleDb, m: &Message, now: i64) -> Value {
    let p = m.plain.clone().unwrap_or(Value::Null);
    let kind = line_kind(m);
    let mut v = json!({
        "id": m.msg_id, "who": who(m), "kind": kind, "type": m.r#type, "at": at_of(m),
    });
    if kind != "retracted" && kind != "unreadable" {
        if let Some(t) = p["text"].as_str() {
            v["text"] = json!(t);
        }
        let fs: Vec<Value> = p["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| {
                let mut x = json!({
                    "name": f["name"], "mime": f["mime"], "size": f["size"],
                    "thumb": f["thumb_jpeg_b64"],
                });
                if let Some(id) = f["blob_id"].as_str() {
                    match db.file(id) {
                        Some((Some(path), _)) if std::path::Path::new(&path).is_file() => {
                            x["path"] = json!(path)
                        }
                        Some((_, st)) if st == "expired" => x["expired"] = json!(true),
                        _ => {}
                    }
                } else if let Some(l) = f["local_path"].as_str() {
                    x["path"] = json!(l);
                }
                x
            })
            .collect();
        if !fs.is_empty() {
            v["files"] = json!(fs);
        }
        for k in ["card", "context", "reply_to"] {
            if let Some(x) = p.get(k) {
                v[k] = x.clone();
            }
        }
    }
    if let Some(a) = &m.ask_id {
        v["ask_id"] = json!(a);
    }
    if let Some(st) = send_state(m) {
        v["state"] = json!(st);
        if kind != "retracted" && m.by.as_deref() != Some("clone") && now - at_of(m) <= RETRACT_MS {
            v["can_retract"] = json!(true);
        }
    }
    v
}

// ---------------------------------------------------------------- the actions

type Door = Box<dyn Fn(Value) -> Pin<Box<dyn Future<Output = Value> + Send>> + Send + Sync>;
static DOOR: OnceLock<Door> = OnceLock::new();

/// Whether an action is one of these.
pub fn is_mine(kind: &str) -> bool {
    kind.starts_with("people.")
}

/// A `people.*` action from the Mac.
pub async fn from_ui(a: &Value) -> Value {
    match DOOR.get() {
        Some(d) => d(a.clone()).await,
        None => no("no_people"),
    }
}

fn no(error: &str) -> Value {
    json!({ "ok": false, "error": error })
}

fn yes() -> Value {
    json!({ "ok": true })
}

/// Opens the door for the running node, and keeps the people part up to date: the lists fetched
/// when due, the queued server steps sent, what changed shown.
pub fn open<A, P, C>(
    node: &Arc<Mutex<Node<A, P>>>,
    api: C,
    now: impl Fn() -> i64 + Send + Sync + 'static,
) where
    A: Api + 'static,
    P: Phones + 'static,
    C: Api + Clone + 'static,
{
    let now = Arc::new(now);
    let (n0, api0, now0) = (Arc::downgrade(node), api.clone(), now.clone());
    let _ = DOOR.set(Box::new(move |a| {
        let (n, api, now) = (n0.clone(), api0.clone(), now0.clone());
        Box::pin(async move {
            let Some(n) = n.upgrade() else {
                return no("no_people");
            };
            let out = act(&n, &api, &a, now()).await;
            look(&mut *n.lock().await, now());
            out
        })
    }));
    let node = node.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(std::time::Duration::from_secs(2));
        loop {
            tokio::select! {
                _ = t.tick() => {},
                () = stirred().notified() => {},
            }
            step(&node, &api, now()).await;
        }
    });
}

/// One round: the lists fetched when due, the queued server steps sent, what changed shown (the
/// loop of [`open`]; tests drive it themselves).
pub async fn step<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, now: i64) {
    if contacts::due(now) {
        contacts::refresh(node, api, now).await;
    }
    send_ops(node, api, now).await;
    look(&mut *node.lock().await, now);
}

/// What the Mac asked, done.
pub async fn act<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    a: &Value,
    now: i64,
) -> Value {
    let t = a["type"].as_str().unwrap_or("");
    let peer = s(a, "peer").unwrap_or_default();
    {
        let n = node.lock().await;
        if n.me().is_none() {
            return no("no_people");
        }
        let ready = n.status() == Status::Ready;
        let any = [
            "people.join",
            "people.join.retry",
            "people.terms.accept",
            "people.thread",
        ];
        if !ready && !any.contains(&t) {
            return no("not_ready");
        }
    }
    match t {
        "people.thread" => thread(&*node.lock().await, a, now),
        "people.say" => say(node, api, a, now).await,
        "people.resend" => {
            let id = s(a, "msg_id").unwrap_or_default();
            resend(node, api, &id, now).await
        }
        "people.retract" => {
            retract(node, api, &peer, &s(a, "msg_id").unwrap_or_default(), now).await
        }
        "people.read" => {
            read(
                node,
                api,
                &peer,
                &s(a, "upto_msg_id").unwrap_or_default(),
                now,
            )
            .await
        }
        "people.draft" => {
            let n = node.lock().await;
            match n
                .db()
                .set_draft(&peer, a["text"].as_str().unwrap_or(""), now)
            {
                Ok(()) => {
                    bump(&peer);
                    yes()
                }
                Err(_) => no("store"),
            }
        }
        "people.draft.get" => {
            let n = node.lock().await;
            json!({ "ok": true, "text": n.db().draft(&peer) })
        }
        "people.set" => set(node, api, &peer, a, now).await,
        "people.remove" => drop_person(node, &peer, "remove", now).await,
        "people.block" => drop_person(node, &peer, "block", now).await,
        "people.unblock" => {
            queue_op(
                node.lock().await.db(),
                json!({ "op": "unblock", "account": peer }),
                now,
            );
            yes()
        }
        "people.blocked" => {
            let n = node.lock().await;
            let items = n.db().list("blocks").map(|(v, _)| v).unwrap_or(json!([]));
            json!({ "ok": true, "items": items })
        }
        "people.forget" => {
            let mut n = node.lock().await;
            let id = pocketpane_crypto::people::new_id("fg").unwrap_or_default();
            let p = json!({ "type": "contact.forget_me", "request_id": id });
            match n.queue(&peer, p, "none", vec![], None, now) {
                Ok(_) => yes(),
                Err(_) => no("store"),
            }
        }
        "people.report" => report(node, api, &peer, a, now).await,
        "people.accept_key" => accept_key(node, &peer, now).await,
        "people.add" => {
            let email = a["email"].as_str().unwrap_or("").trim().to_lowercase();
            if !plausible_email(&email) {
                return no("bad_email");
            }
            let n = node.lock().await;
            if n.own_email()
                .is_some_and(|m| m.eq_ignore_ascii_case(&email))
            {
                return no("self");
            }
            queue_op(n.db(), json!({ "op": "add", "email": email }), now);
            yes()
        }
        "people.request" => {
            let id = s(a, "id").unwrap_or_default();
            let yes_ = a["yes"].as_bool().unwrap_or(false);
            let n = node.lock().await;
            // Off the list at once; the server is told next.
            if let Some((v, _)) = n.db().list("requests") {
                let left: Vec<Value> = v
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|r| r["request_id"] != json!(id))
                    .cloned()
                    .collect();
                let _ = n.db().set_list("requests", &json!(left), now);
            }
            contacts::drop_face(&format!("req_{id}"));
            let op = if yes_ { "accept" } else { "decline" };
            queue_op(n.db(), json!({ "op": op, "id": id }), now);
            yes()
        }
        "people.join" => {
            let id = s(a, "id").unwrap_or_default();
            let mut n = node.lock().await;
            let r = if a["yes"].as_bool() == Some(true) {
                n.approve_join(&id, now).await
            } else {
                n.deny_join(&id, now)
            };
            match r {
                Ok(()) => yes(),
                Err(e) => {
                    eprintln!("people: a join: {e}");
                    no("failed")
                }
            }
        }
        "people.join.retry" => match node.lock().await.start_join(now) {
            Ok(_) => yes(),
            Err(_) => no("failed"),
        },
        "people.terms.accept" => {
            let b = json!({ "terms_version": TERMS_VERSION });
            match api.call("POST", "/v1/terms/accept", Some(b)).await {
                Ok(r) if r.status < 300 => {
                    contacts::terms_agreed();
                    contacts::again();
                    // What waited on it goes now.
                    let n = node.lock().await;
                    n.db().with_conn(|c| {
                        let _ = c.execute(
                            "UPDATE people_outbox SET next_ms = ?1 WHERE last_error LIKE '%terms%'",
                            rusqlite::params![now],
                        );
                        let _ = c.execute(
                            "UPDATE people_messages SET status = 'sending' WHERE status = 'terms_required'",
                            [],
                        );
                    });
                    yes()
                }
                Ok(_) => no("failed"),
                Err(_) => no("offline"),
            }
        }
        "people.file" => file(node, api, &peer, a, now).await,
        // A screenshot of a delivery: `ask_id`, `item_id`, `n`.
        "people.ask.picture" => ask_picture(node, api, &peer, a, now).await,
        // A picture or file of a matter or of my draft of one: `ask_id` or `draft_id`, `n`.
        "people.ask.file" => ask_file(node, api, &peer, a, now).await,
        // The Mac showed (or chose not to show) these.
        "people.rung" => {
            let ids: Vec<String> = a["ids"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x.as_str().map(String::from))
                .collect();
            RINGS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .retain(|(id, _)| !ids.contains(id));
            stir();
            yes()
        }
        // Whether the Mac can ring: its window there, the system allowing it, "Show notifications on this computer" on.
        "people.hold" => {
            MAC_CAN_RING.store(a["on"].as_bool().unwrap_or(false), Ordering::SeqCst);
            yes()
        }
        // Matters (batch 3): one, a person's lists, what I tap, my clone's drafts.
        "people.ask" => {
            let n = node.lock().await;
            match super::desk_ask::view(&n, a["ask_id"].as_str().unwrap_or("")) {
                Some(v) => json!({ "ok": true, "ask": v }),
                None => no("gone"),
            }
        }
        // The window the matter became, as both people see it.
        "people.ask.window" => {
            let mut n = node.lock().await;
            let id = a["ask_id"].as_str().unwrap_or("");
            let Some(row) = crate::ask::get(n.db(), id) else {
                return no("gone");
            };
            crate::ask_log::look(&mut n, id, now);
            let since = a["since"].as_i64().unwrap_or(0);
            let (entries, st, have) = crate::ask_log::since(n.db(), id, since);
            json!({ "ok": true, "entries": entries, "last": st.last, "have": have, "rev": st.rev,
                "takes": crate::ask_log::takes(n.db(), &row.peer) })
        }
        "people.asks" => {
            let n = node.lock().await;
            let which = a["which"].as_str().unwrap_or("open");
            json!({ "ok": true, "items": super::desk_ask::list(&n, &peer, which),
                "drafts": super::desk_ask::drafts_for(&n, &peer) })
        }
        "people.ask.act" => {
            let mut n = node.lock().await;
            let out = super::desk_ask::act(&mut n, a, now);
            bump(&peer);
            out
        }
        "people.ask.send" => {
            let mut n = node.lock().await;
            super::desk_ask::send_draft(&mut n, a["draft_id"].as_str().unwrap_or(""), now)
        }
        "people.ask.swap" => {
            let mut n = node.lock().await;
            let out = super::desk_ask::swap(&mut n, a, now);
            bump(&peer);
            out
        }
        "people.ask.drop" => {
            let mut n = node.lock().await;
            super::desk_ask::drop_draft(&mut n, a["draft_id"].as_str().unwrap_or(""), now)
        }
        // What this computer does for a phone of mine (`ask.run`: a draft's steps, "Look it up in the project",
        // "Continue", retries), asked by the Mac the same way.
        "people.ask.run" => {
            let mut raw = a.clone();
            if let Some(m) = raw.as_object_mut() {
                m.remove("peer");
            }
            // Files picked with it (paths on this computer): at the service first, then the draft.
            if let Some(paths) = raw.as_object_mut().and_then(|m| m.remove("files")) {
                match ask_upload(node, api, &peer, &raw, &paths, now).await {
                    Ok(refs) => raw["attachments"] = json!(refs),
                    Err(e) => return e,
                }
            }
            super::desk_ask::run(raw, std::time::Duration::from_secs(20)).await
        }
        // Who is in a task's "People", and what of them is shown in it.
        "people.task.view" => {
            let n = node.lock().await;
            super::desk_task::view(&n, a, now)
        }
        "people.task" => {
            let mut n = node.lock().await;
            super::desk_task::set(&mut n, a, now)
        }
        "people.task.say" => {
            let out = {
                let mut n = node.lock().await;
                super::desk_task::say(&mut n, a, now)
            };
            if out["ok"] == true {
                bump(&peer);
                stir();
            }
            out
        }
        "people.refresh" => {
            contacts::again();
            stir();
            yes()
        }
        _ => no("unknown"),
    }
}

fn thread<A: Api, P: Phones>(n: &Node<A, P>, a: &Value, now: i64) -> Value {
    let peer = s(a, "peer").unwrap_or_default();
    let limit = a["limit"].as_u64().unwrap_or(60).clamp(1, PAGE_MAX as u64) as usize;
    let rows = n
        .db()
        .page(&peer, a["before"].as_i64(), a["after"].as_i64(), limit);
    let older = rows
        .first()
        .is_some_and(|m| n.db().said_before(&peer, at_of(m)));
    let lines: Vec<Value> = rows.iter().map(|m| line(n.db(), m, now)).collect();
    // Still coming over from my phone: what is older may not be here yet.
    let filling = n
        .db()
        .kv(super::HISTORY_ASKED)
        .and_then(|v| v.as_i64())
        .is_some_and(|at| now - at < HISTORY_FILLS_MS);
    json!({
        "ok": true, "lines": lines, "older": older, "filling": filling, "rev": rev(&peer),
        "draft": n.db().draft(&peer),
    })
}

fn client_seen(db: &PeopleDb, client: &str) -> Option<String> {
    db.kv(&format!("{CLIENT}{client}"))
        .and_then(|v| v.as_str().map(String::from))
}

async fn say<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    a: &Value,
    now: i64,
) -> Value {
    let peer = s(a, "peer").unwrap_or_default();
    let text = a["text"].as_str().unwrap_or("").trim_end().to_string();
    let client = s(a, "client_id").unwrap_or_default();
    let paths: Vec<String> = a["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p.as_str().map(String::from))
        .collect();
    if text.trim().is_empty() && paths.is_empty() {
        return no("empty");
    }
    if paths.len() > 9 {
        return no("too_many");
    }
    let ask = s(a, "ask_id");
    let mut n = node.lock().await;
    if !client.is_empty()
        && let Some(id) = client_seen(n.db(), &client)
    {
        return json!({ "ok": true, "msg_id": id });
    }
    let r = if paths.is_empty() {
        n.say(&peer, &text, ask.as_deref(), now)
    } else {
        // Written here at once, as it will look; the files go up after, then it is sent.
        let mut picked = vec![];
        for p in &paths {
            let path = std::path::Path::new(p);
            match std::fs::metadata(path) {
                Ok(m) if m.is_file() && m.len() <= files::MAX => picked.push(json!({
                    "local_path": p, "name": files::name_of(path),
                    "mime": files::mime(&files::name_of(path)), "size": m.len(),
                })),
                Ok(m) if m.len() > files::MAX => return no("too_big"),
                _ => return no("missing"),
            }
        }
        let id = match pocketpane_crypto::people::new_id("m") {
            Ok(id) => id,
            Err(_) => return no("failed"),
        };
        let mut plain = json!({ "type": "chat.say", "by": "human", "files": picked });
        if !text.is_empty() {
            plain["text"] = json!(text);
        }
        if let Some(x) = &ask {
            plain["context"] = json!({ "ask_id": x });
        }
        let me = n.me().unwrap_or_default().to_string();
        let m = Message {
            from_account: me,
            msg_id: id.clone(),
            peer: peer.clone(),
            dir: "out".into(),
            kind: "chat".into(),
            r#type: Some("chat.say".into()),
            from_device: Some(n.device_id().into()),
            server_ms: None,
            sent_at: None,
            ask_id: ask.clone(),
            by: Some("human".into()),
            status: "uploading".into(),
            plain: Some(plain),
            seq: None,
            got_ms: now,
        };
        match n.db().insert_message(&m) {
            Ok(_) => {
                n.touched(Change::Conversation(peer.clone()));
                Ok(id)
            }
            Err(e) => Err(e),
        }
    };
    let id = match r {
        Ok(id) => id,
        Err(e) => {
            eprintln!("people: a sentence not kept: {e}");
            return no("store");
        }
    };
    if !client.is_empty() {
        let _ = n.db().set_kv(&format!("{CLIENT}{client}"), &json!(id));
    }
    let _ = n.db().set_draft(&peer, "", now);
    drop(n);
    if !paths.is_empty() {
        send_files(node, api, &peer, &id, now).await;
    }
    json!({ "ok": true, "msg_id": id })
}

/// A sentence with files written here: each put at the service, then the sentence sent with their
/// references. A file that cannot go leaves the sentence `failed` ("Not delivered, tap to resend" tries it
/// again from here).
async fn send_files<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    msg_id: &str,
    now: i64,
) {
    let (me, plain) = {
        let n = node.lock().await;
        let me = n.me().unwrap_or_default().to_string();
        let Some(m) = n.db().message(&me, msg_id) else {
            return;
        };
        (me, m.plain.unwrap_or(Value::Null))
    };
    let mut refs = vec![];
    let mut picked = vec![];
    for f in plain["files"].as_array().cloned().unwrap_or_default() {
        if f.get("blob_id").is_some() {
            refs.push(f);
            continue;
        }
        let p = f["local_path"].as_str().unwrap_or("");
        let got = match files::pick(std::path::Path::new(p)) {
            Ok(x) => files::upload(api, &x).await.map(|r| (x, r)),
            Err(e) => Err(e),
        };
        match got {
            Ok((x, r)) => {
                refs.push(r.clone());
                picked.push((x, r));
            }
            Err(e) => {
                let n = node.lock().await;
                let mut kept = plain.clone();
                kept["failed"] = json!(e.code());
                let _ = n
                    .db()
                    .set_message_status(&me, msg_id, "failed", Some(&kept));
                bump(peer);
                return;
            }
        }
    }
    let mut out = plain.clone();
    out["files"] = json!(refs);
    if let Some(m) = out.as_object_mut() {
        m.remove("failed");
    }
    let blobs: Vec<String> = refs
        .iter()
        .filter_map(|r| r["blob_id"].as_str().map(String::from))
        .collect();
    let mut n = node.lock().await;
    for (i, (x, r)) in picked.iter().enumerate() {
        files::keep_sent(n.db(), peer, msg_id, i, x, r, now);
    }
    match n.queue_as(
        Some(msg_id),
        peer,
        out.clone(),
        "people_msg",
        blobs,
        None,
        now,
    ) {
        Ok(_) => {
            let _ = n
                .db()
                .set_message_status(&me, msg_id, "sending", Some(&out));
        }
        Err(e) => eprintln!("people: a sentence with files not queued: {e}"),
    }
    n.touched(Change::Conversation(peer.into()));
}

async fn resend<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    msg_id: &str,
    now: i64,
) -> Value {
    let (peer, upload) = {
        let n = node.lock().await;
        let me = n.me().unwrap_or_default().to_string();
        match n.db().message(&me, msg_id) {
            Some(m) => {
                let local = m.plain.as_ref().is_some_and(|p| {
                    p["files"]
                        .as_array()
                        .is_some_and(|f| f.iter().any(|x| x.get("local_path").is_some()))
                });
                (m.peer, local && m.status != "sending")
            }
            None => return no("gone"),
        }
    };
    if upload {
        {
            let n = node.lock().await;
            let me = n.me().unwrap_or_default().to_string();
            let _ = n.db().set_message_status(&me, msg_id, "uploading", None);
        }
        bump(&peer);
        send_files(node, api, &peer, msg_id, now).await;
        return yes();
    }
    match node.lock().await.resend(msg_id, now) {
        Ok(true) => yes(),
        Ok(false) => no("gone"),
        Err(_) => no("store"),
    }
}

async fn retract<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    msg_id: &str,
    now: i64,
) -> Value {
    let (me, m) = {
        let n = node.lock().await;
        let me = n.me().unwrap_or_default().to_string();
        match n.db().message(&me, msg_id) {
            Some(m) if m.dir == "out" && m.peer == peer && m.status != "retracted" => (me, m),
            _ => return no("gone"),
        }
    };
    if m.by.as_deref() == Some("clone") || now - at_of(&m) > RETRACT_MS {
        return no("too_late");
    }
    // Not taken by the server yet: out of the outbox, nobody is told.
    let sent = m.server_ms.is_some();
    if sent {
        let b = json!({ "to_account": peer, "msg_id": msg_id });
        match api.call("POST", "/v1/people/retract", Some(b)).await {
            Ok(r) if r.status < 300 || r.status == 404 => {}
            Ok(r) if r.status == 409 => return no("too_late"),
            Ok(_) => return no("failed"),
            Err(_) => return no("offline"),
        }
    }
    let mut n = node.lock().await;
    let _ = n.db().unqueue(msg_id);
    let gone = json!({ "type": m.r#type, "retracted": true });
    if n.db()
        .set_message_status(&me, msg_id, "retracted", Some(&gone))
        .is_err()
    {
        return no("store");
    }
    files::drop_kept(n.db(), peer, Some(msg_id));
    n.touched(Change::Conversation(peer.into()));
    if sent {
        let p = json!({ "type": "chat.retract", "target_msg_id": msg_id });
        if let Err(e) = n.queue(peer, p, "none", vec![], None, now) {
            eprintln!("people: a retraction not queued: {e}");
        }
    }
    yes()
}

async fn read<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    upto: &str,
    now: i64,
) -> Value {
    let seq = {
        let mut n = node.lock().await;
        match n.db().read_upto(peer, upto, now) {
            Ok(false) => return yes(),
            Ok(true) => {}
            Err(_) => return no("store"),
        }
        bump(peer);
        unring_upto(n.db(), peer);
        let me = n.me().unwrap_or_default().to_string();
        let p = json!({ "type": "self.read", "peer": peer, "upto_msg_id": upto });
        if let Err(e) = n.queue(&me, p, "none", vec![], None, now) {
            eprintln!("people: self.read not queued: {e}");
        }
        n.db().with_conn(|c| {
            c.query_row(
                "SELECT max(seq) FROM people_messages WHERE peer = ?1 AND dir = 'in' AND seq IS NOT NULL
                   AND coalesce(server_ms, got_ms) <= (SELECT upto_ms FROM people_reads WHERE peer = ?1)",
                rusqlite::params![peer],
                |r| r.get::<_, Option<i64>>(0),
            )
            .ok()
            .flatten()
        })
    };
    // The server holds pushes to my phone while I am here: what I looked at is not pushed later
    // (an older server answers 404, nothing to do).
    if let Some(q) = seq {
        let b = json!({ "upto_seq": q, "peer": peer });
        let _ = api.call("POST", "/v1/people/push-seen", Some(b)).await;
    }
    yes()
}

async fn set<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    a: &Value,
    now: i64,
) -> Value {
    if let Some(on) = a["muted"].as_bool() {
        return match crate::clone::mute(node, api, peer, on).await {
            Ok(()) => {
                contacts::again();
                stir();
                yes()
            }
            Err(e) => no(e),
        };
    }
    let mut p = json!({ "type": contact_meta::TYPE, "peer": peer });
    if let Some(r) = a.get("alias") {
        let clean: String = r
            .as_str()
            .unwrap_or("")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(40)
            .collect();
        p["remark"] = if clean.is_empty() {
            Value::Null
        } else {
            json!(clean)
        };
    }
    if let Some(t) = a["tier"].as_str() {
        if !["me", "receive", "receive_work"].contains(&t) {
            return no("bad_request");
        }
        p["tier"] = json!(t);
    }
    // How the work they send is let through
    if let Some(m) = a["take_mode"].as_str() {
        if !contact_meta::TAKE_MODES.contains(&m) {
            return no("bad_request");
        }
        p["take_mode"] = json!(m);
    }
    if p.get("remark").is_none() && p.get("tier").is_none() && p.get("take_mode").is_none() {
        return no("bad_request");
    }
    tell_meta(&mut *node.lock().await, p, now)
}

/// What I keep about a contact, changed here: kept here at once (the phone's `tellMeta` does the
/// same on the phone) and told to my other devices.
pub(crate) fn tell_meta<A: Api, P: Phones>(n: &mut Node<A, P>, p: Value, now: i64) -> Value {
    let me = n.me().unwrap_or_default().to_string();
    let peer = s(&p, "peer").unwrap_or_default();
    if contact_meta::take(n.db(), &p, now, false).is_err() {
        return no("store");
    }
    bump(&peer);
    match n.queue(&me, p, "none", vec![], None, now) {
        Ok(_) => yes(),
        Err(_) => no("store"),
    }
}

/// Removed or blocked here: gone from this computer at once, the server told when it can, a new
/// profile key for everyone left (architecture 4.5).
async fn drop_person<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    peer: &str,
    how: &str,
    now: i64,
) -> Value {
    let mut n = node.lock().await;
    if n.forget_contact(peer).is_err() {
        return no("store");
    }
    files::drop_kept(n.db(), peer, None);
    contacts::forget(n.db(), peer);
    let _ = crate::clone::memory::forget(n.db(), peer, now, false);
    let _ = n.db().set_draft(peer, "", now);
    // Off the list here at once.
    if let Some((v, _)) = n.db().list("contacts") {
        let left: Vec<Value> = v
            .as_array()
            .into_iter()
            .flatten()
            .filter(|c| c["account_id"] != json!(peer))
            .cloned()
            .collect();
        let _ = n.db().set_list("contacts", &json!(left), now);
    }
    // Added again, they start anew: my note, the tier and the fingerprints go on my other
    // devices too.
    let me = n.me().unwrap_or_default().to_string();
    let p = json!({ "type": contact_meta::TYPE, "peer": peer, "remark": null, "tier": null,
        "scanned_fpr": [], "take_mode": null });
    let _ = contact_meta::take(n.db(), &p, now, false);
    let _ = n.queue(&me, p, "none", vec![], None, now);
    queue_op(
        n.db(),
        json!({ "op": how, "account": peer, "rotate": true }),
        now,
    );
    bump(peer);
    yes()
}

async fn report<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    a: &Value,
    now: i64,
) -> Value {
    let reason = a["reason"].as_str().unwrap_or("other");
    if ![
        "harassment",
        "scam",
        "impersonation",
        "inappropriate",
        "other",
    ]
    .contains(&reason)
    {
        return no("bad_request");
    }
    let mut b = json!({ "target_account": peer, "reason": reason, "context": { "thread": peer } });
    if let Some(w) = a["words"].as_str().filter(|w| !w.trim().is_empty()) {
        b["note"] = json!(w.chars().take(500).collect::<String>());
    }
    if a["recent"] == true {
        let n = node.lock().await;
        let rows = n.db().page(peer, None, None, 60);
        let recent: Vec<Value> = rows
            .iter()
            .rev()
            .filter(|m| m.dir == "in" && line_kind(m) == "text")
            .take(REPORT_RECENT)
            .map(|m| {
                json!({
                    "msg_id": m.msg_id,
                    "text": m.plain.as_ref().and_then(|p| p["text"].as_str()).unwrap_or(""),
                    "sent_at": m.sent_at.clone().unwrap_or_default(),
                })
            })
            .collect();
        b["attach_messages"] = json!(recent);
    }
    if let Some(id) = s(a, "msg_id") {
        b["context"]["msg_id"] = json!(id);
    }
    let r = api.call("POST", "/v1/reports", Some(b)).await;
    let out = match r {
        Ok(r) if r.status < 300 => yes(),
        Ok(_) => no("failed"),
        Err(_) => no("offline"),
    };
    if out["ok"] == true && a["block"] == true {
        return drop_person(node, peer, "block", now).await;
    }
    out
}

async fn accept_key<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, peer: &str, now: i64) -> Value {
    let mut n = node.lock().await;
    if n.accept_new_key(peer, now).await.is_err() {
        return no("offline");
    }
    // Known now to be theirs, as if read off their screen; "Just do the work" back to "Clone receptionist".
    let mut p = json!({ "type": contact_meta::TYPE, "peer": peer });
    if let Some(pin) = n.pin_of(peer)
        && let Some(k) = pocketpane_crypto::people::unb64(&pin.account_sign_pub)
    {
        p["scanned_fpr"] = json!([pocketpane_crypto::people::account_fpr(&k)]);
    }
    let tier = n
        .db()
        .self_meta(&format!("{}|{peer}", contact_meta::TYPE))
        .and_then(|m| s(&m, "tier"));
    if tier.as_deref() == Some("receive_work") {
        p["tier"] = json!("receive");
    }
    tell_meta(&mut n, p, now)
}

async fn file<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    a: &Value,
    now: i64,
) -> Value {
    let msg = s(a, "msg_id").unwrap_or_default();
    let i = a["n"].as_u64().unwrap_or(0) as usize;
    let r = {
        let n = node.lock().await;
        let me = n.me().unwrap_or_default().to_string();
        let m = n
            .db()
            .message(peer, &msg)
            .or_else(|| n.db().message(&me, &msg))
            .filter(|m| m.peer == peer);
        match m
            .and_then(|m| m.plain)
            .and_then(|p| p["files"].get(i).cloned())
        {
            Some(f) => f,
            None => return no("gone"),
        }
    };
    if let Some(l) = r["local_path"].as_str() {
        return json!({ "ok": true, "path": l });
    }
    {
        let n = node.lock().await;
        match files::kept(n.db(), &r) {
            Ok(Some(p)) => return json!({ "ok": true, "path": p }),
            Ok(None) => {}
            Err(e) => return no(e.code()),
        }
    }
    // Fetched without holding the node.
    let got = files::download(api, &r).await;
    let n = node.lock().await;
    match got.and_then(|b| files::keep_got(n.db(), peer, &msg, i, &r, &b, now)) {
        Ok(p) => {
            bump(peer);
            json!({ "ok": true, "path": p })
        }
        Err(e) => {
            if e == files::Fail::Expired {
                files::mark_expired(n.db(), peer, &msg, &r, now);
                bump(peer);
            }
            no(e.code())
        }
    }
}

/// A screenshot a delivery carries, fetched (or the copy kept here): theirs to me (their last
/// `ask.deliver`), or mine that waits for my "Deliver" (what this computer keeps of the matter).
async fn ask_picture<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    a: &Value,
    now: i64,
) -> Value {
    let (ask_id, item) = (
        s(a, "ask_id").unwrap_or_default(),
        s(a, "item_id").unwrap_or_default(),
    );
    let i = a["n"].as_u64().unwrap_or(0) as usize;
    let key = format!("ask|{ask_id}|{item}");
    let r = {
        let n = node.lock().await;
        let Some(row) = crate::ask::get(n.db(), &ask_id).filter(|r| r.peer == peer) else {
            return no("gone");
        };
        let delivered = crate::ask::events_of(n.db(), peer, &ask_id)
            .into_iter()
            .rev()
            .find(|e| e.body["type"] == "ask.deliver")
            .map(|e| e.body);
        let mine = crate::ask_take::Take::of(n.db(), &row).delivery;
        let from = if row.role == "taker" {
            mine.or(delivered)
        } else {
            delivered
        };
        let Some(r) = from.and_then(|d| {
            d["items"]
                .as_array()
                .and_then(|v| v.iter().find(|x| x["item_id"] == json!(item)).cloned())
                .and_then(|x| x["evidence"].get(i).cloned())
        }) else {
            return no("gone");
        };
        match files::kept(n.db(), &r) {
            Ok(Some(p)) => return json!({ "ok": true, "path": p }),
            Ok(None) => {}
            Err(e) => return no(e.code()),
        }
        r
    };
    let got = files::download(api, &r).await;
    let n = node.lock().await;
    match got.and_then(|b| files::keep_got(n.db(), peer, &key, i, &r, &b, now)) {
        Ok(p) => json!({ "ok": true, "path": p }),
        Err(e) => no(e.code()),
    }
}

/// The files picked for a new matter, each put at the service and kept here: their references. `Err`:
/// the answer for the Mac (`error`, and `name` of the file it is about); nothing is started then.
async fn ask_upload<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    a: &Value,
    paths: &Value,
    now: i64,
) -> Result<Vec<Value>, Value> {
    let paths = str_list(Some(paths.clone()));
    let bad = |e: &str, p: &std::path::Path| {
        let mut v = no(e);
        v["name"] = json!(files::name_of(p));
        v
    };
    if paths.len() > files::ASK_MAX {
        return Err(no("too_many"));
    }
    // All looked at before the first goes.
    let mut picked = vec![];
    for p in &paths {
        let p = std::path::Path::new(p);
        if !files::ask_takes(&files::name_of(p)) {
            return Err(bad("bad_type", p));
        }
        match std::fs::metadata(p) {
            Ok(m) if m.len() > files::ASK_ONE_MAX => return Err(bad("too_big", p)),
            Ok(m) if m.len() == 0 => return Err(bad("empty", p)),
            _ => {}
        }
        match files::pick(p) {
            Ok(x) => picked.push(x),
            Err(e) => return Err(bad(e.code(), p)),
        }
    }
    let key = format!("draft|{}", a["draft_id"].as_str().unwrap_or(""));
    let mut refs = vec![];
    for (i, x) in picked.iter().enumerate() {
        let mut r = files::upload(api, x)
            .await
            .map_err(|e| bad(e.code(), std::path::Path::new(&x.name)))?;
        // No small copies: nine of them would not fit in one message.
        if let Some(m) = r.as_object_mut() {
            m.remove("thumb_jpeg_b64");
        }
        files::keep_sent(node.lock().await.db(), peer, &key, i, x, &r, now);
        refs.push(r);
    }
    Ok(refs)
}

/// A picture or file a matter (or a draft of mine) carries, fetched or the copy kept here: its path.
async fn ask_file<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    a: &Value,
    now: i64,
) -> Value {
    let i = a["n"].as_u64().unwrap_or(0) as usize;
    let (ask_id, draft_id) = (
        s(a, "ask_id").unwrap_or_default(),
        s(a, "draft_id").unwrap_or_default(),
    );
    let (key, r) = {
        let n = node.lock().await;
        let (key, l) = if ask_id.is_empty() {
            let d = crate::ask_send::draft(n.db(), &draft_id).filter(|d| d.to == peer);
            let l = d.and_then(|d| d.brief.get("attachments").cloned());
            (format!("draft|{draft_id}"), l)
        } else {
            let row = crate::ask::get(n.db(), &ask_id).filter(|r| r.peer == peer);
            let l = row.and_then(|r| r.folded.fields.get("attachments").cloned());
            (format!("ask|{ask_id}"), l)
        };
        let Some(r) = l.and_then(|l| l.get(i).cloned()) else {
            return no("gone");
        };
        match files::kept(n.db(), &r) {
            Ok(Some(p)) => return json!({ "ok": true, "path": p }),
            Ok(None) => {}
            Err(e) => return no(e.code()),
        }
        (key, r)
    };
    let got = files::download(api, &r).await;
    let n = node.lock().await;
    match got.and_then(|b| files::keep_got(n.db(), peer, &key, i, &r, &b, now)) {
        Ok(p) => json!({ "ok": true, "path": p }),
        Err(e) => no(e.code()),
    }
}

/// Like an email, by the phone's rule (`isEmail`): one @, something on both sides, a dot after it
/// and at least two letters after the last dot; no spaces; at most 254.
fn plausible_email(e: &str) -> bool {
    let Some((a, d)) = e.split_once('@') else {
        return false;
    };
    let Some((host, tld)) = d.rsplit_once('.') else {
        return false;
    };
    e.len() <= 254
        && !a.is_empty()
        && !host.is_empty()
        && tld.chars().count() >= 2
        && !d.contains('@')
        && !e.contains(char::is_whitespace)
}

// ---------------------------------------------------------------- what waits for the server

fn queue_op(db: &PeopleDb, mut op: Value, now: i64) {
    let mut ops = db
        .kv(OPS)
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    op["at"] = json!(now);
    op["next"] = json!(now);
    op["tries"] = json!(0);
    ops.push(op);
    let _ = db.set_kv(OPS, &json!(ops));
    stir();
}

/// The queued server steps that are due, in order; one that cannot go yet keeps the ones after it
/// for the same person waiting.
async fn send_ops<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, now: i64) {
    // Taken out whole; what is queued while these go is put after what is left of them.
    let ops = {
        let n = node.lock().await;
        if n.status() != Status::Ready {
            return;
        }
        let ops = n
            .db()
            .kv(OPS)
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if ops.iter().all(|o| o["next"].as_i64().unwrap_or(0) > now) {
            return;
        }
        let _ = n.db().set_kv(OPS, &json!([]));
        ops
    };
    let mut left = vec![];
    let mut moved = false;
    for mut op in ops {
        if op["next"].as_i64().unwrap_or(0) > now {
            left.push(op);
            continue;
        }
        match send_op(node, api, &op, now).await {
            Done::Yes => moved = true,
            Done::Never(why) => {
                eprintln!("people: {} not done: {why}", op["op"]);
                moved = true;
                if why == "own_daily_limit" {
                    let n = node.lock().await;
                    let _ = n.db().set_kv("desk.too_many", &json!(now));
                }
            }
            Done::Later => {
                let tries = op["tries"].as_i64().unwrap_or(0) + 1;
                op["tries"] = json!(tries);
                op["next"] = json!(now + (OPS_AGAIN_MS << tries.min(7)).min(3_600_000));
                left.push(op);
            }
        }
    }
    let n = node.lock().await;
    let came = n
        .db()
        .kv(OPS)
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    left.extend(came);
    let _ = n.db().set_kv(OPS, &json!(left));
    drop(n);
    if moved {
        contacts::again();
        stir();
    }
}

enum Done {
    Yes,
    Never(String),
    Later,
}

async fn send_op<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    op: &Value,
    now: i64,
) -> Done {
    let acc = op["account"].as_str().unwrap_or("");
    let (method, path, body) = match op["op"].as_str().unwrap_or("") {
        "remove" => ("DELETE", format!("/v1/contacts/{acc}"), None),
        "block" => (
            "POST",
            "/v1/blocks".to_string(),
            Some(json!({ "account_id": acc })),
        ),
        "unblock" => ("DELETE", format!("/v1/blocks/{acc}"), None),
        "accept" => (
            "POST",
            format!(
                "/v1/contacts/requests/{}/accept",
                op["id"].as_str().unwrap_or("")
            ),
            Some(json!({})),
        ),
        "decline" => (
            "POST",
            format!(
                "/v1/contacts/requests/{}/decline",
                op["id"].as_str().unwrap_or("")
            ),
            Some(json!({})),
        ),
        "add" => {
            let mut b = json!({ "by": "email", "email": op["email"] });
            let card = my_card(node, api).await;
            if let Some(c) = card {
                b["card_name"] = c["name"].clone();
                if let Some(f) = c["face"].as_str() {
                    b["card_avatar_b64"] = json!(f);
                }
            }
            ("POST", "/v1/contacts/requests".to_string(), Some(b))
        }
        other => return Done::Never(format!("unknown step {other}")),
    };
    let mut r = match api.call(method, &path, body.clone()).await {
        Ok(r) => r,
        Err(_) => {
            contacts::note_answer(None);
            return Done::Later;
        }
    };
    // The server would not take my little picture on the card (not a JPEG it knows, too big):
    // the request goes without it rather than not at all.
    if let Some(mut b) = body.filter(|b| r.status == 400 && b.get("card_avatar_b64").is_some()) {
        if let Some(o) = b.as_object_mut() {
            o.remove("card_avatar_b64");
        }
        match api.call(method, &path, Some(b)).await {
            Ok(x) => r = x,
            Err(_) => {
                contacts::note_answer(None);
                return Done::Later;
            }
        }
    }
    contacts::note_answer(Some(r.status));
    match r.status {
        200..=299 => {}
        // Already so (removed before, the request gone): done too.
        404 | 409 if op["op"] != "add" => {}
        428 => return Done::Later,
        429 => {
            let code = r.body["error"]["code"].as_str().unwrap_or("rate_limited");
            return if code == "own_daily_limit" {
                Done::Never(code.into())
            } else {
                Done::Later
            };
        }
        s if s >= 500 => return Done::Later,
        s => return Done::Never(format!("answered {s}")),
    }
    if op["rotate"] == true {
        rotate(node, api, acc, now).await;
    }
    if op["op"] == "accept" {
        contacts::again();
    }
    Done::Yes
}

/// A new profile key after someone was removed or blocked (the server knows they are gone first:
/// they could not fetch it anyway). Not done now: tried at the next removal.
async fn rotate<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    gone: &str,
    now: i64,
) {
    let me = node.lock().await.me().unwrap_or_default().to_string();
    let r = api
        .call("GET", &format!("/v1/profile/sealed/{me}"), None)
        .await;
    let mut n = node.lock().await;
    let mine = match r {
        Ok(r) if r.status == 404 => None,
        Ok(r) if r.status == 200 => {
            let Some((_, key)) = n.own_profile_key() else {
                return;
            };
            let (Some(v), Some(ct)) = (r.body["version"].as_i64(), r.body["ciphertext"].as_str())
            else {
                return;
            };
            match pocketpane_crypto::people::open_profile(&key, &me, v, ct) {
                Some(p) => Some((v, p)),
                None => return,
            }
        }
        _ => return,
    };
    let others: Vec<String> = n
        .db()
        .list("contacts")
        .and_then(|(v, _)| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|c| s(c, "account_id"))
        .filter(|c| c != gone)
        .collect();
    if let Err(e) = n.rotate_profile_key(mine, &others, now).await {
        eprintln!("people: the profile key not changed this time: {e}");
    }
}

/// My name and a small picture for a request (only its receiver sees them; the phone's
/// `requestCard`): the picture at most 8 KB, made smaller here.
async fn my_card<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C) -> Option<Value> {
    let p = crate::clone::read_own_profile(node, api).await.ok()??;
    let name = p["name"].as_str()?.to_string();
    let face = p["avatar_jpeg_b64"].as_str().and_then(|b| {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD.decode(b).ok()?;
        if bytes.len() <= files::THUMB_MAX {
            return Some(b.to_string());
        }
        let tmp = std::env::temp_dir().join(format!("cs-card-{}.jpg", std::process::id()));
        std::fs::write(&tmp, &bytes).ok()?;
        let t = files::thumb(&tmp);
        let _ = std::fs::remove_file(&tmp);
        t
    });
    Some(json!({ "name": name, "face": face }))
}

/// Everything of contacts goes from this computer (signed out, the last phone removed): files,
/// pictures, what is shown.
pub fn clear(db: &PeopleDb) {
    if db.all_files().is_empty() && contacts::dir().is_none_or(|d| !d.join("faces").exists()) {
        return;
    }
    db.with_conn(|c| {
        let _ = c.execute("UPDATE people_files SET path = NULL", []);
    });
    files::drop_all(db);
    contacts::drop_all();
    *VIEW.lock().unwrap_or_else(|e| e.into_inner()) = None;
    VIEWED.fetch_add(1, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(dir: &str, by: Option<&str>, plain: Value, status: &str) -> Message {
        Message {
            from_account: "x".into(),
            msg_id: "m1".into(),
            peer: "p".into(),
            dir: dir.into(),
            kind: "chat".into(),
            r#type: Some("chat.say".into()),
            from_device: None,
            server_ms: Some(1000),
            sent_at: None,
            ask_id: None,
            by: by.map(String::from),
            status: status.into(),
            plain: Some(plain),
            seq: Some(1),
            got_ms: 1000,
        }
    }

    #[test]
    fn a_line_says_who_and_what() {
        let m = said("in", Some("clone"), json!({ "text": "hello" }), "ok");
        assert_eq!(who(&m), "their_clone");
        assert_eq!(line_kind(&m), "text");
        let m = said(
            "out",
            Some("human"),
            json!({ "files": [{ "mime": "image/png", "name": "a.png" }] }),
            "sending",
        );
        assert_eq!(who(&m), "me");
        assert_eq!(line_kind(&m), "image");
        assert_eq!(send_state(&m), Some("sending"));
        let m = said("out", None, json!({ "retracted": true }), "retracted");
        assert_eq!(line_kind(&m), "retracted");
        assert_eq!(last_line(&m)["text"], Value::Null);
    }

    #[test]
    fn a_line_never_carries_a_files_key() {
        let db = PeopleDb::memory().unwrap();
        let m = said(
            "in",
            None,
            json!({ "text": "look", "files": [{ "blob_id": "b_1", "file_key": "SECRET",
            "name": "a.pdf", "mime": "application/pdf", "size": 3 }] }),
            "ok",
        );
        let v = line(&db, &m, 1000);
        assert!(!v.to_string().contains("SECRET"));
        assert_eq!(v["files"][0]["name"], "a.pdf");
    }

    #[test]
    fn only_my_own_sentence_within_two_minutes_can_be_taken_back() {
        let db = PeopleDb::memory().unwrap();
        let m = said("out", Some("human"), json!({ "text": "a" }), "sent");
        assert_eq!(line(&db, &m, 1000 + RETRACT_MS)["can_retract"], true);
        assert_eq!(line(&db, &m, 1001 + RETRACT_MS)["can_retract"], Value::Null);
        let c = said("out", Some("clone"), json!({ "text": "a" }), "sent");
        assert_eq!(line(&db, &c, 1000)["can_retract"], Value::Null);
        let t = said("in", None, json!({ "text": "a" }), "ok");
        assert_eq!(line(&db, &t, 1000)["can_retract"], Value::Null);
    }

    #[test]
    fn my_code_link_is_the_phones() {
        assert_eq!(code_url("ABC", Some("ff"), None), "couchship://c/abc#ff");
        assert_eq!(
            code_url("abc", Some("ff"), Some("li")),
            "https://openpeas.com/u/li#c=abc&f=ff"
        );
    }

    #[test]
    fn emails_are_looked_at_before_anything_goes() {
        assert!(plausible_email("a@b.test"));
        for e in [
            "",
            "a",
            "a@b",
            "@b.test",
            "a b@c.test",
            "a@.test",
            "a@b.c",
            "a@b@c.test",
        ] {
            assert!(!plausible_email(e), "{e}");
        }
    }

    #[test]
    fn unread_counts_only_their_sentences_read_off_my_own_mailbox() {
        let db = PeopleDb::memory().unwrap();
        let mut a = said("in", None, json!({ "text": "1" }), "ok");
        db.insert_message(&a).unwrap();
        a.msg_id = "m2".into();
        a.server_ms = Some(2000);
        db.insert_message(&a).unwrap();
        // Brought over from my phone: never counted.
        a.msg_id = "m3".into();
        a.server_ms = Some(3000);
        a.seq = None;
        db.insert_message(&a).unwrap();
        // Mine: never counted.
        let mut b = said("out", None, json!({ "text": "x" }), "sent");
        b.msg_id = "m4".into();
        b.server_ms = Some(4000);
        db.insert_message(&b).unwrap();
        assert_eq!(db.unread().get("p"), Some(&2));
        assert!(db.read_upto("p", "m1", 5).unwrap());
        assert_eq!(db.unread().get("p"), Some(&1));
        // Never back.
        assert!(!db.read_upto("p", "m1", 6).unwrap());
        // Looked at elsewhere up to one not here yet: counted once it comes.
        assert!(!db.read_upto("p", "m9", 7).unwrap());
        assert_eq!(db.unread().get("p"), Some(&1));
        a.msg_id = "m9".into();
        a.server_ms = Some(2500);
        a.seq = Some(9);
        db.insert_message(&a).unwrap();
        assert!(db.settle_reads(8).unwrap());
        assert_eq!(db.unread().get("p"), None);
    }

    #[test]
    fn a_conversation_comes_a_page_at_a_time_oldest_first() {
        let db = PeopleDb::memory().unwrap();
        for i in 0..5 {
            let mut m = said("in", None, json!({ "text": i.to_string() }), "ok");
            m.msg_id = format!("m{i}");
            m.server_ms = Some(1000 + i);
            db.insert_message(&m).unwrap();
        }
        let last = db.page("p", None, None, 2);
        assert_eq!(
            last.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            ["m3", "m4"]
        );
        let before = db.page("p", Some(1003), None, 2);
        assert_eq!(
            before.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            ["m1", "m2"]
        );
        assert!(db.said_before("p", 1001));
        assert!(!db.said_before("p", 1000));
        let after = db.page("p", None, Some(1002), 10);
        assert_eq!(after.len(), 2);
        assert_eq!(db.last_lines()["p"].msg_id, "m4");
    }

    #[test]
    fn drafts_stay_here_and_an_empty_one_goes() {
        let db = PeopleDb::memory().unwrap();
        db.set_draft("p", "half written", 1).unwrap();
        assert_eq!(db.draft("p").as_deref(), Some("half written"));
        assert_eq!(db.drafted(), vec!["p".to_string()]);
        db.set_draft("p", "  ", 2).unwrap();
        assert_eq!(db.draft("p"), None);
    }
}
