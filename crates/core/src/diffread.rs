//! A task's changes for the changes page (C23, `task.diff`): what changed in its folder since the
//! last commit, tracked and not-yet-tracked files alike (measured "phone shows files and code changes": the
//! untracked ones must be listed too).
//!
//! What never leaves the computer: the lines of a file like `.env` or a key (only its name goes),
//! anything outside the repository, and what a link points to (only the link's own text, as git
//! shows it). Long files are cut; the counts stay whole.

use pocketpane_protocol::sync::{DiffFile, DiffLine, Hunk};
use std::path::Path;
use std::process::Command;

/// Lines of one file sent at most; the rest is cut.
pub const MAX_FILE_LINES: usize = 2_000;
/// Lines sent at most for all files together; files after that come without lines.
pub const MAX_TOTAL_LINES: usize = 20_000;
/// At most this many files are listed, the rest only counted (a build folder git did not ignore
/// listed 5 138 files, 10 MB, read whole on every look at the task).
pub const MAX_FILES: usize = 200;
/// A new file larger than this is not read (only counted, then cut).
pub const MAX_NEW_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// The empty tree: what a repository without a first commit is compared with.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// Files whose lines never leave the computer: only their name is shown. By the file's own
/// name, any letter case. Examples of settings (`.env.example`) are fine.
pub fn is_sensitive(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    if matches!(
        name.as_str(),
        ".env.example" | ".env.sample" | ".env.template" | ".env.dist"
    ) {
        return false;
    }
    let exact = [
        ".env",
        ".npmrc",
        ".pypirc",
        ".netrc",
        ".git-credentials",
        ".htpasswd",
        ".pgpass",
    ];
    // `credentials*` and `secrets.*`.
    let starts = [
        "credentials",
        "secrets.",
        ".env.",
        "id_rsa",
        "id_dsa",
        "id_ecdsa",
        "id_ed25519",
        "service-account",
        "serviceaccount",
    ];
    let ends = [
        ".pem",
        ".key",
        ".p12",
        ".pfx",
        ".keystore",
        ".jks",
        ".p8",
        ".secret",
        ".secrets",
        ".mobileprovision",
        ".ovpn",
        ".kdbx",
    ];
    exact.contains(&name.as_str())
        || starts.iter().any(|s| name.starts_with(s))
        || ends.iter().any(|e| name.ends_with(e))
        || path.split('/').any(|part| part == ".git")
}

/// Turns `git diff` output (unified, `--no-color`, a/ and b/ prefixes) into files. Hidden files
/// get no lines. Counts are worked out from the lines, so they are whole even when cut.
pub fn parse(text: &str) -> Vec<DiffFile> {
    let mut files: Vec<DiffFile> = vec![];
    let mut in_hunk = false;
    for line in text.lines() {
        if line.starts_with("diff --git ") {
            files.push(DiffFile {
                path: header_path(line).unwrap_or_default(),
                new: false,
                add: 0,
                del: 0,
                hidden: false,
                binary: false,
                cut: false,
                hunks: vec![],
            });
            in_hunk = false;
            continue;
        }
        let Some(f) = files.last_mut() else { continue };
        if !in_hunk {
            if line.starts_with("new file mode") {
                f.new = true;
            } else if let Some(p) = line.strip_prefix("+++ b/") {
                f.path = unquote(p);
            } else if let Some(p) = line.strip_prefix("--- a/") {
                if f.path.is_empty() {
                    f.path = unquote(p);
                }
            } else if let Some(p) = line.strip_prefix("rename to ") {
                f.path = unquote(p);
            } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
                f.binary = true;
            }
        }
        if line.starts_with("@@") {
            in_hunk = true;
            f.hunks.push(Hunk { lines: vec![] });
            continue;
        }
        if !in_hunk {
            continue;
        }
        let (op, rest) = match line.chars().next() {
            Some('+') => ("+", &line[1..]),
            Some('-') => ("-", &line[1..]),
            Some(' ') => (" ", &line[1..]),
            // "\ No newline at end of file", and anything else git adds.
            _ => continue,
        };
        match op {
            "+" => f.add += 1,
            "-" => f.del += 1,
            _ => {}
        }
        if let Some(h) = f.hunks.last_mut() {
            h.lines.push(DiffLine {
                op: op.into(),
                text: rest.into(),
            });
        }
    }
    for f in &mut files {
        if is_sensitive(&f.path) {
            f.hidden = true;
            f.hunks.clear();
        }
        if f.binary {
            f.hunks.clear();
        }
    }
    files
}

/// The path in a `diff --git a/x b/x` line, when it is not quoted and has no spaces in doubt.
fn header_path(line: &str) -> Option<String> {
    let rest = line.strip_prefix("diff --git ")?;
    let b = rest.rfind(" b/")?;
    Some(unquote(&rest[b + 3..]))
}

