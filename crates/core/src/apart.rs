//! Claude Code started so that it answers for itself.
//!
//! macOS asks before a program reads Photos, Music, Desktop, Documents, Downloads or a network
//! volume, in the name of the app it was started by: what Claude Code looked through was asked
//! about, and allowed, as "CouchShip", which reads none of those (2026-12-13). `couchship-apart`
//! (apps/desktop/mac/Apart), beside the core in the app, becomes the program it is given and says it
//! answers for itself: same process, so it is waited for and stopped as before.
//!
//! Every `claude` the core starts goes through [`command`]; a test looks for one that does not.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// `couchship-apart` beside this program; none in development (cargo's own builds) and on systems
/// that do not ask this way, where Claude Code is started as it is.
fn helper() -> Option<&'static Path> {
    static HELPER: OnceLock<Option<PathBuf>> = OnceLock::new();
    HELPER
        .get_or_init(|| {
            let h = std::env::current_exe()
                .ok()?
                .with_file_name("couchship-apart");
            let there = h.is_file();
            if !there && cfg!(all(target_os = "macos", not(debug_assertions))) {
                eprintln!(
                    "core: couchship-apart is missing; macOS will ask for Claude Code as CouchShip"
                );
            }
            there.then_some(h)
        })
        .as_deref()
}

/// The command that starts `claude`, answering for itself.
pub fn command(claude: impl AsRef<OsStr>) -> tokio::process::Command {
    tokio::process::Command::from(with(
        helper(),
        claude.as_ref(),
        std::env::var_os("PATH").as_deref(),
    ))
}

/// [`command`] with the helper and the PATH given. A program that is not there is started as it is,
/// so that the caller sees "not found" and not the helper's exit code.
fn with(helper: Option<&Path>, program: &OsStr, path: Option<&OsStr>) -> std::process::Command {
    match helper.and_then(|h| Some((h, found(program, path)?))) {
        Some((h, p)) => {
            let mut c = std::process::Command::new(h);
            c.arg(p);
            c
        }
        None => std::process::Command::new(program),
    }
}

/// Where a program is: as written when it names a folder, else the first on the PATH.
fn found(program: &OsStr, path: Option<&OsStr>) -> Option<PathBuf> {
    let p = Path::new(program);
    if p.components().count() > 1 {
        return p.is_file().then(|| p.to_path_buf());
    }
    std::env::split_paths(path?)
        .map(|d| d.join(p))
        .find(|f| f.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(c: &std::process::Command) -> Vec<String> {
        std::iter::once(c.get_program())
            .chain(c.get_args())
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn ap1_claude_is_started_through_the_helper_when_both_are_there() {
        let dir = std::env::temp_dir().join(format!("apart-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let claude = dir.join("claude");
        std::fs::write(&claude, "").unwrap();
        let (h, full) = (
            Path::new("/app/couchship-apart"),
            claude.to_string_lossy().into_owned(),
        );
        let through = vec!["/app/couchship-apart".to_string(), full.clone()];
        assert_eq!(line(&with(Some(h), claude.as_os_str(), None)), through);
        // A bare name is looked for on the PATH.
        let path = std::env::join_paths([Path::new("/nowhere"), &dir]).unwrap();
        assert_eq!(
            line(&with(Some(h), "claude".as_ref(), Some(&path))),
            through
        );
        // No helper: as it is.
        assert_eq!(line(&with(None, claude.as_os_str(), None)), vec![full]);
        // Not there: as it is, "not found" for the caller.
        for missing in ["claude", "/nowhere/claude"] {
            let c = with(Some(h), missing.as_ref(), Some("/nowhere".as_ref()));
            assert_eq!(line(&c), vec![missing.to_string()]);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Any `Command::new(…claude…)` left in the core would be asked about as CouchShip again.
    #[test]
    fn ap2_nothing_else_in_the_core_starts_claude() {
        fn look(dir: &Path, bad: &mut Vec<String>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    look(&p, bad);
                } else if p.extension().is_some_and(|x| x == "rs") && !p.ends_with("apart.rs") {
                    for (n, l) in std::fs::read_to_string(&p).unwrap().lines().enumerate() {
                        if l.split("Command::new(")
                            .skip(1)
                            .any(|a| a.split(')').next().unwrap_or("").contains("claude"))
                        {
                            bad.push(format!("{}:{}", p.display(), n + 1));
                        }
                    }
                }
            }
        }
        let mut bad = vec![];
        look(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut bad);
        assert!(bad.is_empty(), "started without crate::apart: {bad:?}");
    }
}
