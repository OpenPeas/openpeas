//! C4: the core's engine between the phones (real envelopes) and the plugins, with a fake clock.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::WindowState;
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
    fn types(&mut self) -> Vec<String> {
        self.got()
            .into_iter()
            .map(|(_, v)| v["type"].as_str().unwrap().to_string())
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

#[test]
fn e1_ack_after_recording_then_the_snapshot() {
    let mut w = world();
    let id = w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": null, "reason": "connected"}), T0, 60_000);
    let got = w.got();
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].1["type"], "msg.ack");
    assert_eq!(got[0].1["ack_of"], id.as_str());
    assert_eq!(got[0].1["device_id"], PC);
    assert_eq!(got[1].1["type"], "ledger.snapshot");
    assert_eq!(got[1].1["epoch"], "ep1");
    assert_eq!(w.core.executed("ledger.sync.request").len(), 1);
}

#[test]
fn e2_repeats_acked_not_done_twice_expired_neither() {
    let mut w = world();
    let id = "11111111-1111-4111-8111-111111111111";
    let body = json!({"type": "ledger.sync.request", "schema": 1});
    w.send_as(id, body.clone(), T0, 60_000);
    w.send_as(id, body.clone(), T0 + 2000, 60_000);
    assert_eq!(w.types(), ["msg.ack", "ledger.snapshot", "msg.ack"]);
    assert_eq!(w.core.executed("ledger.sync.request").len(), 1);

    // Past its expiry: not done, not acked.
    let env = seal(
        &w.phone,
        &Peer {
            id: PC.into(),
            agree_pub: w.pc_pub,
        },
        Head {
            msg_id: "x".into(),
            sent_at: T0,
            expires_at: T0 + 1000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    w.core
        .receive(&serde_json::to_string(&env).unwrap(), T0 + 1001);
    assert!(w.got().is_empty());
    // Exactly at expiry is still in time (the phone's Inbox: expired when now > expires_at).
    let env = seal(
        &w.phone,
        &Peer {
            id: PC.into(),
            agree_pub: w.pc_pub,
        },
        Head {
            msg_id: "y".into(),
            sent_at: T0,
            expires_at: T0 + 1000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    w.core
        .receive(&serde_json::to_string(&env).unwrap(), T0 + 1000);
    assert_eq!(w.types(), ["msg.ack", "ledger.snapshot"]);

    // Garbage, tampered, not from a known phone: dropped without a word.
    w.core.receive("not json", T0);
    let mut e = env.clone();
    e.msg_id = "z".into();
    w.core.receive(&serde_json::to_string(&e).unwrap(), T0);
    let stranger = Me {
        id: "d_phone_x".into(),
        agree_priv: [3; 32],
    };
    let env = seal(
        &stranger,
        &Peer {
            id: PC.into(),
            agree_pub: w.pc_pub,
        },
        Head {
            msg_id: "s".into(),
            sent_at: T0,
            expires_at: T0 + 9000,
        },
        b"{}",
    )
    .unwrap();
    w.core.receive(&serde_json::to_string(&env).unwrap(), T0);
    assert!(w.got().is_empty());
}

#[test]
fn e3_unknown_type_is_answered_unsupported() {
    let mut w = world();
    let id = w.send(
        json!({"type": "task.teleport", "schema": 1, "task_id": "t"}),
        T0,
        60_000,
    );
    let got = w.got();
    assert_eq!(got[0].1["type"], "msg.ack");
    assert_eq!(got[1].1["type"], "task.teleport.result");
    assert_eq!(got[1].1["req_msg_id"], id.as_str());
    assert_eq!(got[1].1["outcome"], "unsupported");
    // A known type with a broken field: also unsupported, never silence.
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": 5}),
        T0,
        60_000,
    );
    let got = w.got();
    assert_eq!(got[1].1["type"], "task.say.result");
    assert_eq!(got[1].1["outcome"], "unsupported");
}

/// The phone sends `ask.run` again with the same msg_id when no answer came in 2 minutes: it goes
/// on to the side that does it (which gives the answer it gave then) and is answered again, never
/// only acked. Anything else seen before is acked and no more.
#[test]
fn e3_an_ask_run_sent_again_is_answered_again() {
    let mut w = world();
    let ask = json!({"type": "ask.run", "schema": 1, "ask_id": "ask_1", "what": "look", "question_id": "q_1"});
    let other = json!({"type": "task.teleport", "schema": 1, "task_id": "t"});
    // M5: what I tapped for the clone too, the phone asks what became of it.
    let set = json!({"type": "clone.set", "schema": 1, "approve": {"pending_id": "pd_1"}});
    for (id, body, again) in [
        ("m_0000000000000000000000a1", ask, true),
        ("m_0000000000000000000000a3", set, true),
        ("m_0000000000000000000000a2", other, false),
    ] {
        for (n, at) in [T0, T0 + 120_000].into_iter().enumerate() {
            w.send_as(id, body.clone(), at, 600_000);
            let got = w.got();
            assert!(got.iter().any(|g| g.1["type"] == "msg.ack"));
            let answered = got
                .iter()
                .filter(|g| g.1["req_msg_id"] == id && g.1["outcome"].is_string())
                .count();
            if n == 0 || again {
                assert!(answered >= 1, "{id} {n}");
            }
        }
        let done = w.core.executed(body["type"].as_str().unwrap()).len();
        assert_eq!(done, if again { 2 } else { 1 });
    }
}

#[test]
fn e4_outbox_resends_until_acked() {
    let mut w = world();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
        60_000,
    );
    let first = w.core.take_out();
    let snap = first[1].payload.clone();
    // 2, 4, 8 seconds after, the same bytes (same msg_id).
    w.core.tick(T0 + 1999);
    assert!(w.core.take_out().is_empty());
    w.core.tick(T0 + 2000);
    let again = w.core.take_out();
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].payload, snap);
    w.core.tick(T0 + 5999);
    assert!(w.core.take_out().is_empty());
    w.core.tick(T0 + 6000);
    assert_eq!(w.core.take_out().len(), 1);
    w.core.tick(T0 + 14_000);
    assert_eq!(w.core.take_out().len(), 1);
    // Acked: no more. The ack itself is not acked.
    let snap_id = parse_envelope(&snap).unwrap().msg_id;
    w.ack(&snap_id, T0 + 15_000);
    assert!(w.core.take_out().is_empty());
    w.core.tick(T0 + 60_000);
    assert!(w.core.take_out().is_empty());

    // Capped at 30 seconds, and given up when it expires (after an hour). Not the ledger: a phone
    // away that long gets what it lacks when it is back (2026-12-04, tests/ledger_parts.rs lp9).
    let mut w = world();
    w.send(json!({"type": "log.request", "schema": 1}), T0, 60_000);
    w.core.take_out();
    let mut times = vec![];
    let mut t = T0;
    while t < T0 + 3_700_000 {
        t += 500;
        w.core.tick(t);
        if !w.core.take_out().is_empty() {
            times.push(t - T0);
        }
    }
    let gaps: Vec<u64> = times.windows(2).map(|p| p[1] - p[0]).collect();
    assert_eq!(&times[..4], [2000, 6000, 14_000, 30_000]);
    assert!(gaps.iter().all(|g| *g <= 30_000));
    assert!(
        *times.last().unwrap() <= 3_600_000,
        "nothing after it expired"
    );

    // Heartbeats are not kept for resending.
    let mut w = world();
    w.core.heartbeat(T0);
    assert_eq!(w.types(), ["pc.heartbeat"]);
    w.core.tick(T0 + 10_000);
    assert!(w.core.take_out().is_empty());
}

#[test]
fn e5_permission_card_from_window_to_phone_and_back() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    bash_card(&mut w, "c_p1");
    let got = w.ack_all(T0);
    let card = &got.iter().find(|v| v["type"] == "ledger.patch").unwrap()["ops"][0]["item"];
    assert_eq!(
        (
            card["id"].as_str(),
            card["command"].as_str(),
            card["tool"].as_str()
        ),
        (Some("c_p1"), Some("npm test"), Some("bash"))
    );
    // "Always allow commands starting with npm test" even with no suggestion from the window.
    assert_eq!(
        card["choices"],
        json!(["allow", "allow_always", "deny", "explain"])
    );
    assert_eq!(card["always"], "npm test");
    // The command in plain words rides on the card.
    assert_eq!(
        card["explain"],
        json!({"impact": "local", "steps": [{"k": "test"}], "more": 0})
    );
    assert_eq!(w.core.decision("c_p1", T0), Decision::Waiting);

    let ans = w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_p1", "choice": "allow"}),
        T0,
        300_000,
    );
    let got = w.ack_all(T0);
    assert_eq!(got[0]["type"], "msg.ack");
    assert_eq!(got[1]["ops"][0]["reason"], "answered_on_phone");
    // The plugin takes it: the decision, then applied.
    assert_eq!(
        w.core.decision("c_p1", T0),
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    let got = w.ack_all(T0);
    assert_eq!(got.len(), 1);
    assert_eq!(
        (
            got[0]["type"].as_str(),
            got[0]["outcome"].as_str(),
            got[0]["answer_msg_id"].as_str()
        ),
        (
            Some("card.answer.result"),
            Some("applied"),
            Some(ans.as_str())
        )
    );
    // Asked again (the reply was lost): the same decision, no second result.
    assert_eq!(
        w.core.decision("c_p1", T0),
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    assert!(w.got().is_empty());

    // Deny carries a message for the window.
    bash_card(&mut w, "c_p2");
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_p2", "choice": "deny"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let Decision::Decided { decision } = w.core.decision("c_p2", T0) else {
        panic!()
    };
    assert_eq!(decision["behavior"], "deny");
    assert!(decision["message"].as_str().is_some_and(|m| !m.is_empty()));
    // C12: the reason goes to Claude, not the person; English, whatever the user's language
    // (it answers the person in theirs). It used to be hard-coded Chinese.
    assert!(
        decision["message"].as_str().is_some_and(|m| m.is_ascii()),
        "{decision}"
    );
    // A card not known to the core: pass, the window asks as usual.
    assert_eq!(w.core.decision("c_nope", T0), Decision::Pass);
}

#[test]
fn e6_question_card() {
    let mut w = world();
    w.hello("w1", "i1");
    let input = json!({"questions": [{"question": "Chinese first, or both languages together?", "header": "Language", "multiSelect": false,
        "options": [{"label": "Chinese first", "description": "Fast"}, {"label": "Both together"}]}]});
    let r = w.core.card(
        CardRequest {
            window: "w1".into(),
            instance: "i1".into(),
            card_id: "c_q".into(),
            tool: "AskUserQuestion".into(),
            input: input.clone(),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    let card = w
        .core
        .ledger()
        .snapshot()
        .cards
        .into_iter()
        .find(|c| c.id == "c_q")
        .unwrap();
    assert_eq!(
        card.question.as_deref(),
        Some("Chinese first, or both languages together?")
    );
    let opts = card.options.unwrap();
    assert_eq!(
        opts.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(),
        ["Chinese first", "Both together"]
    );
    assert_eq!(card.multi, Some(false));
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_q", "choice": opts[1].id}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let Decision::Decided { decision } = w.core.decision("c_q", T0) else {
        panic!()
    };
    assert_eq!(decision["behavior"], "allow");
    assert_eq!(
        decision["updatedInput"]["answers"],
        json!({"Chinese first, or both languages together?": "Both together"})
    );
    assert_eq!(
        decision["updatedInput"]["questions"], input["questions"],
        "the input is kept"
    );

    // More than one question, or multi-select: shown, answered on the computer.
    let r = w.core.card(
        CardRequest { window: "w1".into(), instance: "i1".into(), card_id: "c_m".into(), tool: "AskUserQuestion".into(),
            input: json!({"questions": [{"question": "a", "options": [{"label": "x"}], "multiSelect": true}]}), suggestions: None, permission_mode: None, agent: None, must_ask: false },
        T0,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    let c = w
        .core
        .ledger()
        .snapshot()
        .cards
        .into_iter()
        .find(|c| c.id == "c_m")
        .unwrap();
    assert_eq!(c.multi, Some(true));

    // Plans: a plan card since the second batch (C13; e17 has the rest). It used to pass.
    let r = w.core.card(
        CardRequest {
            window: "w1".into(),
            instance: "i1".into(),
            card_id: "c_plan".into(),
            tool: "ExitPlanMode".into(),
            input: json!({"plan": "1."}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
}

#[test]
fn e7_answered_on_the_computer_first() {
    let mut w = world();
    w.hello("w1", "i1");
    bash_card(&mut w, "c1");
    w.ack_all(T0);
    w.core.settled("c1", Settled::ToolStarted, T0);
    let got = w.ack_all(T0);
    assert_eq!(got[0]["ops"][0]["reason"], "answered_on_pc");
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c1", "choice": "allow"}),
        T0,
        300_000,
    );
    let got = w.ack_all(T0);
    assert_eq!(got[1]["outcome"], "handled_on_pc");
    assert_eq!(w.core.decision("c1", T0), Decision::Pass);

    // The turn ended while the card waited: window_gone.
    bash_card(&mut w, "c2");
    w.ack_all(T0);
    w.core.settled("c2", Settled::TurnEnded, T0);
    assert_eq!(w.ack_all(T0)[0]["ops"][0]["reason"], "window_gone");
}

#[test]
fn e8_hello_first_and_reopen_cards() {
    let mut w = world();
    assert_eq!(
        w.events(
            "w1",
            "i1",
            vec![(
                1,
                EventKind::TurnStart {
                    turn_id: None,
                    agent: None
                }
            )]
        ),
        Err(BridgeError::HelloFirst)
    );
    assert_eq!(w.core.next("w1", "i1", T0), Err(BridgeError::HelloFirst));
    let r = w.hello("w1", "i1");
    assert!(r.reopen_cards.is_empty());
    let t = &w.core.ledger().snapshot().tasks[0];
    assert_eq!(
        (t.project.as_str(), t.branch.as_deref()),
        ("couchship", Some("relay-retry"))
    );
    bash_card(&mut w, "c1");
    // The plugin reloads (new instance): the old instance is turned away, the card is offered back.
    let r = w.hello("w1", "i2");
    assert_eq!(r.reopen_cards, ["c1"]);
    assert_eq!(w.events("w1", "i1", vec![]), Err(BridgeError::HelloFirst));
    // Too old a bridge: refused.
    let r = w.core.hello(
        Hello {
            window: "w9".into(),
            instance: "i9".into(),
            bridge: 0,
            plugin_version: "0.1".into(),
            claude_version: None,
            surface: None,
            cwd: "/x".into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        },
        None,
        T0,
    );
    assert_eq!(
        (r.accept, r.reason.as_deref()),
        (false, Some("plugin_too_old"))
    );
}

#[test]
fn e9_say_goes_to_the_window_once() {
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
    let say = w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "run the tests first"}),
        T0,
        300_000,
    );
    assert_eq!(
        w.ack_all(T0).len(),
        1,
        "only the ack until the window took it"
    );
    let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
    assert_eq!(
        cmd.kind,
        CmdKind::Say {
            text: "run the tests first".into()
        }
    );
    // At most once: not handed again, not even to a reloaded plugin.
    assert_eq!(w.core.next("w1", "i1", T0), Ok(None));
    w.hello("w1", "i2");
    w.ack_all(T0);
    assert_eq!(w.core.next("w1", "i2", T0), Ok(None));
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 50,
    );
    let got = w.ack_all(T0);
    let r = got.iter().find(|v| v["type"] == "task.say.result").unwrap();
    assert_eq!(
        (r["outcome"].as_str(), r["say_msg_id"].as_str()),
        (Some("delivered"), Some(say.as_str()))
    );
    let d = got.iter().find(|v| v["type"] == "task.detail").unwrap();
    let m = d["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(
        (m["who"].as_str(), m["via"].as_str(), m["text"].as_str()),
        (Some("you"), Some("phone"), Some("run the tests first"))
    );
    // A result twice is not reported twice.
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 60,
    );
    assert!(w.got().is_empty());

    // Refused by Claude Code (stopped on the computer): window_stopped, and the ledger knows.
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "again"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let cmd = w.core.next("w1", "i2", T0).unwrap().unwrap();
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "window_stopped".into(),
            message: None,
        },
        T0,
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.say.result" && v["outcome"] == "window_stopped")
    );
    assert_eq!(
        w.core.ledger().task(&task).unwrap().window,
        pocketpane_protocol::sync::WindowState::Stopped
    );
    // Now it is answered straight away.
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "once more"}),
        T0,
        300_000,
    );
    let got = w.ack_all(T0);
    assert_eq!(got[1]["outcome"], "window_stopped");
}

#[test]
fn e10_one_command_at_a_time_and_words_go_again_to_a_new_plugin() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "one"}),
        T0,
        300_000,
    );
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "two"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let a = w.core.next("w1", "i1", T0).unwrap().unwrap();
    assert_eq!(
        w.core.next("w1", "i1", T0),
        Ok(None),
        "the second waits for the first's result"
    );
    // The plugin that took it is started anew (its engine dropped the words with it): after 60 s
    // the words go again to the new one, in order, not "not sent".
    w.hello("w1", "i2");
    w.ack_all(T0);
    w.core.tick(T0 + 59_999);
    assert_eq!(w.core.next("w1", "i2", T0 + 59_999), Ok(None));
    w.core.tick(T0 + 60_000);
    assert!(w.ack_all(T0).iter().all(|v| v["type"] != "task.say.result"));
    let again = w.core.next("w1", "i2", T0 + 60_000).unwrap().unwrap();
    assert_eq!(again.cmd_id, a.cmd_id);
    assert_eq!(again.kind, CmdKind::Say { text: "one".into() });
    w.core.result(
        CmdResult {
            cmd_id: again.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 61_000,
    );
    // Then the second goes.
    let b = w.core.next("w1", "i2", T0 + 61_000).unwrap().unwrap();
    assert_ne!(a.cmd_id, b.cmd_id);
    assert_eq!(b.kind, CmdKind::Say { text: "two".into() });
}

#[test]
fn e10b_words_handed_wait_through_a_core_restart_and_a_stop_goes_past_them() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "do not merge yet"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let a = w.core.next("w1", "i1", T0).unwrap().unwrap();
    // "Stop and say first": the stop is handed while the words still wait for the tool call under way.
    w.send(
        json!({"type": "task.stop", "schema": 1, "task_id": task}),
        T0 + 1_000,
        300_000,
    );
    w.ack_all(T0);
    let s = w.core.next("w1", "i1", T0 + 1_000).unwrap().unwrap();
    assert_eq!(s.kind, CmdKind::Stop);
    // The core restarts: no plugin greeted it yet, the window is still open. The words wait for
    // the window's plugin to come back (it greets again at once now), not "not sent" after 60 s.
    let saved = w.core.save();
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phones = vec![Peer {
        id: PHONE.into(),
        agree_pub: w.phone.agree_pub(),
    }];
    w.core = Engine::load(pc, phones, &saved).unwrap();
    w.core.set_detail_gap(0);
    w.core.tick(T0 + 5 * 60_000);
    assert!(w.ack_all(T0).iter().all(|v| v["type"] != "task.say.result"));
    w.hello("w1", "i1");
    w.core.result(
        CmdResult {
            cmd_id: a.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 5 * 60_000 + 1,
    );
    let got = w.ack_all(T0);
    let r = got.iter().find(|v| v["type"] == "task.say.result").unwrap();
    assert_eq!(r["outcome"], "delivered");
}

/// A window loaded with a plugin of 1.0.6 or before takes no command while words wait in it, so
/// "Stop and say first" did nothing (the stop sat behind the words for 8 minutes). While such a window is
/// at work the words wait here and the stop goes first; one that asks for the next command with
/// words handed is known to take them alongside.
#[test]
fn e10d_an_old_plugin_at_work_gets_the_stop_before_the_words() {
    for (version, alongside) in [("1.0.6", false), ("1.0.7", true)] {
        let mut w = world();
        let h = Hello {
            plugin_version: version.into(),
            ..w.hello_msg("w1", "i1")
        };
        assert!(w.core.hello(h, None, T0).accept);
        let task = w.core.ledger().snapshot().tasks[0].id.clone();
        w.events(
            "w1",
            "i1",
            vec![(
                1,
                EventKind::TurnStart {
                    turn_id: Some("u1".into()),
                    agent: None,
                },
            )],
        )
        .unwrap();
        w.ack_all(T0);
        w.send(
            json!({"type": "task.say", "schema": 1, "task_id": task, "text": "do not merge yet"}),
            T0,
            300_000,
        );
        w.send(
            json!({"type": "task.stop", "schema": 1, "task_id": task}),
            T0 + 1_000,
            300_000,
        );
        w.ack_all(T0);
        let first = w.core.next("w1", "i1", T0 + 1_000).unwrap().unwrap();
        if alongside {
            assert_eq!(
                first.kind,
                CmdKind::Say {
                    text: "do not merge yet".into()
                },
                "{version}"
            );
            // The request held open meanwhile is told there is a stop for it, not 20 s later.
            assert!(w.core.next_ready("w1", "i1"), "{version}: the stop waits");
            let s = w.core.next("w1", "i1", T0 + 1_001).unwrap().unwrap();
            assert_eq!(s.kind, CmdKind::Stop, "{version}");
            continue;
        }
        assert_eq!(first.kind, CmdKind::Stop, "{version}: the stop first");
        assert_eq!(w.core.next("w1", "i1", T0 + 1_001), Ok(None), "words wait");
        assert!(!w.core.next_ready("w1", "i1"));
        w.core.result(
            CmdResult {
                cmd_id: first.cmd_id,
                outcome: "stopped".into(),
                message: None,
            },
            T0 + 2_000,
        );
        w.events(
            "w1",
            "i1",
            vec![(
                2,
                EventKind::TurnComplete {
                    turn_id: Some("u1".into()),
                    agent: None,
                    aborted: true,
                    reason: None,
                    ms: None,
                },
            )],
        )
        .unwrap();
        let say = w.core.next("w1", "i1", T0 + 3_000).unwrap().unwrap();
        assert_eq!(
            say.kind,
            CmdKind::Say {
                text: "do not merge yet".into()
            }
        );
    }
}

/// What [`Engine::next_ready`] says is what [`Engine::next`] does: words held for a window at work
/// are not ready. They were said to be, so every look at them ran a step that woke the next look:
/// the computer's core was at 100% and did nothing else until the turn ended (2026-12-12).
#[test]
fn e10e_words_held_for_a_window_at_work_wake_nobody() {
    let mut w = world();
    let h = Hello {
        plugin_version: "1.0.6".into(),
        ..w.hello_msg("w1", "i1")
    };
    assert!(w.core.hello(h, None, T0).accept);
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::TurnStart {
                turn_id: Some("u1".into()),
                agent: None,
            },
        )],
    )
    .unwrap();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "do not merge yet"}),
        T0,
        300_000,
    );
    assert!(!w.core.next_ready("w1", "i1"), "held: not ready");
    assert_eq!(w.core.next("w1", "i1", T0 + 1), Ok(None));
}

/// Words queued for a window that closes follow it: not "not sent", they go in when it is back, in
/// order; after 12 hours away they are "window not open" (the phone offers to bring it back).
#[test]
fn e10c_words_wait_for_a_closed_window_and_go_in_when_it_is_back() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    for t in ["one", "two"] {
        w.send(
            json!({"type": "task.say", "schema": 1, "task_id": task, "text": t}),
            T0,
            300_000,
        );
    }
    w.ack_all(T0);
    let a = w.core.next("w1", "i1", T0).unwrap().unwrap();
    w.events(
        "w1",
        "i1",
        vec![(1, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    w.core.tick(T0 + 5 * 60_000);
    assert!(
        w.ack_all(T0).iter().all(|v| v["type"] != "task.say.result"),
        "words for a window closed wait for it"
    );
    // The window is back (resumed on the computer): both go in, in order.
    w.hello("w1", "i2");
    w.ack_all(T0);
    let again = w.core.next("w1", "i2", T0 + 5 * 60_000).unwrap().unwrap();
    assert_eq!(again.cmd_id, a.cmd_id);
    assert_eq!(again.kind, CmdKind::Say { text: "one".into() });
    w.core.result(
        CmdResult {
            cmd_id: again.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 5 * 60_000 + 1,
    );
    let b = w
        .core
        .next("w1", "i2", T0 + 5 * 60_000 + 1)
        .unwrap()
        .unwrap();
    assert_eq!(b.kind, CmdKind::Say { text: "two".into() });

    // Words waiting for a window that never comes back: "window not open" after 12 hours.
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "three"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    w.events(
        "w1",
        "i1",
        vec![(1, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    w.core.tick(T0 + 1_000);
    w.core.tick(T0 + 11 * 3_600_000);
    assert!(w.ack_all(T0).iter().all(|v| v["type"] != "task.say.result"));
    w.core.tick(T0 + 1_000 + 12 * 3_600_000);
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.say.result" && v["outcome"] == "window_closed")
    );
}

/// What a task left running, piece by piece, and one piece stopped from the phone: the list carries
/// each piece's id, kind and plain words; `task.background.stop` goes to the window as `stop_task`;
/// once stopped it is off the list at once and the phone is told.
#[test]
fn e10d_background_pieces_listed_and_one_stopped() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::Background {
                n: 2,
                tasks: vec![
                    BackgroundItem {
                        id: Some("b1".into()),
                        r#type: "shell".into(),
                        what: "run all tests".into(),
                    },
                    BackgroundItem {
                        id: Some("a1".into()),
                        r#type: "subagent".into(),
                        what: "sync the docs".into(),
                    },
                ],
            },
        )],
    )
    .unwrap();
    let t = w.core.ledger().snapshot().tasks[0].clone();
    let b = t.background.expect("left running");
    assert_eq!(b.n, 2);
    assert_eq!(b.items.len(), 2);
    assert_eq!(b.items[0].id.as_deref(), Some("b1"));
    assert_eq!(b.items[0].kind, "shell");
    assert_eq!(b.items[0].what.as_deref(), Some("run all tests"));
    assert!(b.items[0].since.is_some());
    // `claude agents` says busy while that work goes on: not taken for a new turn, the line keeps
    // saying which (a phone showed "thinking of the next step" for two background commands).
    let seen = AgentSeen {
        session: "w1".into(),
        status: "busy".into(),
        name: None,
        background: false,
        waiting_for: None,
        app: None,
    };
    w.core.reconcile(std::slice::from_ref(&seen), T0 + 500);
    w.core.reconcile(std::slice::from_ref(&seen), T0 + 600);
    let t = w.core.ledger().snapshot().tasks[0].clone();
    assert!(t.busy);
    assert_eq!(
        t.background.as_ref().map(|b| b.n),
        Some(2),
        "still the work left running"
    );
    w.ack_all(T0);
    w.send(
        json!({"type": "task.background.stop", "schema": 1, "task_id": task, "bg_id": "b1"}),
        T0 + 1_000,
        300_000,
    );
    w.ack_all(T0);
    let c = w.core.next("w1", "i1", T0 + 1_000).unwrap().unwrap();
    assert_eq!(
        c.kind,
        CmdKind::StopTask {
            task_id: "b1".into()
        }
    );
    w.core.result(
        CmdResult {
            cmd_id: c.cmd_id,
            outcome: "stopped".into(),
            message: None,
        },
        T0 + 2_000,
    );
    let got = w.ack_all(T0);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.background.stop.result")
        .expect("the phone is told");
    assert_eq!(r["outcome"], "stopped");
    assert_eq!(r["bg_id"], "b1");
    let b = w.core.ledger().snapshot().tasks[0]
        .background
        .clone()
        .unwrap();
    assert_eq!(b.n, 1);
    assert_eq!(b.items.len(), 1);
    assert_eq!(b.items[0].id.as_deref(), Some("a1"));
    // A piece not on the list (already ended): the phone is told at once, nothing goes to the window.
    w.send(
        json!({"type": "task.background.stop", "schema": 1, "task_id": task, "bg_id": "zz"}),
        T0 + 3_000,
        300_000,
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.background.stop.result" && v["outcome"] == "not_running")
    );
    assert_eq!(w.core.next("w1", "i1", T0 + 3_000), Ok(None));
}

#[test]
fn e11_stop_and_detail_from_events() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.events(
        "w1",
        "i1",
        vec![
            (
                1,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: "fix the resend".into(),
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
    // A repeat of the same (instance, seq) is dropped.
    w.events(
        "w1",
        "i1",
        vec![(
            3,
            EventKind::ToolStart {
                tool: "Bash".into(),
                call_id: Some("k1".into()),
                agent: None,
                command: Some("npm test".into()),
                file: None,
                what: None,
                brief: None,
            },
        )],
    )
    .unwrap();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    let got = w.ack_all(T0);
    let d = &got[1];
    assert_eq!(
        d["running"],
        json!([{"command": "npm test", "since": pocketpane_ledger::iso(T0 + 3)}])
    );
    assert_eq!(d["commands"].as_array().unwrap().len(), 1);
    assert_eq!(d["messages"][0]["via"], "pc");
    let t = w.core.ledger().task(&task).unwrap();
    assert!(t.busy);
    assert_eq!(t.last_command.as_deref(), Some("npm test"));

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
            outcome: "stopped".into(),
            message: None,
        },
        T0 + 10,
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.stop.result" && v["outcome"] == "stopped")
    );
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    assert_eq!(d["running"], json!([]));
    assert!(!w.core.ledger().task(&task).unwrap().busy);
    // The turn is over: the stop still goes to the open window (C12: background commands and
    // subagents outlive the turn); the plugin answers not_running when nothing is left.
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
            outcome: "not_running".into(),
            message: None,
        },
        T0 + 20,
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.stop.result" && v["outcome"] == "not_running")
    );

    // Claude's text and the end of the turn; the tool finishing clears running.
    w.events(
        "w1",
        "i1",
        vec![
            (
                4,
                EventKind::TurnStart {
                    turn_id: Some("u2".into()),
                    agent: None,
                },
            ),
            (
                5,
                EventKind::ToolStart {
                    tool: "Bash".into(),
                    call_id: Some("k2".into()),
                    agent: None,
                    command: Some("ls".into()),
                    file: None,
                    what: None,
                    brief: None,
                },
            ),
            (
                6,
                EventKind::ToolDone {
                    tool: "Bash".into(),
                    call_id: Some("k2".into()),
                    is_error: false,
                    background_task: None,
                    output_file: None,
                    drawing: None,
                },
            ),
            (
                7,
                EventKind::Text {
                    turn_id: Some("u2".into()),
                    step: None,
                    mid: None,
                    text: "all set".into(),
                },
            ),
            (
                8,
                EventKind::TurnComplete {
                    turn_id: Some("u2".into()),
                    agent: None,
                    aborted: false,
                    reason: None,
                    ms: None,
                },
            ),
        ],
    )
    .unwrap();
    let got = w.ack_all(T0);
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .expect("pushed to a phone that has it open");
    assert_eq!(d["running"], json!([]));
    let m = d["messages"].as_array().unwrap();
    assert_eq!(m[m.len() - 2]["who"], "claude");
    // Then how the turn ended.
    assert_eq!(m[m.len() - 1]["kind"], "turn");
    assert!(!w.core.ledger().task(&task).unwrap().busy);

    // Window closed: its task's window is closed.
    w.events(
        "w1",
        "i1",
        vec![(9, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    assert_eq!(
        w.core.ledger().task(&task).unwrap().window,
        pocketpane_protocol::sync::WindowState::Closed
    );
}

/// What Claude says mid-turn, a step at a time: each step's words are
/// their own message, pieces of one step join, words before a tool call say `mid`, the computer's
/// words reach an open detail at once, and the work log keeps each turn's last words only.
#[test]
fn e11b_words_a_step_at_a_time() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let said = |turn: &str, step: Option<u32>, mid: Option<bool>, text: &str| EventKind::Text {
        turn_id: Some(turn.into()),
        step,
        mid,
        text: text.into(),
    };
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::Prompt {
                origin: "pc".into(),
                text: "count the files".into(),
                attachments: None,
                images: None,
            },
        )],
    )
    .unwrap();
    let got = w.ack_all(T0);
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .expect("the computer's words reach an open detail at once");
    assert_eq!(d["messages"][0]["text"], "count the files");
    w.events(
        "w1",
        "i1",
        vec![
            (
                2,
                EventKind::TurnStart {
                    turn_id: Some("u1".into()),
                    agent: None,
                },
            ),
            (3, said("u1", Some(0), Some(true), "let me take a look")),
            (4, said("u1", Some(0), Some(true), " folder.")),
        ],
    )
    .unwrap();
    let got = w.ack_all(T0);
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .expect("mid-turn words are pushed while the turn runs");
    let m = d["messages"].as_array().unwrap();
    assert_eq!(m.len(), 2);
    assert_eq!(m[1]["text"], "let me take a look folder.");
    assert_eq!(m[1]["mid"], true);
    w.events(
        "w1",
        "i1",
        vec![
            (5, said("u1", Some(2), None, "There are 2 files.")),
            (
                6,
                EventKind::TurnComplete {
                    turn_id: Some("u1".into()),
                    agent: None,
                    aborted: false,
                    reason: None,
                    ms: None,
                },
            ),
        ],
    )
    .unwrap();
    let got = w.ack_all(T0);
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    let m = d["messages"].as_array().unwrap();
    assert_eq!(m.len(), 4);
    assert_eq!(m[2]["text"], "There are 2 files.");
    assert!(
        m[2].get("mid").is_none(),
        "a turn's last words carry no mid"
    );
    // How the turn ended, a note line under its last words.
    assert_eq!(m[3]["who"], "note");
    assert_eq!(m[3]["kind"], "turn");
    assert_eq!(m[3]["outcome"], "done");
    let log = w.core.worklog(&pocketpane_ledger::iso(T0)[..10]);
    assert!(log.contains("There are 2 files."), "{log}");
    assert!(
        !log.contains("let me take a look"),
        "mid-turn words stay out: {log}"
    );
}

