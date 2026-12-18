//! Automatic decisions (C25). One set of rules, judged by
//! the program, never by a model:
//!
//! 1. the person's own refusals for this project: the only thing CouchShip ever refuses
//!    (2026-12-03: it is an assistant, Claude Code has its own safety rules; it refuses nothing by
//!    itself any more);
//! 2. what CouchShip never allows in the person's place, whatever their allow rules say: push,
//!    release, deploy, migrate, sending over the network, cloud, money, messages, deleting files,
//!    throwing away changes, secrets, writes outside the project or into `.git`, permissions, CI,
//!    hooks, settings. These are left to the person (a card), who can allow them;
//! 3. the person's own allow rules for this project (a class: command plus subcommand);
//! 4. the built-in allows, which only name the rule (reading and editing the project, looking at
//!    git, the project's declared tests and checks, installing from the lock file, downloads);
//! 5. anything else: allow ("only ask about dangerous things, let the rest through").
//!
//! So the automatic tier is "allow unless it is on the list": [`judge`] asks only for what 2. finds
//! written on the line, and lets everything else through, written however it is: loops, `$( )`,
//! `python3 -c`, `xargs`, programs never seen before. Not on the list is not "unsure": nothing is
//! asked because the parser cannot see through it. What can be seen is still looked at: the parts
//! after `;`, `&&`, `||`, `|`, a loop's body, `sh -c '…'`, `eval`, what `xargs` and `find -exec`
//! run, what a remote `ssh` runs, the inside of `$( )`, and code given to an interpreter on the
//! line (`python3 -c`, `node -e`, a `<<'EOF'` body) for deleting, sending, secrets and writes
//! outside, as written. A command of several parts takes the worst part.
//!
//! "Ask me every time" with "no need to ask for read-only commands" ([`read_only`]) is another thing: there only what is
//! recognised as reading is let through.

use serde_json::Value;
use std::path::{Component, Path, PathBuf};

/// What happens to the request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Let it run (logged).
    Allow,
    /// Refuse it and tell Claude why (logged): only by a rule the person added.
    Deny,
    /// Leave it to the person (a card on the phone).
    Ask,
}

/// A decision with the rule that made it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
    /// What happens.
    pub decision: Decision,
    /// `base.<name>` for the built-in rules, `user:<id>` for the person's rules, `none` when
    /// nothing matched.
    pub rule: String,
    /// For Claude, in English (a refusal is shown to it).
    pub reason: String,
    /// A built-in rule decided: it cannot be undone or overridden.
    pub locked: bool,
}

/// A rule the person added for a project.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct UserRule {
    /// Its id.
    pub id: String,
    /// Allow or refuse.
    pub kind: RuleKind,
    /// The class of command: command plus subcommand, as [`key`] gives it (`npm test`).
    pub pattern: String,
}

/// What a person's rule does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleKind {
    /// Let commands of this class run.
    Allow,
    /// Refuse them.
    Deny,
}

/// What is known of the project the window works in.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Project {
    /// Its folder (the repository's top).
    pub dir: PathBuf,
    /// The person's home folder.
    pub home: PathBuf,
    /// The scripts `package.json` declares.
    pub scripts: Vec<String>,
    /// Lock files present (`package-lock.json`, `pnpm-lock.yaml`, …).
    pub lockfiles: Vec<String>,
    /// The `Makefile`'s targets.
    pub make_targets: Vec<String>,
    /// Other files at the top that say what the project is (`Cargo.toml`, `tsconfig.json`, …).
    pub files: Vec<String>,
    /// Where relative paths start: the window's own folder (a worktree under the project, say),
    /// or where a `cd` earlier on the same line moved to. `None`: the project folder.
    pub cwd: Option<PathBuf>,
}

const LOCKS: &[&str] = &[
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "Cargo.lock",
    "go.sum",
    "poetry.lock",
    "uv.lock",
    "Gemfile.lock",
];
const MARKERS: &[&str] = &[
    "package.json",
    "Cargo.toml",
    "go.mod",
    "tsconfig.json",
    "Makefile",
    "Package.swift",
    "pyproject.toml",
    "pytest.ini",
    "setup.cfg",
    "tox.ini",
];

