//! The core against a fake account service on a local port — the account deleted keeps the
//! computer's own work records and “don't suggest again” list, and a server below api_version 2 is not asked
//! for `push/event`. Fake copied from tests/launch_service.rs.

use pocketpane_core::pairing::service::{Claude, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use pocketpane_core::runtime::Runtime;
use pocketpane_core::store::SqliteStore;
use pocketpane_crypto::{Head, Me, Peer, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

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

fn not_found() -> (u16, String) {
    (
        404,
        r#"{"error":{"code":"not_found","message":"x","request_id":"r"}}"#.into(),
    )
}

fn pairing(dir: &Path, url: String) -> Arc<Pairing> {
    let store = Store::open(dir, Box::new(KeyFiles::new(dir))).unwrap();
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
    let d = std::env::temp_dir().join(format!("pp-lrs-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

const PC: &str = "d_pc_lrs";
const PHONE: &str = "d_phone_lrs";

fn me() -> Me {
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

fn runtime(dir: &Path, now: u64) -> Runtime {
    Runtime::start(
        me(),
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone().agree_pub(),
        }],
        Box::new(SqliteStore::open(&dir.join("core.sqlite")).unwrap()),
        || "ep1".into(),
        now,
    )
    .unwrap()
}

fn sealed(body: Value, now: u64) -> String {
    let env = seal(
        &phone(),
        &Peer {
            id: PC.into(),
            agree_pub: me().agree_pub(),
        },
        Head {
            msg_id: pocketpane_crypto::new_msg_id().unwrap(),
            sent_at: now,
            expires_at: now + 600_000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    serde_json::to_string(&env).unwrap()
}

/// Deleting the account does not affect local data on the computer; work records and the “don't suggest again” list stay on this machine: the account is deleted, so the
/// service answers this computer 403 `forbidden` (removed, APDM6) and its keys go; the core's store
/// — what was said in a task, and a suggestion the person said never to bring up again — is still
/// there after a restart.
#[tokio::test]
async fn lrs1_account_deleted_keeps_the_work_records_and_the_never_list() {
    let dir = tmp("lrs1");
    let now = 1_794_298_920_000u64;
    let day = pocketpane_ledger::iso(now)[..10].to_string();
    // Work done before: a window, a sentence said, a suggestion and “don't suggest again” on it.
    let mut rt = runtime(&dir, now);
    let task = {
        rt.step(now, |e| {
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
                    events: vec![Event {
                        seq: 1,
                        at: now + 1,
                        kind: EventKind::Prompt {
                            origin: "pc".into(),
                            text: "MARK-a sentence that outlives the sign-out".into(),
                            attachments: None,
                            images: None,
                        },
                    }],
                },
                now + 1,
            )
            .unwrap();
            e.daily_batch(
                json!({ "type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1",
                    "day": day, "revision": 1, "created_at": "2026-11-10T07:00:00Z", "status": "ok",
                    "valid_until": pocketpane_ledger::iso(now + 12 * 3_600_000),
                    "source": { "generated_at": "2026-11-10T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "partial" },
                    // Items with missing fields are not accepted: item_id follows s_{day}_{n}, plus rank, action_kind, requires_human.
                    "suggestions": [{ "item_id": format!("s_{day}_01"), "stable_key": "k-never", "title": "Do 1",
                        "rank": 1, "action_kind": "look_only", "requires_human": false,
                        "basis": [{ "text": "w1", "verified": true }] }], "revisit": [] }),
                now + 2,
            )
            .unwrap();
            e.receive(
                &sealed(
                    json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": format!("s_{day}_01"),
                        "stable_key": "k-never", "action": "never"}),
                    now + 3,
                ),
                now + 3,
            );
        })
        .unwrap();
        rt.engine().ledger().snapshot().tasks[0].id.clone()
    };
    assert!(rt.engine().daily().never.contains_key("k-never"));
    drop(rt);

    // The account is deleted on the server: this computer is told it is no longer in it.
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req| {
            if r.path.ends_with("/token") {
                (
                    403,
                    r#"{"error":{"code":"forbidden","reason":"device_removed","message":"This device has been removed from the account","request_id":"r"}}"#.into(),
                )
            } else {
                not_found()
            }
        }),
        seen,
    );
    let pdir = dir.join("pairing");
    let p = pairing(&pdir, url);
    assert!(p.relay_credentials().await.is_err());
    assert_eq!(p.state().screen, "APDM6");
    assert!(
        Store::open(&pdir, Box::new(KeyFiles::new(&pdir)))
            .unwrap()
            .identity()
            .is_none(),
        "the keys go with the account"
    );

    // The core starts again on the same folder: the local records are all there.
    assert!(dir.join("core.sqlite").exists());
    let rt = runtime(&dir, now + 10_000);
    assert_eq!(
        rt.engine().daily().never.get("k-never").map(String::as_str),
        Some(day.as_str()),
        "the “don't suggest again” list is kept"
    );
    let d = serde_json::to_string(&rt.engine().task_detail(&task)).unwrap();
    assert!(
        d.contains("MARK-a sentence that outlives the sign-out"),
        "work records kept: {d}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A computer that reads a server with api_version below 2 (including a self-hosted one that was
/// not upgraded) does not call this endpoint; results, reminders and near-limit warnings only show on the computer: a server saying `api_version: 1` is not
/// asked for `POST /v1/push/event`.
#[tokio::test]
async fn lrs2_no_push_event_to_a_server_below_api_version_2() {
    let dir = tmp("lrs2");
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req| {
            if r.path == "/v1/server-config" {
                (
                    200,
                    r#"{"name":"Self-hosted","api_version":1,"login_methods":["email"],"relay_url":"mqtts://relay.example.invalid:8883"}"#.into(),
                )
            } else if r.method == "POST" && r.path.starts_with("/v1/push/") {
                (202, "{}".into())
            } else {
                not_found()
            }
        }),
        seen.clone(),
    );
    let p = pairing(&dir, url);
    p.start(Claude {
        found: true,
        version: Some("2.1.400".into()),
    })
    .await;
    p.load_server_info().await;
    let _ = p
        .push_event(
            json!({ "kind": "quota_low", "quota": "5h", "resets_at": "2026-11-16T20:00:00Z" }),
        )
        .await;
    let asked: Vec<String> = seen
        .lock()
        .unwrap()
        .iter()
        .map(|r| format!("{} {}", r.method, r.path))
        .collect();
    assert!(
        asked.iter().any(|a| a == "GET /v1/server-config"),
        "the version is known: {asked:?}"
    );
    assert!(
        !asked.iter().any(|a| a == "POST /v1/push/event"),
        "push/event asked of an api_version 1 server: {asked:?}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
