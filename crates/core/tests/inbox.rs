//! C23: files the phone sends, `task.file` → fetch the parts, open, check, save in `.phone-inbox/`,
//! `task.file.result`, tell the window. The account service is a stand-in in memory; the parts are
//! sealed the way the phone seals them (checked against a fixed vector made outside Rust).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_core::engine::*;
use pocketpane_core::inbox::{self, Blobs, Incoming, PART_SIZE};
use pocketpane_crypto::{
    Head, Me, Peer, open_blob_part, open_json, parse_envelope, seal, seal_blob_part,
};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const BLOB: &str = "b_0123456789abcdef01234567";
const KEY: [u8; 32] = [7; 32];

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-inbox-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The account service in memory: parts by (blob, index), what was deleted, and whether it
/// can be reached.
#[derive(Default)]
struct Store {
    parts: Mutex<HashMap<(String, u32), Vec<u8>>>,
    deleted: Mutex<Vec<String>>,
    fetched: Mutex<u32>,
    down: bool,
}

impl Blobs for Store {
    async fn part(&self, blob_id: &str, index: u32) -> Result<Option<Vec<u8>>, String> {
        if self.down {
            return Err("unreachable".into());
        }
        *self.fetched.lock().unwrap() += 1;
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

/// Seals `data` the way the phone does and puts the parts in a store.
fn upload(data: &[u8], name: &str) -> (Store, Incoming) {
    let store = Store::default();
    let n = (data.len() as u64).div_ceil(PART_SIZE).max(1) as u32;
    for i in 0..n {
        let a = (u64::from(i) * PART_SIZE) as usize;
        let b = (a + PART_SIZE as usize).min(data.len());
        let sealed = seal_blob_part(&KEY, BLOB, i, &data[a..b]).unwrap();
        store.parts.lock().unwrap().insert((BLOB.into(), i), sealed);
    }
    let f = Incoming {
        blob_id: BLOB.into(),
        name: name.into(),
        size: data.len() as u64,
        parts: n,
        sha256: sha(data),
        key: KEY,
    };
    (store, f)
}

fn data(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i % 251) as u8).collect()
}

#[test]
fn opens_parts_sealed_outside_rust() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/vectors/blob-part-v1.json"
    );
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    // The vector's key: the 32 bytes 0, 1, 2, ..., 31.
    let key: [u8; 32] = std::array::from_fn(|i| i as u8);
    let blob = v["blob_id"].as_str().unwrap();
    let mut whole = vec![];
    for p in v["parts"].as_array().unwrap() {
        let i = p["index"].as_u64().unwrap() as u32;
        let sealed = STANDARD.decode(p["sealed_b64"].as_str().unwrap()).unwrap();
        let plain = open_blob_part(&key, blob, i, &sealed).unwrap();
        assert_eq!(
            plain,
            STANDARD.decode(p["plain_b64"].as_str().unwrap()).unwrap()
        );
        assert!(
            open_blob_part(&key, blob, i + 1, &sealed).is_err(),
            "another place fails"
        );
        assert!(open_blob_part(&key, "b_ffffffffffffffffffffffff", i, &sealed).is_err());
        whole.extend(plain);
    }
    assert_eq!(sha(&whole), v["sha256"].as_str().unwrap());
}

#[tokio::test]
async fn a_three_part_file_is_saved_in_the_inbox() {
    let t = Tmp::new("ok");
    let d = data(PART_SIZE as usize * 2 + 10);
    let (store, f) = upload(&d, "shot.png");
    let r = inbox::receive(&store, &t.0, &f).await;
    assert_eq!(r.outcome, "saved", "{r:?}");
    assert_eq!(r.path.as_deref(), Some(".phone-inbox/shot.png"));
    assert_eq!(std::fs::read(t.0.join(".phone-inbox/shot.png")).unwrap(), d);
    assert_eq!(
        std::fs::read_to_string(t.0.join(".phone-inbox/.gitignore")).unwrap(),
        "*\n"
    );
    assert_eq!(*store.deleted.lock().unwrap(), vec![BLOB.to_string()]);
    let left: Vec<_> = std::fs::read_dir(t.0.join(".phone-inbox"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".part"))
        .collect();
    assert!(left.is_empty(), "no half file left: {left:?}");

    // The same name again does not overwrite.
    let (store2, f2) = upload(b"second", "shot.png");
    let r2 = inbox::receive(&store2, &t.0, &f2).await;
    assert_eq!(r2.path.as_deref(), Some(".phone-inbox/shot (2).png"));
    assert_eq!(std::fs::read(t.0.join(".phone-inbox/shot.png")).unwrap(), d);
}

