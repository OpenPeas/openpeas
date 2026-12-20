//! Matters on the Mac (mac-contacts batch 3; protocol-desktop-ui Contacts `people.ask*`): what the
//! person taps on a matter themselves. Two kinds:
//!
//! - What this computer already does for my phone (`ask.run`: a draft's steps, "look in the project", "keep going",
//!   retries): the Mac sends the same request into the same runtime as a phone of mine would
//!   ([`run`]), and gets the same `ask.run.result` back.
//! - What the phone sends itself (the phone's `ask/book.ts` `step`): sending the brief, accepting,
//!   declining, giving up, cancelling, the four ends of a review, changing the requirements and
//!   taking a change back, answering a question, "Got it". Each is the phone's plaintext exactly
//!   ([`step`]), sent only when the matter's own fold takes it (an event it would skip is never
//!   sent, as the phone's `go`).

use super::node::{Api, Node, Phones};
use crate::ask::{self, Event};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::Mutex as StdMutex;
use tokio::sync::oneshot;

/// The id the Mac's own `ask.run` requests go under (as a phone of mine; never a real device id).
pub const DESK: &str = "desk";

static WAITING: StdMutex<Option<HashMap<String, oneshot::Sender<Value>>>> = StdMutex::new(None);

/// An `ask.run.result` for the Mac: handed to whoever waits for it. False when it is not the
/// Mac's (the caller sends it to the phone as before).
pub fn result(phone: &str, v: &Value) -> bool {
    if phone != DESK {
        return false;
    }
    let req = v["req_msg_id"].as_str().unwrap_or("");
    let tx = WAITING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .remove(req);
    if let Some(tx) = tx {
        let _ = tx.send(v.clone());
    }
    super::desk::stir();
    true
}

/// Sends an `ask.run` as a phone of mine would and waits (up to `wait`) for its result; the
/// request's id is made here.
pub async fn run(mut raw: Value, wait: std::time::Duration) -> Value {
    let id = pocketpane_crypto::people::new_id("m").unwrap_or_default();
    raw["type"] = json!("ask.run");
    let (tx, rx) = oneshot::channel();
    WAITING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .insert(id.clone(), tx);
    if !crate::ask_send::from_phone(DESK, &id, raw) {
        return json!({ "ok": false, "error": "no_people" });
    }
    match tokio::time::timeout(wait, rx).await {
        Ok(Ok(v)) => {
            let ok = v["outcome"] == "done";
            let mut out = json!({ "ok": ok, "result": v });
            if !ok {
                out["error"] = v["outcome"].clone();
            }
            out
        }
        // Still being done: what comes of it shows in the state.
        _ => json!({ "ok": true, "later": true }),
    }
}

/// Which push an event of mine asks for (the phone's `pushFor`).
pub fn push_for(t: &str, extra: &Value) -> &'static str {
    match t {
        "ask.brief" | "ask.deliver" | "ask.escalate" => {
            if t == "ask.deliver" && extra["by"] == "clone" {
                "people_event"
            } else if t == "ask.brief" && extra["auto_accepted"] == true {
                "none"
            } else {
                "people_decide"
            }
        }
        "ask.decline" | "ask.revise" | "ask.cancel" | "ask.giveup" => "people_event",
        "ask.review" => match extra["outcome"].as_str() {
            Some("needs_evidence" | "reject") => "people_decide",
            _ => "people_event",
        },
        "ask.question" if extra["to"] == "human" => "people_decide",
        _ => "none",
    }
}

/// Why a step was not sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum No {
    /// No such matter here.
    Gone,
    /// The matter's fold would not take it now (done elsewhere, over, not this side's).
    NotNow,
    /// Not kept or not queued.
    Store(String),
}

impl No {
    /// The word the Mac shows it by (`gone` takes the card away at once).
    pub fn code(&self) -> &'static str {
        match self {
            No::Gone | No::NotNow => "gone",
            No::Store(_) => "store",
        }
    }
}

/// One step of mine on a matter: `{type, ask_id, by: human, role, seen_event_id, …extra}`, sent
/// only when the fold with it added does not skip it. Returns the message's id.
pub fn step<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    ask_id: &str,
    t: &str,
    extra: Map<String, Value>,
    now: i64,
) -> Result<String, No> {
    let me = n.me().ok_or(No::Gone)?.to_string();
    let row = ask::get(n.db(), ask_id).ok_or(No::Gone)?;
    let seen = row.folded.steps.last().map(|s| s.event_id.clone());
    let mut plain = json!({
        "type": t, "ask_id": ask_id, "by": "human", "role": row.role, "seen_event_id": seen,
    });
    for (k, v) in extra {
        plain[k] = v;
    }
    if !takes(n, &row, &me, &plain) {
        return Err(No::NotNow);
    }
    send(n, &row.peer, plain, now)
}

