//! The core's red lines read from its own source.
//!
//! - The core runs the `claude` command only with sub-commands and flags Anthropic's documentation
//!   names (CLI reference code.claude.com/docs/en/cli-reference, plugin commands reference
//!   code.claude.com/docs/en/plugins/cli-reference, read 2026-11-16), and each of them is written
//!   in docs/architecture-desktop.md, the design that says how the core drives Claude Code.
//! - No code line names Claude's own keychain entry or reads other programs' keychain items
//!   (`Claude Code-credentials`, `find-generic-password`).
//! - The ledger's `model_failed` exists in the core.
//!
//! The flags a person adds in the core's own config (`launcher.extra`) are theirs, not counted.

use std::path::{Path, PathBuf};

fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            sources(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

fn src() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// Code lines (comments left out) of one source file.
fn code_lines(f: &Path) -> Vec<(usize, String)> {
    std::fs::read_to_string(f)
        .unwrap()
        .lines()
        .enumerate()
        .filter(|(_, l)| !l.trim_start().starts_with("//"))
        .map(|(i, l)| (i + 1, l.to_string()))
        .collect()
}

/// The `"--flag"` string literals in a code line.
fn flags(line: &str) -> Vec<String> {
    let mut out = vec![];
    let mut rest = line;
    while let Some(i) = rest.find("\"--") {
        let tail = &rest[i + 1..];
        let end = tail[2..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
            .map_or(tail.len(), |e| e + 2);
        if tail[end..].starts_with('"') && end > 2 {
            out.push(tail[..end].to_string());
        }
        rest = &tail[end..];
    }
    out
}

/// The files that start `claude` (launcher `--bg`, daemon `agents --json` and the daily `-p` run,
/// installer `plugin …`, `--version` checks) and every flag literal in them, with where.
fn claude_flags() -> Vec<(String, String)> {
    let mut out = vec![];
    for rel in [
        "launcher.rs",
        "install.rs",
        "daemon.rs",
        "pairing/service.rs",
        "ui.rs",
    ] {
        let f = src().join(rel);
        for (n, line) in code_lines(&f) {
            for fl in flags(&line) {
                out.push((fl, format!("{rel}:{n}")));
            }
        }
    }
    out
}

/// Flags in those files that are `git`'s, not `claude`'s.
const NOT_CLAUDE: &[&str] = &["--abbrev-ref"];

/// What the Anthropic documentation names, with the page.
const DOCUMENTED: &[(&str, &str)] = &[
    ("--version", "cli-reference"),
    ("--bg", "cli-reference"),
    ("--permission-mode", "cli-reference"),
    ("--model", "cli-reference"),
    ("--effort", "cli-reference"),
    ("--resume", "cli-reference"),
    ("--fork-session", "cli-reference"),
    ("--worktree", "cli-reference"),
    ("--add-dir", "cli-reference"),
    ("--append-system-prompt", "cli-reference"),
    (
        "--name",
        "cli-reference (`claude --help`: -n, --name, a display name for the session)",
    ),
    ("--settings", "cli-reference"),
    (
        "--agent",
        "cli-reference (`claude --help`: --agent <agent>, the agent for the current session)",
    ),
    (
        "--chrome",
        "cli-reference (`claude --help`: --chrome, turn on Claude in Chrome)",
    ),
    ("--allowedTools", "cli-reference"),
    ("--disallowedTools", "cli-reference"),
    (
        "--json",
        "cli-reference (agents --json); plugins/cli-reference",
    ),
    ("--scope", "plugins/cli-reference"),
];

/// Every flag the core hands `claude` is one the documentation names; the sub-commands it runs are
/// `agents`, `-p`, `plugin install`, `plugin uninstall`, `plugin marketplace add`, `plugin
/// marketplace remove`, all in the same two pages.
#[test]
fn lr2st1_the_core_runs_claude_only_with_documented_flags() {
    let found = claude_flags();
    assert!(found.len() >= 15, "the flags were found: {found:?}");
    let odd: Vec<&(String, String)> = found
        .iter()
        .filter(|(f, _)| {
            !NOT_CLAUDE.contains(&f.as_str()) && !DOCUMENTED.iter().any(|(d, _)| d == f)
        })
        .collect();
    assert!(odd.is_empty(), "flags not in Anthropic's CLI docs: {odd:?}");
    let install = std::fs::read_to_string(src().join("install.rs")).unwrap();
    for sub in [
        r#""plugin", "uninstall""#,
        r#""plugin", "marketplace", "add""#,
        r#""plugin", "marketplace", "remove""#,
    ] {
        assert!(install.contains(sub), "install.rs runs {sub}");
    }
    let daemon = std::fs::read_to_string(src().join("daemon.rs")).unwrap();
    assert!(daemon.contains(r#".args(["agents", "--json"])"#));
    assert!(daemon.contains(r#""-p","#), "the daily run is `claude -p`");
}

/// The half that is about our own design: each way the core runs `claude` is written in
/// docs/architecture-desktop.md (which today names `--bg`, `--resume`, `agents --json`, `--version`
/// only).
#[test]
fn lr2st2_each_claude_flag_the_core_uses_is_in_the_desktop_architecture() {
    // The desktop architecture document is kept outside the public repository; there this
    // comparison has nothing to read and is skipped.
    let Ok(doc) = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/architecture-desktop.md"),
    ) else {
        // scripts/ci-local.sh sets COUCHSHIP_INTERNAL: in the internal repository a missing document is a failure
        assert!(
            std::env::var_os("COUCHSHIP_INTERNAL").is_none(),
            "docs/architecture-desktop.md is gone or was renamed"
        );
        eprintln!("skipped: docs/architecture-desktop.md is not in this repository");
        return;
    };
    let mut wanted: Vec<String> = claude_flags()
        .into_iter()
        .map(|(f, _)| f)
        .filter(|f| !NOT_CLAUDE.contains(&f.as_str()))
        .collect();
    wanted.extend(
        [
            "claude -p",
            "plugin install",
            "plugin uninstall",
            "plugin marketplace add",
            "plugin marketplace remove",
        ]
        .map(String::from),
    );
    wanted.sort();
    wanted.dedup();
    let missing: Vec<&String> = wanted
        .iter()
        .filter(|w| !doc.contains(w.as_str()))
        .collect();
    assert!(
        missing.is_empty(),
        "used by the core but not written in architecture-desktop.md: {missing:?}"
    );
}

/// No code line names Claude Code's keychain entry or asks the keychain for another program's
/// password (the core keeps only its own identity there).
#[test]
fn lr2st3_no_claude_keychain_entry() {
    let mut files = vec![];
    sources(&src(), &mut files);
    assert!(files.len() > 20);
    let mut hits = vec![];
    for f in files {
        for (n, line) in code_lines(&f) {
            for bad in [
                "Claude Code-credentials",
                "find-generic-password",
                "find-internet-password",
                "dump-keychain",
            ] {
                if line.contains(bad) {
                    hits.push(format!("{}:{n}: {}", f.display(), line.trim()));
                }
            }
        }
    }
    assert!(hits.is_empty(), "{hits:#?}");
}

/// The ledger delta adds `model_failed` `{ model, model_label, reason, at }`: there is no interface
/// yet to drive a failed switch, so this reads the source: the core (and its ledger) never write
/// `model_failed`.
#[test]
fn lr2st4_the_core_reports_model_failed() {
    let mut files = vec![];
    sources(&src(), &mut files);
    sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../ledger/src"),
        &mut files,
    );
    sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../protocol/src"),
        &mut files,
    );
    let n = files
        .iter()
        .flat_map(|f| code_lines(f))
        .filter(|(_, l)| l.contains("model_failed"))
        .count();
    assert!(
        n > 0,
        "no code line in crates/core, ledger or protocol writes model_failed"
    );
}
