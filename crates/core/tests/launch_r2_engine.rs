//! Engine-level points that were only half covered — a card the core leaves alone answers `route:
//! pass`, `away_hours` other than 2 or 8 and `task.tier` of an unknown task (C25), `task.new` with
//! an unknown model or a bad effort, `daily.action` that expired, `start` keeping the tier and time
//! away picked, `task.detail`'s times, the projects' name and `last_used`, the recap's items and
//! commits, `task.model` while the window is away, the inbox when it is a plain file or already
//! holds a link. Helpers copied from tests/launch_r_engine.rs.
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
        let p = std::env::temp_dir().join(format!("cs-lr2e-{tag}-{hex}"));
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

fn started(session: &str) -> Result<pocketpane_core::launcher::Started, String> {
    Ok(pocketpane_core::launcher::Started {
        session: session.into(),
        branch: None,
    })
}

/// A phone's message sealed with its own `sent_at` and `expires_at`, received at `now`.
fn send_at(w: &mut World, body: Value, sent: u64, expires: u64, now: u64) -> String {
    let id = pocketpane_crypto::new_msg_id().unwrap();
    let env = seal(
        &w.phone,
        &Peer {
            id: PC.into(),
            agree_pub: w.pc_pub,
        },
        Head {
            msg_id: id.clone(),
            sent_at: sent,
            expires_at: expires,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    w.core.receive(&serde_json::to_string(&env).unwrap(), now);
    id
}

fn project_id(w: &World) -> String {
    let s = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    s["projects"][0]["id"].as_str().unwrap().to_string()
}

/// A batch with one suggestion, laid out as the daily task wrote it.
fn batch(w: &mut World, recap: Value) {
    w.core.set_daily_batch(json!({
        "type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": "2026-11-10",
        "revision": 1, "status": "ok", "valid_until": "2026-11-11T23:59:59Z",
        "suggestions": [{"item_id": "s1", "stable_key": "k1", "rank": 1, "title": "A",
            "basis": [{"text": "x", "verified": true}]}],
        "revisit": [], "recap_items": recap }));
}

// ------------------------------------------------------------ Route pass

/// A card the core cannot lay out (a question with no questions) answers `route: pass`, nothing
/// goes to the phone, and asking for its decision is `pass` too.
#[test]
fn lr2e1_a_card_the_core_does_not_handle_is_passed() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    w.all();
    let r = w
        .core
        .card(
            CardRequest {
                window: "s1".into(),
                instance: "i1".into(),
                card_id: "kq".into(),
                tool: "AskUserQuestion".into(),
                input: json!({ "questions": [] }),
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            T0 + 10,
        )
        .unwrap();
    assert_eq!(r, CardRoute::Pass);
    assert_eq!(w.core.decision("kq", T0 + 20), Decision::Pass);
    let snap = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    assert!(
        snap["cards"].as_array().is_none_or(|c| c.is_empty()),
        "no card on the phone: {snap}"
    );
}

// ------------------------------------------------------------ away_hours, unknown task

/// The regular automatic tier has no end any more: whatever `away_hours` an older phone sends (2, 8, 4) the task
/// stays standard automatic with no end; a `task.tier` for a task the computer does not know is
/// `failed`.
#[test]
fn lr2e2_away_hours_are_ignored_and_an_unknown_task_fails() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.all();
    for (h, want) in [(2u64, None::<u64>), (8, None), (4, None)] {
        w.send(
            json!({ "type": "task.tier", "task_id": task, "tier": "ask" }),
            T0 + 10,
        );
        w.send(
            json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": h }),
            T0 + 20,
        );
        let tk = w.task(&task);
        assert_eq!(tk["tier"], "auto", "{h}");
        match want {
            Some(d) => assert_eq!(
                tk["away_until"],
                json!(pocketpane_ledger::iso(T0 + 20 + d)),
                "{h} hours"
            ),
            None => assert!(tk["away_until"].is_null(), "{h} hours: {tk}"),
        }
    }
    w.all();
    w.send(
        json!({ "type": "task.tier", "task_id": "t_nope", "tier": "auto" }),
        T0 + 30,
    );
    let r = w.got("task.tier.result").pop().expect("a result");
    assert_eq!(r["outcome"], "failed");
}

// ------------------------------------------------------------ task.new model checks

#[test]
fn lr2e3_task_new_with_an_unknown_model_or_bad_effort_starts_nothing() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let p = project_id(&w);
    w.all();
    w.send(
        json!({ "type": "task.new", "project_id": p, "text": "x", "tier": "ask", "model": "gpt-9" }),
        T0 + 10,
    );
    w.send(
        json!({ "type": "task.new", "project_id": p, "text": "x", "tier": "ask", "effort": "huge" }),
        T0 + 20,
    );
    assert!(w.core.take_launches().is_empty(), "a task was started");
    let outs: Vec<String> = w
        .got("task.new.result")
        .iter()
        .map(|r| r["outcome"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(outs, ["unknown_model", "bad_effort"]);
}

/// A new task started with a model and effort makes them what the new task page shows first
/// (`computer.new_task_model`), on every phone and the Mac; a model picked with no effort brings
/// its own effort, not the last one's; a start with none picked (an older phone) leaves the last
/// pick as it was; one the list does not know is not offered.
#[test]
fn lr2e3b_the_last_new_tasks_model_is_shown_first() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    w.core.set_models_for_test();
    let p = project_id(&w);
    let shown = |w: &World| {
        w.core
            .ledger()
            .snapshot()
            .computer
            .and_then(|c| c.new_task_model)
            .map(|m| (m.model, m.effort))
    };
    w.send(
        json!({ "type": "task.new", "project_id": p, "text": "x", "tier": "auto", "model": "haiku", "effort": "low" }),
        T0 + 10,
    );
    assert_eq!(shown(&w), Some(("haiku".into(), Some("low".into()))));
    w.send(
        json!({ "type": "task.new", "project_id": p, "text": "y", "tier": "auto", "model": "opus" }),
        T0 + 20,
    );
    let opus = pocketpane_core::prices::picks()
        .into_iter()
        .find(|m| m.id == "opus")
        .expect("opus in the list");
    assert_eq!(
        shown(&w),
        Some(("opus".into(), opus.default_effort.clone()))
    );
    w.send(
        json!({ "type": "task.new", "project_id": p, "text": "z", "tier": "auto" }),
        T0 + 30,
    );
    assert_eq!(
        shown(&w),
        Some(("opus".into(), opus.default_effort)),
        "nothing picked: kept"
    );
}

// ------------------------------------------------------------ daily.action expiry

/// A `start` sent with its 2 hours, a `never` with its 24, both arriving after that: not done.
#[test]
fn lr2e4_expired_daily_actions_are_not_done() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let p = project_id(&w);
    batch(&mut w, json!([]));
    w.all();
    let start = json!({ "type": "daily.action", "schema": 1, "action_id": "a1", "batch_id": "b1",
        "item_id": "s1", "stable_key": "k1", "action": "start", "start_text": "do A", "project_key": p });
    send_at(&mut w, start.clone(), T0, T0 + 2 * H, T0 + 2 * H + 1);
    assert!(w.core.take_launches().is_empty(), "an expired start ran");
    let never = json!({ "type": "daily.action", "schema": 1, "action_id": "a2", "batch_id": "b1",
        "item_id": "s1", "stable_key": "k1", "action": "never" });
    send_at(&mut w, never, T0, T0 + 24 * H, T0 + 24 * H + 1);
    assert!(
        !w.core.daily().never.contains_key("k1"),
        "an expired never was recorded"
    );
    // Within its time it is done.
    let mut again = start;
    again["action_id"] = json!("a3");
    send_at(&mut w, again, T0, T0 + 2 * H, T0 + 2 * H - 1);
    assert_eq!(w.core.take_launches().len(), 1);
}

