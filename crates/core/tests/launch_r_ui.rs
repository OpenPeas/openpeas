//! The Mac UI socket — `run/ui.sock` for this user only (folder 700, socket 600, peers of another
//! uid turned away), the state carries no conversation beyond command text, `exportDiagnostics` to
//! a place it cannot write answers an error (B6), and uninstall tried again after the account step
//! failed finishes, with the account step simply done when the computer was never paired. Helpers
//! copied from tests/ui_socket.rs and tests/launch_ui.rs.

use pocketpane_core::engine::Publish;
use pocketpane_core::pairing::service::{Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store as PairStore};
use pocketpane_core::plugins::{Core, bind, peer_allowed};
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
    let dir = PathBuf::from(format!("/tmp/pplr-{}-{name}", std::process::id()));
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

async fn http(sock: &Path, method: &str, path: &str, body: Option<Value>) -> (u16, String) {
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
    let b = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
    (status, b)
}

async fn act(sock: &Path, a: Value) -> Value {
    serde_json::from_str(&http(sock, "POST", "/v1/action", Some(a)).await.1).unwrap_or(Value::Null)
}

async fn state(sock: &Path) -> Value {
    serde_json::from_str(&http(sock, "GET", "/v1/state", None).await.1).unwrap_or(Value::Null)
}

// ------------------------------------------------------------ ui.sock this user only

/// `run/ui.sock`, same user only: the folder is 700 and the socket 600, a stale file is replaced,
/// this user gets the state, and the rule both of the UI socket's servers apply turns away any
/// other uid or an unknown one. (A real process of another user could not be made here: the rule
/// and its use are what is checked.)
#[tokio::test]
async fn lru1_the_ui_socket_is_for_this_user_only() {
    use std::os::unix::fs::PermissionsExt;
    let d = PathBuf::from(format!("/tmp/pplr-{}-stale", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(d.join("run")).unwrap();
    drop(std::os::unix::net::UnixListener::bind(d.join("run/ui.sock")).unwrap());
    let _l = bind(&d.join("run/ui.sock")).unwrap();
    let _ = std::fs::remove_dir_all(&d);

    let s = start("lru1", None).await;
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(s.sock.parent().unwrap()), 0o700, "run/ is 700");
    assert_eq!(mode(&s.sock), 0o600, "ui.sock is 600");
    assert_eq!(http(&s.sock, "GET", "/v1/state", None).await.0, 200);
    let me = rustix::process::geteuid().as_raw();
    assert!(peer_allowed(Some(me), me));
    assert!(!peer_allowed(Some(me + 1), me), "another user");
    assert!(
        !peer_allowed(Some(0), me.max(1)),
        "root is another user too"
    );
    assert!(!peer_allowed(None, me), "no credentials, no entry");
    // Both servers of ui.sock (after pairing, and the one before) check the peer first, and the
    // core makes ui.sock the same way as plugin.sock.
    let src = include_str!("../src/ui.rs");
    assert_eq!(
        src.matches("if !peer_allowed(stream.peer_cred().ok().map(|c| c.uid()), me)")
            .count(),
        2,
        "serve and serve_setup both check the peer"
    );
    let daemon = include_str!("../src/daemon.rs");
    assert!(
        daemon.matches("plugins::bind(&ui_sock)").count() >= 2,
        "ui.sock (paired and before pairing) made with plugins::bind"
    );
    assert!(
        !daemon.contains("UnixListener::bind"),
        "no socket made around plugins::bind"
    );
}

// ------------------------------------------------------------ no conversation in the state

/// The state holds no conversation content beyond the command text itself: Claude's answer and what was said after the first words are
/// not in the state the UI reads (the task page asked for is the detail, the same as the phone's);
/// the command on a card is. The first thing the person said is the task's
/// title (`asked`), so it is there, and only it.
#[tokio::test]
async fn lru2_the_state_has_no_conversation_but_the_command() {
    let s = start("lru2", None).await;
    let now = now_ms();
    s.core
        .step(|e| {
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
            );
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![
                        Event {
                            seq: 1,
                            at: now,
                            kind: EventKind::Prompt {
                                origin: "pc".into(),
                                text: "MARK-ASKED-1d0 fix the checkout retry".into(),
                                attachments: None,
                                images: None,
                            },
                        },
                        Event {
                            seq: 2,
                            at: now,
                            kind: EventKind::Prompt {
                                origin: "pc".into(),
                                text: "MARK-SAID-4e1 run the tests again".into(),
                                attachments: None,
                                images: None,
                            },
                        },
                        Event {
                            seq: 3,
                            at: now,
                            kind: EventKind::Text {
                                turn_id: None,
                                step: None,
                                mid: None,
                                text: "MARK-ANSWER-9c2 let me take a look".into(),
                            },
                        },
                    ],
                },
                now,
            )
            .unwrap();
            e.card(
                CardRequest {
                    window: "w1".into(),
                    instance: "i1".into(),
                    card_id: "c1".into(),
                    tool: "Bash".into(),
                    input: json!({"command": "npm run MARK-CMD-77a", "description": "Run it"}),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
            .unwrap();
        })
        .unwrap();
    for page in [None, Some("decide"), Some("tasks"), Some("today")] {
        if let Some(p) = page {
            act(&s.sock, json!({"type": "openMain", "page": p})).await;
        }
        let (_, body) = http(&s.sock, "GET", "/v1/state", None).await;
        assert!(body.contains("MARK-CMD-77a"), "the card's command is there");
        assert!(
            body.contains("MARK-ASKED-1d0"),
            "the first words are the title"
        );
        assert!(
            !body.contains("MARK-SAID-4e1") && !body.contains("MARK-ANSWER-9c2"),
            "conversation in the state (page {page:?}): {body}"
        );
    }
}

