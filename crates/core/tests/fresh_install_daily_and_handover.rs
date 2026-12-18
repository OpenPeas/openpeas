//! In the core: daily suggestions on for a new install only, the handover to the desktop app never
//! shown as a closed window, no merge or release card guessed from git, the "think again" run's
//! states, the work a window left running told in full, and earlier conversation fetched page by
//! page.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::sync::Tier;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

fn me() -> (Me, Me) {
    (
        Me {
            id: PC.into(),
            agree_priv: [7; 32],
        },
        Me {
            id: PHONE.into(),
            agree_priv: [9; 32],
        },
    )
}

fn fresh() -> Engine {
    let (pc, phone) = me();
    Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    )
}

fn load(saved: &str) -> Engine {
    let (pc, phone) = me();
    Engine::load(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        saved,
    )
    .unwrap()
}

#[test]
fn a_new_install_has_daily_suggestions_on() {
    assert!(
        fresh().prefs().daily,
        "a new install starts with daily suggestions on"
    );
}

#[test]
fn an_install_from_before_keeps_daily_suggestions_off() {
    // A store saved before the settings were kept: no `prefs` in it.
    let mut v: serde_json::Value = serde_json::from_str(&fresh().save()).unwrap();
    v.as_object_mut().unwrap().remove("prefs");
    assert!(
        !load(&v.to_string()).prefs().daily,
        "an older install is not turned on"
    );
}

#[test]
fn daily_suggestions_turned_off_stay_off_after_a_restart() {
    let mut e = fresh();
    e.set_prefs(|p| p.daily = false);
    assert!(!load(&e.save()).prefs().daily);
    let mut e = fresh();
    e.set_prefs(|p| p.daily = true);
    assert!(load(&e.save()).prefs().daily);
}

fn batch(day: &str, rev: u64, titles: &[&str]) -> serde_json::Value {
    let items: Vec<serde_json::Value> = titles
        .iter()
        .enumerate()
        .map(|(i, t)| {
            serde_json::json!({
                "item_id": format!("i_{rev}_{i}"), "stable_key": format!("k_{t}"), "title": t,
                "why": "because", "project": "couchship", "kind": "do",
            })
        })
        .collect();
    serde_json::json!({
        "type": "daily.batch", "schema": 1, "device_id": PC,
        "created_at": "2026-12-07T00:00:00Z", "batch_id": format!("b_{day}_{rev}"),
        "revision": rev, "day": day, "status": "ok",
        "valid_until": "2026-12-08T23:59:59Z", "show_at": "2026-12-07T00:00:00Z",
        "suggestions": items,
    })
}

#[test]
fn think_again_is_thinking_until_its_run_ends_with_how_many_came() {
    let mut e = fresh();
    assert!(e.again_started(T0), "asked: a run starts");
    assert!(
        !e.again_started(T0 + 1),
        "asked again while thinking: that one goes on"
    );
    assert_eq!(e.again().since, Some(T0));
    e.again_ended("added", 3, None, T0 + 60_000);
    assert_eq!(e.again().since, None);
    let last = e.again().last.clone().unwrap();
    assert_eq!((last.outcome, last.added), ("added", 3));
    // A run over without a batch of its own: failed, said why.
    assert!(e.again_started(T0 + 70_000));
    e.again_settled(false, T0 + 80_000);
    let last = e.again().last.clone().unwrap();
    assert_eq!(
        (last.outcome, last.reason.as_deref()),
        ("failed", Some("no_batch"))
    );
    // Never ended: past the limit, failed.
    assert!(e.again_started(T0 + 90_000));
    e.tick(T0 + 90_000 + AGAIN_MAX_MS);
    assert_eq!(
        e.again().last.clone().unwrap().reason.as_deref(),
        Some("timeout")
    );
    // Nothing thinking: a morning run's end changes nothing.
    let before = e.again().last.clone();
    e.again_settled(true, T0 + 100_000);
    assert_eq!(e.again().last, before);
}

#[test]
fn a_think_again_batch_counts_only_the_new_suggestions() {
    let cur = batch("2026-12-07", 1, &["a", "b"]);
    let next = batch("2026-12-07", 2, &["b", "c", "d"]);
    assert_eq!(pocketpane_core::daily::new_count(&cur, &next), 2);
    assert_eq!(
        pocketpane_core::daily::new_count(&cur, &batch("2026-12-07", 3, &["a"])),
        0
    );
}

