//! Engine-level points that had no test — the Mac's B4 actions and their `results` (B4), the away
//! timer across a restart, the secret-file names (C23), the `daily.batch` field checks, the
//! operation log's 300 / retention / clearing (`log`), a headless run's usage counted (the defaults),
//! version compare and the daily switch off by default. Helpers copied from
//! tests/launch_engine2.rs.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::FromPhone;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const H: u64 = 3_600_000;
const DAY: u64 = 86_400_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-lre-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}");
}

/// A project folder that declares `npm test` and has a lock file, committed in git on main.
fn project() -> Tmp {
    let t = Tmp::new("proj");
    std::fs::write(
        t.0.join("package.json"),
        r#"{"scripts":{"test":"node --test","build":"tsc"}}"#,
    )
    .unwrap();
    std::fs::write(t.0.join("package-lock.json"), "{}").unwrap();
    git(&t.0, &["init", "-q"]);
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "one"]);
    t
}

fn pc() -> Me {
    Me {
        id: PC.into(),
        agree_priv: [7; 32],
    }
}

fn phone() -> Me {
    Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    }
}

fn phones() -> Vec<Peer> {
    vec![Peer {
        id: PHONE.into(),
        agree_pub: phone().agree_pub(),
    }]
}

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    n: u32,
}

fn world() -> World {
    World {
        core: Engine::new(pc(), phones(), "ep1", T0),
        phone: phone(),
        pc_pub: pc().agree_pub(),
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
    fn all(&mut self) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .collect()
    }
    fn got(&mut self, kind: &str) -> Vec<Value> {
        self.all()
            .into_iter()
            .filter(|v| v["type"] == kind)
            .collect()
    }
    fn hello_by(&mut self, window: &str, cwd: &Path, started_by: Option<&str>, now: u64) -> String {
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
                started_by: started_by.map(String::from),
                session_started_ms: None,
            },
            Some("main".into()),
            now,
        );
        self.core
            .project_seen(&cwd.to_string_lossy(), true, true, now);
        self.task_of(window)
    }
    fn hello(&mut self, window: &str, cwd: &Path) -> String {
        self.hello_by(window, cwd, None, T0)
    }
    fn task_of(&self, window: &str) -> String {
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
    fn close(&mut self, window: &str, seq: u64, now: u64) {
        self.events(
            window,
            vec![(seq, EventKind::SessionEnd { reason: None })],
            now,
        );
    }
    fn ask(&mut self, window: &str, command: &str, now: u64) -> Option<Value> {
        self.n += 1;
        let id = format!("k{}", self.n);
        let r = self
            .core
            .card(
                CardRequest {
                    window: window.into(),
                    instance: "i1".into(),
                    card_id: id.clone(),
                    tool: "Bash".into(),
                    input: json!({ "command": command }),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
            .unwrap();
        assert_eq!(r, CardRoute::Ask);
        match self.core.decision(&id, now) {
            Decision::Decided { decision } => Some(decision),
            Decision::Waiting => None,
            Decision::Pass => panic!("passed"),
        }
    }
    fn task(&self, id: &str) -> Value {
        let snap = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        snap["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id)
            .cloned()
            .unwrap_or_else(|| panic!("no task {id}"))
    }
    fn ui(&mut self, body: Value, now: u64) -> String {
        let m = FromPhone::read(body).unwrap();
        self.core.ui_act(m, now)
    }
}

fn result_for<'a>(results: &'a [Value], id: &str) -> Option<&'a Value> {
    results.iter().find(|r| r["req_msg_id"] == id)
}

// ------------------------------------------------------------ B4 actions from the Mac

/// B4: the Mac's `say` with `resume: true` to a closed window brings it back the way the phone's
/// does (`claude --bg --resume` with its session).
#[test]
fn lre1_say_with_resume_from_the_mac_brings_the_window_back() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.close("s1", 1, T0 + 10);
    w.all();
    w.ui(
        json!({ "type": "task.say", "task_id": task, "text": "carry on", "resume": true }),
        T0 + 20,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "no resume launch from the Mac's say");
    assert_eq!(l[0].request.resume.as_deref(), Some("s1"));
    assert_eq!(l[0].request.text, "carry on");
    // The phones are told the task is at work again while it is brought back (counted as running
    // from the moment the words are taken), but never the result of the Mac's own request.
    let out = w.all();
    assert!(
        out.iter()
            .all(|v| !v["type"].as_str().unwrap_or("").ends_with(".result")),
        "the Mac's own request is not sent to the phones: {out:?}"
    );
}

