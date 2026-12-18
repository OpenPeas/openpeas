//! C9: the QR payload against the phone's fixed data.

use pocketpane_protocol::pairing::*;
use serde_json::Value;

#[test]
fn q1_payload_like_the_phone() {
    let p = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/vectors/pairing-v3.json"
    );
    let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    let f = &v["payload"]["fields"];
    let s = |k: &str| f[k].as_str().unwrap().to_string();
    let p = Payload {
        server: s("s"),
        offer_id: s("o"),
        pc_id: s("d"),
        name: s("n"),
        sign_pub: s("sk"),
        agree_pub: s("ak"),
        expires_at: f["e"].as_u64().unwrap(),
    };
    let text = encode_payload(&p);
    assert_eq!(text, v["payload"]["text"].as_str().unwrap());
    assert_eq!(decode_payload(&text), Ok(p));
    assert!(decode_payload("pp2:xyz").is_err());
    assert!(decode_payload("pp1:!!!").is_err());
}

/// M-W2a-001: new codes start `cs1:` (the same content as `pp1:`), `pp1:` still reads for one
/// version, and the QR carries a link the phone's camera opens the app with:
/// `https://couchship.com/pair#cs1:…`.
#[test]
fn q2_cs1_prefix_old_prefix_still_read_and_the_link() {
    let p = Payload {
        server: "https://api.couchship.com".into(),
        offer_id: "po_1".into(),
        pc_id: "d_1".into(),
        name: "Mac".into(),
        sign_pub: "a".into(),
        agree_pub: "b".into(),
        expires_at: 1,
    };
    let text = encode_payload(&p);
    assert!(text.starts_with("cs1:"), "{text}");
    let old = text.replacen("cs1:", "pp1:", 1);
    assert_eq!(decode_payload(&old), Ok(p.clone()));
    assert_eq!(
        pair_link(&text),
        format!("https://couchship.com/pair#{text}")
    );
    assert_eq!(
        decode_payload(&pair_link(&text)),
        Ok(p),
        "a scanned link reads too"
    );
}