use pocketpane_protocol::bridge::*;

fn hello(e: &mut Engine, window: &str) -> String {
    e.hello(
        Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.13".into(),
            claude_version: None,
            surface: Some("terminal".into()),
            cwd: "/tmp/cs-1207/couchship".into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        },
        Some("feature".into()),
        T0,
    );
    e.ledger().window(window).unwrap().task_id.clone()
}

fn ev(e: &mut Engine, window: &str, seq: u64, at: u64, kind: EventKind) {
    e.events(
        Events {
            window: window.into(),
            instance: "i1".into(),
            events: vec![Event { seq, at, kind }],
        },
        at,
    )
    .unwrap();
}

/// A tool started: `(tool, call, helper, command, file, what, brief)`.
type Start<'a> = (
    &'a str,
    &'a str,
    Option<&'a str>,
    Option<&'a str>,
    Option<&'a str>,
    Option<&'a str>,
    Option<&'a str>,
);

fn start(x: Start) -> EventKind {
    EventKind::ToolStart {
        tool: x.0.into(),
        call_id: Some(x.1.into()),
        agent: x.2.map(String::from),
        command: x.3.map(String::from),
        file: x.4.map(String::from),
        what: x.5.map(String::from),
        brief: x.6.map(String::from),
    }
}

#[test]
fn a_helper_left_running_is_told_in_full_and_its_report_kept() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    let turn = EventKind::TurnStart {
        turn_id: Some("u1".into()),
        agent: None,
    };
    ev(&mut e, "w1", 1, T0 + 10, turn);
    let sent = (
        "Agent",
        "c1",
        None,
        None,
        None,
        Some("Check the list of changes against the original words"),
        Some(
            "Go through the 7 items against the user's own words, find the missed and the reversed",
        ),
    );
    ev(&mut e, "w1", 2, T0 + 20, start(sent));
    let back = EventKind::ToolDone {
        tool: "Agent".into(),
        call_id: Some("c1".into()),
        is_error: false,
        background_task: Some("a1".into()),
        output_file: None,
        drawing: None,
    };
    ev(&mut e, "w1", 3, T0 + 30, back);
    let req = "/tmp/cs-1207/couchship/docs/requirements.md";
    let pane = "/tmp/cs-1207/couchship/docs/screens/pane.md";
    let read1 = ("Read", "s1", Some("a1"), None, Some(req), None, None);
    ev(&mut e, "w1", 4, T0 + 40, start(read1));
    let cmd = (
        "Bash",
        "s2",
        Some("a1"),
        Some("grep -n x docs"),
        None,
        None,
        None,
    );
    ev(&mut e, "w1", 5, T0 + 50, start(cmd));
    let read2 = ("Read", "s3", Some("a1"), None, Some(pane), None, None);
    ev(&mut e, "w1", 6, T0 + 60, start(read2));
    let left = EventKind::Background {
        n: 1,
        tasks: vec![BackgroundItem {
            id: Some("a1".into()),
            r#type: "subagent".into(),
            what: "Check the list of changes against the original words".into(),
        }],
    };
    ev(&mut e, "w1", 7, T0 + 70, left);
    let d = e.background_detail(&task, "a1").expect("told");
    assert_eq!(d["kind"], "subagent");
    assert_eq!(
        d["what"],
        "Check the list of changes against the original words"
    );
    assert_eq!(
        d["brief"],
        "Go through the 7 items against the user's own words, find the missed and the reversed"
    );
    assert_eq!(d["counts"]["read"], 2);
    assert_eq!(d["counts"]["command"], 1);
    assert_eq!(d["now"]["kind"], "read");
    assert!(d["now"]["what"].as_str().unwrap().ends_with("pane.md"));
    assert_eq!(d["running"], true);
    assert!(d["report"].is_null());
    // Its report: kept, shown once it is over, also after it left the list.
    let report = EventKind::HelperReport {
        agent: "a1".into(),
        status: "completed".into(),
        text: "The 7 items match in the main, with 4 kinds of problems".into(),
    };
    ev(&mut e, "w1", 8, T0 + 80, report);
    let none = EventKind::Background {
        n: 0,
        tasks: vec![],
    };
    ev(&mut e, "w1", 9, T0 + 90, none);
    let d = e.background_detail(&task, "a1").expect("still told");
    assert_eq!(
        d["report"],
        "The 7 items match in the main, with 4 kinds of problems"
    );
    assert_eq!(d["status"], "completed");
    assert_eq!(d["running"], false);
    // A helper's own reads are not the conversation's steps.
    let detail = serde_json::to_value(e.task_detail(&task)).unwrap();
    assert!(
        detail["steps"]
            .as_array()
            .is_none_or(|s| s.iter().all(|x| x["kind"] != "read"))
    );
    // Nothing known: none.
    assert!(e.background_detail(&task, "zz").is_none());
}

