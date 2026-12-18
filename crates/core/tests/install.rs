//! C21: install into Claude Code and take it out again, with the real `claude` pointed at an empty
//! temporary config folder (`CLAUDE_CONFIG_DIR`) — never the person's `~/.claude`.

use pocketpane_core::install::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn claude() -> Option<PathBuf> {
    let out = std::process::Command::new("sh")
        .args(["-c", "command -v claude"])
        .output()
        .ok()?;
    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!p.is_empty()).then(|| PathBuf::from(p))
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let name = e.file_name();
        if name == "types" || name == "node_modules" {
            continue;
        }
        let (a, b) = (e.path(), to.join(&name));
        if e.file_type().unwrap().is_dir() {
            copy_dir(&a, &b);
        } else {
            std::fs::copy(&a, &b).unwrap();
        }
    }
}

fn setup(name: &str) -> (PathBuf, Installer) {
    // On the Mac (where the app runs and test-all.sh runs) a missing claude is a failure, not a
    // silent pass; elsewhere these tests are marked ignored, so the count shows.
    let Some(claude) = claude() else {
        panic!("no claude on the PATH: install tests need it");
    };
    let root = PathBuf::from(format!("/tmp/pp-rs-install-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let market = root.join("market");
    copy_dir(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugin"),
        &market.join("couchship"),
    );
    write_market(&market, "couchship").unwrap();
    let env = ["HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "SHELL"]
        .iter()
        .filter_map(|k| std::env::var(k).ok().map(|v| (k.to_string(), v)))
        .collect();
    let i = Installer {
        claude,
        config_dir: Some(root.join("cfg")),
        market,
        backup_dir: root.join("data"),
        hook_command: "/Applications/CouchShip.app/Contents/MacOS/couchship-core hook".into(),
        env,
    };
    std::fs::create_dir_all(root.join("cfg")).unwrap();
    (root, i)
}

fn settings(root: &Path) -> Option<String> {
    std::fs::read_to_string(root.join("cfg/settings.json")).ok()
}

#[tokio::test]
#[cfg_attr(
    not(target_os = "macos"),
    ignore = "needs claude on the PATH: runs on the Mac"
)]
async fn i1_no_settings_before_none_after() {
    let (root, i) = setup("i1");
    assert!(settings(&root).is_none());
    let r = i.install().await;
    assert_eq!(r["ok"], true, "{r}");
    let s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    assert_eq!(s["enabledPlugins"]["couchship@couchship-local"], true);
    assert_eq!(
        s["hooks"]["PermissionRequest"][0]["hooks"][0]["command"],
        i.hook_command.as_str()
    );
    assert!(i.check().await.is_ok());
    // Installing again changes nothing (no second hook, the first backup kept).
    assert_eq!(i.install().await["ok"], true);
    let s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    assert_eq!(s["hooks"]["PermissionRequest"].as_array().unwrap().len(), 1);
    let r = i.uninstall().await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(
        settings(&root).is_none(),
        "no file before, none after: {:?}",
        settings(&root)
    );
    assert!(
        !root.join("cfg/plugins/cache/couchship-local").exists(),
        "the plugin's copy goes too"
    );
    let known = std::fs::read_to_string(root.join("cfg/plugins/known_marketplaces.json"))
        .unwrap_or_default();
    assert!(!known.contains("couchship-local"), "{known}");
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
#[cfg_attr(
    not(target_os = "macos"),
    ignore = "needs claude on the PATH: runs on the Mac"
)]
async fn i2_the_persons_settings_back_as_they_were_and_their_later_changes_kept() {
    let (root, i) = setup("i2");
    let theirs = "{\n  \"model\": \"haiku\",\n  \"hooks\": {\"PermissionRequest\": [{\"matcher\": \"Bash\", \"hooks\": [{\"type\": \"command\", \"command\": \"my-guard.sh\"}]}]}\n}\n";
    std::fs::write(root.join("cfg/settings.json"), theirs).unwrap();
    assert_eq!(i.install().await["ok"], true);
    let s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    let hooks = s["hooks"]["PermissionRequest"].as_array().unwrap();
    assert_eq!(hooks.len(), 2, "theirs kept, ours next to it");
    assert_eq!(hooks[0]["hooks"][0]["command"], "my-guard.sh");
    assert_eq!(s["model"], "haiku");
    // Nothing changed by them: exactly their file again, byte for byte.
    assert_eq!(i.uninstall().await["ok"], true);
    assert_eq!(settings(&root).as_deref(), Some(theirs));

    // They change something after installing: it stays, only ours goes.
    assert_eq!(i.install().await["ok"], true);
    let mut s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    s["theme"] = json!("dark");
    std::fs::write(
        root.join("cfg/settings.json"),
        serde_json::to_string_pretty(&s).unwrap(),
    )
    .unwrap();
    assert_eq!(i.uninstall().await["ok"], true);
    let s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    assert_eq!(
        (s["theme"].as_str(), s["model"].as_str()),
        (Some("dark"), Some("haiku"))
    );
    assert_eq!(s["hooks"]["PermissionRequest"].as_array().unwrap().len(), 1);
    assert_eq!(
        s["hooks"]["PermissionRequest"][0]["hooks"][0]["command"],
        "my-guard.sh"
    );
    assert!(s.get("enabledPlugins").is_none() && s.get("extraKnownMarketplaces").is_none());
    let _ = std::fs::remove_dir_all(&root);
}

