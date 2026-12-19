//! How long a step's save takes with a big state (2026-11-24: a Debug core took 3 to 11 s per
//! step on a 10 MB store, and the Mac's `GET /v1/state` waited behind it).
//!
//! The state is made like a real one: 90 tasks whose conversations come to about 6 MB. With
//! `COUCHSHIP_STATE_JSON=<a saved state>` it is that state instead. Times are printed
//! (`cargo test -p pocketpane-core --test store_speed -- --nocapture`); the test fails only when
//! a step is far too slow for the Mac to wait on.

use pocketpane_core::engine::{Engine, Given};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::sync::TaskDetail;
use serde_json::json;
use std::collections::HashMap;
use std::time::Instant;

const T0: u64 = 1_794_298_920_000;

fn pc() -> Me {
    Me {
        id: "d_pc_7c1e".into(),
        agree_priv: [7; 32],
    }
}
fn phones() -> Vec<Peer> {
    let p = Me {
        id: "d_phone_4b20".into(),
        agree_priv: [9; 32],
    };
    vec![Peer {
        id: p.id.clone(),
        agree_pub: p.agree_pub(),
    }]
}

fn detail(task: &str, n: usize, words: &str) -> TaskDetail {
    let messages: Vec<_> = (0..n)
        .map(|i| {
            json!({"who": if i % 2 == 0 { "you" } else { "claude" },
                "text": format!("{i} {words}"), "at": pocketpane_ledger::iso(T0 + i as u64)})
        })
        .collect();
    let commands: Vec<_> = (0..n / 4)
        .map(|i| json!({"command": format!("cargo test -p x --test t{i}"), "at": pocketpane_ledger::iso(T0 + i as u64)}))
        .collect();
    serde_json::from_value(
        json!({"task_id": task, "earlier": 0, "messages": messages, "commands": commands}),
    )
    .unwrap()
}

/// 90 tasks, about 6 MB of conversation.
fn big() -> HashMap<String, TaskDetail> {
    let words = "Change the core save to store only the parts that changed, so the menu bar does not wait to read the state.".repeat(4);
    (0..90)
        .map(|i| {
            let id = format!("t_{i}_e1_d_pc_7c1e");
            let d = detail(&id, 220, &words);
            (id, d)
        })
        .collect()
}

/// The time ceilings are for a developer's machine. A shared CI runner (GitHub sets `CI`) is slower and
/// busy with other jobs, so there they get five times the room; sizes and memory are checked the same.
fn slack() -> f64 {
    if std::env::var_os("CI").is_some() {
        5.0
    } else {
        1.0
    }
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

/// Writes `state` as a core from before the split did: the `state` table only, one row.
fn write_old_store(path: &std::path::Path, state: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);",
    )
    .unwrap();
    db.execute("INSERT INTO state (id, json) VALUES (1, ?1)", [state])
        .unwrap();
}

/// A store at `path` from before the split (one row): the given file, or the made state.
fn old_store(path: &std::path::Path) {
    let start = Instant::now();
    if let Ok(f) = std::env::var("COUCHSHIP_STATE_JSON") {
        let s = std::fs::read_to_string(f).unwrap();
        write_old_store(path, &s);
    } else {
        // The details inside the state, as the core wrote them before they had rows.
        let e = Engine::new(pc(), phones(), "e1", T0);
        let mut v: serde_json::Value = serde_json::from_str(&e.save()).unwrap();
        v["details"] = serde_json::to_value(big()).unwrap();
        write_old_store(path, &v.to_string());
    }
    let size = std::fs::metadata(path).unwrap().len();
    println!(
        "store made: {:.0} ms, {:.1} MB",
        ms(start),
        size as f64 / 1e6
    );
}

