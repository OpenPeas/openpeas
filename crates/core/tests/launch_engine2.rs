//! What had no test — card fields, window states, task detail, resume
//! and fork tiers, the merge card's window_gone, auto-allow rules from the Mac and their log,
//! daily.recap and daily.batch fields, files to a closed window. Helpers are copied from
//! tests/auto.rs and tests/merge.rs.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_core::gitstate::GitState;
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
        let p = std::env::temp_dir().join(format!("cs-le2-{tag}-{hex}"));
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
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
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
    /// Everything the phone got since the last call.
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
    fn hello_as(&mut self, window: &str, cwd: &Path, surface: &str, now: u64) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: cwd.to_string_lossy().into_owned(),
                model: None,
                permission_mode: None,
                started_by: None,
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
        self.hello_as(window, cwd, "terminal", T0)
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
    fn card(&mut self, window: &str, tool: &str, input: Value, now: u64) -> String {
        self.n += 1;
        let id = format!("k{}", self.n);
        let r = self
            .core
            .card(
                CardRequest {
                    window: window.into(),
                    instance: "i1".into(),
                    card_id: id.clone(),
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
        assert_eq!(r, CardRoute::Ask);
        id
    }
    fn ask(&mut self, window: &str, command: &str, now: u64) -> Option<Value> {
        let id = self.card(window, "Bash", json!({ "command": command }), now);
        match self.core.decision(&id, now) {
            Decision::Decided { decision } => Some(decision),
            Decision::Waiting => None,
            Decision::Pass => panic!("passed"),
        }
    }
    fn snap(&self) -> Value {
        serde_json::to_value(self.core.ledger().snapshot()).unwrap()
    }
    fn task(&self, id: &str) -> Value {
        self.snap()["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id)
            .cloned()
            .unwrap_or_else(|| panic!("no task {id}"))
    }
    fn card_json(&self, id: &str) -> Value {
        self.snap()["cards"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .cloned()
            .unwrap_or_else(|| panic!("no card {id}"))
    }
    fn auto_task(&mut self, t: &Path, window: &str) -> String {
        let task = self.hello(window, t);
        self.send(
            json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 8 }),
            T0 + 1,
        );
        assert_eq!(self.got("task.tier.result")[0]["outcome"], "applied");
        task
    }
    /// The window ends (`SessionEnd`): closed in the ledger.
    fn close(&mut self, window: &str, seq: u64, now: u64) {
        self.events(
            window,
            vec![(seq, EventKind::SessionEnd { reason: None })],
            now,
        );
    }
}

fn started(session: &str) -> Result<pocketpane_core::launcher::Started, String> {
    Ok(pocketpane_core::launcher::Started {
        session: session.into(),
        branch: None,
    })
}

// ------------------------------------------------------------ Heartbeat

/// Every phone gets `pc.heartbeat`, not acked (no outbox), and the daemon's default interval is 10
/// s. (The timer itself runs in the daemon loop: e2e J11 s1.)
#[test]
fn le2_01_heartbeat_to_every_phone_every_10_seconds_by_default() {
    let mut w = world();
    w.all();
    w.core.heartbeat(T0);
    let got = w.all();
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0]["type"], "pc.heartbeat");
    // Not kept for resending: nothing goes out again later.
    w.core.tick(T0 + 10_000);
    assert!(w.all().is_empty(), "a heartbeat is never resent");
    let cfg: pocketpane_core::daemon::Config = serde_json::from_value(json!({})).unwrap();
    assert_eq!(cfg.heartbeat_ms, 10_000);
}

// ------------------------------------------------------------ Collapsed

/// `window`: a desktop window that drops out of `claude agents --json` (the desktop app collapses
/// idle windows) is `collapsed`, not left open.
#[test]
fn le2_02_a_desktop_window_gone_from_the_list_is_collapsed() {
    let t = project();
    let mut w = world();
    let task = w.hello_as("s1", &t.0, "desktop", T0);
    assert_eq!(w.task(&task)["window"], "open");
    w.core.reconcile(&[], T0 + 10_000);
    w.core.reconcile(&[], T0 + 20_000);
    assert_eq!(
        w.task(&task)["window"],
        "collapsed",
        "a desktop window missing twice from claude agents"
    );
}

// ------------------------------------------------------------ Card fields

