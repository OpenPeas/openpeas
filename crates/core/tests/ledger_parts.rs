//! A ledger too big for one relay message: the snapshot carries what matters most, the rest goes in
//! `ledger.more` pages the phone asks for, and a phone that says what it has gets only what it
//! lacks. Found on one Mac: 909 tasks made a 1 MB snapshot, which never reached the phone.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::collections::BTreeSet;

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
                expires_at: now + 60_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    /// What the phone got since the last call: (msg_id, sealed size, plaintext), acks left out.
    fn got(&mut self) -> Vec<(String, usize, Value)> {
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
                (e.msg_id.clone(), p.payload.len(), v)
            })
            .filter(|(_, _, v)| v["type"] != "msg.ack")
            .collect()
    }
    fn ack(&mut self, of: &str, now: u64) {
        self.send(json!({"type": "msg.ack", "schema": 1, "ack_of": of}), now);
    }
    /// A window says hello: one more task.
    fn window(&mut self, n: usize, now: u64) {
        self.core.hello(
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
            now,
        );
    }
    fn card(&mut self, n: usize, id: &str, now: u64) {
        let r = self.core.card(
            CardRequest {
                window: format!("w{n}"),
                instance: format!("i{n}"),
                card_id: id.into(),
                tool: "Bash".into(),
                input: json!({"command": format!("npm test -- --filter thing-{n}")}),
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            now,
        );
        assert_eq!(r, Ok(CardRoute::Ask));
    }
}

fn ids(v: &Value, key: &str) -> Vec<String> {
    v[key]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|x| x["id"].as_str().unwrap().to_string())
                .collect()
        })
        .unwrap_or_default()
}

/// 300 windows, three of them waiting on a card.
fn big() -> World {
    let mut w = world();
    for n in 0..300 {
        w.window(n, T0 + n as u64);
    }
    w.card(7, "c_seven", T0 + 400);
    w.card(120, "c_onetwenty", T0 + 401);
    w.card(299, "c_last", T0 + 402);
    w.got();
    w
}

#[test]
fn lp1_a_big_ledger_s_snapshot_fits_the_relay_and_puts_what_waits_first() {
    let mut w = big();
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "reason": "connected"}), T0 + 1000);
    let got = w.got();
    assert_eq!(got.len(), 1, "an older phone gets the snapshot, no pages");
    let (_, size, snap) = &got[0];
    assert_eq!(snap["type"], "ledger.snapshot");
    assert!(*size <= MAX_PAYLOAD, "sealed {size} bytes");
    assert!(
        *size > MAX_PAYLOAD / 2,
        "and it is filled, not nearly empty: {size}"
    );
    assert_eq!(ids(snap, "cards"), ["c_seven", "c_onetwenty", "c_last"]);
    let tasks = ids(snap, "tasks");
    assert!(
        tasks.len() < 300 && tasks.len() > 20,
        "{} tasks",
        tasks.len()
    );
    assert_eq!(snap["more"], json!(300 - tasks.len()));
    // The tasks something waits in come first, whenever they were last heard from.
    let waiting: BTreeSet<&str> = snap["cards"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["task_id"].as_str().unwrap())
        .collect();
    let first: BTreeSet<&str> = snap["tasks"].as_array().unwrap()[..3]
        .iter()
        .map(|t| t["id"].as_str().unwrap())
        .collect();
    assert_eq!(first, waiting);
}

