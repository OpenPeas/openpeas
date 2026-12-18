//! `claude --bg`: a new background task when the phone taps "start" (C15). Moved from the earlier
//! Node version, same rules:
//! - no shell; arguments one by one, the text as it is after `--`;
//! - the child's environment only keeps a short list, nothing of any Claude window's settings;
//! - the permission mode is always written (without it a background task runs without asking);
//! - timed out: killed and a failure, never taken as started;
//! - own branch (measured 2026-11-10): on → `--worktree {name}`; off, or not a git repository →
//!   `--settings '{"worktree":{"bgIsolation":"none"}}'` (without it the official one makes a
//!   worktree anyway). Both before `--`.

use std::future::Future;

/// `claude` was not found the last time it was looked for (B9 `no_claude`): at start and every
/// 5 minutes (daemon), and when starting a task fails with "not found".
pub static CLAUDE_MISSING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// The `claude --version` last seen (for the Mac's "plugin broken" screen and diagnostics).
pub static CLAUDE_VERSION: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Looks for `claude` once: sets [`CLAUDE_MISSING`] and [`CLAUDE_VERSION`].
pub async fn look_for_claude(claude: &std::path::Path) {
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        crate::apart::command(claude).arg("--version").output(),
    )
    .await;
    let v = match out {
        Ok(Ok(o)) if o.status.success() => Some(
            String::from_utf8_lossy(&o.stdout)
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_string(),
        ),
        _ => None,
    };
    CLAUDE_MISSING.store(v.is_none(), std::sync::atomic::Ordering::Relaxed);
    *CLAUDE_VERSION.lock().unwrap_or_else(|e| e.into_inner()) = v;
}

/// The `claude` new tasks start with (the daemon sets it; `claude` on the PATH otherwise).
pub static CLAUDE_PATH: std::sync::Mutex<Option<std::path::PathBuf>> = std::sync::Mutex::new(None);
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;

/// The part of [`ASK_FIRST`] and [`ASK_FIRST_CARRY_ON`] that says when and how to ask.
macro_rules! ask_first_rules {
    () => {
        "- Clear: you know what they want, and any choice left has an obvious or conventional answer. Start right away. Do not ask for confirmation, and mention the choices you made when you finish.
- Not clear: there is a choice only the user can make, and picking wrong would give them something they did not want. Before changing anything, ask with the AskUserQuestion tool, then carry on with the answers without asking for another go-ahead.
Never ask what you can find out from the project, its instructions or its history, and never ask just to be safe. Most small, specific tasks need no question. If the user said not to ask, do not ask.
When you ask:
- Ask everything in one call: only the questions that change the result, usually one or two, never more than four.
- Write for someone who does not read code, in the user's language. The question says what is being decided and why it is theirs to decide; it must make sense on its own on a phone, without your earlier messages.
- Give 2 to 4 options with short names. Each option's description says what they will get if they pick it and what it costs them. Put the one you recommend first and say in its name that you recommend it.
- Keep multiSelect false when you ask a single question: several picks for one question cannot be answered on the phone.
If a choice like this only turns up while you work, ask about it the same way then."
    };
}

/// The permission modes `--permission-mode` takes that we use.
pub const PERMISSION_MODES: [&str; 6] = [
    "manual",
    "auto",
    "plan",
    "acceptEdits",
    "bypassPermissions",
    "dontAsk",
];

/// Claude Code's own permission modes, as its windows and the desktop app name them (the phone and
/// the Mac offer these and nothing of our own). `dontAsk` is the command line's sixth, not in the
/// desktop app's picker: only what was allowed beforehand runs, the rest is refused without asking.
pub const APP_MODES: [&str; 6] = [
    "auto",
    "default",
    "acceptEdits",
    "plan",
    "bypassPermissions",
    "dontAsk",
];

/// The modes the Claude desktop app can hold for a session (its picker and its tool to switch a
/// session take these five, not `dontAsk`; checked 2026-12-08).
pub fn app_holds(mode: &str) -> bool {
    mode != "dontAsk"
}

