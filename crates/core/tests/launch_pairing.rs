//! The computer's half of the 6-digit check and the server address check, as Rust functions. The
//! rest of the Rust pairing service is tested through apps/desktop/core with PP_TEST_PAIRING=rust,
//! which cargo (and CI) never runs; mutation checks showed these three branches had no cargo test
//! at all.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_core::pairing::service::{AccessRequest, check_for, normalize_server};
use pocketpane_core::pairing::store::Identity;
use pocketpane_crypto::pairing::{SafetyInput, phone_commit, safety_code};
use std::collections::BTreeMap;

const PN: &str = "AQEBAQEBAQEBAQEBAQEBAQ=="; // 16 bytes
const CN: &str = "AgICAgICAgICAgICAgICAg==";

fn req(origin: &str) -> AccessRequest {
    let mut r: AccessRequest = serde_json::from_value(serde_json::json!({
        "request_id": "ar_1", "origin": origin, "phone_device_id": "d_phone",
        "phone_sign_public_key": "c2lnbg==", "phone_agree_public_key": "YWdyZWU=",
    }))
    .unwrap();
    r.phone_commit = Some(phone_commit("ar_1", "c2lnbg==", "YWdyZWU=", PN));
    r.pc_nonce = Some(CN.into());
    r.phone_nonce = Some(PN.into());
    r
}

fn nonces() -> BTreeMap<String, String> {
    BTreeMap::from([("ar_1".to_string(), CN.to_string())])
}

#[test]
fn lpa1_all_three_steps_right_gives_the_same_digits_as_the_phone() {
    let me = Identity::generate().unwrap();
    let c = check_for(&req("phone_join"), Some(&me), &nonces());
    assert_eq!(c.state, "ready");
    let want = safety_code(&SafetyInput {
        request_id: "ar_1",
        phone_sign_pub: "c2lnbg==",
        phone_agree_pub: "YWdyZWU=",
        pc_sign_pub: &me.sign_pub,
        pc_agree_pub: &me.agree_pub,
        phone_nonce: PN,
        pc_nonce: CN,
    });
    assert_eq!(c.code.as_deref(), Some(want.as_str()));
    assert_eq!(
        check_for(&req("reopen"), Some(&me), &nonces()).state,
        "ready",
        "reopen is checked too"
    );
}

#[test]
fn lpa2_anything_off_is_a_mismatch_never_digits() {
    let me = Identity::generate().unwrap();
    // The phone's lock value does not match what it showed.
    let mut r = req("phone_join");
    r.phone_commit = Some(phone_commit("ar_1", "c2lnbg==", "YWdyZWU=", CN));
    assert_eq!(check_for(&r, Some(&me), &nonces()).state, "mismatch");
    // The server swapped the phone's key after it locked.
    let mut r = req("phone_join");
    r.phone_agree_public_key = STANDARD.encode(b"other");
    assert_eq!(check_for(&r, Some(&me), &nonces()).state, "mismatch");
    // The computer nonce in the request is not the one kept here.
    let mut r = req("phone_join");
    r.pc_nonce = Some(PN.into());
    assert_eq!(check_for(&r, Some(&me), &nonces()).state, "mismatch");
    // None kept here for this request.
    assert_eq!(
        check_for(&req("phone_join"), Some(&me), &BTreeMap::new()).state,
        "mismatch"
    );
    // No lock value.
    let mut r = req("phone_join");
    r.phone_commit = None;
    assert_eq!(check_for(&r, Some(&me), &nonces()).state, "mismatch");
}

#[test]
fn lpa3_waiting_and_not_checked() {
    let me = Identity::generate().unwrap();
    let mut r = req("phone_join");
    r.phone_nonce = None;
    let c = check_for(&r, Some(&me), &nonces());
    assert_eq!((c.state.as_str(), c.code), ("waiting", None));
    assert_eq!(
        check_for(&req("pc_join"), Some(&me), &nonces()).state,
        "none"
    );
    assert_eq!(check_for(&req("phone_join"), None, &nonces()).state, "none");
}

#[test]
fn lpa4_the_server_address_is_https_unless_local_tests_ask() {
    assert_eq!(
        normalize_server("api.couchship.com", false).as_deref(),
        Some("https://api.couchship.com")
    );
    assert_eq!(
        normalize_server(" HTTPS://API.CouchShip.com/x?y ", false).as_deref(),
        Some("https://api.couchship.com")
    );
    assert_eq!(
        normalize_server("http://127.0.0.1:8080", false),
        None,
        "plain http only for local tests"
    );
    assert_eq!(
        normalize_server("http://127.0.0.1:8080", true).as_deref(),
        Some("http://127.0.0.1:8080")
    );
    for bad in [
        "",
        "   ",
        "ftp://x",
        "https://",
        "https://a b",
        "https://user@evil.com",
        "javascript://x",
    ] {
        assert_eq!(normalize_server(bad, false), None, "{bad:?}");
        assert_eq!(normalize_server(bad, true), None, "{bad:?}");
    }
}