#[test]
fn lp2_the_pages_hold_exactly_what_the_snapshot_left_out() {
    let mut w = big();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        T0 + 1000,
    );
    let snap = w.got().remove(0).2;
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": snap["epoch"], "version": snap["version"]}), T0 + 1100);
    let pages = w.got();
    assert!(pages.len() >= 2, "{} pages", pages.len());
    let mut all: Vec<String> = ids(&snap, "tasks");
    for (i, (_, size, p)) in pages.iter().enumerate() {
        assert_eq!(p["type"], "ledger.more");
        assert!(*size <= MAX_PAYLOAD, "page {i}: sealed {size} bytes");
        assert_eq!(p["epoch"], snap["epoch"]);
        assert_eq!(p["version"], snap["version"]);
        assert_eq!(p["seq"], json!(i));
        assert_eq!(p["last"], json!(i + 1 == pages.len()));
        assert!(
            p.get("cards").is_none(),
            "the cards all fitted the snapshot"
        );
        all.extend(ids(p, "tasks"));
    }
    assert_eq!(all.len(), 300, "every task once");
    assert_eq!(all.iter().collect::<BTreeSet<_>>().len(), 300, "none twice");
    // Asked again at once (a phone on a bad line asks on every reconnect): they are on their way.
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": snap["epoch"], "version": snap["version"]}), T0 + 3000);
    assert!(w.got().is_empty());
    // Later the same question is answered again.
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": snap["epoch"], "version": snap["version"]}), T0 + 60_000);
    assert_eq!(w.got().len(), pages.len());
    // Another generation's snapshot: nothing (a new snapshot is on its way to that phone).
    w.send(
        json!({"type": "ledger.more.request", "schema": 1, "epoch": "old", "version": 3}),
        T0 + 120_000,
    );
    assert!(w.got().is_empty());
}

#[test]
fn lp3_pages_asked_for_after_the_ledger_changed_hold_everything() {
    let mut w = big();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        T0 + 1000,
    );
    let snap = w.got().remove(0).2;
    // One more window before the phone asks for the rest: the snapshot of now is not the one
    // the phone has, so nothing may be left for either to have dropped.
    w.window(300, T0 + 1050);
    w.got();
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": snap["epoch"], "version": snap["version"]}), T0 + 1100);
    let pages = w.got();
    let mut all = BTreeSet::new();
    let mut cards = BTreeSet::new();
    for (_, size, p) in &pages {
        assert!(*size <= MAX_PAYLOAD);
        all.extend(ids(p, "tasks"));
        cards.extend(ids(p, "cards"));
    }
    assert_eq!(all.len(), 301);
    assert_eq!(cards.len(), 3);
    assert_eq!(pages.last().unwrap().2["last"], true);
    assert!(
        pages[..pages.len() - 1]
            .iter()
            .all(|p| p.2["last"] == false)
    );
}

#[test]
fn lp4_a_phone_that_says_what_it_has_gets_only_what_it_lacks() {
    let mut w = big();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "epoch": ""}),
        T0 + 1000,
    );
    let snap = w.got().remove(0).2;
    let v = snap["version"].as_i64().unwrap();
    // Up to date: nothing but the acknowledgement.
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": v, "epoch": "ep1", "reason": "connected"}), T0 + 2000);
    assert!(
        w.got().is_empty(),
        "nothing to send to a phone that has it all"
    );
    // Three changes while it was away, their messages lost on the way.
    for n in 300..303 {
        w.window(n, T0 + 3000 + n as u64);
    }
    w.got();
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": v, "epoch": "ep1", "reason": "connected"}), T0 + 4000);
    let got = w.got();
    assert!(
        got.iter().all(|g| g.2["type"] == "ledger.patch"),
        "patches, no snapshot"
    );
    assert_eq!(got[0].2["base_version"], json!(v));
    for pair in got.windows(2) {
        assert_eq!(
            pair[0].2["version"], pair[1].2["base_version"],
            "one after another"
        );
    }
    assert_eq!(
        got.last().unwrap().2["version"],
        json!(w.core.ledger().version())
    );
    // Each says where they end: the phone keeps its screen as it was until the last is in, then
    // shows it at once (2026-12-10: a day of work replayed on the phone, a patch at a time).
    for g in &got {
        assert_eq!(g.2["to_version"], json!(w.core.ledger().version()));
    }
    // A version from before what is kept, another generation, or a phone that does not say:
    // the snapshot.
    for body in [
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": v, "epoch": "another"}),
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": v}),
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": 0, "epoch": "ep1"}),
    ] {
        w.send(body, T0 + 5000);
        let got = w.got();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].2["type"], "ledger.snapshot");
    }
}

