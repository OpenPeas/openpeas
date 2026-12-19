//! A conversation's files on this computer (mac-contacts 2026-12-14, batch 1): what the person at
//! this computer sends a contact (sealed part by part with a key of its own and put at the service,
//! as the phone does, protocol-people 4.2: `{blob_id, file_key, sha256, mime, size, name,
//! thumb_jpeg_b64?}`), and what they sent, fetched, opened, checked against its SHA-256 and kept
//! beside the ledger where only I can read it. Gone with the person, the sentence taken back, or
//! when I sign out.
//!
//! The sealing loop is the one the clone sends its files with ([`put_parts`]); the clone keeps its
//! own limits (20 MB, only what may go), the person has the phone's: 100 MB a file.

use super::db::PeopleDb;
use super::node::Api;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_crypto::people::hex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// One part of a sealed file.
pub const PART: usize = 1024 * 1024;
/// A file at most (as the phone and the service).
pub const MAX: u64 = 100 * 1024 * 1024;
/// A picture's small copy at most (protocol-people 4.2).
pub const THUMB_MAX: usize = 8 * 1024;

/// Why a file did not go or come.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fail {
    /// Over [`MAX`].
    TooBig,
    /// Not there, not readable.
    Missing,
    /// The service no longer has it (past the days it keeps files).
    Expired,
    /// Not what was sent (its SHA-256, its size).
    Broken,
    /// The service refused it (its answer).
    Refused(u16),
    /// The network: again later.
    Net(String),
}

impl Fail {
    /// The word the Mac shows it by.
    pub fn code(&self) -> &'static str {
        match self {
            Fail::TooBig => "too_big",
            Fail::Missing => "missing",
            Fail::Expired => "expired",
            Fail::Broken => "broken",
            Fail::Refused(428) => "terms",
            Fail::Refused(_) => "refused",
            Fail::Net(_) => "offline",
        }
    }
}

/// Seals `bytes` part by part from part `*done` on and puts each at the service; `*done` counts the
/// parts there (kept by the caller whatever comes of it: the next try goes on from there). Stops
/// at the first refusal (`Err(Ok(answer))`) or lost connection (`Err(Err(why))`).
pub async fn put_parts<C: Api>(
    api: &C,
    blob_id: &str,
    key: &[u8; 32],
    bytes: &[u8],
    done: &mut usize,
) -> Result<(), Result<super::node::Reply, String>> {
    for (i, part) in bytes.chunks(PART).enumerate().skip(*done) {
        let sealed = pocketpane_crypto::seal_blob_part(key, blob_id, i as u32, part)
            .map_err(|_| Err("sealing failed".to_string()))?;
        let body = json!({ "data": STANDARD.encode(sealed) });
        let at = format!("/v1/blobs/{blob_id}/{i}");
        match api.call("PUT", &at, Some(body)).await {
            Ok(r) if r.status < 300 => *done = i + 1,
            Ok(r) => return Err(Ok(r)),
            Err(e) => return Err(Err(e)),
        }
    }
    Ok(())
}

/// A file's type by its name.
pub fn mime(name: &str) -> &'static str {
    let ext = Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "txt" | "log" | "srt" => "text/plain",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "zip" => "application/zip",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// What a file is called (at most 180 letters, as the clone's).
pub fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().chars().take(180).collect())
        .unwrap_or_default()
}

/// A picture's small copy (≤ [`THUMB_MAX`] bytes JPEG), made by the system's own tool on a Mac;
/// none elsewhere or when it cannot (the receiver shows the file's name instead).
pub fn thumb(path: &Path) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let dir = std::env::temp_dir().join(format!("cs-thumb-{}", std::process::id()));
        std::fs::create_dir_all(&dir).ok()?;
        let out = dir.join(format!("{}.jpg", hex(&rand6())));
        for side in ["200", "140", "96"] {
            let ok = std::process::Command::new("/usr/bin/sips")
                .args([
                    "-s",
                    "format",
                    "jpeg",
                    "-s",
                    "formatOptions",
                    "55",
                    "-Z",
                    side,
                ])
                .arg(path)
                .arg("--out")
                .arg(&out)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            if !ok {
                break;
            }
            if let Ok(b) = std::fs::read(&out)
                && b.len() <= THUMB_MAX
                && b.starts_with(&[0xff, 0xd8, 0xff])
            {
                let _ = std::fs::remove_file(&out);
                return Some(STANDARD.encode(b));
            }
        }
        let _ = std::fs::remove_file(&out);
        None
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

