//! The window's Claude's contact tools (protocol-bridge 10.1, 2026-12, package C3b): one entry,
//! `POST /v1/people/tool`, `{window, instance, tool, input, call_id}` → `{output}` or `{error,
//! message?}`, the tool's name deciding who does it: the sender's side here ([`crate::ask_send`]:
//! `people_list`, `ask_entrust`, `ask_revise`), the taker's side in `crate::ask_take` (C3c:
//! `ask_show`, `ask_progress`, `ask_question`, `ask_deliver`).
//!
//! Nothing a tool does sends anything to anyone: a draft waits for me to press "Send". Only a
//! window the core knows, with the plugin instance it said hello with, gets in (else 409, as the
//! other routes). The same `call_id` from the same window is done once (the plugin sends it again
//! after a 409 and a new hello): the first answer is kept 7 days and given again.

use crate::ask::{self, State};
use crate::ask_send::{self, No, Side};
use crate::ask_take::{Desk, EngineDesk, ToolCtx};
use crate::task_people;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Digest;
use std::path::PathBuf;
use std::sync::Arc;

/// The request.
#[derive(Debug, Clone, Deserialize)]
pub struct Call {
    /// The window.
    pub window: String,
    /// The plugin instance.
    #[serde(default)]
    pub instance: String,
    /// The tool's name (without `mcp__couchship__`).
    pub tool: String,
    /// What Claude gave it.
    #[serde(default)]
    pub input: Value,
    /// This call's id.
    #[serde(default)]
    pub call_id: Option<String>,
}

/// Where the call comes from.
#[derive(Debug, Clone, Default)]
pub struct Ctx {
    /// The window.
    pub window: String,
    /// The task the window belongs to.
    pub task_id: Option<String>,
    /// Its project's name.
    pub project: Option<String>,
    /// Its project's folder.
    pub project_dir: Option<PathBuf>,
}

/// The sender's tools (the others are C3c's).
pub const SENDER_TOOLS: [&str; 3] = ["people_list", "ask_entrust", "ask_revise"];
/// The taker's tools (`crate::ask_take::tool`, C3c).
pub const TAKER_TOOLS: [&str; 4] = ["ask_show", "ask_progress", "ask_question", "ask_deliver"];

fn err(code: &str, message: Option<&str>) -> Value {
    let mut v = json!({ "error": code });
    if let Some(m) = message {
        v["message"] = json!(m);
    }
    v
}

fn ok(output: Value) -> Value {
    json!({ "output": output })
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|x| !x.is_empty())
        .map(String::from)
}

/// A contact by the name the person said ("hand it to Alex" with Alex not in this window yet): by what I
/// call them or the name they gave themselves, whole first, else the names that contain it.
pub fn by_name(side: &(impl Side + ?Sized), name: &str) -> Result<String, Value> {
    let name = name.trim();
    let all: Vec<(String, [String; 2])> = side
        .db()
        .contacts()
        .into_iter()
        .filter(|(a, _)| task_people::is_contact(side.db(), a))
        .map(|(a, _)| {
            let n = [
                task_people::name_of(side.db(), &a),
                ask::own_name(side.db(), &a),
            ];
            (a, n)
        })
        .collect();
    let pick = |f: &dyn Fn(&str) -> bool| -> Vec<&String> {
        all.iter()
            .filter(|(_, n)| n.iter().any(|n| f(n)))
            .map(|(a, _)| a)
            .collect()
    };
    let whole = pick(&|n| n == name);
    let found = if whole.is_empty() && !name.is_empty() {
        pick(&|n| n.contains(name))
    } else {
        whole
    };
    match found.as_slice() {
        [one] => Ok((*one).clone()),
        [] => Err(err("not_a_contact", None)),
        _ => Err(err("ambiguous_name", None)),
    }
}

fn no(e: No) -> Value {
    match e {
        No::Bad(why) if ["unknown_draft"].contains(&why.as_str()) => err(&why, None),
        No::Bad(why) => err("bad_input", Some(&why)),
        No::Refused(words) => err("refused", Some(&words)),
        No::Failed(why) => {
            eprintln!("people_tool: {why}");
            err("failed", Some("it did not work, call it once more"))
        }
    }
}