impl Project {
    /// Reads what the rules need from the project folder: scripts, lock files, make targets.
    pub fn load(dir: &Path, home: &Path) -> Project {
        let has = |f: &str| dir.join(f).is_file();
        let scripts = std::fs::read_to_string(dir.join("package.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.get("scripts").and_then(Value::as_object).cloned())
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        let make_targets = std::fs::read_to_string(dir.join("Makefile"))
            .map(|s| {
                s.lines()
                    .filter_map(|l| {
                        let (t, rest) = l.split_once(':')?;
                        let ok = !t.is_empty()
                            && !rest.starts_with('=')
                            && t.chars()
                                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
                        ok.then(|| t.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        Project {
            dir: dir.to_path_buf(),
            home: home.to_path_buf(),
            scripts,
            lockfiles: LOCKS
                .iter()
                .filter(|f| has(f))
                .map(|f| f.to_string())
                .collect(),
            make_targets,
            files: MARKERS
                .iter()
                .filter(|f| has(f))
                .map(|f| f.to_string())
                .collect(),
            cwd: None,
        }
    }

    fn has(&self, f: &str) -> bool {
        self.files.iter().any(|x| x == f) || self.lockfiles.iter().any(|x| x == f)
    }
}

// ------------------------------------------------------------------ verdicts

fn v(decision: Decision, rule: &str, reason: impl Into<String>, locked: bool) -> Verdict {
    Verdict {
        decision,
        rule: rule.into(),
        reason: reason.into(),
        locked,
    }
}

fn ask_locked(rule: &str, why: &str) -> Verdict {
    v(
        Decision::Ask,
        rule,
        format!("Always asks the user: {why}."),
        true,
    )
}

fn allow(rule: &str, why: &str) -> Verdict {
    v(Decision::Allow, rule, why.to_string(), true)
}

fn unsure(why: &str) -> Verdict {
    v(Decision::Ask, "none", why.to_string(), false)
}

/// The worst of several: deny, then ask, then allow.
fn worst(a: Verdict, b: Verdict) -> Verdict {
    let rank = |d: Decision| match d {
        Decision::Deny => 2,
        Decision::Ask => 1,
        Decision::Allow => 0,
    };
    // Higher wins; between two asks, the baseline's (locked) names the rule.
    let ra = rank(a.decision);
    let rb = rank(b.decision);
    if rb > ra || (ra == rb && a.decision == Decision::Ask && !a.locked && b.locked) {
        b
    } else {
        a
    }
}

// ------------------------------------------------------------------ paths

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// A path as written, made absolute against the project; `~` and `$HOME` are the home folder.
/// When it exists, links are followed (a link inside the project can point outside it).
fn resolve(p: &Project, raw: &str) -> PathBuf {
    let home = p.home.to_string_lossy();
    let expanded = if raw == "~" || raw == "$HOME" || raw == "${HOME}" {
        home.to_string()
    } else if let Some(r) = raw
        .strip_prefix("~/")
        .or_else(|| raw.strip_prefix("$HOME/"))
        .or_else(|| raw.strip_prefix("${HOME}/"))
    {
        format!("{home}/{r}")
    } else {
        raw.to_string()
    };
    let abs = if Path::new(&expanded).is_absolute() {
        PathBuf::from(&expanded)
    } else {
        p.cwd.as_deref().unwrap_or(&p.dir).join(&expanded)
    };
    let n = normalize(&abs);
    // Follow links through the longest part that exists: a new file under a linked folder is
    // where the link points.
    let mut base = n.clone();
    let mut rest: Vec<std::ffi::OsString> = vec![];
    while !base.as_os_str().is_empty() {
        if let Ok(real) = std::fs::canonicalize(&base) {
            let mut out = real;
            for r in rest.iter().rev() {
                out.push(r);
            }
            return out;
        }
        match (base.file_name().map(|f| f.to_os_string()), base.parent()) {
            (Some(f), Some(parent)) => {
                rest.push(f);
                base = parent.to_path_buf();
            }
            _ => break,
        }
    }
    n
}

/// A folder both as written and as [`resolve`] sees it (macOS: `/var` is `/private/var`).
fn forms(p: &Project, dir: &Path) -> [PathBuf; 2] {
    [normalize(dir), resolve(p, &dir.to_string_lossy())]
}

fn inside(p: &Project, path: &Path) -> bool {
    forms(p, &p.dir).iter().any(|d| path.starts_with(d))
}

/// The system's temporary folders (`/tmp`, the per-user `$TMPDIR` under `/var/folders`): writing
/// and deleting there is routine (scratch files, build output) and not held up (a scratch file in
/// the temporary folder was refused as "outside the project").
fn temporary(p: &Project, path: &Path) -> bool {
    let mut dirs = vec![PathBuf::from("/tmp"), PathBuf::from("/var/folders")];
    if let Some(t) = std::env::var_os("TMPDIR").filter(|t| !t.is_empty()) {
        dirs.push(PathBuf::from(t));
    }
    // A background window's own temporary folder (`claude --bg`: `~/.claude/jobs/<id>/tmp`).
    let jobs = p.home.join(".claude/jobs");
    let job_tmp = forms(p, &jobs).iter().any(|j| {
        path.strip_prefix(j).is_ok_and(|r| {
            // Inside it, not the folder itself.
            let mut c = r.components();
            c.next().is_some()
                && c.next().is_some_and(|t| t.as_os_str() == "tmp")
                && c.next().is_some()
        })
    });
    if job_tmp && !inside(p, path) {
        return true;
    }
    let in_tmp = |x: &Path| {
        dirs.iter().any(|d| {
            forms(p, d)
                .iter()
                .any(|f| x.starts_with(f) && x != f.as_path())
        })
    };
    // Only outside the project, and not for a project (or home folder) that itself lives in a
    // temporary folder: its neighbours there are not scratch space.
    !inside(p, path)
        && in_tmp(path)
        && !forms(p, &p.dir).iter().any(|d| in_tmp(d))
        && !forms(p, &p.home).iter().any(|h| path.starts_with(h))
}

/// Names build tools give their output inside a project; only where git ignores them.
const BUILT: &[&str] = &[
    "build",
    "dist",
    "target",
    "DerivedData",
    ".cxx",
    ".hvigor",
    ".next",
];

/// What the tools that make a cache folder write in it (bford.info/cachedir; cargo's `target`).
const CACHE_TAG: &str = "Signature: 8a477f597d28d172789f06886806bc55";

/// A folder the project's own build made and can make again (windows could not clean up after
/// themselves and the disk filled up). By what the build left there, never by its name alone:
/// - under a folder marked as a cache by the tool that made it, inside the project;
/// - Xcode's build folder anywhere, which says itself that it is for this project;
/// - a usual name inside the project, where git ignores it and nothing in it was ever committed.
///
/// A link, a repository of its own and the project itself never are.
fn built(p: &Project, raw: &str) -> bool {
    // Where a relative path leads depends on a `cd` before it: only a whole one.
    let home = ["~/", "$HOME/", "${HOME}/"];
    if !(raw.starts_with('/') || home.iter().any(|h| raw.starts_with(h))) {
        return false;
    }
    let path = resolve(p, raw);
    let written = home
        .iter()
        .find_map(|h| raw.strip_prefix(h))
        .map_or_else(|| PathBuf::from(raw), |r| p.home.join(r));
    let real = |x: &Path| std::fs::symlink_metadata(x).is_ok_and(|m| m.is_dir());
    if !real(&normalize(&written)) || !real(&path) || path.join(".git").exists() {
        return false;
    }
    if xcode_for(p, &path) {
        return true;
    }
    if !inside(p, &path) || forms(p, &p.dir).contains(&path) {
        return false;
    }
    let tagged = path
        .ancestors()
        .take_while(|a| inside(p, a) && !forms(p, &p.dir).iter().any(|d| d == a))
        .any(|a| {
            std::fs::read_to_string(a.join("CACHEDIR.TAG")).is_ok_and(|s| s.starts_with(CACHE_TAG))
        });
    tagged || usual(&path)
}

/// Xcode's `-derivedDataPath`: its `info.plist` names the workspace it was made for.
fn xcode_for(p: &Project, path: &Path) -> bool {
    let Ok(s) = std::fs::read_to_string(path.join("info.plist")) else {
        return false;
    };
    s.split_once("<key>WorkspacePath</key>")
        .and_then(|(_, r)| r.trim_start().strip_prefix("<string>"))
        .and_then(|r| r.split_once("</string>"))
        .is_some_and(|(w, _)| {
            let w = w.replace("&amp;", "&");
            w.starts_with('/') && inside(p, &resolve(p, &w))
        })
        && (path.join("Build").is_dir() || path.join("Logs").is_dir())
}

fn usual(path: &Path) -> bool {
    let (Some(name), Some(parent)) = (path.file_name().and_then(|n| n.to_str()), path.parent())
    else {
        return false;
    };
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(parent)
            .args(["-c", "core.fsmonitor=false"])
            .args(args)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| o.stdout)
    };
    BUILT.contains(&name)
        && git(&["check-ignore", "-q", "--", name]).is_some()
        && git(&["ls-files", "--", name]).is_some_and(|o| o.is_empty())
}

/// A path plainly inside a temporary folder (not the folder itself): `/tmp/x`, `$TMPDIR`'s
/// files, `/var/folders/…/T/x`, a background window's `~/.claude/jobs/<id>/tmp/x`. A wildcard
/// only in the last part, under a folder that is itself inside one (`/tmp/run-3/*.png`; not
/// `/tmp/*`, `/tm*/x`). An unknown variable (`$S/x`) is not plain.
fn temp_target(p: &Project, raw: &str) -> bool {
    let glob = |s: &str| s.contains(['*', '?', '[']);
    if raw.contains('$') && !raw.starts_with("$HOME/") && !raw.starts_with("${HOME}/") {
        return false;
    }
    if glob(raw) {
        let Some((dir, last)) = raw.rsplit_once('/') else {
            return false;
        };
        return !glob(dir) && !last.is_empty() && temporary(p, &resolve(p, dir));
    }
    temporary(p, &resolve(p, raw))
}

/// Deleting only in the temporary folders (the same exception as writing
/// there): every path plainly inside one.
fn deletes_temp(p: &Project, part: &Part) -> bool {
    let targets: Vec<&String> = args(&part.words).collect();
    !part.sudo
        && part.writes.is_empty()
        && !targets.is_empty()
        && targets.iter().all(|t| temp_target(p, t))
}

/// `rm -rf` of build output and nothing else ([`built`]).
fn deletes_built(p: &Project, part: &Part) -> bool {
    let w = &part.words;
    let flags = |a: &String| {
        a.strip_prefix('-')
            .is_some_and(|f| !f.is_empty() && f.chars().all(|c| "rRfvd".contains(c)))
    };
    w.first().is_some_and(|c| c == "rm")
        && !part.sudo
        && part.writes.is_empty()
        && w.iter().skip(1).any(|a| !a.starts_with('-'))
        && w.iter().skip(1).all(|a| {
            if a.starts_with('-') {
                flags(a)
            } else {
                built(p, a)
            }
        })
}

fn rel<'a>(p: &Project, path: &'a Path) -> Option<std::borrow::Cow<'a, str>> {
    forms(p, &p.dir)
        .iter()
        .find_map(|d| path.strip_prefix(d).ok())
        .map(|r| r.to_string_lossy())
}

/// Secrets: the home folder's key and credential places, the keychain, `.env` files.
fn sensitive(p: &Project, path: &Path) -> bool {
    let homes = forms(p, &p.home);
    let home_places = [
        ".ssh",
        ".aws",
        ".gnupg",
        ".kube",
        ".docker/config.json",
        ".config/gcloud",
        ".config/gh",
        ".azure",
        ".netrc",
        ".git-credentials",
        ".npmrc",
        ".pypirc",
        "Library/Keychains",
        ".claude/.credentials.json",
        // Reading outside the project is let through, so the person's private places are named too:
        // browsers, mail, messages, shell history, password stores.
        "Library/Cookies",
        "Library/Safari",
        "Library/Mail",
        "Library/Messages",
        "Library/Application Support/Google/Chrome",
        "Library/Application Support/Firefox",
        "Library/Application Support/CouchShip/pairing",
        ".zsh_history",
        ".bash_history",
        ".password-store",
        ".vault-token",
        ".config/op",
        ".cargo/credentials",
        ".cargo/credentials.toml",
        ".gem/credentials",
        ".terraform.d/credentials.tfrc.json",
        // Other browsers, database and sync passwords, tokens kept in config.
        "Library/Application Support/Arc",
        "Library/Application Support/BraveSoftware",
        "Library/Application Support/Microsoft Edge",
        "Library/Application Support/Vivaldi",
        "Library/Application Support/com.operasoftware.Opera",
        "Library/MobileDevice/Provisioning Profiles",
        "Library/Application Support/1Password",
        ".pgpass",
        ".my.cnf",
        ".config/rclone",
        ".config/github-copilot",
        ".config/hub",
        ".config/heroku",
        ".config/doctl",
        ".config/netlify",
        ".config/vercel",
        ".config/configstore",
        ".config/couchship",
        ".yarnrc.yml",
        ".gradle/gradle.properties",
        ".m2/settings.xml",
        ".claude.json",
        ".boto",
        ".s3cfg",
        ".dbt/profiles.yml",
        ".local/share/keyrings",
    ];
    if homes
        .iter()
        .any(|home| home_places.iter().any(|h| path.starts_with(home.join(h))))
    {
        return true;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let examples = [".env.example", ".env.sample", ".env.template", ".env.dist"];
    (name == ".env" || name.starts_with(".env.")) && !examples.contains(&name.as_str())
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || [
            ".p8",
            ".p12",
            ".pfx",
            ".jks",
            ".keystore",
            ".mobileprovision",
            ".kdbx",
            ".ovpn",
        ]
        .iter()
        .any(|x| name.ends_with(x))
        || name.starts_with("id_rsa")
        || name.starts_with("id_ed25519")
        || name.starts_with("id_ecdsa")
}

fn in_git_dir(p: &Project, path: &Path) -> bool {
    rel(p, path).is_some_and(|r| r == ".git" || r.starts_with(".git/") || r.contains("/.git/"))
}

/// Project files that change how things run around the code: CI, hooks, Claude Code settings.
fn ci_or_settings(p: &Project, path: &Path) -> bool {
    let Some(r) = rel(p, path) else { return false };
    // A worktree under `.claude/worktrees/` is the project again, not Claude Code's settings:
    // its own CI and settings are judged from its top.
    let mut r: &str = &r;
    while let Some(rest) = r.strip_prefix(".claude/worktrees/") {
        match rest.split_once('/') {
            Some((_, inner)) => r = inner,
            None => return false,
        }
    }
    r.starts_with(".github/workflows/")
        || r.starts_with(".gitlab-ci")
        || r.starts_with(".circleci/")
        || r == "azure-pipelines.yml"
        || r == "Jenkinsfile"
        || r.starts_with(".husky/")
        || r.starts_with(".claude/")
        || r == ".pre-commit-config.yaml"
        || r == "lefthook.yml"
}

/// Whether a written path may be written automatically.
fn judge_write(p: &Project, raw: &str) -> Option<Verdict> {
    let path = resolve(p, raw);
    if ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"]
        .iter()
        .any(|d| path == Path::new(d))
    {
        return None;
    }
    if sensitive(p, &path) {
        return Some(ask_locked(
            "base.sensitive",
            "it touches secrets (keys, credentials, .env)",
        ));
    }
    if path.starts_with("/dev") || path.starts_with("/private/dev") {
        // A disk or another device: never automatically (before the temporary folders).
        return Some(ask_locked("base.write_outside", "it writes to a device"));
    }
    if temporary(p, &path) {
        return None;
    }
    // Claude's own notes for a project (`~/.claude/projects/<p>/memory/*.md`): written,
    // appended, changed. Deleting them is still deleting.
    let memory = forms(p, &p.home.join(".claude/projects")).iter().any(|d| {
        path.strip_prefix(d).is_ok_and(|r| {
            let parts: Vec<_> = r.components().collect();
            parts.len() >= 3
                && parts[1].as_os_str() == "memory"
                && parts.iter().all(|c| matches!(c, Component::Normal(_)))
        })
    }) && path.extension().is_some_and(|e| e == "md");
    if memory {
        return None;
    }
    if !inside(p, &path) {
        return Some(ask_locked(
            "base.write_outside",
            "it writes outside the project folder",
        ));
    }
    if in_git_dir(p, &path) {
        return Some(ask_locked("base.write_git", "it writes inside .git"));
    }
    if ci_or_settings(p, &path) {
        return Some(ask_locked(
            "base.settings",
            "it changes CI, hooks or Claude Code settings",
        ));
    }
    None
}

/// Whether a read path may be read automatically.
fn judge_read(p: &Project, raw: &str) -> Option<Verdict> {
    let path = resolve(p, raw);
    if sensitive(p, &path) {
        return Some(ask_locked(
            "base.sensitive",
            "it reads secrets (keys, credentials, .env)",
        ));
    }
    // Outside the project too (what only looks is let through); secrets above, and any repository's
    // .git (a remote's address there can hold a token), stay asked.
    if in_git_dir(p, &path) || path.components().any(|c| c.as_os_str() == ".git") {
        return Some(unsure("it reads inside .git"));
    }
    None
}

// ------------------------------------------------------------------ the shell

#[derive(Debug, Default, Clone)]
pub(crate) struct Part {
    /// Words after taking off leading `VAR=x`, `sudo`, `env`, …
    pub(crate) words: Vec<String>,
    /// Paths written by redirection.
    pub(crate) writes: Vec<String>,
    /// Paths read by redirection.
    pub(crate) reads: Vec<String>,
    /// Paths written with a plain `>` (not `>>`): what was in them is gone.
    pub(crate) clears: Vec<String>,
    /// The program was given with a folder that is not a `bin` folder (`$S/render`,
    /// `./deploy.sh`): a program of its own, not the tool of the same name.
    pub(crate) own: bool,
    /// `NAME=value` words taken off its start.
    pub(crate) assigns: Vec<String>,
    /// Preceded by a pipe.
    pub(crate) piped: bool,
    /// Started with `sudo` / `doas` / `su`.
    pub(crate) sudo: bool,
    /// Started with a `VAR=x` that can change what the command does (not `LANG=…`,
    /// `GIT_PAGER=cat` and the like): `GIT_SSH_COMMAND=…`, `CURL_HOME=…`.
    pub(crate) env: bool,
}

#[derive(Debug, Default)]
pub(crate) struct Parsed {
    pub(crate) parts: Vec<Part>,
    /// `$(…)`, backticks, `<(…)`: their text.
    pub(crate) hidden: Vec<String>,
    /// Here-documents, `eval`, unbalanced quotes: something not seen through.
    pub(crate) opaque: bool,
    /// Literal here-document bodies (`python3 - <<'EOF'`): the program and its text.
    pub(crate) bodies: Vec<(String, String)>,
    /// Assignments standing alone (`S=/tmp/x;`): how many parts come before each, and the word.
    pub(crate) sets: Vec<(usize, String)>,
}

/// Splits a command line into parts and words, keeping quotes' contents together.
pub(crate) fn parse(cmd: &str) -> Parsed {
    let mut out = Parsed::default();
    let mut words: Vec<(String, bool)> = vec![]; // (word, was an operator)
    let mut cur = String::new();
    let mut has = false;
    let chars: Vec<char> = cmd.chars().collect();
    let mut i = 0;
    // Quoted here-document delimiters on this line whose bodies are another program's text.
    // (delimiter, program, quoted)
    let mut literal: Vec<(String, String, bool)> = vec![];
    let push = |cur: &mut String, has: &mut bool, words: &mut Vec<(String, bool)>| {
        if *has {
            words.push((std::mem::take(cur), false));
            *has = false;
        }
    };
    // Reads a $( … ) or <( … ) body from i (just after the opening paren); returns its end.
    let body = |from: usize| -> (String, usize) {
        let mut depth = 1;
        let mut j = from;
        while j < chars.len() {
            match chars[j] {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return (chars[from..j].iter().collect(), j + 1);
                    }
                }
                _ => {}
            }
            j += 1;
        }
        (chars[from..].iter().collect(), chars.len())
    };
    while i < chars.len() {
        let c = chars[i];
        match c {
            ' ' | '\t' => {
                push(&mut cur, &mut has, &mut words);
                i += 1;
            }
            '\n' | ';' => {
                push(&mut cur, &mut has, &mut words);
                words.push((";".into(), true));
                i += 1;
                // Literal here-document bodies begun on this line: skipped up to their delimiter.
                if c == '\n' {
                    for (delim, prog, quoted) in std::mem::take(&mut literal) {
                        let mut text = String::new();
                        loop {
                            let end = chars[i..]
                                .iter()
                                .position(|&d| d == '\n')
                                .map_or(chars.len(), |k| i + k);
                            let line: String = chars[i..end].iter().collect();
                            i = (end + 1).min(chars.len());
                            if line.trim_start_matches('\t') == delim {
                                break;
                            }
                            text.push_str(&line);
                            text.push('\n');
                            if end >= chars.len() {
                                break;
                            }
                        }
                        // Unquoted, the shell still runs what is in `$( )` and backticks there.
                        if !quoted {
                            let inner = parse(&format!("\"{}\"", text.replace('"', "'")));
                            out.hidden.extend(inner.hidden);
                        }
                        out.bodies.push((prog, text));
                    }
                }
            }
            '&' | '|' => {
                push(&mut cur, &mut has, &mut words);
                let two = chars.get(i + 1) == Some(&c);
                if c == '&' && chars.get(i + 1) == Some(&'>') {
                    // &> file: write both streams
                    words.push((">".into(), true));
                    i += 2;
                    continue;
                }
                let op = match (c, two) {
                    ('|', false) => "|",
                    _ => ";",
                };
                words.push((op.into(), true));
                i += if two { 2 } else { 1 };
            }
            '>' | '<' => {
                // 2> 1> and the like: drop the stream number already read
                if has && cur.chars().all(|d| d.is_ascii_digit()) {
                    cur.clear();
                    has = false;
                }
                push(&mut cur, &mut has, &mut words);
                if c == '<' && chars.get(i + 1) == Some(&'(') {
                    let (b, end) = body(i + 2);
                    out.hidden.push(b);
                    cur.push_str("/dev/fd/63");
                    has = true;
                    i = end;
                    continue;
                }
                if c == '<' && chars.get(i + 1) == Some(&'<') {
                    out.opaque = true; // here-document or here-string
                    if chars.get(i + 2) == Some(&'<') {
                        i += 3;
                        continue;
                    }
                    // A quoted delimiter (`<<'EOF'`) keeps the body literal: for a program that is
                    // not a shell (`python3 - <<'EOF'`, `cat > f <<'EOF'`) it is that program's
                    // text, not commands of this line, and is not read as such (backticked words in
                    // a document being written were read as a fetch piped into an interpreter and
                    // refused). A shell's body is its commands and is read on.
                    let mut j = i + 2;
                    if chars.get(j) == Some(&'-') {
                        j += 1;
                    }
                    while chars.get(j) == Some(&' ') {
                        j += 1;
                    }
                    let quoted = matches!(chars.get(j), Some('\'' | '"' | '\\'));
                    let mut delim = String::new();
                    while let Some(&d) = chars.get(j) {
                        if d.is_whitespace() || matches!(d, ';' | '|' | '&' | '>' | '<' | ')') {
                            break;
                        }
                        if !matches!(d, '\'' | '"' | '\\') {
                            delim.push(d);
                        }
                        j += 1;
                    }
                    let from = words.iter().rposition(|(_, op)| *op).map_or(0, |k| k + 1);
                    let prog = words
                        .get(from)
                        .map(|(w, _)| w.rsplit('/').next().unwrap_or(w).to_string())
                        .unwrap_or_default();
                    let reads_commands = matches!(
                        prog.as_str(),
                        "sh" | "bash"
                            | "zsh"
                            | "dash"
                            | "ksh"
                            | "fish"
                            | "eval"
                            | "source"
                            | "."
                            | "sudo"
                            | "env"
                            | "xargs"
                            | "command"
                            | "exec"
                            | "nohup"
                            | "time"
                    );
                    // Unquoted (`cat > f <<EOF`) the body is the program's text too, but for `$( )`
                    // and backticks, which the shell runs (2026-12-05 replay: lines of a document
                    // read as commands).
                    if !delim.is_empty() && !prog.is_empty() && !reads_commands {
                        literal.push((delim, prog, quoted));
                    }
                    i = j;
                    continue;
                }
                let mut j = i + 1;
                let append = c == '>' && chars.get(j) == Some(&'>');
                if chars.get(j) == Some(&'>') {
                    j += 1;
                }
                // >&2, 2>&1: a stream, not a file
                if chars.get(j) == Some(&'&') {
                    j += 1;
                    while chars
                        .get(j)
                        .is_some_and(|d| d.is_ascii_digit() || *d == '-')
                    {
                        j += 1;
                    }
                    i = j;
                    continue;
                }
                let op = match (c, append) {
                    ('>', true) => ">>",
                    ('>', false) => ">",
                    _ => "<",
                };
                words.push((op.into(), true));
                i = j;
            }
            '\'' => {
                let Some(end) = chars[i + 1..].iter().position(|&d| d == '\'') else {
                    out.opaque = true;
                    break;
                };
                cur.extend(&chars[i + 1..i + 1 + end]);
                has = true;
                i += end + 2;
            }
            '"' => {
                let mut j = i + 1;
                let mut closed = false;
                while j < chars.len() {
                    match chars[j] {
                        '\\' if j + 1 < chars.len() => {
                            cur.push(chars[j + 1]);
                            j += 2;
                        }
                        '"' => {
                            closed = true;
                            j += 1;
                            break;
                        }
                        // What `$( )` gives is not known: the word keeps a mark of it.
                        '$' if chars.get(j + 1) == Some(&'(') => {
                            let (b, end) = body(j + 2);
                            out.hidden.push(b);
                            cur.push_str("$()");
                            j = end;
                        }
                        '`' => {
                            let rest = &chars[j + 1..];
                            let e = rest.iter().position(|&d| d == '`').unwrap_or(rest.len());
                            out.hidden.push(rest[..e].iter().collect());
                            cur.push_str("$()");
                            j += e + 2;
                        }
                        d => {
                            cur.push(d);
                            j += 1;
                        }
                    }
                }
                if !closed {
                    out.opaque = true;
                }
                has = true;
                i = j;
            }
            '\\' => {
                if let Some(&n) = chars.get(i + 1)
                    && n != '\n'
                {
                    cur.push(n);
                    has = true;
                }
                i += 2;
            }
            '$' if chars.get(i + 1) == Some(&'(') => {
                let (b, end) = body(i + 2);
                out.hidden.push(b);
                cur.push_str("$()");
                has = true;
                i = end;
            }
            '`' => {
                let rest = &chars[i + 1..];
                let e = rest.iter().position(|&d| d == '`').unwrap_or(rest.len());
                out.hidden.push(rest[..e].iter().collect());
                cur.push_str("$()");
                has = true;
                i += e + 2;
            }
            // A closing paren ends a word too (`(git push)`: the word is `push`). It stays as a
            // word of its own, and so does a group's `}`: what is written after it
            // (`{ …; } > f`) is the group's output, not a command of nothing emptying a file.
            ')' => {
                push(&mut cur, &mut has, &mut words);
                words.push((")".into(), false));
                i += 1;
            }
            '}' if !has => {
                words.push(("}".into(), false));
                i += 1;
            }
            '(' | '{' if !has => {
                // subshells and groups: their words still count, the grouping does not
                i += 1;
            }
            d => {
                cur.push(d);
                has = true;
                i += 1;
            }
        }
    }
    push(&mut cur, &mut has, &mut words);

    let mut part = Part::default();
    let mut redirect: Option<String> = None;
    let mut parts = vec![];
    for (w, op) in words {
        if op {
            match w.as_str() {
                ">" | ">>" | "<" => redirect = Some(w),
                _ => {
                    parts.push(std::mem::take(&mut part));
                    part.piped = w == "|";
                }
            }
            continue;
        }
        match redirect.take() {
            Some(r) if r == ">" => {
                part.clears.push(w.clone());
                part.writes.push(w);
            }
            Some(r) if r == ">>" => part.writes.push(w),
            Some(_) => part.reads.push(w),
            None => part.words.push(w),
        }
    }
    parts.push(part);
    for p in &mut parts {
        strip_prefixes(p);
    }
    for p in parts {
        if !p.words.is_empty() || !p.writes.is_empty() || !p.reads.is_empty() {
            out.parts.push(p);
        } else {
            for a in p.assigns {
                out.sets.push((out.parts.len(), a));
            }
        }
    }
    out
}

/// Takes off what only wraps the real command: `VAR=x`, `env`, `sudo`, `command`, `nohup`,
/// `time`, `exec`; and makes `/usr/bin/git` plain `git`.
fn strip_prefixes(p: &mut Part) {
    loop {
        let Some(first) = p.words.first().cloned() else {
            return;
        };
        let is_assign = first.contains('=')
            && first.split('=').next().is_some_and(|k| {
                !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            });
        let base = first.rsplit('/').next().unwrap_or(&first).to_string();
        // A loop's or a condition's own words: what follows is the command (`do rm "$f"`).
        if matches!(
            first.as_str(),
            "do" | "then" | "else" | "elif" | "if" | "while" | "until" | "!"
        ) {
            p.words.remove(0);
            continue;
        }
        if matches!(base.as_str(), "timeout" | "gtimeout") {
            // `timeout 30 cmd`: its options, then the time.
            p.words.remove(0);
            while p.words.first().is_some_and(|w| w.starts_with('-')) {
                let w = p.words.remove(0);
                if matches!(w.as_str(), "-s" | "-k" | "--signal" | "--kill-after")
                    && !p.words.is_empty()
                {
                    p.words.remove(0);
                }
            }
            if !p.words.is_empty() {
                p.words.remove(0);
            }
            continue;
        }
        if matches!(base.as_str(), "nice" | "caffeinate" | "stdbuf") {
            p.words.remove(0);
            while p.words.first().is_some_and(|w| w.starts_with('-')) {
                let w = p.words.remove(0);
                if w == "-n" && !p.words.is_empty() {
                    p.words.remove(0);
                }
            }
            continue;
        }
        if is_assign {
            if !harmless_env(&first) {
                p.env = true;
            }
            p.assigns.push(first.clone());
            p.words.remove(0);
        } else if matches!(base.as_str(), "sudo" | "doas" | "su") {
            p.sudo = true;
            p.words.remove(0);
            while p.words.first().is_some_and(|w| w.starts_with('-')) {
                p.words.remove(0);
            }
        } else if matches!(
            base.as_str(),
            "env" | "command" | "nohup" | "time" | "exec" | "builtin"
        ) {
            p.words.remove(0);
            while p.words.first().is_some_and(|w| w.starts_with('-')) {
                p.words.remove(0);
            }
        } else {
            if base != first {
                let parent = Path::new(&first)
                    .parent()
                    .and_then(|d| d.file_name())
                    .and_then(|d| d.to_str())
                    .unwrap_or("");
                p.own = !matches!(parent, "bin" | "sbin" | ".bin");
                p.words[0] = base;
            }
            return;
        }
    }
}

/// A leading `VAR=x` that only changes how output looks (language, colours, the pager made `cat`).
fn harmless_env(assign: &str) -> bool {
    let (k, v) = assign.split_once('=').unwrap_or((assign, ""));
    matches!(
        k,
        "LANG"
            | "TZ"
            | "NO_COLOR"
            | "FORCE_COLOR"
            | "CLICOLOR"
            | "TERM"
            | "CI"
            | "COLUMNS"
            | "LINES"
    ) || k.starts_with("LC_")
        || matches!(k, "PAGER" | "GIT_PAGER") && matches!(v, "" | "cat")
}

const SHELLS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "fish", "python", "python3", "node", "perl", "ruby", "php",
    "deno", "bun",
];
const FETCHERS: &[&str] = &["curl", "wget", "fetch", "http", "https", "aria2c", "xh"];

/// A short flag cluster or long flag: does it set any of `short` or equal any of `long`?
pub(crate) fn flag(words: &[String], short: &[char], long: &[&str]) -> bool {
    words.iter().any(|w| {
        if let Some(l) = w.strip_prefix("--") {
            // git takes any unambiguous start of a long option (`--ha` is `--hard`): count starts too.
            let name = l.split('=').next().unwrap_or(l);
            name.len() >= 2 && long.iter().any(|x| x.starts_with(name))
        } else if let Some(s) = w.strip_prefix('-') {
            !s.is_empty()
                && s.chars().all(|c| c.is_ascii_alphabetic())
                && s.chars().any(|c| short.contains(&c))
        } else {
            false
        }
    })
}

/// git's own options before the subcommand are skipped: `-C dir`, `-c k=v`, `--git-dir=…`.
pub(crate) fn git_sub(words: &[String]) -> (Option<String>, Vec<String>) {
    let mut i = 1;
    while i < words.len() {
        let w = &words[i];
        if w == "-C" || w == "-c" || w == "--git-dir" || w == "--work-tree" || w == "--namespace" {
            i += 2;
        } else if w.starts_with('-') {
            i += 1;
        } else {
            return (Some(w.clone()), words[i + 1..].to_vec());
        }
    }
    (None, vec![])
}

fn args(words: &[String]) -> impl Iterator<Item = &String> {
    words.iter().skip(1).filter(|w| !w.starts_with('-'))
}

/// Words that look like paths (for reads and writes the rules care about).
fn pathlike(w: &str) -> bool {
    w.starts_with('/')
        || w.starts_with('~')
        || w.starts_with("$HOME")
        || w.starts_with("${HOME}")
        || w.starts_with("..")
        || w.starts_with("./")
        || w.contains('/')
        || w.starts_with(".env")
}

/// Files a part writes by its own options: `curl -o f`, `wget -O f`, `dd of=f`.
fn outputs(part: &Part) -> Vec<String> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    let mut out = vec![];
    let mut i = 1;
    while i < w.len() {
        let a = &w[i];
        let next = w.get(i + 1).cloned();
        match cmd {
            "curl" | "xh" => {
                if a == "--output"
                    || (a.starts_with('-') && !a.starts_with("--") && a.ends_with('o'))
                {
                    out.extend(next);
                    i += 1;
                } else if let Some(v) = a.strip_prefix("--output=") {
                    out.push(v.into());
                }
            }
            "wget" => {
                if a == "-O" || a == "--output-document" {
                    out.extend(next);
                    i += 1;
                } else if let Some(v) = a
                    .strip_prefix("--output-document=")
                    .or_else(|| a.strip_prefix("-O").filter(|v| !v.is_empty()))
                {
                    out.push(v.into());
                }
            }
            "dd" => {
                if let Some(v) = a.strip_prefix("of=") {
                    out.push(v.into());
                }
            }
            _ => {}
        }
        i += 1;
    }
    out
}

