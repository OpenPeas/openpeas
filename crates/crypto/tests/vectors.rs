//! The fixed vectors both ends are tested against (docs/protocol/vectors/envelope-v1.json).
//! The phone made them; the desktop must open every one, and sealing the same bytes with the
//! same nonce must give the very same envelope, so what the desktop seals opens on the phone.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pocketpane_crypto::*;
use serde_json::Value;

fn vectors() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/vectors/envelope-v1.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn key(v: &Value) -> [u8; 32] {
    STANDARD
        .decode(v.as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

/// Both devices of the vectors, as (me, peer) for a message from `from`.
fn sides(v: &Value, from: &str) -> (Me, Peer, Me, Peer) {
    let dev = |d: &Value| {
        (
            d["id"].as_str().unwrap().to_string(),
            key(&d["agree_priv"]),
            key(&d["agree_pub"]),
        )
    };
    let (pid, ppriv, ppub) = dev(&v["phone"]);
    let (cid, cpriv, cpub) = dev(&v["pc"]);
    let phone = (
        Me {
            id: pid.clone(),
            agree_priv: ppriv,
        },
        Peer {
            id: pid,
            agree_pub: ppub,
        },
    );
    let pc = (
        Me {
            id: cid.clone(),
            agree_priv: cpriv,
        },
        Peer {
            id: cid.clone(),
            agree_pub: cpub,
        },
    );
    if from == cid {
        (pc.0, phone.1, phone.0, pc.1)
    } else {
        (phone.0, pc.1, pc.0, phone.1)
    }
}

#[test]
fn public_keys_and_key_ids_match() {
    let v = vectors();
    for d in ["phone", "pc"] {
        assert_eq!(
            agree_public(&key(&v[d]["agree_priv"])),
            key(&v[d]["agree_pub"]),
            "{d} public key"
        );
        assert_eq!(
            key_id(&key(&v[d]["agree_pub"])),
            v[d]["key_id"].as_str().unwrap(),
            "{d} key_id"
        );
    }
}

#[test]
fn opens_every_case_and_reseals_byte_for_byte() {
    let v = vectors();
    let cases = v["cases"].as_array().unwrap();
    assert!(cases.len() >= 2, "both directions are covered");
    for c in cases {
        let name = c["name"].as_str().unwrap();
        let raw = c["envelope"].to_string();
        let env = parse_envelope(&raw).unwrap();
        let (sender, receiver_peer, receiver, sender_peer) = sides(&v, &env.from);
        // The receiver opens it, and gets the plaintext of the vector.
        let pt = open(&receiver, &sender_peer, &env).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(
            serde_json::from_slice::<Value>(&pt).unwrap(),
            c["plaintext"],
            "{name}: plaintext"
        );
        // The sender, sealing those bytes again with that nonce, makes the identical envelope.
        let nonce: [u8; 12] = STANDARD.decode(&env.nonce).unwrap().try_into().unwrap();
        let head = Head {
            msg_id: env.msg_id.clone(),
            sent_at: env.sent_at,
            expires_at: env.expires_at,
        };
        let again = seal_with_nonce(&sender, &receiver_peer, head, &pt, nonce).unwrap();
        assert_eq!(again, env, "{name}: resealed envelope");
    }
}

#[test]
fn any_change_to_the_head_or_body_is_refused() {
    let v = vectors();
    let c = &v["cases"][0];
    let env = parse_envelope(&c["envelope"].to_string()).unwrap();
    let (_, _, receiver, sender_peer) = sides(&v, &env.from);
    let refused = |e: &Envelope| open(&receiver, &sender_peer, e).unwrap_err();
    let mut e = env.clone();
    e.msg_id = "x".into();
    assert_eq!(refused(&e), WireError::DecryptFailed);
    let mut e = env.clone();
    e.sent_at += 1;
    assert_eq!(refused(&e), WireError::DecryptFailed);
    let mut e = env.clone();
    e.expires_at += 1;
    assert_eq!(refused(&e), WireError::DecryptFailed);
    let mut e = env.clone();
    let mut body = STANDARD.decode(&e.body).unwrap();
    body[0] ^= 1;
    e.body = STANDARD.encode(body);
    assert_eq!(refused(&e), WireError::DecryptFailed);
    let mut e = env.clone();
    e.to = "d_other".into();
    assert_eq!(refused(&e), WireError::NotForMe);
    let mut e = env.clone();
    e.from = "d_other".into();
    assert_eq!(refused(&e), WireError::WrongSender);
    let mut e = env.clone();
    e.key_id = "AAAAAAAAAAAA".into();
    assert_eq!(refused(&e), WireError::UnknownKey);
}

#[test]
fn bad_input_gets_the_phones_codes() {
    assert_eq!(parse_envelope("not json").unwrap_err().code(), "bad_json");
    assert_eq!(
        parse_envelope(r#"{"v":2}"#).unwrap_err().code(),
        "bad_envelope"
    );
    assert_eq!(
        parse_envelope(r#"{"v":1,"msg_id":"m"}"#)
            .unwrap_err()
            .code(),
        "bad_envelope"
    );
    let v = vectors();
    let mut e = v["cases"][0]["envelope"].clone();
    e["v"] = 2.into();
    assert_eq!(
        parse_envelope(&e.to_string()).unwrap_err().code(),
        "bad_envelope"
    );
}

#[test]
fn a_fresh_seal_opens_and_two_seals_differ() {
    let me = Me {
        id: "d_pc".into(),
        agree_priv: new_agree_priv().unwrap(),
    };
    let other = Me {
        id: "d_phone".into(),
        agree_priv: new_agree_priv().unwrap(),
    };
    let to = Peer {
        id: other.id.clone(),
        agree_pub: other.agree_pub(),
    };
    let from = Peer {
        id: me.id.clone(),
        agree_pub: me.agree_pub(),
    };
    let head = || Head {
        msg_id: new_msg_id().unwrap(),
        sent_at: 1,
        expires_at: 2,
    };
    let a = seal(&me, &to, head(), r#"{"type":"x","text":"你好"}"#.as_bytes()).unwrap(); // zh-ok
    let b = seal(&me, &to, head(), r#"{"type":"x","text":"你好"}"#.as_bytes()).unwrap(); // zh-ok
    assert_ne!(a.nonce, b.nonce);
    assert_ne!(a.msg_id, b.msg_id);
    assert_eq!(open_json(&other, &from, &a).unwrap()["text"], "你好"); // zh-ok
    // The two directions use different keys.
    assert_ne!(
        session_key(&me.agree_priv, &to.agree_pub, "d_pc", "d_phone").unwrap(),
        session_key(&me.agree_priv, &to.agree_pub, "d_phone", "d_pc").unwrap()
    );
}

#[test]
fn a_low_order_peer_key_is_refused() {
    let me = Me {
        id: "d_pc".into(),
        agree_priv: new_agree_priv().unwrap(),
    };
    let zero = Peer {
        id: "d_phone".into(),
        agree_pub: [0u8; 32],
    };
    let head = Head {
        msg_id: "m".into(),
        sent_at: 1,
        expires_at: 2,
    };
    assert_eq!(
        seal(&me, &zero, head, b"{}").unwrap_err(),
        WireError::BadPeerKey
    );
}