/// What Claude is doing inside a model request reaches an open detail as `live` while the task is
/// busy (thinking, its words so far, the tool call being written), keeps its clock while the phase
/// stays, and goes when the step ends.
#[test]
fn e11d_what_it_is_doing_this_moment() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "live": true}),
        T0,
        300_000,
    );
    // What the phone has: the whole detail, then each append put on it.
    let mut have = Value::Null;
    let mut bytes: Vec<usize> = vec![];
    let mut take = |got: Vec<Value>, have: &mut Value| {
        for v in got {
            match v["type"].as_str() {
                Some("task.detail") => *have = v,
                Some("task.detail.append") => {
                    bytes.push(v.to_string().len());
                    apply_append(have, &v);
                    have["seq"] = v["seq"].clone();
                }
                _ => {}
            }
        }
        bytes.last().copied().unwrap_or(0)
    };
    take(w.ack_all(T0), &mut have);
    assert!(have.get("live").is_none());
    let live =
        |phase: &str, tool: Option<&str>, what: Option<&str>, text: Option<&str>| EventKind::Live {
            turn_id: Some("u1".into()),
            step: Some(0),
            phase: phase.into(),
            tool: tool.map(Into::into),
            what: what.map(Into::into),
            text: text.map(Into::into),
        };
    let start = EventKind::TurnStart {
        turn_id: Some("u1".into()),
        agent: None,
    };
    w.events(
        "w1",
        "i1",
        vec![
            (1, start),
            (2, live("thinking", None, None, Some("not shown"))),
        ],
    )
    .unwrap();
    take(w.ack_all(T0), &mut have);
    assert_eq!(have["live"]["phase"], "thinking");
    assert!(have["live"].get("text").is_none(), "{have}");
    let long = "Let me look at the code. ".repeat(200);
    w.events(
        "w1",
        "i1",
        vec![(3, live("writing", None, None, Some(&long)))],
    )
    .unwrap();
    let first = take(w.ack_all(T0), &mut have);
    assert_eq!(have["live"]["phase"], "writing");
    assert_eq!(have["live"]["text"], long.as_str());
    let since = have["live"]["since"].clone();
    // The words grew: only what was added goes, not all of them again.
    let longer = format!("{long}One more change.");
    w.events(
        "w1",
        "i1",
        vec![(4, live("writing", None, None, Some(&longer)))],
    )
    .unwrap();
    let next = take(w.ack_all(T0), &mut have);
    assert_eq!(have["live"]["text"], longer.as_str());
    assert_eq!(
        have["live"]["since"], since,
        "the clock goes on in the same phase"
    );
    assert!(
        next < 400 && first > 4000,
        "the first {first} bytes, the next only what was added: {next}"
    );
    w.events(
        "w1",
        "i1",
        vec![(
            5,
            live("tool", Some("Edit"), Some("app.ts"), Some("dropped")),
        )],
    )
    .unwrap();
    take(w.ack_all(T0), &mut have);
    assert_eq!(have["live"]["phase"], "tool");
    assert_eq!(have["live"]["tool"], "Edit");
    assert_eq!(have["live"]["what"], "app.ts");
    assert!(have["live"].get("text").is_none());
    // The step ends: its words as a message, the moment gone, in one push.
    let said = EventKind::Text {
        turn_id: Some("u1".into()),
        step: Some(0),
        mid: Some(true),
        text: "Let me look at the code.".into(),
    };
    w.events(
        "w1",
        "i1",
        vec![(6, said), (7, live("done", None, None, None))],
    )
    .unwrap();
    take(w.ack_all(T0), &mut have);
    assert!(have.get("live").is_none(), "{have}");
    let m = have["messages"].as_array().unwrap();
    assert_eq!(m.last().unwrap()["text"], "Let me look at the code.");
    // A turn stopped in the middle of a step takes it away too.
    w.events("w1", "i1", vec![(8, live("thinking", None, None, None))])
        .unwrap();
    take(w.ack_all(T0), &mut have);
    assert_eq!(have["live"]["phase"], "thinking");
    let over = EventKind::TurnComplete {
        turn_id: Some("u1".into()),
        agent: None,
        aborted: true,
        reason: None,
        ms: None,
    };
    w.events("w1", "i1", vec![(9, over)]).unwrap();
    take(w.ack_all(T0), &mut have);
    assert!(have.get("live").is_none(), "{have}");
}

/// A phone from before 2026-12-09 (it does not say it shows `live`) gets what it always got: no
/// `live`, and nothing at all sent for a moment that changed nothing else.
#[test]
fn e11e_a_phone_from_before_is_sent_nothing_new() {
    for ask in [
        json!({"type": "task.detail.request", "schema": 1, "append": true}),
        json!({"type": "task.detail.request", "schema": 1}),
        // Without appends the words would go whole every time: not sent either.
        json!({"type": "task.detail.request", "schema": 1, "live": true}),
    ] {
        let mut w = world();
        w.hello("w1", "i1");
        let task = w.core.ledger().snapshot().tasks[0].id.clone();
        let mut ask = ask;
        ask["task_id"] = json!(task);
        w.send(ask, T0, 300_000);
        w.ack_all(T0);
        let live = |n: u64, phase: &str, text: Option<&str>| {
            (
                n,
                EventKind::Live {
                    turn_id: Some("u1".into()),
                    step: Some(0),
                    phase: phase.into(),
                    tool: None,
                    what: None,
                    text: text.map(Into::into),
                },
            )
        };
        let start = EventKind::TurnStart {
            turn_id: Some("u1".into()),
            agent: None,
        };
        w.events("w1", "i1", vec![(1, start)]).unwrap();
        w.ack_all(T0);
        w.events("w1", "i1", vec![live(2, "thinking", None)])
            .unwrap();
        w.events("w1", "i1", vec![live(3, "writing", Some("Let me lo"))])
            .unwrap();
        w.events("w1", "i1", vec![live(4, "writing", Some("Let me look"))])
            .unwrap();
        w.events("w1", "i1", vec![live(5, "done", None)]).unwrap();
        let got = w.ack_all(T0);
        assert!(
            !got.iter()
                .any(|v| v["type"] == "task.detail" || v["type"] == "task.detail.append"),
            "nothing of the moment to a phone that does not show it: {got:?}"
        );
        // Its words still come as they always did.
        let said = EventKind::Text {
            turn_id: Some("u1".into()),
            step: Some(0),
            mid: Some(true),
            text: "Let me look".into(),
        };
        w.events("w1", "i1", vec![(6, said)]).unwrap();
        let got = w.ack_all(T0);
        let all = got.iter().map(Value::to_string).collect::<String>();
        assert!(
            all.contains("Let me look") && !all.contains("\"live\""),
            "{all}"
        );
    }
}

/// The words as they come go to a phone every [`LIVE_DETAIL_GAP`], to one whose line is slow at
/// the usual [`DETAIL_GAP`] (2026-12-09: a line that took ten seconds a message lost the phone's
/// heartbeat, and it connected anew over and over).
#[test]
fn e11f_the_words_come_often_only_on_a_quick_line() {
    // (the phone says it shows `live`, its line is slow) → how long until the words are pushed.
    for (shows, slow, gap) in [
        (true, false, LIVE_DETAIL_GAP),
        (true, true, DETAIL_GAP),
        (false, false, DETAIL_GAP),
    ] {
        let mut w = world();
        w.core.set_detail_gap(DETAIL_GAP);
        w.core.set_slow_for_test(PHONE, slow);
        w.hello("w1", "i1");
        let task = w.core.ledger().snapshot().tasks[0].id.clone();
        w.send(
            json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "live": shows}),
            T0,
            300_000,
        );
        w.ack_all(T0);
        let at = |w: &mut World, seq: u64, kind: EventKind, now: u64| {
            w.core
                .events(
                    Events {
                        window: "w1".into(),
                        instance: "i1".into(),
                        events: vec![Event { seq, at: now, kind }],
                    },
                    now,
                )
                .unwrap();
        };
        let words = |text: &str| EventKind::Live {
            turn_id: Some("u1".into()),
            step: Some(0),
            phase: "writing".into(),
            tool: None,
            what: None,
            text: Some(text.into()),
        };
        let start = EventKind::TurnStart {
            turn_id: Some("u1".into()),
            agent: None,
        };
        let pushed = |got: &[Value]| {
            got.iter()
                .filter(|v| v["type"] == "task.detail.append")
                .count()
        };
        at(&mut w, 1, start, T0 + 10);
        at(&mut w, 2, words("one"), T0 + 20);
        w.core.tick(T0 + gap - 100);
        assert_eq!(
            pushed(&w.ack_all(T0 + gap - 100)),
            0,
            "shows {shows}, slow {slow}: not before {gap} ms"
        );
        w.core.tick(T0 + gap);
        let got = w.ack_all(T0 + gap);
        assert_eq!(pushed(&got), 1, "shows {shows}, slow {slow}: {got:?}");
        let all = got.iter().map(Value::to_string).collect::<String>();
        assert_eq!(all.contains("\"live\""), shows, "{all}");
    }
}

/// Reads, edits and helpers are steps; a failed command is marked;
/// the turn's start is kept so a message said after it shows as waiting; the turn's end says how
/// long it took or that it was stopped.
#[test]
fn e11c_steps_and_how_a_turn_ended() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let start = |seq: u64,
                 id: &str,
                 tool: &str,
                 file: Option<&str>,
                 what: Option<&str>,
                 cmd: Option<&str>,
                 agent: Option<&str>| {
        (
            seq,
            EventKind::ToolStart {
                tool: tool.into(),
                call_id: Some(id.into()),
                agent: agent.map(Into::into),
                command: cmd.map(Into::into),
                file: file.map(Into::into),
                what: what.map(Into::into),
                brief: None,
            },
        )
    };
    let done = |seq: u64, id: &str, tool: &str, is_error: bool| {
        (
            seq,
            EventKind::ToolDone {
                tool: tool.into(),
                call_id: Some(id.into()),
                is_error,
                background_task: None,
                output_file: None,
                drawing: None,
            },
        )
    };
    w.events(
        "w1",
        "i1",
        vec![
            (
                1,
                EventKind::TurnStart {
                    turn_id: Some("u1".into()),
                    agent: None,
                },
            ),
            start(2, "c1", "Read", Some("/abs/other/a.rs"), None, None, None),
            done(3, "c1", "Read", false),
            start(4, "c2", "Bash", None, None, Some("cargo test"), None),
            done(5, "c2", "Bash", true),
            start(
                6,
                "c3",
                "Agent",
                None,
                Some("look up the references"),
                None,
                None,
            ),
            // The helper's own steps are not listed.
            start(7, "c4", "Read", Some("/abs/x.rs"), None, None, Some("a1")),
            start(8, "c5", "TodoWrite", None, None, None, None),
        ],
    )
    .unwrap();
    let got = w.ack_all(T0);
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .expect("steps are pushed");
    assert!(d["turn_started_at"].is_string());
    let s = d["steps"].as_array().unwrap();
    assert_eq!(s.len(), 2, "{s:?}");
    assert_eq!(s[0]["kind"], "read");
    assert_eq!(s[0]["file"], "/abs/other/a.rs");
    assert_eq!(s[1]["kind"], "agent");
    assert_eq!(s[1]["what"], "look up the references");
    assert!(s[1].get("done_at").is_none(), "the helper is still out");
    let c = d["commands"].as_array().unwrap();
    assert_eq!(c[0]["command"], "cargo test");
    assert_eq!(c[0]["error"], true);
    w.events(
        "w1",
        "i1",
        vec![
            done(9, "c3", "Agent", false),
            (
                10,
                EventKind::TurnComplete {
                    turn_id: Some("u1".into()),
                    agent: None,
                    aborted: true,
                    reason: None,
                    ms: Some(65_000),
                },
            ),
        ],
    )
    .unwrap();
    let got = w.ack_all(T0);
    let d = got
        .iter()
        .rev()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    assert!(d["steps"][1]["done_at"].is_string(), "the helper came back");
    let m = d["messages"].as_array().unwrap();
    let end = m.last().unwrap();
    assert_eq!(end["who"], "note");
    assert_eq!(end["kind"], "turn");
    assert_eq!(end["outcome"], "stopped");
    assert_eq!(end["ms"], 65_000);
}

#[test]
fn e12_rebuild_drops_old_epoch_messages() {
    let mut w = world();
    w.hello("w1", "i1");
    w.core.take_out();
    w.core.rebuild("ep2", T0);
    assert!(w.got().is_empty(), "rebuilding says nothing by itself");
    w.core.announce(T0);
    // Nothing of the old epoch is resent; phones get the new snapshot.
    let got = w.got();
    assert_eq!(got.len(), 1);
    assert_eq!(
        (
            got[0].1["type"].as_str(),
            got[0].1["epoch"].as_str(),
            got[0].1["version"].as_u64()
        ),
        (Some("ledger.snapshot"), Some("ep2"), Some(1))
    );
    w.core.tick(T0 + 2000);
    let again = w.got();
    assert_eq!(again.len(), 1, "only the new snapshot is resent");
    assert_eq!(again[0].1["epoch"], "ep2");
}

#[test]
fn e13_reconnected_resends_at_once() {
    // architecture.md: after reconnecting, send what is not acked straight away, not at the
    // next step of the back-off (which may be 30 s away).
    let mut w = world();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
        60_000,
    );
    w.core.take_out();
    w.core.tick(T0 + 2000);
    w.core.tick(T0 + 6000);
    w.core.take_out();
    // Next resend would be at T0 + 14 000.
    w.core.reconnected(T0 + 7000);
    let again = w.got();
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].1["type"], "ledger.snapshot");
    // And the back-off starts over from there.
    w.core.tick(T0 + 8999);
    assert!(w.core.take_out().is_empty());
    w.core.tick(T0 + 9000);
    assert_eq!(w.core.take_out().len(), 1);
}

#[test]
fn e14_hook_cancelled_means_answered_on_the_computer() {
    // C8 (real window): when the person answers the terminal's own dialog first, Claude Code
    // cancels the plugin's PermissionRequest hook (`aborted`) before the tool starts. That is the
    // computer answering first, so the phones are told `answered_on_pc` and a later phone answer
    // `handled_on_pc` (it was `window_gone`, which made the phone say the window went away).
    let mut w = world();
    w.hello("w1", "i1");
    bash_card(&mut w, "c1");
    w.ack_all(T0);
    w.core.settled("c1", Settled::Aborted, T0);
    assert_eq!(w.ack_all(T0)[0]["ops"][0]["reason"], "answered_on_pc");
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c1", "choice": "allow"}),
        T0,
        300_000,
    );
    assert_eq!(w.ack_all(T0)[1]["outcome"], "handled_on_pc");
}

#[test]
fn e15_the_phone_list_changes_while_running() {
    // C9: pairing allows and removes phones while the core runs; the engine takes the new list.
    let mut w = world();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
        60_000,
    );
    assert_eq!(w.types(), ["msg.ack", "ledger.snapshot"]);
    // The phone is removed: what it sends is not taken, nothing goes to it, its outbox is dropped.
    w.core.set_phones(vec![], T0);
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
        60_000,
    );
    assert!(w.core.take_out().is_empty());
    w.core.tick(T0 + 10_000);
    assert!(
        w.core.take_out().is_empty(),
        "no resends to a removed phone"
    );
    // Allowed again: it is served.
    w.core.set_phones(
        vec![Peer {
            id: PHONE.into(),
            agree_pub: w.phone.agree_pub(),
        }],
        T0,
    );
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
        60_000,
    );
    assert_eq!(w.types(), ["msg.ack", "ledger.snapshot"]);
    assert_eq!(w.core.phones().len(), 1);
}

#[test]
fn e16_card_title_is_what_claude_wrote_not_fixed_text() {
    // C10 (simulator in English): the phone shows "Run: {title}" for a command card and its own words
    // when there is no title, so the core sends Claude's description of the command, never fixed text.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    let mut ask = |id: &str, tool: &str, input: Value| {
        let r = w.core.card(
            CardRequest {
                window: "w1".into(),
                instance: "i1".into(),
                card_id: id.into(),
                tool: tool.into(),
                input,
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            T0,
        );
        assert_eq!(r, Ok(CardRoute::Ask));
    };
    ask(
        "c_d1",
        "Bash",
        json!({"command": "touch a.txt", "description": "Create empty file a.txt"}),
    );
    ask("c_d2", "Bash", json!({"command": "npm test"}));
    ask(
        "c_d3",
        "Write",
        json!({"file_path": "/x/a.txt", "content": "hi"}),
    );
    ask(
        "c_d4",
        "WebFetch",
        json!({"url": "https://example.com", "prompt": "read"}),
    );
    let cards: Vec<Value> = w
        .ack_all(T0)
        .into_iter()
        .filter(|v| v["type"] == "ledger.patch")
        .flat_map(|v| v["ops"].as_array().cloned().unwrap_or_default())
        .map(|op| op["item"].clone())
        .filter(|c| c["id"].is_string())
        .collect();
    let title = |id: &str| {
        cards
            .iter()
            .find(|c| c["id"] == id)
            .map(|c| c["title"].clone())
    };
    assert_eq!(title("c_d1"), Some(json!("Create empty file a.txt")));
    assert_eq!(
        title("c_d2"),
        Some(Value::Null),
        "no description: no title, the phone writes its own"
    );
    assert_eq!(title("c_d3"), Some(Value::Null));
    assert_eq!(title("c_d4"), Some(Value::Null));
}

#[test]
fn e17_plan_card_allow_always_and_allow_edits() {
    // C13: plan cards carry the plan; approving hands the plan back, rejecting hands the phone's
    // reason. allow_always adds the rule Claude Code itself suggested (never in the user's own
    // settings); allow_edits switches this window to accept edits.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    let ask = |w: &mut World,
               id: &str,
               tool: &str,
               input: Value,
               suggestions: Option<Value>,
               mode: Option<&str>| {
        let r = w.core.card(
            CardRequest {
                window: "w1".into(),
                instance: "i1".into(),
                card_id: id.into(),
                tool: tool.into(),
                input,
                suggestions,
                permission_mode: mode.map(String::from),
                agent: None,
                must_ask: false,
            },
            T0,
        );
        assert_eq!(r, Ok(CardRoute::Ask), "{id}");
    };
    let rule = json!({"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm test"}], "behavior": "allow", "destination": "localSettings"});
    let user_rule = json!({"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm:*"}], "behavior": "allow", "destination": "userSettings"});
    ask(
        &mut w,
        "c_plan",
        "ExitPlanMode",
        json!({"plan": "1. Write the test\n2. Make it pass"}),
        None,
        Some("plan"),
    );
    ask(
        &mut w,
        "c_b1",
        "Bash",
        json!({"command": "npm test"}),
        Some(json!([rule, user_rule])),
        None,
    );
    ask(
        &mut w,
        "c_b2",
        "Bash",
        json!({"command": "rm -rf build"}),
        Some(json!([user_rule])),
        None,
    );
    ask(
        &mut w,
        "c_e1",
        "Edit",
        json!({"file_path": "/x/a.ts", "old_string": "a", "new_string": "b"}),
        None,
        Some("default"),
    );
    ask(
        &mut w,
        "c_e2",
        "Write",
        json!({"file_path": "/x/b.ts", "content": "b"}),
        None,
        Some("acceptEdits"),
    );
    let cards: Vec<Value> = w
        .ack_all(T0)
        .into_iter()
        .filter(|v| v["type"] == "ledger.patch")
        .flat_map(|v| v["ops"].as_array().cloned().unwrap_or_default())
        .map(|op| op["item"].clone())
        .filter(|c| c["id"].is_string())
        .collect();
    let card = |id: &str| cards.iter().find(|c| c["id"] == id).cloned().unwrap();
    let plan = card("c_plan");
    assert_eq!(
        (plan["kind"].as_str(), plan["text"].as_str()),
        (Some("plan"), Some("1. Write the test\n2. Make it pass"))
    );
    assert_eq!(plan["choices"], json!(["approve", "reject"]));
    assert_eq!(
        card("c_b1")["choices"],
        json!(["allow", "allow_always", "deny", "explain"])
    );
    assert_eq!(
        card("c_b2")["choices"],
        json!(["allow", "deny", "explain"]),
        "only a user-level rule suggested: no allow_always"
    );
    assert_eq!(
        card("c_e1")["choices"],
        json!(["allow", "allow_edits", "deny"])
    );
    assert_eq!(
        card("c_e2")["choices"],
        json!(["allow", "deny"]),
        "already accepting edits"
    );

    let answer = |w: &mut World, id: &str, body: Value| {
        let mut b = body;
        b["type"] = json!("card.answer");
        b["schema"] = json!(1);
        b["card_id"] = json!(id);
        w.send(b, T0, 300_000);
        w.ack_all(T0);
        match w.core.decision(id, T0) {
            Decision::Decided { decision } => decision,
            other => panic!("{id}: {other:?}"),
        }
    };
    assert_eq!(
        answer(&mut w, "c_plan", json!({"choice": "approve"})),
        json!({"behavior": "allow", "updatedInput": {"plan": "1. Write the test\n2. Make it pass"}})
    );
    // The whole command as the rule became the kind of command.
    let kept = json!({"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm test:*"}], "behavior": "allow", "destination": "localSettings"});
    assert_eq!(card("c_b1")["always"], "npm test");
    assert_eq!(
        answer(&mut w, "c_b1", json!({"choice": "allow_always"})),
        json!({"behavior": "allow", "updatedPermissions": [kept]}),
        "the user-level suggestion is left out"
    );
    assert_eq!(
        answer(&mut w, "c_e1", json!({"choice": "allow_edits"})),
        json!({"behavior": "allow", "updatedPermissions": [{"type": "setMode", "mode": "acceptEdits", "destination": "session"}]})
    );
    // Not offered on that card: unsupported, the card stays for the computer.
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_b2", "choice": "allow_always"}),
        T0,
        300_000,
    );
    assert!(
        w.ack_all(T0)
            .iter()
            .any(|v| v["type"] == "card.answer.result" && v["outcome"] == "unsupported")
    );

    // Rejecting a plan: the reason goes to Claude so it can rework the plan.
    ask(
        &mut w,
        "c_plan2",
        "ExitPlanMode",
        json!({"plan": "1. Ship it"}),
        None,
        Some("plan"),
    );
    w.ack_all(T0);
    let d = answer(
        &mut w,
        "c_plan2",
        json!({"choice": "reject", "reason": "Write the tests first"}),
    );
    assert_eq!(d["behavior"], "deny");
    let m = d["message"].as_str().unwrap();
    assert!(m.contains("Write the tests first") && m.is_ascii(), "{m}");
}

#[test]
fn e18_new_task_from_the_phone() {
    // C15: the folders windows work in are the projects; task.new becomes a launch for the daemon;
    // started, the task is in the ledger under the person's words and the window `claude --bg`
    // started joins it when it says hello.
    let mut w = world();
    w.core.project_seen("/work/code/couchship/", true, true, T0);
    w.core.project_seen("/work/gone", false, false, T0);
    let snap = w
        .ack_all(T0)
        .into_iter()
        .rev()
        .find(|v| v["type"] == "ledger.snapshot")
        .expect("a new project sends the whole ledger again");
    let projects = snap["projects"].as_array().unwrap();
    let pp = projects.iter().find(|p| p["name"] == "couchship").unwrap();
    assert_eq!(pp["path"], "/work/code/couchship");
    assert_eq!(
        (pp["git"].as_bool(), pp["exists"].as_bool()),
        (Some(true), Some(true))
    );
    let pid = pp["id"].as_str().unwrap().to_string();
    assert!(pid.starts_with("p_") && pid.len() == 14 && !pid.contains('/'));
    assert_eq!(
        project_id("/work/code/couchship"),
        pid,
        "same folder, same id"
    );
    // Seen again with nothing changed: no new whole ledger.
    w.core
        .project_seen("/work/code/couchship", true, true, T0 + 5);
    assert!(w.types().iter().all(|t| t != "ledger.snapshot"));

    let ask = |w: &mut World, body: Value| {
        let mut b = body;
        b["type"] = json!("task.new");
        b["schema"] = json!(1);
        w.send(b, T0, 300_000)
    };
    let result = |w: &mut World| {
        w.ack_all(T0)
            .into_iter()
            .find(|v| v["type"] == "task.new.result")
            .unwrap()
    };
    // Unknown project, a folder gone, a choice that cannot start: failed at once, nothing launched.
    ask(
        &mut w,
        json!({"project_id": "p_nope", "text": "x", "tier": "ask"}),
    );
    assert_eq!(result(&mut w)["outcome"], "failed");
    let gone = projects.iter().find(|p| p["name"] == "gone").unwrap()["id"].clone();
    ask(
        &mut w,
        json!({"project_id": gone, "text": "x", "tier": "ask"}),
    );
    assert_eq!(result(&mut w)["outcome"], "failed");
    ask(
        &mut w,
        json!({"project_id": pid, "text": "x", "tier": "official", "plan_first": true}),
    );
    assert_eq!(result(&mut w)["outcome"], "failed");
    assert!(w.core.take_launches().is_empty());

    // Started.
    let m = ask(
        &mut w,
        json!({"project_id": pid, "text": "tidy up the research notes", "tier": "ask", "worktree": true, "plan_first": false}),
    );
    w.ack_all(T0);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].msg_id, m);
    assert_eq!(l[0].request.dir.to_str(), Some("/work/code/couchship"));
    assert_eq!(
        (l[0].request.mode.as_str(), l[0].request.worktree),
        ("manual", true)
    );
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "3c723d67".into(),
            branch: Some("worktree-couchship-x".into()),
        }),
        Some("main".into()),
        T0 + 10,
    );
    let r = result(&mut w);
    assert_eq!(
        (r["outcome"].as_str(), r["new_msg_id"].as_str()),
        (Some("started"), Some(m.as_str()))
    );
    let task = r["task_id"].as_str().unwrap().to_string();
    let t = w.core.ledger().task(&task).unwrap().clone();
    assert_eq!(
        (t.name.as_str(), t.branch.as_deref(), t.busy),
        (
            "tidy up the research notes",
            Some("worktree-couchship-x"),
            true
        )
    );
    // `claude agents` does not list the new background session yet; looked at twice in its first
    // minutes it is not taken as gone (it read "window not open" for a while).
    w.core.reconcile(&[], T0 + 20_000);
    w.core.reconcile(&[], T0 + 40_000);
    let win = w
        .core
        .ledger()
        .windows()
        .iter()
        .find(|x| x.id == "3c723d67")
        .map(|x| x.state);
    assert_eq!(win, Some(WindowState::Open), "just started: still open");
    // Its window says hello with the whole session id: the same task, no second one.
    let tasks = w.core.ledger().snapshot().tasks.len();
    w.core.hello(
        Hello {
            window: "3c723d67-1b2c-4d5e-8f90-a1b2c3d4e5f6".into(),
            instance: "i9".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.0".into(),
            claude_version: None,
            surface: Some("none".into()),
            cwd: "/work/code/couchship/.claude/worktrees/couchship-x".into(),
            model: None,
            permission_mode: None,
            started_by: Some("bg".into()),
            session_started_ms: None,
        },
        Some("worktree-couchship-x".into()),
        T0 + 20,
    );
    assert_eq!(w.core.ledger().snapshot().tasks.len(), tasks);
    assert!(
        w.core
            .ledger()
            .windows()
            .iter()
            .any(|x| x.id.starts_with("3c723d67-") && x.task_id == task)
    );
    assert!(!w.core.ledger().windows().iter().any(|x| x.id == "3c723d67"));

    // Not trusted on the computer.
    let m = ask(
        &mut w,
        json!({"project_id": pid, "text": "y", "tier": "auto", "worktree": false}),
    );
    w.ack_all(T0);
    let l = w.core.take_launches();
    w.core
        .launched(&l[0], Err("Workspace not trusted".into()), None, T0 + 30);
    let r = result(&mut w);
    assert_eq!(
        (r["outcome"].as_str(), r["new_msg_id"].as_str()),
        (Some("not_trusted"), Some(m.as_str()))
    );
}

