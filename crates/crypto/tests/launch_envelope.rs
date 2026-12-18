//! Envelope and pairing-code edges not covered by vectors.rs / pairing_vectors.rs.

use pocketpane_crypto::pairing::{SafetyInput, commit_matches, phone_commit, safety_code};

fn input<'a>(n: &'a str) -> SafetyInput<'a> {
    SafetyInput {
        request_id: n,
        phone_sign_pub: "ps",
        phone_agree_pub: "pa",
        pc_sign_pub: "cs",
        pc_agree_pub: "ca",
        phone_nonce: "pn",
        pc_nonce: "cn",
    }
}

#[test]
fn the_check_code_is_always_six_digits_with_a_space() {
    let mut seen = std::collections::HashSet::new();
    for i in 0..2000 {
        let id = format!("r{i}");
        let c = safety_code(&input(&id));
        assert_eq!(c.len(), 7, "{c}");
        assert_eq!(&c[3..4], " ");
        assert!(c.chars().filter(|x| *x != ' ').all(|x| x.is_ascii_digit()));
        seen.insert(c[..1].to_string());
    }
    // Modulo 1 000 000 (not less): the first digit takes every value over many codes.
    assert_eq!(seen.len(), 10, "first digits seen: {seen:?}");
}

#[test]
fn every_field_changes_the_check_code() {
    let base = safety_code(&input("r1"));
    let mut k = input("r1");
    k.pc_nonce = "other";
    assert_ne!(safety_code(&k), base);
    let mut k = input("r1");
    k.phone_agree_pub = "other";
    assert_ne!(safety_code(&k), base);
    let mut k = input("r1");
    k.pc_sign_pub = "other";
    assert_ne!(safety_code(&k), base);
}

#[test]
fn the_commit_needs_a_16_byte_nonce() {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    for n in [15usize, 16, 17] {
        let nonce = b64.encode(vec![1u8; n]);
        let c = phone_commit("r", "s", "a", &nonce);
        assert_eq!(
            commit_matches("r", "s", "a", &nonce, Some(&c)),
            n == 16,
            "{n} bytes"
        );
    }
    let nonce = b64.encode([1u8; 16]);
    let c = phone_commit("r", "s", "a", &nonce);
    assert!(!commit_matches("r", "s", "a", &nonce, None));
    assert!(!commit_matches("r2", "s", "a", &nonce, Some(&c)));
    let mut bad = c.clone().into_bytes();
    bad[0] = if bad[0] == b'A' { b'B' } else { b'A' };
    assert!(!commit_matches(
        "r",
        "s",
        "a",
        &nonce,
        Some(std::str::from_utf8(&bad).unwrap())
    ));
    assert!(!commit_matches(
        "r",
        "s",
        "a",
        &nonce,
        Some(&c[..c.len() - 1])
    ));
}