// ------------------------------------------------------------ exportDiagnostics

/// B6 `exportDiagnostics`: a place it cannot write gives `ok: false` with an error, no file.
#[tokio::test]
async fn lru3_diagnostics_to_a_place_not_writable_is_an_error() {
    let s = start("lru3", None).await;
    let bad = s.dir.join("no/such/folder/diag.json");
    let r = act(
        &s.sock,
        json!({"type": "exportDiagnostics", "path": bad.to_string_lossy()}),
    )
    .await;
    assert_eq!(r["ok"], false, "{r}");
    assert!(r["error"].is_string(), "{r}");
    assert!(!bad.exists());
}

// ------------------------------------------------------------ uninstall again

type Seen = Arc<Mutex<Vec<(String, String)>>>;

/// A fake account service; DELETE /v1/devices/… answers `delete_status`.
fn fake_service(delete_status: Arc<Mutex<u16>>, seen: Seen) -> String {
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
            seen.lock().unwrap().push((method.clone(), path.clone()));
            let (status, out) = if path.ends_with("/challenge") {
                (200, r#"{"nonce":"n1"}"#.to_string())
            } else if method == "DELETE" && path.starts_with("/v1/devices/") {
                let st = *delete_status.lock().unwrap();
                let b = if st >= 400 {
                    r#"{"error":{"code":"internal","message":"x","request_id":"r"}}"#
                } else {
                    ""
                };
                (st, b.to_string())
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

fn pairing(tag: &str, url: String, paired: bool) -> (Arc<Pairing>, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pp-lru-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = PairStore::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    if paired {
        store.create_identity().unwrap();
        store.update(|r| r.linked = Some(true)).unwrap();
    }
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

fn steps(v: &Value) -> Vec<(String, bool)> {
    v["settings"]["uninstall"]["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| (x["step"].as_str().unwrap().to_string(), x["ok"] == true))
        .collect()
}

/// 5 "Try again" continues the step that never finished: the account step failed and stopped; tried again once the
/// server answers, the account step and the data step are done and the uninstall is `done`.
#[tokio::test]
async fn lru4_uninstall_tried_again_finishes() {
    let status = Arc::new(Mutex::new(500u16));
    let seen: Seen = Arc::default();
    let url = fake_service(status.clone(), seen.clone());
    let (p, pdir) = pairing("lru4", url, true);
    let s = start("lru4", Some(p)).await;
    let r = act(&s.sock, json!({"type": "uninstall"})).await;
    assert_eq!(r["ok"], false, "{r}");
    assert_eq!(
        state(&s.sock).await["settings"]["uninstall"]["state"],
        "stopped"
    );
    *status.lock().unwrap() = 204;
    let r = act(&s.sock, json!({"type": "uninstall"})).await;
    assert_eq!(r["ok"], true, "{r}");
    let v = state(&s.sock).await;
    assert_eq!(v["settings"]["uninstall"]["state"], "done", "{v}");
    let st = steps(&v);
    assert!(
        st.contains(&("account".into(), true)) && st.contains(&("data".into(), true)),
        "{st:?}"
    );
    assert!(
        PairStore::open(&pdir, Box::new(KeyFiles::new(&pdir)))
            .unwrap()
            .identity()
            .is_none(),
        "keys gone with the account step"
    );
    let _ = std::fs::remove_dir_all(&pdir);
}

/// Before pairing, the "remove from account" step counts as done: never paired — the account step is done without asking
/// the server.
#[tokio::test]
async fn lru5_uninstall_never_paired_skips_the_server() {
    let status = Arc::new(Mutex::new(500u16));
    let seen: Seen = Arc::default();
    let url = fake_service(status, seen.clone());
    let (p, pdir) = pairing("lru5", url, false);
    let s = start("lru5", Some(p)).await;
    let r = act(&s.sock, json!({"type": "uninstall"})).await;
    assert_eq!(r["ok"], true, "{r}");
    let v = state(&s.sock).await;
    assert!(steps(&v).contains(&("account".into(), true)), "{v}");
    assert!(
        !seen.lock().unwrap().iter().any(|(m, _)| m == "DELETE"),
        "{:?}",
        seen.lock().unwrap()
    );
    let _ = std::fs::remove_dir_all(&pdir);
}

// ------------------------------------------------------------ no_claude

/// B9 `no_claude`: shown when starting a new task reports "not found"; `recheckClaude` looks again at once: a task started with a
/// `claude` that is not there raises the banner; "look again" with one that answers `--version`
/// takes it away at once, and with one that is not there brings it back.
#[tokio::test]
async fn lru6_no_claude_from_a_failed_start_and_recheck() {
    use pocketpane_core::launcher::{CLAUDE_MISSING, CLAUDE_PATH, Launcher, Request};
    use std::sync::atomic::Ordering::Relaxed;
    let s = start("lru6", None).await;
    let kinds = |v: &Value| -> Vec<String> {
        v["banners"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["kind"].as_str().unwrap().to_string())
            .collect()
    };
    CLAUDE_MISSING.store(false, Relaxed);
    let l = Launcher {
        claude: s.dir.join("no-such-claude"),
        env: vec![],
        timeout: std::time::Duration::from_secs(5),
        worktree_name: Box::new(|| "x".into()),
        extra: vec![],
    };
    let r = l
        .start(Request {
            dir: s.dir.clone(),
            text: "hi".into(),
            mode: "manual".into(),
            worktree: false,
            resume: None,
            fork: false,
            restore: None,
            model: None,
            effort: None,
            agent: None,
            chrome: false,
            from_phone: Some(true),
        })
        .await;
    assert_eq!(r.unwrap_err(), "the claude command was not found");
    assert!(
        kinds(&state(&s.sock).await).contains(&"no_claude".to_string()),
        "a start that found no claude raises no_claude"
    );
    // "look again" with a program that answers.
    let ok = s.dir.join("claude-ok");
    std::fs::write(&ok, "#!/bin/sh\necho 2.1.400 '(Claude Code)'\n").unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&ok, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    *CLAUDE_PATH.lock().unwrap() = Some(ok);
    assert_eq!(
        act(&s.sock, json!({"type": "recheckClaude"})).await["ok"],
        true
    );
    assert!(
        !kinds(&state(&s.sock).await).contains(&"no_claude".to_string()),
        "found again at once"
    );
    *CLAUDE_PATH.lock().unwrap() = Some(s.dir.join("gone-claude"));
    act(&s.sock, json!({"type": "recheckClaude"})).await;
    assert!(kinds(&state(&s.sock).await).contains(&"no_claude".to_string()));
    *CLAUDE_PATH.lock().unwrap() = None;
    CLAUDE_MISSING.store(false, Relaxed);
}
