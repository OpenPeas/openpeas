//! In the core: waits per window from `claude agents`, turns that are over, a new task started with
//! its files, one message per thing said, the same message twice done once, `sent_at`, a detail cut
//! from a steady place.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_core::engine::*;
use pocketpane_core::launcher::{Launcher, Started};
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_ledger::iso;
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-1205-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    seq: u64,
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
    let mut core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    core.set_detail_gap(0);
    World {
        core,
        phone,
        pc_pub,
        seq: 0,
    }
}

impl World {
    fn send_as(&mut self, id: &str, body: Value, now: u64, ttl: u64) {
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.into(),
                sent_at: now,
                expires_at: now + ttl,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
    }
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        self.send_as(&id, body, now, 600_000);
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
    fn hello(&mut self, window: &str, cwd: &str, branch: &str, surface: &str, now: u64) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.8".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: cwd.into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some(branch.into()),
            now,
        );
        self.task(window)
    }
    fn task(&self, window: &str) -> String {
        self.core.ledger().window(window).unwrap().task_id.clone()
    }
    fn event(&mut self, window: &str, kind: EventKind, now: u64) {
        self.seq += 1;
        self.core
            .events(
                Events {
                    window: window.into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: self.seq,
                        at: now,
                        kind,
                    }],
                },
                now,
            )
            .unwrap();
    }
    fn turn(&mut self, window: &str, now: u64) {
        self.event(
            window,
            EventKind::TurnStart {
                turn_id: Some(format!("u{now}")),
                agent: None,
            },
            now,
        );
    }
}

fn agent(session: &str, status: &str) -> AgentSeen {
    AgentSeen {
        session: session.into(),
        status: status.into(),
        name: None,
        background: false,
        waiting_for: (status == "waiting").then(|| "permission prompt".into()),
        app: None,
    }
}

fn file_msg(target: Value, name: &str, mime: &str) -> Value {
    let mut m = json!({
        "type": "task.file", "blob_id": "b_0123456789abcdef01234567", "name": name, "size": 3,
        "mime": mime, "parts": 1, "sha256": "0".repeat(64), "key": STANDARD.encode([7u8; 32]),
        "kind": "image",
    });
    for (k, v) in target.as_object().unwrap() {
        m[k] = v.clone();
    }
    m
}

fn saved(path: &str) -> pocketpane_core::inbox::Received {
    pocketpane_core::inbox::Received {
        outcome: "saved",
        path: Some(path.into()),
        message: None,
        frames: vec![],
    }
}

fn file_job(w: &mut World) -> FileJob {
    w.core
        .take_jobs()
        .into_iter()
        .find_map(|j| match j {
            Job::File(f) => Some(f),
            _ => None,
        })
        .expect("a file job")
}

/// Two windows of one task, one waiting on the person: the task waits, whichever window
/// `claude agents` lists first; the "waiting in the window" buttons act on the waiting one.
#[test]
fn i1_a_wait_survives_the_other_window_in_claude_agents() {
    for first in [true, false] {
        let mut w = world();
        let cwd = "/work/code/shop/.claude/worktrees/feat";
        let t = w.hello("aaaaaaaa-1", cwd, "feat", "terminal", T0);
        // A second window of the same task (its conversation carried on under a new id; two
        // conversations on one branch are two tasks).
        w.core.with_ledger(T0, |l| {
            l.window_seen_in(
                &t,
                pocketpane_ledger::WindowInfo {
                    window: "bbbbbbbb-2".into(),
                    project: "shop".into(),
                    branch: Some("feat".into()),
                    name: None,
                    mainline: false,
                },
                T0,
            )
        });
        assert_eq!(w.hello("bbbbbbbb-2", cwd, "feat", "terminal", T0), t);
        w.turn("aaaaaaaa-1", T0 + 1);
        let list = if first {
            vec![agent("aaaaaaaa-1", "waiting"), agent("bbbbbbbb-2", "idle")]
        } else {
            vec![agent("bbbbbbbb-2", "idle"), agent("aaaaaaaa-1", "waiting")]
        };
        w.core.reconcile(&list, T0 + 100);
        w.core.reconcile(&list, T0 + 200);
        let task = w.core.ledger().task(&t).unwrap();
        assert_eq!(task.waiting_in_window, Some(true), "first={first}");
        assert_eq!(task.in_window.as_ref().unwrap().waits_for, "permission");
        assert_eq!(task.quiet_since, None);
        assert_eq!(w.core.ledger().waiting_window(&t), Some("aaaaaaaa-1"));
    }
}

/// A window of another kind (the fallback hook) the list calls idle is not "busy" any more.
#[test]
fn i2_a_turn_the_list_calls_over_is_over() {
    let mut w = world();
    let t = w.hello(
        "cccccccc-3",
        "/work/code/shop/.claude/worktrees/x",
        "x",
        "hook",
        T0,
    );
    w.turn("cccccccc-3", T0 + 1);
    assert!(w.core.ledger().task(&t).unwrap().busy);
    w.core.reconcile(&[agent("cccccccc-3", "idle")], T0 + 100);
    let task = w.core.ledger().task(&t).unwrap();
    assert!(!task.busy);
    assert_eq!(task.quiet_since, None);
    assert!(task.last_turn_at.is_some(), "kept after the turn");
}

/// Windows in the project's own folder on its main branch are a task each; in a worktree too
/// (one conversation, one task; one branch was one task before).
#[test]
fn i3_main_line_windows_are_a_task_each() {
    let mut w = world();
    let a = w.hello("m1", "/work/code/shop", "main", "terminal", T0);
    let b = w.hello("m2", "/work/code/shop", "main", "terminal", T0);
    assert_ne!(a, b);
    let wt = "/work/code/shop/.claude/worktrees/feat";
    let f = w.hello("f1", wt, "feat", "terminal", T0);
    assert_ne!(w.hello("f2", wt, "feat", "terminal", T0), f);
    // Off the main line: its own task follows it, not into the branch's.
    w.event(
        "m2",
        EventKind::Cwd {
            cwd: wt.into(),
            branch: Some("feat".into()),
        },
        T0 + 10,
    );
    assert_eq!(w.task("m2"), b);
    assert_eq!(
        w.core.ledger().task(&b).unwrap().branch.as_deref(),
        Some("feat")
    );
}