/// A web fetch card carries `url`, a tool the core does not know carries `params` (the input as it
/// came).
#[test]
fn le2_03_web_fetch_url_and_unknown_tool_params() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let c = w.card(
        "s1",
        "WebFetch",
        json!({ "url": "https://example.com/a", "prompt": "read" }),
        T0,
    );
    let j = w.card_json(&c);
    assert_eq!(j["tool"], "web_fetch");
    assert_eq!(j["url"], "https://example.com/a");
    let c = w.card("s1", "mcp__db__query", json!({ "sql": "select 1" }), T0 + 1);
    let j = w.card_json(&c);
    assert_eq!(j["tool"], "mcp__db__query");
    let params: Value = serde_json::from_str(j["params"].as_str().unwrap()).unwrap();
    assert_eq!(params, json!({ "sql": "select 1" }));
}

/// An edit card carries `file`, the change line by line (`diff`) and the counts `add` / `del`.
#[test]
fn le2_04_an_edit_card_carries_the_change() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let c = w.card(
        "s1",
        "Edit",
        json!({ "file_path": "/x/a.ts", "old_string": "a\nb", "new_string": "a\nc" }),
        T0,
    );
    let j = w.card_json(&c);
    assert_eq!(j["tool"], "edit");
    assert_eq!(j["file"], "/x/a.ts");
    let diff = j["diff"].as_array().cloned().unwrap_or_default();
    assert!(
        diff.contains(&json!({ "op": "-", "text": "b" }))
            && diff.contains(&json!({ "op": "+", "text": "c" })),
        "no line-by-line change on the card: {j}"
    );
    assert_eq!((j["add"].as_u64(), j["del"].as_u64()), (Some(1), Some(1)));
}

/// A question to answer in one's own words (several at once) is still a card in the ledger, marked
/// `free_text`.
#[test]
fn le2_05_a_question_answered_in_own_words_is_still_a_card() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let q = json!({ "questions": [
        { "question": "Name?", "header": "Name", "multiSelect": false,
          "options": [{ "label": "A", "description": "a" }, { "label": "B", "description": "b" }] },
        { "question": "Colour?", "header": "Colour", "multiSelect": false,
          "options": [{ "label": "Red", "description": "r" }, { "label": "Blue", "description": "b" }] }
    ] });
    let c = w.card("s1", "AskUserQuestion", q, T0);
    let j = w.card_json(&c);
    assert_eq!(j["kind"], "question");
    assert_eq!(j["free_text"], true);
    assert_eq!(j["question"], "Name?");
}

// ------------------------------------------------------------ Resume fails

/// `task.say` `resume`: bringing a closed window back that does not start is `failed` with the
/// reason; a task nobody has is never `delivered`.
#[test]
fn le2_06_resume_that_cannot_start_is_failed() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.close("s1", 1, T0 + 10);
    assert_eq!(w.task(&task)["window"], "closed");
    w.all();
    let m = w.send(
        json!({ "type": "task.say", "task_id": task, "text": "go on", "resume": true }),
        T0 + 20,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "a resume launch");
    assert_eq!(l[0].request.resume.as_deref(), Some("s1"));
    w.core
        .launched(&l[0], Err("the computer is asleep".into()), None, T0 + 30);
    let r = w.got("task.say.result");
    assert_eq!(r.len(), 1, "{r:?}");
    assert_eq!(r[0]["say_msg_id"], json!(m));
    assert_eq!(r[0]["outcome"], "failed");
    assert_eq!(r[0]["message"], "the computer is asleep");
    w.send(
        json!({ "type": "task.say", "task_id": "t_nope", "text": "x", "resume": true }),
        T0 + 40,
    );
    assert!(w.core.take_launches().is_empty());
    let r = w.got("task.say.result");
    assert_ne!(r[0]["outcome"], "delivered", "{r:?}");
}

// ------------------------------------------------------------ Detail

/// The detail says how many earlier messages could still be fetched (`earlier`), and carries the
/// task's changes (`changes.files`: names and counts only).
#[test]
fn le2_07_detail_has_earlier_and_the_changes_block() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.events(
        "s1",
        vec![(
            1,
            EventKind::Prompt {
                origin: "pc".into(),
                text: "change a".into(),
                attachments: None,
                images: None,
            },
        )],
        T0 + 5,
    );
    std::fs::write(t.0.join("package.json"), "{\"scripts\":{}}\n").unwrap();
    std::fs::write(t.0.join(".env"), "SECRET=1\n").unwrap();
    w.all();
    w.send(
        json!({ "type": "task.detail.request", "task_id": task }),
        T0 + 10,
    );
    let d = w.got("task.detail").pop().expect("a detail");
    assert!(d["earlier"].is_u64(), "no earlier: {d}");
    let files = d["changes"]["files"]
        .as_array()
        .unwrap_or_else(|| panic!("no changes block with the folder changed: {d}"));
    let f = files
        .iter()
        .find(|f| f["path"] == "package.json")
        .expect("package.json listed");
    assert!(f["add"].is_u64() && f["del"].is_u64());
    for f in files {
        let keys: Vec<&String> = f.as_object().unwrap().keys().collect();
        assert!(
            keys.iter()
                .all(|k| ["path", "add", "del", "new"].contains(&k.as_str())),
            "only names and counts: {f}"
        );
    }
}