/// `people_list`: who is in this window's People list, names only (the window's Claude knows no
/// account, and nobody who is not in it).
pub fn people_list(side: &(impl Side + ?Sized), ctx: &Ctx) -> Value {
    let (Some(me), Some(task)) = (side.me(), ctx.task_id.as_deref()) else {
        return ok(json!([]));
    };
    let list: Vec<Value> = task_people::people(side.db(), task, ctx.project.as_deref(), None)
        .into_iter()
        .filter(|(a, _)| task_people::is_contact(side.db(), a))
        .map(|(a, scope)| {
            json!({
                "contact_ref": ask_send::contact_ref(&me, &a),
                "name": task_people::name_of(side.db(), &a),
                "scope": scope.word(),
            })
        })
        .take(50)
        .collect();
    ok(json!(list))
}

/// `ask_entrust`: the draft the window's Claude wrote, to be checked against my words and sent by me.
pub fn ask_entrust(side: &mut (impl Side + ?Sized), input: &Value, ctx: &Ctx, now: i64) -> Value {
    let Some(me) = side.me() else {
        return err("no_account", None);
    };
    let to = match (s(input, "contact_ref"), s(input, "name")) {
        (Some(r), _) => match ask_send::account_of_ref(side.db(), &me, &r) {
            Some(a) => a,
            None => return err("not_a_contact", None),
        },
        (None, Some(n)) => match by_name(side, &n) {
            Ok(a) => a,
            Err(e) => return e,
        },
        // "Edit" with the card's id alone: for whom it was for.
        _ => match s(input, "draft_id").and_then(|i| ask_send::draft(side.db(), &i)) {
            Some(d) => d.to,
            None => return err("bad_input", Some("contact_ref or name")),
        },
    };
    let replace = s(input, "draft_id");
    match ask_send::entrust_from_window(
        side,
        &to,
        input,
        ctx.task_id.as_deref(),
        ctx.project.as_deref(),
        replace.as_deref(),
        now,
    ) {
        Ok((d, changed)) => {
            let mut o = json!({ "draft_id": d.draft_id });
            if let Some(n) = changed {
                o["changed"] = json!(n);
            }
            // Not in this window's People list: sending it adds them to the window.
            if d.adds_to_window {
                o["adds_to_window"] = json!(true);
            }
            ask_send::wake();
            ok(o)
        }
        Err(e) => no(e),
    }
}

/// `ask_revise`: a new version of a matter I sent, waiting for me to send it (CC-211).
pub fn ask_revise(side: &mut (impl Side + ?Sized), input: &Value, now: i64) -> Value {
    let Some(ask_id) = s(input, "ask_id") else {
        return err("bad_input", Some("ask_id"));
    };
    if s(input, "said").is_none() {
        return err("bad_input", Some("said"));
    }
    let Some(row) = ask::get(side.db(), &ask_id) else {
        return err("unknown_ask", None);
    };
    if row.role != "sender" {
        return err("not_sender", None);
    }
    if !row.is_open() || row.folded.state.is_some_and(State::is_final) {
        return err("closed", None);
    }
    match ask_send::revise_from_window(side, input, now) {
        Ok(d) => ok(json!({ "draft_id": d.draft_id, "changed": d.changes.len() })),
        Err(e) => no(e),
    }
}

const CALL_KEY: &str = "people_tool:call:";

/// Where a call's answer is kept: the call's id bound to its window (another window's same id is
/// another call).
pub fn call_key(window: &str, call_id: &str) -> String {
    let h = sha2::Sha256::digest(format!("{window}|{call_id}").as_bytes());
    format!("{CALL_KEY}{}", pocketpane_crypto::people::hex(&h[..12]))
}

/// [`call_on`] without this computer's tasks (the sender's tools need none).
pub fn call(side: &mut (impl Side + ?Sized), c: &Call, ctx: &Ctx, now: i64) -> Value {
    call_on(side, None, c, ctx, now)
}