#[test]
fn lp5_a_newer_snapshot_takes_the_place_of_the_ones_still_waiting() {
    let mut w = big();
    // On a bad line: asked three times, nothing acknowledged, pages asked for once.
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        T0 + 1000,
    );
    let snap = w.got().remove(0).2;
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": snap["epoch"], "version": snap["version"]}), T0 + 1100);
    let pages = w.got().len();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        T0 + 1200,
    );
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        T0 + 1300,
    );
    w.got();
    // The line is back: what waits goes out again — one snapshot, not three, and no pages of
    // a snapshot that was replaced.
    w.core.reconnected(T0 + 10_000);
    let again = w.got();
    let count = |t: &str| again.iter().filter(|g| g.2["type"] == t).count();
    assert_eq!(count("ledger.snapshot"), 1);
    assert_eq!(
        count("ledger.more"),
        0,
        "{pages} pages belonged to a snapshot replaced since"
    );
    // Acknowledged: nothing left to resend.
    let ids: Vec<String> = again.iter().map(|g| g.0.clone()).collect();
    for id in ids {
        w.ack(&id, T0 + 10_500);
    }
    w.got();
    w.core.reconnected(T0 + 60_000);
    assert!(w.got().iter().all(|g| g.2["type"] != "ledger.snapshot"));
}

#[test]
fn lp6_a_small_ledger_is_one_message_as_before() {
    let mut w = world();
    for n in 0..5 {
        w.window(n, T0 + n as u64);
    }
    w.card(2, "c_two", T0 + 50);
    w.got();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        T0 + 1000,
    );
    let got = w.got();
    assert_eq!(got.len(), 1);
    let snap = &got[0].2;
    assert_eq!(snap["type"], "ledger.snapshot");
    assert!(snap.get("more").is_none());
    assert_eq!(ids(snap, "tasks").len(), 5);
    assert_eq!(ids(snap, "cards"), ["c_two"]);
    // Asked all the same: one empty last page.
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": "ep1", "version": snap["version"]}), T0 + 1100);
    let got = w.got();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].2["last"], true);
    assert!(got[0].2.get("tasks").is_none());
}

/// A clock set far back (1970): a window saying hello made the day's recap ask for a week that
/// ends before it begins, and the whole core panicked (found by the phone's K3 scenario against
/// this core, 2026-12-04).
#[test]
fn lp7_a_clock_far_back_does_not_bring_the_core_down() {
    let mut w = world();
    let early = 1_000_000;
    w.window(1, early);
    w.card(1, "c_early", early + 10);
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1}),
        early + 20,
    );
    assert!(w.got().iter().any(|g| g.2["type"] == "ledger.snapshot"));
}

