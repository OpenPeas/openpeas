//! A window was at work, yet gone from the home page. Its turn had ended with work left running (a
//! background command, a subagent): the task stays at work until a new turn starts, the work is
//! reported done, or the window goes.

use pocketpane_ledger::*;

const ME: &str = "d_pc_7c1e";
const T0: Ms = 1_794_298_920_000; // 2026-11-10T08:22:00Z
const MIN: Ms = 60_000;

fn win(id: &str) -> WindowInfo {
    WindowInfo {
        window: id.into(),
        project: "p".into(),
        branch: Some("feat".into()),
        name: None,
        mainline: false,
    }
}

fn at_work(l: &Ledger, id: &str) -> bool {
    l.task(id).unwrap().busy
}

/// The report after the turn's end, or before it: either way the task stays at work.
#[test]
fn b1_work_left_running_keeps_the_task_at_work() {
    for report_first in [true, false] {
        let mut l = Ledger::new(ME, "ep1", T0);
        let t = l.window_seen(win("w1"), T0);
        l.turn_started("w1", T0);
        if report_first {
            l.background_left("w1", 2, Some("xcodebuild -scheme App".into()), T0 + MIN);
            l.turn_ended("w1", T0 + MIN);
        } else {
            l.turn_ended("w1", T0 + MIN);
            l.background_left("w1", 2, Some("xcodebuild -scheme App".into()), T0 + MIN);
        }
        let x = l.task(&t).unwrap();
        assert!(x.busy, "report_first={report_first}");
        let b = x.background.as_ref().expect("what it waits for");
        assert_eq!(b.n, 2);
        assert_eq!(b.what.as_deref(), Some("xcodebuild -scheme App"));
        assert_eq!(b.since.as_deref(), Some(iso(T0 + MIN).as_str()));
        // Not counted as "no activity", and no turn is running.
        assert_eq!(x.quiet_since, None);
        assert_eq!(x.turn_since, None);
    }
}

/// The work woke the window: a new turn, an ordinary turn again; its end with nothing left ends it.
#[test]
fn b2_a_new_turn_then_nothing_left() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1"), T0);
    l.turn_started("w1", T0);
    l.turn_ended("w1", T0 + MIN);
    l.background_left("w1", 1, Some("npm test".into()), T0 + MIN);
    l.turn_started("w1", T0 + 5 * MIN);
    let x = l.task(&t).unwrap();
    assert!(x.busy);
    assert_eq!(x.background, None);
    l.background_left("w1", 0, None, T0 + 6 * MIN);
    l.turn_ended("w1", T0 + 6 * MIN);
    assert!(!at_work(&l, &t));
}

/// The same work reported again keeps when it started waiting; reported done, the task is idle.
#[test]
fn b3_since_is_kept_and_done_clears() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1"), T0);
    l.turn_started("w1", T0);
    l.turn_ended("w1", T0 + MIN);
    l.background_left("w1", 1, Some("a".into()), T0 + MIN);
    l.background_left("w1", 1, Some("a".into()), T0 + 9 * MIN);
    let since = l
        .task(&t)
        .unwrap()
        .background
        .as_ref()
        .unwrap()
        .since
        .clone();
    assert_eq!(since.as_deref(), Some(iso(T0 + MIN).as_str()));
    l.background_left("w1", 0, None, T0 + 10 * MIN);
    assert!(!at_work(&l, &t));
    assert_eq!(l.task(&t).unwrap().background, None);
}

/// The window closed, stopped, put away: its work went with it.
#[test]
fn b4_the_window_going_ends_it() {
    for how in 0..3 {
        let mut l = Ledger::new(ME, "ep1", T0);
        let t = l.window_seen(win("w1"), T0);
        l.turn_started("w1", T0);
        l.turn_ended("w1", T0 + MIN);
        l.background_left("w1", 1, None, T0 + MIN);
        assert!(at_work(&l, &t));
        match how {
            0 => l.window_gone("w1", T0 + 2 * MIN),
            1 => l.window_stopped("w1", T0 + 2 * MIN),
            _ => l.window_collapsed("w1", true),
        }
        assert!(!at_work(&l, &t), "how={how}");
        assert_eq!(l.task(&t).unwrap().background, None, "how={how}");
    }
}

/// Two windows: one in a turn, one waiting on its work: an ordinary turn, nothing shown as waiting.
#[test]
fn b5_a_running_turn_wins() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("w1"), T0);
    // A second window of the same task (one conversation carried on under a new id).
    assert_eq!(l.window_seen_in(&t, win("w2"), T0), t);
    l.turn_started("w1", T0);
    l.turn_ended("w1", T0 + MIN);
    l.background_left("w1", 1, Some("a".into()), T0 + MIN);
    l.turn_started("w2", T0 + 2 * MIN);
    let x = l.task(&t).unwrap();
    assert!(x.busy);
    assert_eq!(x.background, None);
    assert!(x.turn_since.is_some());
}