/// an expired action is dropped and answered with `unknown_item` (or `expired`): the phone hears that the action
/// expired.
#[test]
fn lr2e5_an_expired_daily_action_is_answered() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let p = project_id(&w);
    batch(&mut w, json!([]));
    w.all();
    send_at(
        &mut w,
        json!({ "type": "daily.action", "schema": 1, "action_id": "a1", "batch_id": "b1",
            "item_id": "s1", "stable_key": "k1", "action": "start", "start_text": "do A", "project_key": p }),
        T0,
        T0 + 2 * H,
        T0 + 3 * H,
    );
    let r = w.got("daily.action.result");
    assert!(
        r.iter().any(|x| x["action_id"] == "a1"
            && matches!(x["outcome"].as_str(), Some("unknown_item" | "expired"))),
        "no answer for the expired action: {r:?}"
    );
}

// ------------------------------------------------------------ Start keeps tier

/// `task` (the same fields as task.new): "start" in the standard automatic tier starts `manual` (the
/// core decides) and the task that comes up is automatic — as `task.new` does; with no time away
/// any more, whatever `away_hours` says.
#[test]
fn lr2e6_start_from_today_keeps_the_automatic_tier() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let p = project_id(&w);
    batch(&mut w, json!([]));
    w.all();
    w.send(
        json!({ "type": "daily.action", "schema": 1, "action_id": "a1", "batch_id": "b1",
            "item_id": "s1", "stable_key": "k1", "action": "start", "start_text": "do A", "project_key": p,
            "task": { "tier": "auto", "worktree": false, "plan_first": false, "away_hours": 2 } }),
        T0 + 10,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert!(!l[0].request.worktree);
    w.core.launched(&l[0], started("d1"), None, T0 + 20);
    let task = w.task_of("d1");
    let tk = w.task(&task);
    assert_eq!(tk["tier"], "auto", "{tk}");
    assert!(tk["away_until"].is_null(), "no time limit: {tk}");
}

