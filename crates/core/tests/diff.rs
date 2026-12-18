//! C23: a task's changes for the changes page, `task.diff.request` → `task.diff`. Reading git runs
//! on a real temporary repository; the engine part runs with real envelopes and a fake clock.

use pocketpane_core::diffread::{self, MAX_FILE_LINES};
use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::DiffFile;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

/// A fresh temporary folder (removed when dropped).
struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-diff-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let ok = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .output()
        .unwrap()
        .status
        .success();
    assert!(ok, "git {args:?}");
}

fn write(dir: &Path, path: &str, text: &str) {
    let p = dir.join(path);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

fn file<'a>(files: &'a [DiffFile], path: &str) -> &'a DiffFile {
    files.iter().find(|f| f.path == path).unwrap_or_else(|| {
        panic!(
            "{path} not in {:?}",
            files.iter().map(|f| &f.path).collect::<Vec<_>>()
        )
    })
}

fn all_text(files: &[DiffFile]) -> String {
    files
        .iter()
        .flat_map(|f| {
            f.hunks
                .iter()
                .flat_map(|h| h.lines.iter().map(|l| l.text.clone()))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// A repository with one commit: a source file, a tracked `.env`, a picture.
fn repo() -> Tmp {
    let t = Tmp::new("repo");
    git(&t.0, &["init", "-q"]);
    write(&t.0, "src/outbox.ts", "a\nb\nc\nd\ne\n");
    write(&t.0, ".env", "TOKEN=old-secret\n");
    std::fs::write(t.0.join("logo.png"), [0x89, b'P', b'N', b'G', 0, 0, 1, 2]).unwrap();
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "one"]);
    t
}

#[test]
fn changed_staged_and_new_files_are_listed() {
    let t = repo();
    write(&t.0, "src/outbox.ts", "a\nB\nc\nd\ne\nf\n");
    write(&t.0, "src/staged.ts", "x\ny\n");
    git(&t.0, &["add", "src/staged.ts"]);
    write(&t.0, "notes/new.md", "one\ntwo\nthree\n");
    let files = diffread::read(&t.0).unwrap();

    let o = file(&files, "src/outbox.ts");
    assert_eq!((o.add, o.del, o.new, o.hidden), (2, 1, false, false));
    let ops: Vec<(String, String)> = o.hunks[0]
        .lines
        .iter()
        .map(|l| (l.op.clone(), l.text.clone()))
        .collect();
    assert!(ops.contains(&("-".into(), "b".into())));
    assert!(ops.contains(&("+".into(), "B".into())));
    assert!(ops.contains(&(" ".into(), "a".into())));

    let s = file(&files, "src/staged.ts");
    assert_eq!((s.add, s.new), (2, true), "staged new file counts as new");
    let n = file(&files, "notes/new.md");
    assert_eq!(
        (n.add, n.del, n.new),
        (3, 0, true),
        "untracked file is listed (measured)"
    );
    assert_eq!(n.hunks[0].lines.len(), 3);
}

#[test]
fn secrets_show_only_their_name() {
    let t = repo();
    write(&t.0, ".env", "TOKEN=new-secret\n");
    write(
        &t.0,
        "config/prod.pem",
        "-----BEGIN PRIVATE KEY-----\nabc\n",
    );
    write(&t.0, "app/.env.local", "PASSWORD=hunter2\n");
    let files = diffread::read(&t.0).unwrap();
    for p in [".env", "config/prod.pem", "app/.env.local"] {
        let f = file(&files, p);
        assert!(f.hidden, "{p} hidden");
        assert!(f.hunks.is_empty(), "{p} has no lines");
    }
    let text = all_text(&files) + &serde_json::to_string(&files).unwrap();
    for secret in ["secret", "PRIVATE KEY", "hunter2"] {
        assert!(!text.contains(secret), "{secret} leaked");
    }
}

#[test]
fn binary_and_links_out_of_the_project_have_no_contents() {
    let t = repo();
    std::fs::write(t.0.join("logo.png"), [0x89, b'P', b'N', b'G', 0, 9, 9, 9]).unwrap();
    std::fs::write(t.0.join("blob.bin"), [1u8, 0, 2, 0, 3]).unwrap();
    let outside = Tmp::new("outside");
    write(&outside.0, "private.txt", "outside-the-project\n");
    std::os::unix::fs::symlink(outside.0.join("private.txt"), t.0.join("peek.txt")).unwrap();
    let files = diffread::read(&t.0).unwrap();

    let logo = file(&files, "logo.png");
    assert!(logo.binary && logo.hunks.is_empty());
    let blob = file(&files, "blob.bin");
    assert!(blob.binary && blob.hunks.is_empty() && blob.new);
    let link = file(&files, "peek.txt");
    assert!(link.new);
    assert!(
        !all_text(&files).contains("outside-the-project"),
        "a link never shows what it points to"
    );
}

#[test]
fn long_files_are_cut_but_counted_whole() {
    let t = repo();
    let long: String = (0..MAX_FILE_LINES + 500)
        .map(|i| format!("line {i}\n"))
        .collect();
    write(&t.0, "big.txt", &long);
    let files = diffread::read(&t.0).unwrap();
    let b = file(&files, "big.txt");
    assert!(b.cut);
    assert_eq!(b.add as usize, MAX_FILE_LINES + 500);
    let shown: usize = b.hunks.iter().map(|h| h.lines.len()).sum();
    assert_eq!(shown, MAX_FILE_LINES);
}

#[test]
fn no_commit_yet_and_not_a_repository() {
    let t = Tmp::new("fresh");
    git(&t.0, &["init", "-q"]);
    write(&t.0, "a.txt", "hi\n");
    write(&t.0, "b.txt", "staged\n");
    git(&t.0, &["add", "b.txt"]);
    let files = diffread::read(&t.0).unwrap();
    assert_eq!(file(&files, "a.txt").add, 1);
    assert!(file(&files, "b.txt").new);

    let plain = Tmp::new("plain");
    assert_eq!(diffread::read(&plain.0).unwrap_err(), "not_git");
}

#[test]
fn a_file_name_git_quotes_comes_back_as_itself() {
    let t = repo();
    write(&t.0, "docs/change notes.md", "a new line\n");
    git(&t.0, &["add", "-A"]);
    let files = diffread::read(&t.0).unwrap();
    assert_eq!(file(&files, "docs/change notes.md").add, 1);
}

// ---------- engine: the phone asks, the computer answers ----------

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
    fn send(&mut self, body: Value, now: u64) {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id,
                sent_at: now,
                expires_at: now + 60_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
    }
    fn got(&mut self) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| {
                let e = parse_envelope(&p.payload).unwrap();
                open_json(&self.phone, &pc, &e).unwrap()
            })
            .collect()
    }
    fn hello(&mut self, window: &str, cwd: &str) {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: cwd.into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            T0,
        );
    }
    fn task_of(&self, window: &str) -> String {
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
    fn diffs(&mut self) -> Vec<Value> {
        self.got()
            .into_iter()
            .filter(|v| v["type"] == "task.diff")
            .collect()
    }
}

