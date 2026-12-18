//! The first batch's samples (docs/protocol/samples/sync/): what the desktop writes must come out
//! exactly as the sample; what the phone writes must be read.

use pocketpane_protocol::sync::*;
use serde_json::Value;

fn sample(name: &str) -> Value {
    let path = format!(
        "{}/../../docs/protocol/samples/sync/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}")))
        .unwrap()
}

fn header(v: &Value) -> (String, String) {
    (
        v["device_id"].as_str().unwrap().into(),
        v["created_at"].as_str().unwrap().into(),
    )
}

/// The desktop writes `msg` exactly as the sample, header included.
fn writes_as(name: &str, msg: ToPhone) {
    let want = sample(name);
    let (device, at) = header(&want);
    assert_eq!(msg.to_json(&device, &at), want, "{name}");
}

/// The body of a sample without the header, read as `T` and written back identically.
fn round_trip<T: serde::de::DeserializeOwned + serde::Serialize>(name: &str) -> T {
    let mut v = sample(name);
    for k in ["type", "schema", "device_id", "created_at"] {
        v.as_object_mut().unwrap().remove(k);
    }
    let t: T = serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert_eq!(serde_json::to_value(&t).unwrap(), v, "{name}: written back");
    t
}

#[test]
fn snapshot_and_patch_come_out_as_the_samples() {
    let snap: Snapshot = round_trip("ledger.snapshot");
    assert_eq!(snap.cards.len(), 3);
    assert_eq!(
        snap.computer.as_ref().unwrap().quota.d7,
        None,
        "d7: null stays null"
    );
    writes_as("ledger.snapshot", ToPhone::Snapshot(snap));
    let patch: Patch = round_trip("ledger.patch");
    assert!(matches!(
        patch.ops[0],
        Op::Remove {
            coll: Coll::Cards,
            reason: Some(RemoveReason::AnsweredOnPc),
            ..
        }
    ));
    assert!(matches!(patch.ops[1], Op::Upsert(Upsert::Tasks(_))));
    assert!(matches!(patch.ops[2], Op::Upsert(Upsert::Cards(_))));
    assert!(matches!(patch.ops[3], Op::Set(SetComputer::Computer(_))));
    writes_as("ledger.patch", ToPhone::Patch(patch));
}

/// The rest of a ledger too big for one message.
#[test]
fn a_page_of_the_rest_of_the_ledger_comes_out_as_the_sample() {
    let more: More = round_trip("ledger.more");
    assert_eq!((more.seq, more.last, more.tasks.len()), (0, true, 2));
    assert!(more.cards.is_empty());
    writes_as("ledger.more", ToPhone::More(more));
}

/// What still waits on the person, ahead of a whole ledger.
#[test]
fn what_still_waits_comes_out_as_the_sample() {
    let w: Waiting = round_trip("ledger.waiting");
    assert_eq!((w.cards.len(), w.tasks.len()), (1, 1));
    assert_eq!(w.busy.as_deref(), Some(&["t_71be".to_string()][..]));
    writes_as("ledger.waiting", ToPhone::Waiting(w));
}

#[test]
fn results_detail_and_heartbeat_come_out_as_the_samples() {
    writes_as("pc.heartbeat", ToPhone::Heartbeat);
    writes_as(
        "card.answer.result",
        ToPhone::CardAnswerResult {
            card_id: "c_9f2b".into(),
            answer_msg_id: "5f1c2a90-7d3e-4b8a-9c61-0e2f4d8b7a13".into(),
            outcome: AnswerOutcome::Applied,
        },
    );
    writes_as(
        "task.say.result",
        ToPhone::TaskSayResult {
            task_id: "t_41b0".into(),
            say_msg_id: "0b7e4c21-93aa-4f0d-8e55-6c1d2f3a4b5c".into(),
            outcome: SayOutcome::Delivered,
            message: None,
        },
    );
    writes_as(
        "task.say.result.failed",
        ToPhone::TaskSayResult {
            task_id: "t_41b0".into(),
            say_msg_id: "1c8f5d32-a4bb-4e1e-9f66-7d2e3a4b5c6d".into(),
            outcome: SayOutcome::Failed,
            message: Some("Not known whether the window received it".into()),
        },
    );
    writes_as(
        "task.stop.result",
        ToPhone::TaskStopResult {
            task_id: "t_41b0".into(),
            stop_msg_id: "2d9a6e43-b5cc-4f2f-8a77-8e3f4b5c6d7e".into(),
            outcome: StopOutcome::Stopped,
            message: None,
        },
    );
    let detail: TaskDetail = round_trip("task.detail");
    writes_as("task.detail", ToPhone::TaskDetail(detail));
    let ack = sample("msg.ack");
    let (d, at) = header(&ack);
    let mut want = ack.clone();
    want["device_id"] = d.clone().into();
    assert_eq!(
        ToPhone::Ack {
            ack_of: ack["ack_of"].as_str().unwrap().into()
        }
        .to_json(&d, &at),
        want
    );
}

