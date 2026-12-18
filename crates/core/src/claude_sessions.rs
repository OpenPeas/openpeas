//! The person's Claude Code tasks from before CouchShip: read with the official Agent SDK's
//! `listSessions` and `getSessionMessages`, through the same helper as the model list
//! ([`crate::claude_models`]: the app's Node and `apps/desktop/helper/sessions.mjs`). Nothing
//! starts Claude Code, nothing is sent, no session is changed; our own programs still never open
//! the conversation files themselves.
//!
//! - `list`: every task Claude Code still keeps (it keeps 30 days), for the ledger at each start:
//!   title, folder, branch, when it started and last changed ([`crate::engine::Engine::past_sessions`]).
//! - `read`: one task's conversation, read when someone opens a task CouchShip has no conversation
//!   of. It is turned into the detail's words, commands and steps here ([`to_detail`]) and kept in
//!   memory only: not in the database, not on the relay, not on the phone.
//!
//! - `usage`: every model request of the tasks from before CouchShip: when, which model, the four
//!   token counts and which helper, never the words; read once, in runs of [`USAGE_BATCH`], and
//!   kept as day totals in the usage ([`crate::usage::Usage::set_past`]).
//!
//! - `recent` then `usage`: the same counts for the runs CouchShip's plugin never saw since the
//!   install (`claude -p --safe-mode`, `--setting-sources ""`), every few minutes
//!   ([`crate::engine::Engine::late_usage`]). Only sessions a program started.
//!
//! No helper (an Intel Mac, a build without it): nothing is filled in, and an opened task says why.

use pocketpane_ledger::{Ms, iso, parse_iso};
use pocketpane_protocol::sync::{CommandRun, Message, Step, Via, Who};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The tasks from before CouchShip are being read at this start ([`crate::daemon`]'s
/// `start_past_sessions`): the daily job waits for them (2026-12-18).
pub static READING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The script's name in the helper folder.
pub const SCRIPT: &str = "sessions.mjs";

/// How long one run may take (listing 3,000 tasks took 3.9 s on one Mac; the script gives
/// up at 25).
pub const TIMEOUT: Duration = Duration::from_secs(30);

/// The helper folder when it has this script ([`crate::claude_models::helper_dir_for`]).
pub fn helper_dir() -> Option<PathBuf> {
    crate::claude_models::helper_dir_for(SCRIPT)
}

/// One task Claude Code keeps, as `listSessions` gives it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct PastSession {
    /// The session (the window's id).
    pub id: String,
    /// The name the person gave it, else Claude Code's summary.
    #[serde(default)]
    pub title: String,
    /// Its folder.
    #[serde(default)]
    pub cwd: Option<String>,
    /// The branch it was on at the end.
    #[serde(default)]
    pub branch: Option<String>,
    /// When it started (ms).
    #[serde(default)]
    pub created: Option<Ms>,
    /// When its file last changed (ms). Not when it was last worked in: files get touched all at
    /// once (1,261 sessions at one moment, 2026-12-08), so only used to tell which
    /// past tasks took their time from it before ([`crate::engine::Engine::past_to_time`]).
    #[serde(default)]
    pub modified: Option<Ms>,
    /// When its last message was written (ms): read with `last` for the ones that come in
    /// ([`last_said`]); its last activity. Not in the list itself.
    #[serde(default)]
    pub said: Option<Ms>,
    /// `recent` only: a person's window, not a program's run. Its plugin counts it; what the plugin could not tell
    /// the core (the core was away) is filled in from the record.
    #[serde(default)]
    pub people: bool,
}

/// One piece of a conversation as the script hands it: `you`, `claude`, `tool` (a call, with its
/// `id`, `name` and the few parts of its input shown) or `result` (whether the call with `id`
/// failed).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Item {
    /// The kind.
    pub t: String,
    /// When, as Claude Code wrote it.
    #[serde(default)]
    pub at: Option<String>,
    /// The words.
    #[serde(default)]
    pub text: Option<String>,
    /// The call's id.
    #[serde(default)]
    pub id: Option<String>,
    /// The tool.
    #[serde(default)]
    pub name: Option<String>,
    /// The call's input, only `command`, `file_path`, `notebook_path`, `path`, `pattern`,
    /// `description`, `url`, `query`.
    #[serde(default)]
    pub input: Option<HashMap<String, String>>,
    /// The call failed.
    #[serde(default)]
    pub error: Option<bool>,
}

