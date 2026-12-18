//! The files of a matter, read for my clone (CC-184, CC-365; architecture-people 3.7, 8.2): a text
//! file's words, fetched from the account service, opened with the file's own key and checked
//! against its SHA-256. A picture is never looked at and said so; nothing is written to the disk,
//! nothing is deleted at the service (a file is its sender's). What a file says is material, like
//! everything the other side writes: wrapped and escaped by [`Files::block`].

use crate::clone::words;
use crate::i18n::ask::{ALREADY_ZH, HOLLOW_ZH, NO_PLACE_ZH, NOT_VERIFIED_ZH, STUCK_ZH};
use crate::inbox::{self, Blobs, Incoming};
use crate::outgoing;
use crate::quiet_ai::{self, MAX_ATTACHED_TEXT, theirs};
use base64::Engine as _;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;

/// A file larger than this is not fetched to be read.
pub const READ_MAX: u64 = 2 * 1024 * 1024;
/// The most of one file put into a prompt (all of them: [`MAX_ATTACHED_TEXT`]).
pub const ONE_MAX: usize = 40 * 1024;
/// Files looked at for one prompt.
pub const FILES_MAX: usize = 20;
/// What a check says of a picture (the person opens it themselves): a sentence of the table.
pub const PICTURE_NOTE: &str = "I didn’t look at the pictures. Open them to check";

/// One sealed part of a file from the service: the file's id and the part's number; `None` when
/// the service has no such part.
pub type Part = Box<
    dyn Fn(String, u32) -> Pin<Box<dyn Future<Output = Result<Option<Vec<u8>>, String>> + Send>>
        + Send
        + Sync,
>;

/// What came of looking at one file.
#[derive(Debug, Clone, PartialEq)]
pub enum Seen {
    /// Its words (cut: not all of them fit).
    Text {
        /// The words.
        text: String,
        /// Whether some were left out.
        cut: bool,
    },
    /// A picture: not looked at.
    Picture,
    /// Not words (a PDF, an archive, a video…), or too large to read.
    Other,
    /// It could not be fetched or opened (gone after 30 days, no network, not what was said).
    Missing,
}

/// The files looked at, by their id.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Files(pub BTreeMap<String, Seen>);

struct Parts<'a>(&'a Part);
impl Blobs for Parts<'_> {
    async fn part(&self, blob_id: &str, index: u32) -> Result<Option<Vec<u8>>, String> {
        (self.0)(blob_id.to_string(), index).await
    }
    async fn delete(&self, _: &str) {}
}