#[tokio::test]
async fn changed_swapped_or_missing_parts_are_caught() {
    let t = Tmp::new("bad");
    let d = data(PART_SIZE as usize + 5);

    let (store, f) = upload(&d, "a.bin");
    store
        .parts
        .lock()
        .unwrap()
        .get_mut(&(BLOB.into(), 1))
        .unwrap()[20] ^= 1;
    assert_eq!(inbox::receive(&store, &t.0, &f).await.outcome, "bad_hash");

    let (store, f) = upload(&d, "a.bin");
    {
        let mut p = store.parts.lock().unwrap();
        let a = p.remove(&(BLOB.into(), 0)).unwrap();
        let b = p.remove(&(BLOB.into(), 1)).unwrap();
        p.insert((BLOB.into(), 0), b);
        p.insert((BLOB.into(), 1), a);
    }
    assert_eq!(
        inbox::receive(&store, &t.0, &f).await.outcome,
        "bad_hash",
        "swapped"
    );

    let (store, f) = upload(&d, "a.bin");
    store.parts.lock().unwrap().remove(&(BLOB.into(), 1));
    let r = inbox::receive(&store, &t.0, &f).await;
    assert_eq!(r.outcome, "missing_part");
    assert_eq!(r.message.as_deref(), Some("part 2"));

    let (store, mut f) = upload(&d, "a.bin");
    f.sha256 = sha(b"something else");
    assert_eq!(inbox::receive(&store, &t.0, &f).await.outcome, "bad_hash");

    let names: Vec<String> = std::fs::read_dir(t.0.join(".phone-inbox"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec![".gitignore".to_string()], "nothing bad is kept");
}

#[tokio::test]
async fn too_large_is_refused_without_fetching() {
    let t = Tmp::new("big");
    let store = Store::default();
    let f = Incoming {
        blob_id: BLOB.into(),
        name: "huge.mov".into(),
        size: 100 * 1024 * 1024 + 1,
        parts: 101,
        sha256: "0".repeat(64),
        key: KEY,
    };
    let r = inbox::receive(&store, &t.0, &f).await;
    assert_eq!(r.outcome, "too_large");
    assert_eq!(*store.fetched.lock().unwrap(), 0);
    assert_eq!(*store.deleted.lock().unwrap(), vec![BLOB.to_string()]);
}

#[tokio::test]
async fn names_and_links_cannot_leave_the_inbox() {
    let t = Tmp::new("names");
    let (store, f) = upload(b"#!/bin/sh\n", "../../evil.sh");
    let r = inbox::receive(&store, &t.0, &f).await;
    assert_eq!(r.path.as_deref(), Some(".phone-inbox/evil.sh"));
    assert!(!t.0.parent().unwrap().join("evil.sh").exists());

    // An inbox that is a link to somewhere else is not used.
    let p2 = Tmp::new("project");
    let outside = Tmp::new("outside");
    std::os::unix::fs::symlink(&outside.0, p2.0.join(".phone-inbox")).unwrap();
    let (store, f) = upload(b"x", "x.txt");
    let r = inbox::receive(&store, &p2.0, &f).await;
    assert_eq!(r.outcome, "failed");
    assert_eq!(std::fs::read_dir(&outside.0).unwrap().count(), 0);
}

#[tokio::test]
async fn an_unreachable_service_keeps_the_parts() {
    let t = Tmp::new("down");
    let (mut store, f) = upload(b"x", "x.txt");
    store.down = true;
    let r = inbox::receive(&store, &t.0, &f).await;
    assert_eq!(r.outcome, "failed");
    assert!(
        store.deleted.lock().unwrap().is_empty(),
        "try again later; they expire anyway"
    );
}

// ---------- engine ----------

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
}