#[test]
fn the_conversation_before_a_time_comes_page_by_page_newest_first() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    // Two hundred things said, long enough that they cannot all go in one message.
    for i in 0..200u64 {
        let said = EventKind::Prompt {
            origin: "pc".into(),
            text: format!("{i:03} {}", "w".repeat(300)),
            attachments: None,
            images: None,
        };
        ev(&mut e, "w1", i + 1, T0 + 1000 * (i + 1), said);
    }
    let all = e.task_detail(&task).messages.unwrap_or_default();
    assert!(all.len() > 100, "kept: {}", all.len());
    let before = all[all.len() - 10].at.clone();
    let page = e.detail_before(&task, &before);
    let got = page["messages"].as_array().unwrap();
    assert!(!got.is_empty());
    assert!(
        got.iter()
            .all(|m| m["at"].as_str().unwrap() < before.as_str()),
        "only older ones"
    );
    assert!(
        serde_json::Value::Object(page.clone()).to_string().len() <= DETAIL_BUDGET,
        "one message"
    );
    // The newest older ones; what did not fit is counted as still earlier.
    let last = got.last().unwrap()["at"].as_str().unwrap().to_string();
    assert_eq!(last, all[all.len() - 11].at);
    let left = page["earlier"].as_u64().unwrap() as usize;
    assert_eq!(
        left + got.len(),
        all.len() - 10 + e.task_detail(&task).earlier.unwrap_or(0) as usize
    );
    // Asked again from the oldest it got: the next page, older still.
    let next = e.detail_before(&task, got[0]["at"].as_str().unwrap());
    let more = next["messages"].as_array().unwrap();
    assert!(
        more.iter()
            .all(|m| m["at"].as_str().unwrap() < got[0]["at"].as_str().unwrap())
    );
}

#[test]
fn a_very_long_message_still_comes_shortened_and_the_page_is_never_empty() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    let said = |text: String| EventKind::Prompt {
        origin: "pc".into(),
        text,
        attachments: None,
        images: None,
    };
    ev(
        &mut e,
        "w1",
        1,
        T0 + 1000,
        said(format!("old {}", "x".repeat(10))),
    );
    // A pasted log longer than one message can carry.
    ev(&mut e, "w1", 2, T0 + 2000, said("L".repeat(60_000)));
    ev(&mut e, "w1", 3, T0 + 3000, said("newest".into()));
    let all = e.task_detail(&task).messages.unwrap_or_default();
    let before = all.last().unwrap().at.clone();
    let page = e.detail_before(&task, &before);
    let got = page["messages"].as_array().unwrap();
    assert!(!got.is_empty(), "never an empty page");
    let last = got.last().unwrap()["text"].as_str().unwrap();
    assert!(
        last.starts_with('L') && last.ends_with('…'),
        "the long one, shortened"
    );
    assert!(serde_json::Value::Object(page.clone()).to_string().len() <= DETAIL_BUDGET);
}

