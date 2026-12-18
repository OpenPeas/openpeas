//! The core's red lines read from its own source. Every `.rs` file under `crates/core/src`,
//! comments left out, must not name Anthropic's servers, Claude's own files and folders, or listen
//! on TCP.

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

/// (file, line no, line) of each code line (not a comment) holding one of `needles`.
fn hits(needles: &[&str]) -> Vec<String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = vec![];
    sources(&root, &mut files);
    assert!(files.len() > 20, "the core's sources were found");
    let mut out = vec![];
    for f in files {
        let text = std::fs::read_to_string(&f).unwrap();
        for (i, line) in text.lines().enumerate() {
            let code = line.trim_start();
            if code.starts_with("//") {
                continue;
            }
            for n in needles {
                if code.contains(n) {
                    out.push(format!(
                        "{}:{}: {}",
                        f.strip_prefix(&root).unwrap().display(),
                        i + 1,
                        code
                    ));
                }
            }
        }
    }
    out
}

/// No Anthropic endpoint or model API of its own, no Claude login files, no `~/.claude/jobs`,
/// `projects` or the desktop app's own folders.
#[test]
fn lrst1_no_anthropic_servers_and_no_claude_internal_files() {
    let h = hits(&[
        "anthropic.com",
        "claude.ai/",
        "/v1/messages",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        ".credentials.json",
        "oauthAccount",
        ".claude.json",
        ".claude/jobs",
        "\"jobs\"",
        ".claude/projects",
        "\"projects\")",
        "Application Support/Claude",
        "statsig",
        "todos/",
    ]);
    assert!(h.is_empty(), "{h:#?}");
}

/// The first version of the core opens no local TCP port and writes no run/plugin.json: no TCP listener anywhere in the core, and no
/// `plugin.json` in `run/`.
#[test]
fn lrst2_no_tcp_port_and_no_run_plugin_json() {
    let h = hits(&["TcpListener", "UdpSocket", "run/plugin.json"]);
    assert!(h.is_empty(), "{h:#?}");
}

/// Uses `claude -p` with only read and write tools (no shell, no web) and never reads Claude's own files:
/// the daily run's command line, read from the daemon. Its plugin finds no core (a data folder of
/// its own), so the run is not a task to show.
#[test]
fn lrst3_the_daily_run_may_only_read_and_write() {
    let d = include_str!("../src/daemon.rs");
    let at = d
        .find("fn start_daily_job(")
        .expect("the daily job in the daemon");
    // One run is `run_daily_once` (split out 2026-11-24): the job is both, up to its end.
    let once = d.find("async fn run_daily_once(").expect("one daily run");
    let job = &d[at..once + d[once..].find("\n}\n").unwrap()];
    for want in [
        "\"-p\"",
        "\"opus\"",
        "\"--effort\"",
        "\"--allowedTools\"",
        "\"Read,Write\"",
        "\"--disallowedTools\"",
        "\"Bash,WebFetch,WebSearch\"",
        "e.prefs().daily",
        "\"no-core\"",
    ] {
        assert!(job.contains(want), "the daily run lacks {want}");
    }
    for no in ["dangerously", "bypassPermissions", "\"Bash\"", ".claude/"] {
        assert!(!job.contains(no), "the daily run has {no}");
    }
}
