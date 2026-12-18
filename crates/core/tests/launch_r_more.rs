//! The core half of what the Mac shows: the daily job's work log, hourly usage kept 30 days and
//! only on the Mac (main), Claude Code exactly at the lowest version, today's pending count at most
//! 10 (badge), what an install will change (installPlan), the picked model handed again to a window
//! back after a restart, and the fallback hook's session start from the transcript file's birth
//! (B9).
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::PathBuf;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-lrm-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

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
    fn hello(&mut self, window: &str, instance: &str, now: u64) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: instance.into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: "/work/couchship".into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            now,
        );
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
}

fn day(ms: u64) -> String {
    pocketpane_ledger::iso(ms)[..10].to_string()
}

// ------------------------------------------------------------ ① the work log

/// The previous day's work log (what you said, what Claude said, the commands run): the day's work log has what
/// was said, Claude's last words and the command; and the daily job writes it to
/// `daily/worklog/{day}.md` and hands that file to the prompt.
#[test]
fn lrm1_the_work_log_has_what_was_said_and_the_last_words() {
    let mut w = world();
    w.hello("w1", "i1", T0);
    w.events(
        "w1",
        vec![
            (
                1,
                EventKind::Prompt {
                    origin: "pc".into(),
                    text: "fix the checkout retry".into(),
                    attachments: None,
                    images: None,
                },
            ),
            (
                2,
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
            (
                3,
                EventKind::Text {
                    turn_id: None,
                    step: None,
                    mid: None,
                    text: "Let me look first.".into(),
                },
            ),
            (
                4,
                EventKind::Text {
                    turn_id: None,
                    step: None,
                    mid: None,
                    text: "Done, all the tests pass.".into(),
                },
            ),
            (
                5,
                EventKind::TurnComplete {
                    turn_id: None,
                    agent: None,
                    aborted: false,
                    reason: None,
                    ms: None,
                },
            ),
        ],
        T0 + 1,
    );
    let log = w.core.worklog(&day(T0));
    assert!(log.contains("You said: fix the checkout retry"), "{log}");
    assert!(
        log.contains("Done, all the tests pass."),
        "Claude's last words: {log}"
    );
    assert!(log.contains("Claude said"), "{log}");
    assert!(log.contains("`npm test`"), "{log}");
    // Not that day: nothing of it.
    assert!(
        !w.core
            .worklog(&day(T0 + 3 * 86_400_000))
            .contains("fix the checkout retry")
    );
    // The daily job writes the file and gives its path to the prompt (one run is
    // `run_daily_once`, split out so turning it on can run it at once).
    let d = include_str!("../src/daemon.rs");
    let at = d.find("async fn run_daily_once(").unwrap();
    let job = &d[at..at + d[at..].find("\n}\n").unwrap()];
    for want in [
        "join(\"worklog\")",
        "e.worklog_with(plan.from, now, &past)",
        "std::fs::write(&log_file, worklog)",
        "\"{WORKLOG_FILE}\"",
    ] {
        assert!(job.contains(want), "the daily job lacks {want}");
    }
}

// ------------------------------------------------------------ ② hourly usage

/// The Mac's usage page also wants "today" by 24 hours, on this machine only: the
/// hours are kept 30 days (`tests/usage.rs › u13`), the Mac's report has them, the phone's never.
#[test]
fn lrm2_hourly_usage_is_the_macs_only() {
    let mut w = world();
    w.hello("w1", "i1", T0);
    let ev: Events = serde_json::from_value(json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 1, "at": T0 + 1, "kind": "usage", "model": "claude-opus-5-5", "input_tokens": 1000,
         "output_tokens": 10, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}
    ]}))
    .unwrap();
    w.core.events(ev, T0 + 1).unwrap();
    let mac = w.core.usage_report(
        &pocketpane_core::usage::Ask {
            range: "day".into(),
            task_id: None,
        },
        T0 + 2,
    );
    assert!(mac["hours"].is_array() || mac["hours"].is_object(), "{mac}");
    w.all();
    // Minutes apart: the same answer asked for again at once is not sent twice (「day」 is answered
    // as 「week」).
    for (i, range) in ["day", "week", "month"].into_iter().enumerate() {
        w.send(
            json!({"type": "usage.request", "schema": 2, "range": range}),
            T0 + 3 + i as u64 * 180_000,
        );
        let u = w
            .all()
            .into_iter()
            .find(|v| v["type"] == "usage")
            .expect("usage");
        assert!(
            u.get("hours").is_none() && u.get("hour_now").is_none(),
            "{range}: {u}"
        );
    }
}

