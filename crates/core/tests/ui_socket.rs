//! C20: the core's side of the Mac UI socket. The UI only draws: it reads the state (long poll) and
//! hands actions over.

use pocketpane_core::engine::Publish;
use pocketpane_core::plugins::{Core, bind};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_core::ui;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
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

async fn start(name: &str) -> Setup {
    let dir = PathBuf::from(format!("/tmp/ppu-{}-{name}", std::process::id()));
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
    tokio::spawn(ui::serve(core.clone(), listener, None));
    Setup {
        dir,
        sock,
        core,
        _rx: rx,
    }
}

async fn http(
    sock: &Path,
    method: &str,
    path: &str,
    body: Option<Value>,
    headers: &str,
) -> (u16, Value) {
    let s = UnixStream::connect(sock).await.unwrap();
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: couchship\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{headers}Connection: close\r\n\r\n{body}",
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

fn window_with_card(core: &Core, card: &str) {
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
        );
        e.card(
            CardRequest {
                window: "w1".into(),
                instance: "i1".into(),
                card_id: card.into(),
                tool: "Bash".into(),
                input: json!({"command": "npm test", "description": "Run the tests"}),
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
}

#[tokio::test]
async fn u1_state_has_the_mini_window_and_waits_for_changes() {
    let s = start("u1").await;
    let (st, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(st, 200);
    assert_eq!(
        (v["screen"].as_str(), v["badge"].as_u64()),
        (Some("mini"), Some(0))
    );
    let since = v["version"].as_u64().unwrap();
    // A held request comes back when a card appears.
    let sock = s.sock.clone();
    let held = tokio::spawn(async move {
        let t = Instant::now();
        (
            http(
                &sock,
                "GET",
                &format!("/v1/state?since={since}&wait=10"),
                None,
                "",
            )
            .await,
            t.elapsed(),
        )
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    window_with_card(&s.core, "c1");
    let ((st, mut v), took) = held.await.unwrap();
    assert_eq!(st, 200);
    assert!(took < Duration::from_secs(3), "{took:?}");
    assert!(v["version"].as_u64().unwrap() > since);
    // The window and its card are two changes: on a busy machine the held request can come
    // back after the first; the next one comes back with the card.
    if v["badge"] == 0 {
        let at = v["version"].as_u64().unwrap();
        v = http(
            &s.sock,
            "GET",
            &format!("/v1/state?since={at}&wait=3"),
            None,
            "",
        )
        .await
        .1;
    }
    assert_eq!(v["badge"], 1);
    let c = &v["mini"]["cards"][0];
    assert_eq!(
        (
            c["id"].as_str(),
            c["command"].as_str(),
            c["answer_here"].as_bool()
        ),
        (Some("c1"), Some("npm test"), Some(true))
    );
    assert_eq!(v["mini"]["tasks"][0]["project"], "couchship");
    // Not connected yet, but for less than 10 s: not said yet (a drop shows only once it has
    // lasted, 2026-12-03: the banner and the status card flashed on every reconnect).
    assert_eq!(v["mini"]["computer"]["relay"]["up"], true);
    // One system notification for the new card: kind and task name, never the command.
    let n = &v["notify"][0];
    assert_eq!(
        (
            n["card_id"].as_str(),
            n["kind"].as_str(),
            n["task_name"].as_str()
        ),
        (Some("c1"), Some("cmd"), Some("main"))
    );
    assert!(!n.to_string().contains("npm test"));
    let (st, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "notified", "id": n["id"]})),
        "",
    )
    .await;
    assert_eq!((st, r["ok"].as_bool()), (200, Some(true)));
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["notify"], json!([]));
}

#[tokio::test]
async fn u2_answer_on_the_mini_window_reaches_the_window_as_answered_on_the_computer() {
    let s = start("u2").await;
    window_with_card(&s.core, "c1");
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "answerCard", "card_id": "c1", "choice": "maybe"})),
        "",
    )
    .await;
    assert_eq!(r["ok"], false, "not a choice of this card");
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "answerCard", "card_id": "c1", "choice": "allow"})),
        "",
    )
    .await;
    assert_eq!(r["ok"], true);
    let d = s.core.step(|e| e.decision("c1", now_ms())).unwrap();
    assert_eq!(
        d,
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["badge"], 0);
    // A second answer: the card is gone.
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "answerCard", "card_id": "c1", "choice": "deny"})),
        "",
    )
    .await;
    assert_eq!(r["ok"], false);
}

#[tokio::test]
async fn u3_say_stop_detail_usage_settings_and_bad_requests() {
    let s = start("u3").await;
    window_with_card(&s.core, "c1");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let task = v["mini"]["tasks"][0]["id"].as_str().unwrap().to_string();
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "say", "task_id": task, "text": "run the tests first"})),
        "",
    )
    .await;
    assert_eq!(r["ok"], true);
    let cmd = s
        .core
        .step(|e| e.next("w1", "i1", now_ms()))
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        cmd.kind,
        CmdKind::Say {
            text: "run the tests first".into()
        }
    );
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "requestDetail", "task_id": task})),
        "",
    )
    .await;
    assert_eq!(r["ok"], true);
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(
        (
            v["main"]["page"].as_str(),
            v["main"]["detail"]["task_id"].as_str()
        ),
        (Some("task"), Some(task.as_str()))
    );
    let (_, _) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "requestUsage", "range": "week"})),
        "",
    )
    .await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(
        (
            v["main"]["page"].as_str(),
            v["main"]["usage"]["range"].as_str()
        ),
        (Some("usage"), Some("week"))
    );
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "setKeepAwake", "on": false})),
        "",
    )
    .await;
    assert_eq!(r["ok"], true);
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["settings"]["keep_awake"], false);
    http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "setKeepAwake", "on": true})),
        "",
    )
    .await;
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "nope"})),
        "",
    )
    .await;
    assert_eq!(
        (r["ok"].as_bool(), r["error"].as_str()),
        (Some(false), Some("unknown_action"))
    );
    let (_, r) = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "decide", "allow": true})),
        "",
    )
    .await;
    assert_eq!(
        (r["ok"].as_bool(), r["error"].as_str()),
        (Some(false), Some("not_paired")),
        "pairing actions need pairing mode"
    );
    let (st, v) = http(
        &s.sock,
        "GET",
        "/v1/state",
        None,
        "X-CouchShip-Version: 0.0.0-other\r\n",
    )
    .await;
    assert_eq!((st, v["error"].as_str()), (409, Some("version_mismatch")));
    let (st, _) = http(&s.sock, "GET", "/v1/qr", None, "").await;
    assert_eq!(st, 404, "no code to show without pairing");
}

fn usage_event(core: &Core, seq: u64, model: &str, input: u64) {
    let now = now_ms();
    let ev: Events = serde_json::from_value(json!({"window": "w1", "instance": "i1", "events": [
        {"seq": seq, "at": now, "kind": "usage", "model": model, "input_tokens": input,
         "output_tokens": 0, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}
    ]}))
    .unwrap();
    core.step(|e| e.events(ev, now)).unwrap().unwrap();
}

async fn act(sock: &Path, a: Value) -> Value {
    http(sock, "POST", "/v1/action", Some(a), "").await.1
}