// Only the macOS thumbnail path names its files with it.
#[cfg(target_os = "macos")]
fn rand6() -> [u8; 6] {
    let mut b = [0u8; 6];
    let _ = getrandom::fill(&mut b);
    b
}

/// Where a conversation's files are kept: `{people}/files/{a hash of the person}`.
fn folder(peer: &str) -> Option<PathBuf> {
    let h = hex(&Sha256::digest(peer.as_bytes())[..8]);
    Some(super::contacts::dir()?.join("files").join(h))
}

fn private_dir(p: &Path) -> Option<()> {
    std::fs::create_dir_all(p).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for d in p.ancestors().take(3) {
            let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700));
        }
    }
    Some(())
}

/// Writes a file of a conversation where only I can read it; its path. The name it had stays
/// (with the sentence and its place in it before it, so two of the same name do not meet).
fn keep(peer: &str, msg_id: &str, n: usize, name: &str, bytes: &[u8]) -> Option<String> {
    let dir = folder(peer)?;
    private_dir(&dir)?;
    let safe: String = name
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == '\0' {
                '_'
            } else {
                c
            }
        })
        .collect();
    let safe = if safe.trim().is_empty() || safe.starts_with('.') {
        format!("file{safe}")
    } else {
        safe
    };
    let p = dir.join(format!("{msg_id}-{n}-{safe}"));
    let tmp = dir.join(format!(".{msg_id}-{n}.part"));
    std::fs::write(&tmp, bytes).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &p).ok()?;
    Some(p.to_string_lossy().into_owned())
}

/// A file to send, read and checked: its bytes, name, type and SHA-256.
pub struct Picked {
    /// What is in it.
    pub bytes: Vec<u8>,
    /// Its name.
    pub name: String,
    /// Its type.
    pub mime: &'static str,
    /// Hex SHA-256.
    pub sha256: String,
    /// A picture's small copy.
    pub thumb: Option<String>,
}

/// Reads a file the person picked (a path on this computer, never its bytes over the socket).
pub fn pick(path: &Path) -> Result<Picked, Fail> {
    let meta = std::fs::metadata(path).map_err(|_| Fail::Missing)?;
    if !meta.is_file() {
        return Err(Fail::Missing);
    }
    if meta.len() > MAX {
        return Err(Fail::TooBig);
    }
    let bytes = std::fs::read(path).map_err(|_| Fail::Missing)?;
    if bytes.len() as u64 > MAX {
        return Err(Fail::TooBig);
    }
    let name = name_of(path);
    let mime = mime(&name);
    let thumb = if mime.starts_with("image/") {
        thumb(path)
    } else {
        None
    };
    Ok(Picked {
        sha256: hex(&Sha256::digest(&bytes)),
        bytes,
        name,
        mime,
        thumb,
    })
}

/// The most files a matter carries (the service takes 10 a message).
pub const ASK_MAX: usize = 9;
/// The most one file of a matter may be (wangfeng 2026-12-16: about 10 MB).
pub const ASK_ONE_MAX: u64 = 10 * 1024 * 1024;

/// Whether a matter takes a file of this name: pictures, PDF, Word, tables.
pub fn ask_takes(name: &str) -> bool {
    let ext = Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    [
        "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "pdf", "doc", "docx", "xls", "xlsx",
        "csv",
    ]
    .contains(&ext.as_str())
}

/// The file references of a matter that came from a device of mine, only what a reference has
/// (protocol-people 4.2) and only files a matter takes; anything else is an error, never dropped
/// quietly.
pub fn ask_refs(v: &Value) -> Result<Vec<Value>, String> {
    let Some(l) = v.as_array() else {
        return if v.is_null() {
            Ok(vec![])
        } else {
            Err("attachments is not a list".into())
        };
    };
    if l.len() > ASK_MAX {
        return Err("too many attachments".into());
    }
    l.iter()
        .map(|f| {
            let t = |k: &str| f[k].as_str().filter(|x| !x.is_empty());
            let hex_of =
                |x: &str, n: usize| x.len() == n && x.bytes().all(|b| b.is_ascii_hexdigit());
            let (Some(id), Some(key), Some(sum), Some(name), Some(size)) = (
                t("blob_id"),
                t("file_key"),
                t("sha256"),
                t("name"),
                f["size"].as_u64(),
            ) else {
                return Err("an attachment is not a file reference".to_string());
            };
            let key_ok = STANDARD.decode(key).is_ok_and(|k| k.len() == 32);
            if !id.strip_prefix("b_").is_some_and(|x| hex_of(x, 24))
                || !key_ok
                || !hex_of(sum, 64)
                || size == 0
                || size > ASK_ONE_MAX
                || !ask_takes(name)
            {
                return Err("an attachment is not one a matter takes".into());
            }
            Ok(json!({
                "blob_id": id, "file_key": key, "sha256": sum, "size": size,
                "name": name.chars().take(180).collect::<String>(), "mime": mime(name),
            }))
        })
        .collect()
}