// ------------------------------------------------------------ ③ lowest Claude Code

/// Lowest Claude Code version: exactly the lowest is usable — no "update needed"; one below is not; one above
/// is.
#[test]
fn lrm3_claude_code_at_exactly_the_lowest_version_is_fine() {
    use pocketpane_core::pairing::service::{Claude, MIN_CLAUDE};
    let v = |a: [u32; 3]| Claude {
        found: true,
        version: Some(format!("{}.{}.{}", a[0], a[1], a[2])),
    };
    let [x, y, z] = MIN_CLAUDE;
    assert!(v(MIN_CLAUDE).usable(), "exactly the lowest");
    assert!(!v([x, y, z - 1]).usable(), "one below");
    assert!(v([x, y, z + 1]).usable());
    assert!(
        v([x, y + 1, 0]).usable(),
        "a newer minor with a smaller patch"
    );
    assert!(
        !Claude {
            found: false,
            version: None
        }
        .usable()
    );
}

// ------------------------------------------------------------ ④ pending at most 10

/// Pending count of today's suggestions, at most 10: even a batch
/// holding 12 counts 10; "stop reminding" and today's "ignore" are not pending; another day's batch counts
/// nothing.
#[test]
fn lrm4_todays_pending_is_at_most_10() {
    let today = day(T0);
    let s: Vec<Value> = (0..12)
        .map(|i| json!({ "item_id": format!("i{i}"), "stable_key": format!("k{i}") }))
        .collect();
    let mut d = pocketpane_core::daily::Daily {
        batch: Some(json!({ "day": today, "suggestions": s })),
        ..Default::default()
    };
    assert_eq!(d.pending(&today), Some(10));
    for i in 0..3 {
        d.never.insert(format!("k{i}"), today.clone());
    }
    d.ignored.insert(("k3".into(), today.clone()));
    assert_eq!(d.pending(&today), Some(8));
    assert_eq!(d.pending(&day(T0 + 86_400_000)), None);
}

// ------------------------------------------------------------ ⑤ installPlan

/// The plan names the user settings file, where the backup goes, the plugin and its marketplace,
/// and the fallback hook (PermissionRequest, our own command); making the plan changes nothing.
#[test]
fn lrm5_the_install_plan_says_what_will_change_and_changes_nothing() {
    use pocketpane_core::install::{Installer, MARKET, PLUGIN};
    let t = Tmp::new("plan");
    let cfg = t.0.join("cfg");
    std::fs::create_dir_all(&cfg).unwrap();
    std::fs::write(cfg.join("settings.json"), r#"{"theme":"dark"}"#).unwrap();
    let i = Installer {
        claude: t.0.join("no-claude"),
        config_dir: Some(cfg.clone()),
        market: t.0.join("market"),
        backup_dir: t.0.join("data"),
        hook_command: "/Applications/CouchShip.app/Contents/MacOS/couchship-core hook".into(),
        env: vec![],
    };
    let p = i.plan();
    assert_eq!(
        p["settings"].as_str().map(PathBuf::from),
        Some(cfg.join("settings.json"))
    );
    assert!(
        p["backup"]
            .as_str()
            .is_some_and(|b| b.starts_with(&*t.0.join("data").to_string_lossy())),
        "{p}"
    );
    assert_eq!(p["marketplace"], MARKET);
    assert_eq!(p["plugin"], format!("{PLUGIN}@{MARKET}"));
    assert_eq!(p["plugin"], "couchship@couchship-local");
    assert_eq!(p["hook"]["event"], "PermissionRequest");
    assert_eq!(
        p["hook"]["command"],
        "/Applications/CouchShip.app/Contents/MacOS/couchship-core hook"
    );
    assert_eq!(
        std::fs::read_to_string(cfg.join("settings.json")).unwrap(),
        r#"{"theme":"dark"}"#,
        "the plan touched the settings"
    );
    assert!(!t.0.join("data").exists(), "the plan wrote a backup");
}

// ------------------------------------------------------------ ⑥ model again after a restart

/// Model switch: a window that says hello again (Claude Code restarted, a new instance) is handed the
/// model the phone picked once more.
#[test]
fn lrm6_a_window_back_gets_the_picked_model_again() {
    let mut w = world();
    let task = w.hello("s1", "i1", T0);
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "sonnet", "effort": "high" }),
        T0 + 1000,
    );
    let want = CmdKind::Model {
        model: Some("claude-sonnet-5-5".into()),
        effort: Some("high".into()),
    };
    let first = w
        .core
        .next("s1", "i1", T0 + 1100)
        .unwrap()
        .expect("told once");
    assert_eq!(first.kind, want);
    // The window took it; later Claude Code restarts and the window comes back as a new instance.
    w.core.result(
        CmdResult {
            cmd_id: first.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 1200,
    );
    w.hello("s1", "i2", T0 + 60_000);
    let again = w
        .core
        .next("s1", "i2", T0 + 60_100)
        .unwrap()
        .expect("the model is handed again");
    assert_eq!(again.kind, want);
}