/// B4: `fork` and `verify` from the Mac go the phones' way and their results land in the UI's
/// `results`, keyed by the request's `msg_id`.
#[test]
fn lre2_fork_and_verify_from_the_mac_answer_in_results() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let v = w.ui(
        json!({ "type": "task.verify", "task_id": task, "undo": false }),
        T0 + 10,
    );
    let r = w.core.ui_results(T0 + 11);
    let got = result_for(&r, &v).unwrap_or_else(|| panic!("no verify result: {r:?}"));
    assert_eq!(got["type"], "task.verify.result", "{got}");
    let f = w.ui(
        json!({ "type": "task.fork", "task_id": task, "text": "start another" }),
        T0 + 20,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "a fork is a launch");
    assert!(l[0].request.fork, "{:?}", l[0].request);
    w.core
        .launched(&l[0], Err("no claude".into()), None, T0 + 21);
    let r = w.core.ui_results(T0 + 22);
    assert!(
        r.iter()
            .any(|x| x["req_msg_id"] == f.as_str() || x["fork_msg_id"] == f.as_str()),
        "no result for the Mac's fork: {r:?}"
    );
}

/// B4 `results`: those within one minute, at most 40.
#[test]
fn lre3_results_are_the_last_minute_and_at_most_40() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let mut ids = vec![];
    for i in 0..45 {
        let tier = if i % 2 == 0 { "auto" } else { "ask" };
        ids.push(w.ui(
            json!({ "type": "task.tier", "task_id": task, "tier": tier }),
            T0 + 100 + i,
        ));
    }
    let r = w.core.ui_results(T0 + 200);
    assert_eq!(r.len(), 40, "{}", r.len());
    assert!(result_for(&r, &ids[44]).is_some(), "the newest is kept");
    assert!(result_for(&r, &ids[0]).is_none(), "the oldest went first");
    assert!(
        w.core.ui_results(T0 + 100 + 44 + 60_000).is_empty(),
        "older than a minute"
    );
}

// ------------------------------------------------------------ away timer across a restart

/// Changed 2026-12-05 (the regular automatic tier has no time away any more): the automatic tier set from a phone (an
/// older one still sending `away_hours`) survives a restart and stays on hours later; nothing sends
/// it back to asking by itself.
#[test]
fn lre4_the_automatic_tier_survives_a_restart_with_no_time_away() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 2 }),
        T0 + 1,
    );
    assert_eq!(w.got("task.tier.result")[0]["outcome"], "applied");
    assert_eq!(
        w.ask("s1", "npm test", T0 + 10),
        Some(json!({"behavior": "allow"}))
    );
    let saved = w.core.save();
    // The computer slept through the end of the timer, then the core started again.
    w.core = Engine::load(pc(), phones(), &saved).unwrap();
    assert_eq!(w.task(&task)["tier"], "auto", "the tier is kept");
    w.core.tick(T0 + 2 * H + 60_000);
    assert_eq!(w.task(&task)["tier"], "auto", "{}", w.task(&task));
    assert!(w.task(&task)["away_until"].is_null());
    w.hello_by("s1", &t.0, None, T0 + 2 * H + 61_000);
    assert_eq!(
        w.ask("s1", "npm test", T0 + 2 * H + 62_000),
        Some(json!({"behavior": "allow"})),
        "still let through"
    );
}

// ------------------------------------------------------------ secret files

/// C23: `*.key`、`*.p12`、`id_rsa*`、`.netrc`、`credentials*`、`secrets.*` only by name.
#[test]
fn lre5_the_secret_file_names_of_the_protocol() {
    use pocketpane_core::diffread::is_sensitive;
    let mut missed = vec![];
    for p in [
        "certs/server.key",
        "ios/dist.p12",
        "id_rsa",
        "id_rsa.pub",
        "home/.netrc",
        "credentials",
        "credentials.json",
        "aws/credentials.csv",
        "config/credentials.yml",
        "secrets.json",
        "secrets.yaml",
        "config/secrets.env",
        "secrets.txt",
    ] {
        if !is_sensitive(p) {
            missed.push(p);
        }
    }
    assert!(
        missed.is_empty(),
        "shown with their content, the protocol says name only: {missed:?}"
    );
    for p in ["src/keyboard.ts", "docs/secrets-guide.md", "README.md"] {
        assert!(!is_sensitive(p), "{p}");
    }
}

// ------------------------------------------------------------ daily.batch field checks

fn day(ms: u64) -> String {
    pocketpane_ledger::iso(ms)[..10].to_string()
}

