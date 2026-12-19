//! In the core: the person's tasks from before CouchShip come in from Claude Code's `listSessions`
//! at each start, as history; a task CouchShip has no conversation of shows the one read from
//! Claude Code's own record when opened, held in memory only. All data here is made up.

use pocketpane_core::claude_sessions::{Item, PastSession, PastTalk, to_detail};
use pocketpane_core::engine::*;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::{Who, WindowState};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000; // 2026-11-10T08:22:00Z
const DAY: u64 = 86_400_000;

fn fresh() -> Engine {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0 + 30 * DAY,
    )
}

fn past(id: &str, title: &str, cwd: &str, branch: Option<&str>, days_ago: u64) -> PastSession {
    let end = T0 + 30 * DAY - days_ago * DAY;
    PastSession {
        id: id.into(),
        title: title.into(),
        cwd: Some(cwd.into()),
        branch: branch.map(Into::into),
        created: Some(end - 3_600_000),
        modified: Some(end),
        said: Some(end),
        people: false,
    }
}

fn hello(e: &mut Engine, window: &str, cwd: &str, branch: &str, now: u64) -> String {
    e.hello(
        Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.13".into(),
            claude_version: None,
            surface: Some("terminal".into()),
            cwd: cwd.into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        },
        Some(branch.into()),
        now,
    );
    e.ledger().window(window).unwrap().task_id.clone()
}

fn item(t: &str, at: &str) -> Item {
    Item {
        t: t.into(),
        at: Some(at.into()),
        text: None,
        id: None,
        name: None,
        input: None,
        error: None,
    }
}

/// A made-up conversation as the helper hands it: asked, looked, ran a failing command, sent a
/// helper, changed a file, answered.
fn talk_items() -> Vec<Item> {
    let mut v = vec![];
    let mut you = item("you", "2026-11-30T02:00:00.000Z");
    you.text = Some("<system-reminder>x</system-reminder>\nfix the typos on the login page".into());
    v.push(you);
    let mut w = item("claude", "2026-11-30T02:00:05.000Z");
    w.text = Some("Let me look at the login page first.".into());
    v.push(w);
    let tool = |at: &str, id: &str, name: &str, kv: &[(&str, &str)]| {
        let mut x = item("tool", at);
        x.id = Some(id.into());
        x.name = Some(name.into());
        x.input = Some(
            kv.iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        );
        x
    };
    let result = |at: &str, id: &str, error: bool| {
        let mut x = item("result", at);
        x.id = Some(id.into());
        x.error = Some(error);
        x
    };
    v.push(tool(
        "2026-11-30T02:00:06.000Z",
        "c1",
        "Read",
        &[("file_path", "/w/app/src/login.tsx")],
    ));
    v.push(result("2026-11-30T02:00:07.000Z", "c1", false));
    v.push(tool(
        "2026-11-30T02:00:08.000Z",
        "c2",
        "Bash",
        &[("command", "npm test")],
    ));
    v.push(result("2026-11-30T02:00:20.000Z", "c2", true));
    v.push(tool(
        "2026-11-30T02:00:21.000Z",
        "c3",
        "Agent",
        &[("description", "check the same word elsewhere")],
    ));
    v.push(result("2026-11-30T02:01:00.000Z", "c3", false));
    v.push(tool(
        "2026-11-30T02:01:01.000Z",
        "c4",
        "Edit",
        &[("file_path", "/w/app/src/login.tsx")],
    ));
    v.push(result("2026-11-30T02:01:02.000Z", "c4", false));
    v.push(tool("2026-11-30T02:01:03.000Z", "c5", "TodoWrite", &[]));
    let mut done = item("claude", "2026-11-30T02:01:10.000Z");
    done.text = Some("Done, every loggin on the login page is now login.".into());
    v.push(done);
    // Put in the person's turn by others, never typed by them (these used to show as theirs).
    for (i, text) in [
        "<agent-message from=\"local_1\">the sub-window is done</agent-message>",
        "<task-notification>\n<status>completed</status>\n</task-notification>",
        "<scheduled-task name=\"check it is alive\">check once</scheduled-task>",
    ]
    .iter()
    .enumerate()
    {
        let mut x = item("you", &format!("2026-11-30T02:01:2{i}.000Z"));
        x.text = Some((*text).into());
        v.push(x);
    }
    let mut cmd = item("you", "2026-11-30T02:02:00.000Z");
    cmd.text = Some("<local-command-stdout>ok</local-command-stdout>".into());
    v.push(cmd);
    v
}

#[test]
fn tasks_from_before_come_in_once_as_closed_history() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    // One window CouchShip has seen since it was installed.
    let seen = hello(
        &mut e,
        "s-seen",
        "/w/app/.claude/worktrees/fix",
        "fix-login",
        now - DAY,
    );
    let cards_before = e.ledger().cards().len();
    let list = vec![
        past(
            "s-seen",
            "fix login",
            "/w/app/.claude/worktrees/fix",
            Some("fix-login"),
            1,
        ),
        // The same branch as the task seen: a conversation of its own is a task of its own (it went
        // into that task before).
        past(
            "s-old-fix",
            "fix login (day before)",
            "/w/app/.claude/worktrees/fix",
            Some("fix-login"),
            2,
        ),
        // A worktree of its own: a task of its own, under its title, in its repository's project.
        past(
            "s-new",
            "  add iPad   two columns ",
            "/w/app/.claude/worktrees/ipad",
            Some("ipad"),
            5,
        ),
        // No folder: left out.
        PastSession {
            cwd: None,
            ..past("s-nofolder", "x", "/", None, 3)
        },
    ];
    assert_eq!(e.past_sessions(list.clone(), now), 2);
    let l = e.ledger();
    let old_fix = l.window("s-old-fix").unwrap().task_id.clone();
    assert_ne!(
        old_fix, seen,
        "same branch, another conversation: another task"
    );
    assert_eq!(l.window("s-old-fix").unwrap().state, WindowState::Closed);
    let of = l.task(&old_fix).unwrap();
    assert_eq!(of.name, "fix login (day before)");
    assert!(of.history, "history, not on the home page");
    assert!(l.window("s-nofolder").is_none());
    let new = l.window("s-new").unwrap().task_id.clone();
    let t = l.task(&new).unwrap();
    assert_eq!(t.name, "add iPad two columns");
    assert_eq!(t.project, "app");
    assert_eq!(t.branch.as_deref(), Some("ipad"));
    assert_eq!(t.window, WindowState::Closed, "the window is not open");
    assert!(
        !t.busy && !t.unseen,
        "history: not at work, nothing new to look at"
    );
    assert!(t.history, "marked: the home page leaves it out");
    let s = &list[2];
    assert_eq!(
        t.started_at,
        Some(pocketpane_ledger::iso(s.created.unwrap()))
    );
    assert_eq!(t.last_activity, pocketpane_ledger::iso(s.modified.unwrap()));
    assert_eq!(
        t.last_turn_at,
        Some(t.last_activity.clone()),
        "sorted by when it last worked"
    );
    // The task seen keeps its window open and its own name.
    let st = l.task(&seen).unwrap();
    assert_eq!(st.window, WindowState::Open);
    assert!(!st.unseen);
    assert!(!st.history, "a task seen since CouchShip is not history");
    assert_eq!(e.ledger().cards().len(), cards_before, "no card");
    // The next start: nothing new.
    assert_eq!(e.past_sessions(list, now + 1000), 0);
}

