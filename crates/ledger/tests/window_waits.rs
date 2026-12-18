//! Waits kept per window, “how long quiet” only from windows at work, one task per conversation on
//! the main line (and old ledgers split), when a task last started work.

use pocketpane_ledger::*;
use pocketpane_protocol::sync::*;

const ME: &str = "d_pc_7c1e";
const T0: Ms = 1_794_298_920_000; // 2026-11-10T08:22:00Z
const MIN: Ms = 60_000;

fn win(id: &str, project: &str, branch: Option<&str>, mainline: bool) -> WindowInfo {
    WindowInfo {
        window: id.into(),
        project: project.into(),
        branch: branch.map(Into::into),
        name: None,
        mainline,
    }
}

fn waits(since: Ms) -> InWindow {
    serde_json::from_value(serde_json::json!({
        "waits_for": "permission",
        "place": "background",
        "short_id": "w1",
        "since": iso(since),
        "why": "not_here",
        "can_open": true,
        "can_stop": true,
        "asked": "Read CouchShip's data folder"
    }))
    .unwrap()
}

fn task<'a>(l: &'a Ledger, id: &str) -> &'a Task {
    l.task(id).unwrap()
}

/// One window waits, the other does not: the task waits, whichever is read last.
#[test]
fn w1_a_wait_is_not_wiped_by_another_window() {
    for wait_first in [true, false] {
        let mut l = Ledger::new(ME, "ep1", T0);
        let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
        assert_eq!(
            l.window_seen_in(&t, win("w2", "p", Some("feat"), false), T0),
            t
        );
        l.turn_started("w1", T0);
        // Two looks at `claude agents`, each going through the windows in this order.
        for _ in 0..2 {
            if wait_first {
                l.window_waiting("w1", Some(waits(T0)));
                l.window_waiting("w2", None);
            } else {
                l.window_waiting("w2", None);
                l.window_waiting("w1", Some(waits(T0)));
            }
            let x = task(&l, &t);
            assert_eq!(x.waiting_in_window, Some(true), "wait_first={wait_first}");
            assert_eq!(
                x.in_window.as_ref().and_then(|i| i.asked.as_deref()),
                Some("Read CouchShip's data folder")
            );
            assert_eq!(x.quiet_since, None, "waiting on the person is not quiet");
            assert_eq!(l.waiting_window(&t), Some("w1"));
        }
        // That window's wait is over: the task no longer waits.
        l.window_waiting("w1", None);
        assert_eq!(task(&l, &t).waiting_in_window, None);
        assert_eq!(task(&l, &t).in_window, None);
        assert_eq!(l.waiting_window(&t), None);
    }
}

/// A wait put off (“ignore for now”) is shown, but the task is not waiting; another window's live wait wins.
#[test]
fn w2_a_live_wait_is_shown_before_one_put_off() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    l.window_seen_in(&t, win("w2", "p", Some("feat"), false), T0);
    let mut later = waits(T0);
    later.later = Some(true);
    l.window_waiting("w1", Some(later));
    assert_eq!(task(&l, &t).waiting_in_window, None);
    assert_eq!(task(&l, &t).in_window.as_ref().unwrap().later, Some(true));
    l.window_waiting("w2", Some(waits(T0 + MIN)));
    assert_eq!(task(&l, &t).waiting_in_window, Some(true));
    assert_eq!(task(&l, &t).in_window.as_ref().unwrap().later, None);
    assert_eq!(l.waiting_window(&t), Some("w2"));
}

/// “quiet for N minutes” counts from the window at work quiet longest; finished and closed windows
/// take no part; none when nothing is at work.
#[test]
fn w3_quiet_since_only_from_windows_at_work() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    l.window_seen_in(&t, win("w2", "p", Some("feat"), false), T0);
    // w1 at work since T0, quiet since; w2 worked later and finished 5 minutes before "now".
    l.turn_started("w1", T0);
    l.turn_started("w2", T0 + 30 * MIN);
    l.command_ran("w2", "ls", T0 + 32 * MIN);
    l.turn_ended("w2", T0 + 35 * MIN);
    let x = task(&l, &t);
    assert!(x.busy);
    assert_eq!(
        x.last_activity,
        iso(T0 + 35 * MIN),
        "the task's last activity is w2's"
    );
    assert_eq!(
        x.quiet_since.as_deref(),
        Some(iso(T0).as_str()),
        "40 minutes ago, w1's"
    );
    // Two windows at work: the one quiet longest.
    l.turn_started("w2", T0 + 36 * MIN);
    assert_eq!(task(&l, &t).quiet_since, Some(iso(T0)));
    l.command_ran("w1", "ls", T0 + 38 * MIN);
    assert_eq!(task(&l, &t).quiet_since, Some(iso(T0 + 36 * MIN)));
    // Nothing at work: none.
    l.turn_ended("w1", T0 + 39 * MIN);
    l.window_gone("w2", T0 + 39 * MIN);
    assert!(!task(&l, &t).busy);
    assert_eq!(task(&l, &t).quiet_since, None);
}

