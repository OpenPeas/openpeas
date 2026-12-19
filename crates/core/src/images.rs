//! Pictures pasted on the computer and what the window was told besides the person's words
//! (`prompt`, 2026-11-25).
//!
//! The plugin reads each pasted picture as it is sent and posts it to `/v1/images`; it is kept as
//! `<data dir>/images/<id>.<ext>` with a small JPEG preview `<id>.jpg` beside it (`sips`, part of
//! macOS). The Mac shows the files as they are; a phone asks for the preview (`task.image.request`),
//! which stays under 30 KB so the message fits the relay's 64 KB. The newest [`KEEP`] pictures are
//! kept, older ones are deleted.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The folder, set once at start (`<data dir>/images`); unset in tests, where nothing is kept.
static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Most pictures kept; older ones go.
pub const KEEP: usize = 500;
/// Largest picture taken, decoded (Claude Code resizes what it sends to the model well below this).
pub const MAX_BYTES: usize = 12 * 1024 * 1024;
/// Largest preview sent to a phone.
pub const PREVIEW_MAX: usize = 30_000;
/// The preview's longest side, tried in order until it fits [`PREVIEW_MAX`]. 600 first: the phone
/// shows it 200 points wide, 600 pixels on a 3x screen.
const PREVIEW_SIDES: [u32; 5] = [600, 480, 360, 280, 200];

/// Keeps pictures under `data_dir/images` from now on.
pub fn set_dir(data_dir: &Path) {
    let _ = DIR.set(data_dir.join("images"));
}

/// Where pictures are kept, when they are.
pub fn dir() -> Option<&'static Path> {
    DIR.get().map(PathBuf::as_path)
}

/// The file extension for a picture's MIME type; `None`: not a picture taken.
fn ext(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/heic" => "heic",
        _ => return None,
    })
}

/// Why a picture was not kept.
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// The id or type is not one taken, or the bytes are empty or too many.
    Bad,
    /// Nowhere to keep it (tests), or the disk said no.
    Failed,
}

/// Keeps one picture and makes its preview. The original is kept as `<id>.orig.<ext>` so a JPEG
/// original and its preview do not share a name.
pub fn save(id: &str, mime: &str, bytes: &[u8]) -> Result<(), Refused> {
    let ext = ext(mime).ok_or(Refused::Bad)?;
    if !pocketpane_protocol::sync::image_id_ok(id) || bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err(Refused::Bad);
    }
    let dir = dir().ok_or(Refused::Failed)?;
    std::fs::create_dir_all(dir).map_err(|_| Refused::Failed)?;
    let orig = dir.join(format!("{id}.orig.{ext}"));
    std::fs::write(&orig, bytes).map_err(|_| Refused::Failed)?;
    make_preview(&orig, &dir.join(format!("{id}.jpg")));
    prune(dir);
    Ok(())
}

/// `sips` the picture down to a JPEG that fits [`PREVIEW_MAX`]; none when it cannot (the Mac then
/// shows the original, a phone gets `missing`).
fn make_preview(orig: &Path, out: &Path) {
    for side in PREVIEW_SIDES {
        let ok = std::process::Command::new("/usr/bin/sips")
            .args([
                "-s",
                "format",
                "jpeg",
                "-s",
                "formatOptions",
                "60",
                "-Z",
                &side.to_string(),
            ])
            .arg(orig)
            .arg("--out")
            .arg(out)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !ok {
            break;
        }
        if std::fs::metadata(out).is_ok_and(|m| (m.len() as usize) <= PREVIEW_MAX) {
            return;
        }
    }
    let _ = std::fs::remove_file(out);
}

/// The preview's bytes, when this computer kept it.
pub fn preview(id: &str) -> Option<Vec<u8>> {
    if !pocketpane_protocol::sync::image_id_ok(id) {
        return None;
    }
    let b = std::fs::read(dir()?.join(format!("{id}.jpg"))).ok()?;
    (b.len() <= PREVIEW_MAX).then_some(b)
}

