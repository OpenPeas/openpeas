//! The models the person's own Claude Code offers: read with the official Agent SDK's
//! `supportedModels`, which only comes for Node and Python, so the Mac app carries Node (Apple
//! chips only) and a small script (`apps/desktop/helper/`) in `Contents/Resources/helper/`. The
//! script starts the person's own Claude Code, asks for its model list and stops: no message is
//! sent, no session kept, no settings file read. Where there is no helper (an Intel Mac, a build
//! without it, a test) or reading fails, the price file's models are used as before
//! ([`crate::prices`]).
//!
//! The same run reads Claude Code's own slash commands (`supportedCommands`): the list a task's
//! message box pops up when `/` is typed. With no settings file read it is the built-in ones only,
//! not the person's own skills: reading settings would start their plugins and hooks, CouchShip's
//! own plugin among them, which then reports a window.
//!
//! And the helpers a new task can be started as (`supportedAgents`): the same no settings, so
//! Claude Code's own seven, not the person's own (measured 2026-12-08: with the user settings read,
//! the person's own `SessionStart` and `SessionEnd` hooks run on every read, so no
//! settings are read at all).

use crate::prices::ClaudeModel;
use pocketpane_protocol::sync::{AgentInfo, SlashCommandInfo};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

/// The script's name in the helper folder.
pub const SCRIPT: &str = "models.mjs";

/// How long one read may take (Claude Code answers in a second or two; the script gives up at 25).
pub const TIMEOUT: Duration = Duration::from_secs(30);

/// The helper folder: `COUCHSHIP_HELPER_DIR` when set (tests, a self-built setup), else the app's
/// `Contents/Resources/helper` next to this program; `None` when it has no Node.
pub fn helper_dir() -> Option<PathBuf> {
    helper_dir_for(SCRIPT)
}

/// The same folder when it has Node and `script` (the past tasks' `sessions.mjs`,
/// [`crate::claude_sessions`]).
pub fn helper_dir_for(script: &str) -> Option<PathBuf> {
    let dir = match std::env::var_os("COUCHSHIP_HELPER_DIR") {
        Some(d) => PathBuf::from(d),
        // The app's Node is for Apple chips only: an Intel Mac uses the price file.
        None if !cfg!(target_arch = "aarch64") => return None,
        None => std::env::current_exe()
            .ok()?
            .parent()?
            .parent()?
            .join("Resources/helper"),
    };
    (dir.join("node").is_file() && dir.join(script).is_file()).then_some(dir)
}

#[derive(serde::Deserialize)]
struct Out {
    models: Option<Vec<ClaudeModel>>,
    #[serde(default)]
    commands: Option<Vec<SlashCommandInfo>>,
    #[serde(default)]
    agents: Option<Vec<AgentInfo>>,
    error: Option<String>,
}

/// What one run read: the models, and the slash commands and helpers when Claude Code listed them.
#[derive(Debug, Clone, PartialEq)]
pub struct Read {
    /// The models, at least one.
    pub models: Vec<ClaudeModel>,
    /// The slash commands, `None` when none were listed.
    pub commands: Option<Vec<SlashCommandInfo>>,
    /// The helpers, `None` when none were listed.
    pub agents: Option<Vec<AgentInfo>>,
}

static COMMANDS: RwLock<Option<Vec<SlashCommandInfo>>> = RwLock::new(None);
static AGENTS: RwLock<Option<Vec<AgentInfo>>> = RwLock::new(None);

/// Claude Code's helpers as last read (`computer.agents`); `None` when not read.
pub fn agents() -> Option<Vec<AgentInfo>> {
    AGENTS.read().ok().and_then(|c| c.clone())
}

/// Keeps the helpers read; an empty list counts as not read. True when they changed.
pub fn set_agents(list: Option<Vec<AgentInfo>>) -> bool {
    let list = list.filter(|l| !l.is_empty());
    match AGENTS.write() {
        Ok(mut c) if *c != list => {
            *c = list;
            true
        }
        _ => false,
    }
}

