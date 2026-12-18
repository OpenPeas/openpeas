//! Files the phone sends (C23, `task.file`): fetch the parts from the account service, open each
//! with the file's key, check the whole file's SHA-256, and put it in the project's `.phone-inbox/`
//! under a safe name. The service only ever holds ciphertext.
//!
//! The name the phone gives is never trusted as a path: no folders, no `..`, no hidden names;
//! the inbox itself must be a real folder in the project, not a link to somewhere else.

use pocketpane_crypto::open_blob_part;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Plaintext bytes in one part (the last may be shorter).
pub const PART_SIZE: u64 = 1024 * 1024;
/// The largest file taken.
pub const MAX_FILE: u64 = 100 * 1024 * 1024;
/// The inbox folder in the project.
pub const INBOX: &str = ".phone-inbox";

/// Where the parts are kept: the account service (`GET` / `DELETE /v1/blobs/…`), or a stand-in.
pub trait Blobs {
    /// One sealed part; `Ok(None)` when the service has no such part.
    fn part(
        &self,
        blob_id: &str,
        index: u32,
    ) -> impl std::future::Future<Output = Result<Option<Vec<u8>>, String>> + Send;
    /// Done with the file: the service may forget it.
    fn delete(&self, blob_id: &str) -> impl std::future::Future<Output = ()> + Send;
}

/// What the phone said about the file.
#[derive(Debug, Clone, PartialEq)]
pub struct Incoming {
    /// The parts' id at the service, `b_` and 24 hex.
    pub blob_id: String,
    /// The name on the phone.
    pub name: String,
    /// Bytes.
    pub size: u64,
    /// How many parts.
    pub parts: u32,
    /// The whole file's SHA-256, hex.
    pub sha256: String,
    /// The file's own key.
    pub key: [u8; 32],
}

/// What became of it: `saved` (with the path in the project), `bad_hash`, `missing_part`,
/// `too_large`, `failed`.
#[derive(Debug, Clone, PartialEq)]
pub struct Received {
    /// The outcome, as `task.file.result` carries it.
    pub outcome: &'static str,
    /// For `saved`: the path relative to the project, `.phone-inbox/<name>`.
    pub path: Option<String>,
    /// More about it, in English.
    pub message: Option<String>,
    /// For a saved video: its 4 frames, relative to the project (B10).
    pub frames: Vec<String>,
}

impl Received {
    fn no(outcome: &'static str, message: impl Into<String>) -> Received {
        Received {
            outcome,
            path: None,
            message: Some(message.into()),
            frames: vec![],
        }
    }
}

/// Checks what can be checked before fetching anything: the id's shape, the size, the number of
/// parts for that size. `Err` is the outcome and why.
pub fn check(f: &Incoming) -> Result<(), (&'static str, String)> {
    let id_ok = f.blob_id.len() == 26
        && f.blob_id.starts_with("b_")
        && f.blob_id[2..]
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !id_ok {
        return Err(("failed", "bad blob_id".into()));
    }
    if f.size > MAX_FILE {
        return Err(("too_large", format!("over {} MB", MAX_FILE / 1024 / 1024)));
    }
    let want = f.size.div_ceil(PART_SIZE).max(1);
    if u64::from(f.parts) != want {
        return Err(("failed", format!("{} parts for {} bytes", f.parts, f.size)));
    }
    if f.sha256.len() != 64 || !f.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(("failed", "bad sha256".into()));
    }
    Ok(())
}

/// A name that is safe as one file in the inbox: the last part of what the phone gave, without
/// control characters or separators, not hidden, not empty, at most 120 bytes (keeping the
/// extension).
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut s: String = last
        .chars()
        .map(|c| match c {
            c if c.is_control() => '_',
            ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c => c,
        })
        .collect();
    s = s.trim().trim_start_matches('.').to_string();
    if s.is_empty() || s == ".." {
        s = "file".into();
    }
    if s.len() > 120 {
        let (stem, ext) = match s.rfind('.') {
            Some(i) if s.len() - i <= 12 => (s[..i].to_string(), s[i..].to_string()),
            _ => (s.clone(), String::new()),
        };
        let mut cut = 120 - ext.len();
        while !stem.is_char_boundary(cut) {
            cut -= 1;
        }
        s = format!("{}{ext}", &stem[..cut]);
    }
    s
}