/// `daily.recap` too big for one relay message: the ends of its largest lists go and
/// `lists.more` says how many, the numbers stay (2026-12-04: 222 KB on one Mac, never sent).
#[test]
fn lp8_a_recap_too_big_is_cut_to_fit_and_says_what_it_left_out() {
    let row = |i: usize| json!({ "task_ref": format!("t_{i}"), "name": format!("A task with a fairly long name, number {i}"), "project": "couchship", "at": "2026-12-03T10:00:00Z", "text": "npm run build && npm test -- --runInBand ".repeat(4) });
    let list = |n: usize| Value::Array((0..n).map(row).collect());
    let period = |n: usize| {
        json!({ "from": "2026-11-01", "to": "2026-12-03",
        "stats": { "done": 40, "auto": 900, "phone": 77, "commands": 1234 },
        "lists": { "done": list(30), "auto": list(n), "phone": list(n / 2), "more": { "auto": 5 } } })
    };
    let mut r = json!({ "day": "2026-12-03", "items": list(20),
        "periods": { "day": period(20), "week": period(150), "all": period(400) } })
    .as_object()
    .unwrap()
    .clone();
    let whole = serde_json::to_string(&r).unwrap().len();
    assert!(whole > 100 * 1024, "the fixture is big: {whole}");
    let said = fit_recap(&mut r, LEDGER_BUDGET).expect("cut");
    let now = serde_json::to_string(&r).unwrap().len();
    assert!(now <= LEDGER_BUDGET, "{now} bytes: {said}");
    assert!(
        now > LEDGER_BUDGET * 8 / 10,
        "cut no more than needed: {now}"
    );
    for p in ["day", "week", "all"] {
        assert_eq!(
            r["periods"][p]["stats"]["auto"], 900,
            "the numbers are not touched"
        );
    }
    let all = &r["periods"]["all"]["lists"];
    let kept = all["auto"].as_array().unwrap().len() as u64;
    assert!(kept < 400);
    assert_eq!(
        all["more"]["auto"],
        json!(5 + 400 - kept),
        "what was left out is counted"
    );
    assert_eq!(all["auto"][0]["task_ref"], "t_0", "the newest stay");
    // One that fits is left alone.
    let mut small = json!({ "day": "2026-12-03", "periods": { "day": period(3) } })
        .as_object()
        .unwrap()
        .clone();
    let same = small.clone();
    assert_eq!(fit_recap(&mut small, LEDGER_BUDGET), None);
    assert_eq!(small, same);
}

/// A message too big for the relay goes in parts to a phone that says it takes them (`caps:
/// ["parts"]`), and is put together again byte for byte; a phone that does not say so gets nothing,
/// as before (2026-12-04: a diff of a few hundred lines never reached the phone).
#[test]
fn lp9_a_message_too_big_goes_in_parts_to_a_phone_that_takes_them() {
    use base64::Engine as _;
    // Not a command that only looks (those go ahead by themselves): about 190 KB.
    let big = "npm run build-this-is-a-very-long-command && ".repeat(5000);
    let run = |caps: bool| {
        let mut w = world();
        w.window(1, T0);
        let mut ask = json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1});
        if caps {
            ask["caps"] = json!(["parts"]);
        }
        w.send(ask, T0 + 10);
        w.got();
        let r = w.core.card(
            CardRequest {
                window: "w1".into(),
                instance: "i1".into(),
                card_id: "c_big".into(),
                tool: "Bash".into(),
                input: json!({ "command": big }),
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            T0 + 20,
        );
        assert_eq!(r, Ok(CardRoute::Ask));
        w.got()
    };
    // An older phone: the patch with the card is too big and is not sent (the rest still is).
    let old = run(false);
    assert!(old.iter().all(|g| g.2["type"] != "msg.part"));
    assert!(
        !old.iter()
            .any(|g| g.2.to_string().contains("this-is-a-very-long-command"))
    );
    // A phone that takes parts.
    let got = run(true);
    let parts: Vec<&Value> = got
        .iter()
        .filter(|g| g.2["type"] == "msg.part")
        .map(|g| &g.2)
        .collect();
    assert!(
        parts.len() >= 4,
        "{} parts; got {:?}",
        parts.len(),
        got.iter()
            .map(|g| (g.2["type"].as_str().unwrap_or("?").to_string(), g.1))
            .collect::<Vec<_>>()
    );
    for g in got.iter().filter(|g| g.2["type"] == "msg.part") {
        assert!(g.1 <= MAX_PAYLOAD, "a part sealed is {} bytes", g.1);
    }
    let group = parts[0]["part_of"].as_str().unwrap();
    let mut bytes = vec![];
    for (i, p) in parts.iter().enumerate() {
        assert_eq!(p["part_of"], group);
        assert_eq!(p["kind"], "ledger.patch");
        assert_eq!(p["i"], json!(i));
        assert_eq!(p["n"], json!(parts.len()));
        bytes.extend(
            base64::engine::general_purpose::STANDARD
                .decode(p["data"].as_str().unwrap())
                .unwrap(),
        );
    }
    let whole: Value = serde_json::from_slice(&bytes).expect("the parts make the message again");
    assert_eq!(whole["type"], "ledger.patch");
    let card = whole["ops"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["coll"] == "cards")
        .expect("the card");
    assert_eq!(card["item"]["id"], "c_big");
    assert!(card["item"]["command"].as_str().unwrap().len() > 100_000);
}

