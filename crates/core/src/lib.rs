//! The desktop runtime, without any window: it runs whether or not the pane is open.
//!
//! Owns all of the desktop's I/O and feeds what it sees into the ledger:
//! - the local bridge the plugin in each Claude Code window talks to;
//! - the encrypted connection to the relay;
//! - the local store;
//! - starting official `claude` commands (such as `claude --bg`) in a clean environment.
//!
//! If the runtime stops, Claude Code keeps asking on the computer as usual: nothing is ever
//! approved by default.

/// Every line the core writes to its log starts with the time, UTC (without it nobody could tell
/// how slow a message was). Shadows the standard macro in this crate.
macro_rules! eprintln {
    ($($t:tt)*) => {
        $crate::log_line(&format!($($t)*))
    };
}

/// One line to the log (stderr), after the time.
pub fn log_line(s: &str) {
    use std::io::Write;
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let _ = writeln!(
        std::io::stderr().lock(),
        "{} {s}",
        pocketpane_ledger::iso(ms)
    );
}

pub mod apart;
pub mod ask;
pub mod ask_files;
pub mod ask_lang;
pub mod ask_log;
pub mod ask_send;
pub mod ask_take;
pub mod auto;
pub mod ci_time;
pub mod claude_models;
pub mod claude_sessions;
pub mod clone;
pub mod daemon;
pub mod daily;
pub mod diffread;
pub mod engine;
pub mod gitstate;
pub mod hookcmd;
pub mod i18n;
pub mod images;
pub mod inbox;
pub mod install;
pub mod kept;
pub mod launcher;
pub mod liveactivity;
pub mod outgoing;
pub mod outside;
pub mod pairing;
pub mod people;
pub mod people_tool;
pub mod plugins;
pub mod prefs;
pub mod presence;
pub mod prices;
pub mod quiet_ai;
pub mod record;
pub mod relay;
pub mod runtime;
pub mod store;
pub mod task_people;
pub mod testio;
pub mod ui;
pub mod usage;