#[test]
fn e19_daily_batch_and_actions() {
    // C15, the Node version's pipeline P1-P8: a batch goes to the phones (and again when a phone
    // asks for the whole ledger); actions are recorded once per action_id; never leaves it out of
    // the next batch; a suggestion not in the batch kept is unknown_item; start opens a new task.
    let mut w = world();
    let b = |id: &str, rev: u64| {
        json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": id, "day": "2026-11-06", "revision": rev,
               "status": "ok", "valid_until": "2026-11-06T23:59:59Z", "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
               "suggestions": [{"item_id": "s_2026-11-06_01", "stable_key": "k1", "rank": 1, "title": "A", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false},
                               {"item_id": "s_2026-11-06_02", "stable_key": "k2", "rank": 2, "title": "B", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false}], "revisit": []})
    };
    assert_eq!(w.core.daily_batch(b("b1", 1), T0), Ok(()));
    let got = w.ack_all(T0);
    let sent = got
        .iter()
        .find(|v| v["type"] == "daily.batch")
        .expect("sent to the phone");
    assert_eq!(
        (sent["batch_id"].as_str(), sent["device_id"].as_str()),
        (Some("b1"), Some(PC))
    );
    assert!(w.core.daily_batch(b("b0", 1), T0).is_err(), "not newer");

    let act = |w: &mut World, body: Value| {
        let mut x = body;
        x["type"] = json!("daily.action");
        x["schema"] = json!(1);
        w.send(x, T0, 300_000);
        w.ack_all(T0)
            .into_iter()
            .find(|v| v["type"] == "daily.action.result")
            .unwrap()
    };
    let r = act(
        &mut w,
        json!({"action_id": "a1", "batch_id": "b1", "item_id": "s_2026-11-06_01", "stable_key": "k1", "action": "ignore"}),
    );
    assert_eq!(
        (r["action_id"].as_str(), r["outcome"].as_str()),
        (Some("a1"), Some("applied"))
    );
    assert!(
        w.core
            .daily()
            .ignored
            .contains(&("k1".to_string(), "2026-11-06".to_string()))
    );
    // The same action_id again (a new msg_id): already_applied, not done twice.
    let r = act(
        &mut w,
        json!({"action_id": "a1", "batch_id": "b1", "item_id": "s_2026-11-06_01", "stable_key": "k1", "action": "ignore"}),
    );
    assert_eq!(r["outcome"], "already_applied");
    // Never: the next batch leaves it out.
    let r = act(
        &mut w,
        json!({"action_id": "a2", "batch_id": "b1", "item_id": "s_2026-11-06_02", "stable_key": "k2", "action": "never"}),
    );
    assert_eq!(r["outcome"], "applied");
    w.core.daily_batch(b("b2", 2), T0).unwrap();
    let got = w.ack_all(T0);
    let sent = got.iter().find(|v| v["type"] == "daily.batch").unwrap();
    let keys: Vec<&str> = sent["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["k1"]);
    // On a whole-ledger request the phone gets the batch too.
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "reason": "connected"}),
        T0,
        300_000,
    );
    let types: Vec<String> = w
        .ack_all(T0)
        .iter()
        .map(|v| v["type"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(
        types.contains(&"ledger.snapshot".to_string())
            && types.contains(&"daily.batch".to_string()),
        "{types:?}"
    );
    // An old batch's item still in the new batch (k1 is in b2): matched by stable_key, applied
    // (this used to assert unknown_item). Not in the new batch any more: unknown_item, nothing
    // changed. Undo never: needs no item. k1 was ignored today: a different action is `conflict`
    // until undone.
    let r = act(
        &mut w,
        json!({"action_id": "a2c", "batch_id": "b1", "stable_key": "k1", "action": "never"}),
    );
    assert_eq!(r["outcome"], "conflict");
    let r = act(
        &mut w,
        json!({"action_id": "a2d", "batch_id": "b1", "stable_key": "k1", "action": "unignore"}),
    );
    assert_eq!(r["outcome"], "applied");
    let r = act(
        &mut w,
        json!({"action_id": "a3", "batch_id": "b1", "item_id": "s_2026-11-06_01", "stable_key": "k1", "action": "never"}),
    );
    assert_eq!(r["outcome"], "applied");
    assert!(w.core.daily().never.contains_key("k1"));
    let r = act(
        &mut w,
        json!({"action_id": "a3b", "batch_id": "b1", "item_id": "s_2026-11-06_09", "stable_key": "k9", "action": "never"}),
    );
    assert_eq!(r["outcome"], "unknown_item");
    assert!(!w.core.daily().never.contains_key("k9"));
    let r = act(
        &mut w,
        json!({"action_id": "a3c", "batch_id": "b2", "stable_key": "k1", "action": "unnever"}),
    );
    assert_eq!(r["outcome"], "applied");
    let r = act(
        &mut w,
        json!({"action_id": "a4", "batch_id": "b2", "stable_key": "k2", "action": "unnever"}),
    );
    assert_eq!(r["outcome"], "applied");
    assert!(!w.core.daily().never.contains_key("k2"));

    // Start: a new task in the project, its window in the result.
    w.core.project_seen("/work/code/couchship", true, true, T0);
    w.ack_all(T0);
    let pid = project_id("/work/code/couchship");
    w.send(json!({"type": "daily.action", "schema": 1, "action_id": "a5", "batch_id": "b2", "item_id": "s_2026-11-06_01", "stable_key": "k1",
                  "action": "start", "start_text": "Do A", "project_key": pid, "task": {"tier": "ask", "worktree": false}}), T0, 300_000);
    w.ack_all(T0);
    let l = w.core.take_launches();
    assert_eq!(
        (l.len(), l[0].request.text.as_str(), l[0].request.worktree),
        (1, "Do A", false)
    );
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "3c723d67".into(),
            branch: None,
        }),
        Some("main".into()),
        T0 + 1,
    );
    let r = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "daily.action.result")
        .unwrap();
    assert_eq!(
        (
            r["outcome"].as_str(),
            r["detail"]["task_ref"]["window"].as_str()
        ),
        (Some("applied"), Some("3c723d67"))
    );
    assert!(
        w.core
            .ledger()
            .snapshot()
            .tasks
            .iter()
            .any(|t| t.name == "Do A")
    );
    // The same suggestion started again (another phone): already_applied.
    w.send(json!({"type": "daily.action", "schema": 1, "action_id": "a5b", "batch_id": "b2", "stable_key": "k1",
                  "action": "start", "start_text": "Do A", "project_key": pid}), T0, 300_000);
    let r = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "daily.action.result")
        .unwrap();
    assert_eq!(r["outcome"], "already_applied");
    assert!(w.core.take_launches().is_empty());
    // The starter failing: failed with the reason.
    w.send(json!({"type": "daily.action", "schema": 1, "action_id": "a6", "batch_id": "b2", "item_id": "s_2026-11-06_02", "stable_key": "k2",
                  "action": "start", "start_text": "Do A again", "project_key": pid}), T0, 300_000);
    w.ack_all(T0);
    let l = w.core.take_launches();
    w.core
        .launched(&l[0], Err("not logged in".into()), None, T0 + 2);
    let r = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "daily.action.result")
        .unwrap();
    assert_eq!(
        (r["outcome"].as_str(), r["reason"].as_str()),
        (Some("failed"), Some("not logged in"))
    );
}

#[test]
fn e20_reconcile_with_claude_agents() {
    // C16, architecture.md "mismatch check": every so often `claude agents --json` is compared
    // with the ledger; the windows' real state wins and each fix is logged. A terminal or
    // background window is gone, a desktop app session collapsed, only after it is missing twice in
    // a row (one just opened may not be listed yet).
    let mut w = world();
    let hi = |w: &mut World, id: &str, surface: &str| {
        w.core.hello(
            Hello {
                window: id.into(),
                instance: format!("i_{id}"),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: format!("/work/{id}"),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            None,
            T0,
        );
    };
    hi(&mut w, "aaaaaaaa-0000-0000-0000-000000000001", "terminal");
    hi(&mut w, "bbbbbbbb-0000-0000-0000-000000000002", "terminal");
    hi(&mut w, "cccccccc-0000-0000-0000-000000000003", "desktop");
    w.ack_all(T0);
    let seen = |id: &str, status: &str| AgentSeen {
        session: id.into(),
        status: status.into(),
        name: None,
        background: false,
        waiting_for: None,
        app: None,
    };
    let busy = |w: &World, id: &str| {
        w.core
            .ledger()
            .windows()
            .iter()
            .find(|x| x.id == id)
            .unwrap()
            .busy
    };
    let state = |w: &World, id: &str| {
        w.core
            .ledger()
            .windows()
            .iter()
            .find(|x| x.id == id)
            .unwrap()
            .state
    };
    // a is busy but the ledger had it idle; b is missing once: nothing yet; c is a desktop window.
    // The checks run long after hello: a plugin heard in the last 90 s keeps its window open
    // (e20b), and these plugins said nothing since.
    let fixes = w.core.reconcile(
        &[seen("aaaaaaaa-0000-0000-0000-000000000001", "busy")],
        T0 + 100_000,
    );
    assert!(busy(&w, "aaaaaaaa-0000-0000-0000-000000000001"));
    assert_eq!(fixes.len(), 1, "{fixes:?}");
    assert_eq!(
        state(&w, "bbbbbbbb-0000-0000-0000-000000000002"),
        WindowState::Open
    );
    // a idle now; b missing a second time: gone; c, a desktop app session, missing a second time:
    // collapsed, not gone (it used to be never touched and stay open).
    let fixes = w.core.reconcile(
        &[seen("aaaaaaaa-0000-0000-0000-000000000001", "idle")],
        T0 + 130_000,
    );
    assert!(!busy(&w, "aaaaaaaa-0000-0000-0000-000000000001"));
    assert_eq!(
        state(&w, "bbbbbbbb-0000-0000-0000-000000000002"),
        WindowState::Closed
    );
    assert_eq!(
        state(&w, "cccccccc-0000-0000-0000-000000000003"),
        WindowState::Collapsed
    );
    assert_eq!(fixes.len(), 3, "{fixes:?}");
    // All agrees: nothing to fix, nothing sent.
    assert!(
        w.core
            .reconcile(
                &[seen("aaaaaaaa-0000-0000-0000-000000000001", "idle")],
                T0 + 160_000
            )
            .is_empty()
    );
    assert!(w.ack_all(T0).iter().any(|v| v["type"] == "ledger.patch"));
    assert!(
        w.core
            .reconcile(
                &[seen("aaaaaaaa-0000-0000-0000-000000000001", "idle")],
                T0 + 190_000
            )
            .is_empty()
    );
    assert!(w.types().is_empty());
}

#[test]
fn e20b_a_window_whose_plugin_still_talks_is_not_closed() {
    // relay.ts step 6 (2026-11-16): a window missing from `claude agents --json` was closed while
    // its plugin was waiting on a card, so the card was withdrawn as window_gone and the phone's
    // answer lost. A plugin heard in the last 90 s (it long-polls at most 30 s at a time) is proof
    // the window is alive, whatever `claude agents` lists (another config folder, a desktop
    // session, a version that lists differently). Silent for longer: closed as before.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    let open = |w: &World| w.core.ledger().windows()[0].state == WindowState::Open;
    assert!(w.core.reconcile(&[], T0 + 30_000).is_empty());
    assert_eq!(w.core.next("w1", "i1", T0 + 50_000), Ok(None));
    assert!(w.core.reconcile(&[], T0 + 60_000).is_empty());
    assert!(w.core.reconcile(&[], T0 + 90_000).is_empty());
    assert!(open(&w), "plugin heard 40 s ago");
    // A card's decision poll counts too (the plugin waiting on an answer).
    let r = w.core.card(
        CardRequest {
            window: "w1".into(),
            instance: "i1".into(),
            card_id: "c1".into(),
            tool: "Bash".into(),
            input: json!({"command": "npm test"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0 + 100_000,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    assert!(w.core.reconcile(&[], T0 + 150_000).is_empty());
    assert_eq!(w.core.decision("c1", T0 + 170_000), Decision::Waiting);
    assert!(w.core.reconcile(&[], T0 + 180_000).is_empty());
    assert!(w.core.reconcile(&[], T0 + 210_000).is_empty());
    assert!(open(&w), "plugin heard 40 s ago, waiting on the card");
    // Silent since 170 s: missing at 270 s and 300 s → closed.
    w.core.reconcile(&[], T0 + 270_000);
    let fixes = w.core.reconcile(&[], T0 + 300_000);
    assert_eq!(fixes.len(), 1, "{fixes:?}");
    assert!(!open(&w));
}

#[test]
fn e20c_background_sessions_cards_are_held_through_a_restart() {
    // 2026-11-23: a merge card brought a closed window back with `claude --bg --resume`; its
    // `git fetch` card waited, an app update restarted the core, the plugin let go after 15 s and
    // the session sat for hours at Claude Code's own dialog, which in a background session nobody
    // sees. A background session's cards are held (`hold`): the plugin waits for the core.
    let mut w = world();
    let hi = |w: &mut World, id: &str| {
        w.core.hello(
            Hello {
                window: id.into(),
                instance: format!("i_{id}"),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                // Nobody sits at either: a program's session (`claude -p`), or one in the background.
                surface: None,
                cwd: format!("/work/{id}"),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            None,
            T0,
        );
    };
    let bg = "bbbbbbbb-0000-0000-0000-000000000002";
    let fg = "aaaaaaaa-0000-0000-0000-000000000001";
    hi(&mut w, fg);
    hi(&mut w, bg);
    w.ack_all(T0);
    assert!(!w.core.holds(bg), "not known as background yet");
    let seen = |id: &str, background: bool| AgentSeen {
        session: id.into(),
        status: "busy".into(),
        name: None,
        background,
        waiting_for: None,
        app: None,
    };
    // `claude agents --json` may give the short id of a background session.
    w.core
        .reconcile(&[seen(fg, false), seen("bbbbbbbb", true)], T0 + 1_000);
    assert!(w.core.holds(bg), "listed as background");
    assert!(!w.core.holds(fg), "a program's session, no dialog");
    // Kept through a restart: the plugin raises its card again before the first look.
    let saved = w.core.save();
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phones = vec![Peer {
        id: PHONE.into(),
        agree_pub: w.phone.agree_pub(),
    }];
    w.core = Engine::load(pc, phones, &saved).unwrap();
    assert!(w.core.holds(bg), "still held after a restart");
    assert!(!w.core.holds(fg));
    // A window neither the ledger nor the list knows any more is forgotten.
    w.core.reconcile(&[], T0 + 2_000);
    assert!(w.core.holds(bg), "a closed window stays in the ledger");
}

#[test]
fn e21b_another_kind_of_limit_reaches_the_phone() {
    // Whatever kinds `session.measure` reports go to the computer row and the usage page
    // (`quota.more`); only the 5-hour and 7-day ones warn.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    send_events(
        &mut w,
        json!([
            {"seq": 1, "at": T0, "kind": "measure", "rate_limits": [
                {"kind": "five_hour", "percent_used": 54.0, "resets_at": "2026-11-11T05:00:00Z"},
                {"kind": "seven_day", "percent_used": 63.0, "resets_at": "2026-11-15T02:00:00Z"},
                {"kind": "seven_day_fable", "percent_used": 95.0, "resets_at": "2026-11-15T02:00:00Z"},
                {"kind": "spend_limit", "percent_used": 12.5}
            ]}
        ]),
    );
    let c = w.core.ledger().snapshot().computer.unwrap();
    let more = c.quota.more.clone().unwrap();
    assert_eq!(
        more.iter()
            .map(|m| (m.kind.as_str(), m.pct, m.reset_at.as_deref()))
            .collect::<Vec<_>>(),
        [
            ("seven_day_fable", 5, Some("2026-11-15T02:00:00Z")),
            ("spend_limit", 88, None),
        ]
    );
    assert_eq!(
        (c.quota.h5.map(|q| q.pct), c.quota.d7.map(|q| q.pct)),
        (Some(46), Some(37))
    );
    assert!(
        w.core.take_quota_warnings().is_empty(),
        "5% left of another kind: no warning"
    );
    let patch = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "ledger.patch")
        .expect("the phones hear of it");
    assert!(patch.to_string().contains("seven_day_fable"), "{patch}");
    w.send(
        json!({"type": "usage.request", "schema": 2, "range": "week"}),
        T0,
        300_000,
    );
    let u = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "usage")
        .unwrap();
    assert_eq!(
        u["quota"]["more"],
        json!([
            {"kind": "seven_day_fable", "pct": 5, "reset_at": "2026-11-15T02:00:00Z"},
            {"kind": "spend_limit", "pct": 88},
        ])
    );
    // An empty measure (before the first response) keeps them; one without them drops them.
    send_events(
        &mut w,
        json!([{"seq": 2, "at": T0, "kind": "measure", "rate_limits": []}]),
    );
    let more = |w: &World| w.core.ledger().snapshot().computer.unwrap().quota.more;
    assert_eq!(more(&w).map(|m| m.len()), Some(2));
    send_events(
        &mut w,
        json!([{"seq": 3, "at": T0, "kind": "measure", "rate_limits": [
            {"kind": "five_hour", "percent_used": 55.0, "resets_at": "2026-11-11T05:00:00Z"}
        ]}]),
    );
    assert!(more(&w).is_none());
}

#[test]
fn e21_usage_from_the_plugin_to_the_phone() {
    // C17: `usage` and `measure` events → the computer row (limits as percent left, today's
    // tokens), the usage page on request, and one warning when 20% or less is left.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    send_events(
        &mut w,
        // A new session's first figure is before its first request (its cost 0); the first one a
        // window sends is only a starting point (usage u16).
        json!([
            {"seq": 1, "at": T0, "kind": "measure", "rate_limits": [], "cost_usd": 0.0},
            {"seq": 2, "at": T0, "kind": "usage", "model": "claude-haiku-5-5", "input_tokens": 100, "output_tokens": 20, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0},
            {"seq": 3, "at": T0, "kind": "measure", "rate_limits": [{"kind": "five_hour", "percent_used": 85.0, "resets_at": "2026-11-11T05:00:00Z"}], "cost_usd": 0.4}
        ]),
    );
    let c = w.core.ledger().snapshot().computer.unwrap();
    assert_eq!(
        (c.quota.h5.as_ref().map(|q| q.pct), c.today_tokens),
        (Some(15), Some(120))
    );
    assert!(c.quota.d7.is_none());
    let warnings = w.core.take_quota_warnings();
    assert_eq!(warnings.len(), 1);
    assert_eq!(
        (warnings[0].quota.as_str(), warnings[0].resets_at.as_str()),
        ("5h", "2026-11-11T05:00:00Z")
    );
    assert!(
        w.ack_all(T0).iter().any(|v| v["type"] == "ledger.patch"),
        "the phones hear of it"
    );
    // An empty measure (before the first response) keeps the limits known.
    send_events(
        &mut w,
        json!([{"seq": 4, "at": T0, "kind": "measure", "rate_limits": []}]),
    );
    assert_eq!(
        w.core
            .ledger()
            .snapshot()
            .computer
            .unwrap()
            .quota
            .h5
            .map(|q| q.pct),
        Some(15)
    );
    w.send(
        json!({"type": "usage.request", "schema": 1, "range": "day"}),
        T0,
        300_000,
    );
    let u = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "usage")
        .unwrap();
    assert_eq!(
        (u["schema"].as_u64(), u["range"].as_str()),
        (Some(2), Some("week")),
        "an old `day` is a week"
    );
    let today = &u["days"][6];
    assert_eq!(
        today["tok"],
        json!({"in": 100, "out": 20, "cr": 0, "cw": 0})
    );
    assert_eq!(
        today["usd"], 0.00002,
        "100 × $0.10 + 20 × $0.50 per million"
    );
    // Claude Code's own figure is kept but no longer shown: the pages show every request
    // counted at API prices.
    assert_eq!(
        today["official_usd"],
        Value::Null,
        "Claude Code's own figure not shown"
    );
    assert_eq!(u["official_usd"], Value::Null);
    assert_eq!(u["quota"]["h5"]["pct"], 15);
    assert_eq!(u["by_model"][0]["label"], "Haiku 5.5");
    assert_eq!(u["by_project"][0]["project"], "couchship");
    assert_eq!(u["by_task"][0]["name"], "relay-retry");
    let task = u["by_task"][0]["task_id"].as_str().unwrap().to_string();
    // A subagent's request counts in its task; one task asked for alone.
    send_events(
        &mut w,
        json!([
            {"seq": 5, "at": T0, "kind": "usage", "model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 0, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "agent": "a1"}
        ]),
    );
    w.send(
        json!({"type": "usage.request", "schema": 2, "range": "week", "task_id": task}),
        T0,
        300_000,
    );
    let u = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "usage")
        .unwrap();
    assert_eq!(
        (
            u["total"]["requests"].as_u64(),
            u["total"]["subagents"].as_u64()
        ),
        (Some(2), Some(1))
    );
    assert_eq!(u["by_task"][0]["models"], json!(["Opus 5.5", "Haiku 5.5"]));
    assert_eq!(
        u["days"].as_array().unwrap().len(),
        1,
        "only the days it was used"
    );
    assert!(
        u["official_usd"].is_null(),
        "Claude Code's figure is not per task"
    );
}

fn send_events(w: &mut World, events: Value) {
    let ev: Events =
        serde_json::from_value(json!({"window": "w1", "instance": "i1", "events": events}))
            .unwrap();
    w.core.events(ev, T0).unwrap();
}

#[test]
fn e22_the_fallback_hook_lets_go_where_the_plugin_is_loaded() {
    // C21: a window opened before installing has only the plain hook (`couchship-core hook`,
    // surface `hook`): it says hello and raises cards like the plugin. Where the plugin is loaded
    // the hook is told no, so one request never makes two cards, and the plugin's instance stays.
    let mut w = world();
    let hook = |w: &mut World, window: &str| {
        w.core.hello(
            Hello {
                window: window.into(),
                instance: "hook:1".into(),
                bridge: BRIDGE,
                plugin_version: "hook".into(),
                claude_version: None,
                surface: Some("hook".into()),
                cwd: "/work/old".into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            None,
            T0,
        )
    };
    assert!(w.hello("w1", "i1").accept);
    let r = hook(&mut w, "w1");
    assert_eq!(
        (r.accept, r.reason.as_deref()),
        (false, Some("plugin_loaded"))
    );
    assert!(
        w.core.events_ok("w1", "i1"),
        "the plugin's instance is kept"
    );
    // A window without the plugin: the hook is taken, and that window is marked to reopen.
    assert!(hook(&mut w, "w_old").accept);
    assert_eq!(w.core.hook_only_windows(), ["w_old"]);
    // The plugin loads there later (the window reloaded): it takes over.
    assert!(w.hello("w_old", "i2").accept);
    assert!(w.core.hook_only_windows().is_empty());
}

#[test]
fn e23_newer_plugin_in_the_app() {
    // C21: the app carries a newer plugin than the window loaded: hello says so and the plugin
    // reloads when idle. Versions compare as numbers.
    let mut w = world();
    assert!(!w.hello("w1", "i1").newer_plugin, "nothing known: no");
    w.core.set_bundled_plugin(Some("1.0.10".into()));
    assert!(
        w.hello("w2", "i2").newer_plugin,
        "1.0.10 is newer than 1.0.0"
    );
    w.core.set_bundled_plugin(Some("1.0.0".into()));
    assert!(!w.hello("w3", "i3").newer_plugin, "the same");
    w.core.set_bundled_plugin(Some("0.9.9".into()));
    assert!(!w.hello("w4", "i4").newer_plugin, "older");
    // A window the desktop app drives refuses `/reload-plugins` in the person's conversation: it is
    // not told; it takes the new one when reopened.
    w.core.set_bundled_plugin(Some("1.0.10".into()));
    let mut h = w.hello_msg("w5", "i5");
    h.surface = Some("desktop".into());
    assert!(
        !w.core.hello(h, None, T0).newer_plugin,
        "not a terminal window"
    );
}

fn hello_at(
    w: &mut World,
    window: &str,
    instance: &str,
    cwd: &str,
    branch: Option<&str>,
    surface: &str,
) {
    assert!(
        w.core
            .hello(
                Hello {
                    window: window.into(),
                    instance: instance.into(),
                    bridge: BRIDGE,
                    plugin_version: "1.0.0".into(),
                    claude_version: None,
                    surface: Some(surface.into()),
                    cwd: cwd.into(),
                    model: None,
                    permission_mode: None,
                    started_by: None,
                    session_started_ms: None,
                },
                branch.map(String::from),
                T0,
            )
            .accept
    );
}

fn cwd_event(cwd: &str, branch: Option<&str>) -> EventKind {
    serde_json::from_value(json!({"kind": "cwd", "cwd": cwd, "branch": branch})).unwrap()
}

#[test]
fn e24_a_window_that_moves_to_another_folder_takes_its_task_along() {
    // C22 finding 1: the desktop app starts a
    // session in a spare folder and then moves it to the one picked; the plugin reports the new
    // folder, the core re-reads project, branch and name, and the phones hear of it.
    let mut w = world();
    hello_at(
        &mut w,
        "w1",
        "i1",
        "/tmp/claude-spare/spare-9WNphy",
        None,
        "desktop",
    );
    let before = w.core.ledger().snapshot().tasks;
    assert_eq!(before.len(), 1);
    let id = before[0].id.clone();
    assert_eq!(before[0].project, "spare-9WNphy");
    w.ack_all(T0);
    w.events(
        "w1",
        "i1",
        vec![(1, cwd_event("/private/tmp/pp-c22-work", Some("c22-branch")))],
    )
    .unwrap();
    let t = w.core.ledger().snapshot().tasks;
    assert_eq!(t.len(), 1);
    assert_eq!(
        t[0].id, id,
        "the same task: cards and the phone's screens stay with it"
    );
    assert_eq!(
        (
            t[0].project.as_str(),
            t[0].branch.as_deref(),
            t[0].name.as_str()
        ),
        ("pp-c22-work", Some("c22-branch"), "c22-branch")
    );
    let got = w.ack_all(T0);
    let patch = got
        .iter()
        .find(|v| v["type"] == "ledger.patch")
        .expect("the phones hear of it");
    assert_eq!(
        (
            patch["ops"][0]["op"].as_str(),
            patch["ops"][0]["item"]["project"].as_str()
        ),
        (Some("upsert"), Some("pp-c22-work")),
        "{patch}"
    );
    // The same folder again: nothing to send.
    w.events(
        "w1",
        "i1",
        vec![(2, cwd_event("/private/tmp/pp-c22-work", Some("c22-branch")))],
    )
    .unwrap();
    assert!(
        !w.ack_all(T0).iter().any(|v| v["type"] == "ledger.patch"),
        "no change, no patch"
    );
    // A name the person gave stays; only the automatic one follows the folder.
    w.events("w1", "i1", vec![(3, cwd_event("/private/tmp/other", None))])
        .unwrap();
    let t = w.core.ledger().snapshot().tasks;
    assert_eq!(
        (
            t[0].project.as_str(),
            t[0].branch.as_deref(),
            t[0].name.as_str()
        ),
        ("other", None, "other")
    );
}

/// A window that moves to a project and branch another task is on keeps its own task, which follows
/// it in place (one conversation is one task; it used to join that task, and a window opened days
/// later on an old task's branch brought the old task up as today's).
#[test]
fn e25_a_window_that_moves_onto_another_tasks_branch_keeps_its_own_task() {
    let mut w = world();
    hello_at(
        &mut w,
        "w1",
        "i1",
        "/work/code/couchship",
        Some("relay-retry"),
        "terminal",
    );
    hello_at(
        &mut w,
        "w2",
        "i2",
        "/tmp/claude-spare/spare-AAAA",
        None,
        "desktop",
    );
    assert_eq!(w.core.ledger().snapshot().tasks.len(), 2);
    let spare = w
        .core
        .ledger()
        .snapshot()
        .tasks
        .iter()
        .find(|t| t.project == "spare-AAAA")
        .unwrap()
        .id
        .clone();
    w.ack_all(T0);
    w.events(
        "w2",
        "i2",
        vec![(1, cwd_event("/work/code/couchship", Some("relay-retry")))],
    )
    .unwrap();
    let t = w.core.ledger().snapshot().tasks;
    assert_eq!(t.len(), 2, "two conversations, two tasks: {t:?}");
    let moved = t
        .iter()
        .find(|x| x.id == spare)
        .expect("the same task, moved");
    assert_eq!(moved.project, "couchship");
    assert_eq!(moved.branch.as_deref(), Some("relay-retry"));
    assert_eq!(moved.windows.as_deref(), Some(&["w2".to_string()][..]));
    let got = w.ack_all(T0);
    assert!(
        !got.iter().any(|v| v["type"] == "ledger.patch"
            && v["ops"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["op"] == "remove" && o["coll"] == "tasks")),
        "nothing dropped: {got:?}"
    );
}

fn card_at(w: &mut World, id: &str, agent: Option<&str>, at: u64) {
    let r = w.core.card(
        CardRequest {
            window: "w1".into(),
            instance: "i1".into(),
            card_id: id.into(),
            tool: "Bash".into(),
            input: json!({"command": format!("mkdir {id}")}),
            suggestions: None,
            permission_mode: None,
            agent: agent.map(String::from),
            must_ask: false,
        },
        at,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
}

#[test]
fn e26_a_main_card_still_open_when_the_turn_ends_was_answered_on_the_computer() {
    // C22 finding 2: in the desktop app Deny
    // ends the turn; the permission hook is cancelled and its "stopped waiting" never reaches the
    // core (measured 2026-11-13). The turn's end does: a card of the main loop raised before it and
    // still open is no longer waited on, and goes as answered on the computer. A subagent's card
    // (a background one may still wait) and a card raised after the turn ended stay.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    card_at(&mut w, "c_main", None, T0);
    card_at(&mut w, "c_sub", Some("a1"), T0);
    w.ack_all(T0);
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::TurnStart {
                turn_id: Some("u1".into()),
                agent: None,
            },
        )],
    )
    .unwrap();
    // A subagent's turn ending changes nothing.
    w.events(
        "w1",
        "i1",
        vec![(
            2,
            EventKind::TurnComplete {
                turn_id: Some("s1".into()),
                aborted: false,
                agent: Some("a1".into()),
                reason: None,
                ms: None,
            },
        )],
    )
    .unwrap();
    assert_eq!(w.core.ledger().snapshot().cards.len(), 2);
    w.events(
        "w1",
        "i1",
        vec![(
            3,
            EventKind::TurnComplete {
                turn_id: Some("u1".into()),
                aborted: false,
                agent: None,
                reason: None,
                ms: None,
            },
        )],
    )
    .unwrap();
    let left: Vec<String> = w
        .core
        .ledger()
        .snapshot()
        .cards
        .iter()
        .map(|c| c.id.clone())
        .collect();
    assert_eq!(left, ["c_sub"]);
    let got = w.ack_all(T0);
    assert!(
        got.iter().any(|v| v["type"] == "ledger.patch"
            && v["ops"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["op"] == "remove"
                    && o["id"] == "c_main"
                    && o["reason"] == "answered_on_pc")),
        "{got:?}"
    );
    // Raised after that turn ended (the next turn's): stays.
    card_at(&mut w, "c_next", None, T0 + 10);
    w.events(
        "w1",
        "i1",
        vec![(
            4,
            EventKind::TurnComplete {
                turn_id: Some("u0".into()),
                aborted: false,
                agent: None,
                reason: None,
                ms: None,
            },
        )],
    )
    .unwrap();
    assert!(
        w.core
            .ledger()
            .snapshot()
            .cards
            .iter()
            .any(|c| c.id == "c_next"),
        "an end stamped before it was raised"
    );
}