/// Whether the matter's fold takes this event of mine now.
fn takes<A: Api, P: Phones>(n: &Node<A, P>, row: &ask::AskRow, me: &str, plain: &Value) -> bool {
    let mut ev = ask::events_of(n.db(), &row.peer, &row.ask_id);
    // Mine not taken by the server yet count too (the phone's `write` keeps them at once): a tap
    // twice before the first went is not sent twice.
    for m in n.db().about(&row.peer, &row.ask_id) {
        if m.kind == "ask"
            && m.server_ms.is_none()
            && m.status == "sending"
            && m.from_account == me
            && let Some(body) = m.plain
        {
            ev.push(Event {
                msg_id: m.msg_id,
                server_ms: i64::MAX - 1,
                from_account: me.into(),
                body,
            });
        }
    }
    ev.push(Event {
        msg_id: "~".into(),
        server_ms: i64::MAX,
        from_account: me.into(),
        body: plain.clone(),
    });
    let parent = row
        .parent_ask_id
        .as_deref()
        .and_then(|p| ask::get(n.db(), p).map(|r| ask::events_of(n.db(), &r.peer, p)));
    let f = ask::fold(&ev, &row.sender, &row.taker, parent.as_deref());
    !f.skipped.iter().any(|s| s == "~")
}

/// Sends an event of mine to the other side: a web visitor's matter only to my own devices, wrapped
/// (protocol 9: the web is told by the computer).
fn send<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    plain: Value,
    now: i64,
) -> Result<String, No> {
    let t = plain["type"].as_str().unwrap_or("").to_string();
    let push = push_for(&t, &plain);
    let r = match peer.strip_prefix("web:") {
        Some(thread) => {
            let me = n.me().unwrap_or_default().to_string();
            let p =
                json!({ "type": "self.ask.event", "web": { "thread_id": thread }, "event": plain });
            n.queue(&me, p, "none", vec![], None, now)
        }
        None => n.queue(peer, plain, push, vec![], None, now),
    };
    r.map_err(No::Store)
}

/// The first version of a matter: a draft written by my clone and nodded to (`ask.brief`,
/// `by: clone`, as the phone's `sendBrief`), or a card their clone made and I hand over as it is
/// (`by: human`, `handCard`). Returns the matter's id.
pub fn brief<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    brief: &Map<String, Value>,
    by: &str,
    project: Option<&str>,
    parent: Option<&str>,
    now: i64,
) -> Result<String, No> {
    let ask_id = pocketpane_crypto::people::new_id("ask").map_err(|e| No::Store(e.to_string()))?;
    let mut p = json!({
        "type": "ask.brief", "ask_id": ask_id, "by": by, "role": "sender", "seen_event_id": null,
        "decider": "sender",
    });
    for (k, v) in brief {
        p[k.as_str()] = v.clone();
    }
    if let Some(pr) = project
        && p.get("project_hint").is_none()
    {
        p["project_hint"] = json!(pr);
    }
    if let Some(x) = parent {
        p["parent_ask_id"] = json!(x);
    }
    send(n, peer, p, now)?;
    // This computer wrote it: it does the matter's background work (architecture 4.6).
    let _ = ask::set_local(n.db(), &ask_id, "pc", json!(n.device_id()), now);
    if let Some(pr) = project {
        let _ = ask::set_local(n.db(), &ask_id, "project", json!(pr), now);
    }
    Ok(ask_id)
}

/// The "how to allow" an accept carries (`take_mode`): kept for the person who
/// entrusted it and told my other devices (`self.contact.meta`), before the task opens. None: as
/// kept. `Err`: the answer for one this version does not know.
pub(crate) fn keep_take_mode<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    a: &Value,
    now: i64,
) -> Result<(), Value> {
    let Some(m) = a.get("take_mode").filter(|m| !m.is_null()) else {
        return Ok(());
    };
    let Some(m) = m
        .as_str()
        .filter(|m| super::contact_meta::TAKE_MODES.contains(m))
    else {
        return Err(no("bad_request"));
    };
    let ask_id = a["ask_id"].as_str().unwrap_or("");
    let Some(peer) = ask::get(n.db(), ask_id).map(|r| r.peer) else {
        return Ok(());
    };
    if super::contact_meta::take_mode(n.db(), &peer).as_deref() == Some(m) {
        return Ok(());
    }
    let p = json!({ "type": super::contact_meta::TYPE, "peer": peer, "take_mode": m });
    let r = super::desk::tell_meta(n, p, now);
    if r["ok"] == true { Ok(()) } else { Err(r) }
}

