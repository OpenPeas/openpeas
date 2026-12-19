//! The people samples (`docs/protocol/samples/people/`, protocol-people section 12), the Rust copy
//! of the check architecture-people section 16 asks for (S1 and M1 wrote the other two): every file
//! under it, recursively, is JSON; ids and times have their shapes; a message's `type` goes with its
//! file name; every file the protocol names is there and every file is named. And the two
//! `people.keys.*` messages of protocol-sync go both ways exactly as their samples.

use pocketpane_protocol::sync::*;
use serde_json::Value;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/protocol/samples/people")
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            walk(&p, out);
        } else if p.extension().is_some_and(|x| x == "json") {
            out.push(p);
        }
    }
}

/// Every sample, as its path under the samples' root with `/`.
fn files() -> Vec<String> {
    let mut v = vec![];
    walk(&root(), &mut v);
    let mut names: Vec<String> = v
        .iter()
        .map(|p| {
            p.strip_prefix(root())
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        })
        .collect();
    names.sort();
    names
}

fn read(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(root().join(name)).unwrap())
        .unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn is_hex24(s: &str) -> bool {
    s.len() == 24
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn id_ok(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix).is_some_and(is_hex24)
}

/// `YYYY-MM-DDTHH:MM:SS(.sss)?(Z|±HH:MM)`.
fn iso_ok(s: &str) -> bool {
    let b = s.as_bytes();
    let digits =
        |r: std::ops::Range<usize>| b.get(r).is_some_and(|x| x.iter().all(u8::is_ascii_digit));
    if b.len() < 20
        || !digits(0..4)
        || b[4] != b'-'
        || !digits(5..7)
        || b[7] != b'-'
        || !digits(8..10)
        || b[10] != b'T'
        || !digits(11..13)
        || b[13] != b':'
        || !digits(14..16)
        || b[16] != b':'
        || !digits(17..19)
    {
        return false;
    }
    let mut rest = &s[19..];
    if let Some(r) = rest.strip_prefix('.') {
        let n = r.bytes().take_while(u8::is_ascii_digit).count();
        if !(1..=3).contains(&n) {
            return false;
        }
        rest = &r[n..];
    }
    rest == "Z"
        || (rest.len() == 6
            && (rest.starts_with('+') || rest.starts_with('-'))
            && rest.as_bytes()[3] == b':')
}

fn placeholder(s: &str) -> bool {
    ["base64", "hex", "…", "(", "（"]
        .iter()
        .any(|p| s.starts_with(p))
        || s.contains('…')
}

fn ends_with_word(k: &str, word: &str) -> bool {
    k == word || k.ends_with(&format!("_{word}"))
}

fn bad_fields(v: &Value, path: &str, in_fold: bool, out: &mut Vec<String>) {
    match v {
        Value::Array(a) => {
            for (i, x) in a.iter().enumerate() {
                bad_fields(x, &format!("{path}[{i}]"), in_fold, out);
            }
        }
        Value::Object(m) => {
            for (k, x) in m {
                let p = format!("{path}.{k}");
                if let Value::String(s) = x
                    && !placeholder(s)
                {
                    let device_key = ends_with_word(k, "device")
                        || ends_with_word(k, "device_id")
                        || k == "from_device"
                        || k == "to_device";
                    if device_key && s != "svc:web" && !id_ok(s, "d_") {
                        out.push(format!("{p} device id {s}"));
                    }
                    let account_key = ends_with_word(k, "account")
                        || ends_with_word(k, "account_id")
                        || k == "target_account";
                    if account_key && !id_ok(s, "a_") {
                        out.push(format!("{p} account id {s}"));
                    }
                    if k.ends_with("_at") && !iso_ok(s) {
                        out.push(format!("{p} time {s}"));
                    }
                }
                if k.ends_with("_ms") && !x.is_null() {
                    let ok = x.as_u64().is_some_and(|n| n > 1_500_000_000_000 || in_fold);
                    if !ok {
                        out.push(format!("{p} ms {x}"));
                    }
                }
                bad_fields(x, &p, in_fold, out);
            }
        }
        _ => {}
    }
}

#[test]
fn every_sample_is_json_with_ids_and_times_in_shape() {
    let files = files();
    assert!(files.len() > 50, "only {} samples", files.len());
    let mut bad = vec![];
    for f in &files {
        bad_fields(&read(f), f, f.starts_with("fold/"), &mut bad);
    }
    assert_eq!(bad, Vec::<String>::new());
}