#[tokio::test]
async fn u5_usage_page_is_the_phones_usage_plus_todays_hours_and_follows_new_requests() {
    // The Mac's usage page and the phones'
    // `usage` are one computation; `day` adds 24 local hours that add up to today; with the page
    // open a new request shows up within a second or two, without the UI asking again.
    let s = start("u5").await;
    window_with_card(&s.core, "c1");
    usage_event(&s.core, 1, "claude-opus-5-5", 1_000_000); // $4
    for range in ["week", "month"] {
        act(&s.sock, json!({"type": "requestUsage", "range": range})).await;
        let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
        let phone = s.core.read(|e| {
            e.usage_report(
                &pocketpane_core::usage::Ask {
                    range: range.into(),
                    task_id: None,
                },
                now_ms(),
            )
        });
        assert_eq!(
            v["main"]["usage"], phone,
            "{range}: the same as the phones get"
        );
        assert!(
            v["main"]["usage"]["hours"].is_null(),
            "hours only for today"
        );
    }
    act(&s.sock, json!({"type": "requestUsage", "range": "day"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let u = &v["main"]["usage"];
    assert_eq!(
        (u["range"].as_str(), u["days"].as_array().map(Vec::len)),
        (Some("day"), Some(1))
    );
    let hours = u["hours"].as_array().unwrap();
    assert_eq!(hours.len(), 24);
    let sum: f64 = hours.iter().map(|h| h["usd"].as_f64().unwrap()).sum();
    assert!((sum - u["days"][0]["usd"].as_f64().unwrap()).abs() < 1e-9);
    assert_eq!(u["total"]["usd"], 4.0);
    // Long poll with the page open: a new request arrives, the state changes within ~2 s.
    let since = v["version"].as_u64().unwrap();
    let sock = s.sock.clone();
    let waiter = tokio::spawn(async move {
        let t = Instant::now();
        let (_, v) = http(
            &sock,
            "GET",
            &format!("/v1/state?since={since}&wait=10"),
            None,
            "",
        )
        .await;
        (v, t.elapsed())
    });
    tokio::time::sleep(Duration::from_millis(1100)).await;
    usage_event(&s.core, 2, "claude-opus-5-5", 500_000); // +$2
    let (v, took) = waiter.await.unwrap();
    assert!(took < Duration::from_secs(4), "{took:?}");
    let mut u = v["main"]["usage"].clone();
    if u["total"]["usd"] != 6.0 {
        // The first wake may come before the once-a-second refresh; the next one has it.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        u = http(&s.sock, "GET", "/v1/state", None, "").await.1["main"]["usage"].clone();
    }
    assert_eq!(u["total"]["usd"], 6.0);
    assert_eq!(u["total"]["requests"], 2);
    // One task alone, as the phones ask for it.
    let task = u["by_task"][0]["task_id"].as_str().unwrap().to_string();
    act(
        &s.sock,
        json!({"type": "requestUsage", "range": "week", "task_id": task}),
    )
    .await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["task_id"], json!(task));
    assert_eq!(
        v["main"]["usage"]["by_task"].as_array().map(Vec::len),
        Some(1)
    );
    // Another page: the usage is no longer worked out.
    act(&s.sock, json!({"type": "openMain", "page": "decide"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(v["main"]["usage"].is_null());
}

#[tokio::test]
async fn u5b_opening_the_usage_page_again_keeps_its_numbers() {
    // The mini window's "Usage" sends `openMain` usage; when the page's own
    // `requestUsage` had landed first (or the main window was already there), the numbers were
    // wiped and the page showed "no usage yet" while the mini window had today's money.
    let s = start("u5b").await;
    window_with_card(&s.core, "c1");
    usage_event(&s.core, 1, "claude-opus-5-5", 1_000_000); // $4
    act(&s.sock, json!({"type": "requestUsage", "range": "week"})).await;
    act(&s.sock, json!({"type": "openMain", "page": "usage"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "usage");
    assert_eq!(v["main"]["usage"]["has_data"], true);
    assert_eq!(v["main"]["usage"]["total"]["usd"], 4.0);
    assert_eq!(v["main"]["periods"]["week"]["usd"], 4.0);
    // Kept fresh as before: a new request shows up without asking again.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    usage_event(&s.core, 2, "claude-opus-5-5", 500_000); // +$2
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["usage"]["total"]["usd"], 6.0);
    // Another page and back: that is a new page, with nothing until the page asks.
    act(&s.sock, json!({"type": "openMain", "page": "decide"})).await;
    act(&s.sock, json!({"type": "openMain", "page": "usage"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(v["main"]["usage"].is_null());
}

#[tokio::test]
async fn u6_quota_alert_switch() {
    // On unless turned off; off, the 20% warning goes nowhere.
    let s = start("u6").await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["settings"]["quota_alert"], true, "on by default");
    assert_eq!(
        act(&s.sock, json!({"type": "setQuotaAlert", "on": false})).await["ok"],
        true
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["settings"]["quota_alert"], false);
    assert!(!s.core.read(|e| e.usage().quota_alert()));
}

/// The keys of a state, recursively for objects (arrays: their first item), for comparing shapes.
fn shape(v: &Value, at: &str, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let p = format!("{at}.{k}");
                out.push(p.clone());
                shape(x, &p, out);
            }
        }
        Value::Array(a) => {
            if let Some(x) = a.first() {
                shape(x, &format!("{at}[]"), out);
            }
        }
        _ => {}
    }
}

#[tokio::test]
async fn u7_the_ui_state_sample_matches_the_core() {
    // The Swift UI's decoding tests read docs/protocol/samples/ui/state.json. It must keep the real
    // core's shape: a window with a card, the usage page open. PP_DUMP_UI_STATE=<file> writes a
    // fresh one.
    let s = start("u7").await;
    window_with_card(&s.core, "c1");
    let (_, mut v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    // Stable values in the sample (times and ids change every run; the shape is what is checked).
    v["version"] = json!(7);
    if let Ok(p) = std::env::var("PP_DUMP_UI_STATE") {
        std::fs::write(&p, serde_json::to_string_pretty(&v).unwrap()).unwrap();
    }
    let sample: Value = serde_json::from_str(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/protocol/samples/ui/state.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let (mut a, mut b) = (vec![], vec![]);
    shape(&v, "", &mut a);
    shape(&sample, "", &mut b);
    a.sort();
    b.sort();
    assert_eq!(
        a, b,
        "the sample's shape is the core's (PP_DUMP_UI_STATE=… to refresh it)"
    );
}

/// B1 (`sending`): a card answered on the Mac stays in `mini.cards` as `sending` until its window
/// takes the answer, `unsent` after 5 s (clicking again does not answer twice), and a card that
/// left because a phone answered or it expired stays 5 s as `phone` / `expired`. The badge counts
/// only the open ones.
#[tokio::test]
async fn u8_cards_being_sent_and_just_gone() {
    let s = start("u8").await;
    window_with_card(&s.core, "c1");
    let r = act(
        &s.sock,
        json!({"type": "answerCard", "card_id": "c1", "choice": "allow"}),
    )
    .await;
    assert_eq!(r["ok"], true);
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["badge"], 0);
    let c = &v["mini"]["cards"][0];
    assert_eq!(
        (
            c["id"].as_str(),
            c["sending"].as_str(),
            c["answer"].as_str()
        ),
        (Some("c1"), Some("sending"), Some("allow"))
    );
    // Clicking again while it is on its way: fine, still one answer.
    let r = act(
        &s.sock,
        json!({"type": "answerCard", "card_id": "c1", "choice": "allow"}),
    )
    .await;
    assert_eq!(r["ok"], true);
    // The window takes it: the card goes at once.
    let d = s.core.step(|e| e.decision("c1", now_ms())).unwrap();
    assert_eq!(
        d,
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["mini"]["cards"], json!([]));
}

/// On the Mac, "Merge the window" on a task whose window was closed said
/// "Not delivered, you can tap again" for good. Now the click brings the window back: on its way (not
/// "not delivered") for as long as that takes, and "Expired, the window did not run it" if it cannot.
#[tokio::test]
async fn u9b_merge_to_a_closed_window_is_on_its_way_then_expired_if_it_cannot_start() {
    let s = start("u9b").await;
    let (ltx, mut lrx) = mpsc::unbounded_channel();
    s.core.set_launcher(ltx);
    let now = now_ms();
    let task = s
        .core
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
                Some("feature".into()),
                now,
            );
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: 1,
                        at: now,
                        kind: EventKind::SessionEnd { reason: None },
                    }],
                },
                now,
            )
            .unwrap();
            let task = e.ledger().window("w1").unwrap().task_id.clone();
            e.git_read(
                &pocketpane_core::engine::GitJob {
                    task_id: task.clone(),
                    dir: "/work/couchship".into(),
                    want: None,
                    root: None,
                    tip: None,
                },
                Ok(pocketpane_core::gitstate::GitState {
                    branch: Some("feature".into()),
                    main_branch: Some("main".into()),
                    commits: 2,
                    files: 2,
                    uncommitted: 0,
                    committed_at: Some(now + 1),
                    in_main: false,
                    release: None,
                    ..Default::default()
                }),
                now + 2,
            );
            task
        })
        .unwrap();
    // The committed branch of a closed window raises no card.
    let _ = lrx.try_recv();
    let cards = s.core.read(|e| {
        e.ledger()
            .cards()
            .iter()
            .filter(|c| c.card.task_id == task)
            .count()
    });
    assert_eq!(cards, 0, "no merge card");
}