/// One `people.ask.act`: the phone's own taps, by name (protocol-people 4; the names as the
/// phone's `book.ts`).
pub fn act<A: Api, P: Phones>(n: &mut Node<A, P>, a: &Value, now: i64) -> Value {
    let ask_id = a["ask_id"].as_str().unwrap_or("");
    let text = |k: &str| {
        a[k].as_str()
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(|x| json!(x))
    };
    let mut x = Map::new();
    let t = match a["what"].as_str().unwrap_or("") {
        "accept" => {
            if let Some(p) = text("project") {
                x.insert("project".into(), p);
            }
            // How to allow, picked with this accept: kept for the person before the task opens.
            if let Err(e) = keep_take_mode(n, a, now) {
                return e;
            }
            "ask.accept"
        }
        "decline" => {
            if let Some(r) = text("reason") {
                x.insert("reason".into(), r);
            }
            "ask.decline"
        }
        "giveup" | "stop" => {
            if let Some(r) = text("note") {
                x.insert("note".into(), r);
            }
            "ask.giveup"
        }
        "cancel" => {
            if let Some(r) = text("note") {
                x.insert("note".into(), r);
            }
            "ask.cancel"
        }
        "seen_ok" => "ask.seen_ok",
        "answer" => {
            x.insert("question_id".into(), a["question_id"].clone());
            match text("text") {
                Some(t) => x.insert("text".into(), t),
                None => return no("empty"),
            };
            "ask.answer"
        }
        "review" => {
            let o = a["outcome"].as_str().unwrap_or("");
            if !["accept", "accept_partial", "needs_evidence", "reject"].contains(&o) {
                return no("bad_request");
            }
            x.insert("outcome".into(), json!(o));
            if let Some(r) = text("note") {
                x.insert("note".into(), r);
            }
            if let Some(items) = a.get("items").filter(|v| v.is_array()) {
                x.insert("items".into(), items.clone());
            }
            // What was left for me to decide, decided (`[{decision_id, chose}]`, the phone's).
            if let Some(d) = a.get("decisions").filter(|v| v.is_array()) {
                x.insert("decisions".into(), d.clone());
            }
            if o == "accept_partial" {
                match spinoff(n, ask_id, now) {
                    Ok(id) => {
                        x.insert("spinoff_ask_id".into(), json!(id));
                    }
                    Err(e) => return no(e.code()),
                }
            }
            "ask.review"
        }
        "ignore" | "unignore" => {
            return match n.ignore_ask(ask_id, a["what"] == "ignore", now) {
                Ok(()) => json!({ "ok": true }),
                Err(_) => no("store"),
            };
        }
        // "Got it" on a matter that ended or was not accepted: only mine, the card goes.
        "known" => {
            return match ask::set_local(n.db(), ask_id, "known", json!(now), now) {
                Ok(()) => {
                    n.touched(super::node::Change::Ask(ask_id.into()));
                    json!({ "ok": true })
                }
                Err(_) => no("store"),
            };
        }
        "undo" => {
            let Some(row) = ask::get(n.db(), ask_id) else {
                return no("gone");
            };
            let ev = a["event_id"].as_str().unwrap_or("");
            return match ask::undo_plain(&row.folded, &row.role, ev) {
                Ok(p) => match takes_and_send(n, &row, p, now) {
                    Ok(id) => json!({ "ok": true, "msg_id": id }),
                    Err(e) => no(e.code()),
                },
                Err(_) => no("gone"),
            };
        }
        _ => return no("unknown"),
    };
    match step(n, ask_id, t, x, now) {
        Ok(id) => json!({ "ok": true, "msg_id": id }),
        Err(e) => no(e.code()),
    }
}

fn takes_and_send<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    row: &ask::AskRow,
    plain: Value,
    now: i64,
) -> Result<String, No> {
    let me = n.me().ok_or(No::Gone)?.to_string();
    if !takes(n, row, &me, &plain) {
        return Err(No::NotNow);
    }
    send(n, &row.peer, plain, now)
}

/// "Keep what was done": what was not done goes on as a matter of its own (spin-off, protocol 4.4), to
/// the same person, its items those not done, named after the first ("… (the rest)" when my clone
/// gives no name here; the phone's names it with my clone).
fn spinoff<A: Api, P: Phones>(n: &mut Node<A, P>, ask_id: &str, now: i64) -> Result<String, No> {
    let row = ask::get(n.db(), ask_id).ok_or(No::Gone)?;
    let done: std::collections::HashSet<&str> = row
        .folded
        .item_states
        .iter()
        .filter(|(_, s)| s.as_str() == "done")
        .map(|(k, _)| k.as_str())
        .collect();
    let left: Vec<Value> = row
        .folded
        .items
        .iter()
        .filter(|i| !i["item_id"].as_str().is_some_and(|id| done.contains(id)))
        .cloned()
        .collect();
    if left.is_empty() {
        return Err(No::NotNow);
    }
    let mut b = row.folded.fields.clone();
    let title = b
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    b.insert(
        "title".into(),
        json!(crate::clone::words::t(
            crate::clone::words::mine(n.db()),
            "{title} (the rest)",
            &[("title", &title)]
        )),
    );
    b.insert("items".into(), json!(left));
    b.remove("parent_ask_id");
    brief(n, &row.peer, &b, "clone", None, Some(ask_id), now)
}

/// "Send to {name}" on a draft my clone wrote: the brief sent as it is now (a new matter), or for "Change requirements"
/// the revise of the matter. My devices are told it went (`self.ask.draft` `stage: sent`, as the
/// phone tells them), and this computer's sender side takes it from there (claims it, follows it).
pub fn send_draft<A: Api, P: Phones>(n: &mut Node<A, P>, draft_id: &str, now: i64) -> Value {
    let Some(d) = crate::ask_send::draft(n.db(), draft_id) else {
        return no("gone");
    };
    if !matches!(d.phase, crate::ask_send::Phase::Ready) {
        return no("not_ready");
    }
    let mut b = d.brief.clone();
    for k in ["type", "ask_id", "by", "role", "seen_event_id"] {
        b.remove(k);
    }
    let sent = match &d.revise_of {
        None => brief(n, &d.to, &b, "clone", d.project.as_deref(), None, now),
        Some(a) => {
            let Some(row) = ask::get(n.db(), a) else {
                return no("gone");
            };
            let items: Vec<Value> = b
                .remove("items")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            b.remove("title");
            let fields: Map<String, Value> = b
                .into_iter()
                .filter(|(k, _)| ask::REVISABLE.contains(&k.as_str()))
                .collect();
            let seen = row.folded.steps.last().map(|s| s.event_id.clone());
            let r = ask::Revise {
                items,
                fields,
                by: "human",
                source_msg_id: None,
                source_account: None,
                undo_of: None,
                seen_event_id: seen.as_deref(),
            };
            match ask::revise_plain(&row.folded, &row.role, &r) {
                Ok(p) => takes_and_send(n, &row, p, now).map(|_| a.clone()),
                Err(_) => Err(No::NotNow),
            }
        }
    };
    let ask_id = match sent {
        Ok(id) => id,
        Err(e) => return no(e.code()),
    };
    let mut told = crate::ask_send::draft_plain(&d);
    told["stage"] = json!("sent");
    told["ask_id"] = json!(ask_id);
    let me = n.me().unwrap_or_default().to_string();
    let _ = n
        .db()
        .put_self_meta(&format!("self.ask.draft|{draft_id}"), &told, now);
    let _ = n.queue(&me, told, "none", vec![], None, now);
    crate::ask_send::wake();
    json!({ "ok": true, "ask_id": ask_id })
}

