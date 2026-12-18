//! New phones need the person's OK: the switch lives on this computer and only the computer changes
//! it. The account service's `require_approval` never relaxes it (a broken-into service must not be
//! able to add a phone), and "allow" is only taken once the six check digits are on screen, whoever
//! asks for it (the UI socket is reachable by any program of the same user). A fake account service
//! on a local port plays the queue.

use pocketpane_core::pairing::service::{Claude, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use pocketpane_crypto::pairing::phone_commit;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

const SIGN: &str = "c2lnbi1wdWJsaWMta2V5LW9mLXRoZS1waG9uZS0wMDA=";
const AGREE: &str = "YWdyZWUtcHVibGljLWtleS1vZi10aGUtcGhvbmUtMDA=";
const NP: &str = "AAECAwQFBgcICQoLDA0ODw==";

#[derive(Default)]
struct Fake {
    /// What the service says about the switch.
    server_requires: bool,
    /// The phone has shown its nonce (step 3).
    revealed: bool,
    /// The computer's nonce as posted.
    pc_nonce: Option<String>,
    /// Allows the computer posted.
    allows: usize,
}

fn fake_service(f: Arc<Mutex<Fake>>) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            r.read_line(&mut line).unwrap();
            let method = line.split(' ').next().unwrap_or("").to_string();
            let path = line.split(' ').nth(1).unwrap_or("").to_string();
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
            let body: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            let mut st = f.lock().unwrap();
            let (status, out) = if path.ends_with("/challenge") {
                (200, r#"{"nonce":"n1"}"#.to_string())
            } else if method == "GET" && path.starts_with("/v1/access-requests") {
                let mut req = serde_json::json!({
                    "request_id": "ar_1", "origin": "phone_join", "phone_device_id": "d_phone",
                    "phone_label": "Someone's iPhone", "phone_sign_public_key": SIGN,
                    "phone_agree_public_key": AGREE, "requested_at": "2026-11-16T10:00:00Z",
                    "phone_commit": phone_commit("ar_1", SIGN, AGREE, NP),
                });
                if let Some(n) = &st.pc_nonce {
                    req["pc_nonce"] = n.clone().into();
                    if st.revealed {
                        req["phone_nonce"] = NP.into();
                    }
                }
                let requests = if st.allows > 0 { vec![] } else { vec![req] };
                (
                    200,
                    serde_json::json!({ "requests": requests, "require_approval": st.server_requires, "version": "v1" })
                        .to_string(),
                )
            } else if path.ends_with("/pc-nonce") {
                st.pc_nonce = body["pc_nonce"].as_str().map(String::from);
                (200, "{}".into())
            } else if path.ends_with("/allow") {
                st.allows += 1;
                (200, "{}".into())
            } else if method == "PATCH" && path.starts_with("/v1/devices/") {
                st.server_requires = body["require_approval"].as_bool().unwrap_or(true);
                (200, "{}".into())
            } else {
                (404, "{}".into())
            };
            drop(st);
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

async fn pairing(name: &str, url: String) -> Arc<Pairing> {
    let dir = std::env::temp_dir().join(format!("pp-rs-approval-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    store.create_identity().unwrap();
    store
        .update(|r| {
            r.linked = Some(true);
            r.step = Some(3);
        })
        .unwrap();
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
    p.start(Claude {
        found: true,
        version: Some("2.1.320".into()),
    })
    .await;
    p
}

fn check_state(p: &Pairing) -> String {
    p.state()
        .ask
        .map(|a| a["check"]["state"].as_str().unwrap_or("").to_string())
        .unwrap_or_default()
}

#[tokio::test]
async fn a1_the_service_saying_no_approval_does_not_let_a_phone_in() {
    let f = Arc::new(Mutex::new(Fake {
        server_requires: false,
        ..Default::default()
    }));
    let p = pairing("a1", fake_service(f.clone())).await;
    p.poll_queue_once(Some(0), None).await;
    assert_eq!(
        f.lock().unwrap().allows,
        0,
        "the service's false must not allow on its own"
    );
    assert!(p.state().ask.is_some(), "asked on this computer");
    assert!(
        p.state().require_approval,
        "the switch shown is this computer's: on"
    );
}

#[tokio::test]
async fn a2_allow_before_the_digits_are_shown_is_refused() {
    let f = Arc::new(Mutex::new(Fake {
        server_requires: true,
        ..Default::default()
    }));
    let p = pairing("a2", fake_service(f.clone())).await;
    p.poll_queue_once(Some(0), None).await;
    // The computer gave its nonce; the phone has not shown its own: no digits yet.
    assert!(f.lock().unwrap().pc_nonce.is_some());
    p.poll_queue_once(Some(0), None).await;
    assert_eq!(check_state(&p), "waiting");
    let status = p.decide(true).await;
    assert_eq!(status, 412, "allow without the digits on screen is refused");
    assert_eq!(f.lock().unwrap().allows, 0);
    // "Don't allow" is always fine; here: the phone shows its nonce, the digits appear, allow works.
    f.lock().unwrap().revealed = true;
    p.poll_queue_once(Some(0), None).await;
    assert_eq!(check_state(&p), "ready");
    assert_eq!(p.decide(true).await, 200);
    assert_eq!(f.lock().unwrap().allows, 1);
}

#[tokio::test]
async fn a3_turned_off_on_this_computer_new_phones_come_in_whatever_the_service_says() {
    let f = Arc::new(Mutex::new(Fake {
        server_requires: true,
        ..Default::default()
    }));
    let p = pairing("a3", fake_service(f.clone())).await;
    assert_eq!(p.set_require_approval(false).await, 200);
    // The service goes back to saying "on" (or is told something else): this computer's off holds.
    f.lock().unwrap().server_requires = true;
    p.poll_queue_once(Some(0), None).await;
    assert!(
        f.lock().unwrap().allows >= 1,
        "the person turned it off here: allowed"
    );
    assert!(!p.state().require_approval);
}

#[tokio::test]
async fn a4_the_switch_is_kept_on_this_computer_across_restarts() {
    let f = Arc::new(Mutex::new(Fake {
        server_requires: true,
        ..Default::default()
    }));
    let url = fake_service(f.clone());
    let p = pairing("a4", url.clone()).await;
    assert_eq!(p.set_require_approval(false).await, 200);
    let dir = std::env::temp_dir().join(format!("pp-rs-approval-a4-{}", std::process::id()));
    let rec: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("pairing.json")).unwrap()).unwrap();
    assert_eq!(rec["requireApproval"], false, "kept locally: {rec}");
}
