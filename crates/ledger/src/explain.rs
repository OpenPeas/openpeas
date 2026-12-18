//! A run-command card's command in plain words: the steps it takes, each a key the phone and the
//! Mac turn into a sentence (`apps/desktop/mac/strings/explain.py`), and what it does to things,
//! the heaviest step. No model: the common commands are read here, the rest is said to be not read.

use crate::rules::{Part, flag, git_sub, parse};
use pocketpane_protocol::sync::{Explain, ExplainStep, Impact};

/// At most this many steps on a card; the rest is counted in `more`.
const MAX_STEPS: usize = 8;
/// A sentence's `x` longer than this is cut, with "…".
const MAX_X: usize = 40;
/// The steps whose sentence takes a name (`{x}` in apps/desktop/mac/strings/explain.py).
const NEEDS_X: &[&str] = &[
    "cd",
    "delete",
    "deleteBuilt",
    "download",
    "git.deleteBranch",
    "git.merge",
    "git.newBranch",
    "git.other",
    "git.rebase",
    "git.switch",
    "git.tag",
    "mkdir",
    "open",
    "other",
    "pkg.add",
    "program",
    "remote",
    "script",
    "send",
    "sys.install",
    "write",
];

/// Folders that can be made again (downloaded packages, build output): deleting them loses nothing
/// that a reinstall or a build does not bring back ("delete node_modules" read as scary and meant
/// nothing).
const REBUILDABLE: &[&str] = &[
    "node_modules",
    "target",
    "build",
    "dist",
    ".next",
    ".turbo",
    ".cache",
    "DerivedData",
    "Pods",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    "coverage",
];

/// The command in plain words.
pub fn explain(command: &str) -> Explain {
    let mut steps: Vec<(ExplainStep, Impact)> = vec![];
    let mut impact = Impact::Read;
    walk(command, 0, &mut steps, &mut impact);
    // A sentence that takes a name never goes without one (`rm -f` with nothing after it).
    for (s, _) in &mut steps {
        if s.x.is_none() && NEEDS_X.contains(&s.k.as_str()) {
            s.x = Some("…".into());
        }
        if s.x.is_some() && !NEEDS_X.contains(&s.k.as_str()) {
            s.x = None;
        }
    }
    // The same step twice says nothing new, in a row or not ("list files" and "look at every recorded step"
    // each came twice in one card).
    let mut seen: Vec<ExplainStep> = vec![];
    steps.retain(|(s, _)| {
        if seen.contains(s) {
            false
        } else {
            seen.push(s.clone());
            true
        }
    });
    for (_, i) in &steps {
        impact = impact.max(*i);
    }
    let more = steps.len().saturating_sub(MAX_STEPS) as u32;
    Explain {
        impact,
        steps: steps.into_iter().take(MAX_STEPS).map(|(s, _)| s).collect(),
        more,
    }
}

/// Reads one command line into `out`; `$(…)` inside only counts toward the impact.
fn walk(command: &str, depth: u8, out: &mut Vec<(ExplainStep, Impact)>, impact: &mut Impact) {
    if depth > 3 {
        *impact = (*impact).max(Impact::Unknown);
        return;
    }
    let (text, heredocs) = drop_heredocs(command);
    let p = parse(&text);
    if p.opaque && heredocs == 0 {
        *impact = (*impact).max(Impact::Unknown);
    }
    let mut prev_piped_into = false;
    for part in &p.parts {
        let had = out.len();
        read_part(part, depth, out, impact, heredocs > 0);
        // A filter after a pipe (`| head`, `| grep x`) only trims what is shown.
        if part.piped && out.len() == had + 1 && is_filter(part) {
            out.pop();
        }
        prev_piped_into |= part.piped;
    }
    let _ = prev_piped_into;
    for h in &p.hidden {
        let mut inner = vec![];
        walk(h, depth + 1, &mut inner, impact);
        for (_, i) in inner {
            *impact = (*impact).max(i);
        }
    }
}

/// Takes here-document bodies out (`python3 - <<'EOF' … EOF`): their lines are not commands.
fn drop_heredocs(cmd: &str) -> (String, usize) {
    let mut out = String::new();
    let mut n = 0;
    let mut until: Option<String> = None;
    for line in cmd.lines() {
        if let Some(end) = &until {
            if line.trim() == end {
                until = None;
            }
            continue;
        }
        out.push_str(line);
        out.push('\n');
        if let Some(i) = line.find("<<")
            && !line[i..].starts_with("<<<")
        {
            let rest = line[i + 2..].trim_start_matches('-').trim_start();
            let word: String = rest
                .chars()
                .take_while(|c| {
                    !c.is_whitespace() && *c != ';' && *c != '|' && *c != '&' && *c != ')'
                })
                .collect();
            let word = word.trim_matches(|c| c == '\'' || c == '"').to_string();
            if !word.is_empty() {
                until = Some(word);
                n += 1;
            }
        }
    }
    // Keep the here-string / here-doc operator out of the parser: it would call it opaque.
    (out.replace("<<-", " ").replace("<<", " "), n)
}