/// A reloaded plugin that reports the window's own model before the pick handed again at hello
/// reached it does not turn the window's old model into "the phone's pick" (the phone and the Mac
/// would show it, and the next hello would hand it over): the pick stays, and the window is handed
/// it again, once per plugin instance.
#[test]
fn lrm6b_a_window_sending_its_own_model_keeps_the_pick_and_gets_it_again() {
    let mut w = world();
    let task = w.hello("s1", "i1", T0);
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "sonnet", "effort": "high" }),
        T0 + 1000,
    );
    let want = CmdKind::Model {
        model: Some("claude-sonnet-5-5".into()),
        effort: Some("high".into()),
    };
    let first = w.core.next("s1", "i1", T0 + 1100).unwrap().expect("told");
    w.core.result(
        CmdResult {
            cmd_id: first.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 1200,
    );
    // The plugin reloads (a new instance) and takes the pick handed again at hello…
    w.hello("s1", "i2", T0 + 60_000);
    let again = w
        .core
        .next("s1", "i2", T0 + 60_100)
        .unwrap()
        .expect("handed again");
    assert_eq!(again.kind, want);
    w.core.result(
        CmdResult {
            cmd_id: again.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 60_200,
    );
    // …but its first request still went out with the window's own (the core was away a moment).
    let own = |seq| Events {
        window: "s1".into(),
        instance: "i2".into(),
        events: vec![Event {
            seq,
            at: T0 + 61_000,
            kind: EventKind::Model {
                id: "claude-fable-5-2".into(),
                effort: Some("medium".into()),
                pc_changed: false,
            },
        }],
    };
    w.core.events(own(1), T0 + 61_000).unwrap();
    let t = w.core.ledger().task(&task).unwrap().model.clone();
    assert_eq!(
        (
            t.model.as_deref(),
            t.effort.as_deref(),
            t.model_by.as_deref()
        ),
        (Some("claude-sonnet-5-5"), Some("high"), Some("phone")),
        "the pick stays on the task"
    );
    let resent = w
        .core
        .next("s1", "i2", T0 + 61_100)
        .unwrap()
        .expect("handed once more");
    assert_eq!(resent.kind, want);
    w.core.result(
        CmdResult {
            cmd_id: resent.cmd_id.clone(),
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 61_200,
    );
    // The same instance saying so again is not handed it in a loop.
    w.core.events(own(2), T0 + 62_000).unwrap();
    assert!(
        w.core.next("s1", "i2", T0 + 62_100).unwrap().is_none(),
        "not again"
    );
    // The person changing it in the window still wins.
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i2".into(),
                events: vec![Event {
                    seq: 3,
                    at: T0 + 63_000,
                    kind: EventKind::Model {
                        id: "claude-opus-5-5".into(),
                        effort: Some("max".into()),
                        pc_changed: true,
                    },
                }],
            },
            T0 + 63_000,
        )
        .unwrap();
    let t = w.core.ledger().task(&task).unwrap().model.clone();
    assert_eq!(
        (t.model.as_deref(), t.model_by.as_deref()),
        (Some("claude-opus-5-5"), Some("pc"))
    );
}

// ------------------------------------------------------------ ⑦ session start from the transcript

