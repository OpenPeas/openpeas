//! C9: pairing's signatures, check digits and lock value against the fixed data the phone wrote
//! (docs/protocol/vectors/pairing-v3.json, apps/mobile/scripts/make-pairing-vectors.ts); the
//! Node desktop computes the same (checked when the data was made).

use pocketpane_crypto::pairing::*;
use serde_json::Value;

fn vectors() -> Value {
    let p = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/vectors/pairing-v3.json"
    );
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}
fn priv32(b64: &str) -> [u8; 32] {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .unwrap()
        .try_into()
        .unwrap()
}

#[test]
fn p1_signatures_byte_for_byte() {
    let v = vectors();
    for case in v["signed"].as_array().unwrap() {
        let dev = if s(case, "by") == s(&v["pc"], "id") {
            &v["pc"]
        } else {
            &v["phone"]
        };
        let key = priv32(s(dev, "signPriv"));
        assert_eq!(sign_public(&key), s(dev, "signPub"));
        let msg = s(case, "message");
        assert_eq!(sign(&key, msg), s(case, "signature"), "{}", s(case, "name"));
        assert!(verify(s(dev, "signPub"), msg, s(case, "signature")));
        // Tampered, wrong key, garbage: refused, never an error.
        assert!(!verify(
            s(dev, "signPub"),
            &format!("{msg}x"),
            s(case, "signature")
        ));
        let other = if dev == &v["pc"] {
            &v["phone"]
        } else {
            &v["pc"]
        };
        assert!(!verify(s(other, "signPub"), msg, s(case, "signature")));
        assert!(!verify("not base64!", msg, s(case, "signature")));
        assert!(!verify(s(dev, "signPub"), msg, "AAAA"));
    }
}

#[test]
fn p2_the_messages_signed() {
    let v = vectors();
    let (pc, phone) = (&v["pc"], &v["phone"]);
    let c = &v["check"];
    let msgs: Vec<&str> = v["signed"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| s(x, "message"))
        .collect();
    assert_eq!(
        action_message(
            s(pc, "id"),
            "n_5f4e3d2c1b0a",
            "GET",
            "/v1/access-requests?wait=25&since=3"
        ),
        msgs[0],
        "the query is not signed"
    );
    assert_eq!(challenge_message(s(pc, "id"), "n_5f4e3d2c1b0a"), msgs[1]);
    assert_eq!(
        pc_allow_message(
            s(c, "request_id"),
            s(pc, "id"),
            s(phone, "id"),
            s(phone, "signPub"),
            s(phone, "agreePub")
        ),
        msgs[2]
    );
    assert_eq!(
        action_message(
            s(phone, "id"),
            "n_5f4e3d2c1b0a",
            "post",
            "/v1/access-requests"
        ),
        msgs[3],
        "the method in capitals"
    );
}

#[test]
fn p3_lock_value_and_check_digits() {
    let v = vectors();
    let (pc, phone, c) = (&v["pc"], &v["phone"], &v["check"]);
    let commit = phone_commit(
        s(c, "request_id"),
        s(phone, "signPub"),
        s(phone, "agreePub"),
        s(c, "phone_nonce"),
    );
    assert_eq!(commit, s(c, "phone_commit"));
    assert!(commit_matches(
        s(c, "request_id"),
        s(phone, "signPub"),
        s(phone, "agreePub"),
        s(c, "phone_nonce"),
        Some(&commit)
    ));
    // A nonce that is not 16 bytes, another nonce, no commit: no match.
    assert!(!commit_matches(
        s(c, "request_id"),
        s(phone, "signPub"),
        s(phone, "agreePub"),
        "AAAA",
        Some(&commit)
    ));
    assert!(!commit_matches(
        s(c, "request_id"),
        s(phone, "signPub"),
        s(phone, "agreePub"),
        s(c, "pc_nonce"),
        Some(&commit)
    ));
    assert!(!commit_matches(
        s(c, "request_id"),
        s(phone, "signPub"),
        s(phone, "agreePub"),
        s(c, "phone_nonce"),
        None
    ));
    let code = safety_code(&SafetyInput {
        request_id: s(c, "request_id"),
        phone_sign_pub: s(phone, "signPub"),
        phone_agree_pub: s(phone, "agreePub"),
        pc_sign_pub: s(pc, "signPub"),
        pc_agree_pub: s(pc, "agreePub"),
        phone_nonce: s(c, "phone_nonce"),
        pc_nonce: s(c, "pc_nonce"),
    });
    assert_eq!(code, s(c, "safety_code"));
    assert!(code.len() == 7 && code.as_bytes()[3] == b' ');
    // Fresh nonces: 16 bytes, base64, different each time.
    let (a, b) = (new_nonce().unwrap(), new_nonce().unwrap());
    assert_ne!(a, b);
    assert_eq!(a.len(), 24);
}

#[test]
fn p4_new_keys_sign_and_verify() {
    let k = new_sign_key().unwrap();
    let sig = sign(&k, "hello");
    assert!(verify(&sign_public(&k), "hello", &sig));
    assert_ne!(new_sign_key().unwrap(), k);
}

#[test]
fn p5_known_answers_from_python_and_the_backend() {
    use base64::Engine;
    let b = |v: Vec<u8>| base64::engine::general_purpose::STANDARD.encode(v);
    // Computed independently in Python (the Node test's vector).
    let k = SafetyInput {
        request_id: "ar_0123456789abcdef01234567",
        phone_sign_pub: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
        phone_agree_pub: "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=",
        pc_sign_pub: "QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8=",
        pc_agree_pub: "YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8=",
        phone_nonce: "gIGCg4SFhoeIiYqLjI2Ojw==",
        pc_nonce: "kJGSk5SVlpeYmZqbnJ2enw==",
    };
    assert_eq!(
        phone_commit(
            k.request_id,
            k.phone_sign_pub,
            k.phone_agree_pub,
            k.phone_nonce
        ),
        "l2rLE0YAHtgKsFpc+i5JbW6nRmZgfX1J6YmUk1jQlHs="
    );
    assert_eq!(safety_code(&k), "508 546");
    // The backend's known answer (services/account/results/pairing-v3.md): keys of 32 × 0x01..0x04.
    let (s1, s2, s3, s4) = (
        b(vec![1; 32]),
        b(vec![2; 32]),
        b(vec![3; 32]),
        b(vec![4; 32]),
    );
    let (np, nc) = (b((0..16).collect()), b((16..32).collect()));
    assert_eq!(
        phone_commit("ar_0123456789abcdef01234567", &s1, &s2, &np),
        "HS9AKMRA/DJ3A0M/Fj84Y6XbDNTI/Qqs28vEGQzG7kY="
    );
    let code = safety_code(&SafetyInput {
        request_id: "ar_0123456789abcdef01234567",
        phone_sign_pub: &s1,
        phone_agree_pub: &s2,
        pc_sign_pub: &s3,
        pc_agree_pub: &s4,
        phone_nonce: &np,
        pc_nonce: &nc,
    });
    assert_eq!(code, "026 688", "zero-padded");
}