/// The inbox in `project`, made if missing, with a `.gitignore` so nothing in it is committed by
/// accident. `Err` when it is a link or not a folder.
pub fn inbox(project: &Path) -> Result<PathBuf, String> {
    let dir = project.join(INBOX);
    match std::fs::symlink_metadata(&dir) {
        Ok(m) if m.file_type().is_symlink() => return Err("the inbox is a link".into()),
        Ok(m) if !m.is_dir() => return Err("the inbox is not a folder".into()),
        Ok(_) => {}
        Err(_) => std::fs::create_dir(&dir).map_err(|e| format!("inbox: {e}"))?,
    }
    let ignore = dir.join(".gitignore");
    if std::fs::symlink_metadata(&ignore).is_err() {
        let _ = std::fs::write(&ignore, "*\n");
    }
    Ok(dir)
}

/// A name not taken yet in `dir`: `shot.png`, then `shot (2).png`, …
pub fn free_name(dir: &Path, name: &str) -> String {
    if std::fs::symlink_metadata(dir.join(name)).is_err() {
        return name.into();
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..)
        .map(|n| format!("{stem} ({n}){ext}"))
        .find(|c| std::fs::symlink_metadata(dir.join(c)).is_err())
        .unwrap_or_else(|| name.into())
}

/// Fetches, opens, checks and saves one file into `project`'s inbox. The parts are deleted at
/// the service once the outcome is final (kept only when the service could not be reached; they
/// expire there after a day anyway).
pub async fn receive(blobs: &impl Blobs, project: &Path, f: &Incoming) -> Received {
    if let Err((o, m)) = check(f) {
        if o == "too_large" {
            blobs.delete(&f.blob_id).await;
        }
        return Received::no(o, m);
    }
    let dir = match inbox(project) {
        Ok(d) => d,
        Err(e) => return Received::no("failed", e),
    };
    let tmp = dir.join(format!(".{}.part", f.blob_id));
    let out = fetch_into(blobs, f, &tmp).await;
    let r = match out {
        Ok(()) => {
            let name = free_name(&dir, &safe_name(&f.name));
            match std::fs::rename(&tmp, dir.join(&name)) {
                Ok(()) => Received {
                    outcome: "saved",
                    path: Some(format!("{INBOX}/{name}")),
                    message: None,
                    frames: vec![],
                },
                Err(e) => Received::no("failed", format!("save: {e}")),
            }
        }
        Err(r) => r,
    };
    if r.outcome != "saved" {
        let _ = std::fs::remove_file(&tmp);
    }
    if r.outcome != "failed" {
        blobs.delete(&f.blob_id).await;
    }
    r
}

async fn fetch_into(blobs: &impl Blobs, f: &Incoming, tmp: &Path) -> Result<(), Received> {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(tmp)
        .or_else(|_| {
            let _ = std::fs::remove_file(tmp);
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(tmp)
        })
        .map_err(|e| Received::no("failed", format!("inbox: {e}")))?;
    let mut hash = Sha256::new();
    let mut total = 0u64;
    for i in 0..f.parts {
        let sealed = match blobs.part(&f.blob_id, i).await {
            Ok(Some(s)) => s,
            Ok(None) => return Err(Received::no("missing_part", format!("part {}", i + 1))),
            Err(e) => return Err(Received::no("failed", e)),
        };
        let plain = open_blob_part(&f.key, &f.blob_id, i, &sealed)
            .map_err(|_| Received::no("bad_hash", format!("part {} did not open", i + 1)))?;
        total += plain.len() as u64;
        if total > f.size || total > MAX_FILE {
            return Err(Received::no("bad_hash", "longer than said"));
        }
        hash.update(&plain);
        file.write_all(&plain)
            .map_err(|e| Received::no("failed", format!("write: {e}")))?;
    }
    let hex: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if total != f.size || hex != f.sha256.to_ascii_lowercase() {
        return Err(Received::no("bad_hash", "the file does not match"));
    }
    file.sync_all()
        .map_err(|e| Received::no("failed", format!("write: {e}")))?;
    Ok(())
}

