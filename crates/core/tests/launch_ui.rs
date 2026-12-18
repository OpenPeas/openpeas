//! The Mac UI socket's edges tests/ui_socket.rs leaves open (banners and needs_reopen, actions,
//! notify once per task per 30 s, plan rejected with a reason, retention, presence quiet kept,
//! uninstall stops where it failed, auto-allow changes from the Mac). Helpers copied from
//! tests/ui_socket.rs and tests/account_disabled.rs; the clock is the test's own where time
//! matters.

use pocketpane_core::engine::{Launch, Publish};
use pocketpane_core::pairing::service::{Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store as PairStore};
use pocketpane_core::plugins::{Core, bind};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_core::ui;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::mpsc;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

struct Setup {
    dir: PathBuf,
    sock: PathBuf,
    core: Arc<Core>,
    clock: Arc<AtomicU64>,
    _rx: mpsc::UnboundedReceiver<Publish>,
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn runtime(dir: &Path, now: u64) -> Runtime {
    let store = SqliteStore::open(&dir.join("core.sqlite")).unwrap();
    Runtime::start(
        Me {
            id: "d_pc_ui".into(),
            agree_priv: [7; 32],
        },
        vec![Peer {
            id: "d_phone_ui".into(),
            agree_pub: Me {
                id: "x".into(),
                agree_priv: [9; 32],
            }
            .agree_pub(),
        }],
        Box::new(store),
        || "ep1".into(),
        now,
    )
    .unwrap()
}

async fn start_with(name: &str, pairing: Option<Arc<Pairing>>, fresh: bool) -> Setup {
    let dir = PathBuf::from(format!("/tmp/pplu-{}-{name}", std::process::id()));
    if fresh {
        let _ = std::fs::remove_dir_all(&dir);
    }
    let clock = Arc::new(AtomicU64::new(now_ms()));
    let rt = runtime(&dir, clock.load(Ordering::SeqCst));
    let (tx, rx) = mpsc::unbounded_channel();
    let c = clock.clone();
    let core = Core::new(
        rt,
        tx,
        Box::new(move || c.load(Ordering::SeqCst)),
        Box::new(|_: &str| Some("main".to_string())),
    );
    let sock = dir.join("run/ui.sock");
    let listener = bind(&sock).unwrap();
    tokio::spawn(ui::serve(core.clone(), listener, pairing));
    Setup {
        dir,
        sock,
        core,
        clock,
        _rx: rx,
    }
}

async fn start(name: &str) -> Setup {
    start_with(name, None, true).await
}

async fn http(sock: &Path, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let s = UnixStream::connect(sock).await.unwrap();
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: couchship\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let (mut rd, mut wr) = s.into_split();
    wr.write_all(head.as_bytes()).await.unwrap();
    let mut buf = vec![];
    let _ = rd.read_to_end(&mut buf).await;
    let text = String::from_utf8_lossy(&buf);
    let status: u16 = text.split(' ').nth(1).unwrap().parse().unwrap();
    let b = text.split("\r\n\r\n").nth(1).unwrap_or("");
    (status, serde_json::from_str(b).unwrap_or(Value::Null))
}

async fn state(sock: &Path) -> Value {
    http(sock, "GET", "/v1/state", None).await.1
}

async fn act(sock: &Path, a: Value) -> Value {
    http(sock, "POST", "/v1/action", Some(a)).await.1
}

fn hello(core: &Core, window: &str, instance: &str, surface: &str, cwd: &str) {
    let now = core.now();
    core.step(|e| {
        e.hello(
            Hello {
                window: window.into(),
                instance: instance.into(),
                bridge: BRIDGE,
                plugin_version: "1".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: cwd.into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            now,
        );
    })
    .unwrap();
}

fn card(core: &Core, window: &str, id: &str, tool: &str, input: Value) {
    let now = core.now();
    core.step(|e| {
        e.card(
            CardRequest {
                window: window.into(),
                instance: "i1".into(),
                card_id: id.into(),
                tool: tool.into(),
                input,
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            now,
        )
        .unwrap()
    })
    .unwrap();
}

fn kinds(v: &Value) -> Vec<String> {
    v["banners"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["kind"].as_str().unwrap().to_string())
        .collect()
}

/// A fake account service: every request is recorded; `answers` maps "METHOD path-prefix" to the
/// status and body (the challenge and token always work).
type Seen = Arc<Mutex<Vec<(String, String, String)>>>;
fn fake_service(answers: Vec<(&'static str, u16, &'static str)>, seen: Seen) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            if r.read_line(&mut line).is_err() {
                continue;
            }
            let mut it = line.split(' ');
            let method = it.next().unwrap_or("").to_string();
            let path = it.next().unwrap_or("").to_string();
            let mut len = 0;
            loop {
                let mut h = String::new();
                r.read_line(&mut h).unwrap();
                if h.trim().is_empty() {
                    break;
                }
                if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            r.read_exact(&mut body).unwrap();
            seen.lock().unwrap().push((
                method.clone(),
                path.clone(),
                String::from_utf8_lossy(&body).into_owned(),
            ));
            let key = format!("{method} {path}");
            let (status, out) = if path.ends_with("/challenge") {
                (200, r#"{"nonce":"n1"}"#.to_string())
            } else if let Some((_, st, b)) = answers.iter().find(|(k, _, _)| key.starts_with(k)) {
                (*st, b.to_string())
            } else {
                (
                    404,
                    r#"{"error":{"code":"not_found","message":"x","request_id":"r"}}"#.into(),
                )
            };
            let mut s = s;
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",
                out.len()
            );
        }
    });
    url
}

