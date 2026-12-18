//! The switch "a new phone needs my Allow" and the APN3 "Allow" against a fake account service on a
//! local port.
//!
//! - the 6-digit number stops a server from posing as both sides: with the switch on at this computer, a server
//!   answering `require_approval: false` must not get a new phone let in without the person's OK
//!   and the check digits.
//! - "Allow" cannot be tapped while the 6-digit number is missing or does not match: the core itself refuses `decide(allow)` while
//!   the check is `waiting` or `mismatch`, not only the Mac's button.
//!
//! Fake copied from tests/launch_r_service.rs.

use pocketpane_core::pairing::service::{Claude, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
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

/// On the home screen, as after pairing (the queue is only read there).
async fn home(p: &Arc<Pairing>) {
    p.start(Claude {
        found: true,
        version: Some("2.1.400".into()),
    })
    .await;
    assert_eq!(p.state().screen, "home");
}

fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("pp-lr2s-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

const SIGN_PUB: &str = "nKDahnJtgoLOTgcZ320fTbKQK9/nhjKsSJDQuajjjic=";
const AGREE_PUB: &str = "z6x6Pp8zHrvq0QK2hNL1t1lXCmCqVDLY25d/uuMBYlg=";

/// A new phone in the account asking to use this computer.
fn join(id: &str, extra: Value) -> Value {
    let mut v = json!({
        "request_id": id,
        "origin": "phone_join",
        "phone_device_id": "d_phone_new",
        "phone_label": "Someone's iPhone",
        "phone_sign_public_key": SIGN_PUB,
        "phone_agree_public_key": AGREE_PUB,
        "requested_at": "2026-11-16T10:00:00Z",
    });
    v.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    v
}

/// What the service was asked, as `METHOD /path`.
fn asked(seen: &Seen) -> Vec<String> {
    seen.lock()
        .unwrap()
        .iter()
        .map(|r| format!("{} {}", r.method, r.path))
        .collect()
}

fn allows(seen: &Seen) -> Vec<String> {
    asked(seen)
        .into_iter()
        .filter(|a| a.starts_with("POST ") && a.ends_with("/allow"))
        .collect()
}

/// A service that answers the queue with `queue`, and 200 to the rest (allow, deny, pc-nonce).
fn service(queue: Value, seen: Seen) -> String {
    let body = queue.to_string();
    fake(
        Box::new(move |r: &Req| {
            if r.method == "GET" && r.path.starts_with("/v1/access-requests") {
                (200, body.clone())
            } else if r.method == "GET" && r.path.starts_with("/v1/devices") {
                (200, r#"{"devices":[]}"#.into())
            } else {
                (200, "{}".into())
            }
        }),
        seen,
    )
}

// ------------------------------------------------------------ The switch is the computer's

/// The switch was turned on at this computer; the server then answers the queue with
/// `require_approval: false` and a new phone. The phone is not let in on the server's word: no
/// `allow` is signed, the request waits on APN3 with its check digits, and the computer's switch
/// stays on.
#[tokio::test]
async fn lr2s1_server_saying_no_approval_does_not_let_a_new_phone_in() {
    let dir = tmp("lr2s1");
    let seen: Seen = Arc::default();
    let url = service(
        json!({ "version": "v2", "require_approval": false, "requests": [join("r_new", json!({}))] }),
        seen.clone(),
    );
    let p = pairing(&dir, url);
    home(&p).await;
    assert!(p.state().require_approval, "on by default");
    // At the computer: on (the PATCH goes to the service, which says 200).
    assert_eq!(p.set_require_approval(true).await, 200);
    p.poll_queue_once(Some(0), None).await;
    let a = allows(&seen);
    assert!(
        a.is_empty(),
        "a new phone was allowed because the server said require_approval false: {a:?}"
    );
    assert!(
        p.state().require_approval,
        "the server turned the computer's switch off"
    );
    let ask = p.state().ask.unwrap_or(Value::Null);
    assert_eq!(ask["request_id"], "r_new", "the phone waits on APN3: {ask}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The same request with the server agreeing (`require_approval: true`): it waits on APN3, nothing
/// allowed (the half that works today, so the red one above is about the server's word only).
#[tokio::test]
async fn lr2s2_with_the_switch_on_and_the_server_agreeing_the_phone_waits() {
    let dir = tmp("lr2s2");
    let seen: Seen = Arc::default();
    let url = service(
        json!({ "version": "v1", "require_approval": true, "requests": [join("r_new", json!({}))] }),
        seen.clone(),
    );
    let p = pairing(&dir, url);
    home(&p).await;
    p.poll_queue_once(Some(0), None).await;
    assert!(allows(&seen).is_empty(), "{:?}", asked(&seen));
    assert_eq!(p.state().ask.unwrap()["request_id"], "r_new");
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------ Allow only with the check

/// The phone has sent its lock value but not its nonce yet, so the check is `waiting`; a
/// `decide(allow)` (a UI bug, or another program on ui.sock) is refused by the core: no `allow` is
/// signed.
#[tokio::test]
async fn lr2s3_allow_is_refused_while_the_check_digits_are_waiting() {
    let dir = tmp("lr2s3");
    let seen: Seen = Arc::default();
    let url = service(
        json!({ "version": "v1", "require_approval": true,
            "requests": [join("r_wait", json!({ "phone_commit": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }))] }),
        seen.clone(),
    );
    let p = pairing(&dir, url);
    home(&p).await;
    p.poll_queue_once(Some(0), None).await;
    let ask = p.state().ask.unwrap();
    assert_eq!(ask["check"]["state"], "waiting", "{ask}");
    let status = p.decide(true).await;
    let a = allows(&seen);
    assert!(
        a.is_empty(),
        "allowed while the check digits were not out (status {status}): {a:?}"
    );
    assert_ne!(status, 200, "decide(allow) answered 200 while waiting");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The computer nonce the server hands back is not the one this computer made, so the check is
/// `mismatch`; `decide(allow)` must be refused, while "Don't allow" still goes through.
#[tokio::test]
async fn lr2s4_allow_is_refused_on_a_mismatch() {
    let dir = tmp("lr2s4");
    let seen: Seen = Arc::default();
    let url = service(
        json!({ "version": "v1", "require_approval": true,
            "requests": [join("r_bad", json!({
                "phone_commit": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
                "pc_nonce": "bm90LXRoaXMtY29tcHV0ZXJzLW5vbmNlLTAwMDAwMDA=",
                "phone_nonce": "cGhvbmUtbm9uY2UtMDAwMDAwMDAwMDAwMDAwMDAwMDA=" }))] }),
        seen.clone(),
    );
    let p = pairing(&dir, url);
    home(&p).await;
    p.poll_queue_once(Some(0), None).await;
    let ask = p.state().ask.unwrap();
    assert_eq!(ask["check"]["state"], "mismatch", "{ask}");
    let status = p.decide(true).await;
    let a = allows(&seen);
    assert!(
        a.is_empty(),
        "allowed on a mismatch (status {status}): {a:?}"
    );
    assert_ne!(status, 200, "decide(allow) answered 200 on a mismatch");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The other half of APN3 on a mismatch: "Don't allow" is always there and goes through.
#[tokio::test]
async fn lr2s5_deny_on_a_mismatch_goes_through() {
    let p2 = pairing(&tmp("lr2s4b"), {
        let seen2: Seen = Arc::default();
        service(
            json!({ "version": "v1", "require_approval": true,
                "requests": [join("r_bad", json!({
                    "phone_commit": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
                    "pc_nonce": "bm90LXRoaXMtY29tcHV0ZXJzLW5vbmNlLTAwMDAwMDA=",
                    "phone_nonce": "cGhvbmUtbm9uY2UtMDAwMDAwMDAwMDAwMDAwMDAwMDA=" }))] }),
            seen2,
        )
    });
    home(&p2).await;
    p2.poll_queue_once(Some(0), None).await;
    assert_eq!(p2.state().ask.unwrap()["check"]["state"], "mismatch");
    assert_eq!(p2.decide(false).await, 200, "\"Don't allow\" on a mismatch");
    let _ = std::fs::remove_dir_all(tmp("lr2s4b"));
}