/// What the previous version left (it named the plugin `pocketpane` and the core
/// `pocketpane-core`): the plugin installed from the same app folder, and its hook.
fn install_previous_version(root: &Path, i: &Installer) {
    let market = &i.market;
    let p = market.join("couchship/.claude-plugin/plugin.json");
    let new = std::fs::read_to_string(&p).unwrap();
    let mut v: Value = serde_json::from_str(&new).unwrap();
    v["name"] = json!("pocketpane");
    std::fs::write(&p, v.to_string()).unwrap();
    let m = market.join(".claude-plugin/marketplace.json");
    let new_m = std::fs::read_to_string(&m).unwrap();
    std::fs::write(
        &m,
        new_m.replace("\"name\":\"couchship\"", "\"name\":\"pocketpane\""),
    )
    .unwrap();
    for args in [
        vec![
            "plugin",
            "marketplace",
            "add",
            market.to_str().unwrap(),
            "--json",
        ],
        vec![
            "plugin",
            "install",
            "pocketpane@couchship-local",
            "--scope",
            "user",
            "--json",
        ],
    ] {
        let out = std::process::Command::new(&i.claude)
            .args(&args)
            .env("CLAUDE_CONFIG_DIR", root.join("cfg"))
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stdout)
        );
    }
    let mut s: Value = serde_json::from_str(&settings(root).unwrap()).unwrap();
    s["hooks"] = json!({"PermissionRequest": [{"matcher": "", "hooks": [{"type": "command",
        "command": "'/Applications/CouchShip.app/Contents/MacOS/pocketpane-core' hook", "timeout": 300}]}]});
    std::fs::write(root.join("cfg/settings.json"), s.to_string()).unwrap();
    // Its backup (no settings file before it), in the same data folder.
    std::fs::create_dir_all(&i.backup_dir).unwrap();
    std::fs::write(
        i.backup_dir.join("claude-settings-backup.json"),
        json!({ "existed": false, "text": null }).to_string(),
    )
    .unwrap();
    // The new app's folder: the plugin under its new name again.
    std::fs::write(&p, new).unwrap();
    std::fs::write(&m, new_m).unwrap();
}

#[tokio::test]
#[cfg_attr(
    not(target_os = "macos"),
    ignore = "needs claude on the PATH: runs on the Mac"
)]
async fn i3_installing_over_the_previous_version_replaces_its_plugin_and_hook() {
    let (root, i) = setup("i3");
    install_previous_version(&root, &i);
    let r = i.install().await;
    assert_eq!(r["ok"], true, "{r}");
    let s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    assert_eq!(
        s["enabledPlugins"]["couchship@couchship-local"], true,
        "{s}"
    );
    assert!(
        s["enabledPlugins"]
            .get("pocketpane@couchship-local")
            .is_none(),
        "{s}"
    );
    let hooks = s["hooks"]["PermissionRequest"].as_array().unwrap();
    assert_eq!(hooks.len(), 1, "the old hook replaced: {s}");
    assert_eq!(hooks[0]["hooks"][0]["command"], i.hook_command.as_str());
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
#[cfg_attr(
    not(target_os = "macos"),
    ignore = "needs claude on the PATH: runs on the Mac"
)]
async fn i4_uninstall_takes_out_the_previous_versions_plugin_and_hook_too() {
    let (root, i) = setup("i4");
    install_previous_version(&root, &i);
    let r = i.uninstall().await;
    assert_eq!(r["ok"], true, "{r}");
    let s = settings(&root).unwrap_or_default();
    assert!(!s.contains("pocketpane"), "{s}");
    assert!(!s.contains("couchship-local"), "{s}");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn i5_old_and_new_hook_commands_are_ours() {
    for c in [
        "'/Applications/CouchShip.app/Contents/MacOS/pocketpane-core' hook",
        "'/Applications/CouchShip.app/Contents/MacOS/couchship-core' hook",
        "/opt/x/couchship-core hook",
    ] {
        assert!(is_our_hook_command(c), "{c}");
    }
    for c in [
        "my-guard.sh",
        "'/x/couchship-core' run",
        "pocketpane-core-x hook",
    ] {
        assert!(!is_our_hook_command(c), "{c}");
    }
}

#[tokio::test]
#[cfg_attr(
    not(target_os = "macos"),
    ignore = "needs claude on the PATH: runs on the Mac"
)]
async fn i6_after_updating_the_app_the_previous_versions_entries_are_replaced_once() {
    let (root, i) = setup("i6");
    // Never installed: nothing to move, nothing written.
    assert_eq!(i.migrate().await, None);
    assert!(settings(&root).is_none());
    install_previous_version(&root, &i);
    let r = i
        .migrate()
        .await
        .expect("the previous version's entries are moved");
    assert_eq!(r["ok"], true, "{r}");
    let s: Value = serde_json::from_str(&settings(&root).unwrap()).unwrap();
    assert_eq!(
        s["enabledPlugins"]["couchship@couchship-local"], true,
        "{s}"
    );
    assert!(!s.to_string().contains("pocketpane"), "{s}");
    // Already moved: nothing more.
    assert_eq!(i.migrate().await, None);
    let _ = std::fs::remove_dir_all(&root);
}