/// "Hand to someone else" → "Send to {new person}" (the phone's `swap` + `sendDraft`): the matter as
/// it is now goes to someone else as a new one, the old one's names in it changed to the new one's;
/// the old one is put away for me ("Got it" and to whom it went), the new one says where it came from.
/// The one who did not take it is not told, the new one does not see it was asked before.
pub fn swap<A: Api, P: Phones>(n: &mut Node<A, P>, a: &Value, now: i64) -> Value {
    let ask_id = a["ask_id"].as_str().unwrap_or("");
    let to = a["to"].as_str().unwrap_or("");
    let Some(row) = ask::get(n.db(), ask_id) else {
        return no("gone");
    };
    if row.role != "sender" || to.is_empty() || to == row.peer || to.starts_with("web:") {
        return no("bad_request");
    }
    let new_name = a["new_name"].as_str().unwrap_or("").trim();
    let mut olds: Vec<String> = a["old_names"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
        .filter(|s| s.chars().count() > 1 && !new_name.is_empty())
        .collect();
    olds.sort_by_key(|s| std::cmp::Reverse(s.chars().count()));
    olds.dedup();
    let sub = |s: &str| {
        olds.iter()
            .fold(s.to_string(), |x, o| x.replace(o, new_name))
    };
    fn walk(v: &Value, sub: &dyn Fn(&str) -> String) -> Value {
        match v {
            Value::String(s) => json!(sub(s)),
            Value::Array(a) => Value::Array(a.iter().map(|x| walk(x, sub)).collect()),
            _ => v.clone(),
        }
    }
    let mut b = Map::new();
    for (k, v) in &row.folded.fields {
        if ["parent_ask_id", "decider", "auto_accepted"].contains(&k.as_str()) {
            continue;
        }
        let keep = ["title", "estimate", "due_at", "project_hint"].contains(&k.as_str());
        b.insert(k.clone(), if keep { v.clone() } else { walk(v, &sub) });
    }
    let items: Vec<Value> = row
        .folded
        .items
        .iter()
        .map(|i| {
            let mut i = i.clone();
            if let Some(t) = i["text"].as_str() {
                i["text"] = json!(sub(t));
            }
            i
        })
        .collect();
    b.insert("items".into(), json!(items));
    let project = row.local["project"].as_str().map(String::from);
    let new_id = match brief(n, to, &b, "clone", project.as_deref(), None, now) {
        Ok(id) => id,
        Err(e) => return no(e.code()),
    };
    let me = n.me().unwrap_or_default().to_string();
    let from = json!({ "ask_id": ask_id, "peer": row.peer });
    let by = json!({ "ask_id": new_id, "peer": to });
    let _ = ask::set_local(n.db(), &new_id, "swapped_from", from.clone(), now);
    let _ = ask::set_local(n.db(), ask_id, "known", json!(now), now);
    let _ = ask::set_local(n.db(), ask_id, "replaced_by", by.clone(), now);
    for (id, k, v) in [
        (&new_id, "swapped_from", from),
        (&ask_id.to_string(), "replaced_by", by),
    ] {
        let key = format!("self.ask.links|{id}");
        let mut p = n
            .db()
            .self_meta(&key)
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({ "type": "self.ask.links", "ask_id": id }));
        p[k] = v;
        let _ = n.db().put_self_meta(&key, &p, now);
        let _ = n.queue(&me, p, "none", vec![], None, now);
    }
    n.touched(super::node::Change::Ask(ask_id.into()));
    json!({ "ok": true, "ask_id": new_id })
}

/// "Discard" on a draft: thrown away here and on my devices.
pub fn drop_draft<A: Api, P: Phones>(n: &mut Node<A, P>, draft_id: &str, now: i64) -> Value {
    let Some(d) = crate::ask_send::draft(n.db(), draft_id) else {
        return no("gone");
    };
    let mut told = crate::ask_send::draft_plain(&d);
    told["stage"] = json!("dropped");
    let me = n.me().unwrap_or_default().to_string();
    let _ = n
        .db()
        .put_self_meta(&format!("self.ask.draft|{draft_id}"), &told, now);
    let _ = n.queue(&me, told, "none", vec![], None, now);
    crate::ask_send::wake();
    json!({ "ok": true })
}

/// The drafts still being written, for whom (the page over the conversation).
pub fn drafts_for<A: Api, P: Phones>(n: &Node<A, P>, peer: &str) -> Vec<Value> {
    crate::ask_send::drafts(n.db())
        .into_iter()
        .filter(|d| {
            d.to == peer
                && !matches!(
                    d.phase,
                    crate::ask_send::Phase::Sent | crate::ask_send::Phase::Discarded
                )
        })
        .map(draft_fact)
        .collect()
}