#[test]
fn a_step_with_a_big_state_is_quick() {
    let dir = std::env::temp_dir().join(format!("pp-speed-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let path = dir.join("core.sqlite");
    old_store(&path);

    let t = Instant::now();
    let store = SqliteStore::open(&path).unwrap();
    let mut rt = Runtime::start(pc(), phones(), Box::new(store), || "e1".into(), T0).unwrap();
    println!("start (load, carry the store over): {:.0} ms", ms(t));

    let mut worst: f64 = 0.0;
    let t = Instant::now();
    for i in 0..10 {
        let s = Instant::now();
        rt.step(T0 + 1000 + i, |e| e.tick(T0 + 1000 + i)).unwrap();
        worst = worst.max(ms(s));
    }
    println!(
        "a step that changes nothing: {:.1} ms on average, worst {:.1}",
        ms(t) / 10.0,
        worst
    );
    let nothing = worst;

    let words = "Said one more thing. ".repeat(20);
    let mut worst_one: f64 = 0.0;
    let t = Instant::now();
    for i in 0..10 {
        let id = format!("t_{}_e1_d_pc_7c1e", i * 7);
        let one = HashMap::from([(id.clone(), detail(&id, 221 + i, &words))]);
        let s = Instant::now();
        rt.step(T0 + 5000 + i as u64, |e| {
            e.given(
                Given {
                    tasks: vec![],
                    cards: vec![],
                    details: one,
                },
                T0 + 5000 + i as u64,
            )
        })
        .unwrap();
        worst_one = worst_one.max(ms(s));
    }
    println!(
        "a step that changes one task's conversation: {:.1} ms on average, worst {:.1}",
        ms(t) / 10.0,
        worst_one
    );

    let mut worst_ledger: f64 = 0.0;
    let t = Instant::now();
    for i in 0..10u64 {
        let s = Instant::now();
        rt.step(T0 + 9000 + i, |e| {
            e.with_ledger(T0 + 9000 + i, |l| {
                l.window_seen(
                    pocketpane_ledger::WindowInfo {
                        mainline: false,
                        window: format!("w_speed_{i}"),
                        project: "speed".into(),
                        branch: None,
                        name: None,
                    },
                    T0 + 9000 + i,
                );
            })
        })
        .unwrap();
        worst_ledger = worst_ledger.max(ms(s));
    }
    println!(
        "a step that changes the ledger: {:.1} ms on average, worst {:.1}",
        ms(t) / 10.0,
        worst_ledger
    );

    // What was saved comes back whole.
    let full = rt.engine().save();
    let details = |e: &Engine| {
        let mut ids = e.detail_ids();
        ids.sort();
        ids.iter().map(|id| e.detail_json(id)).collect::<Vec<_>>()
    };
    let had = details(rt.engine());
    assert!(had.len() >= 90 || std::env::var("COUCHSHIP_STATE_JSON").is_ok());
    drop(rt);
    let store = SqliteStore::open(&path).unwrap();
    let rt = Runtime::start(pc(), phones(), Box::new(store), || "e1".into(), T0).unwrap();
    assert_eq!(
        rt.engine().save(),
        full,
        "the store gave back what was saved"
    );
    assert!(details(rt.engine()) == had, "and every task's detail");
    let _ = std::fs::remove_dir_all(&dir);

    // Generous: the Mac gives a state read 30 s and calls the core down after two misses; this
    // only catches a step going back to whole seconds.
    assert!(
        nothing < 400.0 * slack(),
        "a step that changes nothing took {nothing:.0} ms"
    );
    assert!(
        worst_one < 400.0 * slack(),
        "a step that changes one task took {worst_one:.0} ms"
    );
    assert!(
        worst_ledger < 400.0 * slack(),
        "a step that changes the ledger took {worst_ledger:.0} ms"
    );
}

async fn get(sock: &std::path::Path, method: &str, path: &str, body: &str) -> serde_json::Value {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let s = tokio::net::UnixStream::connect(sock).await.unwrap();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: couchship\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let (mut rd, mut wr) = s.into_split();
    wr.write_all(head.as_bytes()).await.unwrap();
    let mut buf = vec![];
    let _ = rd.read_to_end(&mut buf).await;
    let text = String::from_utf8_lossy(&buf);
    serde_json::from_str(text.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap_or_default()
}

/// The Mac's `GET /v1/state` with the big state, on the mini window and on the biggest task's
/// page, while the core keeps stepping as busy windows make it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_state_read_with_a_big_state_is_quick() {
    let dir = std::env::temp_dir().join(format!("pp-speed-ui-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let path = dir.join("core.sqlite");
    old_store(&path);
    let store = SqliteStore::open(&path).unwrap();
    let rt = Runtime::start(pc(), phones(), Box::new(store), || "e1".into(), T0).unwrap();
    let biggest = rt
        .engine()
        .ledger()
        .snapshot()
        .tasks
        .iter()
        .map(|t| t.id.clone())
        .max_by_key(|id| {
            serde_json::to_string(&rt.engine().task_detail(id))
                .unwrap()
                .len()
        })
        .unwrap_or_else(|| "t_0_e1_d_pc_7c1e".into());
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let clock = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
    };
    let core =
        pocketpane_core::plugins::Core::new(rt, tx, Box::new(clock), Box::new(|_: &str| None));
    let sock = dir.join("run/ui.sock");
    let listener = pocketpane_core::plugins::bind(&sock).unwrap();
    tokio::spawn(pocketpane_core::ui::serve(core.clone(), listener, None));
    // Busy windows: a step every 20 ms, a tenth of them changing a conversation.
    let busy = core.clone();
    let stepper = tokio::task::spawn_blocking(move || {
        let words = "Said one more thing. ".repeat(20);
        for i in 0..150u64 {
            if i % 10 == 0 {
                let id = format!("t_{}_e1_d_pc_7c1e", i % 90);
                let one = HashMap::from([(id.clone(), detail(&id, 230, &words))]);
                let _ = busy.step(|e| {
                    e.given(
                        Given {
                            tasks: vec![],
                            cards: vec![],
                            details: one,
                        },
                        clock(),
                    )
                });
            } else {
                let t = Instant::now();
                let _ = busy.step(|e| e.tick(clock()));
                if std::env::var("SPEED_EACH").is_ok() && ms(t) > 50.0 {
                    println!("  tick {i}: {:.0} ms", ms(t));
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    });
    let mut worst: f64 = 0.0;
    let mut sum = 0.0;
    for page in ["mini", "task"] {
        if page == "task" {
            let a = json!({"type": "openMain", "page": "task", "task_id": biggest}).to_string();
            get(&sock, "POST", "/v1/action", &a).await;
        }
        let mut page_worst: f64 = 0.0;
        for _ in 0..10 {
            let t = Instant::now();
            let v = get(&sock, "GET", "/v1/state", "").await;
            assert!(v["version"].as_u64().is_some(), "a state came back");
            let took = ms(t);
            if std::env::var("SPEED_EACH").is_ok() {
                println!("  {page} {took:.1} ms");
            }
            page_worst = page_worst.max(took);
            sum += took;
        }
        println!("GET /v1/state on {page}: worst {page_worst:.1} ms");
        worst = worst.max(page_worst);
    }
    println!("GET /v1/state: {:.1} ms on average", sum / 20.0);
    stepper.await.unwrap();
    // The Mac asks for what changed since its version; with nothing new it gets a few bytes at
    // once, not the whole state made again.
    let full = get(&sock, "GET", "/v1/state?parts=1&wait=0", "").await;
    assert_eq!(full["full"], true);
    let (v, boot) = (
        full["version"].as_u64().unwrap(),
        full["boot"].as_u64().unwrap(),
    );
    let q = format!("/v1/state?parts=1&since={v}&boot={boot}&wait=0");
    let t = Instant::now();
    let d = get(&sock, "GET", &q, "").await;
    let (took, size) = (ms(t), d.to_string().len());
    println!("nothing new since its version: {took:.1} ms, {size} bytes");
    assert_eq!(d["full"], false);
    assert!(took < 50.0 * slack(), "nothing new took {took:.0} ms");
    assert!(size < 2_000, "nothing new was {size} bytes: {d}");
    // And the memory the core keeps with this state (this test process): a ceiling, so a change
    // that makes it fat fails here.
    let rss_mb = std::process::Command::new("/bin/ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<u64>()
                .ok()
        })
        .map(|kb| kb / 1024)
        .unwrap_or(0);
    println!("memory with the big state: {rss_mb} MB");
    let _ = std::fs::remove_dir_all(&dir);
    assert!(worst < 500.0 * slack(), "a state read took {worst:.0} ms");
    assert!(rss_mb < 400, "the core with the big state took {rss_mb} MB");
}