/// A mode in the app's words → what `--permission-mode` takes (`default` is `manual` there).
pub fn cli_mode(mode: &str) -> Option<&'static str> {
    match mode {
        "auto" => Some("auto"),
        "default" | "manual" => Some("manual"),
        "acceptEdits" => Some("acceptEdits"),
        "plan" => Some("plan"),
        "bypassPermissions" => Some("bypassPermissions"),
        "dontAsk" => Some("dontAsk"),
        _ => None,
    }
}

/// What `--permission-mode` took → the mode in the app's words.
pub fn app_mode(cli: &str) -> &str {
    if cli == "manual" { "default" } else { cli }
}
/// Text is UTF-8 in everything a task started from CouchShip runs. An app opened from Finder has no
/// `LANG`, so neither has the background service Claude Code starts from it, and there `pbcopy` (what
/// Claude Code copies with) takes UTF-8 for Mac Roman: Chinese copied in a task came out garbled
/// (2026-12-09). Given with `--settings`, not in the child's environment: measured with 2.1.340, a
/// service already running keeps its own. Only the character set, so no program changes its language.
fn utf8() -> serde_json::Value {
    serde_json::json!({ "LC_CTYPE": "en_US.UTF-8" })
}
/// `--settings` for a new task; `in_place` is "own branch: off", the background task edits the
/// project folder itself.
pub fn new_task_settings(in_place: bool) -> String {
    let mut s = serde_json::json!({ "env": utf8() });
    if in_place {
        s["worktree"] = serde_json::json!({ "bgIsolation": "none" });
    }
    s.to_string()
}
/// What Claude Code's `acceptEdits` would run unasked that still asks in a matter someone entrusted
/// to me under "edit files without asking" (deleting asks in every mode). Documented: an explicit
/// ask rule prompts in every mode, `acceptEdits` included; any other command asks there anyway.
pub const TAKE_EDITS_ASK: [&str; 2] = ["Bash(rm *)", "Bash(rmdir *)"];

/// `--settings` for a new task with [`TAKE_EDITS_ASK`] added (a matter's task in `acceptEdits`).
pub fn take_edits_settings(settings: &str) -> String {
    let mut v: serde_json::Value =
        serde_json::from_str(settings).unwrap_or_else(|_| serde_json::json!({}));
    v["permissions"]["ask"] = serde_json::json!(TAKE_EDITS_ASK);
    v.to_string()
}

/// What a task started from CouchShip is told besides the person's words: clear enough → just do
/// it; something only the person can decide → ask with options before changing anything. Added with
/// the documented `--append-system-prompt`. English: the model reads it and asks in the person's
/// language. Since 2026-12-05 everything CouchShip starts carries it: a new task, today's
/// suggestion started, and a conversation carried on ([`ASK_FIRST_CARRY_ON`]: brought back, allowed
/// here, copied). Windows the person opens on the computer are not CouchShip's and get nothing.
pub const ASK_FIRST: &str = concat!(
    "# Before starting: is the task clear?\n",
    "The user sent this task from the CouchShip app on their phone, in a sentence or two. Look at the project first, then decide:\n",
    ask_first_rules!()
);
/// The same for a conversation carried on from CouchShip (`--resume`, with `--fork-session` for a
/// copy): what the person asks now is judged, with the conversation so far as context; the rules
/// are the same.
pub const ASK_FIRST_CARRY_ON: &str = concat!(
    "# Before carrying on: is what the user asks now clear?\n",
    "The user is carrying on this conversation from the CouchShip app on their phone, in a sentence or two. Use the conversation so far and the project, then decide about their new message:\n",
    ask_first_rules!()
);
/// [`ASK_FIRST`], [`ASK_FIRST_CARRY_ON`] as they are for a phone; for one sent on this computer,
/// with that in place of the phone; not known: only the app.
pub fn told_from(told: &str, from_phone: Option<bool>) -> String {
    match from_phone {
        Some(true) => told.into(),
        Some(false) => told.replacen("app on their phone", "app on this Mac", 1),
        None => told.replacen("app on their phone", "app", 1),
    }
}
/// `--settings` for a conversation carried on from CouchShip: a `SessionStart` hook that prints
/// [`ASK_FIRST_CARRY_ON`].
pub fn carry_on_settings(from_phone: Option<bool>) -> String {
    let quoted = format!(
        "'{}'",
        told_from(ASK_FIRST_CARRY_ON, from_phone).replace('\'', "'\\''")
    );
    serde_json::json!({
        "env": utf8(),
        "hooks": { "SessionStart": [ { "hooks": [
            { "type": "command", "command": format!("printf '%s\\n' {quoted}") }
        ] } ] }
    })
    .to_string()
}