fn ext(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// Whether a file is a picture, by what its sender said and by its name.
pub fn picture(f: &Value) -> bool {
    f["mime"].as_str().is_some_and(|m| m.starts_with("image/"))
        || [
            "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "avif",
        ]
        .contains(&ext(f["name"].as_str().unwrap_or("")).as_str())
}

/// Whether it is surely not words by its name (the rest are opened and looked at: only what is
/// UTF-8 without a zero byte is words, whatever it was called).
fn surely_not_text(f: &Value) -> bool {
    let m = f["mime"].as_str().unwrap_or("");
    m.starts_with("video/")
        || m.starts_with("audio/")
        || [
            "pdf", "zip", "gz", "tgz", "rar", "7z", "dmg", "apk", "ipa", "doc", "docx", "xls",
            "xlsx", "ppt", "pptx", "key", "pages", "numbers", "mp4", "mov", "m4a", "mp3", "wav",
        ]
        .contains(&ext(f["name"].as_str().unwrap_or("")).as_str())
}

/// A file reference (`{blob_id, file_key, sha256, size, name}`, protocol-people 4.2) as something
/// to fetch.
fn incoming(f: &Value) -> Option<Incoming> {
    let size = f["size"].as_u64()?;
    let x = Incoming {
        blob_id: f["blob_id"].as_str()?.into(),
        name: f["name"].as_str().unwrap_or("").into(),
        size,
        parts: size.div_ceil(inbox::PART_SIZE).max(1).try_into().ok()?,
        sha256: f["sha256"].as_str()?.into(),
        key: base64::engine::general_purpose::STANDARD
            .decode(f["file_key"].as_str()?)
            .ok()?
            .try_into()
            .ok()?,
    };
    inbox::check(&x).ok()?;
    Some(x)
}

/// One file's bytes in memory, the whole of it checked. `Err(true)`: worth another try.
async fn fetch(blobs: &impl Blobs, f: &Incoming) -> Result<Vec<u8>, bool> {
    let mut all = vec![];
    for i in 0..f.parts {
        let sealed = blobs.part(&f.blob_id, i).await.map_err(|_| true)?;
        let plain = pocketpane_crypto::open_blob_part(&f.key, &f.blob_id, i, &sealed.ok_or(false)?)
            .map_err(|_| false)?;
        all.extend_from_slice(&plain);
        if all.len() as u64 > f.size {
            return Err(false);
        }
    }
    let hex: String = Sha256::digest(&all)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if all.len() as u64 != f.size || hex != f.sha256.to_ascii_lowercase() {
        return Err(false);
    }
    Ok(all)
}

/// The first `max` bytes of `s`, never half a character.
fn head(s: &str, max: usize) -> &str {
    let mut n = max.min(s.len());
    while !s.is_char_boundary(n) {
        n -= 1;
    }
    &s[..n]
}

impl Files {
    /// Looks at the files named in `refs` (the same one once), within the limits above. `part`
    /// none: there is nowhere to fetch from, every one that is words counts as not fetched.
    pub async fn look(part: Option<&Part>, refs: &[Value]) -> Files {
        let mut out = BTreeMap::new();
        let mut left = MAX_ATTACHED_TEXT;
        for f in refs.iter().filter(|f| f.is_object()) {
            let Some(id) = f["blob_id"].as_str() else {
                continue;
            };
            if out.contains_key(id) || out.len() >= FILES_MAX {
                continue;
            }
            let seen = if picture(f) {
                Seen::Picture
            } else if surely_not_text(f) || f["size"].as_u64().is_some_and(|n| n > READ_MAX) {
                Seen::Other
            } else {
                match (part, incoming(f)) {
                    (Some(p), Some(x)) => {
                        let mut got = Err(true);
                        for wait in [0u64, 300, 1_000] {
                            if wait > 0 {
                                tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
                            }
                            got = fetch(&Parts(p), &x).await;
                            if got != Err(true) {
                                break;
                            }
                        }
                        match got.map(String::from_utf8) {
                            Ok(Ok(s)) if !s.contains('\0') => {
                                let h = head(&s, ONE_MAX.min(left)).to_string();
                                left -= h.len();
                                Seen::Text {
                                    cut: h.len() < s.len(),
                                    text: h,
                                }
                            }
                            Ok(_) => Seen::Other,
                            Err(_) => Seen::Missing,
                        }
                    }
                    _ => Seen::Missing,
                }
            };
            out.insert(id.to_string(), seen);
        }
        Files(out)
    }

    /// What came of one file; one not looked at (past the limits) counts as not words.
    pub fn of(&self, f: &Value) -> Seen {
        f["blob_id"]
            .as_str()
            .and_then(|id| self.0.get(id))
            .cloned()
            .unwrap_or(if picture(f) {
                Seen::Picture
            } else {
                Seen::Other
            })
    }

    /// Whether any of these files was words that were read.
    pub fn read_any(&self, refs: &[Value]) -> bool {
        refs.iter()
            .any(|f| matches!(self.of(f), Seen::Text { ref text, .. } if !text.trim().is_empty()))
    }

    /// These files for a prompt, one after another: the words read, or that it was not read and
    /// why. `who`: the other side's own name when they sent them (wrapped with [`theirs`]); none:
    /// the files on the matter's card (the "attachment" tag).
    pub fn block(&self, who: Option<&str>, refs: &[Value]) -> String {
        let mut o = String::new();
        for f in refs
            .iter()
            .filter(|f| f["blob_id"].is_string())
            .take(FILES_MAX)
        {
            let name: String = f["name"]
                .as_str()
                .unwrap_or(words::k("Attachment"))
                .chars()
                .take(100)
                .collect();
            let line = match self.of(f) {
                Seen::Text { text, cut } => {
                    let more = if cut {
                        " (cut short: there is more)"
                    } else {
                        ""
                    };
                    // My own file with something like a password in it: its words stay here.
                    if who.is_none() && outgoing::looks_secret(&text) {
                        format!("“{name}”: (it looks like it holds a password, not read)")
                    } else {
                        format!("What “{name}” says{more}:\n{text}")
                    }
                }
                Seen::Picture => format!("“{name}”: (a picture, you can't see it)"),
                Seen::Other => format!("“{name}”: (not text, not read)"),
                Seen::Missing => format!("“{name}”: (couldn't be fetched, not read)"),
            };
            o.push_str(&match who {
                Some(w) => theirs(w, &line),
                None => format!("<attachment>{}</attachment>", quiet_ai::escape(&line)),
            });
            o.push('\n');
        }
        o
    }
}

/// The file references in a list of a message (`attachments`, an item's `evidence`).
pub fn refs(v: &Value) -> Vec<Value> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter(|f| f["blob_id"].is_string())
        .cloned()
        .collect()
}

