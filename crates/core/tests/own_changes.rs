//! A task just sent from the phone, Claude answered one letter in 3 s, and its page said "changed 200
//! files, right in the project": a task opened in a folder that already has many unsaved files — past
//! 200, a whole new folder with folders in it, names with spaces and non-ASCII characters — counts none of
//! them as its own: not on its card (`uncommitted`), not in its detail's list, not on the changes
//! page. What it changes itself, two files, is two everywhere and the only two listed. The same
//! from the phone and from a window opened on the computer, and after the core restarts.

use pocketpane_core::diffread;
use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-own-{tag}-{hex}"));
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

/// A project whose folder already has 300 unsaved files: 10 tracked ones changed, a whole new folder
/// with folders in it (240 files), 30 new files with Chinese names, 20 with spaces in their names.
fn busy_project() -> Tmp {
    let t = Tmp::new("proj");
    write(&t.0, "package.json", "{}\n");
    for i in 0..10 {
        write(&t.0, &format!("src/m{i}.ts"), "old\n");
    }
    write(&t.0, "src/mine.ts", "old\n");
    git(&t.0, &["init", "-q"]);
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "one"]);
    for i in 0..10 {
        write(&t.0, &format!("src/m{i}.ts"), "changed before\n");
    }
    for i in 0..240 {
        write(&t.0, &format!("work/a{}/b/f-{i}.txt", i % 4), "x\n");
    }
    for i in 0..30 {
        write(&t.0, &format!("ui-shots/pic {i}.txt"), "x\n");
    }
    for i in 0..20 {
        write(&t.0, &format!("notes/a note {i}.md"), "x\n");
    }
    assert_eq!(pocketpane_core::gitstate::dirty(&t.0).len(), 300);
    t
}

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
}

fn me_pc() -> Me {
    Me {
        id: PC.into(),
        agree_priv: [7; 32],
    }
}
fn me_phone() -> Me {
    Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    }
}

fn world() -> World {
    let pc = me_pc();
    let phone = me_phone();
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
                expires_at: now + 600_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
    }
    fn got(&mut self, kind: &str) -> Vec<Value> {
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
            .filter(|v| v["type"] == kind)
            .collect()
    }
    fn hello(&mut self, window: &str, cwd: &Path, now: u64) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: cwd.to_string_lossy().into_owned(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: Some(now),
            },
            Some("main".into()),
            now,
        );
        self.window_task(window)
    }
    fn window_task(&self, window: &str) -> String {
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
    /// Every task's branch read, as the core does on its own.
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
    /// The number on its card.
    fn card(&mut self, task: &str, now: u64) -> u32 {
        self.read_git(now);
        self.core
            .ledger()
            .task(task)
            .unwrap()
            .git
            .uncommitted
            .unwrap_or(0)
    }
    /// The files its page lists (`task.detail` `changes`).
    fn detail(&mut self, task: &str, now: u64) -> Vec<String> {
        self.got("task.detail");
        self.send(
            json!({ "type": "task.detail.request", "task_id": task }),
            now,
        );
        let d = self.got("task.detail").pop().expect("a detail");
        let mut v: Vec<String> = d["changes"]["files"]
            .as_array()
            .map(|f| {
                f.iter()
                    .map(|x| x["path"].as_str().unwrap().to_string())
                    .collect()
            })
            .unwrap_or_default();
        v.sort();
        v
    }
    /// The changes page: asked for, read as the daemon reads it, sent back.
    fn changes_page(&mut self, task: &str, now: u64) -> (Vec<String>, u64) {
        self.got("task.diff");
        self.send(json!({ "type": "task.diff.request", "task_id": task }), now);
        let job = self
            .core
            .take_jobs()
            .into_iter()
            .find_map(|j| match j {
                Job::Diff(d) => Some(d),
                _ => None,
            })
            .expect("a read of its changes");
        // As the daemon reads it (daemon.rs Job::Diff).
        let read = diffread::read_own(&job.dir, job.had.as_ref());
        self.core.diff_read(&job, read, now);
        let d = self.got("task.diff").pop().expect("its changes");
        let mut v: Vec<String> = d["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["path"].as_str().unwrap().to_string())
            .collect();
        v.sort();
        (v, d["more"].as_u64().unwrap_or(0))
    }
    /// The core stopped and started again from what it saved.
    fn restart(&mut self) {
        let saved = self.core.save();
        self.core = Engine::load(
            me_pc(),
            vec![Peer {
                id: PHONE.into(),
                agree_pub: me_phone().agree_pub(),
            }],
            &saved,
        )
        .unwrap();
    }
}

/// Each place says the same: `n` files, and lists exactly `listed`.
fn says(w: &mut World, task: &str, now: u64, listed: &[&str]) {
    let want: Vec<String> = listed.iter().map(|s| s.to_string()).collect();
    assert_eq!(w.card(task, now), listed.len() as u32, "its card");
    assert_eq!(w.detail(task, now + 10), want, "its page's list");
    assert_eq!(
        w.changes_page(task, now + 20),
        (want, 0),
        "the changes page"
    );
}

fn its_two(t: &Tmp) {
    write(&t.0, "src/mine.ts", "changed by the task\n");
    write(&t.0, "ui-shots/its pic.txt", "new\n");
}
const TWO: [&str; 2] = ["src/mine.ts", "ui-shots/its pic.txt"];

#[test]
fn a_task_sent_from_the_phone_counts_none_of_the_folders_300_old_changes() {
    let t = busy_project();
    let mut w = world();
    w.hello("s0", &t.0, T0);
    w.core.project_seen(&t.0.to_string_lossy(), true, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.send(
        json!({ "type": "task.new", "project_id": pid, "text": "test it, reply with one A", "tier": "auto", "worktree": false }),
        T0 + 1_000,
    );
    let l = w.core.take_launches();
    let s = pocketpane_core::launcher::Started {
        session: "s9".into(),
        branch: None,
    };
    w.core
        .launched(&l[0], Ok(s), Some("main".into()), T0 + 1_100);
    let task = w.window_task("s9");

    says(&mut w, &task, T0 + 3_000, &[]);
    its_two(&t);
    says(&mut w, &task, T0 + 60_000, &TWO);
    w.restart();
    says(&mut w, &task, T0 + 600_000, &TWO);
}

#[test]
fn a_window_opened_on_the_computer_counts_none_of_them_either() {
    let t = busy_project();
    let mut w = world();
    let task = w.hello("s1", &t.0, T0);
    // Its page opened before its branch is first read.
    assert_eq!(
        w.detail(&task, T0 + 500),
        Vec::<String>::new(),
        "its page at once"
    );
    says(&mut w, &task, T0 + 3_000, &[]);
    its_two(&t);
    says(&mut w, &task, T0 + 60_000, &TWO);
    w.restart();
    says(&mut w, &task, T0 + 600_000, &TWO);
}

/// A folder with 1 000 old unsaved files: the task's own two are listed, not pushed off the list by
/// the old ones (cut to 200 only after those are left out).
#[test]
fn its_own_two_are_listed_even_behind_a_thousand_old_ones() {
    let t = busy_project();
    for i in 0..700 {
        write(&t.0, &format!("work/z/{i}.txt"), "x\n");
    }
    let mut w = world();
    let task = w.hello("s1", &t.0, T0);
    w.read_git(T0 + 1_000);
    its_two(&t);
    says(&mut w, &task, T0 + 60_000, &TWO);
    let _ = diffread::MAX_FILES;
}