fn paired(tag: &str, url: String) -> (Arc<Pairing>, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pp-lu-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = PairStore::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    store.create_identity().unwrap();
    store.update(|r| r.linked = Some(true)).unwrap();
    let p = Pairing::new(
        store,
        Options {
            default_server: Some(url),
            computer_name: Some("test".into()),
            poll_wait_sec: 0,
            loops: false,
            allow_http: true,
            extra_headers: vec![],
        },
    );
    (p, dir)
}

// ------------------------------------------------------------ Banners

/// A window opened before the install, reached only through the fallback hook, marks its task
/// `needs_reopen` and makes a `reopen` banner with the count.
#[tokio::test]
async fn lu1_windows_to_reopen() {
    let s = start("lu1").await;
    hello(&s.core, "w1", "i1", "terminal", "/work/a");
    hello(&s.core, "old", "hook:old", "hook", "/work/b");
    let v = state(&s.sock).await;
    let tasks = v["mini"]["tasks"].as_array().unwrap();
    let flagged: Vec<bool> = tasks
        .iter()
        .map(|t| t["needs_reopen"].as_bool().unwrap_or(false))
        .collect();
    assert_eq!(
        flagged.iter().filter(|x| **x).count(),
        1,
        "{:?}",
        v["mini"]["tasks"]
    );
    let b = v["banners"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["kind"] == "reopen")
        .cloned()
        .expect("a reopen banner");
    assert_eq!(b["count"], 1);
}

/// Paired and the relay down is `relay_down`; the account disabled says that instead.
#[tokio::test]
async fn lu2_relay_down_and_account_disabled_banners() {
    let seen: Seen = Arc::default();
    let url = fake_service(
        vec![(
            "POST /v1/devices/",
            403,
            r#"{"error":{"code":"account_disabled","message":"x","request_id":"r"}}"#,
        )],
        seen,
    );
    let (p, pdir) = paired("lu2", url);
    let s = start_with("lu2", Some(p.clone()), true).await;
    s.core.set_relay(false);
    // A drop is said only once it has lasted (2026-12-03: it flashed on every reconnect).
    s.core.relay_tick();
    let v = state(&s.sock).await;
    assert!(
        !kinds(&v).contains(&"relay_down".to_string()),
        "not yet: {:?}",
        v["banners"]
    );
    s.clock
        .fetch_add(pocketpane_core::relay::SHOW_DOWN_AFTER_MS, Ordering::SeqCst);
    s.core.relay_tick();
    let v = state(&s.sock).await;
    assert!(
        kinds(&v).contains(&"relay_down".to_string()),
        "{:?}",
        v["banners"]
    );
    assert!(p.relay_credentials().await.is_err());
    assert!(p.state().account_disabled);
    let v = state(&s.sock).await;
    let k = kinds(&v);
    assert!(k.contains(&"account_disabled".to_string()), "{k:?}");
    assert!(
        !k.contains(&"relay_down".to_string()),
        "account_disabled instead of relay_down: {k:?}"
    );
    let _ = std::fs::remove_dir_all(&pdir);
}

// ------------------------------------------------------------ Notify

/// One notification per task per 30 s.
#[tokio::test]
async fn lu3_one_notification_per_task_per_30_seconds() {
    let s = start("lu3").await;
    hello(&s.core, "w1", "i1", "terminal", "/work/a");
    card(&s.core, "w1", "c1", "Bash", json!({"command": "npm test"}));
    let v = state(&s.sock).await;
    assert_eq!(v["notify"].as_array().unwrap().len(), 1);
    s.clock.fetch_add(10_000, Ordering::SeqCst);
    card(
        &s.core,
        "w1",
        "c2",
        "Bash",
        json!({"command": "npm run lint"}),
    );
    let v = state(&s.sock).await;
    let ids: Vec<&str> = v["notify"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["card_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c1"], "a second notification within 30 s");
    s.clock.fetch_add(25_000, Ordering::SeqCst);
    card(
        &s.core,
        "w1",
        "c3",
        "Bash",
        json!({"command": "npm run e2e"}),
    );
    let v = state(&s.sock).await;
    assert!(
        v["notify"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["card_id"] == "c3"),
        "35 s later a new one pops: {}",
        v["notify"]
    );
}