/// Today's batch stays deliverable until its `valid_until`, not the ledger's one hour:
/// a phone offline for two hours still gets it when it comes back (the resend keeps going), and
/// nothing is sent after `valid_until`.
#[test]
fn e26_the_days_batch_waits_for_a_phone_until_valid_until() {
    let mut w = world();
    let b = json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": "2026-11-10",
        "revision": 1, "status": "ok", "valid_until": "2026-11-10T18:22:00Z", "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "suggestions": [{"item_id": "s_2026-11-10_01", "stable_key": "k1", "rank": 1, "title": "A", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false}],
        "revisit": []});
    w.core.daily_batch(b, T0).unwrap();
    let first = w.types();
    assert!(first.contains(&"daily.batch".to_string()), "{first:?}");
    // The phone is away for two hours; nothing acked.
    w.core.tick(T0 + 2 * 3_600_000);
    let later = w.types();
    assert!(
        later.contains(&"daily.batch".to_string()),
        "the batch is no longer resent two hours later: {later:?}"
    );
    // After valid_until (10 h): gone.
    w.core.tick(T0 + 10 * 3_600_000 + 1);
    w.core.tick(T0 + 10 * 3_600_000 + 60_000);
    assert!(!w.types().contains(&"daily.batch".to_string()));
}

/// Remove reason `expired`: a card nobody answers for a day is withdrawn as expired;
/// the window stops waiting for a phone and asks in the terminal as usual (pass, never an
/// approval); a late answer is not carried out. An hour less: still waiting.
#[test]
fn e25_a_card_left_a_day_expires() {
    let mut w = world();
    w.hello("w1", "i1");
    bash_card(&mut w, "c1");
    w.ack_all(T0);
    let day = 24 * 3_600_000;
    w.core.tick(T0 + day - 3_600_000);
    assert_eq!(
        w.core.decision("c1", T0 + day - 3_600_000),
        Decision::Waiting
    );
    w.core.tick(T0 + day + 1);
    let got = w.ack_all(T0 + day + 1);
    assert!(
        got.iter().any(|v| v["ops"][0]["reason"] == "expired"),
        "{got:?}"
    );
    assert_eq!(w.core.decision("c1", T0 + day + 2), Decision::Pass);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c1", "choice": "allow"}),
        T0 + day + 3,
        300_000,
    );
    let r = w.ack_all(T0 + day + 3);
    assert!(
        r.iter()
            .any(|v| v["type"] == "card.answer.result" && v["outcome"] == "expired"),
        "{r:?}"
    );
    assert_eq!(w.core.decision("c1", T0 + day + 4), Decision::Pass);
}

/// People know a task by what they asked, not by Claude's window title, and a running row says what
/// it runs now. The first words typed become `asked` (one line); later words leave it; the command
/// running is on the task while it runs and gone when it is done.
#[test]
fn a_task_keeps_what_was_first_asked_and_what_runs_now() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().window("w1").unwrap().task_id.clone();
    let prompt = |seq, text: &str| {
        (
            seq,
            EventKind::Prompt {
                origin: "pc".into(),
                text: text.into(),
                attachments: None,
                images: None,
            },
        )
    };
    w.events(
        "w1",
        "i1",
        vec![
            prompt(
                1,
                "The relay must resend by itself after a drop,\n  then run the tests when done",
            ),
            prompt(2, "also change the logs while at it"),
            (
                3,
                EventKind::ToolStart {
                    tool: "Bash".into(),
                    call_id: Some("k1".into()),
                    agent: None,
                    command: Some("cargo test -p relay".into()),
                    file: None,
                    what: None,
                    brief: None,
                },
            ),
        ],
    )
    .unwrap();
    let t = w.core.ledger().task(&task).unwrap().clone();
    assert_eq!(
        t.asked.as_deref(),
        Some("The relay must resend by itself after a drop, then run the tests when done"),
        "first words, one line"
    );
    let r = t.running.expect("the command running now");
    assert_eq!(r.command, "cargo test -p relay");
    w.events(
        "w1",
        "i1",
        vec![(
            4,
            EventKind::ToolDone {
                tool: "Bash".into(),
                call_id: Some("k1".into()),
                is_error: false,
                background_task: None,
                output_file: None,
                drawing: None,
            },
        )],
    )
    .unwrap();
    assert_eq!(
        w.core.ledger().task(&task).unwrap().running,
        None,
        "done: nothing running"
    );

    let long = "x".repeat(200);
    let mut w2 = world();
    w2.hello("w2", "i2");
    let t2 = w2.core.ledger().window("w2").unwrap().task_id.clone();
    w2.events("w2", "i2", vec![prompt(1, &long)]).unwrap();
    let a = w2.core.ledger().task(&t2).unwrap().asked.clone().unwrap();
    assert_eq!(a.chars().count(), 120);
    assert!(a.ends_with('…'));
}

/// The person's words follow the work-record settings: "Don’t keep" keeps no `asked`, and clearing
/// the records clears it from every task.
#[test]
fn what_was_asked_follows_the_work_record_settings() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().window("w1").unwrap().task_id.clone();
    let said = |seq| {
        vec![(
            seq,
            EventKind::Prompt {
                origin: "pc".into(),
                text: "fix the checkout retry".into(),
                attachments: None,
                images: None,
            },
        )]
    };
    w.events("w1", "i1", said(1)).unwrap();
    assert!(w.core.ledger().task(&task).unwrap().asked.is_some());
    w.core.clear_records();
    assert_eq!(w.core.ledger().task(&task).unwrap().asked, None, "cleared");
    w.core.set_prefs(|p| p.retention_days = 0);
    w.core.prune_records(T0);
    w.events("w1", "i1", said(2)).unwrap();
    assert_eq!(w.core.ledger().task(&task).unwrap().asked, None, "not kept");
}

/// A task goes by its window's title as Claude Code lists it (the same as the Claude sidebar), not
/// by its branch.
#[test]
fn a_task_takes_the_title_claude_code_lists_for_its_window() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().window("w1").unwrap().task_id.clone();
    assert_eq!(
        w.core.ledger().task(&task).unwrap().name,
        "relay-retry",
        "only the branch so far"
    );
    w.core.reconcile(
        &[AgentSeen {
            session: "w1".into(),
            status: "idle".into(),
            name: Some("Quick add of contacts inside the app".into()),
            background: false,
            waiting_for: None,
            app: None,
        }],
        T0,
    );
    assert_eq!(
        w.core.ledger().task(&task).unwrap().name,
        "Quick add of contacts inside the app"
    );
}

#[test]
fn e18n_worktrees_and_new_folders() {
    // "Which project" listed every Claude Code worktree as a project (`youthful-moore-da08dc`…); a
    // worktree is its repository's project now, old ledgers are folded when the core starts, and a
    // phone can make a new folder next to a project and start in it (`new_folder`).
    let mut w = world();
    w.core.project_seen(
        "/work/app/.claude/worktrees/youthful-moore-da08dc",
        true,
        true,
        T0,
    );
    w.core.project_seen(
        "/work/app/.claude/worktrees/other-1/sub/",
        true,
        true,
        T0 + 1,
    );
    let projects = w.core.ledger().snapshot().projects.unwrap();
    let rows: Vec<(&str, &str)> = projects
        .iter()
        .map(|p| (p.name.as_str(), p.path.as_str()))
        .collect();
    assert_eq!(rows, vec![("app", "/work/app")]);
    assert_eq!(projects[0].id, project_id("/work/app"));

    // An older ledger with a worktree row of its own: folded into its repository on load.
    w.core.with_ledger(T0, |l| {
        l.project_seen(pocketpane_protocol::sync::Project {
            id: project_id("/work/app/.claude/worktrees/old-2"),
            name: "old-2".into(),
            path: "/work/app/.claude/worktrees/old-2".into(),
            git: true,
            exists: false,
            last_used: "2099-01-01T00:00:00Z".into(),
        })
    });
    assert_eq!(w.core.ledger().snapshot().projects.unwrap().len(), 2);
    let saved = w.core.save();
    let me = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let back = Engine::load(me, w.core.phones().to_vec(), &saved).unwrap();
    let projects = back.ledger().snapshot().projects.unwrap();
    assert_eq!(projects.len(), 1, "{projects:?}");
    assert_eq!(
        (projects[0].path.as_str(), projects[0].last_used.as_str()),
        ("/work/app", "2099-01-01T00:00:00Z"),
        "one row, the latest use kept"
    );

    // New folders: only right inside a folder a known project is in.
    let root = std::env::temp_dir().join(format!("pp-rs-newfolder-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("known")).unwrap();
    let parent = root.to_str().unwrap().to_string();
    w.core
        .project_seen(&format!("{parent}/known"), false, true, T0);
    w.ack_all(T0);
    let ask = |w: &mut World, body: Value| {
        let mut b = body;
        b["type"] = json!("task.new");
        b["schema"] = json!(1);
        w.send(b, T0, 300_000)
    };
    let result = |w: &mut World| {
        w.ack_all(T0)
            .into_iter()
            .find(|v| v["type"] == "task.new.result")
            .unwrap()
    };
    for (f, why) in [
        (
            json!({"in": parent, "name": ".hidden"}),
            "that folder name cannot be used",
        ),
        (
            json!({"in": parent, "name": "a/b"}),
            "that folder name cannot be used",
        ),
        (
            json!({"in": parent, "name": ""}),
            "that folder name cannot be used",
        ),
        (
            json!({"in": "/elsewhere", "name": "x"}),
            "new folders go next to a project on this computer",
        ),
        (
            json!({"in": parent, "name": "known"}),
            "a folder with that name is already there",
        ),
    ] {
        ask(
            &mut w,
            json!({"project_id": "", "new_folder": f, "text": "x", "tier": "ask"}),
        );
        let r = result(&mut w);
        assert_eq!(
            (r["outcome"].as_str(), r["message"].as_str()),
            (Some("failed"), Some(why)),
            "{f}"
        );
    }
    assert!(w.core.take_launches().is_empty());
    assert!(!root.join(".hidden").exists());

    // Made, listed (not git), started in it.
    ask(
        &mut w,
        json!({"project_id": "", "new_folder": {"in": parent, "name": "demo"}, "text": "start it", "tier": "ask", "worktree": false}),
    );
    w.ack_all(T0);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    let made = root.join("demo");
    assert!(made.is_dir());
    assert_eq!(l[0].request.dir, made);
    assert_eq!(l[0].project_id, project_id(made.to_str().unwrap()));
    let p = w
        .core
        .ledger()
        .snapshot()
        .projects
        .unwrap()
        .into_iter()
        .find(|p| p.name == "demo")
        .expect("the new folder is a project");
    assert_eq!((p.git, p.exists), (false, true));
    let _ = std::fs::remove_dir_all(&root);
}

/// A permission card from `window` (Bash, with Claude's own description as its title).
fn card_from(w: &mut World, window: &str, id: &str, now: u64) {
    let r = w.core.card(
        CardRequest {
            window: window.into(),
            instance: "i1".into(),
            card_id: id.into(),
            tool: "Bash".into(),
            input: json!({"command": "cargo test -j 2", "description": "Run every core test"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        now,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
}

fn waiting(id: &str, background: bool, app: Option<(&str, &str)>) -> AgentSeen {
    AgentSeen {
        session: id.into(),
        status: "waiting".into(),
        name: Some("merge the branch".into()),
        background,
        waiting_for: Some("permission prompt".into()),
        app: app.map(|(n, p)| (n.into(), p.into())),
    }
}

fn task_of(w: &World, window: &str) -> Value {
    let task = w.core.ledger().window(window).unwrap().task_id.clone();
    let s = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    s["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == task.as_str())
        .cloned()
        .unwrap()
}

/// In a real window: a question answered on the card came back for a moment as "waiting for you in the window"
/// (now at the top of the list), `claude agents` still saying `waiting`. Answered from here, on the Mac or
/// a phone, it is not waiting; a dialog that stays after that shows again.
#[test]
fn e40b_an_answered_card_does_not_come_back_as_waiting_in_its_window() {
    let bg = "bbbbbbbb-0000-0000-0000-000000000002";
    for phone in [false, true] {
        let mut w = world();
        assert!(w.hello(bg, "i1").accept);
        card_from(&mut w, bg, "c1", T0 + 2_000);
        w.ack_all(T0 + 2_000);
        w.core.reconcile(&[waiting(bg, true, None)], T0 + 3_000);
        assert_eq!(task_of(&w, bg)["waiting_in_window"], true);
        if phone {
            w.send(
                json!({"type": "card.answer", "schema": 1, "card_id": "c1", "choice": "allow"}),
                T0 + 10_000,
                300_000,
            );
        } else {
            assert!(w.core.ui_answer("c1", "allow", None, T0 + 10_000));
        }
        assert!(task_of(&w, bg)["waiting_in_window"].is_null());
        assert!(task_of(&w, bg)["in_window"].is_null());
        w.core.reconcile(&[waiting(bg, true, None)], T0 + 12_000);
        assert!(
            task_of(&w, bg)["waiting_in_window"].is_null(),
            "still listed a moment later"
        );
        w.core.reconcile(&[waiting(bg, true, None)], T0 + 20_000);
        assert_eq!(
            task_of(&w, bg)["waiting_in_window"],
            true,
            "a dialog that really stays"
        );
    }
}

/// Real window: a question answered **on the computer**; the next look at `claude agents` still
/// said `waiting`, and a "Not through CouchShip · open on the computer" card came up for up to 30 seconds. The
/// first look after a card of the window closed does not count; the next one does (a dialog that
/// really stays shows then). A question that went back to its window unanswered shows at once, as
/// before.
#[test]
fn e40c_answered_on_the_computer_the_next_look_does_not_bring_a_card_up() {
    let bg = "bbbbbbbb-0000-0000-0000-000000000002";
    let mut w = world();
    assert!(w.hello(bg, "i1").accept);
    card_from(&mut w, bg, "c1", T0 + 2_000);
    w.ack_all(T0 + 2_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 3_000);
    // Answered in the window itself: the tool starts.
    w.core.settled("c1", Settled::ToolStarted, T0 + 15_000);
    w.ack_all(T0 + 15_000);
    let t = task_of(&w, bg);
    assert!(
        t["waiting_in_window"].is_null() && t["in_window"].is_null(),
        "right after the answer, before any look: no 'Not through CouchShip' card"
    );
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 33_000);
    assert!(
        task_of(&w, bg)["waiting_in_window"].is_null(),
        "the look right after it still says waiting: not counted"
    );
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 63_000);
    assert_eq!(
        task_of(&w, bg)["waiting_in_window"],
        true,
        "the next look: it really waits"
    );
    // Raised and answered between two looks (it was open 12 seconds): the next
    // look does not count either.
    let mut w = world();
    assert!(w.hello(bg, "i1").accept);
    let busy = AgentSeen {
        status: "busy".into(),
        ..waiting(bg, true, None)
    };
    w.core.reconcile(&[busy], T0 + 1_000);
    card_from(&mut w, bg, "c3", T0 + 2_000);
    w.core.settled("c3", Settled::ToolStarted, T0 + 14_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 31_000);
    assert!(task_of(&w, bg)["waiting_in_window"].is_null());
    // Went back to its window unanswered: at once.
    let mut w = world();
    assert!(w.hello(bg, "i1").accept);
    card_from(&mut w, bg, "c2", T0 + 2_000);
    w.ack_all(T0 + 2_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 3_000);
    w.core.settled("c2", Settled::TurnEnded, T0 + 4_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 33_000);
    assert_eq!(task_of(&w, bg)["waiting_in_window"], true);
}

#[test]
fn e40_a_window_waiting_in_its_dialog_says_what_where_and_what_can_be_done() {
    // A card said "answer in that window" and the window could not be found. It was a
    // background window; its question had been here and went back unanswered.
    let mut w = world();
    let bg = "bbbbbbbb-0000-0000-0000-000000000002";
    assert!(w.hello(bg, "i1").accept);
    w.core.reconcile(
        &[AgentSeen {
            status: "busy".into(),
            ..waiting(bg, true, None)
        }],
        T0 + 1_000,
    );
    card_from(&mut w, bg, "c1", T0 + 2_000);
    // The question goes back to the window (its turn ended here, the window still asks).
    w.core.settled("c1", Settled::TurnEnded, T0 + 3_000);
    w.ack_all(T0 + 3_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 30_000);
    let t = task_of(&w, bg);
    assert_eq!(t["waiting_in_window"], true);
    let i = &t["in_window"];
    assert_eq!(i["waits_for"], "permission");
    assert_eq!(i["place"], "background");
    assert_eq!(i["short_id"], "bbbbbbbb");
    assert_eq!(i["window_name"], "merge the branch");
    assert_eq!(i["why"], "returned");
    assert_eq!(i["asked"], "Run every core test");
    assert_eq!(i["command"], "cargo test -j 2");
    assert_eq!(
        (i["can_open"].clone(), i["can_stop"].clone()),
        (json!(true), json!(true))
    );
    assert!(i.get("later").is_none());
    let snap = w.core.ledger().snapshot();
    assert_eq!(pocketpane_core::liveactivity::waiting_count(&snap), 1);

    // "Open that window": the daemon's job, then the result.
    let task = t["id"].as_str().unwrap().to_string();
    let req = w.send(
        json!({"type": "task.window", "schema": 1, "task_id": task, "action": "open"}),
        T0 + 31_000,
        60_000,
    );
    let jobs = w.core.take_jobs();
    let Some(Job::Window(j)) = jobs.iter().find(|j| matches!(j, Job::Window(_))).cloned() else {
        panic!("no window job: {jobs:?}");
    };
    assert_eq!(
        (j.action.as_str(), j.place.as_str(), j.short_id.as_str()),
        ("open", "background", "bbbbbbbb")
    );
    w.core.window_done(&j, Ok(()), T0 + 32_000);
    let got = w.ack_all(T0 + 32_000);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.window.result")
        .expect("a result");
    assert_eq!(
        (r["req_msg_id"].as_str(), r["outcome"].as_str()),
        (Some(req.as_str()), Some("applied"))
    );

    // "Ignore for now": shown, counted nowhere, for this wait only.
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": task, "action": "later"}),
        T0 + 33_000,
        60_000,
    );
    let got = w.ack_all(T0 + 33_000);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.window.result" && v["outcome"] == "applied")
    );
    let t = task_of(&w, bg);
    assert!(
        t["waiting_in_window"].is_null(),
        "old phones do not count it either"
    );
    assert_eq!(t["in_window"]["later"], true);
    let snap = w.core.ledger().snapshot();
    assert_eq!(pocketpane_core::liveactivity::waiting_count(&snap), 0);
    // Kept through a restart.
    let saved = w.core.save();
    w.core = Engine::load(
        Me {
            id: PC.into(),
            agree_priv: [7; 32],
        },
        vec![Peer {
            id: PHONE.into(),
            agree_pub: w.phone.agree_pub(),
        }],
        &saved,
    )
    .unwrap();
    assert!(w.hello(bg, "i2").accept);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 60_000);
    assert_eq!(task_of(&w, bg)["in_window"]["later"], true, "still put off");
    // Answered in the window: nothing waits; a new wait is shown again.
    w.core.reconcile(
        &[AgentSeen {
            status: "idle".into(),
            ..waiting(bg, true, None)
        }],
        T0 + 90_000,
    );
    assert!(task_of(&w, bg)["in_window"].is_null());
    send_events_of(&mut w, bg, "i2", T0 + 100_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 120_000);
    let t = task_of(&w, bg);
    assert_eq!(t["waiting_in_window"], true);
    assert!(t["in_window"].get("later").is_none());
    assert_eq!(
        t["in_window"]["why"], "not_here",
        "no card of this wait was here"
    );

    // "Stop it" on a background window: the daemon's job.
    w.ack_all(T0 + 120_000);
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": t["id"], "action": "stop"}),
        T0 + 121_000,
        60_000,
    );
    let jobs = w.core.take_jobs();
    assert!(
        jobs.iter()
            .any(|j| matches!(j, Job::Window(x) if x.action == "stop"))
    );
}

/// One event from the window, so it did something after its last wait.
fn send_events_of(w: &mut World, window: &str, instance: &str, at: u64) {
    w.core
        .events(
            Events {
                window: window.into(),
                instance: instance.into(),
                events: vec![Event {
                    seq: 1,
                    at,
                    kind: EventKind::TurnStart {
                        turn_id: None,
                        agent: None,
                    },
                }],
            },
            at,
        )
        .unwrap();
}

#[test]
fn e40b_allow_here_brings_the_window_back_and_allows_the_same_command_once() {
    // A background window's permission went back to the window and waited two days;
    // "Open it in the terminal" was the only way. "Allow here": stopped, brought back with words, the
    // same command asked again allowed once, without a card.
    let mut w = world();
    let bg = "cccccccc-0000-0000-0000-000000000003";
    assert!(w.hello(bg, "i1").accept);
    w.core.reconcile(
        &[AgentSeen {
            status: "busy".into(),
            ..waiting(bg, true, None)
        }],
        T0 + 1_000,
    );
    card_from(&mut w, bg, "c1", T0 + 2_000);
    w.core.settled("c1", Settled::TurnEnded, T0 + 3_000);
    w.ack_all(T0 + 3_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 30_000);
    let t = task_of(&w, bg);
    let i = &t["in_window"];
    assert_eq!(i["can_allow"], true, "{i}");
    assert!(i["explain"].is_object(), "the command in plain words: {i}");
    assert!(
        i.get("said").is_none(),
        "nothing was said for the person: {i}"
    );
    let task = t["id"].as_str().unwrap().to_string();
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": task, "action": "allow"}),
        T0 + 31_000,
        60_000,
    );
    let jobs = w.core.take_jobs();
    let Some(Job::Window(j)) = jobs.iter().find(|j| matches!(j, Job::Window(_))).cloned() else {
        panic!("no window job: {jobs:?}");
    };
    assert_eq!(
        (j.action.as_str(), j.place.as_str()),
        ("allow", "background")
    );
    w.core.window_done(&j, Ok(()), T0 + 40_000);
    let launches = w.core.take_launches();
    let l = launches
        .iter()
        .find(|l| l.msg_id.starts_with("allow:"))
        .expect("brought back");
    assert_eq!(l.request.resume.as_deref(), Some(bg));
    // The same command run from the phone, but one Claude did not show here (`must_ask`): a card
    // all the same, and the "Allow here" is still there after.
    let raised = w.core.ledger().cards().len();
    let r = w.core.card(
        CardRequest {
            window: bg.into(),
            instance: "i1".into(),
            card_id: "c_must".into(),
            tool: "Bash".into(),
            input: json!({"command": "cargo test -j 2", "description": "Run every core test"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: true,
        },
        T0 + 50_000,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    assert_eq!(
        w.core.ledger().cards().len(),
        raised + 1,
        "a card for the person"
    );
    assert!(matches!(
        w.core.decision("c_must", T0 + 50_500),
        Decision::Waiting
    ));
    // The same command asked again: allowed at once, no card.
    let before = w.core.ledger().cards().len();
    card_from(&mut w, bg, "c2", T0 + 60_000);
    assert_eq!(w.core.ledger().cards().len(), before, "no card raised");
    assert!(matches!(
        w.core.decision("c2", T0 + 61_000),
        Decision::Decided { decision } if decision["behavior"] == "allow"
    ));
    // Once only: asked a third time, a card as usual.
    card_from(&mut w, bg, "c3", T0 + 70_000);
    assert_eq!(
        w.core.ledger().cards().len(),
        before + 1,
        "a card this time"
    );
}

#[test]
fn e40c_a_wait_after_a_merge_said_for_the_person_says_so() {
    // The wait came after "Merge into main" on a merge card, its window closed and brought back in
    // the background; the card begins its story there.
    let mut w = world();
    let bg = "dddddddd-0000-0000-0000-000000000004";
    assert!(w.hello(bg, "i1").accept);
    let task = w.core.ledger().window(bg).unwrap().task_id.clone();
    w.core.note_said_for(&task, "merge", T0 + 1_000);
    w.core.reconcile(
        &[AgentSeen {
            status: "busy".into(),
            ..waiting(bg, true, None)
        }],
        T0 + 1_500,
    );
    card_from(&mut w, bg, "c1", T0 + 2_000);
    w.core.settled("c1", Settled::TurnEnded, T0 + 3_000);
    w.core.reconcile(&[waiting(bg, true, None)], T0 + 30_000);
    let i = task_of(&w, bg)["in_window"].clone();
    assert_eq!(i["said"]["kind"], "merge", "{i}");
    assert_eq!(i["brought_back"], true, "{i}");
    // A later title Claude Code makes up does not rename the task the person knows.
    let name = task_of(&w, bg)["name"].clone();
    w.core.reconcile(
        &[AgentSeen {
            name: Some("feature merge".into()),
            ..waiting(bg, true, None)
        }],
        T0 + 40_000,
    );
    assert_eq!(task_of(&w, bg)["name"], name);
}

#[test]
fn e40d_a_quiet_tasks_branch_is_read_now_and_then_not_every_30_seconds() {
    // 450 tasks read every 30 s kept the core at 89%. A task whose window is open is read every
    // time; once its windows are gone, every half hour.
    let mut w = world();
    let win = "eeeeeeee-0000-0000-0000-000000000005";
    assert!(w.hello(win, "i1").accept);
    let git_jobs = |w: &mut World, now: u64| -> usize {
        w.core.poll_git(now);
        let jobs = w.core.take_jobs();
        let n = jobs.iter().filter(|j| matches!(j, Job::Git(_))).count();
        for j in jobs {
            if let Job::Git(g) = j {
                w.core.git_read(&g, Err("not read in a test".into()), now);
            }
        }
        n
    };
    assert_eq!(git_jobs(&mut w, T0), 1, "open: read");
    assert_eq!(git_jobs(&mut w, T0 + 30_000), 1, "open: read again");
    // Gone from Claude Code's list twice, its plugin quiet long since.
    let gone = T0 + 20 * 60_000;
    w.core.reconcile(&[], gone);
    w.core.reconcile(&[], gone + 30_000);
    assert_ne!(
        w.core.ledger().window(win).map(|r| r.state),
        Some(WindowState::Open)
    );
    assert_eq!(git_jobs(&mut w, gone + 60_000), 0, "gone: not every 30 s");
    assert_eq!(git_jobs(&mut w, gone + 90_000), 0, "gone: still not");
    assert_eq!(
        git_jobs(&mut w, T0 + 30_000 + 31 * 60_000),
        1,
        "gone: after half an hour"
    );
}

#[test]
fn e40d2_a_task_quiet_for_days_is_read_every_few_hours() {
    // 2026-12-04: 909 tasks, 890 quiet, one read every two seconds all day. A quiet task not
    // heard from for three days is read every six hours instead of every half hour.
    let mut w = world();
    let win = "eeeeeeee-0000-0000-0000-00000000000d";
    assert!(w.hello(win, "i1").accept);
    let git_jobs = |w: &mut World, now: u64| -> usize {
        w.core.poll_git(now);
        let jobs = w.core.take_jobs();
        let n = jobs.iter().filter(|j| matches!(j, Job::Git(_))).count();
        for j in jobs {
            if let Job::Git(g) = j {
                w.core.git_read(&g, Err("not read in a test".into()), now);
            }
        }
        n
    };
    assert_eq!(git_jobs(&mut w, T0), 1, "open: read");
    // Gone from Claude Code's list twice, its plugin quiet long since.
    let gone = T0 + 20 * 60_000;
    w.core.reconcile(&[], gone);
    w.core.reconcile(&[], gone + 30_000);
    assert_ne!(
        w.core.ledger().window(win).map(|r| r.state),
        Some(WindowState::Open)
    );
    const H: u64 = 3_600_000;
    // Still fresh (a day after): every half hour.
    let day = T0 + 24 * H;
    let n: usize = (0..4)
        .map(|i| git_jobs(&mut w, day + i * 10 * 60_000))
        .sum();
    assert!(n >= 1, "a day old: still read within half an hour ({n})");
    // Four days after it was last heard from: over a whole hour of polls, at most one read;
    // over seven hours, one.
    let old = T0 + 4 * 24 * H;
    git_jobs(&mut w, old); // whatever was due when it turned old
    let within_an_hour: usize = (1..=120).map(|i| git_jobs(&mut w, old + i * 30_000)).sum();
    assert_eq!(within_an_hour, 0, "days old: not every half hour");
    let within_seven: usize = (121..=840)
        .map(|i| git_jobs(&mut w, old + i * 30_000))
        .sum();
    assert_eq!(within_seven, 1, "days old: once in six hours");
}

#[test]
fn e40e_closed_cards_a_day_old_leave_the_ledger_but_a_live_windows_newest() {
    // 2700 closed cards (9 MB) were written out on every window event. A day after, closed cards
    // go; a window still there keeps its newest ("waiting for you in the window" reads it); once that window is
    // gone too, so is the card.
    let mut w = world();
    let win = "ffffffff-0000-0000-0000-000000000006";
    assert!(w.hello(win, "i1").accept);
    for (id, at) in [("c1", T0 + 1_000), ("c2", T0 + 2_000)] {
        card_from(&mut w, win, id, at);
        w.core.settled(id, Settled::TurnEnded, at + 500);
    }
    let ids = |w: &World| -> Vec<String> {
        w.core
            .ledger()
            .cards()
            .iter()
            .map(|c| c.card.id.clone())
            .collect()
    };
    w.core.prune_records(T0 + 3_600_000);
    assert_eq!(ids(&w), ["c1", "c2"], "not a day yet");
    let day = T0 + 25 * 3_600_000;
    w.core.prune_records(day);
    assert_eq!(ids(&w), ["c2"], "the live window keeps its newest");
    w.core.reconcile(&[], day + 20 * 60_000);
    w.core.reconcile(&[], day + 21 * 60_000);
    w.core.prune_records(day + 22 * 60_000);
    assert!(ids(&w).is_empty(), "its window gone too: {:?}", ids(&w));
}

#[test]
fn e41_where_a_waiting_window_is_and_what_its_buttons_can_do() {
    let mut w = world();
    // Open in an app (a terminal window): that app can be brought up, nothing stopped.
    let fg = "aaaaaaaa-0000-0000-0000-000000000001";
    assert!(w.hello(fg, "i1").accept);
    w.core.reconcile(
        &[waiting(
            fg,
            false,
            Some(("Terminal", "/System/Applications/Utilities/Terminal.app")),
        )],
        T0 + 1_000,
    );
    let t = task_of(&w, fg);
    let i = &t["in_window"];
    assert_eq!(
        (i["place"].as_str(), i["app"].as_str()),
        (Some("app"), Some("Terminal"))
    );
    assert_eq!(
        (i["can_open"].clone(), i["can_stop"].clone()),
        (json!(true), json!(false))
    );
    assert!(i.get("short_id").is_none());
    assert_eq!(i["why"], "not_here");
    w.ack_all(T0 + 1_000);
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": t["id"], "action": "stop"}),
        T0 + 2_000,
        60_000,
    );
    let got = w.ack_all(T0 + 2_000);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.window.result" && v["outcome"] == "cannot")
    );
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": t["id"], "action": "open"}),
        T0 + 3_000,
        60_000,
    );
    let jobs = w.core.take_jobs();
    assert!(
        jobs.iter()
            .any(|j| matches!(j, Job::Window(x) if x.place == "app"
        && x.app.as_deref() == Some("/System/Applications/Utilities/Terminal.app")))
    );
    // No app found: said to be in a terminal, nothing to open.
    w.core.reconcile(&[waiting(fg, false, None)], T0 + 4_000);
    let i = task_of(&w, fg)["in_window"].clone();
    assert_eq!(
        (i["place"].as_str(), i["can_open"].clone()),
        (Some("terminal"), json!(false))
    );
    // Waiting for words, not a permission.
    w.core.reconcile(
        &[AgentSeen {
            waiting_for: Some("input needed".into()),
            ..waiting(fg, false, None)
        }],
        T0 + 5_000,
    );
    assert_eq!(task_of(&w, fg)["in_window"]["waits_for"], "input");
    // Not waiting any more: the buttons say so.
    w.core.reconcile(
        &[AgentSeen {
            status: "busy".into(),
            ..waiting(fg, false, None)
        }],
        T0 + 6_000,
    );
    w.ack_all(T0 + 6_000);
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": t["id"], "action": "open"}),
        T0 + 7_000,
        60_000,
    );
    let got = w.ack_all(T0 + 7_000);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.window.result" && v["outcome"] == "not_waiting")
    );
}