/// A new task with a picture starts once the picture is in: in the project's inbox, its
/// whole path after the words, the worktree allowed to read the inbox; "the computer has it" then; the first
/// message is the person's words with the picture; the window's report of the same words is not a
/// second message.
#[test]
fn i4_a_new_task_starts_with_its_files() {
    let p = Tmp::new("newfiles");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, true, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.core.take_out();
    let new = w.send(
        json!({"type": "task.new", "project_id": pid, "text": "What is going on here", "tier": "auto",
            "worktree": true, "plan_first": false,
            "files": [{"file_id": "f1", "name": "shot.jpg", "mime": "image/jpeg", "size": 3}]}),
        T0 + 10,
    );
    assert!(w.core.take_launches().is_empty(), "waits for its file");
    assert!(w.got("task.new.result").is_empty());
    let fm = w.send(
        file_msg(
            json!({"new_msg_id": new, "file_id": "f1"}),
            "shot.jpg",
            "image/jpeg",
        ),
        T0 + 15,
    );
    let job = file_job(&mut w);
    assert_eq!(
        job.dir, p.0,
        "the project's inbox, never a guess at the task's folder"
    );
    assert_eq!(job.new_msg.as_deref(), Some(new.as_str()));
    w.core
        .file_received(&job, saved(".phone-inbox/shot.jpg"), T0 + 20);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "every file in: started");
    let whole = p.0.join(".phone-inbox/shot.jpg");
    let text = &l[0].request.text;
    assert!(text.starts_with("What is going on here\n\n"), "{text}");
    assert!(text.contains(&*whole.to_string_lossy()), "{text}");
    // In a worktree the window may read the project's inbox.
    let launcher = Launcher {
        claude: "claude".into(),
        env: vec![],
        timeout: std::time::Duration::from_secs(1),
        worktree_name: Box::new(|| "n".into()),
        extra: vec![],
    };
    let args = launcher.args(&l[0].request, Some("couchship-x"));
    let i = args
        .iter()
        .position(|a| a == "--add-dir")
        .expect("--add-dir");
    assert_eq!(Path::new(&args[i + 1]), p.0.join(".phone-inbox"));
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "abcd1234".into(),
            branch: Some("worktree-couchship-x".into()),
        }),
        None,
        T0 + 30,
    );
    let r = w.got_all();
    let started = r.iter().find(|v| v["type"] == "task.new.result").unwrap();
    assert_eq!(started["outcome"], "started");
    assert!(started.get("files_missing").is_none());
    let fr = r.iter().find(|v| v["type"] == "task.file.result").unwrap();
    assert_eq!(
        (fr["req_msg_id"].clone(), fr["outcome"].clone()),
        (json!(fm), json!("saved"))
    );
    let task = started["task_id"].as_str().unwrap().to_string();
    let first = serde_json::to_value(&w.core.task_detail(&task).messages.unwrap()[0]).unwrap();
    assert_eq!(first["text"], "What is going on here");
    assert_eq!(first["images"][0]["id"], json!(image_id_for(&fm)));
    assert_eq!(first["sent_at"], json!(iso(T0 + 10)));
    // The window reports the same words (with the file line) as typed on the computer: one message.
    let id = "abcd1234-0000-4000-8000-000000000000";
    w.hello(
        id,
        &format!("{dir}/.claude/worktrees/couchship-x"),
        "worktree-couchship-x",
        "none",
        T0 + 40,
    );
    assert_eq!(w.task(id), task);
    w.event(
        id,
        EventKind::Prompt {
            origin: "pc".into(),
            text: text.clone(),
            attachments: None,
            images: None,
        },
        T0 + 41,
    );
    assert_eq!(
        w.core.task_detail(&task).messages.unwrap().len(),
        1,
        "one message"
    );
    // The same words typed again on the computer later are recorded.
    w.event(
        id,
        EventKind::Prompt {
            origin: "pc".into(),
            text: "What is going on here".into(),
            attachments: None,
            images: None,
        },
        T0 + 50,
    );
    assert_eq!(w.core.task_detail(&task).messages.unwrap().len(), 2);
}

impl World {
    fn got_all(&mut self) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .collect()
    }
}

/// A file not in after 60 seconds: the task starts anyway, the words say which file did not
/// come (in words the phone finds), and the result lists it.
#[test]
fn i5_a_file_that_does_not_come_in_time() {
    let p = Tmp::new("late");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let new = w.send(
        json!({"type": "task.new", "project_id": pid, "text": "Look at these two", "tier": "ask",
            "worktree": false, "plan_first": false,
            "files": [{"file_id": "f1", "name": "a.png", "mime": "image/png", "size": 3},
                      {"file_id": "f2", "name": "b.png", "mime": "image/png", "size": 3}]}),
        T0,
    );
    w.send(
        file_msg(
            json!({"new_msg_id": new, "file_id": "f1"}),
            "a.png",
            "image/png",
        ),
        T0 + 1,
    );
    let job = file_job(&mut w);
    w.core
        .file_received(&job, saved(".phone-inbox/a.png"), T0 + 2);
    assert!(w.core.take_launches().is_empty());
    w.core.tick(T0 + 30_000);
    assert!(w.core.take_launches().is_empty(), "still waiting");
    w.core.tick(T0 + NEW_FILES_WAIT + 1);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert!(
        l[0].request
            .text
            .contains("A file from my phone did not arrive in time: b.png."),
        "{}",
        l[0].request.text
    );
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "eeee1111".into(),
            branch: None,
        }),
        None,
        T0 + NEW_FILES_WAIT + 2,
    );
    let r = w.got("task.new.result");
    assert_eq!(r[0]["files_missing"], json!(["f2"]));
}