fn no(e: &str) -> Value {
    json!({ "ok": false, "error": e })
}

/// What the Mac shows of one matter: the folded row (what the phone's `ask/view.ts` reads), its
/// events in order, the task it became, and what my clone still has for me on it.
pub fn view<A: Api, P: Phones>(n: &Node<A, P>, ask_id: &str) -> Option<Value> {
    let row = ask::get(n.db(), ask_id)?;
    let events: Vec<Value> = ask::sorted(&ask::events_of(n.db(), &row.peer, ask_id))
        .into_iter()
        .map(|e| json!({ "id": e.msg_id, "at": e.server_ms, "from": e.from_account, "body": e.body }))
        .collect();
    let mut v = serde_json::to_value(&row).ok()?;
    v["shown_state"] = json!(row.shown_state());
    v["events"] = json!(events);
    if let Some(l) = ask::task_link(n.db(), ask_id) {
        v["task"] = serde_json::to_value(l).unwrap_or(Value::Null);
    }
    let drafts: Vec<Value> = crate::ask_send::drafts(n.db())
        .into_iter()
        .filter(|d| d.revise_of.as_deref() == Some(ask_id))
        .map(draft_fact)
        .collect();
    if !drafts.is_empty() {
        v["drafts"] = json!(drafts);
    }
    v["page"] = page(&row, &ask::events_of(n.db(), &row.peer, ask_id));
    if let Some(l) = n.db().self_meta(&format!("self.ask.links|{ask_id}")) {
        v["links"] = l;
    }
    if let Some(t) = take_of(&row, n.device_id()) {
        v["take"] = t;
    }
    v["told"] = told_of(n.db(), ask_id);
    ask_me_words(&mut v);
    if let Some((count, last_at)) = crate::ask_log::summary(n.db(), ask_id) {
        v["window"] = json!({ "count": count, "last_at": last_at });
    }
    Some(v)
}

/// What my computers told my devices of a matter (the phone keeps them in its `AskSelf`): my clone's
/// check of a delivery (`self.ask.check`), of their clone's restating (`self.ask.restate`), what went
/// wrong in the background (`self.ask.ai`), what it cost (`self.ask.cost`), what words in their
/// language mean in mine (`self.ask.gloss`). The newest of each, sent from here or from another
/// computer of mine.
fn told_of(db: &super::db::PeopleDb, ask_id: &str) -> Value {
    let mut out = Map::new();
    for t in TOLD {
        // Kept as it came from another computer of mine, or as this one sent it (`Node::queue`).
        if let Some(mut v) = db.self_meta(&format!("{t}|{ask_id}")) {
            if let Some(o) = v.as_object_mut() {
                o.remove("type");
                o.remove("ask_id");
            }
            out.insert(t.trim_start_matches("self.ask.").into(), v);
        }
    }
    Value::Object(out)
}

/// The `self.*` kinds of a matter the Mac reads back ([`told_of`]).
pub const TOLD: [&str; 6] = [
    "self.ask.check",
    "self.ask.restate",
    "self.ask.ai",
    "self.ask.cost",
    "self.ask.gloss",
    "self.ask.ask_me",
];

/// A question of theirs still waiting for me that my clone put to me in my words, with answers to
/// tap (`self.ask.ask_me`): the page shows those (their own words kept in `their_text`).
fn ask_me_words(v: &mut Value) {
    let mine = v["told"]["ask_me"]["questions"].clone();
    let Some(qs) = v["page"]["questions"].as_array_mut() else {
        return;
    };
    for q in qs.iter_mut().filter(|q| q["answer"].is_null()) {
        let Some(m) = q["question_id"].as_str().map(|id| &mine[id]) else {
            continue;
        };
        let (Some(text), Some(options)) = (m["text"].as_str(), m["options"].as_array()) else {
            continue;
        };
        q["their_text"] = q["text"].clone();
        q["text"] = json!(text);
        q["options"] = json!(options);
        if let Some(w) = m["why"].as_str() {
            q["why"] = json!(w);
        }
    }
}

/// Where this computer is with a matter I took, as my phone is told it (`self.ask.take`, the phone's
/// `take.ts` reads it): the Mac's pages read the same.
fn take_of(row: &ask::AskRow, device: &str) -> Option<Value> {
    let t: crate::ask_take::Take = serde_json::from_value(row.local.get("take")?.clone()).ok()?;
    let mut p = t.plain(&row.ask_id, device);
    if let Some(o) = p.as_object_mut() {
        o.remove("type");
    }
    Some(p)
}

/// A draft as the Mac reads it: the phone's `self.ask.draft`, and when it last moved and what went
/// wrong in the background.
fn draft_fact(d: crate::ask_send::Draft) -> Value {
    let mut p = crate::ask_send::draft_plain(&d);
    p["updated_ms"] = json!(d.updated_ms.max(d.created_ms));
    if let Some(t) = &d.trouble {
        p["trouble"] = t.clone();
    }
    if let Some(s) = &d.swap_from {
        p["swap"] = s.clone();
    }
    // The "write a handover" page: what I added, what I answered (the phone keeps
    // its own; the Mac reads them here).
    if !d.asides.is_empty() {
        p["asides"] = json!(d.asides);
    }
    let qa: Vec<Value> = d
        .questions
        .iter()
        .filter_map(|q| {
            let a = d.answers.iter().find(|a| a.question_id == q.question_id)?;
            Some(json!({ "text": q.text, "picks": a.chose, "own": a.text }))
        })
        .collect();
    if !qa.is_empty() {
        p["qa"] = json!(qa);
    }
    p
}

