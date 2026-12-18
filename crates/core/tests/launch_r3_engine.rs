//! - `text`: an answer over 8 KB comes in pieces of the same `turn_id`; the core joins them in
//!   order into one message (the plugin half is L19 in link.nodetest.ts).
//! - `log`: the kinds `answer`, `stop`, `new`, `fork`, `file`, `release` are recorded (b8 and lr2u4
//!   cover say, tier, verify, merge, remove_device, rename).
//! - A change whose save failed is on disk once the phone resends, also after a restart in between.
//! - C9: after a phone is removed, new ledger changes and the day's batch go to the phones
//!   left only.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_core::runtime::{Runtime, StepError};
use pocketpane_core::store::Store;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const PHONE2: &str = "d_phone_9e11";
const T0: u64 = 1_794_298_920_000;

fn pc() -> Me {
    Me {
        id: PC.into(),
        agree_priv: [7; 32],
    }
}

fn me(id: &str, k: u8) -> Me {
    Me {
        id: id.into(),
        agree_priv: [k; 32],
    }
}

fn peer(id: &str, k: u8) -> Peer {
    Peer {
        id: id.into(),
        agree_pub: me(id, k).agree_pub(),
    }
}

fn phones() -> Vec<Peer> {
    vec![peer(PHONE, 9)]
}