/// Words sent with a picture wait for it and go in as one message, the words first and the file's
/// line after; the picture's "saved" follows the words'; the page shows the person's words and
/// the picture, not what the window was told. A picture that does not come in time: the words go
/// with a line that says so.
#[test]
fn i5b_words_and_their_picture_go_in_as_one() {
    let mut w = world();
    let cwd = "/work/code/shop/.claude/worktrees/feat";
    let t = w.hello("aaaaaaaa-1", cwd, "feat", "terminal", T0);
    w.core.take_out();
    let say = w.send(
        json!({"type": "task.say", "task_id": t, "text": "What does this mean",
            "files": [{"file_id": "f1", "name": "shot.jpg", "mime": "image/jpeg", "size": 3}]}),
        T0 + 10,
    );
    assert_eq!(
        w.core.next("aaaaaaaa-1", "i1", T0 + 10),
        Ok(None),
        "the words wait for the picture"
    );
    let fm = w.send(
        file_msg(
            json!({"task_id": t, "say_msg_id": say, "file_id": "f1"}),
            "shot.jpg",
            "image/jpeg",
        ),
        T0 + 20,
    );
    let job = file_job(&mut w);
    assert_eq!(job.say_msg.as_deref(), Some(say.as_str()));
    w.core
        .file_received(&job, saved(".phone-inbox/shot.jpg"), T0 + 21);
    let c = w.core.next("aaaaaaaa-1", "i1", T0 + 21).unwrap().unwrap();
    let CmdKind::Say { text } = &c.kind else {
        panic!("{:?}", c.kind)
    };
    assert!(
        text.starts_with("What does this mean\n\nI sent a file from my phone: "),
        "{text}"
    );
    assert!(text.contains(".phone-inbox/shot.jpg"), "{text}");
    assert_eq!(
        w.core.next("aaaaaaaa-1", "i1", T0 + 21),
        Ok(None),
        "one message, not two"
    );
    w.core.result(
        CmdResult {
            cmd_id: c.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 22,
    );
    let r = w.got_all();
    let said = r.iter().find(|v| v["type"] == "task.say.result").unwrap();
    assert_eq!(said["outcome"], "delivered");
    let fr = r.iter().find(|v| v["type"] == "task.file.result").unwrap();
    assert_eq!(
        (fr["req_msg_id"].clone(), fr["outcome"].clone()),
        (json!(fm), json!("saved"))
    );
    let msgs = w.core.task_detail(&t).messages.unwrap();
    let last = serde_json::to_value(msgs.last().unwrap()).unwrap();
    assert_eq!(last["text"], "What does this mean");
    assert_eq!(last["images"][0]["id"], json!(image_id_for(&fm)));

    // A picture that never comes: after SAY_FILES_WAIT the words go with a line that says so.
    let say2 = w.send(
        json!({"type": "task.say", "task_id": t, "text": "Look at this one too",
            "files": [{"file_id": "f2", "name": "b.png", "mime": "image/png", "size": 3}]}),
        T0 + 100,
    );
    w.core.tick(T0 + 100 + SAY_FILES_WAIT - 1);
    assert_eq!(w.core.next("aaaaaaaa-1", "i1", T0 + 200), Ok(None));
    w.core.tick(T0 + 100 + SAY_FILES_WAIT);
    let c = w
        .core
        .next("aaaaaaaa-1", "i1", T0 + 100 + SAY_FILES_WAIT)
        .unwrap()
        .unwrap();
    assert_eq!(
        c.kind,
        CmdKind::Say {
            text: "Look at this one too\n\nA file from my phone did not arrive in time: b.png."
                .into()
        }
    );
    let _ = say2;
}

/// The same message again ("tap again", the same msg_id) is acknowledged and not done again: one
/// new task, one answer; also when it comes after the first copy would have expired.
#[test]
fn i6_the_same_message_twice_is_done_once() {
    let p = Tmp::new("twice");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let id = "11111111-1111-4111-8111-111111111111";
    let body = json!({"type": "task.new", "project_id": pid, "text": "Do it", "tier": "ask",
        "worktree": false, "plan_first": false});
    w.send_as(id, body.clone(), T0, 10_000);
    w.send_as(id, body.clone(), T0 + 5_000, 600_000);
    // Swept after the first copy's time: the second copy keeps it known.
    w.core.tick(T0 + 20_000);
    w.send_as(id, body, T0 + 25_000, 600_000);
    assert_eq!(w.core.take_launches().len(), 1);
    assert_eq!(w.core.executed("task.new").len(), 1);
    let acks = w.got("msg.ack");
    assert_eq!(acks.len(), 3, "every copy is acknowledged");

    // An answer to a card, twice.
    let t = w.hello("s1", &dir, "feat", "terminal", T0);
    let _ = t;
    let r = w.core.card(
        CardRequest {
            window: "s1".into(),
            instance: "i1".into(),
            card_id: "k1".into(),
            tool: "Bash".into(),
            input: json!({"command": "rm -rf build"}),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: false,
        },
        T0 + 30_000,
    );
    assert_eq!(r, Ok(CardRoute::Ask));
    let card = w.core.ledger().cards()[0].card.id.clone();
    let a = "22222222-2222-4222-8222-222222222222";
    let ans = json!({"type": "card.answer", "card_id": card, "choice": "allow"});
    w.send_as(a, ans.clone(), T0 + 31_000, 300_000);
    w.send_as(a, ans, T0 + 33_000, 300_000);
    assert_eq!(w.core.executed("card.answer").len(), 1, "answered once");
}

/// 2: a phone's words in the conversation carry when the phone sent them (`sent_at`), `at` being
/// when the window took them.
#[test]
fn i7_a_phones_words_carry_when_they_were_sent() {
    let mut w = world();
    let t = w.hello(
        "s1",
        "/work/code/shop/.claude/worktrees/x",
        "x",
        "terminal",
        T0,
    );
    w.turn("s1", T0 + 1);
    let m = w.send(
        json!({"type": "task.say", "task_id": t, "text": "Look at the GitHub intro again"}),
        T0 + 10,
    );
    let cmd = w.core.next("s1", "i1", T0 + 11).unwrap().unwrap();
    // Claude Code hands it over when the turn ends: two minutes later.
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id,
            outcome: "delivered".into(),
            message: None,
        },
        T0 + 120_000,
    );
    let r = w.got("task.say.result");
    assert_eq!(
        (r[0]["say_msg_id"].clone(), r[0]["outcome"].clone()),
        (json!(m), json!("delivered"))
    );
    let msg =
        serde_json::to_value(w.core.task_detail(&t).messages.unwrap().pop().unwrap()).unwrap();
    assert_eq!(msg["sent_at"], json!(iso(T0 + 10)));
    assert_eq!(msg["at"], json!(iso(T0 + 120_000)));
}

/// A long detail cut for the phone keeps the same oldest step between pushes while what
/// is added fits; it moves on in a block only when it must.
#[test]
fn i8_a_cut_detail_keeps_its_top() {
    use pocketpane_protocol::sync::{CommandRun, TaskDetail};
    let cmds = |n: usize| -> Vec<CommandRun> {
        (0..n)
            .map(|i| {
                serde_json::from_value(json!({
                    "command": format!("grep -rn something-{i:05} {}", "x".repeat(400)),
                    "at": iso(T0 + i as u64 * 1000),
                }))
                .unwrap()
            })
            .collect()
    };
    let detail = |n: usize| TaskDetail {
        task_id: "t1".into(),
        commands: Some(cmds(n)),
        ..TaskDetail::default()
    };
    let budget = 40 * 1024;
    let mut floor = None;
    let mut d = detail(200);
    assert!(fit_detail_from(&mut d, budget, &mut floor).is_some());
    let first = d.commands.as_ref().unwrap()[0].at.clone();
    assert_eq!(floor.as_deref(), Some(first.as_str()));
    let mut tops = vec![];
    for n in 201..230 {
        let mut d = detail(n);
        fit_detail_from(&mut d, budget, &mut floor);
        let c = d.commands.as_ref().unwrap();
        assert!(serde_json::to_string(&d).unwrap().len() <= budget);
        assert_eq!(
            c.last().unwrap().at,
            iso(T0 + (n as u64 - 1) * 1000),
            "the newest stays"
        );
        tops.push(c[0].at.clone());
    }
    tops.dedup();
    assert!(
        tops.len() <= 3,
        "the top moved {} times in 29 pushes",
        tops.len() - 1
    );
    assert_eq!(tops[0], first, "stays put first");
}

