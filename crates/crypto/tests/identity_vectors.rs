//! Person ids, identity records, "which server I am on" and the version 2 envelope against the fixed
//! data the account service and the phone check too (`docs/protocol/vectors/identity-v1.json`).

use pocketpane_crypto::identity::*;
use pocketpane_crypto::people::*;
use serde_json::{Value, json};

fn vectors() -> Value {
    let path = format!(
        "{}/../../docs/protocol/vectors/identity-v1.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap()
}

fn k(v: &Value) -> [u8; 32] {
    key32(v.as_str().unwrap()).unwrap()
}

fn t(v: &Value) -> &str {
    v.as_str().unwrap()
}

#[test]
fn the_same_person_everywhere() {
    let v = vectors();
    let f = &v["first"];
    let made = create_with_nonce(
        &k(&f["sign_priv"]),
        t(&f["sign_pub"]),
        t(&f["created_at"]),
        &unb64(t(&f["nonce"])).unwrap(),
    );
    assert_eq!(made, v["records"][0]);
    assert_eq!(person_id_of(&made), v["person_id"]);
    assert!(is_person(t(&v["person_id"])) && !is_person("a_111111111111111111111111"));
    for (r, h) in v["records"]
        .as_array()
        .unwrap()
        .iter()
        .zip(v["hashes"].as_array().unwrap())
    {
        assert_eq!(record_hash(r), *h);
    }
    let id = verify_identity(&v["records"]).unwrap();
    assert_eq!(id.person_id, v["person_id"]);
    assert_eq!(json!(id.keys), v["keys"]);
    assert_eq!(json!(id.recovery_pub), v["recovery_pub"]);
    assert_eq!(json!(id.resets), v["resets"]);
    let h = &v["home"];
    assert_eq!(
        sign_home(
            t(&h["person_id"]),
            h["version"].as_i64().unwrap(),
            t(&h["server"]),
            t(&h["account_id"]),
            3,
            t(&h["issued_at"]),
            &k(&v["home_sign_priv"]),
        ),
        *h
    );
    assert!(verify_home(h, &id));
}

#[test]
fn records_left_out_swapped_or_signed_by_another_do_not_count() {
    let v = vectors();
    let r = v["records"].as_array().unwrap();
    let mut other = r[1].clone();
    other["recovery_pub"] = v["first"]["sign_pub"].clone();
    for bad in [
        json!([]),
        Value::Null,
        json!(r[1..]),
        json!([r[0], r[2]]),
        json!([r[0], other]),
    ] {
        assert_eq!(verify_identity(&bad), None);
    }
    let id = verify_identity(&v["records"]).unwrap();
    let mut h = v["home"].clone();
    h["server"] = json!("https://evil.example");
    assert!(!verify_home(&h, &id));
    // Their own keys (the recovery code's here) lead on; a reset by email asks a person.
    let carried = verify_identity(&json!(r[..3])).unwrap();
    assert!(carried.continues(t(&v["keys"][0])));
    assert!(!id.continues(t(&v["keys"][0])) && !id.continues(t(&v["keys"][2])));
    assert!(id.continues(t(&v["keys"][3])));
}

#[test]
fn addresses_of_servers() {
    for good in [
        "https://api.couchship.com",
        "https://chat.acme.com:8443",
        "http://127.0.0.1:8787",
    ] {
        assert!(is_server(good), "{good}");
    }
    for bad in [
        "http://chat.acme.com",
        "https://a/b",
        "https://",
        "https://a b",
        "https://A.com",
        "ftp://a.com",
        "",
    ] {
        assert!(!is_server(bad), "{bad}");
    }
}

#[test]
fn the_second_envelope_byte_for_byte() {
    let v = vectors();
    let x = &v["envelope"];
    let want: PeopleEnvelope = serde_json::from_value(x["envelope"].clone()).unwrap();
    assert_eq!(want.v, PEOPLE_V2);
    assert_eq!(device_key_id(&k(&x["from"]["sign_pub"])), want.from_device);
    assert_eq!(device_key_id(&k(&x["to"]["sign_pub"])), want.to_device);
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
            servers: Some((
                want.from_server.clone().unwrap(),
                want.to_server.clone().unwrap(),
            )),
        },
        t(&x["plain_json"]).as_bytes(),
        &DeviceSecrets {
            box_priv: k(&x["from"]["box_priv"]),
            sign_priv: k(&x["from"]["sign_priv"]),
        },
        &k(&x["to"]["box_pub"]),
        unb64(&want.nonce).unwrap().try_into().unwrap(),
    )
    .unwrap();
    assert_eq!(got, want);
    let open = |e: &PeopleEnvelope| {
        open_envelope(
            e,
            &k(&x["to"]["box_priv"]),
            &k(&x["from"]["box_pub"]),
            &k(&x["from"]["sign_pub"]),
        )
    };
    assert_eq!(
        open(&want).unwrap(),
        serde_json::from_str::<Value>(t(&x["plain_json"])).unwrap()
    );
    let mut moved = want.clone();
    moved.to_server = Some("https://evil.example".into());
    assert_eq!(open(&moved), Err(PeopleError::BadSig));
}
