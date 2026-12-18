//! The people envelopes, device lists, join code and claim ref against the fixed data the testbed
//! checks too (`docs/protocol/vectors/people-envelope-v1.json`, written from
//! `tests/e2e/lib/people-crypto.ts`): sealing gives the same bytes, opening gives the same JSON,
//! and the refusals are the same.

use pocketpane_crypto::people::*;
use serde_json::Value;

fn vectors() -> Value {
    let path = format!(
        "{}/../../docs/protocol/vectors/people-envelope-v1.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap()
}

fn k(v: &Value) -> [u8; 32] {
    key32(v.as_str().unwrap()).unwrap()
}

fn device<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["devices"]
        .as_object()
        .unwrap()
        .values()
        .find(|d| d["device_id"] == id)
        .unwrap()
}

#[test]
fn keys_and_key_ids_match() {
    let v = vectors();
    for d in v["devices"].as_object().unwrap().values() {
        assert_eq!(b64(&box_public(&k(&d["box_priv"]))), d["box_pub"]);
        assert_eq!(b64(&sign_public(&k(&d["sign_priv"]))), d["sign_pub"]);
        assert_eq!(key_id(&k(&d["box_pub"])), d["key_id"]);
    }
}

#[test]
fn sealing_gives_the_same_bytes_and_opening_the_same_json() {
    let v = vectors();
    for e in v["envelopes"].as_array().unwrap() {
        let want: PeopleEnvelope = serde_json::from_value(e["envelope"].clone()).unwrap();
        let from = device(&v, e["from"].as_str().unwrap());
        let to = device(&v, e["to"].as_str().unwrap());
        let nonce: [u8; 12] = unb64(&want.nonce).unwrap().try_into().unwrap();
        let got = seal_envelope_with_nonce(
            SealHead {
                msg_id: want.msg_id.clone(),
                kind: want.kind.clone(),
                from_account: want.from_account.clone(),
                from_device: want.from_device.clone(),
                to_account: want.to_account.clone(),
                to_device: want.to_device.clone(),
                sent_at: want.sent_at.clone(),
                dev_seq: want.dev_seq,
                servers: None,
            },
            e["plain_json"].as_str().unwrap().as_bytes(),
            &DeviceSecrets {
                box_priv: k(&from["box_priv"]),
                sign_priv: k(&from["sign_priv"]),
            },
            &k(&to["box_pub"]),
            nonce,
        )
        .unwrap();
        assert_eq!(got, want, "{}", e["name"]);
        let plain = open_envelope(
            &want,
            &k(&to["box_priv"]),
            &k(&from["box_pub"]),
            &k(&from["sign_pub"]),
        )
        .unwrap();
        let expect: Value = serde_json::from_str(e["plain_json"].as_str().unwrap()).unwrap();
        assert_eq!(plain, expect, "{}", e["name"]);
    }
}

#[test]
fn the_refusals_are_the_testbeds() {
    let v = vectors();
    for r in v["refuse"].as_array().unwrap() {
        let env: PeopleEnvelope = serde_json::from_value(r["envelope"].clone()).unwrap();
        let from = device(&v, r["from"].as_str().unwrap());
        let to = device(&v, r["to"].as_str().unwrap());
        let err = open_envelope(
            &env,
            &k(&to["box_priv"]),
            &k(&from["box_pub"]),
            &k(&from["sign_pub"]),
        )
        .unwrap_err();
        assert_eq!(err.code(), r["code"], "{}", r["name"]);
    }
}

#[test]
fn the_device_list_signs_and_checks_the_same() {
    let v = vectors();
    let dl = &v["device_list"];
    let signed = &dl["signed"];
    let mut unsigned = signed.clone();
    unsigned.as_object_mut().unwrap().remove("sig");
    assert_eq!(canonical(&unsigned), dl["canonical"].as_str().unwrap());
    assert_eq!(
        &sign_device_list(unsigned, &k(&dl["account_sign_priv"])),
        signed
    );
    let account = v["accounts"]["alice"].as_str().unwrap();
    let pin = verify_device_list(signed, account, None, dl["account_fpr"].as_str()).unwrap();
    assert!(pin.verified);
    assert_eq!(pin.version, 3);
    // An older version, another account key, a wrong signature, another account, a bad fingerprint.
    let older = Pin {
        version: 4,
        ..pin.clone()
    };
    assert_eq!(
        verify_device_list(signed, account, Some(&older), None),
        Err(ListRefused::Rollback)
    );
    let other = Pin {
        account_sign_pub: b64(&[7u8; 32]),
        ..pin.clone()
    };
    assert_eq!(
        verify_device_list(signed, account, Some(&other), None),
        Err(ListRefused::KeyChanged)
    );
    let mut bumped = signed.clone();
    bumped["version"] = 9.into();
    assert_eq!(
        verify_device_list(&bumped, account, None, None),
        Err(ListRefused::BadSig)
    );
    assert_eq!(
        verify_device_list(signed, "a_000000000000000000000000", None, None),
        Err(ListRefused::WrongAccount)
    );
    assert_eq!(
        verify_device_list(signed, account, None, Some("00")),
        Err(ListRefused::FprMismatch)
    );
}

#[test]
fn join_code_and_claim_ref_match() {
    let v = vectors();
    let j = &v["join"];
    let b = |x: &Value| unb64(x.as_str().unwrap()).unwrap();
    assert_eq!(join_commit(&b(&j["nonce_b"])), j["commit"]);
    assert_eq!(
        join_code(
            &b(&j["box_pub"]),
            &b(&j["sign_pub"]),
            &b(&j["nonce_a"]),
            &b(&j["nonce_b"])
        ),
        j["code"]
    );
    let a = &v["ask_ref"];
    assert_eq!(
        ask_ref(&k(&a["claim_hmac"]), a["ask_id"].as_str().unwrap()),
        a["ask_ref"]
    );
}

/// The profile vectors M1 wrote (`people-profile-v1.json`): the computer opens them too, and a
/// changed account or version does not open.
#[test]
fn profiles_open_as_the_phone_sealed_them() {
    let path = format!(
        "{}/../../docs/protocol/vectors/people-profile-v1.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let key = k(&v["profile_aes"]);
    let account = v["account_id"].as_str().unwrap();
    for c in v["cases"].as_array().unwrap() {
        let ver = c["version"].as_i64().unwrap();
        let ct = c["ciphertext"].as_str().unwrap();
        assert_eq!(
            open_profile(&key, account, ver, ct).as_ref(),
            Some(&c["plaintext"])
        );
        assert!(open_profile(&key, account, ver + 1, ct).is_none());
        assert!(open_profile(&key, "a_000000000000000000000000", ver, ct).is_none());
    }
    let sealed = seal_profile(&key, account, 2, &serde_json::json!({"name": "Li Qin"})).unwrap();
    assert_eq!(
        open_profile(&key, account, 2, &sealed).unwrap()["name"],
        "Li Qin"
    );
}

/// The account service's `canonical()` is JavaScript's `JSON.stringify` with sorted keys.
#[test]
fn canonical_writes_strings_as_javascript_does() {
    let v = serde_json::json!({"b": "a\"b\\c\n\u{1}é🌱", "a": [1, 2.0, true, null], "c": {"z": 1, "y": -3}});
    assert_eq!(
        canonical(&v),
        r#"{"a":[1,2,true,null],"b":"a\"b\\c\n\u0001é🌱","c":{"y":-3,"z":1}}"#
    );
}

#[test]
fn hmac_is_rfc4231() {
    // RFC 4231 test case 2.
    assert_eq!(
        hex(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}