/// Puts a file picked on the Mac into `project`'s inbox (B4): the same folder and names as a
/// phone's. Returns the path relative to the project and the size.
pub fn copy_in(project: &Path, from: &Path) -> Result<(String, u64), String> {
    let meta = std::fs::metadata(from).map_err(|e| format!("file: {e}"))?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if meta.len() > MAX_FILE {
        return Err("too_large".into());
    }
    let dir = inbox(project)?;
    let name = from
        .file_name()
        .and_then(|n| n.to_str())
        .map(safe_name)
        .unwrap_or_else(|| "file".into());
    let name = free_name(&dir, &name);
    std::fs::copy(from, dir.join(&name)).map_err(|e| format!("copy: {e}"))?;
    Ok((format!("{INBOX}/{name}"), meta.len()))
}

/// The first words of a new task with the files picked on the Mac (2026-12-02): each is put into the
/// project's inbox before the task starts, and the words say where, by its whole path: the task may
/// work in a worktree, where the inbox is not (the launcher lets it read there). `Err` names the
/// file that could not be taken, and why; nothing is then started.
pub fn words_with_files(
    project: &Path,
    words: &str,
    files: &[PathBuf],
) -> Result<String, (String, String)> {
    let mut out = words.to_string();
    for f in files {
        let (path, size) = copy_in(project, f).map_err(|e| {
            let name = f.file_name().map(|n| n.to_string_lossy().into_owned());
            (name.unwrap_or_default(), e)
        })?;
        let whole = project.join(path);
        out += "\n\n";
        out += &tell_window_local(&whole.to_string_lossy(), size);
    }
    Ok(out)
}

/// Acceptance 13: the window only looks at what was sent.
const LOOK_ONLY: &str = "Please take a look at it. Only read it: do not change it, do not delete it and do not move it.";

/// What the window is told about a file put in on the Mac.
pub fn tell_window_local(path: &str, size: u64) -> String {
    let kb = size.div_ceil(1024);
    format!("{MAC_FILE_NOTE}: {path} ({kb} KB). {LOOK_ONLY}")
}

/// How [`tell_window_local`] begins.
pub const MAC_FILE_NOTE: &str = "I put a file in for you";

/// A file's MIME type by its name; only pictures the conversation can show are told apart.
pub fn mime_of(name: &str) -> &'static str {
    match Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("heic") => "image/heic",
        _ => "application/octet-stream",
    }
}

/// The app's media tool (B10): `COUCHSHIP_MEDIA_BIN`, else the one next to the core in the app
/// (`Contents/MacOS`, see [`media_tool_in`]).
pub fn media_tool() -> Option<std::path::PathBuf> {
    if let Ok(p) = std::env::var("COUCHSHIP_MEDIA_BIN") {
        return Some(p.into());
    }
    let me = std::env::current_exe().ok()?;
    media_tool_in(me.parent()?)
}

/// The media tool in a folder: `couchship-media`, else the previous version's name
/// (`pocketpane-media`, kept for one version).
pub fn media_tool_in(dir: &Path) -> Option<std::path::PathBuf> {
    ["couchship-media", "pocketpane-media"]
        .iter()
        .map(|n| dir.join(n))
        .find(|t| t.is_file())
}

/// Four frames of a video in the inbox (the window can't watch a video): the media tool writes
/// `<name>-frames/1.jpg`…`4.jpg` next to it. Paths relative to the project; empty when there is no
/// tool or it fails (the video alone is still there).
pub fn video_frames(project: &Path, rel: &str) -> Vec<String> {
    match media_tool() {
        Some(t) => video_frames_with(&t, project, rel),
        None => vec![],
    }
}

/// [`video_frames`] with a given tool.
pub fn video_frames_with(tool: &Path, project: &Path, rel: &str) -> Vec<String> {
    let Some(name) = Path::new(rel).file_name().and_then(|n| n.to_str()) else {
        return vec![];
    };
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    let out_rel = format!("{INBOX}/{stem}-frames");
    let out = project.join(&out_rel);
    let mut child = match std::process::Command::new(tool)
        .arg("frames")
        .arg(project.join(rel))
        .arg(&out)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return vec![],
    };
    // A video that never decodes must not hold the file job: 30 s at most.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let ok = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.success(),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(100))
            }
            _ => {
                let _ = child.kill();
                break false;
            }
        }
    };
    if !ok {
        return vec![];
    }
    (1..=4)
        .map(|i| format!("{out_rel}/{i}.jpg"))
        .filter(|p| project.join(p).is_file())
        .collect()
}

