//! What goes to a phone waits its turn. Found in a real core log: what the phone sent arrived
//! within half a second, the core's "got it" went out at once every time, and the phone still
//! sent the same message again for minutes. On its way back the ack stood in the relay's queue for
//! that phone behind the ledger's pages, details and the day's record, some 500 KB made at once on
//! every opening of the app and all sent again after 2, 6, 14 and 30 s, and the phone asked for the
//! pages anew every half minute.
//!
//! Here the relay is a queue to the phone, first in first out, that takes 1 MB and lets through so
//! many bytes a second, as the real one does on a slow mobile line.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
/// What the relay keeps for one phone (deploy/compose.yaml `RELAY_QUEUE_MAX_BYTES`).
const RELAY_QUEUE: usize = 1024 * 1024;

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    now: u64,
    /// The relay's queue for the phone and how much of its head already went down the line.
    queue: VecDeque<String>,
    queued: usize,
    credit: usize,
    /// Bytes a second down to the phone.
    rate: usize,
    /// What the relay took for the phone, in all, and what it dropped (its queue was full).
    to_relay: usize,
    dropped: usize,
    /// The phone: what it has, when each thing arrived.
    arrived: Vec<(u64, Value)>,
    seen: BTreeSet<String>,
    tasks: BTreeSet<String>,
    snapshot: Option<(Value, Value)>,
    more: bool,
    asked_more_at: u64,
    /// The phone asks for the pages every half minute while it lacks some, whether or not they
    /// are arriving (the phone before 2026-12-05); otherwise only when none came for that long.
    old_phone: bool,
    acking: bool,
    /// The phone does not take a big message in parts (an app before 2026-12-04).
    no_parts: bool,
    /// The parts of messages still coming, and how many parts arrived in all.
    groups: BTreeMap<String, BTreeMap<u64, String>>,
    parts_got: usize,
    /// The phone gives its connection up as the app does (`mqttClient.ts`): a ping every 15 s,
    /// and 10 s after one with nothing whole arrived since, it connects anew, with nothing kept
    /// for it at the relay, and asks for what it lacks.
    watchdog: bool,
    conn_at: u64,
    last_rx: u64,
    reconnects: u32,
    /// The longest the phone went without anything whole arriving, and the biggest that arrived.
    longest_gap: u64,
    biggest: usize,
}