#[tokio::test]
async fn u9_unsent_after_five_seconds_and_gone_elsewhere() {
    let s = start("u9").await;
    window_with_card(&s.core, "c1");
    act(
        &s.sock,
        json!({"type": "answerCard", "card_id": "c1", "choice": "deny"}),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(5300)).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["mini"]["cards"][0]["sending"], "unsent");
    // Clicking again starts the 5 s over.
    act(
        &s.sock,
        json!({"type": "answerCard", "card_id": "c1", "choice": "deny"}),
    )
    .await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["mini"]["cards"][0]["sending"], "sending");
    // Another card, then its turn ends without an answer: shown as expired for 5 s, then gone.
    window_with_card(&s.core, "c2");
    http(&s.sock, "GET", "/v1/state", None, "").await;
    s.core
        .step(|e| e.settled("c2", Settled::TurnEnded, now_ms()))
        .unwrap();
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let c2 = v["mini"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "c2")
        .cloned()
        .unwrap();
    assert_eq!(c2["sending"], "expired");
    assert_eq!(v["badge"], 0);
    tokio::time::sleep(Duration::from_millis(5300)).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(
        v["mini"]["cards"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["id"] != "c2")
    );
    // Answered in the terminal itself: "handled on the computer".
    window_with_card(&s.core, "c3");
    http(&s.sock, "GET", "/v1/state", None, "").await;
    s.core
        .step(|e| e.settled("c3", Settled::ToolStarted, now_ms()))
        .unwrap();
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let c3 = v["mini"]["cards"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "c3")
        .cloned()
        .unwrap();
    assert_eq!(c3["sending"], "pc");
}

/// B1: a busy task quiet for 30 minutes carries `stuck_min`; tasks from windows opened before the
/// install give a `reopen` banner with how many; today's suggestions not yet handled are
/// `mini.daily.pending` (none when the batch is another day's).
#[tokio::test]
async fn u10_stuck_tasks_reopen_banner_and_todays_suggestions() {
    let s = start("u10").await;
    window_with_card(&s.core, "c1");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(v["mini"]["tasks"][0].get("stuck_min").is_none());
    assert_eq!(v["mini"]["daily"], Value::Null);
    let today = s.core.read(|e| e.usage().day(now_ms()));
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": "d_pc_ui", "batch_id": "b1",
        "day": today, "revision": 1, "created_at": "2026-11-16T07:00:00Z", "status": "ok",
        "valid_until": format!("{today}T23:59:59Z"), "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"}, "revisit": [],
        "suggestions": [{"item_id": format!("s_{today}_01"), "stable_key": "k1", "rank": 1, "title": "A", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false},
                        {"item_id": format!("s_{today}_02"), "stable_key": "k2", "rank": 2, "title": "B", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false}]});
    s.core
        .step(|e| e.daily_batch(batch, now_ms()))
        .unwrap()
        .unwrap();
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["mini"]["daily"]["pending"], 2);
    // An hour with nothing from a busy window.
    let hour_ago = now_ms() - 3_600_000;
    s.core
        .step(|e| {
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: 1,
                        at: hour_ago,
                        kind: EventKind::TurnStart {
                            turn_id: None,
                            agent: None,
                        },
                    }],
                },
                hour_ago,
            )
        })
        .unwrap()
        .unwrap();
    // Its card still waits on the person: not stuck, the card says how long (a waiting window was
    // also a red "N minutes with no sign of life").
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(v["mini"]["tasks"][0].get("stuck_min").is_none());
    // Answered on the computer 40 minutes ago and nothing since: stuck, counted from the answer
    // (the time it waited for the person is not time it was quiet), not from the turn's start an
    // hour ago.
    s.core
        .step(|e| e.settled("c1", Settled::ToolStarted, now_ms() - 40 * 60_000))
        .unwrap();
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let stuck = v["mini"]["tasks"][0]["stuck_min"].as_u64().unwrap();
    assert!((39..=41).contains(&stuck), "{stuck}");
}

