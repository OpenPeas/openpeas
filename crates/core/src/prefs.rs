//! The Mac's settings the core keeps (B6): kept in the store with the rest, shown in the UI state's
//! `settings`, changed by the UI's actions. Launch at login and the hotkey are done by the app; the
//! core only remembers them for display.

use serde::{Deserialize, Serialize};

/// The days work records may be kept (DSetRecords: 7, 30 or 90; 0 = "Don't record").
pub const RETENTION_CHOICES: [u32; 4] = [0, 7, 30, 90];

fn yes() -> bool {
    true
}
fn thirty() -> u32 {
    30
}
fn half_past_seven() -> String {
    "07:30".into()
}

/// The time kept before 2026-11-25 was when the daily job ran, 11:30 by default; it is now when the
/// batch reaches the phones, 7:30 by default. Nobody chose 11:30 for that: it was only the old
/// default, so it reads as the new one.
fn send_time<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let t = String::deserialize(d)?;
    Ok(if t == "11:30" { half_past_seven() } else { t })
}

/// The settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Prefs {
    /// System notifications on this computer when a window waits.
    #[serde(default = "yes")]
    pub notifications: bool,
    /// Daily suggestions on.
    #[serde(default)]
    pub daily: bool,
    /// When the batch reaches the phones (shown and notified there), local `HH:MM`; the batch is
    /// made earlier, when the person stops.
    #[serde(default = "half_past_seven", deserialize_with = "send_time")]
    pub daily_time: String,
    /// How many days work records stay (7, 30, 90).
    #[serde(default = "thirty")]
    pub retention_days: u32,
    /// The main window kept on top.
    #[serde(default)]
    pub pinned: bool,
    /// Opened at login (the app registers it with the system).
    #[serde(default)]
    pub launch_at_login: bool,
    /// The global shortcut that opens the mini window, as the app records it (`cmd+shift+k`).
    #[serde(default)]
    pub hotkey: Option<String>,
    /// Keep the Mac awake while a task runs, once changed in settings (else the config's).
    #[serde(default)]
    pub keep_awake: Option<bool>,
    /// Where the person uses Claude on this Mac, when they picked it in settings: `desktop` (the
    /// Claude desktop app) or `terminal`; none = told from where their windows run
    /// ([`crate::engine::Engine::home`]).
    #[serde(default)]
    pub home: Option<String>,
    /// No phone push while at the computer, once changed in settings (else the config's).
    #[serde(default)]
    pub presence_quiet: Option<bool>,
    /// The model (its alias) and effort the last new task was started with, from a phone or the
    /// Mac: the new task page shows them first everywhere.
    #[serde(default)]
    pub last_model: Option<String>,
    /// The effort picked with it (none: the model's own).
    #[serde(default)]
    pub last_effort: Option<String>,
    /// The permission mode of the latest window the person opened or switched themselves on this
    /// computer, in Claude Code's words: a new task from the phone or the Mac starts on it; none
    /// known = Claude Code's own `auto`.
    #[serde(default)]
    pub last_mode: Option<String>,
    /// The permission mode the last new task was started with, from a phone or the Mac, in Claude
    /// Code's words: the next new task page starts on it, before [`Prefs::last_mode`] (the page
    /// showing Bypass permissions because windows open on the computer ran in it; as the model, the
    /// effort and Chrome picked on that page are kept). None until one was started.
    #[serde(default)]
    pub new_mode: Option<String>,
    /// Whether the last new task was started with Claude in Chrome (`--chrome`),
    /// from a phone or the Mac; off until one was.
    #[serde(default)]
    pub last_chrome: bool,
    /// "Run" in a Claude desktop app window asks Claude in words to run the command ("Please run
    /// this command: ...") instead of the plugin running it word for word; a terminal window runs it
    /// word for word either way. Off by default: the fallback in case
    /// running word for word does not work in the desktop app (UI action `setRunDesktopAsWords`).
    #[serde(default)]
    pub run_desktop_as_words: bool,
}

/// A new install: daily suggestions on.
/// A store saved before keeps what it had: see [`Prefs::saved_before`].
impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            notifications: true,
            daily: true,
            daily_time: half_past_seven(),
            retention_days: 30,
            pinned: false,
            launch_at_login: false,
            hotkey: None,
            keep_awake: None,
            home: None,
            presence_quiet: None,
            last_model: None,
            last_effort: None,
            last_mode: None,
            new_mode: None,
            last_chrome: false,
            run_desktop_as_words: false,
        }
    }
}

impl Prefs {
    /// The settings of a store saved before they were kept (no `prefs` in it): an install from
    /// before, so daily suggestions stay off as they were (only new installs get them on).
    pub fn saved_before() -> Self {
        Prefs {
            daily: false,
            ..Prefs::default()
        }
    }
}

/// `HH:MM`, 00:00 to 23:59.
pub fn valid_time(t: &str) -> bool {
    let b = t.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return false;
    }
    let (h, m) = (t[..2].parse::<u32>(), t[3..].parse::<u32>());
    matches!((h, m), (Ok(h), Ok(m)) if h < 24 && m < 60)
}

#[cfg(test)]
mod tests {
    #[test]
    fn times() {
        assert!(super::valid_time("00:00") && super::valid_time("23:59"));
        assert!(
            !super::valid_time("24:00")
                && !super::valid_time("8:05")
                && !super::valid_time("ab:cd")
        );
    }
}