// ---------------------------------------------------------------- a phone that is away (2026-12-04)

/// [`big`], with a phone that has all of it and acknowledged it.
fn big_known() -> World {
    let mut w = big();
    let s: Value = serde_json::from_str(&w.core.save()).unwrap();
    for p in s["outbox"].as_array().unwrap() {
        w.ack(p["msg_id"].as_str().unwrap(), T0 + 500);
    }
    w.got();
    w
}

fn types(got: &[(String, usize, Value)]) -> Vec<String> {
    let t = |g: &(String, usize, Value)| g.2["type"].as_str().unwrap().to_string();
    got.iter().map(t).filter(|t| t != "pc.heartbeat").collect()
}

/// The phone's rules for a patch: the tasks' and cards' ids, and its version.
#[derive(Default)]
struct Copy {
    version: u64,
    tasks: BTreeSet<String>,
    busy: BTreeSet<String>,
    cards: BTreeSet<String>,
}
impl Copy {
    fn take(&mut self, v: &Value) {
        assert_eq!(
            v["base_version"].as_u64(),
            Some(self.version),
            "one after another"
        );
        self.version = v["version"].as_u64().unwrap();
        for op in v["ops"].as_array().unwrap() {
            let id = op["item"]["id"].as_str().or(op["id"].as_str());
            let set = match op["coll"].as_str().unwrap() {
                "tasks" => &mut self.tasks,
                "cards" => &mut self.cards,
                _ => continue,
            };
            match op["op"].as_str().unwrap() {
                "remove" => set.remove(id.unwrap()),
                _ => set.insert(id.unwrap().into()),
            };
            if op["coll"] == "tasks" {
                match op["item"]["busy"] == true {
                    true => self.busy.insert(id.unwrap().into()),
                    false => self.busy.remove(id.unwrap()),
                };
            }
        }
    }
    fn of(w: &World) -> Copy {
        let s = w.core.ledger().snapshot();
        Copy {
            version: s.version,
            tasks: s.tasks.iter().map(|t| t.id.clone()).collect(),
            busy: s
                .tasks
                .iter()
                .filter(|t| t.busy)
                .map(|t| t.id.clone())
                .collect(),
            cards: s.cards.iter().map(|c| c.id.clone()).collect(),
        }
    }
    fn same(&self, o: &Copy) -> bool {
        (self.version, &self.tasks, &self.busy, &self.cards)
            == (o.version, &o.tasks, &o.busy, &o.cards)
    }
}

fn work(w: &mut World, n: usize, now: u64) {
    let (a, b) = (format!("w{}", n % 40), format!("w{}", (n + 1) % 40));
    w.core.with_ledger(now, |l| {
        l.turn_started(&a, now);
        l.turn_ended(&b, now);
    });
}