fn world() -> World {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    World {
        core,
        phone,
        pc_pub,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.clone(),
                sent_at: now,
                expires_at: now + 86_400_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    fn got(&mut self, kind: &str) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .filter(|v| v["type"] == kind)
            .collect()
    }
    fn hello(&mut self, window: &str, cwd: &Path) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.8".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: cwd.to_string_lossy().into_owned(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            T0,
        );
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
}

fn file_msg(task: &str, f: &Incoming) -> Value {
    json!({
        "type": "task.file", "task_id": task, "blob_id": f.blob_id, "name": f.name, "size": f.size,
        "mime": "image/png", "parts": f.parts, "sha256": f.sha256, "key": STANDARD.encode(f.key), "kind": "image",
    })
}

#[tokio::test]
async fn the_phone_sends_a_file_and_the_window_is_told() {
    let t = Tmp::new("engine");
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.core.take_out();
    let d = data(3000);
    let (store, f) = upload(&d, "shot.png");
    let msg = w.send(file_msg(&task, &f), T0 + 1000);
    assert!(w.got("task.file.result").is_empty(), "fetched off the step");

    let jobs = w.core.take_jobs();
    let Job::File(job) = &jobs[0] else {
        panic!("{jobs:?}")
    };
    assert_eq!(job.dir, t.0);
    assert_eq!(job.incoming, f);
    let r = inbox::receive(&store, &job.dir, &job.incoming).await;
    w.core.file_received(job, r, T0 + 1200);
    // “the computer has it” only once the window took it.
    assert!(w.got("task.file.result").is_empty());

    let cmd = w
        .core
        .next("s1", "i1", T0 + 1300)
        .unwrap()
        .expect("a say for the window");
    let CmdKind::Say { text } = cmd.kind.clone() else {
        panic!("{:?}", cmd.kind)
    };
    assert!(text.contains(".phone-inbox/shot.png"), "{text}");
    assert!(text.contains("image/png"), "{text}");
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 1400,
    );
    let res = w.got("task.file.result");
    assert_eq!(res.len(), 1);
    assert_eq!(res[0]["req_msg_id"], json!(msg));
    assert_eq!(res[0]["outcome"], "saved");
    assert_eq!(res[0]["path"], ".phone-inbox/shot.png");
    // In the conversation: the file (and the picture), when the phone sent it; the English said to
    // the window is there for Claude only, the pages show the picture.
    let m = w.core.task_detail(&task).messages.unwrap().pop().unwrap();
    let m = serde_json::to_value(&m).unwrap();
    assert_eq!(
        m["file"],
        json!({"name": "shot.png", "mime": "image/png", "size": 3000})
    );
    assert_eq!(m["images"][0]["id"], json!(image_id_for(&msg)));
    assert_eq!(m["sent_at"], json!(pocketpane_ledger::iso(T0 + 1000)));
    assert_eq!(m["at"], json!(pocketpane_ledger::iso(T0 + 1400)));
    assert!(pocketpane_protocol::sync::image_id_ok(&image_id_for(&msg)));
}

