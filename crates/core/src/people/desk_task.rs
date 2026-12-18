//! A task's "People" on the Mac:
//! adding and taking out (`people.task`), "@name ..." from the task's own conversation page
//! (`people.task.say`), and what of the people a task's page shows (`people.task.view`).
//!
//! The same functions the phone's `self.task.people` and the plugin's 「@」 go through
//! ([`crate::task_people`]): who is in a window is one rule, wherever it was tapped. The real
//! terminal on the right gets nothing new from here.

use super::desk::{line, s};
use super::node::{Api, Change, Node, Phones};
use crate::ask;
use crate::task_people::{self, Scope, State};
use serde_json::{Value, json};

fn no(e: &str) -> Value {
    json!({ "ok": false, "error": e })
}

/// How many of each person's latest sentences are looked through for the ones said in a task.
const TALK_LOOK: usize = 300;

fn project_of(a: &Value) -> Option<String> {
    s(a, "project").filter(|p| !p.is_empty())
}

/// `people.task { task_id, project?, project_id?, peer, on, scope? }`: someone added to one window
/// or its whole project, or taken out of it. Only on my side: told to my own devices, never to them.
/// What is so already (tapped twice, another device of mine did it) sends nothing: `same`.
pub fn set<A: Api, P: Phones>(n: &mut Node<A, P>, a: &Value, now: i64) -> Value {
    let Some(me) = n.me().map(String::from) else {
        return no("no_people");
    };
    let task = s(a, "task_id").unwrap_or_default();
    let peer = s(a, "peer").unwrap_or_default();
    if task.is_empty() || peer.is_empty() {
        return no("missing");
    }
    let project = project_of(a);
    let scope = match a["scope"].as_str() {
        Some("project") => Scope::Project,
        _ => Scope::Window,
    };
    if scope == Scope::Project && project.is_none() {
        return no("no_project");
    }
    let on = a["on"].as_bool().unwrap_or(true);
    let db = n.db();
    if on && (peer.starts_with("web:") || !task_people::is_contact(db, &peer)) {
        return no("not_contact");
    }
    let st = task_people::state(db, &task, project.as_deref(), &peer, None);
    let same = if on {
        st.is_in() && (scope == Scope::Window || st == State::In(Scope::Project))
    } else {
        !st.is_in()
    };
    if same {
        return json!({ "ok": true, "same": true });
    }
    let key = match scope {
        Scope::Window => task.as_str(),
        Scope::Project => project.as_deref().unwrap_or_default(),
    };
    let (add, out): (&[&str], &[&str]) = if on { (&[&peer], &[]) } else { (&[], &[&peer]) };
    let mut plain = task_people::plain(db, scope, key, add, out, now);
    // Added to a project: which one, on this computer (a matter of theirs opens in it, ask_take).
    if on
        && scope == Scope::Project
        && let Some(id) = s(a, "project_id").filter(|i| !i.is_empty())
    {
        plain["project_id"] = json!(id);
        plain["device_id"] = json!(n.device_id());
    }
    if let Err(e) = n.queue(&me, plain, "none", vec![], None, now) {
        eprintln!("people: a task's people not kept: {e}");
        return no("store");
    }
    task_people::publish(n.db(), Some(&me));
    n.touched(Change::Contact(peer.clone()));
    json!({ "ok": true })
}

/// `people.task.say { task_id, project?, peer, text, ask_id?, client_id? }`: "@name ..." sent from
/// the task's page, to the person alone (Claude never sees it). `ask_id` absent: hung on the matter
/// with them entrusted last in this window; `null` or empty: on none ("Not attached to any matter").
pub fn say<A: Api, P: Phones>(n: &mut Node<A, P>, a: &Value, now: i64) -> Value {
    let Some(me) = n.me().map(String::from) else {
        return no("no_people");
    };
    let task = s(a, "task_id").unwrap_or_default();
    let peer = s(a, "peer").unwrap_or_default();
    let text = a["text"].as_str().unwrap_or("").trim().to_string();
    if task.is_empty() || peer.is_empty() {
        return no("missing");
    }
    if text.is_empty() {
        return no("empty");
    }
    if text.chars().count() > task_people::MAX_TEXT {
        return no("too_long");
    }
    let project = project_of(a);
    let client = s(a, "client_id").unwrap_or_default();
    let msg_id = (!client.is_empty()).then(|| task_people::at_msg_id(&task, &client));
    if let Some(id) = &msg_id
        && n.db().has_message(&me, id)
    {
        return json!({ "ok": true, "msg_id": id });
    }
    if !task_people::state(n.db(), &task, project.as_deref(), &peer, None).is_in()
        || !task_people::is_contact(n.db(), &peer)
    {
        return no("not_in_window");
    }
    let mut context = json!({});
    let hung = match a.get("ask_id") {
        None => task_people::matter_here(n.db(), &task, &peer).map(|m| m.ask_id),
        Some(v) => v.as_str().filter(|x| !x.is_empty()).map(String::from),
    };
    if let Some(x) = &hung {
        context["ask_id"] = json!(x);
    }
    if let Some(p) = &project {
        context["project_name"] = json!(p);
    }
    let p = json!({
        "type": "chat.say", "text": text, "by": "human", "context": context,
        "window": { "task_id": task },
    });
    match n.queue_as(msg_id.as_deref(), &peer, p, "people_msg", vec![], None, now) {
        Ok(id) => {
            n.touched(Change::Conversation(peer));
            json!({ "ok": true, "msg_id": id })
        }
        Err(e) => {
            eprintln!("people: a sentence in a task not kept: {e}");
            no("store")
        }
    }
}