/// The commands a part runs inside itself: `sh -c '…'`, `eval …`.
fn inner_commands(part: &Part) -> Vec<String> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    if cmd == "eval" {
        return vec![w[1..].join(" ")];
    }
    if matches!(cmd, "sh" | "bash" | "zsh" | "dash" | "ksh" | "fish") {
        let mut it = w.iter().skip(1);
        while let Some(a) = it.next() {
            let c_flag =
                a == "-c" || (a.starts_with('-') && !a.starts_with("--") && a.contains('c'));
            if c_flag {
                return it.next().cloned().into_iter().collect();
            }
        }
    }
    vec![]
}

/// Words of a name: `deploy-site.sh` is `deploy`, `site`, `sh`; `swap_couchship` is `swap`,
/// `couchship` (not `ship`); `sendMessage` is `send`, `message`.
fn name_words(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut prev_lower = false;
    for c in s.chars() {
        if !c.is_alphanumeric() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            prev_lower = false;
            continue;
        }
        if c.is_uppercase() && prev_lower && !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
        prev_lower = c.is_lowercase() || c.is_ascii_digit();
        cur.extend(c.to_lowercase());
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

const RELEASE: &[&str] = &[
    "deploy", "release", "publish", "migrat", "rollout", "upload",
];

/// A task name that says it releases, deploys, migrates or uploads (`npm run release`,
/// `make deploy`, `db:migrate`, `build:release`): a word of it.
fn release(s: &str) -> bool {
    name_words(s)
        .iter()
        .any(|w| RELEASE.iter().any(|k| w.starts_with(k)) || w == "ship")
}

/// A script whose name starts with releasing, deploying, migrating or uploading (`deploy.sh`,
/// `deploy-site.sh`, `release.sh`, `publish_from_backlog.py`, `upload.sh`); not
/// `launch_release_config.test.ts` or `setup_release_signing.cjs`, and not a test.
fn release_script(name: &str) -> bool {
    let words = name_words(name);
    !words
        .iter()
        .any(|w| matches!(w.as_str(), "test" | "tests" | "spec"))
        && words
            .first()
            .is_some_and(|w| RELEASE.iter().any(|k| w.starts_with(k)) || w == "ship")
}

/// `host:path` as `scp` and `rsync` write another computer's path.
fn remote_path(a: &str) -> bool {
    if a.starts_with('/') || a.starts_with('.') || a.starts_with('~') || a.starts_with('-') {
        return a.starts_with("rsync://");
    }
    a.contains("://") && !a.starts_with("file://")
        || a.split_once(':')
            .is_some_and(|(host, _)| !host.is_empty() && !host.contains('/') && !host.contains('='))
}

/// Whether a permissions or settings tool changes something (permissions and system settings): only the forms that
/// set, load, start, delete, erase are asked; looking (`defaults read`, `launchctl list`, `crontab
/// -l`, `nvram -p`, `csrutil status`) and forms not known to change anything
/// go (no "not recognised, so asked").
fn settings_changes(cmd: &str, w: &[String]) -> bool {
    let a1 = w.get(1).map(String::as_str).unwrap_or("");
    let any = |ks: &[&str]| w.iter().skip(1).any(|a| ks.contains(&a.as_str()));
    let starts = |a: &str, ks: &[&str]| ks.iter().any(|k| a.starts_with(k));
    match cmd {
        "chmod" | "chown" | "chgrp" | "chflags" | "setfacl" | "tccutil" => true,
        "nvram" => w
            .iter()
            .skip(1)
            .any(|a| a.contains('=') || matches!(a.as_str(), "-d" | "-c" | "-f")),
        "csrutil" => any(&["enable", "disable", "clear", "add", "remove"]),
        "defaults" => matches!(a1, "write" | "delete" | "import" | "rename"),
        "launchctl" => matches!(
            a1,
            "load"
                | "unload"
                | "bootstrap"
                | "bootout"
                | "enable"
                | "disable"
                | "kickstart"
                | "kill"
                | "remove"
                | "submit"
                | "start"
                | "stop"
                | "setenv"
                | "unsetenv"
                | "config"
                | "asuser"
                | "reboot"
                | "limit"
        ),
        "systemctl" => {
            matches!(
                a1,
                "start"
                    | "stop"
                    | "restart"
                    | "try-restart"
                    | "reload"
                    | "reload-or-restart"
                    | "enable"
                    | "disable"
                    | "reenable"
                    | "mask"
                    | "unmask"
                    | "preset"
                    | "preset-all"
                    | "isolate"
                    | "kill"
                    | "edit"
                    | "link"
                    | "revert"
                    | "clean"
                    | "freeze"
                    | "thaw"
                    | "daemon-reload"
                    | "daemon-reexec"
                    | "import-environment"
                    | "poweroff"
                    | "reboot"
                    | "halt"
                    | "suspend"
                    | "hibernate"
                    | "default"
                    | "rescue"
                    | "emergency"
            ) || a1.starts_with("set-")
                || a1.starts_with("unset-")
        }
        // Every form of `pmset` but `-g` sets something.
        "pmset" => !a1.is_empty() && !a1.starts_with("-g"),
        "scutil" => any(&["--set"]),
        "networksetup" => w.iter().skip(1).any(|a| {
            starts(
                a,
                &[
                    "-set", "-create", "-delete", "-remove", "-add", "-switch", "-order",
                    "-detect", "-rename",
                ],
            )
        }),
        "crontab" => {
            let mut i = 1;
            let mut changes = false;
            while i < w.len() {
                match w[i].as_str() {
                    "-u" => i += 1,
                    "-l" => {}
                    _ => changes = true,
                }
                i += 1;
            }
            changes
        }
        "xattr" => w.iter().skip(1).any(|a| {
            a.strip_prefix('-')
                .is_some_and(|f| !f.starts_with('-') && f.chars().any(|c| "wdc".contains(c)))
        }),
        "dscl" => w.iter().any(|a| {
            matches!(
                a.as_str(),
                "-create"
                    | "-delete"
                    | "-append"
                    | "-merge"
                    | "-change"
                    | "-passwd"
                    | "-mcxset"
                    | "-mcxdelete"
                    | "-mcximport"
            )
        }),
        "diskutil" => {
            let verbs = [
                "erase",
                "partition",
                "unmount",
                "mount",
                "eject",
                "rename",
                "repair",
                "resize",
                "reformat",
                "secure",
                "enable",
                "disable",
                "add",
                "split",
                "merge",
                "delete",
                "change",
                "unlock",
                "lock",
                "encrypt",
                "decrypt",
                "create",
                "convert",
                "update",
                "zero",
                "random",
            ];
            let lower = |a: &str| a.to_ascii_lowercase();
            starts(&lower(a1), &verbs)
                || matches!(a1, "apfs" | "cs" | "ar" | "appleRAID" | "coreStorage")
                    && w.get(2).is_some_and(|x| starts(&lower(x), &verbs))
        }
        "sysctl" => w.iter().any(|a| a == "-w" || a.contains('=')),
        "xcode-select" => any(&["-s", "--switch", "-r", "--reset", "--install"]),
        _ => false,
    }
}

/// What `gh` (and `glab`) does on the code host for you: creating, commenting, merging, editing,
/// closing, deleting, releasing, pushing, running workflows, changing settings, keys or
/// secrets. Everything else goes: viewing, listing, `pr checkout`, `repo clone`,
/// `config get`, `extension list`, and forms not known to do anything there.
fn code_host_acts(w: &[String]) -> Option<Verdict> {
    let rest: Vec<&str> = w.iter().skip(1).map(String::as_str).collect();
    let plain: Vec<&str> = rest
        .iter()
        .copied()
        .filter(|a| !a.starts_with('-'))
        .collect();
    let external = || {
        Some(ask_locked(
            "base.external",
            "it acts on the code host for you",
        ))
    };
    let group = plain.first().copied().unwrap_or("");
    let verb = plain.get(1).copied().unwrap_or("");
    if group == "api" {
        let mut i = 0;
        while i < rest.len() {
            let a = rest[i];
            let (name, val) = match a.split_once('=') {
                Some((n, v)) if n.starts_with("--") => (n, Some(v.to_string())),
                _ => (a, None),
            };
            let writes =
                |m: &str| !m.eq_ignore_ascii_case("GET") && !m.eq_ignore_ascii_case("HEAD");
            match name {
                "-X" | "--method" => {
                    let m = val.or_else(|| rest.get(i + 1).map(|s| s.to_string()));
                    if m.is_some_and(|m| writes(&m)) {
                        return external();
                    }
                    i += 1;
                }
                "-f" | "-F" | "--field" | "--raw-field" | "--input" => return external(),
                _ if a.starts_with("-X") && a.len() > 2 && writes(&a[2..]) => return external(),
                _ => {}
            }
            i += 1;
        }
        return None;
    }
    // Keys, secrets and the login: secrets.
    if matches!(group, "secret" | "variable" | "ssh-key" | "gpg-key")
        && matches!(verb, "set" | "delete" | "remove" | "add" | "rm")
        || group == "auth" && matches!(verb, "login" | "logout" | "refresh" | "setup-git" | "token")
    {
        return Some(ask_locked(
            "base.sensitive",
            "it changes keys, secrets or the login on the code host",
        ));
    }
    // gh's own settings.
    if matches!(group, "config" | "alias" | "extension" | "ext")
        && matches!(
            verb,
            "set" | "delete" | "remove" | "install" | "upgrade" | "import" | "clear-cache"
        )
    {
        return Some(ask_locked(
            "base.settings",
            "it changes the code host tool's settings",
        ));
    }
    // Running CI there.
    if matches!(group, "workflow" | "ci" | "run" | "schedule")
        && matches!(
            verb,
            "run" | "rerun" | "retry" | "cancel" | "enable" | "disable" | "trigger" | "delete"
        )
    {
        return Some(ask_locked(
            "base.settings",
            "it runs or changes CI on the code host",
        ));
    }
    if matches!(group, "release")
        && matches!(
            verb,
            "create" | "upload" | "delete" | "edit" | "delete-asset"
        )
    {
        return Some(ask_locked("base.release", "it publishes a release"));
    }
    let acts = matches!(
        verb,
        "create"
            | "new"
            | "merge"
            | "comment"
            | "note"
            | "edit"
            | "close"
            | "reopen"
            | "review"
            | "approve"
            | "revoke"
            | "delete"
            | "rm"
            | "remove"
            | "upload"
            | "publish"
            | "push"
            | "set"
            | "add"
            | "fork"
            | "transfer"
            | "rename"
            | "archive"
            | "unarchive"
            | "lock"
            | "unlock"
            | "ready"
            | "revert"
            | "sync"
            | "pin"
            | "unpin"
            | "develop"
            | "update-branch"
            | "subscribe"
            | "unsubscribe"
            | "deploy"
    ) || group == "repo"
        && matches!(verb, "deploy-key" | "autolink")
        && plain
            .get(2)
            .is_some_and(|x| matches!(*x, "add" | "create" | "delete"));
    if acts { external() } else { None }
}

/// A `curl`, `wget` or HTTPie line that sends something, or writes where a write is not let through
/// (going online and sending something out, downloads only are excepted). Options it does not know are not sending: only what is written on
/// the line counts.
fn fetch_sends(p: &Project, part: &Part) -> Option<Verdict> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    // To this computer only (a local server, a socket): nothing goes out.
    let local = w
        .iter()
        .any(|a| a == "--unix-socket" || a == "--abstract-unix-socket")
        || {
            let urls: Vec<&String> = w.iter().skip(1).filter(|a| url_like(a)).collect();
            !urls.is_empty() && urls.iter().all(|a| local_url(a))
        };
    // `curl -G`: the data goes into the address of a GET.
    let query = cmd == "curl"
        && w.iter().any(|a| {
            a == "-G"
                || a == "--get"
                || a.starts_with('-') && !a.starts_with("--") && a.contains('G')
        });
    let sends =
        || (!local).then(|| ask_locked("base.network", "it sends something over the network"));
    let data = || if query { None } else { sends() };
    let get = |m: &str| matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD" | "OPTIONS");
    let other_scheme = |a: &str| {
        a.split_once("://").is_some_and(|(s, _)| {
            !matches!(s.to_ascii_lowercase().as_str(), "http" | "https" | "file")
        })
    };
    let write = |t: &str| {
        if discarded(t) || t == "-" {
            None
        } else {
            judge_write(p, t)
        }
    };
    match cmd {
        "curl" => {
            let mut i = 1;
            while i < w.len() {
                let a = w[i].as_str();
                let next = || w.get(i + 1).cloned().unwrap_or_default();
                if let Some(l) = a.strip_prefix("--") {
                    let (name, val) = match l.split_once('=') {
                        Some((n, v)) => (n, Some(v.to_string())),
                        None => (l, None),
                    };
                    let v = || val.clone().unwrap_or_else(next);
                    let step = val.is_none() as usize;
                    match name {
                        n if n.starts_with("data") => {
                            if let Some(v) = data() {
                                return Some(v);
                            }
                            i += step;
                        }
                        n if n.starts_with("form") => {
                            if let Some(v) = sends() {
                                return Some(v);
                            }
                            i += step;
                        }
                        "json" | "upload-file" | "mail-rcpt" | "mail-from" | "ftp-create-dirs" => {
                            if let Some(v) = sends() {
                                return Some(v);
                            }
                        }
                        "request" => {
                            if !get(&v())
                                && let Some(v) = sends()
                            {
                                return Some(v);
                            }
                            i += step;
                        }
                        "header" | "url-query" => {
                            if v().starts_with('@')
                                && let Some(v) = sends()
                            {
                                return Some(v);
                            }
                            i += step;
                        }
                        "output" | "dump-header" | "cookie-jar" | "trace" | "trace-ascii"
                        | "stderr" | "libcurl" | "etag-save" | "hsts" | "alt-svc" => {
                            if let Some(x) = write(&v()) {
                                return Some(x);
                            }
                            i += step;
                        }
                        "output-dir" => {
                            if let Some(x) = write(&format!("{}/x", v())) {
                                return Some(x);
                            }
                            i += step;
                        }
                        "url" => {
                            if other_scheme(&v())
                                && let Some(v) = sends()
                            {
                                return Some(v);
                            }
                            i += step;
                        }
                        _ => {}
                    }
                } else if let Some(sh) = a.strip_prefix('-').filter(|x| !x.is_empty()) {
                    for (k, c) in sh.char_indices() {
                        let rest = &sh[k + c.len_utf8()..];
                        let takes = "oXHdFTDcbuemAerUwzxECKQ".contains(c);
                        if !takes {
                            continue;
                        }
                        let v = if rest.is_empty() {
                            i += 1;
                            w.get(i).cloned().unwrap_or_default()
                        } else {
                            rest.to_string()
                        };
                        let out = match c {
                            'd' => data(),
                            'F' | 'T' => sends(),
                            'X' if !get(&v) => sends(),
                            'H' if v.starts_with('@') => sends(),
                            _ => None,
                        };
                        if out.is_some() {
                            return out;
                        }
                        match c {
                            'o' | 'D' | 'c' => {
                                if let Some(x) = write(&v) {
                                    return Some(x);
                                }
                            }
                            _ => {}
                        }
                        break;
                    }
                } else if other_scheme(a)
                    && let Some(v) = sends()
                {
                    return Some(v);
                }
                i += 1;
            }
            // `-O`: saved into the folder it runs in.
            let remote_name = w.iter().any(|a| {
                a == "--remote-name"
                    || a == "--remote-name-all"
                    || a.starts_with('-') && !a.starts_with("--") && a.contains('O')
            });
            if remote_name {
                return write("./x");
            }
            None
        }
        "wget" => {
            let mut i = 1;
            while i < w.len() {
                let a = w[i].as_str();
                let (name, val) = match a.split_once('=') {
                    Some((n, v)) if n.starts_with("--") => (n, Some(v.to_string())),
                    _ => (a, None),
                };
                let v = || {
                    val.clone()
                        .or_else(|| w.get(i + 1).cloned())
                        .unwrap_or_default()
                };
                let step = val.is_none() as usize;
                match name {
                    "--post-data" | "--post-file" | "--body-data" | "--body-file" => {
                        if let Some(v) = sends() {
                            return Some(v);
                        }
                        i += step;
                    }
                    "--method" => {
                        if !get(&v())
                            && let Some(v) = sends()
                        {
                            return Some(v);
                        }
                        i += step;
                    }
                    "-O" | "--output-document" | "-o" | "--output-file" | "-a"
                    | "--append-output" | "--save-cookies" | "--warc-file" => {
                        if let Some(x) = write(&v()) {
                            return Some(x);
                        }
                        i += step;
                    }
                    "-P" | "--directory-prefix" => {
                        if let Some(x) = write(&format!("{}/x", v())) {
                            return Some(x);
                        }
                        i += step;
                    }
                    _ if a.starts_with("-O") && a.len() > 2 => {
                        if let Some(x) = write(&a[2..]) {
                            return Some(x);
                        }
                    }
                    _ if !a.starts_with('-') && other_scheme(a) && !local => return sends(),
                    _ => {}
                }
                i += 1;
            }
            // No `-O` or `-P`: saved into the folder it runs in.
            let named = w.iter().any(|a| {
                a.starts_with("-O")
                    || a.starts_with("--output-document")
                    || a.starts_with("-P")
                    || a.starts_with("--directory-prefix")
                    || a == "--spider"
            });
            if !named {
                return write("./x");
            }
            None
        }
        // HTTPie: a method other than GET, a form, or `field=value` / `field:=json` /
        // `field@file` items send.
        "http" | "https" | "xh" => {
            let items: Vec<&String> = w.iter().skip(1).filter(|a| !a.starts_with('-')).collect();
            let named = items
                .first()
                .is_some_and(|m| !m.is_empty() && m.chars().all(|c| c.is_ascii_uppercase()));
            let method = named && items.first().is_some_and(|m| !get(m));
            let data = items.iter().skip(if named { 2 } else { 1 }).any(|a| {
                (a.contains('=') && !a.contains("==")) || a.contains(":=") || a.contains('@')
            });
            let form = w
                .iter()
                .any(|a| matches!(a.as_str(), "-f" | "--form" | "--multipart"));
            if (method || data || form) && !local {
                return sends();
            }
            outputs(part).iter().find_map(|t| write(t))
        }
        _ => None,
    }
}