/// One window's conversation as `read` hands it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Talk {
    /// The window (session).
    pub id: String,
    /// Its pieces; none when Claude Code has no such conversation any more.
    #[serde(default)]
    pub items: Vec<Item>,
}

#[derive(Deserialize)]
struct LastAt {
    id: String,
    at: Option<String>,
}

/// One model request from before CouchShip as `usage` hands it: when (ms), the model, input,
/// output, cache read and cache write tokens, and the helper's id ("" on the main loop).
pub type PastRequest = (Ms, String, u64, u64, u64, u64, String);

/// One session's requests from before CouchShip.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct PastUsage {
    /// The session (the window's id).
    pub id: String,
    /// Its requests.
    #[serde(default)]
    pub r: Vec<PastRequest>,
    /// Its folder, for one `listSessions` does not list (`usage_rest`).
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Deserialize)]
struct Out {
    sessions: Option<Vec<PastSession>>,
    talks: Option<Vec<Talk>>,
    last: Option<Vec<LastAt>>,
    usage: Option<Vec<PastUsage>>,
    error: Option<String>,
}

fn last_line(stdout: &str) -> Result<Out, String> {
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .ok_or("the helper said nothing")?;
    let out: Out = serde_json::from_str(line).map_err(|e| format!("the helper's answer: {e}"))?;
    match &out.error {
        Some(e) => Err(e.clone()),
        None => Ok(out),
    }
}

/// `list`'s output: the tasks, or why not.
pub fn parse_list(stdout: &str) -> Result<Vec<PastSession>, String> {
    last_line(stdout)?.sessions.ok_or_else(|| "no list".into())
}

/// `last`'s output: each session's last message time (ms), those that have one.
pub fn parse_last(stdout: &str) -> Result<HashMap<String, Ms>, String> {
    Ok(last_line(stdout)?
        .last
        .ok_or("no times")?
        .into_iter()
        .filter_map(|l| Some((l.id, parse_iso(l.at.as_deref()?)?)))
        .collect())
}

/// How many sessions one `last` run reads (each run within the script's 25 s).
pub const LAST_BATCH: usize = 60;

/// When each of `sessions` last had a message, in runs of [`LAST_BATCH`], two runs at a time (the
/// script reads each conversation whole: 906 took 57 s one run at a time on one Mac); a run
/// that fails leaves its sessions out (they fall back to when they started).
pub async fn last_said(
    dir: &Path,
    env: &[(String, String)],
    sessions: &[(String, Option<String>)],
) -> HashMap<String, Ms> {
    async fn runs(
        dir: &Path,
        env: &[(String, String)],
        sessions: &[(String, Option<String>)],
    ) -> HashMap<String, Ms> {
        let mut out = HashMap::new();
        for chunk in sessions.chunks(LAST_BATCH) {
            let mut args = vec!["last"];
            for (w, folder) in chunk {
                args.push(w);
                args.push(folder.as_deref().filter(|f| !f.is_empty()).unwrap_or("-"));
            }
            match run(dir, &args, env).await.and_then(|o| parse_last(&o)) {
                Ok(m) => out.extend(m),
                Err(e) => eprintln!("core: last message times not read: {e}"),
            }
        }
        out
    }
    let half = sessions.len().div_ceil(2);
    let (a, b) = sessions.split_at(half.min(sessions.len()));
    let (mut x, y) = tokio::join!(runs(dir, env, a), runs(dir, env, b));
    x.extend(y);
    x
}

/// How many sessions one `usage` run reads (3,051 took 65 s read at once on one Mac, the
/// slowest 2.2 s; a run stays well within the script's 25 s, and its memory goes when it ends).
pub const USAGE_BATCH: usize = 40;

/// `usage`'s output: each session's requests, or why not.
pub fn parse_usage(stdout: &str) -> Result<Vec<PastUsage>, String> {
    last_line(stdout)?.usage.ok_or_else(|| "no usage".into())
}

/// The requests before `before` (ms) of `sessions`, each with its folder, in runs of
/// [`USAGE_BATCH`] one after another. Any run that fails fails the whole: what is kept is all of it
/// or nothing, so it can be read again whole later.
pub async fn usage(
    dir: &Path,
    env: &[(String, String)],
    before: Ms,
    sessions: &[(String, Option<String>)],
) -> Result<Vec<PastUsage>, String> {
    let before = before.to_string();
    let mut out = vec![];
    for chunk in sessions.chunks(USAGE_BATCH) {
        let mut args = vec!["usage", before.as_str()];
        for (w, folder) in chunk {
            args.push(w);
            args.push(folder.as_deref().filter(|f| !f.is_empty()).unwrap_or("-"));
        }
        out.extend(parse_usage(&run(dir, &args, env).await?)?);
    }
    Ok(out)
}

