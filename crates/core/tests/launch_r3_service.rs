//! The account service answers the core with errors the protocol lists, and the file parts' HTTP,
//! against a fake account service on a local port.
//!
//! - `POST /v1/access-requests` (APDM2 "let it use this computer", reopen): 409 `already_linked` and 404 (the
//!   phone is not in the account) let nothing in and ask nothing.
//! - `POST /v1/access-requests/{id}/pc-nonce`: 409 (not locked yet, already handed in, not pending)
//!   and 404 (not this computer's): the check digits do not come out.
//! - `GET /v1/blobs/{id}/{index}` and `DELETE /v1/blobs/{id}` are signed by the device
//!   (`x-device-id`, `x-nonce`, `x-signature` over `pp-action-v1`); a part is the bytes of `data`,
//!   a 404 is `Ok(None)`, and the delete is a DELETE.
//!
//! Fake copied from tests/launch_r2_service.rs, with headers kept.

use base64::Engine as _;
use pocketpane_core::pairing::service::{Claude, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use serde_json::json;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
struct Req {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    nonce: String,
}

type Seen = Arc<Mutex<Vec<Req>>>;
type Answer = Box<dyn Fn(&Req) -> (u16, String) + Send>;

fn fake(answer: Answer, seen: Seen) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        let mut n = 0;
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
            let mut headers = HashMap::new();
            loop {
                let mut h = String::new();
                r.read_line(&mut h).unwrap();
                if h.trim().is_empty() {
                    break;
                }
                if let Some((k, v)) = h.split_once(':') {
                    headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                }
                if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            r.read_exact(&mut body).unwrap();
            n += 1;
            let nonce = format!("n{n}");
            let req = Req {
                method,
                path,
                headers,
                nonce: nonce.clone(),
            };
            seen.lock().unwrap().push(req.clone());
            let (status, out) = if req.path.ends_with("/challenge") {
                (200, json!({ "nonce": nonce }).to_string())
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

async fn home(p: &Arc<Pairing>) {
    p.start(Claude {
        found: true,
        version: Some("2.1.400".into()),
    })
    .await;
    assert_eq!(p.state().screen, "home");
}

fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("pp-lr3s-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn asked(seen: &Seen) -> Vec<String> {
    seen.lock()
        .unwrap()
        .iter()
        .map(|r| format!("{} {}", r.method, r.path))
        .collect()
}

fn signed_posts(seen: &Seen, end: &str) -> Vec<String> {
    asked(seen)
        .into_iter()
        .filter(|a| a.starts_with("POST ") && a.ends_with(end))
        .collect()
}

const SIGN_PUB: &str = "nKDahnJtgoLOTgcZ320fTbKQK9/nhjKsSJDQuajjjic=";
const AGREE_PUB: &str = "z6x6Pp8zHrvq0QK2hNL1t1lXCmCqVDLY25d/uuMBYlg=";

// ------------------------------------------------------------ reopen: 409 already_linked, 404

/// `POST /v1/access-requests` (already usable -> 409 already_linked; phone not in the account
/// -> 404): APDM2's "let it use this computer" gives the status back, signs no `allow` and puts nothing on APN3.
#[tokio::test]
async fn lr3s1_reopen_answered_409_or_404_lets_nothing_in() {
    for (status, body) in [
        (409u16, r#"{"error":{"code":"already_linked"}}"#),
        (404, r#"{"error":{"code":"not_found"}}"#),
    ] {
        let dir = tmp(&format!("lr3s1-{status}"));
        let seen: Seen = Arc::default();
        let url = fake(
            Box::new(move |r: &Req| {
                if r.method == "GET" && r.path.starts_with("/v1/access-requests") {
                    (
                        200,
                        r#"{"version":"v1","require_approval":true,"requests":[]}"#.into(),
                    )
                } else if r.method == "GET" && r.path.starts_with("/v1/devices") {
                    (200, r#"{"devices":[]}"#.into())
                } else if r.method == "POST" && r.path == "/v1/access-requests" {
                    (status, body.into())
                } else {
                    (200, "{}".into())
                }
            }),
            seen.clone(),
        );
        let p = pairing(&dir, url);
        home(&p).await;
        let (got, asked_it) = p.allow_phone("d_phone_gone").await;
        assert_eq!((got, asked_it), (status, false), "reopen answered {status}");
        assert!(
            signed_posts(&seen, "/allow").is_empty(),
            "{status}: {:?}",
            asked(&seen)
        );
        assert!(
            p.state().ask.is_none(),
            "{status}: APN3 shows {:?}",
            p.state().ask
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

// ------------------------------------------------------------ pc-nonce: 409, 404

/// `pc-nonce` (not locked, already handed in, request not pending -> 409; not this computer's
/// -> 404): the
/// computer's nonce was not taken, so the request waits on APN3 without check digits, and is not
/// marked as handed in.
#[tokio::test]
async fn lr3s2_pc_nonce_answered_409_or_404_shows_no_check_digits() {
    for status in [409u16, 404] {
        let dir = tmp(&format!("lr3s2-{status}"));
        let seen: Seen = Arc::default();
        let queue = json!({ "version": "v1", "require_approval": true, "requests": [{
            "request_id": "r_lock", "origin": "phone_join", "phone_device_id": "d_phone_new",
            "phone_label": "Someone's iPhone", "phone_sign_public_key": SIGN_PUB,
            "phone_agree_public_key": AGREE_PUB, "requested_at": "2026-11-16T10:00:00Z",
            "phone_commit": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }] })
        .to_string();
        let url = fake(
            Box::new(move |r: &Req| {
                if r.method == "GET" && r.path.starts_with("/v1/access-requests") {
                    (200, queue.clone())
                } else if r.method == "GET" && r.path.starts_with("/v1/devices") {
                    (200, r#"{"devices":[]}"#.into())
                } else if r.path.ends_with("/pc-nonce") {
                    (status, r#"{"error":{"code":"conflict"}}"#.into())
                } else {
                    (200, "{}".into())
                }
            }),
            seen.clone(),
        );
        let p = pairing(&dir, url);
        home(&p).await;
        p.poll_queue_once(Some(0), None).await;
        assert!(
            !signed_posts(&seen, "/pc-nonce").is_empty(),
            "{status}: the computer nonce was never handed in: {:?}",
            asked(&seen)
        );
        let ask = p.state().ask.expect("the request waits on APN3");
        assert_eq!(ask["request_id"], "r_lock");
        assert_eq!(ask["check"]["state"], "waiting", "{status}: {ask}");
        assert!(
            ask["check"]["code"].is_null() && ask["check"]["digits"].is_null(),
            "{status}: check digits out: {ask}"
        );
        assert!(
            ask["pc_nonce"].is_null(),
            "{status}: marked as handed in: {ask}"
        );
        assert!(signed_posts(&seen, "/allow").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

// ------------------------------------------------------------ Blobs

/// Then `DELETE /v1/blobs/{blob_id}`: both signed by this computer's device key over
/// `pp-action-v1`; a part is `data` decoded; a part the service does not have (404) is `Ok(None)`.
#[tokio::test]
async fn lr3s3_file_parts_are_fetched_and_deleted_with_the_device_signature() {
    let dir = tmp("lr3s3");
    let seen: Seen = Arc::default();
    let part = base64::engine::general_purpose::STANDARD.encode(b"sealed part 0");
    let url = fake(
        Box::new(move |r: &Req| {
            if r.method == "GET" && r.path == "/v1/blobs/b_1/0" {
                (200, json!({ "data": part }).to_string())
            } else if r.method == "GET" && r.path.starts_with("/v1/blobs/") {
                (404, r#"{"error":{"code":"not_found"}}"#.into())
            } else if r.method == "DELETE" {
                (200, "{}".into())
            } else if r.method == "GET" && r.path.starts_with("/v1/access-requests") {
                (
                    200,
                    r#"{"version":"v1","require_approval":true,"requests":[]}"#.into(),
                )
            } else if r.method == "GET" && r.path.starts_with("/v1/devices") {
                (200, r#"{"devices":[]}"#.into())
            } else {
                (200, "{}".into())
            }
        }),
        seen.clone(),
    );
    let p = pairing(&dir, url);
    home(&p).await;
    let me = Store::open(&dir, Box::new(KeyFiles::new(&dir)))
        .unwrap()
        .identity()
        .expect("an identity");

    assert_eq!(
        p.blob_part("b_1", 0).await.unwrap().as_deref(),
        Some(&b"sealed part 0"[..])
    );
    assert_eq!(
        p.blob_part("b_1", 1).await.unwrap(),
        None,
        "a 404 is Ok(None)"
    );
    assert_eq!(p.blob_delete("b_1").await.unwrap(), 200);

    let reqs = seen.lock().unwrap().clone();
    let all: Vec<String> = reqs
        .iter()
        .map(|r| format!("{} {}", r.method, r.path))
        .collect();
    for want in [
        "GET /v1/blobs/b_1/0",
        "GET /v1/blobs/b_1/1",
        "DELETE /v1/blobs/b_1",
    ] {
        let i = all
            .iter()
            .position(|a| a == want)
            .unwrap_or_else(|| panic!("no {want}: {all:?}"));
        let r = &reqs[i];
        // The nonce of the challenge just before it.
        let ch = &reqs[i - 1];
        assert!(
            ch.path.ends_with("/challenge"),
            "{want}: no challenge first: {all:?}"
        );
        assert_eq!(r.headers.get("x-device-id"), Some(&me.id), "{want}");
        assert_eq!(r.headers.get("x-nonce"), Some(&ch.nonce), "{want}");
        let sig = r.headers.get("x-signature").expect("x-signature");
        let (method, path) = want.split_once(' ').unwrap();
        let msg = pocketpane_protocol::pairing::action_message(&me.id, &ch.nonce, method, path);
        assert!(
            pocketpane_crypto::pairing::verify(&me.sign_pub, &msg, sig),
            "{want}: the signature is not this device's over pp-action-v1"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}
