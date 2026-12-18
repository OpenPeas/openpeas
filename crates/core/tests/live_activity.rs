//! C18: the summary the computer gives the account service for the Dynamic Island, by the phone's
//! own rules (apps/mobile/src/liveactivity/state.ts); the cases are state.test.ts's, moved here.

use pocketpane_core::liveactivity::*;
use pocketpane_protocol::sync::*;
use serde_json::{Value, json};

fn card(v: Value) -> Card {
    serde_json::from_value(v).unwrap()
}

fn cmd_card(id: &str, since: &str, cmd: &str, title: Option<&str>) -> Card {
    let mut v = json!({"id": id, "kind": "permission", "task_id": "t1", "since": since, "choices": ["allow", "deny"], "tool": "bash", "command": cmd});
    if let Some(t) = title {
        v["title"] = json!(t);
    }
    card(v)
}

fn task(id: &str, name: &str, busy: bool, last: &str) -> Task {
    serde_json::from_value(
        json!({"id": id, "name": name, "project": "p", "stage": "doing", "busy": busy,
        "window": "open", "tier": "ask", "last_activity": last}),
    )
    .unwrap()
}

fn snap(cards: Vec<Card>, tasks: Vec<Task>) -> Snapshot {
    Snapshot {
        epoch: "e".into(),
        version: 1,
        computer: None,
        cards,
        tasks,
        projects: None,
    }
}

#[test]
fn la1_nothing_waiting_or_running_is_none() {
    assert_eq!(
        summary(&snap(vec![], vec![task("t1", "x", false, "")]), false),
        None
    );
}

#[test]
fn la2_command_the_latest_asked_head_cut_allow() {
    // state.test.ts, running a command
    let cmd = "node chaos.mjs --drop 0.3 --duration 60 --reconnect-every 5 --seed 42 --out ./logs/chaos-run.json --summary ./logs/summary.md";
    let s = summary(
        &snap(
            vec![
                cmd_card("c2", "2026-11-09T09:50:00Z", "ls", None),
                cmd_card(
                    "c1",
                    "2026-11-09T10:00:00Z",
                    cmd,
                    Some("check that no message is lost on a disconnect"),
                ),
            ],
            vec![task(
                "t1",
                "relay disconnect test",
                true,
                "2026-11-09T10:00:00Z",
            )],
        ),
        false,
    )
    .unwrap();
    assert_eq!(
        (
            s["waiting"].as_u64(),
            s["running"].as_u64(),
            s["quiet"].as_bool()
        ),
        // Its only task has cards waiting: it counts as waiting, not "running".
        (Some(2), Some(0), Some(false))
    );
    let top = &s["top"];
    assert_eq!(top["card"], "c1");
    assert_eq!(
        (top["task_id"].as_str(), top["task"].as_str()),
        (Some("t1"), Some("relay disconnect test"))
    );
    assert_eq!(top["since"], 1_794_218_400);
    assert_eq!(
        (top["k"].as_str(), top["t"].as_str(), top["act"].as_str()),
        (
            Some("cmd"),
            Some("check that no message is lost on a disconnect"),
            Some("allow")
        )
    );
    let head = top["cmd"].as_str().unwrap();
    assert_eq!(head.chars().count(), 100);
    assert!(head.ends_with('…'));
    assert!(
        top.get("pc_id").is_none() && top.get("pc").is_none(),
        "the server fills those"
    );
    assert!(s.get("latest").is_none(), "latest only when nothing waits");
}

#[test]
fn la3_secrets_never_go_out() {
    // state.test.ts, commands that look like they carry a key(fake values, two built from pieces as there).
    let bearer = format!(
        "curl -H \"Authorization: Bearer {}{}\" https://api.example.com",
        "abcdefgh", "12345678"
    );
    let aws = format!(
        "aws configure set aws_secret_access_key {}{}",
        "AKIA", "ABCDEFGHIJKLMNOP"
    );
    for cmd in [
        bearer.as_str(),
        "export OPENAI_API_KEY=sk-abcdefghijklmnop",
        "mysql -uroot -pS3cret db",
        "git clone https://bob:hunter2@github.com/x/y.git",
        "psql --password=abc",
        "echo ghp_abcdefghijklmnopqrstuvwxyz0123",
        "DB_PASSWORD=x npm start",
        aws.as_str(),
    ] {
        assert!(looks_secret(cmd), "{cmd}");
        let s = summary(
            &snap(
                vec![cmd_card(
                    "c1",
                    "2026-11-09T10:00:00Z",
                    cmd,
                    Some("deploy to the test server"),
                )],
                vec![task("t1", "deploy test", false, "")],
            ),
            false,
        )
        .unwrap();
        assert!(s["top"].get("cmd").is_none(), "{cmd}");
        assert_eq!(
            (s["top"]["act"].as_str(), s["top"]["t"].as_str()),
            (Some("open"), Some("deploy to the test server"))
        );
    }
    for cmd in [
        "ls -la",
        "pnpm test --filter mobile",
        "git log --author=me -5",
        "node apps/mobile/scripts/dev-fake-pc.ts",
    ] {
        assert!(!looks_secret(cmd), "not a secret: {cmd}");
    }
    assert_eq!(cmd_head("a\n  b"), "a b");
    assert_eq!(cmd_head(&"x".repeat(100)), "x".repeat(100));
    assert_eq!(cmd_head(&"中".repeat(101)).chars().count(), 100); // zh-ok
}

