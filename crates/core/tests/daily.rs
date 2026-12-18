//! C15: today's suggestions in the core, moved from the Node version
//! (the earlier Node version's P1-P8).

use pocketpane_core::daily::*;
use serde_json::{Value, json};

const ME: &str = "d_pc_7c1e";

fn batch(id: &str, day: &str, rev: u64) -> Value {
    json!({
        "type": "daily.batch", "schema": 1, "device_id": ME, "created_at": "2026-11-06T07:00:00Z",
        "batch_id": id, "day": day, "revision": rev, "status": "ok", "valid_until": "2026-11-06T23:59:59Z",
        // Required.
        "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "suggestions": [
            {"item_id": "s1", "stable_key": "k1", "rank": 1, "title": "A"},
            {"item_id": "s2", "stable_key": "k2", "rank": 2, "title": "B"}
        ],
        "revisit": []
    })
}

/// At most 10 suggestions and 20 revisit, cut on the computer (not the whole batch
/// refused); a suggestion with no basis is left out; what was cut is said, for the log.
#[test]
fn d0_trim_to_the_limits_and_drop_without_basis() {
    let s = |i: usize, basis: Value| json!({"item_id": format!("s{i}"), "stable_key": format!("k{i}"), "rank": i, "title": "t", "basis": basis});
    let ok = json!([{"text": "commit abc", "verified": true}]);
    let mut v = batch("b1", "2026-11-06", 1);
    let mut list: Vec<Value> = (1..=12).map(|i| s(i, ok.clone())).collect();
    list.insert(0, s(0, json!([])));
    list.push(
        json!({"item_id": "s99", "stable_key": "k99", "rank": 99, "title": "no basis at all"}),
    );
    v["suggestions"] = Value::Array(list);
    v["revisit"] = Value::Array(
        (0..25)
            .map(|i| json!({"stable_key": format!("r{i}")}))
            .collect(),
    );
    let cut = trim(&mut v);
    let keys: Vec<&str> = v["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(
        keys,
        ["k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9", "k10"]
    );
    assert_eq!(v["revisit"].as_array().unwrap().len(), 20);
    assert_eq!(
        cut,
        [
            "2 without basis",
            "2 suggestions over 10",
            "5 revisit over 20"
        ]
    );
    // A batch that is still too big after that: suggestions cut from the end until it fits.
    let mut big = batch("b1", "2026-11-06", 1);
    big["suggestions"] = Value::Array(
        (1..=10)
            .map(|i| {
                let mut x = s(i, ok.clone());
                x["why"] = json!("x".repeat(MAX_BATCH_BYTES / 6));
                x
            })
            .collect(),
    );
    trim(&mut big);
    assert!(serde_json::to_string(&big).unwrap().len() <= MAX_BATCH_BYTES);
    assert!(!big["suggestions"].as_array().unwrap().is_empty());
    assert_eq!(Daily::default().check(&big, ME), Ok(()));
}

#[test]
fn d1_check_size_device_type_and_newer() {
    let d = Daily::default();
    assert_eq!(d.check(&batch("b1", "2026-11-06", 1), ME), Ok(()));
    assert_eq!(
        d.check(&batch("b1", "2026-11-06", 1), "d_other"),
        Err(Rejected::WrongDevice)
    );
    let mut not = batch("b1", "2026-11-06", 1);
    not["type"] = json!("daily.action");
    assert!(matches!(d.check(&not, ME), Err(Rejected::Schema(_))));
    let mut big = batch("b1", "2026-11-06", 1);
    big["padding"] = json!("x".repeat(MAX_BATCH_BYTES));
    assert_eq!(d.check(&big, ME), Err(Rejected::TooLarge));
    let kept = Daily {
        batch: Some(batch("b2", "2026-11-06", 2)),
        ..Daily::default()
    };
    assert_eq!(
        kept.check(&batch("b1", "2026-11-06", 2), ME),
        Err(Rejected::Stale),
        "same revision"
    );
    assert_eq!(
        kept.check(&batch("b1", "2026-11-05", 9), ME),
        Err(Rejected::Stale),
        "older day"
    );
    assert_eq!(kept.check(&batch("b3", "2026-11-06", 3), ME), Ok(()));
    assert_eq!(
        kept.check(&batch("b4", "2026-11-07", 1), ME),
        Ok(()),
        "a new day starts over"
    );
}

#[test]
fn d2_never_left_out_for_the_phone_header_dropped() {
    let mut d = Daily {
        batch: Some(batch("b1", "2026-11-06", 1)),
        ..Daily::default()
    };
    d.never.insert("k1".into(), "2026-11-05".into());
    let b = d.for_phone().unwrap();
    let keys: Vec<&str> = b["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["k2"]);
    assert!(
        !b.contains_key("type") && !b.contains_key("device_id"),
        "the core writes its own header"
    );
    assert_eq!(b["batch_id"], "b1");
    // The item an action is about: by item_id, else stable_key; an older batch: by stable_key only,
    // since item ids are renumbered.
    assert!(d.item("b1", Some("s2"), "zz").is_some());
    assert!(d.item("b1", None, "k1").is_some());
    assert!(d.item("b_old", Some("s1"), "k1").is_some());
    assert!(d.item("b_old", Some("s2"), "zz").is_none());
}

#[test]
fn d3_inbox_taken_stale_and_rejected_move_out() {
    let root = std::env::temp_dir().join(format!("pp-rs-daily-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let inbox = root.join("inbox");
    std::fs::create_dir_all(&inbox).unwrap();
    std::fs::write(
        inbox.join("1-ok.json"),
        batch("b1", "2026-11-06", 2).to_string(),
    )
    .unwrap();
    std::fs::write(
        inbox.join("2-old.json"),
        batch("b0", "2026-11-06", 1).to_string(),
    )
    .unwrap();
    std::fs::write(inbox.join("3-bad.json"), "{not json").unwrap();
    std::fs::write(inbox.join("4-half.tmp"), "{").unwrap();
    let mut d = Daily::default();
    let filed = scan_inbox(&inbox, |v| {
        d.check(&v, ME)?;
        d.batch = Some(v);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        filed,
        [
            Filed::Accepted("1-ok.json".into()),
            Filed::Stale("2-old.json".into()),
            Filed::Rejected("3-bad.json".into(), "not a daily batch: not JSON".into()),
        ]
    );
    assert_eq!(d.batch.unwrap()["batch_id"], "b1");
    assert!(root.join("processed/1-ok.json").exists());
    assert!(root.join("processed/2-old.json.reason.txt").exists());
    assert!(root.join("rejected/3-bad.json.reason.txt").exists());
    assert!(
        inbox.join("4-half.tmp").exists(),
        "a file still being written is left alone"
    );
    let _ = std::fs::remove_dir_all(&root);
}