/// The requests before `before` of every record file `listSessions` does not list, each
/// with its folder: money spent all the same.
pub async fn usage_rest(
    dir: &Path,
    env: &[(String, String)],
    before: Ms,
) -> Result<Vec<PastUsage>, String> {
    parse_usage(&run(dir, &["usage_rest", &before.to_string()], env).await?)
}

/// The sessions a program started (`claude -p`, the Agent SDK) that changed since `after` (ms).
pub async fn recent(
    dir: &Path,
    env: &[(String, String)],
    after: Ms,
) -> Result<Vec<PastSession>, String> {
    parse_list(&run(dir, &["recent", &after.to_string()], env).await?)
}

/// As [`usage`], for the runs the plugin never saw: a run of sessions that fails is read one by one
/// and the ones that still fail are left out, so that one broken conversation does not keep the
/// others from ever being counted. An error only when nothing at all could be read.
pub async fn usage_each(
    dir: &Path,
    env: &[(String, String)],
    before: Ms,
    sessions: &[(String, Option<String>)],
) -> Result<Vec<PastUsage>, String> {
    let mut out = vec![];
    let mut failed = None;
    for chunk in sessions.chunks(USAGE_BATCH) {
        if let Ok(read) = usage(dir, env, before, chunk).await {
            out.extend(read);
            continue;
        }
        for one in chunk {
            match usage(dir, env, before, std::slice::from_ref(one)).await {
                Ok(read) => out.extend(read),
                Err(e) => {
                    eprintln!("core: usage of one session not read: {e}");
                    failed = Some(e);
                }
            }
        }
    }
    match failed {
        Some(e) if out.is_empty() => Err(e),
        _ => Ok(out),
    }
}

/// `read`'s output: each window's pieces, or why not.
pub fn parse_read(stdout: &str) -> Result<Vec<Talk>, String> {
    last_line(stdout)?
        .talks
        .ok_or_else(|| "no conversations".into())
}

async fn run(dir: &Path, args: &[&str], env: &[(String, String)]) -> Result<String, String> {
    let tmp = std::env::temp_dir();
    let mut c = tokio::process::Command::new(dir.join("node"));
    c.arg(dir.join(SCRIPT))
        .args(args)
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
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.status.success() && stdout.trim().is_empty() {
        let err = String::from_utf8_lossy(&out.stderr);
        let first = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
        return Err(format!(
            "the helper failed: {}",
            first.chars().take(200).collect::<String>()
        ));
    }
    Ok(stdout)
}

/// Every task Claude Code keeps on this computer.
pub async fn list(dir: &Path, env: &[(String, String)]) -> Result<Vec<PastSession>, String> {
    parse_list(&run(dir, &["list"], env).await?)
}

/// Windows' conversations, as Claude Code keeps them, in one run: each window with its own folder
/// (a worktree's conversation is not found under its repository's).
pub async fn read(
    dir: &Path,
    env: &[(String, String)],
    windows: &[(String, Option<String>)],
) -> Result<Vec<Talk>, String> {
    let mut args = vec!["read"];
    for (w, folder) in windows {
        args.push(w);
        args.push(folder.as_deref().filter(|f| !f.is_empty()).unwrap_or("-"));
    }
    parse_read(&run(dir, &args, env).await?)
}

/// A conversation read from Claude Code, as the detail shows one ([`to_detail`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PastTalk {
    /// What was said, oldest first.
    pub messages: Vec<Message>,
    /// The steps that are not commands.
    pub steps: Vec<Step>,
    /// The commands.
    pub commands: Vec<CommandRun>,
}

impl PastTalk {
    /// Nothing in it.
    pub fn is_empty(&self) -> bool {
        self.messages.is_empty() && self.steps.is_empty() && self.commands.is_empty()
    }

    /// Another window's conversation of the same task with this one, all in time order.
    pub fn join(&mut self, other: PastTalk) {
        self.messages.extend(other.messages);
        self.steps.extend(other.steps);
        self.commands.extend(other.commands);
        self.messages.sort_by(|a, b| a.at.cmp(&b.at));
        self.steps.sort_by(|a, b| a.at.cmp(&b.at));
        self.commands.sort_by(|a, b| a.at.cmp(&b.at));
    }
}