/// The child's environment: the basics, and our own data folder (tests and development run the
/// core elsewhere; the task's plugin must find the same one). Nothing of Claude's or Anthropic's.
const ENV_KEEP: [&str; 9] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "COUCHSHIP_DATA_DIR",
];

/// The phone's choice → `--permission-mode`: ask and regular auto are `manual` (our hooks decide
/// per task later), official auto is `auto`, plan first is `plan` and only goes with ask or regular
/// auto. `None`: not a choice the phone has.
pub fn mode_for(tier: &str, plan_first: bool) -> Option<&'static str> {
    match (tier, plan_first) {
        ("ask" | "auto", false) => Some("manual"),
        ("ask" | "auto", true) => Some("plan"),
        ("official", false) => Some("auto"),
        _ => None,
    }
}

/// Only the variables on the short list, in its order.
pub fn clean_env(parent: impl IntoIterator<Item = (String, String)>) -> Vec<(String, String)> {
    let all: Vec<(String, String)> = parent.into_iter().collect();
    ENV_KEEP
        .iter()
        .filter_map(|k| all.iter().find(|(n, _)| n == k).cloned())
        .collect()
}

/// The PATH with the folders the official installers put `claude` in added at the end, when
/// missing: `~/.local/bin` (native installer) and `~/.claude/local` (older local install).
/// The installer writes its PATH line to `~/.zshrc`, which a login shell (`zsh -lc`, what the Mac
/// app reads) skips, and people who only use the desktop app never add it at all: found
/// 2026-12-01, after a restart the core started from a login item said "no Claude Code" while
/// `~/.local/bin/claude` was there. At the end, so a `claude` the person put first still wins.
pub fn with_claude_dirs(path: &str, home: &str) -> String {
    let mut dirs: Vec<String> = path
        .split(':')
        .filter(|d| !d.is_empty())
        .map(String::from)
        .collect();
    if !home.is_empty() {
        for d in [
            format!("{home}/.local/bin"),
            format!("{home}/.claude/local"),
        ] {
            if !dirs.contains(&d) {
                dirs.push(d);
            }
        }
    }
    dirs.join(":")
}

/// Where `claude` is: the first `claude` file in [`with_claude_dirs`]'s PATH; none there, the
/// native installer's `~/.local/bin/claude`, so one installed after CouchShip started is found
/// too ("look again" and new tasks, without a restart).
pub fn find_claude(path: &str, home: &str) -> PathBuf {
    let found = with_claude_dirs(path, home)
        .split(':')
        .map(|d| Path::new(d).join("claude"))
        .find(|p| p.is_file());
    match found {
        Some(p) => p,
        None if !home.is_empty() => Path::new(home).join(".local/bin/claude"),
        None => PathBuf::from("claude"),
    }
}

/// The folder is in a git repository: a `.git` (folder, or file in a worktree) here or above.
pub fn in_git_repo(dir: &Path) -> bool {
    dir.ancestors().any(|d| d.join(".git").exists())
}

/// The main checkout of a linked git worktree anywhere (`git worktree add`, Claude Code's
/// `.claude/worktrees/…`): its `.git` is a file saying `gitdir: <main>/.git/worktrees/<name>`.
/// `None` for a main checkout, a submodule or a folder outside git.
pub fn main_checkout(dir: &Path) -> Option<PathBuf> {
    for d in dir.ancestors() {
        let g = d.join(".git");
        if g.is_dir() {
            return None;
        }
        if g.is_file() {
            let s = std::fs::read_to_string(&g).ok()?;
            let to = s.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
            let to = if Path::new(to).is_absolute() {
                PathBuf::from(to)
            } else {
                d.join(to)
            };
            let to = to.to_string_lossy().into_owned();
            let i = to.find("/.git/worktrees/")?;
            return Some(PathBuf::from(&to[..i]));
        }
    }
    None
}