#[test]
fn lp9_nothing_piles_up_for_a_phone_that_is_away_and_it_gets_all_it_lacks_at_once() {
    // A phone in a pocket: 1,369 messages waiting, 6 MB, each sent again every 30 s.
    let mut w = big_known();
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "epoch": ""}),
        T0 + 1000,
    );
    let snap = w.got();
    for (id, ..) in &snap {
        w.ack(id, T0 + 1100);
    }
    let mut copy = Copy::of(&w);
    w.got();
    // An hour of work, the phone silent from the start.
    let (mut sent, mut at) = (0, T0 + 2000);
    for n in 0..1400 {
        at += 2500;
        work(&mut w, n, at);
        if n == 700 {
            w.card(5, "c_away", at);
            w.core.with_ledger(at, |l| l.answered_on_pc("c_seven", at));
        }
        for k in 0..5 {
            w.core.tick(at + k * 500);
        }
        sent += types(&w.got()).len();
    }
    assert!(sent < 600, "{sent} messages for a phone that is not there");
    let waits = serde_json::from_str::<Value>(&w.core.save()).unwrap()["outbox"]
        .as_array()
        .unwrap()
        .len();
    assert!(waits < 40, "{waits} wait for it");
    // Back, asking with the version it has: each thing once, as it is now.
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": copy.version, "epoch": "ep1", "reason": "connected"}), at + 5000);
    let got = w.got();
    assert!(
        types(&got).iter().all(|t| t == "ledger.patch"),
        "{:?}",
        types(&got)
    );
    assert!(got.len() <= 3, "{} messages", got.len());
    let to = json!(w.core.ledger().version());
    for (_, size, p) in &got {
        assert!(*size <= MAX_PAYLOAD);
        assert_eq!(p["to_version"], to, "each says where they end");
        copy.take(p);
    }
    assert!(copy.same(&Copy::of(&w)), "it has everything");
    assert!(copy.cards.contains("c_away") && !copy.cards.contains("c_seven"));
    // And is told of new things as before.
    work(&mut w, 3, at + 6000);
    let got = w.got();
    assert!(!got.is_empty());
    got.iter().for_each(|g| copy.take(&g.2));
    assert!(copy.same(&Copy::of(&w)));
}

#[test]
fn lp10_a_phone_whose_messages_were_lost_is_brought_up_to_date_without_asking() {
    let mut w = big_known();
    let mut copy = Copy::of(&w);
    w.got();
    // The computer's line to the relay was dead a while (nobody reconnected yet): three changes and
    // a minute and a half without an ack.
    for n in 0..3 {
        work(&mut w, n, T0 + 1000 + n as u64);
    }
    w.core.tick(T0 + 2000);
    w.core.tick(T0 + 90_000);
    work(&mut w, 9, T0 + 91_000);
    w.got();
    // The line is back: what it lacks goes out, once.
    w.core.reconnected(T0 + 100_000);
    let got = w.got();
    let patches: Vec<&Value> = got
        .iter()
        .map(|g| &g.2)
        .filter(|v| v["type"] == "ledger.patch")
        .collect();
    assert_eq!(patches.len(), 1);
    copy.take(patches[0]);
    assert!(copy.same(&Copy::of(&w)));
    for (id, ..) in &got {
        w.ack(id, T0 + 100_100);
    }
    // Away again; this time the phone is heard from (an answer, say) and does not ask.
    work(&mut w, 11, T0 + 110_000);
    w.core.tick(T0 + 111_000);
    w.core.tick(T0 + 200_000);
    work(&mut w, 12, T0 + 201_000);
    w.got();
    let had = copy.version;
    w.send(json!({"type": "log.request", "schema": 1}), T0 + 210_000);
    w.core.tick(T0 + 214_000);
    let got = w.got();
    let patches: Vec<&Value> = got
        .iter()
        .map(|g| &g.2)
        .filter(|v| v["type"] == "ledger.patch")
        .collect();
    assert_eq!(patches[0]["base_version"].as_u64(), Some(had));
    patches.iter().for_each(|p| copy.take(p));
    assert!(copy.same(&Copy::of(&w)));
}

#[test]
fn lp11_changes_go_together_but_a_card_at_once_and_before_what_speaks_of_them() {
    let mut w = big_known();
    w.core.run_lazily();
    let mut copy = Copy::of(&w);
    w.got();
    let at = T0 + 10_000;
    work(&mut w, 0, at);
    let first = w.got();
    assert_eq!(first.len(), 1, "the first at once");
    copy.take(&first[0].2);
    for n in 1..20 {
        work(&mut w, n, at + 10 * n as u64);
        w.core.tick(at + 10 * n as u64);
    }
    assert!(w.got().is_empty(), "the next ones wait for each other");
    w.core.tick(at + PATCH_GAP);
    let got = w.got();
    assert_eq!(types(&got), ["ledger.patch"], "one message for all");
    copy.take(&got[0].2);
    assert!(copy.same(&Copy::of(&w)));
    // A card does not wait.
    work(&mut w, 21, at + PATCH_GAP + 10);
    assert!(w.got().is_empty());
    w.card(6, "c_now", at + PATCH_GAP + 20);
    let got = w.got();
    copy.take(&got[0].2);
    assert!(copy.cards.contains("c_now"));
    // An answer to a request never gets there before the ledger it speaks of.
    work(&mut w, 22, at + PATCH_GAP + 30);
    w.send(
        json!({"type": "log.request", "schema": 1}),
        at + PATCH_GAP + 40,
    );
    assert_eq!(types(&w.got()), ["ledger.patch", "log"]);
}