/// A command left running in the background (its page showed only its one line): told with the
/// command as it ran and the last lines of its output, also once it is over; only a file Claude
/// Code keeps a background task's output in is read.
#[test]
fn a_background_command_is_told_with_its_command_and_latest_output() {
    let dir = std::env::temp_dir()
        .join(format!("cs-1207-shell-{}", std::process::id()))
        .join("tasks");
    std::fs::create_dir_all(&dir).unwrap();
    let out = dir.join("b9.output");
    let mut text = String::new();
    for i in 1..=30 {
        text.push_str(&format!("\u{1b}[32m▸\u{1b}[0m line {i}\n"));
    }
    text.push_str("progress 10%\rprogress 100%\n\n");
    std::fs::write(&out, &text).unwrap();
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    let turn = EventKind::TurnStart {
        turn_id: Some("u1".into()),
        agent: None,
    };
    ev(&mut e, "w1", 1, T0 + 10, turn);
    let cmd = (
        "Bash",
        "k1",
        None,
        Some("cd apps/mobile/ios && pod install && xcodebuild build"),
        None,
        Some("Build the release version for the simulator"),
        None,
    );
    ev(&mut e, "w1", 2, T0 + 20, start(cmd));
    let back = EventKind::ToolDone {
        tool: "Bash".into(),
        call_id: Some("k1".into()),
        is_error: false,
        background_task: Some("b9".into()),
        output_file: Some(out.to_string_lossy().into_owned()),
        drawing: None,
    };
    ev(&mut e, "w1", 3, T0 + 30, back);
    let left = EventKind::Background {
        n: 1,
        tasks: vec![BackgroundItem {
            id: Some("b9".into()),
            r#type: "shell".into(),
            what: "Build the release version for the simulator".into(),
        }],
    };
    ev(&mut e, "w1", 4, T0 + 40, left);
    let d = e.background_detail(&task, "b9").expect("told");
    assert_eq!(d["kind"], "shell");
    assert_eq!(d["what"], "Build the release version for the simulator");
    assert_eq!(
        d["command"],
        "cd apps/mobile/ios && pod install && xcodebuild build"
    );
    assert_eq!(d["running"], true);
    let lines: Vec<&str> = d["output"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l.as_str().unwrap())
        .collect();
    assert_eq!(lines.len(), SHELL_TAIL_LINES, "the last 20 lines");
    assert_eq!(
        lines.last().copied(),
        Some("progress 100%"),
        "a line redrawn in place: its last state; blank end dropped"
    );
    assert_eq!(
        lines[lines.len() - 2],
        "▸ line 30",
        "colour codes taken off"
    );
    // Over: still told, not running.
    let none = EventKind::Background {
        n: 0,
        tasks: vec![],
    };
    ev(&mut e, "w1", 5, T0 + 50, none);
    let d = e.background_detail(&task, "b9").expect("still told");
    assert_eq!(d["running"], false);
    assert_eq!(
        d["command"],
        "cd apps/mobile/ios && pod install && xcodebuild build"
    );
    // Only a background task's own output file is read.
    let other = dir.parent().unwrap().join("notes.txt");
    std::fs::write(&other, "x").unwrap();
    assert!(shell_tail(&other.to_string_lossy()).is_none());
    assert!(
        shell_tail("tasks/b9.output").is_none(),
        "not a relative path"
    );
    let _ = std::fs::remove_dir_all(dir.parent().unwrap());
}

/// A window's own Claude Code mode shows on its task (a window started in the desktop app's Auto
/// showed "ask every time"): auto mode -> official automatic; switched to the mode that asks -> ask every time;
/// CouchShip's own regular automatic left as set.
#[test]
fn a_window_in_claude_codes_auto_mode_shows_official() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    let tier = |e: &Engine| e.ledger().task(&task).unwrap().tier;
    assert_eq!(
        tier(&e),
        Tier::Ask,
        "started outside CouchShip: ask every time until its mode is seen"
    );
    e.pre_tool_in(
        "w1",
        "i1",
        "Read",
        &serde_json::json!({}),
        Some("auto"),
        T0 + 10,
    )
    .unwrap();
    assert_eq!(tier(&e), Tier::Official);
    e.pre_tool_in(
        "w1",
        "i1",
        "Read",
        &serde_json::json!({}),
        Some("default"),
        T0 + 20,
    )
    .unwrap();
    assert_eq!(tier(&e), Tier::Ask);
    // "Allow everything" and the like: no tier of CouchShip's for them, left as is.
    e.pre_tool_in(
        "w1",
        "i1",
        "Read",
        &serde_json::json!({}),
        Some("bypassPermissions"),
        T0 + 30,
    )
    .unwrap();
    assert_eq!(tier(&e), Tier::Ask);
}