/// A look at `claude agents` that finds a window waiting on the person (or at work) while the
/// ledger had it idle does not make it a turn started: `last_turn_at` stays.
#[test]
fn i9_a_look_at_claude_agents_is_not_a_turn_started() {
    let mut w = world();
    let t = w.hello(
        "dddddddd-4",
        "/work/code/shop/.claude/worktrees/x",
        "x",
        "terminal",
        T0,
    );
    w.turn("dddddddd-4", T0 + 1);
    w.event(
        "dddddddd-4",
        EventKind::TurnComplete {
            turn_id: None,
            agent: None,
            aborted: false,
            reason: None,
            ms: None,
        },
        T0 + 2,
    );
    let before = w.core.ledger().task(&t).unwrap().last_turn_at.clone();
    assert_eq!(before, Some(iso(T0 + 1)));
    w.core
        .reconcile(&[agent("dddddddd-4", "waiting")], T0 + 3_600_000);
    let task = w.core.ledger().task(&t).unwrap();
    assert!(task.busy, "at work by claude agents");
    assert_eq!(task.last_turn_at, before, "not a turn started");
    // The window's own next turn start is one.
    w.turn("dddddddd-4", T0 + 3_700_000);
    assert_eq!(
        w.core.ledger().task(&t).unwrap().last_turn_at,
        Some(iso(T0 + 3_700_000))
    );
}

/// What an older core kept, with this core's ledger fields taken off, and the details beside it.
fn older(core: &Engine, strip: &[&str]) -> (String, Vec<(String, String)>) {
    let mut v: Value = serde_json::from_str(&core.save()).unwrap();
    let l = &mut v["ledger"];
    for f in strip {
        l.as_object_mut().unwrap().remove(*f);
    }
    for w in l["windows"].as_array_mut().unwrap() {
        w.as_object_mut().unwrap().remove("waiting");
        w.as_object_mut().unwrap().remove("last_turn");
    }
    let rows = core
        .detail_ids()
        .into_iter()
        .filter_map(|id| Some((id.clone(), core.detail_json(&id)?)))
        .collect();
    (v.to_string(), rows)
}

fn reload(saved: &str, rows: Vec<(String, String)>) -> Engine {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let mut e = Engine::load(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        saved,
    )
    .unwrap();
    e.put_details(rows);
    e.fill_started();
    e.settle_after_load();
    e
}

/// Three conversations of the main line kept as one task by an older core, each with what the
/// person said in it at its time.
fn three_on_main_line() -> World {
    let mut w = world();
    let cwd = "/work/code/shop";
    // An older core: the main line's windows were one task, as a restart puts it back from
    // storage (a new window is a task of its own, so it is made in
    // a ledger of its own and put back).
    let info = |id: &str| pocketpane_ledger::WindowInfo {
        window: id.into(),
        project: "shop".into(),
        branch: Some("main".into()),
        name: None,
        mainline: false,
    };
    let mut old = pocketpane_ledger::Ledger::new(PC, "old", T0);
    let t = old.window_seen(info("d1"), T0);
    old.window_seen_in(&t, info("d2"), T0 + 86_400_000);
    old.window_seen_in(&t, info("d3"), T0 + 2 * 86_400_000);
    let kept = old.task(&t).unwrap().clone();
    w.core.with_ledger(T0, |l| l.restore_task(kept, T0));
    for (i, id) in ["d1", "d2", "d3"].iter().enumerate() {
        let at = T0 + i as u64 * 86_400_000;
        w.hello(id, cwd, "main", "terminal", at);
    }
    w.core.with_ledger(T0, |l| {
        l.window_named("d1", "shop daily suggestions");
    });
    for (i, (id, said)) in [
        ("d1", "What can I do today"),
        ("d2", "Check the mail sending"),
        ("d3", "What is going on here"),
    ]
    .iter()
    .enumerate()
    {
        let at = T0 + i as u64 * 86_400_000 + 1_000;
        w.event(
            id,
            EventKind::Prompt {
                origin: "pc".into(),
                text: (*said).into(),
                attachments: None,
                images: None,
            },
            at,
        );
        // Its turn: the window's last activity comes after what was said in it.
        w.turn(id, at + 1);
        w.event(
            id,
            EventKind::TurnComplete {
                turn_id: None,
                agent: None,
                aborted: false,
                reason: None,
                ms: None,
            },
            at + 60_000,
        );
    }
    assert_eq!(
        w.task("d2"),
        w.task("d1"),
        "one task, as an older core kept it"
    );
    w
}

/// Split once loaded, each task gets its part of the conversation and is named by what the
/// person first said in it, never the old task's name.
#[test]
fn i10_split_tasks_get_their_own_talk_and_names() {
    let w = three_on_main_line();
    let old = w.task("d1");

    let (saved, rows) = older(&w.core, &["fixed_1205"]);
    let e = reloaded_task_view(&saved, rows);
    let (core, t1, t2, t3) = e;
    assert_eq!(t1, old);
    let names: Vec<String> = [&t1, &t2, &t3]
        .iter()
        .map(|t| core.ledger().task(t).unwrap().name.clone())
        .collect();
    assert_eq!(
        names,
        [
            "shop daily suggestions",
            "Check the mail sending",
            "What is going on here"
        ]
    );
    let said = |t: &str| -> Vec<String> {
        core.task_detail(t)
            .messages
            .unwrap_or_default()
            .into_iter()
            .filter(|m| m.who == pocketpane_protocol::sync::Who::You)
            .map(|m| m.text)
            .collect()
    };
    assert_eq!(said(&t1), ["What can I do today"]);
    assert_eq!(said(&t2), ["Check the mail sending"]);
    assert_eq!(said(&t3), ["What is going on here"]);
}

