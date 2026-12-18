//! Putting CouchShip into Claude Code and taking it out again (C21): back up the user's settings,
//! add our plugin with the official commands (`claude plugin marketplace add`, `claude plugin
//! install`), add a plain fallback hook so windows already open can be answered before they reload,
//! check it took; and the reverse, leaving the settings as they were before — except what the
//! person changed since, which stays (only our own entries go).
//!
//! Tests point Claude Code at an empty config folder (`CLAUDE_CONFIG_DIR`), never the real one.

use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// The plugin's name (plugin/.claude-plugin/plugin.json).
pub const PLUGIN: &str = "couchship";
/// The previous version's name for the plugin: installing and uninstalling take it out (kept for
/// one version).
pub const OLD_PLUGIN: &str = "pocketpane";
/// The marketplace our plugin is listed in (a folder in the app).
pub const MARKET: &str = "couchship-local";

/// Where and with what.
pub struct Installer {
    /// The `claude` program.
    pub claude: PathBuf,
    /// Claude Code's config folder: `None` is the person's own (`~/.claude`); tests give a temporary one.
    pub config_dir: Option<PathBuf>,
    /// The marketplace folder (with `.claude-plugin/marketplace.json` listing [`PLUGIN`]).
    pub market: PathBuf,
    /// Where the backup goes (the core's data folder).
    pub backup_dir: PathBuf,
    /// The fallback hook's command (`{core} hook`).
    pub hook_command: String,
    /// The environment for `claude` (already cleaned).
    pub env: Vec<(String, String)>,
}

/// One step and how it went (the UI shows each).
fn step(name: &str, r: Result<(), String>) -> Value {
    match r {
        Ok(()) => json!({ "step": name, "ok": true }),
        Err(e) => json!({ "step": name, "ok": false, "error": e }),
    }
}