#[test]
fn reads_what_the_phone_sends() {
    let read = |n: &str| FromPhone::read(sample(n)).unwrap();
    assert_eq!(
        read("ledger.sync.request"),
        FromPhone::SyncRequest {
            have_version: Some(-1),
            reason: Some("connected".into()),
            epoch: None
        }
    );
    assert_eq!(
        read("ledger.sync.request.have"),
        FromPhone::SyncRequest {
            have_version: Some(42),
            reason: Some("connected".into()),
            epoch: Some("k3j9x2ab".into())
        }
    );
    assert_eq!(
        read("ledger.more.request"),
        FromPhone::MoreRequest {
            epoch: Some("k3j9x2ab".into()),
            version: Some(42)
        }
    );
    assert_eq!(
        read("card.answer"),
        FromPhone::CardAnswer {
            card_id: "c_9f2b".into(),
            choice: "allow".into(),
            reason: None
        }
    );
    assert_eq!(
        read("card.answer.question"),
        FromPhone::CardAnswer {
            card_id: "c_9f2c".into(),
            choice: "o2".into(),
            reason: None
        }
    );
    assert_eq!(
        read("task.say"),
        FromPhone::TaskSay {
            task_id: "t_41b0".into(),
            text: "Run the tests first".into(),
            resume: false,
            voice: false,
            files: vec![]
        }
    );
    assert_eq!(
        read("task.detail.request"),
        FromPhone::TaskDetailRequest {
            task_id: "t_41b0".into(),
            append: true,
            seq: Some(7),
            live: true
        }
    );
    assert_eq!(
        read("task.run"),
        FromPhone::TaskRun {
            task_id: "t_41b0".into(),
            command: "npm test -- --watch=false".into()
        }
    );
    assert_eq!(
        read("task.stop"),
        FromPhone::TaskStop {
            task_id: "t_41b0".into(),
            say_msg_id: None
        }
    );
    assert_eq!(
        read("msg.ack"),
        FromPhone::Ack {
            ack_of: "3e0b7f54-c6dd-4a3a-9b88-9f4a5c6d7e8f".into()
        }
    );
}

#[test]
fn reads_the_vectors_plaintexts() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/vectors/envelope-v1.json"
    );
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    for c in v["cases"].as_array().unwrap() {
        let m = FromPhone::read(c["plaintext"].clone()).unwrap();
        assert!(!matches!(m, FromPhone::Unsupported { .. }), "{}", c["name"]);
    }
}

#[test]
fn unknown_types_and_bad_fields() {
    // A type not handled yet (task.new, task.fork, then task.diff.request were the example until
    // C15, C16, C23 did them; log.request until C26 did it in B8). focus.request is the second batch.
    let m = FromPhone::read(serde_json::json!({ "type": "focus.request", "schema": 1 })).unwrap();
    assert!(matches!(&m, FromPhone::Unsupported { kind, .. } if kind == "focus.request"));
    let r = ToPhone::unsupported("focus.request", "m1", "d_pc", "2026-11-10T00:00:00.000Z");
    assert_eq!(r["type"], "focus.request.result");
    assert_eq!(r["req_msg_id"], "m1");
    assert_eq!(r["outcome"], "unsupported");
    assert_eq!(
        FromPhone::read(serde_json::json!({ "schema": 1 })),
        Err(ReadError::NoType)
    );
    assert_eq!(
        FromPhone::read(serde_json::json!({ "type": "card.answer", "choice": "allow" })),
        Err(ReadError::BadField("card_id".into()))
    );
    assert_eq!(
        FromPhone::read(serde_json::json!({ "type": "task.say", "task_id": "t", "text": 3 })),
        Err(ReadError::BadField("text".into()))
    );
    // Fields this build does not know are ignored.
    assert!(
        FromPhone::read(serde_json::json!({ "type": "task.stop", "task_id": "t", "future": true }))
            .is_ok()
    );
}

#[test]
fn heartbeats_and_acks_are_not_acknowledged() {
    assert!(!ToPhone::Heartbeat.wants_ack());
    assert!(!ToPhone::Ack { ack_of: "m".into() }.wants_ack());
    assert!(
        ToPhone::TaskDetail(TaskDetail {
            task_id: "t".into(),
            ..Default::default()
        })
        .wants_ack()
    );
}
