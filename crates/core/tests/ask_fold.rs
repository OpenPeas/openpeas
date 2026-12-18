//! One matter's state folded from its events (crate::ask, package C3a), against the fixed data in
//! `docs/protocol/samples/people/fold/` (the same files the test bench's
//! `tests/e2e/lib/people-fold.ts` is run on, so the two agree), and what the pages need besides:
//! versions, the sentence each version came from, taking one back, the new version's plaintext.

use pocketpane_core::ask::{
    Event, Folded, Revise, State, diff_items, fold, revise_counts, revise_plain, undo_plain,
};
use serde_json::{Map, Value, json};
use std::path::PathBuf;

fn fold_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../docs/protocol/samples/people/fold")
}

struct Fixture {
    name: String,
    j: Value,
}

impl Fixture {
    fn events(&self, k: &str) -> Vec<Event> {
        serde_json::from_value(self.j[k].clone()).unwrap_or_default()
    }
    fn sender(&self) -> &str {
        self.j["sender"].as_str().unwrap()
    }
    fn taker(&self) -> &str {
        self.j["taker"].as_str().unwrap()
    }
    fn fold(&self) -> Folded {
        let parent = self.events("parent_events");
        let p = (!parent.is_empty()).then_some(parent.as_slice());
        fold(&self.events("events"), self.sender(), self.taker(), p)
    }
}

fn fixtures() -> Vec<Fixture> {
    let mut v: Vec<Fixture> = std::fs::read_dir(fold_dir())
        .unwrap()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .map(|e| Fixture {
            name: e.file_name().to_string_lossy().into(),
            j: serde_json::from_slice(&std::fs::read(e.path()).unwrap()).unwrap(),
        })
        .collect();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    v
}

fn fixture(name: &str) -> Fixture {
    fixtures().into_iter().find(|f| f.name == name).unwrap()
}

/// Every fixture: the state, version, conflicts, skipped events and the rest of `expect`, as the
/// test bench checks them (CC-192, CC-217, CC-218, CC-229 / CC-300 spin-off, CC-371 order).
#[test]
fn every_fixture_folds_to_what_it_expects() {
    let all = fixtures();
    assert!(all.len() >= 8, "fold/ has {} files", all.len());
    for f in &all {
        let got = f.fold();
        let e = &f.j["expect"];
        let n = &f.name;
        assert_eq!(
            got.state.map(State::as_str),
            e["state"].as_str(),
            "{n}: state"
        );
        assert_eq!(
            got.version as u64,
            e["version"].as_u64().unwrap(),
            "{n}: version"
        );
        assert_eq!(
            serde_json::to_value(&got.conflicts).unwrap(),
            e["conflicts"],
            "{n}: conflicts"
        );
        assert_eq!(json!(got.skipped), e["skipped"], "{n}: skipped");
        if let Some(t) = e.get("taker_seen_ok") {
            assert_eq!(json!(got.taker_seen_ok), *t, "{n}: taker_seen_ok");
        }
        for (k, v) in e.as_object().unwrap() {
            if let Some(id) = k.strip_prefix("items_") {
                assert_eq!(
                    got.item(id).and_then(|i| i["text"].as_str()),
                    v.as_str(),
                    "{n}: {k}"
                );
            }
            if let Some(col) = k.strip_prefix("fields_") {
                assert_eq!(got.fields.get(col), Some(v), "{n}: {k}");
            }
        }
        if let Some(ps) = e.get("parent_state") {
            let pf = fold(&f.events("parent_events"), f.sender(), f.taker(), None);
            assert_eq!(
                pf.state.map(State::as_str),
                ps.as_str(),
                "{n}: parent_state"
            );
        }
        // The steps list every event, the skipped ones marked ("all exchanges").
        let evs = f.events("events");
        assert_eq!(got.steps.len(), evs.len(), "{n}: steps");
        let skipped: Vec<&str> = got
            .steps
            .iter()
            .filter(|s| s.skipped)
            .map(|s| s.event_id.as_str())
            .collect();
        for id in &got.skipped {
            assert!(skipped.contains(&id.as_str()), "{n}: {id} marked");
        }
        assert_eq!(
            got.versions.len() as u32,
            got.version,
            "{n}: one version each"
        );
    }
}

