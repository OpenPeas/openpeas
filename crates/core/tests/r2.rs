//! The core's sync side against the protocol. One test per defect found.

use pocketpane_core::engine::*;
use pocketpane_core::gitstate::GitState;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::{FromPhone, WindowState};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const DAY: u64 = 86_400_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-r2-{tag}-{hex}"));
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
    let ok = std::process::Command::new("git")
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap()
        .status
        .success();
    assert!(ok, "git {args:?}");
}

/// A git project with one commit, `npm test` declared.
fn project() -> Tmp {
    let t = Tmp::new("proj");
    std::fs::write(
        t.0.join("package.json"),
        r#"{"scripts":{"test":"node --test"}}"#,
    )
    .unwrap();
    std::fs::write(t.0.join("package-lock.json"), "{}").unwrap();
    git(&t.0, &["init", "-q", "-b", "main"]);
    git(&t.0, &["add", "."]);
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
    fn state_of(&self, window: &str) -> WindowState {
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .state
    }
    fn card(&mut self, window: &str, tool: &str, input: Value, now: u64) -> String {
        self.n += 1;
        let id = format!("k{}", self.n);
        let r = self.core.card(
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
        );
        assert_eq!(r, Ok(CardRoute::Ask));
        id
    }
    fn card_json(&self, id: &str) -> Value {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["cards"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .cloned()
            .unwrap_or(Value::Null)
    }
    fn task(&self, id: &str) -> Value {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id)
            .cloned()
            .unwrap()
    }
    fn project_id(&self) -> String {
        self.core.ledger().snapshot().projects.unwrap()[0]
            .id
            .clone()
    }
}

fn batch(id: &str, rev: u64, day: &str, suggestions: Value) -> Value {
    json!({"type": "daily.batch", "schema": 1, "device_id": PC, "created_at": "2026-11-06T07:00:00Z",
        "batch_id": id, "revision": rev, "day": day, "status": "ok",
        "valid_until": format!("{day}T23:59:59Z"),
        "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "suggestions": suggestions,
        "revisit": [{"item_id": format!("r_{day}_01"), "stable_key": "look-again", "due_day": day,
            "title": "Look again", "note": "you said so"}]})
}

fn item(day: &str, n: u32, key: &str) -> Value {
    json!({"item_id": format!("s_{day}_{n:02}"), "stable_key": key, "rank": n, "title": "Do the thing",
        "basis": [{"text": "seen", "verified": true}], "action_kind": "can_run", "requires_human": false})
}

fn day_of(t: u64) -> String {
    pocketpane_ledger::iso(t)[..10].to_string()
}

#[test]
fn r040_a_desktop_window_gone_from_the_list_is_collapsed_and_comes_back() {
    let t = project();
    let mut w = world();
    w.hello_as("s1", &t.0, "desktop", T0);
    w.all();
    // Missing twice, its plugin quiet for longer than 90 s: collapsed, not closed.
    w.core.reconcile(&[], T0 + 100_000);
    assert_eq!(w.state_of("s1"), WindowState::Open);
    w.core.reconcile(&[], T0 + 130_000);
    assert_eq!(w.state_of("s1"), WindowState::Collapsed);
    assert_eq!(w.task(&w.task_of("s1"))["window"], "collapsed");
    // Listed again: open.
    w.core.reconcile(
        &[AgentSeen {
            session: "s1".into(),
            status: "idle".into(),
            name: None,
            background: false,
            waiting_for: None,
            app: None,
        }],
        T0 + 160_000,
    );
    assert_eq!(w.state_of("s1"), WindowState::Open);
    // A collapsed desktop session's plugin keeps talking, so for a desktop window only the list
    // decides (the relay step 6 rule is for terminal windows, le2_02); its card stays.
    let c = w.card("s1", "Bash", json!({ "command": "touch a" }), T0 + 165_000);
    w.core.next("s1", "i1", T0 + 170_000).unwrap();
    w.core.reconcile(&[], T0 + 190_000);
    w.core.reconcile(&[], T0 + 220_000);
    assert_eq!(w.state_of("s1"), WindowState::Collapsed);
    assert!(
        w.core.ledger().snapshot().cards.iter().any(|x| x.id == c),
        "collapsing withdraws nothing"
    );
}

