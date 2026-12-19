//! C21: `couchship-core hook`, the plain fallback hook, against a real core socket.

use pocketpane_core::plugins::{Core, bind, serve};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

async fn core(name: &str) -> (PathBuf, Arc<Core>) {
    let dir = PathBuf::from(format!("/tmp/pph-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let core = core_at(&dir).await;
    (dir, core)
}

/// A core on `dir` as it is (what an earlier core stored there is read back).
async fn core_at(dir: &std::path::Path) -> Arc<Core> {
    let rt = Runtime::start(
        Me {
            id: "d_pc_h".into(),
            agree_priv: [7; 32],
        },
        vec![Peer {
            id: "d_phone_h".into(),
            agree_pub: Me {
                id: "x".into(),
                agree_priv: [9; 32],
            }
            .agree_pub(),
        }],
        Box::new(SqliteStore::open(&dir.join("core.sqlite")).unwrap()),
        || "ep1".into(),
        now_ms(),
    )
    .unwrap();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    std::mem::forget(rx);
    let core = Core::new(rt, tx, Box::new(now_ms), Box::new(|_: &str| None));
    tokio::spawn(serve(
        core.clone(),
        bind(&dir.join("run/plugin.sock")).unwrap(),
    ));
    core
}

fn input(session: &str) -> Value {
    json!({ "session_id": session, "hook_event_name": "PermissionRequest", "cwd": "/work/old",
            "tool_name": "Bash", "tool_input": { "command": "npm test" }, "permission_mode": "default" })
}

/// Runs the hook with `input`; its stdout once it ends.
fn run_hook(dir: &PathBuf, input: Value) -> std::process::Child {
    let mut c = Command::new(env!("CARGO_BIN_EXE_couchship-core"))
        .arg("hook")
        .env("COUCHSHIP_DATA_DIR", dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    c.stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    c
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn h1_card_answered_decision_printed() {
    let (dir, core) = core("h1").await;
    let child = run_hook(&dir, input("w_old"));
    // The card shows up; answer it as the Mac mini window would.
    let t = Instant::now();
    let id = loop {
        let c = core.read(|e| e.ledger().snapshot().cards.first().map(|c| c.id.clone()));
        if let Some(id) = c {
            break id;
        }
        // Starting the hook process can take seconds on a busy machine.
        assert!(
            t.elapsed() < pocketpane_core::ci_time::scaled(Duration::from_secs(30)),
            "no card"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let now = now_ms();
    assert!(core.step(|e| e.ui_answer(&id, "allow", None, now)).unwrap());
    let out = tokio::task::spawn_blocking(move || child.wait_with_output().unwrap())
        .await
        .unwrap();
    assert!(out.status.success());
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        v,
        json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": { "behavior": "allow" } } })
    );
    assert_eq!(core.read(|e| e.hook_only_windows()), ["w_old"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn h2_plugin_loaded_or_no_core_prints_nothing() {
    let (dir, core) = core("h2").await;
    let now = now_ms();
    core.step(|e| {
        e.hello(
            serde_json::from_value::<Hello>(
                json!({"window": "w1", "instance": "i1", "bridge": BRIDGE, "plugin_version": "1",
                "cwd": "/work/new", "surface": "terminal"}),
            )
            .unwrap(),
            None,
            now,
        )
    })
    .unwrap();
    let out = tokio::task::spawn_blocking({
        let dir = dir.clone();
        move || run_hook(&dir, input("w1")).wait_with_output().unwrap()
    })
    .await
    .unwrap();
    assert!(
        out.status.success() && out.stdout.is_empty(),
        "the plugin answers there"
    );
    assert!(core.read(|e| e.ledger().snapshot().cards.is_empty()));
    let _ = std::fs::remove_dir_all(&dir);
    // No core at all: nothing, at once.
    let t = Instant::now();
    let out = tokio::task::spawn_blocking(move || {
        run_hook(&PathBuf::from("/tmp/pph-nothing-here"), input("w2"))
            .wait_with_output()
            .unwrap()
    })
    .await
    .unwrap();
    assert!(out.status.success() && out.stdout.is_empty());
    // "At once": far under the hook's own 300 s limit, with room for a busy machine.
    assert!(t.elapsed() < pocketpane_core::ci_time::scaled(Duration::from_secs(10)));
}

fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap()
}

/// The core goes away with the card waiting and is back a few seconds later (a new version put
/// in place, a crash): the hook says hello to the new one and registers the same card, so the
/// card stays and its answer still reaches the window (2026-12-04; the plugin's COME_BACK_MS).
#[test]
fn h3_core_restarts_with_the_card_waiting_same_card_answered_after() {
    let dir = PathBuf::from(format!("/tmp/pph-{}-h3", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let first = rt();
    let core1 = first.block_on(core_at(&dir));
    let child = run_hook(&dir, input("w_old3"));
    let t = Instant::now();
    let id = loop {
        if let Some(id) = core1.read(|e| e.ledger().snapshot().cards.first().map(|c| c.id.clone()))
        {
            break id;
        }
        assert!(
            t.elapsed() < pocketpane_core::ci_time::scaled(Duration::from_secs(30)),
            "no card"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    // The whole first core is gone: its socket's connections close under the waiting hook.
    drop(core1);
    first.shutdown_background();
    std::thread::sleep(Duration::from_secs(3));
    let second = rt();
    let core2 = second.block_on(core_at(&dir));
    // The hook registers the same card with the new core.
    let t = Instant::now();
    loop {
        let back = core2.read(|e| e.hook_only_windows().contains(&"w_old3".to_string()))
            && core2.read(|e| e.ledger().snapshot().cards.iter().any(|c| c.id == id));
        if back {
            break;
        }
        assert!(
            t.elapsed() < pocketpane_core::ci_time::scaled(Duration::from_secs(15)),
            "the hook did not come back to the new core"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    // Give the re-registration a moment to land, then answer on the computer.
    std::thread::sleep(Duration::from_millis(1500));
    let now = now_ms();
    assert!(
        core2
            .step(|e| e.ui_answer(&id, "allow", None, now))
            .unwrap()
    );
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let v: Value = serde_json::from_slice(&out.stdout).expect("a decision, not let go");
    assert_eq!(
        v,
        json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": { "behavior": "allow" } } })
    );
    drop(core2);
    second.shutdown_background();
    let _ = std::fs::remove_dir_all(&dir);
}
