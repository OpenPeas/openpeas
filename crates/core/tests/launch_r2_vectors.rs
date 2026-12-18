//! The fixed test data the core is checked against — the agreement public keys in pairing-v3.json
//! follow from their private keys, blob-part-v1.json's size is its parts', and rules-v1.json still
//! holds its 159 cases (an emptied file would let `rules.rs › every_vector_gets_its_decision` pass
//! with nothing checked).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;

fn vector(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/protocol/vectors")
        .join(name);
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn b64_32(v: &Value) -> [u8; 32] {
    STANDARD
        .decode(v.as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

/// `agreePub` is X25519 of `agreePriv`, for the computer and the phone.
#[test]
fn lr2v1_pairing_v3_agree_pub_follows_from_agree_priv() {
    let v = vector("pairing-v3.json");
    for side in ["pc", "phone"] {
        let k = &v[side];
        let got = pocketpane_crypto::agree_public(&b64_32(&k["agreePriv"]));
        assert_eq!(got, b64_32(&k["agreePub"]), "{side}");
    }
}

/// The parts' plain text adds up to `size` (48) and to `sha256`. The two parts are for the sealing
/// (a part per index); they are not what the protocol asks of a real file (`parts` = `size` in
/// 1 MB blocks would be 1), so `inbox::check` would refuse it as an Incoming.
#[test]
fn lr2v2_blob_part_v1_size_is_its_parts() {
    let v = vector("blob-part-v1.json");
    assert_eq!(v["size"], 48);
    let parts = v["parts"].as_array().unwrap();
    assert_eq!(parts.len(), 2);
    let mut all = vec![];
    for (i, p) in parts.iter().enumerate() {
        assert_eq!(p["index"], i);
        all.extend(STANDARD.decode(p["plain_b64"].as_str().unwrap()).unwrap());
    }
    assert_eq!(all.len(), 48);
    let hex: String = Sha256::digest(&all)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(v["sha256"], hex);
}

/// 159 cases, each with its decision.
#[test]
fn lr2v3_rules_v1_still_has_its_159_cases() {
    let v = vector("rules-v1.json");
    let cases = v["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 159);
    assert!(
        cases
            .iter()
            .all(|c| c.is_object() && !c.as_object().unwrap().is_empty()),
        "an empty case"
    );
}