/// What a step shows of a call: the file (inside `folder`, from it), else what it looks for.
fn step_of(kind: &str, input: &HashMap<String, String>, folder: Option<&str>) -> Step {
    let get = |k: &str| input.get(k).filter(|v| !v.trim().is_empty()).cloned();
    let file = match kind {
        "read" | "edit" => get("file_path")
            .or_else(|| get("notebook_path"))
            .or_else(|| get("path")),
        _ => None,
    }
    .map(|f| match folder {
        Some(d) => f
            .strip_prefix(&format!("{}/", d.trim_end_matches('/')))
            .map(String::from)
            .unwrap_or(f),
        None => f,
    });
    let what = match kind {
        "agent" => get("description"),
        "search" => get("pattern"),
        "web" => get("url").or_else(|| get("query")),
        _ => None,
    }
    .map(|w| w.chars().take(200).collect());
    Step {
        kind: kind.into(),
        file,
        what,
        at: String::new(),
        done_at: None,
        error: None,
    }
}

/// The step a tool makes, as the plugin's are (`engine::step_kind`).
fn kind_of(tool: &str) -> Option<&'static str> {
    match tool {
        "Read" | "NotebookRead" => Some("read"),
        "Grep" | "Glob" | "LS" => Some("search"),
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => Some("edit"),
        "Agent" | "Task" => Some("agent"),
        "WebFetch" | "WebSearch" => Some("web"),
        _ => None,
    }
}

/// Blocks the apps put in front of the person's typed words (the desktop app's
/// `<artifact-view-context …>` when an artifact is open, Claude Code's `<system-reminder>`): taken
/// out, the words after them kept.
const CONTEXT_BLOCKS: [&str; 2] = ["system-reminder", "artifact-view-context"];

/// `text` without the [`CONTEXT_BLOCKS`]; an unclosed one is left as it is.
fn without_context(text: &str) -> String {
    let mut rest = text.to_string();
    for tag in CONTEXT_BLOCKS {
        let close = format!("</{tag}>");
        while let Some(start) = rest.find(&format!("<{tag}")) {
            let Some(end) = rest[start..].find(&close) else {
                break;
            };
            rest.replace_range(start..start + end + close.len(), "");
        }
    }
    rest.trim().to_string()
}

/// The person's words as the page shows them, or none for what was not typed by them. The plugin
/// records only what the person typed in the box, never a slash command (`register.tsx`,
/// `prompt.submit` with `origin.kind == composer` and no `command`); a conversation read from
/// Claude Code's record holds the rest too, all put in the person's turn: a slash command and its
/// output (`<command-name>`, `<local-command-…>`), a schedule's run (`<scheduled-task`), work done
/// in the background (`<task-notification`), another session's or a helper's message
/// (`<cross-session-message`, `<agent-message`, `<side-sessions-event`), the summary a long
/// conversation goes on from, an interruption. Anything that starts with a tag, once the context
/// blocks are out, is one of those; pasted text (`<pasted_content`) is the person's own.
fn own_text(text: &str) -> Option<String> {
    let t = without_context(text);
    let t = pocketpane_ledger::own_words(&t).trim().to_string();
    let tagged = t.starts_with('<') && !t.starts_with("<pasted_content");
    if t.is_empty()
        || tagged
        || t.starts_with("Caveat: The messages below were generated")
        || t.starts_with("[Request interrupted by user")
        || t.starts_with("This session is being continued from a previous conversation")
    {
        return None;
    }
    Some(t)
}