#[test]
fn lp12_what_a_card_s_decision_was_made_from_goes_with_it() {
    // 1 MB of old commands, written out again with each new card.
    let mut w = big_known();
    for n in 0..30 {
        let id = format!("c_x{n}");
        w.card(n, &id, T0 + 1000 + n as u64);
        w.core
            .settled(&id, Settled::ToolStarted, T0 + 1100 + n as u64);
    }
    w.core.tick(T0 + 40_000);
    let s: Value = serde_json::from_str(&w.core.save()).unwrap();
    let kept = s["inputs"].as_object().unwrap();
    assert_eq!(
        kept.keys().collect::<Vec<_>>(),
        ["c_last", "c_onetwenty", "c_seven"],
        "only the cards still open"
    );
}

/// The phone draws its home page from the snapshot alone until the pages come (a phone just opened,
/// its own copy not read yet: nothing of its own to show meanwhile). Windows left open for days
/// came first and today's finished tasks were left to the pages, so "recent tasks" showed days-old
/// tasks for a few seconds. The ones that last began to work come right after what waits and what
/// is at work.
#[test]
fn lp9_the_snapshot_carries_the_tasks_that_last_worked() {
    let mut w = world();
    let day = 86_400_000u64;
    // 300 windows opened days ago and still open, never at work since.
    for n in 0..300 {
        w.window(n, T0 + n as u64);
    }
    // Today: 30 more, each worked a turn and went.
    let today = T0 + 5 * day;
    for n in 300..330 {
        let at = today + (n as u64 - 300) * 60_000;
        w.window(n, at);
        for (seq, kind) in [
            (
                1,
                EventKind::TurnStart {
                    turn_id: Some(format!("u{n}")),
                    agent: None,
                },
            ),
            (2, EventKind::SessionEnd { reason: None }),
        ] {
            w.core
                .events(
                    Events {
                        window: format!("w{n}"),
                        instance: format!("i{n}"),
                        events: vec![Event {
                            seq,
                            at: at + seq,
                            kind,
                        }],
                    },
                    at + seq,
                )
                .unwrap();
        }
    }
    w.got();
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "reason": "connected", "caps": ["parts"]}), today + day);
    let snap = w.got().remove(0).2;
    assert!(
        snap["more"].as_u64().unwrap_or(0) > 0,
        "too big for one message"
    );
    let have: BTreeSet<String> = ids(&snap, "tasks").into_iter().collect();
    // The twenty that last began to work are all in it.
    let latest: Vec<String> = (310..330)
        .map(|n| {
            w.core
                .ledger()
                .window(&format!("w{n}"))
                .unwrap()
                .task_id
                .clone()
        })
        .collect();
    for t in &latest {
        assert!(
            have.contains(t),
            "{t} is among the latest and not in the snapshot"
        );
    }
}

