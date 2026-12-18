//! On the Mac, "Start" on a daily suggestion opens the new task page with the words filled in,
//! and only "Send" starts it, as on the phone. The page sends the phone's `daily.action` start
//! with the options picked there. Two things the core has to do for that:
//!
//! - take the page's own `action_id`, so the page can find its `daily.action.result`;
//! - start the task with the model and thinking effort picked on the page, not drop them; an
//!   unknown model or effort starts nothing.

use pocketpane_core::engine::{Launch, Publish, project_id};
use pocketpane_core::launcher::Started;
use pocketpane_core::plugins::{Core, bind};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_core::ui;
use pocketpane_crypto::{Me, Peer};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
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
    launches: mpsc::UnboundedReceiver<Launch>,
    _rx: mpsc::UnboundedReceiver<Publish>,
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn start(name: &str) -> Setup {
    let dir = PathBuf::from(format!("/tmp/ppd-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("project")).unwrap();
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
    let (ltx, lrx) = mpsc::unbounded_channel();
    core.set_launcher(ltx);
    let sock = dir.join("run/ui.sock");
    let listener = bind(&sock).unwrap();
    tokio::spawn(ui::serve(core.clone(), listener, None));
    Setup {
        dir,
        sock,
        core,
        launches: lrx,
        _rx: rx,
    }
}

async fn http(sock: &Path, method: &str, path: &str, body: Option<Value>) -> Value {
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
    let b = text.split("\r\n\r\n").nth(1).unwrap_or("");
    serde_json::from_str(b).unwrap_or(Value::Null)
}

/// Today's batch with one suggestion, and the project folder known to the core.
fn today(s: &Setup) -> (String, String) {
    let day = s.core.read(|e| e.usage().day(now_ms()));
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": "d_pc_ui", "batch_id": "b1",
        "day": day, "revision": 1, "created_at": "2026-11-22T07:00:00Z", "status": "ok",
        "valid_until": format!("{day}T23:59:59Z"),
        "source": {"generated_at": "2026-11-22T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "revisit": [],
        "suggestions": [{"item_id": format!("s_{day}_01"), "stable_key": "k1", "rank": 1, "title": "Tidy the tests",
            "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false}]});
    s.core
        .step(|e| e.daily_batch(batch, now_ms()))
        .unwrap()
        .unwrap();
    let path = s.dir.join("project").to_string_lossy().to_string();
    s.core
        .step(|e| e.project_seen(&path, false, true, now_ms()))
        .unwrap();
    (format!("s_{day}_01"), project_id(&path))
}

fn start_action(item: &str, project: &str, action_id: &str, task: Value) -> Value {
    json!({"type": "dailyAction", "action": "start", "action_id": action_id, "batch_id": "b1",
        "item_id": item, "stable_key": "k1", "start_text": "Tidy the tests, then run them",
        "project_key": project, "task": task})
}

async fn result_for(s: &Setup, action_id: &str) -> Option<Value> {
    let v = http(&s.sock, "GET", "/v1/state", None).await;
    v["results"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|r| r["type"] == "daily.action.result" && r["action_id"] == action_id)
        .cloned()
}

#[tokio::test]
async fn d1_the_new_task_page_finds_its_result_and_its_model_is_used() {
    let mut s = start("d1").await;
    let (item, project) = today(&s);
    let task = json!({"tier": "ask", "worktree": false, "plan_first": false, "model": "sonnet", "effort": "low"});
    let r = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(start_action(&item, &project, "mac_d1", task)),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let l = s.launches.try_recv().expect("Send started nothing");
    assert_eq!(l.request.text, "Tidy the tests, then run them");
    let sonnet = pocketpane_core::prices::model_for("sonnet").unwrap().model;
    assert_eq!(
        l.request.model.as_deref(),
        Some(sonnet.as_str()),
        "the model picked on the page was dropped"
    );
    assert_eq!(
        l.request.effort.as_deref(),
        Some("low"),
        "the effort picked on the page was dropped"
    );

    let now = now_ms();
    s.core
        .step(|e| {
            e.launched(
                &l,
                Ok(Started {
                    session: "w_d1".into(),
                    branch: None,
                }),
                Some("main".into()),
                now,
            )
        })
        .unwrap();
    let got = result_for(&s, "mac_d1")
        .await
        .expect("the page cannot find the result: the core did not keep its action_id");
    assert_eq!(got["outcome"], "applied", "{got}");
}

#[tokio::test]
async fn d2_an_unknown_model_or_effort_starts_nothing_and_says_so() {
    let mut s = start("d2").await;
    let (item, project) = today(&s);
    for (id, task) in [
        (
            "mac_d2a",
            json!({"tier": "ask", "worktree": false, "plan_first": false, "model": "no-such-model"}),
        ),
        (
            "mac_d2b",
            json!({"tier": "ask", "worktree": false, "plan_first": false, "effort": "huge"}),
        ),
    ] {
        http(
            &s.sock,
            "POST",
            "/v1/action",
            Some(start_action(&item, &project, id, task)),
        )
        .await;
        assert!(
            s.launches.try_recv().is_err(),
            "{id}: started with a model or effort the core does not know"
        );
        let got = result_for(&s, id).await.expect("no result");
        assert_eq!(got["outcome"], "failed", "{got}");
    }
}

/// "Ignore: do not show again today": a suggestion ignored on the Mac leaves the Mac's list at once, not at
/// tomorrow's batch.
#[tokio::test]
async fn d3_an_ignored_suggestion_leaves_the_macs_list() {
    let s = start("d3").await;
    let (item, _) = today(&s);
    let day = s.core.read(|e| e.usage().day(now_ms()));
    let count = |s: &Setup| {
        s.core.read(|e| e.daily_for_ui(&day))["suggestions"]
            .as_array()
            .map_or(0, Vec::len)
    };
    assert_eq!(count(&s), 1);
    let r = http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "dailyAction", "action": "ignore", "action_id": "mac_d3", "batch_id": "b1",
            "item_id": item, "stable_key": "k1"})),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(count(&s), 0, "ignored today: gone from the list");
}

/// A suggestion about a task there is carries that task, by its window or its
/// branch, for "Open that task"; one about a window that is gone, or about none, carries nothing.
#[tokio::test]
async fn d4_a_suggestion_carries_the_task_it_is_about() {
    let mut s = start("d4").await;
    let (item, project) = today(&s);
    let task = json!({"tier": "ask", "worktree": true, "plan_first": false});
    http(
        &s.sock,
        "POST",
        "/v1/action",
        Some(start_action(&item, &project, "mac_d4", task)),
    )
    .await;
    let l = s.launches.try_recv().expect("started nothing");
    let now = now_ms();
    s.core
        .step(|e| {
            e.launched(
                &l,
                Ok(Started {
                    session: "w_d4".into(),
                    branch: Some("tidy-tests".into()),
                }),
                Some("main".into()),
                now,
            )
        })
        .unwrap();
    let task = s
        .core
        .read(|e| e.ledger().window("w_d4").unwrap().task_id.clone());
    let day = s.core.read(|e| e.usage().day(now_ms()));
    let about = [
        json!({"window": "w_d4"}),
        json!({"branch": "tidy-tests"}),
        json!({"window": "w_gone"}),
        Value::Null,
    ];
    let list: Vec<Value> = about
        .iter()
        .enumerate()
        .map(|(i, r)| {
            json!({"item_id": format!("s_{day}_1{i}"), "stable_key": format!("a{i}"), "rank": i + 1, "title": "Look at it",
                "basis": [{"text": "x", "verified": true}], "action_kind": "look_only", "requires_human": false, "task_ref": r})
        })
        .collect();
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": "d_pc_ui", "batch_id": "b2",
        "day": day, "revision": 2, "created_at": "2026-11-22T08:00:00Z", "status": "ok",
        "valid_until": format!("{day}T23:59:59Z"),
        "source": {"generated_at": "2026-11-22T08:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "revisit": [], "suggestions": list});
    s.core
        .step(|e| e.daily_batch(batch, now_ms()))
        .unwrap()
        .unwrap();
    let got = s.core.read(|e| e.daily_for_ui(&day));
    let ids: Vec<Value> = got["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["task_id"].clone())
        .collect();
    assert_eq!(
        ids,
        [json!(task), json!(task), Value::Null, Value::Null],
        "{got}"
    );
}