// ------------------------------------------------------------ Detail times

/// `started_at`、`turn_done_at`、`stopped_at`: a task started from the phone has `started_at`; a
/// turn ending sets `turn_done_at`; stopped from the phone sets `stopped_at`.
#[test]
fn lr2e7_the_detail_has_started_turn_done_and_stopped_times() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let p = project_id(&w);
    w.send(
        json!({ "type": "task.new", "project_id": p, "text": "run the tests", "tier": "ask" }),
        T0 + 10,
    );
    let l = w.core.take_launches();
    w.core.launched(&l[0], started("n1"), None, T0 + 20);
    let task = w.task_of("n1");
    w.hello_by("n1", &t.0, Some("bg"), T0 + 30);
    let d = serde_json::to_value(w.core.task_detail(&task)).unwrap();
    assert_eq!(
        d["started_at"],
        json!(pocketpane_ledger::iso(T0 + 20)),
        "{d}"
    );
    w.events(
        "n1",
        vec![
            (
                1,
                EventKind::TurnStart {
                    turn_id: None,
                    agent: None,
                },
            ),
            (
                2,
                EventKind::TurnComplete {
                    turn_id: None,
                    agent: None,
                    aborted: false,
                    reason: None,
                    ms: None,
                },
            ),
        ],
        T0 + 40,
    );
    let d = serde_json::to_value(w.core.task_detail(&task)).unwrap();
    assert_eq!(
        d["turn_done_at"],
        json!(pocketpane_ledger::iso(T0 + 40)),
        "{d}"
    );
    assert!(d["stopped_at"].is_null(), "{d}");
    w.events(
        "n1",
        vec![(
            3,
            EventKind::TurnStart {
                turn_id: None,
                agent: None,
            },
        )],
        T0 + 50,
    );
    w.send(json!({ "type": "task.stop", "task_id": task }), T0 + 60);
    let c = w.core.next("n1", "i1", T0 + 61).unwrap().expect("a stop");
    w.core.result(
        CmdResult {
            cmd_id: c.cmd_id,
            outcome: "stopped".into(),
            message: None,
        },
        T0 + 70,
    );
    let d = serde_json::to_value(w.core.task_detail(&task)).unwrap();
    assert_eq!(
        d["stopped_at"],
        json!(pocketpane_ledger::iso(T0 + 70)),
        "{d}"
    );
}

// ------------------------------------------------------------ Projects

/// `projects`: `name`、`last_used`: the name is the folder's, `last_used` when a window was last
/// there; the most recent comes first.
#[test]
fn lr2e8_projects_carry_the_folder_name_and_last_used() {
    let a = project();
    let b = project();
    let mut w = world();
    w.hello_by("s1", &a.0, None, T0);
    w.hello_by("s2", &b.0, None, T0 + 1000);
    let s = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    let ps = s["projects"].as_array().unwrap();
    assert_eq!(ps.len(), 2);
    assert_eq!(ps[0]["path"], json!(b.0.to_string_lossy()), "newest first");
    assert_eq!(
        ps[0]["name"],
        json!(b.0.file_name().unwrap().to_string_lossy())
    );
    assert_eq!(ps[0]["last_used"], json!(pocketpane_ledger::iso(T0 + 1000)));
    assert_eq!(ps[1]["last_used"], json!(pocketpane_ledger::iso(T0)));
}

// ------------------------------------------------------------ Recap

