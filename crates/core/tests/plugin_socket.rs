//! C4: the plugin interface on the local socket, with a fake plugin speaking plain HTTP/1.1 over
//! the Unix socket as the Mod's `$.http.fetch` does.

use pocketpane_core::engine::Publish;
use pocketpane_core::plugins::{Core, bind, peer_allowed, serve};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::mpsc;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";

fn pc() -> Me {
    Me {
        id: PC.into(),
        agree_priv: [7; 32],
    }
}
fn phone() -> Me {
    Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    }
}

struct Setup {
    dir: PathBuf,
    sock: PathBuf,
    core: Arc<Core>,
    rx: mpsc::UnboundedReceiver<Publish>,
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

/// Short paths: a Unix socket path must stay under about 100 bytes.
fn dir(name: &str) -> PathBuf {
    let d = PathBuf::from(format!("/tmp/ppc-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

async fn start_in(dir: PathBuf) -> Setup {
    let store = SqliteStore::open(&dir.join("core.sqlite")).unwrap();
    let rt = Runtime::start(
        pc(),
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone().agree_pub(),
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
        Box::new(|_cwd: &str| Some("main".to_string())),
    );
    let sock = dir.join("run/plugin.sock");
    let listener = bind(&sock).unwrap();
    tokio::spawn(serve(core.clone(), listener));
    Setup {
        dir,
        sock,
        core,
        rx,
    }
}

async fn start(name: &str) -> Setup {
    start_in(dir(name)).await
}

/// One request, `Connection: close`; gives the status and the JSON body (null when empty).
async fn http(sock: &Path, method: &str, path: &str, body: Option<&[u8]>) -> (u16, Value) {
    let s = UnixStream::connect(sock).await.unwrap();
    let body = body.unwrap_or(b"");
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: couchship\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let (mut rd, mut wr) = s.into_split();
    // Written alongside the reading: the core may answer (413) without reading a big body.
    let mut all = head.into_bytes();
    all.extend_from_slice(body);
    let writer = tokio::spawn(async move {
        let _ = wr.write_all(&all).await;
        wr
    });
    let mut buf = vec![];
    let _ = rd.read_to_end(&mut buf).await;
    drop(writer);
    let text = String::from_utf8_lossy(&buf);
    let status: u16 = text.split(' ').nth(1).unwrap().parse().unwrap();
    let body = text.split("\r\n\r\n").nth(1).unwrap_or("");
    (status, serde_json::from_str(body).unwrap_or(Value::Null))
}

async fn post(sock: &Path, path: &str, v: Value) -> (u16, Value) {
    http(sock, "POST", path, Some(v.to_string().as_bytes())).await
}

fn hello(window: &str, instance: &str) -> Value {
    json!({"window": window, "instance": instance, "bridge": 1, "plugin_version": "1.0.0", "cwd": "/work/code/couchship", "surface": "terminal"})
}

/// The phone says something to the core.
fn phone_says(s: &Setup, body: Value) -> String {
    let id = pocketpane_crypto::new_msg_id().unwrap();
    let now = now_ms();
    let env = seal(
        &phone(),
        &Peer {
            id: PC.into(),
            agree_pub: pc().agree_pub(),
        },
        Head {
            msg_id: id.clone(),
            sent_at: now,
            expires_at: now + 300_000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    let raw = serde_json::to_string(&env).unwrap();
    s.core.step(|e| e.receive(&raw, now)).unwrap();
    id
}

/// What the phone got so far.
fn phone_got(s: &mut Setup) -> Vec<Value> {
    let pcp = Peer {
        id: PC.into(),
        agree_pub: pc().agree_pub(),
    };
    let mut v = vec![];
    while let Ok(p) = s.rx.try_recv() {
        v.push(open_json(&phone(), &pcp, &parse_envelope(&p.payload).unwrap()).unwrap());
    }
    v
}

#[tokio::test]
async fn p1_hello_first_then_events() {
    let mut s = start("p1").await;
    let (st, v) = post(
        &s.sock,
        "/v1/events",
        json!({"window": "w1", "instance": "i1", "events": []}),
    )
    .await;
    assert_eq!((st, v["error"].as_str()), (409, Some("hello_first")));
    // The contact tools: only a window that said hello, with its own plugin instance (C3b).
    let tool = |instance: &str| json!({"window": "w1", "instance": instance, "tool": "people_list", "input": {}, "call_id": "k0"});
    let (st, v) = post(&s.sock, "/v1/people/tool", tool("i1")).await;
    assert_eq!((st, v["error"].as_str()), (409, Some("hello_first")));
    let (st, v) = post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    assert_eq!(st, 200);
    assert_eq!(v["accept"], true);
    assert_eq!(v["reopen_cards"], json!([]));
    let (st, v) = post(&s.sock, "/v1/people/tool", tool("i_other")).await;
    assert_eq!((st, v["error"].as_str()), (409, Some("hello_first")));
    let (st, v) = post(&s.sock, "/v1/people/tool", tool("i1")).await;
    assert_eq!((st, v["error"].as_str()), (200, Some("no_people")));
    let (st, _) = post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 1, "at": now_ms(), "kind": "turn_start", "turn_id": "u1"},
        {"seq": 2, "at": now_ms(), "kind": "tool_start", "tool": "Bash", "call_id": "k1", "command": "npm test"},
        {"seq": 3, "at": now_ms(), "kind": "something_new", "x": 1}
    ]})).await;
    assert_eq!(st, 200);
    let t = &s.core.read(|e| e.ledger().snapshot()).tasks[0];
    assert_eq!(
        (t.project.as_str(), t.branch.as_deref(), t.busy),
        ("couchship", Some("main"), true)
    );
    assert_eq!(t.last_command.as_deref(), Some("npm test"));
    // The phones heard of it.
    assert!(
        phone_got(&mut s)
            .iter()
            .any(|v| v["type"] == "ledger.patch")
    );
}

#[tokio::test]
async fn p2_card_decision_waits_for_the_phone() {
    let mut s = start("p2").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    let (st, v) = post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_1", "tool": "Bash", "input": {"command": "rm -rf build"}})).await;
    assert_eq!((st, v["route"].as_str()), (200, Some("ask")));
    // Nobody answered: waiting, after the wait asked for.
    let t = Instant::now();
    let (st, v) = http(&s.sock, "GET", "/v1/cards/c_1/decision?wait=300", None).await;
    assert_eq!((st, v["state"].as_str()), (200, Some("waiting")));
    assert!(t.elapsed() >= Duration::from_millis(280), "it waited");
    // A wait in progress returns as soon as the phone answers.
    let sock = s.sock.clone();
    let poll = tokio::spawn(async move {
        let t = Instant::now();
        let r = http(&sock, "GET", "/v1/cards/c_1/decision?wait=20000", None).await;
        (r, t.elapsed())
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    phone_got(&mut s);
    let ans = phone_says(
        &s,
        json!({"type": "card.answer", "schema": 1, "card_id": "c_1", "choice": "allow"}),
    );
    let ((st, v), took) = poll.await.unwrap();
    assert_eq!((st, v["state"].as_str()), (200, Some("decided")));
    assert_eq!(v["decision"]["behavior"], "allow");
    assert!(
        took < Duration::from_secs(2),
        "not held until the wait ran out: {took:?}"
    );
    let got = phone_got(&mut s);
    let r = got
        .iter()
        .find(|v| v["type"] == "card.answer.result")
        .unwrap();
    assert_eq!(
        (r["outcome"].as_str(), r["answer_msg_id"].as_str()),
        (Some("applied"), Some(ans.as_str()))
    );
    // Settled on the computer for another card.
    post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_2", "tool": "Bash", "input": {"command": "npm run build"}})).await;
    let (st, _) = post(
        &s.sock,
        "/v1/cards/c_2/settled",
        json!({"window": "w1", "instance": "i1", "reason": "tool_started"}),
    )
    .await;
    assert_eq!(st, 200);
    let (_, v) = http(&s.sock, "GET", "/v1/cards/c_2/decision?wait=0", None).await;
    assert_eq!(v["state"], "pass");
}

#[tokio::test]
async fn p3_commands_long_poll_and_at_most_once() {
    let mut s = start("p3").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    let task = s.core.read(|e| e.ledger().snapshot()).tasks[0].id.clone();
    let sock = s.sock.clone();
    let poll = tokio::spawn(async move {
        http(
            &sock,
            "GET",
            "/v1/next?window=w1&instance=i1&wait=20000",
            None,
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let say = phone_says(
        &s,
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "run the tests first"}),
    );
    let (st, v) = poll.await.unwrap();
    assert_eq!(st, 200);
    assert_eq!(
        (v["cmd"]["kind"].as_str(), v["cmd"]["text"].as_str()),
        (Some("say"), Some("run the tests first"))
    );
    let (_, again) = http(
        &s.sock,
        "GET",
        "/v1/next?window=w1&instance=i1&wait=0",
        None,
    )
    .await;
    assert_eq!(again["cmd"], Value::Null);
    phone_got(&mut s);
    let (st, _) = post(&s.sock, "/v1/results", json!({"window": "w1", "instance": "i1", "cmd_id": v["cmd"]["cmd_id"], "outcome": "delivered"})).await;
    assert_eq!(st, 200);
    let got = phone_got(&mut s);
    assert!(got.iter().any(|m| m["type"] == "task.say.result"
        && m["outcome"] == "delivered"
        && m["say_msg_id"] == say.as_str()));
    // Another instance of the window must say hello first.
    let (st, _) = http(
        &s.sock,
        "GET",
        "/v1/next?window=w1&instance=i9&wait=0",
        None,
    )
    .await;
    assert_eq!(st, 409);
}

#[tokio::test]
async fn p4_bad_requests() {
    let s = start("p4").await;
    assert_eq!(http(&s.sock, "GET", "/v1/nope", None).await.0, 404);
    assert_eq!(
        http(&s.sock, "POST", "/v1/hello", Some(b"{not json"))
            .await
            .0,
        400
    );
    assert_eq!(
        post(&s.sock, "/v1/hello", json!({"window": "w1"})).await.0,
        400
    );
    // More than 1 MB: refused (the plugin cuts long text itself).
    let big = json!({"window": "w1", "instance": "i1", "events": [{"seq": 1, "at": 1, "kind": "text", "text": "x".repeat(1_100_000)}]});
    assert_eq!(post(&s.sock, "/v1/events", big).await.0, 413);
    // Exactly at the limit is fine (1 MB worked in C1).
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    let pad = 1_048_576 - json!({"window": "w1", "instance": "i1", "events": [{"seq": 1, "at": 1, "kind": "text", "text": ""}]}).to_string().len();
    let edge = json!({"window": "w1", "instance": "i1", "events": [{"seq": 1, "at": 1, "kind": "text", "text": "x".repeat(pad)}]});
    assert_eq!(edge.to_string().len(), 1_048_576);
    assert_eq!(post(&s.sock, "/v1/events", edge).await.0, 200);
}

#[tokio::test]
async fn p5_socket_only_for_us_and_stale_ones_replaced() {
    use std::os::unix::fs::PermissionsExt;
    let d = dir("p5");
    std::fs::create_dir_all(d.join("run")).unwrap();
    // A leftover from a core that died.
    let stale = std::os::unix::net::UnixListener::bind(d.join("run/plugin.sock")).unwrap();
    drop(stale);
    let s = start_in(d).await;
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(s.sock.parent().unwrap()), 0o700);
    assert_eq!(mode(&s.sock), 0o600);
    assert_eq!(post(&s.sock, "/v1/hello", hello("w1", "i1")).await.0, 200);
    // Only the same user: the rule (another user's process could not be tried here, not measured here).
    let me = rustix::process::geteuid().as_raw();
    assert!(peer_allowed(Some(me), me));
    assert!(!peer_allowed(Some(me + 1), me));
    assert!(!peer_allowed(None, me));
}

#[tokio::test]
async fn p6_restart_offers_the_cards_back() {
    let d = dir("p6");
    {
        let s = start_in(d.clone()).await;
        post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
        post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_1", "tool": "Bash", "input": {"command": "npm run build"}})).await;
        std::mem::forget(s); // the core dies; its folder stays
    }
    let s = start_in(d).await;
    // The plugin's next request: hello first (the new core does not know the instance).
    assert_eq!(
        post(
            &s.sock,
            "/v1/events",
            json!({"window": "w1", "instance": "i1", "events": []})
        )
        .await
        .0,
        409
    );
    let (_, v) = post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    assert_eq!(v["reopen_cards"], json!(["c_1"]));
    // Registered again with the same id: the same card, still waiting.
    let (_, v) = post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_1", "tool": "Bash", "input": {"command": "npm run build"}})).await;
    assert_eq!(v["route"], "ask");
    assert_eq!(s.core.read(|e| e.ledger().snapshot()).cards.len(), 1);
}

/// C1: the window's turn_complete lets go of its held /v1/next at once with `cmd: null`
/// (a held one keeps `claude -p` from exiting); another window's stays held, and so does a
/// subagent's turn end.
#[tokio::test]
async fn p7_turn_complete_lets_go_of_the_long_poll() {
    let s = start("p7").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/hello", hello("w2", "i2")).await;
    let hold = |w: &'static str, i: &'static str| {
        let sock = s.sock.clone();
        tokio::spawn(async move {
            let t0 = Instant::now();
            let r = http(
                &sock,
                "GET",
                &format!("/v1/next?window={w}&instance={i}&wait=3000"),
                None,
            )
            .await;
            (r, t0.elapsed())
        })
    };
    let p1 = hold("w1", "i1");
    let p2 = hold("w2", "i2");
    tokio::time::sleep(Duration::from_millis(150)).await;
    post(
        &s.sock,
        "/v1/events",
        json!({"window": "w1", "instance": "i1", "events": [
            {"seq": 1, "at": now_ms(), "kind": "turn_start", "turn_id": "u1"},
            {"seq": 2, "at": now_ms(), "kind": "turn_complete", "turn_id": "a1", "agent": "sub1"}
        ]}),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(!p1.is_finished(), "a subagent's turn end does not let go");
    let t = Instant::now();
    post(
        &s.sock,
        "/v1/events",
        json!({"window": "w1", "instance": "i1", "events": [
            {"seq": 3, "at": now_ms(), "kind": "turn_complete", "turn_id": "u1"}
        ]}),
    )
    .await;
    let ((st, v), _) = p1.await.unwrap();
    assert_eq!(st, 200);
    assert_eq!(v["cmd"], Value::Null);
    assert!(
        t.elapsed() < Duration::from_millis(200),
        "let go within 200 ms: {:?}",
        t.elapsed()
    );
    assert!(!p2.is_finished(), "another window's long poll stays held");
    let ((st, v), took) = p2.await.unwrap();
    assert_eq!((st, &v["cmd"]), (200, &Value::Null));
    assert!(
        took >= Duration::from_millis(2900),
        "w2 waited its full time: {took:?}"
    );
}

#[tokio::test]
async fn p9_check_before_a_tool_runs() {
    let s = start("p9").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    let check = |cmd: &str| json!({"window": "w1", "instance": "i1", "tool": "Bash", "input": {"command": cmd}});
    // Ask every time (a new window's tier): no opinion.
    let (st, v) = post(&s.sock, "/v1/check", check("git reset --hard")).await;
    assert_eq!((st, v), (200, json!({"verdict": "none"})));
    // An unknown window is refused like every other request.
    let (st, _) = post(
        &s.sock,
        "/v1/check",
        json!({"window": "w9", "instance": "i1", "tool": "Bash", "input": {}}),
    )
    .await;
    assert_ne!(st, 200);
}

/// A socket path over 100 bytes is not used (the plugin does not use one either, so both treat the
/// core as away); 100 bytes still is.
#[tokio::test]
async fn p20_a_socket_path_over_100_bytes_is_not_used() {
    let base = format!("/tmp/ppc-{}-p20", std::process::id());
    let _ = std::fs::remove_dir_all(&base);
    let fill = |n: usize| {
        let head = format!("{base}/run/");
        let tail = ".sock";
        PathBuf::from(format!(
            "{head}{}{tail}",
            "a".repeat(n - head.len() - tail.len())
        ))
    };
    let long = fill(101);
    assert_eq!(long.as_os_str().len(), 101);
    let e = bind(&long).expect_err("101 bytes: not used");
    assert!(e.to_string().contains("100"), "{e}");
    assert!(!long.exists());
    let ok = fill(100);
    assert!(bind(&ok).is_ok(), "100 bytes: used");
    let _ = std::fs::remove_dir_all(&base);
}

/// The core quitting answers every decision still waited on with `pass` (the window then asks as
/// usual), instead of dropping the connection.
#[tokio::test]
async fn p21_quitting_answers_waiting_decisions_with_pass() {
    let s = start("p21").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_q", "tool": "Bash", "input": {"command": "rm -rf build"}})).await;
    let sock = s.sock.clone();
    let poll = tokio::spawn(async move {
        let t = Instant::now();
        let r = http(&sock, "GET", "/v1/cards/c_q/decision?wait=20000", None).await;
        (r, t.elapsed())
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    s.core.begin_quit();
    let ((st, v), took) = poll.await.unwrap();
    assert_eq!((st, v["state"].as_str()), (200, Some("pass")), "{v}");
    assert!(took < Duration::from_secs(2), "{took:?}");
    // A decision asked for after that: pass at once, never an allow.
    let (_, v) = http(&s.sock, "GET", "/v1/cards/c_q/decision?wait=5000", None).await;
    assert_eq!(v["state"], "pass");
}

/// The plugin reports the model the main loop actually used; when the person changed it in the
/// window (`/model`, `/effort`), the phone's pick is dropped and the window's own wins (`model_by:
/// "pc"`).
#[tokio::test]
async fn p22_the_window_reports_its_model_and_its_own_change_wins() {
    let mut s = start("p22").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 1, "at": now_ms(), "kind": "turn_start", "turn_id": "u1"},
        {"seq": 2, "at": now_ms(), "kind": "model", "id": "claude-sonnet-5-5", "effort": "medium"}
    ]}))
    .await;
    let task = |s: &Setup| s.core.read(|e| e.ledger().snapshot()).tasks[0].clone();
    let t = task(&s);
    assert_eq!(t.model.model.as_deref(), Some("claude-sonnet-5-5"));
    assert_eq!(t.model.model_label.as_deref(), Some("Sonnet 5.5"));
    assert_eq!(t.model.effort.as_deref(), Some("medium"));
    assert_eq!(t.model.model_by.as_deref(), Some("pc"));
    // A phone picks Haiku: the window is told, and reports it in use.
    phone_got(&mut s);
    phone_says(
        &s,
        json!({"type": "task.model", "schema": 1, "task_id": t.id, "model": "haiku"}),
    );
    assert_eq!(task(&s).model.model_by.as_deref(), Some("phone"));
    post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 3, "at": now_ms(), "kind": "model", "id": "claude-haiku-5-5", "effort": "medium"}
    ]}))
    .await;
    let t = task(&s);
    assert_eq!(
        (t.model.model.as_deref(), t.model.model_by.as_deref()),
        (Some("claude-haiku-5-5"), Some("phone"))
    );
    // The person types `/model opus` in the window: the window's own wins.
    post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 4, "at": now_ms(), "kind": "model", "id": "claude-opus-5-5", "effort": "high", "pc_changed": true}
    ]}))
    .await;
    let t = task(&s);
    assert_eq!(
        (
            t.model.model.as_deref(),
            t.model.effort.as_deref(),
            t.model.model_by.as_deref()
        ),
        (Some("claude-opus-5-5"), Some("high"), Some("pc"))
    );
    // A plugin reloading later is not sent the phone's old pick again.
    post(&s.sock, "/v1/hello", hello("w1", "i2")).await;
    let (_, v) = http(
        &s.sock,
        "GET",
        "/v1/next?window=w1&instance=i2&wait=0",
        None,
    )
    .await;
    assert!(v["cmd"].is_null(), "{v}");
}