fn world(windows: usize, rate: usize) -> World {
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
    for n in 0..windows {
        core.hello(
            Hello {
                window: format!("w{n}"),
                instance: format!("i{n}"),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: format!("/work/code/project-{}", n % 7),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some(format!("claude/a-rather-long-branch-name-for-task-{n}")),
            T0 + n as u64,
        );
    }
    // The phone was not there while the windows came: what was made for it is given up.
    core.tick(T0 + 200_000);
    core.take_out();
    World {
        core,
        phone,
        pc_pub,
        now: T0 + 300_000,
        queue: VecDeque::new(),
        queued: 0,
        credit: 0,
        rate,
        to_relay: 0,
        dropped: 0,
        arrived: vec![],
        seen: BTreeSet::new(),
        tasks: BTreeSet::new(),
        snapshot: None,
        more: false,
        asked_more_at: 0,
        old_phone: false,
        acking: true,
        no_parts: false,
        groups: BTreeMap::new(),
        parts_got: 0,
        watchdog: false,
        conn_at: T0 + 300_000,
        last_rx: T0 + 300_000,
        reconnects: 0,
        longest_gap: 0,
        biggest: 0,
    }
}

impl World {
    /// The phone sends (up the line is quick, as the log showed).
    fn send(&mut self, body: Value) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.clone(),
                sent_at: self.now,
                expires_at: self.now + 300_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), self.now);
        self.relay_takes();
        id
    }

    fn relay_takes(&mut self) {
        for p in self.core.take_out() {
            self.to_relay += p.payload.len();
            if self.queued + p.payload.len() > RELAY_QUEUE {
                self.dropped += 1;
                continue;
            }
            self.queued += p.payload.len();
            self.queue.push_back(p.payload);
        }
    }

    fn ask_more(&mut self) {
        let Some((epoch, version)) = self.snapshot.clone() else {
            return;
        };
        self.asked_more_at = self.now;
        self.send(
            json!({"type": "ledger.more.request", "schema": 1, "epoch": epoch, "version": version}),
        );
    }

    /// 100 ms pass: the core's timers, the line, the phone.
    fn step(&mut self) {
        self.now += 100;
        if self.now.is_multiple_of(500) {
            self.core.tick(self.now);
            self.relay_takes();
        }
        self.credit += self.rate / 10;
        while let Some(first) = self.queue.front() {
            if first.len() > self.credit {
                break;
            }
            let raw = self.queue.pop_front().unwrap();
            self.credit -= raw.len();
            self.queued -= raw.len();
            self.phone_gets(&raw);
        }
        if self.queue.is_empty() {
            self.credit = 0;
        }
        if self.more && self.now >= self.asked_more_at + 30_000 && (self.old_phone || self.acking) {
            self.ask_more();
        }
        let up = self.now - self.conn_at;
        if self.watchdog
            && up >= 25_000
            && (up - 10_000).is_multiple_of(15_000)
            && self.last_rx + 10_000 < self.now
        {
            self.reconnect();
        }
    }

    /// The phone gave its connection up and has a new one: the relay kept nothing for it.
    fn reconnect(&mut self) {
        self.reconnects += 1;
        if std::env::var_os("FLOW_TRACE").is_some() {
            eprintln!(
                "  +{:>6} ms  the phone gives the connection up",
                self.now - (T0 + 300_000)
            );
        }
        self.queue.clear();
        (self.queued, self.credit) = (0, 0);
        (self.conn_at, self.last_rx) = (self.now, self.now);
        let caps = if self.no_parts {
            json!([])
        } else {
            json!(["parts"])
        };
        let n = self.reconnects + 1;
        match self.snapshot.clone() {
            Some((epoch, version)) => self.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": version, "epoch": epoch, "reason": "connected", "connects": n, "caps": caps})),
            None => self.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "reason": "connected", "connects": n, "caps": caps})),
        };
        if self.more {
            self.ask_more();
        }
    }

    /// A part of a big message: the whole of it once all its parts are here.
    fn part(&mut self, v: &Value) -> Option<Value> {
        use base64::Engine as _;
        self.parts_got += 1;
        let id = v["part_of"].as_str().unwrap().to_string();
        let n = v["n"].as_u64().unwrap();
        let g = self.groups.entry(id.clone()).or_default();
        g.insert(v["i"].as_u64().unwrap(), v["data"].as_str().unwrap().into());
        if (g.len() as u64) < n {
            return None;
        }
        let g = self.groups.remove(&id).unwrap();
        let mut all = vec![];
        for d in g.values() {
            all.extend(base64::engine::general_purpose::STANDARD.decode(d).unwrap());
        }
        Some(serde_json::from_slice(&all).unwrap())
    }

    fn phone_gets(&mut self, raw: &str) {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        let e = parse_envelope(raw).unwrap();
        let v: Value = open_json(&self.phone, &pc, &e).unwrap();
        self.longest_gap = self.longest_gap.max(self.now - self.last_rx);
        self.last_rx = self.now;
        self.biggest = self.biggest.max(raw.len());
        if std::env::var_os("FLOW_TRACE").is_some() {
            eprintln!(
                "  +{:>6} ms  {:>6} bytes  {}{}",
                self.now - (T0 + 300_000),
                raw.len(),
                v["type"].as_str().unwrap_or("?"),
                v["kind"]
                    .as_str()
                    .map(|k| format!(" of {k} {}/{}", v["i"], v["n"]))
                    .unwrap_or_default()
            );
        }
        if v["type"] == "msg.ack" || v["type"] == "pc.heartbeat" {
            self.arrived.push((self.now, v));
            return;
        }
        if !self.acking {
            return;
        }
        self.send(json!({"type": "msg.ack", "schema": 1, "ack_of": e.msg_id}));
        if !self.seen.insert(e.msg_id.clone()) {
            return;
        }
        let v = if v["type"] == "msg.part" {
            match self.part(&v) {
                Some(whole) => whole,
                None => return,
            }
        } else {
            v
        };
        let ids = |v: &Value| -> Vec<String> {
            v["tasks"]
                .as_array()
                .map(|a| a.iter().map(|t| t["id"].as_str().unwrap().into()).collect())
                .unwrap_or_default()
        };
        match v["type"].as_str().unwrap_or("") {
            "ledger.snapshot" => {
                self.tasks = ids(&v).into_iter().collect();
                self.snapshot = Some((v["epoch"].clone(), v["version"].clone()));
                self.more = v.get("more").is_some();
                self.arrived.push((self.now, v));
                if self.more {
                    self.ask_more();
                }
            }
            "ledger.more" => {
                self.tasks.extend(ids(&v));
                if v["last"] == true {
                    self.more = false;
                }
                if !self.old_phone {
                    self.asked_more_at = self.now;
                }
                self.arrived.push((self.now, v));
            }
            _ => self.arrived.push((self.now, v)),
        }
    }

    fn run(&mut self, ms: u64) {
        for _ in 0..ms / 100 {
            self.step();
        }
    }

    /// When the core's ack of `id` reached the phone, ms after `from`.
    fn ack_after(&self, id: &str, from: u64) -> Option<u64> {
        self.arrived
            .iter()
            .find(|(_, v)| v["type"] == "msg.ack" && v["ack_of"] == id)
            .map(|(at, _)| at - from)
    }

    /// The app opens: it asks for the ledger (it has none) as it connects.
    fn open_app(&mut self) {
        (self.conn_at, self.last_rx) = (self.now, self.now);
        let caps = if self.no_parts {
            json!([])
        } else {
            json!(["parts"])
        };
        self.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "reason": "connected", "connects": 1, "caps": caps}));
    }

    /// The computer says it is there every 10 s, as the daemon does, for `ms`.
    fn run_with_heartbeats(&mut self, ms: u64) {
        for n in 0..ms / 100 {
            if n % 100 == 0 {
                self.core.heartbeat(self.now);
                self.relay_takes();
            }
            self.step();
        }
    }

    /// The person taps something five seconds after opening the app, while the ledger's pages are
    /// coming; how long until the phone knows the computer has it.
    fn tap_takes(&mut self) -> u64 {
        self.open_app();
        self.run(5_000);
        assert!(self.more, "the pages are still coming");
        let at = self.now;
        let id = self.send(
            json!({"type": "task.say", "schema": 1, "task_id": "t_none", "text": "continue"}),
        );
        self.run(240_000);
        self.ack_after(&id, at).unwrap_or(u64::MAX)
    }
}