/// `daily.recap`: the commits are the new ones seen between reads of the branch (several between
/// two reads count once). `items` were the batch's `recap_items`; now they are
/// the tasks done that day, made by the program, so a batch's `recap_items` no longer show (nothing
/// was merged here: none).
#[test]
fn lr2e9_recap_items_from_the_batch_and_commits_between_reads() {
    let t = project();
    git(&t.0, &["checkout", "-q", "-b", "feature"]);
    let mut w = world();
    w.hello("s1", &t.0);
    let read = |w: &mut World, now: u64| {
        w.core.poll_git(now);
        for j in w.core.take_jobs() {
            if let Job::Git(g) = j {
                let r = pocketpane_core::gitstate::read(&g.dir);
                w.core.git_read(&g, r, now);
            }
        }
    };
    // Each commit a minute after the one before (git keeps seconds; the core compares them).
    let at = std::cell::Cell::new(1_794_000_000u64);
    let commit = |n: &str| {
        std::fs::write(t.0.join(n), n).unwrap();
        git(&t.0, &["add", "-A"]);
        at.set(at.get() + 60);
        let date = format!("@{} +0000", at.get());
        let out = Command::new("git")
            .arg("-C")
            .arg(&t.0)
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "-m",
                n,
            ])
            .env("GIT_COMMITTER_DATE", &date)
            .env("GIT_AUTHOR_DATE", &date)
            .output()
            .unwrap();
        assert!(out.status.success());
    };
    read(&mut w, T0 + 1000);
    commit("a");
    commit("b");
    read(&mut w, T0 + 40_000);
    commit("c");
    read(&mut w, T0 + 80_000);
    let items = json!([{ "name": "fix checkout", "project": "proj", "done": "merged into main" }]);
    batch(&mut w, items.clone());
    let r = w.core.recap(T0 + DAY).expect("a recap");
    assert_eq!(
        r["items"],
        json!([]),
        "the batch's recap_items are not used any more"
    );
    assert_ne!(r["items"], items);
    assert_eq!(r["stats"]["commits"], 2, "{:?}", r);
}

// ------------------------------------------------------------ Resume and fork carry the pick

/// a task started from the phone keeps its choices in the core and carries them when brought back: a task whose model was picked, brought back or
/// copied, starts with that model and effort, and the command line carries them.
#[test]
fn lr2e10_resume_and_fork_start_with_the_picked_model_and_effort() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "sonnet", "effort": "high" }),
        T0 + 5,
    );
    w.close("s1", 1, T0 + 10);
    w.send(
        json!({ "type": "task.say", "task_id": task, "text": "carry on", "resume": true }),
        T0 + 20,
    );
    w.send(
        json!({ "type": "task.fork", "task_id": task, "text": "start another" }),
        T0 + 30,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 2);
    let launcher = pocketpane_core::launcher::Launcher {
        claude: "claude".into(),
        env: vec![],
        timeout: std::time::Duration::from_secs(1),
        worktree_name: Box::new(|| "n".into()),
        extra: vec![],
    };
    for x in &l {
        assert_eq!(
            (x.request.model.as_deref(), x.request.effort.as_deref()),
            (Some("claude-sonnet-5-5"), Some("high")),
            "{:?}",
            x.request
        );
        let a = launcher.args(&x.request, None);
        let at = |k: &str| a.iter().position(|y| y == k).map(|i| a[i + 1].clone());
        assert_eq!(at("--resume").as_deref(), Some("s1"), "{a:?}");
        assert_eq!(at("--model").as_deref(), Some("claude-sonnet-5-5"), "{a:?}");
        assert_eq!(at("--effort").as_deref(), Some("high"), "{a:?}");
    }
}

// ------------------------------------------------------------ Model while the window is away

/// The window is closed; `task.model` is `applied` and on the task.
#[test]
fn lr2e11_task_model_while_the_window_is_closed_is_applied() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.close("s1", 1, T0 + 10);
    w.all();
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "sonnet" }),
        T0 + 20,
    );
    let r = w.got("task.model.result").pop().expect("a result");
    assert_eq!(r["outcome"], "applied");
    assert_eq!(w.task(&task)["model"], "claude-sonnet-5-5");
}

// ------------------------------------------------------------ Inbox

/// An inbox that is a plain file is not used; an inbox that already holds a
/// link with the file's name gets the file under a free name, and nothing is written where the link
/// points.
#[test]
fn lr2e12_inbox_a_plain_file_or_holding_a_link() {
    use pocketpane_core::inbox;
    let p = Tmp::new("ibfile");
    std::fs::write(p.0.join(".phone-inbox"), "not a folder").unwrap();
    assert!(
        inbox::inbox(&p.0).is_err(),
        "a plain file used as the inbox"
    );

    let p2 = Tmp::new("iblink");
    let outside = Tmp::new("iboutside");
    let dir = inbox::inbox(&p2.0).unwrap();
    std::os::unix::fs::symlink(outside.0.join("shot.png"), dir.join("shot.png")).unwrap();
    let from = Tmp::new("ibfrom");
    std::fs::write(from.0.join("shot.png"), b"png").unwrap();
    let (rel, size) = inbox::copy_in(&p2.0, &from.0.join("shot.png")).unwrap();
    assert_eq!(size, 3);
    assert_ne!(rel, ".phone-inbox/shot.png", "went through the link");
    assert!(
        !outside.0.join("shot.png").exists(),
        "written where the link points"
    );
    assert_eq!(std::fs::read(p2.0.join(&rel)).unwrap(), b"png");
}
