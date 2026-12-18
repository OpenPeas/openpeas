//! The plugin socket's edges tests/plugin_socket.rs leaves open (path length and 500 `store`,
//! `core_too_old`, the command kinds). Helpers copied from tests/plugin_socket.rs and
//! tests/store.rs.

use pocketpane_core::engine::Publish;
use pocketpane_core::plugins::{Core, bind, serve};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::Store;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::{BRIDGE, Cmd, CmdKind};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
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

/// A store that fails on demand (as tests/store.rs).
struct Flaky {
    fail: Arc<AtomicBool>,
    saved: Arc<Mutex<Option<String>>>,
}
impl Store for Flaky {
    fn load(&mut self) -> Result<Option<String>, String> {
        Ok(self.saved.lock().unwrap().clone())
    }
    fn save(&mut self, state: &str) -> Result<(), String> {
        if self.fail.load(Ordering::SeqCst) {
            return Err("disk full".into());
        }
        *self.saved.lock().unwrap() = Some(state.into());
        Ok(())
    }
}

struct Setup {
    dir: PathBuf,
    sock: PathBuf,
    fail: Arc<AtomicBool>,
    _core: Arc<Core>,
    _rx: mpsc::UnboundedReceiver<Publish>,
}
impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn start(name: &str) -> Setup {
    let dir = PathBuf::from(format!("/tmp/pplb-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let fail = Arc::new(AtomicBool::new(false));
    let store = Flaky {
        fail: fail.clone(),
        saved: Arc::new(Mutex::new(None)),
    };
    let rt = Runtime::start(
        Me {
            id: "d_pc_lb".into(),
            agree_priv: [7; 32],
        },
        vec![Peer {
            id: "d_phone_lb".into(),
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
    let sock = dir.join("run/plugin.sock");
    let listener = bind(&sock).unwrap();
    tokio::spawn(serve(core.clone(), listener));
    Setup {
        dir,
        sock,
        fail,
        _core: core,
        _rx: rx,
    }
}

async fn post(sock: &Path, path: &str, v: Value) -> (u16, Value) {
    let s = UnixStream::connect(sock).await.unwrap();
    let body = v.to_string();
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: pocketpane\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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

fn hello(window: &str, bridge: u32) -> Value {
    json!({"window": window, "instance": "i1", "bridge": bridge, "plugin_version": "1.0.0",
        "cwd": "/work/code/pocketpane", "surface": "terminal"})
}

/// The disk refusing what the core must keep is 500 `store`.
#[tokio::test]
async fn lb1_cannot_save_is_500_store() {
    let s = start("lb1").await;
    let (st, _) = post(&s.sock, "/v1/hello", hello("w1", BRIDGE)).await;
    assert_eq!(st, 200);
    s.fail.store(true, Ordering::SeqCst);
    let (st, v) = post(&s.sock, "/v1/hello", hello("w2", BRIDGE)).await;
    assert_eq!((st, v["error"].as_str()), (500, Some("store")), "{v}");
}

/// A plugin speaking a newer bridge than the core is refused with `core_too_old`.
#[tokio::test]
async fn lb2_a_newer_plugin_is_core_too_old() {
    let s = start("lb2").await;
    let (st, v) = post(&s.sock, "/v1/hello", hello("w1", BRIDGE + 1)).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["accept"], false);
    assert_eq!(v["reason"], "core_too_old");
    let (st, v) = post(&s.sock, "/v1/hello", hello("w1", 0)).await;
    assert_eq!(st, 200);
    assert_eq!(v["reason"], "plugin_too_old");
}

/// A socket path over 100 bytes is not used (macOS takes up to 104, so the core has to refuse it
/// itself).
#[test]
fn lb3_a_socket_path_over_100_bytes_is_not_used() {
    let base = format!("/tmp/pplb3-{}/", std::process::id());
    let name = "s".repeat(101 - base.len() - "/plugin.sock".len());
    let path = PathBuf::from(format!("{base}{name}/plugin.sock"));
    assert_eq!(path.as_os_str().len(), 101);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let r = rt.block_on(async { bind(&path).map(|_| ()) });
    let _ = std::fs::remove_dir_all(&base);
    assert!(r.is_err(), "a 101-byte socket path was used");
}

/// Changed 2026-11-16 to match the code: the first version's commands are `say`, `stop` and `model`
/// only. Slash commands go as `say` (starting with `/`), a newer plugin reloads itself on
/// `newer_plugin`: the `command` and `reload` once written were never used, and are not part of the
/// bridge.
#[test]
fn lb4_the_bridge_commands_are_say_stop_and_model() {
    let s: Cmd =
        serde_json::from_value(json!({ "cmd_id": "k_1", "kind": "say", "text": "/compact" }))
            .unwrap();
    assert_eq!(
        s.kind,
        CmdKind::Say {
            text: "/compact".into()
        }
    );
    let s: Cmd = serde_json::from_value(json!({ "cmd_id": "k_2", "kind": "stop" })).unwrap();
    assert_eq!(s.kind, CmdKind::Stop);
    let m: Result<Cmd, _> = serde_json::from_value(
        json!({ "cmd_id": "k_3", "kind": "model", "id": "claude-opus-5-5", "effort": "high" }),
    );
    assert!(m.is_ok(), "kind model is not in the bridge: {m:?}");
    for gone in [
        json!({ "cmd_id": "k_4", "kind": "command", "command": "compact", "args": "" }),
        json!({ "cmd_id": "k_5", "kind": "reload" }),
    ] {
        let r: Result<Cmd, _> = serde_json::from_value(gone.clone());
        assert!(r.is_err(), "a command the bridge dropped is back: {gone}");
    }
}
