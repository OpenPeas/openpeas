//! Speaking on the phone: the phone turns the recording into text and sends it like typing, with
//! `input: "voice"`. The window gets the text as it is, the same as typed; only the conversation
//! record says it was spoken.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::{FromPhone, WindowState};
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const WORDS: &str = "set the relay retry max attempts to 3";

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
    let peer = Peer {
        id: PHONE.into(),
        agree_pub: phone.agree_pub(),
    };
    World {
        core: Engine::new(pc, vec![peer], "ep1", T0),
        phone,
        pc_pub,
    }
}

impl World {
    fn pc(&self) -> Peer {
        Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        }
    }
    fn send(&mut self, body: Value) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let head = Head {
            msg_id: id.clone(),
            sent_at: T0,
            expires_at: T0 + 300_000,
        };
        let env = seal(&self.phone, &self.pc(), head, body.to_string().as_bytes()).unwrap();
        self.core.receive(&serde_json::to_string(&env).unwrap(), T0);
        id
    }
    /// What the phone got since the last call, each acked.
    fn got(&mut self) -> Vec<Value> {
        let pc = self.pc();
        let got: Vec<(String, Value)> = self
            .core
            .take_out()
            .into_iter()
            .map(|p| {
                let e = parse_envelope(&p.payload).unwrap();
                (e.msg_id.clone(), open_json(&self.phone, &pc, &e).unwrap())
            })
            .collect();
        for (id, v) in &got {
            if !matches!(v["type"].as_str(), Some("msg.ack" | "pc.heartbeat")) {
                self.send(json!({"type": "msg.ack", "schema": 1, "ack_of": id}));
            }
        }
        self.core.take_out();
        got.into_iter().map(|(_, v)| v).collect()
    }
    fn hello(&mut self, window: &str, cwd: &str) {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: format!("i_{window}"),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: cwd.into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            T0,
        );
    }
    fn task(&self) -> String {
        self.core.ledger().snapshot().tasks[0].id.clone()
    }
    /// The last message of the task's detail, as the phone gets it.
    fn last_message(&mut self, task: &str) -> Value {
        self.send(json!({"type": "task.detail.request", "schema": 1, "task_id": task}));
        let d = self
            .got()
            .into_iter()
            .rev()
            .find(|v| v["type"] == "task.detail")
            .expect("the detail");
        d["messages"].as_array().unwrap().last().unwrap().clone()
    }
    /// Says `body` to the open window `w1` and lets the window take it; what the window got.
    fn say(&mut self, extra: Value) -> CmdKind {
        let task = self.task();
        let mut b = json!({"type": "task.say", "schema": 1, "task_id": task, "text": WORDS});
        for (k, v) in extra.as_object().unwrap() {
            b[k] = v.clone();
        }
        self.send(b);
        self.got();
        let cmd = self.core.next("w1", "i_w1", T0).unwrap().unwrap();
        self.core.result(
            CmdResult {
                cmd_id: cmd.cmd_id,
                outcome: "delivered".into(),
                message: None,
            },
            T0 + 5,
        );
        let r = self.got();
        assert!(
            r.iter()
                .any(|v| v["type"] == "task.say.result" && v["outcome"] == "delivered")
        );
        cmd.kind
    }
}

#[test]
fn v1_reading_input_voice() {
    let read = |extra: Value| {
        let mut v = json!({"type": "task.say", "schema": 1, "task_id": "t_1", "text": "x"});
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        match FromPhone::read(v).unwrap() {
            FromPhone::TaskSay { voice, .. } => voice,
            o => panic!("{o:?}"),
        }
    };
    assert!(read(json!({"input": "voice"})));
    assert!(!read(json!({})));
    // Anything else is typed, read leniently like unknown fields: the words still go.
    assert!(!read(json!({"input": "keyboard"})));
    assert!(!read(json!({"input": 1})));
    let new = FromPhone::read(
        json!({"type": "task.new", "schema": 1, "project_id": "p_1", "text": "x", "input": "voice"}),
    )
    .unwrap();
    assert!(matches!(new, FromPhone::TaskNew { voice: true, .. }));
}