/// A word that is an address: `https://…`, `localhost:8081/x`, `127.0.0.1:…`.
fn url_like(a: &str) -> bool {
    !a.starts_with('-')
        && (a.contains("://")
            || ["localhost", "127.", "[::1]", "0.0.0.0"]
                .iter()
                .any(|h| a.starts_with(h)))
}

/// An address on this computer.
fn local_url(a: &str) -> bool {
    let rest = a.split_once("://").map_or(a, |(_, r)| r);
    let rest = rest.rsplit_once('@').map_or(rest, |(_, r)| r);
    let host = if rest.starts_with('[') {
        rest.split(']')
            .next()
            .map(|h| format!("{h}]"))
            .unwrap_or_default()
    } else {
        rest.split(['/', ':', '?', '#'])
            .next()
            .unwrap_or("")
            .to_string()
    };
    matches!(host.as_str(), "localhost" | "[::1]" | "0.0.0.0")
        || host.starts_with("127.")
        || host.ends_with(".localhost")
}

/// What CouchShip never allows in the person's place, for one part: no allow rule covers it. Only
/// what is written on the line. `strict`: for a new allow rule, which covers the whole class: every
/// download counts as the network.
fn baseline_ask(p: &Project, part: &Part, strict: bool) -> Option<Verdict> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    let a1 = w.get(1).map(String::as_str).unwrap_or("");
    if part.sudo {
        return Some(ask_locked("base.permissions", "it runs as another user"));
    }
    if cmd == "security" {
        return Some(ask_locked("base.sensitive", "it reads the keychain"));
    }
    // secrets anywhere in the words, read or written
    for a in w.iter().skip(1).chain(&part.reads) {
        let a = a.strip_prefix("file://").unwrap_or(a);
        // After a `cd` a bare name is a file there (`cd ~/.ssh && cat id_rsa`); a name that
        // says it is a key or a certificate (`server.pem`) is one wherever it is.
        let named = pathlike(a)
            || p.cwd.is_some() && !a.starts_with('-')
            || !a.starts_with('-') && a.contains('.') && !a.contains(' ');
        if named && sensitive(p, &resolve(p, a)) {
            return Some(ask_locked(
                "base.sensitive",
                "it touches secrets (keys, credentials, .env)",
            ));
        }
    }
    // Emptying a file is deleting what was in it: `: > f`, `> f`, `truncate`, `cp /dev/null f`.
    let quiet = w.is_empty()
        || matches!(cmd, ":" | "true")
        || cmd == "cat" && w.len() == 2 && discarded(&w[1])
        || cmd == "echo" && w.iter().skip(1).all(|a| a == "-n")
        || cmd == "printf" && w.iter().skip(1).all(String::is_empty);
    // In the temporary folder emptying a file is let through as deleting one is (below).
    if quiet
        && part
            .clears
            .iter()
            .any(|t| !discarded(t) && !temp_target(p, t))
    {
        return Some(ask_locked("base.delete_file", "it empties a file"));
    }
    let truncates = cmd == "truncate"
        && !args(w)
            .filter(|a| {
                !a.chars()
                    .all(|c| c.is_ascii_digit() || "+-<>/%KMGTkmgtB".contains(c))
            })
            .all(|a| temp_target(p, a));
    if truncates || cmd == "cp" && w.iter().any(|a| a == "/dev/null") {
        return Some(ask_locked("base.delete_file", "it empties a file"));
    }
    // writes: redirections, and the files commands write by their own words
    let mut targets: Vec<String> = part.writes.clone();
    targets.extend(outputs(part));
    let plain: Vec<&String> = args(w).collect();
    match cmd {
        "tee" | "touch" | "mkdir" => targets.extend(plain.iter().map(|s| s.to_string())),
        // `mv` takes things away from where they were too.
        "mv" => targets.extend(plain.iter().map(|s| s.to_string())),
        "cp" | "ln" | "install" | "rsync" | "ditto" | "scp" => {
            targets.extend(plain.last().map(|s| s.to_string()))
        }
        "sed" | "gsed" | "perl" => targets.extend(inplace_files(cmd, w)),
        "zip" => targets.extend(plain.first().map(|s| s.to_string())),
        "unzip" => {
            if let Some(k) = w.iter().position(|a| a == "-d") {
                targets.extend(w.get(k + 1).map(|d| format!("{d}/x")));
            }
        }
        "tar" => {
            let mode = w.get(1).map(String::as_str).unwrap_or("");
            let mode = mode.trim_start_matches('-');
            let creates = mode.contains('c') || mode.contains('r') || mode.contains('u');
            for (k, a) in w.iter().enumerate() {
                let next = w.get(k + 1).cloned().unwrap_or_default();
                if (a == "-C" || a == "--directory") && !creates {
                    targets.push(format!("{next}/x"));
                } else if let Some(d) = a.strip_prefix("--directory=").filter(|_| !creates) {
                    targets.push(format!("{d}/x"));
                } else if creates && (a == "-f" || a == "--file" || k == 1 && mode.ends_with('f')) {
                    targets.push(next);
                }
            }
        }
        "xcodebuild" => {
            if let Some(k) = w.iter().position(|a| a == "-derivedDataPath") {
                targets.extend(w.get(k + 1).map(|d| format!("{d}/x")));
            }
        }
        _ => {}
    }
    if matches!(cmd, "scp" | "rsync") {
        if plain.last().is_some_and(|t| remote_path(t)) {
            return Some(ask_locked(
                "base.network",
                "it sends files to another computer",
            ));
        }
        if cmd == "rsync"
            && w.iter()
                .any(|a| a.starts_with("--delete") || a == "--remove-source-files")
        {
            return Some(ask_locked("base.delete_file", "it deletes files"));
        }
        // From another computer to here: only where it is written here counts.
        targets.retain(|t| !remote_path(t));
    }
    if let Some(v) = targets.iter().find_map(|t| judge_write(p, t)) {
        return Some(v);
    }
    match cmd {
        "git" => {
            let (sub, rest) = git_sub(w);
            // An alias, a pager, an ssh command given on the line run what they say: judged as
            // that. So does an `ext::` remote.
            let ext: Vec<String> = w
                .iter()
                .filter_map(|a| {
                    a.strip_prefix("ext::")
                        .or_else(|| a.strip_prefix("--upload-pack="))
                        .or_else(|| a.strip_prefix("--receive-pack="))
                        .or_else(|| a.strip_prefix("--exec="))
                        .map(str::to_string)
                })
                .collect();
            for line in ext {
                let v = judge_line(p, &line, &[], 1);
                if v.decision != Decision::Allow {
                    return Some(v);
                }
            }
            for pair in w.windows(2) {
                if pair[0] != "-c" {
                    continue;
                }
                let Some((k, val)) = pair[1].split_once('=') else {
                    continue;
                };
                let k = k.to_ascii_lowercase();
                let runs = matches!(
                    k.as_str(),
                    "core.sshcommand"
                        | "core.pager"
                        | "core.editor"
                        | "sequence.editor"
                        | "core.fsmonitor"
                        | "credential.helper"
                        | "diff.external"
                ) || k.starts_with("pager.");
                if !k.starts_with("alias.") && !runs {
                    continue;
                }
                let line = match val.strip_prefix('!') {
                    Some(sh) => sh.to_string(),
                    None if runs => val.to_string(),
                    None => format!("git {val}"),
                };
                if judge_line(p, &line, &[], 1).decision != Decision::Allow {
                    return Some(ask_locked(
                        "base.git_alias",
                        "a git alias or command given on the line runs something always asked",
                    ));
                }
            }
            match sub.as_deref() {
                Some("reset") if flag(&rest, &[], &["hard"]) => {
                    return Some(ask_locked(
                        "base.reset_hard",
                        "git reset --hard throws away work",
                    ));
                }
                // Other spellings of `git reset --hard`: everything not committed thrown away
                // (`git checkout -- .`, `git checkout .`, `git restore .`). Putting back one
                // file is editing it.
                Some("checkout" | "restore")
                    if rest.iter().any(|a| matches!(a.as_str(), "." | ":/" | "./"))
                        && !(sub.as_deref() == Some("restore")
                            && rest.iter().any(|a| a == "--staged" || a == "-S")
                            && !rest.iter().any(|a| a == "--worktree" || a == "-W")) =>
                {
                    return Some(ask_locked(
                        "base.reset_hard",
                        "it throws away changes not yet committed",
                    ));
                }
                Some("clean")
                    if flag(&rest, &['f'], &["force"]) && !flag(&rest, &['n'], &["dry-run"]) =>
                {
                    return Some(ask_locked(
                        "base.clean",
                        "git clean -f deletes untracked files",
                    ));
                }
                Some("push") | Some("send-email") => {
                    return Some(ask_locked("base.push", "pushing can trigger a release"));
                }
                Some("lfs" | "svn") if rest.iter().any(|a| a == "push" || a == "dcommit") => {
                    return Some(ask_locked("base.push", "pushing can trigger a release"));
                }
                Some("config") if flag(&rest, &[], &["global", "system"]) && config_sets(&rest) => {
                    return Some(ask_locked(
                        "base.settings",
                        "it changes user-level settings",
                    ));
                }
                Some("config")
                    if rest
                        .iter()
                        .any(|a| a.eq_ignore_ascii_case("core.hooksPath"))
                        && config_sets(&rest) =>
                {
                    return Some(ask_locked("base.settings", "it changes the git hooks"));
                }
                Some("rm") if !rest.iter().any(|a| a == "--cached") => {
                    return Some(ask_locked("base.delete_file", "it deletes files"));
                }
                Some("worktree")
                    if rest.first().is_some_and(|a| a == "remove")
                        && flag(&rest, &['f'], &["force"]) =>
                {
                    return Some(ask_locked("base.delete_file", "it deletes files"));
                }
                _ => {}
            }
        }
        "npm" | "pnpm" | "yarn" | "bun" => {
            if a1 == "publish" || a1 == "unpublish" || a1 == "deprecate" {
                return Some(ask_locked("base.release", "it publishes a package"));
            }
            let script = if matches!(a1, "run" | "run-script") {
                w.get(2).map(String::as_str)
            } else {
                Some(a1)
            };
            if script.is_some_and(release) {
                return Some(ask_locked(
                    "base.release",
                    "it releases, deploys or migrates",
                ));
            }
            let changes_config = a1 == "config"
                && matches!(
                    w.get(2).map(String::as_str),
                    Some("set" | "delete" | "rm" | "edit" | "fix" | "unset")
                );
            if changes_config || a1 == "login" || a1 == "adduser" {
                return Some(ask_locked(
                    "base.settings",
                    "it changes user-level settings",
                ));
            }
        }
        "cargo" if matches!(a1, "publish" | "yank" | "login" | "owner") => {
            return Some(ask_locked("base.release", "it publishes a crate"));
        }
        "make" | "just" | "task" if w.iter().skip(1).any(|t| release(t)) => {
            return Some(ask_locked(
                "base.release",
                "it releases, deploys or migrates",
            ));
        }
        "twine" | "eas" | "gem" if matches!(a1, "upload" | "push" | "submit" | "publish") => {
            return Some(ask_locked(
                "base.release",
                "it releases or uploads an app or package",
            ));
        }
        "fastlane"
            if w.iter().skip(1).any(|t| {
                release(t)
                    || matches!(
                        t.as_str(),
                        "deliver"
                            | "pilot"
                            | "supply"
                            | "beta"
                            | "upload_to_app_store"
                            | "upload_to_testflight"
                            | "upload_to_play_store"
                    )
            }) =>
        {
            return Some(ask_locked(
                "base.release",
                "it releases or uploads an app or package",
            ));
        }
        // Putting a password in the keychain.
        "xcrun"
            if a1 == "altool" && w.iter().any(|a| a.contains("keychain"))
                || a1 == "notarytool" && w.get(2).is_some_and(|x| x == "store-credentials") =>
        {
            return Some(ask_locked(
                "base.sensitive",
                "it puts a password in the keychain",
            ));
        }
        // Sending to Apple: `altool --upload-app`, `notarytool submit`, `iTMSTransporter -m upload`.
        "xcrun"
            if match a1 {
                "altool" => w.iter().any(|a| {
                    let a = a.to_ascii_lowercase();
                    a.starts_with("--")
                        && (a.contains("upload")
                            || a.contains("notarize")
                            || a.contains("validate"))
                }),
                "notarytool" => w.get(2).is_some_and(|x| x == "submit"),
                "iTMSTransporter" => w.iter().any(|a| a == "upload" || a == "verify"),
                _ => false,
            } =>
        {
            return Some(ask_locked("base.release", "it uploads to Apple"));
        }
        "gh" | "glab" => {
            if let Some(v) = code_host_acts(w) {
                return Some(v);
            }
        }
        "aws" if !strict && s3_download(p, part) => {}
        _ if part.own && !matches!(cmd, "rm" | "git") => {}
        "aws" | "gcloud" | "gsutil" | "az" | "doctl" | "flyctl" | "fly" | "vercel" | "netlify"
        | "heroku" | "firebase" | "terraform" | "tofu" | "pulumi" | "kubectl" | "helm"
        | "eksctl" | "wrangler" | "railway" | "render" | "stripe" | "supabase" | "rclone"
        | "s3cmd" => {
            return Some(ask_locked(
                "base.cloud",
                "it acts on cloud services (may cost money or change what runs live)",
            ));
        }
        "docker" | "podman" if matches!(a1, "push" | "login") => {
            return Some(ask_locked("base.release", "it publishes an image"));
        }
        "mail" | "mailx" | "sendmail" | "mutt" | "msmtp" => {
            return Some(ask_locked("base.external", "it sends a message"));
        }
        // Making a file of the project (or a scratch file) runnable is editing it; elsewhere it
        // is changing permissions.
        "chmod"
            if args(w).skip(1).all(|t| {
                let path = resolve(p, t);
                inside(p, &path) && !in_git_dir(p, &path) || temporary(p, &path)
            }) && args(w).count() >= 2
                && !w.iter().any(|a| a == "-R" || a.starts_with("-R")) => {}
        "chmod" | "chown" | "chgrp" | "chflags" | "setfacl" | "tccutil" | "nvram" | "csrutil"
        | "launchctl" | "systemctl" | "defaults" | "dscl" | "pmset" | "networksetup" | "scutil"
        | "crontab" | "xattr" | "diskutil" | "sysctl" | "xcode-select"
            if settings_changes(cmd, w) =>
        {
            return Some(ask_locked(
                "base.permissions",
                "it changes permissions or system settings",
            ));
        }
        "husky" if matches!(a1, "" | "install" | "init" | "add" | "set" | "uninstall") => {
            return Some(ask_locked("base.settings", "it changes the git hooks"));
        }
        "lefthook" if matches!(a1, "install" | "uninstall" | "add") => {
            return Some(ask_locked("base.settings", "it changes the git hooks"));
        }
        "pre-commit" if a1 == "install" || a1 == "uninstall" => {
            return Some(ask_locked("base.settings", "it changes the git hooks"));
        }
        "claude"
            if matches!(a1, "config" | "mcp" | "plugin" | "plugins")
                && w.iter().skip(2).any(|a| {
                    matches!(
                        a.as_str(),
                        "set"
                            | "unset"
                            | "add"
                            | "add-json"
                            | "add-from-claude-desktop"
                            | "remove"
                            | "rm"
                            | "install"
                            | "uninstall"
                            | "enable"
                            | "disable"
                            | "update"
                            | "reset-project-choices"
                    )
                }) =>
        {
            return Some(ask_locked(
                "base.settings",
                "it changes Claude Code settings",
            ));
        }
        "rm" if deletes_built(p, part) => {}
        "rm" | "rmdir" | "unlink" | "srm" | "shred" | "trash" if deletes_temp(p, part) => {}
        "rm" | "rmdir" | "unlink" | "srm" | "shred" | "trash" => {
            return Some(ask_locked("base.delete_file", "it deletes files"));
        }
        "find" if w.iter().any(|a| a == "-delete") => {
            return Some(ask_locked("base.delete_file", "it deletes files"));
        }
        "find" => {
            for (k, a) in w.iter().enumerate() {
                if matches!(a.as_str(), "-fprint" | "-fprint0" | "-fprintf" | "-fls")
                    && let Some(v) = w.get(k + 1).and_then(|t| judge_write(p, t))
                {
                    return Some(v);
                }
            }
        }
        "npx" | "pnpx" | "bunx"
            if w.iter()
                .skip(1)
                .any(|t| t == "migrate" || !pathlike(t) && release(t)) =>
        {
            return Some(ask_locked(
                "base.release",
                "it releases, deploys or migrates",
            ));
        }
        "npx" | "pnpx" | "bunx" if w.iter().skip(1).any(|t| t == "husky" || t == "lefthook") => {
            return Some(ask_locked("base.settings", "it changes the git hooks"));
        }
        _ => {}
    }
    if w.iter().any(|t| {
        matches!(t.as_str(), "migrate" | "db:migrate" | "upgrade")
            && matches!(
                cmd,
                "rails"
                    | "rake"
                    | "alembic"
                    | "prisma"
                    | "knex"
                    | "sequelize"
                    | "flask"
                    | "django-admin"
                    | "python"
                    | "python3"
                    | "manage.py"
            )
    }) {
        return Some(ask_locked("base.release", "it migrates a database"));
    }
    // A script whose name says it releases, deploys or uploads: run itself or by a shell or
    // interpreter (`./deploy.sh`, `bash deploy.sh`, `python3 scripts/release.py`).
    // Asking it for its help, a dry run or a syntax check runs nothing.
    let dry = w.iter().skip(1).any(|a| {
        matches!(
            a.as_str(),
            "--help" | "-h" | "help" | "--dry-run" | "--version" | "--check" | "--status"
        )
    }) || SHELLS.contains(&cmd) && w.get(1).is_some_and(|a| a == "-n");
    let script = if dry {
        None
    } else if part.own || cmd.contains('/') || cmd.ends_with(".sh") {
        Some(cmd)
    } else if SHELLS.contains(&cmd) {
        w.iter()
            .skip(1)
            .find(|a| !a.starts_with('-'))
            .map(String::as_str)
            .filter(|_| inner_commands(part).is_empty() && interpreter_code(part).is_empty())
    } else {
        None
    };
    if let Some(s) = script {
        let name = s.rsplit('/').next().unwrap_or(s);
        if release_script(name) {
            return Some(ask_locked(
                "base.release",
                "it releases, deploys or migrates",
            ));
        }
    }
    if FETCHERS.contains(&cmd) {
        if strict {
            return Some(ask_locked("base.network", "it talks to the network"));
        }
        if let Some(v) = fetch_sends(p, part) {
            return Some(v);
        }
    }
    if cmd == "ssh" && ssh_remote(w).is_none() {
        return Some(ask_locked(
            "base.network",
            "it opens a connection to another computer",
        ));
    }
    // `nc -z`: only whether a port answers.
    let probe = matches!(cmd, "nc" | "ncat" | "netcat")
        && w.iter()
            .skip(1)
            .any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains('z'));
    if !probe
        && matches!(
            cmd,
            "sftp" | "nc" | "ncat" | "netcat" | "telnet" | "ftp" | "socat"
        )
    {
        return Some(ask_locked("base.network", "it talks to the network"));
    }
    None
}