/// A helper's name `--agent` can be given as it is: what Claude Code lists (letters, digits, `-`,
/// `_`, `.`, `:` for a plugin's), never one that reads as an option.
pub fn agent_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

/// Claude Code's slash commands as last read (`computer.commands`); `None` when not read.
pub fn commands() -> Option<Vec<SlashCommandInfo>> {
    COMMANDS.read().ok().and_then(|c| c.clone())
}

/// Keeps the slash commands read; an empty list counts as not read. True when they changed.
pub fn set_commands(list: Option<Vec<SlashCommandInfo>>) -> bool {
    let list = list.filter(|l| !l.is_empty());
    match COMMANDS.write() {
        Ok(mut c) if *c != list => {
            *c = list;
            true
        }
        _ => false,
    }
}

/// How many slash commands a run read, for the log.
pub fn commands_count(r: &Read) -> usize {
    r.commands.as_ref().map_or(0, Vec::len)
}

/// The script's output (its last line): the models and commands, or why not.
pub fn parse(stdout: &str) -> Result<Read, String> {
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .ok_or("the helper said nothing")?;
    let out: Out = serde_json::from_str(line).map_err(|e| format!("the helper's answer: {e}"))?;
    match (out.models, out.error) {
        (Some(m), _) if !m.is_empty() => Ok(Read {
            models: m,
            commands: out.commands.filter(|c| !c.is_empty()),
            agents: out
                .agents
                .map(|a| {
                    a.into_iter()
                        .filter(|x| agent_name_ok(&x.name))
                        .collect::<Vec<_>>()
                })
                .filter(|a| !a.is_empty()),
        }),
        (_, Some(e)) => Err(e),
        _ => Err("Claude Code listed no model".into()),
    }
}