/// `prompt`: what the person typed on the computer carries the names of the files attached; the
/// conversation keeps them.
#[tokio::test]
async fn p23_typed_words_keep_their_attachment_names() {
    let s = start("p23").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 1, "at": now_ms(), "kind": "prompt", "origin": "pc", "text": "look at this picture", "attachments": ["shot.png", "spec.pdf"]}
    ]}))
    .await;
    let id = s.core.read(|e| e.ledger().snapshot()).tasks[0].id.clone();
    let d = s.core.read(|e| e.task_detail(&id));
    let m = d.messages.unwrap().into_iter().last().unwrap();
    assert_eq!(m.text, "look at this picture");
    assert_eq!(
        m.attachments,
        Some(vec!["shot.png".to_string(), "spec.pdf".to_string()])
    );
}

/// MS3: a model picked on a phone (or the Mac) adds a `who: note` line to the
/// task's conversation, with what it was before; the window's own `/model` adds none.
#[tokio::test]
async fn p24_a_picked_model_leaves_a_note_in_the_conversation() {
    let s = start("p24").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 1, "at": now_ms(), "kind": "model", "id": "claude-sonnet-5-5", "effort": "medium"}
    ]}))
    .await;
    let id = s.core.read(|e| e.ledger().snapshot()).tasks[0].id.clone();
    phone_says(
        &s,
        json!({"type": "task.model", "schema": 1, "task_id": id, "model": "haiku", "effort": "high"}),
    );
    post(&s.sock, "/v1/events", json!({"window": "w1", "instance": "i1", "events": [
        {"seq": 2, "at": now_ms(), "kind": "model", "id": "claude-opus-5-5", "effort": "high", "pc_changed": true}
    ]}))
    .await;
    let msgs = s
        .core
        .read(|e| e.task_detail(&id))
        .messages
        .unwrap_or_default();
    let notes: Vec<Value> = msgs
        .iter()
        .filter(|m| m.who == pocketpane_protocol::sync::Who::Note)
        .map(|m| serde_json::to_value(m).unwrap())
        .collect();
    assert_eq!(notes.len(), 1, "{notes:?}");
    let n = &notes[0];
    assert_eq!(
        (
            n["who"].as_str(),
            n["kind"].as_str(),
            n["outcome"].as_str(),
            n["model_label"].as_str(),
            n["effort"].as_str(),
            n["prev_label"].as_str(),
            n["prev_effort"].as_str()
        ),
        (
            Some("note"),
            Some("model"),
            Some("applied"),
            Some("Haiku 5.5"),
            Some("high"),
            Some("Sonnet 5.5"),
            Some("medium")
        )
    );
    // It reads back the same (the phone and the Mac decode it).
    let back: pocketpane_protocol::sync::Message = serde_json::from_value(n.clone()).unwrap();
    assert_eq!(back.note.unwrap().outcome, "applied");
}