/// A worktree folder that is gone, made again at the same path from `branch` (see
/// [`Request::restore`]): from the nearest folder above it that is still there and in git, as
/// `git worktree prune` (git still lists the deleted one, and will not add it twice) then
/// `git worktree add <dir> <branch>`. The error in English, for the phone, as any other.
pub async fn restore_worktree(dir: &Path, branch: &str) -> Result<(), String> {
    let gone = || "the task's folder was deleted".to_string();
    let above = dir
        .ancestors()
        .skip(1)
        .find(|d| d.is_dir())
        .ok_or_else(gone)?;
    if !in_git_repo(above) || branch.is_empty() {
        return Err(gone());
    }
    let git = |args: Vec<&std::ffi::OsStr>| {
        let mut c = tokio::process::Command::new("git");
        c.arg("-C").arg(above).args(args);
        c.stdin(Stdio::null()).kill_on_drop(true);
        async move {
            match tokio::time::timeout(std::time::Duration::from_secs(60), c.output()).await {
                Ok(Ok(o)) if o.status.success() => Ok(()),
                Ok(Ok(o)) => Err(String::from_utf8_lossy(&o.stderr)
                    .lines()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("git failed")
                    .chars()
                    .take(160)
                    .collect::<String>()),
                Ok(Err(e)) => Err(format!("could not run git: {e}")),
                Err(_) => Err("git timed out".into()),
            }
        }
    };
    let os = |s: &'static str| std::ffi::OsStr::new(s);
    let _ = git(vec![os("worktree"), os("prune")]).await;
    let add = vec![
        os("worktree"),
        os("add"),
        dir.as_os_str(),
        std::ffi::OsStr::new(branch),
    ];
    git(add)
        .await
        .map_err(|e| format!("{}, and could not be made again: {e}", gone()))
}

/// The project a window's folder belongs to, as "which project to work in" lists it: a worktree (and any
/// folder inside one) goes by its main checkout, as the Claude sidebar shows it (every worktree
/// showed as a project, e.g. `youthful-moore-da08dc`). The path, it is in git, it is there.
pub fn project_folder(cwd: &str) -> (String, bool, bool) {
    let path = crate::engine::project_root(cwd);
    let path = main_checkout(Path::new(path))
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());
    let dir = Path::new(&path);
    let (git, exists) = (in_git_repo(dir), dir.is_dir());
    (path, git, exists)
}

/// 【Temporary rule】 the own branch's name is still to be decided:
/// `couchship-YYYYMMDD-HHMMSS-xxxx` (UTC here; the Node version used local time), lowercase
/// letters, digits and dashes only, never any of the person's words.
pub fn temp_worktree_name(now_ms: u64, rand4: &str) -> String {
    let secs = now_ms / 1000;
    let (y, m, d) = civil(secs / 86_400);
    let t = secs % 86_400;
    format!(
        "couchship-{y:04}{m:02}{d:02}-{:02}{:02}{:02}-{rand4}",
        t / 3600,
        t / 60 % 60,
        t % 60
    )
}

/// Days since 1970-01-01 → (year, month, day), proleptic Gregorian (Howard Hinnant's algorithm).
fn civil(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + u64::from(m <= 2), m, d)
}