impl Installer {
    fn config(&self) -> PathBuf {
        match &self.config_dir {
            Some(d) => d.clone(),
            None => PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".claude"),
        }
    }

    fn settings_path(&self) -> PathBuf {
        self.config().join("settings.json")
    }

    fn backup_path(&self) -> PathBuf {
        self.backup_dir.join("claude-settings-backup.json")
    }

    async fn claude(&self, args: &[&str]) -> Result<Value, String> {
        let mut c = crate::apart::command(&self.claude);
        c.args(args)
            .env_clear()
            .envs(self.env.iter().cloned())
            .stdin(Stdio::null());
        if let Some(d) = &self.config_dir {
            c.env("CLAUDE_CONFIG_DIR", d);
        }
        let out = c.output().await.map_err(|e| format!("claude: {e}"))?;
        let text = String::from_utf8_lossy(&out.stdout);
        // `--json` prints one result line, last.
        let v = text
            .lines()
            .rev()
            .find_map(|l| serde_json::from_str::<Value>(l.trim()).ok())
            .unwrap_or(Value::Null);
        if out.status.success() && v["outcome"] == "ok" {
            Ok(v)
        } else {
            let msg = v["message"].as_str().map(String::from).unwrap_or_else(|| {
                String::from_utf8_lossy(&out.stderr)
                    .lines()
                    .next()
                    .unwrap_or("failed")
                    .to_string()
            });
            Err(msg)
        }
    }

    fn read_settings(&self) -> Option<String> {
        std::fs::read_to_string(self.settings_path()).ok()
    }

    fn write_settings(&self, v: &Value) -> Result<(), String> {
        let p = self.settings_path();
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())? + "\n";
        std::fs::write(&p, text).map_err(|e| e.to_string())
    }

    /// The fallback hook entry we add (and only that one is taken out again).
    fn our_hook(&self) -> Value {
        json!({ "matcher": "", "hooks": [{ "type": "command", "command": self.hook_command, "timeout": 300 }] })
    }

    /// Exactly the hook this installer writes.
    fn is_ours(&self, entry: &Value) -> bool {
        entry["hooks"]
            .as_array()
            .is_some_and(|h| h.iter().any(|x| x["command"] == self.hook_command.as_str()))
    }

    /// Any CouchShip fallback hook, the previous version's included ([`is_our_hook_command`]).
    fn is_any_of_ours(&self, entry: &Value) -> bool {
        self.is_ours(entry)
            || entry["hooks"].as_array().is_some_and(|h| {
                h.iter()
                    .any(|x| x["command"].as_str().is_some_and(is_our_hook_command))
            })
    }

    /// After the app is updated from the version with the old names: when this data folder
    /// installed us (its backup is there) and the settings still have the plugin under its old
    /// name or the hook of `pocketpane-core`, installs again so they are replaced by this
    /// version's. `None` when there is nothing to move. Another copy of `couchship-core` (a
    /// development build) is never touched here.
    pub async fn migrate(&self) -> Option<Value> {
        if !self.backup_path().exists() {
            return None;
        }
        let s: Value = self
            .read_settings()
            .and_then(|t| serde_json::from_str(&t).ok())?;
        let old_hook = s["hooks"]["PermissionRequest"].as_array().is_some_and(|a| {
            a.iter().any(|e| {
                e["hooks"].as_array().is_some_and(|h| {
                    h.iter().any(|x| {
                        x["command"].as_str().is_some_and(|c| {
                            is_our_hook_command(c) && c.contains("pocketpane-core")
                        })
                    })
                })
            })
        });
        if !old_hook && !self.old_plugin_installed() {
            return None;
        }
        Some(self.install().await)
    }

    /// Our plugin is in the settings.
    fn plugin_in_settings(&self) -> bool {
        self.read_settings()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .is_some_and(|s| {
                s["enabledPlugins"]
                    .get(format!("{PLUGIN}@{MARKET}"))
                    .is_some()
            })
    }

    /// The previous version's plugin is installed (`pocketpane@couchship-local`).
    fn old_plugin_installed(&self) -> bool {
        self.read_settings()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .is_some_and(|s| {
                s["enabledPlugins"]
                    .get(format!("{OLD_PLUGIN}@{MARKET}"))
                    .is_some()
            })
    }

    /// Takes out the previous version's plugin with the official command; if that fails, at
    /// least its entry in the settings goes.
    async fn remove_old_plugin(&self) -> Result<(), String> {
        if !self.old_plugin_installed() {
            return Ok(());
        }
        let id = format!("{OLD_PLUGIN}@{MARKET}");
        let r = self
            .claude(&["plugin", "uninstall", &id, "--scope", "user", "--json"])
            .await
            .map(|_| ());
        if self.old_plugin_installed() {
            let mut s: Value = self
                .read_settings()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_else(|| json!({}));
            if let Some(m) = s["enabledPlugins"].as_object_mut() {
                m.remove(&id);
            }
            self.write_settings(&s)?;
        }
        r.or(Ok(()))
    }

    /// What installing changes, for APD1 to show before the person taps.
    pub fn plan(&self) -> Value {
        json!({
            "settings": self.settings_path(),
            "backup": self.backup_path(),
            "marketplace": MARKET,
            "plugin": format!("{PLUGIN}@{MARKET}"),
            "hook": { "event": "PermissionRequest", "command": self.hook_command },
        })
    }

    /// Installs; each step in the report. Stops at the first step that fails.
    pub async fn install(&self) -> Value {
        let mut steps = vec![];
        // 1. The backup, once: a second install keeps the first backup (the state before us).
        let before = self.read_settings();
        let r = if self.backup_path().exists() {
            Ok(())
        } else {
            std::fs::create_dir_all(&self.backup_dir)
                .and_then(|()| {
                    std::fs::write(
                        self.backup_path(),
                        json!({ "existed": before.is_some(), "text": before }).to_string(),
                    )
                })
                .map_err(|e| e.to_string())
        };
        let ok = r.is_ok();
        steps.push(step("backup", r));
        if !ok {
            return json!({ "ok": false, "steps": steps });
        }
        // The previous version's plugin (same marketplace, old name) goes first.
        let _ = self.remove_old_plugin().await;
        // 2, 3. The official commands.
        let market = self.market.to_string_lossy().into_owned();
        for (name, args) in [
            (
                "marketplace",
                vec!["plugin", "marketplace", "add", market.as_str(), "--json"],
            ),
            (
                "plugin",
                vec![
                    "plugin",
                    "install",
                    &format!("{PLUGIN}@{MARKET}"),
                    "--scope",
                    "user",
                    "--json",
                ],
            ),
        ] {
            let args: Vec<&str> = args.iter().map(|s| s.as_ref()).collect();
            let r = self.claude(&args).await.map(|_| ());
            let ok = r.is_ok();
            steps.push(step(name, r));
            if !ok {
                return json!({ "ok": false, "steps": steps });
            }
        }
        // 4. The fallback hook, next to what the person has (never replacing theirs).
        let r = (|| {
            let mut s: Value = self
                .read_settings()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_else(|| json!({}));
            let hooks = s
                .as_object_mut()
                .ok_or("settings.json is not an object")?
                .entry("hooks")
                .or_insert_with(|| json!({}));
            let list = hooks
                .as_object_mut()
                .ok_or("hooks is not an object")?
                .entry("PermissionRequest")
                .or_insert_with(|| json!([]));
            let arr = list
                .as_array_mut()
                .ok_or("PermissionRequest is not a list")?;
            // The previous version's hook (another program path) is replaced by ours.
            arr.retain(|e| self.is_ours(e) || !self.is_any_of_ours(e));
            if !arr.iter().any(|e| self.is_ours(e)) {
                arr.push(self.our_hook());
            }
            self.write_settings(&s)
        })();
        let ok = r.is_ok();
        steps.push(step("hook", r));
        if !ok {
            return json!({ "ok": false, "steps": steps });
        }
        // 5. Check it took.
        let r = self.check().await;
        let ok = r.is_ok();
        steps.push(step("check", r));
        if ok {
            // When: windows begun after this and still reached only by the hook are
            // `plugin_broken` (B9). The first install's time is kept.
            let f = self.backup_dir.join("installed-at");
            if !f.exists() {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let _ = std::fs::write(&f, now.to_string());
            }
            load_installed_at(&self.backup_dir);
        }
        json!({ "ok": ok, "steps": steps })
    }

    /// The plugin is installed and on, and our hook is in the settings.
    pub async fn check(&self) -> Result<(), String> {
        let s: Value = self
            .read_settings()
            .and_then(|t| serde_json::from_str(&t).ok())
            .ok_or("no settings")?;
        if s["enabledPlugins"][format!("{PLUGIN}@{MARKET}")] != true {
            return Err("the plugin is not on".into());
        }
        let hooked = s["hooks"]["PermissionRequest"]
            .as_array()
            .is_some_and(|a| a.iter().any(|e| self.is_ours(e)));
        if !hooked {
            return Err("the fallback hook is not in the settings".into());
        }
        Ok(())
    }

    /// Takes it all out; each step in the report. Goes on after a failing step (taking out as
    /// much as it can) and says which did not work.
    pub async fn uninstall(&self) -> Value {
        let mut steps = vec![];
        // The previous version's plugin, when it is there; then ours (not having ours is fine
        // when only the previous version's was installed).
        let old = self.old_plugin_installed();
        let r_old = self.remove_old_plugin().await;
        let r = self
            .claude(&[
                "plugin",
                "uninstall",
                &format!("{PLUGIN}@{MARKET}"),
                "--scope",
                "user",
                "--json",
            ])
            .await
            .map(|_| ());
        let r = match (old, r) {
            (true, Err(_)) if !self.plugin_in_settings() => r_old,
            (_, r) => r.and(r_old),
        };
        steps.push(step("plugin", r));
        let r = self
            .claude(&["plugin", "marketplace", "remove", MARKET, "--json"])
            .await
            .map(|_| ());
        steps.push(step("marketplace", r));
        // The official uninstall leaves the plugin's copy in the cache (2.1.322, tested in C21).
        let cache = self.config().join("plugins/cache").join(MARKET);
        let r = match std::fs::remove_dir_all(&cache) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
        steps.push(step("cache", r));
        let r = self.restore();
        steps.push(step("settings", r));
        let ok = steps.iter().all(|s| s["ok"] == true);
        json!({ "ok": ok, "steps": steps })
    }

    /// The settings as before installing: our hook and the empty entries the official commands
    /// leave go; when what remains is what the backup had, the backup's own text comes back (or
    /// no file, if there was none). What the person changed since stays.
    fn restore(&self) -> Result<(), String> {
        let backup: Value = std::fs::read_to_string(self.backup_path())
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .ok_or("no backup")?;
        let original: Option<String> = backup["text"].as_str().map(String::from);
        let orig_v: Value = original
            .as_deref()
            .and_then(|t| serde_json::from_str(t).ok())
            .unwrap_or_else(|| json!({}));
        let mut s: Value = self
            .read_settings()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_else(|| json!({}));
        if let Some(m) = s.as_object_mut() {
            if let Some(Value::Object(h)) = m.get_mut("hooks") {
                if let Some(Value::Array(a)) = h.get_mut("PermissionRequest") {
                    a.retain(|e| !self.is_any_of_ours(e));
                }
                drop_empty(h, &orig_v["hooks"], "PermissionRequest");
            }
            for k in ["hooks", "enabledPlugins", "extraKnownMarketplaces"] {
                drop_empty(m, &orig_v, k);
            }
        }
        let p = self.settings_path();
        if s == orig_v {
            match original {
                Some(t) => std::fs::write(&p, t).map_err(|e| e.to_string())?,
                None => {
                    let _ = std::fs::remove_file(&p);
                }
            }
        } else {
            self.write_settings(&s)?;
        }
        let _ = std::fs::remove_file(self.backup_path());
        Ok(())
    }
}

