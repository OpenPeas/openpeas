//! The Mac UI socket — the usage page's money takes Claude Code's own figure first, the settings
//! errors say which (B6), `GET /v1/qr` gives the pairing code's picture, what the Mac does to
//! devices goes into the operation log (`log`), and `COUCHSHIP_DATA_DIR` moves the socket the hook
//! talks to. Helpers copied from tests/launch_r_ui.rs and tests/launch_r_service.rs.

use pocketpane_core::engine::Publish;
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
    _rx: mpsc::UnboundedReceiver<Publish>,
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn start(name: &str, pairing: Option<Arc<Pairing>>) -> Setup {
    let dir = PathBuf::from(format!("/tmp/pplr2-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = SqliteStore::open(&dir.join("core.sqlite")).unwrap();
    let rt = Runtime::start(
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
        now_ms(),
    )
    .unwrap();
    let (tx, rx) = mpsc::unbounded_channel();
    let core = Core::new(
        rt,
        tx,
        Box::new(now_ms),
        Box::new(|_: &str| Some("main".to_string())),
    );
    let sock = dir.join("run/ui.sock");
    let listener = bind(&sock).unwrap();
    tokio::spawn(ui::serve(core.clone(), listener, pairing));
    Setup {
        dir,
        sock,
        core,
        _rx: rx,
    }
}

/// One request: status, the headers' text, the body.
async fn raw(sock: &Path, method: &str, path: &str, body: Option<Value>) -> (u16, String, String) {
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
    let text = String::from_utf8_lossy(&buf).into_owned();
    let status: u16 = text.split(' ').nth(1).unwrap().parse().unwrap();
    let (h, b) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    (status, h.to_ascii_lowercase(), b.to_string())
}

async fn act(sock: &Path, a: Value) -> Value {
    serde_json::from_str(&raw(sock, "POST", "/v1/action", Some(a)).await.2).unwrap_or(Value::Null)
}

async fn state(sock: &Path) -> Value {
    serde_json::from_str(&raw(sock, "GET", "/v1/state", None).await.2).unwrap_or(Value::Null)
}

fn hello(core: &Core) {
    let now = now_ms();
    core.step(|e| {
        e.hello(
            Hello {
                window: "w1".into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1".into(),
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
        )
    })
    .unwrap();
}

fn events(core: &Core, ev: Value) {
    let now = now_ms();
    let ev: Events =
        serde_json::from_value(json!({"window": "w1", "instance": "i1", "events": ev})).unwrap();
    core.step(|e| e.events(ev, now)).unwrap().unwrap();
}

#[derive(Debug, Clone)]
struct Req {
    method: String,
    path: String,
}

type Seen = Arc<Mutex<Vec<Req>>>;
type Answer = Box<dyn Fn(&Req) -> (u16, String) + Send>;

fn fake(answer: Answer, seen: Seen) -> String {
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
            let req = Req { method, path };
            seen.lock().unwrap().push(req.clone());
            let (status, out) = if req.path.ends_with("/challenge") {
                (200, r#"{"nonce":"n1"}"#.to_string())
            } else {
                answer(&req)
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

fn pairing(dir: &Path, url: String) -> Arc<Pairing> {
    let store = PairStore::open(dir, Box::new(KeyFiles::new(dir))).unwrap();
    store.create_identity().unwrap();
    store.update(|r| r.linked = Some(true)).unwrap();
    Pairing::new(
        store,
        Options {
            default_server: Some(url),
            computer_name: Some("test".into()),
            poll_wait_sec: 0,
            loops: false,
            allow_http: true,
            extra_headers: vec![],
        },
    )
}

fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("pp-lr2u-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

// ------------------------------------------------------------ every request counted

/// `main.periods`: one request priced at $4 here, while Claude Code itself says the session cost
/// $5: each period's money is ours, $4 (reports no longer use the figure Claude Code reports itself).
#[tokio::test]
async fn lr2u1_the_usage_periods_count_every_request() {
    let s = start("lr2u1", None).await;
    hello(&s.core);
    let now = now_ms();
    events(
        &s.core,
        // The window's first figure is only where it starts (usage.rs, what a window spent before
        // the install is not today's).
        json!([
            {"seq": 1, "at": now, "kind": "measure", "rate_limits": [], "cost_usd": 0.0},
            {"seq": 2, "at": now, "kind": "usage", "model": "claude-opus-5-5", "input_tokens": 1_000_000,
             "output_tokens": 0, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0},
            {"seq": 3, "at": now, "kind": "measure", "rate_limits": [], "cost_usd": 5.0}
        ]),
    );
    act(&s.sock, json!({"type": "requestUsage", "range": "day"})).await;
    let v = state(&s.sock).await;
    let p = &v["main"]["periods"];
    for range in ["day", "week", "month"] {
        assert_eq!(p[range]["usd"], 4.0, "{range}: {}", p[range]);
    }
}

// ------------------------------------------------------------ Error codes

/// B6: the error says which: `bad_days`, `bad_time`; a good value is taken.
#[tokio::test]
async fn lr2u2_settings_errors_say_bad_days_and_bad_time() {
    let s = start("lr2u2", None).await;
    let r = act(&s.sock, json!({"type": "setRetentionDays", "days": 5})).await;
    assert_eq!(
        (r["ok"].clone(), r["error"].clone()),
        (json!(false), json!("bad_days")),
        "{r}"
    );
    let r = act(
        &s.sock,
        json!({"type": "setDaily", "on": true, "time": "25:00"}),
    )
    .await;
    assert_eq!(
        (r["ok"].clone(), r["error"].clone()),
        (json!(false), json!("bad_time")),
        "{r}"
    );
    let r = act(&s.sock, json!({"type": "setRetentionDays", "days": 90})).await;
    assert_eq!(r["ok"], true, "{r}");
    let r = act(
        &s.sock,
        json!({"type": "setDaily", "on": true, "time": "07:30"}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
}

// ------------------------------------------------------------ Qr

/// `GET /v1/qr`, the pairing code's image: with a code shown it is an SVG of it.
#[tokio::test]
async fn lr2u3_the_qr_is_the_codes_svg() {
    let pdir = tmp("lr2u3");
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req| {
            if r.method == "POST" && r.path == "/v1/pc-offers" {
                (
                    201,
                    r#"{"offer_id":"o_1","expires_at":"2099-01-01T00:00:00Z"}"#.into(),
                )
            } else {
                (200, "{}".into())
            }
        }),
        seen,
    );
    let p = pairing(&pdir, url);
    p.show_code().await;
    let code = p.state().code.expect("a code");
    let s = start("lr2u3", Some(p)).await;
    let (status, head, body) = raw(&s.sock, "GET", "/v1/qr", None).await;
    assert_eq!(status, 200, "{body}");
    assert!(head.contains("content-type: image/svg+xml"), "{head}");
    assert!(body.contains("<svg"), "{body}");
    assert_eq!(body, code.svg);
    let _ = std::fs::remove_dir_all(&pdir);
}

// ------------------------------------------------------------ Log of devices

/// `log` kinds include `remove_device` and `rename`; what is done on the Mac has `device` = `pc`: removing and
/// renaming a phone on the Mac (APDM) is in the operation log.
#[tokio::test]
async fn lr2u4_removing_and_renaming_a_device_on_the_mac_is_logged() {
    let pdir = tmp("lr2u4");
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req| {
            if r.method == "GET" && r.path.starts_with("/v1/devices") {
                (200, r#"{"devices":[]}"#.into())
            } else {
                (200, "{}".into())
            }
        }),
        seen,
    );
    let p = pairing(&pdir, url);
    let s = start("lr2u4", Some(p)).await;
    let r = act(
        &s.sock,
        json!({"type": "renameDevice", "id": "d_phone_ui", "label": "Work iPhone"}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let r = act(&s.sock, json!({"type": "removeDevice", "id": "d_phone_ui"})).await;
    assert_eq!(r["ok"], true, "{r}");
    let log = s.core.read(|e| e.log_items());
    let kinds: Vec<&str> = log.iter().filter_map(|x| x["kind"].as_str()).collect();
    assert!(
        kinds.contains(&"rename") && kinds.contains(&"remove_device"),
        "the log has {kinds:?}"
    );
    assert!(
        log.iter().all(|x| x["device"] == "pc"),
        "done on the Mac: {log:?}"
    );
    let _ = std::fs::remove_dir_all(&pdir);
}

// ------------------------------------------------------------ COUCHSHIP_DATA_DIR

/// `couchship-core hook` with the variable set talks to that folder's socket (and not the one under
/// HOME).
#[test]
fn lr2u5_the_data_dir_variable_moves_the_hooks_socket() {
    use std::os::unix::net::UnixListener;
    let d = PathBuf::from(format!("/tmp/pplr2-{}-dd", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(d.join("run")).unwrap();
    let l = UnixListener::bind(d.join("run/plugin.sock")).unwrap();
    let got = Arc::new(Mutex::new(String::new()));
    let g = got.clone();
    std::thread::spawn(move || {
        if let Ok((mut s, _)) = l.accept() {
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap_or(0);
            *g.lock().unwrap() = String::from_utf8_lossy(&buf[..n]).into_owned();
            let body = r#"{"accept":false}"#;
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    let home = d.join("home");
    std::fs::create_dir_all(&home).unwrap();
    let mut c = std::process::Command::new(env!("CARGO_BIN_EXE_couchship-core"))
        .arg("hook")
        .env("HOME", &home)
        .env("COUCHSHIP_DATA_DIR", &d)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    c.stdin
        .take()
        .unwrap()
        .write_all(
            json!({"session_id": "w-dd", "tool_name": "Bash", "tool_input": {"command": "ls"},
                "cwd": "/work/p", "permission_mode": "default"})
            .to_string()
            .as_bytes(),
        )
        .unwrap();
    let out = c.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(0));
    let req = got.lock().unwrap().clone();
    assert!(
        req.starts_with("POST /v1/hello"),
        "the hook did not talk to $COUCHSHIP_DATA_DIR/run/plugin.sock: {req:?}"
    );
    assert!(req.contains("w-dd"), "{req}");
    let _ = std::fs::remove_dir_all(&d);
}

// ------------------------------------------------------------ the main window's asks (the core half)

fn bump_patch(v: &str) -> String {
    let mut p: Vec<u64> = v.split('.').map(|x| x.parse().unwrap_or(0)).collect();
    if let Some(last) = p.last_mut() {
        *last += 1;
    }
    p.iter().map(u64::to_string).collect::<Vec<_>>().join(".")
}

async fn with_min_mac(tag: &str, min: String) -> (Setup, PathBuf) {
    let pdir = tmp(tag);
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(move |r: &Req| {
            if r.path == "/v1/server-config" {
                (
                    200,
                    json!({"name": "Official", "api_version": 8, "login_methods": ["email"],
                        "min_app_version": {"mac": min}})
                    .to_string(),
                )
            } else {
                (200, "{}".into())
            }
        }),
        seen,
    );
    let p = pairing(&pdir, url);
    p.load_server_info().await;
    (start(tag, Some(p)).await, pdir)
}

/// Core half; B9 `min_version`: the Mac's own version exactly the server's `min_app_version.mac` is
/// fine, no banner; one patch above it is the "update" banner.
#[tokio::test]
async fn lr2u6_min_version_equal_is_no_banner_one_above_is() {
    assert!(!pocketpane_core::engine::version_newer(
        ui::VERSION,
        ui::VERSION
    ));
    let (s, d) = with_min_mac("lr2u6a", ui::VERSION.to_string()).await;
    let b = state(&s.sock).await["banners"].clone();
    assert!(
        !b.as_array()
            .unwrap()
            .iter()
            .any(|x| x["kind"] == "min_version"),
        "equal to the lowest version: {b}"
    );
    let _ = std::fs::remove_dir_all(&d);
    let (s, d) = with_min_mac("lr2u6b", bump_patch(ui::VERSION)).await;
    let b = state(&s.sock).await["banners"].clone();
    assert!(
        b.as_array()
            .unwrap()
            .iter()
            .any(|x| x["kind"] == "min_version"),
        "below the lowest version: {b}"
    );
    let _ = std::fs::remove_dir_all(&d);
}

/// Core half; the 20% limit warning: no figures for the limits (none reported, or a percentage without a reset
/// time) is no "limit almost used up" warning; with both and 15% left there is one.
#[tokio::test]
async fn lr2u7_no_quota_figures_no_warning() {
    let s = start("lr2u7", None).await;
    let (tx, mut rx) = mpsc::unbounded_channel();
    s.core.set_warnings(tx);
    hello(&s.core);
    let now = now_ms();
    events(
        &s.core,
        json!([
            {"seq": 1, "at": now, "kind": "measure", "rate_limits": []},
            {"seq": 2, "at": now, "kind": "measure", "rate_limits": [{"kind": "five_hour", "percent_used": 85.0}]}
        ]),
    );
    assert!(rx.try_recv().is_err(), "a warning without figures");
    events(
        &s.core,
        json!([{"seq": 3, "at": now, "kind": "measure",
            "rate_limits": [{"kind": "five_hour", "percent_used": 85.0, "resets_at": "2099-01-01T05:00:00Z"}]}]),
    );
    let w = rx.try_recv().expect("one warning with figures");
    assert_eq!(w.quota, "5h");
    assert!(rx.try_recv().is_err());
}

/// Core half; B6: clearing the work records takes the conversation and commands away and keeps the
/// settings, the pairing, and the automatic tier's rules.
#[tokio::test]
async fn lr2u8_clearing_work_records_keeps_settings_pairing_and_rules() {
    let pdir = tmp("lr2u8");
    let p = pairing(
        &pdir,
        fake(Box::new(|_: &Req| (200, "{}".into())), Arc::default()),
    );
    let s = start("lr2u8", Some(p.clone())).await;
    hello(&s.core);
    let now = now_ms();
    events(
        &s.core,
        json!([{"seq": 1, "at": now, "kind": "prompt", "origin": "pc", "text": "MARK-CLEAR-1"}]),
    );
    assert_eq!(
        act(&s.sock, json!({"type": "setRetentionDays", "days": 90})).await["ok"],
        true
    );
    assert_eq!(
        act(
            &s.sock,
            json!({"type": "setDaily", "on": true, "time": "06:45"})
        )
        .await["ok"],
        true
    );
    // A rule from the phone (auto.rule.add) for the project.
    s.core
        .step(|e| e.project_seen("/work/couchship", true, true, now))
        .unwrap();
    let project = s
        .core
        .read(|e| e.ledger().snapshot().projects.unwrap()[0].id.clone());
    let phone = Me {
        id: "d_phone_ui".into(),
        agree_priv: [9; 32],
    };
    let env = pocketpane_crypto::seal(
        &phone,
        &Peer {
            id: "d_pc_ui".into(),
            agree_pub: Me {
                id: "d_pc_ui".into(),
                agree_priv: [7; 32],
            }
            .agree_pub(),
        },
        pocketpane_crypto::Head {
            msg_id: pocketpane_crypto::new_msg_id().unwrap(),
            sent_at: now,
            expires_at: now + 600_000,
        },
        json!({"type": "auto.rule.add", "schema": 1, "project_id": project, "kind": "allow", "pattern": "npm test"})
            .to_string()
            .as_bytes(),
    )
    .unwrap();
    s.core
        .step(|e| e.receive(&serde_json::to_string(&env).unwrap(), now))
        .unwrap();
    let rules_before = s.core.read(|e| e.auto_state(now)).to_string();
    assert!(rules_before.contains("npm test"), "{rules_before}");
    let task = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());

    assert_eq!(
        act(&s.sock, json!({"type": "clearWorkRecords"})).await["ok"],
        true
    );
    let d = serde_json::to_string(&s.core.read(|e| e.task_detail(&task))).unwrap();
    assert!(
        !d.contains("MARK-CLEAR-1"),
        "the conversation is still there: {d}"
    );
    let prefs = s.core.read(|e| e.prefs().clone());
    assert_eq!(prefs.retention_days, 90);
    assert!(prefs.daily);
    assert_eq!(prefs.daily_time, "06:45");
    assert_eq!(
        s.core.read(|e| e.auto_state(now)).to_string(),
        rules_before,
        "the rules changed"
    );
    assert!(p.state().self_id.is_some(), "the pairing went");
    let _ = std::fs::remove_dir_all(&pdir);
}

/// Core half; the diagnostics bundle holds only versions, settings and counts: what was said, Claude's answer, a
/// command and a file's content are not in the exported file.
#[tokio::test]
async fn lr2u9_exported_diagnostics_hold_no_conversation_code_or_commands() {
    let s = start("lr2u9", None).await;
    hello(&s.core);
    let now = now_ms();
    events(
        &s.core,
        json!([
            {"seq": 1, "at": now, "kind": "prompt", "origin": "pc", "text": "MARK-DIAG-SAID"},
            {"seq": 2, "at": now, "kind": "tool_start", "tool": "Bash", "call_id": "c1", "command": "MARK-DIAG-CMD --x"},
            {"seq": 3, "at": now, "kind": "tool_start", "tool": "Write", "call_id": "c2", "file": "/work/couchship/MARK-DIAG-FILE.rs"},
            {"seq": 4, "at": now, "kind": "text", "text": "MARK-DIAG-ANSWER fn secret() {}"}
        ]),
    );
    s.core
        .step(|e| {
            e.card(
                CardRequest {
                    window: "w1".into(),
                    instance: "i1".into(),
                    card_id: "c-diag".into(),
                    tool: "Bash".into(),
                    input: json!({"command": "MARK-DIAG-CARD rm -rf build"}),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
        })
        .unwrap()
        .unwrap();
    let out = s.dir.join("diag.json");
    let r = act(
        &s.sock,
        json!({"type": "exportDiagnostics", "path": out.to_string_lossy()}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let text = std::fs::read_to_string(&out).unwrap();
    assert!(text.contains("couchship-diagnostics"));
    for m in [
        "MARK-DIAG-SAID",
        "MARK-DIAG-CMD",
        "MARK-DIAG-FILE",
        "MARK-DIAG-ANSWER",
        "secret()",
        "MARK-DIAG-CARD",
    ] {
        assert!(!text.contains(m), "{m} in the diagnostics: {text}");
    }
}

/// `openMain` `{ page, task_id? }`: the main window opens at that page.
#[tokio::test]
async fn lr2u10_open_main_goes_to_the_page() {
    let s = start("lr2u10", None).await;
    assert_eq!(
        act(
            &s.sock,
            json!({"type": "openMain", "page": "task", "task_id": "t_1"})
        )
        .await["ok"],
        true
    );
    let m = state(&s.sock).await["main"].clone();
    assert_eq!(
        (m["page"].clone(), m["task_id"].clone()),
        (json!("task"), json!("t_1")),
        "{m}"
    );
}