/// What to start.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    /// The project folder.
    pub dir: PathBuf,
    /// The person's words, as they are.
    pub text: String,
    /// One of [`PERMISSION_MODES`].
    pub mode: String,
    /// Own branch on (only taken in a git repository).
    pub worktree: bool,
    /// Carry on this session (`--resume`, C16) instead of a new one.
    pub resume: Option<String>,
    /// With `resume`: in a copy with a new session id (`--fork-session`).
    pub fork: bool,
    /// With `resume`: the branch the window's folder had. A worktree folder deleted since (a
    /// cleanup removed it, the branch is still there) is made again from it at the same path (`git
    /// worktree add`), so the session comes back where it was, with its conversation ("merge" on
    /// tasks a week old only ever said "not sent").
    pub restore: Option<String>,
    /// The model picked (full name), none for Claude Code's own.
    pub model: Option<String>,
    /// The effort picked, none for Claude Code's own.
    pub effort: Option<String>,
    /// The helper to start as (`--agent`): only for a new session; one carried on keeps the one it
    /// was started as (Claude Code keeps it with the session, and the desktop app too once handed
    /// over: measured 2026-12-08).
    pub agent: Option<String>,
    /// With Claude in Chrome (`--chrome`), only for a new session.
    pub chrome: bool,
    /// Sent from a phone (true) or on this computer; none when not known. What the session is told
    /// says which.
    pub from_phone: Option<bool>,
}

/// A started background task.
#[derive(Debug, Clone, PartialEq)]
pub struct Started {
    /// The session id `claude --bg` printed (its short form, 8 hex digits, or the whole UUID).
    pub session: String,
    /// `worktree-{name}` when it got its own branch.
    pub branch: Option<String>,
}

/// The id `claude stop`, `attach` and `logs` take: the short form `claude --bg` prints (the first
/// 8 hex digits). A whole session UUID is refused by `claude stop` ("No session matching",
/// measured 2026-11-25).
pub fn short_id(session: &str) -> &str {
    session.split('-').next().unwrap_or(session)
}

/// Starts `claude --bg`.
pub struct Launcher {
    /// The `claude` program.
    pub claude: PathBuf,
    /// The child's whole environment (already [`clean_env`]).
    pub env: Vec<(String, String)>,
    /// Given up and killed after this.
    pub timeout: Duration,
    /// The own branch's name.
    pub worktree_name: Box<dyn Fn() -> String + Send + Sync>,
    /// Development: more arguments before `--` (`--plugin-dir …` until the plugin is installed, C21).
    pub extra: Vec<String>,
}

/// A boxed start, for the daemon's launch loop.
pub type StartFuture<'a> = Pin<Box<dyn Future<Output = Result<Started, String>> + Send + 'a>>;

impl Launcher {
    /// With our own data folder in `env` as well: `claude --bg` is run by Claude Code's own service,
    /// which does not hand on the environment it was asked from (measured 2026-12-12 with 2.1.346),
    /// so a development core's task said hello to the installed CouchShip instead.
    fn here(&self, settings: String) -> String {
        const DIR: &str = "COUCHSHIP_DATA_DIR";
        let dir = self.env.iter().find(|(k, _)| k == DIR);
        match (dir, serde_json::from_str::<serde_json::Value>(&settings)) {
            (Some((_, d)), Ok(mut v)) => {
                v["env"][DIR] = serde_json::json!(d);
                v.to_string()
            }
            _ => settings,
        }
    }