/// On the main line one conversation is one task; on a branch too
/// (a new conversation on a branch another task is on is a new task); a window that moves
/// keeps its task, which follows it in place.
#[test]
fn w4_one_task_per_conversation_on_the_main_line() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let a = l.window_seen(win("m1", "p", Some("main"), true), T0);
    let b = l.window_seen(win("m2", "p", Some("main"), true), T0);
    assert_ne!(a, b, "two conversations on the main line are two tasks");
    let f = l.window_seen(win("f1", "p", Some("feat"), false), T0);
    let f2 = l.window_seen(win("f2", "p", Some("feat"), false), T0);
    assert_ne!(f2, f, "two conversations on one branch are two tasks");
    // Its own state: one at work does not make the other busy.
    l.turn_started("m1", T0);
    assert!(task(&l, &a).busy);
    assert!(!task(&l, &b).busy);
    // m2 switches to the branch `feat`: it keeps its task, which follows it (not into f's).
    let moved = l.window_moved(win("m2", "p", Some("feat"), false), T0 + MIN);
    assert_eq!(moved, Some(b.clone()));
    assert_eq!(task(&l, &b).branch.as_deref(), Some("feat"));
    assert_eq!(
        task(&l, &f).windows.as_deref(),
        Some(&["f1".to_string()][..])
    );
    // m1 switches to a new branch: its task follows in place; a later window on that branch is
    // a task of its own.
    assert_eq!(
        l.window_moved(win("m1", "p", Some("fix"), false), T0 + MIN),
        Some(a.clone())
    );
    assert_eq!(task(&l, &a).branch.as_deref(), Some("fix"));
    let x = l.window_seen(win("x1", "p", Some("fix"), false), T0);
    assert_ne!(x, a);
    // Coming back to the main line it is still its own task.
    let back = l.window_moved(win("x1", "p", Some("main"), true), T0 + 2 * MIN);
    assert_eq!(back, Some(x));
}

/// A ledger kept by an older core, where the main line's windows were all one task, is split
/// once loaded: one task per window, cards with their windows, a window's wait with it.
#[test]
fn w5_old_main_line_task_is_split() {
    let mut l = Ledger::new(ME, "ep1", T0);
    // An older core put every window on the main branch in one task (its key the branch, below).
    let t = l.window_seen(win("d1", "p", Some("main"), false), T0);
    l.window_named("d1", "PocketPane Daily Suggestions");
    assert_eq!(
        l.window_seen_in(&t, win("d2", "p", Some("main"), false), T0 + MIN),
        t
    );
    assert_eq!(
        l.window_seen_in(&t, win("d3", "p", Some("main"), false), T0 + 2 * MIN),
        t
    );
    l.window_gone("d1", T0 + 3 * MIN);
    l.turn_started("d2", T0 + 4 * MIN);
    l.window_waiting("d2", Some(waits(T0 + 5 * MIN)));
    let card = l
        .card_raised(
            "d3",
            CardDraft {
                kind: CardKind::Question,
                question: Some("Which first?".into()),
                ..CardDraft::default()
            },
            T0 + 6 * MIN,
        )
        .unwrap();
    // As an older core kept it: no waits on the windows, the task's own `in_window`, no
    // `last_turn_at`.
    let mut v = serde_json::to_value(&l).unwrap();
    for w in v["windows"].as_array_mut().unwrap() {
        let o = w.as_object_mut().unwrap();
        o.remove("waiting");
        o.remove("last_turn");
    }
    for t in v["tasks"].as_array_mut().unwrap() {
        t["task"].as_object_mut().unwrap().remove("last_turn_at");
        t["key"] = serde_json::json!(["p", "main"]);
    }
    let mut l: Ledger = serde_json::from_value(v).unwrap();
    l.take_changes();
    let v0 = l.version();
    let split = l.upgrade();
    assert_eq!(split.len(), 2);
    assert!(l.version() > v0, "the phones are told");
    let tasks: Vec<&Task> = l.tasks().iter().map(|r| &r.task).collect();
    assert_eq!(tasks.len(), 3);
    // The first window keeps the task and its name.
    let old = task(&l, &t);
    assert_eq!(old.windows.as_deref(), Some(&["d1".to_string()][..]));
    assert_eq!(old.name, "PocketPane Daily Suggestions");
    assert!(!old.busy);
    assert_eq!(old.waiting_in_window, None);
    // The window that waits is a task that waits, under the project's name until its title comes.
    let d2 = l.window("d2").unwrap().task_id.clone();
    let x = task(&l, &d2);
    assert_eq!(x.waiting_in_window, Some(true));
    assert!(x.busy);
    assert_eq!(x.name, "p");
    assert_eq!(x.quiet_since, None);
    // The card goes with its window.
    let d3 = l.window("d3").unwrap().task_id.clone();
    let c = l.cards().iter().find(|c| c.card.id == card).unwrap();
    assert_eq!(c.card.task_id, d3);
    // Every task knows when it last started work.
    assert!(l.tasks().iter().all(|r| r.task.last_turn_at.is_some()));
    // A new main-line window does not join any of them; running it again changes nothing.
    let n = l.window_seen(win("d4", "p", Some("main"), true), T0 + 7 * MIN);
    assert!(![&t, &d2, &d3].contains(&&n));
    assert!(l.upgrade().is_empty());
    assert_eq!(l.tasks().len(), 4);
}