/// Stopped by the system (SIGTERM: an update, launchd), the core is coming back, so a decision
/// still waited on answers `away` instead of `pass`: the plugin then waits a little for the new
/// core and registers the card again. Quitting from the app still answers `pass`.
#[tokio::test]
async fn p21b_stopped_to_come_back_answers_away() {
    let s = start("p21b").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_a", "tool": "Bash", "input": {"command": "touch a"}})).await;
    let sock = s.sock.clone();
    let poll =
        tokio::spawn(
            async move { http(&sock, "GET", "/v1/cards/c_a/decision?wait=20000", None).await },
        );
    tokio::time::sleep(Duration::from_millis(150)).await;
    s.core.begin_restart();
    let (st, v) = poll.await.unwrap();
    assert_eq!((st, v["state"].as_str()), (200, Some("away")), "{v}");
}

/// 2026-11-25, on a real machine: stopping, every waiting request woke at once and each step
/// wrote the whole state out, so the core took 57 s to stop. Once stopping, steps are refused
/// (nothing more is done or saved) and the decision still answers `away` with how long to wait.
#[tokio::test]
async fn p21c_stopping_refuses_steps_and_says_how_long_to_wait() {
    let s = start("p21c").await;
    post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    post(&s.sock, "/v1/cards", json!({"window": "w1", "instance": "i1", "card_id": "c_c", "tool": "Bash", "input": {"command": "touch c"}})).await;
    let sock = s.sock.clone();
    let poll =
        tokio::spawn(
            async move { http(&sock, "GET", "/v1/cards/c_c/decision?wait=20000", None).await },
        );
    tokio::time::sleep(Duration::from_millis(150)).await;
    s.core.begin_restart();
    let (st, v) = poll.await.unwrap();
    assert_eq!((st, v["state"].as_str()), (200, Some("away")), "{v}");
    assert_eq!(v["back_in_ms"], pocketpane_core::plugins::RESTART_BACK_MS);
    assert!(matches!(
        s.core.step(|_| ()),
        Err(pocketpane_core::runtime::StepError::Quitting)
    ));
}

