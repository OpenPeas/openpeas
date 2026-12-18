//! The files the clone answers from: each one the person
//! picked, never a whole project; its text kept, read again when the file changed; for an answer
//! the passages that have to do with what was asked, with the name of the file they are from.
//! "Can answer" and "can send whole" are two things: what is not "shareable" is never given away whole, however
//! it is asked for, a piece at a time included ([`given_away`]). A web page is one too, kept by its
//! address ([`links`]).

use super::links::{self, Pages};
use super::profile::{Material, Refused, bad};
use crate::outgoing;
use crate::people::db::PeopleDb;
use rusqlite::params;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Most files, all materials together.
pub const MAX_FILES: usize = 200;
/// Most text kept of them.
pub const MAX_TEXT: usize = 2 * 1024 * 1024;
/// Most text put in front of the clone for one answer.
pub const MAX_PICKED: usize = 60 * 1024;
/// Passages for one answer at most.
const MAX_PASSAGES: usize = 12;
/// A file bigger than this is not read.
const MAX_FILE: u64 = 20 * 1024 * 1024;

/// "This is a whole project, pick a few files from it".
pub const WHOLE_PROJECT: &str = "That’s a whole project. Pick a few files in it instead";
const NOT_READ: &str = "I can’t read text in this kind of file, only send it whole";
const TOO_MUCH: &str = "Too much to take in, so only the first part was kept";
const GONE: &str = "This file can’t be found any more";