#[test]
fn the_phone_asks_and_gets_the_task_folders_changes() {
    let t = repo();
    let mut w = world();
    w.hello("s1", &t.0.to_string_lossy());
    let task = w.task_of("s1");
    w.got();
    // Changed once its window is open: its own (one changed before is the folder's).
    write(&t.0, "src/outbox.ts", "a\nB\nc\nd\ne\n");

    w.send(
        json!({ "type": "task.diff.request", "task_id": task }),
        T0 + 1000,
    );
    assert!(w.diffs().is_empty(), "read off the step, not inside it");
    let jobs = w.core.take_jobs();
    assert_eq!(jobs.len(), 1);
    let Job::Diff(job) = &jobs[0] else {
        panic!("{jobs:?}")
    };
    assert_eq!(job.dir, t.0, "the window's folder");
    assert_eq!(job.task_id, task);

    w.core
        .diff_read(job, diffread::read_counted(&job.dir), T0 + 1100);
    let d = w.diffs();
    assert_eq!(d.len(), 1);
    assert_eq!(d[0]["task_id"], json!(task));
    assert!(d[0].get("error").is_none());
    let files = d[0]["files"].as_array().unwrap();
    let o = files.iter().find(|f| f["path"] == "src/outbox.ts").unwrap();
    assert_eq!((o["add"].as_u64(), o["del"].as_u64()), (Some(1), Some(1)));
    assert!(o.get("new").is_none(), "false flags are left out");
}

#[test]
fn unknown_task_and_folders_outside_git_say_why() {
    let mut w = world();
    w.send(
        json!({ "type": "task.diff.request", "task_id": "t_nope" }),
        T0,
    );
    let d = w.diffs();
    assert_eq!(d[0]["error"], json!("no_folder"));
    assert_eq!(d[0]["files"], json!([]));

    let plain = Tmp::new("plain2");
    w.hello("s2", &plain.0.to_string_lossy());
    let task = w.task_of("s2");
    w.got();
    w.send(
        json!({ "type": "task.diff.request", "task_id": task }),
        T0 + 10,
    );
    let jobs = w.core.take_jobs();
    let Job::Diff(job) = &jobs[0] else {
        panic!("{jobs:?}")
    };
    w.core
        .diff_read(job, diffread::read_counted(&job.dir), T0 + 20);
    assert_eq!(w.diffs()[0]["error"], json!("not_git"));
}