#[test]
fn history_on_the_main_line_is_one_task_per_conversation() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let list = vec![
        past("m1", "read the log", "/w/app", Some("main"), 4),
        past("m2", "edit a note", "/w/app", Some("main"), 3),
    ];
    assert_eq!(e.past_sessions(list, now), 2);
    let l = e.ledger();
    assert_ne!(
        l.window("m1").unwrap().task_id,
        l.window("m2").unwrap().task_id
    );
}

#[test]
fn claudes_record_becomes_the_same_words_commands_and_steps() {
    let t = to_detail(&talk_items(), Some("/w/app"));
    let words: Vec<(Who, &str, Option<bool>)> = t
        .messages
        .iter()
        .map(|m| (m.who, m.text.as_str(), m.mid))
        .collect();
    assert_eq!(
        words,
        [
            (Who::You, "fix the typos on the login page", None),
            (
                Who::Claude,
                "Let me look at the login page first.",
                Some(true)
            ),
            (
                Who::Claude,
                "Done, every loggin on the login page is now login.",
                None
            ),
        ],
        "the person's words without what Claude Code added; a command's output, a helper's message, a schedule's run left out"
    );
    assert_eq!(t.commands.len(), 1);
    assert_eq!(t.commands[0].command, "npm test");
    assert_eq!(t.commands[0].error, Some(true));
    let steps: Vec<(&str, Option<&str>, Option<&str>)> = t
        .steps
        .iter()
        .map(|s| (s.kind.as_str(), s.file.as_deref(), s.what.as_deref()))
        .collect();
    assert_eq!(
        steps,
        [
            ("read", Some("src/login.tsx"), None),
            ("agent", None, Some("check the same word elsewhere")),
            ("edit", Some("src/login.tsx"), None),
        ]
    );
    assert_eq!(
        t.steps[1].done_at.as_deref(),
        Some("2026-11-30T02:01:00.000Z")
    );
}

#[test]
fn an_opened_task_shows_the_conversation_read_and_keeps_none_of_it() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    e.past_sessions(
        vec![past(
            "s1",
            "fix login",
            "/w/app/.claude/worktrees/fix",
            Some("fix"),
            8,
        )],
        now,
    );
    let task = e.ledger().window("s1").unwrap().task_id.clone();
    e.set_past_reader(true);
    e.ask_past(&task, now);
    let jobs = e.take_jobs();
    let job = match jobs.as_slice() {
        [Job::Past(p)] => p.clone(),
        other => panic!("one read: {other:?}"),
    };
    assert_eq!(
        job.windows,
        [(
            "s1".to_string(),
            Some("/w/app/.claude/worktrees/fix".to_string())
        )]
    );
    assert_eq!(e.task_detail(&task).past.as_deref(), Some("reading"));
    // Asked again while it is read: not read twice.
    e.ask_past(&task, now + 1000);
    assert!(e.take_jobs().is_empty());

    e.past_read(
        &job,
        Ok(to_detail(
            &talk_items(),
            Some("/w/app/.claude/worktrees/fix"),
        )),
        now + 2000,
    );
    let d = e.task_detail(&task);
    assert_eq!(d.past.as_deref(), Some("read"));
    assert_eq!(d.messages.as_ref().unwrap().len(), 3);
    assert_eq!(d.commands.as_ref().unwrap().len(), 1);
    assert_eq!(d.steps.as_ref().unwrap().len(), 3);
    assert_eq!(d.earlier, Some(0));
    // Scrolling up: the older part, from the same conversation.
    let before = d.messages.as_ref().unwrap()[2].at.clone();
    let page = e.detail_before(&task, &before);
    assert_eq!(page["messages"].as_array().unwrap().len(), 2);
    // Kept nowhere: not in the saved state, not as a stored detail.
    assert!(!e.save().contains("login page"), "not in the saved state");
    assert!(
        e.detail_json(&task)
            .is_none_or(|j| !j.contains("login page")),
        "not a stored detail"
    );
    // Opened again soon: what was read is shown, not read again.
    e.ask_past(&task, now + 60_000);
    assert!(e.take_jobs().is_empty());
    // Later: read again (it may have gone on elsewhere), what was read stays shown meanwhile.
    e.ask_past(&task, now + 2000 + PAST_FRESH);
    assert_eq!(e.take_jobs().len(), 1);
    assert_eq!(e.task_detail(&task).past.as_deref(), Some("read"));
}

#[test]
fn nothing_kept_or_no_helper_says_why() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    e.past_sessions(
        vec![past(
            "s1",
            "old",
            "/w/app/.claude/worktrees/a",
            Some("a"),
            29,
        )],
        now,
    );
    let task = e.ledger().window("s1").unwrap().task_id.clone();
    // Until the daemon says, nothing is said (tests, an older core's details unchanged).
    assert_eq!(e.task_detail(&task).past, None);
    e.set_past_reader(true);
    e.ask_past(&task, now);
    let job = match e.take_jobs().pop() {
        Some(Job::Past(p)) => p,
        other => panic!("{other:?}"),
    };
    // Read empty while the task is 29 days old: not why, nothing said.
    e.past_read(&job, Ok(PastTalk::default()), now + 1000);
    assert_eq!(e.task_detail(&task).past, None);
    // Two days later it is past Claude Code's 30 days: that is why.
    let now = now + 2 * DAY;
    e.ask_past(&task, now);
    let job = match e.take_jobs().pop() {
        Some(Job::Past(p)) => p,
        other => panic!("{other:?}"),
    };
    e.past_read(&job, Ok(PastTalk::default()), now + 1000);
    assert_eq!(
        e.task_detail(&task).past.as_deref(),
        Some("none"),
        "Claude Code keeps nothing of it"
    );
    e.ask_past(&task, now + 1000 + PAST_FRESH);
    let job = match e.take_jobs().pop() {
        Some(Job::Past(p)) => p,
        other => panic!("{other:?}"),
    };
    e.past_read(&job, Err("boom".into()), now + 2000 + PAST_FRESH);
    assert_eq!(e.task_detail(&task).past.as_deref(), Some("failed"));

    let mut intel = fresh();
    intel.past_sessions(
        vec![past(
            "s1",
            "old",
            "/w/app/.claude/worktrees/a",
            Some("a"),
            2,
        )],
        now,
    );
    let task = intel.ledger().window("s1").unwrap().task_id.clone();
    intel.set_past_reader(false);
    intel.ask_past(&task, now);
    assert!(intel.take_jobs().is_empty(), "no helper: nothing to run");
    assert_eq!(
        intel.task_detail(&task).past.as_deref(),
        Some("unsupported")
    );
}

