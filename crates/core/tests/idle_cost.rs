//! What the core costs while it has next to nothing to do (2026-12-04, a real Mac: 42% of a
//! processor all day with nobody touching it, and the disk written without end).
//!
//! The state is made like a real one: 940 tasks, 1,800 windows, a few hundred old permission
//! cards, a phone that is not there, and 25 windows each holding a request open. Then a few
//! windows work as usual: three events a second. Run it as the app is built to see real numbers:
//! `cargo test --release -p pocketpane-core --test idle_cost -- --nocapture --test-threads=1`.

use pocketpane_core::engine::Publish;
use pocketpane_core::plugins::{Core, bind, serve};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::{DetailReader, Dirty, SqliteStore, Store};
use pocketpane_crypto::{Me, Peer};
use pocketpane_ledger::WindowInfo;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::mpsc;

const T0: u64 = 1_796_000_000_000;

fn pc() -> Me {
    Me {
        id: "d_pc_7c1e".into(),
        agree_priv: [7; 32],
    }
}
fn phone() -> Me {
    Me {
        id: "d_phone_4b20".into(),
        agree_priv: [9; 32],
    }
}

/// The real store, counting what is written to it.
struct Counted {
    s: SqliteStore,
    bytes: Arc<AtomicU64>,
    saves: Arc<AtomicU64>,
}
impl Counted {
    fn count(&self, n: usize) {
        self.bytes.fetch_add(n as u64, Relaxed);
        self.saves.fetch_add(1, Relaxed);
    }
}
impl Store for Counted {
    fn load(&mut self) -> Result<Option<String>, String> {
        self.s.load()
    }
    fn save(&mut self, state: &str) -> Result<(), String> {
        self.count(state.len());
        self.s.save(state)
    }
    fn load_details(&mut self) -> Result<Vec<(String, String)>, String> {
        self.s.load_details()
    }
    fn detail_reader(&self) -> Option<DetailReader> {
        self.s.detail_reader()
    }
    fn load_rows(&mut self) -> Result<Vec<(String, String, f64, String)>, String> {
        self.s.load_rows()
    }
    fn save_dirty(
        &mut self,
        dirty: &Dirty,
        details: &[(String, Option<String>)],
        whole: &dyn Fn() -> String,
    ) -> Result<(), String> {
        let rows = dirty.rows.iter().filter_map(|r| r.json.as_ref());
        self.count(
            dirty.fields.iter().map(|f| f.1.len()).sum::<usize>()
                + rows.map(String::len).sum::<usize>()
                + details
                    .iter()
                    .map(|d| d.1.as_ref().map_or(0, String::len))
                    .sum::<usize>(),
        );
        self.s.save_dirty(dirty, details, whole)
    }
}

