//! The model list from the person's own Claude Code (`claude_models.rs`): what the phones and the
//! Mac are offered once it is read, and the price file's list when it is not. One test at a time:
//! the lists read are process-wide.

use pocketpane_core::{claude_models, prices};

/// The lists are process-wide: the tests here run one at a time.
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// What the helper printed on one Mac on 2026-12-07 (Claude Code 2.1.339, a subscription),
/// trimmed to the fields kept; plus one model the price file does not have yet.
const READ: &str = r#"{"models":[
{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","overflow":false,"supportsEffort":true},
{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5","overflow":false,"supportsEffort":true},
{"value":"fable","resolvedModel":"claude-fable-5-2","displayName":"Fable 5.2","overflow":false,"supportsEffort":true},
{"value":"sonnet","resolvedModel":"claude-sonnet-5-5","displayName":"Sonnet 5.5","overflow":false,"supportsEffort":true},
{"value":"haiku","resolvedModel":"claude-haiku-5-5","displayName":"Haiku 5.5","overflow":false,"supportsEffort":true},
{"value":"claude-opus-6","resolvedModel":"claude-opus-6","displayName":"Opus 6","overflow":false,"supportsEffort":true},
{"value":"claude-fable-5-1","resolvedModel":"claude-fable-5-1","displayName":"Fable 5.1","overflow":true,"supportsEffort":true},
{"value":"claude-haiku-4-5-20251001","resolvedModel":"claude-haiku-4-5-20251001","displayName":"Haiku 4.5","overflow":true,"supportsEffort":false}
]}"#;

#[test]
fn the_list_claude_code_offers_is_the_one_shown() {
    let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    prices::reset_to_built_in();
    let from_file = prices::picks();
    assert!(
        from_file.iter().any(|m| m.id == "opus"),
        "the price file's list before"
    );

    let list = claude_models::parse(&READ.replace('\n', ""))
        .unwrap()
        .models;
    assert!(prices::set_claude_models(Some(list.clone())), "a new list");
    assert!(
        !prices::set_claude_models(Some(list)),
        "the same list again: no change"
    );

    let p = prices::picks();
    let ids: Vec<&str> = p.iter().map(|m| m.id.as_str()).collect();
    // Claude Code's order; not 「Default」, not the older ones under 「more models」.
    assert_eq!(ids, ["opus", "fable", "sonnet", "haiku", "claude-opus-6"]);
    let by = |id: &str| p.iter().find(|m| m.id == id).unwrap().clone();
    assert_eq!(by("opus").model, "claude-opus-5-5");
    assert_eq!(by("opus").label, "Opus 5.5");
    assert_eq!(by("opus").price_ratio, Some(1.0));
    assert_eq!(by("sonnet").price_ratio, Some(0.5));
    // The short word and the default effort still come from the price file's entry.
    assert!(by("haiku").tag.is_some());
    assert_eq!(by("haiku").default_effort.as_deref(), Some("medium"));
    // A model newer than the price file: Claude Code's name, no price ratio, an effort.
    let new = by("claude-opus-6");
    assert_eq!(
        (
            new.label.as_str(),
            new.price_ratio,
            new.default_effort.as_deref()
        ),
        ("Opus 6", None, Some("medium"))
    );
    assert_eq!(prices::label_of("claude-opus-6"), "Opus 6");

    // A new task with an alias gets the full id Claude Code has for it now.
    assert_eq!(
        prices::model_for("fable").unwrap().model,
        "claude-fable-5-2"
    );
    assert_eq!(
        prices::model_for("claude-opus-6").unwrap().model,
        "claude-opus-6"
    );
    // A phone with the old list: a price-file pick is still taken.
    assert!(prices::model_for("claude-opus-5-5").is_some());
    assert!(prices::model_for("no-such-model").is_none());

    // A list with nothing to show is not taken; not read any more: back to the price file.
    let only_default = claude_models::parse(
        r#"{"models":[{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default"}]}"#,
    )
    .unwrap()
    .models;
    assert!(prices::set_claude_models(Some(only_default)));
    assert_eq!(prices::picks(), from_file);
    prices::set_claude_models(None);
    assert_eq!(prices::picks(), from_file);
}

/// Claude Code's own slash commands: read in the same run, sent to the phones and the Mac as
/// `computer.commands` when they change, and left out when not read.
#[test]
fn the_slash_commands_go_to_the_phones() {
    let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let read = claude_models::parse(
        r#"{"models":[{"value":"opus","displayName":"Opus 5.5"}],"commands":[{"name":"compact"},{"name":"usage","aliases":["cost","stats"]}]}"#,
    )
    .unwrap();
    let me = pocketpane_crypto::Me {
        id: "d_pc_1".into(),
        agree_priv: [7; 32],
    };
    let mut e = pocketpane_core::engine::Engine::new(me, vec![], "ep1", 1_794_298_920_000);
    e.set_models_for_test();
    let commands =
        |e: &pocketpane_core::engine::Engine| e.ledger().snapshot().computer.unwrap().commands;
    assert_eq!(commands(&e), None, "not read yet: none");
    assert!(claude_models::set_commands(read.commands.clone()));
    assert!(
        !claude_models::set_commands(read.commands),
        "the same: no change"
    );
    assert!(e.models_changed());
    let c = commands(&e).unwrap();
    assert_eq!(
        c.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        ["compact", "usage"]
    );
    assert_eq!(c[1].aliases, ["cost", "stats"]);
    assert!(!e.models_changed(), "same lists: nothing sent");
    // An empty list is not read: the box pops up nothing.
    assert!(claude_models::set_commands(Some(vec![])));
    assert!(e.models_changed());
    assert_eq!(commands(&e), None);
}