fn step(k: &str, x: Option<String>, i: Impact) -> (ExplainStep, Impact) {
    (
        ExplainStep {
            k: k.into(),
            x: x.map(|x| short(&x)),
        },
        i,
    )
}

/// A name for a path: its last part.
fn base(w: &str) -> String {
    let t = w.trim_end_matches('/');
    t.rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(t)
        .to_string()
}

fn short(x: &str) -> String {
    let x = x.trim();
    if x.chars().count() <= MAX_X {
        x.to_string()
    } else {
        x.chars().take(MAX_X - 1).collect::<String>() + "…"
    }
}

/// The words after the program that are not flags.
fn plain(w: &[String]) -> Vec<&String> {
    w.iter().skip(1).filter(|a| !a.starts_with('-')).collect()
}

fn host(w: &[String]) -> String {
    let url = w
        .iter()
        .skip(1)
        .find(|a| a.contains("://"))
        .or_else(|| plain(w).into_iter().last());
    match url {
        Some(u) => {
            let after = u.split("://").nth(1).unwrap_or(u);
            after.split('/').next().unwrap_or(after).to_string()
        }
        None => w[0].clone(),
    }
}

const SILENT: &[&str] = &[
    "echo", "printf", "true", "false", ":", "set", "export", "unset", "test", "[", "[[", "exit",
    "return", "local", "read", "shift", "trap", "alias", "type", "source", ".", "wait", "clear",
];
const FILTERS: &[&str] = &[
    "head", "tail", "grep", "egrep", "fgrep", "rg", "sort", "uniq", "wc", "cut", "awk", "tr", "jq",
    "column", "less", "more", "cat", "nl", "fold", "fmt", "sed", "xxd", "base64", "tac", "rev",
];
const LIST: &[&str] = &["ls", "tree", "find", "fd", "exa", "eza", "locate", "mdfind"];
const READ: &[&str] = &[
    "cat",
    "head",
    "tail",
    "less",
    "more",
    "bat",
    "wc",
    "stat",
    "file",
    "awk",
    "jq",
    "diff",
    "cmp",
    "md5",
    "md5sum",
    "shasum",
    "sha256sum",
    "nl",
    "xxd",
    "hexdump",
    "plutil",
    "strings",
    "otool",
    "readlink",
    "realpath",
    "basename",
    "dirname",
    "column",
    "sort",
    "uniq",
    "cut",
    "tr",
];
const SEARCH: &[&str] = &["grep", "egrep", "fgrep", "rg", "ag", "ack"];
const INFO: &[&str] = &[
    "pwd",
    "which",
    "whoami",
    "date",
    "uname",
    "df",
    "du",
    "ps",
    "top",
    "env",
    "printenv",
    "hostname",
    "id",
    "uptime",
    "sw_vers",
    "lsof",
    "pgrep",
    "system_profiler",
    "sysctl",
    "vm_stat",
    "whereis",
    "man",
    "tldr",
    "history",
    "jobs",
    "nproc",
    "arch",
    "ifconfig",
    "netstat",
    "ping",
    "nslookup",
    "dig",
    "xcrun",
    "xcode-select",
    "ioreg",
    "log",
    "csrutil",
    "spctl",
    "codesign",
    "security",
    "mdls",
    "sips",
    "pmset",
    "launchctl",
];
const RUNNERS: &[&str] = &[
    "python",
    "python3",
    "node",
    "deno",
    "bun",
    "ruby",
    "perl",
    "php",
    "swift",
    "tsx",
    "ts-node",
    "osascript",
];
const SHELLS: &[&str] = &["bash", "sh", "zsh", "dash", "ksh", "fish"];

fn is_filter(p: &Part) -> bool {
    let Some(w) = p.words.first() else {
        return false;
    };
    FILTERS.contains(&w.as_str()) && !(w == "sed" && sed_in_place(&p.words)) && p.writes.is_empty()
}

fn sed_in_place(w: &[String]) -> bool {
    w.iter().any(|a| {
        a == "-i" || a.starts_with("-i") || a == "--in-place" || a.starts_with("--in-place=")
    })
}

/// What one part (between `;`, `&&`, `|`) does.
fn read_part(
    part: &Part,
    depth: u8,
    out: &mut Vec<(ExplainStep, Impact)>,
    impact: &mut Impact,
    heredoc: bool,
) {
    use Impact::*;
    if part.sudo {
        out.push(step("admin", None, Local));
    }
    let w = &part.words;
    if let Some(first) = w.first() {
        // `2>&1` leaves a lone stream number behind.
        if !(w.len() == 1 && first.chars().all(|c| c.is_ascii_digit())) {
            command(w, depth, out, impact, heredoc);
        }
    }
    for f in &part.writes {
        if matches!(
            f.as_str(),
            "/dev/null" | "/dev/stderr" | "/dev/stdout" | "&1" | "&2" | "1" | "2"
        ) {
            continue;
        }
        out.push(step("write", Some(base(f)), Local));
    }
}

