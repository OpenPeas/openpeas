//! Where a matter is kept (crate::ask, package C3a): the tables after C2's in the contacts'
//! migrations, an older ledger brought up to them with what it already holds folded, the folded
//! result a cache that can be made again, what is only mine, the tasks a matter became, what the
//! background runs cost.

use pocketpane_core::ask::{self, Run, TaskLink};
use pocketpane_core::clone::words::Lang;
use pocketpane_core::people::db::{Message, PeopleDb};
use pocketpane_core::store::PEOPLE_MIGRATIONS;
use pocketpane_core::usage::Tokens;
use serde_json::{Value, json};

const ME: &str = "a_aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB: &str = "a_bbbbbbbbbbbbbbbbbbbbbbbb";
const ASK: &str = "ask_fddbb3e1dfefc9f3ccf5dd21";

fn msg(from: &str, peer: &str, id: &str, ms: i64, plain: Value) -> Message {
    Message {
        from_account: from.into(),
        msg_id: id.into(),
        peer: peer.into(),
        dir: if from == ME { "out" } else { "in" }.into(),
        kind: "ask".into(),
        r#type: plain["type"].as_str().map(String::from),
        from_device: Some("d_b1b1b1b1b1b1b1b1b1b1b1b1".into()),
        server_ms: Some(ms),
        sent_at: Some("2026-12-10T14:14:07.120Z".into()),
        ask_id: plain["ask_id"].as_str().map(String::from),
        by: plain["by"].as_str().map(String::from),
        status: "ok".into(),
        plain: Some(plain),
        seq: Some(ms),
        got_ms: ms,
    }
}

fn brief() -> Value {
    json!({
        "type": "ask.brief", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z", "ask_id": ASK,
        "by": "human", "role": "sender", "seen_event_id": null, "title": "Export button", "one_line": "o",
        "want": "w", "decider": "sender", "origin_said": "…",
        "items": [{ "item_id": "it_1", "text": "The export button is visible on iPad in two columns", "level": "must" }],
    })
}

fn accept(seen: &str) -> Value {
    json!({ "type": "ask.accept", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z",
            "ask_id": ASK, "by": "human", "role": "taker", "seen_event_id": seen })
}