/// The pieces of one conversation as the detail shows it: the person's words (as said on the
/// computer), Claude's words (a turn's words before a tool call marked `mid`, as the plugin's),
/// the commands (failed ones marked) and the other steps (a helper's with when it came back).
/// Times are written as the core writes them; a piece without one takes the one before it.
pub fn to_detail(items: &[Item], folder: Option<&str>) -> PastTalk {
    let mut out = PastTalk::default();
    // A call's place: a command (index) or a step (index), to mark its result.
    let mut calls: HashMap<String, (bool, usize)> = HashMap::new();
    let mut last_at = String::new();
    // Claude's words of this turn that a call followed: `mid`.
    let mut open_words: Vec<usize> = vec![];
    for it in items {
        let at = it
            .at
            .as_deref()
            .and_then(parse_iso)
            .map(iso)
            .unwrap_or_else(|| last_at.clone());
        if at.is_empty() {
            continue;
        }
        last_at = at.clone();
        match it.t.as_str() {
            "you" => {
                let Some(text) = it.text.as_deref().and_then(own_text) else {
                    continue;
                };
                open_words.clear();
                out.messages.push(Message {
                    who: Who::You,
                    via: Some(Via::Pc),
                    input: None,
                    text,
                    attachments: None,
                    images: None,
                    mid: None,
                    note: None,
                    at,
                    sent_at: None,
                    file: None,
                });
            }
            "claude" => {
                let text = it.text.clone().unwrap_or_default();
                if text.trim().is_empty() {
                    continue;
                }
                open_words.push(out.messages.len());
                out.messages.push(Message {
                    who: Who::Claude,
                    via: None,
                    input: None,
                    text,
                    attachments: None,
                    images: None,
                    mid: None,
                    note: None,
                    at,
                    sent_at: None,
                    file: None,
                });
            }
            "tool" => {
                let name = it.name.as_deref().unwrap_or("");
                let input = it.input.clone().unwrap_or_default();
                let placed = if name == "Bash" {
                    let Some(cmd) = input.get("command").filter(|c| !c.trim().is_empty()) else {
                        continue;
                    };
                    out.commands.push(CommandRun {
                        command: cmd.clone(),
                        at,
                        error: None,
                    });
                    Some((true, out.commands.len() - 1))
                } else if let Some(kind) = kind_of(name) {
                    let mut s = step_of(kind, &input, folder);
                    s.at = at;
                    out.steps.push(s);
                    Some((false, out.steps.len() - 1))
                } else {
                    None
                };
                if let (Some(p), Some(id)) = (placed, it.id.clone()) {
                    calls.insert(id, p);
                }
                // The words before a call are said mid-turn.
                for i in open_words.drain(..) {
                    out.messages[i].mid = Some(true);
                }
            }
            "result" => {
                let Some(&(cmd, i)) = it.id.as_ref().and_then(|id| calls.get(id)) else {
                    continue;
                };
                let failed = it.error == Some(true);
                if cmd {
                    if failed {
                        out.commands[i].error = Some(true);
                    }
                } else {
                    let s = &mut out.steps[i];
                    if failed {
                        s.error = Some(true);
                    }
                    if s.kind == "agent" {
                        s.done_at = Some(at);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_last_line() {
        let l = parse_list("noise\n{\"sessions\":[{\"id\":\"s1\",\"title\":\"Fix sign-in\",\"cwd\":\"/p\",\"branch\":\"fix\",\"created\":1,\"modified\":2}]}\n").unwrap();
        assert_eq!(l[0].title, "Fix sign-in");
        assert_eq!(l[0].modified, Some(2));
        assert_eq!(parse_list("{\"error\":\"nope\"}").unwrap_err(), "nope");
        assert!(parse_list("").is_err());
        let t = parse_read("{\"talks\":[{\"id\":\"s1\",\"items\":[]}]}").unwrap();
        assert_eq!((t[0].id.as_str(), t[0].items.len()), ("s1", 0));
    }

    #[test]
    fn only_what_the_person_typed() {
        for not_typed in [
            "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>",
            "<local-command-stdout>ok</local-command-stdout>",
            "<scheduled-task name=\"Is it alive\">Check every 15 minutes</scheduled-task>",
            "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>",
            "<agent-message from=\"local_1\">Done</agent-message>",
            "<cross-session-message from=\"local_2\">Sent back: four things to add</cross-session-message>",
            "<side-sessions-event>…</side-sessions-event>",
            "<system-reminder>x</system-reminder>\n<task-notification>…</task-notification>",
            "[Request interrupted by user]",
            "This session is being continued from a previous conversation that ran out of context.",
        ] {
            assert_eq!(own_text(not_typed), None, "{not_typed}");
        }
        assert_eq!(
            own_text("<system-reminder>x</system-reminder>\nfix it").as_deref(),
            Some("fix it")
        );
        assert_eq!(
            own_text(
                "<artifact-view-context id=\"a\">page</artifact-view-context>\nchange the color here"
            )
            .as_deref(),
            Some("change the color here"),
            "the desktop app's context in front of typed words"
        );
        assert!(own_text("<pasted_content>log</pasted_content> look at this").is_some());
    }
}