#[test]
fn a_task_with_its_own_conversation_is_not_read() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let task = hello(&mut e, "w1", "/w/app/.claude/worktrees/b", "b", now);
    e.events(
        Events {
            window: "w1".into(),
            instance: "i1".into(),
            events: vec![Event {
                seq: 1,
                at: now + 1,
                kind: EventKind::Prompt {
                    origin: "pc".into(),
                    text: "start".into(),
                    attachments: None,
                    images: None,
                },
            }],
        },
        now + 1,
    )
    .unwrap();
    e.set_past_reader(true);
    e.ask_past(&task, now + 2);
    assert!(e.take_jobs().is_empty(), "CouchShip has its conversation");
    assert_eq!(e.task_detail(&task).past, None);
}

/// On a real Mac, read only (measured): `COUCHSHIP_HELPER_DIR=<a built helper folder> cargo test --test
/// past_tasks -- --ignored --nocapture`. Lists the person's tasks with the helper, takes them
/// all in as on a first install, opens the oldest-but-one task with the most windows the way the
/// Mac's "open details" does (`ask_past`, the read, `task_detail`), scrolls up once, and checks
/// nothing read was kept. Prints counts and times only, never words.
#[test]
#[ignore]
fn on_this_mac_read_only() {
    let Some(dir) = pocketpane_core::claude_sessions::helper_dir() else {
        panic!("set COUCHSHIP_HELPER_DIR to a built helper folder");
    };
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let env: Vec<(String, String)> = std::env::vars().collect();
    let t = std::time::Instant::now();
    let mut list = rt
        .block_on(pocketpane_core::claude_sessions::list(&dir, &env))
        .unwrap();
    let list_ms = t.elapsed().as_millis();
    // Each that comes in: its last message's time (2026-12-08: the file's time is not it).
    let want = fresh().past_to_time(&list);
    let t = std::time::Instant::now();
    let said = rt.block_on(pocketpane_core::claude_sessions::last_said(
        &dir, &env, &want,
    ));
    println!(
        "last message times of {} sessions read in {} ms ({} found)",
        want.len(),
        t.elapsed().as_millis(),
        said.len()
    );
    for s in &mut list {
        s.said = said.get(&s.id).copied();
    }
    let n = list.len();
    // With `COUCHSHIP_KNOWN_WINDOWS` (a file of the ledger's window ids, one a line): how many that
    // ledger would take in.
    if let Ok(f) = std::env::var("COUCHSHIP_KNOWN_WINDOWS") {
        let known: std::collections::HashSet<String> = std::fs::read_to_string(f)
            .unwrap()
            .lines()
            .map(String::from)
            .collect();
        let skip = automated_sessions(&list);
        let auto = list.iter().filter(|s| skip.contains(&s.id)).count();
        let new = list
            .iter()
            .filter(|s| s.cwd.is_some() && !skip.contains(&s.id) && !known.contains(&s.id))
            .count();
        println!("left out as not started by a person: {auto}; would come in on this Mac: {new}");
    }
    let now = list.iter().filter_map(|s| s.modified).max().unwrap() + 60_000;
    let mut e = fresh();
    let t = std::time::Instant::now();
    let came = e.past_sessions(list, now);
    let take_ms = t.elapsed().as_millis();
    let tasks = e.ledger().tasks().len();
    println!("listed {n} in {list_ms} ms; {came} came in as {tasks} tasks in {take_ms} ms");
    assert!(
        e.ledger()
            .tasks()
            .iter()
            .all(|t| !t.task.unseen && !t.task.busy)
    );
    assert!(e.ledger().cards().is_empty());
    // Tasks last worked on more than a week ago: the one with the most windows, and the biggest
    // of one window.
    let week = now - 7 * DAY;
    let old: Vec<(String, usize)> = e
        .ledger()
        .tasks()
        .iter()
        .filter(|t| pocketpane_ledger::parse_iso(&t.task.last_activity).is_some_and(|a| a < week))
        .map(|t| {
            (
                t.task.id.clone(),
                t.task.windows.as_ref().map_or(0, Vec::len),
            )
        })
        .collect();
    let most = old.iter().max_by_key(|t| t.1).unwrap().0.clone();
    let one = old
        .iter()
        .filter(|t| t.1 == 1)
        .nth(old.len() / 7)
        .unwrap()
        .0
        .clone();
    e.set_past_reader(true);
    for pick in [most, one] {
        e.ask_past(&pick, now);
        let Some(Job::Past(job)) = e.take_jobs().pop() else {
            panic!("no read asked for");
        };
        let t = std::time::Instant::now();
        let mut talk = PastTalk::default();
        let talks = rt
            .block_on(pocketpane_core::claude_sessions::read(
                &dir,
                &env,
                &job.windows,
            ))
            .unwrap();
        for t in &talks {
            let folder = job
                .windows
                .iter()
                .find(|(w, _)| *w == t.id)
                .and_then(|(_, f)| f.as_deref());
            talk.join(to_detail(&t.items, folder));
        }
        let read_ms = t.elapsed().as_millis();
        let sample = talk
            .messages
            .first()
            .map(|m| m.text.chars().take(30).collect::<String>());
        e.past_read(&job, Ok(talk), now + 1);
        let d = e.task_detail(&pick);
        let size = serde_json::to_string(&d).unwrap().len();
        println!(
            "opened a task of {} windows ({} read): read in {read_ms} ms; {} words, {} commands, {} steps, {} KB for the Mac; past = {:?}",
            e.ledger()
                .task(&pick)
                .and_then(|t| t.windows.as_ref())
                .map_or(0, Vec::len),
            job.windows.len(),
            d.messages.as_ref().map_or(0, Vec::len),
            d.commands.as_ref().map_or(0, Vec::len),
            d.steps.as_ref().map_or(0, Vec::len),
            size / 1024,
            d.past
        );
        if let Some(ms) = d.messages.as_ref().filter(|m| m.len() > 3) {
            let page = e.detail_before(&pick, &ms[ms.len() - 3].at);
            println!(
                "scrolled up: {} words, {} still earlier, {} KB",
                page["messages"].as_array().map_or(0, Vec::len),
                page["earlier"],
                serde_json::Value::Object(page.clone()).to_string().len() / 1024
            );
        }
        if let Some(s) = sample.filter(|s| s.chars().count() >= 8) {
            assert!(!e.save().contains(&s), "not in the saved state");
            assert!(
                e.detail_json(&pick).is_none_or(|j| !j.contains(&s)),
                "not a stored detail"
            );
            println!("nothing read was kept");
        }
    }
}