fn good_item() -> Value {
    json!({ "item_id": format!("s_{}_01", day(T0)), "stable_key": "k1", "rank": 1,
        "title": "Look at the checkout retry", "detail": "Start by opening /checkout", "action_kind": "look_only",
        "requires_human": false,
        "basis": [{ "text": "The checkout retry shipped early this morning", "verified": true }],
        "task_ref": { "branch": "feature/checkout-retry" } })
}

fn good_batch(item: Value) -> Value {
    json!({ "type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": day(T0),
        "revision": 1, "created_at": "2026-11-10T07:00:00Z", "status": "ok",
        "valid_until": pocketpane_ledger::iso(T0 + 12 * H),
        "source": { "generated_at": "2026-11-10T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "partial" },
        "suggestions": [item], "revisit": [] })
}

/// The batch is not sent, or this item is not in what goes to the phones.
fn kept_out(batch: Value) -> bool {
    let mut w = world();
    match w.core.daily_batch(batch, T0) {
        Err(_) => true,
        Ok(()) => w
            .core
            .daily()
            .for_phone()
            .and_then(|b| b.get("suggestions").cloned())
            .and_then(|s| s.as_array().cloned())
            .is_none_or(|s| s.is_empty()),
    }
}

/// 5.3 required fields and lengths, 12 (wrong format: the computer's check fails, nothing is sent): a good batch goes out; each bad one is
/// not sent (or the bad item is left out).
#[test]
fn lre6_daily_batch_fields_are_checked() {
    assert!(
        !kept_out(good_batch(good_item())),
        "the good batch went out"
    );
    // The batch itself: refused outright.
    let mut whole: Vec<(&str, Value)> = vec![];
    for k in ["status", "valid_until", "source", "revisit"] {
        let mut b = good_batch(good_item());
        b.as_object_mut().unwrap().remove(k);
        whole.push((k, b));
    }
    let mut b = good_batch(good_item());
    b["status"] = json!("skipped");
    b["suggestions"] = json!([]);
    whole.push(("skipped without notice", b));
    let mut b = good_batch(good_item());
    b["status"] = json!("great");
    whole.push(("status not ok/none/skipped", b));
    let mut through: Vec<&str> = whole
        .into_iter()
        .filter(|(_, b)| world().core.daily_batch(b.clone(), T0).is_ok())
        .map(|(n, _)| n)
        .collect();
    // One item: the batch refused, or that item left out.
    let mut bad: Vec<(&str, Value)> = vec![];
    for k in [
        "item_id",
        "stable_key",
        "rank",
        "title",
        "action_kind",
        "requires_human",
    ] {
        let mut i = good_item();
        i.as_object_mut().unwrap().remove(k);
        bad.push((k, good_batch(i)));
    }
    let mut i = good_item();
    i["item_id"] = json!("whatever-7");
    bad.push(("item_id not s_{day}_{n}", good_batch(i)));
    let mut i = good_item();
    i["title"] = json!("x".repeat(81));
    bad.push(("title over 80", good_batch(i)));
    let mut i = good_item();
    i["why"] = json!("x".repeat(121));
    bad.push(("why over 120", good_batch(i)));
    let mut i = good_item();
    i["detail"] = json!("x".repeat(401));
    bad.push(("detail over 400", good_batch(i)));
    let mut i = good_item();
    i["action_kind"] = json!("run_it_now");
    bad.push(("action_kind not one of three", good_batch(i)));
    let mut i = good_item();
    i["task_ref"] = json!({});
    bad.push(("task_ref without branch or window", good_batch(i)));
    through.extend(
        bad.into_iter()
            .filter(|(_, b)| !kept_out(b.clone()))
            .map(|(n, _)| n),
    );
    assert!(through.is_empty(), "sent to the phones anyway: {through:?}");
}

// ------------------------------------------------------------ operation log

fn log_item(at: u64, n: usize) -> pocketpane_core::record::LogItem {
    pocketpane_core::record::LogItem {
        at,
        kind: "say".into(),
        device: PHONE.into(),
        task_id: Some("t1".into()),
        task_name: Some("main".into()),
        text: Some(format!("Sentence {n}")),
        input: None,
        about: None,
        who: None,
        say: None,
    }
}

/// `log`: newest first, at most 300; the work records'
/// retention days and clear-all also cover the operation log.
#[test]
fn lre7_the_operation_log_300_days_kept_and_cleared() {
    let mut r = pocketpane_core::record::Record::default();
    for n in 0..310 {
        r.add(log_item(T0 + n as u64, n));
    }
    let items = r.items();
    assert_eq!(items.len(), 300);
    assert_eq!(items[0]["text"], "Sentence 309", "newest first");
    // Kept 7 days: an 8-day-old one goes.
    let mut r = pocketpane_core::record::Record::default();
    r.add(log_item(T0, 1));
    r.add(log_item(T0 + 7 * DAY, 2));
    r.prune(T0 + 8 * DAY, 7, &day(T0 + 8 * DAY));
    let texts: Vec<Value> = r.items().iter().map(|i| i["text"].clone()).collect();
    assert_eq!(texts, vec![json!("Sentence 2")]);
    r.clear();
    assert!(r.items().is_empty());
    // Through the engine: a phone's say is logged; clearing the work records clears the log.
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.say", "task_id": task, "text": "run the tests" }),
        T0 + 5,
    );
    assert!(!w.core.log_items().is_empty(), "the say is in the log");
    w.core.clear_records();
    assert!(
        w.core.log_items().is_empty(),
        "clear-all clears the log too"
    );
    // And the days kept: changed to 7, a 10-day-old record goes.
    w.send(
        json!({ "type": "task.say", "task_id": task, "text": "run again" }),
        T0 + 6,
    );
    w.core.set_prefs(|p| p.retention_days = 7);
    w.core.prune_records(T0 + 10 * DAY);
    assert!(w.core.log_items().is_empty(), "{:?}", w.core.log_items());
}

