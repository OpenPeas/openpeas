//! The Mac UI's socket (C20): `run/ui.sock`, this user only. The UI only draws: `GET /v1/state`
//! gives the whole state (long poll with `since` and `wait`), `POST /v1/action` hands an action
//! over and the outcome shows in the next state, `GET /v1/qr` is the pairing code's picture. The
//! state carries kinds and numbers, never sentences: the six languages live in the UI.
//!
//! Done here: the mini window (cards, tasks, the computer), answering on it, saying and stopping, a
//! new task, the main window's task detail and usage, system notifications, the badge, two
//! settings, and the pairing screens and actions in pairing mode. Not yet (pages not drawn): today,
//! auto-allow, the log, the other settings, uninstall.

use crate::plugins::{Core, peer_allowed};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::{Method, Request, Response, StatusCode};
use pocketpane_crypto::new_msg_id;
use pocketpane_ledger::{CardState, Decided};
use pocketpane_protocol::sync::{CardKind, FromPhone};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::UnixListener;

/// The UI and the core ship in one app; another version (an update half done) is refused.
/// The release build sets COUCHSHIP_VERSION (the app's version, bundle-core.sh); otherwise the crate's.
pub const VERSION: &str = match option_env!("COUCHSHIP_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};
/// The longest a state request waits.
const MAX_WAIT_S: u64 = 25;
/// One notification per task at most this often (30 s per window).
const NOTIFY_GAP_MS: u64 = 30_000;

type Pairing = Arc<crate::pairing::service::Pairing>;

/// "On that day you did" is worked out again at most this often, ms.
const RECAP_EVERY: u64 = 3000;

#[derive(Default)]
struct UiState {
    /// What the main window shows (`page` and its data).
    main: Value,
    /// Notifications to pop: card id → the entry.
    notify: BTreeMap<String, Value>,
    /// Cards already notified (or seen), so each pops once.
    seen: std::collections::HashSet<String>,
    /// task → when it last popped one.
    last_pop: BTreeMap<String, u64>,
    /// The last state served, without `version`, and its version.
    last: Value,
    version: u64,
    /// The usage page open (`requestUsage`): what it asked for and when it was last worked out.
    usage: Option<(crate::usage::Ask, u64)>,
    /// When "On that day you did" was last worked out: it adds up every day kept and the usage, so at most
    /// every few seconds.
    recap_at: u64,
    /// Cards answered here and not yet taken by their window: card id → when (re)sent.
    answered: BTreeMap<String, u64>,
    /// Cards that just left for another reason, shown a moment: id → (card, why, when).
    gone: BTreeMap<String, (Value, &'static str, u64)>,
    /// The open cards in the last state served, to see which left.
    open: BTreeMap<String, Value>,
    /// Uninstalling: `{ state, steps }`, null when not started.
    uninstall: Value,
    /// What the last state was made from: the same again gives the same state, so it is not made
    /// again (it was, every second, for every waiting request).
    made_from: Option<MadeFrom>,
    /// The version each part of the state last changed at, for the Mac to take only those
    /// (`parts=1`): top-level keys, `mini_*` for the mini window's parts.
    part_ver: BTreeMap<String, u64>,
    /// The version each task last changed at, and the order of the tasks with when it changed.
    task_ver: std::collections::HashMap<String, u64>,
    order: (Vec<String>, u64),
    /// The mini window's tasks as last made, and from what (the core's changes, the minute):
    /// a change on this side alone (a page opened) does not make all of them again.
    tasks_made: Option<((u64, u64), Vec<Value>)>,
    /// The task page's changes with every line, as text, until "View changes" asks for them
    /// (`requestDiffLines`): the page itself shows names and counts only (up to 20 000 lines in
    /// every state took the core from 50 to 145 MB).
    diff_lines: Option<(String, String)>,
}

/// What a state is made from: the core's changes, the UI's own, the time in the steps that
/// matter to it, and the few outside switches it reads.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MadeFrom {
    core: u64,
    ui: u64,
    time: u64,
    outside: String,
}

/// How long an answer may be on its way before "not sent", and how long a card that left stays as a
/// grey line.
const SEND_MS: u64 = 5_000;
/// How long changes on the core's side are gathered before the Mac is told, unless it says
/// (`gather`, ms: longer while no window of it is seen); a card that comes or goes is told at once.
const GATHER_MS: u64 = 400;
const MAX_GATHER_MS: u64 = 10_000;
/// What CouchShip never allows in the person's place, as the auto-allow page lists it, read-only:
/// these always come to the person, who can allow them.
const ALWAYS_ASK: [&str; 13] = [
    "base.release",
    "base.push",
    "base.network",
    "base.cloud",
    "base.external",
    "base.delete_file",
    "base.reset_hard",
    "base.clean",
    "base.sensitive",
    "base.write_outside",
    "base.write_git",
    "base.permissions",
    "base.settings",
];

/// The largest action a person makes by tapping.
const MAX_ACTION: usize = 64 * 1024;
/// The largest of all: `snapshot.done`, a picture of 400 KB in base64.
const MAX_PICTURE: usize = 600 * 1024;

/// A busy task this long without anything new is shown as stuck (30 minutes).
const STUCK_MS: u64 = 30 * 60_000;

struct Ui {
    core: Arc<Core>,
    pairing: Option<Pairing>,
    st: Mutex<UiState>,
    changed: tokio::sync::Notify,
    /// Goes up with every change of this side's own (`changed`).
    ui_gen: std::sync::atomic::AtomicU64,
    /// This process's start: a Mac asking for parts since a version of another process gets the
    /// whole state.
    boot: u64,
}

/// Serves the UI socket until the listener closes.
pub async fn serve(core: Arc<Core>, listener: UnixListener, pairing: Option<Pairing>) {
    let boot = core.now();
    let ui = Arc::new(Ui {
        core,
        pairing,
        st: Mutex::new(UiState::default()),
        changed: tokio::sync::Notify::new(),
        ui_gen: std::sync::atomic::AtomicU64::new(0),
        boot,
    });
    let me = rustix::process::geteuid().as_raw();
    loop {
        let stream = crate::plugins::accept(&listener).await;
        if !peer_allowed(stream.peer_cred().ok().map(|c| c.uid()), me) {
            continue;
        }
        let ui = ui.clone();
        tokio::spawn(async move {
            let svc = hyper::service::service_fn(move |req| {
                let ui = ui.clone();
                async move { Ok::<_, std::convert::Infallible>(handle(&ui, req).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(hyper_util::rt::TokioIo::new(stream), svc)
                .await;
        });
    }
}

/// What the Mac reads of a task (TaskItem in UIState.swift): the rest is left out of its state (the
/// last command's text alone was a quarter of the 430 KB of tasks; the Mac only asks whether there
/// was one). The phones get the whole task as before.
const MAC_TASK_KEYS: [&str; 44] = [
    "mode",
    "id",
    "name",
    "project",
    "branch",
    "stage",
    "busy",
    "window",
    "tier",
    "commits",
    "uncommitted",
    "asked",
    "running",
    "last_activity",
    "last_command",
    "needs_reopen",
    "in_copy",
    "stuck_min",
    "main_branch",
    "committed_at",
    "merged_at",
    "verified_at",
    "away_until",
    "released_at",
    // Its project publishes versions: merged is not the end of it.
    "release_check",
    "model",
    "effort",
    "model_label",
    // The window shows another model than the one in use: the Mac notes it at the model, as the
    // phone does.
    "model_window_differs",
    "waiting_in_window",
    "in_window",
    "usage",
    "running_explain",
    "turn_since",
    "started_at",
    "checklist",
    // Swiped out of the lists (`task.hide`, 2026-12-03): the Mac leaves it out too.
    "hidden",
    // The blue dot (a turn ended, not looked at yet) and pinned to the top of the list
    // (`task.seen`, `task.pin`).
    "unseen",
    "pinned",
    // The tasks page's order, and where "N minutes with nothing" counts from.
    "last_turn_at",
    "quiet_since",
    // Its last turn was cut off by an error: "Failed", on top of "Running".
    "failed_at",
    // From before CouchShip, no window of it open since: the Mac's home page leaves it out of
    // "Recent tasks" (without it the Mac listed them).
    "history",
    // Its turn ended, work it left running goes on: still "Working".
    "background",
];

fn slim_task(v: &mut Value) {
    if let Some(o) = v.as_object_mut() {
        o.retain(|k, x| MAC_TASK_KEYS.contains(&k.as_str()) && !x.is_null() && *x != json!(false));
        if o.contains_key("last_command") {
            o.insert("last_command".into(), json!(""));
        }
    }
}

/// A task's changes with names and counts only: every file's lines left out.
fn strip_hunks(diff: &mut Value) {
    if let Some(files) = diff["files"].as_array_mut() {
        for f in files {
            if let Some(o) = f.as_object_mut() {
                o.remove("hunks");
            }
        }
    }
}

/// Notes which parts of a new state changed, at version `v` (see `Ui::parts_since`); true when
/// any did.
fn note_parts(st: &mut UiState, body: &Value, v: u64) -> bool {
    let mut any = false;
    if let Some(o) = body.as_object() {
        for (k, val) in o {
            if k == "mini" {
                for sub in ["cards", "computer", "daily", "projects"] {
                    if st.last["mini"][sub] != val[sub] {
                        st.part_ver.insert(format!("mini_{sub}"), v);
                        any = true;
                    }
                }
            } else if st.last[k.as_str()] != *val {
                st.part_ver.insert(k.clone(), v);
                any = true;
            }
        }
    }
    let old: std::collections::HashMap<&str, &Value> = st.last["mini"]["tasks"]
        .as_array()
        .map(|ts| {
            ts.iter()
                .filter_map(|t| Some((t["id"].as_str()?, t)))
                .collect()
        })
        .unwrap_or_default();
    let mut changed = vec![];
    let mut ids = vec![];
    for t in body["mini"]["tasks"].as_array().into_iter().flatten() {
        let Some(id) = t["id"].as_str() else { continue };
        ids.push(id.to_string());
        if old.get(id).is_none_or(|o| *o != t) {
            changed.push(id.to_string());
        }
    }
    any |= !changed.is_empty();
    for id in changed {
        st.task_ver.insert(id, v);
    }
    let keep: std::collections::HashSet<&String> = ids.iter().collect();
    st.task_ver.retain(|id, _| keep.contains(id));
    if ids != st.order.0 {
        st.order = (ids, v);
        any = true;
    }
    any
}

fn reply(status: StatusCode, v: Value) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(v.to_string())))
        .expect("a valid response")
}

fn query(req: &Request<Incoming>, name: &str) -> Option<String> {
    req.uri().query()?.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

async fn handle(ui: &Arc<Ui>, req: Request<Incoming>) -> Response<Full<Bytes>> {
    if let Some(v) = req.headers().get("x-couchship-version")
        && v.to_str().ok() != Some(VERSION)
    {
        return reply(StatusCode::CONFLICT, json!({ "error": "version_mismatch" }));
    }
    match (req.method().clone(), req.uri().path()) {
        (Method::GET, "/v1/state") => {
            let since: Option<u64> = query(&req, "since").and_then(|s| s.parse().ok());
            let wait: u64 = query(&req, "wait")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let gather = query(&req, "gather")
                .and_then(|s| s.parse().ok())
                .unwrap_or(GATHER_MS)
                .min(MAX_GATHER_MS);
            if query(&req, "parts").as_deref() == Some("1") {
                let boot: Option<u64> = query(&req, "boot").and_then(|s| s.parse().ok());
                return reply(
                    StatusCode::OK,
                    ui.wait_parts(since, boot, wait.min(MAX_WAIT_S), gather)
                        .await,
                );
            }
            reply(
                StatusCode::OK,
                ui.wait_state(since, wait.min(MAX_WAIT_S), gather).await,
            )
        }
        (Method::POST, "/v1/action") => {
            let too_large = || {
                reply(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    json!({ "error": "too_large" }),
                )
            };
            let body = match Limited::new(req.into_body(), MAX_PICTURE).collect().await {
                Ok(b) => b.to_bytes(),
                Err(_) => return too_large(),
            };
            let Ok(a) = serde_json::from_slice::<Value>(&body) else {
                return if body.len() > MAX_ACTION {
                    too_large()
                } else {
                    reply(StatusCode::BAD_REQUEST, json!({ "error": "bad_request" }))
                };
            };
            // Only a page's picture is larger than what a person taps.
            if body.len() > MAX_ACTION && a["type"] != "snapshot.done" {
                return too_large();
            }
            let r = ui.action(&a).await;
            ui.poke();
            reply(StatusCode::OK, r)
        }
        // A page for the window to draw (`snapshot.render`, protocol-people 10.3): asked for by a
        // window that can, all the time; `{}`: nothing now, ask again.
        (Method::GET, "/v1/snapshot") => {
            let wait: u64 = query(&req, "wait")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let wait = Duration::from_secs(wait.min(MAX_WAIT_S));
            let shots = crate::clone::build_shot::Shots::desk();
            let next = shots.next(wait).await;
            reply(StatusCode::OK, next.unwrap_or_else(|| json!({})))
        }
        (Method::GET, "/v1/qr") => {
            let svg = ui
                .pairing
                .as_ref()
                .and_then(|p| p.state().code.map(|c| c.svg));
            match svg {
                Some(s) => Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "image/svg+xml")
                    .body(Full::new(Bytes::from(s)))
                    .expect("a valid response"),
                None => reply(StatusCode::NOT_FOUND, json!({ "error": "no_code" })),
            }
        }
        _ => reply(StatusCode::NOT_FOUND, json!({ "error": "not_found" })),
    }
}

/// Which mini-window cards can be answered right there: a permission with allow
/// whose command is at most 6 lines and change at most 12, a single-choice question of 2 to 4
/// options, a merge. The rest go to the main window.
fn answer_here(c: &pocketpane_protocol::sync::Card) -> bool {
    match c.kind {
        CardKind::Permission => {
            c.choices
                .as_ref()
                .is_some_and(|ch| ch.iter().any(|x| x == "allow"))
                && c.command.as_ref().is_none_or(|t| t.lines().count() <= 6)
                && c.diff.as_ref().is_none_or(|d| d.len() <= 12)
        }
        // "Needs doing at the computer": its one button, "Got it", is clicked where it is.
        CardKind::Question if c.at_computer.is_some() => true,
        CardKind::Question => {
            c.multi != Some(true)
                && c.free_text != Some(true)
                && c.options
                    .as_ref()
                    .is_some_and(|o| (2..=4).contains(&o.len()))
        }
        CardKind::Merge => true,
        _ => false,
    }
}

impl Ui {
    /// The usage page's three rows: today, 7 days, 30 days, each `{ tok, usd, requests }`; `usd` is
    /// Claude Code's own total when known, else ours.
    fn periods(&self, now: u64) -> Value {
        let mut out = json!({});
        for range in ["day", "week", "month"] {
            let r = self.core.read(|e| {
                e.usage_report(
                    &crate::usage::Ask {
                        range: range.into(),
                        task_id: None,
                    },
                    now,
                )
            });
            let t = &r["total"];
            let tok: u64 = ["in", "out", "cr", "cw"]
                .iter()
                .map(|k| t["tok"][k].as_u64().unwrap_or(0))
                .sum();
            let usd = if r["official_usd"].is_null() {
                t["usd"].clone()
            } else {
                r["official_usd"].clone()
            };
            out[range] = json!({ "tok": tok, "usd": usd, "requests": t["requests"] });
        }
        out
    }

    /// A change of this side's own: counted, and the waiting requests woken.
    fn poke(&self) {
        self.ui_gen.fetch_add(1, Relaxed);
        self.changed.notify_waiters();
    }

    /// What the state would be made from now. The time goes in by the minute (a busy task's "N minutes quiet"),
    /// by the second while something here is timed by seconds (an answer on its
    /// way, a card just gone, the usage page open).
    fn made_from(&self, st: &UiState, now: u64) -> MadeFrom {
        let by_second = !st.answered.is_empty() || !st.gone.is_empty() || st.usage.is_some();
        let time = if by_second { now / 1000 } else { now / 60_000 };
        let pairing = self
            .pairing
            .as_ref()
            .map(|p| serde_json::to_string(&p.state()).unwrap_or_default())
            .unwrap_or_default();
        let outside = format!(
            "{pairing}|{}{}{}{}{}|{}|{:?}|{}|{}",
            u8::from(crate::daily::RUNNING.load(Relaxed)),
            u8::from(crate::launcher::CLAUDE_MISSING.load(Relaxed)),
            u8::from(crate::presence::KEEP_AWAKE.load(Relaxed)),
            u8::from(crate::presence::KEEP_AWAKE_REFUSED.load(Relaxed)),
            u8::from(crate::presence::QUIET_WHEN_PRESENT.load(Relaxed)),
            crate::install::PLUGIN_INSTALLED_AT.load(Relaxed),
            crate::launcher::CLAUDE_VERSION
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
            crate::clone::viewed(),
            crate::people::desk::viewed(),
        );
        MadeFrom {
            core: self.core.generation(),
            ui: self.ui_gen.load(Relaxed),
            time,
            outside,
        }
    }

    /// The state now; its `version` goes up whenever anything in it changed.
    fn state(&self) -> Value {
        let now = self.core.now();
        // Read before anything that goes in: what changes while the state is made is seen at the
        // next look. Read after, an old part was kept as the newest, and the page said "Online" of a
        // clone that had just learned it is not, until something else changed (X7, 2026-12-12).
        let from = {
            // Nothing it is made from changed: the same state, not made again.
            let st = self.st.lock().unwrap_or_else(|e| e.into_inner());
            let from = self.made_from(&st, now);
            if st.made_from.as_ref() == Some(&from) {
                let mut out = st.last.clone();
                out["version"] = json!(st.version);
                return out;
            }
            from
        };
        let (snap, relay) = (self.core.read(|e| e.ledger().snapshot()), self.core.relay());
        let pairing = self.pairing.as_ref().map(|p| p.state());
        let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
        // A notification for each card not seen yet, one per task per 30 s.
        let live: std::collections::HashSet<&str> =
            snap.cards.iter().map(|c| c.id.as_str()).collect();
        st.notify.retain(|id, _| live.contains(id.as_str()));
        for c in &snap.cards {
            if !st.seen.insert(c.id.clone()) {
                continue;
            }
            // Only what holds a window up pops: a command to allow, a question, a plan.
            // "Ready to merge" and "Ready to release" wait quietly in the list.
            if matches!(c.kind, CardKind::Merge | CardKind::Release) {
                continue;
            }
            let quiet = st
                .last_pop
                .get(&c.task_id)
                .is_some_and(|t| now.saturating_sub(*t) < NOTIFY_GAP_MS);
            if quiet {
                continue;
            }
            st.last_pop.insert(c.task_id.clone(), now);
            let task = snap
                .tasks
                .iter()
                .find(|t| t.id == c.task_id)
                .map(|t| t.name.clone())
                .unwrap_or_default();
            let kind = crate::liveactivity::top_of(c, &task)["k"].clone();
            st.notify.insert(
                c.id.clone(),
                json!({ "id": c.id, "kind": kind, "task_name": task, "card_id": c.id }),
            );
        }
        // Tasks with a window reached only through the fallback hook: reopen it for everything.
        // Those begun after the install are not "opened before": the plugin failed there (B9).
        let installed_at = crate::install::PLUGIN_INSTALLED_AT.load(Relaxed);
        let broken_windows = self.core.read(|e| e.plugin_broken_windows(installed_at));
        let hook_windows: Vec<String> = self
            .core
            .read(|e| e.hook_only_windows())
            .into_iter()
            .filter(|w| !broken_windows.contains(w))
            .collect();
        let tasks_of = |ws: &[String]| -> std::collections::HashSet<String> {
            self.core.read(|e| {
                e.ledger()
                    .windows()
                    .iter()
                    .filter(|w| ws.contains(&w.id))
                    .map(|w| w.task_id.clone())
                    .collect()
            })
        };
        let reopen = tasks_of(&hook_windows);
        let broken = tasks_of(&broken_windows);
        let tasks_key = (self.core.generation(), now / 60_000);
        let tasks: Vec<Value> = match &st.tasks_made {
            Some((k, ts)) if *k == tasks_key => ts.clone(),
            _ => {
                let made: Vec<Value> = snap
                    .tasks
                    .iter()
                    .map(|t| {
                        let mut v = serde_json::to_value(t).expect("json");
                        v["needs_reopen"] = json!(reopen.contains(&t.id));
                        // Busy and quiet for 30 minutes: "N minutes with nothing". Not a window
                        // waiting on the person (a card of it here, or in its own dialog): it
                        // is not stuck, its card says how long it waits (the two said different
                        // things).
                        let waits = t.in_window.is_some()
                            || snap
                                .cards
                                .iter()
                                .any(|c| c.task_id == t.id && crate::liveactivity::waits_on_you(c));
                        // Counted from the window at work that has been quiet longest
                        // (`quiet_since`), not from whichever window moved last.
                        if let Some(at) = t
                            .quiet_since
                            .as_deref()
                            .and_then(pocketpane_ledger::parse_iso)
                            && t.busy
                            && !waits
                            && now.saturating_sub(at) >= STUCK_MS
                        {
                            v["stuck_min"] = json!(now.saturating_sub(at) / 60_000);
                        }
                        slim_task(&mut v);
                        // Who is in its "People": the card's menu and its page.
                        if let Some(list) = crate::task_people::who(&t.id, Some(t.project.as_str()))
                            && !list.is_empty()
                        {
                            v["people"] = json!(
                                list.iter()
                                    .map(|(p, s)| json!({ "peer": p, "scope": s.word() }))
                                    .collect::<Vec<_>>()
                            );
                        }
                        v
                    })
                    .collect();
                st.tasks_made = Some((tasks_key, made.clone()));
                made
            }
        };
        let today = self.core.read(|e| e.usage().day(now));
        // Today's suggestions come with the mini window's own data: they were borrowed from the
        // main window's one page, and the usage page open there took that page straight back,
        // leaving the mini window's spinner up for good. "Do later" comes along even with no batch
        // for today.
        let daily = self.core.read(|e| {
            let later = e.daily_later();
            // "Think again": the home page's pill reads it too.
            let again = e.again_for_ui();
            let thinking = !again["thinking_since"].is_null();
            match e.daily().pending(&today) {
                Some(n) => json!({ "pending": n, "batch": e.daily_for_ui(&today), "later": later, "again": again }),
                None if !later.is_empty() || thinking => {
                    json!({ "pending": 0, "batch": Value::Null, "later": later, "again": again })
                }
                None => Value::Null,
            }
        });
        let cards: Vec<Value> = snap
            .cards
            .iter()
            .map(|c| {
                let mut v = serde_json::to_value(c).expect("json");
                v["answer_here"] = json!(answer_here(c));
                v
            })
            .collect();
        // Answered here and on the way, or just gone elsewhere (`sending`).
        let (rows, me, launching) = self.core.read(|e| {
            let launching: Vec<String> = st
                .answered
                .keys()
                .filter(|id| e.card_launching(id))
                .cloned()
                .collect();
            (
                e.ledger().cards().to_vec(),
                e.ledger().device().to_string(),
                launching,
            )
        });
        let row = |id: &str| rows.iter().find(|r| r.card.id == id);
        let mut cards = cards;
        let answered: Vec<(String, u64)> =
            st.answered.iter().map(|(k, v)| (k.clone(), *v)).collect();
        for (id, at) in &answered {
            match row(id).map(|r| &r.state) {
                Some(CardState::Answering { phone, choice, .. }) if *phone == me => {
                    let mut v = serde_json::to_value(&row(id).expect("row").card).expect("json");
                    // Bringing its closed window back takes longer than a say: on its way till
                    // the launch says how it went.
                    let late =
                        now.saturating_sub(*at) >= SEND_MS && !launching.iter().any(|l| l == id);
                    v["sending"] = json!(if late { "unsent" } else { "sending" });
                    v["answer"] = json!(choice);
                    v["answer_here"] = json!(true);
                    cards.push(v);
                }
                // Answered here, then its window would not take it (closed and could not be
                // brought back): "Expired, the window did not run it" for a moment rather than gone without a word.
                Some(CardState::Closed(Decided::Expired | Decided::WindowGone)) => {
                    st.answered.remove(id);
                    let v = serde_json::to_value(&row(id).expect("row").card).expect("json");
                    st.gone.insert(id.clone(), (v, "expired", now));
                }
                _ => {
                    st.answered.remove(id);
                }
            }
        }
        let open_now: BTreeMap<String, Value> = cards
            .iter()
            .filter(|c| c.get("sending").is_none())
            .filter_map(|c| Some((c["id"].as_str()?.to_string(), c.clone())))
            .collect();
        let left: Vec<(String, Value)> = st
            .open
            .iter()
            .filter(|(id, _)| !open_now.contains_key(*id) && !st.answered.contains_key(*id))
            .filter(|(id, _)| !answered.iter().any(|(a, _)| a == *id))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (id, card) in left {
            let why = match row(&id).map(|r| &r.state) {
                Some(CardState::Answering { phone, .. } | CardState::Applied { phone })
                    if *phone != me =>
                {
                    Some("phone")
                }
                Some(CardState::Closed(Decided::Phone(_))) => Some("phone"),
                Some(CardState::Closed(Decided::Pc)) => Some("pc"),
                Some(CardState::Closed(Decided::Expired | Decided::WindowGone)) => Some("expired"),
                _ => None,
            };
            if let Some(why) = why {
                st.gone.insert(id, (card, why, now));
            }
        }
        st.open = open_now;
        st.gone
            .retain(|_, (_, _, at)| now.saturating_sub(*at) < SEND_MS);
        for (card, why, _) in st.gone.values() {
            let mut v = card.clone();
            v["sending"] = json!(why);
            cards.push(v);
        }
        let computer = snap
            .computer
            .clone()
            .map(|c| serde_json::to_value(c).expect("json"))
            .unwrap_or(json!({}));
        let mut computer = computer;
        computer["relay"] = json!({ "up": relay.0, "since": relay.1 });
        // Worst first (MiniBanners): the app too old for the server, the
        // account disabled, the relay down, the plugin broken, no `claude`, windows to reopen.
        let mut banners = vec![];
        if let Some(b) = pairing.as_ref().and_then(min_version_banner) {
            banners.push(b);
        }
        // The account disabled (APDB1) says why the relay is down: that line instead of the other.
        if pairing.as_ref().is_some_and(|p| p.account_disabled) {
            banners.push(json!({ "kind": "account_disabled" }));
        } else if !relay.0 && pairing.as_ref().is_some_and(|p| !p.no_phone()) {
            // Without a phone there is nothing for the relay to reach.
            banners.push(json!({ "kind": "relay_down", "since": relay.1 }));
        }
        if !broken.is_empty() {
            banners.push(json!({ "kind": "plugin_broken", "count": broken.len() }));
        }
        if crate::launcher::CLAUDE_MISSING.load(Relaxed) {
            banners.push(json!({ "kind": "no_claude" }));
        }
        // Windows opened before the install, reached only through the fallback hook.
        if !reopen.is_empty() {
            banners.push(json!({ "kind": "reopen", "count": reopen.len() }));
        }
        let ps = pairing
            .as_ref()
            .map(|p| serde_json::to_value(p).unwrap_or(Value::Null));
        let screen = match &pairing {
            // Used without a phone (`local`) is the app as usual, with "Connect phone" entries.
            Some(p) if p.screen != "home" && p.screen != "local" => json!(p.screen),
            _ => json!("mini"),
        };
        // The usage page open: worked out again with the newest requests, at most once a second,
        // and across midnight "today" is the new day.
        if let Some((ask, at)) = st.usage.clone()
            && st.main["page"] == "usage"
            && now.saturating_sub(at) >= 1000
        {
            st.main["usage"] = self.core.read(|e| e.usage_report(&ask, now));
            st.main["periods"] = self.periods(now);
            st.usage = Some((ask, now));
        }
        // The today, auto-allow and log pages open: their data follows (B8).
        match st.main["page"].as_str() {
            Some("today") => {
                st.main["batch"] = self.core.read(|e| e.daily_for_ui(&e.usage().day(now)));
                st.main["later"] = json!(self.core.read(|e| e.daily_later()));
                // What the card shows before today's batch: on or off by the setting, "Preparing"
                // while the job runs, and today's day to tell an old batch.
                st.main["daily"] = self.core.read(|e| {
                    json!({
                        "on": e.prefs().daily,
                        "time": e.prefs().daily_time,
                        "records": e.prefs().retention_days > 0,
                        "running": crate::daily::RUNNING.load(Relaxed),
                        "today": e.usage().day(now),
                        // "Think again": thinking since, and the last end.
                        "again": e.again_for_ui(),
                    })
                });
                if st.main.get("recap").is_none() || now.saturating_sub(st.recap_at) >= RECAP_EVERY
                {
                    st.main["recap"] = self
                        .core
                        .read(|e| e.recap(now))
                        .map(Value::Object)
                        .unwrap_or(Value::Null);
                    st.recap_at = now;
                }
            }
            Some("auto") => {
                st.main["auto"] = self.core.read(|e| e.auto_state(now));
                st.main["projects"] = json!(self.core.read(|e| e.rule_projects()));
                st.main["baseline"] = json!(ALWAYS_ASK.iter().map(|r| json!({ "id": r, "kind": "ask", "label": crate::auto::base_label(r) })).collect::<Vec<_>>());
                st.main["recent"] = json!(self.core.read(|e| e.rule_recent()));
            }
            Some("log") => {
                let only = st.main["only"].as_str().map(String::from);
                let lang = clone_lang();
                let items = self.core.read(|e| e.log_items_of(only.as_deref(), lang));
                st.main["items"] = json!(items);
            }
            _ => {}
        }
        // A task shown: on "Tasks", or on the log page's right side.
        let task_shown = st.main["page"] == "task"
            || (st.main["page"] == "log" && st.main["task_id"].is_string());
        if !task_shown {
            st.diff_lines = None;
        }
        // The task page open: its detail follows the window (as the phones' detail does).
        if task_shown && let Some(id) = st.main["task_id"].as_str().map(String::from) {
            st.main["detail"] =
                serde_json::to_value(self.core.read(|e| e.task_detail(&id))).unwrap_or(Value::Null);
        }
        let (prefs, (claude_v, plugin_v, bundled_v)) =
            self.core.read(|e| (e.prefs().clone(), e.versions()));
        let mut settings = json!({
            "keep_awake": crate::presence::KEEP_AWAKE.load(Relaxed),
            "keep_awake_refused": crate::presence::KEEP_AWAKE_REFUSED.load(Relaxed),
            "quota_alert": self.core.read(|e| e.usage().quota_alert()),
            "presence_quiet": crate::presence::QUIET_WHEN_PRESENT.load(Relaxed),
            "notifications": prefs.notifications,
            "daily": prefs.daily,
            "daily_time": prefs.daily_time,
            "retention_days": prefs.retention_days,
            "habits": self.core.read(|e| e.habits()),
            "pinned": prefs.pinned,
            "home": self.core.read(|e| e.home().to_string()),
            "home_picked": prefs.home.is_some(),
            "hand_over": self.core.read(|e| e.to_hand_over(self.core.now())).into_iter()
                .map(|(window, cwd)| json!({ "window": window, "cwd": cwd })).collect::<Vec<_>>(),
            "launch_at_login": prefs.launch_at_login,
            "hotkey": prefs.hotkey,
            "about": {
                "core_version": VERSION,
                "claude_version": claude_v,
                "plugin_version": plugin_v,
                "plugin_bundled": bundled_v,
            },
            "uninstall": st.uninstall.clone(),
            "claude_version": crate::launcher::CLAUDE_VERSION.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            "plugin_version": self.core.read(|e| e.bundled_plugin().map(String::from)),
        });
        if let Some(p) = &ps {
            settings["devices"] = p["devices"].clone();
            settings["require_approval"] = p["requireApproval"].clone();
        }
        let mut body = json!({
            "screen": screen,
            "setup": ps.clone().unwrap_or(Value::Null),
            "mini": { "cards": cards, "tasks": tasks, "computer": computer, "daily": daily,
                "projects": snap.projects.clone().unwrap_or_default() },
            "main": st.main.clone(),
            "ask": ps.as_ref().map(|p| p["ask"].clone()).unwrap_or(Value::Null),
            "settings": settings,
            "banners": banners,
            "notify": st.notify.values().cloned().collect::<Vec<_>>(),
            // Only what waits on you: "Done" is not a decision.
            "badge": crate::liveactivity::waiting_count(&snap),
            "results": self.core.read(|e| e.ui_results(now)),
            "core_version": VERSION,
        });
        // Me and my clone (protocol-people 10.3); not there without contacts.
        if let Some((profile, clone)) = crate::clone::view().0 {
            body["profile"] = profile;
            body["clone"] = clone;
            // The waking's screen waiting for the phone says when none reaches here.
            if body["clone"].is_object() {
                body["clone"]["phones_away"] = json!(!self.core.read(|e| e.a_phone_reaches()));
            }
        }
        // Contacts on this computer (mac-contacts): always there, so the Mac can say why not.
        body["people"] = crate::people::desk::view().unwrap_or_else(|| {
            let in_account = self.pairing.as_ref().is_some_and(|p| p.in_account());
            json!({ "status": if in_account { "starting" } else { "no_phone" } })
        });
        with_explain(&mut body);
        // Compared part by part, once (the whole state is not compared a second time).
        let v = st.version + 1;
        if note_parts(&mut st, &body, v) {
            st.last = body.clone();
            st.version = v;
        }
        // By the second or by the minute: as it stands now that it is made.
        let time = self.made_from(&st, now).time;
        st.made_from = Some(MadeFrom { time, ..from });
        let mut out = body;
        out["version"] = json!(st.version);
        out
    }

    /// The parts of the state changed since `since` (`GET /v1/state?parts=1`): top-level keys as
    /// they are, the mini window's parts as `mini_cards`, `mini_computer`, `mini_daily`,
    /// `mini_projects`, and its tasks as `mini_tasks`: `{ "put": [tasks changed], "order"?: [every
    /// task's id, when that changed] }`.
    fn parts_since(&self, since: u64) -> Value {
        let st = self.st.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = serde_json::Map::new();
        out.insert("version".into(), json!(st.version));
        out.insert("boot".into(), json!(self.boot));
        out.insert("full".into(), json!(false));
        for (k, v) in &st.part_ver {
            if *v <= since || k == "mini_tasks" {
                continue;
            }
            let value = match k.strip_prefix("mini_") {
                Some(sub) => st.last["mini"][sub].clone(),
                None => st.last[k.as_str()].clone(),
            };
            out.insert(k.clone(), value);
        }
        let put: Vec<Value> = st.last["mini"]["tasks"]
            .as_array()
            .map(|ts| {
                ts.iter()
                    .filter(|t| {
                        t["id"]
                            .as_str()
                            .and_then(|id| st.task_ver.get(id))
                            .is_some_and(|v| *v > since)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let order_changed = st.order.1 > since;
        if !put.is_empty() || order_changed {
            let mut t = json!({ "put": put });
            if order_changed {
                t["order"] = json!(st.order.0);
            }
            out.insert("mini_tasks".into(), t);
        }
        Value::Object(out)
    }

    /// The state when it is newer than `since`, waiting up to `wait` seconds. With `parts` (the
    /// Mac since 2026-11-30): only what changed since `since`, or the whole state
    /// marked `full` when `since` is not of this process (`boot`).
    async fn wait_parts(
        &self,
        since: Option<u64>,
        boot: Option<u64>,
        wait: u64,
        gather: u64,
    ) -> Value {
        let since = since.filter(|_| boot == Some(self.boot));
        let s = self.wait_state(since, wait, gather).await;
        match since {
            Some(x) if s["version"].as_u64().is_some_and(|v| v >= x) => self.parts_since(x),
            _ => {
                let mut s = s;
                s["boot"] = json!(self.boot);
                s["full"] = json!(true);
                s
            }
        }
    }

    /// What waits on the person now: the open cards, the windows waiting in their own dialogs.
    fn asks(&self) -> (Vec<String>, usize) {
        self.core.read(|e| {
            let l = e.ledger();
            let open = l.cards().iter().filter(|c| c.state == CardState::Open);
            (
                open.map(|c| c.card.id.clone()).collect(),
                l.tasks()
                    .iter()
                    .filter(|t| t.task.in_window.is_some())
                    .count(),
            )
        })
    }

    /// The state's version when nothing it is made from changed since it was made.
    fn still(&self) -> Option<u64> {
        let st = self.st.lock().unwrap_or_else(|e| e.into_inner());
        (st.made_from.as_ref() == Some(&self.made_from(&st, self.core.now()))).then_some(st.version)
    }

    /// The state when it is newer than `since`, waiting up to `wait` seconds.
    async fn wait_state(&self, since: Option<u64>, wait: u64, gather: u64) -> Value {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
        loop {
            let core_changed = self.core.changes().notified();
            let ui_changed = self.changed.notified();
            tokio::pin!(core_changed, ui_changed);
            core_changed.as_mut().enable();
            ui_changed.as_mut().enable();
            let late = tokio::time::Instant::now() >= deadline;
            // Made again only when something it is made from changed (2026-12-04: the whole of it, 2 MB,
            // was copied every second to see that its version was the same).
            let known = self.still();
            if late || since.is_none() || known.is_none_or(|v| since.is_some_and(|x| v > x)) {
                let s = self.state();
                let v = s["version"].as_u64().unwrap_or(0);
                if late || since.is_none_or(|x| v > x) {
                    return s;
                }
            }
            // Windows at work change something several times a second: the next look takes them
            // together. What the person does here is answered at once.
            let soon = tokio::time::sleep(Duration::from_millis(gather));
            tokio::pin!(soon);
            let asks = self.asks();
            // Pairing changes do not wake the core: look again every second as well.
            tokio::select! {
                _ = &mut core_changed => {
                    while self.asks() == asks {
                        tokio::select! {
                            _ = &mut soon => break,
                            _ = &mut ui_changed => break,
                            _ = self.core.changes().notified() => {}
                        }
                    }
                }
                _ = &mut ui_changed => {}
                _ = tokio::time::sleep(Duration::from_secs(1)) => {}
                _ = tokio::time::sleep_until(deadline) => {}
            }
        }
    }

    /// What settings › about › export writes: no content, only shapes and versions.
    fn diagnostics(&self) -> Value {
        let (snap, relay) = (self.core.read(|e| e.ledger().snapshot()), self.core.relay());
        let (prefs, versions) = self.core.read(|e| (e.prefs().clone(), e.versions()));
        let windows = self.core.read(|e| e.ledger().windows().len());
        json!({
            "kind": "couchship-diagnostics",
            "core_version": VERSION,
            "claude_version": versions.0,
            "plugin_version": versions.1,
            "plugin_bundled": versions.2,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "relay_up": relay.0,
            "counts": { "tasks": snap.tasks.len(), "cards": snap.cards.len(), "windows": windows },
            "settings": {
                "notifications": prefs.notifications, "daily": prefs.daily, "retention_days": prefs.retention_days,
                "keep_awake": crate::presence::KEEP_AWAKE.load(Relaxed),
                "presence_quiet": crate::presence::QUIET_WHEN_PRESENT.load(Relaxed),
            },
            "paired": self.pairing.as_ref().is_some_and(|p| p.state().self_id.is_some() && !p.without_phone()),
            "at": pocketpane_ledger::iso(self.core.now()),
        })
    }

    /// Uninstall: the plugin, the fallback hook and the settings as before (the installer), then
    /// this computer out of the account, then this computer's data and keys. Each step's result is
    /// in `settings.uninstall` as it goes; a step that fails stops it there. Taking the login item
    /// away and moving the app to the Trash are the app's.
    async fn uninstall(&self) -> Value {
        let set = |v: Value| {
            self.st.lock().unwrap_or_else(|e| e.into_inner()).uninstall = v;
            self.poke();
        };
        run_uninstall(self.pairing.as_ref(), Some(&self.core), &set).await
    }

    /// The words of a new task, with the files picked beside them (`files`: paths on this Mac) put
    /// into the project's inbox and named in the words; without files, the words as they are. `Err`
    /// is the answer to give: the file that could not be taken (`file`), and why.
    fn with_files(&self, a: &Value, project: &str, words: &str) -> Result<Value, Value> {
        let files: Vec<std::path::PathBuf> = a["files"]
            .as_array()
            .map(|f| {
                f.iter()
                    .filter_map(|p| p.as_str())
                    .map(Into::into)
                    .collect()
            })
            .unwrap_or_default();
        if files.is_empty() {
            return Ok(a[words].clone());
        }
        let id = a[project].as_str().unwrap_or_default();
        let dir = self.core.read(|e| e.project_dir(id));
        let Some(dir) = dir.filter(|d| std::path::Path::new(d).is_dir()) else {
            return Err(json!({ "ok": false, "error": "no_folder" }));
        };
        let text = a[words].as_str().unwrap_or_default();
        crate::inbox::words_with_files(std::path::Path::new(&dir), text, &files)
            .map(Value::from)
            .map_err(|(file, why)| json!({ "ok": false, "error": why, "file": file }))
    }

    /// Words said to a task with the pictures and files picked, pasted or dropped beside them: each
    /// is copied into the task's inbox, then all of it goes to the window as one message. A file
    /// that cannot be taken: nothing is said, and which one.
    async fn say_with_files(&self, a: &Value) -> Value {
        let no = |e: &str| json!({ "ok": false, "error": e });
        let task = a["task_id"].as_str().unwrap_or_default().to_string();
        let words = a["text"].as_str().unwrap_or_default().to_string();
        let files: Vec<std::path::PathBuf> = a["files"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p.as_str())
            .map(Into::into)
            .collect();
        let dir = if cfg!(debug_assertions) && a["dir_for_test"].is_string() {
            a["dir_for_test"].as_str().map(String::from)
        } else {
            self.core.read(|e| e.task_dir(&task))
        };
        let Some(dir) = dir.filter(|d| std::path::Path::new(d).is_dir()) else {
            return no("no_folder");
        };
        let took = tokio::task::spawn_blocking(move || {
            let project = std::path::Path::new(&dir);
            files
                .iter()
                .map(|f| take_file(project, f))
                .collect::<Result<Vec<_>, Value>>()
        })
        .await;
        let got = match took {
            Ok(Ok(got)) => got,
            Ok(Err(e)) => return e,
            Err(_) => return no("failed"),
        };
        use crate::engine::SayHow;
        let how = match a["type"].as_str() {
            Some("fork") => SayHow::Fork,
            _ if a["resume"] == json!(true) => SayHow::Resume,
            _ => SayHow::Say,
        };
        let now = self.core.now();
        match self
            .core
            .step(|e| e.ui_say_files(&task, &words, got, how, now))
        {
            Ok(id) => json!({ "ok": true, "msg_id": id }),
            Err(_) => no("store"),
        }
    }

    async fn action(&self, a: &Value) -> Value {
        self.act(a).await
    }
}

/// One file put in on the Mac: copied into `project`'s inbox, a picture kept for the conversation
/// too (one that cannot be kept shows by its name). `Err`: the answer to give, with the file's name.
fn take_file(
    project: &std::path::Path,
    from: &std::path::Path,
) -> Result<crate::engine::GotFile, Value> {
    let name = from
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let refused = |e: String| json!({ "ok": false, "error": e, "file": name });
    let (rel, size) = crate::inbox::copy_in(project, from).map_err(refused)?;
    let msg_id = new_msg_id().map_err(|_| refused("failed".into()))?;
    let whole = project.join(&rel);
    let mut mime = crate::inbox::mime_of(&name);
    if mime.starts_with("image/") {
        let id = crate::engine::image_id_for(&msg_id);
        let kept = std::fs::read(&whole).is_ok_and(|b| crate::images::save(&id, mime, &b).is_ok());
        if !kept {
            mime = "application/octet-stream";
        }
    }
    Ok(crate::engine::GotFile {
        file_id: String::new(),
        file: pocketpane_protocol::sync::SentFile {
            name,
            mime: mime.into(),
            size: Some(size),
        },
        path: Some(whole.to_string_lossy().into_owned()),
        msg_id,
        phone: crate::engine::UI.into(),
        frames: vec![],
    })
}

/// Uninstall's steps, shared by the full UI socket and the one before pairing; `set` sees the
/// progress after each step.
async fn run_uninstall(
    pairing: Option<&Pairing>,
    core: Option<&Arc<Core>>,
    set: &(dyn Fn(Value) + Sync),
) -> Value {
    {
        let mut steps: Vec<Value> = vec![];
        set(json!({ "state": "running", "steps": steps }));
        let stop = |steps: &Vec<Value>| json!({ "state": "stopped", "steps": steps });
        if let Some(i) = crate::install::INSTALLER.get() {
            let r = i.uninstall().await;
            let inst: Vec<Value> = r["steps"].as_array().cloned().unwrap_or_default();
            let failed = |names: &[&str]| {
                inst.iter()
                    .filter(|x| names.contains(&x["step"].as_str().unwrap_or("")))
                    .find(|x| x["ok"] != true)
                    .map(|x| x["error"].as_str().unwrap_or("failed").to_string())
            };
            for (name, parts) in [
                ("plugin", &["plugin", "marketplace", "cache"][..]),
                ("hook", &["settings"][..]),
                ("settings", &["settings"][..]),
            ] {
                match failed(parts) {
                    None => steps.push(json!({ "step": name, "ok": true })),
                    Some(e) => {
                        steps.push(json!({ "step": name, "ok": false, "error": e }));
                        let v = stop(&steps);
                        set(v.clone());
                        return json!({ "ok": false, "result": v });
                    }
                }
                // The hook and the settings are one installer step: both rows turn done together.
                if name != "hook" {
                    set(json!({ "state": "running", "steps": steps }));
                }
            }
        } else {
            for name in ["plugin", "hook", "settings"] {
                steps.push(json!({ "step": name, "ok": true, "skipped": true }));
            }
        }
        // Out of the account: the server must say so, else stop here (Uninstall4). A computer never
        // put in an account (used without a phone, or uninstalled before pairing) has nothing to
        // leave (it stopped here on an unreachable server).
        let in_account = pairing.is_some_and(|p| p.in_account());
        let r = match pairing {
            Some(p) if in_account => p.leave_for_uninstall().await,
            _ => Ok(()),
        };
        match r {
            Ok(()) if !in_account => {
                steps.push(json!({ "step": "account", "ok": true, "skipped": true }))
            }
            Ok(()) => steps.push(json!({ "step": "account", "ok": true })),
            Err(e) => {
                steps.push(json!({ "step": "account", "ok": false, "error": e }));
                let v = stop(&steps);
                set(v.clone());
                return json!({ "ok": false, "result": v });
            }
        }
        set(json!({ "state": "running", "steps": steps }));
        let r = match crate::install::DATA_DIR.get() {
            Some(d) => crate::install::wipe_data(d),
            None => Ok(()),
        };
        match r {
            Ok(()) => steps.push(json!({ "step": "data", "ok": true })),
            Err(e) => {
                steps.push(json!({ "step": "data", "ok": false, "error": e }));
                let v = stop(&steps);
                set(v.clone());
                return json!({ "ok": false, "result": v });
            }
        }
        let v = json!({ "state": "done", "steps": steps });
        set(v.clone());
        // The data is gone: the core stops once the answer is out.
        if crate::install::DATA_DIR.get().is_some() {
            quit_soon(core);
        }
        json!({ "ok": true, "result": v })
    }
}

impl Ui {
    async fn act(&self, a: &Value) -> Value {
        let t = a["type"].as_str().unwrap_or("");
        let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
        let ok = |b: bool, why: &str| {
            if b {
                json!({ "ok": true })
            } else {
                json!({ "ok": false, "error": why })
            }
        };
        let now = self.core.now();
        match t {
            "answerCard" => {
                let reason = a["reason"].as_str().map(String::from);
                let id = s("card_id");
                let done = self
                    .core
                    .step(|e| e.ui_answer(&id, &s("choice"), reason, now))
                    .unwrap_or(false);
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                // Clicked again while on its way ("not sent, click again"): the same answer, once.
                let again = !done && st.answered.contains_key(&id);
                if done || again {
                    st.answered.insert(id, now);
                }
                drop(st);
                self.poke();
                ok(done || again, "not_answerable")
            }
            // "Later" on a card, or back (`card.later`).
            "cardLater" => {
                let m = FromPhone::read(json!({ "type": "card.later", "card_id": a["card_id"],
                    "later": a["later"] }));
                let Ok(m) = m else {
                    return ok(false, "bad_request");
                };
                let done = self.core.step(|e| e.ui_act(m, now)).is_ok();
                self.poke();
                ok(done, "store")
            }
            // "Ignore" on a card put off, or the undo (`card.ignore`).
            "cardIgnore" => {
                let m = FromPhone::read(json!({ "type": "card.ignore", "card_id": a["card_id"],
                    "ignored": a["ignored"] }));
                let Ok(m) = m else {
                    return ok(false, "bad_request");
                };
                let done = self.core.step(|e| e.ui_act(m, now)).is_ok();
                self.poke();
                ok(done, "store")
            }
            "setAside" => {
                let id = s("card_id");
                let done = self
                    .core
                    .step(|e| e.ui_set_aside(&id, now))
                    .unwrap_or(false);
                self.poke();
                ok(done, "not_open")
            }
            "notified" => {
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                ok(st.notify.remove(&s("id")).is_some(), "unknown_notification")
            }
            // The "Waiting for you in the window" card's buttons (`task.window`).
            "windowAct" => {
                let m = FromPhone::read(json!({ "type": "task.window", "task_id": a["task_id"],
                    "action": a["action"], "card_id": a["card_id"], "choice": a["choice"],
                    "reason": a["reason"] }));
                let Ok(m) = m else {
                    return ok(false, "bad_request");
                };
                match self.core.step(|e| e.ui_act(m, now)) {
                    Ok(id) => json!({ "ok": true, "msg_id": id }),
                    Err(_) => ok(false, "store"),
                }
            }
            // One piece of the work a task left running, told in full: answered at once, for the
            // Mac's page of it.
            "backgroundDetail" => {
                let (task, bg) = (s("task_id"), s("bg_id"));
                match self.core.read(|e| e.background_detail(&task, &bg)) {
                    Some(m) => json!({ "ok": true, "detail": m }),
                    None => ok(false, "gone"),
                }
            }
            // One piece of the work a task left running.
            "stopBackground" => match FromPhone::read(
                json!({ "type": "task.background.stop", "task_id": a["task_id"], "bg_id": a["bg_id"] }),
            ) {
                Ok(m) => match self.core.step(|e| e.ui_act(m, now)) {
                    Ok(id) => json!({ "ok": true, "msg_id": id }),
                    Err(_) => ok(false, "store"),
                },
                Err(_) => ok(false, "bad_request"),
            },
            // A one-line command from Claude's reply, run in the task's window: as the phone's
            // `task.run`.
            "run" => match FromPhone::read(
                json!({ "type": "task.run", "task_id": a["task_id"], "command": a["command"] }),
            ) {
                Ok(m) => match self.core.step(|e| e.ui_act(m, now)) {
                    Ok(id) => json!({ "ok": true, "msg_id": id }),
                    Err(_) => ok(false, "store"),
                },
                Err(_) => ok(false, "bad_request"),
            },
            "say" | "fork" if a["files"].as_array().is_some_and(|f| !f.is_empty()) => {
                self.say_with_files(a).await
            }
            "say" | "stop" | "newTask" => {
                let text = match self.with_files(a, "project_id", "text") {
                    Ok(v) => v,
                    Err(e) => return e,
                };
                let m = match t {
                    "say" => FromPhone::read(
                        json!({ "type": "task.say", "task_id": a["task_id"], "text": a["text"], "resume": a["resume"] }),
                    ),
                    "stop" => FromPhone::read(
                        json!({ "type": "task.stop", "task_id": a["task_id"], "say_msg_id": a["say_msg_id"] }),
                    ),
                    _ => FromPhone::read(
                        json!({ "type": "task.new", "project_id": a["project_id"], "text": text,
                        "tier": a["tier"], "mode": a["mode"], "worktree": a["worktree"], "plan_first": a["plan_first"],
                        "away_hours": a["away_hours"], "model": a["model"], "effort": a["effort"],
                        "agent": a["agent"], "chrome": a["chrome"] }),
                    ),
                };
                match m {
                    Ok(m) => match self.core.step(|e| e.ui_act(m, now)) {
                        Ok(id) => json!({ "ok": true, "msg_id": id }),
                        Err(_) => ok(false, "store"),
                    },
                    Err(_) => ok(false, "bad_request"),
                }
            }
            // "Choose another folder..." and "New folder..." on the new task page (B5): a folder picked or made on
            // the Mac becomes a project.
            "addProject" => {
                let path = s("path");
                let dir = std::path::Path::new(&path);
                if path.is_empty() || !dir.is_dir() {
                    return ok(false, "no_folder");
                }
                let (root, git, _) = crate::launcher::project_folder(&path);
                let done = self.core.step(|e| e.project_seen(&root, git, true, now));
                self.poke();
                // Its id, so the page picks it (a worktree picked goes by its repository).
                match done {
                    Ok(()) => json!({ "ok": true, "project_id": crate::engine::project_id(&root) }),
                    Err(_) => ok(false, "store"),
                }
            }
            // 「+」 in the task detail (B4): a file from this Mac into the project's inbox, then
            // the window is told, as a phone's file is.
            "attachFile" => {
                let task = s("task_id");
                let dir = if cfg!(debug_assertions) && a["dir_for_test"].is_string() {
                    Some(s("dir_for_test"))
                } else {
                    self.core.read(|e| e.task_dir(&task))
                };
                let Some(dir) = dir.filter(|d| std::path::Path::new(d).is_dir()) else {
                    return ok(false, "no_folder");
                };
                let from = std::path::PathBuf::from(s("path"));
                match crate::inbox::copy_in(std::path::Path::new(&dir), &from) {
                    Ok((path, size)) => {
                        let text = crate::inbox::tell_window_local(&path, size);
                        match FromPhone::read(
                            json!({ "type": "task.say", "task_id": task, "text": text }),
                        ) {
                            Ok(m) => match self.core.step(|e| e.ui_act(m, now)) {
                                Ok(id) => json!({ "ok": true, "msg_id": id, "path": path }),
                                Err(_) => ok(false, "store"),
                            },
                            Err(_) => ok(false, "bad_request"),
                        }
                    }
                    Err(e) => json!({ "ok": false, "error": e }),
                }
            }
            // The today, auto-allow and log pages (B8): the data comes with the state.
            "requestToday" | "requestAuto" | "requestLog" => {
                let page = match t {
                    "requestToday" => "today",
                    "requestAuto" => "auto",
                    _ => "log",
                };
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                // Already on that page: what it holds stays (the log page's task on its right,
                // asked for by the same refresh; wiping it left that side blank).
                // `only`: the records of one kind ("What the clone did"), as many of those as of all.
                let only = if page == "log" {
                    a["only"].clone()
                } else {
                    Value::Null
                };
                if st.main["page"] != page || st.main["only"] != only {
                    st.main = json!({ "page": page });
                    if only.is_string() {
                        st.main["only"] = only;
                    }
                }
                st.usage = None;
                drop(st);
                self.poke();
                ok(true, "")
            }
            // Auto-allow changes and a suggestion's buttons, as the phones send them; the outcome
            // comes back at once (the result is made in the same step). A habit deleted in
            // settings.
            "habitRemove" => {
                let id = s("habit_id");
                let done = self.core.step(|e| e.remove_habit(&id)).unwrap_or(false);
                ok(done, if done { "" } else { "unknown_item" })
            }
            "autoSwitch" | "autoReadOnly" | "autoRuleAdd" | "autoRuleRemove" | "dailyAction" => {
                let start_text = match self.with_files(a, "project_key", "start_text") {
                    Ok(v) => v,
                    Err(e) => return e,
                };
                let m = match t {
                    "autoSwitch" => {
                        FromPhone::read(json!({ "type": "auto.switch", "enabled": a["enabled"] }))
                    }
                    "autoReadOnly" => FromPhone::read(
                        json!({ "type": "auto.read_only", "enabled": a["enabled"] }),
                    ),
                    "autoRuleAdd" => FromPhone::read(
                        json!({ "type": "auto.rule.add", "project_id": a["project_id"],
                        "kind": a["kind"], "pattern": a["pattern"] }),
                    ),
                    "autoRuleRemove" => FromPhone::read(
                        json!({ "type": "auto.rule.revoke", "rule_id": a["rule_id"] }),
                    ),
                    // The new task page brings its own id to find its result by.
                    _ => FromPhone::read(json!({ "type": "daily.action",
                        "action_id": a["action_id"].as_str().filter(|x| !x.is_empty()).map_or_else(|| format!("ui_{now}"), String::from),
                        "batch_id": a["batch_id"], "item_id": a["item_id"], "stable_key": a["stable_key"],
                        "action": a["action"], "start_text": start_text, "project_key": a["project_key"], "task": a["task"],
                        "reason": a["reason"], "note": a["note"] })),
                };
                let Ok(m) = m else {
                    return ok(false, "bad_request");
                };
                match self.core.step(|e| {
                    let id = e.ui_act(m, now);
                    let r = e
                        .ui_results(now)
                        .into_iter()
                        .rev()
                        .find(|x| x["req_msg_id"] == id.as_str());
                    (id, r)
                }) {
                    Ok((id, r)) => {
                        let outcome = r
                            .as_ref()
                            .and_then(|x| x["outcome"].as_str())
                            .unwrap_or("applied")
                            .to_string();
                        let mut out = json!({ "ok": outcome == "applied", "msg_id": id });
                        if outcome != "applied" {
                            out["error"] = json!(outcome);
                        }
                        if let Some(rule) = r
                            .as_ref()
                            .and_then(|x| x.get("rule"))
                            .filter(|x| !x.is_null())
                        {
                            out["rule"] = rule.clone();
                            out["rule_label"] =
                                json!(crate::auto::base_label(rule.as_str().unwrap_or("")));
                        }
                        out
                    }
                    Err(_) => ok(false, "store"),
                }
            }
            // The permission tier of a task (`task.tier`), and "Continue in a new copy" (`task.fork`), as
            // the phones send them.
            "setTier" | "fork" | "verify" | "setModel" | "hideTask" | "archiveProject"
            | "seenTask" | "seenAll" | "pinTask" => {
                let m = match t {
                    // Looked at: one task's blue dot goes, or every task's (`task.seen`).
                    "seenTask" => {
                        FromPhone::read(json!({ "type": "task.seen", "task_id": a["task_id"] }))
                    }
                    "seenAll" => FromPhone::read(json!({ "type": "task.seen", "all": true })),
                    // To the top of the task list, or back (`task.pin`).
                    "pinTask" => FromPhone::read(
                        json!({ "type": "task.pin", "task_id": a["task_id"], "pinned": a["pinned"] }),
                    ),
                    // Out of the lists, or back (`task.hide`, only hides it from the lists).
                    "hideTask" => FromPhone::read(
                        json!({ "type": "task.hide", "task_id": a["task_id"], "hidden": a["hidden"] }),
                    ),
                    // A whole project out of the lists, or back (`project.archive`, 2026-12-03).
                    "archiveProject" => FromPhone::read(
                        json!({ "type": "project.archive", "project": a["project"], "archived": a["archived"] }),
                    ),
                    "setModel" => {
                        FromPhone::read(json!({ "type": "task.model", "task_id": a["task_id"],
                        "model": a["model"], "effort": a["effort"] }))
                    }
                    "setTier" => {
                        FromPhone::read(json!({ "type": "task.tier", "task_id": a["task_id"],
                        "tier": a["tier"], "mode": a["mode"], "away_hours": a["away_hours"] }))
                    }
                    "fork" => FromPhone::read(
                        json!({ "type": "task.fork", "task_id": a["task_id"], "text": a["text"] }),
                    ),
                    _ => FromPhone::read(
                        json!({ "type": "task.verify", "task_id": a["task_id"], "undo": a["undo"] }),
                    ),
                };
                match m {
                    Ok(m) => match self.core.step(|e| e.ui_act(m, now)) {
                        Ok(id) => json!({ "ok": true, "msg_id": id }),
                        Err(_) => ok(false, "store"),
                    },
                    Err(_) => ok(false, "bad_request"),
                }
            }
            "requestDetail" => {
                // The task page: its detail (kept fresh in `state`) and its changes (`task.diff`
                // read now, the same reader the phones get).
                let task = s("task_id");
                // A task CouchShip has no conversation of: read from Claude Code's own record,
                // shown when it is in.
                let now = self.core.now();
                let _ = self.core.step(|e| {
                    e.viewing(Some(&task));
                    e.ask_past(&task, now);
                });
                let d = self.core.read(|e| e.task_detail(&task));
                let dir = self.core.read(|e| e.task_dir(&task));
                let diff = match dir {
                    Some(dir) => {
                        // Only the task's own files, as on its card: what its folder had before is
                        // left out before the list is cut to 200.
                        let had = self.core.read(|e| e.had_of(&task));
                        let r = tokio::task::spawn_blocking(move || {
                            crate::diffread::read_own(std::path::Path::new(&dir), had.as_ref())
                        })
                        .await
                        .unwrap_or_else(|_| Err("failed".into()));
                        match r {
                            Ok((files, 0)) => json!({ "task_id": task, "files": files }),
                            Ok((files, more)) => {
                                json!({ "task_id": task, "files": files, "more": more })
                            }
                            Err(e) => json!({ "task_id": task, "files": [], "error": e }),
                        }
                    }
                    None => json!({ "task_id": task, "files": [], "error": "no_folder" }),
                };
                // Names and counts on the page; the lines kept aside until "View changes", or sent
                // again when that page was already open on this task.
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                let open = st.main["task_id"] == task.as_str() && st.main["diff"]["lines"] == true;
                let mut shown = diff.clone();
                if open {
                    shown["lines"] = json!(true);
                } else {
                    strip_hunks(&mut shown);
                }
                st.diff_lines = Some((task.clone(), diff.to_string()));
                // The page the task is shown on: "Tasks", or the log page's right side (asking for
                // the task there turned the page into "Tasks", the log page saw no records of its
                // own and stayed empty for good).
                if a["page"] == "log" {
                    let items = st.main["items"].clone();
                    st.main = json!({ "page": "log", "items": items, "task_id": task, "detail": d, "diff": shown });
                } else {
                    st.main =
                        json!({ "page": "task", "task_id": task, "detail": d, "diff": shown });
                }
                drop(st);
                self.poke();
                ok(true, "")
            }
            // "View changes" opened: the task page's changes with every line.
            "requestDiffLines" => {
                let task = s("task_id");
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                let full = st
                    .diff_lines
                    .as_ref()
                    .filter(|(t, _)| *t == task && st.main["task_id"] == task.as_str())
                    .and_then(|(_, j)| serde_json::from_str::<Value>(j).ok());
                match full {
                    Some(mut d) => {
                        d["lines"] = json!(true);
                        st.main["diff"] = d;
                        drop(st);
                        self.poke();
                        ok(true, "")
                    }
                    None => ok(false, "not_open"),
                }
            }
            "requestUsage" => {
                // `day` (the Mac's today with its 24 hours), `week`, `month`, or one task: the same
                // numbers the phones get (main).
                let ask = crate::usage::Ask {
                    range: a["range"].as_str().unwrap_or("week").to_string(),
                    task_id: a["task_id"].as_str().map(String::from),
                };
                let u = self.core.read(|e| e.usage_report(&ask, now));
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                st.main = json!({ "page": "usage", "range": ask.range, "task_id": ask.task_id, "usage": u,
                    "periods": self.periods(now) });
                st.usage = Some((ask, now));
                drop(st);
                self.poke();
                ok(true, "")
            }
            "setQuotaAlert" => {
                let on = a["on"].as_bool().unwrap_or(true);
                ok(self.core.step(|e| e.set_quota_alert(on)).is_ok(), "store")
            }
            // The main window closed: its page's data goes, the task detail and its changes (up to
            // 20 000 lines) included, kept here and sent in every state while nobody could see
            // them.
            "closeMain" => {
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                st.main = json!({});
                st.usage = None;
                drop(st);
                let _ = self.core.step(|e| e.viewing(None));
                self.poke();
                ok(true, "")
            }
            // A window of the app is seen again: the state being waited for is answered now.
            "look" => ok(true, ""),
            "openMain" => {
                let mut st = self.st.lock().unwrap_or_else(|e| e.into_inner());
                // Already on that page (the page's own ask, e.g. `requestUsage`, may land first, or
                // the main window was open there): its data stays. Wiping it left the usage page
                // empty while the mini window showed today's numbers (2026-11-25).
                let task = a["task_id"].as_str().map(String::from);
                let same = st.main["page"] == a["page"]
                    && st.main["task_id"].as_str().map(String::from) == task;
                if !same {
                    st.main = json!({ "page": a["page"], "task_id": a["task_id"] });
                    st.usage = None;
                }
                drop(st);
                let viewed = task.filter(|_| a["page"] == "task");
                let _ = self.core.step(|e| e.viewing(viewed.as_deref()));
                ok(true, "")
            }
            // Into Claude Code and out again (C21).
            "installPlan" => match crate::install::INSTALLER.get() {
                Some(i) => json!({ "ok": true, "result": i.plan() }),
                None => ok(false, "no_installer"),
            },
            "installClaude" => match crate::install::INSTALLER.get() {
                Some(i) => {
                    let r = i.install().await;
                    json!({ "ok": r["ok"], "result": r })
                }
                None => ok(false, "no_installer"),
            },
            // Waking it and trying it out (C5d).
            t if crate::clone::interview::is_mine(t) => crate::clone::interview::from_ui(a).await,
            t if crate::clone::act::is_mine(t) => crate::clone::act::from_ui(a).await,
            t if crate::people::desk::is_mine(t) => {
                let out = crate::people::desk::from_ui(a).await;
                self.poke();
                out
            }
            "uninstall" => self.uninstall().await,
            "setNotifications" | "setPinned" | "setLaunchAtLogin" => {
                let on = a["on"].as_bool().unwrap_or(true);
                let r = self.core.step(|e| {
                    e.set_prefs(|p| match t {
                        "setNotifications" => p.notifications = on,
                        "setPinned" => p.pinned = on,
                        _ => p.launch_at_login = on,
                    })
                });
                ok(r.is_ok(), "store")
            }
            "setHotkey" => {
                let key = a["key"]
                    .as_str()
                    .filter(|k| !k.is_empty())
                    .map(String::from);
                ok(
                    self.core.step(|e| e.set_prefs(|p| p.hotkey = key)).is_ok(),
                    "store",
                )
            }
            // "Think again" on the Mac's "Today": the daily job runs now and adds only new ones, on
            // top. Off: refused, the page offers to turn it on first.
            "dailyAgain" => {
                if !self.core.read(|e| e.prefs().daily) {
                    return ok(false, "off");
                }
                // The phones show "Thinking" too; already thinking: that one goes on.
                let now = self.core.now();
                if self.core.step(|e| e.again_started(now)).unwrap_or(false) {
                    crate::daily::AGAIN.store(true, std::sync::atomic::Ordering::SeqCst);
                    crate::daily::KICK.notify_one();
                }
                ok(true, "")
            }
            "setDaily" => {
                let on = a["on"].as_bool().unwrap_or(false);
                let time = a["time"].as_str().map(String::from);
                if time
                    .as_deref()
                    .is_some_and(|t| !crate::prefs::valid_time(t))
                {
                    return ok(false, "bad_time");
                }
                // "Keep 30 days of records and turn on": records kept again in the same step.
                let days = a["records_days"].as_u64().map(|d| d as u32);
                if days.is_some_and(|d| d == 0 || !crate::prefs::RETENTION_CHOICES.contains(&d)) {
                    return ok(false, "bad_days");
                }
                // No records kept, nothing to suggest from.
                if on && days.is_none() && self.core.read(|e| e.prefs().retention_days == 0) {
                    return ok(false, "records_off");
                }
                let was_on = self.core.read(|e| e.prefs().daily);
                let r = self.core.step(|e| {
                    e.set_prefs(|p| {
                        p.daily = on;
                        if let Some(t) = time {
                            p.daily_time = t;
                        }
                        if let Some(d) = days {
                            p.retention_days = d;
                        }
                    })
                });
                // Just turned on: the first batch now, not at the set time. A new install has them
                // on already: "Start using" with the switch left on says `first`, and the first batch
                // comes now too.
                let first = a["first"].as_bool() == Some(true);
                if r.is_ok() && on && (!was_on || first) {
                    // The phones and the Mac show "Thinking" until it comes.
                    let _ = self.core.step(|e| e.again_started(now));
                    crate::daily::KICK.notify_one();
                } else if r.is_ok() && on != was_on {
                    // Turned off: the phones show "Turn on daily suggestions" at once.
                    let _ = self.core.step(|e| e.daily_told(now));
                }
                ok(r.is_ok(), "store")
            }
            "setRetentionDays" => {
                let d = a["days"].as_u64().unwrap_or(0) as u32;
                if !crate::prefs::RETENTION_CHOICES.contains(&d) {
                    return ok(false, "bad_days");
                }
                let r = self.core.step(|e| {
                    e.set_prefs(|p| {
                        p.retention_days = d;
                        // "Don't record": the daily suggestions have nothing to read.
                        if d == 0 {
                            p.daily = false;
                        }
                    });
                    e.prune_records(now);
                });
                ok(r.is_ok(), "store")
            }
            "clearWorkRecords" => ok(self.core.step(|e| e.clear_records()).is_ok(), "store"),
            "exportDiagnostics" => {
                // Versions, settings and counts only: never commands, conversation or code.
                let path = s("path");
                if path.is_empty() {
                    return ok(false, "no_path");
                }
                let diag = self.diagnostics();
                let text = serde_json::to_string_pretty(&diag).unwrap_or_default();
                ok(std::fs::write(&path, text).is_ok(), "write")
            }
            // Before the app replaces itself (Sparkle): what is on its way is written to the
            // store already (every step saves), so nothing is lost when the core restarts.
            "prepareUpdate" => ok(self.core.step(|_| ()).is_ok(), "store"),
            // "Quit CouchShip": the UI and the background both stop. "Look again" (no_claude):
            // look for `claude` now.
            "recheckClaude" => {
                let c = crate::launcher::CLAUDE_PATH
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()
                    .unwrap_or_else(|| "claude".into());
                crate::launcher::look_for_claude(&c).await;
                ok(true, "")
            }
            "quit" => {
                quit_soon(Some(&self.core));
                ok(true, "")
            }
            // Stopping to come back at once (a new version put in place): the windows waiting on
            // cards keep them for the next core (`away`, RESTART_BACK_MS), unlike "Quit".
            "restart" => {
                self.core.begin_restart();
                tokio::spawn(async {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    std::process::exit(0);
                });
                ok(true, "")
            }
            "setKeepAwake" => {
                let on = a["on"].as_bool().unwrap_or(true);
                crate::presence::KEEP_AWAKE.store(on, Relaxed);
                ok(
                    self.core
                        .step(|e| e.set_prefs(|p| p.keep_awake = Some(on)))
                        .is_ok(),
                    "store",
                )
            }
            "setHome" => {
                let home = a["home"]
                    .as_str()
                    .filter(|h| ["desktop", "terminal"].contains(h))
                    .map(String::from);
                ok(
                    self.core.step(|e| e.set_prefs(|p| p.home = home)).is_ok(),
                    "store",
                )
            }
            // The app starts moving a background window to the Claude desktop app: its session
            // ending meanwhile is that, not a closed window.
            "handingOver" => {
                let w = a["window"].as_str().unwrap_or_default().to_string();
                let now = self.core.now();
                ok(self.core.step(|e| e.handing_over(&w, now)).is_ok(), "store")
            }
            // The app moved a background window to the Claude desktop app, or could not.
            "handedOver" => {
                let w = a["window"].as_str().unwrap_or_default().to_string();
                let done = a["ok"].as_bool().unwrap_or(false);
                let now = self.core.now();
                ok(
                    self.core.step(|e| e.handed_over(&w, done, now)).is_ok(),
                    "store",
                )
            }
            // "Run" in a desktop app window: asked of Claude in words (on) or run word for word
            // (off, the default).
            "setRunDesktopAsWords" => {
                let on = a["on"].as_bool().unwrap_or(false);
                ok(
                    self.core
                        .step(|e| e.set_prefs(|p| p.run_desktop_as_words = on))
                        .is_ok(),
                    "store",
                )
            }
            "setPresenceQuiet" => {
                let on = a["on"].as_bool().unwrap_or(true);
                crate::presence::QUIET_WHEN_PRESENT.store(on, Relaxed);
                ok(
                    self.core
                        .step(|e| e.set_prefs(|p| p.presence_quiet = Some(on)))
                        .is_ok(),
                    "store",
                )
            }
            _ => match pairing_args(t, a) {
                // The first-open and devices actions, as the Node version's UI took them.
                Some(args) => match &self.pairing {
                    Some(p) => match crate::pairing::stdio::op(p, t, &args).await {
                        Ok(r) => {
                            // Removing and renaming a device on the Mac go in the activity log
                            // (`log`).
                            let kind = match t {
                                "removeDevice" => Some("remove_device"),
                                "renameDevice" => Some("rename"),
                                _ => None,
                            };
                            if let Some(kind) = kind {
                                let text =
                                    a["label"].as_str().or(a["id"].as_str()).map(String::from);
                                let now = self.core.now();
                                let _ = self
                                    .core
                                    .step(|e| e.log(crate::engine::UI, kind, None, text, now));
                            }
                            json!({ "ok": true, "result": r })
                        }
                        Err(e) => json!({ "ok": false, "error": e }),
                    },
                    None => ok(false, "not_paired"),
                },
                None => ok(false, "unknown_action"),
            },
        }
    }
}

/// The UI socket while this computer is not in an account yet (B3): no ledger, only the first-run
/// screens (APD0～APD4) and the pairing actions, the way [`serve`] gives them once paired. The
/// daemon stops it and starts [`serve`] on the same path when pairing is done.
pub async fn serve_setup(pairing: Pairing, listener: UnixListener) {
    let me = rustix::process::geteuid().as_raw();
    // The connections it took end with it (the daemon aborts this once in the account): a Mac or
    // client that kept one would else be answered with the first-run screens for good (j30 s30,
    // 2026-12-14). Its next request opens one to the full socket.
    let mut conns = tokio::task::JoinSet::new();
    loop {
        let stream = crate::plugins::accept(&listener).await;
        while conns.try_join_next().is_some() {}
        if !peer_allowed(stream.peer_cred().ok().map(|c| c.uid()), me) {
            continue;
        }
        let p = pairing.clone();
        conns.spawn(async move {
            let svc = hyper::service::service_fn(move |req| {
                let p = p.clone();
                async move { Ok::<_, std::convert::Infallible>(handle_setup(&p, req).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(hyper_util::rt::TokioIo::new(stream), svc)
                .await;
        });
    }
}

/// Exits a moment after the answer is out. Decisions plugins still wait on are answered `pass`
/// first: the windows ask as usual.
fn quit_soon(core: Option<&Arc<Core>>) {
    if let Some(c) = core {
        c.begin_quit();
    }
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        std::process::exit(0);
    });
}

/// The server wants a newer Mac app than this one (`min_app_version.mac`): `{ kind: "min_version",
/// min }`, the UI shows the whole-window "update" page (B9).
fn min_version_banner(st: &crate::pairing::service::State) -> Option<Value> {
    let min = st.server.min_mac.as_deref()?;
    crate::engine::version_newer(min, VERSION).then(|| json!({ "kind": "min_version", "min": min }))
}

fn setup_state(p: &Pairing) -> Value {
    let st = p.state();
    let ps = serde_json::to_value(&st).unwrap_or(Value::Null);
    let screen = if st.screen == "home" || st.screen == "local" {
        "mini".to_string()
    } else {
        st.screen.clone()
    };
    let mut banners: Vec<Value> = min_version_banner(&st).into_iter().collect();
    if st.account_disabled {
        banners.push(json!({ "kind": "account_disabled" }));
    }
    json!({
        "version": st.version,
        "screen": screen,
        "setup": ps,
        "mini": { "cards": [], "tasks": [], "computer": { "relay": { "up": !st.offline, "since": 0 } }, "daily": null },
        "main": null,
        "ask": ps["ask"],
        "settings": { "devices": ps["devices"], "require_approval": ps["requireApproval"] },
        "banners": banners,
        "notify": [],
        "badge": 0,
        "core_version": VERSION,
    })
}

async fn handle_setup(p: &Pairing, req: Request<Incoming>) -> Response<Full<Bytes>> {
    if let Some(v) = req.headers().get("x-couchship-version")
        && v.to_str().ok() != Some(VERSION)
    {
        return reply(StatusCode::CONFLICT, json!({ "error": "version_mismatch" }));
    }
    match (req.method().clone(), req.uri().path()) {
        (Method::GET, "/v1/state") => {
            let since: Option<u64> = query(&req, "since").and_then(|s| s.parse().ok());
            let wait: u64 = query(&req, "wait")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let deadline = tokio::time::Instant::now() + Duration::from_secs(wait.min(MAX_WAIT_S));
            loop {
                let v = setup_state(p);
                let n = v["version"].as_u64().unwrap_or(0);
                if since.is_none_or(|x| n > x) || tokio::time::Instant::now() >= deadline {
                    return reply(StatusCode::OK, v);
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
        (Method::POST, "/v1/action") => {
            let body = match Limited::new(req.into_body(), 64 * 1024).collect().await {
                Ok(b) => b.to_bytes(),
                Err(_) => {
                    return reply(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        json!({ "error": "too_large" }),
                    );
                }
            };
            let Ok(a) = serde_json::from_slice::<Value>(&body) else {
                return reply(StatusCode::BAD_REQUEST, json!({ "error": "bad_request" }));
            };
            let t = a["type"].as_str().unwrap_or("");
            // APD1: "Review changes" and "Install" are the real installer (C21) when the app has one.
            if let Some(i) = crate::install::INSTALLER.get() {
                match t {
                    "installPlan" => {
                        return reply(StatusCode::OK, json!({ "ok": true, "result": i.plan() }));
                    }
                    "install" => {
                        let r = i.install().await;
                        if r["ok"] == true {
                            // Installed: "Connect a phone now?" (APDA).
                            p.go_step(4).await;
                        }
                        return reply(StatusCode::OK, json!({ "ok": r["ok"], "result": r }));
                    }
                    _ => {}
                }
            }
            if t == "quit" {
                quit_soon(None);
                return reply(StatusCode::OK, json!({ "ok": true }));
            }
            // Installed at APD1 but never paired: uninstall works here too.
            if t == "uninstall" {
                return reply(StatusCode::OK, run_uninstall(Some(p), None, &|_| {}).await);
            }
            let r = match pairing_args(t, &a) {
                Some(args) => match crate::pairing::stdio::op(p, t, &args).await {
                    Ok(r) => json!({ "ok": true, "result": r }),
                    Err(e) => json!({ "ok": false, "error": e }),
                },
                None => json!({ "ok": false, "error": "not_paired" }),
            };
            reply(StatusCode::OK, r)
        }
        (Method::GET, "/v1/qr") => match p.state().code {
            Some(c) => Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "image/svg+xml")
                .body(Full::new(Bytes::from(c.svg)))
                .expect("a valid response"),
            None => reply(StatusCode::NOT_FOUND, json!({ "error": "no_code" })),
        },
        _ => reply(StatusCode::NOT_FOUND, json!({ "error": "not_found" })),
    }
}

/// The pairing actions and their arguments in order (as the Node version's `ui-server.ts` names the
/// fields).
fn pairing_args(t: &str, a: &Value) -> Option<Vec<Value>> {
    let f = |k: &str| a[k].clone();
    Some(match t {
        "recheckClaude" | "install" | "finishJoin" | "notMe" | "dismissNotice"
        | "removeFromNotice" | "refreshDevices" | "disconnect" | "relink" | "phoneLater"
        | "connectPhone" => vec![],
        "goStep" => vec![f("step")],
        "renameComputer" => vec![f("name")],
        "checkServer" | "useServer" => vec![f("url")],
        "toggleOther" => vec![f("phoneId"), f("checked")],
        "decide" => vec![f("allow")],
        "setRequireApproval" => vec![f("on")],
        "allowPhone" => vec![f("phoneId")],
        "renameDevice" => vec![f("id"), f("label")],
        "removeDevice" => vec![f("id")],
        _ => return None,
    })
}

/// The language the Mac told the clone it is in; none while there is no clone to ask.
fn clone_lang() -> Option<crate::clone::words::Lang> {
    let v = crate::clone::view().0?;
    crate::clone::words::Lang::of(v.1["lang"].as_str()?)
}

/// Commands already put in plain words, so a state built again does not read them again (the
/// auto-allow page lists up to 300). Emptied when it gets this big.
const EXPLAINED_MAX: usize = 2000;
static EXPLAINED: Mutex<Option<std::collections::HashMap<String, Value>>> = Mutex::new(None);

/// A command in plain words, the shape of a run-command card's `explain`: `{ impact, steps: [{ k,
/// x? }], more }`, `impact` `unknown` when it was not read. None for an empty command.
pub fn explain_of(command: &str) -> Option<Value> {
    if command.trim().is_empty() {
        return None;
    }
    let mut m = EXPLAINED.lock().unwrap_or_else(|e| e.into_inner());
    let m = m.get_or_insert_with(Default::default);
    if let Some(v) = m.get(command) {
        return Some(v.clone());
    }
    if m.len() >= EXPLAINED_MAX {
        m.clear();
    }
    let v = serde_json::to_value(pocketpane_ledger::explain::explain(command)).expect("json");
    m.insert(command.to_string(), v.clone());
    Some(v)
}

/// The tools an auto-allow item names instead of a command (`auto::describe`: `Edit <file>`).
const FILE_TOOLS: &[&str] = &[
    "Edit",
    "MultiEdit",
    "Write",
    "NotebookEdit",
    "Read",
    "Glob",
    "Grep",
    "WebFetch",
    "WebSearch",
];

/// Sets `v[key]` to the plain words of `command`, unless `v` has them already.
fn put_explain(v: &mut Value, key: &str, command: Option<&str>) {
    if v.get(key).is_some_and(|x| !x.is_null()) {
        return;
    }
    if let Some(e) = command.and_then(explain_of) {
        v[key] = e;
    }
}

/// The Mac pages show commands in plain words first and the command itself in grey
/// after: a task's running command (`mini.tasks[].running_explain`, beside `running`, which the UI
/// reads as strings), the task page's commands (`main.detail.commands[].explain`), the auto-allow
/// page's decisions (`main.auto.items[].explain`, commands only, not a file a tool changed) and the
/// person's rules (`main.auto.rules[].explain`). Only on the Mac's state: the phones' `tasks`,
/// `task.detail` and `auto.state` stay as they are. One already there is kept (the fake core's
/// scenarios).
pub fn with_explain(state: &mut Value) {
    if let Some(tasks) = state
        .pointer_mut("/mini/tasks")
        .and_then(Value::as_array_mut)
    {
        for t in tasks {
            let cmd = t
                .pointer("/running/command")
                .and_then(Value::as_str)
                .map(String::from);
            put_explain(t, "running_explain", cmd.as_deref());
        }
    }
    if let Some(list) = state
        .pointer_mut("/main/detail/commands")
        .and_then(Value::as_array_mut)
    {
        for c in list {
            let cmd = c.get("command").and_then(Value::as_str).map(String::from);
            put_explain(c, "explain", cmd.as_deref());
        }
    }
    if let Some(items) = state
        .pointer_mut("/main/auto/items")
        .and_then(Value::as_array_mut)
    {
        for i in items {
            let cmd = i
                .get("command")
                .and_then(Value::as_str)
                .filter(|c| {
                    let first = c.split_whitespace().next().unwrap_or("");
                    !FILE_TOOLS.contains(&first)
                })
                .map(String::from);
            put_explain(i, "explain", cmd.as_deref());
        }
    }
    if let Some(rules) = state
        .pointer_mut("/main/auto/rules")
        .and_then(Value::as_array_mut)
    {
        for r in rules {
            let p = r.get("pattern").and_then(Value::as_str).map(String::from);
            put_explain(r, "explain", p.as_deref());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::answer_here;
    use pocketpane_protocol::sync::Card;
    use serde_json::json;

    fn card(v: serde_json::Value) -> Card {
        let mut base = json!({"id": "c", "task_id": "t", "since": "2026-11-16T00:00:00.000Z"});
        base.as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    }

    /// A command up to 6 lines, a change up to 12, a single-choice question of 2 to 4 options, a
    /// merge: on the mini window; the rest in the main window.
    #[test]
    fn what_can_be_answered_on_the_mini_window() {
        let cmd = |n: usize| {
            card(
                json!({"kind": "permission", "tool": "bash", "choices": ["allow", "deny"],
            "command": vec!["echo"; n].join("\n")}),
            )
        };
        assert!(answer_here(&cmd(6)));
        assert!(!answer_here(&cmd(7)));
        let edit = |n: usize| {
            card(
                json!({"kind": "permission", "tool": "edit", "choices": ["allow", "deny"],
            "file": "a.rs", "diff": vec![json!({"op": "+", "text": "x"}); n]}),
            )
        };
        assert!(answer_here(&edit(12)));
        assert!(!answer_here(&edit(13)));
        let q = |n: usize| {
            card(json!({"kind": "question", "question": "?",
            "options": (0..n).map(|i| json!({"id": i.to_string(), "label": "o"})).collect::<Vec<_>>()}))
        };
        assert!(answer_here(&q(2)) && answer_here(&q(4)));
        assert!(!answer_here(&q(5)));
        assert!(answer_here(&card(
            json!({"kind": "merge", "choices": ["merge"]})
        )));
        assert!(!answer_here(&card(
            json!({"kind": "plan", "choices": ["approve", "reject"]})
        )));
    }

    /// The Mac gets when a task was started and whether its project publishes
    /// versions; what it does not read stays out.
    #[test]
    fn the_mac_gets_when_a_task_was_started_and_whether_it_goes_out() {
        let mut t = json!({"id": "t1", "busy": false, "started_at": "2026-12-04T06:20:00.000Z", "release_check": true,
            "turn_since": "2026-12-04T09:00:00.000Z", "windows": ["w1"], "last_command": "npm test"});
        super::slim_task(&mut t);
        assert_eq!(
            t,
            json!({"id": "t1", "started_at": "2026-12-04T06:20:00.000Z", "release_check": true,
                "turn_since": "2026-12-04T09:00:00.000Z", "last_command": ""})
        );
    }

    /// The Mac gets the blue dot and the pin while they are so; false, they are left out like every
    /// other switch that is off.
    #[test]
    fn the_mac_gets_unseen_and_pinned_when_true() {
        let mut t =
            json!({"id": "t1", "busy": false, "unseen": true, "pinned": true, "windows": ["w1"]});
        super::slim_task(&mut t);
        assert_eq!(t, json!({"id": "t1", "unseen": true, "pinned": true}));
        let mut t = json!({"id": "t1", "unseen": false, "pinned": false});
        super::slim_task(&mut t);
        assert_eq!(t, json!({"id": "t1"}));
    }

    /// The Mac's state carries the plain words of every command it shows, the card's shape; a file
    /// a tool changed and an empty command get none, one already there is kept, a command not read
    /// is `unknown`.
    #[test]
    fn commands_on_the_mac_pages_carry_their_plain_words() {
        let mut s = json!({
            "mini": { "tasks": [
                { "id": "t1", "running": { "command": "git push origin main", "since": "x" } },
                { "id": "t2" },
                { "id": "t3", "running": { "command": "npm test" },
                  "running_explain": { "impact": "read", "steps": [], "more": 0 } },
            ] },
            "main": {
                "detail": { "commands": [
                    { "command": "rm -rf build", "at": "x" },
                    { "command": "frobnicate --all", "at": "x" },
                    { "command": "  ", "at": "x" },
                ] },
                "auto": {
                    "items": [
                        { "id": "a_1", "command": "npm test" },
                        { "id": "a_2", "command": "Edit /work/couchship/src/a.rs" },
                    ],
                    "rules": [ { "id": "r_1", "pattern": "npm run build" } ],
                },
            },
        });
        super::with_explain(&mut s);
        let t = &s["mini"]["tasks"];
        assert_eq!(t[0]["running_explain"]["impact"], "remote", "{t}");
        assert_eq!(t[0]["running_explain"]["steps"][0]["k"], "git.push");
        assert_eq!(t[0]["running"]["command"], "git push origin main");
        assert!(t[1].get("running_explain").is_none());
        assert_eq!(t[2]["running_explain"]["impact"], "read", "kept");
        let c = &s["main"]["detail"]["commands"];
        assert_eq!(
            c[0]["explain"],
            json!({ "impact": "local", "steps": [{ "k": "deleteBuilt", "x": "build" }], "more": 0 })
        );
        assert_eq!(c[1]["explain"]["impact"], "unknown");
        assert!(c[2].get("explain").is_none());
        let a = &s["main"]["auto"];
        assert_eq!(a["items"][0]["explain"]["steps"][0]["k"], "test");
        assert!(
            a["items"][1].get("explain").is_none(),
            "a file, not a command"
        );
        assert_eq!(a["rules"][0]["explain"]["steps"][0]["k"], "build");
        // Every key is one the phone and the Mac have a sentence for.
        let table = include_str!("../../../apps/desktop/mac/strings/explain_keys.txt");
        // The keys come first, then a dashed line and the keys that take a name.
        let known: Vec<&str> = table
            .lines()
            .take_while(|l| !l.starts_with('-'))
            .filter(|l| !l.is_empty())
            .collect();
        for e in [
            &t[0]["running_explain"],
            &c[0]["explain"],
            &c[1]["explain"],
            &a["items"][0]["explain"],
            &a["rules"][0]["explain"],
        ] {
            for st in e["steps"].as_array().unwrap() {
                assert!(known.contains(&st["k"].as_str().unwrap()), "{st}");
            }
        }
    }
}