/// The window at work takes it when its turn ends: `queued` at once, `saved` once it took it; a
/// window that cannot take it: `not_handed`, said why.
#[test]
fn a_file_for_a_window_at_work_waits_for_its_turn_to_end() {
    let t = Tmp::new("engine-busy");
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq: 1,
                    at: T0 + 1,
                    kind: EventKind::TurnStart {
                        turn_id: Some("u1".into()),
                        agent: None,
                    },
                }],
            },
            T0 + 1,
        )
        .unwrap();
    w.core.take_out();
    let (_, f) = upload(&data(10), "a.png");
    let msg = w.send(file_msg(&task, &f), T0 + 10);
    let jobs = w.core.take_jobs();
    let Job::File(job) = &jobs[0] else {
        panic!("{jobs:?}")
    };
    let saved = |p: &str| inbox::Received {
        outcome: "saved",
        path: Some(p.into()),
        message: None,
        frames: vec![],
    };
    w.core
        .file_received(job, saved(".phone-inbox/a.png"), T0 + 20);
    let res = w.got("task.file.result");
    assert_eq!(res.len(), 1);
    assert_eq!(
        (res[0]["req_msg_id"].clone(), res[0]["outcome"].clone()),
        (json!(msg), json!("queued"))
    );
    let cmd = w.core.next("s1", "i1", T0 + 30).unwrap().unwrap();
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "window_stopped".into(),
            message: Some("stopped".into()),
        },
        T0 + 40,
    );
    let res = w.got("task.file.result");
    assert_eq!(res[0]["outcome"], "not_handed");
    assert!(res[0]["message"].as_str().is_some());
}
#[test]
fn a_bad_key_or_too_large_answers_at_once() {
    let t = Tmp::new("engine2");
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.core.take_out();
    let (_, f) = upload(b"x", "x.txt");
    let mut m = file_msg(&task, &f);
    m["key"] = json!("bm90IDMyIGJ5dGVz");
    w.send(m, T0);
    assert_eq!(w.got("task.file.result")[0]["outcome"], "failed");

    let mut m = file_msg(&task, &f);
    m["size"] = json!(100u64 * 1024 * 1024 + 1);
    m["parts"] = json!(101);
    w.send(m, T0 + 1);
    assert_eq!(w.got("task.file.result")[0]["outcome"], "too_large");
    assert!(w.core.take_jobs().is_empty());

    w.send(file_msg("t_nope", &f), T0 + 2);
    assert_eq!(w.got("task.file.result")[0]["outcome"], "failed");
}

/// B10 (receiving files): a video from the phone also gets 4 frames from the app's own media tool (the
/// system's AVFoundation, nothing to install), put next to it in the inbox; the window is told
/// about them. A tool that fails leaves just the video.
#[test]
fn a_video_gets_four_frames_and_the_window_hears_of_them() {
    let dir = std::env::temp_dir().join(format!("pp-frames-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let inbox = dir.join(".phone-inbox");
    std::fs::create_dir_all(&inbox).unwrap();
    std::fs::write(inbox.join("clip.mov"), b"mov").unwrap();
    let tool = dir.join("media.sh");
    std::fs::write(&tool, "#!/bin/sh\n[ \"$1\" = frames ] || exit 2\nmkdir -p \"$3\"\nfor i in 1 2 3 4; do echo x > \"$3/$i.jpg\"; done\n").unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
    let frames = pocketpane_core::inbox::video_frames_with(&tool, &dir, ".phone-inbox/clip.mov");
    assert_eq!(
        frames,
        [
            ".phone-inbox/clip-frames/1.jpg",
            ".phone-inbox/clip-frames/2.jpg",
            ".phone-inbox/clip-frames/3.jpg",
            ".phone-inbox/clip-frames/4.jpg"
        ]
    );
    let text = pocketpane_core::inbox::tell_window_frames(
        ".phone-inbox/clip.mov",
        "video/quicktime",
        3,
        &frames,
    );
    assert!(
        text.contains(".phone-inbox/clip-frames/1.jpg") && text.contains("4 frames"),
        "{text}"
    );
    // A tool that fails: no frames, the plain message.
    let bad = dir.join("bad.sh");
    std::fs::write(&bad, "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::set_permissions(&bad, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(
        pocketpane_core::inbox::video_frames_with(&bad, &dir, ".phone-inbox/clip.mov").is_empty()
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_media_tool_is_found_by_its_new_name_then_the_old() {
    let dir = std::env::temp_dir().join(format!("cs-media-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(inbox::media_tool_in(&dir), None);
    std::fs::write(dir.join("pocketpane-media"), "").unwrap();
    assert_eq!(
        inbox::media_tool_in(&dir),
        Some(dir.join("pocketpane-media"))
    );
    std::fs::write(dir.join("couchship-media"), "").unwrap();
    assert_eq!(
        inbox::media_tool_in(&dir),
        Some(dir.join("couchship-media"))
    );
    let _ = std::fs::remove_dir_all(&dir);
}