/// `git config …` that changes a setting (not `--get`, `--list`, or a key alone).
fn config_sets(rest: &[String]) -> bool {
    if flag(
        rest,
        &['l'],
        &["get", "list", "get-all", "get-regexp", "show-origin"],
    ) {
        return false;
    }
    let plain: Vec<&String> = rest.iter().filter(|a| !a.starts_with('-')).collect();
    flag(
        rest,
        &['e'],
        &[
            "unset",
            "unset-all",
            "add",
            "replace-all",
            "rename-section",
            "remove-section",
            "edit",
        ],
    ) || matches!(
        plain.first().map(|s| s.as_str()),
        Some("set" | "unset" | "edit" | "rename-section" | "remove-section")
    ) || plain.len() >= 2 && plain.first().is_none_or(|k| k.as_str() != "get")
}

/// What a remote `ssh` runs: `ssh host 'cd /srv && ls'` is `cd /srv && ls`. `None` when it runs
/// nothing there (a login, a tunnel, a control command): that is asked as the network.
fn ssh_remote(w: &[String]) -> Option<String> {
    let mut i = 1;
    let mut host = false;
    while i < w.len() {
        let a = w[i].as_str();
        if !host {
            if let Some(f) = a.strip_prefix('-') {
                let c0 = f.chars().next().unwrap_or('-');
                // Tunnels, background connections, control commands.
                if "LRDWNfMO".contains(c0) {
                    return None;
                }
                if "iplobcEeFJmQSwB".contains(c0) {
                    // Its value, unless written on to it.
                    if f.len() == 1 {
                        i += 1;
                    }
                } else if f.chars().any(|c| "NfM".contains(c)) {
                    return None;
                }
                i += 1;
                continue;
            }
            host = true;
            i += 1;
            continue;
        }
        let rest = w[i..].join(" ");
        return (!rest.trim().is_empty()).then_some(rest);
    }
    None
}

/// The code an interpreter is given on the line: `python3 -c '…'`, `node -e '…'`,
/// `perl -ne '…'`, `ruby -e`, `php -r`, `osascript -e`.
fn interpreter_code(part: &Part) -> Vec<String> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    let base = cmd.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    let flags: &[&str] = match base {
        "python" | "pypy" => &["-c"],
        "node" | "nodejs" | "bun" | "deno" => &["-e", "--eval", "-p", "--print", "eval"],
        "ruby" | "perl" | "lua" | "Rscript" | "osascript" => &["-e", "-E"],
        "php" => &["-r"],
        _ => return vec![],
    };
    let mut out = vec![];
    let mut i = 1;
    while i < w.len() {
        let a = w[i].as_str();
        let clustered = matches!(base, "perl" | "ruby")
            && a.starts_with('-')
            && !a.starts_with("--")
            && (a.ends_with('e') || a.ends_with('E'))
            && a.len() > 2;
        if flags.contains(&a) || clustered {
            if let Some(c) = w.get(i + 1) {
                out.push(c.clone());
            }
            i += 2;
            continue;
        }
        // `python3 -c` ends the options; a script file ends them too.
        if base == "python" && !a.starts_with('-') {
            break;
        }
        i += 1;
    }
    out
}

/// A piece of code with its string literals taken out (each left as `""`).
fn outside_literals(code: &str) -> String {
    let chars: Vec<char> = code.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let q = chars[i];
        if matches!(q, '\'' | '"' | '`') {
            let triple = q != '`' && chars.get(i + 1) == Some(&q) && chars.get(i + 2) == Some(&q);
            let mut j = if triple { i + 3 } else { i + 1 };
            while j < chars.len() {
                if chars[j] == '\\' {
                    j += 2;
                    continue;
                }
                if chars[j] == q
                    && (!triple || chars.get(j + 1) == Some(&q) && chars.get(j + 2) == Some(&q))
                {
                    break;
                }
                j += 1;
            }
            out.push_str("\"\"");
            i = j + if triple { 3 } else { 1 };
        } else {
            out.push(q);
            i += 1;
        }
    }
    out
}

/// String literals in a piece of code: `'…'`, `"…"`, `` `…` ``.
fn literals(code: &str) -> Vec<String> {
    let chars: Vec<char> = code.chars().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < chars.len() {
        let q = chars[i];
        if matches!(q, '\'' | '"') && chars.get(i + 1) == Some(&q) && chars.get(i + 2) == Some(&q) {
            // Python's `'''…'''` and `"""…"""`.
            let from = i + 3;
            let mut j = from;
            while j + 2 < chars.len() && !(chars[j] == q && chars[j + 1] == q && chars[j + 2] == q)
            {
                j += 1;
            }
            out.push(chars[from..j.min(chars.len())].iter().collect());
            i = j + 3;
        } else if matches!(q, '\'' | '"' | '`') {
            let mut s = String::new();
            let mut j = i + 1;
            while j < chars.len() && chars[j] != q {
                if chars[j] == '\\' && j + 1 < chars.len() {
                    s.push(chars[j + 1]);
                    j += 2;
                    continue;
                }
                s.push(chars[j]);
                j += 1;
            }
            out.push(s);
            i = j + 1;
        } else {
            i += 1;
        }
    }
    out
}

/// The command a call is given first: a string (`'rm -rf x'`), or a list of strings
/// (`['git', 'push']`), maybe with a list after it (`spawn('git', ['push'])`).
fn call_command(tail: &str) -> Option<String> {
    let t = tail.trim_start();
    let first = t.chars().next()?;
    let list = |s: &str| -> Option<(Vec<String>, usize)> {
        let end = s.find(']')?;
        Some((literals(&s[1..end]), end + 1))
    };
    if matches!(first, '\'' | '"' | '`') {
        let lit = literals(t).into_iter().next()?;
        // The closing quote: then maybe `, [ … ]`.
        let after = t[1..].find(first).map(|e| &t[e + 2..]).unwrap_or("");
        let after = after.trim_start();
        let mut words = vec![lit];
        if let Some(rest) = after.strip_prefix(',') {
            let rest = rest.trim_start();
            if rest.starts_with('[')
                && let Some((more, _)) = list(rest)
            {
                words.extend(more);
            }
        }
        return Some(words.join(" "));
    }
    if first == '[' {
        let (words, _) = list(t)?;
        return (!words.is_empty()).then(|| words.join(" "));
    }
    None
}