#[test]
fn d_many_new_files_are_listed_up_to_200_and_the_rest_counted() {
    // A build folder git did not ignore listed 5 138 new files, 10 MB, read whole on every look at
    // the task and drawn all at once (the Mac at 1 GB).
    let t = repo();
    for i in 0..250 {
        write(&t.0, &format!("output/build/file-{i}.txt"), "x\n");
    }
    let (files, more) = diffread::read_counted(&t.0).unwrap();
    assert_eq!(files.len(), diffread::MAX_FILES);
    assert_eq!(more, 50);
    assert_eq!(diffread::read(&t.0).unwrap().len(), diffread::MAX_FILES);
}

/// "How many files changed" is one number everywhere. The two ways the core counts a folder's changes —
/// `git status` for the task's card (`gitstate::dirty`) and the changes list
/// (`diffread::read_counted`, listed plus left out) — give the same number for the same folder: a
/// new folder counts each file in it, an ignored file counts nowhere, a staged rename is one, a
/// file moved without telling git is two (gone, and a new one), past 200 they are counted all the
/// same.
#[test]
fn the_card_and_the_changes_list_count_the_same_files() {
    let t = repo();
    write(&t.0, ".gitignore", "*.log\n");
    write(&t.0, "keep.txt", "one\ntwo\nthree\nfour\nfive\n");
    write(&t.0, "old.txt", "alpha\nbeta\ngamma\ndelta\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "two"]);

    write(&t.0, "src/outbox.ts", "a\nB\nc\nd\ne\n"); // changed: 1
    std::fs::remove_file(t.0.join("logo.png")).unwrap(); // deleted: 1
    git(&t.0, &["mv", "keep.txt", "moved.txt"]); // staged rename: 1
    std::fs::rename(t.0.join("old.txt"), t.0.join("new.txt")).unwrap(); // moved, git not told: 2
    for i in 0..230 {
        write(&t.0, &format!("gen/out/part-{i}.txt"), "x\n"); // a whole new folder: 230
    }
    write(&t.0, "build.log", "ignored\n"); // ignored: 0

    let card = pocketpane_core::gitstate::dirty(&t.0).len();
    let (files, more) = diffread::read_counted(&t.0).unwrap();
    assert_eq!(files.len(), diffread::MAX_FILES, "the list stops at 200");
    assert_eq!(card, 235);
    assert_eq!(
        files.len() + more as usize,
        card,
        "listed plus left out = the card's count"
    );
    assert!(!files.iter().any(|f| f.path == "build.log"));
}

impl World {
    /// Reads every task's branch, as the core does on its own.
    fn read_git(&mut self, now: u64) {
        self.core.poll_git(now);
        for j in self.core.take_jobs() {
            if let Job::Git(g) = j {
                let r = pocketpane_core::gitstate::read_task(
                    &g.dir,
                    g.root.as_deref(),
                    g.want.as_deref(),
                    g.tip.as_deref(),
                );
                self.core.git_read(&g, r, now);
            }
        }
    }
}

/// A task opened in a folder someone left changes in counts only its own on its card; the changes
/// page lists the same ones, not those left before.
#[test]
fn the_changes_page_leaves_out_what_the_folder_had_before_as_the_card_does() {
    let t = repo();
    write(&t.0, "left.txt", "someone else's\n");
    let mut w = world();
    w.hello("s1", &t.0.to_string_lossy());
    let task = w.task_of("s1");
    w.read_git(T0 + 1000);
    write(&t.0, "mine.txt", "new\n");
    write(&t.0, "src/outbox.ts", "a\nB\nc\nd\ne\n");
    w.read_git(T0 + 400_000);
    let card = w.core.ledger().task(&task).unwrap().git.uncommitted;
    assert_eq!(card, Some(2), "its two, not the one left before");
    w.got();

    w.send(
        json!({ "type": "task.diff.request", "task_id": task }),
        T0 + 401_000,
    );
    let jobs = w.core.take_jobs();
    let job = jobs
        .iter()
        .find_map(|j| match j {
            Job::Diff(d) => Some(d),
            _ => None,
        })
        .unwrap();
    w.core
        .diff_read(job, diffread::read_counted(&job.dir), T0 + 401_100);
    let d = w.diffs();
    let mut paths: Vec<&str> = d[0]["files"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|f| f["path"].as_str())
        .collect();
    paths.sort();
    assert_eq!(
        paths,
        ["mine.txt", "src/outbox.ts"],
        "the same two as the card"
    );
    assert_eq!(paths.len() as u32, card.unwrap());
}