/// A phone's message, sealed.
fn sealed(from: &str, k: u8, msg_id: &str, body: &Value, now: u64) -> String {
    let env = seal(
        &me(from, k),
        &Peer {
            id: PC.into(),
            agree_pub: pc().agree_pub(),
        },
        Head {
            msg_id: msg_id.into(),
            sent_at: now,
            expires_at: now + 600_000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    serde_json::to_string(&env).unwrap()
}

/// (phone, plaintext) of what went out.
fn opened(out: &[Publish]) -> Vec<(String, Value)> {
    let pcp = Peer {
        id: PC.into(),
        agree_pub: pc().agree_pub(),
    };
    out.iter()
        .map(|p| {
            let to = p.topic.split('/').nth(3).unwrap().to_string();
            let k = if to == PHONE { 9 } else { 11 };
            let v = open_json(&me(&to, k), &pcp, &parse_envelope(&p.payload).unwrap()).unwrap();
            (to, v)
        })
        .collect()
}

struct World {
    core: Engine,
    n: u32,
}

fn world(peers: Vec<Peer>) -> World {
    World {
        core: Engine::new(pc(), peers, "ep1", T0),
        n: 0,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        self.n += 1;
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let raw = sealed(PHONE, 9, &id, &body, now);
        self.core.receive(&raw, now);
        id
    }
    fn out(&mut self) -> Vec<(String, Value)> {
        let out = self.core.take_out();
        opened(&out)
    }
    fn hello(&mut self, window: &str, now: u64) -> String {
        let r = self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: "/work/p".into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            now,
        );
        assert!(r.accept);
        self.core.project_seen("/work/p", true, true, now);
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
    fn events(&mut self, window: &str, ev: Vec<(u64, EventKind)>, now: u64) {
        self.core
            .events(
                Events {
                    window: window.into(),
                    instance: "i1".into(),
                    events: ev
                        .into_iter()
                        .map(|(seq, kind)| Event { seq, at: now, kind })
                        .collect(),
                },
                now,
            )
            .unwrap();
    }
    fn claude_said(&self, task: &str) -> Vec<String> {
        let d = serde_json::to_value(self.core.task_detail(task)).unwrap();
        d["messages"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .filter(|m| m["who"] == "claude")
            .map(|m| m["text"].as_str().unwrap_or("").to_string())
            .collect()
    }
}

fn text(turn: &str, t: String) -> EventKind {
    EventKind::Text {
        turn_id: Some(turn.into()),
        step: None,
        mid: None,
        text: t,
    }
}

// ------------------------------------------------------------ Text in pieces

/// Three pieces of one turn, in two posts, are one message of Claude's, the text as it was; the
/// next turn is a message of its own.
#[test]
fn lr3e1_pieces_of_one_turn_are_joined_in_order() {
    let mut w = world(phones());
    let task = w.hello("w1", T0);
    let a = "甲".repeat(8 * 1024); // zh-ok: multi-byte text in the pieces
    let b = "b".repeat(8 * 1024);
    w.events(
        "w1",
        vec![
            (
                1,
                EventKind::TurnStart {
                    turn_id: Some("u1".into()),
                    agent: None,
                },
            ),
            (2, text("u1", a.clone())),
            (3, text("u1", b.clone())),
        ],
        T0 + 1,
    );
    w.events("w1", vec![(4, text("u1", "tail".into()))], T0 + 2);
    w.events(
        "w1",
        vec![
            (
                5,
                EventKind::TurnComplete {
                    turn_id: Some("u1".into()),
                    agent: None,
                    aborted: false,
                    reason: None,
                    ms: None,
                },
            ),
            (
                6,
                EventKind::TurnStart {
                    turn_id: Some("u2".into()),
                    agent: None,
                },
            ),
            (7, text("u2", "next turn".into())),
        ],
        T0 + 3,
    );
    let said = w.claude_said(&task);
    assert_eq!(
        said.len(),
        2,
        "pieces not joined into one message: {} messages",
        said.len()
    );
    assert_eq!(said[0], format!("{a}{b}tail"), "the joined text differs");
    assert_eq!(said[1], "next turn");
}

/// The same pieces repeated (the plugin resends a batch after a 409): not joined twice.
#[test]
fn lr3e2_a_piece_sent_again_is_not_joined_twice() {
    let mut w = world(phones());
    let task = w.hello("w1", T0);
    let a = "a".repeat(8 * 1024);
    w.events("w1", vec![(1, text("u1", a.clone()))], T0 + 1);
    w.events("w1", vec![(1, text("u1", a.clone()))], T0 + 2);
    w.events("w1", vec![(2, text("u1", "z".into()))], T0 + 3);
    assert_eq!(w.claude_said(&task), [format!("{a}z")]);
}

// ------------------------------------------------------------ The log's kinds

/// `log` kinds `answer`, `stop`, `new`, `fork`, `file`, `release` (engine.rs log_request): each is
/// recorded with the phone, the task and its words.
#[test]
fn lr3e3_the_log_records_answer_stop_new_fork_file_and_release() {
    let mut w = world(phones());
    let task = w.hello("w1", T0);
    let r = w
        .core
        .card(
            CardRequest {
                window: "w1".into(),
                instance: "i1".into(),
                card_id: "k1".into(),
                tool: "Bash".into(),
                input: json!({ "command": "npm test" }),
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            T0 + 1,
        )
        .unwrap();
    assert_eq!(r, CardRoute::Ask);
    let release: pocketpane_protocol::sync::Card = serde_json::from_value(json!({
        "id": "c_rel", "kind": "release", "task_id": task, "since": pocketpane_ledger::iso(T0),
        "choices": ["release"], "project": "p"
    }))
    .unwrap();
    w.core.given(
        Given {
            tasks: vec![],
            cards: vec![release],
            details: HashMap::new(),
        },
        T0 + 2,
    );
    let pid = project_id("/work/p");
    let steps = [
        json!({"type": "card.answer", "card_id": "k1", "choice": "allow"}),
        json!({"type": "task.stop", "task_id": task}),
        json!({"type": "task.new", "project_id": pid, "text": "tidy the research notes", "tier": "ask"}),
        json!({"type": "task.fork", "task_id": task, "text": "try another way"}),
        json!({"type": "task.file", "task_id": task, "blob_id": "b_1", "name": "shot.png", "size": 10,
            "mime": "image/png", "parts": 1, "sha256": "00", "key": "AAAA", "kind": "image"}),
        json!({"type": "card.answer", "card_id": "c_rel", "choice": "release"}),
    ];
    for (i, s) in steps.iter().enumerate() {
        w.send(s.clone(), T0 + 1_000 * (i as u64 + 1));
    }
    w.out();
    w.send(json!({"type": "log.request"}), T0 + 10_000);
    let out = w.out();
    let log = out
        .iter()
        .map(|(_, v)| v)
        .find(|v| v["type"] == "log")
        .expect("a log");
    let items = log["items"].as_array().unwrap();
    let find = |kind: &str| {
        items
            .iter()
            .find(|i| i["kind"] == kind)
            .unwrap_or_else(|| panic!("no {kind} in the log: {log}"))
            .clone()
    };
    for kind in ["answer", "stop", "new", "fork", "file", "release"] {
        let it = find(kind);
        assert_eq!(it["device"], PHONE, "{kind}: {it}");
        assert!(it["at"].is_string(), "{kind}: {it}");
        if kind != "new" {
            assert_eq!(it["task_id"], json!(task), "{kind}: {it}");
        }
    }
    assert_eq!(find("answer")["text"], "allow");
    assert_eq!(find("new")["text"], "tidy the research notes");
    assert_eq!(find("fork")["text"], "try another way");
    assert_eq!(find("file")["text"], "shot.png");
    assert_eq!(find("release")["text"], "release");
    // Newest first.
    let kinds: Vec<&str> = items.iter().filter_map(|i| i["kind"].as_str()).collect();
    assert_eq!(
        kinds,
        ["release", "file", "fork", "new", "stop", "answer"],
        "{log}"
    );
}

/// "Answered a request" says what was answered and about what (real records said "Answered: o1", and a page
/// of "Answered: Allow" that did not say what was allowed): an option's words, one's own words, several
/// questions' answers; the question, what the command is for.
#[test]
fn lr3e3b_an_answer_in_the_log_is_in_words() {
    let mut w = world(phones());
    w.hello("w1", T0);
    let q = |q: &str| json!({ "question": q, "options": [{ "label": "Skip the duplicates" }, { "label": "Overwrite with the new ones" }] });
    let asked = [
        (
            "Bash",
            json!({ "command": "npm test", "description": "run the tests once" }),
            "allow",
        ),
        (
            "AskUserQuestion",
            json!({ "questions": [q("What about the duplicates?")] }),
            "o2",
        ),
        (
            "AskUserQuestion",
            json!({ "questions": [q("What about the duplicates?")] }),
            "text: ask me first ",
        ),
        (
            "AskUserQuestion",
            json!({ "questions": [q("A?"), q("B?")] }),
            r#"parts:["o1","text:tomorrow"]"#,
        ),
        (
            "Write",
            json!({ "file_path": "/work/p/docs/a.md", "content": "x" }),
            "allow_edits",
        ),
    ];
    for (i, (tool, input, choice)) in asked.into_iter().enumerate() {
        let (id, at) = (format!("k{i}"), T0 + 10 * (i as u64 + 1));
        let r = w
            .core
            .card(
                CardRequest {
                    window: "w1".into(),
                    instance: "i1".into(),
                    card_id: id.clone(),
                    tool: tool.into(),
                    input,
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                at,
            )
            .unwrap();
        assert_eq!(r, CardRoute::Ask);
        w.send(
            json!({"type": "card.answer", "card_id": id, "choice": choice}),
            at + 1,
        );
    }
    w.out();
    w.send(json!({"type": "log.request"}), T0 + 10_000);
    let out = w.out();
    let log = out
        .iter()
        .map(|(_, v)| v)
        .find(|v| v["type"] == "log")
        .expect("a log");
    let of = |k: &str| -> Vec<String> {
        let mut all: Vec<String> = log["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["kind"] == "answer")
            .map(|i| i[k].as_str().unwrap_or("").to_string())
            .collect();
        all.reverse();
        all
    };
    assert_eq!(
        of("text"),
        [
            "allow",
            "Overwrite with the new ones",
            "ask me first",
            "Skip the duplicates; tomorrow",
            "allow_edits"
        ]
    );
    assert_eq!(
        of("about"),
        [
            "run the tests once",
            "What about the duplicates?",
            "What about the duplicates?",
            "A?",
            "a.md"
        ]
    );
}

// ------------------------------------------------------------ A failed save is made good

/// A store that fails on demand.
struct Flaky {
    fail: Arc<AtomicBool>,
    saved: Arc<Mutex<Option<String>>>,
}
impl Store for Flaky {
    fn load(&mut self) -> Result<Option<String>, String> {
        Ok(self.saved.lock().unwrap().clone())
    }
    fn save(&mut self, state: &str) -> Result<(), String> {
        if self.fail.load(Ordering::SeqCst) {
            return Err("disk full".into());
        }
        *self.saved.lock().unwrap() = Some(state.into());
        Ok(())
    }
}

/// The item id the core takes: `s_{day}_{n}` (daily.rs bad_item).
fn item_id() -> String {
    format!("s_{}_01", &pocketpane_ledger::iso(T0)[..10])
}

fn day_batch() -> Value {
    json!({ "type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1",
        "day": &pocketpane_ledger::iso(T0)[..10], "revision": 1, "created_at": "2026-11-06T07:00:00Z",
        "status": "ok", "valid_until": pocketpane_ledger::iso(T0 + 12 * 3_600_000),
        "source": { "generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all" },
        "suggestions": [{ "item_id": item_id(), "stable_key": "key-one", "rank": 1, "title": "Do it",
            "basis": [{ "text": "x", "verified": true }], "action_kind": "look_only", "requires_human": false }],
        "revisit": [] })
}

fn ignore() -> Value {
    json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": item_id(),
        "stable_key": "key-one", "action": "ignore"})
}

fn kinds(out: &[Publish]) -> Vec<String> {
    opened(out)
        .into_iter()
        .map(|(_, v)| v["type"].as_str().unwrap().to_string())
        .collect()
}

/// The disk fails while a phone's `daily.action` (a real change) is taken: nothing goes out. The
/// phone resends once the disk works: acked, and the change is in what was saved.
#[test]
fn lr3e4_a_change_whose_save_failed_is_saved_when_the_phone_resends() {
    let fail = Arc::new(AtomicBool::new(false));
    let saved = Arc::new(Mutex::new(None));
    let store = Flaky {
        fail: fail.clone(),
        saved: saved.clone(),
    };
    let mut rt = Runtime::start(pc(), phones(), Box::new(store), || "e1".into(), T0).unwrap();
    rt.step(T0, |e| e.daily_batch(day_batch(), T0).unwrap())
        .unwrap();
    fail.store(true, Ordering::SeqCst);
    let raw = sealed(PHONE, 9, "m-ign", &ignore(), T0 + 1_000);
    let r = rt.step(T0 + 1_000, |e| e.receive(&raw, T0 + 1_000));
    assert!(matches!(r, Err(StepError::Store(_))), "{r:?}");
    fail.store(false, Ordering::SeqCst);
    let out = rt
        .step(T0 + 3_000, |e| e.receive(&raw, T0 + 3_000))
        .unwrap();
    assert!(
        kinds(&out).contains(&"msg.ack".to_string()),
        "{:?}",
        kinds(&out)
    );
    let on_disk = saved.lock().unwrap().clone().unwrap();
    let back = Engine::load(pc(), phones(), &on_disk).unwrap();
    assert_eq!(
        back.daily().ignored.len(),
        1,
        "the ignore is not in what was saved"
    );
    // Its result, dropped with the failed step, reaches the phone (now, or with the next resend).
    let mut seen = opened(&out);
    let later = rt.step(T0 + 60_000, |e| e.tick(T0 + 60_000)).unwrap();
    seen.extend(opened(&later));
    assert!(
        seen.iter()
            .any(|(_, v)| v["type"] == "daily.action.result" && v["outcome"] == "applied"),
        "the result of the change was lost: {:?}",
        seen.iter()
            .map(|(_, v)| v["type"].clone())
            .collect::<Vec<_>>()
    );
}

/// With a restart in between (the core quit after the failed save): started again from
/// the disk, the phone's resend is done then, and answered `applied`.
#[test]
fn lr3e5_after_a_failed_save_and_a_restart_the_resend_is_done() {
    let fail = Arc::new(AtomicBool::new(false));
    let saved = Arc::new(Mutex::new(None));
    let mk = || Flaky {
        fail: fail.clone(),
        saved: saved.clone(),
    };
    let mut rt = Runtime::start(pc(), phones(), Box::new(mk()), || "e1".into(), T0).unwrap();
    rt.step(T0, |e| e.daily_batch(day_batch(), T0).unwrap())
        .unwrap();
    fail.store(true, Ordering::SeqCst);
    let raw = sealed(PHONE, 9, "m-ign", &ignore(), T0 + 1_000);
    assert!(
        rt.step(T0 + 1_000, |e| e.receive(&raw, T0 + 1_000))
            .is_err()
    );
    drop(rt);
    fail.store(false, Ordering::SeqCst);
    let mut rt =
        Runtime::start(pc(), phones(), Box::new(mk()), || "e2".into(), T0 + 2_000).unwrap();
    assert!(
        rt.engine().daily().ignored.is_empty(),
        "nothing of it was on disk"
    );
    let out = rt
        .step(T0 + 3_000, |e| e.receive(&raw, T0 + 3_000))
        .unwrap();
    let got = opened(&out);
    assert!(got.iter().any(|(_, v)| v["type"] == "msg.ack"));
    let r = got
        .iter()
        .find(|(_, v)| v["type"] == "daily.action.result")
        .expect("a result");
    assert_eq!(r.1["outcome"], "applied");
    assert_eq!(rt.engine().daily().ignored.len(), 1);
}

// ------------------------------------------------------------ A removed phone gets nothing new

/// After a phone is removed nothing more goes to it: two phones; one is removed; a new window (a ledger change) and the
/// day's batch go to the other one only, and nothing is resent to the removed one.
#[test]
fn lr3e6_after_removal_new_changes_go_to_the_phones_left_only() {
    let both = vec![peer(PHONE, 9), peer(PHONE2, 11)];
    let mut w = world(both);
    for (id, k) in [(PHONE, 9u8), (PHONE2, 11u8)] {
        let mid = pocketpane_crypto::new_msg_id().unwrap();
        let raw = sealed(
            id,
            k,
            &mid,
            &json!({"type": "ledger.sync.request", "schema": 1}),
            T0,
        );
        w.core.receive(&raw, T0);
    }
    let first = w.out();
    assert!(
        first.iter().any(|(to, _)| to == PHONE2),
        "the second phone was served before"
    );
    w.core.set_phones(vec![peer(PHONE, 9)], T0 + 1);
    w.hello("w_new", T0 + 2);
    w.core.daily_batch(day_batch(), T0 + 3).unwrap();
    let out = w.out();
    assert!(
        out.iter()
            .any(|(to, v)| to == PHONE && v["type"] == "ledger.patch"),
        "the phone left got no patch: {out:?}"
    );
    assert!(
        out.iter()
            .any(|(to, v)| to == PHONE && v["type"] == "daily.batch")
    );
    let to_removed: Vec<&Value> = out
        .iter()
        .filter(|(to, _)| to == PHONE2)
        .map(|(_, v)| v)
        .collect();
    assert!(
        to_removed.is_empty(),
        "sent to the removed phone: {to_removed:?}"
    );
    w.core.tick(T0 + 120_000);
    let again = w.out();
    assert!(
        again.iter().all(|(to, _)| to != PHONE2),
        "resent to the removed phone"
    );
}

// ------------------------------------------------------------ Clearing keeps the rest

/// A project folder that declares `npm test` (so an automatic tier can allow it).
fn npm_project(tag: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("pp-lr3e-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(
        d.join("package.json"),
        r#"{"scripts":{"test":"node --test"}}"#,
    )
    .unwrap();
    std::fs::write(d.join("package-lock.json"), "{}").unwrap();
    d.canonicalize().unwrap()
}

/// "Clear work records" clears only the conversation, commands and operation log, and leaves the running, cards, tasks, usage and automatic-allow records alone:
/// with a running turn, a waiting card, an automatic allow on record, a model request's
/// tokens and a log entry made first, clearing takes the conversation, the commands and the
/// operation log, and leaves the tasks, the card, the usage and the automatic records as they were.
#[test]
fn lr3e7_clearing_work_records_leaves_tasks_cards_usage_and_auto_records() {
    let dir = npm_project("lr3e7");
    let mut w = world(phones());
    let r = w.core.hello(
        Hello {
            window: "s1".into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.0".into(),
            claude_version: None,
            surface: Some("terminal".into()),
            cwd: dir.to_string_lossy().into_owned(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        },
        Some("main".into()),
        T0,
    );
    assert!(r.accept);
    let task = w.core.ledger().windows()[0].task_id.clone();
    w.events(
        "s1",
        vec![
            (
                1,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: "MARK-CLEAR".into(),
                    attachments: None,
                    images: None,
                },
            ),
            (
                2,
                EventKind::TurnStart {
                    turn_id: Some("u1".into()),
                    agent: None,
                },
            ),
            (
                3,
                EventKind::ToolStart {
                    tool: "Bash".into(),
                    call_id: Some("c1".into()),
                    agent: None,
                    command: Some("MARK-CMD".into()),
                    file: None,
                    what: None,
                    brief: None,
                },
            ),
            (
                4,
                EventKind::Usage {
                    model: "claude-opus-5-5".into(),
                    input_tokens: 1_000,
                    output_tokens: 500,
                    cache_read_input_tokens: 0,
                    cache_creation_input_tokens: 0,
                    agent: None,
                },
            ),
        ],
        T0 + 1,
    );
    // The automatic tier allows `npm test` (a record); `npm publish` waits as a card.
    w.send(
        json!({"type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 2}),
        T0 + 2,
    );
    let mut ask = |id: &str, cmd: &str, now: u64| {
        let r = w
            .core
            .card(
                CardRequest {
                    window: "s1".into(),
                    instance: "i1".into(),
                    card_id: id.into(),
                    tool: "Bash".into(),
                    input: json!({ "command": cmd }),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
            .unwrap();
        assert_eq!(r, CardRoute::Ask);
        w.core.decision(id, now)
    };
    assert!(matches!(
        ask("k1", "npm test", T0 + 3),
        Decision::Decided { .. }
    ));
    assert!(matches!(
        ask("k2", "npm publish", T0 + 4),
        Decision::Waiting
    ));
    w.send(
        json!({"type": "task.say", "task_id": task, "text": "MARK-SAY"}),
        T0 + 5,
    );
    w.out();

    let now = T0 + 10;
    let ledger = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    let auto = w.core.auto_state(now);
    let usage = serde_json::to_value(w.core.usage()).unwrap();
    assert!(
        !auto["items"].as_array().unwrap().is_empty(),
        "no automatic record made: {auto}"
    );
    assert!(!w.core.log_items().is_empty(), "no log entry made");
    assert!(ledger["tasks"][0]["busy"] == true, "{}", ledger["tasks"][0]);
    assert_eq!(
        ledger["cards"].as_array().unwrap().len(),
        1,
        "{}",
        ledger["cards"]
    );

    w.core.clear_records();

    let d = serde_json::to_string(&w.core.task_detail(&task)).unwrap();
    assert!(
        !d.contains("MARK-CLEAR"),
        "the conversation is still there: {d}"
    );
    // The running one stays: the running command stays; the list of commands run goes.
    let dv = serde_json::to_value(w.core.task_detail(&task)).unwrap();
    assert_eq!(
        dv["running"][0]["command"], "MARK-CMD",
        "the running command went: {d}"
    );
    assert!(
        !dv["commands"].to_string().contains("MARK-CMD"),
        "the commands are still there: {d}"
    );
    assert!(
        w.core.log_items().is_empty(),
        "the operation log is still there"
    );
    // The person's first words on the task go with the records; the rest stays.
    let mut ledger = ledger;
    for t in ledger["tasks"].as_array_mut().into_iter().flatten() {
        t.as_object_mut().unwrap().remove("asked");
    }
    let mut now_ledger = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    now_ledger["version"] = ledger["version"].clone();
    assert_eq!(
        now_ledger, ledger,
        "tasks, the running turn or the card changed"
    );
    assert_eq!(
        w.core.auto_state(now),
        auto,
        "the automatic records changed"
    );
    assert_eq!(
        serde_json::to_value(w.core.usage()).unwrap(),
        usage,
        "the usage changed"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------ Settings across a restart

/// Core half (u12 only read the save string): every setting changed, the core quits, a
/// new one started from the same file reads them back the same.
#[test]
fn lr3e8_settings_are_read_back_the_same_after_a_real_restart() {
    let dir = std::env::temp_dir().join(format!("pp-lr3e8-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("core.sqlite");
    let open = || {
        let store = pocketpane_core::store::SqliteStore::open(&db).unwrap();
        Runtime::start(pc(), phones(), Box::new(store), || "ep1".into(), T0).unwrap()
    };
    let mut rt = open();
    let before = rt.engine().prefs().clone();
    rt.step(T0 + 1, |e| {
        e.set_prefs(|p| {
            p.notifications = !p.notifications;
            p.daily = !p.daily;
            p.daily_time = "06:45".into();
            p.retention_days = 90;
            p.pinned = !p.pinned;
            p.launch_at_login = !p.launch_at_login;
            p.hotkey = Some("cmd+shift+k".into());
            p.keep_awake = Some(true);
            p.presence_quiet = Some(true);
        })
    })
    .unwrap();
    let set = rt.engine().prefs().clone();
    assert_ne!(set, before, "nothing changed");
    drop(rt);
    let rt = open();
    assert_eq!(
        rt.engine().prefs(),
        &set,
        "the settings came back different"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