/// A big ledger: some 1,500 tasks, a snapshot and eight or so pages.
const WINDOWS: usize = 1500;
/// A poor mobile line.
const SLOW: usize = 20 * 1024;

#[test]
fn fl1_without_turns_a_tap_waits_behind_everything_on_a_slow_line() {
    // As it was: everything handed to the relay as it is made and sent again by the clock.
    let mut w = world(WINDOWS, SLOW);
    w.old_phone = true;
    let took = w.tap_takes();
    eprintln!(
        "fl1 as it was: ack after {took} ms, {} KB to the relay, {} dropped",
        w.to_relay / 1024,
        w.dropped
    );
    assert!(
        took > 30_000,
        "the phone said \"did not reach the computer\" (30 s) for what the computer had: {took} ms"
    );
}

#[test]
fn fl2_with_turns_a_tap_is_acknowledged_in_seconds_on_the_same_line() {
    let mut w = world(WINDOWS, SLOW);
    w.core.set_flow(true);
    let took = w.tap_takes();
    eprintln!(
        "fl2 with turns: ack after {took} ms, {} KB to the relay, {} dropped",
        w.to_relay / 1024,
        w.dropped
    );
    assert!(took <= 4_000, "{took} ms");
    assert_eq!(w.dropped, 0, "the relay's queue never filled");
    // And the whole ledger still arrives.
    assert!(!w.more, "all pages came");
    assert_eq!(w.tasks.len(), WINDOWS);
}