/// What the pages read of a matter besides the fold (the phone's `fold.ts` keeps these in its
/// `Folded`; the core's fold does not): the questions and their answers, the last acknowledgement,
/// acceptance, refusal, cancel, stop, progress, delivery and review, and since when it is where it
/// is. Only the events the fold took count (`steps` not skipped), in the fold's order.
pub fn page(row: &ask::AskRow, events: &[Event]) -> Value {
    let by_id: HashMap<&str, &Event> = events.iter().map(|e| (e.msg_id.as_str(), e)).collect();
    let mut questions: Vec<Value> = vec![];
    let mut out = Map::new();
    let mut state = "";
    let mut since = Value::Null;
    for st in row.folded.steps.iter().filter(|s| !s.skipped) {
        let Some(e) = by_id.get(st.event_id.as_str()) else {
            continue;
        };
        let b = &e.body;
        let at = json!(st.at_ms);
        let txt = |k: &str| {
            b[k].as_str()
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .map(|x| json!(x))
        };
        let was = state;
        match st.r#type.as_str() {
            "ask.brief" => state = "sent",
            "ask.ack" | "ask.question" | "ask.answer" | "ask.escalate" => {
                if st.r#type == "ask.question"
                    && let Some(id) = b["question_id"].as_str()
                {
                    let opts: Vec<Value> = b["options"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|o| match o {
                            Value::String(s) => Some(json!({ "label": s })),
                            Value::Object(m) if m.get("label").is_some_and(Value::is_string) => {
                                Some(o.clone())
                            }
                            _ => None,
                        })
                        .collect();
                    let mut q = json!({
                        "question_id": id, "who": st.who, "by": b["by"].as_str().unwrap_or("human"),
                        "text": b["text"].as_str().unwrap_or(""), "at_ms": at, "event_id": st.event_id,
                    });
                    if !opts.is_empty() {
                        q["options"] = json!(opts);
                    }
                    for k in ["about_item_id", "to"] {
                        if let Some(x) = b[k].as_str() {
                            q[k] = json!(x);
                        }
                    }
                    questions.push(q);
                }
                let qid = b["question_id"].as_str();
                if let Some(q) = questions
                    .iter_mut()
                    .find(|q| qid.is_some() && q["question_id"].as_str() == qid)
                {
                    if st.r#type == "ask.escalate" {
                        q["escalated"] = json!({ "at_ms": at, "who": st.who });
                    }
                    if st.r#type == "ask.answer" {
                        let mut a = json!({
                            "text": b["text"].as_str().unwrap_or(""),
                            "by": b["by"].as_str().unwrap_or("human"), "who": st.who, "at_ms": at,
                            "event_id": st.event_id,
                        });
                        if b["sources"].is_array() {
                            a["sources"] = b["sources"].clone();
                        }
                        if b["tentative"] == true {
                            a["tentative"] = json!(true);
                        }
                        q["answer"] = a;
                    }
                }
                if st.r#type == "ask.ack" {
                    let mut a = json!({ "at_ms": at, "by": b["by"].as_str().unwrap_or("clone"),
                        "event_id": st.event_id });
                    if let Some(r) = txt("restated") {
                        a["restated"] = r;
                    }
                    out.insert("ack".into(), a);
                }
                if state == "sent" {
                    state = "clarifying";
                }
                if st.r#type == "ask.ack"
                    && b["plan"]["ready"] == true
                    && matches!(state, "sent" | "clarifying")
                {
                    state = "awaiting_accept";
                }
            }
            "ask.accept" => {
                state = "working";
                let mut a = json!({ "at_ms": at });
                if let Some(p) = txt("project") {
                    a["project"] = p;
                }
                out.insert("accept".into(), a);
            }
            "ask.decline" => {
                state = "declined";
                let mut a = json!({ "at_ms": at, "event_id": st.event_id });
                if let Some(r) = txt("reason") {
                    a["reason"] = r;
                }
                out.insert("decline".into(), a);
            }
            "ask.cancel" | "ask.giveup" => {
                let (k, s) = if st.r#type == "ask.cancel" {
                    ("cancel", "cancelled")
                } else {
                    ("giveup", "given_up")
                };
                state = s;
                let mut a = json!({ "at_ms": at, "event_id": st.event_id });
                if let Some(r) = txt("note") {
                    a["note"] = r;
                }
                out.insert(k.into(), a);
            }
            "ask.progress" => {
                let mut a = json!({ "at_ms": at });
                for k in ["text", "doing"] {
                    if let Some(x) = txt(k) {
                        a[k] = x;
                    }
                }
                if b["fixed"] == true {
                    a["fixed"] = json!(true);
                }
                out.insert("progress".into(), a);
            }
            "ask.deliver" => {
                state = "delivered";
                out.insert(
                    "deliver".into(),
                    json!({ "body": b, "at_ms": at, "by": b["by"].as_str().unwrap_or("human"),
                        "event_id": st.event_id }),
                );
            }
            "ask.review" => {
                state = match b["outcome"].as_str() {
                    Some("accept") => "accepted",
                    Some("accept_partial") => "accepted_partial",
                    _ => "working",
                };
                out.insert(
                    "review".into(),
                    json!({ "body": b, "at_ms": at, "event_id": st.event_id }),
                );
            }
            _ => {}
        }
        if state != was {
            since = at;
        }
    }
    // A spin-off accepted with its parent starts working at once (the fold knows; follow it).
    if row.folded.state.map(ask::State::as_str) == Some("working") && state == "sent" {
        since = json!(row.folded.versions.first().map(|v| v.at_ms));
    }
    out.insert("questions".into(), json!(questions));
    out.insert("state_since".into(), since);
    Value::Object(out)
}