#[test]
fn a_messages_type_goes_with_its_file_name() {
    let mut bad = vec![];
    for f in files().iter().filter(|f| !f.contains('/')) {
        let base = f.trim_end_matches(".json");
        if base.starts_with("web.") {
            continue;
        }
        let v = read(f);
        let Some(t) = v["type"].as_str().or(v["body"]["type"].as_str()) else {
            continue;
        };
        if !(base == t || base.starts_with(&format!("{t}.")) || t.starts_with(&format!("{base}.")))
        {
            bad.push(format!("{f}: type {t}"));
        }
    }
    assert_eq!(bad, Vec::<String>::new());
}

#[test]
fn every_named_sample_is_there_and_every_sample_is_named() {
    // The full protocol document is internal; the public repository has the samples without it. In the
    // internal repository (scripts/ci-local.sh sets COUCHSHIP_INTERNAL) a missing document is an error.
    let doc = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/protocol-people.md");
    if !doc.exists() && std::env::var_os("COUCHSHIP_INTERNAL").is_none() {
        eprintln!("skipped: docs/protocol-people.md is not in this repository");
        return;
    }
    let protocol = std::fs::read_to_string(doc).unwrap();
    // Names in back quotes ending in .json, relative to the samples' root.
    let mut named = std::collections::BTreeSet::new();
    for part in protocol.split('`').skip(1).step_by(2) {
        if part.ends_with(".json")
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
        {
            named.insert(
                part.trim_start_matches("docs/protocol/samples/people/")
                    .to_string(),
            );
        }
    }
    let files = files();
    let missing: Vec<_> = named
        .iter()
        .filter(|n| !files.contains(n) && !n.contains("vectors/") && !n.starts_with("docs/"))
        .collect();
    assert!(missing.is_empty(), "named but missing: {missing:?}");
    let unnamed: Vec<_> = files
        .iter()
        .filter(|f| !named.contains(*f) && !named.contains(f.rsplit('/').next().unwrap()))
        .collect();
    assert!(unnamed.is_empty(), "there but not named: {unnamed:?}");
}

/// What the sample says without the header.
fn body_of(v: &Value) -> Value {
    let mut b = v.clone();
    for k in ["type", "schema", "device_id", "created_at"] {
        b.as_object_mut().unwrap().remove(k);
    }
    b
}

#[test]
fn people_keys_go_both_ways_as_the_samples() {
    // From the phone: read.
    let req = read("sync/people.keys.request.json");
    match FromPhone::read(req.clone()).unwrap() {
        FromPhone::PeopleKeysRequest { box_pub, sign_pub } => {
            assert_eq!(box_pub, req["box_pub"]);
            assert_eq!(sign_pub, req["sign_pub"]);
        }
        other => panic!("{other:?}"),
    }
    let share = read("sync/people.keys.share.json");
    let FromPhone::PeopleKeysShare(s) = FromPhone::read(share.clone()).unwrap() else {
        panic!("not a share");
    };
    assert_eq!(serde_json::to_value(&s).unwrap(), body_of(&share));
    // A private key never shows in a log line.
    assert!(!format!("{s:?}").contains(share["profile_key"].as_str().unwrap()));
    // To the phone: written exactly as the samples, header included.
    let h = |v: &Value| {
        (
            v["device_id"].as_str().unwrap().to_string(),
            v["created_at"].as_str().unwrap().to_string(),
        )
    };
    let (d, at) = h(&req);
    let m = ToPhone::PeopleKeysRequest {
        box_pub: req["box_pub"].as_str().unwrap().into(),
        sign_pub: req["sign_pub"].as_str().unwrap().into(),
    };
    assert_eq!(m.to_json(&d, &at), req);
    let (d, at) = h(&share);
    assert_eq!(ToPhone::PeopleKeysShare(s).to_json(&d, &at), share);
}

#[test]
fn a_share_missing_a_key_is_refused() {
    let mut share = read("sync/people.keys.share.json");
    share.as_object_mut().unwrap().remove("claim_key");
    assert_eq!(
        FromPhone::read(share),
        Err(ReadError::BadField("claim_key".into()))
    );
}