#[test]
fn la4_questions_and_the_rest() {
    let q = |labels: &[&str], extra: Value| {
        let mut v = json!({"id": "q1", "kind": "question", "task_id": "t1", "question": "Which background colour for the homepage?", "since": "2026-11-09T10:11:00Z",
            "options": labels.iter().enumerate().map(|(i, l)| json!({"id": format!("o{i}"), "label": l})).collect::<Vec<_>>()});
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        let s = summary(
            &snap(
                vec![card(v)],
                vec![task("t1", "homepage redesign", false, "")],
            ),
            false,
        )
        .unwrap();
        s["top"].clone()
    };
    let t = q(&["Warm", "Grey", "System"], json!({}));
    assert_eq!(
        (t["k"].as_str(), t["t"].as_str(), t["act"].as_str()),
        (
            Some("question"),
            Some("Which background colour for the homepage?"),
            Some("options")
        )
    );
    assert_eq!(
        t["opts"],
        json!([{"id": "o0", "label": "Warm"}, {"id": "o1", "label": "Grey"}, {"id": "o2", "label": "System"}])
    );
    assert_eq!(
        q(&["a", "b", "c", "d"], json!({}))["act"],
        "open",
        "4 options"
    );
    assert_eq!(
        q(&["run all the tests first and then decide"], json!({}))["act"],
        "open",
        "too wide"
    );
    assert_eq!(q(&["Warm", "Grey"], json!({"multi": true}))["act"], "open");
    assert_eq!(
        q(&["Warm", "Grey"], json!({"free_text": true}))["act"],
        "open"
    );
    assert_eq!(q(&["Warm", "Gray"], json!({}))["act"], "options");
    let one = |v: Value| {
        summary(
            &snap(vec![card(v)], vec![task("t1", "x", false, "")]),
            false,
        )
        .unwrap()["top"]
            .clone()
    };
    let e = one(
        json!({"id": "e", "kind": "permission", "tool": "edit", "file": "App.tsx", "task_id": "t1", "since": "2026-11-09T10:00:00Z", "choices": ["allow", "deny"]}),
    );
    assert_eq!(
        (e["k"].as_str(), e["t"].as_str(), e["act"].as_str()),
        (Some("edit"), Some("App.tsx"), Some("open"))
    );
    let p = one(
        json!({"id": "p", "kind": "plan", "title": "split the ledger", "task_id": "t1", "since": "2026-11-09T10:00:00Z", "choices": ["approve", "reject"]}),
    );
    assert_eq!(
        (p["k"].as_str(), p["t"].as_str(), p["act"].as_str()),
        (Some("plan"), Some("split the ledger"), Some("open"))
    );
    let w = one(
        json!({"id": "w", "kind": "permission", "tool": "web_fetch", "url": "https://x", "task_id": "t1", "since": "2026-11-09T10:00:00Z", "choices": ["allow", "deny"]}),
    );
    assert_eq!(
        (w["k"].as_str(), w["act"].as_str()),
        (Some("web"), Some("allow"))
    );
    let tool = one(
        json!({"id": "x", "kind": "permission", "tool": "mcp__db__query", "task_id": "t1", "since": "2026-11-09T10:00:00Z", "choices": ["allow", "deny"]}),
    );
    assert_eq!(
        (tool["k"].as_str(), tool["t"].as_str()),
        (Some("tool"), Some("mcp__db__query"))
    );
}

#[test]
fn la5_only_running_latest_and_quiet() {
    // state.test.ts, only running: the latest-touched task's name, no top.
    let s = summary(
        &snap(
            vec![],
            vec![
                task("t1", "old", true, "2026-11-09T09:00:00Z"),
                task("t2", "homepage redesign", true, "2026-11-09T10:00:00Z"),
            ],
        ),
        true,
    )
    .unwrap();
    assert_eq!(
        (s["waiting"].as_u64(), s["running"].as_u64()),
        (Some(0), Some(2))
    );
    assert_eq!(s["latest"], "homepage redesign");
    assert!(s.get("top").is_none());
    assert_eq!(s["quiet"], true, "the person is at the computer: no sound");
}