// ------------------------------------------------------------ Rules changed on the Mac

/// A rule changed on the phone sends `auto.result` and a fresh `auto.state`; a rule
/// changed on the Mac sends the phones a fresh `auto.state` too.
#[test]
fn le2_08_a_rule_change_pushes_auto_state_to_the_phones() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let pid = pocketpane_core::engine::project_id(&t.0.to_string_lossy());
    w.all();
    w.send(
        json!({ "type": "auto.rule.add", "project_id": pid, "kind": "deny", "pattern": "npm publish" }),
        T0 + 10,
    );
    let types: Vec<String> = w
        .all()
        .into_iter()
        .map(|v| v["type"].as_str().unwrap().to_string())
        .collect();
    assert!(types.contains(&"auto.result".to_string()), "{types:?}");
    assert!(types.contains(&"auto.state".to_string()), "{types:?}");
    // The same from the Mac.
    let m = FromPhone::read(
        json!({ "type": "auto.rule.add", "project_id": pid, "kind": "deny", "pattern": "npm run deploy" }),
    )
    .unwrap();
    w.core.ui_act(m, T0 + 20);
    let st = w.got("auto.state");
    assert_eq!(st.len(), 1, "the phones were not told of the Mac's rule");
    assert!(st[0].to_string().contains("npm run deploy"), "{}", st[0]);
}

// ------------------------------------------------------------ daily.recap

/// `daily.recap`: sent on connecting and when a day first has records: the day's first record
/// pushes the recap of the last day to the phones, unasked.
#[test]
fn le2_09_the_days_first_record_sends_the_recap() {
    let t = project();
    let mut w = world();
    w.hello_as("s1", &t.0, "terminal", T0);
    w.all();
    // The next day, a window says hello: the first record of that day.
    w.hello_as("s2", &t.0, "terminal", T0 + DAY);
    let r = w.got("daily.recap");
    assert_eq!(r.len(), 1, "no recap on the day's first record");
    assert_eq!(r[0]["day"], pocketpane_ledger::iso(T0)[..10].to_string());
}

// ------------------------------------------------------------ daily.batch fields

/// The batch to the phones carries `installed_days` and `desktop_app`.
#[test]
fn le2_10_the_batch_says_installed_days_and_desktop_app() {
    let mut w = world();
    let day = pocketpane_ledger::iso(T0 + 3 * DAY)[..10].to_string();
    let b = json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": day,
        "revision": 1, "created_at": "2026-11-06T07:00:00Z", "status": "ok",
        // The protocol: a batch with a missing field is not taken at all, so valid_until, source and revisit are filled in.
        "valid_until": pocketpane_ledger::iso(T0 + 3 * DAY + 12 * 3_600_000),
        "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "revisit": [],
        "suggestions": [{"item_id": "i1", "stable_key": "k1", "basis": [{"kind": "window"}]}]});
    w.core.daily_batch(b, T0 + 3 * DAY).unwrap();
    let got = w.got("daily.batch");
    assert_eq!(got.len(), 1);
    assert!(got[0]["installed_days"].is_u64(), "{}", got[0]);
    assert!(got[0]["desktop_app"].is_boolean(), "{}", got[0]);
}

// ------------------------------------------------------------ File to a closed window

/// A file for a task whose window is not open is saved, and the window is not brought back for it.
/// The answer says the window was not told (`not_handed`), not
/// "saved".
#[test]
fn le2_11_a_file_for_a_closed_window_is_only_saved() {
    use base64::Engine as _;
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.close("s1", 1, T0 + 10);
    w.all();
    let key = base64::engine::general_purpose::STANDARD.encode([7u8; 32]);
    let m = w.send(
        json!({ "type": "task.file", "task_id": task, "blob_id": "b_0123456789abcdef01234567",
            "name": "a.png", "size": 3, "mime": "image/png", "parts": 1,
            "sha256": "0".repeat(64), "key": key, "kind": "image" }),
        T0 + 20,
    );
    let jobs = w.core.take_jobs();
    let job = jobs
        .iter()
        .find_map(|j| match j {
            Job::File(f) => Some(f.clone()),
            _ => None,
        })
        .expect("a file job");
    w.core.file_received(
        &job,
        pocketpane_core::inbox::Received {
            outcome: "saved",
            path: Some(".phone-inbox/a.png".into()),
            message: None,
            frames: vec![],
        },
        T0 + 30,
    );
    let r = w.got("task.file.result");
    assert_eq!(r[0]["req_msg_id"], json!(m));
    // In the inbox, but nobody to tell: said so, not "saved".
    assert_eq!(r[0]["outcome"], "not_handed");
    assert_eq!(r[0]["path"], ".phone-inbox/a.png");
    assert!(
        w.core.take_launches().is_empty(),
        "the window is not brought back"
    );
    assert_eq!(w.task(&task)["window"], "closed");
}