#[test]
fn only_tasks_a_person_started_come_in() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let mut list = vec![
        // Experiments in temporary folders and CouchShip's own daily runs.
        past("tmp1", "try it", "/private/tmp/pp-c8-work", None, 3),
        past("tmp2", "try it", "/tmp/cs-gap-work", None, 3),
        past(
            "daily",
            "what to do today",
            "/h/Library/Application Support/CouchShip/daily",
            None,
            3,
        ),
        // Twice the same name: a person may well do that.
        past(
            "h1",
            "fix login",
            "/w/app/.claude/worktrees/a",
            Some("a"),
            4,
        ),
        past(
            "h2",
            "fix login",
            "/w/app/.claude/worktrees/b",
            Some("b"),
            3,
        ),
    ];
    // A schedule: the same name in the same project, again and again, in one folder without a branch.
    for i in 0..5 {
        list.push(past(
            &format!("cron{i}"),
            "support: check it is alive (every 15 minutes)",
            "/w/app/.claude/worktrees/w",
            Some("HEAD"),
            2,
        ));
    }
    let skip = automated_sessions(&list);
    assert_eq!(skip.len(), 8);
    assert_eq!(e.past_sessions(list, now), 2);
    assert!(e.ledger().window("h1").is_some() && e.ledger().window("h2").is_some());
    assert!(
        e.ledger().window("cron0").is_none()
            && e.ledger().window("tmp1").is_none()
            && e.ledger().window("daily").is_none()
    );
}

#[test]
fn a_window_just_opened_with_nothing_said_says_nothing() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let task = hello(&mut e, "w1", "/w/app/.claude/worktrees/c", "c", now);
    e.set_past_reader(true);
    e.ask_past(&task, now);
    let job = match e.take_jobs().pop() {
        Some(Job::Past(p)) => p,
        other => panic!("{other:?}"),
    };
    e.past_read(&job, Ok(PastTalk::default()), now + 500);
    assert_eq!(
        e.task_detail(&task).past,
        None,
        "not \"Claude keeps only the last 30 days\""
    );
}

#[test]
fn history_ends_when_a_window_of_it_opens() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    e.past_sessions(
        vec![past(
            "s1",
            "old",
            "/w/app/.claude/worktrees/d",
            Some("d"),
            5,
        )],
        now,
    );
    let task = e.ledger().window("s1").unwrap().task_id.clone();
    assert!(e.ledger().task(&task).unwrap().history);
    // Carried on (brought back, or opened again in Claude): its plugin says hello.
    hello(&mut e, "s1", "/w/app/.claude/worktrees/d", "d", now + 1000);
    let t = e.ledger().task(&task).unwrap();
    assert!(!t.history && t.window == WindowState::Open);
}

/// 2026-12-08, on one Mac: 1,261 sessions' files were touched at one moment, and
/// tasks that came in showed that as when they were last worked in. Their last message's time is
/// used, else when they started; those that came in with the file's time are put right once.
#[test]
fn the_last_message_says_when_it_was_last_worked_in() {
    let now = T0 + 30 * DAY;
    let touched = now - DAY; // the moment the files were touched
    let mut s = past(
        "s1",
        "H3 evaluate the self-built plan",
        "/w/app/.claude/worktrees/h3",
        Some("h3"),
        20,
    );
    s.modified = Some(touched);
    let real = s.said.unwrap();
    let mut no_words = past("s2", "empty", "/w/app/.claude/worktrees/e", Some("e"), 10);
    no_words.modified = Some(touched);
    no_words.said = None;
    let mut e = fresh();
    assert_eq!(
        e.past_to_time(&[s.clone(), no_words.clone()]).len(),
        2,
        "both read"
    );
    e.past_sessions(vec![s.clone(), no_words.clone()], now);
    let t = |e: &Engine, w: &str| {
        let id = e.ledger().window(w).unwrap().task_id.clone();
        e.ledger().task(&id).unwrap().clone()
    };
    assert_eq!(t(&e, "s1").last_activity, pocketpane_ledger::iso(real));
    assert_eq!(
        t(&e, "s1").last_turn_at.as_deref(),
        Some(pocketpane_ledger::iso(real).as_str())
    );
    assert_eq!(
        t(&e, "s2").last_activity,
        pocketpane_ledger::iso(no_words.created.unwrap()),
        "no message: when it started"
    );
    assert!(
        e.past_to_time(&[s.clone()]).is_empty(),
        "came in right: not read again"
    );

    // Taken in by the version before, with the file's time.
    let mut old = fresh();
    let mut as_before = s.clone();
    as_before.said = Some(touched);
    old.past_sessions(vec![as_before], now);
    assert_eq!(t(&old, "s1").last_activity, pocketpane_ledger::iso(touched));
    assert_eq!(old.past_to_time(&[s.clone()]).len(), 1, "to be put right");
    old.past_sessions(vec![s.clone()], now + 1000);
    let fixed = t(&old, "s1");
    assert_eq!(fixed.last_activity, pocketpane_ledger::iso(real));
    assert_eq!(
        fixed.last_turn_at.as_deref(),
        Some(pocketpane_ledger::iso(real).as_str())
    );
    assert!(fixed.history);
    assert!(old.past_to_time(&[s.clone()]).is_empty(), "put right once");
    // A task carried on since is not history any more: its time is its own, left alone.
    hello(
        &mut old,
        "s1",
        "/w/app/.claude/worktrees/h3",
        "h3",
        now + 2000,
    );
    assert!(old.past_to_time(&[s]).is_empty());
}