/// Git quotes a path with unusual characters in C style; undo the common escapes.
pub(crate) fn unquote(p: &str) -> String {
    let p = p.trim_end_matches('\t');
    let Some(inner) = p.strip_prefix('"').and_then(|x| x.strip_suffix('"')) else {
        return p.to_string();
    };
    let mut bytes = vec![];
    let mut it = inner.bytes().peekable();
    while let Some(c) = it.next() {
        if c != b'\\' {
            bytes.push(c);
            continue;
        }
        match it.next() {
            Some(b'n') => bytes.push(b'\n'),
            Some(b't') => bytes.push(b'\t'),
            Some(b'"') => bytes.push(b'"'),
            Some(b'\\') => bytes.push(b'\\'),
            Some(d @ b'0'..=b'7') => {
                let mut v = u32::from(d - b'0');
                for _ in 0..2 {
                    if let Some(&n @ b'0'..=b'7') = it.peek() {
                        v = v * 8 + u32::from(n - b'0');
                        it.next();
                    }
                }
                bytes.push(v as u8);
            }
            Some(o) => bytes.push(o),
            None => {}
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Cuts files so no file has more than [`MAX_FILE_LINES`] lines and all together no more than
/// [`MAX_TOTAL_LINES`]. The counts stay whole.
pub fn cap(files: &mut [DiffFile]) {
    let mut total = 0usize;
    for f in files {
        let mut left = MAX_FILE_LINES.min(MAX_TOTAL_LINES.saturating_sub(total));
        let mut kept = vec![];
        for mut h in std::mem::take(&mut f.hunks) {
            if left == 0 {
                f.cut = true;
                break;
            }
            if h.lines.len() > left {
                h.lines.truncate(left);
                f.cut = true;
            }
            left -= h.lines.len();
            total += h.lines.len();
            kept.push(h);
        }
        f.hunks = kept;
    }
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "core.quotepath=off"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(format!(
            "git {} failed",
            args.first().copied().unwrap_or("")
        ))
    }
}

/// A file not in git yet, as a change that adds every line.
fn untracked(top: &Path, path: &str) -> DiffFile {
    let mut f = DiffFile {
        path: path.into(),
        new: true,
        add: 0,
        del: 0,
        hidden: is_sensitive(path),
        binary: false,
        cut: false,
        hunks: vec![],
    };
    if f.hidden {
        return f;
    }
    let full = top.join(path);
    let Ok(meta) = std::fs::symlink_metadata(&full) else {
        return f;
    };
    // A link: only its own text, as git would show it; never what it points to.
    if meta.file_type().is_symlink() {
        if let Ok(target) = std::fs::read_link(&full) {
            f.add = 1;
            f.hunks.push(Hunk {
                lines: vec![DiffLine {
                    op: "+".into(),
                    text: target.to_string_lossy().into_owned(),
                }],
            });
        }
        return f;
    }
    if !meta.is_file() {
        return f;
    }
    if meta.len() > MAX_NEW_FILE_BYTES {
        f.cut = true;
        f.binary = true;
        return f;
    }
    let Ok(bytes) = std::fs::read(&full) else {
        return f;
    };
    if bytes.iter().take(8000).any(|&b| b == 0) {
        f.binary = true;
        return f;
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<DiffLine> = text
        .lines()
        .map(|l| DiffLine {
            op: "+".into(),
            text: l.into(),
        })
        .collect();
    f.add = lines.len() as u64;
    if !lines.is_empty() {
        f.hunks.push(Hunk { lines });
    }
    f
}

/// What changed in `dir`'s repository since the last commit. `Err("not_git")` outside a
/// repository; `Err` with a short reason when git fails.
pub fn read(dir: &Path) -> Result<Vec<DiffFile>, String> {
    read_counted(dir).map(|(files, _)| files)
}

/// [`read`], with how many changed files were left out past [`MAX_FILES`].
pub fn read_counted(dir: &Path) -> Result<(Vec<DiffFile>, u32), String> {
    read_own(dir, None)
}

/// [`read_counted`] of only what a task changed itself: `had` (each `path\tmark` of what its folder
/// already had changed when it started, [`crate::gitstate::path_marks`]) is left out before the
/// list is cut to [`MAX_FILES`] and the rest counted (cut first, a folder with a thousand old
/// changes pushed the task's own two off the list; and the count past 200 was of the old ones). The
/// marks are taken in `dir`, as [`crate::gitstate::dirty`] takes them.
pub fn read_own(
    dir: &Path,
    had: Option<&std::collections::HashSet<String>>,
) -> Result<(Vec<DiffFile>, u32), String> {
    // A worktree still being made has changed nothing yet; git would list every file of the project
    // as deleted and those written so far as new.
    if crate::gitstate::settling(dir) {
        return Ok((vec![], 0));
    }
    let old = |path: &str| {
        had.is_some_and(|h| h.contains(&format!("{path}\t{}", crate::gitstate::mark(dir, path))))
    };
    let top = git(dir, &["rev-parse", "--show-toplevel"]).map_err(|_| "not_git".to_string())?;
    let top = String::from_utf8_lossy(&top).trim().to_string();
    let top = Path::new(&top);
    let base = if git(top, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok() {
        "HEAD"
    } else {
        EMPTY_TREE
    };
    let text = git(
        top,
        &[
            "diff",
            base,
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "-M",
            "-U3",
            "--",
        ],
    )?;
    let mut files = parse(&String::from_utf8_lossy(&text));
    files.retain(|f| !old(&f.path));
    let mut more = files.len().saturating_sub(MAX_FILES) as u32;
    files.truncate(MAX_FILES);
    let others = git(top, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    for p in others.split(|&b| b == 0).filter(|p| !p.is_empty()) {
        let path = String::from_utf8_lossy(p).into_owned();
        if path.split('/').any(|part| part == ".." || part.is_empty()) || old(&path) {
            continue;
        }
        // Past the files listed: counted, not read.
        if files.len() >= MAX_FILES {
            more += 1;
            continue;
        }
        files.push(untracked(top, &path));
    }
    cap(&mut files);
    Ok((files, more))
}

/// A file change as lines (permission cards and the automatic record): the lines both sides share
/// at the start and end as context, the rest removed then added. `None` lines for a file shown by
/// name only ([`is_sensitive`]); the counts are always there.
pub fn edit_lines(
    path: &str,
    old: &str,
    new: &str,
) -> (Option<Vec<pocketpane_protocol::sync::DiffLine>>, u32, u32) {
    use pocketpane_protocol::sync::DiffLine;
    let split = |t: &str| -> Vec<String> {
        if t.is_empty() {
            vec![]
        } else {
            t.strip_suffix('\n')
                .unwrap_or(t)
                .split('\n')
                .map(String::from)
                .collect()
        }
    };
    let (a, b) = (split(old), split(new));
    let head = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let tail = a[head..]
        .iter()
        .rev()
        .zip(b[head..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let gone = &a[head..a.len() - tail];
    let came = &b[head..b.len() - tail];
    let (add, del) = (came.len() as u32, gone.len() as u32);
    if is_sensitive(path) {
        return (None, add, del);
    }
    let line = |op: &str, t: &String| DiffLine {
        op: op.into(),
        text: t.clone(),
    };
    let mut out: Vec<DiffLine> = a[..head].iter().map(|t| line(" ", t)).collect();
    out.extend(gone.iter().map(|t| line("-", t)));
    out.extend(came.iter().map(|t| line("+", t)));
    out.extend(a[a.len() - tail..].iter().map(|t| line(" ", t)));
    (Some(out), add, del)
}

/// What [`tool_change`] gives: the lines (`None` for a file shown by name only), added, removed.
pub type Change = (Option<Vec<pocketpane_protocol::sync::DiffLine>>, u32, u32);

/// [`edit_lines`] for a tool's input: `Edit` (old to new), `MultiEdit` (each edit in turn),
/// `Write` (empty to content). `None` for other tools.
pub fn tool_change(tool: &str, input: &serde_json::Value) -> Option<Change> {
    let s = |v: &serde_json::Value, k: &str| {
        v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
    };
    let path = s(input, "file_path");
    match tool {
        "Edit" => Some(edit_lines(
            &path,
            &s(input, "old_string"),
            &s(input, "new_string"),
        )),
        "Write" => Some(edit_lines(&path, "", &s(input, "content"))),
        "MultiEdit" => {
            let (mut lines, mut add, mut del, mut hidden) = (vec![], 0, 0, false);
            for e in input.get("edits")?.as_array()? {
                let (l, a, d) = edit_lines(&path, &s(e, "old_string"), &s(e, "new_string"));
                match l {
                    Some(l) => lines.extend(l),
                    None => hidden = true,
                }
                add += a;
                del += d;
            }
            Some(((!hidden).then_some(lines), add, del))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitive_names() {
        for p in [
            ".env",
            "app/.env.local",
            "keys/server.PEM",
            "id_ed25519",
            "a/.git/config",
            "deploy/service-account-prod.json",
            ".npmrc",
        ] {
            assert!(is_sensitive(p), "{p}");
        }
        for p in [".env.example", "src/env.ts", "README.md", "keyboard.ts"] {
            assert!(!is_sensitive(p), "{p}");
        }
    }

    #[test]
    fn unquotes_octal() {
        assert_eq!(unquote("\"\\346\\224\\271.txt\""), "改.txt"); // zh-ok
        assert_eq!(unquote("plain.txt"), "plain.txt");
    }
}