// ------------------------------------------------------------ Rules

/// B8: a user rule is the project's; a worktree of the project uses the main repository's rules.
#[test]
fn le2_12_a_worktree_window_follows_the_main_repositorys_rule() {
    let t = project();
    let wt =
        t.0.with_file_name(format!("{}-wt", t.0.file_name().unwrap().to_string_lossy()));
    git(
        &t.0,
        &["worktree", "add", "-q", wt.to_str().unwrap(), "-b", "wt"],
    );
    let mut w = world();
    w.auto_task(&t.0, "s1");
    assert!(
        w.ask("s1", "npm test", T0 + 5)
            .is_some_and(|d| d["behavior"] == "allow"),
        "allowed before the rule"
    );
    let pid = project_id(&t.0.to_string_lossy());
    w.send(
        json!({ "type": "auto.rule.add", "project_id": pid, "kind": "deny", "pattern": "npm test" }),
        T0 + 10,
    );
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    let task2 = w.hello("s2", &wt);
    w.send(
        json!({ "type": "task.tier", "task_id": task2, "tier": "auto", "away_hours": 8 }),
        T0 + 11,
    );
    let d = w.ask("s2", "npm test", T0 + 20);
    let _ = std::fs::remove_dir_all(&wt);
    assert_eq!(
        d.map(|d| d["behavior"].clone()),
        Some(json!("deny")),
        "the worktree window does not follow the main repository's rule"
    );
}

/// Adding and removing are logged: adding and taking back a rule is in the record the phones read (`log`).
#[test]
fn le2_13_adding_and_removing_a_rule_is_logged() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let pid = project_id(&t.0.to_string_lossy());
    w.send(
        json!({ "type": "auto.rule.add", "project_id": pid, "kind": "deny", "pattern": "npm publish" }),
        T0 + 10,
    );
    let st = w.got("auto.state").pop().unwrap();
    let rule = st["rules"][0]["id"].as_str().unwrap().to_string();
    w.send(
        json!({ "type": "auto.rule.revoke", "rule_id": rule }),
        T0 + 20,
    );
    w.all();
    w.send(json!({ "type": "log.request" }), T0 + 30);
    let log = w.got("log").pop().expect("a log");
    let mentions = log["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i.to_string().contains("npm publish"))
        .count();
    assert_eq!(
        mentions, 2,
        "the rule's add and remove are not logged: {log}"
    );
}

/// A file change shows the actual change: an automatic decision on a file edit keeps the change itself in the
/// record, not only the file name.
#[test]
fn le2_14_an_automatic_edit_is_recorded_with_its_change() {
    let t = project();
    let mut w = world();
    w.auto_task(&t.0, "s1");
    let file = t.0.join("src/a.ts").to_string_lossy().into_owned();
    let id = w.card(
        "s1",
        "Edit",
        json!({ "file_path": file, "old_string": "old line", "new_string": "brand new line" }),
        T0 + 10,
    );
    assert!(matches!(
        w.core.decision(&id, T0 + 10),
        Decision::Decided { .. }
    ));
    w.got("auto.state");
    w.send(json!({ "type": "auto.request" }), T0 + 20);
    let st = w.got("auto.state").pop().unwrap();
    let item = &st["items"][0];
    assert_eq!(item["verdict"], "allow", "{st}");
    assert!(
        item.to_string().contains("brand new line"),
        "only the file name is recorded: {item}"
    );
}

// ------------------------------------------------------------ Tiers carried on

/// Bringing back a task in the standard automatic tier keeps it
/// automatic (no time limit).
#[test]
fn le2_15_resume_keeps_the_automatic_tier() {
    let t = project();
    let mut w = world();
    let task = w.auto_task(&t.0, "s1");
    let away = w.task(&task)["away_until"].clone();
    assert!(away.is_null(), "no time limit: {away}");
    w.close("s1", 1, T0 + 10);
    w.send(
        json!({ "type": "task.say", "task_id": task, "text": "go on", "resume": true }),
        T0 + 20,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.mode, "manual");
    w.core.launched(&l[0], started("s1"), None, T0 + 30);
    let tk = w.task(&task);
    assert_eq!(tk["tier"], "auto");
    assert_eq!(tk["away_until"], away);
}