/// What the window is told about a video with its frames.
pub fn tell_window_frames(path: &str, mime: &str, size: u64, frames: &[String]) -> String {
    let base = tell_window(path, mime, size);
    if frames.is_empty() {
        return base;
    }
    format!(
        "{base} I also took {} frames from the video for you (read them the same way): {}.",
        frames.len(),
        frames.join(", ")
    )
}

/// What the window is told once the file is in ("then let the window look").
pub fn tell_window(path: &str, mime: &str, size: u64) -> String {
    let kb = size.div_ceil(1024);
    let size = if kb >= 1024 {
        format!("{:.1} MB", size as f64 / 1_048_576.0)
    } else {
        format!("{kb} KB")
    };
    format!("I sent a file from my phone: {path} ({mime}, {size}). {LOOK_ONLY}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_in_the_inbox() {
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("..\\..\\boot.ini"), "boot.ini");
        assert_eq!(safe_name(".env"), "env");
        assert_eq!(safe_name(".."), "file");
        assert_eq!(safe_name(""), "file");
        assert_eq!(safe_name("a\nb.png"), "a_b.png");
        assert_eq!(safe_name("截图 2026-11-16.png"), "截图 2026-11-16.png"); // zh-ok
        let long = format!("{}.jpeg", "长".repeat(80)); // zh-ok
        let s = safe_name(&long);
        assert!(s.len() <= 120 && s.ends_with(".jpeg"), "{s}");
    }

    /// What the window is told says look only — don't change it, don't delete it — for files from
    /// the phone, the Mac, and videos with frames.
    #[test]
    fn the_window_only_looks() {
        for s in [
            tell_window(".phone-inbox/a.png", "image/png", 2048),
            tell_window_local(".phone-inbox/b.pdf", 4096),
            tell_window_frames(
                ".phone-inbox/c.mov",
                "video/quicktime",
                1 << 20,
                &[".phone-inbox/c-1.jpg".into()],
            ),
        ] {
            let l = s.to_lowercase();
            assert!(l.contains("do not change"), "{s}");
            assert!(l.contains("do not delete"), "{s}");
        }
    }

    #[test]
    fn a_new_task_says_where_its_files_are() {
        let d = std::env::temp_dir().join(format!("cs-words-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("p")).unwrap();
        std::fs::write(d.join("a.png"), b"x").unwrap();
        let p = d.join("p");
        assert_eq!(words_with_files(&p, "do it", &[]).unwrap(), "do it");
        assert!(!p.join(INBOX).exists(), "no files: no inbox");
        let w = words_with_files(&p, "do it", &[d.join("a.png"), d.join("a.png")]).unwrap();
        assert!(w.starts_with("do it\n\n"), "{w}");
        assert!(w.contains(&*p.join(".phone-inbox/a.png").to_string_lossy()));
        assert!(w.contains("a (2).png"), "a second of that name: {w}");
        assert_eq!(std::fs::read(p.join(".phone-inbox/a.png")).unwrap(), b"x");
        let (name, why) = words_with_files(&p, "x", &[d.join("gone.txt")]).unwrap_err();
        assert_eq!(name, "gone.txt");
        assert!(why.starts_with("file:"), "{why}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn parts_must_fit_the_size() {
        let mut f = Incoming {
            blob_id: "b_0123456789abcdef01234567".into(),
            name: "a".into(),
            size: PART_SIZE * 2 + 1,
            parts: 3,
            sha256: "0".repeat(64),
            key: [0; 32],
        };
        assert!(check(&f).is_ok());
        f.parts = 2;
        assert_eq!(check(&f).unwrap_err().0, "failed");
        f.size = MAX_FILE + 1;
        f.parts = 101;
        assert_eq!(check(&f).unwrap_err().0, "too_large");
        f.size = 0;
        f.parts = 1;
        assert!(check(&f).is_ok(), "an empty file is one empty part");
        f.blob_id = "b_../../x".into();
        assert_eq!(check(&f).unwrap_err().0, "failed");
    }
}
