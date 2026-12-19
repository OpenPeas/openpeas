//! B3: before this computer is in an account the core has no ledger yet, but the Mac UI must draw
//! the first-run screens (APD0～APD4). The setup socket serves the pairing state on the same
//! `run/ui.sock`: `screen` is the pairing screen, `setup` the pairing state, the pairing actions
//! work, the mini window is empty.

use pocketpane_core::pairing::service::{Claude, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use serde_json::{Value, json};
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

async fn http(sock: &Path, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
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
    let status: u16 = text.split(' ').nth(1).unwrap().parse().unwrap();
    let b = text.split("\r\n\r\n").nth(1).unwrap_or("");
    (status, serde_json::from_str(b).unwrap_or(Value::Null))
}

#[tokio::test]
async fn s1_first_run_screens_before_the_account() {
    let dir = std::env::temp_dir().join(format!("pp-uisetup-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("run")).unwrap();
    let store = Store::open(
        &dir.join("pairing"),
        Box::new(KeyFiles::new(&dir.join("pairing"))),
    )
    .unwrap();
    let p = Pairing::new(
        store,
        Options {
            default_server: Some("http://127.0.0.1:9".into()),
            computer_name: Some("Test Mac".into()),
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
    let sock = dir.join("run/ui.sock");
    let l = pocketpane_core::plugins::bind(&sock).unwrap();
    let h = tokio::spawn(pocketpane_core::ui::serve_setup(p.clone(), l));
    let (st, v) = http(&sock, "GET", "/v1/state", None).await;
    assert_eq!(st, 200);
    assert!(v["screen"].as_str().unwrap().starts_with("APD"), "{v}");
    assert_eq!(v["setup"]["computerName"], "Test Mac");
    assert_eq!(v["mini"]["cards"], json!([]));
    assert_eq!(v["badge"], 0);
    // A pairing action goes to the pairing service.
    let (_, r) = http(
        &sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "renameComputer", "name": "New name"})),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let (_, v) = http(&sock, "GET", "/v1/state", None).await;
    assert_eq!(v["setup"]["computerName"], "New name");
    let (_, r) = http(
        &sock,
        "POST",
        "/v1/action",
        Some(json!({"type": "answerCard", "card_id": "c"})),
    )
    .await;
    assert_eq!(r["error"], "not_paired");
    h.abort();
    let _ = std::fs::remove_dir_all(&dir);
}

/// A server whose `/v1/server-config` says the Mac app must be at least `min`.
fn config_server(min: &'static str) -> String {
    use std::io::{BufRead, BufReader, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            loop {
                let mut h = String::new();
                if r.read_line(&mut h).unwrap_or(0) == 0 || h.trim().is_empty() {
                    break;
                }
            }
            let body = format!(
                r#"{{"name":"Test server","login_methods":["email"],"downloads":{{}},"min_app_version":{{"ios":null,"android":null,"mac":"{min}"}}}}"#
            );
            let mut s = s;
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    url
}

/// B9: the server's `min_app_version.mac` above this app gives the `min_version`
/// banner (the UI's whole-window "update" page); at or below it, nothing.
#[tokio::test]
async fn s2_min_version_from_the_server() {
    for (min, want) in [("99.0.0", true), ("0.0.0", false)] {
        let dir = std::env::temp_dir().join(format!("pp-uisetup2-{}-{min}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("run")).unwrap();
        let store = Store::open(
            &dir.join("pairing"),
            Box::new(KeyFiles::new(&dir.join("pairing"))),
        )
        .unwrap();
        let p = Pairing::new(
            store,
            Options {
                default_server: Some(config_server(min)),
                computer_name: Some("Test".into()),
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
        p.load_server_info().await;
        let sock = dir.join("run/ui.sock");
        let l = pocketpane_core::plugins::bind(&sock).unwrap();
        let h = tokio::spawn(pocketpane_core::ui::serve_setup(p.clone(), l));
        let (_, v) = http(&sock, "GET", "/v1/state", None).await;
        let has = v["banners"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["kind"] == "min_version" && b["min"] == min);
        assert_eq!(has, want, "{min}: {v}");
        h.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A Claude Code older than 2.1.317 stops on APD0 like a missing one; "check again" after updating
/// goes on.
#[tokio::test]
async fn s3_too_old_claude_stops_on_apd0() {
    let dir = std::env::temp_dir().join(format!("pp-uisetup-old-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let store = Store::open(
        &dir.join("pairing"),
        Box::new(KeyFiles::new(&dir.join("pairing"))),
    )
    .unwrap();
    let p = Pairing::new(
        store,
        Options {
            default_server: Some("http://127.0.0.1:9".into()),
            computer_name: Some("Mac".into()),
            poll_wait_sec: 0,
            loops: false,
            allow_http: true,
            extra_headers: vec![],
        },
    );
    p.start(Claude {
        found: true,
        version: Some("2.1.316".into()),
    })
    .await;
    assert_eq!(p.state().screen, "APD0");
    p.recheck_claude(Claude {
        found: true,
        version: Some("2.0.900".into()),
    })
    .await;
    assert_eq!(p.state().screen, "APD0");
    p.recheck_claude(Claude {
        found: true,
        version: Some("2.1.317".into()),
    })
    .await;
    assert_ne!(p.state().screen, "APD0");
    assert!(
        Claude {
            found: true,
            version: Some("2.10.0".into())
        }
        .usable()
    );
    assert!(
        Claude {
            found: true,
            version: None
        }
        .usable(),
        "version unknown: let it through"
    );
    assert!(
        !Claude {
            found: false,
            version: None
        }
        .usable()
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A server whose `/v1/server-config` says `api_version`.
fn api_server(v: u32) -> String {
    use std::io::{BufRead, BufReader, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            loop {
                let mut h = String::new();
                if r.read_line(&mut h).unwrap_or(0) == 0 || h.trim().is_empty() {
                    break;
                }
            }
            let body = format!(
                r#"{{"name":"Old server","api_version":{v},"login_methods":["email"],"downloads":{{}}}}"#
            );
            let mut s = s;
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    url
}

/// A server below api_version 2 has no `POST /v1/push/event`: the computer does not call it (it
/// only tells locally).
#[tokio::test]
async fn s4_no_push_event_below_api_version_2() {
    for (v, supported) in [(1, false), (2, true)] {
        let dir = std::env::temp_dir().join(format!("pp-uisetup4-{}-{v}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::open(
            &dir.join("pairing"),
            Box::new(KeyFiles::new(&dir.join("pairing"))),
        )
        .unwrap();
        let p = Pairing::new(
            store,
            Options {
                default_server: Some(api_server(v)),
                computer_name: Some("Test".into()),
                poll_wait_sec: 0,
                loops: false,
                allow_http: true,
                extra_headers: vec![],
            },
        );
        p.load_server_info().await;
        assert_eq!(p.push_event_supported(), supported, "api_version {v}");
        if !supported {
            let e = p
                .push_event(json!({"kind": "quota_low"}))
                .await
                .unwrap_err();
            assert!(e.contains("api_version"), "{e}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// J30 s30, time and again red (2026-12-14): the core started again, a Mac (URLSession) or the
/// journey (Node's agent) reached `ui.sock` in the moment it still showed the first-run screens,
/// kept that connection, and was answered from it with those screens for good after the computer
/// was in the account: no `clone`, the clone never seemed to come back. When the first-run socket
/// goes, the connections it took go with it; the next request opens one to the full socket.
#[tokio::test]
async fn s9_a_kept_connection_does_not_outlive_the_first_run_screens() {
    let dir = std::env::temp_dir().join(format!("pp-uisetup-keep-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("run")).unwrap();
    let store = Store::open(
        &dir.join("pairing"),
        Box::new(KeyFiles::new(&dir.join("pairing"))),
    )
    .unwrap();
    let p = Pairing::new(
        store,
        Options {
            default_server: Some("http://127.0.0.1:9".into()),
            computer_name: Some("Test Mac".into()),
            poll_wait_sec: 0,
            loops: false,
            allow_http: true,
            extra_headers: vec![],
        },
    );
    let sock = dir.join("run/ui.sock");
    let l = pocketpane_core::plugins::bind(&sock).unwrap();
    let h = tokio::spawn(pocketpane_core::ui::serve_setup(p.clone(), l));
    let s = UnixStream::connect(&sock).await.unwrap();
    let (mut rd, mut wr) = s.into_split();
    let ask = "GET /v1/state HTTP/1.1\r\nHost: couchship\r\nConnection: keep-alive\r\n\r\n";
    // One whole answer off a kept connection: up to the end of its body.
    async fn answer(rd: &mut tokio::net::unix::OwnedReadHalf) -> Option<String> {
        let mut buf = vec![];
        let mut b = [0u8; 4096];
        loop {
            let n = tokio::time::timeout(
                pocketpane_core::ci_time::scaled(std::time::Duration::from_secs(3)),
                rd.read(&mut b),
            )
            .await
            .ok()?
            .ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&b[..n]);
            let t = String::from_utf8_lossy(&buf).into_owned();
            if let Some((head, body)) = t.split_once("\r\n\r\n") {
                let len: usize = head
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|v| v.trim().parse().unwrap_or(0))
                    })
                    .unwrap_or(0);
                if body.len() >= len {
                    return Some(t);
                }
            }
        }
    }
    wr.write_all(ask.as_bytes()).await.unwrap();
    let first = answer(&mut rd).await.expect("the first-run screens");
    assert!(first.starts_with("HTTP/1.1 200"), "{first}");
    // In the account now: the first-run socket is put away, as the daemon does.
    h.abort();
    let _ = h.await;
    let _ = wr.write_all(ask.as_bytes()).await;
    let again = answer(&mut rd).await;
    assert!(
        again.is_none(),
        "the old connection still answers with the first-run screens: {again:?}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
