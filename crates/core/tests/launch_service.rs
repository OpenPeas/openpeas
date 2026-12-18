//! The Rust pairing service against a fake account service on a local port — the code made again
//! every 5 minutes, allow answered 409 / 410 / 404, and the pushes the core asks for
//! (`push/event`, `push/notify`). The fake answers by a closure and records every request (method,
//! path, headers, body).

use pocketpane_core::pairing::service::{CODE_REFRESH, Claude, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
struct Req {
    method: String,
    path: String,
    headers: String,
    body: String,
}

type Seen = Arc<Mutex<Vec<Req>>>;
type Answer = Box<dyn Fn(&Req, usize) -> (u16, String) + Send>;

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
            let (mut len, mut headers) = (0, String::new());
            loop {
                let mut h = String::new();
                r.read_line(&mut h).unwrap();
                if h.trim().is_empty() {
                    break;
                }
                headers.push_str(&h.to_ascii_lowercase());
                if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            r.read_exact(&mut body).unwrap();
            let req = Req {
                method,
                path,
                headers,
                body: String::from_utf8_lossy(&body).into_owned(),
            };
            let n = {
                let mut v = seen.lock().unwrap();
                v.push(req.clone());
                v.len()
            };
            let (status, out) = if req.path.ends_with("/challenge") {
                (200, r#"{"nonce":"n1"}"#.to_string())
            } else {
                answer(&req, n)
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

fn service(tag: &str, url: String, linked: bool) -> (Arc<Pairing>, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pp-ls-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    if linked {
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

fn claude() -> Claude {
    Claude {
        found: true,
        version: Some("2.1.400".into()),
    }
}

// ------------------------------------------------------------ Code every 5 minutes

/// The code is made again every 5 minutes, each time a new offer replacing the last; once it is
/// scanned the computer is connected and makes no more.
#[tokio::test]
async fn ls1_a_new_code_every_5_minutes_until_scanned() {
    assert_eq!(CODE_REFRESH.as_secs(), 5 * 60);
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req, n: usize| {
            if r.method == "POST" && r.path == "/v1/pc-offers" {
                (
                    201,
                    format!(r#"{{"offer_id":"o_{n}","expires_at":"2099-01-01T00:00:00Z"}}"#),
                )
            } else if r.method == "GET" && r.path.starts_with("/v1/pc-offers/") {
                (
                    200,
                    json!({"status": "claimed", "claimed": {"phone_device_id": "d_ph", "phone_label": "iPhone",
                        "phone_sign_public_key": "c2lnbg==", "phone_agree_public_key": "YWdyZWU=",
                        "account_email": "a@example.invalid", "other_phones": []}})
                    .to_string(),
                )
            } else {
                not_found()
            }
        }),
        seen.clone(),
    );
    let (p, dir) = service("ls1", url, false);
    p.start(claude()).await;
    p.go_step(3).await;
    let first = p.state().code.expect("a code").payload;
    p.show_code().await;
    let second = p.state().code.expect("a code").payload;
    assert_ne!(first, second, "the second code is a new offer");
    let offers = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.method == "POST" && r.path == "/v1/pc-offers")
        .count();
    assert_eq!(offers, 2);
    assert!(p.poll_offer_once(Some(0)).await, "scanned");
    assert_eq!(p.state().screen, "APD4");
    assert!(p.state().code.is_none(), "no code once scanned");
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------ Allow errors

fn request(id: &str, at: &str) -> Value {
    json!({ "request_id": id, "origin": "pc_join", "phone_device_id": format!("d_{id}"),
        "phone_label": id, "phone_sign_public_key": "c2lnbg==", "phone_agree_public_key": "YWdyZWU=",
        "requested_at": at })
}

/// Allow / deny errors: 409 already handled, 410 the phone was removed, 404 not this computer's —
/// the computer moves on to the next request each time and never asks about the same one again.
#[tokio::test]
async fn ls2_allow_answered_409_410_404_moves_on() {
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req, _| {
            if r.method == "GET" && r.path.starts_with("/v1/access-requests") {
                let reqs = vec![
                    request("ar_1", "2026-11-16T01:00:00Z"),
                    request("ar_2", "2026-11-16T01:00:01Z"),
                    request("ar_3", "2026-11-16T01:00:02Z"),
                ];
                (
                    200,
                    json!({"version": "v1", "require_approval": true, "requests": reqs})
                        .to_string(),
                )
            } else if r.path == "/v1/access-requests/ar_1/allow" {
                (
                    409,
                    r#"{"error":{"code":"conflict","message":"x","request_id":"r"}}"#.into(),
                )
            } else if r.path == "/v1/access-requests/ar_2/allow" {
                (
                    410,
                    r#"{"error":{"code":"expired","message":"x","request_id":"r"}}"#.into(),
                )
            } else {
                not_found()
            }
        }),
        seen,
    );
    let (p, dir) = service("ls2", url, true);
    p.start(claude()).await;
    assert_eq!(p.state().screen, "home");
    assert_eq!(p.poll_queue_once(Some(0), None).await, 3);
    let ask = |p: &Pairing| p.state().ask.map(|a| a["request_id"].clone());
    assert_eq!(ask(&p), Some(json!("ar_1")));
    assert_eq!(p.decide(true).await, 409);
    assert_eq!(ask(&p), Some(json!("ar_2")), "409: on to the next");
    assert_eq!(p.decide(true).await, 410);
    assert_eq!(ask(&p), Some(json!("ar_3")), "410: on to the next");
    assert_eq!(p.decide(true).await, 404);
    assert_ne!(
        ask(&p),
        Some(json!("ar_3")),
        "404: the same request is asked again"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------ Pushes

/// The limit warning goes to the account service as a signed `POST /v1/push/event` `{ kind:
/// quota_low, quota, resets_at }`. "Things need you" is a signed `POST /v1/push/notify`
/// `{ count }`. (Which events push, and when the person is away, is the daemon loop: e2e.)
#[tokio::test]
async fn ls3_pushes_are_signed_calls_to_the_account_service() {
    let seen: Seen = Arc::default();
    let url = fake(
        Box::new(|r: &Req, _| {
            if r.method == "POST" && r.path.starts_with("/v1/push/") {
                (202, "{}".into())
            } else {
                not_found()
            }
        }),
        seen.clone(),
    );
    let (p, dir) = service("ls3", url, true);
    p.start(claude()).await;
    let body = json!({ "kind": "quota_low", "quota": "5h", "resets_at": "2026-11-16T20:00:00Z" });
    assert_eq!(p.push_event(body.clone()).await, Ok(202));
    assert_eq!(p.push_notify(3).await, Ok(202));
    let v = seen.lock().unwrap().clone();
    let ev = v
        .iter()
        .find(|r| r.path == "/v1/push/event")
        .expect("push/event");
    assert_eq!(serde_json::from_str::<Value>(&ev.body).unwrap(), body);
    assert!(
        ev.headers.contains("x-device-id:") && ev.headers.contains("x-signature:"),
        "{}",
        ev.headers
    );
    let no = v
        .iter()
        .find(|r| r.path == "/v1/push/notify")
        .expect("push/notify");
    assert_eq!(
        serde_json::from_str::<Value>(&no.body).unwrap(),
        json!({ "count": 3 })
    );
    assert!(no.headers.contains("x-signature:"));
    let _ = std::fs::remove_dir_all(&dir);
}
