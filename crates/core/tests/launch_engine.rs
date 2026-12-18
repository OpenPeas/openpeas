//! Engine edges tests/engine.rs leaves open (task.stop, task.new, cards and fork, files). Helpers
//! copied from tests/engine.rs.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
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
    }
}

impl World {
    /// The phone sends `body`; returns its msg_id.
    fn send(&mut self, body: Value, now: u64, ttl: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        self.send_as(&id, body, now, ttl);
        id
    }
    fn send_as(&mut self, id: &str, body: Value, now: u64, ttl: u64) -> String {
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.into(),
                sent_at: now,
                expires_at: now + ttl,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        let raw = serde_json::to_string(&env).unwrap();
        self.core.receive(&raw, now);
        raw
    }
    /// What the phone got since the last call: (msg_id, plaintext).
    fn got(&mut self) -> Vec<(String, Value)> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| {
                let e = parse_envelope(&p.payload).unwrap();
                let v: Value = open_json(&self.phone, &pc, &e).unwrap();
                // Today's batch goes on `daily`, retained; the rest on `ctl`.
                let daily = v["type"] == "daily.batch";
                let kind = if daily { "daily" } else { "ctl" };
                assert_eq!(p.topic, format!("pp/v1/d/{PHONE}/from/{PC}/{kind}"));
                assert_eq!(p.retain, daily, "{}", v["type"]);
                (e.msg_id.clone(), v)
            })
            .collect()
    }
    fn types(&mut self) -> Vec<String> {
        self.got()
            .into_iter()
            .map(|(_, v)| v["type"].as_str().unwrap().to_string())
            .collect()
    }
    fn hello(&mut self, window: &str, instance: &str) -> HelloReply {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: instance.into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: "/work/code/pocketpane".into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("relay-retry".into()),
            T0,
        )
    }
    fn events(
        &mut self,
        window: &str,
        instance: &str,
        ev: Vec<(u64, EventKind)>,
    ) -> Result<(), BridgeError> {
        self.core.events(
            Events {
                window: window.into(),
                instance: instance.into(),
                events: ev
                    .into_iter()
                    .map(|(seq, kind)| Event {
                        seq,
                        at: T0 + seq,
                        kind,
                    })
                    .collect(),
            },
            T0,
        )
    }
    fn ack(&mut self, of: &str, now: u64) {
        self.send(
            json!({"type": "msg.ack", "schema": 1, "ack_of": of}),
            now,
            60_000,
        );
    }
    fn ack_all(&mut self, now: u64) -> Vec<Value> {
        let got = self.got();
        for (id, v) in &got {
            if !matches!(v["type"].as_str(), Some("msg.ack" | "pc.heartbeat")) {
                self.ack(id, now);
            }
        }
        self.got(); // acks are not answered
        got.into_iter().map(|(_, v)| v).collect()
    }
}