fn command(
    w: &[String],
    depth: u8,
    out: &mut Vec<(ExplainStep, Impact)>,
    impact: &mut Impact,
    heredoc: bool,
) {
    use Impact::*;
    let p = w[0].as_str();
    let mut push = |k: &str, x: Option<String>, i: Impact| out.push(step(k, x, i));
    let first_arg = || plain(w).first().map(|s| base(s));
    match p {
        _ if SILENT.contains(&p) => {}
        "cd" | "pushd" | "popd" => {
            if let Some(d) = first_arg() {
                push("cd", Some(d), Read)
            }
        }
        "sleep" => push("wait", None, Read),
        "timeout" | "gtimeout" | "nice" | "caffeinate" | "xargs" | "watch" => {
            // Wrappers: what they run.
            let rest: Vec<String> = w
                .iter()
                .skip(1)
                .skip_while(|a| {
                    a.starts_with('-')
                        || a.chars()
                            .all(|c| c.is_ascii_digit() || c == 's' || c == '.')
                })
                .cloned()
                .collect();
            if rest.is_empty() {
                if p == "caffeinate" {
                    push("wait", None, Read)
                }
            } else {
                command(&rest, depth, out, impact, heredoc);
            }
        }
        "git" => git(w, &mut push),
        "gh" => {
            let (a, b) = (
                w.get(1).map(String::as_str).unwrap_or(""),
                w.get(2).map(String::as_str).unwrap_or(""),
            );
            let reads = matches!(
                b,
                "view" | "list" | "status" | "diff" | "checks" | "watch" | "ls"
            ) || (a == "auth" && b == "status")
                || (a == "api"
                    && !w.iter().any(|x| {
                        matches!(
                            x.as_str(),
                            "-X" | "--method" | "-f" | "-F" | "--field" | "--raw-field" | "--input"
                        )
                    }))
                || (a == "api"
                    && w.windows(2).any(|p| {
                        (p[0] == "-X" || p[0] == "--method") && p[1].eq_ignore_ascii_case("get")
                    }));
            if a == "release" && b == "create" {
                push("publish", None, Remote)
            } else if reads {
                push("gh.read", None, Read)
            } else {
                push("gh.write", None, Remote)
            }
        }
        "rm" | "rmdir" | "unlink" | "srm" => {
            let names = plain(w);
            if !names.is_empty()
                && names
                    .iter()
                    .all(|n| REBUILDABLE.contains(&base(n).as_str()))
            {
                push("deleteBuilt", first_arg(), Local)
            } else {
                push("delete", first_arg(), Delete)
            }
        }
        "trash" => push("delete", first_arg(), Local),
        "mkdir" => push("mkdir", first_arg(), Local),
        "cp" | "ditto" => push("copy", None, Local),
        "mv" => push("move", None, Local),
        "touch" | "tee" => push("write", first_arg(), Local),
        "ln" | "tar" | "zip" | "unzip" | "gzip" | "gunzip" | "xz" => {
            push("other", Some(p.into()), Local)
        }
        "chmod" | "chown" | "chgrp" | "xattr" => push("chmod", None, Local),
        "sed" if sed_in_place(w) => push("edit", None, Local),
        "perl"
            if w.iter()
                .any(|a| a.starts_with("-i") || a == "-pi" || a.starts_with("-pi")) =>
        {
            push("edit", None, Local)
        }
        "sed" => push("read", None, Read),
        _ if LIST.contains(&p) => {
            if p == "find"
                && w.iter()
                    .any(|a| a == "-delete" || a == "-exec" || a == "-execdir")
            {
                push(
                    "delete",
                    None,
                    if w.iter().any(|a| a == "-delete") {
                        Delete
                    } else {
                        Unknown
                    },
                )
            } else {
                push("list", None, Read)
            }
        }
        _ if SEARCH.contains(&p) => push("search", None, Read),
        _ if READ.contains(&p) => push("read", None, Read),
        _ if INFO.contains(&p) => push("info", None, Read),
        "npm" | "pnpm" | "yarn" | "bun"
            if p != "bun"
                || !w
                    .get(1)
                    .is_some_and(|a| a.ends_with(".ts") || a.ends_with(".js")) =>
        {
            let sub = w.get(1).map(String::as_str).unwrap_or("");
            let pkgs: Vec<&String> = w.iter().skip(2).filter(|a| !a.starts_with('-')).collect();
            match sub {
                "" if p == "yarn" => push("pkg.install", None, Local),
                "install" | "i" | "ci" | "add" if pkgs.is_empty() => {
                    push("pkg.install", None, Local)
                }
                "install" | "i" | "add" => push("pkg.add", Some(pkgs[0].to_string()), Local),
                "test" | "t" => push("test", None, Local),
                "publish" => push("publish", None, Remote),
                "run" | "run-script" => {
                    script(w.get(2).map(String::as_str).unwrap_or(""), &mut push)
                }
                "exec" | "dlx" | "x" => tool(&w[2..], &mut push),
                "-v" | "--version" | "ls" | "list" | "outdated" | "view" | "info" | "why"
                | "audit" => push("info", None, Read),
                "uninstall" | "remove" | "rm" => push("other", Some(format!("{p} {sub}")), Local),
                s if !s.starts_with('-') => script(s, &mut push),
                _ => push("other", Some(p.into()), Unknown),
            }
        }
        "npx" | "bunx" | "pnpx" => tool(&w[1..], &mut push),
        "pip" | "pip3" | "uv" | "poetry" | "pipx" | "gem" | "bundle" | "pod" | "composer"
        | "go"
            if matches!(
                w.get(1).map(String::as_str),
                Some("get") | Some("install") | Some("add") | Some("sync") | Some("pip")
            ) =>
        {
            let rest: Vec<&String> = w
                .iter()
                .skip(2)
                .filter(|a| !a.starts_with('-') && *a != "install")
                .collect();
            let from_file = w.iter().any(|a| a == "-r" || a == "-e" || a == ".") || rest.is_empty();
            if from_file {
                push("pkg.install", None, Local)
            } else {
                push("pkg.add", Some(rest[0].to_string()), Local)
            }
        }
        "brew" | "port" | "apt" | "apt-get" | "mas" => match w.get(1).map(String::as_str) {
            Some("install") | Some("upgrade") | Some("reinstall") => push(
                "sys.install",
                plain(&w[1..])
                    .first()
                    .map(|s| s.to_string())
                    .or(Some(p.into())),
                Local,
            ),
            Some("list") | Some("info") | Some("search") | Some("outdated") | Some("--version")
            | Some("doctor") => push("info", None, Read),
            _ => push("other", Some(p.into()), Local),
        },
        "cargo" => match w.get(1).map(String::as_str).unwrap_or("") {
            "build" | "check" | "clippy" | "doc" => push("build", None, Local),
            "test" | "nextest" | "bench" => push("test", None, Local),
            "run" => push("program", Some("cargo run".into()), Local),
            "install" => push(
                "sys.install",
                plain(&w[1..]).first().map(|s| s.to_string()),
                Local,
            ),
            "publish" => push("publish", None, Remote),
            "add" => push(
                "pkg.add",
                plain(&w[1..]).first().map(|s| s.to_string()),
                Local,
            ),
            "fmt" => push("edit", None, Local),
            _ => push("other", Some("cargo".into()), Local),
        },
        "make" | "cmake" | "ninja" | "tsc" | "vite" | "webpack" | "esbuild" | "xcodegen"
        | "gradle" | "./gradlew" | "gradlew" | "mvn" => {
            if w.iter().any(|a| a == "test" || a == "check") {
                push("test", None, Local)
            } else {
                push("build", None, Local)
            }
        }
        "xcodebuild" | "swift" if w.iter().any(|a| a == "test") => push("test", None, Local),
        "xcodebuild" => push("build", None, Local),
        "swift" if w.get(1).is_some_and(|a| a == "build") => push("build", None, Local),
        "pytest" | "jest" | "vitest" | "mocha" | "playwright" | "rspec" => {
            push("test", None, Local)
        }
        "curl" | "wget" | "http" | "https" | "xh" => {
            let sends = w.iter().any(|a| {
                a.starts_with("-d")
                    || a.starts_with("--data")
                    || a == "-F"
                    || a == "--form"
                    || a == "-T"
                    || a == "--upload-file"
                    || a == "--json"
            }) || w.windows(2).any(|p| {
                (p[0] == "-X" || p[0] == "--request")
                    && !p[1].eq_ignore_ascii_case("get")
                    && !p[1].eq_ignore_ascii_case("head")
            });
            if sends {
                push("send", Some(host(w)), Remote)
            } else {
                push("download", Some(host(w)), Local)
            }
        }
        "ssh" | "scp" | "sftp" | "mosh" => push(
            "remote",
            Some(
                plain(w)
                    .into_iter()
                    .find(|a| !a.contains('/') || a.contains(':'))
                    .map(|a| {
                        a.split(':')
                            .next()
                            .unwrap_or(a)
                            .rsplit('@')
                            .next()
                            .unwrap_or(a)
                            .to_string()
                    })
                    .unwrap_or_else(|| p.into()),
            ),
            Remote,
        ),
        "rsync" => match plain(w).into_iter().find(|a| a.contains(':')) {
            Some(h) => push(
                "remote",
                Some(
                    h.split(':')
                        .next()
                        .unwrap_or(h)
                        .rsplit('@')
                        .next()
                        .unwrap_or(h)
                        .to_string(),
                ),
                Remote,
            ),
            None => push("copy", None, Local),
        },
        "vercel" | "netlify" | "fly" | "flyctl" | "firebase" | "wrangler" | "fastlane" | "eas"
        | "heroku" => push("publish", None, Remote),
        "aws" | "gcloud" | "az" => {
            if w.iter().any(|a| {
                matches!(
                    a.as_str(),
                    "cp" | "sync"
                        | "rm"
                        | "mv"
                        | "put"
                        | "deploy"
                        | "create"
                        | "update"
                        | "delete"
                        | "invalidate"
                        | "put-object"
                        | "create-invalidation"
                )
            }) {
                push("send", Some(p.to_uppercase()), Remote)
            } else {
                push("info", None, Read)
            }
        }
        "./deploy.sh" | "deploy.sh" => push("publish", None, Remote),
        "kill" | "pkill" | "killall" => push("kill", None, Local),
        "open" => push(
            "open",
            plain(w).first().map(|a| {
                if a.contains("://") {
                    host(&[p.into(), a.to_string()])
                } else {
                    base(a)
                }
            }),
            Local,
        ),
        "docker" | "docker-compose" | "podman" | "colima" => push("docker", None, Local),
        _ if SHELLS.contains(&p) => {
            if let Some(i) = w.iter().position(|a| a == "-c")
                && let Some(inner) = w.get(i + 1)
            {
                let mut steps = vec![];
                walk(inner, depth + 1, &mut steps, impact);
                out.extend(steps);
            } else if let Some(f) = plain(w).first() {
                push("program", Some(base(f)), Local)
            } else {
                push("inline", None, Unknown)
            }
        }
        _ if RUNNERS.contains(&p) => {
            let args = plain(w);
            if heredoc
                || w.iter()
                    .any(|a| a == "-c" || a == "-e" || a == "-" || a == "--eval" || a == "-p")
                || args.is_empty()
            {
                if w.iter().any(|a| a == "--version" || a == "-V") {
                    push("info", None, Read)
                } else {
                    push("inline", None, Unknown)
                }
            } else if p.starts_with("python") && w.get(1).is_some_and(|a| a == "-m") {
                match w.get(2).map(String::as_str) {
                    Some("pytest") | Some("unittest") => push("test", None, Local),
                    Some("pip") => push("pkg.install", None, Local),
                    Some("http.server") => push("server", None, Local),
                    Some(m) => push("program", Some(m.into()), Local),
                    None => push("inline", None, Unknown),
                }
            } else {
                push("program", Some(base(args[0])), Local)
            }
        }
        _ if p.starts_with("./")
            || p.starts_with('/')
            || p.ends_with(".sh")
            || p.ends_with(".py") =>
        {
            if p.contains("test") {
                push("test", None, Local)
            } else {
                push("program", Some(base(p)), Local)
            }
        }
        _ => push("other", Some(p.into()), Unknown),
    }
}