#[test]
fn e42_a_card_dropped_in_a_restart_comes_back_when_its_window_raises_it_again() {
    // 2026-11-25: the core restarted, the background window's plugin came back after the
    // restart's grace; its card had been closed as gone with the window and the question went to
    // the window's own dialog, which nobody saw. The window raising it again shows it is there.
    let mut w = world();
    let bg = "bbbbbbbb-0000-0000-0000-000000000002";
    assert!(w.hello(bg, "i1").accept);
    card_from(&mut w, bg, "c9", T0 + 1_000);
    let saved = w.core.save();
    w.core = Engine::load(
        Me {
            id: PC.into(),
            agree_priv: [7; 32],
        },
        vec![Peer {
            id: PHONE.into(),
            agree_pub: w.phone.agree_pub(),
        }],
        &saved,
    )
    .unwrap();
    // No plugin within the grace: dropped as gone with its window.
    w.core.tick(T0 + 2_000);
    w.core.tick(T0 + 60_000);
    let closed = |w: &World| {
        w.core
            .ledger()
            .cards()
            .iter()
            .find(|c| c.card.id == "c9")
            .map(|c| matches!(c.state, pocketpane_ledger::CardState::Open))
    };
    assert_eq!(closed(&w), Some(false), "dropped as gone");
    // The plugin is back and raises the same card: open again, and it waits for an answer.
    assert!(w.hello(bg, "i1").accept);
    card_from(&mut w, bg, "c9", T0 + 61_000);
    assert_eq!(closed(&w), Some(true), "open again");
    assert_eq!(w.core.decision("c9", T0 + 62_000), Decision::Waiting);
}

fn turn(w: &mut World, seq: u64, start: bool, aborted: bool) {
    let kind = if start {
        EventKind::TurnStart {
            turn_id: Some(format!("u{seq}")),
            agent: None,
        }
    } else {
        EventKind::TurnComplete {
            turn_id: Some(format!("u{seq}")),
            aborted,
            agent: None,
            reason: None,
            ms: None,
        }
    };
    w.events("w1", "i1", vec![(seq, kind)]).unwrap();
}

fn ask(w: &mut World, seq: u64, question: &str, options: &[&str]) {
    let kind = EventKind::Ask {
        question: question.into(),
        options: options.iter().map(|o| o.to_string()).collect(),
        buttons: vec![],
        recap: None,
    };
    w.events("w1", "i1", vec![(seq, kind)]).unwrap();
}

/// "Window asks you" carries what the computer showed: the desktop app's own buttons come as plain-word
/// options marked `app` (unknown ones left off), the round's summary is the card's body, and
/// picking an app button asks the window to do it.
#[test]
fn e27o_closing_card_keeps_the_computers_buttons_and_summary() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    let b = |label: &str, app: Option<&str>| AskButton {
        label: label.into(),
        app: app.map(String::from),
    };
    let kind = EventKind::Ask {
        question: "Keep a record of this round?".into(),
        options: vec!["Not now".into()],
        buttons: vec![
            b("", Some("commit")),
            b("Not now", None),
            b("", Some("archive")),
        ],
        recap: Some("  The new version is in place, not recorded yet. ".into()),
    };
    w.events("w1", "i1", vec![(2, kind)]).unwrap();
    turn(&mut w, 3, false, false);
    let cards = w.core.ledger().snapshot().cards;
    let c = &cards[0];
    let opts = c.options.as_ref().unwrap();
    assert_eq!(
        opts.len(),
        2,
        "archive is not one CouchShip shows: {opts:?}"
    );
    assert_eq!(opts[0].app.as_deref(), Some("commit"));
    assert_eq!(opts[0].label, "Record these changes");
    assert_eq!(
        (opts[1].label.as_str(), opts[1].app.as_deref()),
        ("Not now", None)
    );
    assert_eq!(
        c.text.as_deref(),
        Some("The new version is in place, not recorded yet.")
    );
    let id = c.id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": id, "choice": "o1"}),
        T0 + 10,
        300_000,
    );
    w.ack_all(T0 + 10);
    let cmd = w.core.next("w1", "i1", T0 + 10).unwrap().unwrap();
    assert!(
        said(&cmd.kind).starts_with("Go ahead and commit these changes.\n\n(The user's answer"),
        "{:?}",
        cmd.kind
    );
}

/// "Window asks you": the desktop app's next-step box asked "Is the trash emptied?" with a reply button,
/// and neither the phone nor the Mac showed anything, so a person away from the computer stayed
/// stuck. Now: a question card when the turn ends; the phone's tap is said to the window as the
/// button's words; the card goes when the window works again.
#[test]
fn e27_what_the_window_asks_as_its_turn_ends_reaches_the_phone() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(
        &mut w,
        2,
        "Is the trash emptied?",
        &["Emptied, start editing"],
    );
    // Asked, but the turn is still going: nothing yet.
    assert!(w.core.ledger().snapshot().cards.is_empty());
    turn(&mut w, 3, false, false);
    let cards = w.core.ledger().snapshot().cards;
    assert_eq!(cards.len(), 1);
    let c = &cards[0];
    assert_eq!(c.kind, pocketpane_protocol::sync::CardKind::Question);
    assert_eq!(c.closing, Some(true));
    assert_eq!(c.question.as_deref(), Some("Is the trash emptied?"));
    assert_eq!(
        c.options.as_ref().unwrap()[0].label,
        "Emptied, start editing"
    );
    assert_eq!(c.task_id, task);
    let got = w.ack_all(T0);
    assert!(
        got.iter().any(|v| v["type"] == "ledger.patch"
            && v["ops"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["item"]["closing"] == true)),
        "the phone gets the card: {got:?}"
    );

    // The phone taps the button: the window is told those words, once.
    let id = c.id.clone();
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": id, "choice": "o1"}),
        T0 + 10,
        300_000,
    );
    w.ack_all(T0 + 10);
    let cmd = w.core.next("w1", "i1", T0 + 10).unwrap().unwrap();
    assert!(
        said(&cmd.kind).starts_with("Emptied, start editing\n\n(The user's answer"),
        "{:?}",
        cmd.kind
    );
    assert_eq!(w.core.next("w1", "i1", T0 + 10), Ok(None));
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 20,
    );
    w.ack_all(T0 + 20);
    turn(&mut w, 4, true, false);
    assert!(
        w.core.ledger().snapshot().cards.is_empty(),
        "answered and the window works on: the card is gone"
    );
}

#[test]
fn e27b_closing_question_answered_on_the_computer_stopped_or_not_asked() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    // A turn with no question raises nothing.
    turn(&mut w, 1, true, false);
    turn(&mut w, 2, false, false);
    assert!(w.core.ledger().snapshot().cards.is_empty());
    // Stopped on the computer: what it meant to ask is not asked.
    turn(&mut w, 3, true, false);
    ask(&mut w, 4, "Merge?", &["merge"]);
    turn(&mut w, 5, false, true);
    assert!(w.core.ledger().snapshot().cards.is_empty());
    // Asked, then the person typed on the computer: the next turn closes it as answered there.
    turn(&mut w, 6, true, false);
    ask(&mut w, 7, "Which first?", &["Fix 1 first", "Fix 2 first"]);
    turn(&mut w, 8, false, false);
    assert_eq!(w.core.ledger().snapshot().cards.len(), 1);
    w.ack_all(T0);
    turn(&mut w, 9, true, false);
    assert!(w.core.ledger().snapshot().cards.is_empty());
    let got = w.ack_all(T0);
    assert!(
        got.iter().any(|v| v["type"] == "ledger.patch"
            && v["ops"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["op"] == "remove" && o["reason"] == "answered_on_pc")),
        "{got:?}"
    );
    // Own words from the phone (`text:…`) are said as written; with no buttons too.
    ask(&mut w, 10, "What next?", &[]);
    turn(&mut w, 11, false, false);
    let id = w.core.ledger().snapshot().cards[0].id.clone();
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": id, "choice": "text:Add the tests first"}),
        T0 + 10,
        300_000,
    );
    w.ack_all(T0 + 10);
    let cmd = w.core.next("w1", "i1", T0 + 10).unwrap().unwrap();
    assert!(
        said(&cmd.kind).starts_with("Add the tests first\n\n(The user's answer"),
        "{:?}",
        cmd.kind
    );
}

/// The Mac's click goes through `ui_answer`, not the phone's message: the same words reach the
/// window (found while testing in a real window, 2026-11-25: that path knew only merge cards).
#[test]
fn e27c_a_click_on_the_mac_says_the_reply_too() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(&mut w, 2, "Continue?", &["Continue", "Stop first"]);
    turn(&mut w, 3, false, false);
    let id = w.core.ledger().snapshot().cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o2", None, T0 + 10));
    let cmd = w.core.next("w1", "i1", T0 + 10).unwrap().unwrap();
    assert!(
        said(&cmd.kind).starts_with("Stop first\n\n(The user's answer"),
        "{:?}",
        cmd.kind
    );
}

/// Screenshot: "You said: look it up (The user's answer, sent from the CouchShip app…". The window
/// still gets which question it answers; what is kept and shown is the person's words only, said to
/// an open window or brought back with a launch.
#[test]
fn e27p_the_note_for_claude_is_not_shown_as_the_persons_words() {
    let yours = |w: &World, task: &str| -> Vec<String> {
        w.core
            .task_detail(task)
            .messages
            .unwrap_or_default()
            .into_iter()
            .filter(|m| m.who == pocketpane_protocol::sync::Who::You)
            .map(|m| m.text)
            .collect()
    };
    // An open window: a button, then the person's own words.
    for (choice, own) in [
        ("o2", "Stop first"),
        ("text:use version (\"B\")", "use version (\"B\")"),
    ] {
        let mut w = world();
        assert!(w.hello("w1", "i1").accept);
        let task = w.core.ledger().snapshot().tasks[0].id.clone();
        w.ack_all(T0);
        turn(&mut w, 1, true, false);
        ask(&mut w, 2, "Continue?", &["Continue", "Stop first"]);
        turn(&mut w, 3, false, false);
        let id = w.core.ledger().snapshot().cards[0].id.clone();
        assert!(w.core.ui_answer(&id, choice, None, T0 + 10));
        let cmd = w.core.next("w1", "i1", T0 + 10).unwrap().unwrap();
        assert!(
            said(&cmd.kind).contains("(The user's answer, given in the CouchShip app on this Mac,"),
            "Claude still gets it, and that it was on this computer"
        );
        w.core.result(
            CmdResult {
                cmd_id: cmd.cmd_id,
                outcome: "delivered".into(),
                message: None,
            },
            T0 + 20,
        );
        assert_eq!(yours(&w, &task), vec![own.to_string()]);
    }
    // Typed on the computer by a resumed session: the prompt it reports carries the note too.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    let prompt = EventKind::Prompt {
        origin: "pc".into(),
        text: pocketpane_ledger::with_answer_note(
            "look it up",
            "Shall I find out why there have been no suggestions?",
            false,
        ),
        attachments: None,
        images: None,
    };
    w.events("w1", "i1", vec![(1, prompt)]).unwrap();
    assert_eq!(yours(&w, &task), vec!["look it up".to_string()]);
    let t = w.core.ledger().task(&task).unwrap().asked.clone();
    assert_eq!(t.as_deref(), Some("look it up"));
    // Kept with the note before the fix (seen on a real machine): clean once the core starts again,
    // the task's line and its conversation alike; words without it stay to the letter.
    let note = pocketpane_ledger::with_answer_note(
        "look it up",
        "Shall I find out why there has been no work record?",
        false,
    );
    let line = note.split_whitespace().collect::<Vec<_>>().join(" ");
    let saved = w.core.save();
    let old = saved.replace(
        r#""asked":"look it up""#,
        &format!(r#""asked":{}"#, json!(line)),
    );
    let old = old.replace(
        r#""text":"look it up""#,
        &format!(r#""text":{}"#, json!(note)),
    );
    assert_ne!(old, saved, "the old way of keeping it is laid in");
    let me = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let back = Engine::load(me, w.core.phones().to_vec(), &old).unwrap();
    let mine: Vec<_> = back.task_detail(&task).messages.unwrap_or_default();
    assert!(mine.iter().all(|m| m.text == "look it up"), "{mine:?}");
    assert_eq!(
        back.ledger().task(&task).unwrap().asked.as_deref(),
        Some("look it up")
    );
}

/// A button of the desktop app ("Record changes") asks Claude in English: never kept as the person's first
/// words on the task, the line its card shows as "You said".
#[test]
fn e27q_what_a_button_asks_of_claude_is_not_the_persons_first_words() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    let prompt = |text: &str| EventKind::Prompt {
        origin: "pc".into(),
        text: text.into(),
        attachments: None,
        images: None,
    };
    let button = prompt("Go ahead and commit these changes.");
    w.events("w1", "i1", vec![(1, button)]).unwrap();
    assert_eq!(w.core.ledger().task(&task).unwrap().asked, None);
    w.events("w1", "i1", vec![(2, prompt("change the login page"))])
        .unwrap();
    let asked = w.core.ledger().task(&task).unwrap().asked.clone();
    assert_eq!(asked.as_deref(), Some("change the login page"));
}

/// Two windows in the same folder: the reply goes to the window that asked, not the one active
/// last (found in a real window, 2026-11-25). Two tasks (one
/// conversation, one task; one task of the folder's branch before), and the other one working
/// does not take the question off.
#[test]
fn e27d_the_reply_goes_to_the_window_that_asked() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    assert!(w.hello("w2", "i2").accept);
    let tasks = w.core.ledger().snapshot().tasks;
    assert_eq!(tasks.len(), 2, "two conversations, two tasks");
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(&mut w, 2, "Continue?", &["Continue"]);
    turn(&mut w, 3, false, false);
    // The other window works on after that.
    w.events(
        "w2",
        "i2",
        vec![(
            50,
            EventKind::TurnStart {
                turn_id: Some("x".into()),
                agent: None,
            },
        )],
    )
    .unwrap();
    let id = w.core.ledger().snapshot().cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 10));
    assert_eq!(
        w.core.next("w2", "i2", T0 + 10),
        Ok(None),
        "not the other window"
    );
    let cmd = w.core.next("w1", "i1", T0 + 10).unwrap().unwrap();
    assert!(
        said(&cmd.kind).starts_with("Continue\n\n(The user's answer"),
        "{:?}",
        cmd.kind
    );
}

/// A restart (a new version put in place) keeps "Window asks you": no plugin holds it, so no plugin comes
/// back for it (found in a real window: the card left as "window gone").
#[test]
fn e27e_a_closing_question_outlives_a_restart() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(&mut w, 2, "Continue?", &["Continue"]);
    turn(&mut w, 3, false, false);
    let saved = w.core.save();
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phones = vec![Peer {
        id: PHONE.into(),
        agree_pub: w.phone.agree_pub(),
    }];
    w.core = Engine::load(pc, phones, &saved).unwrap();
    w.core.tick(T0 + 1_000);
    w.hello("w1", "i2");
    for t in [T0 + 30_000, T0 + 60_000] {
        w.core.tick(t);
    }
    let cards = w.core.ledger().snapshot().cards;
    assert_eq!(cards.len(), 1, "still waiting on the person");
    let id = cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 61_000));
}

/// The desktop app stops an idle session's process minutes after it asked (found in a real window,
/// The card left as "window gone"). The card stays, and the answer brings back the
/// window that asked, not the other open window of the same folder.
#[test]
fn e27f_the_asking_window_gone_the_card_stays_and_its_window_is_brought_back() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    assert!(w.hello("w2", "i2").accept);
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(&mut w, 2, "Continue?", &["Continue"]);
    turn(&mut w, 3, false, false);
    w.events(
        "w1",
        "i1",
        vec![(
            4,
            EventKind::SessionEnd {
                reason: Some("other".into()),
            },
        )],
    )
    .unwrap();
    let cards = w.core.ledger().snapshot().cards;
    assert_eq!(cards.len(), 1, "still waiting on the person");
    let id = cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 10));
    assert_eq!(
        w.core.next("w2", "i2", T0 + 10),
        Ok(None),
        "not the other window"
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.resume.as_deref(), Some("w1"));
    assert!(l[0].request.text.starts_with("Continue\n\n"));
}

/// A window brought back in the background holds its conversation: the desktop app will not open it
/// ("running somewhere else"). Idle for 3 minutes after its turn, it is stopped with the official
/// `claude stop` ("closes itself after a few idle minutes").
#[test]
fn e27g_a_window_brought_back_is_stopped_once_idle_a_while() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(&mut w, 2, "Continue?", &["Continue"]);
    turn(&mut w, 3, false, false);
    w.events(
        "w1",
        "i1",
        vec![(4, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    let id = w.core.ledger().snapshot().cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 10));
    let l = w.core.take_launches();
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "w1".into(),
            branch: None,
        }),
        None,
        T0 + 20,
    );
    w.core.take_jobs();
    // Back: its plugin says hello, the turn runs and ends.
    w.hello("w1", "i3");
    let ev = |seq, kind| Events {
        window: "w1".into(),
        instance: "i3".into(),
        events: vec![Event {
            seq,
            at: T0 + 1_000 + seq,
            kind,
        }],
    };
    w.core
        .events(
            ev(
                1,
                EventKind::TurnStart {
                    turn_id: Some("b".into()),
                    agent: None,
                },
            ),
            T0,
        )
        .unwrap();
    w.core
        .events(
            ev(
                2,
                EventKind::TurnComplete {
                    turn_id: Some("b".into()),
                    aborted: false,
                    agent: None,
                    reason: None,
                    ms: None,
                },
            ),
            T0,
        )
        .unwrap();
    let stops = |w: &mut World| {
        w.core
            .take_jobs()
            .into_iter()
            .filter_map(|j| match j {
                Job::Stop(s) => Some(s),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    w.core.tick(T0 + 1_002 + 60_000);
    assert!(stops(&mut w).is_empty(), "a minute idle: kept");
    w.core.tick(T0 + 1_002 + BROUGHT_BACK_IDLE_MS);
    assert_eq!(stops(&mut w), ["w1"]);
    w.core.tick(T0 + 1_002 + BROUGHT_BACK_IDLE_MS * 2);
    assert!(stops(&mut w).is_empty(), "once");
    // A window someone opened on the computer was never brought back: never stopped.
    assert!(w.hello("w2", "i9").accept);
    w.core
        .events(
            Events {
                window: "w2".into(),
                instance: "i9".into(),
                events: vec![Event {
                    seq: 1,
                    at: T0,
                    kind: EventKind::TurnComplete {
                        turn_id: None,
                        aborted: false,
                        agent: None,
                        reason: None,
                        ms: None,
                    },
                }],
            },
            T0,
        )
        .unwrap();
    w.core.tick(T0 + BROUGHT_BACK_IDLE_MS * 10);
    assert!(stops(&mut w).is_empty());
}

/// A window brought back whose turn ended with work left running (a background `du`, a helper) is
/// not idle: `claude stop` would stop that work and the task would drop out of "In progress"
/// ("Help me clean up the disk": stopped 3 minutes after its turn while two size checks still ran). When
/// the work wakes it, the turn after that starts the idle time again.
#[test]
fn e27g2_a_window_brought_back_with_work_left_running_is_not_stopped() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    w.ack_all(T0);
    turn(&mut w, 1, true, false);
    ask(&mut w, 2, "Continue?", &["Continue"]);
    turn(&mut w, 3, false, false);
    w.events(
        "w1",
        "i1",
        vec![(4, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    let id = w.core.ledger().snapshot().cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 10));
    let l = w.core.take_launches();
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "w1".into(),
            branch: None,
        }),
        None,
        T0 + 20,
    );
    w.core.take_jobs();
    w.hello("w1", "i3");
    let send = |w: &mut World, seq: u64, at: u64, kind: EventKind| {
        w.core
            .events(
                Events {
                    window: "w1".into(),
                    instance: "i3".into(),
                    events: vec![Event { seq, at, kind }],
                },
                T0,
            )
            .unwrap();
    };
    let start = |turn: &str| EventKind::TurnStart {
        turn_id: Some(turn.into()),
        agent: None,
    };
    let end = |turn: &str| EventKind::TurnComplete {
        turn_id: Some(turn.into()),
        aborted: false,
        agent: None,
        reason: None,
        ms: None,
    };
    let stops = |w: &mut World| {
        w.core
            .take_jobs()
            .into_iter()
            .filter_map(|j| match j {
                Job::Stop(s) => Some(s),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let at = T0 + 1_000;
    send(&mut w, 1, at, start("b"));
    send(&mut w, 2, at + 1, end("b"));
    send(
        &mut w,
        3,
        at + 1,
        EventKind::Background {
            n: 2,
            tasks: vec![BackgroundItem {
                id: None,
                r#type: "shell".into(),
                what: "du -sh ~/Library/Caches".into(),
            }],
        },
    );
    w.core.tick(at + BROUGHT_BACK_IDLE_MS * 3);
    assert!(stops(&mut w).is_empty(), "work left running: kept");
    // The work ended and woke it; that turn ends with nothing left.
    let at = at + BROUGHT_BACK_IDLE_MS * 4;
    send(&mut w, 4, at, start("c"));
    send(&mut w, 5, at + 1, end("c"));
    send(
        &mut w,
        6,
        at + 1,
        EventKind::Background {
            n: 0,
            tasks: vec![],
        },
    );
    w.core.tick(at + 60_000);
    assert!(stops(&mut w).is_empty(), "a minute idle: kept");
    w.core.tick(at + 1 + BROUGHT_BACK_IDLE_MS);
    assert_eq!(stops(&mut w), ["w1"]);
}

/// A background session stopped with `claude stop` comes back as a new session (measured
/// 2026-11-25: `--resume a9ecafad` went on as 96abcf18): that one is watched and stopped.
#[test]
fn e27h_brought_back_under_a_new_id_that_one_is_stopped() {
    let mut w = world();
    assert!(w.hello("aaaaaaaa-0000-0000-0000-000000000001", "i1").accept);
    let win = "aaaaaaaa-0000-0000-0000-000000000001";
    w.ack_all(T0);
    let ev = |win: &str, inst: &str, seq: u64, kind: EventKind| Events {
        window: win.into(),
        instance: inst.into(),
        events: vec![Event {
            seq,
            at: T0 + seq,
            kind,
        }],
    };
    w.core
        .events(
            ev(
                win,
                "i1",
                1,
                EventKind::TurnStart {
                    turn_id: None,
                    agent: None,
                },
            ),
            T0,
        )
        .unwrap();
    w.core
        .events(
            ev(
                win,
                "i1",
                2,
                EventKind::Ask {
                    question: "Continue?".into(),
                    options: vec!["Continue".into()],
                    buttons: vec![],
                    recap: None,
                },
            ),
            T0,
        )
        .unwrap();
    w.core
        .events(
            ev(
                win,
                "i1",
                3,
                EventKind::TurnComplete {
                    turn_id: None,
                    aborted: false,
                    agent: None,
                    reason: None,
                    ms: None,
                },
            ),
            T0,
        )
        .unwrap();
    w.core
        .events(ev(win, "i1", 4, EventKind::SessionEnd { reason: None }), T0)
        .unwrap();
    let id = w.core.ledger().snapshot().cards[0].id.clone();
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 10));
    let l = w.core.take_launches();
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "bbbbbbbb".into(),
            branch: None,
        }),
        None,
        T0 + 20,
    );
    let new = "bbbbbbbb-0000-0000-0000-000000000002";
    assert!(w.hello(new, "i2").accept);
    let tasks = w.core.ledger().snapshot().tasks;
    assert_eq!(tasks.len(), 1, "the new id joins the same task");
    w.core
        .events(
            ev(
                new,
                "i2",
                1,
                EventKind::TurnStart {
                    turn_id: None,
                    agent: None,
                },
            ),
            T0,
        )
        .unwrap();
    w.core
        .events(
            ev(
                new,
                "i2",
                2,
                EventKind::TurnComplete {
                    turn_id: None,
                    aborted: false,
                    agent: None,
                    reason: None,
                    ms: None,
                },
            ),
            T0,
        )
        .unwrap();
    w.core.tick(T0 + 2 + BROUGHT_BACK_IDLE_MS);
    let stops: Vec<String> = w
        .core
        .take_jobs()
        .into_iter()
        .filter_map(|j| match j {
            Job::Stop(s) => Some(s),
            _ => None,
        })
        .collect();
    assert_eq!(stops, [new]);
}

#[test]
fn e27i_claude_stop_takes_the_short_id() {
    use pocketpane_core::launcher::short_id;
    assert_eq!(short_id("cf58c86e-aba6-40a0-9f27-52e930be1b3b"), "cf58c86e");
    assert_eq!(short_id("cf58c86e"), "cf58c86e");
}