/// CC-371: every device comes to the same result whatever order the events came in (by the
/// server's time, then the id), and a repeat counts once.
#[test]
fn the_order_they_came_in_and_repeats_change_nothing() {
    for f in fixtures() {
        let evs = f.events("events");
        let base = f.fold();
        let mut rev = evs.clone();
        rev.reverse();
        let parent = f.events("parent_events");
        let p = (!parent.is_empty()).then_some(parent.as_slice());
        assert_eq!(fold(&rev, f.sender(), f.taker(), p), base, "{}", f.name);
        let mut twice = evs.clone();
        twice.extend(evs.iter().cloned());
        assert_eq!(
            fold(&twice, f.sender(), f.taker(), p),
            base,
            "{} twice",
            f.name
        );
    }
}

/// CC-212: only a person's words change the requirements. CC-193, CC-374: every version kept with
/// whose words it came from; CC-208, CC-341: the sentence → "recorded into version N"; "this does not change the requirement"
/// marks the version taken back and puts the list back.
#[test]
fn versions_whose_words_and_taking_back() {
    let f = fixture("clone-revise-alone.json");
    let got = f.fold();
    let evs = f.events("events");
    assert_eq!(got.state, Some(State::Working));
    assert_eq!(got.version, 4);
    assert_eq!(
        got.skipped,
        vec![evs[2].msg_id.clone()],
        "the clone on its own"
    );
    let v: Vec<(u32, &str, Option<&str>)> = got
        .versions
        .iter()
        .map(|v| (v.n, v.by.as_str(), v.on_behalf_of.as_deref()))
        .collect();
    assert_eq!(
        v,
        vec![
            (1, "human", None),
            (2, "clone", Some("human")),
            (3, "human", None),
            (4, "human", None)
        ]
    );
    let v2 = &got.versions[1];
    let said = evs[3].body["source_msg_id"].as_str().unwrap();
    assert_eq!(v2.source_msg_id.as_deref(), Some(said));
    assert_eq!(got.said_into.get(said), Some(&2), "recorded into version 2");
    assert_eq!(v2.items[2]["text"], "Keep old data for 7 days");
    assert_eq!(v2.changes[0]["from"], "Keep old data for 30 days");
    assert_eq!(
        v2.undone_by.as_deref(),
        Some(evs[4].msg_id.as_str()),
        "taken back by v3"
    );
    assert_eq!(
        got.versions[2].undo_of.as_deref(),
        Some(evs[3].msg_id.as_str())
    );
    assert_eq!(
        got.versions[2].items[2]["text"],
        "Keep old data for 30 days"
    );
    // v4 is the taker's own: an added item, `from: null`.
    assert_eq!(got.versions[3].from_account, f.taker());
    assert_eq!(got.versions[3].changes[0]["from"], Value::Null);
    assert_eq!(got.items.len(), 4);
    // The old versions are there to page back to (CC-193).
    assert_eq!(got.versions[0].items.len(), 3);
    assert_eq!(got.versions[0].fields["title"], "t");
}

#[test]
fn which_revises_count() {
    assert!(revise_counts(&json!({ "by": "human" })));
    assert!(revise_counts(
        &json!({ "by": "clone", "on_behalf_of": "human", "source_msg_id": "m_1" })
    ));
    assert!(!revise_counts(&json!({ "by": "clone" })));
    assert!(!revise_counts(
        &json!({ "by": "clone", "on_behalf_of": "human" })
    ));
    assert!(!revise_counts(
        &json!({ "by": "robot", "source_msg_id": "m_1" })
    ));
}

/// 4.2.2: "accept what is done first" that moves nothing is skipped (the fixture), and one that names no
/// spin-off too.
#[test]
fn accept_partial_must_move_something() {
    let f = fixture("partial-without-moved.json");
    let mut evs = f.events("events");
    assert_eq!(f.fold().state, Some(State::Delivered));
    evs[3].body["items"][2]["verdict"] = json!("moved");
    let got = fold(&evs, f.sender(), f.taker(), None);
    assert_eq!(got.state, Some(State::AcceptedPartial));
    assert_eq!(
        got.spinoff_ask_id.as_deref(),
        evs[3].body["spinoff_ask_id"].as_str()
    );
    evs[3]
        .body
        .as_object_mut()
        .unwrap()
        .remove("spinoff_ask_id");
    assert_eq!(
        fold(&evs, f.sender(), f.taker(), None).state,
        Some(State::Delivered)
    );
}