#[test]
fn r041_an_edit_card_carries_the_change() {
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
    assert_eq!(
        j["diff"],
        json!([{"op": " ", "text": "a"}, {"op": "-", "text": "b"}, {"op": "+", "text": "c"}]),
        "{j}"
    );
    assert_eq!((j["add"].as_u64(), j["del"].as_u64()), (Some(1), Some(1)));
    // A new file: every line added.
    let c = w.card(
        "s1",
        "Write",
        json!({ "file_path": "/x/b.ts", "content": "one\ntwo\n" }),
        T0,
    );
    let j = w.card_json(&c);
    assert_eq!((j["add"].as_u64(), j["del"].as_u64()), (Some(2), Some(0)));
    // A secret file: counts only, never its lines (like the changes page).
    let c = w.card(
        "s1",
        "Edit",
        json!({ "file_path": "/x/.env", "old_string": "A=1", "new_string": "A=2" }),
        T0,
    );
    let j = w.card_json(&c);
    assert!(j["diff"].is_null(), "{j}");
    assert_eq!((j["add"].as_u64(), j["del"].as_u64()), (Some(1), Some(1)));
}

#[test]
fn r042_detail_has_the_changes_block() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    std::fs::write(t.0.join("package.json"), "{\"scripts\":{}}\n").unwrap();
    std::fs::write(t.0.join(".env"), "SECRET=1\n").unwrap();
    w.all();
    w.send(
        json!({ "type": "task.detail.request", "task_id": task }),
        T0 + 10,
    );
    let d = w.got("task.detail").pop().expect("a detail");
    assert_eq!(d["changes"]["committed"], false, "{d}");
    let files = d["changes"]["files"].as_array().expect("files");
    assert!(files.iter().any(|f| f["path"] == "package.json"), "{d}");
    assert!(files.iter().any(|f| f["path"] == ".env"), "{d}");
    for f in files {
        for k in f.as_object().unwrap().keys() {
            assert!(["path", "add", "del", "new"].contains(&k.as_str()), "{f}");
        }
    }
}

#[test]
fn r043_r046_a_rule_changed_on_the_mac_reaches_the_phones_and_the_log() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let pid = w.project_id();
    w.all();
    let m = FromPhone::read(
        json!({ "type": "auto.rule.add", "project_id": pid, "kind": "deny", "pattern": "npm publish" }),
    )
    .unwrap();
    w.core.ui_act(m, T0 + 10);
    let st = w
        .got("auto.state")
        .pop()
        .expect("the phones get the new rules");
    assert_eq!(st["rules"][0]["pattern"], "npm publish");
    let rule = st["rules"][0]["id"].as_str().unwrap().to_string();
    // Revoked from a phone: both on the log.
    w.send(
        json!({ "type": "auto.rule.revoke", "rule_id": rule }),
        T0 + 20,
    );
    w.all();
    w.send(json!({ "type": "log.request" }), T0 + 30);
    let log = w.got("log").pop().expect("a log");
    let kinds: Vec<&str> = log["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i.to_string().contains("npm publish"))
        .map(|i| i["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds.len(), 2, "{log}");
    assert!(
        kinds.contains(&"rule_add") && kinds.contains(&"rule_remove"),
        "{log}"
    );
}

#[test]
fn r044_the_days_first_record_sends_the_recap() {
    let t = project();
    let mut w = world();
    w.hello_as("s1", &t.0, "terminal", T0);
    w.all();
    w.hello_as("s2", &t.0, "terminal", T0 + DAY);
    let r = w.got("daily.recap");
    assert_eq!(r.len(), 1, "no recap on the day's first record");
    assert_eq!(r[0]["day"], day_of(T0));
    // Once a day.
    w.hello_as("s3", &t.0, "terminal", T0 + DAY + 1000);
    assert!(w.got("daily.recap").is_empty());
}

#[test]
fn r045_r092_the_batch_is_checked_and_says_installed_days_and_desktop_app() {
    let mut w = world();
    let now = T0 + 3 * DAY;
    let day = day_of(now);
    let mut bad = item(&day, 2, "k2");
    bad["action_kind"] = json!("deploy");
    let mut long = item(&day, 3, "k3");
    long["title"] = json!("x".repeat(81));
    let mut no_ref = item(&day, 4, "k4");
    no_ref["task_ref"] = json!({});
    let mut wrong_id = item(&day, 5, "k5");
    wrong_id["item_id"] = json!("i5");
    let b = batch(
        "b1",
        1,
        &day,
        json!([item(&day, 1, "k1"), bad, long, no_ref, wrong_id]),
    );
    w.core.daily_batch(b, now).unwrap();
    let got = w.got("daily.batch");
    assert_eq!(got.len(), 1);
    assert_eq!(got[0]["installed_days"], 3, "{}", got[0]);
    assert_eq!(got[0]["desktop_app"], true, "{}", got[0]);
    let keys: Vec<&str> = got[0]["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["k1"], "bad items are not sent");
    // A batch without the required fields, or a status it cannot have: not taken.
    for (k, v) in [
        ("status", Value::Null),
        ("valid_until", Value::Null),
        ("source", Value::Null),
        ("revisit", Value::Null),
        ("status", json!("maybe")),
        ("status", json!("skipped")),
    ] {
        let mut b = batch("b9", 9, &day, json!([]));
        if v.is_null() {
            b.as_object_mut().unwrap().remove(k);
        } else {
            b[k] = v;
        }
        assert!(w.core.daily_batch(b, now).is_err(), "{k}");
    }
    let mut b = batch("b9", 9, &day, json!([]));
    b["status"] = json!("skipped");
    b["notice"] = json!("no_records");
    assert!(w.core.daily_batch(b, now).is_ok());
}

#[test]
fn r047_an_automatic_edit_is_recorded_with_its_change() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto" }),
        T0,
    );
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
    w.all();
    w.send(json!({ "type": "auto.request" }), T0 + 20);
    let st = w.got("auto.state").pop().unwrap();
    let it = &st["items"][0];
    assert_eq!(it["verdict"], "allow", "{st}");
    assert_eq!(
        it["diff"],
        json!([{"op": "-", "text": "old line"}, {"op": "+", "text": "brand new line"}]),
        "{it}"
    );
}

#[test]
fn r048_release_check_is_on_the_task() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let job = GitJob {
        task_id: task.clone(),
        dir: t.0.clone(),
        want: None,
        root: None,
        tip: None,
    };
    let st = |release: Option<(&str, u64)>| GitState {
        branch: Some("feat".into()),
        main_branch: Some("main".into()),
        commits: 1,
        files: 1,
        uncommitted: 0,
        committed_at: Some(T0),
        in_main: false,
        release: release.map(|(t, at)| (t.to_string(), at)),
        ..Default::default()
    };
    w.core.git_read(&job, Ok(st(None)), T0 + 1000);
    assert!(w.task(&task)["release_check"].is_null());
    w.core
        .git_read(&job, Ok(st(Some(("v1", T0 - DAY)))), T0 + 2000);
    assert_eq!(w.task(&task)["release_check"], true);
}

