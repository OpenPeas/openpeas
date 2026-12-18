//! A phone's file longer than it said, the changes page's 20 000-line total, and `usage` listing at
//! most 200 tasks. The blob store is in memory, as in tests/inbox.rs.

use pocketpane_core::diffread::{self, MAX_FILE_LINES, MAX_TOTAL_LINES};
use pocketpane_core::inbox::{self, Blobs, Incoming, PART_SIZE};
use pocketpane_core::usage::{Ask, Tokens, Usage};
use pocketpane_crypto::seal_blob_part;
use pocketpane_protocol::sync::DiffFile;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

const BLOB: &str = "b_0123456789abcdef01234567";
const KEY: [u8; 32] = [7; 32];

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-lf-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Default)]
struct Store {
    parts: Mutex<HashMap<(String, u32), Vec<u8>>>,
    deleted: Mutex<Vec<String>>,
}

impl Blobs for Store {
    async fn part(&self, blob_id: &str, index: u32) -> Result<Option<Vec<u8>>, String> {
        Ok(self
            .parts
            .lock()
            .unwrap()
            .get(&(blob_id.into(), index))
            .cloned())
    }
    async fn delete(&self, blob_id: &str) {
        self.deleted.lock().unwrap().push(blob_id.into());
    }
}

fn sha(b: &[u8]) -> String {
    Sha256::digest(b)
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}

/// A file whose parts open to more than the size it said is `bad_hash`; nothing is kept and the
/// parts are deleted.
#[tokio::test]
async fn lf1_longer_than_said_is_bad_hash() {
    let t = Tmp::new("long");
    let said: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
    let mut longer = said.clone();
    longer.extend_from_slice(b"and then some more");
    let store = Store::default();
    store.parts.lock().unwrap().insert(
        (BLOB.into(), 0),
        seal_blob_part(&KEY, BLOB, 0, &longer).unwrap(),
    );
    let f = Incoming {
        blob_id: BLOB.into(),
        name: "a.bin".into(),
        size: said.len() as u64,
        parts: (said.len() as u64).div_ceil(PART_SIZE).max(1) as u32,
        sha256: sha(&said),
        key: KEY,
    };
    let r = inbox::receive(&store, &t.0, &f).await;
    assert_eq!(r.outcome, "bad_hash", "{:?}", r.message);
    let names: Vec<String> = std::fs::read_dir(t.0.join(".phone-inbox"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec![".gitignore".to_string()]);
    assert_eq!(*store.deleted.lock().unwrap(), vec![BLOB.to_string()]);
}

fn file(path: &str, lines: usize) -> DiffFile {
    let ls: Vec<_> = (0..lines)
        .map(|i| json!({ "op": "+", "text": format!("line {i}") }))
        .collect();
    serde_json::from_value(json!({ "path": path, "new": true, "add": lines, "del": 0,
        "hidden": false, "binary": false, "cut": false, "hunks": [{ "lines": ls }] }))
    .unwrap()
}

/// C23: all files together carry at most 20 000 lines; the files cut say `cut`, their counts stay
/// whole.
#[test]
fn lf2_all_files_together_at_most_20000_lines() {
    let mut files: Vec<DiffFile> = (0..15).map(|i| file(&format!("f{i}.txt"), 1_800)).collect();
    diffread::cap(&mut files);
    let total: usize = files
        .iter()
        .flat_map(|f| &f.hunks)
        .map(|h| h.lines.len())
        .sum();
    assert_eq!(total, MAX_TOTAL_LINES);
    assert!(
        files
            .iter()
            .all(|f| f.hunks.iter().map(|h| h.lines.len()).sum::<usize>() <= MAX_FILE_LINES)
    );
    let cut: Vec<&str> = files
        .iter()
        .filter(|f| f.cut)
        .map(|f| f.path.as_str())
        .collect();
    assert!(!cut.is_empty());
    assert!(!files[0].cut, "the first files are whole");
    assert!(files.iter().all(|f| f.add == 1_800), "counts stay whole");
}

/// `by_task` lists at most 200 tasks; the totals count them all.
#[test]
fn lf3_by_task_lists_at_most_200() {
    let now = 1_794_355_200_000 + 3_600_000;
    let mut u = Usage::new(now - 86_400_000, 0);
    for i in 0..210 {
        u.request(
            now - 60_000,
            "p",
            &format!("t{i:03}"),
            "claude-haiku-5-5",
            None,
            Tokens {
                input: 1000 + i,
                output: 10,
                cache_read: 0,
                cache_creation: 0,
            },
        );
    }
    let r = u.report(
        &Ask {
            range: "week".into(),
            task_id: None,
        },
        now,
        &|_: &str| None,
    );
    assert_eq!(r["by_task"].as_array().unwrap().len(), 200);
    assert_eq!(r["total"]["requests"], 210);
}