/// A window that was open when CouchShip came. Its task takes the session's real start, and when
/// opened the part said before CouchShip is read from Claude Code's record and put before what
/// CouchShip has, the words both have shown once.
#[test]
fn a_window_open_when_couchship_came_shows_the_part_before() {
    let mut e = fresh();
    let now = T0 + 30 * DAY; // CouchShip set up now
    let task = hello(&mut e, "w1", "/w/app/.claude/worktrees/b", "b", now + 1000);
    e.events(
        Events {
            window: "w1".into(),
            instance: "i1".into(),
            events: vec![Event {
                seq: 1,
                at: now + 2000,
                kind: EventKind::Prompt {
                    origin: "pc".into(),
                    text: "carry on".into(),
                    attachments: None,
                    images: None,
                },
            }],
        },
        now + 2000,
    )
    .unwrap();
    // The next start lists it: it began two hours before CouchShip.
    let mut s = past(
        "w1",
        "fix login",
        "/w/app/.claude/worktrees/b",
        Some("b"),
        0,
    );
    s.created = Some(now - 2 * 3_600_000);
    e.past_sessions(vec![s], now + 3000);
    let started = e.ledger().task(&task).unwrap().started_at.clone();
    assert_eq!(
        started.as_deref(),
        Some(pocketpane_ledger::iso(now - 2 * 3_600_000).as_str()),
        "started when the session did"
    );

    e.set_past_reader(true);
    e.ask_past(&task, now + 4000);
    let job = match e.take_jobs().pop() {
        Some(Job::Past(p)) => p,
        other => panic!("CouchShip has only the later part, so it is read: {other:?}"),
    };
    assert_eq!(e.task_detail(&task).past.as_deref(), Some("reading"));
    let at = |ms: u64| pocketpane_ledger::iso(ms);
    let mut you = item("you", &at(now - 2 * 3_600_000));
    you.text = Some("look at the login page first".into());
    let mut said = item("claude", &at(now - 2 * 3_600_000 + 5000));
    said.text = Some("Looked, there are two typos.".into());
    // The same words CouchShip has, a moment earlier in Claude Code's record.
    let mut twin = item("you", &at(now + 1500));
    twin.text = Some("carry on".into());
    e.past_read(
        &job,
        Ok(to_detail(
            &[you, said, twin],
            Some("/w/app/.claude/worktrees/b"),
        )),
        now + 5000,
    );
    let d = e.task_detail(&task);
    assert_eq!(d.past.as_deref(), Some("read"));
    let words: Vec<&str> = d
        .messages
        .as_ref()
        .unwrap()
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(
        words,
        [
            "look at the login page first",
            "Looked, there are two typos.",
            "carry on"
        ]
    );
    assert!(
        !e.save().contains("look at the login page first"),
        "what was read is not kept"
    );
}

/// The usage from before CouchShip goes to the task each session came in as; the runs of a
/// schedule, which do not come in, go together under their project and name.
#[test]
fn usage_from_before_goes_to_its_task() {
    use pocketpane_core::claude_sessions::PastUsage;
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let mut list = vec![past(
        "s1",
        "fix login",
        "/w/app/.claude/worktrees/fix",
        Some("fix"),
        8,
    )];
    for i in 0..4 {
        let mut s = past(&format!("cron{i}"), "check it is alive", "/w/ops", None, 3);
        s.created = Some(now - 3 * DAY + i * 900_000);
        list.push(s);
    }
    let (before, want) = e.past_usage_wanted(&list).expect("not read yet");
    assert_eq!(before, now);
    assert_eq!(want.len(), 5);
    e.past_sessions(list.clone(), now);
    let task = e.ledger().window("s1").unwrap().task_id.clone();
    let r = |at: u64, n: u64| {
        (
            at,
            "claude-sonnet-5-5".to_string(),
            n,
            0,
            0,
            0,
            String::new(),
        )
    };
    let mut read = vec![PastUsage {
        id: "s1".into(),
        r: vec![r(now - 8 * DAY, 1_000_000)],
        cwd: None,
    }];
    for i in 0..4 {
        read.push(PastUsage {
            id: format!("cron{i}"),
            r: vec![r(now - 3 * DAY + i * 900_000 + 1, 500_000)],
            cwd: None,
        });
    }
    e.past_usage(&list, read, now + 1);
    assert!(e.past_usage_wanted(&list).is_none(), "read once");
    assert_eq!(e.usage().task_total(&task).tokens, 1_000_000);
    assert_eq!(
        e.ledger()
            .task(&task)
            .unwrap()
            .usage
            .as_ref()
            .map(|u| u.tokens),
        Some(1_000_000),
        "its row shows it"
    );
    let all = e.usage_report(
        &pocketpane_core::usage::Ask {
            range: "all".into(),
            task_id: None,
        },
        now + 2,
    );
    let tasks = all["by_task"].as_array().unwrap();
    assert_eq!(tasks.len(), 2, "the schedule's runs are one row");
    let cron = tasks
        .iter()
        .find(|t| t["name"] == "check it is alive")
        .unwrap();
    assert_eq!(cron["tok"]["in"], 2_000_000);
    assert_eq!(cron["project"], "ops");
    assert!(
        !e.save().contains("check-alive conversation"),
        "numbers only"
    );
}

/// `claude -p` runs the plugin was not in (2026-12-11): counted under one row per project, not as
/// tasks; a run the plugin reported and the requests a forked session copied from the other one are
/// not counted again.
#[test]
fn runs_without_the_plugin_are_counted_once() {
    use pocketpane_core::claude_sessions::PastUsage;
    let mut e = fresh();
    let now = T0 + 30 * DAY; // the install
    let task = hello(&mut e, "live", "/w/site", "main", now + 1000);
    let usage = |seq: u64| Event {
        seq,
        at: now + 1000 + seq,
        kind: EventKind::Usage {
            model: "claude-sonnet-5-5".into(),
            input_tokens: 100,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            agent: None,
        },
    };
    e.events(
        Events {
            window: "live".into(),
            instance: "i1".into(),
            events: vec![usage(1), usage(2)],
        },
        now + 2000,
    )
    .unwrap();
    let began = |id: &str, cwd: &str, created: u64| {
        let mut s = past(id, "", cwd, None, 0);
        s.created = Some(created);
        s
    };
    let list = vec![
        began("live", "/w/site", now + 900),
        began("safe1", "/w/site", now + 10_000),
        began("safe2", "/w/site", now + 20_000),
        began("forked", "/w/ops", now + 30_000),
    ];
    let want: Vec<String> = e
        .late_usage_wanted(&list)
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert_eq!(want, ["safe1", "safe2", "forked"]);
    let r = |at: u64, n: u64| {
        (
            at,
            "claude-sonnet-5-5".to_string(),
            n,
            0,
            0,
            0,
            String::new(),
        )
    };
    let read = vec![
        PastUsage {
            id: "safe1".into(),
            r: vec![r(now + 10_001, 1_000)],
            cwd: None,
        },
        PastUsage {
            id: "safe2".into(),
            r: vec![r(now + 20_001, 2_000)],
            cwd: None,
        },
        PastUsage {
            id: "forked".into(),
            r: vec![r(now + 1001, 100), r(now + 30_001, 5_000)],
            cwd: None,
        },
    ];
    let tasks = e.ledger().tasks().len();
    e.late_usage(&list, read.clone(), now + 60_000, now + 180_000);
    e.late_usage(&list, read, now + 120_000, now + 240_000);
    assert_eq!(e.ledger().tasks().len(), tasks, "no tasks of theirs");
    let all = e.usage_report(
        &pocketpane_core::usage::Ask {
            range: "all".into(),
            task_id: None,
        },
        now + 240_000,
    );
    assert_eq!(all["total"]["tok"]["in"], 8_200, "{all}");
    let rows = all["by_task"].as_array().unwrap();
    assert_eq!(rows.len(), 3, "{rows:?}");
    let row = |p: &str, n: &str| {
        rows.iter()
            .find(|t| t["project"] == p && t["name"] == n)
            .unwrap_or_else(|| panic!("no {n} in {p}: {rows:?}"))["tok"]["in"]
            .clone()
    };
    assert_eq!(row("site", "claude -p"), 3_000);
    assert_eq!(row("ops", "claude -p"), 5_000);
    assert_eq!(e.usage().task_total(&task).tokens, 200);
    assert_eq!(e.ledger().computer().unwrap().today_tokens, Some(8_200));
}

