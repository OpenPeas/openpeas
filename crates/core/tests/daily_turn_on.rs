//! "Turn on daily suggestions" has to change the page at once. With the real daily job and inbox loop and a
//! stand-in `claude`, turning it on makes the first batch now (not at the set time),
//! `main.daily.running` is true while it is made, and the batch then shows; a run that fails leaves
//! "today's suggestions did not come out" (`skipped` / `failed`), not a page that waits. One test (the job's kick and
//! "being made" are process-wide), each case in its own runtime.

use pocketpane_core::plugins::{Core, bind};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_core::{daemon, ui};
use pocketpane_crypto::Me;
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
    serde_json::from_str(text.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap_or(Value::Null)
}

/// A stand-in for `claude -p`: reads the inbox, device and day from the prompt, waits a moment
/// (so "being made" can be seen), then writes a batch — or fails.
fn fake_claude(dir: &Path, ok: bool) -> PathBuf {
    let path = dir.join("claude.sh");
    let body = if ok {
        r#"#!/bin/bash
[ "$1" = "-p" ] || exit 0
P="$2"
INBOX=$(echo "$P" | sed -n 's/^INBOX=//p'); DEV=$(echo "$P" | sed -n 's/^DEVICE=//p'); DAY=$(echo "$P" | sed -n 's/^DAY=//p')
sleep 2
cat > "$INBOX/$DAY.json" <<J
{"type":"daily.batch","schema":1,"device_id":"$DEV","created_at":"${DAY}T12:00:00Z","batch_id":"b_t1","revision":1,"day":"$DAY","status":"ok","valid_until":"${DAY}T23:59:59Z","source":{"generated_at":"${DAY}T12:00:00Z","windows_read":1,"windows_empty":0,"verified":"all"},"suggestions":[{"item_id":"s_${DAY}_01","stable_key":"k1","rank":1,"title":"Tidy the tests","basis":[{"text":"x","verified":true}],"action_kind":"can_run","requires_human":false}],"revisit":[]}
J
"#
    } else {
        "#!/bin/bash\n[ \"$1\" = \"-p\" ] || exit 0\nsleep 2\necho boom >&2\nexit 1\n"
    };
    std::fs::write(&path, body).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

/// Turns daily suggestions on and follows `main.daily` / `main.batch` until the batch is in and
/// nothing runs; what was seen, in order.
async fn turn_on_and_watch(name: &str, ok: bool) -> (Vec<(bool, bool, Option<String>)>, Value) {
    let dir = PathBuf::from(format!("/tmp/ppd-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let store = SqliteStore::open(&dir.join("core.sqlite")).unwrap();
    let rt = Runtime::start(
        Me {
            id: "d_pc_daily".into(),
            agree_priv: [7; 32],
        },
        vec![],
        Box::new(store),
        || "ep1".into(),
        now_ms(),
    )
    .unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    let core: Arc<Core> = Core::new(
        rt,
        tx,
        Box::new(now_ms),
        Box::new(|_: &str| Some("main".to_string())),
    );
    let sock = dir.join("run/ui.sock");
    let listener = bind(&sock).unwrap();
    tokio::spawn(ui::serve(core.clone(), listener, None));
    daemon::start_daily_inbox(&core, &dir);
    daemon::start_daily_job(&core, Some(fake_claude(&dir, ok)), &dir);

    http(
        &sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "requestToday"})),
    )
    .await;
    // A new install has them on: off first, to turn them on here.
    http(
        &sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "setDaily", "on": false})),
    )
    .await;
    let v = http(&sock, "GET", "/v1/state", None).await;
    assert_eq!(v["main"]["daily"]["on"], false, "{}", v["main"]);
    assert!(v["main"]["batch"].is_null());
    let r = http(
        &sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "setDaily", "on": true})),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let t0 = Instant::now();
    let mut seen = vec![];
    let last = loop {
        let v = http(&sock, "GET", "/v1/state", None).await;
        let d = &v["main"]["daily"];
        let b = &v["main"]["batch"];
        let now = (
            d["on"].as_bool().unwrap_or(false),
            d["running"].as_bool().unwrap_or(false),
            b["status"].as_str().map(String::from),
        );
        if seen.last() != Some(&now) {
            seen.push(now.clone());
        }
        if now.2.is_some() && !now.1 {
            break v;
        }
        assert!(t0.elapsed() < Duration::from_secs(40), "no batch: {seen:?}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let _ = std::fs::remove_dir_all(&dir);
    (seen, last)
}

#[test]
fn turning_on_makes_the_first_batch_now() {
    // The daily prompt comes from `COUCHSHIP_DAILY_PROMPT`: this test runs again as a child
    // process with it set (no unsafe `set_var`), and the child does the work.
    if std::env::var_os("COUCHSHIP_DAILY_PROMPT").is_none() {
        let prompt =
            std::env::temp_dir().join(format!("ppd-daily-prompt-{}.md", std::process::id()));
        std::fs::write(
            &prompt,
            "INBOX={INBOX_DIR}\nDEVICE={DEVICE_ID}\nDAY={DAY}\n",
        )
        .unwrap();
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "turning_on_makes_the_first_batch_now",
                "--nocapture",
            ])
            .env("COUCHSHIP_DAILY_PROMPT", &prompt)
            .output()
            .unwrap();
        let _ = std::fs::remove_file(&prompt);
        print!("{}", String::from_utf8_lossy(&out.stdout));
        assert!(
            out.status.success(),
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        return;
    }

    // A run that writes a batch: "being made" at once (well before the job's minute tick), then the
    // suggestions.
    let rt = tokio::runtime::Runtime::new().unwrap();
    let t0 = Instant::now();
    let (seen, last) = rt.block_on(turn_on_and_watch("daily-ok", true));
    drop(rt);
    println!("ok run: {seen:?} in {:?}", t0.elapsed());
    assert!(
        seen.contains(&(true, true, None)),
        "\"being made\" shown: {seen:?}"
    );
    assert_eq!(
        seen.last(),
        Some(&(true, false, Some("ok".into()))),
        "{seen:?}"
    );
    assert_eq!(
        last["main"]["batch"]["suggestions"][0]["title"],
        "Tidy the tests"
    );
    assert!(
        t0.elapsed() < Duration::from_secs(30),
        "made at once, not at the set time: {:?}",
        t0.elapsed()
    );

    // A run that fails: "today's suggestions did not come out", and "being made" goes away.
    let rt = tokio::runtime::Runtime::new().unwrap();
    let (seen, last) = rt.block_on(turn_on_and_watch("daily-fail", false));
    drop(rt);
    println!("failed run: {seen:?}");
    assert!(seen.contains(&(true, true, None)), "{seen:?}");
    assert_eq!(
        seen.last(),
        Some(&(true, false, Some("skipped".into()))),
        "{seen:?}"
    );
    assert_eq!(last["main"]["batch"]["notice"], "failed");
}