    /// The arguments for `r` (with `name` when it gets its own branch).
    pub fn args(&self, r: &Request, name: Option<&str>) -> Vec<String> {
        let mut a: Vec<String> = vec!["--bg".into(), "--permission-mode".into(), r.mode.clone()];
        a.extend(self.extra.iter().cloned());
        if let Some(m) = &r.model {
            a.extend(["--model".into(), m.clone()]);
        }
        if let Some(e) = &r.effort {
            a.extend(["--effort".into(), e.clone()]);
        }
        if let Some(id) = &r.resume {
            // The session has its own folder and branch already.
            a.extend(["--resume".into(), id.clone()]);
            if r.fork {
                a.push("--fork-session".into());
            }
            // Carried on from CouchShip: the same "ask first when unsure". Measured 2026-12-05 with 2.1.337:
            // `--append-system-prompt` does nothing with `--resume` (nor with `--fork-session`, in
            // `-p` or `--bg`); a `SessionStart` hook given with `--settings` does, its output added
            // for the model. Only this process has it: the person carrying the conversation on
            // themselves does not.
            a.extend([
                "--settings".into(),
                self.here(carry_on_settings(r.from_phone)),
            ]);
        } else {
            if let Some(n) = r
                .agent
                .as_deref()
                .filter(|n| crate::claude_models::agent_name_ok(n))
            {
                a.extend(["--agent".into(), n.into()]);
            }
            if r.chrome {
                a.push("--chrome".into());
            }
            a.extend([
                "--append-system-prompt".into(),
                told_from(ASK_FIRST, r.from_phone),
            ]);
            // Its name in the Claude desktop app's list once handed over, and in `claude agents`:
            // the person's words, not the folder's name (measured 2026-12-05 with 2.1.337: an
            // imported session shows the `--name` as its title).
            if let Some(n) = session_name(&r.text) {
                a.extend(["--name".into(), n]);
            }
            if let Some(n) = name {
                // Files given with the words are in the project's inbox, outside the worktree.
                let inbox = r.dir.join(crate::inbox::INBOX);
                if r.text.contains(&*inbox.to_string_lossy()) {
                    a.extend(["--add-dir".into(), inbox.to_string_lossy().into_owned()]);
                }
                // A matter someone entrusted (C3c): its own folder in the project's inbox of cards.
                if let Some(card) = crate::ask_take::cards_in(&r.dir, &r.text) {
                    a.extend(["--add-dir".into(), card.to_string_lossy().into_owned()]);
                }
                a.extend(["--worktree".into(), n.into()]);
            }
            let mut settings = new_task_settings(name.is_none());
            // A matter someone entrusted, run as "edit files without asking": deleting still asks.
            if r.mode == "acceptEdits" && crate::ask_take::cards_in(&r.dir, &r.text).is_some() {
                settings = take_edits_settings(&settings);
            }
            a.extend(["--settings".into(), self.here(settings)]);
        }
        a.extend(["--".into(), r.text.clone()]);
        a
    }

    /// Starts it; the error is in English, for the phone to show as it is.
    pub async fn start(&self, r: Request) -> Result<Started, String> {
        if !PERMISSION_MODES.contains(&r.mode.as_str()) {
            return Err(format!("unknown permission mode: {}", r.mode));
        }
        if !r.dir.is_dir() {
            match (&r.resume, &r.restore) {
                (Some(_), Some(branch)) => restore_worktree(&r.dir, branch).await?,
                _ => return Err("the project folder is not there".into()),
            }
        }
        let name = (r.resume.is_none() && r.worktree && in_git_repo(&r.dir))
            .then(|| (self.worktree_name)());
        let mut cmd = crate::apart::command(&self.claude);
        cmd.args(self.args(&r, name.as_deref()))
            .current_dir(&r.dir)
            .env_clear()
            .envs(self.env.iter().cloned())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => {
                CLAUDE_MISSING.store(true, std::sync::atomic::Ordering::Relaxed);
                "the claude command was not found".to_string()
            }
            _ => format!("could not start claude: {e}"),
        })?;
        let (mut out, mut err) = (
            child.stdout.take().expect("piped"),
            child.stderr.take().expect("piped"),
        );
        let run = async {
            let (mut o, mut e) = (String::new(), String::new());
            let _ = tokio::join!(out.read_to_string(&mut o), err.read_to_string(&mut e));
            (child.wait().await, o, e)
        };
        let (status, stdout, stderr) = match tokio::time::timeout(self.timeout, run).await {
            Ok(r) => r,
            Err(_) => return Err("starting claude timed out".into()),
        };
        let status = status.map_err(|e| format!("could not start claude: {e}"))?;
        if !status.success() {
            let first = stderr
                .lines()
                .find(|l| !l.trim().is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("claude exited with {status}"));
            return Err(first.chars().take(200).collect());
        }
        let session = session_id(&stdout).ok_or("claude gave no session id")?;
        Ok(Started {
            session,
            branch: name.map(|n| format!("worktree-{n}")),
        })
    }
}