/// `last_turn_at` is when the latest turn started; kept when the turn ends; `turn_since` still
/// goes when the turn ends.
#[test]
fn w6_last_turn_at_is_kept_after_the_turn() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    // Every task has one: before any turn, its last activity.
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0)));
    l.turn_started("w1", T0 + MIN);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + MIN)));
    // Repeated starts in the same turn keep it.
    l.turn_started("w1", T0 + 2 * MIN);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + MIN)));
    l.turn_ended("w1", T0 + 5 * MIN);
    assert_eq!(task(&l, &t).turn_since, None);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + MIN)), "kept");
    l.turn_started("w1", T0 + 10 * MIN);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + 10 * MIN)));
}

/// Not known: a task at work whose start was not seen goes by its first activity; a task
/// kept from before the field by its last activity.
#[test]
fn w7_last_turn_at_when_not_known() {
    let task_of = |id: &str, busy: bool, started: Option<Ms>, last: Ms| Task {
        id: id.into(),
        name: id.into(),
        project: "p".into(),
        branch: Some(format!("b-{id}")),
        stage: Stage::Doing,
        busy,
        window: WindowState::Open,
        tier: Tier::Ask,
        last_activity: iso(last),
        windows: Some(vec![format!("w-{id}")]),
        last_command: None,
        asked: None,
        running: None,
        git: Default::default(),
        away_until: None,
        mode: None,
        model: Default::default(),
        waiting_in_window: None,
        in_window: None,
        usage: None,
        turn_since: None,
        last_turn_at: None,
        quiet_since: None,
        failed_at: None,
        background: None,
        started_at: started.map(iso),
        checklist: None,
        hidden: false,
        unseen: false,
        pinned: false,
        parent: None,
        history: false,
    };
    let mut l = Ledger::new(ME, "ep1", T0);
    // Kept from before: its last activity.
    l.restore_task(task_of("old", false, Some(T0), T0 + 60 * MIN), T0);
    l.upgrade();
    assert_eq!(task(&l, "old").last_turn_at, Some(iso(T0 + 60 * MIN)));
    // At work, its start never seen: its first activity.
    let mut l = Ledger::new(ME, "ep1", T0);
    l.restore_task(task_of("run", true, Some(T0 + 5 * MIN), T0 + 50 * MIN), T0);
    l.command_ran("w-run", "ls", T0 + 70 * MIN);
    assert_eq!(task(&l, "run").last_turn_at, Some(iso(T0 + 5 * MIN)));
}