/// A file as kept.
#[derive(Debug, Clone, PartialEq)]
pub struct Kept {
    /// The file.
    pub path: String,
    /// The material it belongs to (itself, or the folder).
    pub root: String,
    /// Its name, the only thing said of where it is.
    pub name: String,
    /// Its text; none when it cannot be read.
    pub text: Option<String>,
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// `~/…` as the page may write it, made absolute.
fn expand(p: &str) -> PathBuf {
    match (p.strip_prefix("~/"), home()) {
        (Some(rest), Some(h)) => h.join(rest),
        _ => PathBuf::from(p),
    }
}

/// Whether a folder is a whole project, or above one (the home folder, the root): never taken.
/// `projects`: the folders tasks ran in.
pub fn whole_project(dir: &Path, projects: &[PathBuf]) -> bool {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let d = real(dir);
    if d.parent().is_none() || d.join(".git").exists() {
        return true;
    }
    projects
        .iter()
        .cloned()
        .chain(home())
        .any(|p| real(&p).starts_with(&d))
}

/// The files under a folder, in the order of their names; hidden ones, links and what is never
/// shown to an AI ([`outgoing::secret_file`]) left out. `None`: there is a project somewhere in it.
fn walk(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) -> Option<()> {
    if depth > 8 || out.len() > MAX_FILES {
        return Some(());
    }
    let mut v: Vec<_> = std::fs::read_dir(dir).ok()?.flatten().collect();
    v.sort_by_key(|e| e.file_name());
    if v.iter().any(|e| e.file_name() == ".git") {
        return None;
    }
    for e in v {
        let Ok(t) = e.file_type() else { continue };
        if e.file_name().to_string_lossy().starts_with('.') || t.is_symlink() {
            continue;
        }
        if t.is_dir() {
            walk(&e.path(), out, depth + 1)?;
        } else if t.is_file() && !outgoing::secret_file(&e.path()) {
            out.push(e.path());
        }
    }
    Some(())
}

const PLAIN: [&str; 14] = [
    "txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "log", "srt", "tex", "org",
    "rst", "text",
];
const BY_TEXTUTIL: [&str; 8] = [
    "rtf",
    "rtfd",
    "doc",
    "docx",
    "odt",
    "html",
    "htm",
    "webarchive",
];

/// The words of a file: plain text as it is, documents through the system's `textutil`; none for
/// the rest (a PDF's words come from the page, `materials[].text`).
fn read(path: &Path) -> Option<String> {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let t = if PLAIN.contains(&ext.as_str()) {
        String::from_utf8_lossy(&std::fs::read(path).ok()?).into_owned()
    } else if cfg!(target_os = "macos") && BY_TEXTUTIL.contains(&ext.as_str()) {
        let out = std::process::Command::new("/usr/bin/textutil")
            .args(["-convert", "txt", "-noload", "-stdout", "--"])
            .arg(path)
            .stdin(std::process::Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())?;
        String::from_utf8_lossy(&out.stdout).into_owned()
    } else {
        return None;
    };
    (!t.contains('\0') && !t.trim().is_empty()).then(|| clean(&t))
}

/// Lines with something like a password in them, and paths of this computer, never reach the
/// clone: what it has not seen it cannot say.
fn clean(t: &str) -> String {
    t.lines()
        .filter(|l| !outgoing::looks_secret(l) && !outgoing::absolute(l))
        .collect::<Vec<_>>()
        .join("\n")
}

fn stamp(path: &Path) -> Option<(i64, i64)> {
    let m = std::fs::metadata(path).ok()?;
    let at = m
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some((m.len() as i64, at.as_millis() as i64))
}

/// A file as kept, its size and time when read, and whether the page gave its text.
pub type Row = (Kept, i64, i64, bool);

/// The rows as they are.
pub fn rows(db: &PeopleDb) -> Vec<Row> {
    db.with_conn(|c| {
        c.prepare("SELECT path, root, name, text, size, mtime_ms, given FROM clone_materials ORDER BY root, path")
            .and_then(|mut q| {
                q.query_map([], |r| {
                    Ok((
                        Kept {
                            path: r.get(0)?,
                            root: r.get(1)?,
                            name: r.get(2)?,
                            text: r.get(3)?,
                        },
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                })
                .map(|v| v.flatten().collect())
            })
            .unwrap_or_default()
    })
}

/// The pages there already, by address.
pub fn pages(old: &[Row]) -> Vec<String> {
    old.iter()
        .map(|r| r.0.path.clone())
        .filter(|p| links::is_page(p))
        .collect()
}

/// Every file kept.
pub fn kept(db: &PeopleDb) -> Vec<Kept> {
    rows(db).into_iter().map(|r| r.0).collect()
}

/// `materials` of `clone.settings.set`: the whole list. Looked at first; the rows and the list are
/// returned for [`keep`] to write with the profile, so a wrong entry changes nothing. `pages`: what
/// [`links::gather`] read for it.
pub fn take(
    old: Vec<Row>,
    v: &Value,
    projects: &[PathBuf],
    pages: &Pages,
) -> Result<(Vec<Material>, Vec<Row>), Refused> {
    let mut words: HashMap<String, String> = HashMap::new();
    let mut list: Vec<Material> = vec![];
    for x in v.as_array().ok_or_else(|| bad("materials"))? {
        let path = x["path"]
            .as_str()
            .filter(|p| !p.trim().is_empty())
            .ok_or_else(|| bad("materials"))?;
        if path.contains("://") {
            let key = links::address(path)?.to_string();
            if !pages.contains_key(&key) && !old.iter().any(|r| r.0.path == key) {
                return Err(bad("materials"));
            }
            if !list.iter().any(|m| m.path == key) {
                list.push(Material {
                    path: key,
                    can_send: x["can_send"].as_bool().unwrap_or(false),
                    ..Material::default()
                });
            }
            continue;
        }
        let path = expand(path);
        if !path.is_absolute() {
            return Err(bad("materials"));
        }
        // One place has one name, so that a file picked and its folder are seen to be the same.
        let path = path.canonicalize().unwrap_or(path);
        let key = path.display().to_string();
        if list.iter().any(|m| m.path == key) {
            continue;
        }
        let known = old.iter().any(|r| r.0.root == key);
        if !path.exists() && !known {
            return Err(Refused {
                error: "no_file",
                field: "materials".into(),
                card_text: Some(crate::clone::words::k(GONE).into()),
            });
        }
        if path.is_dir() && whole_project(&path, projects) {
            return Err(Refused {
                error: "project_folder",
                field: "materials".into(),
                card_text: Some(crate::clone::words::k(WHOLE_PROJECT).into()),
            });
        }
        if !path.is_dir() && outgoing::secret_file(&path) {
            return Err(Refused {
                error: "bad_request",
                field: "materials".into(),
                card_text: Some(
                    crate::clone::words::k(
                        "This file probably holds passwords or keys, so your clone can’t have it",
                    )
                    .into(),
                ),
            });
        }
        if let Some(t) = x["text"].as_str() {
            words.insert(key.clone(), t.into());
        }
        list.push(Material {
            path: key,
            can_send: x["can_send"].as_bool().unwrap_or(false),
            ..Material::default()
        });
    }
    let rows = look(old, &mut list, &words, pages, true)?;
    Ok((list, rows))
}

/// What the person said of the materials before stays with those still there. `ask`: it is awake, so
/// nothing looks at the new ones to find what may be talked about, and they are asked.
pub fn carry(new: &mut [Material], old: &[Material], ask: bool) {
    for m in new {
        match old.iter().find(|o| o.path == m.path) {
            Some(o) => {
                m.topics.clone_from(&o.topics);
                m.ask_topics = o.ask_topics;
            }
            None => m.ask_topics = ask,
        }
    }
}

/// Reads what is new or changed of the materials; what did not change stays as kept.
fn look(
    old: Vec<Row>,
    list: &mut [Material],
    words: &HashMap<String, String>,
    pages: &Pages,
    picked: bool,
) -> Result<Vec<Row>, Refused> {
    let old: HashMap<String, Row> = old.into_iter().map(|r| (r.0.path.clone(), r)).collect();
    let mut out: Vec<Row> = vec![];
    let mut total = 0;
    // Folders that turned into a project: nothing in them, also what was picked by itself.
    let mut shut: Vec<String> = vec![];
    for m in list.iter_mut() {
        let root = PathBuf::from(&m.path);
        m.note = None;
        if links::is_page(&m.path) {
            // Read once, when it was given or asked for again: never by itself.
            let row = pages.get(&m.path).map(|p| {
                let kept = Kept {
                    path: m.path.clone(),
                    root: m.path.clone(),
                    name: p.name.clone(),
                    text: Some(clean(&p.text)),
                };
                (kept, p.text.len() as i64, p.at_ms, false)
            });
            let Some(mut r) = row.or_else(|| old.get(&m.path).cloned()) else {
                continue;
            };
            if r.0
                .text
                .as_ref()
                .is_some_and(|t| total + t.len() > MAX_TEXT)
                || out.len() >= MAX_FILES
            {
                m.note = Some(crate::clone::words::k(TOO_MUCH).into());
                r.0.text = None;
            }
            total += r.0.text.as_ref().map_or(0, String::len);
            out.push(r);
            continue;
        }
        let mut files = vec![];
        if root.is_dir() {
            // A project made in it since: nothing of it any more.
            if walk(&root, &mut files, 0).is_none() {
                if picked {
                    return Err(Refused {
                        error: "project_folder",
                        field: "materials".into(),
                        card_text: Some(crate::clone::words::k(WHOLE_PROJECT).into()),
                    });
                }
                m.note = Some(crate::clone::words::k(WHOLE_PROJECT).into());
                shut.push(m.path.clone());
                continue;
            }
        } else {
            files.push(root.clone());
        }
        for f in files {
            let path = f.display().to_string();
            // Picked by itself and in a folder too: kept once.
            if out.iter().any(|r| r.0.path == path) {
                continue;
            }
            let Some((size, at)) = stamp(&f) else {
                m.note = Some(crate::clone::words::k(GONE).into());
                continue;
            };
            if out.len() >= MAX_FILES {
                m.note = Some(crate::clone::words::k(TOO_MUCH).into());
                break;
            }
            let text = match (words.get(&path), old.get(&path)) {
                (Some(t), _) => (Some(clean(t)), true),
                (None, Some((k, s, a, given))) if *s == size && *a == at => {
                    (k.text.clone(), *given)
                }
                _ if size as u64 > MAX_FILE => (None, false),
                _ => (read(&f), false),
            };
            let (text, given) = text;
            let text = text.filter(|t| {
                let fits = total + t.len() <= MAX_TEXT;
                if fits {
                    total += t.len();
                } else {
                    m.note = Some(crate::clone::words::k(TOO_MUCH).into());
                }
                fits
            });
            if text.is_none() && m.note.is_none() {
                m.note = Some(crate::clone::words::k(NOT_READ).into());
            }
            out.push((
                Kept {
                    name: f
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    path,
                    root: m.path.clone(),
                    text,
                },
                size,
                at,
                given,
            ));
        }
    }
    for s in &shut {
        out.retain(|r| !inside(&r.0.path, s));
        for m in list.iter_mut().filter(|m| inside(&m.path, s)) {
            m.note = Some(crate::clone::words::k(WHOLE_PROJECT).into());
        }
    }
    Ok(out)
}

/// Whether a file is this entry of the list, or somewhere in it.
fn inside(path: &str, root: &str) -> bool {
    // A page under another page's address is its own.
    path == root
        || !links::is_page(root) && path.strip_prefix(root).is_some_and(|r| r.starts_with('/'))
}

/// "Shareable": every entry the file is in says so. Picked by itself and in a folder, one "not shareable" is
/// enough.
pub fn may_send(list: &[Material], path: &str) -> bool {
    let mut v = list.iter().filter(|m| inside(path, &m.path)).peekable();
    v.peek().is_some() && v.all(|m| m.can_send)
}

/// Writes what [`take`] read, in place of what was kept.
pub fn keep(db: &PeopleDb, rows: &[Row]) -> Result<(), String> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM clone_materials", [])
            .map_err(|e| e.to_string())?;
        for (k, size, at, given) in rows {
            tx.execute(
                "INSERT OR REPLACE INTO clone_materials (path, root, name, size, mtime_ms, text, given)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![k.path, k.root, k.name, size, at, k.text, given],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    })
}

/// Files changed since they were read are read again (`old`: [`rows`]). Nothing of the ledger is
/// touched, so nobody waits for the disk: the caller keeps what comes back ([`keep`]).
pub fn refresh(old: Vec<Row>, mut list: Vec<Material>) -> (Vec<Material>, Vec<Row>) {
    match look(
        old.clone(),
        &mut list,
        &HashMap::new(),
        &Pages::new(),
        false,
    ) {
        Ok(rows) => (list, rows),
        // Only a pick is refused.
        Err(_) => (list, old),
    }
}

/// As the page shows them.
pub fn view(db: &PeopleDb, mine: super::words::Lang, list: &[Material]) -> Value {
    // Looked at every few seconds: without the text.
    let kept: Vec<(String, bool, String, i64)> = db.with_conn(|c| {
        c.prepare("SELECT path, text IS NOT NULL, name, mtime_ms FROM clone_materials")
            .and_then(|mut q| {
                q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                    .map(|v| v.flatten().collect())
            })
            .unwrap_or_default()
    });
    list.iter()
        .map(|m| {
            let its: Vec<_> = kept.iter().filter(|k| inside(&k.0, &m.path)).collect();
            let mut v = json!({
                "path": m.path,
                "name": Path::new(&m.path).file_name().map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                "folder": its.iter().any(|k| k.0 != m.path),
                "can_send": m.can_send,
                "topics": m.topics,
                "ask_topics": m.ask_topics,
                "files": its.len(),
                "readable": its.iter().any(|k| k.1),
            });
            if links::is_page(&m.path) {
                v["url"] = json!(m.path);
                if let Some((_, _, name, at)) = its.first() {
                    v["name"] = json!(name);
                    v["fetched_at"] = json!(pocketpane_ledger::iso((*at).max(0) as u64));
                }
            }
            if let Some(n) = &m.note {
                v["note"] = json!(super::words::plain(mine, n));
            }
            v
        })
        .collect()
}

// ---------------------------------------------------------------- what has to do with a question

/// English words that say nothing of what a sentence is about.
const SMALL: [&str; 62] = [
    "the", "an", "and", "or", "of", "to", "in", "on", "at", "for", "from", "by", "with", "as",
    "is", "are", "was", "were", "be", "been", "am", "it", "its", "this", "that", "these", "those",
    "there", "you", "your", "me", "my", "we", "our", "they", "their", "he", "she", "his", "her",
    "do", "does", "did", "have", "has", "had", "can", "could", "would", "will", "should", "if",
    "but", "so", "not", "no", "any", "some", "what", "how", "which", "about",
];

/// Words to look for: letters and digits a word at a time, Chinese two characters at a time.
pub(super) fn tokens(s: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let (mut word, mut last) = (String::new(), None::<char>);
    for c in s.chars().chain([' ']) {
        if c.is_ascii_alphanumeric() {
            word.push(c.to_ascii_lowercase());
            last = None;
            continue;
        }
        if word.len() > 1 && !SMALL.contains(&word.as_str()) {
            out.insert(std::mem::take(&mut word));
        }
        word.clear();
        if c.is_alphanumeric() {
            if let Some(l) = last {
                out.insert([l, c].iter().collect());
            }
            last = Some(c);
        } else {
            last = None;
        }
    }
    out
}

/// A piece of a file put in front of the clone.
#[derive(Debug, Clone, PartialEq)]
pub struct Passage {
    /// What the clone calls it when it says where an answer is from.
    pub reference: String,
    /// The file's name.
    pub name: String,
    /// The words.
    pub text: String,
    /// The file it is from.
    pub path: String,
    /// What it is about, as the person said ([`Material::topics`]).
    pub topics: Vec<String>,
}

/// Puts with each passage what the person said its file is about.
pub fn about(v: &mut [Passage], list: &[Material]) {
    for p in v {
        for t in list
            .iter()
            .filter(|m| inside(&p.path, &m.path))
            .flat_map(|m| &m.topics)
        {
            if !p.topics.contains(t) {
                p.topics.push(t.clone());
            }
        }
    }
}

fn pieces(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for para in text.split("\n\n").flat_map(|p| {
        let c: Vec<char> = p.chars().collect();
        c.chunks(800)
            .map(|c| c.iter().collect::<String>())
            .collect::<Vec<_>>()
    }) {
        match out.last_mut() {
            Some(l) if l.chars().count() + para.chars().count() < 800 => {
                l.push('\n');
                l.push_str(&para);
            }
            _ if !para.trim().is_empty() => out.push(para),
            _ => {}
        }
    }
    out
}

/// A piece of a file: its place among all of them, the file, the words, what to find it by.
type Piece<'a> = (usize, &'a Kept, String, HashSet<String>);

/// The passages that have to do with `asked` (by the words they share, rare ones worth more), at
/// most [`MAX_PICKED`] of them, in the files' order.
pub fn pick(kept: &[Kept], asked: &str) -> Vec<Passage> {
    let want = tokens(asked);
    if want.is_empty() {
        return vec![];
    }
    let all: Vec<Piece> = kept
        .iter()
        .filter_map(|k| Some((k, k.text.as_deref()?)))
        .flat_map(|(k, t)| pieces(t).into_iter().map(move |p| (k, p)))
        .enumerate()
        .map(|(i, (k, p))| {
            // The file's name counts: "price quote" finds its every line.
            let t = tokens(&format!("{} {p}", k.name));
            (i, k, p, t)
        })
        .collect();
    let mut in_how_many: HashMap<&String, usize> = HashMap::new();
    for (_, _, _, t) in &all {
        for w in want.intersection(t) {
            *in_how_many.entry(w).or_default() += 1;
        }
    }
    let score = |t: &HashSet<String>| -> f64 {
        want.intersection(t)
            .map(|w| 1.0 + (all.len() as f64 / in_how_many[w] as f64).ln())
            .sum()
    };
    let mut best: Vec<(f64, &Piece)> = all
        .iter()
        .map(|x| (score(&x.3), x))
        .filter(|x| x.0 > 0.0)
        .collect();
    best.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.0.cmp(&b.1.0)));
    let mut size = 0;
    let mut chosen: Vec<_> = best
        .into_iter()
        .take(MAX_PASSAGES)
        .map(|x| x.1)
        .take_while(|x| {
            size += x.2.len();
            size <= MAX_PICKED
        })
        .collect();
    chosen.sort_by_key(|x| x.0);
    chosen
        .into_iter()
        .enumerate()
        .map(|(i, (_, k, p, _))| Passage {
            reference: format!("m{}", i + 1),
            name: k.name.clone(),
            text: p.clone(),
            path: k.path.clone(),
            topics: vec![],
        })
        .collect()
}

// ---------------------------------------------------------------- never whole

/// A file shorter than this may be said whole (an address, one price).
const SHORT: usize = 80;
/// A file shorter than this is a few facts: answered one by one, only the last of it stays back.
const FEW: usize = 200;
/// Copied in a row this long is a piece of the file, not an answer.
const MAX_RUN: usize = 300;
/// So many letters in a row count as copied: a Chinese one says about as much as two or three of
/// the alphabet's.
const RUN: usize = 6;
const RUN_ASCII: usize = 14;

/// The letters and digits of a text, without what is put in to number its pieces ("Part 3:",
/// 「2.」, 「(4)」), punctuation or space.
pub(super) fn letters(s: &str) -> Vec<char> {
    static R: std::sync::OnceLock<Option<regex::Regex>> = std::sync::OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(super::i18n::materials::PIECE_NUMBERS).ok());
    let s = match r {
        Some(r) => r.replace_all(s, " "),
        None => s.into(),
    };
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Which letters of a file were said: `all` is everything said, one after the other.
fn covered(file: &[char], all: &[char]) -> Vec<bool> {
    let runs = |n: usize| all.windows(n).collect::<HashSet<&[char]>>();
    let (few, many) = (runs(RUN), runs(RUN_ASCII));
    let mut out = vec![false; file.len()];
    for i in 0..file.len() {
        let ascii = file[i..].iter().take(RUN).all(char::is_ascii);
        let (n, set) = if ascii {
            (RUN_ASCII, &many)
        } else {
            (RUN, &few)
        };
        if file.get(i..i + n).is_some_and(|w| set.contains(w)) {
            out[i..i + n].fill(true);
        }
    }
    out
}

/// Whether a reply is mostly the file's own letters from where it was not said yet, in runs too
/// short for [`covered`]: looked at only once as much is out as may be (else the rest would go
/// three letters at a time, each too little to see).
fn more_of_it(file: &[char], out: &[bool], reply: &[char]) -> bool {
    let n = if reply.iter().all(char::is_ascii) {
        8
    } else {
        3
    };
    if reply.len() < n {
        return false;
    }
    let rest: HashSet<&[char]> = file
        .windows(n)
        .zip(out.windows(n))
        .filter(|(_, o)| o.iter().any(|x| !x))
        .map(|(w, _)| w)
        .collect();
    let mut of_it = vec![false; reply.len()];
    for (i, w) in reply.windows(n).enumerate() {
        if rest.contains(w) {
            of_it[i..i + n].fill(true);
        }
    }
    of_it.iter().filter(|x| **x).count() * 10 >= reply.len() * 6
}

/// Whether a reply would give away a file that is not "shareable". What the clone told this
/// person so far (`said`, oldest first) and the reply are read as one text, so that ten letters at
/// a time is the same as all at once; what counts is which different parts of the file are out, so
/// the same answer again adds nothing and always goes. Not more than half of a file then, nor
/// [`MAX_RUN`] letters of it in a row in one reply; of a few facts ([`FEW`]) nine tenths.
///
/// Only copying is seen: a translation, other words for the same, or something put between every
/// few letters is not (protocol-people 10.3 「C5a」 says so).
pub fn given_away(kept: &[Kept], list: &[Material], said: &[String], reply: &str) -> bool {
    let before: Vec<char> = said.iter().flat_map(|s| letters(s)).collect();
    let mut after = before.clone();
    let new = letters(reply);
    after.extend(&new);
    kept.iter()
        .filter(|k| !may_send(list, &k.path))
        .filter_map(|k| k.text.as_deref())
        .map(letters)
        .filter(|t| t.len() >= SHORT)
        .any(|t| {
            let count = |v: &[bool]| v.iter().filter(|x| **x).count();
            let out = covered(&t, &before);
            let (was, is) = (count(&out), count(&covered(&t, &after)));
            let most = if t.len() < FEW {
                t.len() * 9 / 10
            } else {
                t.len() / 2
            };
            if is <= was {
                let unseen = if new.iter().all(char::is_ascii) {
                    RUN_ASCII
                } else {
                    RUN
                };
                return was + unseen >= most && more_of_it(&t, &out, &new);
            }
            let row = covered(&t, &new)
                .split(|x| !x)
                .map(<[bool]>::len)
                .max()
                .unwrap_or(0);
            is > most || row > MAX_RUN
        })
}