fn reloaded_task_view(
    saved: &str,
    rows: Vec<(String, String)>,
) -> (Engine, String, String, String) {
    let e = reload(saved, rows);
    let t = |w: &str| e.ledger().window(w).unwrap().task_id.clone();
    let (a, b, c) = (t("d1"), t("d2"), t("d3"));
    (e, a, b, c)
}

/// A ledger a core of 0.1.32 split, its tasks under the old name with no talk of
/// their own, is put right once: the talk shared out, each named by its own words; not again.
#[test]
fn i11_what_0132_split_under_the_old_name_is_put_right_once() {
    let mut w = three_on_main_line();
    // What 0.1.32 did: split, every task under the old task's name, the talk left with the old one.
    let mut split = vec![];
    w.core
        .with_ledger(T0 + 300_000_000, |l| split = l.upgrade());
    assert_eq!(split.len(), 2);
    for (_, _, win) in &split {
        w.core.with_ledger(T0 + 300_000_000, |l| {
            l.window_named(win, "shop daily suggestions");
        });
    }
    let (saved, rows) = older(&w.core, &["fixed_1205"]);
    let (core, t1, t2, t3) = reloaded_task_view(&saved, rows);
    let name = |t: &str| core.ledger().task(t).unwrap().name.clone();
    assert_eq!(name(&t1), "shop daily suggestions");
    assert_eq!(name(&t2), "Check the mail sending");
    assert_eq!(name(&t3), "What is going on here");
    let you = |e: &Engine, t: &str| {
        e.task_detail(t)
            .messages
            .unwrap_or_default()
            .into_iter()
            .filter(|m| m.who == pocketpane_protocol::sync::Who::You)
            .count()
    };
    assert_eq!(you(&core, &t3), 1);
    assert_eq!(you(&core, &t1), 1);
    assert!(core.ledger().fixed_1205());
    // Kept as put right: loaded again, nothing moves.
    let (saved2, rows2) = older(&core, &[]);
    let (core2, a, b, _) = reloaded_task_view(&saved2, rows2);
    assert_eq!(you(&core2, &a), 1);
    assert_eq!(
        core2.ledger().task(&b).unwrap().name,
        "Check the mail sending"
    );
}

/// `last_turn_at` a core of 0.1.32 made up from a look at `claude agents` (later than anything
/// in the task's conversation) goes back once, to the last turn start the conversation shows.
#[test]
fn i12_a_made_up_last_turn_at_goes_back_once() {
    let mut w = world();
    let t = w.hello(
        "ffffffff-6",
        "/work/code/shop/.claude/worktrees/x",
        "x",
        "terminal",
        T0,
    );
    w.turn("ffffffff-6", T0 + 1);
    w.event(
        "ffffffff-6",
        EventKind::Prompt {
            origin: "pc".into(),
            text: "Check".into(),
            attachments: None,
            images: None,
        },
        T0 + 2,
    );
    // What 0.1.32's look at `claude agents` did, ten hours later.
    w.core.with_ledger(T0 + 36_000_000, |l| {
        l.turn_ended("ffffffff-6", T0 + 3);
        l.turn_started("ffffffff-6", T0 + 36_000_000);
    });
    assert_eq!(
        w.core.ledger().task(&t).unwrap().last_turn_at,
        Some(iso(T0 + 36_000_000))
    );
    let (saved, rows) = older(&w.core, &["fixed_1205"]);
    let e = reload(&saved, rows);
    assert_eq!(e.ledger().task(&t).unwrap().last_turn_at, Some(iso(T0 + 1)));
    // Done once: a later real turn is kept as it is.
    let (saved, rows) = older(&e, &[]);
    let e = reload(&saved, rows);
    assert_eq!(e.ledger().task(&t).unwrap().last_turn_at, Some(iso(T0 + 1)));
}

/// A window at work was gone from the home page. Its turn ended with a background command left
/// running: the task stays at work, says what it waits for, and the next turn (the command woke it)
/// or an empty report ends it.
#[test]
fn background_work_keeps_the_task_at_work() {
    let mut w = world();
    let tmp = Tmp::new("bg");
    let t = w.hello("s_bg", tmp.0.to_str().unwrap(), "feat", "desktop", T0);
    w.turn("s_bg", T0 + 1_000);
    w.event(
        "s_bg",
        EventKind::TurnComplete {
            turn_id: Some(format!("u{}", T0 + 1_000)),
            agent: None,
            aborted: false,
            reason: Some("answer".into()),
            ms: Some(60_000),
        },
        T0 + 61_000,
    );
    w.event(
        "s_bg",
        EventKind::Background {
            n: 1,
            tasks: vec![BackgroundItem {
                id: None,
                r#type: "shell".into(),
                what: "xcodebuild -scheme App".into(),
            }],
        },
        T0 + 61_000,
    );
    let task = w.core.ledger().task(&t).unwrap().clone();
    assert!(task.busy, "still at work");
    let b = task.background.expect("what it waits for");
    assert_eq!(b.what.as_deref(), Some("xcodebuild -scheme App"));
    assert_eq!(b.since.as_deref(), Some(iso(T0 + 61_000).as_str()));
    // The command woke the window: an ordinary turn.
    w.turn("s_bg", T0 + 300_000);
    let task = w.core.ledger().task(&t).unwrap().clone();
    assert!(task.busy);
    assert_eq!(task.background, None);
    // Ended with nothing left: finished.
    w.event(
        "s_bg",
        EventKind::TurnComplete {
            turn_id: Some(format!("u{}", T0 + 300_000)),
            agent: None,
            aborted: false,
            reason: Some("answer".into()),
            ms: None,
        },
        T0 + 360_000,
    );
    w.event(
        "s_bg",
        EventKind::Background {
            n: 0,
            tasks: vec![],
        },
        T0 + 360_000,
    );
    assert!(!w.core.ledger().task(&t).unwrap().busy);
}

/// The same new task tapped again and again (the page showed an error) made 7 windows of one
/// sentence. Within half a minute, word for word from the same phone, it is the first one: one
/// window, every tap answered with its task.
#[test]
fn i13_the_same_new_task_tapped_again_opens_one_window() {
    let p = Tmp::new("tapped");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.core.take_out();
    let body = json!({"type": "task.new", "project_id": pid, "text": "Opening it on the phone always fails", "tier": "ask",
        "worktree": false, "plan_first": false});
    let first = w.send(body.clone(), T0);
    let second = w.send(body.clone(), T0 + 2_000);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "one window");
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "abcd1234".into(),
            branch: None,
        }),
        None,
        T0 + 4_000,
    );
    let third = w.send(body.clone(), T0 + 5_000);
    assert!(w.core.take_launches().is_empty());
    let r = w.got("task.new.result");
    let of = |id: &str| {
        r.iter()
            .find(|v| v["new_msg_id"] == id)
            .unwrap_or_else(|| panic!("no result for {id}: {r:?}"))
            .clone()
    };
    let task = of(&first)["task_id"].clone();
    for id in [&first, &second, &third] {
        assert_eq!(of(id)["outcome"], "started");
        assert_eq!(of(id)["task_id"], task);
    }
    // Other words, or later: a new task as usual.
    let other = json!({"type": "task.new", "project_id": pid, "text": "Another thing", "tier": "ask",
        "worktree": false, "plan_first": false});
    w.send(other, T0 + 6_000);
    w.send(body, T0 + 40_000);
    assert_eq!(w.core.take_launches().len(), 2);
}