/// What still waits goes ahead of the whole ledger and of its pages, a few hundred bytes of ids
/// (2026-12-12: "needs you: allow" stayed on the phone's home page for a question over since the day
/// before, its task in a page the slow line had not brought yet).
#[test]
fn lp13_what_still_waits_goes_ahead_of_the_ledger() {
    let mut w = big();
    // Two windows begin a turn.
    for n in [40, 200] {
        w.core
            .events(
                Events {
                    window: format!("w{n}"),
                    instance: format!("i{n}"),
                    events: vec![Event {
                        seq: 1,
                        at: T0 + 500,
                        kind: EventKind::TurnStart {
                            turn_id: Some(format!("u{n}")),
                            agent: None,
                        },
                    }],
                },
                T0 + 500,
            )
            .unwrap();
    }
    w.got();
    let caps = json!(["parts", "waiting"]);
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "reason": "connected", "caps": caps}), T0 + 1000);
    let got = w.got();
    let kinds: Vec<&str> = got.iter().map(|g| g.2["type"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["ledger.waiting", "ledger.snapshot"]);
    let (_, size, still) = &got[0];
    assert!(*size < 2048, "small: sealed {size} bytes");
    assert_eq!(still["cards"], json!(["c_seven", "c_onetwenty", "c_last"]));
    assert_eq!(
        still["tasks"],
        json!([]),
        "none waits in a window of its own"
    );
    // Who is at work, whole, whether its task is in this message or in a page: a task not named
    // is done, and the phone stops calling it at work ("no response for 1 hour" on tasks long done).
    let snap = got[1].2.clone();
    let named: BTreeSet<&str> = still["busy"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t.as_str().unwrap())
        .collect();
    let busy: BTreeSet<&str> = snap["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["busy"] == true)
        .map(|t| t["id"].as_str().unwrap())
        .collect();
    assert_eq!(named.len(), 2);
    assert_eq!(named, busy);
    assert_eq!(
        (&still["epoch"], &still["version"]),
        (&snap["epoch"], &snap["version"])
    );
    // Before the pages too: the phone opened with half a ledger asks for these, not for a snapshot.
    w.send(json!({"type": "ledger.more.request", "schema": 1, "epoch": snap["epoch"], "version": snap["version"], "caps": caps}), T0 + 1100);
    let got = w.got();
    assert_eq!(got[0].2["type"], "ledger.waiting");
    assert!(got.len() > 2 && got[1..].iter().all(|g| g.2["type"] == "ledger.more"));
    // Nothing acknowledged, asked for anew: one of it waits, not one per question, and the
    // snapshot made after it does not take its place.
    w.send(
        json!({"type": "ledger.sync.request", "schema": 1, "have_version": -1, "caps": caps}),
        T0 + 1200,
    );
    w.got();
    w.core.reconnected(T0 + 2000);
    let kinds: Vec<String> = w
        .got()
        .iter()
        .map(|g| g.2["type"].as_str().unwrap().to_string())
        .collect();
    let n = |k: &str| kinds.iter().filter(|x| *x == k).count();
    assert_eq!(
        (n("ledger.waiting"), n("ledger.snapshot")),
        (1, 1),
        "{kinds:?}"
    );
}

/// A phone that has the version of now is told what still waits all the same: a card that got
/// into its copy after it was over is in no patch, and stayed on its home page for good
/// (2026-12-13). Told once, with nothing else; a phone behind is told before its patches.
#[test]
fn lp14_a_phone_up_to_date_is_told_what_still_waits() {
    let mut w = big();
    w.got();
    let caps = json!(["parts", "waiting"]);
    let v = w.core.ledger().version();
    let ask = |have: u64| json!({"type": "ledger.sync.request", "schema": 1, "have_version": have, "epoch": "ep1", "reason": "connected", "caps": caps});
    w.send(ask(v), T0 + 1000);
    let got = w.got();
    let kinds: Vec<&str> = got.iter().map(|g| g.2["type"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["ledger.waiting"]);
    assert_eq!(
        got[0].2["cards"],
        json!(["c_seven", "c_onetwenty", "c_last"])
    );
    assert_eq!(got[0].2["version"], json!(v));
    // An older phone, which would say "please update": nothing, as before.
    let mut w = big();
    w.got();
    w.send(json!({"type": "ledger.sync.request", "schema": 1, "have_version": v, "epoch": "ep1", "caps": ["parts"]}), T0 + 1000);
    assert!(w.got().is_empty());
}
