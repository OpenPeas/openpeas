//! A one-line command from Claude's reply, run from the phone or the Mac in the task's window
//! (`task.run` → `CmdKind::Run`), answered as words are (`task.say.result`).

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
    let mut core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    // Every change pushed at once: these tests check what a detail says, at one moment;
    // e43 checks the gap.
    core.set_detail_gap(0);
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
    fn hello_msg(&self, window: &str, instance: &str) -> Hello {
        Hello {
            window: window.into(),
            instance: instance.into(),
            bridge: BRIDGE,
            plugin_version: "1.0.0".into(),
            claude_version: None,
            surface: Some("terminal".into()),
            cwd: "/work/code/couchship".into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        }
    }
    fn hello(&mut self, window: &str, instance: &str) -> HelloReply {
        let h = self.hello_msg(window, instance);
        self.core.hello(h, Some("relay-retry".into()), T0)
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

fn result(w: &mut World, cmd: &Cmd, outcome: &str, message: Option<&str>) {
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id.clone(),
            outcome: outcome.into(),
            message: message.map(Into::into),
        },
        T0 + 50,
    );
}

#[test]
fn r1_run_goes_to_the_window_and_the_conversation_shows_the_command() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let run = w.send(
        json!({"type": "task.run", "schema": 1, "task_id": task, "command": "npm test"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
    assert_eq!(
        cmd.kind,
        CmdKind::Run {
            command: "npm test".into()
        }
    );
    // Waiting on its card, the window still takes a stop (as with words handed).
    w.send(
        json!({"type": "task.stop", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let stop = w.core.next("w1", "i1", T0).unwrap().unwrap();
    assert_eq!(stop.kind, CmdKind::Stop);
    result(&mut w, &stop, "stopped", None);
    w.ack_all(T0);
    result(&mut w, &cmd, "delivered", None);
    let got = w.ack_all(T0);
    let r = got.iter().find(|v| v["type"] == "task.say.result").unwrap();
    assert_eq!(
        (r["outcome"].as_str(), r["say_msg_id"].as_str()),
        (Some("delivered"), Some(run.as_str()))
    );
    let d = got.iter().find(|v| v["type"] == "task.detail").unwrap();
    let m = d["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(
        (m["who"].as_str(), m["via"].as_str(), m["text"].as_str()),
        (Some("you"), Some("phone"), Some("! npm test"))
    );
}

#[test]
fn r2_refused_says_why_and_nothing_is_recorded() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    let run = w.send(
        json!({"type": "task.run", "schema": 1, "task_id": task, "command": "rm -rf build"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
    result(&mut w, &cmd, "refused", Some("rule: Bash(rm:*)"));
    let got = w.ack_all(T0);
    let r = got.iter().find(|v| v["type"] == "task.say.result").unwrap();
    assert_eq!(
        (
            r["outcome"].as_str(),
            r["say_msg_id"].as_str(),
            r["message"].as_str()
        ),
        (
            Some("refused"),
            Some(run.as_str()),
            Some("rule: Bash(rm:*)")
        )
    );
    assert!(
        !got.iter().any(|v| v["type"] == "task.detail"
            && v["messages"]
                .as_array()
                .is_some_and(|m| m.iter().any(|m| m["text"] == "! rm -rf build"))),
        "a command not run is not in the conversation"
    );
}

#[test]
fn r3_a_closed_terminal_window_is_not_carried_on_for_a_command() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::SessionEnd {
                reason: Some("prompt_input_exit".into()),
            },
        )],
    )
    .unwrap();
    w.core.tick(T0 + 1_000);
    w.ack_all(T0);
    let run = w.send(
        json!({"type": "task.run", "schema": 1, "task_id": task, "command": "ls"}),
        T0 + 2_000,
        300_000,
    );
    let got = w.ack_all(T0);
    let state = w.core.ledger().task(&task).map(|t| t.window);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.say.result")
        .unwrap_or_else(|| panic!("no result; window {state:?}; got {got:?}"));
    assert_eq!(
        (r["outcome"].as_str(), r["say_msg_id"].as_str()),
        (Some("window_closed"), Some(run.as_str()))
    );
    // Nothing waits for it: the window is gone, and no launch brings it back for a command.
    assert!(!matches!(w.core.next("w1", "i1", T0), Ok(Some(_))));
    assert!(w.core.take_launches().is_empty());
}

/// The command ran but the window would not take the words (stopped on the computer):
/// the phone is told it ran, with what it printed; the window is marked stopped; the conversation
/// has nothing (Claude never saw it).
#[test]
fn r4_ran_but_not_handed_says_it_ran_with_the_output() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    let run = w.send(
        json!({"type": "task.run", "schema": 1, "task_id": task, "command": "npm test"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
    result(&mut w, &cmd, "ran_not_handed", Some("12 passing"));
    let got = w.ack_all(T0);
    let r = got.iter().find(|v| v["type"] == "task.say.result").unwrap();
    assert_eq!(
        (
            r["outcome"].as_str(),
            r["say_msg_id"].as_str(),
            r["message"].as_str()
        ),
        (
            Some("ran_not_handed"),
            Some(run.as_str()),
            Some("12 passing")
        )
    );
    assert_eq!(
        w.core.ledger().task(&task).map(|t| t.window),
        Some(pocketpane_protocol::sync::WindowState::Stopped)
    );
    assert!(
        !got.iter().any(|v| v["type"] == "task.detail"
            && v["messages"]
                .as_array()
                .is_some_and(|m| m.iter().any(|m| m["text"] == "! npm test"))),
        "Claude never saw it: not in the conversation"
    );
}

/// The words the plugin said for a run, told back by the window as typed there,
/// before or after the plugin's answer, are the run's own message: one `! command`, nothing typed
/// on the computer.
#[test]
fn r5_the_runs_words_told_back_are_not_a_second_message() {
    let words = "I ran this command from CouchShip: `npm test`\nOutput:\n```\n12 passing\n```";
    for told_first in [true, false] {
        let mut w = world();
        w.hello("w1", "i1");
        let task = w.core.ledger().snapshot().tasks[0].id.clone();
        w.ack_all(T0);
        w.send(
            json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
            T0,
            300_000,
        );
        w.ack_all(T0);
        w.send(
            json!({"type": "task.run", "schema": 1, "task_id": task, "command": "npm test"}),
            T0,
            300_000,
        );
        w.ack_all(T0);
        let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
        let told = |w: &mut World, seq: u64| {
            w.events(
                "w1",
                "i1",
                vec![(
                    seq,
                    EventKind::Prompt {
                        origin: "pc".into(),
                        text: words.into(),
                        attachments: None,
                        images: None,
                    },
                )],
            )
            .unwrap();
        };
        if told_first {
            told(&mut w, 1);
        }
        result(&mut w, &cmd, "delivered", None);
        if !told_first {
            told(&mut w, 1);
        }
        w.core.tick(T0 + 1_000);
        let ms = w.core.task_detail(&task).messages.unwrap_or_default();
        let mine: Vec<(Option<String>, String)> = ms
            .iter()
            .filter(|m| m.who == pocketpane_protocol::sync::Who::You)
            .map(|m| (m.via.map(|v| format!("{v:?}")), m.text.clone()))
            .collect();
        assert_eq!(
            mine,
            [(Some("Phone".to_string()), "! npm test".to_string())],
            "told first: {told_first}"
        );
    }
}

/// The fallback: with the switch on, a "Run" in a Claude desktop app
/// window goes as words asking Claude to run it; it is still a run (recorded once as `! command`,
/// the words told back are not a second message, `delivered` says `asked`). A terminal window
/// still runs it word for word, and with the switch off (the default) so does a desktop one.
#[test]
fn r6_the_desktop_fallback_asks_claude_in_words() {
    let words = "Please run this command: `npm test`";
    for (surface, on, asked) in [
        ("desktop", true, true),
        ("terminal", true, false),
        ("desktop", false, false),
    ] {
        let mut w = world();
        w.core.set_prefs(|p| p.run_desktop_as_words = on);
        let mut h = w.hello_msg("w1", "i1");
        h.surface = Some(surface.into());
        w.core.hello(h, Some("relay-retry".into()), T0);
        let task = w.core.ledger().snapshot().tasks[0].id.clone();
        w.ack_all(T0);
        w.send(
            json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
            T0,
            300_000,
        );
        w.ack_all(T0);
        let run = w.send(
            json!({"type": "task.run", "schema": 1, "task_id": task, "command": "npm test"}),
            T0,
            300_000,
        );
        w.ack_all(T0);
        let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
        let case = format!("{surface} on={on}");
        if asked {
            assert_eq!(cmd.kind, CmdKind::Say { text: words.into() }, "{case}");
        } else {
            assert_eq!(
                cmd.kind,
                CmdKind::Run {
                    command: "npm test".into()
                },
                "{case}"
            );
        }
        // Told back by the window as typed there, then answered.
        let told = if asked {
            words.to_string()
        } else {
            "I ran this command from CouchShip: `npm test`\nOutput:\n```\nok\n```".to_string()
        };
        w.events(
            "w1",
            "i1",
            vec![(
                1,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: told,
                    attachments: None,
                    images: None,
                },
            )],
        )
        .unwrap();
        result(&mut w, &cmd, "delivered", None);
        w.core.tick(T0 + 1_000);
        let got = w.ack_all(T0 + 1_000);
        let r = got
            .iter()
            .find(|v| v["type"] == "task.say.result" && v["say_msg_id"] == json!(run))
            .unwrap_or_else(|| panic!("no result: {case} {got:?}"));
        assert_eq!(r["outcome"], "delivered", "{case}");
        assert_eq!(
            r.get("message").cloned(),
            asked.then(|| json!("asked")),
            "{case}"
        );
        let ms = w.core.task_detail(&task).messages.unwrap_or_default();
        let mine: Vec<String> = ms
            .iter()
            .filter(|m| m.who == pocketpane_protocol::sync::Who::You)
            .map(|m| m.text.clone())
            .collect();
        assert_eq!(mine, ["! npm test"], "{case}");
    }
}