/// CC-426 for C3a: a ledger from C2 (steps 1 and 2, events already in it) gets the matter tables
/// when opened, and what it holds is folded; opening again changes nothing.
#[test]
fn an_older_ledger_gets_the_tables_and_folds_what_it_holds() {
    let dir = std::env::temp_dir().join(format!("pp-ask-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("core.sqlite");
    {
        let db = PeopleDb::open(&path).unwrap();
        db.insert_message(&msg(BOB, BOB, "m_000000000000000000000001", 1000, brief()))
            .unwrap();
    }
    {
        // As C2 left it: step 3 not there yet.
        let c = rusqlite::Connection::open(&path).unwrap();
        let later: Vec<String> = c
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table'
                 AND (name LIKE 'clone\\_%' ESCAPE '\\' OR name IN
                      ('asks', 'ask_runs', 'ask_task_links', 'ask_reads', 'task_people',
                       'people_reads', 'people_drafts', 'people_lists',
                       'ask_log', 'ask_log_state'))",
            )
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .flatten()
            .collect();
        for t in later {
            c.execute_batch(&format!("DROP TABLE {t}")).unwrap();
        }
        // Step 8's columns too (mac-contacts).
        c.execute_batch(
            "ALTER TABLE people_files DROP COLUMN peer; ALTER TABLE people_files DROP COLUMN state;",
        )
        .unwrap();
        c.execute_batch("DELETE FROM people_schema WHERE version > 2")
            .unwrap();
    }
    let db = PeopleDb::open(&path).unwrap();
    let c = rusqlite::Connection::open(&path).unwrap();
    let v: i64 = c
        .query_row("SELECT max(version) FROM people_schema", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v as usize, PEOPLE_MIGRATIONS.len());
    assert!(PEOPLE_MIGRATIONS.len() >= 3);
    // The brief that came before the upgrade: every matter folded once when the contacts start
    // (the node calls refold_all), then never again.
    assert!(ask::get(&db, ASK).is_none());
    assert_eq!(
        ask::refold_all(&db, ME, 2000).unwrap(),
        vec![ASK.to_string()]
    );
    assert!(ask::refold_all(&db, ME, 2000).unwrap().is_empty(), "once");
    let r = ask::get(&db, ASK).unwrap();
    assert_eq!(r.folded.state, Some(ask::State::Sent));
    assert_eq!(
        r.brief_device.as_deref(),
        Some("d_b1b1b1b1b1b1b1b1b1b1b1b1")
    );
    assert_eq!(
        (r.role.as_str(), r.sender.as_str(), r.taker.as_str()),
        ("taker", BOB, ME)
    );
    drop(db);
    let db = PeopleDb::open(&path).unwrap();
    assert_eq!(
        ask::get(&db, ASK).unwrap().folded.state,
        Some(ask::State::Sent)
    );
    let n: i64 = c
        .query_row("SELECT count(*) FROM people_schema", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, v, "each step once");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The folded result is a cache: folded again from the events, the same; an event before its brief
/// waits; a spin-off folded again with its parent; what is only mine stays across refolds.
#[test]
fn folded_again_from_what_is_kept() {
    let db = PeopleDb::memory().unwrap();
    // An accept before its brief came: nothing to fold yet.
    db.insert_message(&msg(
        ME,
        BOB,
        "m_000000000000000000000002",
        2000,
        accept("m_000000000000000000000001"),
    ))
    .unwrap();
    assert!(ask::refold(&db, ME, BOB, ASK, 2000).unwrap().is_none());
    db.insert_message(&msg(BOB, BOB, "m_000000000000000000000001", 1000, brief()))
        .unwrap();
    let r = ask::refold(&db, ME, BOB, ASK, 3000).unwrap().unwrap();
    assert_eq!(r.folded.state, Some(ask::State::Working));
    ask::set_local(&db, ASK, "done", json!(true), 3000).unwrap();
    assert_eq!(ask::get(&db, ASK).unwrap().shown_state(), Some("done"));
    let again = ask::refold(&db, ME, BOB, ASK, 4000).unwrap().unwrap();
    assert_eq!(again.folded, r.folded);
    assert_eq!(again.local["done"], true, "mine stays");
    ask::set_local(&db, ASK, "done", Value::Null, 4000).unwrap();
    assert_eq!(ask::get(&db, ASK).unwrap().shown_state(), Some("working"));
    // A message not yet taken by the server, or another person's with the same id, never counts.
    let mut sending = msg(
        ME,
        BOB,
        "m_000000000000000000000003",
        0,
        json!({
        "type": "ask.giveup", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z", "ask_id": ASK,
        "by": "human", "role": "taker", "seen_event_id": null }),
    );
    sending.server_ms = None;
    sending.status = "sending".into();
    db.insert_message(&sending).unwrap();
    let mut other = msg(
        "a_cccccccccccccccccccccccc",
        "a_cccccccccccccccccccccccc",
        "m_000000000000000000000004",
        2500,
        json!({
        "type": "ask.cancel", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z", "ask_id": ASK,
        "by": "human", "role": "sender", "seen_event_id": null }),
    );
    other.dir = "in".into();
    db.insert_message(&other).unwrap();
    let r = ask::refold(&db, ME, BOB, ASK, 5000).unwrap().unwrap();
    assert_eq!(r.folded.state, Some(ask::State::Working));
    assert_eq!(ask::list(&db, Some(BOB)).len(), 1);
    assert_eq!(ask::list(&db, Some("a_cccccccccccccccccccccccc")).len(), 0);
    assert_eq!(ask::list(&db, None).len(), 1);
}

/// The tasks a matter became (architecture 6.8) and what the background runs cost, per matter.
#[test]
fn task_links_and_costs() {
    let db = PeopleDb::memory().unwrap();
    db.insert_message(&msg(BOB, BOB, "m_000000000000000000000001", 1000, brief()))
        .unwrap();
    ask::refold(&db, ME, BOB, ASK, 1000).unwrap();
    assert!(ask::task_link(&db, ASK).is_none());
    let l = TaskLink {
        task_id: Some("t_1".into()),
        origin_task_id: Some("t_0".into()),
        project: Some("couchship".into()),
    };
    ask::set_task_link(&db, ASK, &l, 1000).unwrap();
    assert_eq!(ask::task_link(&db, ASK), Some(l));
    assert_eq!(ask::ask_of_task(&db, "t_1").as_deref(), Some(ASK));
    assert_eq!(ask::ask_of_task(&db, "t_9"), None);
    let run = |id: &str, cost: Option<f64>, at: i64| Run {
        run_id: id.into(),
        ask_id: Some(ASK.into()),
        peer: Some(BOB.into()),
        purpose: "said".into(),
        model: "claude-haiku-4-5-20251001".into(),
        outcome: "done".into(),
        tokens: Tokens {
            input: 1000,
            output: 100,
            cache_read: 10,
            cache_creation: 1,
        },
        cost_usd: cost,
        ms: 800,
        at_ms: at,
    };
    ask::record_run(&db, &run("r_000000000000000000000001", Some(0.00151), 1000)).unwrap();
    ask::record_run(&db, &run("r_000000000000000000000002", Some(0.00151), 2000)).unwrap();
    ask::record_run(&db, &run("r_000000000000000000000003", None, 3000)).unwrap();
    // The same run twice is kept once.
    ask::record_run(&db, &run("r_000000000000000000000003", None, 3000)).unwrap();
    let c = ask::cost_of(&db, ASK);
    assert_eq!(c.runs, 3);
    assert_eq!(c.tokens.input, 3000);
    assert_eq!(
        c.cost_usd, 0.003,
        "rounded to 4 places; a run without a price left out"
    );
    let p = ask::cost_plain(&db, ASK);
    assert_eq!(p["type"], "self.ask.cost");
    assert_eq!(p["tokens"]["cache_write"], 3);
    assert_eq!(ask::runs_since(&db, 2000).len(), 2);
}

// ================================================================ C3a returned by the dispatcher

use pocketpane_core::ask::{Judgement, Outcome, Pause, Said, Stop};
use pocketpane_core::people::db::Outgoing;
use pocketpane_core::quiet_ai::Trouble;

const MINE: &str = "d_c1c1c1c1c1c1c1c1c1c1c1c1";
const OTHER: &str = "d_c2c2c2c2c2c2c2c2c2c2c2c2";
const A2: &str = "ask_bbbbbbbbbbbbbbbbbbbbbbbb";
const CAROL: &str = "a_cccccccccccccccccccccccc";

fn mid(n: u64) -> String {
    format!("m_{n:024x}")
}

/// A message as C2 keeps it, from a given device.
fn ev(
    from: &str,
    peer: &str,
    id: &str,
    ms: i64,
    kind: &str,
    plain: Value,
    device: &str,
) -> Message {
    let mut m = msg(from, peer, id, ms, plain);
    m.kind = kind.into();
    m.from_device = Some(device.into());
    m
}

fn brief_of(ask_id: &str, title: &str) -> Value {
    let mut b = brief();
    b["ask_id"] = json!(ask_id);
    b["title"] = json!(title);
    b["items"] = json!([
        { "item_id": "it_1", "text": "The export button is visible on iPad in two columns", "level": "must" },
        { "item_id": "it_2", "text": "Exported file names carry the date", "level": "must" },
        { "item_id": "it_3", "text": "Keep old data for 30 days", "level": "nice" },
    ]);
    b
}

fn say(db: &PeopleDb, from: &str, id: &str, ms: i64, text: &str, on: Option<&str>) {
    let mut p = json!({ "type": "chat.say", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z",
                        "text": text, "by": "human" });
    if let Some(a) = on {
        p["context"] = json!({ "ask_id": a });
    }
    db.insert_message(&ev(from, BOB, id, ms, "chat", p, MINE))
        .unwrap();
}

/// Me sending Bob two matters: ASK from this computer, A2 from my other one.
fn two_matters() -> PeopleDb {
    let db = PeopleDb::memory().unwrap();
    db.insert_message(&ev(
        ME,
        BOB,
        &mid(1),
        1000,
        "ask",
        brief_of(ASK, "Export button"),
        MINE,
    ))
    .unwrap();
    db.insert_message(&ev(
        ME,
        BOB,
        &mid(2),
        1001,
        "ask",
        brief_of(A2, "Change the icon"),
        OTHER,
    ))
    .unwrap();
    ask::refold(&db, ME, BOB, ASK, 1100).unwrap().unwrap();
    ask::refold(&db, ME, BOB, A2, 1100).unwrap().unwrap();
    db
}

fn ids(v: &[Said]) -> Vec<String> {
    v.iter().map(|s| s.msg_id.clone()).collect()
}

/// Returned item 4: whether a sentence is read is decided in the query (the computer the matter
/// belongs to, which matter, words at all), so 60 that are not this computer's and 60 blank ones
/// never hide the one to read; the main conversation only while one matter is open; nothing while
/// one of my events for the matter is on its way.
#[test]
fn which_words_are_read() {
    let db = two_matters();
    for n in 0..60 {
        say(
            &db,
            ME,
            &mid(100 + n),
            2000 + n as i64,
            "Change item 1 too",
            Some(A2),
        );
    }
    for n in 0..60 {
        say(&db, ME, &mid(200 + n), 3000 + n as i64, "   ", Some(ASK));
    }
    say(
        &db,
        ME,
        &mid(500),
        5000,
        "Change item 3 to keep 7 days",
        Some(ASK),
    );
    say(&db, ME, &mid(501), 6000, "One more thing", None);
    // Bob's words are his clone's to read (he has a computer, or nothing is known of his).
    say(
        &db,
        BOB,
        &mid(502),
        6500,
        "Item 2 uses year-month-day",
        Some(ASK),
    );
    let here = ask::said_to_read(&db, ME, MINE);
    assert_eq!(
        ids(&here),
        vec![mid(500)],
        "two open: the main conversation not read"
    );
    assert_eq!(here[0].open.len(), 1);
    assert_eq!(here[0].open[0].ask_id, ASK);
    assert_eq!(
        ask::said_to_read(&db, ME, OTHER).len(),
        50,
        "A2's, on the other computer"
    );
    // A2 cancelled: the main conversation's words are read for the one left.
    db.insert_message(&ev(
        ME,
        BOB,
        &mid(3),
        7000,
        "ask",
        json!({ "type": "ask.cancel", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z",
                "ask_id": A2, "by": "human", "role": "sender", "seen_event_id": mid(2) }),
        OTHER,
    ))
    .unwrap();
    ask::refold(&db, ME, BOB, A2, 7100).unwrap();
    assert_eq!(
        ids(&ask::said_to_read(&db, ME, MINE)),
        vec![mid(500), mid(501)]
    );
    assert!(ask::said_to_read(&db, ME, OTHER).is_empty());
    // One of my events for ASK still on its way: not read until the server took it and it is
    // folded (read against the new version then).
    db.queue(&Outgoing {
        msg_id: mid(4),
        to_account: BOB.into(),
        kind: "ask".into(),
        plain: json!({ "type": "ask.progress", "ask_id": ASK, "by": "human", "role": "sender" })
            .to_string(),
        push_class: "people_event".into(),
        blob_ids: vec![],
        only_device: None,
        dev_seq: None,
        tries: 0,
        next_ms: 7000,
        last_error: None,
        created_ms: 7000,
    })
    .unwrap();
    assert!(ask::sending(&db, BOB, ASK));
    assert!(ask::said_to_read(&db, ME, MINE).is_empty());
    db.unqueue(&mid(4)).unwrap();
    assert_eq!(ask::said_to_read(&db, ME, MINE).len(), 2);
    // A claim moves it: the computer that claimed it reads, the one that sent the brief no more.
    ask::set_claimed(&db, ASK, OTHER, 7200).unwrap();
    assert!(ask::said_to_read(&db, ME, MINE).is_empty());
    assert_eq!(ask::said_to_read(&db, ME, OTHER).len(), 2);
}

/// The dispatcher's ruling: the other person has no computer that reads (no `pc` with `ask/1` in
/// their list), so mine reads their words too and writes the version for them (`source_account`).
#[test]
fn the_other_persons_words_when_they_have_no_computer() {
    let db = two_matters();
    say(
        &db,
        BOB,
        &mid(600),
        5000,
        "Item 2 uses year-month-day",
        Some(ASK),
    );
    assert!(
        ask::said_to_read(&db, ME, MINE).is_empty(),
        "no list: his own"
    );
    let pin = pocketpane_crypto::people::Pin {
        account_sign_pub: "AAAA".into(),
        version: 1,
        verified: false,
    };
    let list = |kind: &str| {
        json!({ "type": "device_list", "account_id": BOB, "devices": [
            { "device_id": "d_b0b0b0b0b0b0b0b0b0b0b0b0", "kind": "phone", "caps": ["people/1", "ask/1"] },
            { "device_id": "d_b9b9b9b9b9b9b9b9b9b9b9b9", "kind": kind, "caps": ["people/1", "ask/1"] },
        ]})
    };
    db.set_device_list(BOB, &list("phone"), &pin, 5000).unwrap();
    let got = ask::said_to_read(&db, ME, MINE);
    assert_eq!(ids(&got), vec![mid(600)]);
    let s = &got[0];
    assert!(s.theirs());
    assert_eq!(s.from_account, BOB);
    let p = ask::said_prompt(s, "Li Qin");
    assert!(
        p.contains("<from_them from=\"Li Qin\">Item 2 uses year-month-day</from_them>"),
        "{p}"
    );
    let mut items = s.open[0].folded.items.clone();
    items[1]["text"] = json!("Exported file names carry year-month-day");
    let j = ask::parse_judgement(
        &json!({ "result": "revise", "ask_id": ASK, "items": items }),
        s,
        Lang::En,
    )
    .unwrap();
    let Outcome::Revise { plain, .. } = ask::outcome(s, &j, Lang::En) else {
        panic!("a revise");
    };
    assert_eq!(plain["source_account"], BOB);
    assert_eq!(plain["source_msg_id"], mid(600));
    assert_eq!(
        (plain["by"].as_str(), plain["on_behalf_of"].as_str()),
        (Some("clone"), Some("human"))
    );
    let r = ask::read_plain(s, Some(ASK), "none", None, None);
    assert_eq!(r["from_account"], BOB);
    // He has a computer that reads: his own clone reads his words.
    db.set_device_list(BOB, &list("pc"), &pin, 5100).unwrap();
    assert!(ask::said_to_read(&db, ME, MINE).is_empty());
}

fn said_on(db: &PeopleDb, text: &str) -> Said {
    say(db, ME, &mid(700), 5000, text, Some(ASK));
    ask::said_to_read(db, ME, MINE).remove(0)
}

/// Returned item 5: what the model gives back is checked before anything is sent. A list with items
/// missing is a question "Remove item N?"; a wrong type, an id twice, a level that is neither:
/// not read; a level left out keeps the old one; only the narrow list of columns; asked for
/// something outside the matter: a line under the sentence, nothing changed (CC-212).
#[test]
fn what_the_clone_answers_is_checked() {
    let db = two_matters();
    let s = said_on(&db, "Change item 3 to keep 7 days");
    let old = s.open[0].folded.items.clone();
    let mut it3 = old[2].clone();
    it3["text"] = json!("Keep old data for 7 days");
    // Only the changed item: two would go.
    let only = json!({ "result": "revise", "ask_id": ASK, "items": [it3] });
    assert_eq!(
        ask::parse_judgement(&only, &s, Lang::En),
        Some(Judgement::Unsure {
            question: "Remove item 1, 2?".into()
        })
    );
    let full = |fields: Value| {
        let mut items = old.clone();
        items[2] = it3.clone();
        json!({ "result": "revise", "ask_id": ASK, "items": items, "fields": fields })
    };
    // Wrong types: nothing.
    for bad in [
        json!({ "due_at": 5 }),
        json!({ "due_at": "next week" }),
        json!({ "fixed": "keep the interface" }),
        json!({ "fixed": [1] }),
        json!({ "one_line": "" }),
    ] {
        assert_eq!(
            ask::parse_judgement(&full(bad.clone()), &s, Lang::En),
            None,
            "{bad}"
        );
    }
    assert_eq!(
        ask::parse_judgement(
            &json!({ "result": "revise", "items": [], "fields": [] }),
            &s,
            Lang::En
        ),
        None
    );
    // An id twice; a level that is neither.
    let mut twice = old.clone();
    twice.push(json!({ "item_id": "it_1", "text": "another one", "level": "must" }));
    assert_eq!(
        ask::parse_judgement(&json!({ "result": "revise", "items": twice }), &s, Lang::En),
        None
    );
    let mut lvl = old.clone();
    lvl[0]["level"] = json!("urgent");
    assert_eq!(
        ask::parse_judgement(&json!({ "result": "revise", "items": lvl }), &s, Lang::En),
        None
    );
    // A level left out keeps the old one; columns outside the narrow list are left out.
    let mut no_level = old.clone();
    no_level[2] = json!({ "item_id": "it_3", "text": "Keep old data for 7 days" });
    let j = ask::parse_judgement(
        &json!({ "result": "revise", "items": no_level, "fields": {
            "title": "New name", "decider": "taker", "origin_said": "x", "project_hint": "y",
            "attachments": [], "careful": "leave the old interface alone", "due_at": "2026-12-20T10:00:00Z" } }),
        &s,
        Lang::En,
    )
    .unwrap();
    let Judgement::Revise { items, fields, .. } = &j else {
        panic!("a revise: {j:?}");
    };
    assert_eq!(items[2]["level"], "nice");
    assert_eq!(
        fields.keys().cloned().collect::<Vec<_>>(),
        vec!["careful".to_string(), "due_at".to_string()]
    );
    let Outcome::Revise { plain, .. } = ask::outcome(&s, &j, Lang::En) else {
        panic!("a revise");
    };
    assert!(plain.get("title").is_none() && plain.get("decider").is_none());
    assert!(plain.get("source_account").is_none(), "my own words");
    // Outside the matter.
    let j = ask::parse_judgement(&json!({ "result": "outside" }), &s, Lang::En).unwrap();
    assert_eq!(j, Judgement::Outside);
    assert_eq!(
        ask::outcome(&s, &j, Lang::En),
        Outcome::Outside {
            note: "This isn’t part of “Export button”, so nothing was changed".into()
        }
    );
}

/// Returned item 6: a matter's id belongs to the person it came with; another contact sending
/// events with the same id writes nothing over it (kept in the security log).
#[test]
fn a_matter_id_belongs_to_one_person() {
    let db = two_matters();
    ask::set_local(&db, ASK, "read", json!(true), 1200).unwrap();
    let mut forged = brief_of(ASK, "My own name");
    forged["items"] = json!([{ "item_id": "it_1", "text": "x", "level": "must" }]);
    db.insert_message(&ev(
        CAROL,
        CAROL,
        &mid(800),
        1500,
        "ask",
        forged,
        "d_d1d1d1d1d1d1d1d1d1d1d1d1",
    ))
    .unwrap();
    assert!(ask::refold(&db, ME, CAROL, ASK, 1600).unwrap().is_none());
    let r = ask::get(&db, ASK).unwrap();
    assert_eq!(r.peer, BOB);
    assert_eq!(r.folded.title(), Some("Export button"));
    assert_eq!(r.local["read"], true, "my marks stay with Bob's");
    assert!(ask::list(&db, Some(CAROL)).is_empty());
    assert!(
        db.security_log()
            .iter()
            .any(|l| l.1 == "ask_id_of_another_person" && l.2.as_deref() == Some(CAROL))
    );
    // Bob's own matter still folds.
    assert!(ask::refold(&db, ME, BOB, ASK, 1700).unwrap().is_some());
}

/// A mark from another of my devices that came before the matter ("Ignore", a claim) is kept and put
/// on it when it comes.
#[test]
fn marks_that_come_before_the_matter() {
    let db = PeopleDb::memory().unwrap();
    ask::take_ignore(
        &db,
        &json!({ "type": "self.ask.ignore", "ask_id": ASK, "ignored": true }),
        900,
    )
    .unwrap();
    ask::set_claimed(&db, ASK, OTHER, 900).unwrap();
    assert!(ask::get(&db, ASK).is_none());
    db.insert_message(&msg(BOB, BOB, &mid(1), 1000, brief()))
        .unwrap();
    let r = ask::refold(&db, ME, BOB, ASK, 1100).unwrap().unwrap();
    assert_eq!(r.shown_state(), Some("ignored"));
    assert_eq!(r.local["claimed_by"], OTHER);
    // Folded again: nothing applied twice, still there.
    let r = ask::refold(&db, ME, BOB, ASK, 1200).unwrap().unwrap();
    assert_eq!(r.local["ignored"], true);
}

/// Returned item 2 (the ledger's half): a sentence is marked as being read before it goes to the
/// AI; one left marked by a computer that stopped halfway is read again after a while, unless a
/// revise after it was already written (that would be a second version). Another computer of mine
/// that read it (`self.ask.read`) makes it read here too.
#[test]
fn being_read_and_read_elsewhere() {
    let db = two_matters();
    let s = said_on(&db, "Change item 3 to keep 7 days");
    assert!(ask::mark_reading(&db, &s, ASK, 6000).unwrap());
    assert!(!ask::mark_reading(&db, &s, ASK, 6000).unwrap(), "not twice");
    assert!(ask::said_to_read(&db, ME, MINE).is_empty());
    assert_eq!(ask::clear_stale_reads(&db, ME, 6000 + 60_000).unwrap(), 0);
    assert_eq!(
        ask::clear_stale_reads(&db, ME, 6000 + ask::STALE_READING_MS + 1).unwrap(),
        1
    );
    assert_eq!(ask::said_to_read(&db, ME, MINE).len(), 1);
    // Marked, and the revise after it written: never read again.
    assert!(ask::mark_reading(&db, &s, ASK, 7000).unwrap());
    db.insert_message(&ev(
        ME,
        BOB,
        &mid(900),
        7100,
        "ask",
        json!({ "type": "ask.revise", "ask_id": ASK, "by": "clone", "role": "sender",
                "on_behalf_of": "human", "source_msg_id": s.msg_id, "seen_event_id": mid(1),
                "items": [], "changes": [] }),
        MINE,
    ))
    .unwrap();
    assert_eq!(
        ask::clear_stale_reads(&db, ME, 7000 + ask::STALE_READING_MS + 1).unwrap(),
        0
    );
    // Read on my other computer: taken as read here.
    let db = two_matters();
    let s = said_on(&db, "Change item 3 to keep 7 days");
    ask::take_read(
        &db,
        ME,
        &json!({ "type": "self.ask.read", "peer": BOB, "msg_id": s.msg_id, "result": "none",
                 "ask_id": ASK }),
        6000,
    )
    .unwrap();
    assert!(ask::said_to_read(&db, ME, MINE).is_empty());
    assert_eq!(ask::read_of(&db, ME, &s.msg_id).unwrap().0, "none");
}

/// The reader between rounds: out of quota, my devices get the card once and nothing runs until
/// the reset; the quota back and used up again is a new card; busy and a ledger that cannot be
/// written wait a while without a card.
#[test]
fn the_reader_waits_and_tells_once() {
    let mut p = Pause::default();
    let t0 = 1_796_900_000_000i64;
    let q = |at: &str| {
        Err::<usize, Stop>(Stop::Ai(Trouble::Quota {
            resets_at: Some(at.into()),
        }))
    };
    let card = p
        .after(&q("2026-12-10T22:00:00Z"), t0, 480, Lang::En)
        .unwrap();
    assert_eq!(card["type"], "self.ask.ai");
    assert_eq!(card["outcome"], "quota");
    let until = p.until.unwrap();
    assert!(p.waiting(until - 1) && !p.waiting(until));
    // Still out at the reset (the same time): no second card.
    assert!(
        p.after(&q("2026-12-10T22:00:00Z"), until, 480, Lang::En)
            .is_none()
    );
    // A new time: a new card.
    assert!(
        p.after(&q("2026-12-11T03:00:00Z"), until, 480, Lang::En)
            .is_some()
    );
    // Back, a round worked, used up again with the same words: a new card.
    assert!(p.after(&Ok(1), until + 1, 480, Lang::En).is_none());
    assert_eq!(p.until, None);
    assert!(
        p.after(&q("2026-12-11T03:00:00Z"), until + 2, 480, Lang::En)
            .is_some()
    );
    // Busy: a minute, no card.
    let mut p = Pause::default();
    assert!(
        p.after(&Err(Stop::Ai(Trouble::Busy)), t0, 0, Lang::En)
            .is_none()
    );
    assert_eq!(p.until, Some(t0 + 60_000));
    // The ledger: waits longer each time, no card.
    let mut p = Pause::default();
    assert!(
        p.after(&Err(Stop::Ledger("disk full".into())), t0, 0, Lang::En)
            .is_none()
    );
    assert_eq!(p.until, Some(t0 + 60_000));
    p.after(&Err(Stop::Ledger("disk full".into())), t0, 0, Lang::En);
    assert_eq!(p.until, Some(t0 + 120_000));
}

/// A doubt about the other person's words is asked to me, in the words the page gives.
#[test]
fn a_question_about_their_words_is_mine() {
    assert_eq!(
        ask::question_for_owner("Remove item 1, 2?", "Li Qin", Lang::En),
        "Remove item 1, 2, as Li Qin said?"
    );
    assert_eq!(
        ask::question_for_owner("Keep 7 days, as Li Qin said?", "Li Qin", Lang::En),
        "Keep 7 days, as Li Qin said?"
    );
    assert_eq!(
        ask::question_for_owner("Change it to 7 days?", "Li Qin", Lang::En),
        "Change it as Li Qin said? Change it to 7 days?"
    );
    // A Chinese question already asked as theirs is not wrapped again.
    assert_eq!(
        ask::question_for_owner("要不要照李琴的话改成留 7 天？", "王五", Lang::Zh), // zh-ok
        "要不要照李琴的话改成留 7 天？"                                             // zh-ok
    );
    // The Chinese wording for a removal.
    assert_eq!(
        ask::question_for_owner("要删掉第 1、2 条吗？", "李琴", Lang::Zh), // zh-ok
        "要不要照李琴的话删掉第 1、2 条？"                                 // zh-ok
    );
    assert!(ask::SAID_SYSTEM.contains("as {contact} said?"));
}