fn act(w: &mut World, id: &str, batch: &str, key: &str, action: &str, now: u64) -> String {
    w.send(
        json!({"type": "daily.action", "action_id": id, "batch_id": batch, "stable_key": key, "action": action}),
        now,
    );
    w.got("daily.action.result")
        .pop()
        .map(|r| r["outcome"].as_str().unwrap().to_string())
        .unwrap_or_default()
}

#[test]
fn r051_revisit_snooze_and_stop_reminding() {
    let mut w = world();
    let day = day_of(T0);
    w.core
        .daily_batch(batch("b1", 1, &day, json!([item(&day, 1, "k1")])), T0)
        .unwrap();
    w.all();
    assert_eq!(
        act(&mut w, "a1", "b1", "look-again", "snooze", T0 + 1),
        "applied"
    );
    w.send(json!({"type": "daily.sync.request"}), T0 + 2);
    let st = w.got("daily.sync.state").pop().unwrap();
    // Snoozed: `done` for today (the schema's states), due tomorrow.
    assert_eq!(st["revisit"][0]["state"], "done", "{st}");
    assert_ne!(st["revisit"][0]["due_day"], json!(day), "{st}");
    // The next day it is due again.
    w.send(json!({"type": "daily.sync.request"}), T0 + DAY);
    let st = w.got("daily.sync.state").pop().unwrap();
    assert_eq!(st["revisit"][0]["state"], "pending", "{st}");
    assert_eq!(
        act(
            &mut w,
            "a2",
            "b1",
            "look-again",
            "stop_reminding",
            T0 + DAY + 1
        ),
        "applied"
    );
    w.send(json!({"type": "daily.sync.request"}), T0 + DAY + 2);
    let st = w.got("daily.sync.state").pop().unwrap();
    assert_eq!(st["revisit"][0]["state"], "stopped", "{st}");
}