/// The desktop app's next-step box called mid-way (helpers at work, steps not started) leaves
/// the list as the plan last said; with nothing left not started, or once the turn is really over
/// (`all_done`, sent by the plugin), the list is checked off.
#[test]
fn w8_wrap_up_mid_way_does_not_check_off_the_list() {
    use pocketpane_protocol::bridge::{ChecklistChange, ChecklistStep};
    let step = |t: &str, s: &str| ChecklistStep {
        id: None,
        text: t.into(),
        status: s.into(),
    };
    let statuses = |l: &Ledger, t: &str| -> Vec<String> {
        l.task(t)
            .and_then(|t| t.checklist.as_ref())
            .map(|c| c.items.iter().map(|i| i.status.clone()).collect())
            .unwrap_or_default()
    };
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    let plan = ChecklistChange {
        items: Some(vec![
            step("One", "completed"),
            step("Two", "in_progress"),
            step("Three", "in_progress"),
            step("Four", "pending"),
        ]),
        ..Default::default()
    };
    l.checklist_changed("w1", &plan, T0 + 1);
    let wrap = ChecklistChange {
        wrap_up: true,
        ..Default::default()
    };
    l.checklist_changed("w1", &wrap, T0 + 2);
    assert_eq!(
        statuses(&l, &t),
        ["completed", "in_progress", "in_progress", "pending"],
        "mid-way: as the plan said"
    );
    // The turn really ended with no helper at work: the plugin says all done.
    l.checklist_changed(
        "w1",
        &ChecklistChange {
            all_done: true,
            ..Default::default()
        },
        T0 + 3,
    );
    assert_eq!(statuses(&l, &t), ["completed"; 4]);
    // Nothing left not started: the box checks the rest off.
    let plan = ChecklistChange {
        items: Some(vec![step("One", "completed"), step("Two", "in_progress")]),
        ..Default::default()
    };
    l.checklist_changed("w1", &plan, T0 + 4);
    l.checklist_changed("w1", &wrap, T0 + 5);
    assert_eq!(statuses(&l, &t), ["completed"; 2]);
}

/// Found at work by a look at `claude agents` is not a turn started: `last_turn_at` stays; the
/// window's own next start counts.
#[test]
fn w9_found_at_work_is_not_a_turn_started() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    l.turn_started("w1", T0 + MIN);
    l.turn_ended("w1", T0 + 2 * MIN);
    l.turn_found("w1", T0 + 600 * MIN);
    assert!(task(&l, &t).busy);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + MIN)));
    l.turn_started("w1", T0 + 601 * MIN);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + 601 * MIN)));
    // Set back: the windows too, so it does not come back.
    l.set_last_turn(&t, T0 + MIN);
    l.command_ran("w1", "ls", T0 + 602 * MIN);
    assert_eq!(task(&l, &t).last_turn_at, Some(iso(T0 + MIN)));
}

/// Split off (0.1.33) with nothing the person said, a closed window keeps the old
/// task's name, an open one the project's (its title replaces it); what 0.1.33 left under the
/// project's name gets the old name back, once.
#[test]
fn w10_split_without_words_keeps_the_old_name() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("d1", "p", Some("main"), false), T0);
    l.window_named("d1", "Daily Suggestions");
    l.window_seen_in(&t, win("d2", "p", Some("main"), false), T0 + MIN);
    l.window_seen_in(&t, win("d3", "p", Some("main"), false), T0 + 2 * MIN);
    l.window_seen_in(&t, win("d4", "p", Some("main"), false), T0 + 3 * MIN);
    l.window_gone("d2", T0 + 4 * MIN);
    l.window_gone("d4", T0 + 4 * MIN);
    // As an older core kept it: one task of the main branch (a new window is a task of its own now,
    // so the old one is made as it was saved).
    let mut v = serde_json::to_value(&l).unwrap();
    for r in v["tasks"].as_array_mut().unwrap() {
        r["key"] = serde_json::json!(["p", "main"]);
    }
    let mut l: Ledger = serde_json::from_value(v).unwrap();
    let split = l.upgrade();
    assert_eq!(split.len(), 3);
    let of = |l: &Ledger, w: &str| l.window(w).unwrap().task_id.clone();
    let (d2, d3, d4) = (of(&l, "d2"), of(&l, "d3"), of(&l, "d4"));
    l.rename_split(&d2, None, "Daily Suggestions");
    l.rename_split(&d3, None, "Daily Suggestions");
    l.rename_split(&d4, Some("Check sending mail"), "Daily Suggestions");
    assert_eq!(
        task(&l, &d2).name,
        "Daily Suggestions",
        "closed, nothing said: the old name"
    );
    assert_eq!(
        task(&l, &d3).name,
        "p",
        "open: the project's, its title replaces it"
    );
    assert_eq!(task(&l, &d4).name, "Check sending mail");
    l.window_named("d3", "Its own title");
    assert_eq!(task(&l, &d3).name, "Its own title");
    // What 0.1.33 left: closed ones under the project's name.
    let mut v = serde_json::to_value(&l).unwrap();
    for r in v["tasks"].as_array_mut().unwrap() {
        if r["task"]["id"] == serde_json::json!(d2) {
            r["task"]["name"] = serde_json::json!("p");
        }
    }
    v.as_object_mut().unwrap().remove("fixed_1205b");
    let mut l: Ledger = serde_json::from_value(v).unwrap();
    assert_eq!(task(&l, &d2).name, "p");
    assert_eq!(l.restore_split_names(), 1);
    assert_eq!(task(&l, &d2).name, "Daily Suggestions");
    assert_eq!(task(&l, &t).name, "Daily Suggestions");
    assert_eq!(task(&l, &d3).name, "Its own title");
    assert_eq!(l.restore_split_names(), 0, "once");
}