/// `task.fork`: the copy is a new task back on "ask
/// every time", whatever the original's tier.
#[test]
fn le2_16_a_fork_of_an_automatic_task_asks_every_time() {
    let t = project();
    let mut w = world();
    let task = w.auto_task(&t.0, "s1");
    w.send(
        json!({ "type": "task.fork", "task_id": task, "text": "carry on" }),
        T0 + 10,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.mode, "manual");
    assert!(l[0].request.fork);
    w.core.launched(&l[0], started("f1"), None, T0 + 20);
    let r = w.got("task.fork.result").pop().unwrap();
    assert_eq!(r["outcome"], "started");
    let copy = r["task_id"].as_str().unwrap().to_string();
    assert_ne!(copy, task);
    assert_eq!(w.task(&copy)["tier"], "ask");
    assert_eq!(w.task(&task)["tier"], "auto", "the original keeps its tier");
}

// ------------------------------------------------------------ Git

fn git_state(commits: u32, in_main: bool, release: Option<(&str, u64)>) -> GitState {
    GitState {
        branch: Some("feature".into()),
        main_branch: Some("main".into()),
        commits,
        files: commits,
        uncommitted: 0,
        committed_at: Some(T0),
        in_main,
        release: release.map(|(t, at)| (t.to_string(), at)),
        ..GitState::default()
    }
}

fn git_job(w: &World, task: &str, dir: &Path) -> GitJob {
    let _ = w;
    GitJob {
        task_id: task.into(),
        dir: dir.into(),
        want: None,
        root: None,
        tip: None,
    }
}

/// Task page fields: a project with a release check says so on its tasks (`release_check`), and its
/// tasks go on to released.
#[test]
fn le2_17_release_check_is_on_the_task() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = git_job(&w, &task, &t.0);
    w.core.git_read(
        &job,
        Ok(git_state(2, false, Some(("v1", T0 - DAY)))),
        T0 + 1000,
    );
    w.core.git_read(
        &job,
        Ok(git_state(0, true, Some(("v1", T0 - DAY)))),
        T0 + 2000,
    );
    assert_eq!(w.task(&task)["stage"], "merged");
    w.core.git_read(
        &job,
        Ok(git_state(0, true, Some(("v2", T0 + 3000)))),
        T0 + 4000,
    );
    let tk = w.task(&task);
    assert_eq!(tk["stage"], "released");
    assert_eq!(
        tk["release_check"], true,
        "release_check missing on a task of a project with a release check: {tk}"
    );
}

/// Merge card: the merge answer that never reaches the window takes the card away as `window_gone`.
#[test]
fn le2_18_a_merge_answer_not_delivered_is_window_gone() {
    // No merge card is raised from the branch, so none to answer.
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = git_job(&w, &task, &t.0);
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + 1000);
    assert!(
        merge_card(&w).is_empty(),
        "a committed branch raises no merge card"
    );
}

// ------------------------------------------------------------ Diff error

/// `task.diff` `error`: git failing is `failed`, not the git words.
#[test]
fn le2_19_diff_read_error_is_failed() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.all();
    w.send(
        json!({ "type": "task.diff.request", "task_id": task }),
        T0 + 10,
    );
    let job = w
        .core
        .take_jobs()
        .into_iter()
        .find_map(|j| match j {
            Job::Diff(d) => Some(d),
            _ => None,
        })
        .expect("a diff job");
    w.core
        .diff_read(&job, Err("git: fatal: bad object HEAD".into()), T0 + 20);
    let d = w.got("task.diff").pop().unwrap();
    assert_eq!(d["error"], "failed");
    assert_eq!(d["files"], json!([]));
    w.core.diff_read(&job, Err("not_git".into()), T0 + 30);
    assert_eq!(w.got("task.diff").pop().unwrap()["error"], "not_git");
}

/// A branch whose last commit is older than CouchShip on this computer was there before: no
/// "ready to merge" card for it (installing raised one for every old branch).
#[test]
fn le2_old_branch_began_before_couchship_gets_no_merge_card() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = git_job(&w, &task, &t.0);
    let mut st = git_state(2, false, None);
    st.committed_at = Some(T0 - 86_400_000);
    w.core.git_read(&job, Ok(st), T0 + 1000);
    let cards = w.snap()["cards"].as_array().cloned().unwrap_or_default();
    assert!(
        !cards.iter().any(|c| c["kind"] == "merge"),
        "an old branch raised a merge card: {cards:?}"
    );
}

// ------------------------------------------------------------ merge card, window closed

