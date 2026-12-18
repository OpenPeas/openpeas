//! A new task started as one of Claude Code's helpers (`--agent`) and with Claude in Chrome
//! (`--chrome`); "Claude in Chrome" is kept for the next new task page.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_core::launcher::{Launcher, Request};
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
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
                expires_at: now + 300_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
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
                (e.msg_id.clone(), v)
            })
            .collect()
    }
    fn ack_all(&mut self, now: u64) -> Vec<Value> {
        let got = self.got();
        for (id, v) in &got {
            if !matches!(v["type"].as_str(), Some("msg.ack" | "pc.heartbeat")) {
                self.send(json!({"type": "msg.ack", "schema": 1, "ack_of": id}), now);
            }
        }
        self.got();
        got.into_iter().map(|(_, v)| v).collect()
    }
    fn new_task(&mut self, extra: Value, now: u64) -> Vec<Launch> {
        self.core
            .project_seen("/work/code/pocketpane", true, true, now);
        let mut body = json!({"type": "task.new", "schema": 1, "project_id": project_id("/work/code/pocketpane"),
            "text": "look at this project", "mode": "default", "worktree": false});
        for (k, v) in extra.as_object().unwrap() {
            body[k] = v.clone();
        }
        self.send(body, now);
        self.ack_all(now);
        self.core.take_launches()
    }
}

fn launcher() -> Launcher {
    Launcher {
        claude: "claude".into(),
        env: vec![],
        timeout: std::time::Duration::from_secs(1),
        worktree_name: Box::new(|| "n".into()),
        extra: vec![],
    }
}

fn request(agent: Option<&str>, chrome: bool, resume: Option<&str>) -> Request {
    Request {
        dir: "/tmp".into(),
        text: "hi".into(),
        mode: "default".into(),
        worktree: false,
        resume: resume.map(String::from),
        fork: false,
        restore: None,
        model: None,
        effort: None,
        agent: agent.map(String::from),
        chrome,
        from_phone: Some(true),
    }
}

#[test]
fn a_new_task_starts_as_the_helper_and_with_chrome() {
    let a = launcher().args(&request(Some("Plan"), true, None), None);
    let i = a.iter().position(|x| x == "--agent").expect("--agent");
    assert_eq!(a[i + 1], "Plan");
    assert!(a.contains(&"--chrome".to_string()));
    let end = a.iter().position(|x| x == "--").unwrap();
    assert!(i < end && a.iter().position(|x| x == "--chrome").unwrap() < end);
    // None picked: neither.
    let a = launcher().args(&request(None, false, None), None);
    assert!(!a.contains(&"--agent".to_string()) && !a.contains(&"--chrome".to_string()));
    // One carried on keeps what it was started as (Claude Code keeps the helper with the session).
    let a = launcher().args(&request(Some("Plan"), true, Some("3c723d67")), None);
    assert!(!a.contains(&"--agent".to_string()) && !a.contains(&"--chrome".to_string()));
    // A name that reads as an option is never passed on.
    let a = launcher().args(
        &request(Some("--dangerously-skip-permissions"), false, None),
        None,
    );
    assert!(!a.contains(&"--agent".to_string()));
}

#[test]
fn the_phone_picks_reach_the_launch() {
    let mut w = world();
    let l = w.new_task(json!({"agent": "Explore", "chrome": true}), T0);
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.agent.as_deref(), Some("Explore"));
    assert!(l[0].request.chrome);
    // An older phone sends neither.
    let l = w.new_task(json!({"text": "look again"}), T0 + 60_000);
    assert_eq!(l[0].request.agent, None);
    assert!(!l[0].request.chrome);
}

#[test]
fn a_bad_helper_name_starts_nothing() {
    let mut w = world();
    w.core.project_seen("/work/code/pocketpane", true, true, T0);
    w.send(
        json!({"type": "task.new", "schema": 1, "project_id": project_id("/work/code/pocketpane"),
            "text": "x", "mode": "default", "worktree": false, "agent": "a b"}),
        T0,
    );
    let got = w.ack_all(T0);
    assert!(w.core.take_launches().is_empty());
    let r = got.iter().find(|v| v["type"] == "task.new.result").unwrap();
    assert_eq!(r["outcome"], "failed");
}

#[test]
fn chrome_is_kept_for_the_next_new_task_page() {
    let mut w = world();
    w.core.computer_started("Mac".into(), T0);
    let chrome = |w: &World| w.core.ledger().computer().unwrap().new_task_chrome;
    assert_eq!(chrome(&w), Some(false));
    w.new_task(json!({"chrome": true}), T0);
    assert_eq!(chrome(&w), Some(true));
    w.new_task(json!({"text": "no browser", "chrome": false}), T0 + 60_000);
    assert_eq!(chrome(&w), Some(false));
}