/// What code given on the line does that is on the list, as written ("python3 -c deletes files" is
/// asked; nothing is guessed beyond the words): deleting, sending, cloud, secrets, writing outside
/// the project, and the commands it runs when they are written out.
fn code_ask(p: &Project, prog: &str, code: &str) -> Option<Verdict> {
    // Calls are looked for in the code, not in the text it holds (a file's contents being
    // written, a message printed).
    let bare = outside_literals(code);
    let has = |ks: &[&str]| ks.iter().any(|k| bare.contains(k));
    if prog == "osascript" {
        if let Some(rest) = code.split("do shell script").nth(1)
            && let Some(cmd) = literals(rest).first()
        {
            let v = judge_line(p, cmd, &[], 1);
            if v.decision != Decision::Allow {
                return Some(v);
            }
        }
        if has(&["\"Messages\"", "\"Mail\""]) && code.contains("send") {
            return Some(ask_locked("base.external", "it sends a message"));
        }
        if has(&["\"System Settings\"", "\"System Preferences\""]) {
            return Some(ask_locked(
                "base.permissions",
                "it changes permissions or system settings",
            ));
        }
        if code.contains("\"Finder\"") && code.contains("delete") {
            return Some(ask_locked("base.delete_file", "it deletes files"));
        }
        return None;
    }
    if has(&[
        "os.remove(",
        "os.unlink(",
        ".unlink(",
        "unlinkSync(",
        "rmtree(",
        "os.rmdir(",
        ".rmdir(",
        "rmdirSync(",
        "removedirs(",
        "send2trash",
        "fs.rm(",
        ".rm(",
        "rmSync(",
        "rimraf",
        "FileUtils.rm",
        "File.delete(",
        "Files.delete(",
        "os.truncate(",
        ".truncate(",
        "unlink $",
        "unlink(",
    ]) {
        return Some(ask_locked("base.delete_file", "it deletes files"));
    }
    if has(&[
        "requests.post",
        "requests.put",
        "requests.patch",
        "requests.delete",
        "httpx.post",
        "httpx.put",
        "httpx.patch",
        "httpx.delete",
        "smtplib",
        "sendmail(",
        "ftplib",
        "paramiko",
        "method='POST'",
        "method=\"POST\"",
        "method: 'POST'",
        "method: \"POST\"",
        "method='PUT'",
        "method=\"PUT\"",
        "method: 'PUT'",
        "method: \"PUT\"",
        "method='DELETE'",
        "method: 'DELETE'",
        "method=\"DELETE\"",
        "method: \"DELETE\"",
    ]) || bare.contains("urlopen(") && bare.contains("data=")
    {
        return Some(ask_locked(
            "base.network",
            "it sends something over the network",
        ));
    }
    if has(&["boto3", "google.cloud", "from azure", "import azure"]) {
        return Some(ask_locked(
            "base.cloud",
            "it acts on cloud services (may cost money or change what runs live)",
        ));
    }
    let lits = literals(code);
    for l in &lits {
        if pathlike(l) && sensitive(p, &resolve(p, l)) {
            return Some(ask_locked(
                "base.sensitive",
                "it touches secrets (keys, credentials, .env)",
            ));
        }
    }
    // Files it writes, where the path is written out: `open('/x', 'w')`, `Path('/x').write_text`,
    // `writeFileSync('/x')`, `shutil.copy(a, '/x')`.
    // The path must be the call's first argument, written out (`open(p, 'w')` names no path).
    let first_arg = |tail: &str| -> Option<String> {
        let t = tail.trim_start();
        t.starts_with(['\'', '"', '`'])
            .then(|| literals(t).into_iter().next())
            .flatten()
    };
    let after = |marker: &str| -> Vec<String> {
        code.match_indices(marker)
            .filter_map(|(k, _)| {
                let tail = &code[k + marker.len()..];
                let first = first_arg(tail)?;
                if marker == "open(" {
                    // Its mode, before the call closes: `'w'`, `'a'`, `'x'`, `'r+'`.
                    let end = tail.find(')').unwrap_or(tail.len());
                    let mode = literals(&tail[..end]).into_iter().nth(1)?;
                    let writes = !mode.is_empty()
                        && mode.len() <= 3
                        && mode.chars().all(|c| "rwaxbt+U".contains(c))
                        && mode.chars().any(|c| "wax+".contains(c));
                    return writes.then_some(first);
                }
                Some(first)
            })
            .collect()
    };
    let mut writes = vec![];
    for m in [
        "open(",
        "writeFileSync(",
        "writeFile(",
        "appendFileSync(",
        "mkdirSync(",
    ] {
        writes.extend(after(m));
    }
    for (k, _) in code.match_indices("Path(") {
        let tail = &code[k + 5..];
        let close = tail.find(')').unwrap_or(0);
        let rest = &tail[close..];
        if ["write_text", "write_bytes", "mkdir", "touch"]
            .iter()
            .any(|m| rest.starts_with(&format!(").{m}")))
            && let Some(first) = first_arg(&tail[..close])
        {
            writes.push(first);
        }
    }
    for m in [
        "shutil.copy(",
        "shutil.copy2(",
        "shutil.copyfile(",
        "shutil.copytree(",
        "shutil.move(",
        "copyFileSync(",
        "os.rename(",
        "os.replace(",
    ] {
        for (k, _) in code.match_indices(m) {
            let tail = &code[k + m.len()..];
            let end = tail.find(')').unwrap_or(tail.len());
            if let Some(dst) = literals(&tail[..end]).get(1) {
                writes.push(dst.clone());
            }
        }
    }
    if let Some(v) = writes
        .iter()
        .filter(|t| pathlike(t))
        .find_map(|t| judge_write(p, t))
    {
        return Some(v);
    }
    // Commands it runs, where the command is written out as the call's first argument
    // (`os.system('rm …')`, `subprocess.run(['git', 'push'])`, `execSync('…')`).
    for m in [
        "system(",
        "subprocess.run(",
        "subprocess.call(",
        "subprocess.check_call(",
        "subprocess.check_output(",
        "subprocess.Popen(",
        "popen(",
        "execSync(",
        "execFileSync(",
        "execFile(",
        "exec(",
        "spawnSync(",
        "spawn(",
        "%x(",
    ] {
        for (k, _) in code.match_indices(m) {
            if let Some(line) = call_command(&code[k + m.len()..]) {
                let v = judge_line(p, &line, &[], 1);
                if v.decision != Decision::Allow {
                    return Some(v);
                }
            }
        }
    }
    None
}

/// Files `sed -i` and `perl -i` change: not the script (`sed -i '' '/x/d' f` changes `f`).
fn inplace_files(cmd: &str, w: &[String]) -> Vec<String> {
    let inplace = w.iter().skip(1).any(|a| {
        a == "--in-place"
            || a.starts_with("--in-place=")
            || a.strip_prefix('-').is_some_and(|f| {
                !f.starts_with('-') && (f.starts_with('i') || cmd == "perl" && f.contains('i'))
            })
    });
    if !inplace {
        return vec![];
    }
    let mut files = vec![];
    let mut script_given = false;
    let mut i = 1;
    while i < w.len() {
        let a = w[i].as_str();
        if a == "-e" || a == "-f" || a == "--expression" || a == "--file" {
            script_given = true;
            i += 2;
            continue;
        }
        if cmd == "perl" && a.starts_with('-') && !a.starts_with("--") && a.ends_with('e') {
            script_given = true;
            i += 2;
            continue;
        }
        if a == "-i" && cmd != "perl" && w.get(i + 1).is_some_and(|x| x.is_empty()) {
            // macOS: `-i ''`, no backup.
            i += 2;
            continue;
        }
        if a.starts_with('-') {
            i += 1;
            continue;
        }
        if !script_given && cmd != "perl" {
            script_given = true;
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }
    files
}

/// Output thrown away or shown: `/dev/null`, `/dev/stdout`, `/dev/stderr`, `/dev/tty`.
fn discarded(target: &str) -> bool {
    matches!(
        target,
        "/dev/null" | "/dev/stdout" | "/dev/stderr" | "/dev/tty"
    )
}

/// A download that sends nothing (downloading to this machine is let through): `curl` or `wget` to http(s)
/// addresses with no data, form, upload, config file or other method than GET or HEAD, writing only
/// where a write would be let through.
fn fetch_only(p: &Project, part: &Part) -> bool {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    let get = |m: &str| matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD");
    let web = |a: &str| !a.contains("://") || a.starts_with("http://") || a.starts_with("https://");
    let writes_ok = |t: &str| judge_write(p, t).is_none();
    match cmd {
        "curl" => {
            // Only the options listed here (`-D ~/.zshrc`, `-c`, `--trace`,
            // `--output-dir`, `-H @file`, `--url-query @file` write outside or send a file).
            let url = |a: &str| !a.starts_with('@') && web(a);
            let mut remote_name = false;
            let mut i = 1;
            while i < w.len() {
                let a = w[i].as_str();
                if let Some(l) = a.strip_prefix("--") {
                    let (name, val) = match l.split_once('=') {
                        Some((n, v)) => (n, Some(v.to_string())),
                        None => (l, None),
                    };
                    let takes = matches!(
                        name,
                        "output"
                            | "request"
                            | "max-time"
                            | "connect-timeout"
                            | "retry"
                            | "retry-delay"
                            | "retry-max-time"
                            | "user-agent"
                            | "header"
                            | "range"
                            | "max-redirs"
                            | "url"
                    );
                    let has_val = val.is_some();
                    let v = if takes {
                        match val {
                            Some(v) => v,
                            None => {
                                i += 1;
                                w.get(i).cloned().unwrap_or_default()
                            }
                        }
                    } else {
                        String::new()
                    };
                    let ok = match name {
                        "silent" | "show-error" | "location" | "fail" | "fail-with-body"
                        | "head" | "include" | "verbose" | "compressed" | "insecure"
                        | "globoff" | "progress-bar" | "no-progress-meter" | "http1.1"
                        | "http2" | "ipv4" | "ipv6" => !has_val,
                        "remote-name" | "remote-name-all" => {
                            remote_name = true;
                            !has_val
                        }
                        "output" => discarded(&v) || v == "-" || writes_ok(&v),
                        "request" => get(&v),
                        "header" | "user-agent" => !v.starts_with('@'),
                        "url" => url(&v),
                        "max-time" | "connect-timeout" | "retry" | "retry-delay"
                        | "retry-max-time" | "range" | "max-redirs" => true,
                        _ => false,
                    };
                    if !ok {
                        return false;
                    }
                } else if let Some(sh) = a.strip_prefix('-').filter(|x| !x.is_empty()) {
                    for (k, c) in sh.char_indices() {
                        match c {
                            's' | 'S' | 'L' | 'f' | 'I' | 'i' | 'v' | 'k' | 'g' | '#' | '0'
                            | '1' | '4' | '6' => {}
                            'O' => remote_name = true,
                            'o' | 'X' | 'm' | 'A' | 'H' | 'r' => {
                                let rest = &sh[k + c.len_utf8()..];
                                let v = if rest.is_empty() {
                                    i += 1;
                                    w.get(i).cloned().unwrap_or_default()
                                } else {
                                    rest.to_string()
                                };
                                let ok = match c {
                                    'o' => discarded(&v) || v == "-" || writes_ok(&v),
                                    'X' => get(&v),
                                    'A' | 'H' => !v.starts_with('@'),
                                    _ => true,
                                };
                                if !ok {
                                    return false;
                                }
                                break;
                            }
                            _ => return false,
                        }
                    }
                } else if !url(a) {
                    return false;
                }
                i += 1;
            }
            // `-O`: it saves into the folder it runs in.
            !remote_name || writes_ok("./x")
        }
        "wget" => {
            let mut to_file = false;
            let mut i = 1;
            while i < w.len() {
                let a = w[i].as_str();
                let (name, val) = match a.split_once('=') {
                    Some((n, v)) if n.starts_with("--") => (n, Some(v.to_string())),
                    _ => (a, None),
                };
                let next = || {
                    val.clone()
                        .or_else(|| w.get(i + 1).cloned())
                        .unwrap_or_default()
                };
                match name {
                    "--post-data" | "--post-file" | "--body-data" | "--body-file" | "-e"
                    | "--execute" | "--config" => return false,
                    "--method" => {
                        if !get(&next()) {
                            return false;
                        }
                        i += val.is_none() as usize;
                    }
                    "-O" | "--output-document" => {
                        to_file = true;
                        let t = next();
                        if t != "-" && !writes_ok(&t) {
                            return false;
                        }
                        i += val.is_none() as usize;
                    }
                    "-o" | "--output-file" | "-a" | "--append-output" => {
                        if !writes_ok(&next()) {
                            return false;
                        }
                        i += val.is_none() as usize;
                    }
                    "-P" | "--directory-prefix" => {
                        to_file = true;
                        if !writes_ok(&format!("{}/x", next())) {
                            return false;
                        }
                        i += val.is_none() as usize;
                    }
                    _ if a.starts_with("-O") && a.len() > 2 => {
                        to_file = true;
                        if &a[2..] != "-" && !writes_ok(&a[2..]) {
                            return false;
                        }
                    }
                    _ if !a.starts_with('-') && !web(a) => return false,
                    // Only these others (`--use-askpass` runs a program,
                    // `--save-cookies`, `--warc-file` write anywhere).
                    "-t" | "--tries" | "-T" | "--timeout" | "-U" | "--user-agent" | "--header"
                    | "--max-redirect" | "--progress" => i += val.is_none() as usize,
                    "-q"
                    | "--quiet"
                    | "-nv"
                    | "--no-verbose"
                    | "-S"
                    | "--server-response"
                    | "--spider"
                    | "-c"
                    | "--continue"
                    | "-N"
                    | "--timestamping"
                    | "-nc"
                    | "--no-clobber"
                    | "--no-check-certificate"
                    | "--show-progress" => {}
                    _ if a.starts_with('-') => return false,
                    _ => {}
                }
                i += 1;
            }
            // No -O or -P: it saves into the folder it runs in.
            to_file || writes_ok("./x")
        }
        _ => false,
    }
}

/// `aws s3 ls`, or `aws s3 cp|sync` from S3 to this computer (a download to this machine), writing only where a
/// write would be let through and deleting nothing.
fn s3_download(p: &Project, part: &Part) -> bool {
    let w = &part.words;
    let Some(at) = w.iter().position(|a| a == "s3") else {
        return false;
    };
    // Only the global options before `s3`: a profile, a region, an output format.
    let before_ok = w[1..at].iter().enumerate().all(|(k, a)| {
        a.starts_with("--") || {
            let prev = w[k].as_str();
            matches!(
                prev,
                "--profile" | "--region" | "--output" | "--endpoint-url"
            )
        }
    });
    if !before_ok {
        return false;
    }
    let rest = &w[at + 1..];
    match rest.first().map(String::as_str) {
        Some("ls") => true,
        Some("cp" | "sync") => {
            if rest.iter().any(|a| a == "--delete") {
                return false;
            }
            let Some(src) = rest.iter().position(|a| a.starts_with("s3://")) else {
                return false;
            };
            match rest.get(src + 1) {
                Some(dst) if !dst.starts_with("s3://") && !dst.starts_with("--") => {
                    dst == "-" || judge_write(p, dst).is_none()
                }
                _ => false,
            }
        }
        _ => false,
    }
}

const READ_ONLY: &[&str] = &[
    "ls", "pwd", "echo", "printf", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg",
    "ag", "find", "tree", "file", "stat", "du", "which", "type", "sort", "uniq", "cut", "tr",
    "diff", "cmp", "basename", "dirname", "realpath", "true", "false", "test", "[", "date", "jq",
    "sed", "nl", "column", "less", "more", "fd", "whoami", "uname", "env", "printenv",
];

/// The built-in allows for one part (only in the automatic tier).
fn baseline_allow(p: &Project, part: &Part, strict: bool) -> Option<Verdict> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str)?;
    // Output thrown away (`2>/dev/null`) writes nothing (commands that only look were asked for
    // it).
    if part.writes.iter().any(|t| !discarded(t)) {
        return None;
    }
    for r in &part.reads {
        judge_read(p, r).map_or(Ok(()), Err).ok()?;
    }
    let a1 = w.get(1).map(String::as_str).unwrap_or("");
    let check_paths = || {
        w.iter()
            .skip(1)
            .filter(|a| (pathlike(a) || p.cwd.is_some()) && !a.starts_with('-'))
            .all(|a| judge_read(p, a).is_none())
    };
    if deletes_built(p, part) {
        return Some(allow(
            "base.delete_built",
            "it deletes build output the project makes again",
        ));
    }
    if !strict && !part.env && (fetch_only(p, part) || cmd == "aws" && s3_download(p, part)) {
        return check_paths()
            .then(|| allow("base.fetch", "downloads to this computer, sends nothing"));
    }
    if READ_ONLY.contains(&cmd) {
        let writes = match cmd {
            "find" => w.iter().any(|a| {
                matches!(
                    a.as_str(),
                    "-delete"
                        | "-exec"
                        | "-execdir"
                        | "-ok"
                        | "-okdir"
                        | "-fprint"
                        | "-fprintf"
                        | "-fls"
                )
            }),
            "sed" => flag(w, &['i'], &["in-place"]) || w.iter().any(|a| a.starts_with("-i")),
            "jq" => false,
            _ => false,
        };
        if !writes && check_paths() {
            return Some(allow("base.read", "reads the project"));
        }
        return None;
    }
    if cmd == "git" {
        // `git -c core.pager=…`, `-c core.sshCommand=…`, `GIT_SSH_COMMAND=…`: what runs is not seen.
        if part.env || w.iter().any(|a| a == "-c" || a.starts_with("--config-env")) {
            return None;
        }
        let (sub, rest) = git_sub(w);
        let ok = match sub.as_deref() {
            Some(
                "status" | "diff" | "log" | "show" | "rev-parse" | "ls-files" | "blame"
                | "describe" | "shortlog" | "reflog" | "rev-list" | "cat-file" | "ls-tree"
                | "merge-base" | "grep",
            ) => true,
            Some("branch") => {
                rest.iter().all(|a| a.starts_with('-'))
                    && !flag(
                        &rest,
                        &['d', 'D', 'm', 'M', 'c', 'C', 'f'],
                        &[
                            "delete",
                            "move",
                            "copy",
                            "force",
                            "set-upstream-to",
                            "unset-upstream",
                            "edit-description",
                        ],
                    )
            }
            Some("remote") => rest.iter().all(|a| a == "-v" || a == "--verbose"),
            // Downloads only: nothing of this computer goes out.
            Some("fetch" | "ls-remote")
                if !strict && !flag(&rest, &[], &["upload-pack", "exec"]) =>
            {
                return check_paths()
                    .then(|| allow("base.fetch", "downloads to this computer, sends nothing"));
            }
            Some("tag") => rest.is_empty() || rest.iter().all(|a| a == "-l" || a == "--list"),
            Some("stash") => rest.first().is_some_and(|a| a == "list" || a == "show"),
            Some("config") => {
                flag(&rest, &['l'], &["get", "list", "get-all"])
                    && !flag(&rest, &[], &["global", "system"])
            }
            _ => false,
        };
        return (ok && check_paths()).then(|| allow("base.git_read", "looks at git"));
    }
    // the project's declared tests and checks
    let checky = |s: &str| {
        let base = s.split(':').next().unwrap_or(s);
        matches!(
            base,
            "test"
                | "tests"
                | "lint"
                | "typecheck"
                | "type-check"
                | "check"
                | "format:check"
                | "fmt:check"
        ) || matches!(s, "format:check" | "fmt:check")
    };
    if matches!(cmd, "npm" | "pnpm" | "yarn" | "bun") {
        let script = match a1 {
            "run" | "run-script" => w.get(2).map(String::as_str),
            "test" | "t" if cmd != "yarn" || p.scripts.iter().any(|s| s == "test") => Some("test"),
            "" => None,
            s if cmd != "npm" && !s.starts_with('-') => Some(s),
            _ => None,
        };
        if let Some(s) = script
            && checky(s)
            && p.scripts.iter().any(|x| x == s)
        {
            return Some(allow(
                "base.checks",
                "runs the project's declared tests and checks",
            ));
        }
        let frozen = |lock: &str, flags: &[&str]| {
            p.lockfiles.iter().any(|l| l == lock) && w.iter().any(|a| flags.contains(&a.as_str()))
        };
        let install = match (cmd, a1) {
            ("npm", "ci") => p
                .lockfiles
                .iter()
                .any(|l| l == "package-lock.json" || l == "npm-shrinkwrap.json"),
            ("pnpm", "install" | "i") => frozen("pnpm-lock.yaml", &["--frozen-lockfile"]),
            ("yarn", "install" | "") => frozen("yarn.lock", &["--frozen-lockfile", "--immutable"]),
            ("bun", "install" | "i") => {
                frozen("bun.lock", &["--frozen-lockfile"])
                    || frozen("bun.lockb", &["--frozen-lockfile"])
            }
            _ => false,
        };
        if install {
            return Some(allow(
                "base.install_locked",
                "installs what the lock file declares",
            ));
        }
        return None;
    }
    let ok = match (cmd, a1) {
        ("cargo", "test" | "check" | "clippy" | "nextest") => p.has("Cargo.toml"),
        ("cargo", "fmt") => p.has("Cargo.toml") && w.iter().any(|a| a == "--check"),
        ("cargo", "fetch") => p.has("Cargo.lock"),
        ("go", "test" | "vet") => p.has("go.mod"),
        ("go", "mod") => p.has("go.sum") && w.get(2).is_some_and(|a| a == "download"),
        ("swift", "test") => p.has("Package.swift"),
        ("make", t) => checky(t) && p.make_targets.iter().any(|x| x == t),
        ("npx" | "pnpx" | "bunx", "tsc") => {
            p.has("tsconfig.json") && w.iter().any(|a| a == "--noEmit")
        }
        ("tsc", _) => p.has("tsconfig.json") && w.iter().any(|a| a == "--noEmit"),
        ("pytest", _) => ["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini"]
            .iter()
            .any(|f| p.has(f)),
        ("uv", "sync") => p.has("uv.lock") && flag(w, &[], &["locked", "frozen"]),
        ("poetry", "install") => p.has("poetry.lock"),
        _ => false,
    };
    ok.then(|| {
        allow(
            "base.checks",
            "runs the project's declared tests and checks",
        )
    })
}

