//! "give": a file the person marked "can send", sent whole. The
//! model names one of the numbers it was shown; which file that is, whether it may go and whether it
//! is still the very file that was picked is looked at here, at the moment it goes.

use super::materials::{self, Kept};
use super::profile::Profile;
use crate::outgoing;
use crate::people::node::{Api, Reply};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_crypto::people::hex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::Path;

/// Files of one reply at most.
pub const MAX_FILES: usize = 3;
/// What a contact is sent at most by the clone itself.
const MAX_APP: u64 = 20 * 1024 * 1024;
/// What the web's server takes.
const MAX_WEB: u64 = 4 * 1024 * 1024;

/// Why a file did not go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum No {
    /// It may not (any more), or is not what was picked: never tried again.
    Never(&'static str),
    /// The network, the service: again later.
    Later(String),
}

/// The files the clone may give away now, in the order it is shown them (numbered, so the person can say "send 1").
pub fn list(p: &Profile, kept: &[Kept]) -> Vec<Kept> {
    if !p.does.send_materials {
        return vec![];
    }
    kept.iter()
        .filter(|k| materials::may_send(&p.materials, &k.path))
        .take(50)
        .cloned()
        .collect()
}

/// What a file is called in front of the model: "file1", "file2", …
pub fn name_of(i: usize) -> String {
    format!("file{}", i + 1)
}

/// The files a reply names; `None` when one of them is not on the list.
pub fn named<'a>(can: &'a [Kept], got: &Value) -> Option<Vec<&'a Kept>> {
    let mut out: Vec<&Kept> = vec![];
    for x in got.as_array().filter(|v| !v.is_empty())? {
        let i = x
            .as_str()
            .map(str::trim)
            .and_then(|s| {
                s.strip_prefix("file")
                    .or_else(|| s.strip_prefix(super::i18n::give::FILE_PREFIX_ZH))
            })?
            .parse::<usize>()
            .ok()?
            .checked_sub(1)?;
        let k = can.get(i)?;
        if !out.iter().any(|o| o.path == k.path) {
            out.push(k);
        }
    }
    (out.len() <= MAX_FILES).then_some(out)
}

/// The bytes of a file that may go: on the list as it is now, the real file at that place (no link
/// on the way to it, none put there since), not a file of keys, nothing in it like a password.
fn read(p: &Profile, path: &str, most: u64) -> Result<Vec<u8>, No> {
    use std::io::Read as _;
    use std::os::unix::fs::MetadataExt as _;
    let at = Path::new(path);
    if !p.does.send_materials || !materials::may_send(&p.materials, path) {
        return Err(No::Never(crate::clone::words::k(
            "this one isn’t marked OK to send",
        )));
    }
    if outgoing::secret_file(at) {
        return Err(No::Never(crate::clone::words::k(
            "this file probably holds passwords or keys",
        )));
    }
    let same =
        |a: &std::fs::Metadata, b: &std::fs::Metadata| a.dev() == b.dev() && a.ino() == b.ino();
    let gone = No::Never(crate::clone::words::k("This file can’t be found any more"));
    let mut f = std::fs::File::open(at).map_err(|_| gone.clone())?;
    let open = f.metadata().map_err(|_| gone.clone())?;
    let there = std::fs::symlink_metadata(at).map_err(|_| gone.clone())?;
    // What was opened is what lies at that very place, not where a link leads.
    if !there.is_file() || !same(&open, &there) || at.canonicalize().ok().as_deref() != Some(at) {
        return Err(No::Never(crate::clone::words::k(
            "this file has moved, it’s not the one you picked",
        )));
    }
    if open.len() > most {
        return Err(No::Never(crate::clone::words::k(
            "this file is too big to send",
        )));
    }
    let mut b = vec![];
    (&mut f)
        .take(most + 1)
        .read_to_end(&mut b)
        .map_err(|_| gone)?;
    if b.is_empty() || b.len() as u64 > most {
        return Err(No::Never(crate::clone::words::k(
            "this file is too big to send",
        )));
    }
    if std::str::from_utf8(&b).is_ok_and(outgoing::looks_secret) {
        return Err(No::Never(crate::clone::words::k(
            "this file seems to contain a password, not sent",
        )));
    }
    Ok(b)
}

/// Read without holding anyone up.
async fn bytes(p: &Profile, path: &str, most: u64) -> Result<Vec<u8>, No> {
    let (p, path) = (p.clone(), path.to_string());
    tokio::task::spawn_blocking(move || read(&p, &path, most))
        .await
        .unwrap_or_else(|_| Err(No::Later("reading it failed".into())))
}

/// A file by its name alone.
pub fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().chars().take(180).collect())
        .unwrap_or_default()
}

fn mime(path: &str) -> &'static str {
    let ext = Path::new(path)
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
        "txt" | "log" | "srt" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// What of a file is at the service already, kept with the reply it is for: tried again, only what
/// is missing goes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Up {
    /// Of which bytes: changed since, it is another file.
    pub sha256: String,
    /// When it was begun: the service keeps a file nobody points to for a day.
    pub at_ms: i64,
    /// A contact's: the number, the key, how many parts are there.
    pub blob_id: String,
    /// The key, base64.
    pub file_key: String,
    /// Parts there.
    pub parts: usize,
    /// All of it is there: what the sentence carries (a contact's reference, the server's `vf_…`).
    pub done: Value,
}

/// [`Up`] by path.
pub type Ups = BTreeMap<String, Up>;