// ------------------------------------------------------------ Plan rejected

/// `answerCard` `reason`: a plan rejected on the Mac carries the person's words back to the window.
#[tokio::test]
async fn lu4_plan_rejected_with_a_reason_on_the_mac() {
    let s = start("lu4").await;
    hello(&s.core, "w1", "i1", "terminal", "/work/a");
    card(
        &s.core,
        "w1",
        "p1",
        "ExitPlanMode",
        json!({"plan": "1. do it"}),
    );
    let r = act(
        &s.sock,
        json!({"type": "answerCard", "card_id": "p1", "choice": "reject", "reason": "write the test first"}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let now = s.core.now();
    let d = s.core.step(|e| e.decision("p1", now)).unwrap();
    let Decision::Decided { decision } = d else {
        panic!("{d:?}")
    };
    assert_eq!(decision["behavior"], "deny");
    assert!(
        decision["message"]
            .as_str()
            .unwrap()
            .contains("write the test first"),
        "{decision}"
    );
}

// ------------------------------------------------------------ Stop, newTask

/// `stop` and `newTask` go the phones' way — the window gets the stop, the new task is launched.
#[tokio::test]
async fn lu5_stop_and_new_task_from_the_mac() {
    let s = start("lu5").await;
    let (ltx, mut lrx) = mpsc::unbounded_channel::<Launch>();
    s.core.set_launcher(ltx);
    hello(&s.core, "w1", "i1", "terminal", "/work/a");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    let r = act(&s.sock, json!({"type": "stop", "task_id": t})).await;
    assert_eq!(r["ok"], true, "{r}");
    let now = s.core.now();
    let cmd = s
        .core
        .step(|e| e.next("w1", "i1", now))
        .unwrap()
        .unwrap()
        .expect("the stop reaches the window");
    assert_eq!(cmd.kind, CmdKind::Stop);
    let proj = s.dir.join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    let path = proj.to_string_lossy().into_owned();
    assert_eq!(
        act(&s.sock, json!({"type": "addProject", "path": path})).await["ok"],
        true
    );
    let pid = pocketpane_core::engine::project_id(&path);
    let r = act(
        &s.sock,
        json!({"type": "newTask", "project_id": pid, "text": "add a test", "tier": "ask", "worktree": false}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let l = lrx.try_recv().expect("a launch");
    assert_eq!(l.request.text, "add a test");
    assert_eq!(l.request.dir, proj);
    // Files picked beside the words (2026-12-02): in the project first, named in the words.
    let f = s.dir.join("shot.png");
    std::fs::write(&f, b"png").unwrap();
    let new = |files: Value| json!({"type": "newTask", "project_id": pid, "text": "look", "tier": "ask", "worktree": true, "files": files});
    let r = act(&s.sock, new(json!([f]))).await;
    assert_eq!(r["ok"], true, "{r}");
    let l = lrx.try_recv().expect("a launch");
    let put = proj.join(".phone-inbox/shot.png");
    assert_eq!(std::fs::read(&put).unwrap(), b"png");
    assert!(l.request.text.starts_with("look\n\n"));
    assert!(l.request.text.contains(&*put.to_string_lossy()));
    // One that is gone: said which, nothing started.
    let r = act(&s.sock, new(json!([s.dir.join("gone.txt")]))).await;
    assert_eq!((&r["ok"], &r["file"]), (&json!(false), &json!("gone.txt")));
    assert!(lrx.try_recv().is_err(), "nothing started");
}

// ------------------------------------------------------------ Presence quiet

/// `setPresenceQuiet` takes effect at once and is kept over a restart.
#[tokio::test]
async fn lu6_presence_quiet_now_and_after_a_restart() {
    let s = start("lu6").await;
    let r = act(&s.sock, json!({"type": "setPresenceQuiet", "on": false})).await;
    assert_eq!(r["ok"], true);
    let v = state(&s.sock).await;
    assert_eq!(v["settings"]["presence_quiet"], false);
    // The same store opened again, as after a restart.
    let again = runtime(&s.dir, now_ms());
    assert_eq!(again.engine().prefs().presence_quiet, Some(false));
    pocketpane_core::presence::QUIET_WHEN_PRESENT.store(true, Ordering::Relaxed);
}

// ------------------------------------------------------------ Retention

/// B6: changing the days kept drops what is older at once; what is newer stays.
#[tokio::test]
async fn lu7_fewer_days_kept_drops_older_records_at_once() {
    const DAY: u64 = 86_400_000;
    let s = start("lu7").await;
    hello(&s.core, "w1", "i1", "terminal", "/work/a");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    let now = s.core.now();
    let ev = |seq: u64, at: u64, cmd: &str| Event {
        seq,
        at,
        kind: EventKind::ToolStart {
            tool: "Bash".into(),
            call_id: Some(format!("k{seq}")),
            agent: None,
            command: Some(cmd.into()),
            file: None,
            what: None,
            brief: None,
        },
    };
    s.core
        .step(|e| {
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![
                        ev(1, now - 10 * DAY, "ten days ago"),
                        ev(2, now - 3 * DAY, "three days ago"),
                    ],
                },
                now,
            )
        })
        .unwrap()
        .unwrap();
    let cmds = |s: &Setup| -> Vec<String> {
        s.core.read(|e| {
            e.task_detail(&t)
                .commands
                .unwrap_or_default()
                .iter()
                .map(|c| c.command.clone())
                .collect()
        })
    };
    assert_eq!(cmds(&s).len(), 2, "both kept under 30 days");
    let r = act(&s.sock, json!({"type": "setRetentionDays", "days": 7})).await;
    assert_eq!(r["ok"], true);
    assert_eq!(cmds(&s), ["three days ago"]);
    assert_eq!(
        act(&s.sock, json!({"type": "setRetentionDays", "days": 5})).await["error"],
        "bad_days"
    );
}

// ------------------------------------------------------------ Uninstall

/// 6 B6: uninstall goes plugin → hook → settings → account → data; the account step failing stops
/// there, data is not touched, and `settings.uninstall` says which step failed.
#[tokio::test]
async fn lu8_uninstall_stops_at_the_step_that_failed() {
    let seen: Seen = Arc::default();
    let url = fake_service(
        vec![(
            "DELETE /v1/devices/",
            500,
            r#"{"error":{"code":"internal","message":"x","request_id":"r"}}"#,
        )],
        seen.clone(),
    );
    let (p, pdir) = paired("lu8", url);
    let s = start_with("lu8", Some(p), true).await;
    let r = act(&s.sock, json!({"type": "uninstall"})).await;
    assert_eq!(r["ok"], false, "{r}");
    let v = state(&s.sock).await;
    let u = &v["settings"]["uninstall"];
    assert_eq!(u["state"], "stopped", "{u}");
    let steps: Vec<(&str, bool)> = u["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| (x["step"].as_str().unwrap(), x["ok"] == true))
        .collect();
    assert_eq!(
        steps,
        [
            ("plugin", true),
            ("hook", true),
            ("settings", true),
            ("account", false)
        ]
    );
    assert!(
        seen.lock()
            .unwrap()
            .iter()
            .any(|(m, p, _)| m == "DELETE" && p.starts_with("/v1/devices/")),
        "asked the server"
    );
    assert!(
        PairStore::open(&pdir, Box::new(KeyFiles::new(&pdir)))
            .unwrap()
            .identity()
            .is_some(),
        "keys are kept when the account step failed"
    );
    assert!(s.dir.join("core.sqlite").exists(), "data is not touched");
    let _ = std::fs::remove_dir_all(&pdir);
}

// ------------------------------------------------------------ Auto from the Mac

/// On the Mac an allow rule for what always asks is `hits_baseline` with the rule, an added rule
/// can be removed, and the phones' state follows.
#[tokio::test]
async fn lu9_auto_rules_from_the_mac() {
    let s = start("lu9").await;
    let proj = s.dir.join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    let path = proj.to_string_lossy().into_owned();
    hello(&s.core, "w1", "i1", "terminal", &path);
    assert_eq!(
        act(&s.sock, json!({"type": "addProject", "path": path})).await["ok"],
        true
    );
    let pid = pocketpane_core::engine::project_id(&path);
    let r = act(&s.sock, json!({"type": "autoRuleAdd", "project_id": pid, "kind": "allow", "pattern": "git push --force"})).await;
    assert_eq!(
        (r["ok"].as_bool(), r["error"].as_str()),
        (Some(false), Some("hits_baseline")),
        "{r}"
    );
    assert!(r["rule"].is_string(), "{r}");
    let r = act(
        &s.sock,
        json!({"type": "autoRuleAdd", "project_id": pid, "kind": "deny", "pattern": "npm publish"}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    act(&s.sock, json!({"type": "requestAuto"})).await;
    let v = state(&s.sock).await;
    let rules = v["main"]["auto"]["rules"].as_array().unwrap().clone();
    assert_eq!(rules.len(), 1, "{}", v["main"]);
    let id = rules[0]["id"].as_str().unwrap().to_string();
    let r = act(&s.sock, json!({"type": "autoRuleRemove", "rule_id": id})).await;
    assert_eq!(r["ok"], true, "{r}");
    let v = state(&s.sock).await;
    assert_eq!(v["main"]["auto"]["rules"], json!([]));
}