struct World {
    dir: PathBuf,
    sock: PathBuf,
    ui: PathBuf,
    core: Arc<Core>,
    rx: mpsc::UnboundedReceiver<Publish>,
    clock: Arc<AtomicU64>,
    bytes: Arc<AtomicU64>,
    saves: Arc<AtomicU64>,
}
impl Drop for World {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

const LIVE: usize = 25;

fn world(name: &str) -> World {
    let dir = PathBuf::from(format!("/tmp/ppi-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (bytes, saves) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));
    let store = Counted {
        s: SqliteStore::open(&dir.join("core.sqlite")).unwrap(),
        bytes: bytes.clone(),
        saves: saves.clone(),
    };
    let mut rt = Runtime::start(
        pc(),
        vec![Peer {
            id: phone().id,
            agree_pub: phone().agree_pub(),
        }],
        Box::new(store),
        || "ep1".into(),
        T0,
    )
    .unwrap();
    // As the daemon runs it.
    rt.run_lazily(T0).unwrap();
    let (tx, rx) = mpsc::unbounded_channel();
    // The real time, moved on by the test.
    let (clock, began) = (Arc::new(AtomicU64::new(T0)), Instant::now());
    let c = clock.clone();
    let core = Core::new(
        rt,
        tx,
        Box::new(move || c.load(Relaxed) + began.elapsed().as_millis() as u64),
        Box::new(|cwd: &str| Some(format!("b-{}", cwd.rsplit('/').next().unwrap_or("x")))),
    );
    let w = World {
        sock: dir.join("run/plugin.sock"),
        ui: dir.join("run/ui.sock"),
        dir,
        core,
        rx,
        clock,
        bytes,
        saves,
    };
    let now = w.core.now();
    // The past: 940 tasks, two windows each, none open any more.
    w.core
        .step(|e| {
            e.with_ledger(now, |l| {
                for i in 0..940 {
                    for k in 0..2 {
                        let id = format!("old-window-{i}-{k}-2026-12-04-0de931abcd");
                        l.window_seen(
                            WindowInfo {
                                mainline: false,
                                window: id.clone(),
                                project: format!("project-{}", i % 14),
                                branch: Some(format!("claude/a-rather-long-branch-name-{i}")),
                                name: Some(format!("Task card design: the exact words first, guesses only as hints {i}")),
                            },
                            now - 60_000 * i as u64,
                        );
                        l.command_ran(&id, &"npm test -- --filter x ".repeat(12), now);
                        l.window_gone(&id, now);
                    }
                }
            })
        })
        .unwrap();
    w
}

fn hello(i: usize) -> Value {
    json!({"window": format!("w{i}"), "instance": format!("i{i}"), "bridge": 1, "plugin_version": "1.0.0",
        "cwd": format!("/nowhere/project-{}/copy-{i}", i % 14), "surface": "terminal"})
}

async fn http(sock: &Path, method: &str, path: &str, body: &str) -> Value {
    let s = UnixStream::connect(sock).await.unwrap();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: couchship\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let (mut rd, mut wr) = s.into_split();
    wr.write_all(head.as_bytes()).await.unwrap();
    let mut buf = vec![];
    let _ = rd.read_to_end(&mut buf).await;
    let text = String::from_utf8_lossy(&buf);
    serde_json::from_str(text.split_once("\r\n\r\n").map_or("", |x| x.1)).unwrap_or_default()
}
async fn post(sock: &Path, path: &str, v: Value) -> Value {
    http(sock, "POST", path, &v.to_string()).await
}

/// This process's processor time so far, in seconds.
fn cpu() -> f64 {
    let o = std::process::Command::new("/bin/ps")
        .args(["-o", "cputime=", "-p", &std::process::id().to_string()])
        .output()
        .unwrap();
    String::from_utf8_lossy(&o.stdout)
        .trim()
        .split([':', '-'])
        .fold(0.0, |a, x| a * 60.0 + x.parse::<f64>().unwrap_or(0.0))
}

/// A window does one thing: the number `n` picks the window and what.
async fn event(w: &World, n: u64) {
    let i = (n / 2) as usize % 6;
    let at = w.core.now();
    let e = if n.is_multiple_of(2) {
        json!({"seq": n + 10, "at": at, "kind": "tool_start", "tool": "Bash", "call_id": format!("k{n}"),
            "command": format!("cargo test -p thing --test number-{n} -- --nocapture")})
    } else {
        json!({"seq": n + 10, "at": at, "kind": "tool_done", "tool": "Bash", "call_id": format!("k{}", n - 1), "ok": true})
    };
    post(
        &w.sock,
        "/v1/events",
        json!({"window": format!("w{i}"), "instance": format!("i{i}"), "events": [e]}),
    )
    .await;
}

/// The sockets served, 25 windows there, each holding a request open as their plugins do, a few
/// hundred permission cards long answered, the Mac's window reading its state, the timers going.
async fn alive(w: &World) {
    tokio::spawn(serve(w.core.clone(), bind(&w.sock).unwrap()));
    tokio::spawn(pocketpane_core::ui::serve(
        w.core.clone(),
        bind(&w.ui).unwrap(),
        None,
    ));
    for i in 0..LIVE {
        post(&w.sock, "/v1/hello", hello(i)).await;
    }
    for c in 0..380 {
        let i = c % LIVE;
        post(&w.sock, "/v1/cards", json!({"window": format!("w{i}"), "instance": format!("i{i}"), "card_id": format!("c_old_{c}"),
            "tool": "Bash", "input": {"command": "python3 - <<'E'\nprint(1)\nE\n".repeat(100)}})).await;
        post(
            &w.sock,
            &format!("/v1/cards/c_old_{c}/settled"),
            json!({"reason": "tool_started"}),
        )
        .await;
    }
    for i in 0..LIVE {
        let sock = w.sock.clone();
        tokio::spawn(async move {
            loop {
                http(
                    &sock,
                    "GET",
                    &format!("/v1/next?window=w{i}&instance=i{i}&wait=20000"),
                    "",
                )
                .await;
            }
        });
    }
    let ui = w.ui.clone();
    tokio::spawn(async move {
        let (mut v, mut boot) = (None, 0);
        loop {
            let q = match v {
                Some(v) => format!("/v1/state?parts=1&since={v}&boot={boot}&wait=20"),
                None => "/v1/state?parts=1&wait=0".into(),
            };
            let s = http(&ui, "GET", &q, "").await;
            v = s["version"].as_u64();
            boot = s["boot"].as_u64().unwrap_or(0);
        }
    });
    let core = w.core.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_millis(500));
        loop {
            t.tick().await;
            let n = core.now();
            let _ = core.step(|e| e.tick(n));
            core.relay_tick();
        }
    });
}