/// What the home page and the menu-bar window read (and the list over a conversation): every
/// matter of mine not over, those over that still wait for my "Got it" (not taken, stopped), and the
/// drafts my clone is still writing; facts only, the Mac words them. A taker's matter I ignored is
/// not in it (it is found again on their page).
pub fn cards<A: Api, P: Phones>(n: &Node<A, P>) -> Value {
    let mut asks = vec![];
    for r in ask::list(n.db(), None) {
        let st = r.folded.state.map(ask::State::as_str);
        let open = r.is_open();
        let links = n
            .db()
            .self_meta(&format!("self.ask.links|{}", r.ask_id))
            .unwrap_or(Value::Null);
        let waits_known = r.role == "sender"
            && matches!(st, Some("declined" | "given_up"))
            && r.local["known"].is_null()
            && r.local["replaced_by"].is_null()
            && links["replaced_by"].is_null();
        if (!open && !waits_known) || (r.role == "taker" && r.local["ignored"] == true) {
            continue;
        }
        let ev = ask::events_of(n.db(), &r.peer, &r.ask_id);
        let mut f = serde_json::to_value(&r.folded).unwrap_or(Value::Null);
        if let Some(m) = f.as_object_mut() {
            // What only the matter's own page reads.
            for k in ["versions", "steps", "said_into", "skipped", "unknown"] {
                m.remove(k);
            }
        }
        let mut v = json!({
            "ask_id": r.ask_id, "peer": r.peer, "role": r.role, "sender": r.sender,
            "taker": r.taker, "shown_state": r.shown_state(), "folded": f, "local": r.local,
            "last_event_ms": r.last_event_ms, "page": page(&r, &ev), "links": links,
        });
        // The events their side said last (an answer's words for "{name} replied").
        let last_theirs = ev
            .iter()
            .rev()
            .find(|e| e.from_account == r.peer.as_str() && e.body["by"] != "clone")
            .map(|e| json!({ "id": e.msg_id, "body": e.body }));
        if let Some(x) = last_theirs {
            v["their_last"] = x;
        }
        if let Some(l) = ask::task_link(n.db(), &r.ask_id) {
            v["task"] = serde_json::to_value(l).unwrap_or(Value::Null);
        }
        if let Some(t) = take_of(&r, n.device_id()) {
            v["take"] = t;
        }
        v["told"] = told_of(n.db(), &r.ask_id);
        ask_me_words(&mut v);
        asks.push(v);
    }
    let drafts: Vec<Value> = crate::ask_send::drafts(n.db())
        .into_iter()
        .filter(|d| {
            !matches!(
                d.phase,
                crate::ask_send::Phase::Sent | crate::ask_send::Phase::Discarded
            )
        })
        .map(draft_fact)
        .collect();
    json!({ "asks": asks, "drafts": drafts })
}

