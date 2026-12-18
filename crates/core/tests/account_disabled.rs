//! APDB1: the account this computer is in is disabled by an admin. The service answers 403
//! `account_disabled`; the computer says so and keeps its device, phones and keys, unlike 403
//! `forbidden` (this device removed, APDM6). A fake account service on a local port answers the
//! challenge and the token.

use pocketpane_core::pairing::service::{Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

/// Serves until the test ends; `mode` picks the token's answer.
fn fake_service(mode: Arc<Mutex<&'static str>>) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            r.read_line(&mut line).unwrap();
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
            let m = *mode.lock().unwrap();
            let (status, out) = if path.ends_with("/challenge") {
                (200, r#"{"nonce":"n1"}"#.to_string())
            } else if path.ends_with("/token") {
                match m {
                    "disabled" => (403, r#"{"error":{"code":"account_disabled","message":"x","request_id":"r"}}"#.into()),
                    "removed" => (403, r#"{"error":{"code":"forbidden","message":"this device was removed from the account","request_id":"r"}}"#.into()),
                    _ => (200, r#"{"mqtt_username":"u","mqtt_password":"p","expires_at":"2099-01-01T00:00:00Z","refresh_after":"2098-01-01T00:00:00Z"}"#.into()),
                }
            } else {
                (404, "{}".into())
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

#[tokio::test]
async fn d1_disabled_keeps_everything_and_clears_when_enabled_again() {
    let mode = Arc::new(Mutex::new("disabled"));
    let url = fake_service(mode.clone());
    let dir = std::env::temp_dir().join(format!("pp-rs-apdb1-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    let id = store.create_identity().unwrap();
    store.update(|r| r.linked = Some(true)).unwrap();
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
    let check = || Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();

    // Disabled: an error, the line on, the keys kept, not the "removed" screen.
    let e = p.relay_credentials().await.unwrap_err();
    assert!(e.contains("account_disabled"), "{e}");
    assert!(p.state().account_disabled);
    assert_ne!(p.state().screen, "APDM6");
    assert_eq!(check().identity().map(|i| i.id), Some(id.id.clone()));
    assert_eq!(check().read().linked, Some(true));

    // Enabled again: credentials come, the line goes, still the same device.
    *mode.lock().unwrap() = "ok";
    let c = p.relay_credentials().await.unwrap();
    assert_eq!(c["username"], "u");
    assert!(!p.state().account_disabled);
    assert_eq!(check().identity().map(|i| i.id), Some(id.id.clone()));

    // Removed from the account (403 forbidden) still throws the identity away, as before.
    *mode.lock().unwrap() = "removed";
    assert!(p.relay_credentials().await.is_err());
    assert_eq!(p.state().screen, "APDM6");
    assert!(!p.state().account_disabled);
    assert!(check().identity().is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

/// B3: a long poll answered 429 `Retry-After: 7` leaves a 7 s pause for the loop, not an
/// immediate retry.
#[tokio::test]
async fn d3_long_poll_429_waits_retry_after() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            r.read_line(&mut line).unwrap();
            let path = line.split(' ').nth(1).unwrap_or("").to_string();
            loop {
                let mut h = String::new();
                r.read_line(&mut h).unwrap();
                if h.trim().is_empty() {
                    break;
                }
            }
            let (status, extra, out) = if path.ends_with("/challenge") {
                (200, "", r#"{"nonce":"n1"}"#)
            } else {
                (
                    429,
                    "Retry-After: 7\r\n",
                    r#"{"error":{"code":"rate_limited","message":"x","request_id":"r"}}"#,
                )
            };
            let mut s = s;
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{out}",
                out.len()
            );
        }
    });
    let dir = std::env::temp_dir().join(format!("pp-rs-429-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    store.create_identity().unwrap();
    store.update(|r| r.linked = Some(true)).unwrap();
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
    // Back home (linked, with an identity): the long polls run there.
    p.start(pocketpane_core::pairing::service::Claude {
        found: true,
        version: None,
    })
    .await;
    p.poll_notices_once(Some(0)).await;
    assert_eq!(p.backoff(), Some(std::time::Duration::from_secs(7)));
    p.poll_queue_once(Some(0), None).await;
    assert_eq!(p.backoff(), Some(std::time::Duration::from_secs(7)));
    let _ = std::fs::remove_dir_all(&dir);
}