/// A new task refused (the folder never trusted), sent again word for word after "go back and change it", was
/// taken as the first one asked again and waited for an answer that never came
/// ("a minute and still not started"). A refused one is tried again and answered; a tap that came while it
/// was still starting gets the same refusal.
#[test]
fn i13b_a_refused_new_task_sent_again_is_tried_again() {
    let p = Tmp::new("refused-again");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.core.take_out();
    let body = json!({"type": "task.new", "project_id": pid, "text": "Cannot open a new window", "tier": "ask",
        "worktree": false, "plan_first": false});
    let first = w.send(body.clone(), T0);
    let while_starting = w.send(body.clone(), T0 + 500);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    w.core.launched(
        &l[0],
        Err("Workspace not trusted. Run `claude` …".into()),
        None,
        T0 + 1_000,
    );
    // "Go back and change it", unchanged, sent again: started again, not left waiting.
    let again = w.send(body.clone(), T0 + 14_000);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "tried again");
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "abcd1234".into(),
            branch: None,
        }),
        None,
        T0 + 15_000,
    );
    let r = w.got("task.new.result");
    let of = |id: &str| {
        r.iter()
            .find(|v| v["new_msg_id"] == id)
            .unwrap_or_else(|| panic!("no result for {id}: {r:?}"))
            .clone()
    };
    assert_eq!(of(&first)["outcome"], "not_trusted");
    assert_eq!(of(&while_starting)["outcome"], "not_trusted");
    assert_eq!(of(&again)["outcome"], "started");
}

/// The same for a model the computer does not know: answered, and a tap meanwhile too.
#[test]
fn i13c_an_unknown_model_sent_again_is_answered_again() {
    let p = Tmp::new("model-again");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.core.take_out();
    let body = json!({"type": "task.new", "project_id": pid, "text": "Switch the model", "tier": "ask",
        "worktree": false, "plan_first": false, "model": "no-such-model"});
    let first = w.send(body.clone(), T0);
    let again = w.send(body.clone(), T0 + 3_000);
    assert!(w.core.take_launches().is_empty());
    let r = w.got("task.new.result");
    for id in [&first, &again] {
        let v = r
            .iter()
            .find(|v| v["new_msg_id"] == id.as_str())
            .unwrap_or_else(|| panic!("no result for {id}: {r:?}"));
        assert_eq!(v["outcome"], "unknown_model");
    }
}

/// "A minute and still not started" while the task was done: started in the project's own
/// folder (no worktree to make), the window was up and its plugin said hello 93 ms before
/// `claude --bg` returned its short id. The hello made a task, the start made another under the
/// short id that no plugin ever spoke for, and the phone was given that one. One window by its
/// whole id, one task under the person's words, their words once (from the phone), whichever
/// side of the start the window told them back.
#[test]
fn i14_a_new_task_up_before_its_start_is_known_is_one_task() {
    for told_first in [true, false] {
        let p = Tmp::new("early-hello");
        let dir = p.0.to_string_lossy().into_owned();
        let mut w = world();
        w.core.project_seen(&dir, false, true, T0);
        let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
        w.core.take_out();
        let words = "Look at the site's recent traffic";
        let id = w.send(
            json!({"type": "task.new", "project_id": pid, "text": words, "tier": "ask",
                "worktree": false, "plan_first": false}),
            T0,
        );
        let l = w.core.take_launches();
        assert_eq!(l.len(), 1);
        let whole = "54bd27c5-e039-4c94-ba02-7308bf35b3c1";
        let told = EventKind::Prompt {
            origin: "pc".into(),
            text: words.into(),
            attachments: None,
            images: None,
        };
        let greeted = w.hello(whole, &dir, "main", "terminal", T0 + 642);
        if told_first {
            w.event(whole, told.clone(), T0 + 732);
        }
        w.core.launched(
            &l[0],
            Ok(Started {
                session: "54bd27c5".into(),
                branch: None,
            }),
            Some("main".into()),
            T0 + 735,
        );
        if !told_first {
            w.event(whole, told, T0 + 740);
        }
        let r = w.got("task.new.result");
        let v = r
            .iter()
            .find(|v| v["new_msg_id"] == id.as_str())
            .unwrap_or_else(|| panic!("no result: {r:?}"));
        assert_eq!(v["outcome"], "started", "told_first={told_first}");
        assert_eq!(v["task_id"], greeted.as_str(), "the task its window is in");
        assert!(
            w.core.ledger().window("54bd27c5").is_none(),
            "no second window"
        );
        let tasks = w.core.ledger().tasks();
        assert_eq!(tasks.len(), 1, "told_first={told_first}: {tasks:?}");
        assert_eq!(tasks[0].task.name, words);
        assert_eq!(tasks[0].task.windows, Some(vec![whole.to_string()]));
        let msgs = w.core.task_detail(&greeted).messages.unwrap();
        let mine: Vec<Value> = msgs
            .iter()
            .map(|m| serde_json::to_value(m).unwrap())
            .filter(|m| m["who"] == "you")
            .collect();
        assert_eq!(mine.len(), 1, "told_first={told_first}: {mine:?}");
        assert_eq!(mine[0]["via"], "phone");
        assert_eq!(mine[0]["text"], words);
        // Nothing is left to be found missing from `claude agents` and put away.
        w.core.reconcile(&[agent(whole, "busy")], T0 + 200_000);
        w.core.reconcile(&[agent(whole, "busy")], T0 + 400_000);
        let tasks = w.core.ledger().tasks();
        assert_eq!(tasks.len(), 1);
        assert_eq!(
            serde_json::to_value(&tasks[0].task).unwrap()["window"],
            "open"
        );
    }
}