#[test]
fn fl3_an_older_phone_asking_every_half_minute_does_not_start_the_pages_over() {
    let mut w = world(WINDOWS, SLOW);
    w.core.set_flow(true);
    w.old_phone = true;
    let took = w.tap_takes();
    assert!(took <= 4_000, "{took} ms");
    assert!(!w.more, "all pages came");
    assert_eq!(w.tasks.len(), WINDOWS);
    // Each page went about once: the ledger is some 400 KB sealed, not several times that.
    assert!(
        w.to_relay < 800 * 1024,
        "{} KB handed to the relay",
        w.to_relay / 1024
    );
}

#[test]
fn fl4_on_a_fast_line_more_goes_at_once_and_it_is_quick() {
    let mut w = world(WINDOWS, 2 * 1024 * 1024);
    w.core.set_flow(true);
    w.open_app();
    let from = w.now;
    let mut done = None;
    for _ in 0..100 {
        w.step();
        if w.snapshot.is_some() && !w.more && done.is_none() {
            done = Some(w.now - from);
        }
    }
    let done = done.expect("the whole ledger within 10 s");
    assert!(done <= 3_000, "{done} ms");
    assert_eq!(w.tasks.len(), WINDOWS);
}

#[test]
fn fl5_a_card_is_not_held_back_by_the_pages() {
    let mut w = world(WINDOWS, SLOW);
    w.core.set_flow(true);
    w.open_app();
    w.run(3_000);
    assert!(w.more, "the pages are still coming");
    let at = w.now;
    let r = w.core.card(
        CardRequest {
            window: "w3".into(),
            instance: "i3".into(),
            card_id: "c_now".into(),
            tool: "Bash".into(),
            input: json!({"command": "git push"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        w.now,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    w.relay_takes();
    w.run(20_000);
    let got = w
        .arrived
        .iter()
        .find(|(_, v)| {
            v["type"] == "ledger.patch"
                && v["ops"].as_array().is_some_and(|o| {
                    o.iter()
                        .any(|x| x["coll"] == "cards" && x["item"]["id"] == "c_now")
                })
        })
        .map(|(t, _)| t - at)
        .expect("the card's patch arrived");
    assert!(got <= 4_000, "{got} ms");
}

#[test]
fn fl6_a_phone_that_went_quiet_is_not_sent_the_same_thing_for_an_hour() {
    let mut w = world(40, SLOW);
    w.core.set_flow(true);
    w.open_app();
    w.run(5_000);
    assert!(w.snapshot.is_some());
    // The app is closed: nothing is acknowledged any more.
    w.acking = false;
    let before = w.to_relay;
    w.core.heartbeat(w.now);
    let r = w.core.card(
        CardRequest {
            window: "w3".into(),
            instance: "i3".into(),
            card_id: "c_later".into(),
            tool: "Bash".into(),
            input: json!({"command": "git push"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        w.now,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    w.relay_takes();
    w.run(600_000);
    assert!(
        w.to_relay - before < 64 * 1024,
        "{} KB to a phone that is not there",
        (w.to_relay - before) / 1024
    );
    // It is back and says so: it gets what it lacks, the card with it.
    w.acking = true;
    w.arrived.clear();
    let (epoch, version) = w.snapshot.clone().unwrap();
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": version, "epoch": epoch, "reason": "connected", "connects": 2}));
    w.run(5_000);
    let has_card = |v: &Value| {
        v["cards"]
            .as_array()
            .is_some_and(|c| c.iter().any(|x| x["id"] == "c_later"))
            || v["ops"].as_array().is_some_and(|o| {
                o.iter()
                    .any(|x| x["coll"] == "cards" && x["item"]["id"] == "c_later")
            })
    };
    assert!(w.arrived.iter().any(|(_, v)| has_card(v)));
}

#[test]
fn fl7_a_detail_asked_for_on_a_slow_line_arrives_and_the_phone_is_not_called_away() {
    let mut w = world(WINDOWS, 8 * 1024);
    w.core.set_flow(true);
    w.open_app();
    w.run(10_000);
    assert!(w.more, "the pages are still coming");
    let task = w.tasks.iter().next().cloned().expect("a task");
    let at = w.now;
    w.send(json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true}));
    w.run(120_000);
    let got = w
        .arrived
        .iter()
        .find(|(_, v)| v["type"] == "task.detail" && v["task_id"] == task.as_str())
        .map(|(t, _)| t - at)
        .expect("the detail arrived");
    // Ahead of the pages still waiting: at most what was already on its way.
    assert!(got <= 12_000, "{got} ms");
}

// ---- 2026-12-09: the phone kept showing offline, most of all on opening a window. In the core log
// the computer was connected all along; the phone, on a mobile line to a server an ocean away,
// connected anew every minute or two, each time right after asking for a long conversation, and
// what it sent arrived 6 and 30 s late. The phone gives a connection up when nothing whole
// arrives for 10 s after its ping: on a line of a few KB a second one page or detail takes
// longer, the phone connects anew, the relay has kept nothing for it, it asks for all of it
// again. The answer the person gave meanwhile waited out its five minutes.

/// Some 600 tasks: a snapshot and a few pages, each some 50 KB sealed.
const SOME: usize = 600;
/// A mobile line gone bad: 4 KB a second, a whole page takes 13 s.
const BAD: usize = 4 * 1024;

#[test]
fn fl8_a_phone_that_takes_no_parts_loses_its_connection_over_and_over_on_a_bad_line() {
    // As it was for every phone: the big messages whole, whatever the line.
    let mut w = world(SOME, BAD);
    w.core.set_flow(true);
    (w.watchdog, w.no_parts) = (true, true);
    w.open_app();
    w.run_with_heartbeats(180_000);
    eprintln!(
        "fl8 whole messages: {} reconnects in 3 min, longest silence {} s, {} of {SOME} tasks",
        w.reconnects,
        w.longest_gap / 1000,
        w.tasks.len()
    );
    assert!(w.reconnects >= 3, "{} reconnects", w.reconnects);
    assert!(w.longest_gap >= 10_000, "{} ms", w.longest_gap);
}

#[test]
fn fl9_on_a_bad_line_big_messages_go_in_small_parts_and_the_connection_holds() {
    let mut w = world(SOME, BAD);
    w.core.set_flow(true);
    w.watchdog = true;
    w.open_app();
    // The first big message goes whole (the line is not known yet) and says how the line is.
    w.run_with_heartbeats(30_000);
    let early = w.reconnects;
    assert!(w.snapshot.is_some(), "the snapshot came");
    assert!(w.parts_got > 0, "what followed came in parts");
    (w.longest_gap, w.biggest) = (0, 0);
    w.arrived.clear();
    let task = w.tasks.iter().next().cloned().expect("a task");
    w.send(json!({"type": "task.detail.request", "schema": 1, "task_id": task, "append": true}));
    w.run_with_heartbeats(240_000);
    eprintln!(
        "fl9 small parts: {} reconnects ({early} while the line was not known), longest silence {} s, biggest {} KB, {} of {SOME} tasks",
        w.reconnects,
        w.longest_gap / 1000,
        w.biggest / 1024,
        w.tasks.len()
    );
    // Once the line is known: something whole every few seconds, so the phone keeps its
    // connection, and nothing big enough to hold an ack or the heartbeat back for long.
    assert_eq!(w.reconnects, early, "the connection held");
    assert!(early <= 1, "{early}");
    // (With nothing left to send, the heartbeat alone arrives, every 10 s.)
    assert!(w.longest_gap <= 11_000, "{} ms", w.longest_gap);
    assert!(w.biggest <= SLOW_SPLIT_OVER, "{} bytes", w.biggest);
    // And all of it arrives: the whole ledger, and the page the person opened.
    assert!(!w.more, "all pages came");
    assert_eq!(w.tasks.len(), SOME);
    assert!(
        w.arrived
            .iter()
            .any(|(_, v)| v["type"] == "task.detail" && v["task_id"] == task.as_str())
    );
    // The computer's "still here" never further apart than the phone waits before it says
    // "computer offline" (half a minute).
    let beats: Vec<u64> = w
        .arrived
        .iter()
        .filter(|(_, v)| v["type"] == "pc.heartbeat")
        .map(|(t, _)| *t)
        .collect();
    let widest = beats
        .windows(2)
        .map(|p| p[1] - p[0])
        .max()
        .unwrap_or(u64::MAX);
    assert!(widest <= 20_000, "{widest} ms between two heartbeats");
}

#[test]
fn fl10_a_phone_here_anew_right_after_connecting_gets_small_parts_at_once() {
    // The line is so bad that not even the first message comes through whole in time: the phone
    // gives the connection up, and that is how the computer knows.
    let mut w = world(SOME, 3 * 1024);
    w.core.set_flow(true);
    w.watchdog = true;
    w.open_app();
    w.run_with_heartbeats(300_000);
    eprintln!(
        "fl10 3 KB/s: {} reconnects, {} parts, {} of {SOME} tasks",
        w.reconnects,
        w.parts_got,
        w.tasks.len()
    );
    assert!(w.reconnects <= 2, "{} reconnects", w.reconnects);
    assert!(!w.more, "all pages came");
    assert_eq!(w.tasks.len(), SOME);
}

#[test]
fn fl11_on_a_good_line_nothing_is_cut_up_and_a_line_that_got_better_gets_whole_messages_again() {
    let mut w = world(SOME, 2 * 1024 * 1024);
    w.core.set_flow(true);
    w.watchdog = true;
    w.open_app();
    w.run_with_heartbeats(20_000);
    assert_eq!(w.tasks.len(), SOME);
    assert_eq!((w.parts_got, w.reconnects), (0, 0));

    // A bad line that gets better (the person walked back into Wi-Fi).
    let mut w = world(SOME, BAD);
    w.core.set_flow(true);
    w.watchdog = true;
    w.open_app();
    w.run_with_heartbeats(40_000);
    assert!(w.parts_got > 0);
    w.rate = 2 * 1024 * 1024;
    w.run_with_heartbeats(60_000);
    assert_eq!(w.tasks.len(), SOME);
    // What is made now goes whole: the phone asks for everything anew.
    let parts = w.parts_got;
    w.snapshot = None;
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "reason": "gap", "caps": ["parts"]}));
    w.run_with_heartbeats(20_000);
    assert_eq!(w.parts_got, parts, "whole messages again");
}

// ---- "This one is stuck": a conversation page that stayed on "Getting this task's details from the
// computer". In the core log the phone had been away for a while, opened the app, opened a long
// conversation, sixteen seconds later a short one, and asked for that one five times in a minute;
// each time the core had the answer ready at once and nothing was ever sent again. It was never
// handed to the relay. Two things together:
//
// 1. On every opening after a minute away the line was called slow ("here anew after 0 s", 106
//    of the 127 times a line was called slow in that log). The phone's first words after a long
//    quiet bring out again all that waited for it, and 40 ms later its `ledger.sync.request`
//    says it connected: what went a moment ago was taken for lost on a line that cannot carry it.
//    So the pages of the ledger were cut into small parts.
// 2. The long conversation goes whole (the line was quick again by then) and needs most of the
//    window to itself. Each time a part was acknowledged it still did not fit, and the next part
//    of a page did: the pages took its turn until none were left. The short conversation waited
//    behind the long one, being later in the same lane.

impl World {
    /// A long conversation in window `n`: its detail is cut to one relay message, some 55 KB sealed.
    fn long_talk(&mut self, n: usize) -> String {
        for i in 1..=300u64 {
            self.core
                .events(
                    Events {
                        window: format!("w{n}"),
                        instance: format!("i{n}"),
                        events: vec![Event {
                            seq: i,
                            at: T0 + 250_000 + i,
                            kind: EventKind::Prompt {
                                origin: "pc".into(),
                                text: format!("{i} {}", "a rather long sentence ".repeat(60)),
                                attachments: None,
                                images: None,
                            },
                        }],
                    },
                    T0 + 250_000 + i,
                )
                .unwrap();
        }
        self.core.take_out();
        self.task_of(n)
    }

    fn task_of(&self, n: usize) -> String {
        let window = format!("w{n}");
        self.core
            .ledger()
            .snapshot()
            .tasks
            .iter()
            .find(|t| t.windows.as_ref().is_some_and(|w| w.contains(&window)))
            .map(|t| t.id.clone())
            .expect("the window's task")
    }

    /// The app is closed for `ms`: nothing reaches the phone and it says nothing.
    fn away(&mut self, ms: u64) {
        self.queue.clear();
        (self.queued, self.credit) = (0, 0);
        for _ in 0..ms / 500 {
            self.now += 500;
            self.core.tick(self.now);
            self.core.take_out();
        }
    }

    /// The app is opened again, as `onConnected` does: the day's list first, a moment later the
    /// ledger with `reason: connected`.
    fn back(&mut self) {
        (self.conn_at, self.last_rx) = (self.now, self.now);
        self.reconnects += 1;
        self.send(json!({"type": "daily.sync.request", "schema": 1}));
        self.step();
        let (epoch, version) = self.snapshot.clone().expect("it has a ledger");
        self.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": version, "epoch": epoch, "reason": "connected", "connects": self.reconnects + 1, "caps": ["parts"]}));
        if self.more {
            self.ask_more();
        }
    }

    /// When the detail of `task` arrived whole at the phone, ms after `from`.
    fn detail_after(&self, task: &str, from: u64) -> Option<u64> {
        self.arrived
            .iter()
            .find(|(at, v)| *at >= from && v["type"] == "task.detail" && v["task_id"] == task)
            .map(|(at, _)| at - from)
    }

    /// When the last page of the ledger arrived.
    fn pages_done_at(&self) -> Option<u64> {
        self.arrived
            .iter()
            .rev()
            .find(|(_, v)| v["type"] == "ledger.more" && v["last"] == true)
            .map(|(at, _)| *at)
    }
}

#[test]
fn fl12_a_phone_back_after_a_minute_away_is_not_taken_for_a_slow_line() {
    // A fair line: 150 KB a second.
    let mut w = world(WINDOWS, 150 * 1024);
    w.core.set_flow(true);
    w.open_app();
    // The app is closed while the pages are still coming, and opened again two minutes later.
    w.run_with_heartbeats(1_500);
    assert!(w.more, "the pages are still coming");
    w.away(120_000);
    w.parts_got = 0;
    w.back();
    w.run_with_heartbeats(30_000);
    assert!(!w.more, "all pages came");
    assert_eq!(w.tasks.len(), WINDOWS);
    assert_eq!(w.parts_got, 0, "nothing was cut into parts");
}

#[test]
fn fl13_the_page_just_opened_does_not_wait_behind_another_page_or_the_ledgers_pages() {
    // A bad line: the first big message says so, and the pages go in small parts.
    let mut w = world(WINDOWS, BAD);
    w.core.set_flow(true);
    let long = w.long_talk(0);
    let short = w.task_of(1);
    w.open_app();
    // (The snapshot whole, 13 s, and the copy sent again meanwhile, 13 s more.)
    w.run_with_heartbeats(40_000);
    assert!(w.parts_got > 0, "the pages come in parts");
    // The line gets better (16 KB a second: a part in under a second), whole messages again.
    w.rate = 16 * 1024;
    w.run_with_heartbeats(4_000);
    assert!(w.more, "the pages are still coming");
    // The person opens a long conversation, and sixteen seconds later a short one.
    let at_long = w.now;
    w.send(json!({"type": "task.detail.request", "schema": 1, "task_id": long, "append": true, "live": true}));
    w.run_with_heartbeats(16_000);
    let at_short = w.now;
    w.send(json!({"type": "task.detail.request", "schema": 1, "task_id": short, "append": true, "live": true}));
    w.run_with_heartbeats(180_000);
    assert!(!w.more, "all pages came");
    let pages_done = w.pages_done_at().expect("the last page");
    let got_long = w
        .detail_after(&long, at_long)
        .expect("the long one arrived");
    let got_short = w
        .detail_after(&short, at_short)
        .expect("the short one arrived");
    eprintln!(
        "fl13: the long conversation after {got_long} ms, the short one after {got_short} ms, the pages went on for {} ms after the short one was asked for",
        pages_done.saturating_sub(at_short)
    );
    // What it is a test of: the pages were still coming long after both were asked for.
    assert!(pages_done > at_short + 10_000, "the pages ended too early");
    // The short one behind what was already on its way and no more (a window's worth, 4 s on
    // this line); the long one once that is through and it came down itself (4 s more).
    // (Measured: 3.2 and 6.3 s. Before: 39 and 55 s, when the last page had gone.)
    assert!(got_short <= 5_000, "the short one took {got_short} ms");
    assert!(got_long <= 12_000, "the long one took {got_long} ms");
}