/// A CouchShip fallback hook's command: `<core> hook`, the core being `couchship-core` or the
/// previous version's `pocketpane-core` (kept for one version), the path quoted or not.
pub fn is_our_hook_command(command: &str) -> bool {
    let Some(prog) = command.strip_suffix(" hook") else {
        return false;
    };
    let prog = prog.trim().trim_matches('\'').trim_matches('"');
    let name = prog.rsplit('/').next().unwrap_or(prog);
    matches!(name, "couchship-core" | "pocketpane-core")
}

/// Takes out `key` when it is empty now and the original did not have it.
fn drop_empty(m: &mut Map<String, Value>, original: &Value, key: &str) {
    let empty = match m.get(key) {
        Some(Value::Object(o)) => o.is_empty(),
        Some(Value::Array(a)) => a.is_empty(),
        _ => false,
    };
    if empty && original.get(key).is_none() {
        m.remove(key);
    }
}

/// The marketplace manifest for the folder the app ships the plugin in.
pub fn write_market(dir: &Path, plugin_dir_name: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir.join(".claude-plugin"))?;
    std::fs::write(
        dir.join(".claude-plugin/marketplace.json"),
        json!({ "name": MARKET, "owner": { "name": "CouchShip" },
                "plugins": [{ "name": PLUGIN, "source": format!("./{plugin_dir_name}"),
                              "description": "Lets the CouchShip desktop app see this window and pass your answers back." }] })
        .to_string(),
    )
}