fn question_card(w: &mut World, id: &str) {
    let input = json!({"questions": [{"question": "Translate to Japanese?", "header": "Translation", "multiSelect": false,
        "options": [{"label": "Do not translate"}, {"label": "Translate to Japanese"}]}]});
    let r = w.core.card(
        CardRequest {
            window: "w1".into(),
            instance: "i1".into(),
            card_id: id.into(),
            tool: "AskUserQuestion".into(),
            input,
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
}

/// A window stopped (or crashed) while its question with options waited: the card stays as
/// "Window asks you" and the pick brings the window back in words.
#[test]
fn e27j_a_question_whose_window_went_stays_and_its_pick_brings_it_back() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    question_card(&mut w, "c_q");
    w.ack_all(T0);
    // `claude stop`: the hook is cancelled, then the session ends.
    w.core.settled("c_q", Settled::Aborted, T0 + 100);
    assert_eq!(
        w.core.ledger().snapshot().cards.len(),
        1,
        "waiting a moment"
    );
    w.events(
        "w1",
        "i1",
        vec![(1, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    w.core.tick(T0 + 100 + ABORT_GRACE_MS * 2);
    let cards = w.core.ledger().snapshot().cards;
    assert_eq!(cards.len(), 1, "still waiting on the person");
    assert_eq!(cards[0].closing, Some(true));
    assert!(w.core.ui_answer("c_q", "o2", None, T0 + 60_000));
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.resume.as_deref(), Some("w1"));
    assert!(l[0].request.text.starts_with("Translate to Japanese\n\n"));
}

/// Cancelled with the window going on (the person answered its own dialog): answered on the
/// computer, after the moment's wait. A window gone with no word from its plugin keeps it too.
#[test]
fn e27k_cancelled_and_the_window_goes_on_answered_on_the_computer() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    question_card(&mut w, "c_q");
    w.ack_all(T0);
    w.core.settled("c_q", Settled::Aborted, T0 + 100);
    w.core.tick(T0 + 100 + ABORT_GRACE_MS - 1);
    assert_eq!(w.core.ledger().snapshot().cards.len(), 1);
    w.core.tick(T0 + 100 + ABORT_GRACE_MS);
    assert!(w.core.ledger().snapshot().cards.is_empty());
    let got = w.ack_all(T0);
    assert!(got.iter().any(|v| {
        v["type"] == "ledger.patch"
            && v["ops"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["op"] == "remove" && o["reason"] == "answered_on_pc")
    }));
    // The plugin killed before it could say anything: the session's end alone keeps it.
    question_card(&mut w, "c_q2");
    w.events(
        "w1",
        "i1",
        vec![(1, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    let cards = w.core.ledger().snapshot().cards;
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].closing, Some(true));
}

/// The session's end often reaches the core before the plugin's "cancelled" (measured
/// 2026-11-25: the kept card was then closed as answered on the computer).
#[test]
fn e27l_the_plugins_cancel_after_the_sessions_end_keeps_the_card() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    question_card(&mut w, "c_q");
    w.events(
        "w1",
        "i1",
        vec![(1, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    w.core.settled("c_q", Settled::Aborted, T0 + 200);
    w.core.settled("c_q", Settled::TurnEnded, T0 + 300);
    w.core.tick(T0 + ABORT_GRACE_MS * 3);
    let cards = w.core.ledger().snapshot().cards;
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].closing, Some(true));
    assert!(w.core.ui_answer("c_q", "o1", None, T0 + 60_000));
    assert!(
        w.core.take_launches()[0]
            .request
            .text
            .starts_with("Do not translate\n\n")
    );
}

/// `claude stop` while a question waits: the plugin also reports the turn stopped, before or
/// after the session's end (measured 2026-11-25: that end closed the kept card).
#[test]
fn e27m_the_stopped_turns_end_keeps_the_question() {
    for end_first in [true, false] {
        let mut w = world();
        assert!(w.hello("w1", "i1").accept);
        turn(&mut w, 1, true, false);
        question_card(&mut w, "c_q");
        let stopped = EventKind::TurnComplete {
            turn_id: Some("u1".into()),
            aborted: true,
            agent: None,
            reason: None,
            ms: None,
        };
        let gone = EventKind::SessionEnd { reason: None };
        let evs = if end_first {
            vec![(2, gone), (3, stopped)]
        } else {
            vec![(2, stopped), (3, gone)]
        };
        w.events("w1", "i1", evs).unwrap();
        w.core.settled("c_q", Settled::Aborted, T0 + 50);
        w.core.tick(T0 + ABORT_GRACE_MS * 3);
        let cards = w.core.ledger().snapshot().cards;
        assert_eq!(cards.len(), 1, "end first: {end_first}");
        assert_eq!(cards[0].closing, Some(true));
    }
    // A turn stopped with the window going on (Esc): answered on the computer after the moment.
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    turn(&mut w, 1, true, false);
    question_card(&mut w, "c_q");
    turn(&mut w, 2, false, true);
    w.core.tick(T0 + 2 + ABORT_GRACE_MS);
    assert!(w.core.ledger().snapshot().cards.is_empty());
}

/// A dying plugin says hello again after its session ended (measured 2026-11-25): refused, so the
/// window stays closed and a reply brings it back instead of waiting for a window gone.
#[test]
fn e27n_a_plugin_after_its_sessions_end_is_not_a_window_again() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    question_card(&mut w, "c_q");
    w.events(
        "w1",
        "i1",
        vec![(1, EventKind::SessionEnd { reason: None })],
    )
    .unwrap();
    assert!(
        !w.hello("w1", "i1").accept,
        "the same process, after its end"
    );
    let win = w
        .core
        .ledger()
        .windows()
        .iter()
        .find(|x| x.id == "w1")
        .unwrap()
        .state;
    assert_eq!(win, WindowState::Closed);
    assert!(w.core.ui_answer("c_q", "o2", None, T0 + 10));
    assert!(
        w.core.take_launches()[0]
            .request
            .text
            .starts_with("Translate to Japanese\n\n")
    );
    // Brought back: a new process of the same session is a window again.
    assert!(w.hello("w1", "i2").accept);
}

fn said(k: &CmdKind) -> String {
    match k {
        CmdKind::Say { text } => text.clone(),
        other => format!("{other:?}"),
    }
}

/// A question answered while CouchShip was being swapped in: its window got the answer from the
/// computer while the card, picked here too, never got handed over and said "not delivered". Its
/// question tool ending closes the card as answered on the computer; a card answered from here and
/// handed over is not touched, nor another window's.
#[test]
fn e6b_question_tool_over_closes_the_card_still_waiting() {
    let mut w = world();
    w.hello("w1", "i1");
    let q = |id: &str| CardRequest {
        window: "w1".into(),
        instance: "i1".into(),
        card_id: id.into(),
        tool: "AskUserQuestion".into(),
        input: json!({"questions": [{"question": "Hand it in now?", "multiSelect": false,
            "options": [{"label": "Wait for review"}, {"label": "Hand in now"}]}]}),
        suggestions: None,
        permission_mode: None,
        agent: None,
        must_ask: false,
    };
    let done = |w: &mut World, seq: u64, call: &str| {
        w.events(
            "w1",
            "i1",
            vec![(
                seq,
                EventKind::ToolDone {
                    tool: "AskUserQuestion".into(),
                    call_id: Some(call.into()),
                    is_error: false,
                    background_task: None,
                    output_file: None,
                    drawing: None,
                },
            )],
        )
        .unwrap();
    };
    // Picked here, never handed over (the plugin had let go): closed when the tool ends.
    assert_eq!(w.core.card(q("c_a"), T0), Ok(CardRoute::Ask));
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_a", "choice": "o1"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    done(&mut w, 1, "k1");
    assert!(
        !w.core
            .ledger()
            .snapshot()
            .cards
            .iter()
            .any(|c| c.id == "c_a"),
        "answered on the computer, not 'not delivered'"
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter().any(|v| v["type"] == "card.answer.result"
            && v["card_id"] == "c_a"
            && v["outcome"] == "handled_on_pc"),
        "the one who picked here hears it was answered on the computer: {got:?}"
    );
    // Answered from here and handed over: the tool's end changes nothing more.
    assert_eq!(w.core.card(q("c_b"), T0), Ok(CardRoute::Ask));
    w.ack_all(T0);
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_b", "choice": "o2"}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    assert!(matches!(
        w.core.decision("c_b", T0),
        Decision::Decided { .. }
    ));
    let before = w
        .core
        .ledger()
        .snapshot()
        .cards
        .iter()
        .find(|c| c.id == "c_b")
        .cloned();
    done(&mut w, 2, "k2");
    let after = w
        .core
        .ledger()
        .snapshot()
        .cards
        .iter()
        .find(|c| c.id == "c_b")
        .cloned();
    assert_eq!(before, after, "handed over already");
}

/// 2026-11-25: the desktop app puts a `<system-reminder>` before the person's words in a worktree;
/// it is not shown. A pasted picture is kept on the message, and a phone asks for its preview: one
/// of another task, or not kept on this computer, comes back `missing`.
#[test]
fn pc_words_without_reminders_and_pictures_kept() {
    use pocketpane_protocol::sync::ImageRef;
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    let pic = |id: &str| ImageRef {
        id: id.into(),
        name: Some("shot.png".into()),
    };
    w.events(
        "w1",
        "i1",
        vec![
            (
                1,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: "<system-reminder>\nYou are operating in a git worktree.\n</system-reminder>\n\nwhat does this mean".into(),
                    attachments: Some(vec!["shot.png".into()]),
                    images: Some(vec![pic("im_abc123"), pic("im_../../etc")]),
                },
            ),
            (
                2,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: "<system-reminder>x</system-reminder>".into(),
                    attachments: None,
                    images: None,
                },
            ),
        ],
    )
    .unwrap();
    w.ack_all(T0);
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    let got = w.ack_all(T0);
    let d = got.iter().find(|v| v["type"] == "task.detail").unwrap();
    let ms = d["messages"].as_array().unwrap();
    assert_eq!(
        ms.len(),
        1,
        "a message of only a reminder is not one: {ms:?}"
    );
    assert_eq!(ms[0]["text"], "what does this mean");
    assert_eq!(
        ms[0]["images"],
        json!([{"id": "im_abc123", "name": "shot.png"}]),
        "a bad id is dropped"
    );
    assert_eq!(
        w.core.ledger().task(&task).unwrap().asked.as_deref(),
        Some("what does this mean")
    );

    for (t, id) in [
        (task.as_str(), "im_abc123"),
        ("t_other", "im_abc123"),
        (task.as_str(), "im_zzz999"),
    ] {
        w.send(
            json!({"type": "task.image.request", "schema": 1, "task_id": t, "image_id": id}),
            T0,
            300_000,
        );
        let got = w.ack_all(T0);
        let r = got
            .iter()
            .find(|v| v["type"] == "task.image")
            .expect("an answer");
        assert_eq!(r["image_id"], id);
        // Nothing is kept in tests (no data folder): always missing, never another file.
        assert_eq!(r["outcome"], "missing");
        assert!(r.get("data").is_none());
    }
}

/// The usage page opened over and over on a line that carries nothing: each range's answer waits
/// once, not once per opening; one that waited long gives way to a new one. And the computer's row
/// says which day its 「today」 is and how many requests, the same as the usage answer's last day.
#[test]
fn e19k2_usage_asked_again_does_not_pile_up() {
    let mut w = world();
    let ask = |w: &mut World, at: u64| {
        for range in ["week", "month"] {
            w.send(
                json!({"type": "usage.request", "schema": 2, "range": range}),
                at,
                300_000,
            );
        }
    };
    w.ack_all(T0);
    for i in 0..5 {
        ask(&mut w, T0 + i * 1_000);
    }
    let got = w.ack_all(T0 + 5_000);
    let of = |got: &[Value], r: &str| {
        got.iter()
            .filter(|v| v["type"] == "usage" && v["range"] == r)
            .count()
    };
    assert_eq!((of(&got, "week"), of(&got, "month")), (1, 1));
    // Acknowledged: the next opening gets a new one.
    ask(&mut w, T0 + 10_000);
    let got = w.ack_all(T0 + 10_000);
    assert_eq!((of(&got, "week"), of(&got, "month")), (1, 1));
    let u = got
        .iter()
        .find(|v| v["type"] == "usage" && v["range"] == "week")
        .unwrap();
    let last = u["days"].as_array().unwrap().last().unwrap();
    w.core.computer_started("Mac".into(), T0 + 10_000);
    let c = w.core.ledger().snapshot().computer.unwrap();
    assert_eq!(c.today_day.as_deref(), last["day"].as_str());
    assert_eq!(c.today_requests, last["requests"].as_u64());
}

/// "Do later" keeps a suggestion whatever later batches say, until it is started, marked done or
/// ignored; "Done" never comes back; every action is feedback for the daily job, with a reason
/// or words; "Your habits" the job writes are kept, a deleted one never comes back; a suggestion
/// shown 3 days with nothing done is listed as such.
#[test]
fn e19l_later_done_and_feedback() {
    let mut w = world();
    let b = |id: &str, day: &str, rev: u64, keys: &[&str], habits: Value| {
        let sug: Vec<Value> = keys.iter().enumerate().map(|(i, k)| json!({"item_id": format!("s_{day}_0{}", i + 1), "stable_key": k, "rank": i + 1,
            "title": format!("Do {k}"), "why": "because", "basis": [{"text": "x", "verified": true}], "action_kind": if *k == "k3" { "cannot_help" } else { "can_run" }, "requires_human": false})).collect();
        json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": id, "day": day, "revision": rev,
               "status": "ok", "valid_until": format!("{day}T23:59:59Z"), "source": {"generated_at": format!("{day}T07:00:00Z"), "windows_read": 1, "windows_empty": 0, "verified": "all"},
               "suggestions": sug, "revisit": [], "habits": habits})
    };
    let act = |w: &mut World, body: Value| {
        let mut x = body;
        x["type"] = json!("daily.action");
        x["schema"] = json!(1);
        w.send(x, T0, 300_000);
        w.ack_all(T0)
            .into_iter()
            .find(|v| v["type"] == "daily.action.result")
            .unwrap()
    };
    w.core
        .daily_batch(
            b(
                "b1",
                "2026-11-06",
                1,
                &["k1", "k2", "k3", "k4"],
                json!(["You top up on the 1st"]),
            ),
            T0,
        )
        .unwrap();
    w.ack_all(T0);
    // Later, with a reason given afterwards on its own.
    let r = act(
        &mut w,
        json!({"action_id": "a1", "batch_id": "b1", "item_id": "s_2026-11-06_01", "stable_key": "k1", "action": "later"}),
    );
    assert_eq!(r["outcome"], "applied", "{r}");
    // Done (Claude can't help), ignore with a reason, a note alone.
    assert_eq!(
        act(
            &mut w,
            json!({"action_id": "a2", "batch_id": "b1", "item_id": "s_2026-11-06_03", "stable_key": "k3", "action": "done"})
        )["outcome"],
        "applied"
    );
    assert_eq!(
        act(
            &mut w,
            json!({"action_id": "a3", "batch_id": "b1", "item_id": "s_2026-11-06_02", "stable_key": "k2", "action": "ignore", "reason": "bad_timing"})
        )["outcome"],
        "applied"
    );
    assert_eq!(
        act(
            &mut w,
            json!({"action_id": "a4", "batch_id": "b1", "item_id": "s_2026-11-06_04", "stable_key": "k4", "action": "feedback", "note": "This client stopped"})
        )["outcome"],
        "applied"
    );
    // The next batch has none of k1, k3: k1 stays in "Do later", k3 is gone for good.
    w.core
        .daily_batch(
            b(
                "b2",
                "2026-11-07",
                1,
                &["k2", "k3", "k5"],
                json!(["You top up on the 1st", "You check reviews yourself"]),
            ),
            T0,
        )
        .unwrap();
    let got = w.ack_all(T0);
    let sent = got.iter().find(|v| v["type"] == "daily.batch").unwrap();
    let keys: Vec<&str> = sent["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["k2", "k5"], "k3 done: not shown");
    assert_eq!(sent["later"][0]["stable_key"], "k1", "{}", sent["later"]);
    assert_eq!(sent["later"][0]["title"], "Do k1");
    assert!(sent["later"][0].get("item_id").is_none());
    // Started from "Do later" (not in any batch now): leaves the list.
    let r = act(
        &mut w,
        json!({"action_id": "a5", "batch_id": "b2", "stable_key": "k1", "action": "ignore"}),
    );
    assert_eq!(r["outcome"], "applied", "{r}");
    assert!(w.core.daily().later.is_empty());
    // Undo done: back.
    assert_eq!(
        act(
            &mut w,
            json!({"action_id": "a6", "batch_id": "b2", "stable_key": "k3", "action": "undone"})
        )["outcome"],
        "applied"
    );
    assert!(w.core.daily().done.is_empty());
    // The feedback the daily job gets.
    let f = w.core.daily_feedback(T0);
    let acts: Vec<(&str, &str)> = f["feedback"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| {
            (
                x["stable_key"].as_str().unwrap(),
                x["action"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        acts,
        [
            ("k1", "later"),
            ("k2", "ignore"),
            ("k4", "note"),
            ("k1", "ignore")
        ],
        "{f}"
    );
    let k2 = f["feedback"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["stable_key"] == "k2")
        .unwrap();
    assert_eq!(k2["reason"], "bad_timing");
    assert_eq!(k2["title"], "Do k2");
    let k4 = f["feedback"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["stable_key"] == "k4")
        .unwrap();
    assert_eq!(k4["note"], "This client stopped");
    assert_eq!(
        f["habits"],
        json!(["You top up on the 1st", "You check reviews yourself"])
    );
    // A habit deleted: gone, and not written back by the next batch.
    let id = w.core.daily().habits[1].id.clone();
    assert!(w.core.remove_habit(&id));
    w.core
        .daily_batch(
            b(
                "b3",
                "2026-11-08",
                1,
                &["k2", "k5"],
                json!(["You top up on the 1st", "You check reviews yourself"]),
            ),
            T0,
        )
        .unwrap();
    w.ack_all(T0);
    assert_eq!(w.core.daily().habits.len(), 1);
    // k5 shown on two days, k2 on three, k2 has feedback: only k5 would be listed after a third day.
    w.core
        .daily_batch(b("b4", "2026-11-09", 1, &["k5"], json!([])), T0)
        .unwrap();
    w.ack_all(T0);
    let f = w.core.daily_feedback(T0);
    let quiet: Vec<&str> = f["shown_without_answer"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(quiet, ["k5"], "{f}");
    assert!(
        w.core.daily().habits.is_empty(),
        "an empty list replaces them"
    );
    // The phones' lists after a reinstall carry "Do later", done and the habits.
    w.send(
        json!({"type": "daily.sync.request", "schema": 1, "sync_id": "y1"}),
        T0,
        300_000,
    );
    let st = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "daily.sync.state")
        .unwrap();
    assert!(
        st["later"].is_array() && st["done"].is_array() && st["habits"].is_array(),
        "{st}"
    );
}

#[test]
fn e24_the_windows_checklist_and_turn_reach_the_task() {
    // Claude's window listed 6 steps and was on the 2nd for 24 minutes;
    // CouchShip said only "Thinking". The plugin's checklist events and the turn's start reach the task.
    let mut w = world();
    w.hello("w1", "i1");
    send_events(
        &mut w,
        json!([
            {"seq": 1, "at": T0 + 1000, "kind": "turn_start", "turn_id": "u1"},
            {"seq": 2, "at": T0 + 2000, "kind": "checklist", "items": [
                {"text": "Work out the verification code 2.0 integration", "status": "in_progress"},
                {"text": "Backend: send codes for code login", "status": "pending"}
            ]},
            {"seq": 3, "at": T0 + 3000, "kind": "checklist", "advance": true},
            // A kind this core does not know is still dropped quietly.
            {"seq": 4, "at": T0 + 3500, "kind": "something_new", "x": 1}
        ]),
    );
    let t = w.core.ledger().snapshot().tasks[0].clone();
    assert_eq!(
        t.turn_since.as_deref(),
        Some(pocketpane_ledger::iso(T0 + 1000).as_str())
    );
    let c = t.checklist.expect("listed");
    assert_eq!(
        c.items
            .iter()
            .map(|i| (i.text.as_str(), i.status.as_str()))
            .collect::<Vec<_>>(),
        [
            (
                "Work out the verification code 2.0 integration",
                "completed"
            ),
            ("Backend: send codes for code login", "in_progress")
        ]
    );
    send_events(
        &mut w,
        json!([{"seq": 5, "at": T0 + 9000, "kind": "turn_complete", "turn_id": "u1"}]),
    );
    let t = w.core.ledger().snapshot().tasks[0].clone();
    assert_eq!(t.turn_since, None, "no turn runs");
    assert!(t.checklist.is_some(), "the list stays after the turn");
}

/// 2026-12-03: a long task's detail (160–230 KB) was over the relay's 64 KiB, so the MQTT
/// library dropped the connection on every send; kept in the outbox, it went again on every
/// reconnect (34 504 drops, "Cannot reach the server" flashing). Now it is cut to one message, the oldest
/// words counted in `earlier`, and only the newest detail of a task waits for the phone.
#[test]
fn e41_a_long_detail_fits_one_relay_message_and_only_the_newest_waits() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    // The phone goes away with the detail open; the window keeps talking.
    for i in 1..=300u64 {
        w.events(
            "w1",
            "i1",
            vec![(
                i,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: format!("{i} {}", "A very long sentence here. ".repeat(60)),
                    attachments: None,
                    images: None,
                },
            )],
        )
        .unwrap();
    }
    let pc = Peer {
        id: PC.into(),
        agree_pub: w.pc_pub,
    };
    let open = |w: &World, payload: &str| -> Value {
        let e = parse_envelope(payload).unwrap();
        open_json(&w.phone, &pc, &e).unwrap()
    };
    let out = w.core.take_out();
    assert!(!out.is_empty());
    for p in &out {
        assert!(p.payload.len() <= MAX_PAYLOAD, "{} bytes", p.payload.len());
    }
    let last = open(&w, &out.last().unwrap().payload);
    assert_eq!(last["type"], "task.detail");
    let ms = last["messages"].as_array().unwrap();
    assert!(
        ms.last().unwrap()["text"]
            .as_str()
            .unwrap()
            .starts_with("300 ")
    );
    assert_eq!(
        last["earlier"].as_u64().unwrap() as usize + ms.len(),
        300,
        "what was left out is counted"
    );
    // Reconnecting sends the newest detail once, not one per change.
    w.core.reconnected(T0 + 60_000);
    let again: Vec<Value> = w
        .core
        .take_out()
        .iter()
        .map(|p| open(&w, &p.payload))
        .filter(|v| v["type"] == "task.detail")
        .collect();
    assert_eq!(again.len(), 1);
    assert_eq!(again[0], last);
}

/// One word longer than a relay message is shortened, not left to drop the connection.
#[test]
fn e41b_one_very_long_word_is_shortened() {
    use pocketpane_protocol::sync::{Message, TaskDetail, Who};
    let mut d = TaskDetail {
        task_id: "t1".into(),
        messages: Some(vec![Message {
            who: Who::Claude,
            text: "x".repeat(100_000),
            via: None,
            input: None,
            attachments: None,
            images: None,
            mid: None,
            sent_at: None,
            file: None,
            note: None,
            at: "2026-12-03T05:00:00.000Z".into(),
        }]),
        earlier: Some(0),
        ..TaskDetail::default()
    };
    assert!(fit_detail(&mut d, DETAIL_BUDGET).is_some());
    assert!(serde_json::to_string(&d).unwrap().len() <= DETAIL_BUDGET);
    let text = &d.messages.as_ref().unwrap()[0].text;
    assert!(text.ends_with('…') && text.len() > 30_000, "{}", text.len());
    // Mostly commands, a few words: the oldest go whatever they are, the recent words stay
    // (the first cut kept 1 of 229 words and 587 bytes of a 158 KB detail, 2026-12-03).
    use pocketpane_protocol::sync::CommandRun;
    let at = |i: usize| format!("2026-12-03T05:{:02}:{:02}.000Z", i / 60, i % 60);
    let mut d = TaskDetail {
        task_id: "t3".into(),
        commands: Some(
            (0..2000)
                .map(|i| CommandRun {
                    command: format!("npm test -- --grep case-{i} {}", "x".repeat(40)),
                    at: at(i),
                    error: None,
                })
                .collect(),
        ),
        messages: Some(
            (0..20)
                .map(|i| Message {
                    who: Who::Claude,
                    text: format!("sentence {i}"),
                    via: None,
                    input: None,
                    attachments: None,
                    images: None,
                    mid: None,
                    sent_at: None,
                    file: None,
                    note: None,
                    at: at(i * 100 + 50),
                })
                .collect(),
        ),
        earlier: Some(0),
        ..TaskDetail::default()
    };
    fit_detail(&mut d, DETAIL_BUDGET).unwrap();
    let size = serde_json::to_string(&d).unwrap().len();
    assert!(
        size <= DETAIL_BUDGET && size > DETAIL_BUDGET * 9 / 10,
        "{size}"
    );
    let kept = d.messages.as_ref().unwrap().len();
    assert!(kept >= 4, "recent words stay: {kept}");
    // What stays is the newest stretch: no word older than the oldest command kept goes on.
    let oldest_cmd = d.commands.as_ref().unwrap()[0].at.clone();
    assert!(
        d.messages.as_ref().unwrap()[1..]
            .iter()
            .all(|m| m.at > oldest_cmd)
    );
    assert_eq!(d.earlier, Some(20 - kept as u32));
    assert_eq!(d.commands.as_ref().unwrap().last().unwrap().at, at(1999));
    // A detail that fits is left alone.
    let mut small = TaskDetail {
        task_id: "t2".into(),
        ..TaskDetail::default()
    };
    assert_eq!(fit_detail(&mut small, DETAIL_BUDGET), None);
}

// ---------------------------------------------------------------- task.detail.append (2026-12-03)

/// A word said on the computer at `now` (the detail's `at` is `T0 + seq`).
fn said_at(w: &mut World, seq: u64, text: &str, now: u64) {
    w.core
        .events(
            Events {
                window: "w1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq,
                    at: T0 + seq,
                    kind: EventKind::Prompt {
                        origin: "pc".into(),
                        text: text.into(),
                        attachments: None,
                        images: None,
                    },
                }],
            },
            now,
        )
        .unwrap();
}

/// The phone's side of `task.detail.append`: drop, keep, add; other fields replaced, `null`
/// removed.
fn apply_append(d: &mut Value, a: &Value) {
    assert_eq!(
        a["base"], d["seq"],
        "the append builds on what the phone has"
    );
    let d = d.as_object_mut().unwrap();
    for (k, v) in a.as_object().unwrap() {
        match k.as_str() {
            "type" | "schema" | "device_id" | "created_at" | "base" | "task_id" => {}
            "messages" | "steps" | "commands" if v.is_object() => {
                let old = d
                    .get(k)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let drop = v["drop"].as_u64().unwrap() as usize;
                let keep = v["keep"].as_u64().unwrap() as usize;
                let mut list: Vec<Value> = old.into_iter().skip(drop).take(keep).collect();
                list.extend(v["add"].as_array().unwrap().iter().cloned());
                d.insert(k.clone(), Value::Array(list));
            }
            _ if v.is_null() => {
                d.remove(k);
            }
            "live" if v.get("text_add").is_some() => {
                let had = d["live"]["text"]
                    .as_str()
                    .expect("words to add to")
                    .to_string();
                let mut live = v.clone();
                let add = live["text_add"].as_str().unwrap().to_string();
                live.as_object_mut().unwrap().remove("text_add");
                live["text"] = Value::String(had + &add);
                d.insert(k.clone(), live);
            }
            _ => {
                d.insert(k.clone(), v.clone());
            }
        }
    }
}

/// What a detail says, without the envelope's own fields.
fn content(v: &Value) -> Value {
    let mut v = v.clone();
    for k in ["type", "schema", "device_id", "created_at", "seq"] {
        v.as_object_mut().unwrap().remove(k);
    }
    v
}

/// A phone that takes appends gets the whole detail once, then only what is new: a few hundred
/// bytes a word, not the whole 40 KB again (2026-12-03: about 10 MB an hour for one open detail).
/// Put together it is the detail the computer would send whole, the oldest left out as they are.
#[test]
fn e42_after_one_whole_detail_only_what_is_new() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true}),
        T0,
        300_000,
    );
    let got = w.ack_all(T0);
    let mut have = got
        .iter()
        .find(|v| v["type"] == "task.detail")
        .expect("the whole detail first")
        .clone();
    assert!(have["seq"].as_u64().is_some(), "{have}");
    let mut now = T0;
    let mut appends = 0;
    for i in 1..=200u64 {
        now += 3_000;
        said_at(
            &mut w,
            i,
            &format!("{i} {}", "This step is done. ".repeat(40)),
            now,
        );
        w.core.tick(now);
        let mut got = w.ack_all(now);
        // The open page asks again every 2 minutes, with the number it has: an empty append.
        let ask = i % 40 == 0;
        loop {
            for v in &got {
                match v["type"].as_str().unwrap() {
                    "task.detail" => panic!("the whole detail again at word {i}"),
                    "task.detail.append" => {
                        assert!(
                            v.to_string().len() < 2_000,
                            "only the new word: {} bytes",
                            v.to_string().len()
                        );
                        apply_append(&mut have, v);
                        appends += 1;
                    }
                    _ => {}
                }
            }
            if !ask
                || got
                    .iter()
                    .any(|v| v["type"] == "task.detail.append" && v.get("messages").is_none())
            {
                break;
            }
            w.send(
                json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "seq": have["seq"]}),
                now,
                300_000,
            );
            got = w.ack_all(now);
            assert!(
                got.iter().any(|v| v["type"] == "task.detail.append"),
                "{got:?}"
            );
            appends -= 1;
        }
    }
    assert_eq!(appends, 200);
    // The words no longer fit: the oldest went from the phone's copy as from the whole one.
    assert!(have["earlier"].as_u64().unwrap() > 0, "{}", have["earlier"]);
    // An old phone's whole detail now (no append): the same.
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        now,
        300_000,
    );
    let whole = w
        .ack_all(now)
        .into_iter()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    assert_eq!(content(&have), content(&whole));
}

/// Changes to one task go to a phone at most every 2.5 seconds, merged; a request is answered at
/// once.
#[test]
fn e43_pushes_merged_at_most_every_two_and_a_half_seconds() {
    let mut w = world();
    w.core.set_detail_gap(DETAIL_GAP);
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true}),
        T0,
        300_000,
    );
    let mut have = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    for i in 1..=10u64 {
        said_at(&mut w, i, &format!("sentence {i}"), T0 + i * 100);
        w.core.tick(T0 + i * 100);
    }
    let early: Vec<Value> = w.ack_all(T0 + 1_000);
    assert!(
        !early.iter().any(|v| v["type"] == "task.detail.append"),
        "nothing within 2.5 s of the last: {early:?}"
    );
    w.core.tick(T0 + DETAIL_GAP);
    let late = w.ack_all(T0 + DETAIL_GAP);
    let a: Vec<&Value> = late
        .iter()
        .filter(|v| v["type"] == "task.detail.append")
        .collect();
    assert_eq!(a.len(), 1, "ten changes, one push");
    apply_append(&mut have, a[0]);
    assert_eq!(have["messages"].as_array().unwrap().len(), 10);
    // Asked again with the number it has: a small (empty) append, at once, not the whole detail.
    let seq = a[0]["seq"].clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "seq": seq}),
        T0 + DETAIL_GAP + 10,
        300_000,
    );
    let got = w.ack_all(T0 + DETAIL_GAP + 10);
    assert!(!got.iter().any(|v| v["type"] == "task.detail"), "{got:?}");
    let e = got
        .iter()
        .find(|v| v["type"] == "task.detail.append")
        .expect("an append answers");
    assert_eq!(e["base"], seq);
    assert!(e.get("messages").is_none(), "nothing changed: {e}");
    // A number the computer does not have: the whole detail.
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "seq": 999}),
        T0 + DETAIL_GAP + 20,
        300_000,
    );
    let got = w.ack_all(T0 + DETAIL_GAP + 20);
    let d = got.iter().find(|v| v["type"] == "task.detail").unwrap();
    assert_eq!(d["messages"].as_array().unwrap().len(), 10);
}