#[test]
fn what_changed_between_two_lists() {
    let old = vec![
        json!({ "item_id": "it_1", "text": "a", "level": "must" }),
        json!({ "item_id": "it_2", "text": "b", "level": "must" }),
    ];
    let new = vec![
        json!({ "item_id": "it_1", "text": "a2", "level": "must" }),
        json!({ "item_id": "it_3", "text": "c", "level": "nice" }),
    ];
    assert_eq!(
        diff_items(&old, &new),
        vec![
            json!({ "item_id": "it_1", "from": "a", "to": "a2" }),
            json!({ "item_id": "it_3", "from": null, "to": "c" }),
            json!({ "item_id": "it_2", "from": "b", "to": null }),
        ]
    );
    assert!(diff_items(&old, &old).is_empty());
}

/// The new version's plaintext (4.5): the clone only after a person's sentence, never after the
/// end, never a column a revise does not give, never nothing.
#[test]
fn a_new_version_is_built_and_checked() {
    let f = fixture("clone-revise-alone.json");
    let got = f.fold();
    let mut items = got.items.clone();
    items[0]["text"] = json!("The export button is visible at any width");
    let r = Revise {
        items: items.clone(),
        fields: Map::new(),
        by: "clone",
        source_msg_id: Some("m_281dd4bb71b43b285900f866"),
        source_account: None,
        undo_of: None,
        seen_event_id: got.last_event_id(),
    };
    let p = revise_plain(&got, "sender", &r).unwrap();
    assert_eq!(p["type"], "ask.revise");
    assert_eq!(p["on_behalf_of"], "human");
    assert_eq!(p["source_msg_id"], "m_281dd4bb71b43b285900f866");
    assert_eq!(p["changes"][0]["item_id"], "it_1");
    assert_eq!(
        p["seen_event_id"],
        json!(got.steps.last().unwrap().event_id)
    );
    // The clone without a sentence: refused.
    let mut alone = Revise {
        source_msg_id: None,
        source_account: None,
        ..r
    };
    assert!(revise_plain(&got, "sender", &alone).is_err());
    // Nothing changes: refused.
    alone.source_msg_id = Some("m_x");
    alone.items = got.items.clone();
    assert!(revise_plain(&got, "sender", &alone).is_err());
    // Not a column a revise gives (the title).
    let mut fields = Map::new();
    fields.insert("title".into(), json!("New name"));
    let t = Revise {
        items: items.clone(),
        fields,
        by: "human",
        source_msg_id: None,
        source_account: None,
        undo_of: None,
        seen_event_id: None,
    };
    assert!(revise_plain(&got, "sender", &t).is_err());
    // An empty item.
    let mut bad = items.clone();
    bad[1]["text"] = json!("  ");
    let b = Revise {
        items: bad,
        fields: Map::new(),
        by: "human",
        source_msg_id: None,
        source_account: None,
        undo_of: None,
        seen_event_id: None,
    };
    assert!(revise_plain(&got, "sender", &b).is_err());
    // Over: refused.
    let over = fold(
        &fixture("giveup.json").events("events"),
        fixture("giveup.json").sender(),
        fixture("giveup.json").taker(),
        None,
    );
    let o = Revise {
        items,
        fields: Map::new(),
        by: "human",
        source_msg_id: None,
        source_account: None,
        undo_of: None,
        seen_event_id: None,
    };
    assert!(revise_plain(&over, "sender", &o).is_err());
}

/// "this does not change the requirement": the list as it was before that version, by the person, `undo_of` it.
#[test]
fn taking_a_version_back() {
    let f = fixture("clone-revise-alone.json");
    let evs = f.events("events");
    // Fold only up to v2 (the clone's after a sentence), then take it back.
    let upto: Vec<Event> = evs[..4].to_vec();
    let got = fold(&upto, f.sender(), f.taker(), None);
    assert_eq!(got.version, 2);
    let p = undo_plain(&got, "sender", &evs[3].msg_id).unwrap();
    assert_eq!(p["by"], "human");
    assert_eq!(p["undo_of"], json!(evs[3].msg_id));
    assert_eq!(p["items"][2]["text"], "Keep old data for 30 days");
    assert!(
        undo_plain(&got, "sender", &evs[0].msg_id).is_err(),
        "not the brief"
    );
    assert!(undo_plain(&got, "sender", "m_none").is_err());
}