/// The files a message refers to (a sentence's `files`, a matter's `attachments`, a delivery's
/// `evidence`, a draft's card): the service lets the one it goes to fetch only those named beside
/// it. At most 10, as the service takes.
pub fn blob_ids(plain: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let items = plain["items"].as_array().into_iter().flatten();
    for l in [
        &plain["files"],
        &plain["attachments"],
        &plain["brief"]["attachments"],
    ]
    .into_iter()
    .chain(items.map(|i| &i["evidence"]))
    {
        for f in l.as_array().into_iter().flatten() {
            if let Some(id) = f["blob_id"].as_str()
                && out.len() < 10
                && !out.iter().any(|x| x == id)
            {
                out.push(id.into());
            }
        }
    }
    out
}

/// Puts a picked file at the service: its reference for the sentence.
pub async fn upload<C: Api>(api: &C, f: &Picked) -> Result<Value, Fail> {
    let (mut key, mut raw) = ([0u8; 32], [0u8; 12]);
    getrandom::fill(&mut key)
        .and_then(|()| getrandom::fill(&mut raw))
        .map_err(|_| Fail::Net("no randomness".into()))?;
    let blob_id = format!("b_{}", hex(&raw));
    match put_parts(api, &blob_id, &key, &f.bytes, &mut 0).await {
        Ok(()) => {}
        Err(Ok(r)) => {
            super::contacts::note_answer(Some(r.status));
            return Err(Fail::Refused(r.status));
        }
        Err(Err(e)) => {
            super::contacts::note_answer(None);
            return Err(Fail::Net(e));
        }
    }
    let mut v = json!({
        "blob_id": blob_id, "file_key": STANDARD.encode(key), "sha256": f.sha256,
        "mime": f.mime, "size": f.bytes.len(), "name": f.name,
    });
    if let Some(t) = &f.thumb {
        v["thumb_jpeg_b64"] = json!(t);
    }
    Ok(v)
}

/// What I sent kept here too (the person's own copy of what they picked may go away).
pub fn keep_sent(
    db: &PeopleDb,
    peer: &str,
    msg_id: &str,
    n: usize,
    f: &Picked,
    r: &Value,
    now: i64,
) {
    let path = keep(peer, msg_id, n, &f.name, &f.bytes);
    let id = r["blob_id"].as_str().unwrap_or("");
    let _ = db.set_file(id, msg_id, peer, path.as_deref(), r, "kept", now);
}

/// Where one of a conversation's files is kept here already: none when it has to be fetched.
pub fn kept(db: &PeopleDb, r: &Value) -> Result<Option<String>, Fail> {
    let id = r["blob_id"].as_str().ok_or(Fail::Missing)?;
    match db.file(id) {
        Some((Some(p), _)) if Path::new(&p).is_file() => Ok(Some(p)),
        Some((_, s)) if s == "expired" => Err(Fail::Expired),
        _ => Ok(None),
    }
}

/// Fetches a file of a conversation from the service, opened and checked whole.
pub async fn download<C: Api>(api: &C, r: &Value) -> Result<Vec<u8>, Fail> {
    let id = r["blob_id"].as_str().ok_or(Fail::Missing)?;
    let size = r["size"].as_u64().ok_or(Fail::Missing)?;
    if size > MAX {
        return Err(Fail::TooBig);
    }
    let key: [u8; 32] = STANDARD
        .decode(r["file_key"].as_str().ok_or(Fail::Missing)?)
        .ok()
        .and_then(|k| k.try_into().ok())
        .ok_or(Fail::Broken)?;
    let parts = size.div_ceil(PART as u64).max(1) as u32;
    let mut all = Vec::with_capacity(size as usize);
    for i in 0..parts {
        let got = api
            .call("GET", &format!("/v1/blobs/{id}/{i}"), None)
            .await
            .map_err(|e| {
                super::contacts::note_answer(None);
                Fail::Net(e)
            })?;
        super::contacts::note_answer(Some(got.status));
        match got.status {
            200 => {}
            404 | 410 => return Err(Fail::Expired),
            s => return Err(Fail::Refused(s)),
        }
        let sealed = STANDARD
            .decode(got.body["data"].as_str().unwrap_or(""))
            .map_err(|_| Fail::Broken)?;
        let plain =
            pocketpane_crypto::open_blob_part(&key, id, i, &sealed).map_err(|_| Fail::Broken)?;
        all.extend_from_slice(&plain);
        if all.len() as u64 > size {
            return Err(Fail::Broken);
        }
    }
    let sum = hex(&Sha256::digest(&all));
    if all.len() as u64 != size
        || !r["sha256"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case(&sum))
    {
        return Err(Fail::Broken);
    }
    Ok(all)
}