/// Every file a delivery carries with its lines.
pub fn refs_of_delivery(d: &Value) -> Vec<Value> {
    d["items"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|i| refs(&i["evidence"]))
        .collect()
}

/// Words of English that say by themselves neither how something was checked nor what came of it:
/// 「Tested, works fine」, 「All tests pass」, 「n/a」, 「not tested yet」 are made of nothing else.
const EMPTY_EN: &str = "a all already am and any are as been both but can checked complete completed \
     confirmed correct correctly could couldn couldnt did didn didnt do does doesn doesnt done \
     error errors everything expected fine finished for found fully good great had has hasn hasnt \
     have haven havent i is isn isnt issue issues it item its just lgtm locally looks m manually me \
     my myself n na no none not nothing now of ok okay on one pass passed passes passing perfect \
     perfectly problem problems properly re ready s so still successful successfully t tbd test \
     tested testing tests that the them they things this to todo tried twice unchecked unknown \
     untested unverified up ve verified verify was wasn wasnt we well were with without work worked \
     working works yes yet you";

/// Words that say it was checked without saying how ("tested" in Chinese, "Tested, works"), or nothing at
/// all. Chinese and English; CouchShip's own "not verified" and "not written" in all six languages. Any other
/// language is left to the model.
pub fn hollow(how: &str) -> bool {
    if words::says("Not tested", how) || words::says("Not stated", how) {
        return true;
    }
    // "Tested, no problem" (in Chinese): every piece of it says nothing.
    how.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .map(|x| ALREADY_ZH.iter().fold(x, |x, p| x.trim_start_matches(p)))
        .all(|x| {
            x.is_empty()
                || HOLLOW_ZH.contains(&x)
                || x.starts_with(words::k("Not tested"))
                || EMPTY_EN.split_whitespace().any(|w| w == x)
        })
}