// ------------------------------------------------------------ usage of a headless run

/// Default: scheduled runs count in the totals, cloud sessions do not (yet): a run with nobody at the prompt (`started_by:
/// bg`, as `claude -p` and scheduled tasks are) is counted in the usage like any window. Cloud
/// sessions never reach this computer's plugin, so nothing of theirs can be counted (no input for
/// them in the core).
#[test]
fn lre8_a_headless_runs_usage_is_counted() {
    let t = project();
    let mut w = world();
    w.hello_by("bg1", &t.0, Some("bg"), T0);
    let ev: Events = serde_json::from_value(json!({"window": "bg1", "instance": "i1", "events": [
        {"seq": 1, "at": T0 + 1, "kind": "usage", "model": "claude-haiku-4-5", "input_tokens": 1000,
         "output_tokens": 10, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}
    ]}))
    .unwrap();
    w.core.events(ev, T0 + 1).unwrap();
    let r = w.core.usage_report(
        &pocketpane_core::usage::Ask {
            range: "day".into(),
            task_id: None,
        },
        T0 + 2,
    );
    assert_eq!(r["total"]["tok"]["in"], 1000, "{r}");
}

// ------------------------------------------------------------ versions, daily default

/// 1.10 is newer than 1.9.
#[test]
fn lre9_versions_compare_by_numbers() {
    assert!(version_newer("1.10.0", "1.9.0"));
    assert!(!version_newer("1.9.0", "1.10.0"));
    assert!(version_newer("2.0.0", "1.99.99"));
    assert!(!version_newer("1.2.3", "1.2.3"));
}

/// Daily suggestions `setDaily`: on for a new install (it was off before); an install from before keeps what
/// it had (off).
#[test]
fn lre10_daily_suggestions_are_on_for_a_new_install() {
    assert!(pocketpane_core::prefs::Prefs::default().daily);
    assert!(world().core.prefs().daily);
    assert!(!pocketpane_core::prefs::Prefs::saved_before().daily);
}

// ------------------------------------------------------------ attachFile naming

/// B4 `attachFile`: copied into `.phone-inbox/`, named the same way as files from the phone: the same file put in twice
/// keeps the first and gets a second name; the window is told to only look.
#[test]
fn lre11_a_file_from_the_mac_twice_does_not_overwrite() {
    use pocketpane_core::inbox::{copy_in, tell_window_local};
    let t = Tmp::new("attach");
    let proj = t.0.join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    let f = t.0.join("shot.png");
    std::fs::write(&f, b"one").unwrap();
    let (a, _) = copy_in(&proj, &f).unwrap();
    std::fs::write(&f, b"two").unwrap();
    let (b, size) = copy_in(&proj, &f).unwrap();
    assert_ne!(a, b);
    assert!(
        a.starts_with(".phone-inbox/") && b.starts_with(".phone-inbox/"),
        "{a} {b}"
    );
    assert_eq!(std::fs::read(proj.join(&a)).unwrap(), b"one");
    assert_eq!(std::fs::read(proj.join(&b)).unwrap(), b"two");
    let text = tell_window_local(&b, size);
    assert!(
        text.contains(&b) && text.contains("do not change it"),
        "{text}"
    );
}