// ================================================================ usage from before

/// A Mac that read its usage from before the old way (through `getSessionMessages`: only what came after the last
/// compaction) reads it once more with the new version; read the new way, not again; and only what came before the
/// install counts, so what was counted since is never counted twice.
#[test]
fn usage_read_the_old_way_is_read_again_once() {
    use pocketpane_core::usage::{PAST_READING, PastReq, Usage};
    let mut u = Usage::new(T0, 0);
    let mut kept = serde_json::to_value(&u).unwrap();
    // As an older version kept it: read, without the way it was read.
    kept["past_done"] = serde_json::json!(true);
    kept.as_object_mut().unwrap().remove("past_v");
    let old: Usage = serde_json::from_value(kept).unwrap();
    assert!(old.past_wanted(), "read the old way: once more");
    const { assert!(PAST_READING >= 2) };
    u.set_past(vec![PastReq {
        at: T0 - DAY,
        project: "app".into(),
        task: "t1".into(),
        model: "claude-sonnet-4-5".into(),
        agent: None,
        tokens: Default::default(),
    }]);
    assert!(!u.past_wanted(), "read the new way: not again");
}

/// The helper reads Claude Code's record files for the usage from before (relaxed to get the usage right), every
/// request once: before the last compaction too, one request split into lines once, the subagents' as subagents,
/// lines it cannot read skipped. Nothing of the conversation in what it says. Run with a built helper:
/// `COUCHSHIP_HELPER_DIR=… cargo test -p pocketpane-core --test past_tasks -- --ignored helper_reads_the_record`.
#[test]
#[ignore]
fn helper_reads_the_record_files_for_usage() {
    let Some(dir) = pocketpane_core::claude_sessions::helper_dir() else {
        panic!("set COUCHSHIP_HELPER_DIR to a built helper folder");
    };
    let home = std::env::temp_dir().join(format!("pp-usage-record-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    let id = "5e9f35a4-0000-4000-8000-00000000c0de";
    let proj = home.join("projects").join("-w-app");
    std::fs::create_dir_all(proj.join(id).join("subagents")).unwrap();
    let a = |msg: &str, at: &str, model: &str, out: u64, words: &str| {
        serde_json::json!({ "type": "assistant", "timestamp": at, "uuid": format!("u{msg}{out}"),
            "message": { "id": msg, "model": model, "content": [{ "type": "text", "text": words }],
                         "usage": { "input_tokens": 10, "output_tokens": out, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 5 } } })
        .to_string()
    };
    let main = [
        a("msg_1", "2026-12-10T10:00:00Z", "claude-opus-4-5", 7, "SECRET-WORDS-ONE"),
        // One request split into two lines, the same usage on each: once.
        a("msg_2", "2026-12-10T10:01:00Z", "claude-opus-4-5", 9, "part one"),
        a("msg_2", "2026-12-10T10:01:01Z", "claude-opus-4-5", 9, "part two"),
        serde_json::json!({ "type": "system", "subtype": "compact_boundary", "timestamp": "2026-12-10T11:00:00Z" }).to_string(),
        "{ this line is broken \"usage\" \"assistant\"".to_string(),
        a("msg_3", "2026-12-10T12:00:00Z", "claude-sonnet-4-5", 3, "after the compaction"),
        // After the cut: not counted.
        a("msg_4", "2026-12-20T12:00:00Z", "claude-sonnet-4-5", 3, "too late"),
    ];
    std::fs::write(proj.join(format!("{id}.jsonl")), main.join("\n")).unwrap();
    std::fs::write(
        proj.join(id).join("subagents").join("agent-abc123.jsonl"),
        a(
            "msg_s1",
            "2026-12-10T10:30:00Z",
            "claude-haiku-4-5",
            2,
            "the helper's words",
        ),
    )
    .unwrap();
    let mut env: Vec<(String, String)> = std::env::vars()
        .filter(|(k, _)| k != "CLAUDE_CONFIG_DIR")
        .collect();
    env.push(("CLAUDE_CONFIG_DIR".into(), home.to_string_lossy().into()));
    let before = 1_797_000_000_000; // 2026-12-14
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let read = rt
        .block_on(pocketpane_core::claude_sessions::usage(
            &dir,
            &env,
            before,
            &[(id.to_string(), Some("/w/app".to_string()))],
        ))
        .unwrap();
    let r = &read[0].r;
    let mut ids: Vec<(String, u64, String)> =
        r.iter().map(|x| (x.1.clone(), x.3, x.6.clone())).collect();
    ids.sort();
    assert_eq!(
        ids,
        vec![
            ("claude-haiku-4-5".into(), 2, "abc123".into()),
            ("claude-opus-4-5".into(), 7, String::new()),
            ("claude-opus-4-5".into(), 9, String::new()),
            ("claude-sonnet-4-5".into(), 3, String::new()),
        ],
        "before and after the compaction, the split one once, the subagent's, the broken line skipped, the late one left out"
    );
    let all = format!("{r:?}");
    assert!(
        !all.contains("SECRET") && !all.contains("part one"),
        "no words of the conversation"
    );
    // One the person's task list does not have (a program's own `claude -p` run, a file the list skips): read by
    // `usage_rest` with the folder it was opened in, so the money of those counts too.
    let other = "7c0ffee0-0000-4000-8000-0000000000aa";
    let mut line = serde_json::from_str::<serde_json::Value>(&a(
        "msg_o1",
        "2026-12-11T09:00:00Z",
        "claude-haiku-4-5",
        4,
        "OTHER-WORDS",
    ))
    .unwrap();
    line["cwd"] = serde_json::json!("/w/daily");
    std::fs::write(proj.join(format!("{other}.jsonl")), line.to_string()).unwrap();
    let rest = rt
        .block_on(pocketpane_core::claude_sessions::usage_rest(
            &dir, &env, before,
        ))
        .unwrap();
    let o = rest
        .iter()
        .find(|u| u.id == other)
        .expect("the unlisted one is read");
    assert_eq!(o.cwd.as_deref(), Some("/w/daily"));
    assert_eq!(o.r.len(), 1);
    assert!(
        !format!("{rest:?}").contains("OTHER-WORDS"),
        "no words of the conversation"
    );
    let _ = std::fs::remove_dir_all(&home);
}

/// A session forked from another (or carried on in a new one) copies the earlier requests into its own record, the same
/// time and tokens: the money was spent once, so the usage from before counts them once, though the helper reads the two
/// in different runs (on a real Mac three copies of one conversation made one day read twice
/// what was spent).
#[test]
fn usage_from_before_counts_a_forked_sessions_copies_once() {
    use pocketpane_core::claude_sessions::PastUsage;
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let list = vec![
        past("s1", "fix login", "/w/app", None, 8),
        past("s2", "fix login (fork)", "/w/app", None, 7),
    ];
    let (_, want) = e.past_usage_wanted(&list).expect("not read yet");
    assert_eq!(want.len(), 2);
    e.past_sessions(list.clone(), now);
    let r = |at: u64, n: u64| {
        (
            at,
            "claude-sonnet-5-5".to_string(),
            n,
            0,
            0,
            0,
            String::new(),
        )
    };
    let read = vec![
        PastUsage {
            id: "s1".into(),
            r: vec![r(now - 8 * DAY, 1_000), r(now - 8 * DAY + 60_000, 2_000)],
            cwd: None,
        },
        // The fork: the two it copied, then one of its own.
        PastUsage {
            id: "s2".into(),
            r: vec![
                r(now - 8 * DAY, 1_000),
                r(now - 8 * DAY + 60_000, 2_000),
                r(now - 7 * DAY, 4_000),
            ],
            cwd: None,
        },
    ];
    e.past_usage(&list, read, now + 1);
    let all = e.usage_report(
        &pocketpane_core::usage::Ask {
            range: "all".into(),
            task_id: None,
        },
        now + 2,
    );
    let total: u64 = all["by_task"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["tok"]["in"].as_u64().unwrap())
        .sum();
    assert_eq!(total, 7_000, "the copies once, the fork's own once");
}

/// A person's window whose plugin could not tell the core some requests (the core was away: restarting, updating):
/// they are filled in from Claude Code's record every reading, each request once whichever comes first, the plugin
/// or the record (on a real Mac the core's restart on 12-10 lost a tenth of that day).
#[test]
fn what_a_plugin_could_not_tell_is_filled_in_from_the_record() {
    use pocketpane_core::claude_sessions::PastUsage;
    let mut e = fresh();
    let now = T0 + 30 * DAY; // the install
    let task = hello(&mut e, "w1", "/w/site", "main", now + 500);
    let told = |e: &mut Engine, seq: u64, at: u64, n: u64| {
        e.events(
            Events {
                window: "w1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq,
                    at,
                    kind: EventKind::Usage {
                        model: "claude-sonnet-5-5".into(),
                        input_tokens: n,
                        output_tokens: 0,
                        cache_read_input_tokens: 0,
                        cache_creation_input_tokens: 0,
                        agent: None,
                    },
                }],
            },
            at + 10,
        )
        .unwrap();
    };
    let r = |at: u64, n: u64| {
        (
            at,
            "claude-sonnet-5-5".to_string(),
            n,
            0,
            0,
            0,
            String::new(),
        )
    };
    let mut s = past("w1", "", "/w/site", None, 0);
    s.created = Some(now + 400);
    s.people = true;
    let list = vec![s];
    assert!(
        e.late_usage_wanted(&list).is_empty(),
        "a person's window is no program's run"
    );
    assert_eq!(e.fill_usage_wanted(&list).len(), 1);
    let total = |e: &Engine| {
        let all = e.usage_report(
            &pocketpane_core::usage::Ask {
                range: "all".into(),
                task_id: None,
            },
            now + DAY / 2,
        );
        all["total"]["tok"]["in"].as_u64().unwrap()
    };
    told(&mut e, 1, now + 1_001, 100);
    told(&mut e, 2, now + 1_002, 200);
    // The first reading only sets where the filling starts: what came before was told without marks.
    let mut rec = vec![r(now + 100, 50), r(now + 1_001, 100), r(now + 1_002, 200)];
    let read = |rec: &Vec<_>| {
        vec![PastUsage {
            id: "w1".into(),
            r: rec.clone(),
            cwd: None,
        }]
    };
    assert_eq!(
        e.fill_usage(&list, &read(&rec), now + 60_000, now + 180_000),
        0
    );
    e.late_usage(&list, read(&rec), now + 60_000, now + 180_000);
    assert_eq!(
        total(&e),
        300,
        "the fork's copy from before the session is not its own"
    );
    // The core away: one request the plugin could not tell; one it told.
    rec.push(r(now + 70_000, 400));
    told(&mut e, 3, now + 80_000, 800);
    rec.push(r(now + 80_000, 800));
    assert_eq!(
        e.fill_usage(&list, &read(&rec), now + 120_000, now + 240_000),
        1
    );
    e.late_usage(&list, read(&rec), now + 120_000, now + 240_000);
    assert_eq!(total(&e), 1_500);
    // The record first, the plugin late: once.
    rec.push(r(now + 130_000, 1_600));
    assert_eq!(
        e.fill_usage(&list, &read(&rec), now + 200_000, now + 320_000),
        1
    );
    e.late_usage(&list, read(&rec), now + 200_000, now + 320_000);
    told(&mut e, 4, now + 210_000, 1_600);
    assert_eq!(total(&e), 3_100);
    // Read again: nothing new.
    assert_eq!(
        e.fill_usage(&list, &read(&rec), now + 300_000, now + 420_000),
        0
    );
    assert_eq!(total(&e), 3_100);
    assert_eq!(
        e.usage().task_total(&task).tokens,
        3_100,
        "on the window's task"
    );
}