/// The plugin says `bypassPermissions` for a call Claude Code let through with nobody asked,
/// whatever mode the window is in (it is what the refusals go by); that is not the window's mode,
/// and its task goes on showing the window's own.
#[test]
fn a_call_let_through_unasked_does_not_change_the_mode_a_task_shows() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    let mode = |e: &Engine| e.ledger().task(&task).unwrap().mode.clone();
    let tier = |e: &Engine| e.ledger().task(&task).unwrap().tier;
    let check = |permission_mode: Option<&str>, window_mode: Option<&str>| CheckRequest {
        window: "w1".into(),
        instance: "i1".into(),
        tool: "Write".into(),
        input: serde_json::json!({}),
        permission_mode: permission_mode.map(Into::into),
        window_mode: window_mode.map(Into::into),
    };
    let mut at = T0 + 10;
    let mut send = |e: &mut Engine, c: CheckRequest| {
        at += 1;
        e.pre_tool_shown(
            &c.window,
            &c.instance,
            &c.tool,
            &c.input,
            c.permission_mode.as_deref(),
            c.shown_mode(),
            at,
        )
        .unwrap();
    };
    // The window runs in Claude Code's auto mode, and says so.
    send(&mut e, check(Some("auto"), Some("auto")));
    assert_eq!(mode(&e).as_deref(), Some("auto"));
    assert_eq!(tier(&e), Tier::Official);
    // A call let through unasked: the stand-in beside the window's own mode.
    send(&mut e, check(Some("bypassPermissions"), Some("auto")));
    assert_eq!(mode(&e).as_deref(), Some("auto"));
    // The plugin has not heard the window's mode yet (just loaded): nothing to show.
    send(&mut e, check(Some("bypassPermissions"), None));
    assert_eq!(mode(&e).as_deref(), Some("auto"));
    assert_eq!(e.prefs().last_mode.as_deref(), Some("auto"));
    // An older plugin sends no `window_mode`: its other modes are the window's, as before.
    send(&mut e, check(Some("acceptEdits"), None));
    assert_eq!(mode(&e).as_deref(), Some("acceptEdits"));
    // The window really switched to "allow everything": its own hooks say so.
    send(
        &mut e,
        check(Some("bypassPermissions"), Some("bypassPermissions")),
    );
    assert_eq!(mode(&e).as_deref(), Some("bypassPermissions"));
}

/// The modes are Claude Code's own five. A task shows the mode its window says (acceptEdits, plan
/// and bypassPermissions too), and a new task starts as the person last had it on this computer;
/// with none known, in Claude Code's auto mode.
#[test]
fn a_task_shows_its_windows_own_mode_and_new_tasks_start_as_the_computer_last_had_it() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    let mode = |e: &Engine| e.ledger().task(&task).unwrap().mode.clone();
    assert_eq!(e.prefs().last_mode, None);
    for (i, m) in [
        "acceptEdits",
        "plan",
        "bypassPermissions",
        "dontAsk",
        "default",
        "auto",
    ]
    .iter()
    .enumerate()
    {
        e.pre_tool_in(
            "w1",
            "i1",
            "Read",
            &serde_json::json!({}),
            Some(m),
            T0 + 10 + i as u64,
        )
        .unwrap();
        assert_eq!(mode(&e).as_deref(), Some(*m));
        assert_eq!(e.prefs().last_mode.as_deref(), Some(*m));
    }
    // The command line's word for the asking mode is the same mode.
    e.pre_tool_in(
        "w1",
        "i1",
        "Read",
        &serde_json::json!({}),
        Some("manual"),
        T0 + 40,
    )
    .unwrap();
    assert_eq!(mode(&e).as_deref(), Some("default"));
    // Something that is no mode changes nothing.
    e.pre_tool_in(
        "w1",
        "i1",
        "Read",
        &serde_json::json!({}),
        Some("whatever"),
        T0 + 50,
    )
    .unwrap();
    assert_eq!(mode(&e).as_deref(), Some("default"));
}