#[test]
fn v2_spoken_words_reach_the_window_as_typed_and_the_record_says_voice() {
    let mut w = world();
    w.hello("w1", "/work/code/couchship");
    w.got();
    let task = w.task();

    let typed = w.say(json!({}));
    let m = w.last_message(&task);
    assert_eq!(m["text"], WORDS);
    assert!(m.get("input").is_none(), "typed words carry no input: {m}");

    let spoken = w.say(json!({"input": "voice"}));
    assert_eq!(spoken, typed, "the window gets the very same words");
    assert_eq!(spoken, CmdKind::Say { text: WORDS.into() });
    let m = w.last_message(&task);
    assert_eq!(
        (m["who"].as_str(), m["via"].as_str(), m["input"].as_str()),
        (Some("you"), Some("phone"), Some("voice"))
    );
    assert_eq!(m["text"], WORDS);

    // Typed again afterwards: no marker left over.
    w.say(json!({"input": "keyboard"}));
    let m = w.last_message(&task);
    assert!(m.get("input").is_none(), "{m}");

    // The marker of a spoken say still in the window's hands survives a restart.
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": WORDS, "input": "voice"}),
    );
    w.got();
    let saved = w.core.save();
    assert!(saved.contains("\"voice\":["), "{saved}");
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let peer = Peer {
        id: PHONE.into(),
        agree_pub: w.phone.agree_pub(),
    };
    w.core = Engine::load(pc, vec![peer], &saved).unwrap();
    w.hello("w1", "/work/code/couchship");
    w.got();
    let cmd = w.core.next("w1", "i_w1", T0).unwrap().unwrap();
    assert_eq!(cmd.kind, CmdKind::Say { text: WORDS.into() });
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 9,
    );
    w.got();
    assert_eq!(w.last_message(&task)["input"], "voice");
}

#[test]
fn v3_a_spoken_new_task_starts_with_the_words_as_they_are() {
    let mut w = world();
    w.core.project_seen("/work/code/couchship", true, true, T0);
    w.got();
    let pid = project_id("/work/code/couchship");
    w.send(
        json!({"type": "task.new", "schema": 1, "project_id": pid, "text": WORDS,
                  "tier": "ask", "worktree": false, "input": "voice"}),
    );
    w.got();
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(
        l[0].request.text, WORDS,
        "claude --bg gets the words as they are"
    );
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "3c723d67".into(),
            branch: None,
        }),
        Some("main".into()),
        T0 + 10,
    );
    let r = w
        .got()
        .into_iter()
        .find(|v| v["type"] == "task.new.result")
        .unwrap();
    assert_eq!(r["outcome"], "started");
    let task = r["task_id"].as_str().unwrap().to_string();
    let m = w.last_message(&task);
    assert_eq!(
        (m["text"].as_str(), m["input"].as_str()),
        (Some(WORDS), Some("voice"))
    );

    // Typed: no marker. And a failed spoken start leaves nothing behind.
    w.send(json!({"type": "task.new", "schema": 1, "project_id": pid, "text": "y", "tier": "ask"}));
    w.got();
    let l = w.core.take_launches();
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "4d834e78".into(),
            branch: None,
        }),
        Some("main".into()),
        T0 + 20,
    );
    let r = w
        .got()
        .into_iter()
        .find(|v| v["type"] == "task.new.result")
        .unwrap();
    let m = w.last_message(r["task_id"].as_str().unwrap());
    assert!(m.get("input").is_none(), "{m}");
    w.send(
        json!({"type": "task.new", "schema": 1, "project_id": pid, "text": "z",
                  "tier": "ask", "input": "voice"}),
    );
    w.got();
    let l = w.core.take_launches();
    w.core
        .launched(&l[0], Err("not logged in".into()), None, T0 + 30);
    w.got();
    let saved: Value = serde_json::from_str(&w.core.save()).unwrap();
    assert_eq!(saved["voice"], json!([]), "the marker is gone");
}

#[test]
fn v4_spoken_words_bring_a_closed_window_back_as_they_are() {
    let mut w = world();
    let id = "aaaaaaaa-0000-0000-0000-000000000001";
    w.hello(id, "/work/code/couchship");
    w.got();
    // Missing from `claude agents` twice, its plugin silent for over 90 s: closed.
    w.core.reconcile(&[], T0 + 100_000);
    w.core.reconcile(&[], T0 + 130_000);
    assert_eq!(w.core.ledger().windows()[0].state, WindowState::Closed);
    w.got();
    let task = w.task();
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": WORDS,
                  "resume": true, "input": "voice"}),
    );
    w.got();
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.text, WORDS);
    assert_eq!(l[0].request.resume.as_deref(), Some(id));
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: id.into(),
            branch: None,
        }),
        None,
        T0 + 10,
    );
    let got = w.got();
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.say.result" && v["outcome"] == "delivered")
    );
    let m = w.last_message(&task);
    assert_eq!(
        (m["text"].as_str(), m["input"].as_str()),
        (Some(WORDS), Some("voice"))
    );
}