/// Runs for `secs` with `per_sec` events a second; gives the processor share (1.0 is one
/// processor), what was written and how many messages went to the relay.
async fn run(w: &mut World, secs: u64, per_sec: u64, n: &mut u64) -> (f64, u64, u64, usize) {
    while w.rx.try_recv().is_ok() {}
    let (c0, b0, s0, t) = (
        cpu(),
        w.bytes.load(Relaxed),
        w.saves.load(Relaxed),
        Instant::now(),
    );
    let mut sent = 0;
    while t.elapsed() < Duration::from_secs(secs) {
        let gap = match 1000u64.checked_div(per_sec) {
            Some(gap) => {
                event(w, *n).await;
                *n += 1;
                gap
            }
            None => 200,
        };
        tokio::time::sleep(Duration::from_millis(gap)).await;
        while w.rx.try_recv().is_ok() {
            sent += 1;
        }
    }
    let took = t.elapsed().as_secs_f64();
    (
        (cpu() - c0) / took,
        w.bytes.load(Relaxed) - b0,
        w.saves.load(Relaxed) - s0,
        sent,
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ic1_a_core_with_little_to_do_costs_little() {
    let mut w = world("cost");
    alive(&w).await;
    let mut n = 0;
    // An hour of work with the phone not there.
    for _ in 0..1300 {
        event(&w, n).await;
        n += 1;
        w.clock.fetch_add(1000, Relaxed);
    }
    // What was put off is written; then it is quiet.
    run(&mut w, 24, 0, &mut n).await;
    let (idle, idle_b, idle_s, idle_m) = run(&mut w, 10, 0, &mut n).await;
    println!(
        "nobody does anything: {:.1}% of a processor, {} KB written in {idle_s} saves, {idle_m} messages sent, in 10 s",
        idle * 100.0,
        idle_b / 1024
    );
    let (busy, busy_b, busy_s, busy_m) = run(&mut w, 12, 3, &mut n).await;
    println!(
        "three events a second: {:.1}% of a processor, {} KB written in {busy_s} saves, {busy_m} messages sent, in 12 s",
        busy * 100.0,
        busy_b / 1024
    );
    // Ceilings far above what it takes (1.6% and 3.5% on one Mac, where it was 57% and 79%)
    // and far below what it took: a busy machine or a debug build doubles and triples them.
    let slow = if cfg!(debug_assertions) { 8.0 } else { 1.0 };
    assert!(idle < 0.08 * slow, "idle: {:.1}%", idle * 100.0);
    assert!(busy < 0.15 * slow, "busy: {:.1}%", busy * 100.0);
    assert!(
        idle_b < 1_000_000,
        "{idle_b} bytes written with nothing to do"
    );
    assert!(busy_b < 4_000_000, "{busy_b} bytes written for 36 events");
    assert!(
        idle_m < 10,
        "{idle_m} messages to a phone that is not there"
    );
    assert!(
        busy_m < 40,
        "{busy_m} messages to a phone that is not there"
    );
}