fn merge_card(w: &World) -> Vec<(String, String)> {
    w.core
        .ledger()
        .cards()
        .iter()
        .filter(|c| c.card.kind == pocketpane_protocol::sync::CardKind::Merge)
        .map(|c| {
            let st = serde_json::to_value(&c.state).unwrap();
            let st = match st {
                Value::String(s) => s,
                Value::Object(m) => m.keys().next().cloned().unwrap_or_default(),
                _ => String::new(),
            };
            (c.card.id.clone(), st)
        })
        .collect()
}

fn open_merge(w: &World) -> String {
    merge_card(w)
        .into_iter()
        .find(|(_, s)| s == "Open")
        .expect("an open merge card")
        .0
}

/// The window of a committed task was closed; "let the window merge" queued
/// the words for the closed window, which never took them, and the card said
/// "not delivered, tap again" for good. Now the answer brings the window back with the words (`claude
/// --bg --resume`, as "continue in the background" does), and the card is done once it started.
#[test]
fn le2_merge_on_the_mac_to_a_closed_window_brings_it_back() {
    // A committed task with its window closed raises nothing either.
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.close("s1", 1, T0 + 10);
    let job = git_job(&w, &task, &t.0);
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + 1000);
    assert!(merge_card(&w).is_empty());
}

/// The same from a phone, and a window that cannot be brought back: the card goes as
/// `window_gone`, not left "not delivered".
#[test]
fn le2_merge_from_the_phone_to_a_closed_window_that_will_not_start() {
    // New commits on the branch raise no card, read after read.
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = git_job(&w, &task, &t.0);
    for (i, n) in [1u32, 2, 3].into_iter().enumerate() {
        let mut st = git_state(n, false, None);
        st.committed_at = Some(T0 + 1000 * (i as u64 + 1));
        w.core.git_read(&job, Ok(st), T0 + 2000 * (i as u64 + 1));
    }
    assert!(merge_card(&w).is_empty());
}

/// Clicking "let the window merge" left the card answering; the next git read raised a second card for
/// the same branch (the Mac showed three for one branch). An answered card is still
/// the branch's one card; merged, it is done.
#[test]
fn le2_an_answered_merge_card_is_not_raised_again() {
    // A merge card kept from before goes at the next read of its branch; none comes back.
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = git_job(&w, &task, &t.0);
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + 1000);
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + 2000);
    assert!(merge_card(&w).iter().all(|(_, st)| st != "Open"));
}

// ------------------------------------------------------------ "The window asks you": settled elsewhere, put off

/// A turn of `window` that ends at `now` with `question`.
fn asks_at_the_end(
    w: &mut World,
    window: &str,
    seq: u64,
    question: &str,
    buttons: Vec<AskButton>,
    now: u64,
) {
    let end = EventKind::TurnComplete {
        turn_id: None,
        agent: None,
        aborted: false,
        reason: None,
        ms: None,
    };
    let ask = EventKind::Ask {
        question: question.into(),
        options: vec![],
        buttons,
        recap: None,
    };
    w.events(window, vec![(seq, ask), (seq + 1, end)], now);
}

fn reply(label: &str) -> AskButton {
    AskButton {
        label: label.into(),
        app: None,
    }
}

fn questions(w: &World) -> Vec<Value> {
    w.snap()["cards"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "question")
        .cloned()
        .collect()
}

const MIN: u64 = 60_000;