/// `npm run <name>` and the like.
fn script(name: &str, push: &mut impl FnMut(&str, Option<String>, Impact)) {
    use Impact::*;
    let n = name.to_ascii_lowercase();
    if n.is_empty() {
        push("other", Some("npm run".into()), Unknown)
    } else if n.contains("test") || n == "check" || n == "lint" || n == "typecheck" {
        push("test", None, Local)
    } else if n.contains("build") {
        push("build", None, Local)
    } else if matches!(n.as_str(), "dev" | "start" | "serve" | "preview") || n.starts_with("dev:") {
        push("server", None, Local)
    } else if n.contains("deploy") || n.contains("publish") || n.contains("release") {
        push("publish", None, Remote)
    } else {
        push("script", Some(name.into()), Local)
    }
}

/// `npx <tool>`.
fn tool(w: &[String], push: &mut impl FnMut(&str, Option<String>, Impact)) {
    use Impact::*;
    let Some(t) = w.iter().find(|a| !a.starts_with('-')) else {
        return push("other", Some("npx".into()), Unknown);
    };
    match t.as_str() {
        "tsc" | "vite" | "webpack" | "esbuild" | "next" if !w.iter().any(|a| a == "dev") => {
            push("build", None, Local)
        }
        "jest" | "vitest" | "mocha" | "playwright" | "cypress" => push("test", None, Local),
        "eslint" | "prettier" if w.iter().any(|a| a == "--write" || a == "--fix") => {
            push("edit", None, Local)
        }
        "eslint" | "prettier" => push("test", None, Local),
        "vercel" | "netlify" | "wrangler" | "firebase" | "eas" => push("publish", None, Remote),
        _ => push("program", Some(t.clone()), Local),
    }
}