/// The class a part falls in: command plus subcommand.
fn part_key(w: &[String]) -> Option<String> {
    let cmd = w.first()?;
    let multi = [
        "git",
        "npm",
        "pnpm",
        "yarn",
        "bun",
        "cargo",
        "go",
        "docker",
        "podman",
        "kubectl",
        "gh",
        "make",
        "just",
        "npx",
        "pnpx",
        "bunx",
        "uv",
        "poetry",
        "pip",
        "pip3",
        "brew",
        "swift",
        "xcrun",
        "python",
        "python3",
        "node",
        "deno",
        "ruby",
        "perl",
        "php",
        "terraform",
        "helm",
    ];
    if !multi.contains(&cmd.as_str()) {
        return Some(cmd.clone());
    }
    let words: Vec<&String> = if cmd == "git" {
        let (sub, _) = git_sub(w);
        return Some(match sub {
            Some(s) => format!("git {s}"),
            None => "git".into(),
        });
    } else {
        w.iter().skip(1).filter(|a| !a.starts_with('-')).collect()
    };
    let Some(first) = words.first() else {
        return Some(cmd.clone());
    };
    if matches!(cmd.as_str(), "npm" | "pnpm" | "yarn" | "bun")
        && matches!(first.as_str(), "run" | "run-script" | "exec")
        && let Some(s) = words.get(1)
    {
        return Some(format!("{cmd} {first} {s}"));
    }
    Some(format!("{cmd} {first}"))
}

/// The class a command falls in, for an allow or refuse rule: `npm test -- auth` is
/// `npm test`. `None` for several parts or anything the parser cannot see through.
pub fn key(command: &str) -> Option<String> {
    let parsed = parse(command);
    if parsed.opaque || !parsed.hidden.is_empty() || parsed.parts.len() != 1 {
        return None;
    }
    part_key(&parsed.parts[0].words)
}

fn user_rule<'a>(rules: &'a [UserRule], kind: RuleKind, part: &Part) -> Option<&'a UserRule> {
    let k = part_key(&part.words)?;
    rules
        .iter()
        .find(|r| r.kind == kind && r.pattern.trim() == k)
}

fn judge_part(p: &Project, part: &Part, user: &[UserRule], strict: bool) -> Verdict {
    if let Some(r) = user_rule(user, RuleKind::Deny, part) {
        return v(
            Decision::Deny,
            &format!("user:{}", r.id),
            format!(
                "The user's CouchShip rule refuses `{}` in this project.",
                r.pattern
            ),
            false,
        );
    }
    if let Some(v) = baseline_ask(p, part, strict) {
        return v;
    }
    if let Some(r) = user_rule(user, RuleKind::Allow, part) {
        return v(
            Decision::Allow,
            &format!("user:{}", r.id),
            format!("allowed by the user's rule `{}`", r.pattern),
            false,
        );
    }
    // Not on the list: let through. The built-in allows only name the rule.
    baseline_allow(p, part, strict).unwrap_or_else(routine)
}

/// What is not on the list of things always asked: let through, however it is written.
fn routine() -> Verdict {
    v(
        Decision::Allow,
        "base.routine",
        "nothing on the list of things always asked",
        true,
    )
}

/// Where a `cd` (or `pushd`) part moves to: `None` when the part is not one; `Some(None)` when
/// where it goes cannot be told (`cd -`, a variable, `popd`). Later parts' relative paths start
/// there (`cd … && …` lines that only look were always asked).
fn moves_to(here: &Project, part: &Part) -> Option<Option<PathBuf>> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str)?;
    if !matches!(cmd, "cd" | "pushd" | "popd") || part.sudo {
        return None;
    }
    if !part.writes.iter().all(|t| discarded(t)) || !part.reads.is_empty() || cmd == "popd" {
        return Some(None);
    }
    let rest: Vec<&String> = w[1..]
        .iter()
        .filter(|a| !matches!(a.as_str(), "-L" | "-P" | "-e" | "-@"))
        .collect();
    Some(match rest.as_slice() {
        [] => Some(here.home.clone()),
        [d] if d.as_str() != "-"
            && !d
                .trim_start_matches("$HOME")
                .trim_start_matches("${HOME}")
                .contains('$') =>
        {
            Some(resolve(here, d))
        }
        _ => None,
    })
}

/// The commands `xargs` and `find -exec` run, as parts of their own (`xargs rm`, `find … -exec rm {} +`).
fn sub_parts(part: &Part) -> Vec<Part> {
    let w = &part.words;
    let cmd = w.first().map(String::as_str).unwrap_or("");
    let mut out = vec![];
    let mut make = |words: &[String]| {
        if words.is_empty() {
            return;
        }
        let mut q = Part {
            words: words.to_vec(),
            piped: part.piped,
            ..Part::default()
        };
        strip_prefixes(&mut q);
        out.push(q);
    };
    match cmd {
        "xargs" => {
            let mut i = 1;
            while i < w.len() {
                let a = w[i].as_str();
                if matches!(
                    a,
                    "-I" | "-n" | "-P" | "-L" | "-s" | "-d" | "-E" | "-a" | "-J" | "-R" | "-S"
                ) {
                    i += 2;
                } else if a.starts_with('-') {
                    i += 1;
                } else {
                    break;
                }
            }
            make(&w[i.min(w.len())..]);
        }
        "find" => {
            let mut i = 1;
            while i < w.len() {
                if matches!(w[i].as_str(), "-exec" | "-execdir" | "-ok" | "-okdir") {
                    let from = i + 1;
                    let mut j = from;
                    while j < w.len() && w[j] != ";" && w[j] != "+" {
                        j += 1;
                    }
                    make(&w[from..j]);
                    i = j;
                }
                i += 1;
            }
        }
        _ => {}
    }
    out
}

/// A download run as code: piped into a shell or interpreter that reads its program from the
/// pipe (`curl … | sh`), or inside `$( )` / `<( )` on a line that runs a shell or interpreter
/// (`bash -c "$(curl …)"`). Parsing what was downloaded (`curl … | python3 -c '…'`, `| jq`) is
/// not running it.
fn runs_download(parsed: &Parsed) -> bool {
    // A download from another computer (not a local server or socket).
    let fetches = |q: &Part| {
        q.words
            .first()
            .is_some_and(|c| FETCHERS.contains(&c.as_str()))
            && !(q.words.iter().any(|a| a == "--unix-socket") || {
                let urls: Vec<&String> = q.words.iter().filter(|a| url_like(a)).collect();
                !urls.is_empty() && urls.iter().all(|a| local_url(a))
            })
    };
    let runner = |q: &Part| {
        q.words.first().is_some_and(|c| {
            SHELLS.contains(&c.as_str()) || matches!(c.as_str(), "eval" | "source" | ".")
        })
    };
    let reads_program = |q: &Part| {
        runner(q)
            && inner_commands(q).is_empty()
            && interpreter_code(q).is_empty()
            && q.words.iter().skip(1).all(|a| a.starts_with('-'))
    };
    // `bash -c "$(curl …)"`, `bash <(curl …)`, `eval "$(curl …)"`, `source <(curl …)`: the
    // program is what `$( )` gives.
    let runs_hidden = |q: &Part| {
        runner(q)
            && (inner_commands(q)
                .iter()
                .any(|c| c.trim().is_empty() || c.contains("$()"))
                || q.words.iter().any(|a| a == "/dev/fd/63")
                || matches!(q.words.first().map(String::as_str), Some("eval"))
                    && q.words
                        .iter()
                        .skip(1)
                        .all(|a| a.trim().is_empty() || a.contains("$()")))
    };
    // `curl -o i.sh … && sh i.sh`: a file downloaded and then run on the same line.
    let saved: Vec<String> = parsed
        .parts
        .iter()
        .filter(|q| fetches(q))
        .flat_map(|q| {
            let mut out = outputs(q);
            out.extend(q.writes.iter().cloned());
            // Saved under the address's own name: `wget URL`, `curl -O URL`.
            let named = q.words.first().is_some_and(|c| c == "wget")
                || q.words.iter().any(|a| {
                    a == "--remote-name"
                        || a.starts_with('-') && !a.starts_with("--") && a.contains('O')
                });
            if named {
                out.extend(
                    q.words
                        .iter()
                        .filter(|a| a.contains("://"))
                        .filter_map(|u| u.rsplit('/').next().map(str::to_string)),
                );
            }
            out
        })
        .map(|f| f.trim_start_matches("./").to_string())
        .filter(|f| !f.is_empty())
        .collect();
    let runs_saved = |q: &Part| {
        let w = &q.words;
        let first = w.first().map(|c| c.trim_start_matches("./")).unwrap_or("");
        saved.iter().any(|f| {
            first == f || runner(q) && w.iter().skip(1).any(|a| a.trim_start_matches("./") == f)
        })
    };
    parsed
        .parts
        .windows(2)
        .any(|pair| fetches(&pair[0]) && pair[1].piped && reads_program(&pair[1]))
        || parsed
            .hidden
            .iter()
            .any(|h| parse(h).parts.iter().any(fetches))
            && parsed.parts.iter().any(runs_hidden)
        || !saved.is_empty() && parsed.parts.iter().any(runs_saved)
}

fn judge_command(p: &Project, cmd: &str, user: &[UserRule]) -> Verdict {
    judge_line(p, cmd, user, 0)
}

fn judge_line(p: &Project, cmd: &str, user: &[UserRule], depth: u8) -> Verdict {
    judge_line_in(p, cmd, user, depth, false)
}

/// `NAME=value`: the value if it is written out (a path, `~/…`, `$HOME/…`), unknown otherwise
/// (another variable, `$( )`, nothing).
fn set_var(vars: &mut std::collections::HashMap<String, Option<String>>, assign: &str) {
    let Some((name, value)) = assign.split_once('=') else {
        return;
    };
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return;
    }
    let rest = value
        .strip_prefix("$HOME")
        .or_else(|| value.strip_prefix("${HOME}"))
        .unwrap_or(value);
    let plain = !value.is_empty() && !rest.contains('$') && !rest.contains('`');
    vars.insert(name.to_string(), plain.then(|| value.to_string()));
}