#[test]
fn r052_a_different_action_already_taken_is_conflict() {
    let mut w = world();
    let day = day_of(T0);
    w.core
        .daily_batch(batch("b1", 1, &day, json!([item(&day, 1, "k1")])), T0)
        .unwrap();
    w.all();
    assert_eq!(act(&mut w, "a1", "b1", "k1", "never", T0 + 1), "applied");
    assert_eq!(act(&mut w, "a2", "b1", "k1", "ignore", T0 + 2), "conflict");
    assert_eq!(
        act(&mut w, "a3", "b1", "k1", "never", T0 + 3),
        "already_applied"
    );
    assert_eq!(
        act(&mut w, "a4", "b1", "k1", "unignore", T0 + 4),
        "conflict"
    );
    assert_eq!(act(&mut w, "a5", "b1", "k1", "unnever", T0 + 5), "applied");
    assert_eq!(act(&mut w, "a6", "b1", "k1", "ignore", T0 + 6), "applied");
    w.send(json!({"type": "daily.sync.request"}), T0 + 7);
    let st = w.got("daily.sync.state").pop().unwrap();
    assert!(st["never"].as_array().unwrap().is_empty(), "{st}");
}

#[test]
fn r053_relay_down_only_the_newest_batch_goes_out() {
    let mut w = world();
    let day = day_of(T0);
    w.core
        .daily_batch(batch("b1", 1, &day, json!([item(&day, 1, "k1")])), T0)
        .unwrap();
    w.core
        .daily_batch(
            batch("b2", 2, &day, json!([item(&day, 1, "k1")])),
            T0 + 1000,
        )
        .unwrap();
    w.all(); // the relay was down: these never arrived
    w.core.reconnected(T0 + 60_000);
    let ids: Vec<String> = w
        .got("daily.batch")
        .iter()
        .map(|b| b["batch_id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, ["b2"]);
}

#[test]
fn r091_the_secret_file_names_of_the_protocol() {
    use pocketpane_core::diffread::is_sensitive;
    for p in [
        "aws/credentials.csv",
        "config/credentials.yml",
        "config/secrets.env",
        "secrets.txt",
        "credentials",
        "secrets.json",
    ] {
        assert!(is_sensitive(p), "{p}");
    }
    for p in [
        "src/secretsauce.ts",
        "docs/credential-guide.md",
        "secrets/README.md",
    ] {
        assert!(!is_sensitive(p), "{p}");
    }
}

/// The window refuses a request because the model picked cannot be used → the task goes back to the
/// model it had, `model_failed` { model, model_label, reason, at } is on the task, and the
/// conversation has the red line (outcome failed). A model the window chose itself is not touched.
#[test]
fn r113_a_pick_that_does_not_take_is_undone_and_recorded() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq: 1,
                    at: T0 + 1,
                    kind: EventKind::Model {
                        id: "claude-haiku-5-5".into(),
                        effort: None,
                        pc_changed: false,
                    },
                }],
            },
            T0 + 1,
        )
        .unwrap();
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "opus", "effort": "high" }),
        T0 + 5,
    );
    assert_eq!(w.task(&task)["model"], "claude-opus-5-5");
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq: 2,
                    at: T0 + 10,
                    kind: EventKind::ModelRefused {
                        model: "claude-opus-5-5".into(),
                        reason: Some("model not available".into()),
                    },
                }],
            },
            T0 + 10,
        )
        .unwrap();
    let tk = w.task(&task);
    assert_eq!(tk["model"], "claude-haiku-5-5", "{tk}");
    assert_ne!(tk["model_by"], "phone", "{tk}");
    assert_eq!(tk["model_failed"]["model"], "claude-opus-5-5", "{tk}");
    assert_eq!(tk["model_failed"]["model_label"], "Opus 5.5", "{tk}");
    assert_eq!(tk["model_failed"]["reason"], "model not available", "{tk}");
    assert!(tk["model_failed"]["at"].is_string(), "{tk}");
    let d = serde_json::to_value(w.core.task_detail(&task)).unwrap();
    let notes: Vec<&Value> = d["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["who"] == "note")
        .collect();
    assert_eq!(notes.last().unwrap()["outcome"], "failed", "{d}");
    // The window's own model refused: nothing to undo.
    let before = w.task(&task);
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq: 3,
                    at: T0 + 20,
                    kind: EventKind::ModelRefused {
                        model: "claude-haiku-5-5".into(),
                        reason: None,
                    },
                }],
            },
            T0 + 20,
        )
        .unwrap();
    assert_eq!(w.task(&task), before);
}
