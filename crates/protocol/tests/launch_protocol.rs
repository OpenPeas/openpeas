//! Reading edges of the phone's messages and the pairing code that sync_samples.rs /
//! pairing_payload.rs do not pin down.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use pocketpane_protocol::pairing::decode_payload;
use pocketpane_protocol::sync::{FromPhone, ReadError, Task, ToPhone};
use serde_json::json;

fn say(input: serde_json::Value) -> bool {
    let mut v = json!({ "type": "task.say", "schema": 1, "task_id": "t_1", "text": "hi" });
    if !input.is_null() {
        v["input"] = input;
    }
    match FromPhone::read(v).unwrap() {
        FromPhone::TaskSay { voice, .. } => voice,
        other => panic!("{other:?}"),
    }
}

/// Only `input: "voice"` marks spoken words; anything else is typed.
#[test]
fn lp1_only_voice_is_voice() {
    assert!(say(json!("voice")));
    for other in [
        json!("typed"),
        json!("VOICE"),
        json!(true),
        json!(5),
        json!(null),
    ] {
        assert!(!say(other.clone()), "{other}");
    }
}

#[test]
fn lp2_a_missing_field_or_type_is_a_read_error() {
    assert_eq!(
        FromPhone::read(json!({ "schema": 1 })).unwrap_err(),
        ReadError::NoType
    );
    assert_eq!(
        FromPhone::read(json!({ "type": 5 })).unwrap_err(),
        ReadError::NoType
    );
    assert!(matches!(
        FromPhone::read(json!({ "type": "task.say", "task_id": "t_1" })),
        Err(ReadError::BadField(f)) if f == "text"
    ));
    assert!(matches!(
        FromPhone::read(json!({ "type": "card.answer", "card_id": 3, "choice": "allow" })),
        Err(ReadError::BadField(f)) if f == "card_id"
    ));
    assert!(matches!(
        FromPhone::read(json!({ "type": "brand.new", "x": 1 })).unwrap(),
        FromPhone::Unsupported { .. }
    ));
}

/// A pairing code of another version is refused, not read as version 1.
#[test]
fn lp3_a_code_of_another_version_is_refused() {
    let wire = |v: u32| {
        let w = json!({ "v": v, "s": "https://api.couchship.com", "o": "o_1", "d": "d_pc", "n": "Mac",
            "sk": "sk", "ak": "ak", "e": 1_794_298_920_000u64 });
        format!("pp1:{}", URL_SAFE_NO_PAD.encode(w.to_string()))
    };
    assert!(decode_payload(&wire(1)).is_ok());
    assert_eq!(decode_payload(&wire(2)), Err("version"));
    assert_eq!(decode_payload(&wire(0)), Err("version"));
}

/// `task.seen` names one task or all of them, `task.pin` a task and whether it is pinned; a message
/// cut short is a read error, not a guess.
#[test]
fn lp4_task_seen_and_task_pin_are_read_and_answered() {
    let read = |v: serde_json::Value| FromPhone::read(v);
    assert_eq!(
        read(json!({ "type": "task.seen", "schema": 1, "task_id": "t_1" })),
        Ok(FromPhone::TaskSeen {
            task_id: Some("t_1".into()),
            all: false
        })
    );
    assert_eq!(
        read(json!({ "type": "task.seen", "schema": 1, "all": true })),
        Ok(FromPhone::TaskSeen {
            task_id: None,
            all: true
        })
    );
    // Both: read as sent (the task is the one marked).
    assert_eq!(
        read(json!({ "type": "task.seen", "task_id": "t_1", "all": true })),
        Ok(FromPhone::TaskSeen {
            task_id: Some("t_1".into()),
            all: true
        })
    );
    // Neither a task nor all, or of the wrong kind.
    for bad in [
        json!({ "type": "task.seen", "schema": 1 }),
        json!({ "type": "task.seen", "all": false }),
        json!({ "type": "task.seen", "task_id": null }),
        json!({ "type": "task.seen", "task_id": 3 }),
    ] {
        assert_eq!(
            read(bad.clone()),
            Err(ReadError::BadField("task_id".into())),
            "{bad}"
        );
    }
    assert_eq!(
        read(json!({ "type": "task.seen", "task_id": "t_1", "all": "yes" })),
        Err(ReadError::BadField("all".into()))
    );

    assert_eq!(
        read(json!({ "type": "task.pin", "schema": 1, "task_id": "t_1", "pinned": true })),
        Ok(FromPhone::TaskPin {
            task_id: "t_1".into(),
            pinned: true
        })
    );
    assert_eq!(
        read(json!({ "type": "task.pin", "task_id": "t_1", "pinned": false })),
        Ok(FromPhone::TaskPin {
            task_id: "t_1".into(),
            pinned: false
        })
    );
    assert_eq!(
        read(json!({ "type": "task.pin", "task_id": "t_1" })),
        Err(ReadError::BadField("pinned".into()))
    );
    assert_eq!(
        read(json!({ "type": "task.pin", "pinned": true })),
        Err(ReadError::BadField("task_id".into()))
    );

    // The answers, as the phone matches them.
    let at = "2026-12-07T00:00:00.000Z";
    let seen = ToPhone::TaskSeenResult {
        req_msg_id: "m1".into(),
        outcome: "applied".into(),
    }
    .to_json("d_pc", at);
    assert_eq!(
        (&seen["type"], &seen["req_msg_id"], &seen["outcome"]),
        (&json!("task.seen.result"), &json!("m1"), &json!("applied"))
    );
    let pin = ToPhone::TaskPinResult {
        req_msg_id: "m2".into(),
        outcome: "unknown_task".into(),
    }
    .to_json("d_pc", at);
    assert_eq!(
        (&pin["type"], &pin["req_msg_id"], &pin["outcome"]),
        (
            &json!("task.pin.result"),
            &json!("m2"),
            &json!("unknown_task")
        )
    );
}

/// A task says `unseen` and `pinned` only while they are so; one kept from before has neither.
#[test]
fn lp5_a_task_says_unseen_and_pinned_only_when_true() {
    let old = json!({ "id": "t_1", "name": "x", "project": "p", "stage": "doing", "busy": false,
        "window": "open", "tier": "ask", "last_activity": "2026-12-07T00:00:00.000Z" });
    let mut t: Task = serde_json::from_value(old.clone()).unwrap();
    assert!(!t.unseen && !t.pinned);
    assert_eq!(serde_json::to_value(&t).unwrap(), old);
    t.unseen = true;
    t.pinned = true;
    let v = serde_json::to_value(&t).unwrap();
    assert_eq!((&v["unseen"], &v["pinned"]), (&json!(true), &json!(true)));
    let back: Task = serde_json::from_value(v).unwrap();
    assert!(back.unseen && back.pinned);
}