// ---- after a fresh install: old tasks' folders join the project list, listed first and timed later, the first day's suggestion reads the conversations from before the install ----

/// A made-up project folder that exists (a git repository), under the tests' own folder.
fn real_project(name: &str) -> String {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join("past-1218")
        .join(name);
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    dir.to_string_lossy().into_owned()
}

#[test]
fn past_tasks_folders_become_projects() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let app = real_project("app");
    let shop = real_project("shop");
    let list = vec![
        past("s1", "homepage redesign", &app, Some("main"), 5),
        past(
            "s2",
            "fix login",
            &format!("{app}/.claude/worktrees/fix-login-1a2b3c"),
            Some("fix-login"),
            1,
        ),
        past("s3", "order page", &shop, Some("main"), 9),
        // Gone, and an app's own scratch folder: not projects.
        past("s4", "old", "/w/gone-away-7f3e", None, 2),
        past(
            "s5",
            "one question",
            &format!(
                "{}/Library/Application Support/Claude/scratch-workspaces/x/scratch-1",
                env!("CARGO_TARGET_TMPDIR")
            ),
            None,
            2,
        ),
    ];
    assert_eq!(e.past_sessions(list, now), 5);
    // Each by its repository (run inside a worktree, both folders are in the one repository).
    let root = |p: &str| pocketpane_core::launcher::project_folder(p).0;
    let want: std::collections::BTreeSet<String> = [root(&app), root(&shop)].into();
    let projects = e.ledger().projects();
    let got: std::collections::BTreeSet<String> = projects.iter().map(|p| p.path.clone()).collect();
    assert_eq!(got, want);
    let a = projects
        .iter()
        .find(|p| p.path == root(&app))
        .expect("app is a project");
    assert!(a.git && a.exists);
    // Its latest use is the worktree's task, a day ago, not the older ones.
    assert_eq!(a.last_used, pocketpane_ledger::iso(now - DAY));
}