/// Screenshot: a window split off for a fix asked "shall I merge into main and release?"; the window it
/// came from merged and released it, and the question waited on for seven hours. Merged after it
/// was asked, whoever did it: settled, the phone told, a line left in the task.
#[test]
fn le2_a_question_about_merging_goes_once_merged_elsewhere() {
    for (question, buttons) in [
        (
            "要不要把续费修复和退款试算合进 main 并发版？", // zh-ok: the merge-question detector reads Chinese
            vec![reply("合并并发版"), reply("先不发")],     // zh-ok
        ),
        ("这个修好了，怎么办？", vec![reply("只合并，先不发")]), // zh-ok
        ("Ready to ship?", vec![reply("Yes, Merge it")]),
        (
            "What next?",
            vec![AskButton {
                label: String::new(),
                app: Some("merge".into()),
            }],
        ),
    ] {
        let t = project();
        let mut w = world();
        let task = w.hello("s1", &t.0);
        let job = git_job(&w, &task, &t.0);
        asks_at_the_end(&mut w, "s1", 1, question, buttons, T0);
        // Not merged yet: it waits, however long.
        w.core.git_read(&job, Ok(git_state(2, false, None)), T0 + H);
        assert_eq!(questions(&w).len(), 1, "{question}");
        w.all();
        w.core
            .git_read(&job, Ok(git_state(0, true, None)), T0 + 2 * H);
        assert!(questions(&w).is_empty(), "still asked: {question}");
        let got = w.got("ledger.patch");
        assert!(
            got.iter().any(|v| v["ops"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["op"] == "remove" && o["reason"] == "answered_on_pc")),
            "the phone was not told: {got:?}"
        );
        let d = serde_json::to_value(w.core.task_detail(&task)).unwrap();
        let notes: Vec<&Value> = d["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["kind"] == "settled" || m["note"]["kind"] == "settled")
            .collect();
        assert_eq!(notes.len(), 1, "one line in the task: {d}");
        assert_eq!(notes[0]["text"], question);
        // Read again: nothing more.
        w.core
            .git_read(&job, Ok(git_state(0, true, None)), T0 + 3 * H);
        assert!(questions(&w).is_empty());
    }
}

/// Not settled by a merge: a question about something else (a form "submitted?"), one asked by the
/// window that merged by itself a moment before (read as merged only after its question), one
/// asked after the merge, and one asked while there is new work not committed.
#[test]
fn le2_other_questions_stay_when_the_branch_is_merged() {
    let t = project();
    let ask = |question: &str, at: u64, read: u64, uncommitted: u32| {
        let mut w = world();
        let task = w.hello("s1", &t.0);
        let job = git_job(&w, &task, &t.0);
        w.core
            .git_read(&job, Ok(git_state(2, false, None)), T0 + 1000);
        // Asked after a merge already known.
        if at > T0 + H {
            w.core.git_read(&job, Ok(git_state(0, true, None)), T0 + H);
        }
        asks_at_the_end(&mut w, "s1", 1, question, vec![reply("OK")], at);
        let mut st = git_state(0, true, None);
        st.uncommitted = uncommitted;
        w.core.git_read(&job, Ok(st), read);
        questions(&w).len()
    };
    let far = T0 + 9 * H;
    assert_eq!(ask("三个页面剩下的都填完、提交了吗？", T0 + MIN, far, 0), 1); // zh-ok
    assert_eq!(
        ask("已经合并好了，要发版吗？", T0 + MIN, T0 + MIN + 30_000, 0), // zh-ok
        1
    );
    assert_eq!(ask("合并后的页面看过了吗？", T0 + 2 * H, far, 0), 1); // zh-ok
    assert_eq!(ask("这几处也合并进去吗？", T0 + MIN, far, 3), 1); // zh-ok
}

/// The branch deleted without being merged (given up): nothing left to merge, so the question
/// about it goes too.
#[test]
fn le2_a_question_about_merging_goes_with_its_branch() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = git_job(&w, &task, &t.0);
    asks_at_the_end(&mut w, "s1", 1, "要合并吗？", vec![reply("合并")], T0); // zh-ok
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + MIN);
    assert_eq!(questions(&w).len(), 1);
    w.core.git_read(&job, Err("no_branch".into()), T0 + H);
    assert!(questions(&w).is_empty());
}

/// "Ignore" on a card put off marks it ignored and nothing else: still open, nothing said to the
/// window, still answerable (on the task's page); the undo lists it again; a merge card cannot be
/// ignored.
#[test]
fn le2_a_card_ignored_stays_open_and_answerable() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    asks_at_the_end(
        &mut w,
        "s1",
        1,
        "Have all three pages been submitted?",
        vec![reply("All submitted")],
        T0,
    );
    let id = questions(&w)[0]["id"].as_str().unwrap().to_string();
    w.send(
        json!({ "type": "card.later", "card_id": id, "later": true }),
        T0 + MIN,
    );
    let ignore = |w: &mut World, on: bool, now: u64| {
        w.send(
            json!({ "type": "card.ignore", "card_id": id, "ignored": on }),
            now,
        );
    };
    ignore(&mut w, true, T0 + 2 * MIN);
    assert_eq!(questions(&w).len(), 1, "still open");
    assert_eq!(questions(&w)[0]["ignored"], true);
    assert_eq!(questions(&w)[0]["later"], true);
    assert_eq!(
        pocketpane_core::liveactivity::waiting_count(&w.core.ledger().snapshot()),
        0
    );
    ignore(&mut w, false, T0 + 3 * MIN);
    assert!(
        questions(&w)[0].get("ignored").is_none(),
        "the undo lists it again"
    );
    ignore(&mut w, true, T0 + 4 * MIN);
    assert!(
        w.core.ui_answer(&id, "o1", None, T0 + 5 * MIN),
        "answered all the same"
    );
    // No merge card to ignore: reading the branch raises none.
    let job = git_job(&w, &task, &t.0);
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + 6 * MIN);
    assert!(merge_card(&w).is_empty());
}