/// The whole picture as it was pasted, with its MIME type, when this computer kept it (opened full
/// screen on the phone).
pub fn original(id: &str) -> Option<(Vec<u8>, &'static str)> {
    if !pocketpane_protocol::sync::image_id_ok(id) {
        return None;
    }
    for (e, mime) in [
        ("png", "image/png"),
        ("jpg", "image/jpeg"),
        ("gif", "image/gif"),
        ("webp", "image/webp"),
        ("heic", "image/heic"),
    ] {
        if let Ok(b) = std::fs::read(dir()?.join(format!("{id}.orig.{e}"))) {
            return Some((b, mime));
        }
    }
    None
}

/// Deletes all but the newest [`KEEP`] pictures (each with its preview).
fn prune(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut origs: Vec<(std::time::SystemTime, String)> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let id = name.split_once(".orig.")?.0.to_string();
            Some((e.metadata().ok()?.modified().ok()?, id))
        })
        .collect();
    if origs.len() <= KEEP {
        return;
    }
    origs.sort();
    for (_, id) in &origs[..origs.len() - KEEP] {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                if e.file_name()
                    .to_str()
                    .is_some_and(|n| n.starts_with(&format!("{id}.")))
                {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
    }
}

/// The person's words without what the host added for Claude: `<system-reminder>…</system-reminder>`
/// blocks (the desktop app puts one before the words in a worktree, 2026-11-25). An unclosed block is
/// left as it is. Blank lines left at the start or end go too.
pub fn strip_reminders(text: &str) -> String {
    const OPEN: &str = "<system-reminder>";
    const CLOSE: &str = "</system-reminder>";
    if !text.contains(OPEN) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find(OPEN) {
        let Some(j) = rest[i..].find(CLOSE) else {
            break;
        };
        out.push_str(&rest[..i]);
        rest = &rest[i + j + CLOSE.len()..];
    }
    out.push_str(rest);
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reminders_go_words_stay() {
        let t = "<system-reminder>\nYou are operating in a git worktree.\nWorktree path: /x\n</system-reminder>\n\nwhat do these mean here";
        assert_eq!(strip_reminders(t), "what do these mean here");
        assert_eq!(
            strip_reminders("a <system-reminder>x</system-reminder> b"),
            "a  b"
        );
        assert_eq!(strip_reminders("no tags"), "no tags");
        assert_eq!(
            strip_reminders("<system-reminder>only"),
            "<system-reminder>only"
        );
        assert_eq!(strip_reminders("<system-reminder>x</system-reminder>"), "");
    }

    #[test]
    fn ids_and_types() {
        use pocketpane_protocol::sync::image_id_ok;
        assert!(image_id_ok("im_abc123-x"));
        assert!(!image_id_ok("im_../../x"));
        assert!(!image_id_ok("im_ABC123"));
        assert!(!image_id_ok("abc123456"));
        assert_eq!(save("im_abc123", "text/plain", b"x"), Err(Refused::Bad));
        assert_eq!(save("bad", "image/png", b"x"), Err(Refused::Bad));
        assert_eq!(save("im_abc123", "image/png", b""), Err(Refused::Bad));
        assert_eq!(preview("im_../x"), None);
    }

    /// A real picture: kept, a preview made with `sips`, read back for a phone. `sips` is macOS only.
    #[test]
    #[cfg(target_os = "macos")]
    fn saved_with_a_preview() {
        use base64::Engine as _;
        // A 2×2 red PNG.
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==")
            .unwrap();
        let tmp = std::env::temp_dir().join(format!("cs-images-{}", std::process::id()));
        set_dir(&tmp);
        save("im_test01", "image/png", &png).unwrap();
        assert!(tmp.join("images/im_test01.orig.png").exists());
        let p = preview("im_test01").expect("a preview");
        assert_eq!(&p[..2], &[0xFF, 0xD8], "a JPEG");
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