#[test]
fn la6_report_on_change_and_every_5_minutes_seq_up_zeros_once() {
    // Report on every change; without one every 5 minutes (the server's heartbeat); `seq` goes up;
    // nothing left: one report with zeros (the server ends the island), then quiet except the
    // heartbeat.
    let mut r = Reporter::default();
    let a = json!({"waiting": 1, "running": 0, "quiet": false, "top": {"card": "c1"}});
    let b = json!({"waiting": 2, "running": 0, "quiet": false, "top": {"card": "c1"}});
    let first = r.next(Some(a.clone()), 0).unwrap();
    assert_eq!(
        (first["seq"].as_u64(), first["waiting"].as_u64()),
        (Some(1), Some(1))
    );
    assert!(r.next(Some(a.clone()), 2_000).is_none(), "nothing changed");
    assert_eq!(r.next(Some(b.clone()), 4_000).unwrap()["seq"], 2);
    let beat = r.next(Some(b.clone()), 4_000 + 300_000).unwrap();
    assert_eq!(
        (beat["seq"].as_u64(), beat["waiting"].as_u64()),
        (Some(3), Some(2)),
        "5 minutes: the same again"
    );
    let zero = r.next(None, 310_000).unwrap();
    assert_eq!(
        (zero["waiting"].as_u64(), zero["running"].as_u64()),
        (Some(0), Some(0))
    );
    assert!(zero.get("top").is_none());
    assert!(r.next(None, 312_000).is_none());
}

#[test]
fn la_running_counts_as_the_home_page() {
    // "4 running" on the lock screen with nothing on the home page. Swiped away, waiting in its
    // window's own dialog, or with a card waiting here: not "running".
    let mut hidden = task("t2", "hidden", true, "2026-11-09T10:00:00Z");
    hidden.hidden = true;
    let mut in_dialog = task("t3", "waits in its window", true, "2026-11-09T10:00:00Z");
    in_dialog.waiting_in_window = Some(true);
    let asking = task("t1", "has a card waiting", true, "2026-11-09T10:00:00Z");
    let busy = task("t4", "really running", true, "2026-11-09T10:01:00Z");
    let s = summary(
        &snap(
            vec![cmd_card("c1", "2026-11-09T10:00:00Z", "ls", None)],
            vec![hidden, in_dialog, asking, busy],
        ),
        false,
    )
    .unwrap();
    assert_eq!(s["running"].as_u64(), Some(1), "{s}");
    assert_eq!(
        s["waiting"].as_u64(),
        Some(2),
        "the card and the window's own dialog"
    );
}

#[test]
fn la_put_off_and_archived_count_as_the_home_page() {
    // Lock screen "2 waiting for you · 1 running", nothing on the home page: a card put off with
    // "later" whose window also stands in its own dialog is neither waiting nor running; one
    // put off in its window ("leave it") is not waiting; an archived project's task is not running.
    // The same cases as state.test.ts on the phone (sync/counts.ts).
    let mut later_card = cmd_card("c1", "2026-11-09T10:00:00Z", "ls", None);
    later_card.later = Some(true);
    let mut put_off = task("t1", "put off", true, "2026-11-09T10:00:00Z");
    put_off.waiting_in_window = Some(true);
    let mut not_now = task("t2", "not now", false, "2026-11-09T10:00:00Z");
    not_now.in_window = Some(
        serde_json::from_value(json!({"waits_for": "permission", "place": "terminal",
            "since": "2026-11-09T10:00:00Z", "why": "not_here", "can_open": true,
            "can_stop": true, "later": true}))
        .unwrap(),
    );
    let mut archived = task("t3", "in an archived project", true, "2026-11-09T10:00:00Z");
    archived.project = "old".into();
    let mut s = snap(vec![later_card], vec![put_off, not_now, archived]);
    s.computer = Some(
        serde_json::from_value(json!({"label": "Mac", "quota": {"h5": null, "d7": null},
            "today_tokens": null, "archived_projects": ["old"]}))
        .unwrap(),
    );
    assert_eq!(waiting_count(&s), 0);
    assert!(
        summary(&s, false).is_none(),
        "nothing waits, nothing runs: the island folds away"
    );
    // The same window waiting in its dialog, not put off: one waiting, still not running.
    s.tasks[1].in_window.as_mut().unwrap().later = None;
    assert_eq!(waiting_count(&s), 1);
    let v = summary(&s, false).unwrap();
    assert_eq!(
        (v["waiting"].as_u64(), v["running"].as_u64()),
        (Some(1), Some(0)),
        "{v}"
    );
}