fn bash_card(w: &mut World, id: &str) {
    let r = w.core.card(
        CardRequest {
            window: "w1".into(),
            instance: "i1".into(),
            card_id: id.into(),
            tool: "Bash".into(),
            input: json!({"command": "npm test"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
}

fn new_task(w: &mut World, text: &str) -> (String, Launch) {
    w.core.project_seen("/work/code/pocketpane", true, true, T0);
    let pid = project_id("/work/code/pocketpane");
    w.ack_all(T0);
    let m = w.send(
        json!({"type": "task.new", "schema": 1, "project_id": pid, "text": text, "tier": "ask", "worktree": false}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let mut l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    (m, l.remove(0))
}

fn result_of(w: &mut World, kind: &str) -> Value {
    w.ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == kind)
        .unwrap_or_else(|| panic!("no {kind}"))
}

/// A task from the phone is named after the first 40 characters of its words.
#[test]
fn le1_a_new_task_is_named_after_its_first_40_characters() {
    let mut w = world();
    let text: String = "整".repeat(60); // zh-ok: multi-byte characters are counted as characters, not bytes
    let (_, l) = new_task(&mut w, &text);
    w.core.launched(
        &l,
        Ok(pocketpane_core::launcher::Started {
            session: "3c723d67".into(),
            branch: None,
        }),
        Some("main".into()),
        T0 + 10,
    );
    let r = result_of(&mut w, "task.new.result");
    assert_eq!(r["outcome"], "started");
    let task = r["task_id"].as_str().unwrap();
    assert_eq!(w.core.ledger().task(task).unwrap().name.chars().count(), 40);
}

/// project_id may be the project's name when the id is not known.
#[test]
fn le2_project_by_name() {
    let mut w = world();
    w.core.project_seen("/work/code/pocketpane", true, true, T0);
    w.ack_all(T0);
    w.send(
        json!({"type": "task.new", "schema": 1, "project_id": "pocketpane", "text": "x", "tier": "ask"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "launched by name");
    assert_eq!(l[0].request.dir.to_str(), Some("/work/code/pocketpane"));
}

/// A launch that fails for another reason answers failed with an English message.
#[test]
fn le3_a_failed_launch_is_failed_in_english() {
    let mut w = world();
    let (m, l) = new_task(&mut w, "x");
    w.core
        .launched(&l, Err("claude: command not found".into()), None, T0 + 10);
    let r = result_of(&mut w, "task.new.result");
    assert_eq!(r["outcome"], "failed");
    assert_eq!(r["new_msg_id"], json!(m));
    assert!(
        r["message"]
            .as_str()
            .is_some_and(|s| s.is_ascii() && !s.is_empty()),
        "{r}"
    );
}

/// A stop that leaves something running is failed, with the plugin's words.
#[test]
fn le4_a_stop_that_could_not_stop_everything_is_failed() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.stop", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
    assert_eq!(cmd.kind, CmdKind::Stop);
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "failed".into(),
            message: Some("could not stop: b1".into()),
        },
        T0 + 10,
    );
    let r = result_of(&mut w, "task.stop.result");
    assert_eq!(r["outcome"], "failed");
    assert_eq!(r["message"], "could not stop: b1");
}

/// A stop or a say for a task nobody knows is never stopped / delivered.
#[test]
fn le5_unknown_task_stop_and_say_are_failed() {
    let mut w = world();
    w.send(
        json!({"type": "task.stop", "schema": 1, "task_id": "t_nope"}),
        T0,
        300_000,
    );
    // Nothing running is not_running; never "stopped" for a task nobody has.
    let r = result_of(&mut w, "task.stop.result");
    assert!(
        r["outcome"] == "not_running" || r["outcome"] == "failed",
        "{r}"
    );
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": "t_nope", "text": "hi"}),
        T0,
        300_000,
    );
    let r = result_of(&mut w, "task.say.result");
    assert_ne!(r["outcome"], "delivered", "{r}");
}

/// Forking a task with no window to copy fails in English.
#[test]
fn le6_fork_without_a_window_fails() {
    let mut w = world();
    w.send(
        json!({"type": "task.fork", "schema": 1, "task_id": "t_nope", "text": "go on"}),
        T0,
        300_000,
    );
    let r = result_of(&mut w, "task.fork.result");
    assert_eq!(r["outcome"], "failed");
    assert!(w.core.take_launches().is_empty());
}

/// A card nobody answers for too long is withdrawn as expired, and a late answer is not carried out
/// (ledger Gone::Expired).
#[test]
fn le7_a_card_left_too_long_expires() {
    let mut w = world();
    w.hello("w1", "i1");
    bash_card(&mut w, "c1");
    w.ack_all(T0);
    // A day later.
    w.core.tick(T0 + 24 * 3_600_000);
    let got = w.ack_all(T0 + 24 * 3_600_000);
    let gone = got.iter().any(|v| v.to_string().contains("\"expired\""));
    assert!(gone, "no card withdrawn as expired in {got:?}");
    assert_ne!(
        w.core.decision("c1", T0 + 24 * 3_600_000 + 1),
        Decision::Waiting,
        "the window is still waiting a day later"
    );
}

/// Two windows' cards are separate; answering one leaves the other waiting.
#[test]
fn le8_two_windows_cards_do_not_mix() {
    let mut w = world();
    w.hello("w1", "i1");
    w.hello("w2", "i2");
    bash_card(&mut w, "c1");
    let r = w.core.card(
        CardRequest {
            window: "w2".into(),
            instance: "i2".into(),
            card_id: "c2".into(),
            tool: "Bash".into(),
            input: json!({"command": "rm -rf build"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c1", "choice": "allow"}),
        T0 + 1,
        300_000,
    );
    w.ack_all(T0 + 1);
    assert!(matches!(
        w.core.decision("c1", T0 + 2),
        Decision::Decided { .. }
    ));
    assert_eq!(w.core.decision("c2", T0 + 2), Decision::Waiting);
}

/// Privacy policy, settings › work records: the conversation and commands
/// kept for a task are dropped once older than the days kept (30 by default).
#[test]
fn le9_work_records_older_than_the_days_kept_are_dropped() {
    const DAY: u64 = 86_400_000;
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    assert_eq!(w.core.prefs().retention_days, 30);
    w.events(
        "w1",
        "i1",
        vec![
            (
                1,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: "an older sentence".into(),
                    attachments: None,
                    images: None,
                },
            ),
            (
                2,
                EventKind::ToolStart {
                    tool: "Bash".into(),
                    call_id: Some("k1".into()),
                    agent: None,
                    command: Some("npm test".into()),
                    file: None,
                    what: None,
                    brief: None,
                },
            ),
        ],
    )
    .unwrap();
    let detail = |w: &mut World, now: u64| {
        w.ack_all(now);
        w.send(
            json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
            now,
            300_000,
        );
        w.ack_all(now)
            .into_iter()
            .rev()
            .find(|v| v["type"] == "task.detail")
            .unwrap()
    };
    let d = detail(&mut w, T0 + 1);
    assert_eq!(d["messages"].as_array().map(Vec::len), Some(1));
    assert_eq!(d["commands"].as_array().map(Vec::len), Some(1));

    w.core.prune_records(T0 + 29 * DAY);
    let d = detail(&mut w, T0 + 29 * DAY);
    assert_eq!(
        d["messages"].as_array().map(Vec::len),
        Some(1),
        "29 days: kept"
    );

    w.core.prune_records(T0 + 31 * DAY);
    let d = detail(&mut w, T0 + 31 * DAY);
    assert_eq!(
        d["messages"].as_array().map(Vec::len).unwrap_or(0),
        0,
        "31 days: gone"
    );
    assert_eq!(
        d["commands"].as_array().map(Vec::len).unwrap_or(0),
        0,
        "31 days: gone"
    );

    // Kept fewer days: pruned by the new number.
    let mut w2 = world();
    w2.hello("w1", "i1");
    w2.core.set_prefs(|p| p.retention_days = 7);
    w2.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::Prompt {
                origin: "pc".into(),
                text: "x".into(),
                attachments: None,
                images: None,
            },
        )],
    )
    .unwrap();
    w2.core.prune_records(T0 + 8 * DAY);
    let task2 = w2.core.ledger().snapshot().tasks[0].id.clone();
    w2.ack_all(T0);
    w2.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task2}),
        T0 + 8 * DAY,
        300_000,
    );
    let d = w2
        .ack_all(T0 + 8 * DAY)
        .into_iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    assert_eq!(
        d["messages"].as_array().map(Vec::len).unwrap_or(0),
        0,
        "7 days kept, 8 days old: gone"
    );
}