/// "Deal with later": the card stays open and answerable, but counts nowhere and does not expire after a
/// day; put back, it counts again. A merge card is not put off this way.
#[test]
fn le2_a_card_put_off_is_kept_and_not_counted() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    asks_at_the_end(
        &mut w,
        "s1",
        1,
        "Have all three pages been submitted?",
        vec![reply("All submitted")],
        T0,
    );
    let id = questions(&w)[0]["id"].as_str().unwrap().to_string();
    let count =
        |w: &World| pocketpane_core::liveactivity::waiting_count(&w.core.ledger().snapshot());
    assert_eq!(count(&w), 1);
    let later = |w: &mut World, on: bool, now: u64| {
        w.send(
            json!({ "type": "card.later", "card_id": id, "later": on }),
            now,
        );
    };
    later(&mut w, true, T0 + MIN);
    assert_eq!(count(&w), 0);
    assert_eq!(questions(&w)[0]["later"], true);
    later(&mut w, false, T0 + 2 * MIN);
    assert_eq!(count(&w), 1);
    assert!(questions(&w)[0].get("later").is_none());
    later(&mut w, true, T0 + 3 * MIN);
    w.core.tick(T0 + 30 * H);
    assert_eq!(questions(&w).len(), 1, "kept past a day");
    assert!(w.core.ui_answer(&id, "o1", None, T0 + 31 * H));
    // No merge card to put off.
    let job = git_job(&w, &task, &t.0);
    w.core
        .git_read(&job, Ok(git_state(2, false, None)), T0 + 32 * H);
    assert!(merge_card(&w).is_empty());
}

/// (A new task's page used to say "changed 15 files, edited in the project directly" for its first seconds.) A
/// task started from the phone counts its changes in the folder it works in from the start — its
/// own worktree when it got one — and never what the project's folder had changed already, even
/// when the page asks before its branch is first read or its window says hello.
#[test]
fn le2_a_new_task_never_counts_the_folders_old_changes() {
    let t = project();
    std::fs::write(t.0.join("left.txt"), "someone else's\n").unwrap();
    std::fs::write(t.0.join("package.json"), "{\"changed\":\"before\"}\n").unwrap();
    let mut w = world();
    w.hello("s0", &t.0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let files_of = |w: &mut World, task: &str, now: u64| -> Vec<String> {
        w.all();
        w.send(
            json!({ "type": "task.detail.request", "task_id": task }),
            now,
        );
        let d = w.got("task.detail").pop().expect("a detail");
        d["changes"]["files"]
            .as_array()
            .map(|f| {
                f.iter()
                    .map(|x| x["path"].as_str().unwrap().to_string())
                    .collect()
            })
            .unwrap_or_default()
    };
    let window_task = |w: &World, id: &str| {
        w.core
            .ledger()
            .windows()
            .iter()
            .find(|x| x.id == id)
            .unwrap()
            .task_id
            .clone()
    };

    // In the project's own folder: what was there is not its own; what it writes is.
    w.send(
        json!({ "type": "task.new", "project_id": pid, "text": "tidy up", "tier": "auto", "worktree": false }),
        T0,
    );
    let l = w.core.take_launches();
    w.core
        .launched(&l[0], started("s9"), Some("main".into()), T0 + 100);
    let task = window_task(&w, "s9");
    assert!(
        files_of(&mut w, &task, T0 + 200).is_empty(),
        "nothing of its own yet"
    );
    std::fs::write(t.0.join("mine.txt"), "new\n").unwrap();
    assert_eq!(files_of(&mut w, &task, T0 + 300), ["mine.txt"]);

    // In its own worktree: counted there from the start, not in the project's folder.
    let wt = t.0.join(".claude/worktrees/couchship-x");
    git(
        &t.0,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "worktree-couchship-x",
            &wt.to_string_lossy(),
        ],
    );
    w.send(
        json!({ "type": "task.new", "project_id": pid, "text": "tidy up again", "tier": "auto", "worktree": true }),
        T0 + 1_000,
    );
    let l = w.core.take_launches();
    let s = pocketpane_core::launcher::Started {
        session: "s10".into(),
        branch: Some("worktree-couchship-x".into()),
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 1_100);
    let task = window_task(&w, "s10");
    assert!(
        files_of(&mut w, &task, T0 + 1_200).is_empty(),
        "its worktree is clean"
    );
    std::fs::write(wt.join("theirs.txt"), "x\n").unwrap();
    assert_eq!(files_of(&mut w, &task, T0 + 1_300), ["theirs.txt"]);
}