fn git(w: &[String], push: &mut impl FnMut(&str, Option<String>, Impact)) {
    use Impact::*;
    let (sub, rest) = git_sub(w);
    let Some(sub) = sub else {
        return push("info", None, Read);
    };
    let args: Vec<&String> = rest.iter().filter(|a| !a.starts_with('-')).collect();
    let has = |s: &[char], l: &[&str]| flag(&rest, s, l);
    let last = || args.last().map(|s| s.to_string());
    match sub.as_str() {
        "status" => push("git.status", None, Read),
        "diff"
            if rest.iter().any(|a| a == "--name-only")
                && rest
                    .iter()
                    .any(|a| a.starts_with("--diff-filter") && a.contains('U')) =>
        {
            push("git.conflicts", None, Read)
        }
        "diff" => push("git.diff", None, Read),
        // These read as "look at every recorded step", which they are not.
        "rev-parse"
            if rest
                .iter()
                .any(|a| a == "--show-toplevel" || a == "--git-dir" || a == "--show-prefix") =>
        {
            push("git.root", None, Read)
        }
        "ls-files" | "ls-tree" => push("git.files", None, Read),
        "log" | "show" | "blame" | "reflog" | "rev-parse" | "describe" | "shortlog"
        | "rev-list" | "ls-remote" | "cat-file" | "merge-base" | "for-each-ref" | "show-ref"
        | "grep" | "check-ignore" | "count-objects" | "merge-tree" | "name-rev" | "whatchanged"
        | "var" | "help" | "version" => push("git.log", None, Read),
        "remote" if args.is_empty() || matches!(args[0].as_str(), "show" | "get-url") => {
            push("git.log", None, Read)
        }
        "config"
            if has(
                &['l'],
                &["list", "get", "get-all", "get-regexp", "show-origin"],
            ) || args.len() <= 1 =>
        {
            push("git.log", None, Read)
        }
        "branch" => {
            if has(&['D'], &[])
                || rest.iter().any(|a| {
                    a == "-D"
                        || (a == "--delete" && rest.iter().any(|b| b == "--force" || b == "-f"))
                })
            {
                push("git.deleteBranch", last(), Delete)
            } else if has(&['d'], &["delete"]) {
                push("git.deleteBranch", last(), Local)
            } else if has(
                &['m', 'M', 'c', 'C', 'u'],
                &[
                    "move",
                    "copy",
                    "set-upstream-to",
                    "unset-upstream",
                    "edit-description",
                ],
            ) {
                push("git.other", Some("branch".into()), Local)
            } else if !args.is_empty()
                && !has(
                    &['a', 'r', 'v', 'l'],
                    &[
                        "list",
                        "all",
                        "remotes",
                        "contains",
                        "merged",
                        "no-merged",
                        "show-current",
                        "points-at",
                        "sort",
                        "format",
                    ],
                )
            {
                push("git.newBranch", Some(args[0].to_string()), Local)
            } else {
                push("git.log", None, Read)
            }
        }
        "fetch" => push("git.fetch", None, Local),
        "pull" => push("git.pull", None, Local),
        "merge" if has(&[], &["abort", "quit"]) => push("git.mergeAbort", None, Local),
        "merge" if has(&[], &["continue"]) => push("git.commit", None, Local),
        "merge" => match args.first() {
            Some(a) => push("git.merge", Some(a.to_string()), Local),
            None => push("git.other", Some("merge".into()), Local),
        },
        "rebase" => match args.first() {
            Some(a) if !has(&[], &["abort", "continue", "skip", "quit"]) => {
                push("git.rebase", Some(a.to_string()), Local)
            }
            _ => push("git.other", Some("rebase".into()), Local),
        },
        "add" | "stage" => push("git.add", None, Local),
        "commit" => push("git.commit", None, Local),
        "push" => {
            if has(&['d'], &["delete"]) || args.iter().any(|a| a.starts_with(':')) {
                push(
                    "git.deleteBranch",
                    args.last().map(|a| a.trim_start_matches(':').to_string()),
                    Delete,
                )
            } else if has(
                &['f'],
                &["force", "force-with-lease", "force-if-includes", "mirror"],
            ) || args.iter().skip(1).any(|a| a.starts_with('+'))
            {
                push("git.pushForce", None, Delete)
            } else {
                push("git.push", None, Remote)
            }
        }
        "checkout" => {
            if let Some(i) = rest.iter().position(|a| a == "-b" || a == "-B") {
                push("git.newBranch", rest.get(i + 1).cloned(), Local)
            } else if rest.iter().any(|a| a == "--")
                || args.len() > 1
                || args
                    .first()
                    .is_some_and(|a| a.contains('.') && !a.contains(".."))
            {
                push("git.restore", None, Delete)
            } else {
                match args.first() {
                    Some(a) => push("git.switch", Some(a.to_string()), Local),
                    None => push("git.other", Some("checkout".into()), Local),
                }
            }
        }
        "switch" => {
            if let Some(i) = rest
                .iter()
                .position(|a| a == "-c" || a == "-C" || a == "--create")
            {
                push("git.newBranch", rest.get(i + 1).cloned(), Local)
            } else {
                match args.first() {
                    Some(a) => push("git.switch", Some(a.to_string()), Local),
                    None => push("git.other", Some("switch".into()), Local),
                }
            }
        }
        "restore" if has(&['S'], &["staged"]) && !has(&['W'], &["worktree"]) => {
            push("git.other", Some("restore --staged".into()), Local)
        }
        "restore" => push("git.restore", None, Delete),
        "reset" if has(&[], &["hard", "keep", "merge"]) => push("git.resetHard", None, Delete),
        "reset" => push("git.reset", None, Local),
        "clean" if has(&['n'], &["dry-run"]) => push("git.log", None, Read),
        "clean" => push("git.clean", None, Delete),
        "stash" => match args.first().map(|s| s.as_str()) {
            None | Some("push") | Some("save") => push("git.stash", None, Local),
            Some("pop") | Some("apply") => push("git.stashPop", None, Local),
            Some("list") | Some("show") => push("git.log", None, Read),
            Some("drop") | Some("clear") => push("git.other", Some("stash drop".into()), Delete),
            Some(_) => push("git.stash", None, Local),
        },
        "worktree" => match args.first().map(|s| s.as_str()) {
            Some("list") => push("git.log", None, Read),
            Some("remove") if has(&['f'], &["force"]) => push("git.worktree", None, Delete),
            _ => push("git.worktree", None, Local),
        },
        "clone" => push("git.clone", None, Local),
        "tag" if has(&['d'], &["delete"]) => push("git.other", Some("tag -d".into()), Local),
        "tag" if args.is_empty() || has(&['l'], &["list"]) => push("git.log", None, Read),
        "tag" => push("git.tag", Some(args[0].to_string()), Local),
        "cherry-pick" => push("git.cherryPick", None, Local),
        "revert" => push("git.revert", None, Local),
        "rm" => push("delete", args.first().map(|a| base(a)), Delete),
        "mv" => push("move", None, Local),
        "init" | "config" | "apply" | "am" | "gc" | "prune" | "submodule" | "lfs" | "remote"
        | "notes" | "sparse-checkout" | "update-index" | "commit-tree" | "update-ref"
        | "symbolic-ref" | "maintenance" | "bisect" | "range-diff" => {
            push("git.other", Some(sub.clone()), Local)
        }
        _ => push("git.other", Some(sub.clone()), Unknown),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(cmd: &str) -> (Impact, Vec<String>) {
        let e = explain(cmd);
        (
            e.impact,
            e.steps
                .iter()
                .map(|s| match &s.x {
                    Some(x) => format!("{} {}", s.k, x),
                    None => s.k.clone(),
                })
                .collect(),
        )
    }

    /// The card that started it.
    #[test]
    fn the_merge_card() {
        let (i, s) = keys(
            r#"cd "~/code/novel/.claude/worktrees/blog-post-titles-861a48"; git status --short | grep -v '^??' | head; git fetch -q upstream && git merge --no-edit upstream/main 2>&1 | tail -3; git diff --name-only --diff-filter=U"#,
        );
        assert_eq!(i, Impact::Local);
        assert_eq!(
            s,
            [
                "cd blog-post-titles-861a48",
                "git.status",
                "git.fetch",
                "git.merge upstream/main",
                "git.conflicts"
            ]
        );
    }

    /// A card that was hard to read: packages that come back with a reinstall.
    #[test]
    fn the_cleanup_card() {
        let (i, s) = keys(
            r#"cd ~/code/shop/.claude/worktrees/site-link-audit-48d780; rm node_modules apps/mobile/node_modules; rm -f packages/protocol/node_modules; git status --short | grep -v "^ M"; git diff --stat | tail -1"#,
        );
        assert_eq!(i, Impact::Local);
        assert_eq!(
            s,
            [
                "cd site-link-audit-48d780",
                "deleteBuilt node_modules",
                "git.status",
                "git.diff"
            ]
        );
    }

    #[test]
    fn impacts() {
        assert_eq!(keys("git log --oneline -5").0, Impact::Read);
        assert_eq!(keys("ls -la && cat README.md | head -20").0, Impact::Read);
        assert_eq!(keys("git push origin main").0, Impact::Remote);
        assert_eq!(keys("git push --force origin main").0, Impact::Delete);
        assert_eq!(keys("rm -rf src").1, ["delete src"]);
        assert_eq!(keys("rm -rf src").0, Impact::Delete);
        assert_eq!(keys("rm -rf build").1, ["deleteBuilt build"]);
        assert_eq!(keys("rm -rf build").0, Impact::Local);
        assert_eq!(keys("rm -rf node_modules notes.txt").0, Impact::Delete);
        assert_eq!(keys("git reset --hard HEAD~1").0, Impact::Delete);
        assert_eq!(keys("frobnicate --all").0, Impact::Unknown);
        assert_eq!(
            keys("frobnicate --all; git push").0,
            Impact::Remote,
            "remote outweighs not read"
        );
        assert_eq!(
            keys("curl -s https://api.example.com/v1/x | jq .").1,
            ["download api.example.com"]
        );
        assert_eq!(
            keys("curl -X POST -d '{}' https://api.example.com/v1/x").0,
            Impact::Remote
        );
        assert_eq!(keys("echo hi > out.txt").1, ["write out.txt"]);
        assert_eq!(keys("sudo rm /etc/hosts").1, ["admin", "delete hosts"]);
    }

    #[test]
    fn packages_tests_and_scripts() {
        assert_eq!(
            keys("npm ci && npm run build && npm test").1,
            ["pkg.install", "build", "test"]
        );
        assert_eq!(keys("pnpm add zod").1, ["pkg.add zod"]);
        assert_eq!(keys("npx jest src/a.test.ts --maxWorkers=2").1, ["test"]);
        assert_eq!(
            keys("python3 scripts/sim_pool.py release iPhone").1,
            ["program sim_pool.py"]
        );
        assert_eq!(keys("python3 -c 'print(1)'").0, Impact::Unknown);
        assert_eq!(keys("cargo test -p pocketpane-core").1, ["test"]);
        assert_eq!(
            keys("bash -c 'git status && git push'").1,
            ["git.status", "git.push"]
        );
    }

    #[test]
    fn heredocs_are_not_commands() {
        let (i, s) = keys("python3 - <<'EOF'\nimport os\nos.remove('x')\nEOF\ngit status");
        assert_eq!(s, ["inline", "git.status"]);
        assert_eq!(i, Impact::Unknown);
    }

    #[test]
    fn long_lines_are_cut_and_counted() {
        let cmd = (0..12)
            .map(|i| format!("mkdir d{i}"))
            .collect::<Vec<_>>()
            .join(" && ");
        let e = explain(&cmd);
        assert_eq!(e.steps.len(), 8);
        assert_eq!(e.more, 4);
        let e = explain(&format!("git switch {}", "b".repeat(60)));
        assert_eq!(e.steps[0].x.as_ref().unwrap().chars().count(), MAX_X);
    }

    /// Every key used here has a sentence, and a sentence with `{x}` always gets one
    /// (apps/desktop/mac/strings/explain.py writes explain_keys.txt).
    #[test]
    fn keys_match_the_strings_table() {
        let txt = include_str!("../../../apps/desktop/mac/strings/explain_keys.txt");
        let (all, with_x) = txt.split_once("--x--").unwrap();
        let all: Vec<&str> = all.lines().filter(|l| !l.is_empty()).collect();
        let with_x: Vec<&str> = with_x.lines().filter(|l| !l.is_empty()).collect();
        let src = include_str!("explain.rs");
        let mut used = std::collections::BTreeSet::new();
        for piece in src
            .split("push(\"")
            .skip(1)
            .chain(src.split("step(\"").skip(1))
        {
            let k = piece.split('"').next().unwrap();
            if k.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') && !k.is_empty() {
                used.insert(k.to_string());
            }
        }
        for k in &used {
            assert!(all.contains(&k.as_str()), "no sentence for step {k}");
        }
        let mut needs: Vec<&str> = NEEDS_X.to_vec();
        needs.sort();
        let mut table = with_x.clone();
        table.sort();
        assert_eq!(needs, table, "NEEDS_X and the strings table disagree");
        // Runtime check of x against the list, over a spread of commands.
        for line in [
            "cd x; ls; cat a; grep b c; whoami; git status; git diff; git log; git fetch; git pull; git merge a; git merge --abort",
            "git rebase main; git add .; git commit -m x; git push; git push -f; git switch a; git switch -c b; git branch -D c",
            "git reset --hard; git reset HEAD~1; git restore a; git clean -fd; git stash; git stash pop; git worktree add x; git clone u",
            "git tag v1; git cherry-pick a; git revert a; git diff --name-only --diff-filter=U; git frob; gh pr view; gh pr create",
            "mkdir a; cp a b; mv a b; rm a; echo > f; sed -i s/a/b/ f; chmod +x f; npm ci; npm i zod; brew install jq; npm test",
            "make; npm run x; python3 a.py; python3 -c 1; npm run dev; curl u.com; curl -d 1 u.com; ssh h; npm publish; kill 1; open a; sudo ls; sleep 1; docker ps; frob",
        ] {
            for cmd in line.split("; ") {
                for s in &explain(cmd).steps {
                    assert_eq!(
                        s.x.is_some(),
                        with_x.contains(&s.k.as_str()),
                        "step {} in {cmd}",
                        s.k
                    );
                }
            }
        }
    }
}