/// protocol-bridge 10.2 (C4): who is in a window's "people" comes with the hello and, when it changes,
/// with the held request at once; a plugin that does not ask is told nothing; "@name" only from a
/// window that said hello, and nothing taken for a person ever goes on to Claude.
#[tokio::test]
async fn p_people_of_a_window() {
    use pocketpane_core::people::db::PeopleDb;
    use pocketpane_core::task_people::{self, Scope};
    const ME: &str = "a_aaaaaaaaaaaaaaaaaaaaaaaa";
    const BOB: &str = "a_bbbbbbbbbbbbbbbbbbbbbbbb";
    let s = start("people").await;
    let at = |instance: &str, who: Option<&str>| {
        let mut v = json!({ "window": "w1", "instance": instance, "call_id": "at_4f1c9e0b7a2d4e58", "text": "@Li Qin are you there" });
        if let Some(r) = who {
            v["contact_ref"] = json!(r);
        }
        v
    };
    let (st, v) = post(&s.sock, "/v1/people/at", at("i1", None)).await;
    assert_eq!((st, v["error"].as_str()), (409, Some("hello_first")));
    let mut h = hello("w1", "i1");
    h["people"] = json!(true);
    let (_, v) = post(&s.sock, "/v1/hello", h.clone()).await;
    assert!(v.get("people_here").is_none(), "not known yet: not said");
    // Nobody was ever added: that is said.
    task_people::publish(&PeopleDb::memory().unwrap(), None);
    let (_, v) = post(&s.sock, "/v1/hello", h.clone()).await;
    assert_eq!(v["people_here"], json!({ "rev": "0", "list": [] }));
    let mut short = at("i1", Some("cr_1"));
    short["call_id"] = json!("at_123");
    let (st, v) = post(&s.sock, "/v1/people/at", short).await;
    assert_eq!((st, v["error"].as_str()), (400, Some("bad_request")));
    let (st, _) = post(&s.sock, "/v1/people/at", at("i_other", None)).await;
    assert_eq!(st, 409);
    // This core has no contacts: not for anyone, or not sent.
    let (_, v) = post(&s.sock, "/v1/people/at", at("i1", None)).await;
    assert_eq!(v, json!({ "drop": false }));
    let (_, v) = post(&s.sock, "/v1/people/at", at("i1", Some("cr_1"))).await;
    assert_eq!((&v["drop"], &v["error"]), (&json!(true), &json!("failed")));
    // The same list: held as before.
    let next = "/v1/next?window=w1&instance=i1";
    let (_, v) = http(&s.sock, "GET", &format!("{next}&wait=200&people=0"), None).await;
    assert_eq!(v, json!({ "cmd": null }));
    // Bob added to the project on my phone while the request is held.
    let core = s.core.clone();
    task_people::on_change(move || core.bump());
    let (sock, t) = (s.sock.clone(), Instant::now());
    let held = tokio::spawn(async move {
        http(
            &sock,
            "GET",
            "/v1/next?window=w1&instance=i1&wait=10000&people=0",
            None,
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    let db = PeopleDb::memory().unwrap();
    db.update_contact(BOB, 1, |c| {
        c.insert("profile".into(), json!({ "name": "Li Qin" }));
    })
    .unwrap();
    let p = task_people::plain(&db, Scope::Project, "couchship", &[BOB], &[], 1000);
    task_people::record(&db, "m_1", &p, Some(1000), 1000).unwrap();
    task_people::publish(&db, Some(ME));
    let (_, v) = held.await.unwrap();
    assert!(t.elapsed() < Duration::from_secs(5), "told at once");
    assert_eq!(
        (&v["cmd"], &v["people"]["list"][0]["name"]),
        (&Value::Null, &json!("Li Qin"))
    );
    let rev = v["people"]["rev"].as_str().unwrap().to_string();
    let (_, v) = http(
        &s.sock,
        "GET",
        &format!("{next}&wait=200&people={rev}"),
        None,
    )
    .await;
    assert_eq!(v, json!({ "cmd": null }));
    let (_, v) = http(&s.sock, "GET", &format!("{next}&wait=200"), None).await;
    assert_eq!(
        v,
        json!({ "cmd": null }),
        "a plugin that does not know of it"
    );
    let (_, v) = post(&s.sock, "/v1/hello", h).await;
    assert_eq!(v["people_here"]["rev"], rev.as_str());
    let (_, v) = post(&s.sock, "/v1/hello", hello("w1", "i1")).await;
    assert!(v.get("people_here").is_none(), "an older plugin");
    // Taken out again: told so, an empty list (not silence: silence is 「keep what you have」).
    let p = task_people::plain(&db, Scope::Project, "couchship", &[], &[BOB], 2000);
    task_people::record(&db, "m_2", &p, Some(2000), 2000).unwrap();
    task_people::publish(&db, Some(ME));
    let path = format!("{next}&wait=200&people={rev}");
    let (_, v) = http(&s.sock, "GET", &path, None).await;
    assert_eq!(v["people"], json!({ "rev": "0", "list": [] }));
}