/// B9, the hook reads the creation time of the `transcript_path` file, and the hello's
/// `session_started_ms`: the hook reads the transcript file's birth; no file or no path, none.
#[test]
fn lrm7_the_hook_reads_the_session_start_from_the_transcript_file() {
    use pocketpane_core::hookcmd::session_started;
    let t = Tmp::new("tr");
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let f = t.0.join("session.jsonl");
    std::fs::write(&f, "{}\n").unwrap();
    let got = session_started(&json!({ "transcript_path": f })).expect("a time");
    assert!(
        got + 2_000 >= before && got <= before + 60_000,
        "{got} vs {before}"
    );
    assert_eq!(
        session_started(&json!({ "transcript_path": t.0.join("gone.jsonl") })),
        None
    );
    assert_eq!(session_started(&json!({})), None);
    assert_eq!(session_started(&json!({ "transcript_path": 5 })), None);
}

/// A window that does not show the pick it uses (a desktop app window the plugin could not switch,
/// or a terminal window) says so with `model_shown`; the task carries `model_window_differs` for
/// the phone's and the Mac's note at the model, gone once the window shows the pick, a new pick is
/// made, or the person changes the window's own.
#[test]
fn lrm6c_a_window_not_showing_the_pick_is_noted_on_the_task_until_it_does() {
    let mut w = world();
    let task = w.hello("s1", "i1", T0);
    let mut seq = 0;
    let mut say = |w: &mut World, kind: EventKind, at: u64| {
        seq += 1;
        w.core
            .events(
                Events {
                    window: "s1".into(),
                    instance: "i1".into(),
                    events: vec![Event { seq, at, kind }],
                },
                at,
            )
            .unwrap();
    };
    let differs = |w: &World| {
        w.core
            .ledger()
            .task(&task)
            .unwrap()
            .model
            .model_window_differs
    };
    // Nobody picked: a window saying it does not show the pick changes nothing.
    say(&mut w, EventKind::ModelShown { shown: false }, T0 + 500);
    assert_eq!(differs(&w), None);
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "opus", "effort": "max" }),
        T0 + 1000,
    );
    say(&mut w, EventKind::ModelShown { shown: false }, T0 + 2000);
    assert_eq!(differs(&w), Some(true));
    let row = serde_json::to_value(w.core.ledger().task(&task).unwrap()).unwrap();
    assert_eq!(
        row["model_window_differs"], true,
        "on the task as the phones get it: {row}"
    );
    // Switched after all.
    say(&mut w, EventKind::ModelShown { shown: true }, T0 + 3000);
    assert_eq!(differs(&w), None);
    let row = serde_json::to_value(w.core.ledger().task(&task).unwrap()).unwrap();
    assert!(
        row.get("model_window_differs").is_none(),
        "left out when not set: {row}"
    );
    // Not shown again, then a new pick: the window says again.
    say(&mut w, EventKind::ModelShown { shown: false }, T0 + 4000);
    assert_eq!(differs(&w), Some(true));
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "sonnet" }),
        T0 + 5000,
    );
    assert_eq!(differs(&w), None, "a new pick starts over");
    // Not shown, then the person changes the window's own: theirs wins, no note.
    say(&mut w, EventKind::ModelShown { shown: false }, T0 + 6000);
    assert_eq!(differs(&w), Some(true));
    say(
        &mut w,
        EventKind::Model {
            id: "claude-haiku-5-5".into(),
            effort: Some("low".into()),
            pc_changed: true,
        },
        T0 + 7000,
    );
    assert_eq!(differs(&w), None);
    say(&mut w, EventKind::ModelShown { shown: false }, T0 + 8000);
    assert_eq!(differs(&w), None, "no pick in use any more");
}

/// Third round: the window closing takes `model_window_differs` with it.
#[test]
fn lrm6d_the_window_closing_drops_the_note() {
    let mut w = world();
    let task = w.hello("s1", "i1", T0);
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "opus", "effort": "max" }),
        T0 + 1000,
    );
    let ev = |seq, kind| Events {
        window: "s1".into(),
        instance: "i1".into(),
        events: vec![Event {
            seq,
            at: T0 + 2000,
            kind,
        }],
    };
    w.core
        .events(ev(1, EventKind::ModelShown { shown: false }), T0 + 2000)
        .unwrap();
    let differs = |w: &World| {
        w.core
            .ledger()
            .task(&task)
            .unwrap()
            .model
            .model_window_differs
    };
    assert_eq!(differs(&w), Some(true));
    w.core
        .events(ev(2, EventKind::SessionEnd { reason: None }), T0 + 3000)
        .unwrap();
    assert_eq!(differs(&w), None);
}