/// `people.task.view { task_id, project? }`: what a task's page shows of the people —
/// - `here`: who is in it (`peer`, `scope`), the longest there first;
/// - `out`: who was taken out, and when (their matter's card stays, "See the rest in Contacts ›");
/// - `talk`: the sentences said in it, both ways, oldest first (lines as `people.thread`, plus `peer`);
/// - `asks`: the matters of this window (sent from it, or that became it), as `people.asks`, plus
///   `peer`, `sent_at`, `progress`;
/// - `drafts`: what a window's Claude wrote here and waits for my tap (`self.ask.draft`).
pub fn view<A: Api, P: Phones>(n: &Node<A, P>, a: &Value, now: i64) -> Value {
    let task = s(a, "task_id").unwrap_or_default();
    if task.is_empty() {
        return no("missing");
    }
    let project = project_of(a);
    let db = n.db();
    let here: Vec<Value> = task_people::people(db, &task, project.as_deref(), None)
        .into_iter()
        .filter(|(p, _)| task_people::is_contact(db, p))
        .map(|(p, sc)| json!({ "peer": p, "scope": sc.word() }))
        .collect();
    let rows: Vec<ask::AskRow> = ask::list(db, None)
        .into_iter()
        .filter(|r| task_people::window_of_matter(db, &r.ask_id).as_deref() == Some(task.as_str()))
        .collect();
    let mut peers: Vec<String> = task_people::all(db)
        .into_iter()
        .filter(|c| match c.scope {
            Scope::Window => c.key == task,
            Scope::Project => project.as_deref() == Some(c.key.as_str()),
        })
        .map(|c| c.peer)
        .chain(rows.iter().map(|r| r.peer.clone()))
        .collect();
    peers.sort();
    peers.dedup();
    let mut out = serde_json::Map::new();
    for p in &peers {
        if let State::Out(at) = task_people::state(db, &task, project.as_deref(), p, None) {
            out.insert(p.clone(), json!(at));
        }
    }
    let asks: Vec<Value> = rows
        .iter()
        .map(|r| {
            let sent_at = ask::events_of(db, &r.peer, &r.ask_id)
                .iter()
                .filter(|e| e.body["type"] == "ask.brief")
                .map(|e| e.server_ms)
                .min();
            let items = r.folded.items.len();
            let done = r
                .folded
                .item_states
                .values()
                .filter(|v| v.as_str() == "done")
                .count();
            json!({
                "ask_id": r.ask_id, "peer": r.peer, "role": r.role, "state": r.shown_state(),
                "title": r.folded.fields.get("title"), "due": r.folded.fields.get("due_at"),
                "estimate": r.folded.fields.get("estimate"), "items": items, "done": done,
                "at": r.last_event_ms, "sent_at": sent_at,
            })
        })
        .collect();
    let drafts: Vec<Value> = crate::ask_send::drafts(db)
        .into_iter()
        .filter(|d| d.origin_task_id.as_deref() == Some(task.as_str()))
        .map(|d| {
            let mut v = crate::ask_send::draft_plain(&d);
            v["adds_to_window"] = json!(d.adds_to_window);
            v
        })
        .collect();
    let me = n.me().unwrap_or_default().to_string();
    let this = task.clone();
    let proj = project.clone();
    let project_of_task =
        move |t: &str| -> Option<String> { if t == this { proj.clone() } else { None } };
    let matter = |a: &str| task_people::window_of_matter(db, a);
    let mut talk: Vec<(i64, Value)> = vec![];
    for p in &peers {
        for m in db.page(p, None, None, TALK_LOOK) {
            if m.status == "retracted" {
                continue;
            }
            if task_people::window_of(db, &me, &m, &project_of_task, &matter).as_deref()
                != Some(task.as_str())
            {
                continue;
            }
            let mut l = line(db, &m, now);
            l["peer"] = json!(p);
            talk.push((m.server_ms.unwrap_or(m.got_ms), l));
        }
    }
    talk.sort_by_key(|(at, _)| *at);
    json!({
        "ok": true, "here": here, "out": out, "asks": asks, "drafts": drafts,
        "talk": talk.into_iter().map(|(_, l)| l).collect::<Vec<_>>(),
    })
}