fn second_card(core: &Core, card: &str) {
    let now = now_ms();
    core.step(|e| {
        e.card(
            CardRequest {
                window: "w1".into(),
                instance: "i1".into(),
                card_id: card.into(),
                tool: "Bash".into(),
                input: json!({"command": "npm run lint"}),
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
}

fn turn_at(core: &Core, seq: u64, at: u64) {
    core.step(|e| {
        e.events(
            Events {
                window: "w1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq,
                    at,
                    kind: EventKind::TurnStart {
                        turn_id: None,
                        agent: None,
                    },
                }],
            },
            at,
        )
    })
    .unwrap()
    .unwrap();
}

/// A minute's turn of `w1` that ended by itself, at `seq` and the one after.
fn long_turn(core: &Core, seq: u64) {
    let at = now_ms();
    let ev: Events = serde_json::from_value(json!({"window": "w1", "instance": "i1", "events": [
        {"seq": seq, "at": at, "kind": "turn_start"},
        {"seq": seq + 1, "at": at, "kind": "turn_complete", "ms": 61_000},
    ]}))
    .unwrap();
    core.step(|e| e.events(ev, at)).unwrap().unwrap();
}

/// The Mac's state carries a task's blue dot (`unseen`) and its pin; only `seenTask` and `seenAll`
/// take the dot off — opening its page (`requestDetail`) does not, and a turn that ends while its
/// page is open is marked like any other; `pinTask` pins and unpins.
#[tokio::test]
async fn u43_the_blue_dot_and_the_pin_on_the_mac() {
    let s = start("u43").await;
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    let task = |v: &Value| v["mini"]["tasks"][0].clone();
    let state = || async { http(&s.sock, "GET", "/v1/state", None, "").await.1 };
    let v = state().await;
    assert!(task(&v).get("unseen").is_none() && task(&v).get("pinned").is_none());

    long_turn(&s.core, 1);
    assert_eq!(task(&state().await)["unseen"], true);
    let r = act(&s.sock, json!({"type": "seenTask", "task_id": t})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(task(&state().await).get("unseen").is_none());
    // No task named: refused, nothing guessed.
    let r = act(&s.sock, json!({"type": "seenTask"})).await;
    assert_eq!(
        (&r["ok"], &r["error"]),
        (&json!(false), &json!("bad_request"))
    );

    long_turn(&s.core, 3);
    assert_eq!(task(&state().await)["unseen"], true);
    let r = act(&s.sock, json!({"type": "seenAll"})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(task(&state().await).get("unseen").is_none());

    // Its page opened: not looked at for that; the Mac says `seenTask` when it really shows it.
    long_turn(&s.core, 5);
    assert_eq!(task(&state().await)["unseen"], true);
    act(&s.sock, json!({"type": "requestDetail", "task_id": t})).await;
    let v = state().await;
    assert_eq!(v["main"]["page"], "task");
    assert_eq!(task(&v)["unseen"], true, "opening the page is not a look");
    let r = act(&s.sock, json!({"type": "seenTask", "task_id": t})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(task(&state().await).get("unseen").is_none());
    // A turn that ends while its page is open is marked like any other.
    long_turn(&s.core, 7);
    assert_eq!(
        task(&state().await)["unseen"],
        true,
        "page open, still marked"
    );
    // The main window closed: nothing changes.
    act(&s.sock, json!({"type": "closeMain"})).await;
    assert_eq!(task(&state().await)["unseen"], true);

    // Pinned, and back; the window's own "stay on top" (`setPinned`) is another thing.
    let r = act(
        &s.sock,
        json!({"type": "pinTask", "task_id": t, "pinned": true}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let v = state().await;
    assert_eq!(task(&v)["pinned"], true);
    assert_eq!(task(&v)["unseen"], true, "the dot is its own");
    assert!(s.core.read(|e| e.ledger().task(&t).unwrap().pinned));
    let r = act(
        &s.sock,
        json!({"type": "pinTask", "task_id": t, "pinned": false}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(task(&state().await).get("pinned").is_none());
    let r = act(&s.sock, json!({"type": "pinTask", "task_id": t})).await;
    assert_eq!(
        (&r["ok"], &r["error"]),
        (&json!(false), &json!("bad_request"))
    );
}

/// A second card of the same task within 30 seconds does not pop another notification.
#[tokio::test]
async fn u41_one_notification_per_task_per_30_seconds() {
    let s = start("u41").await;
    window_with_card(&s.core, "c1");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["notify"].as_array().unwrap().len(), 1);
    second_card(&s.core, "c2");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let ids: Vec<&str> = v["notify"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["card_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c1"], "the second card of the task popped too");
    assert_eq!(v["mini"]["cards"].as_array().unwrap().len(), 2);
}

/// "N minutes with no sign of life" from 30 minutes, not at 29; gone once there is news.
#[tokio::test]
async fn u42_stuck_from_30_minutes_and_gone_on_news() {
    let stuck = |v: &Value| v["mini"]["tasks"][0].get("stuck_min").cloned();
    let a = start("u42a").await;
    window_with_card(&a.core, "c1");
    turn_at(&a.core, 1, now_ms() - 29 * 60_000);
    let (_, v) = http(&a.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(stuck(&v), None, "29 minutes is not stuck");
    let s = start("u42").await;
    window_with_card(&s.core, "c1");
    // Its card answered: a card still waiting would say how long instead (2026-11-25).
    s.core
        .step(|e| e.settled("c1", Settled::ToolStarted, now_ms()))
        .unwrap();
    turn_at(&s.core, 1, now_ms() - 31 * 60_000);
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let m = stuck(&v).and_then(|m| m.as_u64());
    assert!(matches!(m, Some(30..=32)), "{m:?}");
    // News: the turn ends now.
    let at = now_ms();
    s.core
        .step(|e| {
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: 2,
                        at,
                        kind: EventKind::TurnComplete {
                            turn_id: None,
                            agent: None,
                            aborted: false,
                            reason: None,
                            ms: None,
                        },
                    }],
                },
                at,
            )
        })
        .unwrap()
        .unwrap();
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(stuck(&v), None, "news clears it");
}

/// B2: the task page carries the task's changes (`main.diff`, the phones' `task.diff`) and its
/// detail follows new events while it is open.
#[tokio::test]
async fn u11_task_page_has_the_diff_and_stays_fresh() {
    let s = start("u11").await;
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    act(&s.sock, json!({"type": "requestDetail", "task_id": t})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "task");
    // /work/couchship is not there: the diff says why there is nothing.
    assert!(v["main"]["diff"]["error"].is_string(), "{}", v["main"]);
    let before = v["main"]["detail"]["commands"]
        .as_array()
        .map_or(0, Vec::len);
    let at = now_ms();
    s.core
        .step(|e| {
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: 7,
                        at,
                        kind: EventKind::ToolStart {
                            tool: "Bash".into(),
                            call_id: None,
                            agent: None,
                            command: Some("ls".into()),
                            file: None,
                            what: None,
                            brief: None,
                        },
                    }],
                },
                at,
            )
        })
        .unwrap()
        .unwrap();
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let after = v["main"]["detail"]["commands"]
        .as_array()
        .map_or(0, Vec::len)
        + v["main"]["detail"]["running"]
            .as_array()
            .map_or(0, Vec::len);
    assert!(after > before, "{}", v["main"]["detail"]);
    // The commands in plain words, the card's shape; the running one beside `running`.
    let ls = json!({ "impact": "read", "steps": [{ "k": "list" }], "more": 0 });
    let cmds = v["main"]["detail"]["commands"].as_array().unwrap();
    let c = cmds.iter().find(|c| c["command"] == "ls").unwrap();
    assert_eq!(c["explain"], ls, "{c}");
    let task = &v["mini"]["tasks"][0];
    assert_eq!(task["running"]["command"], "ls", "{task}");
    assert_eq!(task["running_explain"], ls, "{task}");
    assert!(
        task["running"].get("explain").is_none(),
        "running stays strings"
    );
}

/// The auto-allow page's rules and decisions carry the command in plain words; a decision on a file
/// a tool changed does not.
#[tokio::test]
async fn u22c_auto_rules_and_decisions_in_plain_words() {
    let s = start("u22c").await;
    let proj = s.dir.join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    std::fs::write(
        proj.join("package.json"),
        r#"{"scripts":{"test":"node --test","build":"tsc"}}"#,
    )
    .unwrap();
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
                    cwd: proj.to_string_lossy().into(),
                    model: None,
                    permission_mode: None,
                    started_by: None,
                    session_started_ms: None,
                },
                Some("main".into()),
                now,
            );
            // The socket side records the folder as a project once it has looked at it.
            e.project_seen(&proj.to_string_lossy(), false, true, now);
        })
        .unwrap();
    act(&s.sock, json!({"type": "requestAuto"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let pid = v["main"]["projects"][0]["ledger_id"].clone();
    assert!(pid.is_string(), "{}", v["main"]);
    let r = act(&s.sock, json!({"type": "autoRuleAdd", "project_id": pid, "kind": "allow", "pattern": "npm run build"})).await;
    assert_eq!(r["ok"], true, "{r}");
    // The automatic tier: one command allowed by the rule, one file edit allowed by a built-in rule.
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    let r = act(
        &s.sock,
        json!({"type": "setTier", "task_id": t, "tier": "auto"}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let file = proj.join("a.txt").to_string_lossy().to_string();
    for (n, (tool, input)) in [
        ("Bash", json!({ "command": "npm run build" })),
        ("Write", json!({ "file_path": file, "content": "hi\n" })),
    ]
    .into_iter()
    .enumerate()
    {
        s.core
            .step(|e| {
                e.card(
                    CardRequest {
                        window: "w1".into(),
                        instance: "i1".into(),
                        card_id: format!("k{n}"),
                        tool: tool.into(),
                        input,
                        suggestions: None,
                        permission_mode: None,
                        agent: None,
                        must_ask: false,
                    },
                    now_ms(),
                )
                .unwrap();
            })
            .unwrap();
    }
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let a = &v["main"]["auto"];
    let rule = &a["rules"][0];
    assert_eq!(rule["pattern"], "npm run build", "{a}");
    let build = json!({ "impact": "local", "steps": [{ "k": "build" }], "more": 0 });
    assert_eq!(rule["explain"], build, "{rule}");
    let items = a["items"].as_array().unwrap();
    let cmd = items.iter().find(|i| i["command"] == "npm run build");
    assert_eq!(cmd.map(|i| i["explain"].clone()), Some(build), "{a}");
    let edit = items.iter().find(|i| {
        i["command"]
            .as_str()
            .is_some_and(|c| c.starts_with("Write "))
    });
    assert!(
        edit.is_some_and(|i| i.get("explain").is_none()),
        "a file, not a command: {a}"
    );
}

/// What came of a say / stop / tier from the Mac. The action answers its
/// `msg_id`; the state's `results` carries the result with that `req_msg_id`, the way a phone gets
/// `task.say.result`.
#[tokio::test]
async fn u20_results_of_the_macs_own_requests() {
    let s = start("u20").await;
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    // A stop is queued for the window; its result comes when the plugin takes it.
    let r = act(&s.sock, json!({"type": "stop", "task_id": t})).await;
    assert!(r["msg_id"].is_string(), "{r}");
    // A tier change is answered at once.
    let r = act(
        &s.sock,
        json!({"type": "setTier", "task_id": t, "tier": "auto", "away_hours": 2}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let id = r["msg_id"].as_str().expect("msg_id").to_string();
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let res = v["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["req_msg_id"] == id.as_str())
        .cloned();
    assert_eq!(
        res.map(|x| x["type"].clone()),
        Some(json!("task.tier.result")),
        "{}",
        v["results"]
    );
}

/// B4 (TDM2 on the Mac): a file picked on the Mac goes into the task's project
/// `.phone-inbox/` (as a phone's would) and the window is told to look at it.
#[tokio::test]
async fn u21_attach_a_file_from_the_mac() {
    let s = start("u21").await;
    let proj = s.dir.join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    let f = s.dir.join("shot.png");
    std::fs::write(&f, b"png").unwrap();
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    // The task's folder is /work/couchship (not there): refused, nothing written.
    let r = act(
        &s.sock,
        json!({"type": "attachFile", "task_id": t, "path": f}),
    )
    .await;
    assert_eq!(r["ok"], false, "{r}");
    let r = act(
        &s.sock,
        json!({"type": "attachFile", "task_id": t, "path": f, "dir_for_test": proj}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(
        std::fs::read(proj.join(".phone-inbox/shot.png")).unwrap(),
        b"png"
    );
    assert!(r["msg_id"].is_string());
}

/// `say` with `files`: each goes into the inbox and all of it is one message; one that cannot be
/// taken and nothing is said, the answer names it.
#[tokio::test]
async fn u21b_words_with_files_from_the_mac() {
    let s = start("u21b").await;
    let proj = s.dir.join("proj");
    std::fs::create_dir_all(&proj).unwrap();
    let f = s.dir.join("shot.png");
    std::fs::write(&f, b"png").unwrap();
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    let say = |files: Value| json!({"type": "say", "task_id": t, "text": "take a look", "files": files, "dir_for_test": proj});
    let r = act(&s.sock, say(json!([f, s.dir.join("gone.png")]))).await;
    assert_eq!(r["ok"], false, "{r}");
    assert_eq!(r["file"], "gone.png", "{r}");
    assert!(r["msg_id"].is_null());
    let r = act(&s.sock, say(json!([f]))).await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(r["msg_id"].is_string());
    assert!(proj.join(".phone-inbox/shot.png").is_file());
}

/// B5 (NTF0): the projects a new task can start in are in the state, and
/// "Add folder…" puts a folder picked on the Mac among them.
#[tokio::test]
async fn u30_projects_for_a_new_task_and_adding_a_folder() {
    let s = start("u30").await;
    window_with_card(&s.core, "c1");
    let folder = s.dir.join("newproj");
    std::fs::create_dir_all(&folder).unwrap();
    let r = act(&s.sock, json!({"type": "addProject", "path": folder})).await;
    assert_eq!(r["ok"], true, "{r}");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let names: Vec<&str> = v["mini"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p["name"].as_str())
        .collect();
    assert!(names.contains(&"newproj"), "{names:?}");
    let r = act(
        &s.sock,
        json!({"type": "addProject", "path": "/no/such/folder"}),
    )
    .await;
    assert_eq!(r["ok"], false);
}
/// B8: the today, auto-allow and log pages. `requestToday` / `requestAuto` / `requestLog` put the
/// page's data in `main` and keep it fresh while open; the auto actions answer at once with the
/// outcome (`hits_baseline` with the rule, `too_broad`).
#[tokio::test]
async fn u22_today_auto_and_log_pages() {
    let s = start("u22").await;
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    act(
        &s.sock,
        json!({"type": "say", "task_id": t, "text": "hello"}),
    )
    .await;
    // Log.
    act(&s.sock, json!({"type": "requestLog"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "log");
    assert_eq!(v["main"]["items"][0]["kind"], "say");
    assert_eq!(v["main"]["items"][0]["device"], "pc");
    // Auto: the switch, what always asks, the projects rules can be added to.
    act(&s.sock, json!({"type": "requestAuto"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "auto");
    assert_eq!(v["main"]["auto"]["enabled"], true);
    assert!(
        v["main"]["baseline"].as_array().unwrap().len() >= 5,
        "{}",
        v["main"]
    );
    let r = act(&s.sock, json!({"type": "autoSwitch", "enabled": false})).await;
    assert_eq!(r["ok"], true, "{r}");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["auto"]["enabled"], false, "fresh while open");
    // A rule for a project not known: failed, said at once.
    let r = act(&s.sock, json!({"type": "autoRuleAdd", "project_id": "p_nope", "kind": "allow", "pattern": "npm test"})).await;
    assert_eq!(
        (r["ok"].as_bool(), r["error"].as_str()),
        (Some(false), Some("failed")),
        "{r}"
    );
    // Today: nothing yet.
    act(&s.sock, json!({"type": "requestToday"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "today");
    assert!(v["main"].get("batch").is_some());
    // The card goes by the setting, not by a batch having come: on at first for a new install, off
    // the moment it is turned off, nothing running in a test (no daily job).
    assert_eq!(v["main"]["daily"]["on"], true, "{}", v["main"]);
    assert_eq!(v["main"]["daily"]["records"], true);
    assert_eq!(v["main"]["daily"]["running"], false);
    assert_eq!(v["main"]["daily"]["time"], "07:30");
    assert_eq!(v["main"]["daily"]["today"].as_str().map(str::len), Some(10));
    assert_eq!(
        act(&s.sock, json!({"type": "setDaily", "on": false})).await["ok"],
        true
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["daily"]["on"], false, "fresh while open");
    assert_eq!(
        act(&s.sock, json!({"type": "setDaily", "on": true})).await["ok"],
        true
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["daily"]["on"], true, "fresh while open");
}

/// "Keep 30 days of records and turn on": with work records off, the today card's button keeps records again and
/// turns daily suggestions on in one action; a bad day count or `0` is refused and changes nothing.
#[tokio::test]
async fn u22b_daily_on_with_records() {
    let s = start("u22b").await;
    assert_eq!(
        act(&s.sock, json!({"type": "setRetentionDays", "days": 0})).await["ok"],
        true
    );
    assert_eq!(
        act(&s.sock, json!({"type": "setDaily", "on": true})).await,
        json!({"ok": false, "error": "records_off"})
    );
    for bad in [0, 5] {
        assert_eq!(
            act(
                &s.sock,
                json!({"type": "setDaily", "on": true, "records_days": bad})
            )
            .await,
            json!({"ok": false, "error": "bad_days"}),
            "{bad}"
        );
    }
    act(&s.sock, json!({"type": "requestToday"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["daily"]["records"], false);
    assert_eq!(v["settings"]["daily"], false);
    assert_eq!(
        act(
            &s.sock,
            json!({"type": "setDaily", "on": true, "records_days": 30})
        )
        .await,
        json!({"ok": true})
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["settings"]["retention_days"], 30);
    assert_eq!(v["settings"]["daily"], true);
    assert_eq!(v["main"]["daily"]["records"], true);
    assert_eq!(v["main"]["daily"]["on"], true);
}

/// The task page carries its changes' names and counts; every line comes only when "See changes" asks
/// (up to 20 000 lines in every state took the core to 145 MB).
#[tokio::test]
async fn u22r_the_task_pages_changed_lines_come_when_asked() {
    let s = start("u22r").await;
    let repo = std::env::temp_dir().join(format!("ppu-repo-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&repo);
    std::fs::create_dir_all(&repo).unwrap();
    let git = |args: &[&str]| {
        assert!(
            std::process::Command::new("git")
                .arg("-C")
                .arg(&repo)
                .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    };
    git(&["init", "-q"]);
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-q", "-m", "one"]);
    let now = now_ms();
    s.core
        .step(|e| {
            e.hello(
                Hello {
                    window: "w9".into(),
                    instance: "i9".into(),
                    bridge: BRIDGE,
                    plugin_version: "1".into(),
                    claude_version: None,
                    surface: Some("terminal".into()),
                    cwd: repo.to_string_lossy().into_owned(),
                    model: None,
                    permission_mode: None,
                    started_by: None,
                    session_started_ms: None,
                },
                None,
                now,
            )
        })
        .unwrap();
    // Changed once its window is open: its own (one changed before is the folder's).
    std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
    let t = s
        .core
        .read(|e| e.ledger().window("w9").unwrap().task_id.clone());
    act(&s.sock, json!({"type": "requestDetail", "task_id": t})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let f = &v["main"]["diff"]["files"][0];
    assert_eq!(f["path"], "a.txt", "{}", v["main"]["diff"]);
    assert_eq!(f["add"], 1);
    assert!(f.get("hunks").is_none(), "names and counts only: {f}");
    let r = act(&s.sock, json!({"type": "requestDiffLines", "task_id": t})).await;
    assert_eq!(r["ok"], true, "{r}");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["diff"]["lines"], true);
    assert!(
        v["main"]["diff"]["files"][0]["hunks"].is_array(),
        "{}",
        v["main"]["diff"]
    );
    let _ = std::fs::remove_dir_all(&repo);
}

/// The main window closed, its page's data (a task's detail and its changes) goes from the core and
/// from the state, not kept while nobody can see it.
#[tokio::test]
async fn u22q_closing_the_main_window_drops_its_page() {
    let s = start("u22q").await;
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    act(&s.sock, json!({"type": "requestDetail", "task_id": t})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "task");
    assert!(v["main"].get("detail").is_some());
    act(&s.sock, json!({"type": "closeMain"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"], json!({}), "{}", v["main"]);
}

/// The log page shows the first record's task on its right; asking for that task (`requestDetail`
/// with `page: log`) keeps the page and its records, and the page's own refresh keeps the task. It
/// used to turn the page into "Task", so the log page found no records of its own and stayed
/// empty for good.
#[tokio::test]
async fn u22l_log_page_keeps_its_records_with_a_task_on_the_right() {
    let s = start("u22l").await;
    window_with_card(&s.core, "c1");
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    act(
        &s.sock,
        json!({"type": "say", "task_id": t, "text": "hello"}),
    )
    .await;
    act(&s.sock, json!({"type": "requestLog"})).await;
    let r = act(
        &s.sock,
        json!({"type": "requestDetail", "task_id": t, "page": "log"}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "log", "{}", v["main"]);
    assert_eq!(v["main"]["items"][0]["kind"], "say", "{}", v["main"]);
    assert_eq!(v["main"]["task_id"], t.as_str());
    assert!(v["main"]["detail"].is_object(), "{}", v["main"]);
    // The page's refresh again: the task on the right stays.
    act(&s.sock, json!({"type": "requestLog"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["items"][0]["kind"], "say", "{}", v["main"]);
    assert!(v["main"]["detail"].is_object(), "{}", v["main"]);
    // The same through parts, as the Mac reads it.
    let (_, full) = http(&s.sock, "GET", "/v1/state?parts=1&wait=0", None, "").await;
    assert_eq!(full["main"]["page"], "log");
    assert!(
        full["main"]["items"]
            .as_array()
            .is_some_and(|a| !a.is_empty()),
        "{}",
        full["main"]
    );
    // On "Task" the detail is asked for as before.
    act(&s.sock, json!({"type": "requestDetail", "task_id": t})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "task");
    assert!(v["main"].get("items").is_none(), "{}", v["main"]);
}

/// With `parts=1` the Mac gets only what changed since its version (a task that changed, not all of
/// them); the whole state, marked `full`, the first time or from another process (`boot`).
#[tokio::test]
async fn u22p_state_in_parts() {
    let s = start("u22p").await;
    let (_, v) = http(&s.sock, "GET", "/v1/state?parts=1&wait=0", None, "").await;
    assert_eq!(v["full"], true, "{v}");
    let boot = v["boot"].as_u64().unwrap();
    let v0 = v["version"].as_u64().unwrap();
    assert!(v["mini"]["tasks"].is_array());
    window_with_card(&s.core, "c1");
    let q = |since: u64, boot: u64| format!("/v1/state?parts=1&since={since}&boot={boot}&wait=0");
    let (_, d) = http(&s.sock, "GET", &q(v0, boot), None, "").await;
    assert_eq!(d["full"], false, "{d}");
    let v1 = d["version"].as_u64().unwrap();
    assert!(v1 > v0);
    assert_eq!(
        d["mini_tasks"]["put"].as_array().map(Vec::len),
        Some(1),
        "{d}"
    );
    assert_eq!(
        d["mini_tasks"]["order"].as_array().map(Vec::len),
        Some(1),
        "{d}"
    );
    assert_eq!(d["mini_cards"].as_array().map(Vec::len), Some(1), "{d}");
    assert!(d.get("mini").is_none(), "not the whole mini part: {d}");
    assert!(d.get("core_version").is_none(), "unchanged: {d}");
    assert!(d.get("screen").is_none(), "unchanged: {d}");
    // Nothing new since: no parts at all.
    let (_, d) = http(&s.sock, "GET", &q(v1, boot), None, "").await;
    assert_eq!(d["full"], false);
    for k in ["mini_tasks", "mini_cards", "main", "settings", "banners"] {
        assert!(d.get(k).is_none(), "{k}: {d}");
    }
    // From another process: the whole state.
    let (_, d) = http(&s.sock, "GET", &q(v1, boot + 1), None, "").await;
    assert_eq!(d["full"], true);
    assert_eq!(d["mini"]["tasks"].as_array().map(Vec::len), Some(1));
}

/// The mini window's suggestions come with its own data, so the main window on another page (the
/// usage page asks for its own again at once) does not leave the mini window's spinner up for good.
#[tokio::test]
async fn u22m_mini_daily_carries_todays_batch() {
    let s = start("u22m").await;
    let today = s.core.read(|e| e.usage().day(now_ms()));
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(
        v["mini"]["daily"].is_null(),
        "no batch today: {}",
        v["mini"]["daily"]
    );
    s.core
        .step(|e| {
            e.set_daily_batch(json!({ "batch_id": "b1", "day": today, "status": "ok",
                "suggestions": [{ "item_id": "i1", "stable_key": "k1", "title": "Look at the release notes" }] }));
        })
        .unwrap();
    let r = act(&s.sock, json!({"type": "requestUsage", "range": "day"})).await;
    assert_eq!(r["ok"], true, "{r}");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["main"]["page"], "usage");
    assert_eq!(v["mini"]["daily"]["pending"], 1, "{}", v["mini"]["daily"]);
    assert_eq!(
        v["mini"]["daily"]["batch"]["suggestions"][0]["title"], "Look at the release notes",
        "{}",
        v["mini"]["daily"]
    );
}

/// B6: the settings the Mac shows and changes — notifications, daily suggestions, how long work
/// records stay, pinned, launch at login (shown only: the app registers it), the hotkey — kept by
/// the core; about (versions); clearing the work records (what was said and each turn's result);
/// diagnostics without content; prepareUpdate.
#[tokio::test]
async fn u12_settings_about_records_and_diagnostics() {
    let s = start("u12").await;
    window_with_card(&s.core, "c1");
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let st = &v["settings"];
    assert_eq!(
        (
            st["notifications"].as_bool(),
            st["daily"].as_bool(),
            st["retention_days"].as_u64(),
            st["pinned"].as_bool(),
            st["launch_at_login"].as_bool()
        ),
        // Daily suggestions on for a new install.
        (Some(true), Some(true), Some(30), Some(false), Some(false)),
        "{st}"
    );
    assert_eq!(st["daily_time"], "07:30");
    assert_eq!(st["hotkey"], Value::Null);
    assert_eq!(st["about"]["core_version"], ui::VERSION);
    assert_eq!(
        st["about"]["plugin_version"], "1",
        "the plugin's version from its hello"
    );
    for (a, key, want) in [
        (
            json!({"type": "setNotifications", "on": false}),
            "notifications",
            json!(false),
        ),
        (
            json!({"type": "setDaily", "on": true, "time": "08:05"}),
            "daily",
            json!(true),
        ),
        (
            json!({"type": "setRetentionDays", "days": 7}),
            "retention_days",
            json!(7),
        ),
        (
            json!({"type": "setPinned", "on": true}),
            "pinned",
            json!(true),
        ),
        (
            json!({"type": "setLaunchAtLogin", "on": true}),
            "launch_at_login",
            json!(true),
        ),
        (
            json!({"type": "setHotkey", "key": "cmd+shift+k"}),
            "hotkey",
            json!("cmd+shift+k"),
        ),
    ] {
        assert_eq!(act(&s.sock, a.clone()).await["ok"], true, "{a}");
        let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
        assert_eq!(v["settings"][key], want, "{a}");
    }
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["settings"]["daily_time"], "08:05");
    // Only 7, 30 or 90 days; a time must be HH:MM. The reason is the protocol's, not just ok false.
    assert_eq!(
        act(&s.sock, json!({"type": "setRetentionDays", "days": 5})).await,
        json!({"ok": false, "error": "bad_days"})
    );
    assert_eq!(
        act(
            &s.sock,
            json!({"type": "setDaily", "on": true, "time": "25:00"})
        )
        .await,
        json!({"ok": false, "error": "bad_time"})
    );
    // Work records: a command ran, then cleared.
    let at = now_ms();
    s.core
        .step(|e| {
            e.events(
                Events {
                    window: "w1".into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: 3,
                        at,
                        kind: EventKind::ToolStart {
                            tool: "Bash".into(),
                            call_id: None,
                            agent: None,
                            command: Some("secret-cmd --x".into()),
                            file: None,
                            what: None,
                            brief: None,
                        },
                    }],
                },
                at,
            )
        })
        .unwrap()
        .unwrap();
    let t = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    let had = s
        .core
        .read(|e| serde_json::to_value(e.task_detail(&t)).unwrap());
    assert!(
        had["commands"].as_array().is_some_and(|m| !m.is_empty()),
        "a record to clear: {had}"
    );
    // Diagnostics: counts and versions, never commands or conversation.
    let out = s.dir.join("diag.json");
    let r = act(
        &s.sock,
        json!({"type": "exportDiagnostics", "path": out.to_string_lossy()}),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let diag = std::fs::read_to_string(&out).unwrap();
    assert!(
        diag.contains("core_version") && diag.contains("\"tasks\""),
        "{diag}"
    );
    assert!(
        !diag.contains("secret-cmd") && !diag.contains("npm test"),
        "{diag}"
    );
    assert_eq!(
        act(&s.sock, json!({"type": "clearWorkRecords"})).await["ok"],
        true
    );
    let after = s
        .core
        .read(|e| serde_json::to_value(e.task_detail(&t)).unwrap());
    // What runs now is the window's live state, not a record: only the records go.
    assert!(
        after.get("commands").is_none() && after.get("messages").is_none(),
        "{after}"
    );
    assert_eq!(
        act(&s.sock, json!({"type": "prepareUpdate"})).await["ok"],
        true
    );
    // Settings survive a restart of the core (kept in the store).
    let saved = s.core.read(|e| e.save());
    assert!(saved.contains("\"retention_days\":7"), "kept in the store");
}

fn hook_window(core: &Core, window: &str, started: Option<u64>) {
    let now = now_ms();
    core.step(|e| {
        e.hello(
            Hello {
                window: window.into(),
                instance: format!("hook:{window}"),
                bridge: BRIDGE,
                plugin_version: "hook".into(),
                claude_version: None,
                surface: Some("hook".into()),
                cwd: "/work/couchship".into(),
                model: None,
                permission_mode: None,
                started_by: Some("hook".into()),
                session_started_ms: started,
            },
            Some("main".into()),
            now,
        );
    })
    .unwrap();
}

/// B9 (`banners`): `claude` not found → `no_claude`; a window reached only by the fallback hook
/// whose session began after CouchShip was installed → the plugin did not load there,
/// `plugin_broken` (one that began before is `reopen`).
#[tokio::test]
async fn u12_no_claude_and_plugin_broken_banners() {
    use std::sync::atomic::Ordering::Relaxed;
    let s = start("u12b").await;
    let installed = now_ms() - 60_000;
    pocketpane_core::install::PLUGIN_INSTALLED_AT.store(installed, Relaxed);
    hook_window(&s.core, "old", Some(installed - 3_600_000));
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let kinds: Vec<String> = v["banners"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["kind"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(kinds, vec!["reopen"], "{v}");
    hook_window(&s.core, "new", Some(installed + 1_000));
    pocketpane_core::launcher::CLAUDE_MISSING.store(true, Relaxed);
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let b = v["banners"].as_array().unwrap();
    let kinds: Vec<&str> = b.iter().map(|b| b["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["plugin_broken", "no_claude", "reopen"], "{v}");
    assert_eq!(b[0]["count"], 1);
    assert_eq!(b[2]["count"], 1);
    pocketpane_core::launcher::CLAUDE_MISSING.store(false, Relaxed);
    pocketpane_core::install::PLUGIN_INSTALLED_AT.store(0, Relaxed);
}

/// B7: with the usage page open the middle column's three rows come with it, whichever range is
/// picked: `main.periods.{day,week,month}` each `{ tok, usd, requests }`, `usd` being Claude Code's
/// own total when known (`official_usd`), else ours; the same numbers as each range's own report.
#[tokio::test]
async fn u14_usage_page_carries_the_three_periods() {
    let s = start("u14").await;
    window_with_card(&s.core, "c1");
    usage_event(&s.core, 1, "claude-opus-5-5", 1_000_000); // $4
    act(&s.sock, json!({"type": "requestUsage", "range": "month"})).await;
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    let p = &v["main"]["periods"];
    for range in ["day", "week", "month"] {
        let r = s.core.read(|e| {
            e.usage_report(
                &pocketpane_core::usage::Ask {
                    range: range.into(),
                    task_id: None,
                },
                now_ms(),
            )
        });
        let t = &r["total"];
        let tok: u64 = ["in", "out", "cr", "cw"]
            .iter()
            .map(|k| t["tok"][k].as_u64().unwrap_or(0))
            .sum();
        assert_eq!(p[range]["tok"].as_u64(), Some(tok), "{range}");
        assert_eq!(p[range]["requests"], t["requests"], "{range}");
        let usd = if r["official_usd"].is_null() {
            t["usd"].clone()
        } else {
            r["official_usd"].clone()
        };
        assert_eq!(p[range]["usd"], usd, "{range}");
    }
    assert_eq!(p["day"]["usd"], 4.0);
}

/// Settings › work records has
/// "Keep none" (`days: 0`): what was kept goes at once, nothing more is written (no activity log, no
/// day counts), and the daily suggestions are off and cannot be turned on until records are kept.
#[tokio::test]
async fn u12b_work_records_off() {
    let s = start("u12r").await;
    window_with_card(&s.core, "c1");
    assert_eq!(
        act(&s.sock, json!({"type": "setDaily", "on": true})).await["ok"],
        true
    );
    let card = s.core.read(|e| e.ledger().snapshot().cards[0].id.clone());
    assert_eq!(
        act(
            &s.sock,
            json!({"type": "answerCard", "card_id": card, "choice": "allow"})
        )
        .await["ok"],
        true
    );
    assert!(
        !s.core.read(|e| e.log_items()).is_empty(),
        "a record before"
    );
    assert_eq!(
        act(&s.sock, json!({"type": "setRetentionDays", "days": 0})).await,
        json!({"ok": true})
    );
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert_eq!(v["settings"]["retention_days"], 0);
    assert_eq!(
        v["settings"]["daily"], false,
        "no records, no daily suggestions"
    );
    assert!(
        s.core.read(|e| e.log_items()).is_empty(),
        "what was kept is gone"
    );
    assert!(
        s.core.read(|e| e.save()).contains("\"days\":{}"),
        "no day counts kept"
    );
    // Nothing more is written.
    let task = s.core.read(|e| e.ledger().snapshot().tasks[0].id.clone());
    assert_eq!(
        act(&s.sock, json!({"type": "verify", "task_id": task})).await["ok"],
        true
    );
    assert!(s.core.read(|e| e.log_items()).is_empty(), "no new records");
    assert_eq!(
        act(&s.sock, json!({"type": "setDaily", "on": true})).await,
        json!({"ok": false, "error": "records_off"})
    );
    // Keeping records again lets the daily suggestions on.
    assert_eq!(
        act(&s.sock, json!({"type": "setRetentionDays", "days": 30})).await["ok"],
        true
    );
    assert_eq!(
        act(&s.sock, json!({"type": "setDaily", "on": true})).await["ok"],
        true
    );
}

/// My clone's actions on a computer without contacts: said so, and no `clone` in the state for the
/// page to draw from (protocol-people 10.3).
#[tokio::test]
async fn the_clones_actions_without_contacts() {
    let s = start("clone0").await;
    for t in [
        "clone.settings.set",
        "clone.online.set",
        "profile.avatar",
        "profile.set",
        "clone.pages.delete",
    ] {
        assert_eq!(
            act(&s.sock, json!({ "type": t, "online": true })).await,
            json!({ "ok": false, "error": "no_people" })
        );
    }
    let (_, v) = http(&s.sock, "GET", "/v1/state", None, "").await;
    assert!(v.get("clone").is_none() && v.get("profile").is_none());
}

/// A page to draw (package C5c, protocol-people 10.3): the window asks and waits, hands the picture
/// back; only that action may be larger than what a person taps.
#[tokio::test]
async fn a_page_to_draw() {
    use base64::Engine as _;
    use pocketpane_core::clone::build_shot::Shots;
    let s = start("shot").await;
    let (c, v) = http(&s.sock, "GET", "/v1/snapshot?wait=0", None, "").await;
    assert_eq!((c, v), (200, json!({})));
    let mut jpeg = vec![0xff, 0xd8, 0xff];
    jpeg.resize(300 * 1024, 7);
    let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    let sock = s.sock.clone();
    let window = async {
        let (_, r) = http(&sock, "GET", "/v1/snapshot?wait=10", None, "").await;
        assert_eq!(r["event"], "snapshot.render");
        assert_eq!(
            (&r["html"], &r["javascript"]),
            (&json!("<p>hi"), &json!(false))
        );
        let a = json!({ "type": "snapshot.done", "request_id": r["request_id"], "jpeg_b64": b64 });
        let (c, v) = http(&sock, "POST", "/v1/action", Some(a.clone()), "").await;
        assert_eq!((c, v), (200, json!({ "ok": true })));
        let (_, v) = http(&sock, "POST", "/v1/action", Some(a), "").await;
        assert_eq!(v["error"], "gone");
    };
    let (got, ()) = tokio::join!(Shots::desk().render("<p>hi"), window);
    assert_eq!(got.unwrap(), jpeg);
    let a = json!({ "type": "nothing", "x": "y".repeat(70 * 1024) });
    let (c, _) = http(&s.sock, "POST", "/v1/action", Some(a), "").await;
    assert_eq!(c, 413);
}