/// A new task's display name: the first line of the person's words, spaces made one, at most 40
/// characters ("…" when cut). None when there are no words. A task for a matter somebody entrusted
/// is called what the matter is ([`crate::ask_take::named`]), not its fixed first sentence.
pub fn session_name(text: &str) -> Option<String> {
    let matter = crate::ask_take::named(text);
    let line = matter
        .as_deref()
        .or_else(|| text.lines().map(str::trim).find(|l| !l.is_empty()))?
        // Their words, as the value of `--name`: never read as an option.
        .trim_start_matches('-');
    let one = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.is_empty() {
        return None;
    }
    let n = one.chars().count();
    Some(if n > 40 {
        format!("{}…", one.chars().take(39).collect::<String>())
    } else {
        one
    })
}

/// The session id in `claude --bg`'s output: 8 hex digits, maybe the whole UUID.
fn session_id(out: &str) -> Option<String> {
    out.split(|c: char| !(c.is_ascii_hexdigit() || c == '-'))
        .find(|w| {
            let parts: Vec<&str> = w.split('-').collect();
            let hex = |s: &str, n: usize| s.len() == n && s.chars().all(|c| c.is_ascii_hexdigit());
            match parts.as_slice() {
                [a] => hex(a, 8),
                [a, b, c, d, e] => hex(a, 8) && hex(b, 4) && hex(c, 4) && hex(d, 4) && hex(e, 12),
                _ => false,
            }
        })
        .map(|w| w.to_lowercase())
}

#[cfg(test)]
mod folder_tests {
    use super::*;

    #[test]
    fn the_official_install_folders_are_added_at_the_end_once() {
        assert_eq!(
            with_claude_dirs("/opt/homebrew/bin:/usr/bin", "/h"),
            "/opt/homebrew/bin:/usr/bin:/h/.local/bin:/h/.claude/local"
        );
        // Already there (wherever): left where the person put it, not added twice.
        assert_eq!(
            with_claude_dirs("/h/.local/bin:/usr/bin", "/h"),
            "/h/.local/bin:/usr/bin:/h/.claude/local"
        );
        assert_eq!(with_claude_dirs("", "/h"), "/h/.local/bin:/h/.claude/local");
        assert_eq!(with_claude_dirs("/usr/bin", ""), "/usr/bin");
    }

    #[test]
    fn claude_is_found_on_the_path_then_in_the_install_folder() {
        let root = std::env::temp_dir().join(format!("pp-rs-find-claude-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, brew) = (root.join("h"), root.join("brew"));
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        std::fs::create_dir_all(&brew).unwrap();
        let (h, b) = (home.to_str().unwrap(), brew.to_str().unwrap());
        // Nowhere yet: where the official installer will put it.
        assert_eq!(find_claude(b, h), home.join(".local/bin/claude"));
        // Only in the install folder, which the PATH lacks (the 2026-12-01 case).
        std::fs::write(home.join(".local/bin/claude"), "").unwrap();
        assert_eq!(find_claude(b, h), home.join(".local/bin/claude"));
        // One on the PATH comes first.
        std::fs::write(brew.join("claude"), "").unwrap();
        assert_eq!(find_claude(b, h), brew.join("claude"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_worktree_anywhere_goes_by_its_main_checkout() {
        let root = std::env::temp_dir().join(format!("pp-rs-wt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let main = root.join("app");
        let wt = root.join("elsewhere/feature");
        std::fs::create_dir_all(main.join(".git/worktrees/feature")).unwrap();
        std::fs::create_dir_all(wt.join("src")).unwrap();
        std::fs::write(
            wt.join(".git"),
            format!(
                "gitdir: {}\n",
                main.join(".git/worktrees/feature").display()
            ),
        )
        .unwrap();
        assert_eq!(main_checkout(&wt.join("src")), Some(main.clone()));
        assert_eq!(main_checkout(&main), None, "the main checkout is itself");
        let (path, git, exists) = project_folder(wt.to_str().unwrap());
        assert_eq!(
            (path.as_str(), git, exists),
            (main.to_str().unwrap(), true, true)
        );
        // Claude Code's own worktrees go by the folder before `.claude/worktrees`, even when gone.
        let (path, _, exists) = project_folder("/nowhere/app/.claude/worktrees/x-1/sub");
        assert_eq!((path.as_str(), exists), ("/nowhere/app", false));
        let _ = std::fs::remove_dir_all(&root);
    }
}
