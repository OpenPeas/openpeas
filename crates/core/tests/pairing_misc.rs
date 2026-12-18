//! C9: the QR code (as the earlier Node version tested it) and the keychain.

use pocketpane_core::pairing::qr;

#[test]
fn k1_qr_like_the_node_test() {
    // The pairing payload is around version 14 at level M.
    let json = serde_json::json!({"v": 1, "s": "https://pp.example.com", "o": format!("o_{}", "a".repeat(24)), "d": format!("d_{}", "b".repeat(24)), "n": "Office MacBook Pro", "sk": "A".repeat(44), "ak": "B".repeat(44), "e": 1762400000});
    use base64::Engine;
    let payload = format!(
        "pp1:{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json.to_string())
    );
    let (version, m) = qr::modules(&payload).unwrap();
    assert!((12..=16).contains(&version), "version {version}");
    let n = m.len();
    assert_eq!(n, version * 4 + 17);
    for (r0, c0) in [(0, 0), (0, n - 7), (n - 7, 0)] {
        for i in 0..7 {
            assert!(
                m[r0][c0 + i] && m[r0 + 6][c0 + i] && m[r0 + i][c0],
                "finder pattern edge"
            );
        }
        assert!(m[r0 + 3][c0 + 3]);
        assert!(!m[r0 + 1][c0 + 1]);
    }
    #[allow(clippy::needless_range_loop)] // row 6 and column 6 side by side, as the standard reads
    for i in 8..n - 8 {
        assert_eq!(m[6][i], i % 2 == 0, "timing row");
        assert_eq!(m[i][6], i % 2 == 0, "timing column");
    }
    assert!(m[n - 8][8], "the fixed dark module");
    let svg = qr::svg(&payload).unwrap();
    assert!(svg.starts_with("<svg "), "{}", &svg[..40]);
    assert!(svg.contains("viewBox=\"0 0 "));
    assert!(qr::modules(&"x".repeat(3000)).is_err(), "too long");
}

/// Off the Mac the keychain test is listed as ignored, so the count shows it did not run; it runs
/// on the Mac (test-all.sh).
#[cfg(not(target_os = "macos"))]
#[test]
#[ignore = "the keychain is the Mac's: runs on the Mac"]
fn k2_keys_in_the_keychain() {}

#[cfg(target_os = "macos")]
#[test]
fn k2_keys_in_the_keychain() {
    use pocketpane_core::pairing::store::{Identity, Keychain, Keys};
    // A test item of its own, removed at the end; never the app's.
    let account = format!("c9-test-{}", std::process::id());
    let kc = Keychain::new("CouchShip-test", &account);
    assert!(kc.load().unwrap().is_none());
    let id = Identity::generate().unwrap();
    kc.save(&id).unwrap();
    let back = kc.load().unwrap().expect("saved");
    assert_eq!(
        (
            back.id.as_str(),
            back.sign_pub.as_str(),
            back.agree_pub.as_str()
        ),
        (id.id.as_str(), id.sign_pub.as_str(), id.agree_pub.as_str())
    );
    assert_eq!(
        (back.sign_priv, back.agree_priv),
        (id.sign_priv, id.agree_priv)
    );
    kc.forget().unwrap();
    assert!(kc.load().unwrap().is_none());
    kc.forget().unwrap();
}

/// B3: the official server is api.couchship.com.
#[test]
fn official_server_address() {
    assert_eq!(
        pocketpane_core::pairing::service::DEFAULT_SERVER,
        "https://api.couchship.com"
    );
}

/// B3 (backend report): `x-forwarded-proto` only for a plain-HTTP development service, never for
/// HTTPS (a reverse proxy appending to it makes the service answer 400).
#[test]
fn forwarded_proto_only_for_local_http() {
    use pocketpane_core::pairing::account::dev_proto_header;
    assert!(!dev_proto_header("https://api.couchship.com"));
    assert!(dev_proto_header("http://127.0.0.1:18080"));
}

/// B3 (backend report, BE-26): 429 with `Retry-After` gives how long to wait; without the header
/// 5 seconds; other answers none.
#[test]
fn retry_after_on_429() {
    use pocketpane_core::pairing::account::retry_after;
    use std::time::Duration;
    assert_eq!(retry_after(429, Some("7")), Some(Duration::from_secs(7)));
    assert_eq!(retry_after(429, None), Some(Duration::from_secs(5)));
    assert_eq!(retry_after(429, Some("junk")), Some(Duration::from_secs(5)));
    assert_eq!(retry_after(200, Some("7")), None);
}