/// Not used again after this long.
const UP_MS: i64 = 20 * 3_600_000;
/// Asked to wait longer than this, it is for today: not tried again.
const TODAY_S: u64 = 600;

/// What an answer that is not a yes means for a file. "Too many, come back tomorrow" and a full store are not
/// tried again ([`No::Never`]): the person is told instead.
fn no(r: &Reply, what: &'static str) -> No {
    match r.status {
        429 if r.retry_after.is_some_and(|s| s >= TODAY_S) => {
            No::Never(crate::clone::words::k("enough files were sent today"))
        }
        400 | 403 | 404 | 405 | 409 | 410 | 411 | 413 | 415 | 422 => No::Never(what),
        s => No::Later(format!("a file answered {s}")),
    }
}

/// Puts a file where the reply can point to it, as much as is not there yet (`up`, kept by the
/// caller whatever comes of it). `thread`: a web visitor's.
pub async fn put<C: Api>(
    api: &C,
    p: &Profile,
    thread: Option<&str>,
    path: &str,
    up: &mut Ups,
    now: i64,
) -> Result<Value, No> {
    // Read and looked at again each time: it may have been changed, or taken back.
    let b = bytes(p, path, if thread.is_some() { MAX_WEB } else { MAX_APP }).await?;
    let sha256 = hex(Sha256::digest(&b).as_slice());
    let u = up.entry(path.into()).or_default();
    if u.sha256 != sha256 || now - u.at_ms > UP_MS {
        drop_blob(api, u).await;
        *u = Up {
            sha256,
            at_ms: now,
            ..Up::default()
        };
    }
    if !u.done.is_null() {
        return Ok(u.done.clone());
    }
    u.done = match thread {
        Some(t) => json!(to_visitor(api, t, path, b).await?),
        None => to_contact(api, path, &b, u).await?,
    };
    Ok(u.done.clone())
}

/// What is there of a file that will not go takes room for nothing.
pub async fn drop_blob<C: Api>(api: &C, u: &Up) {
    if !u.blob_id.is_empty() && u.parts > 0 {
        let at = format!("/v1/blobs/{}", u.blob_id);
        if let Err(e) = api.call("DELETE", &at, None).await {
            eprintln!("clone: a part of a file left at the service: {e}");
        }
    }
}

/// To a contact: sealed part by part with a key of its own (as the phone's files, protocol-sync
/// 4.8) and put at the service; its reference goes in the sentence.
pub(super) async fn to_contact<C: Api>(
    api: &C,
    path: &str,
    b: &[u8],
    u: &mut Up,
) -> Result<Value, No> {
    if u.blob_id.is_empty() {
        let (mut key, mut raw) = ([0u8; 32], [0u8; 12]);
        getrandom::fill(&mut key)
            .and_then(|()| getrandom::fill(&mut raw))
            .map_err(|_| No::Later("no randomness".into()))?;
        u.blob_id = format!("b_{}", hex(&raw));
        u.file_key = STANDARD.encode(key);
    }
    let key: [u8; 32] = STANDARD
        .decode(&u.file_key)
        .ok()
        .and_then(|k| k.try_into().ok())
        .ok_or_else(|| No::Later("no key".into()))?;
    // The same sealing as the person's own files (crate::people::files), part by part from where
    // the last try stopped.
    let blob = u.blob_id.clone();
    match crate::people::files::put_parts(api, &blob, &key, b, &mut u.parts).await {
        Ok(()) => {}
        Err(Ok(r)) => {
            return Err(no(
                &r,
                crate::clone::words::k("too many files waiting, it couldn’t be uploaded"),
            ));
        }
        Err(Err(e)) => return Err(No::Later(e)),
    }
    Ok(json!({
        "blob_id": u.blob_id, "file_key": u.file_key, "sha256": u.sha256,
        "mime": mime(path), "size": b.len(), "name": file_name(path),
    }))
}

/// To a web visitor: the file as it is (api-account 2.16), kept by the server for them; its number.
/// Its name fits in the header: 255 bytes on the disk are 765 letters there at most, and the server
/// takes a thousand.
async fn to_visitor<C: Api>(api: &C, thread: &str, path: &str, b: Vec<u8>) -> Result<String, No> {
    let at = format!("/v1/web/threads/{thread}/files");
    match api.upload(&at, &file_name(path), b).await {
        Ok(r) if r.status < 300 => r.body["file_id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| No::Later("no file_id".into())),
        Ok(r) => Err(no(
            &r,
            crate::clone::words::k("this file can’t be sent on the web page"),
        )),
        Err(e) => Err(No::Later(e)),
    }
}

/// The files of one reply.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Put {
    /// Those that are there, as the sentence carries them, with their names.
    pub files: Vec<(String, Value)>,
    /// Those that will never go, and why.
    pub never: Vec<(String, &'static str)>,
}

/// [`put`] for each file of a reply; one that will never go does not keep the others.
pub async fn put_all<C: Api>(
    api: &C,
    p: &Profile,
    thread: Option<&str>,
    paths: &[String],
    up: &mut Ups,
    now: i64,
) -> Result<Put, String> {
    let mut out = Put::default();
    for f in paths.iter().take(MAX_FILES) {
        match put(api, p, thread, f, up, now).await {
            Ok(v) => out.files.push((file_name(f), v)),
            Err(No::Never(why)) => {
                if let Some(u) = up.remove(f) {
                    drop_blob(api, &u).await;
                }
                out.never.push((file_name(f), why));
            }
            Err(No::Later(e)) => return Err(e),
        }
    }
    Ok(out)
}