/// 「install now」: a desktop app turn that listed one step in progress, ran a command and
/// answered, without the next-step box. The desktop app checks that step off when the turn ends;
/// ours stayed at 0/1. `turn_done` (sent by the plugin when the turn ended normally with no
/// subagent at work) checks off the steps in progress and leaves the ones not started alone.
#[test]
fn w8b_turn_done_checks_off_the_step_in_progress() {
    use pocketpane_protocol::bridge::{ChecklistChange, ChecklistStep};
    let step = |t: &str, s: &str| ChecklistStep {
        id: None,
        text: t.into(),
        status: s.into(),
    };
    let statuses = |l: &Ledger, t: &str| -> Vec<String> {
        l.task(t)
            .and_then(|t| t.checklist.as_ref())
            .map(|c| c.items.iter().map(|i| i.status.clone()).collect())
            .unwrap_or_default()
    };
    let turn_done = ChecklistChange {
        turn_done: true,
        ..Default::default()
    };
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    let plan = ChecklistChange {
        items: Some(vec![step("Install new build on iPad", "in_progress")]),
        ..Default::default()
    };
    l.checklist_changed("w1", &plan, T0 + 1);
    l.checklist_changed("w1", &turn_done, T0 + 2);
    assert_eq!(statuses(&l, &t), ["completed"]);
    // Steps not started stay: the turn ended before reaching them.
    let plan = ChecklistChange {
        items: Some(vec![
            step("One", "completed"),
            step("Two", "in_progress"),
            step("Three", "pending"),
        ]),
        ..Default::default()
    };
    l.checklist_changed("w1", &plan, T0 + 3);
    l.checklist_changed("w1", &turn_done, T0 + 4);
    assert_eq!(statuses(&l, &t), ["completed", "completed", "pending"]);
    // As the plugin sends it: an older core that does not know the field ignores it.
    let sent: ChecklistChange = serde_json::from_str(r#"{"turn_done":true}"#).unwrap();
    assert_eq!(sent, turn_done);
}

/// “no response for 35 minutes” on a task at work: a window at work heard from is not quiet, whatever it did;
/// written down once a minute at most; a window not at work is left as it was.
#[test]
fn w11_a_window_heard_from_is_not_quiet() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1", "p", Some("feat"), false), T0);
    l.turn_started("w1", T0);
    assert!(!l.active_due("w1", T0 + ACTIVE_EVERY_MS - 1));
    assert!(l.active_due("w1", T0 + 31 * MIN));
    l.window_active("w1", T0 + 31 * MIN);
    assert_eq!(task(&l, &t).quiet_since, Some(iso(T0 + 31 * MIN)));
    // Only “no response for N minutes” counts from it: what the lists sort by stays.
    assert_eq!(task(&l, &t).last_activity, iso(T0));
    l.window_active("w1", T0 + 31 * MIN + ACTIVE_EVERY_MS - 1);
    assert_eq!(task(&l, &t).quiet_since, Some(iso(T0 + 31 * MIN)));
    l.window_active("w1", T0 + 31 * MIN + ACTIVE_EVERY_MS);
    assert_eq!(task(&l, &t).quiet_since, Some(iso(T0 + 32 * MIN)));
    // A command after it: the later of the two.
    l.command_ran("w1", "ls", T0 + 35 * MIN);
    assert_eq!(task(&l, &t).quiet_since, Some(iso(T0 + 35 * MIN)));
    // Its turn over: a late step of it is no activity.
    l.turn_ended("w1", T0 + 40 * MIN);
    assert!(!l.active_due("w1", T0 + 50 * MIN));
    l.window_active("w1", T0 + 50 * MIN);
    assert_eq!(l.window("w1").unwrap().heard, Some(T0 + 32 * MIN));
    assert_eq!(task(&l, &t).quiet_since, None);
    // Kept with the window, and read from a ledger saved before there was such a thing.
    let saved = serde_json::to_value(l.window("w1").unwrap()).unwrap();
    assert_eq!(saved["heard"], serde_json::json!(T0 + 32 * MIN));
    let mut old = saved.clone();
    old.as_object_mut().unwrap().remove("heard");
    let w: WindowRow = serde_json::from_value(old).unwrap();
    assert_eq!(w.heard, None);
}