/// The daemon's installer (when it knows the app's plugin folder); the Mac UI's `installClaude`
/// and `uninstall` use it.
pub static INSTALLER: std::sync::OnceLock<Installer> = std::sync::OnceLock::new();

/// The core's data folder (`~/Library/Application Support/CouchShip`), for uninstall to delete.
pub static DATA_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Deletes this computer's CouchShip data (uninstall): everything in the data folder except the
/// sockets the core still answers on (`run/`), which go when it exits.
pub fn wipe_data(dir: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.file_name().is_some_and(|n| n == "run") {
            continue;
        }
        let r = if p.is_dir() {
            std::fs::remove_dir_all(&p)
        } else {
            std::fs::remove_file(&p)
        };
        r.map_err(|e| format!("{}: {e}", p.display()))?;
    }
    Ok(())
}

/// When CouchShip was put into Claude Code (ms; 0 not known): `installed-at` in the data folder.
pub static PLUGIN_INSTALLED_AT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Reads `installed-at` from the data folder into [`PLUGIN_INSTALLED_AT`].
pub fn load_installed_at(dir: &Path) {
    let v = std::fs::read_to_string(dir.join("installed-at"))
        .ok()
        .and_then(|t| t.trim().parse().ok())
        .unwrap_or(0);
    PLUGIN_INSTALLED_AT.store(v, std::sync::atomic::Ordering::Relaxed);
}

/// The version of the plugin in a marketplace folder (its first plugin's `plugin.json`).
pub fn bundled_version(market: &Path) -> Option<String> {
    let m: Value = serde_json::from_str(
        &std::fs::read_to_string(market.join(".claude-plugin/marketplace.json")).ok()?,
    )
    .ok()?;
    let src = m["plugins"][0]["source"].as_str()?;
    let p: Value = serde_json::from_str(
        &std::fs::read_to_string(market.join(src).join(".claude-plugin/plugin.json")).ok()?,
    )
    .ok()?;
    p["version"].as_str().map(String::from)
}

#[cfg(test)]
mod wipe_tests {
    /// Uninstall deletes the data folder's contents but leaves `run/` (the sockets still answering).
    #[test]
    fn wipe_keeps_only_run() {
        let d = std::env::temp_dir().join(format!("cs-wipe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("run")).unwrap();
        std::fs::create_dir_all(d.join("pairing")).unwrap();
        std::fs::write(d.join("core.sqlite"), "x").unwrap();
        std::fs::write(d.join("pairing/record.json"), "x").unwrap();
        std::fs::write(d.join("run/ui.sock"), "").unwrap();
        super::wipe_data(&d).unwrap();
        let left: Vec<_> = std::fs::read_dir(&d)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from("run")]);
        assert!(
            super::wipe_data(&d.join("none")).is_ok(),
            "nothing there is fine"
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