/// The same when the folder's branch already has a task (the hello put the new window with it):
/// taken out into a task of its own, as one seen in the usual order is.
#[test]
fn i14b_one_up_early_on_a_branch_with_a_task_is_still_its_own() {
    let p = Tmp::new("early-hello-branch");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let old = w.hello("0ld0ld0l-1", &dir, "feat", "terminal", T0);
    w.core.take_out();
    let id = w.send(
        json!({"type": "task.new", "project_id": pid, "text": "Another thing", "tier": "ask",
            "worktree": false, "plan_first": false}),
        T0 + 1_000,
    );
    let l = w.core.take_launches();
    let whole = "abcd1234-e039-4c94-ba02-7308bf35b3c1";
    // One conversation, one task: the early hello no longer joins the branch's task.
    assert_ne!(w.hello(whole, &dir, "feat", "terminal", T0 + 1_600), old);
    w.event(
        whole,
        EventKind::Prompt {
            origin: "pc".into(),
            text: "Another thing".into(),
            attachments: None,
            images: None,
        },
        T0 + 1_650,
    );
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "abcd1234".into(),
            branch: None,
        }),
        Some("feat".into()),
        T0 + 1_700,
    );
    let r = w.got("task.new.result");
    let v = r.iter().find(|v| v["new_msg_id"] == id.as_str()).unwrap();
    let new = w.task(whole);
    assert_ne!(new, old);
    assert_eq!(v["task_id"], new.as_str());
    assert_eq!(w.task("0ld0ld0l-1"), old);
    assert_eq!(w.core.ledger().tasks().len(), 2);
    assert_eq!(w.core.ledger().task(&new).unwrap().name, "Another thing");
    // The words are the new task's, from the phone; the old task's page does not keep them.
    let mine = |t: &str| -> Vec<Value> {
        w.core
            .task_detail(t)
            .messages
            .unwrap_or_default()
            .iter()
            .map(|m| serde_json::to_value(m).unwrap())
            .filter(|m| m["who"] == "you")
            .collect()
    };
    assert_eq!(mine(&new).len(), 1);
    assert_eq!(mine(&new)[0]["via"], "phone");
    assert!(mine(&old).is_empty(), "{:?}", mine(&old));
}

/// The new task page on Bypass permissions: the page starts on the mode the last new task was
/// started with, from a phone or the Mac, whatever the windows open on the computer run in; before
/// any was started, as the computer last had it (2026-12-07), but never Bypass permissions from a
/// window.
#[test]
fn i15_the_new_task_page_starts_on_the_mode_last_picked_there() {
    let p = Tmp::new("new-mode");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.computer_started("Mac".into(), T0);
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let shown = |w: &World| {
        w.core
            .ledger()
            .snapshot()
            .computer
            .and_then(|c| c.new_task_mode)
    };
    let mut at = T0;
    let mut says = |w: &mut World, window: &str, mode: &str| {
        at += 10;
        w.core
            .pre_tool_in(window, "i1", "Read", &json!({}), Some(mode), at)
            .unwrap();
    };
    assert_eq!(shown(&w).as_deref(), Some("auto"), "none known");
    // Before any new task: as a window the person opened has it, but not Bypass permissions.
    w.hello("mine-1", "/work/code/shop", "main", "terminal", T0);
    says(&mut w, "mine-1", "acceptEdits");
    assert_eq!(shown(&w).as_deref(), Some("acceptEdits"));
    says(&mut w, "mine-1", "bypassPermissions");
    assert_eq!(shown(&w).as_deref(), Some("auto"), "not from a window");
    // Started in Auto from the phone: Auto next time, whatever the windows say since.
    let new = |w: &mut World, text: &str, mode: &str, now: u64| {
        w.send(
            json!({"type": "task.new", "project_id": pid, "text": text, "tier": "ask",
                "mode": mode, "worktree": false, "plan_first": false}),
            now,
        );
        assert_eq!(w.core.take_launches().len(), 1);
    };
    new(&mut w, "One thing", "auto", T0 + 1_000);
    assert_eq!(shown(&w).as_deref(), Some("auto"));
    says(&mut w, "mine-1", "plan");
    says(&mut w, "mine-1", "bypassPermissions");
    assert_eq!(
        shown(&w).as_deref(),
        Some("auto"),
        "the windows do not change it"
    );
    // Picked for a new task, Bypass permissions is the person's own choice: kept as any other.
    new(&mut w, "Another thing", "bypassPermissions", T0 + 2_000);
    assert_eq!(shown(&w).as_deref(), Some("bypassPermissions"));
    new(&mut w, "A third thing", "default", T0 + 3_000);
    assert_eq!(shown(&w).as_deref(), Some("default"));
    assert_eq!(w.core.prefs().new_mode.as_deref(), Some("default"));
}