/// Runs the helper once: `node models.mjs <claude> <folder>` in a temporary folder, with `env`.
pub async fn read(dir: &Path, claude: &Path, env: &[(String, String)]) -> Result<Read, String> {
    let tmp = std::env::temp_dir();
    // It starts Claude Code: apart from CouchShip too.
    let mut c = crate::apart::command(dir.join("node"));
    c.arg(dir.join(SCRIPT))
        .arg(claude)
        .arg(&tmp)
        .current_dir(&tmp)
        .env_clear()
        .envs(env.iter().cloned())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let out = tokio::time::timeout(TIMEOUT, c.output())
        .await
        .map_err(|_| "the helper took too long".to_string())?
        .map_err(|e| format!("could not run the helper: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    match parse(&stdout) {
        Ok(m) => Ok(m),
        Err(e) if out.status.success() => Err(e),
        Err(e) => {
            let err = String::from_utf8_lossy(&out.stderr);
            let first = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
            Err(format!(
                "{e} {}",
                first.chars().take(200).collect::<String>()
            ))
        }
    }
}

/// `limits`' output (its last line): the 5-hour and 7-day limits, none when Claude Code could not
/// say (not a subscription, the official call renamed or gone).
pub fn parse_limits(stdout: &str) -> Result<Vec<crate::usage::RateLimit>, String> {
    #[derive(serde::Deserialize)]
    struct Limits {
        #[serde(default)]
        limits: Option<Vec<crate::usage::RateLimit>>,
        #[serde(default)]
        error: Option<String>,
    }
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .ok_or("the helper said nothing")?;
    let out: Limits =
        serde_json::from_str(line).map_err(|e| format!("the helper's answer: {e}"))?;
    match (out.limits, out.error) {
        (_, Some(e)) => Err(e),
        (l, None) => Ok(l
            .unwrap_or_default()
            .into_iter()
            .filter(|l| l.percent_used.is_finite())
            .collect()),
    }
}

/// How much of the 5-hour and 7-day limits is used, read without a message
/// (`node models.mjs <claude> <folder> limits`, the official SDK's `/usage` data): a new install
/// shows them at once instead of "no quota data yet" until a window
/// answers. The SDK marks the call as one that may change: when it does, nothing is read and the
/// windows' own measures stay the only source.
pub async fn limits(
    dir: &Path,
    claude: &Path,
    env: &[(String, String)],
) -> Result<Vec<crate::usage::RateLimit>, String> {
    let tmp = std::env::temp_dir();
    let mut c = crate::apart::command(dir.join("node"));
    c.arg(dir.join(SCRIPT))
        .arg(claude)
        .arg(&tmp)
        .arg("limits")
        .current_dir(&tmp)
        .env_clear()
        .envs(env.iter().cloned())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let out = tokio::time::timeout(TIMEOUT, c.output())
        .await
        .map_err(|_| "the helper took too long".to_string())?
        .map_err(|e| format!("could not run the helper: {e}"))?;
    parse_limits(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_limits() {
        let l = parse_limits(
            "{\"limits\":[{\"kind\":\"five_hour\",\"percent_used\":12.5,\"resets_at\":\"2026-12-18T09:00:00Z\"},{\"kind\":\"seven_day\",\"percent_used\":40}]}\n",
        )
        .unwrap();
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].kind, "five_hour");
        assert_eq!(l[1].resets_at, None);
        assert!(parse_limits("{\"limits\":null}").unwrap().is_empty());
        assert!(parse_limits("{\"error\":\"no\"}").is_err());
    }

    #[test]
    fn reads_the_last_line() {
        let m = parse(
            "noise\n{\"models\":[{\"value\":\"opus\",\"resolvedModel\":\"claude-opus-5-5\",\"displayName\":\"Opus 5.5\",\"overflow\":false,\"supportsEffort\":true}]}\n",
        )
        .unwrap();
        assert_eq!(m.models.len(), 1);
        assert_eq!(
            m.models[0].resolved_model.as_deref(),
            Some("claude-opus-5-5")
        );
        assert_eq!(m.commands, None);
    }

    #[test]
    fn reads_the_commands() {
        let m = parse(
            "{\"models\":[{\"value\":\"opus\",\"displayName\":\"Opus 5.5\"}],\"commands\":[{\"name\":\"compact\"},{\"name\":\"usage\",\"aliases\":[\"cost\"]}]}",
        )
        .unwrap();
        let c = m.commands.unwrap();
        assert_eq!(c.len(), 2);
        assert_eq!(c[1].aliases, vec!["cost".to_string()]);
        // An empty list is no list.
        let m =
            parse("{\"models\":[{\"value\":\"opus\",\"displayName\":\"Opus\"}],\"commands\":[]}")
                .unwrap();
        assert_eq!(m.commands, None);
    }

    #[test]
    fn reads_the_agents() {
        let m = parse(
            "{\"models\":[{\"value\":\"opus\",\"displayName\":\"Opus\"}],\"agents\":[{\"name\":\"Plan\",\"description\":\"x\"},{\"name\":\"--evil\"},{\"name\":\"my-plugin:reviewer\"}]}",
        )
        .unwrap();
        let names: Vec<_> = m.agents.unwrap().into_iter().map(|a| a.name).collect();
        assert_eq!(names, vec!["Plan", "my-plugin:reviewer"]);
        let m = parse("{\"models\":[{\"value\":\"opus\",\"displayName\":\"Opus\"}],\"agents\":[]}")
            .unwrap();
        assert_eq!(m.agents, None);
        assert!(agent_name_ok("general-purpose") && !agent_name_ok("a b") && !agent_name_ok(""));
    }

    #[test]
    fn an_error_or_nothing_is_an_error() {
        assert_eq!(parse("{\"error\":\"nope\"}").unwrap_err(), "nope");
        assert!(parse("").is_err());
        assert!(parse("{\"models\":[]}").is_err());
        assert!(parse("not json").is_err());
    }
}