/// A word with the line's known variables put in (`$S/x`, `${S}/x`).
fn expand(word: &str, vars: &std::collections::HashMap<String, Option<String>>) -> String {
    if !word.contains('$') {
        return word.to_string();
    }
    let chars: Vec<char> = word.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '$' {
            let braced = chars.get(i + 1) == Some(&'{');
            let from = if braced { i + 2 } else { i + 1 };
            let mut j = from;
            while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            let name: String = chars[from..j].iter().collect();
            let closed = !braced || chars.get(j) == Some(&'}');
            if !name.is_empty()
                && closed
                && let Some(Some(v)) = vars.get(&name)
            {
                out.push_str(v);
                i = if braced { j + 1 } else { j };
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn expand_part(part: &Part, vars: &std::collections::HashMap<String, Option<String>>) -> Part {
    if vars.is_empty() {
        return part.clone();
    }
    let all = |v: &[String]| v.iter().map(|w| expand(w, vars)).collect::<Vec<_>>();
    Part {
        words: all(&part.words),
        writes: all(&part.writes),
        reads: all(&part.reads),
        clears: all(&part.clears),
        ..part.clone()
    }
}

/// One command line in the automatic tier: the worst of its parts, each allowed unless it is on the
/// list. What runs inside it (a loop's body, `sh -c`, `eval`, `xargs`, `find -exec`, a remote
/// `ssh`, `$( )`, code given to an interpreter) is looked at for the list too, as written; nothing
/// is asked only because it cannot be seen through. `remote`: what `ssh` runs on another computer,
/// where `sudo` is that computer's business (logging in to a server to run commands is not asked by itself); what it
/// runs is still judged.
fn judge_line_in(p: &Project, cmd: &str, user: &[UserRule], depth: u8, remote: bool) -> Verdict {
    if depth > 6 {
        return routine();
    }
    let parsed = parse(cmd);
    // Starts from the first part's own verdict, so the rule named is the one that decided; a
    // download run as code names that first.
    let mut out: Option<Verdict> =
        runs_download(&parsed).then(|| ask_locked("base.network", "it runs what it downloads"));
    let mut here = p.clone();
    let join = |out: Option<Verdict>, v: Verdict| {
        Some(match out {
            Some(o) => worst(o, v),
            None => v,
        })
    };
    // Variables given a written-out value earlier on this line (`S=/private/tmp/x; rm -rf $S/a`,
    // `export D=~/Desktop`): their value is as plain as if written there.
    let mut vars: std::collections::HashMap<String, Option<String>> = Default::default();
    let mut sets = parsed.sets.iter().peekable();
    for (k, raw) in parsed.parts.iter().enumerate() {
        while let Some((_, a)) = sets.next_if(|(at, _)| *at <= k) {
            set_var(&mut vars, a);
        }
        let expanded = expand_part(raw, &vars);
        let part = &expanded;
        if raw.words.first().is_some_and(|c| {
            matches!(
                c.as_str(),
                "export" | "declare" | "typeset" | "local" | "readonly"
            )
        }) {
            for a in raw.words.iter().skip(1).filter(|a| !a.starts_with('-')) {
                set_var(&mut vars, a);
            }
        }
        if let Some(to) = moves_to(&here, part) {
            let went = match &to {
                Some(dir) if sensitive(&here, dir) => ask_locked(
                    "base.sensitive",
                    "it goes into a folder with secrets (keys, credentials)",
                ),
                _ => allow("base.read", "moves into a folder"),
            };
            if let Some(dir) = to {
                here.cwd = Some(dir);
            }
            out = join(out, went);
            continue;
        }
        let unsudo = |q: &Part| {
            let mut q = q.clone();
            if remote {
                q.sudo = false;
            }
            q
        };
        out = join(out, judge_part(&here, &unsudo(part), user, false));
        for line in inner_commands(part) {
            out = join(out, judge_line_in(&here, &line, user, depth + 1, remote));
        }
        if part.words.first().is_some_and(|c| c == "ssh")
            && let Some(line) = ssh_remote(&part.words)
        {
            out = join(out, judge_line_in(&here, &line, user, depth + 1, true));
        }
        for sub in sub_parts(part) {
            // `xargs rm`, `find -exec rm`: what they delete is not written out, so never the build
            // output's exemption.
            if sub.words.first().is_some_and(|c| {
                matches!(
                    c.as_str(),
                    "rm" | "rmdir" | "unlink" | "srm" | "shred" | "trash"
                )
            }) {
                out = join(out, ask_locked("base.delete_file", "it deletes files"));
                continue;
            }
            out = join(out, judge_part(&here, &unsudo(&sub), user, false));
            for line in inner_commands(&sub) {
                out = join(out, judge_line_in(&here, &line, user, depth + 1, remote));
            }
        }
        let prog = part.words.first().map(String::as_str).unwrap_or("");
        for code in interpreter_code(part) {
            if let Some(v) = code_ask(&here, prog, &code) {
                out = join(out, v);
            }
        }
    }
    let mut out = out.unwrap_or_else(|| allow("base.read", "nothing to run"));
    // What runs inside $( ), backticks and <( ) counts too.
    for h in &parsed.hidden {
        out = worst(out, judge_line_in(p, h, user, depth + 1, remote));
    }
    // A program written into the line for an interpreter (`python3 - <<'EOF'`).
    for (prog, body) in &parsed.bodies {
        let base = prog.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
        if matches!(
            base,
            "python"
                | "pypy"
                | "node"
                | "nodejs"
                | "bun"
                | "deno"
                | "ruby"
                | "perl"
                | "php"
                | "osascript"
                | "lua"
                | "Rscript"
        ) && let Some(v) = code_ask(p, base, body)
        {
            out = worst(out, v);
        }
    }
    out
}

/// A plugin's tool, by its name's words (asked only when the name plainly is one of the listed things): sending a message, an email
/// or a post; deleting; releasing, deploying, uploading. A name that starts with looking (`get_…`,
/// `list_…`, `search_…`) is looking.
fn plugin_tool(tool: &str) -> Option<Verdict> {
    let name = tool.splitn(3, "__").nth(2).unwrap_or(tool);
    let words = name_words(name);
    let looks = [
        "get", "list", "read", "search", "find", "fetch", "query", "view", "show", "describe",
        "lookup", "count", "status", "check", "preview", "inspect",
    ];
    if words.first().is_some_and(|w| looks.contains(&w.as_str())) {
        return None;
    }
    let any = |ks: &[&str]| words.iter().any(|w| ks.contains(&w.as_str()));
    if any(&[
        "send", "reply", "forward", "post", "tweet", "comment", "email", "mail", "dm",
    ]) {
        return Some(ask_locked(
            "base.external",
            "it sends a message or a post for you",
        ));
    }
    if any(&[
        "delete", "remove", "destroy", "purge", "trash", "erase", "wipe", "discard", "clean",
        "cleanup", "unlink",
    ]) {
        return Some(ask_locked("base.delete_file", "it deletes something"));
    }
    // Not `release` (computer use's `app_release` lets an app go).
    if any(&["deploy", "publish", "ship", "upload", "push", "rollout"]) {
        return Some(ask_locked(
            "base.release",
            "it releases, deploys or uploads",
        ));
    }
    None
}

/// Paths in a tool's input (any depth): one that is a secret's place is asked.
fn secret_in(p: &Project, input: &Value, depth: u8) -> bool {
    match input {
        Value::String(s) => pathlike(s) && !s.contains('\n') && sensitive(p, &resolve(p, s)),
        Value::Array(a) if depth < 4 => a.iter().any(|x| secret_in(p, x, depth + 1)),
        Value::Object(o) if depth < 4 => o.values().any(|x| secret_in(p, x, depth + 1)),
        _ => false,
    }
}

/// The decision for one permission request in the automatic tier: the tool's name and input as
/// Claude Code gives them. Allowed unless what it does is on the list; the person's own refusals
/// refuse. The other tiers use only its refusals ("ask me every time" asks everything; its "read-only"
/// switch is [`read_only`]).
pub fn judge(tool: &str, input: &Value, p: &Project, user: &[UserRule]) -> Verdict {
    let s = |k: &str| input.get(k).and_then(Value::as_str);
    let sensitive_ask = || {
        ask_locked(
            "base.sensitive",
            "it touches secrets (keys, credentials, .env)",
        )
    };
    match tool {
        "Bash" => match s("command") {
            Some(c) => judge_command(p, c, user),
            None => routine(),
        },
        "Read" | "NotebookRead" | "Grep" | "Glob" | "LS" => {
            match s("file_path")
                .or_else(|| s("notebook_path"))
                .or_else(|| s("path"))
            {
                Some(f) => match judge_read(p, f) {
                    Some(v) if v.locked => v,
                    // Inside .git: not on the list (writing there is); "read-only" keeps asking it.
                    Some(_) => routine(),
                    None => allow("base.read", "reads the project"),
                },
                None => allow("base.read", "reads the project"),
            }
        }
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
            match s("file_path").or_else(|| s("notebook_path")) {
                Some(f) => {
                    if let Some(v) = judge_write(p, f) {
                        return v;
                    }
                    // Writing nothing over a file that has something in it empties it.
                    let empties = tool == "Write"
                        && s("content") == Some("")
                        && std::fs::metadata(resolve(p, f)).is_ok_and(|m| m.len() > 0);
                    if empties {
                        return ask_locked("base.delete_file", "it empties a file");
                    }
                    allow("base.edit", "edits the project")
                }
                None => routine(),
            }
        }
        // Looking at the web only (viewing pages and searching are let through).
        "WebFetch" | "WebSearch" => allow("base.web", "looks at the web, changes nothing"),
        // Not permissions but the person's own answers: a question (questions are not answered for them) and a plan to
        // approve. They always go to the person.
        "AskUserQuestion" | "ExitPlanMode" => v(
            Decision::Ask,
            "none",
            "the user answers this themselves",
            false,
        ),
        _ => {
            if secret_in(p, input, 0) {
                return sensitive_ask();
            }
            // A tool that runs a command (Monitor, a plugin's terminal): the command is judged.
            if let Some(c) = s("command") {
                let v = judge_command(p, c, user);
                if v.decision != Decision::Allow {
                    return v;
                }
            }
            if tool.starts_with("mcp__") {
                return plugin_tool(tool)
                    .unwrap_or_else(|| allow("base.tool", "a plugin's tool, nothing on the list"));
            }
            // Claude Code's own tools (helpers, skills, to-dos, …): an artifact deleted is the
            // one thing on the list among them.
            if tool == "Artifact" && s("action") == Some("delete") {
                return ask_locked("base.delete_file", "it deletes something");
            }
            allow("base.tool", "Claude Code's own tool, nothing on the list")
        }
    }
}

/// What adding an allow rule says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NewRule {
    /// It can be added.
    Ok,
    /// It would cover something CouchShip never allows in the person's place: the rule it hits.
    HitsBaseline(String),
    /// Too wide (a bare `git`, `npm`, a shell, `rm`, …): not added.
    TooBroad,
}

/// Only looks, changes nothing, on this computer (under "ask me every time" these are let through without
/// a card). Every part of the line must be a plain read (`base.read`, `base.git_read`): nothing
/// hidden in `$( )`, no here-document, nothing written, no checks or tests (they can write),
/// nothing that reaches the network.
pub fn read_only(tool: &str, input: &Value, p: &Project) -> bool {
    match tool {
        "Read" | "Glob" | "Grep" | "LS" => {
            let v = judge(tool, input, p, &[]);
            v.decision == Decision::Allow
                && matches!(v.rule.as_str(), "base.read")
                                // "Still ask for anything outside the project" stays for this switch: only the regular automatic mode lets reads
                // outside the project through.
                && ["file_path", "path", "notebook_path"]
                    .iter()
                    .filter_map(|k| input.get(*k).and_then(Value::as_str))
                    .all(|r| rel(p, &resolve(p, r)).is_some())
        }
        "Bash" => {
            let Some(cmd) = input.get("command").and_then(Value::as_str) else {
                return false;
            };
            let parsed = parse(cmd);
            if parsed.opaque || !parsed.hidden.is_empty() || parsed.parts.is_empty() {
                return false;
            }
            let inside = |here: &Project, a: &str| rel(p, &resolve(here, a)).is_some();
            let mut here = p.clone();
            for part in &parsed.parts {
                if !inner_commands(part).is_empty() {
                    return false;
                }
                // Going into a folder only moves; what is read after it is judged where it is
                // (a secret place is still asked).
                if let Some(to) = moves_to(&here, part) {
                    match to {
                        Some(dir)
                            if !sensitive(&here, &dir)
                                && rel(p, &dir).is_some()
                                && !dir.components().any(|c| c.as_os_str() == ".git") =>
                        {
                            here.cwd = Some(dir)
                        }
                        _ => return false,
                    }
                    continue;
                }
                let v = judge_part(&here, part, &[], true);
                if v.decision != Decision::Allow
                    || !matches!(v.rule.as_str(), "base.read" | "base.git_read")
                    || part
                        .words
                        .iter()
                        .skip(1)
                        .chain(&part.reads)
                        .filter(|a| !a.starts_with('-') && pathlike(a))
                        .any(|a| !inside(&here, a))
                {
                    return false;
                }
            }
            // Every part a plain read: no fetcher, nothing run (the line's own judgement asks
            // for a `cd`, which is why it is not consulted here).
            true
        }
        _ => false,
    }
}

/// The kind of command "always allow" keeps, as a Claude Code prefix rule (`npx vitest:*`): the
/// program and what it runs, from the one command in the line after any `cd`. `None` when there is
/// no such one (several commands, something hidden, a write, a bare tool that runs anything): the
/// window's own suggestion stays as it is.
pub fn class_prefix(cmd: &str) -> Option<String> {
    let parsed = parse(cmd);
    if parsed.opaque || !parsed.hidden.is_empty() {
        return None;
    }
    let parts: Vec<&Part> = parsed
        .parts
        .iter()
        .filter(|p| p.words.first().map(String::as_str) != Some("cd"))
        .collect();
    let [part] = parts.as_slice() else {
        return None;
    };
    if part.piped || part.sudo || part.words.iter().any(|w| w == ">" || w == "<") {
        return None;
    }
    // Leading environment settings (`NODE_OPTIONS=… npx vitest`) stay out of the rule's start.
    let w: Vec<&str> = part
        .words
        .iter()
        .map(String::as_str)
        .skip_while(|w| w.contains('=') && !w.starts_with('-'))
        .collect();
    let take = match w.first().copied()? {
        "npm" | "pnpm" | "yarn" | "bun" if w.get(1) == Some(&"run") => 3,
        "python" | "python3" if w.get(1) == Some(&"-m") => 3,
        "npx" | "pnpx" | "bunx" | "cargo" | "go" | "make" | "pytest" | "jest" | "vitest"
        | "npm" | "pnpm" | "yarn" | "bun" | "swift" | "xcodebuild" | "gradle" | "./gradlew"
        | "mvn" | "dotnet" | "deno" => 2,
        "git" => 2,
        _ => return None,
    };
    let odd = |x: &str| (x.starts_with('-') && x != "-m") || (x.contains('/') && x != "./gradlew");
    if w.len() < take || w[..take].iter().any(|x| odd(x)) {
        return None;
    }
    // A prefix that would cover something always left to the person is not kept.
    let prefix = w[..take].join(" ");
    if matches!(w[0], "git")
        && !matches!(
            w[1],
            "status" | "log" | "diff" | "show" | "fetch" | "add" | "commit" | "stash" | "branch"
        )
    {
        return None;
    }
    let risky = |x: &str| {
        ["publish", "deploy", "release", "migrate", "push", "upload"]
            .iter()
            .any(|r| x.contains(r))
    };
    if w[..take].iter().any(|x| risky(x))
        || (w[0] != "git"
            && matches!(
                w.get(1).copied(),
                Some("install" | "i" | "add" | "remove" | "uninstall" | "exec" | "dlx")
            ))
    {
        return None;
    }
    Some(format!("{prefix}:*"))
}

/// Checks a new allow rule (`auto.rule.add` → `hits_baseline`).
pub fn check_new_allow(pattern: &str, p: &Project) -> NewRule {
    let pat = pattern.trim();
    if pat.is_empty() {
        return NewRule::TooBroad;
    }
    let parsed = parse(pat);
    if parsed.opaque || !parsed.hidden.is_empty() || parsed.parts.len() != 1 {
        return NewRule::TooBroad;
    }
    let part = &parsed.parts[0];
    let cmd = part.words.first().map(String::as_str).unwrap_or("");
    // A bare tool that runs anything, or deletes and moves things: too wide whatever it is.
    let bare = part.words.len() == 1
        && (SHELLS.contains(&cmd)
            || matches!(
                cmd,
                "git"
                    | "npm"
                    | "pnpm"
                    | "yarn"
                    | "cargo"
                    | "go"
                    | "docker"
                    | "kubectl"
                    | "make"
                    | "npx"
                    | "pip"
                    | "pip3"
                    | "brew"
                    | "uv"
                    | "poetry"
                    | "rm"
                    | "eval"
                    | "xargs"
                    | "env"
                    | "dd"
                    | "mv"
                    | "cp"
                    | "find"
                    | "sed"
                    | "awk"
                    | "tee"
                    | "ssh"
            ));
    if bare || matches!(cmd, "eval" | "xargs" | "env") {
        return NewRule::TooBroad;
    }
    // A rule covers the whole class, downloads that send things too.
    if let Some(v) = baseline_ask(p, part, true) {
        return NewRule::HitsBaseline(v.rule);
    }
    if part_key(&part.words).as_deref() != Some(pat) {
        // Only a class as [`key`] gives it.
        return NewRule::TooBroad;
    }
    NewRule::Ok
}