/// Whether what is written for how it was checked says that it was not: "not verified", "never verified" (both in Chinese),
/// "Not tested", "haven’t tried it yet", "n/a". Chinese, English, and CouchShip's own word in all
/// six languages; any other way of saying it is left to the model. 「None」「Nothing」「Todo」「TBD」 only
/// when nothing else is written («None of the 42 tests failed» is a check), and «Can’t try …» not when
/// what follows says what was done («Can’t try an empty name now: checked in Safari»).
pub fn untested(how: &str) -> bool {
    let how = how.trim();
    if how.starts_with(words::k("Not tested"))
        || how.starts_with(NOT_VERIFIED_ZH)
        || words::says("Not tested", how)
    {
        return true;
    }
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    static CANNOT: OnceLock<Option<regex::Regex>> = OnceLock::new();
    static CHECKED: OnceLock<Option<regex::Regex>> = OnceLock::new();
    let compiled = |r: &'static OnceLock<Option<regex::Regex>>, re: &str| {
        r.get_or_init(|| regex::Regex::new(re).ok()).as_ref()
    };
    // What cannot be done any more may be the very thing that was made, and checked; «can’t try it»,
    // «can’t test here» is not.
    let of_what = compiled(
        &CANNOT,
        r"(?i)^(?:(?:i|we|you|they)\s+)?(?:can['’]?t|cannot|can\s+not|unable\s+to)\s+(?:test|verify|check|try)\s+(\w+)(.*)$",
    )
    .and_then(|r| r.captures(how));
    const ITSELF: [&str; 18] = [
        "it", "this", "that", "them", "these", "any", "anything", "here", "yet", "now", "on", "in",
        "without", "because", "until", "since", "right", "locally",
    ];
    if let Some(c) = of_what
        && !ITSELF.contains(&c[1].to_lowercase().as_str())
        && compiled(
            &CHECKED,
            r"(?i)[,;:.(–—-]\s*(?:.*\s)?(?:ran|passed|opened|saw|clicked|confirmed|checked|tested|tried|verified)\b",
        )
        .is_some_and(|r| r.is_match(&c[2]))
    {
        return false;
    }
    compiled(
        &R,
        r"(?ix)^(?:
            (?:none|nothing|tbd|todo)[\p{P}\s]*$
            | (?:n\s?/\s?a|untested|unverified|unchecked)\b
            | no,?\s+(?:not\s+)?(?:tests?|tested|verification|testing)\s*(?:yet)?\s*[.!]?$
            | (?:(?:i|we|it|this|that)\s+)?(?:have|has|is|was|were|did|could|can|'ve|’ve)?\s*
              (?:not|n['’]t|haven['’]?t|hasn['’]?t|isn['’]?t|wasn['’]?t|didn['’]?t|couldn['’]?t|can['’]?t|cannot|unable\s+to)
              \s+(?:yet\s+)?(?:been\s+)?(?:fully\s+)?(?:able\s+to\s+)?
              (?:test|tested|verify|verified|check|checked|try|tried)\b
        )",
    )
    .is_some_and(|r| r.is_match(how))
}

/// Whether the "where" field names no place.
pub fn no_place(place: &str) -> bool {
    const NONE: [&str; 10] = [
        "-",
        "n/a",
        "na",
        "none",
        "nothing",
        "nowhere",
        "unknown",
        "tbd",
        "not stated",
        "not specified",
    ];
    let p = place.trim().trim_end_matches(['.', '。']).to_lowercase();
    p.is_empty()
        || NONE.contains(&p.as_str())
        || NO_PLACE_ZH.contains(&p.as_str())
        || words::says("Not stated", place)
}

/// Whether the window says that it is stuck, in its first words: Chinese, English, and
/// CouchShip's own word in all six languages. «Blocked users list is done» is not: after the English
/// word comes what it is stuck on, or nothing.
pub fn stuck(text: &str) -> bool {
    let t = text.trim().to_lowercase().replace('’', "'");
    let t = ["i'm ", "i am ", "we're ", "we are ", "it's ", "currently "]
        .iter()
        .fold(t.as_str(), |t, p| t.strip_prefix(p).unwrap_or(t));
    const ON: [&str; 18] = [
        "on", "by", "at", "in", "with", "because", "until", "waiting", "for", "here", "again",
        "since", "as", "and", "trying", "right", "now", "behind",
    ];
    let english = ["stuck", "blocked"].iter().any(|p| {
        t.strip_prefix(p).is_some_and(|rest| {
            let next = rest.trim_start();
            let word = next
                .split(|c: char| !c.is_alphabetic())
                .next()
                .unwrap_or("");
            // «Stuck.», «Blocked: no key», «stuck on …»; not «blockedlist», «blocked users».
            (word.is_empty() || (next.len() < rest.len() && ON.contains(&word)))
                && !rest.starts_with(['-', '_'])
        })
    });
    english
        || std::iter::once(words::k("Stuck"))
            .chain(STUCK_ZH.iter().copied())
            .any(|p| t.starts_with(p))
        || words::row("Stuck").is_some_and(|r| {
            r.iter()
                .map(|w| w.to_lowercase())
                .any(|w| w != "stuck" && t.starts_with(&w))
        })
}

#[cfg(test)]
mod tests {
    use super::stuck;

    /// A window that says it is stuck, in Chinese or in English; a list of blocked users is not.
    #[test]
    fn stuck_in_either_language() {
        assert!(stuck("卡住了：缺少 API 密钥")); // zh-ok
        assert!(stuck("卡在登录这一步")); // zh-ok
        assert!(stuck("Stuck on the login step"));
        assert!(stuck("I'm blocked: no key"));
        assert!(!stuck("Blocked users list is done"));
    }
}