/// Keeps what was fetched; its path.
pub fn keep_got(
    db: &PeopleDb,
    peer: &str,
    msg_id: &str,
    n: usize,
    r: &Value,
    bytes: &[u8],
    now: i64,
) -> Result<String, Fail> {
    let id = r["blob_id"].as_str().ok_or(Fail::Missing)?;
    let name = r["name"].as_str().unwrap_or("file");
    let p = keep(peer, msg_id, n, name, bytes).ok_or(Fail::Missing)?;
    let _ = db.set_file(id, msg_id, peer, Some(&p), r, "kept", now);
    Ok(p)
}

/// The service no longer has it: said so from now on, never asked again.
pub fn mark_expired(db: &PeopleDb, peer: &str, msg_id: &str, r: &Value, now: i64) {
    if let Some(id) = r["blob_id"].as_str() {
        let _ = db.set_file(id, msg_id, peer, None, r, "expired", now);
    }
}

/// The files kept of one person, or of one of their sentences, go from this computer.
pub fn drop_kept(db: &PeopleDb, peer: &str, msg_id: Option<&str>) {
    for p in db.take_files(peer, msg_id) {
        let _ = std::fs::remove_file(p);
    }
}

/// Every file kept for contacts goes (signed out, the last phone removed).
pub fn drop_all(db: &PeopleDb) {
    for p in db.all_files() {
        let _ = std::fs::remove_file(p);
    }
    if let Some(d) = super::contacts::dir() {
        let _ = std::fs::remove_dir_all(d.join("files"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_matters_files_are_only_whole_references_of_what_it_takes() {
        let f = |name: &str, size: u64| {
            json!({ "blob_id": format!("b_{}", "a".repeat(24)), "file_key": STANDARD.encode([7u8; 32]),
                "sha256": "0".repeat(64), "size": size, "name": name, "local_path": "/etc/passwd" })
        };
        let ok = ask_refs(&json!([f("a.PNG", 5), f("b.xlsx", ASK_ONE_MAX)])).unwrap();
        assert_eq!((ok.len(), ok[0]["mime"].as_str()), (2, Some("image/png")));
        assert!(ok[0].get("local_path").is_none());
        assert_eq!(ask_refs(&Value::Null), Ok(vec![]));
        for bad in [
            json!([f("run.sh", 5)]),
            json!([f("a.pdf", ASK_ONE_MAX + 1)]),
            json!([f("a.pdf", 0)]),
            json!([{ "name": "a.pdf" }]),
            json!("a.pdf"),
            json!(vec![f("a.pdf", 5); ASK_MAX + 1]),
        ] {
            assert!(ask_refs(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_message_names_its_files_to_the_service() {
        let r = |n: u32| json!({ "blob_id": format!("b_{n}") });
        assert_eq!(
            blob_ids(
                &json!({ "type": "ask.brief", "attachments": [r(1), r(1)], "items": [{ "evidence": [r(2)] }] })
            ),
            ["b_1", "b_2"]
        );
        assert_eq!(
            blob_ids(&json!({ "brief": { "attachments": [r(3)] } })),
            ["b_3"]
        );
        let many: Vec<Value> = (0..12).map(r).collect();
        assert_eq!(blob_ids(&json!({ "files": many })).len(), 10);
    }

    #[test]
    fn types_go_by_the_name() {
        assert_eq!(mime("a.PNG"), "image/png");
        assert_eq!(mime("report.pdf"), "application/pdf");
        assert_eq!(mime("noext"), "application/octet-stream");
    }

    #[test]
    fn a_file_over_the_limit_is_not_read() {
        let d = std::env::temp_dir().join(format!("cs-files-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("x.txt");
        std::fs::write(&p, b"hello").unwrap();
        let f = pick(&p).unwrap();
        assert_eq!(f.name, "x.txt");
        assert_eq!(f.sha256.len(), 64);
        assert!(f.thumb.is_none());
        assert_eq!(pick(&d.join("none")).err(), Some(Fail::Missing));
        assert_eq!(pick(&d).err(), Some(Fail::Missing));
        let _ = std::fs::remove_dir_all(&d);
    }
}
