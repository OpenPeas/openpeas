//! The price file: the app's own copy is the website's file
//! (`assets/mockups/website/prices/v1.json`, built in), a downloaded one replaces it only when it
//! is newer and sound, it is kept in the data folder for the next start, and the phones get the new
//! model list at once. Tests here change the process-wide list, so they run one at a time.

use pocketpane_core::prices;
use std::sync::Mutex;

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn file_with(f: impl FnOnce(&mut serde_json::Value)) -> String {
    let mut v: serde_json::Value = serde_json::from_str(prices::BUILT_IN).unwrap();
    f(&mut v);
    v.to_string()
}

fn dir(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("cs-prices-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// The built-in list is the website's file, with the rows checked against the pricing page (u15
/// pins every column) and the four models to pick in order.
#[test]
fn p1_the_built_in_list_is_the_website_file() {
    let _g = ONE_AT_A_TIME.lock().unwrap();
    prices::reset_to_built_in();
    let t = prices::parse(prices::BUILT_IN).expect("the website file is sound");
    assert_eq!(t.version, prices::PRICES_VERSION);
    assert_eq!(prices::version(), prices::PRICES_VERSION);
    assert_eq!(t.prices.len(), 21);
    assert_eq!(prices::all().len(), 21);
    let ids: Vec<String> = prices::picks().into_iter().map(|m| m.id).collect();
    assert_eq!(ids, ["opus", "sonnet", "haiku", "fable"]);
    let haiku = prices::model_for("haiku").unwrap();
    assert_eq!(haiku.tag.unwrap()["ja"], "最速"); // zh-ok
}

/// Refused, and the list kept: another format, a price not above zero, a model to pick without
/// an alias or a label, not newer than the one in use.
#[test]
fn p2_unsound_or_older_files_are_refused() {
    let _g = ONE_AT_A_TIME.lock().unwrap();
    prices::reset_to_built_in();
    let bad = [
        file_with(|v| v["format"] = 2.into()),
        file_with(|v| {
            v["version"] = "2099-01-01".into();
            v["models"][0]["usd_per_mtok"]["input"] = (-1.0).into();
        }),
        file_with(|v| {
            v["version"] = "2099-01-01".into();
            v["models"][0]["usd_per_mtok"]["output"] = 0.0.into();
        }),
        file_with(|v| {
            v["version"] = "2099-01-01".into();
            v["models"][1].as_object_mut().unwrap().remove("alias");
        }),
        file_with(|v| {
            v["version"] = "2099-01-01".into();
            v["models"][1]["label"] = "".into();
        }),
        "not json".to_string(),
    ];
    let d = dir("p2");
    for (i, f) in bad.iter().enumerate() {
        assert!(prices::accept(f, &d).is_err(), "file {i} taken");
        assert_eq!(prices::version(), prices::PRICES_VERSION, "file {i}");
    }
    // Sound but not newer: kept as it is, nothing saved.
    let same = file_with(|_| {});
    assert_eq!(prices::accept(&same, &d), Ok(false));
    let older = file_with(|v| v["version"] = "2026-01-01".into());
    assert_eq!(prices::accept(&older, &d), Ok(false));
    assert!(!d.join("prices.json").exists());
    assert_eq!(prices::version(), prices::PRICES_VERSION);
}

/// A newer file from a `file://` address (a local test): taken, saved, its
/// prices used for requests from now on and its model list sent to the phones at once.
#[test]
fn p3_a_newer_file_is_taken_and_the_models_go_out() {
    let _g = ONE_AT_A_TIME.lock().unwrap();
    prices::reset_to_built_in();
    let d = dir("p3");
    let before = prices::cost(
        prices::price_of("claude-opus-5-5").unwrap(),
        false,
        1_000_000,
        0,
        0,
        0,
    );
    let newer = file_with(|v| {
        v["version"] = "2026-11-20.1".into();
        v["models"][0]["usd_per_mtok"]["input"] = 6.0.into();
        v["models"][0]["label"] = "Opus 5.5 (new)".into();
    });
    let src = d.join("v1.json");
    std::fs::write(&src, &newer).unwrap();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let text = rt
        .block_on(prices::fetch(&format!("file://{}", src.display())))
        .unwrap();
    assert_eq!(prices::accept(&text, &d), Ok(true));
    assert_eq!(prices::version(), "2026-11-20.1");
    assert!(d.join("prices.json").exists(), "kept for the next start");
    let after = prices::cost(
        prices::price_of("claude-opus-5-5").unwrap(),
        false,
        1_000_000,
        0,
        0,
        0,
    );
    assert_eq!((before.usd(), after.usd()), (4.0, 6.0));

    // The phones get the new list right away (computer.models in the ledger).
    let me = pocketpane_crypto::Me {
        id: "d_pc_1".into(),
        agree_priv: [7; 32],
    };
    let mut e = pocketpane_core::engine::Engine::new(me, vec![], "ep1", 1_794_298_920_000);
    e.set_models_for_test();
    let models = |e: &pocketpane_core::engine::Engine| {
        e.ledger().snapshot().computer.unwrap().models.unwrap()
    };
    assert_eq!(models(&e)[0].label, "Opus 5.5 (new)");
    prices::reset_to_built_in();
    assert!(e.models_changed());
    assert_eq!(models(&e)[0].label, "Opus 5.5");
    assert!(!e.models_changed(), "same list: nothing sent");
}

/// The saved file is used first at the next start; an unreadable or older one is ignored.
#[test]
fn p4_the_saved_file_is_used_at_start() {
    let _g = ONE_AT_A_TIME.lock().unwrap();
    prices::reset_to_built_in();
    let d = dir("p4");
    prices::load_saved(&d);
    assert_eq!(prices::version(), prices::PRICES_VERSION, "nothing saved");
    std::fs::write(d.join("prices.json"), "garbage").unwrap();
    prices::load_saved(&d);
    assert_eq!(prices::version(), prices::PRICES_VERSION, "unreadable");
    let newer = file_with(|v| v["version"] = "2026-12-01".into());
    std::fs::write(d.join("prices.json"), newer).unwrap();
    prices::load_saved(&d);
    assert_eq!(prices::version(), "2026-12-01");
    prices::reset_to_built_in();
}