/// A person's matters, for "Finished" and "Ignored" on their page and the list over the conversation.
/// The phone's rules (screens/ask/ignoredView.ts): done is either way, over (taken, partly taken,
/// cancelled, stopped, declined by me), one of mine they did not take only once I said "Got it" (till
/// then it hangs over the conversation), and one handed to someone else instead; ignored is theirs to
/// me, ignored and not over (said about again, it comes back by itself: ask_take `Unignore`).
pub fn list<A: Api, P: Phones>(n: &Node<A, P>, peer: &str, which: &str) -> Vec<Value> {
    let mut out: Vec<(i64, Value)> = ask::list(n.db(), Some(peer))
        .into_iter()
        .filter_map(|r| {
            let links = n
                .db()
                .self_meta(&format!("self.ask.links|{}", r.ask_id))
                .unwrap_or(Value::Null);
            let swapped = if r.local["replaced_by"].is_null() {
                links["replaced_by"].clone()
            } else {
                r.local["replaced_by"].clone()
            };
            let st = r.folded.state.map(ask::State::as_str);
            let unknown_decline =
                r.role == "sender" && st == Some("declined") && r.local["known"].is_null();
            let keep = match which {
                "done" => !swapped.is_null() || (!r.is_open() && !unknown_decline),
                "ignored" => r.shown_state() == Some("ignored"),
                _ => r.is_open(),
            };
            if !keep {
                return None;
            }
            let ignored_at = r.local["ignored_at"].as_i64().or_else(|| {
                n.db()
                    .self_meta(&format!("self.ask.ignore|{}", r.ask_id))
                    .and_then(|m| {
                        m["created_at"]
                            .as_str()
                            .and_then(pocketpane_ledger::parse_iso)
                    })
                    .map(|x| x as i64)
            });
            let ev = ask::events_of(n.db(), &r.peer, &r.ask_id);
            let end = page(&r, &ev)["state_since"]
                .as_i64()
                .or(r.last_event_ms)
                .unwrap_or(0);
            let at = if which == "ignored" {
                ignored_at.unwrap_or(0)
            } else {
                end
            };
            Some((
                at,
                json!({
                    "ask_id": r.ask_id, "role": r.role, "state": r.shown_state(),
                    "title": r.folded.fields.get("title"), "at": at, "ended_at": end,
                    "due": r.folded.fields.get("due_at"), "items": r.folded.items.len(),
                    "ignored_at": ignored_at, "replaced_by": swapped,
                }),
            ))
        })
        .collect();
    // The newest on top.
    out.sort_by_key(|a| std::cmp::Reverse(a.0));
    out.into_iter().map(|(_, v)| v).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pushes_are_the_phones() {
        assert_eq!(push_for("ask.brief", &json!({})), "people_decide");
        assert_eq!(
            push_for("ask.brief", &json!({ "auto_accepted": true })),
            "none"
        );
        assert_eq!(
            push_for("ask.deliver", &json!({ "by": "clone" })),
            "people_event"
        );
        assert_eq!(
            push_for("ask.review", &json!({ "outcome": "reject" })),
            "people_decide"
        );
        assert_eq!(
            push_for("ask.review", &json!({ "outcome": "accept" })),
            "people_event"
        );
        assert_eq!(push_for("ask.cancel", &json!({})), "people_event");
        assert_eq!(
            push_for("ask.question", &json!({ "to": "human" })),
            "people_decide"
        );
        assert_eq!(push_for("ask.seen_ok", &json!({})), "none");
    }

    #[test]
    fn only_the_desks_results_are_taken() {
        assert!(!result("d_phone", &json!({ "req_msg_id": "m_1" })));
        assert!(result(DESK, &json!({ "req_msg_id": "m_nobody" })));
    }

    fn ev(id: &str, at: i64, from: &str, body: Value) -> Event {
        Event {
            msg_id: id.into(),
            server_ms: at,
            from_account: from.into(),
            body,
        }
    }

    /// The page's facts follow only the events the fold took: questions and their answers, the
    /// steps' own words, and since when the matter is where it is.
    #[test]
    fn the_page_reads_what_the_fold_took() {
        let (s, t) = ("a_s", "a_t");
        let evs = vec![
            ev(
                "e1",
                10,
                s,
                json!({ "type": "ask.brief", "ask_id": "ask_1", "role": "sender",
                "by": "clone", "title": "x", "items": [{ "item_id": "i1", "text": "a" }] }),
            ),
            ev(
                "e2",
                20,
                t,
                json!({ "type": "ask.question", "ask_id": "ask_1", "role": "taker",
                "by": "clone", "question_id": "q1", "text": "Which page?", "options": ["Home", { "label": "Settings" }] }),
            ),
            ev(
                "e3",
                25,
                s,
                json!({ "type": "ask.escalate", "ask_id": "ask_1", "role": "sender",
                "by": "clone", "question_id": "q1" }),
            ),
            ev(
                "e4",
                30,
                s,
                json!({ "type": "ask.answer", "ask_id": "ask_1", "role": "sender",
                "by": "human", "question_id": "q1", "text": "Home" }),
            ),
            // Not the taker's to send: skipped, not read.
            ev(
                "e5",
                35,
                s,
                json!({ "type": "ask.accept", "ask_id": "ask_1", "role": "sender" }),
            ),
            ev(
                "e6",
                40,
                t,
                json!({ "type": "ask.accept", "ask_id": "ask_1", "role": "taker",
                "project": "CouchShip" }),
            ),
            ev(
                "e7",
                50,
                t,
                json!({ "type": "ask.progress", "ask_id": "ask_1", "role": "taker",
                "doing": "stuck", "text": crate::clone::words::k("Stuck") }),
            ),
            ev(
                "e8",
                60,
                t,
                json!({ "type": "ask.deliver", "ask_id": "ask_1", "role": "taker",
                "by": "human", "items": [{ "item_id": "i1", "result": "done" }] }),
            ),
            ev(
                "e9",
                70,
                s,
                json!({ "type": "ask.review", "ask_id": "ask_1", "role": "sender",
                "outcome": "reject", "note": "Still the old one", "items": [{ "item_id": "i1", "verdict": "not_done" }] }),
            ),
        ];
        let folded = ask::fold(&evs, s, t, None);
        let row = ask::AskRow {
            ask_id: "ask_1".into(),
            peer: t.into(),
            role: "sender".into(),
            sender: s.into(),
            taker: t.into(),
            parent_ask_id: None,
            folded,
            local: json!({}),
            last_event_ms: Some(70),
            brief_device: None,
        };
        let p = page(&row, &evs);
        let q = &p["questions"][0];
        assert_eq!(q["who"], "taker");
        assert_eq!(
            q["options"],
            json!([{ "label": "Home" }, { "label": "Settings" }])
        );
        assert_eq!(q["escalated"]["who"], "sender");
        assert_eq!(q["answer"]["text"], "Home");
        assert_eq!(q["answer"]["by"], "human");
        assert_eq!(p["accept"]["project"], "CouchShip");
        assert_eq!(p["accept"]["at_ms"], 40, "the sender's accept was skipped");
        assert_eq!(p["progress"]["doing"], "stuck");
        assert_eq!(p["deliver"]["event_id"], "e8");
        assert_eq!(p["review"]["body"]["note"], "Still the old one");
        // Sent back to work at 70.
        assert_eq!(p["state_since"], 70);
    }

    #[test]
    fn the_desk_is_never_a_device() {
        assert!(!DESK.starts_with("d_"));
    }
}