/// "No response for 35 minutes" on a task that had gone on a minute before: a window at work is heard from by
/// every step it takes, not only by its commands, and the time it waited for the person's answer is
/// not time it was quiet.
#[test]
fn i16_quiet_counts_every_step_and_not_the_wait_for_an_answer() {
    const MIN: u64 = 60_000;
    const W: &str = "qqqqqqqq-1";
    let mut w = world();
    let t = w.hello(
        W,
        "/work/code/shop/.claude/worktrees/q",
        "q",
        "terminal",
        T0,
    );
    w.turn(W, T0 + 1);
    let quiet = |w: &World| w.core.ledger().task(&t).unwrap().quiet_since.clone();
    let start = |tool: &str, agent: Option<&str>, command: Option<&str>| EventKind::ToolStart {
        tool: tool.into(),
        call_id: None,
        agent: agent.map(Into::into),
        command: command.map(Into::into),
        file: None,
        what: None,
        brief: None,
    };
    // A command, as before.
    w.event(W, start("Bash", None, Some("ls")), T0 + MIN);
    assert_eq!(quiet(&w), Some(iso(T0 + MIN)));
    // Then no command for half an hour: a web search, its end, a helper's read, its own words.
    w.event(W, start("WebSearch", None, None), T0 + 10 * MIN);
    assert_eq!(quiet(&w), Some(iso(T0 + 10 * MIN)), "a web search");
    w.event(
        W,
        EventKind::ToolDone {
            tool: "WebSearch".into(),
            call_id: None,
            is_error: false,
            background_task: None,
            output_file: None,
            drawing: None,
        },
        T0 + 20 * MIN,
    );
    assert_eq!(quiet(&w), Some(iso(T0 + 20 * MIN)), "a step done");
    w.event(W, start("Read", Some("h1"), None), T0 + 30 * MIN);
    assert_eq!(quiet(&w), Some(iso(T0 + 30 * MIN)), "a helper's step");
    w.event(
        W,
        EventKind::Text {
            turn_id: None,
            step: Some(3),
            mid: Some(true),
            text: "Found it, on to the second one.".into(),
        },
        T0 + 40 * MIN,
    );
    assert_eq!(quiet(&w), Some(iso(T0 + 40 * MIN)), "its own words");
    // Written down once a minute at most.
    w.event(W, start("Read", None, None), T0 + 40 * MIN + 30_000);
    assert_eq!(quiet(&w), Some(iso(T0 + 40 * MIN)));
    // It asks to run a command; the answer comes from the phone 35 minutes later, and the
    // command then runs for a while with nothing new: it went on from the answer.
    let route = w
        .core
        .card(
            CardRequest {
                window: W.into(),
                instance: "i1".into(),
                card_id: "c_q1".into(),
                tool: "Bash".into(),
                input: json!({ "command": "npm run build" }),
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            T0 + 41 * MIN,
        )
        .unwrap();
    assert_eq!(route, CardRoute::Ask);
    assert_eq!(w.core.decision("c_q1", T0 + 41 * MIN), Decision::Waiting);
    // Half an hour with its question open is no "reminder" either: it waits on the person.
    let reminded = |w: &mut World, now: u64| -> usize {
        w.core.reminders(now);
        let all = w.core.take_quota_warnings();
        all.iter().filter(|x| x.kind == "reminder").count()
    };
    assert_eq!(reminded(&mut w, T0 + 75 * MIN), 0, "its card waits");
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "c_q1", "choice": "allow"}),
        T0 + 76 * MIN,
    );
    assert_eq!(
        quiet(&w),
        Some(iso(T0 + 76 * MIN)),
        "from the answer, not from before the question"
    );
    // The window takes the answer.
    assert!(matches!(
        w.core.decision("c_q1", T0 + 76 * MIN),
        Decision::Decided { .. }
    ));
    // The lists still go by its last command and the ends of its turns.
    assert_eq!(
        w.core.ledger().task(&t).unwrap().last_activity,
        iso(T0 + MIN)
    );
    // A "reminder" counts the same way: nothing a minute after the answer, one after half an hour
    // with nothing at all, once.
    assert_eq!(
        reminded(&mut w, T0 + 77 * MIN),
        0,
        "it went on a minute ago"
    );
    assert_eq!(reminded(&mut w, T0 + 79 * MIN), 0);
    // The same for a question answered in its own dialog on the computer.
    w.core.reconcile(&[agent(W, "waiting")], T0 + 80 * MIN);
    assert_eq!(quiet(&w), None, "waiting on the person");
    w.core.reconcile(&[agent(W, "busy")], T0 + 120 * MIN);
    assert_eq!(quiet(&w), Some(iso(T0 + 120 * MIN)));
    assert_eq!(reminded(&mut w, T0 + 149 * MIN), 0);
    assert_eq!(
        reminded(&mut w, T0 + 150 * MIN),
        1,
        "half an hour with nothing"
    );
    assert_eq!(reminded(&mut w, T0 + 155 * MIN), 0, "once");
    // A step heard after its turn is over changes nothing.
    w.event(
        W,
        EventKind::TurnComplete {
            turn_id: None,
            agent: None,
            aborted: false,
            reason: None,
            ms: None,
        },
        T0 + 160 * MIN,
    );
    w.event(W, start("Read", Some("h1"), None), T0 + 170 * MIN);
    assert_eq!(
        w.core.ledger().window(W).unwrap().heard,
        Some(T0 + 120 * MIN)
    );
    assert_eq!(quiet(&w), None);
}

fn mac_file(name: &str, mime: &str, id: &str) -> GotFile {
    GotFile {
        file_id: String::new(),
        file: pocketpane_protocol::sync::SentFile {
            name: name.into(),
            mime: mime.into(),
            size: Some(2048),
        },
        path: Some(format!("/work/code/shop/.phone-inbox/{name}")),
        msg_id: id.into(),
        phone: UI.into(),
        frames: vec![],
    }
}

/// Words said on the Mac with two pictures and a file are one message; the page shows the words,
/// the pictures and the file's name, and the window telling it back adds none. With no words it is
/// the files alone, still one message, and no English note shows.
#[test]
fn i20_words_and_files_from_the_mac_are_one_message() {
    let mut w = world();
    let win = "aaaaaaaa-1";
    let cwd = "/work/code/shop/.claude/worktrees/feat";
    let t = w.hello(win, cwd, "feat", "terminal", T0);
    for (i, words) in ["Which of these two is better", ""].into_iter().enumerate() {
        let at = T0 + 1_000 + i as u64 * 300_000;
        let got = vec![
            mac_file("a.png", "image/png", &format!("m-a{i}")),
            mac_file("b.png", "image/png", &format!("m-b{i}")),
            mac_file("c.pdf", "application/octet-stream", &format!("m-c{i}")),
        ];
        w.core.ui_say_files(&t, words, got, SayHow::Say, at);
        let c = w.core.next(win, "i1", at).unwrap().unwrap();
        let CmdKind::Say { text } = c.kind.clone() else {
            panic!("{:?}", c.kind)
        };
        let start = if words.is_empty() {
            "I put a file in for you: ".to_string()
        } else {
            format!("{words}\n\nI put a file in for you: ")
        };
        assert!(text.starts_with(&start), "{text}");
        assert_eq!(text.matches("I put a file in for you: ").count(), 3);
        assert_eq!(
            w.core.next(win, "i1", at),
            Ok(None),
            "one message, not four"
        );
        w.core.result(
            CmdResult {
                cmd_id: c.cmd_id,
                outcome: "delivered".into(),
                message: None,
            },
            at + 10,
        );
        w.event(
            win,
            EventKind::Prompt {
                origin: "pc".into(),
                text,
                attachments: None,
                images: None,
            },
            at + 20,
        );
        let msgs = w.core.task_detail(&t).messages.unwrap();
        assert_eq!(msgs.len(), i + 1, "told back: not twice");
        let last = serde_json::to_value(msgs.last().unwrap()).unwrap();
        assert_eq!(last["text"], words);
        assert_eq!(last["images"].as_array().unwrap().len(), 2);
        assert_eq!(last["attachments"], json!(["c.pdf"]));
    }
}

/// The note the computer adds for a Mac file is never a task's name; the same start in a person's own
/// sentence stays.
#[test]
fn i21_the_mac_file_note_is_not_the_persons_words() {
    use pocketpane_ledger::without_file_notes;
    let note = pocketpane_core::inbox::tell_window_local("/p/a.png", 2048);
    assert_eq!(without_file_notes(&format!("look\n\n{note}")), "look");
    let own = "I put a file in for you: check it";
    assert_eq!(without_file_notes(own), own);
}