/// A phone that has not acknowledged a detail for a minute is not pushed to (nor is its detail
/// resent); when it asks again it gets the whole detail.
#[test]
fn e44_a_phone_away_is_not_pushed_to() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    // Away: nothing acknowledged from here on.
    let mut sent = 0;
    for i in 1..=60u64 {
        let now = T0 + i * 3_000;
        said_at(&mut w, i, &format!("sentence {i}"), now);
        w.core.tick(now);
        sent += w
            .got()
            .iter()
            .filter(|(_, v)| v["type"] == "task.detail.append" || v["type"] == "task.detail")
            .count();
    }
    // One append, resent for a minute (2, 4, 8, 16, 30 s apart), then nothing.
    assert!(sent <= 8, "{sent} detail messages to a phone away");
    let later = T0 + 400_000;
    said_at(&mut w, 61, "still talking", later);
    w.core.tick(later);
    w.core.tick(later + 60_000);
    assert!(
        !w.got()
            .iter()
            .any(|(_, v)| v["type"] == "task.detail.append" || v["type"] == "task.detail"),
        "stopped"
    );
    // Back: the detail page asks, with the number it has; the whole detail answers.
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "seq": 1}),
        later + 61_000,
        300_000,
    );
    let got = w.ack_all(later + 61_000);
    let d = got.iter().find(|v| v["type"] == "task.detail").unwrap();
    assert_eq!(d["messages"].as_array().unwrap().len(), 61);
}

/// An old phone (no append) away is not pushed to either; once it is heard from again it gets the
/// whole detail and the pushes go on.
#[test]
fn e45_an_old_phone_back_gets_the_whole_detail() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    for i in 1..=40u64 {
        let now = T0 + i * 3_000;
        said_at(&mut w, i, &format!("sentence {i}"), now);
        w.core.tick(now);
        w.got();
    }
    let later = T0 + 200_000;
    said_at(&mut w, 41, "still talking", later);
    w.core.tick(later);
    assert!(
        !w.got().iter().any(|(_, v)| v["type"] == "task.detail"),
        "not pushed while away"
    );
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1}),
        later + 1_000,
        300_000,
    );
    let got = w.ack_all(later + 1_000);
    let d = got.iter().find(|v| v["type"] == "task.detail").unwrap();
    assert_eq!(d["messages"].as_array().unwrap().len(), 41);
    assert!(d.get("seq").is_none(), "an old phone gets no numbers");
    said_at(&mut w, 42, "going on", later + 2_000);
    w.core.tick(later + 2_000);
    assert!(
        w.ack_all(later + 2_000)
            .iter()
            .any(|v| v["type"] == "task.detail"),
        "pushed again"
    );
}

/// A phone that takes appends and has not asked for a task's detail for 5 minutes has left the
/// page: not pushed to. While the page is open it asks every 2 minutes.
#[test]
fn e46_a_detail_not_asked_for_in_five_minutes_is_not_pushed() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true}),
        T0,
        300_000,
    );
    let d = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "task.detail")
        .unwrap();
    // Still open: asked again at 2 and 4 minutes, pushed at 5.
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "seq": d["seq"]}),
        T0 + 120_000,
        300_000,
    );
    let a = w
        .ack_all(T0 + 120_000)
        .into_iter()
        .find(|v| v["type"] == "task.detail.append")
        .unwrap();
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true, "seq": a["seq"]}),
        T0 + 240_000,
        300_000,
    );
    w.ack_all(T0 + 240_000);
    said_at(&mut w, 1, "said at five minutes", T0 + 300_000);
    w.core.tick(T0 + 300_000);
    assert!(
        w.ack_all(T0 + 300_000)
            .iter()
            .any(|v| v["type"] == "task.detail.append")
    );
    // Not asked since 4 minutes: at 10 minutes the page is gone.
    said_at(&mut w, 2, "said at ten minutes", T0 + 600_000);
    w.core.tick(T0 + 600_000);
    let got = w.ack_all(T0 + 600_000);
    assert!(
        !got.iter()
            .any(|v| v["type"] == "task.detail.append" || v["type"] == "task.detail"),
        "{got:?}"
    );
}

/// In a real-window run: a suggestion ignored on the Mac stayed a card on the phone, which only asked
/// for the lists again on its next connect. Handled anywhere, every phone gets them at once.
#[test]
fn e19b_handled_anywhere_every_phone_gets_the_lists_at_once() {
    let mut w = world();
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": "2026-11-06", "revision": 1,
        "status": "ok", "valid_until": "2026-11-06T23:59:59Z", "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "suggestions": [{"item_id": "s_2026-11-06_01", "stable_key": "k1", "rank": 1, "title": "A", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false}],
        "revisit": []});
    w.core.daily_batch(batch, T0).unwrap();
    w.ack_all(T0);
    let act = |w: &mut World, id: &str| {
        w.send(
            json!({"type": "daily.action", "schema": 1, "action_id": id, "batch_id": "b1", "item_id": "s_2026-11-06_01", "stable_key": "k1", "action": "ignore"}),
            T0,
            300_000,
        );
        w.ack_all(T0)
    };
    let got = act(&mut w, "a1");
    assert!(
        got.iter()
            .any(|v| v["type"] == "daily.action.result" && v["outcome"] == "applied")
    );
    let st = got
        .iter()
        .find(|v| v["type"] == "daily.sync.state")
        .expect("the lists go out with the result, unasked");
    assert!(
        st["ignored_today"].is_array() && st["never"].is_array(),
        "{st}"
    );
    // The same action again changes nothing: no lists for it.
    let got = act(&mut w, "a1");
    assert!(got.iter().any(|v| v["outcome"] == "already_applied"));
    assert!(!got.iter().any(|v| v["type"] == "daily.sync.state"));
}

/// Hidden only from the list: a task swiped out of the lists stays hidden for every phone and the
/// Mac (it is in the ledger), goes on as before, and is back when something new happens in it.
#[test]
fn e42_a_hidden_task_comes_back_when_something_new_happens() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    let hidden = |w: &World| {
        w.core
            .ledger()
            .snapshot()
            .tasks
            .iter()
            .find(|t| t.id == task)
            .unwrap()
            .hidden
    };
    let id = w.send(
        json!({"type": "task.hide", "schema": 1, "task_id": task, "hidden": true}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.hide.result")
        .unwrap();
    assert_eq!(
        (r["req_msg_id"].as_str(), r["outcome"].as_str()),
        (Some(id.as_str()), Some("applied"))
    );
    let p = got
        .iter()
        .find(|v| v["type"] == "ledger.patch")
        .expect("the phones hear of it");
    assert!(p.to_string().contains("\"hidden\":true"), "{p}");
    assert!(hidden(&w));
    // Unknown task: said so, nothing changes.
    w.send(
        json!({"type": "task.hide", "schema": 1, "task_id": "t_nope", "hidden": true}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    assert_eq!(
        got.iter()
            .find(|v| v["type"] == "task.hide.result")
            .unwrap()["outcome"],
        "unknown_task"
    );
    // Something new to decide: back in the lists.
    bash_card(&mut w, "c1");
    assert!(!hidden(&w));
    // Hidden again, then put back from the phone.
    w.send(
        json!({"type": "task.hide", "schema": 1, "task_id": task, "hidden": true}),
        T0,
        60_000,
    );
    assert!(hidden(&w));
    w.send(
        json!({"type": "task.hide", "schema": 1, "task_id": task, "hidden": false}),
        T0,
        60_000,
    );
    assert!(!hidden(&w));
    // Hidden, then new words from the computer: back too.
    w.send(
        json!({"type": "task.hide", "schema": 1, "task_id": task, "hidden": true}),
        T0,
        60_000,
    );
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::Prompt {
                origin: "pc".into(),
                text: "carry on".into(),
                attachments: None,
                images: None,
            },
        )],
    )
    .unwrap();
    assert!(!hidden(&w));
}

/// 2026-12-03: a project archived as a whole stays so for every phone and the Mac (it is on the
/// computer row), whatever the computer row is written with, and is back with new words in one of
/// its tasks.
#[test]
fn e43_an_archived_project_comes_back_with_new_words() {
    let mut w = world();
    w.hello("w1", "i1");
    w.core.set_models_for_test();
    let t = w.core.ledger().snapshot().tasks[0].clone();
    w.ack_all(T0);
    let archived = |w: &World| {
        w.core
            .ledger()
            .snapshot()
            .computer
            .and_then(|c| c.archived_projects)
            .unwrap_or_default()
    };
    let archive = |w: &mut World, project: &str, on: bool| {
        let id = w.send(
            json!({"type": "project.archive", "schema": 1, "project": project, "archived": on}),
            T0,
            60_000,
        );
        let got = w.ack_all(T0);
        let r = got
            .iter()
            .find(|v| v["type"] == "project.archive.result")
            .unwrap()
            .clone();
        assert_eq!(r["req_msg_id"], id.as_str());
        (r["outcome"].as_str().unwrap().to_string(), got)
    };
    let (o, got) = archive(&mut w, &t.project, true);
    assert_eq!(o, "applied");
    assert!(
        got.iter()
            .any(|v| v["type"] == "ledger.patch" && v.to_string().contains("archived_projects")),
        "the phones hear of it: {got:?}"
    );
    assert_eq!(archived(&w), std::slice::from_ref(&t.project));
    // Twice is once; a project with no task is not known.
    archive(&mut w, &t.project, true);
    assert_eq!(archived(&w).len(), 1);
    assert_eq!(archive(&mut w, "no such", true).0, "unknown_project");
    // The computer row written again (use, models): still archived.
    let mut c = w.core.ledger().snapshot().computer.unwrap();
    c.archived_projects = None;
    c.today_tokens = Some(7);
    w.core.with_ledger(T0, |l| l.set_computer(c));
    assert_eq!(archived(&w).len(), 1);
    // Something to decide is shown as ever and does not bring the project back.
    bash_card(&mut w, "c1");
    assert_eq!(archived(&w).len(), 1);
    // Brought back by hand.
    assert_eq!(archive(&mut w, &t.project, false).0, "applied");
    assert!(archived(&w).is_empty());
    // New words from the computer.
    archive(&mut w, &t.project, true);
    w.events(
        "w1",
        "i1",
        vec![(
            1,
            EventKind::Prompt {
                origin: "pc".into(),
                text: "carry on".into(),
                attachments: None,
                images: None,
            },
        )],
    )
    .unwrap();
    assert!(archived(&w).is_empty());
    // Said from the phone.
    archive(&mut w, &t.project, true);
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": t.id, "text": "Continue"}),
        T0,
        60_000,
    );
    assert!(archived(&w).is_empty());
}

// ------------------------------------------------ "Answerable from the phone"

const FG: &str = "ffffffff-0000-0000-0000-000000000006";

fn input_needed(id: &str) -> AgentSeen {
    AgentSeen {
        waiting_for: Some("input needed".into()),
        ..waiting(id, false, None)
    }
}

fn ask_card(w: &mut World, id: &str, questions: Value, now: u64) {
    let r = w.core.card(
        CardRequest {
            window: FG.into(),
            instance: "i1".into(),
            card_id: id.into(),
            tool: "AskUserQuestion".into(),
            input: json!({ "questions": questions }),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        now,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
}

fn colours() -> Value {
    json!([{ "question": "Which colour?", "header": "Colour", "multiSelect": false,
        "options": [{ "label": "Red", "description": "r" }, { "label": "Green", "description": "g" }] }])
}

/// A question of an open window that went back to it, seen waiting there; its task.
fn back_in_window(w: &mut World, questions: Value) -> Value {
    assert!(w.hello(FG, "i1").accept);
    send_events_of(w, FG, "i1", T0 + 1_000);
    ask_card(w, "c1", questions, T0 + 2_000);
    w.core.settled("c1", Settled::TurnEnded, T0 + 3_000);
    w.ack_all(T0 + 3_000);
    w.core.reconcile(&[input_needed(FG)], T0 + 30_000);
    w.ack_all(T0 + 30_000);
    task_of(w, FG)
}

fn answer_back(w: &mut World, task: &Value, card: &str, choice: &str, now: u64) -> String {
    w.send(
        json!({"type": "task.window", "schema": 1, "task_id": task["id"], "action": "answer",
            "card_id": card, "choice": choice}),
        now,
        60_000,
    )
}

/// The daemon's look before the answer goes out.
fn looked(w: &mut World, r: Result<(), String>, now: u64) {
    let jobs = w.core.take_jobs();
    let Some(Job::Window(j)) = jobs.iter().find(|j| matches!(j, Job::Window(_))).cloned() else {
        panic!("no window job: {jobs:?}");
    };
    assert_eq!((j.action.as_str(), j.window.as_str()), ("answer", FG));
    w.core.window_done(&j, r, now);
}

fn next_cmd(w: &mut World, now: u64) -> Option<Cmd> {
    w.core.next(FG, "i1", now).unwrap()
}

fn report(w: &mut World, cmd: &Cmd, outcome: &str, message: Option<&str>, now: u64) {
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id.clone(),
            outcome: outcome.into(),
            message: message.map(Into::into),
        },
        now,
    );
}

fn window_outcome(w: &mut World, req: &str, now: u64) -> Option<(String, Option<String>)> {
    w.ack_all(now).into_iter().find_map(|v| {
        (v["type"] == "task.window.result" && v["req_msg_id"] == req).then(|| {
            assert_eq!(v["action"], "answer");
            (
                v["outcome"].as_str().unwrap().to_string(),
                v["message"].as_str().map(String::from),
            )
        })
    })
}

#[test]
fn e50_windows_with_a_dialog_of_their_own_are_held_claude_p_is_not() {
    let mut w = world();
    for (window, surface, held) in [
        ("w1", Some("terminal"), true),
        ("w2", Some("desktop"), true),
        ("w3", None, false),
        ("w4", Some("hook"), false),
    ] {
        let h = Hello {
            surface: surface.map(Into::into),
            ..w.hello_msg(window, "i1")
        };
        let r = w.core.hello(h, None, T0);
        assert_eq!(r.hold, held, "{surface:?}");
        assert_eq!(w.core.holds(window), held, "{surface:?}");
    }
    // The Claude app's window that said no surface: the app's own id for it tells.
    let id = "local_1".to_string();
    w.events(
        "w3",
        "i1",
        vec![(1, EventKind::DesktopId { id, parent: None })],
    )
    .unwrap();
    assert!(w.core.holds("w3"));
    // An old plugin reads the answer to hello as before: nothing new in it when not held.
    let h = Hello {
        surface: None,
        ..w.hello_msg("w5", "i1")
    };
    let v = serde_json::to_value(w.core.hello(h, None, T0)).unwrap();
    assert!(v.get("hold").is_none());
}

#[test]
fn e51_a_question_back_in_its_window_is_shown_whole_and_answered_from_the_phone() {
    // "Small window scroll position problem": a question of an open window, waiting there for five hours, and the
    // phone could only say "Open on the computer".
    let mut w = world();
    let t = back_in_window(&mut w, colours());
    let i = &t["in_window"];
    assert_eq!(i["can_answer"], true, "{i}");
    assert!(i.get("no_answer").is_none());
    assert_eq!(i["card"]["id"], "c1");
    assert_eq!(i["card"]["question"], "Which colour?");
    assert_eq!(i["card"]["options"][1]["label"], "Green");
    let green = i["card"]["options"][1]["id"].as_str().unwrap().to_string();

    let req = answer_back(&mut w, &t, "c1", &green, T0 + 40_000);
    assert!(next_cmd(&mut w, T0 + 40_000).is_none(), "looked at first");
    looked(&mut w, Ok(()), T0 + 40_500);
    assert!(
        task_of(&w, FG)["in_window"].is_null(),
        "not waiting any more"
    );
    let cmd = next_cmd(&mut w, T0 + 41_000).expect("an answer for the window");
    let v = serde_json::to_value(&cmd).unwrap();
    assert_eq!(
        (v["kind"].as_str(), v["card_id"].as_str()),
        (Some("answer"), Some("c1"))
    );
    assert_eq!(
        v["decision"],
        json!({"behavior": "allow", "updatedInput": {"answers": {"Which colour?": "Green"}}})
    );
    assert_eq!(window_outcome(&mut w, &req, T0 + 41_000), None, "not yet");
    report(&mut w, &cmd, "answered", None, T0 + 41_500);
    assert_eq!(
        window_outcome(&mut w, &req, T0 + 41_500),
        Some(("applied".into(), None))
    );
    // `claude agents` still says waiting for a moment; a new wait is not the answered question.
    w.core.reconcile(&[input_needed(FG)], T0 + 42_000);
    assert!(task_of(&w, FG)["in_window"].is_null());
    w.core.reconcile(&[input_needed(FG)], T0 + 60_000);
    assert_eq!(task_of(&w, FG)["in_window"]["why"], "not_here");
}