#[test]
fn a_project_used_since_keeps_its_later_use() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let app = real_project("kept");
    e.project_seen(&app, true, true, now);
    e.past_sessions(vec![past("s1", "early", &app, None, 3)], now);
    let root = pocketpane_core::launcher::project_folder(&app).0;
    let p = e
        .ledger()
        .projects()
        .iter()
        .find(|p| p.path == root)
        .unwrap();
    assert_eq!(p.last_used, pocketpane_ledger::iso(now));
}

#[test]
fn past_tasks_come_in_first_and_take_their_last_message_after() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    let mut s = past("s1", "edit the homepage", "/w/app", Some("main"), 1);
    s.said = None; // not read yet: in with when it started
    let created = s.created.unwrap();
    e.past_sessions(vec![s.clone()], now);
    assert_eq!(e.ledger().window("s1").unwrap().last_activity, created);
    s.said = Some(now - 600_000);
    assert_eq!(e.past_said(&[s], now), 1);
    assert_eq!(
        e.ledger().window("s1").unwrap().last_activity,
        now - 600_000
    );
}

#[test]
fn the_first_daily_log_reads_the_days_before_the_install() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    e.set_past_reader(true);
    e.past_sessions(
        vec![
            past("s1", "this week", "/w/app", Some("a"), 2),
            past("s2", "last month", "/w/app", Some("b"), 20),
        ],
        now,
    );
    let jobs = e.worklog_past_wanted(now - 7 * DAY);
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].windows[0].0, "s1");
    // A log that starts after the install has everything already.
    assert!(e.worklog_past_wanted(now + 1).is_empty());
    // What was read goes into the log under its task.
    let task = e.ledger().window("s1").unwrap().task_id.clone();
    let at = pocketpane_ledger::iso(now - 2 * DAY);
    let mut you = item("you", &at);
    you.text = Some("fix the blank space on the homepage".into());
    let talk: PastTalk = to_detail(&[you], None);
    let mut past_details = std::collections::HashMap::new();
    past_details.insert(
        task,
        pocketpane_protocol::sync::TaskDetail {
            messages: Some(talk.messages),
            ..Default::default()
        },
    );
    let log = e.worklog_with(now - 7 * DAY, now, &past_details);
    assert!(log.contains("fix the blank space on the homepage"), "{log}");
    assert!(
        !e.worklog_between(now - 7 * DAY, now)
            .contains("fix the blank space on the homepage")
    );
}

#[test]
fn limits_read_without_a_window_and_the_reading_line() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    e.computer_started("Mac".into(), now);
    // A new install: the usage from before still wants reading, so the pages say it is reading.
    e.set_reading_past(true, now);
    assert_eq!(e.ledger().computer().unwrap().reading_past, Some(true));
    e.set_reading_past(false, now);
    assert_eq!(e.ledger().computer().unwrap().reading_past, None);
    // The 5-hour and 7-day limits read at start show at once (left = 100 - used).
    let l = |kind: &str, used: f64| pocketpane_core::usage::RateLimit {
        kind: kind.into(),
        percent_used: used,
        resets_at: Some("2026-12-10T13:00:00Z".into()),
    };
    e.limits_read(
        &[
            l("five_hour", 30.0),
            l("seven_day", 12.0),
            l("seven_day_opus", 50.0),
        ],
        now,
    );
    let q = &e.ledger().computer().unwrap().quota;
    assert_eq!(q.h5.as_ref().unwrap().pct, 70);
    assert_eq!(q.d7.as_ref().unwrap().pct, 88);
    // Other kinds are a window's to say.
    assert!(q.more.is_none());
}

#[test]
fn limits_read_at_start_warn_once_whatever_way_the_time_is_written() {
    let mut e = fresh();
    let now = T0 + 30 * DAY;
    e.computer_started("Mac".into(), now);
    let l = |at: &str| pocketpane_core::usage::RateLimit {
        kind: "seven_day".into(),
        percent_used: 97.0,
        resets_at: Some(at.into()),
    };
    // Read at start (`+00:00`), then a window's own measure of the same reset (`.000Z`), then read again.
    e.limits_read(&[l("2026-12-19T02:00:00+00:00")], now);
    let first = e.take_quota_warnings();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].resets_at, "2026-12-19T02:00:00.000Z");
    e.limits_read(&[l("2026-12-19T02:00:00.000Z")], now);
    e.limits_read(&[l("2026-12-19T02:00:00+00:00")], now);
    assert!(
        e.take_quota_warnings().is_empty(),
        "the same reset is warned of once"
    );
    assert_eq!(
        e.ledger()
            .computer()
            .unwrap()
            .quota
            .d7
            .as_ref()
            .unwrap()
            .reset_at,
        "2026-12-19T02:00:00.000Z"
    );
}