/// The taker's tools ([`crate::ask_take::tool`]), in this window's task.
fn taker(
    side: &mut (impl Side + ?Sized),
    desk: Option<&dyn Desk>,
    c: &Call,
    ctx: &Ctx,
    now: i64,
) -> Value {
    let out = desk.and_then(|desk| {
        let ctx = ToolCtx {
            desk,
            task_id: ctx.task_id.as_deref().unwrap_or(""),
            now,
        };
        side.taker_tool(&c.tool, &c.input, &ctx)
    });
    match out {
        Some(Ok(o)) => ok(o),
        Some(Err(e)) => err(&e.error, e.message.as_deref()),
        None => err(
            "not_connected",
            Some("CouchShip on this computer does not have this tool connected yet"),
        ),
    }
}

/// One call: kept by its window and `call_id` (with when, put away after 7 days by
/// [`ask_send::sweep`]), given again the same when it comes again. `ask_show` is looked at anew
/// each time: it says how things are now.
pub fn call_on(
    side: &mut (impl Side + ?Sized),
    desk: Option<&dyn Desk>,
    c: &Call,
    ctx: &Ctx,
    now: i64,
) -> Value {
    let key = c
        .call_id
        .as_deref()
        .filter(|x| !x.is_empty() && c.tool != "ask_show")
        .map(|x| call_key(&c.window, x));
    if let Some(k) = &key
        && let Some(v) = side.db().kv(k).and_then(|v| v.get("out").cloned())
    {
        return v;
    }
    let out = match c.tool.as_str() {
        "people_list" => people_list(side, ctx),
        "ask_entrust" => ask_entrust(side, &c.input, ctx, now),
        "ask_revise" => ask_revise(side, &c.input, now),
        t if TAKER_TOOLS.contains(&t) => taker(side, desk, c, ctx, now),
        _ => err("unknown_tool", None),
    };
    if let Some(k) = &key
        // `held`: put before me, which is not to be done twice either.
        && out.get("error").is_none_or(|e| e == "held")
        && let Err(e) = side.db().set_kv(k, &json!({ "at": now, "out": out }))
    {
        eprintln!("people_tool: call not kept: {e}");
    }
    out
}

/// Who is in a window's People list now, for its plugin.
pub fn here(core: &crate::plugins::Core, window: &str) -> Option<task_people::Here> {
    let ctx = ctx_of(core, window)?;
    task_people::here(ctx.task_id.as_deref()?, ctx.project.as_deref())
}

/// The window's task and project, from the ledger.
pub fn ctx_of(core: &crate::plugins::Core, window: &str) -> Option<Ctx> {
    core.read(|e| {
        let w = e.ledger().window(window)?;
        let task = e.ledger().task(&w.task_id);
        let project = task.map(|t| t.project.clone()).filter(|p| !p.is_empty());
        let project_dir = project
            .as_deref()
            .and_then(|p| e.ledger().project(p))
            .map(|p| PathBuf::from(&p.path));
        Some(Ctx {
            window: window.into(),
            task_id: Some(w.task_id.clone()),
            project,
            project_dir,
        })
    })
}

/// `POST /v1/people/tool` on the desktop: `None` (409 `hello_first`) when the window never said
/// hello or this is not the plugin instance it said hello with.
pub async fn route(core: &Arc<crate::plugins::Core>, c: Call) -> Option<Value> {
    if !core.read(|e| e.events_ok(&c.window, &c.instance)) {
        return None;
    }
    let ctx = ctx_of(core, &c.window)?;
    let Some(node) = crate::people::DESKTOP.get() else {
        return Some(err(
            "no_people",
            Some("CouchShip on this computer has no contacts yet"),
        ));
    };
    let now = core.now() as i64;
    let desk = EngineDesk(core.clone());
    let mut n = node.lock().await;
    Some(call_on(&mut *n, Some(&desk), &c, &ctx, now))
}