/// The plugin's hook let go with no decision (here: no card at all) and the window asks in its own
/// dialog. The phone said "Answer on the computer" with only a phone at hand; now it is a card that went back
/// to its window, answered from the phone, and the step asked again is allowed once.
#[test]
fn e51b_a_permission_left_to_its_window_is_answered_from_the_phone() {
    let mut w = world();
    assert!(w.hello(FG, "i1").accept);
    send_events_of(&mut w, FG, "i1", T0 + 1_000);
    let ask = |id: &str| CardRequest {
        window: FG.into(),
        instance: "i1".into(),
        card_id: id.into(),
        tool: "Bash".into(),
        input: json!({ "command": "sqlite3 -readonly t.db .tables", "description": "List the tables" }),
        suggestions: None,
        permission_mode: Some("manual".into()),
        agent: None,
        must_ask: false,
    };
    // Before: seen waiting with nothing of it here, a dead end.
    w.core.reconcile(&[waiting(FG, true, None)], T0 + 2_000);
    assert_eq!(task_of(&w, FG)["in_window"]["no_answer"], "not_here");

    w.core.card_left(ask("k1"), T0 + 3_000).unwrap();
    w.ack_all(T0 + 3_000);
    w.core.reconcile(&[waiting(FG, true, None)], T0 + 30_000);
    w.ack_all(T0 + 30_000);
    let t = task_of(&w, FG);
    let i = &t["in_window"];
    assert_eq!(i["can_answer"], true, "{i}");
    assert!(i.get("no_answer").is_none(), "{i}");
    assert_eq!(i["card"]["id"], "k1");
    assert_eq!(i["command"], "sqlite3 -readonly t.db .tables");

    let req = answer_back(&mut w, &t, "k1", "allow", T0 + 40_000);
    looked(&mut w, Ok(()), T0 + 40_500);
    let cmd = next_cmd(&mut w, T0 + 41_000).expect("an answer for the window");
    let v = serde_json::to_value(&cmd).unwrap();
    assert_eq!(
        (v["kind"].as_str(), v["card_id"].as_str()),
        (Some("answer"), Some("k1"))
    );
    assert_eq!(v["decision"], json!({"behavior": "allow"}));
    report(&mut w, &cmd, "answered", None, T0 + 41_500);
    assert_eq!(
        window_outcome(&mut w, &req, T0 + 41_500),
        Some(("applied".into(), None))
    );
    // Claude makes the same call again: allowed once, no card.
    assert_eq!(w.core.card(ask("k2"), T0 + 42_000), Ok(CardRoute::Ask));
    assert_eq!(
        w.core.decision("k2", T0 + 42_001),
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    // Said twice (a retry): nothing more.
    w.core.card_left(ask("k1"), T0 + 43_000).unwrap();
    assert_eq!(
        w.core
            .ledger()
            .cards()
            .iter()
            .filter(|c| c.card.id == "k1")
            .count(),
        1
    );
}

#[test]
fn e52_an_old_plugin_is_told_to_stop_and_the_answer_is_said() {
    let mut w = world();
    let t = back_in_window(&mut w, colours());
    let green = t["in_window"]["card"]["options"][1]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let req = answer_back(&mut w, &t, "c1", &green, T0 + 40_000);
    looked(&mut w, Ok(()), T0 + 40_500);
    let cmd = next_cmd(&mut w, T0 + 41_000).unwrap();
    report(&mut w, &cmd, "failed", Some("unknown command"), T0 + 41_000);
    let stop = next_cmd(&mut w, T0 + 41_500).unwrap();
    assert_eq!(stop.kind, CmdKind::Stop);
    report(&mut w, &stop, "stopped", None, T0 + 42_000);
    let say = next_cmd(&mut w, T0 + 42_500).unwrap();
    let CmdKind::Say { text } = &say.kind else {
        panic!("{say:?}");
    };
    assert!(
        text.starts_with("Green\n\n(") && text.contains("\"Which colour?\""),
        "{text}"
    );
    report(&mut w, &say, "delivered", None, T0 + 43_000);
    let got = w.ack_all(T0 + 43_000);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.window.result")
        .unwrap();
    assert_eq!(
        (r["req_msg_id"].as_str(), r["outcome"].as_str()),
        (Some(req.as_str()), Some("applied"))
    );
    assert!(
        !got.iter()
            .any(|v| v["type"] == "task.say.result" || v["type"] == "task.stop.result"),
        "the phone asked for neither"
    );
}

#[test]
fn e53_answered_on_the_computer_meanwhile_nothing_is_done_twice() {
    // The look finds it is not waiting any more.
    let mut w = world();
    let t = back_in_window(&mut w, colours());
    let id = t["in_window"]["card"]["options"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let req = answer_back(&mut w, &t, "c1", &id, T0 + 40_000);
    // A second phone, or a second tap, while the first is on its way.
    let twice = answer_back(&mut w, &t, "c1", &id, T0 + 40_100);
    assert_eq!(
        window_outcome(&mut w, &twice, T0 + 40_100),
        Some(("not_waiting".into(), None))
    );
    looked(&mut w, Err("not waiting".into()), T0 + 40_500);
    assert!(next_cmd(&mut w, T0 + 41_000).is_none());
    assert_eq!(
        window_outcome(&mut w, &req, T0 + 41_000),
        Some(("not_waiting".into(), None))
    );
    // The plugin finds the call over.
    let mut w = world();
    let t = back_in_window(&mut w, colours());
    let req = answer_back(&mut w, &t, "c1", &id, T0 + 40_000);
    looked(&mut w, Ok(()), T0 + 40_500);
    let cmd = next_cmd(&mut w, T0 + 41_000).unwrap();
    report(&mut w, &cmd, "not_waiting", None, T0 + 41_000);
    assert!(next_cmd(&mut w, T0 + 42_000).is_none(), "not said either");
    assert_eq!(
        window_outcome(&mut w, &req, T0 + 42_000),
        Some(("not_waiting".into(), None))
    );
    // Its tool ran in the window: the next wait is another question, not shown as this one.
    let mut w = world();
    back_in_window(&mut w, colours());
    let ev = |seq, kind| (seq, kind);
    w.events(
        FG,
        "i1",
        vec![ev(
            9,
            EventKind::ToolDone {
                tool: "AskUserQuestion".into(),
                call_id: Some("t1".into()),
                is_error: false,
                background_task: None,
                output_file: None,
                drawing: None,
            },
        )],
    )
    .unwrap();
    assert!(task_of(&w, FG)["in_window"].is_null(), "gone at once");
    w.core.reconcile(&[input_needed(FG)], T0 + 60_000);
    let i = task_of(&w, FG)["in_window"].clone();
    assert_eq!(
        (i["why"].as_str(), i["no_answer"].as_str()),
        (Some("not_here"), Some("not_here"))
    );
    assert!(i.get("card").is_none() && i.get("can_answer").is_none());
}

#[test]
fn e54_what_cannot_be_answered_says_why_and_a_wrong_answer_is_refused() {
    let mut w = world();
    let t = back_in_window(&mut w, colours());
    let bad = answer_back(&mut w, &t, "c1", "no such option", T0 + 40_000);
    assert_eq!(
        window_outcome(&mut w, &bad, T0 + 40_000),
        Some(("cannot".into(), None))
    );
    let id = t["in_window"]["card"]["options"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let old = answer_back(&mut w, &t, "c0", &id, T0 + 40_000);
    assert_eq!(
        window_outcome(&mut w, &old, T0 + 40_000),
        Some(("not_waiting".into(), None))
    );
    assert!(
        w.core
            .take_jobs()
            .iter()
            .all(|j| !matches!(j, Job::Window(_)))
    );
    // Its plugin has not been heard for a while.
    w.core.reconcile(&[input_needed(FG)], T0 + 10 * 60_000);
    let i = task_of(&w, FG)["in_window"].clone();
    assert_eq!(i["no_answer"], "no_plugin", "{i}");
    assert!(i.get("can_answer").is_none());
    assert_eq!(i["card"]["question"], "Which colour?", "still shown");
}

#[test]
fn e55_a_permission_back_in_an_open_window_is_allowed_once_when_asked_again() {
    let mut w = world();
    assert!(w.hello(FG, "i1").accept);
    card_from(&mut w, FG, "c1", T0 + 2_000);
    w.core.settled("c1", Settled::TurnEnded, T0 + 3_000);
    w.ack_all(T0 + 3_000);
    w.core.reconcile(&[waiting(FG, false, None)], T0 + 30_000);
    let t = task_of(&w, FG);
    assert_eq!(t["in_window"]["can_answer"], true);
    assert!(
        t["in_window"].get("can_allow").is_none(),
        "background windows only, as before"
    );
    let req = answer_back(&mut w, &t, "c1", "allow", T0 + 40_000);
    looked(&mut w, Ok(()), T0 + 40_500);
    let cmd = next_cmd(&mut w, T0 + 41_000).unwrap();
    let v = serde_json::to_value(&cmd).unwrap();
    assert_eq!(v["decision"], json!({"behavior": "allow"}));
    report(&mut w, &cmd, "answered", None, T0 + 41_500);
    assert_eq!(
        window_outcome(&mut w, &req, T0 + 41_500),
        Some(("applied".into(), None))
    );
    let before = w.core.ledger().cards().len();
    card_from(&mut w, FG, "c2", T0 + 45_000);
    assert_eq!(w.core.ledger().cards().len(), before, "no card raised");
    assert!(matches!(
        w.core.decision("c2", T0 + 46_000),
        Decision::Decided { decision } if decision["behavior"] == "allow"
    ));
    card_from(&mut w, FG, "c3", T0 + 50_000);
    assert_eq!(w.core.ledger().cards().len(), before + 1, "once only");
}

#[test]
fn e56_not_allowed_is_said_to_an_old_plugin_and_several_questions_with_their_answers() {
    let mut w = world();
    assert!(w.hello(FG, "i1").accept);
    card_from(&mut w, FG, "c1", T0 + 2_000);
    w.core.settled("c1", Settled::TurnEnded, T0 + 3_000);
    w.core.reconcile(&[waiting(FG, false, None)], T0 + 30_000);
    let t = task_of(&w, FG);
    answer_back(&mut w, &t, "c1", "deny", T0 + 40_000);
    looked(&mut w, Ok(()), T0 + 40_500);
    let cmd = next_cmd(&mut w, T0 + 41_000).unwrap();
    report(&mut w, &cmd, "unknown_card", None, T0 + 41_000);
    let stop = next_cmd(&mut w, T0 + 41_500).unwrap();
    report(&mut w, &stop, "stopped", None, T0 + 42_000);
    let say = next_cmd(&mut w, T0 + 42_500).unwrap();
    assert!(
        matches!(&say.kind, CmdKind::Say { text } if text.contains("I do not agree")),
        "{say:?}"
    );

    let mut w = world();
    let two = json!([
        { "question": "Which colour?", "header": "C", "multiSelect": false,
          "options": [{ "label": "Red" }, { "label": "Green" }] },
        { "question": "Which sizes?", "header": "S", "multiSelect": true,
          "options": [{ "label": "S" }, { "label": "M" }, { "label": "L" }] },
    ]);
    let t = back_in_window(&mut w, two);
    let q = t["in_window"]["card"]["questions"].clone();
    let id = |i: usize, j: usize| q[i]["options"][j]["id"].as_str().unwrap().to_string();
    let parts = json!([id(0, 1), format!("{},{}", id(1, 0), id(1, 2))]);
    answer_back(&mut w, &t, "c1", &format!("parts:{parts}"), T0 + 40_000);
    looked(&mut w, Ok(()), T0 + 40_500);
    let cmd = next_cmd(&mut w, T0 + 41_000).unwrap();
    let v = serde_json::to_value(&cmd).unwrap();
    assert_eq!(
        v["decision"]["updatedInput"]["answers"],
        json!({"Which colour?": "Green", "Which sizes?": "S, L"})
    );
}

#[test]
fn e57_after_a_restart_a_held_card_waits_for_its_plugin_and_one_let_go_can_still_be_answered() {
    // The core was away for minutes. The plugin, every 5 seconds, is back within the 20 seconds
    // the card is kept for it; one that let go (quit, an old plugin) leaves it in its window.
    for back_in_time in [true, false] {
        let mut w = world();
        assert!(w.hello(FG, "i1").accept);
        send_events_of(&mut w, FG, "i1", T0 + 1_000);
        ask_card(&mut w, "c1", colours(), T0 + 2_000);
        let saved = w.core.save();
        let up = T0 + 30 * 60_000;
        w.core = Engine::load(
            Me {
                id: PC.into(),
                agree_priv: [7; 32],
            },
            vec![Peer {
                id: PHONE.into(),
                agree_pub: w.phone.agree_pub(),
            }],
            &saved,
        )
        .unwrap();
        w.core.tick(up);
        let h = w.hello_msg(FG, "i1");
        let r = w.core.hello(h, Some("relay-retry".into()), up + 6_000);
        assert_eq!(r.reopen_cards, ["c1"]);
        assert!(r.hold);
        if back_in_time {
            ask_card(&mut w, "c1", colours(), up + 6_000);
        }
        w.core.tick(up + 25_000);
        w.core.reconcile(&[input_needed(FG)], up + 30_000);
        let open = w
            .core
            .ledger()
            .cards()
            .iter()
            .any(|c| c.card.id == "c1" && c.state == pocketpane_ledger::CardState::Open);
        assert_eq!(open, back_in_time);
        if !back_in_time {
            let i = task_of(&w, FG)["in_window"].clone();
            assert_eq!(
                (i["card"]["id"].as_str(), i["can_answer"].as_bool()),
                (Some("c1"), Some(true)),
                "{i}"
            );
        }
    }
}

#[test]
fn e58_an_older_question_is_never_shown_for_the_one_the_window_asks_now() {
    // 2026-12-04, real window: a question answered on the computer while the core was away (its
    // card dropped with the restart), then another one; the first was shown as what it waits on.
    let mut w = world();
    back_in_window(&mut w, colours());
    ask_card(&mut w, "c2", colours(), T0 + 31_000);
    w.core.reconcile(&[input_needed(FG)], T0 + 32_000);
    let i = task_of(&w, FG)["in_window"].clone();
    assert!(i.get("card").is_none(), "c2 itself is here: {i}");
    // The next turn: what was asked before it is over.
    let mut w = world();
    back_in_window(&mut w, colours());
    let ev = EventKind::TurnStart {
        turn_id: None,
        agent: None,
    };
    w.events(FG, "i1", vec![(40_000, ev)]).unwrap();
    assert!(task_of(&w, FG)["in_window"].is_null(), "gone at once");
    w.core.reconcile(&[input_needed(FG)], T0 + 60_000);
    assert_eq!(task_of(&w, FG)["in_window"]["why"], "not_here");
}

/// Real data: the command that put a new version in place was still "Running" 19
/// minutes after it was over. Its call went with the core it started under, and its end names only the call.
#[test]
fn e59_what_ran_over_a_restart_is_not_listed_as_running_for_good() {
    let start =
        |tool: &str, id: &str, agent: Option<&str>, command: Option<&str>| EventKind::ToolStart {
            tool: tool.into(),
            call_id: Some(id.into()),
            agent: agent.map(Into::into),
            command: command.map(Into::into),
            file: None,
            what: (tool == "Agent").then(|| "look up the references".into()),
            brief: None,
        };
    let done = |tool: &str, id: &str| EventKind::ToolDone {
        tool: tool.into(),
        call_id: Some(id.into()),
        is_error: false,
        background_task: None,
        output_file: None,
        drawing: None,
    };
    let says = EventKind::Text {
        turn_id: Some("u1".into()),
        step: Some(2),
        mid: None,
        text: "swapped in".into(),
    };
    // Two commands and a helper were out when the core went away.
    let restarted = || {
        let mut w = world();
        w.hello("w1", "i1");
        let task = w.core.ledger().window("w1").unwrap().task_id.clone();
        let turn = EventKind::TurnStart {
            turn_id: Some("u1".into()),
            agent: None,
        };
        w.events(
            "w1",
            "i1",
            vec![
                (1, turn),
                (2, start("Bash", "k1", None, Some("scripts/swap.sh"))),
                (3, start("Bash", "k2", None, Some("npm test"))),
                (4, start("Agent", "k3", None, None)),
            ],
        )
        .unwrap();
        let (saved, detail) = (w.core.save(), w.core.detail_json(&task).unwrap());
        let me = Me {
            id: PC.into(),
            agree_priv: [7; 32],
        };
        w.core = Engine::load(me, w.core.phones().to_vec(), &saved).unwrap();
        w.core.put_details(vec![(task.clone(), detail)]);
        w.hello("w1", "i1");
        (w, task)
    };
    let out = |w: &World, task: &str| {
        let d = w.core.task_detail(task);
        let running: Vec<_> = d
            .running
            .unwrap_or_default()
            .into_iter()
            .map(|r| r.command)
            .collect();
        let helpers = d
            .steps
            .unwrap_or_default()
            .iter()
            .filter(|s| s.kind == "agent" && s.done_at.is_none())
            .count();
        (running, helpers)
    };

    // Each end takes one of its kind off; the row says what is left.
    let (mut w, task) = restarted();
    assert_eq!(
        out(&w, &task),
        (vec!["scripts/swap.sh".into(), "npm test".into()], 1)
    );
    w.events("w1", "i1", vec![(10, done("Bash", "k1"))])
        .unwrap();
    assert_eq!(out(&w, &task), (vec!["npm test".into()], 1));
    let row = |w: &World| {
        w.core
            .ledger()
            .task(&task)
            .unwrap()
            .running
            .clone()
            .map(|r| r.command)
    };
    assert_eq!(row(&w).as_deref(), Some("npm test"));
    w.events(
        "w1",
        "i1",
        vec![(11, done("Read", "k9")), (12, done("Agent", "k3"))],
    )
    .unwrap();
    assert_eq!(
        out(&w, &task),
        (vec!["npm test".into()], 0),
        "only the helper is back"
    );
    w.events("w1", "i1", vec![(13, done("Bash", "k2"))])
        .unwrap();
    assert_eq!((out(&w, &task), row(&w)), ((vec![], 0), None));

    // The ends were said while the core was away: the main loop's next step or words say they are over.
    for next in [
        start("Bash", "k4", None, Some("git status")),
        start("Read", "k5", None, None),
        says,
    ] {
        let (mut w, task) = restarted();
        let ran = matches!(
            &next,
            EventKind::ToolStart {
                command: Some(_),
                ..
            }
        );
        w.events("w1", "i1", vec![(10, next)]).unwrap();
        let left: Vec<String> = if ran {
            vec!["git status".into()]
        } else {
            vec![]
        };
        assert_eq!(out(&w, &task), (left.clone(), 0));
        // What starts from here on ends by its own call, next to others still out.
        w.events(
            "w1",
            "i1",
            vec![
                (11, start("Bash", "k6", None, Some("ls"))),
                (12, start("Bash", "k7", None, Some("pwd"))),
            ],
        )
        .unwrap();
        w.events(
            "w1",
            "i1",
            vec![(13, done("Bash", "k7")), (14, done("Bash", "k1"))],
        )
        .unwrap();
        assert_eq!(
            out(&w, &task).0,
            [left, vec!["ls".into()]].concat(),
            "a late end takes nothing else off"
        );
    }

    // A helper going on says nothing about the main loop's own calls.
    let (mut w, task) = restarted();
    w.events(
        "w1",
        "i1",
        vec![(10, start("Bash", "h1", Some("a1"), Some("grep -rn x")))],
    )
    .unwrap();
    let all = vec![
        "scripts/swap.sh".into(),
        "npm test".into(),
        "grep -rn x".into(),
    ];
    assert_eq!(out(&w, &task), (all, 1));
}

/// After a new version was put in place: "No quota data yet" on top of the home page for five minutes. And
/// in the morning, nothing measured since midnight, it went on saying what the day before cost.
#[test]
fn e60_the_limits_and_todays_use_stay_over_a_restart_and_today_starts_again_at_midnight() {
    let mut w = world();
    assert!(w.hello("w1", "i1").accept);
    send_events(
        &mut w,
        json!([
            {"seq": 1, "at": T0, "kind": "usage", "model": "claude-haiku-5-5", "input_tokens": 100, "output_tokens": 20, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0},
            {"seq": 2, "at": T0, "kind": "measure", "rate_limits": [{"kind": "five_hour", "percent_used": 12.0, "resets_at": "2026-11-11T05:00:00Z"}], "cost_usd": 0.4}
        ]),
    );
    let saved = w.core.save();
    let me = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    w.core = Engine::load(me, w.core.phones().to_vec(), &saved).unwrap();
    w.core.computer_started("Mac".into(), T0 + 1_000);
    let c = w.core.ledger().snapshot().computer.unwrap();
    assert_eq!(
        (
            c.label.as_str(),
            c.quota.h5.as_ref().map(|q| q.pct),
            c.today_tokens
        ),
        ("Mac", Some(88), Some(120)),
        "as before the restart"
    );
    assert!(c.models.is_some_and(|m| !m.is_empty()));
    // The next day, nothing measured yet: nothing used today, which costs nothing.
    w.core.tick(T0 + 1_000 + 86_400_000);
    let c = w.core.ledger().snapshot().computer.unwrap();
    assert_eq!((c.today_tokens, c.today_usd), (Some(0), Some(0.0)));
    assert_eq!(
        c.quota.h5.map(|q| q.pct),
        Some(88),
        "the limits are the window's word, not the day's"
    );
}

/// A desktop app window listed its plan, answered and never called the next-step box; its plugin
/// was the old one (no `turn_done`), and the list stayed at "At step 1 0/1" through new
/// versions of the core. The core checks the step in progress off itself a moment after a turn that
/// ended by itself, and once for the lists left so before it started. Not a stopped turn, not with
/// work left running, not a terminal window's list.
#[test]
fn e17_a_desktop_plan_left_in_progress_is_checked_off_once_its_turn_ended() {
    let hi = |w: &mut World, id: &str, surface: &str| {
        w.core.hello(
            Hello {
                window: id.into(),
                instance: format!("i_{id}"),
                bridge: BRIDGE,
                plugin_version: "1.0.3".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: format!("/work/{id}"),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            None,
            T0,
        )
    };
    let send = |w: &mut World, id: &str, seq: u64, at: u64, kind: EventKind| {
        w.core
            .events(
                Events {
                    window: id.into(),
                    instance: format!("i_{id}"),
                    events: vec![Event { seq, at, kind }],
                },
                at,
            )
            .unwrap();
    };
    let start = || EventKind::TurnStart {
        turn_id: Some("u".into()),
        agent: None,
    };
    let end = |aborted: bool| EventKind::TurnComplete {
        turn_id: Some("u".into()),
        aborted,
        agent: None,
        reason: Some("answer".into()),
        ms: Some(10_000),
    };
    let plan = || {
        EventKind::Checklist(ChecklistChange {
            items: Some(vec![
                ChecklistStep {
                    id: None,
                    text: "Install new build on iPad".into(),
                    status: "in_progress".into(),
                },
                ChecklistStep {
                    id: None,
                    text: "later".into(),
                    status: "pending".into(),
                },
            ]),
            ..Default::default()
        })
    };
    let statuses = |w: &World, id: &str| -> Vec<String> {
        let l = w.core.ledger();
        let task = l.window(id).map(|x| x.task_id.clone()).unwrap();
        l.task(&task)
            .and_then(|t| t.checklist.as_ref())
            .map(|c| c.items.iter().map(|i| i.status.clone()).collect())
            .unwrap_or_default()
    };
    let mut w = world();
    for (id, surface) in [
        ("d1", "desktop"),
        ("d2", "desktop"),
        ("d3", "desktop"),
        ("t1", "terminal"),
    ] {
        assert!(hi(&mut w, id, surface).accept);
    }
    let at = T0 + 1_000;
    // d1: ended by itself. d2: stopped. d3: ended with work left running. t1: a terminal window.
    for id in ["d1", "d2", "d3", "t1"] {
        send(&mut w, id, 1, at, start());
        send(&mut w, id, 2, at + 1, plan());
        send(&mut w, id, 3, at + 2, end(id == "d2"));
    }
    send(
        &mut w,
        "d3",
        4,
        at + 3,
        EventKind::Background {
            n: 1,
            tasks: vec![BackgroundItem {
                id: None,
                r#type: "agent".into(),
                what: "edit README".into(),
            }],
        },
    );
    assert_eq!(statuses(&w, "d1"), ["in_progress", "pending"], "not yet");
    w.core.tick(at + 2 + PLAN_SETTLE_MS);
    assert_eq!(
        statuses(&w, "d1"),
        ["completed", "pending"],
        "ended by itself"
    );
    assert_eq!(statuses(&w, "d2"), ["in_progress", "pending"], "stopped");
    assert_eq!(
        statuses(&w, "d3"),
        ["in_progress", "pending"],
        "work left running"
    );
    assert_eq!(
        statuses(&w, "t1"),
        ["in_progress", "pending"],
        "a terminal window marks its own"
    );

    // Left so by a core before this one (the screenshot's task): checked off once after a restart,
    // the window closed and its plugin never heard from again.
    let mut w = world();
    assert!(hi(&mut w, "d1", "desktop").accept);
    send(
        &mut w,
        "d1",
        1,
        at,
        EventKind::DesktopId {
            id: "local_1".into(),
            parent: None,
        },
    );
    send(&mut w, "d1", 2, at, start());
    send(&mut w, "d1", 3, at + 1, plan());
    send(&mut w, "d1", 4, at + 2, end(false));
    send(
        &mut w,
        "d1",
        5,
        at + 3,
        EventKind::SessionEnd { reason: None },
    );
    assert_eq!(statuses(&w, "d1"), ["in_progress", "pending"]);
    let saved = w.core.save();
    let details: Vec<(String, String)> = w
        .core
        .detail_ids()
        .into_iter()
        .filter_map(|id| w.core.detail_json(&id).map(|j| (id, j)))
        .collect();
    let me = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    w.core = Engine::load(me, w.core.phones().to_vec(), &saved).unwrap();
    w.core.put_details(details);
    w.core.tick(at + 60_000);
    assert_eq!(
        statuses(&w, "d1"),
        ["completed", "pending"],
        "after the restart"
    );
}

/// A turn of `w1`'s main loop (or of a helper, `agent`) ended, having taken `ms`.
fn turn_end(w: &mut World, seq: u64, ms: Option<u64>, aborted: bool, agent: Option<&str>) {
    let kind = EventKind::TurnComplete {
        turn_id: Some(format!("u{seq}")),
        aborted,
        agent: agent.map(String::from),
        reason: None,
        ms,
    };
    w.events("w1", "i1", vec![(seq, kind)]).unwrap();
}

fn typed_on_pc(w: &mut World, seq: u64, text: &str) {
    let kind = EventKind::Prompt {
        origin: "pc".into(),
        text: text.into(),
        attachments: None,
        images: None,
    };
    w.events("w1", "i1", vec![(seq, kind)]).unwrap();
}

/// (`unseen`, `pinned`) of a task, as the ledger has them.
fn dot_and_pin(w: &World, task: &str) -> (bool, bool) {
    let t = w.core.ledger().task(task).unwrap();
    (t.unseen, t.pinned)
}

/// The task as the last patch that carried it told the phone.
fn patched(got: &[Value], task: &str) -> Option<Value> {
    got.iter()
        .filter(|v| v["type"] == "ledger.patch")
        .flat_map(|p| p["ops"].as_array().cloned().unwrap_or_default())
        .filter(|op| op["item"]["id"] == task)
        .map(|op| op["item"].clone())
        .next_back()
}

/// A main turn that ended by itself with a result leaves the task "Unseen" (`unseen`, the blue
/// dot) for every phone and the Mac; a short turn typed on the computer, a stopped turn and a
/// helper's turn do not.
#[test]
fn e61_a_turn_that_ended_with_a_result_leaves_the_task_unseen() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    assert_eq!(dot_and_pin(&w, &task), (false, false));
    // Typed on the computer, over in a moment: the person was there.
    typed_on_pc(&mut w, 1, "take a look");
    turn(&mut w, 2, true, false);
    turn_end(&mut w, 3, None, false, None);
    assert!(!dot_and_pin(&w, &task).0, "short, typed on the computer");
    // Stopped: not a result, however long it ran.
    turn(&mut w, 4, true, false);
    turn_end(&mut w, 5, Some(61_000), true, None);
    assert!(!dot_and_pin(&w, &task).0, "stopped");
    // A helper's turn is not the task's.
    turn_end(&mut w, 6, Some(61_000), false, Some("a1"));
    assert!(!dot_and_pin(&w, &task).0, "a helper's turn");
    let got = w.ack_all(T0);
    assert!(
        !got.iter().any(|v| v.to_string().contains("\"unseen\"")),
        "not on the wire while false"
    );
    // A minute's work ended by itself: something to look at.
    turn(&mut w, 7, true, false);
    turn_end(&mut w, 8, Some(61_000), false, None);
    assert!(dot_and_pin(&w, &task).0);
    let got = w.ack_all(T0);
    let t = patched(&got, &task).expect("the phones hear of it");
    assert_eq!(t["unseen"], true, "{t}");
    assert_eq!(t["busy"], false, "{t}");
    // Once more while it is still so: said once.
    turn(&mut w, 9, true, false);
    turn_end(&mut w, 10, Some(61_000), false, None);
    assert!(dot_and_pin(&w, &task).0);
    // Timed by the core when the plugin does not say how long: a minute apart is a result too.
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    turn(&mut w, 1, true, false);
    turn_end(&mut w, 1 + 60_000, None, false, None);
    assert!(dot_and_pin(&w, &task).0, "timed by the core");
}

/// The blue dot goes only by the person's own doing — words typed in its window, words sent to it
/// from the phone, `task.seen` for it or for all. The phone asking for its detail and the Mac
/// opening its page do not take it off (they happen without the person looking: a detail asked
/// again every two minutes, a page left open), and a turn that ends while it is open on the Mac is
/// marked like any other. A turn set going by words from the phone is a result however short.
#[test]
fn e62_the_unseen_dot_goes_when_the_person_is_in_the_task_again() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    // A minute's turn that ended by itself, at `seq` and the one after: the dot is on.
    let long_turn = |w: &mut World, seq: u64| {
        turn(w, seq, true, false);
        turn_end(w, seq + 1, Some(61_000), false, None);
        assert!(dot_and_pin(w, &task).0);
        w.ack_all(T0);
    };

    // New words typed in its window.
    long_turn(&mut w, 1);
    typed_on_pc(&mut w, 3, "carry on");
    assert!(!dot_and_pin(&w, &task).0, "typed in the window");
    let got = w.ack_all(T0);
    let t = patched(&got, &task).expect("the phones hear of it");
    assert!(t.get("unseen").is_none(), "{t}");

    // Words sent from the phone: gone at once, before the window took them.
    long_turn(&mut w, 4);
    w.send(
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "run the tests"}),
        T0,
        300_000,
    );
    assert!(!dot_and_pin(&w, &task).0, "said from the phone");
    // The turn those words set going is a result however short: the person is not at the window.
    let cmd = w.core.next("w1", "i1", T0).unwrap().unwrap();
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0,
    );
    turn(&mut w, 6, true, false);
    turn_end(&mut w, 7, None, false, None);
    assert!(
        dot_and_pin(&w, &task).0,
        "short, but set going from the phone"
    );
    // The next short turn typed on the computer is not.
    typed_on_pc(&mut w, 8, "ok");
    turn(&mut w, 9, true, false);
    turn_end(&mut w, 10, None, false, None);
    assert!(!dot_and_pin(&w, &task).0);
    w.ack_all(T0);

    // The phone asks for its detail (it does so by itself too): not looked at for that.
    long_turn(&mut w, 11);
    w.send(
        json!({"type": "task.detail.request", "schema": 1, "task_id": task}),
        T0,
        300_000,
    );
    assert!(dot_and_pin(&w, &task).0, "a detail asked for is not a look");
    let got = w.ack_all(T0);
    assert!(got.iter().any(|v| v["type"] == "task.detail"));
    assert!(patched(&got, &task).is_none_or(|t| t["unseen"] == true));

    // "Mark as read" for this task; an unknown one is said so.
    long_turn(&mut w, 13);
    let id = w.send(
        json!({"type": "task.seen", "schema": 1, "task_id": task}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.seen.result")
        .unwrap();
    assert_eq!(
        (r["req_msg_id"].as_str(), r["outcome"].as_str()),
        (Some(id.as_str()), Some("applied"))
    );
    assert!(patched(&got, &task).is_some_and(|t| t.get("unseen").is_none()));
    assert!(!dot_and_pin(&w, &task).0);
    // Again, nothing to change: applied, no patch.
    w.send(
        json!({"type": "task.seen", "schema": 1, "task_id": task}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.seen.result" && v["outcome"] == "applied")
    );
    assert!(!got.iter().any(|v| v["type"] == "ledger.patch"));
    w.send(
        json!({"type": "task.seen", "schema": 1, "task_id": "t_nope"}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    assert_eq!(
        got.iter()
            .find(|v| v["type"] == "task.seen.result")
            .unwrap()["outcome"],
        "unknown_task"
    );
    // Neither a task nor `all`: a message cut short, answered as any other, nothing changes.
    long_turn(&mut w, 15);
    w.send(json!({"type": "task.seen", "schema": 1}), T0, 60_000);
    let got = w.ack_all(T0);
    assert_eq!(
        got.iter()
            .find(|v| v["type"] == "task.seen.result")
            .unwrap()["outcome"],
        "unsupported"
    );
    assert!(!got.iter().any(|v| v["type"] == "ledger.patch"));
    assert!(dot_and_pin(&w, &task).0);

    // Open on the Mac's task page: not looked at for that (the Mac says `seenTask` when it
    // really shows it), nothing goes to the phones.
    w.core.viewing(Some(&task));
    assert!(
        dot_and_pin(&w, &task).0,
        "the Mac's page open is not a look"
    );
    let got = w.ack_all(T0);
    assert!(!got.iter().any(|v| v["type"] == "ledger.patch"));
    // Marked read, then a turn ends while it is still open there: marked like any other.
    w.send(
        json!({"type": "task.seen", "schema": 1, "task_id": task}),
        T0,
        60_000,
    );
    assert!(!dot_and_pin(&w, &task).0);
    w.ack_all(T0);
    turn(&mut w, 17, true, false);
    turn_end(&mut w, 18, Some(61_000), false, None);
    assert!(dot_and_pin(&w, &task).0, "open on the Mac, still marked");
    let got = w.ack_all(T0);
    assert_eq!(patched(&got, &task).unwrap()["unseen"], true);
    // Another page there changes nothing either.
    w.core.viewing(None);
    assert!(dot_and_pin(&w, &task).0);
}

/// "Mark all as read" takes every task's dot off in one change.
#[test]
fn e63_all_seen_at_once_is_one_patch() {
    let mut w = world();
    w.hello("w1", "i1");
    hello_at(
        &mut w,
        "w2",
        "i2",
        "/work/code/other",
        Some("main"),
        "terminal",
    );
    let ids: Vec<String> = w
        .core
        .ledger()
        .snapshot()
        .tasks
        .iter()
        .map(|t| t.id.clone())
        .collect();
    assert_eq!(ids.len(), 2);
    for (win, inst) in [("w1", "i1"), ("w2", "i2")] {
        let end = EventKind::TurnComplete {
            turn_id: None,
            aborted: false,
            agent: None,
            reason: None,
            ms: Some(61_000),
        };
        let start = EventKind::TurnStart {
            turn_id: None,
            agent: None,
        };
        w.events(win, inst, vec![(1, start), (2, end)]).unwrap();
    }
    assert!(ids.iter().all(|id| dot_and_pin(&w, id).0));
    w.ack_all(T0);
    let id = w.send(
        json!({"type": "task.seen", "schema": 1, "all": true}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    let r = got
        .iter()
        .find(|v| v["type"] == "task.seen.result")
        .unwrap();
    assert_eq!(
        (r["req_msg_id"].as_str(), r["outcome"].as_str()),
        (Some(id.as_str()), Some("applied"))
    );
    let patches: Vec<&Value> = got.iter().filter(|v| v["type"] == "ledger.patch").collect();
    assert_eq!(patches.len(), 1, "{patches:?}");
    let ops = patches[0]["ops"].as_array().unwrap();
    assert_eq!(ops.len(), 2, "{ops:?}");
    for id in &ids {
        assert!(
            ops.iter()
                .any(|op| op["item"]["id"] == id.as_str() && op["item"].get("unseen").is_none()),
            "{ops:?}"
        );
        assert!(!dot_and_pin(&w, id).0);
    }
    // None left: applied, nothing to send.
    w.send(
        json!({"type": "task.seen", "schema": 1, "all": true}),
        T0,
        60_000,
    );
    let got = w.ack_all(T0);
    assert!(
        got.iter()
            .any(|v| v["type"] == "task.seen.result" && v["outcome"] == "applied")
    );
    assert!(!got.iter().any(|v| v["type"] == "ledger.patch"));
}

/// A task pinned to the top of the list stays so for every phone and the Mac (it is in the ledger)
/// until the person takes the pin off; whatever happens in it changes nothing, and both it and the
/// blue dot are there after a restart.
#[test]
fn e64_a_pinned_task_stays_pinned() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    w.ack_all(T0);
    let pin = |w: &mut World, task: &str, pinned: bool| {
        let id = w.send(
            json!({"type": "task.pin", "schema": 1, "task_id": task, "pinned": pinned}),
            T0,
            60_000,
        );
        let got = w.ack_all(T0);
        let r = got
            .iter()
            .find(|v| v["type"] == "task.pin.result")
            .unwrap()
            .clone();
        assert_eq!(r["req_msg_id"], id.as_str());
        (r["outcome"].as_str().unwrap().to_string(), got)
    };
    let (outcome, got) = pin(&mut w, &task, true);
    assert_eq!(outcome, "applied");
    let t = patched(&got, &task).expect("the phones hear of it");
    assert_eq!(t["pinned"], true, "{t}");
    assert_eq!(dot_and_pin(&w, &task), (false, true));
    assert_eq!(pin(&mut w, "t_nope", true).0, "unknown_task");
    // A turn, new words, a card: still pinned, and the patches go on saying so.
    typed_on_pc(&mut w, 1, "carry on");
    turn(&mut w, 2, true, false);
    turn_end(&mut w, 3, Some(61_000), false, None);
    bash_card(&mut w, "c1");
    assert_eq!(dot_and_pin(&w, &task), (true, true));
    let got = w.ack_all(T0);
    let t = patched(&got, &task).unwrap();
    assert_eq!((&t["pinned"], &t["unseen"]), (&json!(true), &json!(true)));
    // Over a restart: both kept.
    let saved = w.core.save();
    let me = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    w.core = Engine::load(me, w.core.phones().to_vec(), &saved).unwrap();
    assert_eq!(dot_and_pin(&w, &task), (true, true), "after the restart");
    // Seen does not take the pin off; the pin taken off leaves the rest.
    w.send(
        json!({"type": "task.seen", "schema": 1, "task_id": task}),
        T0,
        60_000,
    );
    assert_eq!(dot_and_pin(&w, &task), (false, true));
    w.ack_all(T0);
    let (outcome, got) = pin(&mut w, &task, false);
    assert_eq!(outcome, "applied");
    let t = patched(&got, &task).unwrap();
    assert!(t.get("pinned").is_none(), "{t}");
    assert_eq!(dot_and_pin(&w, &task), (false, false));
}

/// A task started from the phone is unseen once its first turn ends, however short — the person is
/// not at its window. Its window says hello under the whole session id and reports the phone's
/// words back as typed there; that is not the person at the computer.
#[test]
fn e65_a_task_started_from_the_phone_is_unseen_when_its_first_turn_ends() {
    let mut w = world();
    w.core.project_seen("/work/code/couchship/", true, true, T0);
    let snap = w
        .ack_all(T0)
        .into_iter()
        .rev()
        .find(|v| v["type"] == "ledger.snapshot")
        .unwrap();
    let pid = snap["projects"][0]["id"].as_str().unwrap().to_string();
    w.send(
        json!({"type": "task.new", "schema": 1, "project_id": pid, "text": "tidy up the research notes",
            "tier": "ask", "worktree": true, "plan_first": false}),
        T0,
        300_000,
    );
    w.ack_all(T0);
    let l = w.core.take_launches();
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "3c723d67".into(),
            branch: Some("worktree-couchship-x".into()),
        }),
        Some("main".into()),
        T0 + 10,
    );
    let r = w
        .ack_all(T0)
        .into_iter()
        .find(|v| v["type"] == "task.new.result")
        .unwrap();
    let task = r["task_id"].as_str().unwrap().to_string();
    assert!(!dot_and_pin(&w, &task).0, "at work, nothing to look at yet");
    let win = "3c723d67-1b2c-4d5e-8f90-a1b2c3d4e5f6";
    hello_at(
        &mut w,
        win,
        "i9",
        "/work/code/couchship/.claude/worktrees/couchship-x",
        Some("worktree-couchship-x"),
        "none",
    );
    let said = EventKind::Prompt {
        origin: "pc".into(),
        text: "tidy up the research notes".into(),
        attachments: None,
        images: None,
    };
    let start = EventKind::TurnStart {
        turn_id: None,
        agent: None,
    };
    let end = EventKind::TurnComplete {
        turn_id: None,
        aborted: false,
        agent: None,
        reason: None,
        ms: Some(4_000),
    };
    w.events(win, "i9", vec![(1, said), (2, start), (3, end)])
        .unwrap();
    assert_eq!(w.core.ledger().task(&task).map(|t| t.busy), Some(false));
    assert!(dot_and_pin(&w, &task).0, "its first turn ended");
    let got = w.ack_all(T0);
    assert_eq!(patched(&got, &task).unwrap()["unseen"], true);
}

/// A turn Claude Code ends with `reason: "error"` (the desktop app's sign-in ran out and two tasks
/// were cut off, 2026-12-13): the task is failed, not finished, with no blue dot and a "Reminder" in
/// place of "Has a result"; a stopped one and one that answered are not failed.
#[test]
fn e_a_turn_cut_off_by_an_error_is_not_a_result() {
    let mut w = world();
    w.hello("w1", "i1");
    let task = w.core.ledger().snapshot().tasks[0].id.clone();
    let end = |w: &mut World, seq: u64, reason: &str, aborted: bool| {
        let kind = EventKind::TurnComplete {
            turn_id: Some(format!("u{seq}")),
            aborted,
            agent: None,
            reason: Some(reason.into()),
            ms: Some(1_547_037),
        };
        w.events("w1", "i1", vec![(seq, kind)]).unwrap();
    };
    let pushes = |w: &mut World| -> Vec<String> {
        let all = w.core.take_quota_warnings();
        all.into_iter().map(|x| x.kind).collect()
    };
    turn(&mut w, 1, true, false);
    end(&mut w, 2, "aborted", true);
    assert_eq!(w.core.ledger().task(&task).unwrap().failed_at, None);
    w.ack_all(T0);
    turn(&mut w, 3, true, false);
    end(&mut w, 4, "error", false);
    assert!(w.core.ledger().task(&task).unwrap().failed_at.is_some());
    assert!(!dot_and_pin(&w, &task).0, "nothing finished to look at");
    assert_eq!(pushes(&mut w), ["reminder"]);
    let got = w.ack_all(T0);
    let t = patched(&got, &task).expect("the phones hear of it");
    assert!(t["failed_at"].is_string(), "{t}");
    turn(&mut w, 5, true, false);
    assert_eq!(w.core.ledger().task(&task).unwrap().failed_at, None);
    end(&mut w, 6, "answer", false);
    assert_eq!(w.core.ledger().task(&task).unwrap().failed_at, None);
    assert!(dot_and_pin(&w, &task).0);
    assert_eq!(pushes(&mut w), ["result"]);
}
