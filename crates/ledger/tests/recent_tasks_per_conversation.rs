//! The home page's "recent tasks" brought up tasks days old. One conversation is one task: a new conversation
//! on a branch an old task is on is a new task, the old one stays where it was; the same
//! conversation opened again is the same task; a conversation cleared and begun again (a new
//! session id) is a new one. With made-up data.

use pocketpane_ledger::*;
use pocketpane_protocol::sync::*;

const ME: &str = "d_pc_7c1e";
const T0: Ms = 1_794_298_920_000; // 2026-11-10T08:22:00Z
const MIN: Ms = 60_000;
const DAY: Ms = 86_400_000;

fn win(id: &str, branch: Option<&str>) -> WindowInfo {
    WindowInfo {
        window: id.into(),
        project: "shop".into(),
        branch: branch.map(Into::into),
        name: None,
        mainline: false,
    }
}

fn turn_at(l: &Ledger, t: &str) -> Option<String> {
    l.task(t).unwrap().last_turn_at.clone()
}

/// B: a task worked on three days ago on `feat`; today a new window opens on `feat` and works.
/// It is a task of its own: the old one keeps its name and when it last worked, and gets nothing
/// of the new window.
#[test]
fn b1_new_conversation_on_an_old_branch_is_a_new_task() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let old = l.window_seen(win("s_old", Some("feat")), T0);
    l.window_named("s_old", "Fix checkout page");
    l.turn_started("s_old", T0 + MIN);
    l.turn_ended("s_old", T0 + 2 * MIN);
    l.window_gone("s_old", T0 + 3 * MIN);
    let old_turn = turn_at(&l, &old);

    let today = T0 + 3 * DAY;
    let new = l.window_seen(win("s_new", Some("feat")), today);
    assert_ne!(
        new, old,
        "a new conversation on the same branch is a new task"
    );
    l.turn_started("s_new", today + MIN);
    let o = l.task(&old).unwrap();
    assert_eq!(o.name, "Fix checkout page");
    assert_eq!(
        o.last_turn_at, old_turn,
        "the old task did not start work today"
    );
    assert_eq!(o.windows.as_deref(), Some(&["s_old".to_string()][..]));
    assert_eq!(o.window, WindowState::Closed);
    let n = l.task(&new).unwrap();
    assert_eq!(n.last_turn_at, Some(iso(today + MIN)));
    assert!(n.busy);
}

/// The same conversation closed and opened again (the same session id) is the same task, and it
/// comes up as having worked today only once it works.
#[test]
fn b2_same_conversation_opened_again_is_the_same_task() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("s1", Some("feat")), T0);
    l.turn_started("s1", T0 + MIN);
    l.turn_ended("s1", T0 + 2 * MIN);
    l.window_gone("s1", T0 + 3 * MIN);
    let before = turn_at(&l, &t);
    let today = T0 + 2 * DAY;
    assert_eq!(l.window_seen(win("s1", Some("feat")), today), t);
    assert_eq!(turn_at(&l, &t), before, "opened, not at work: not today's");
    l.turn_started("s1", today + MIN);
    assert_eq!(turn_at(&l, &t), Some(iso(today + MIN)));
}

/// Cleared in its window (`/clear`: a new session id in the same window): a new task.
#[test]
fn b3_cleared_and_begun_again_is_a_new_task() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("s1", Some("feat")), T0);
    l.window_gone("s1", T0 + MIN);
    assert_ne!(l.window_seen(win("s2", Some("feat")), T0 + 2 * MIN), t);
}

/// A window that moves onto an old task's branch (the desktop app starts in a spare folder, or
/// `/cd`) keeps its own task: the old one is not brought up.
#[test]
fn b4_a_window_moved_onto_an_old_branch_keeps_its_task() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let old = l.window_seen(win("s_old", Some("feat")), T0);
    l.turn_started("s_old", T0 + MIN);
    l.window_gone("s_old", T0 + 2 * MIN);
    let old_turn = turn_at(&l, &old);
    let today = T0 + 3 * DAY;
    let mine = l.window_seen(win("s_new", Some("spare")), today);
    assert_eq!(
        l.window_moved(win("s_new", Some("feat")), today + 1),
        Some(mine.clone())
    );
    l.turn_started("s_new", today + MIN);
    assert_ne!(mine, old);
    assert_eq!(turn_at(&l, &old), old_turn);
    assert_eq!(l.task(&mine).unwrap().branch.as_deref(), Some("feat"));
}

/// C: a task swiped out of the lists stays out when a new window on its branch asks something:
/// the card is the new task's.
#[test]
fn c1_a_hidden_old_task_stays_hidden_for_a_new_windows_card() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let old = l.window_seen(win("s_old", Some("feat")), T0);
    l.window_gone("s_old", T0 + MIN);
    assert!(l.set_hidden(&old, true));
    let today = T0 + 3 * DAY;
    let new = l.window_seen(win("s_new", Some("feat")), today);
    let c = l
        .card_raised(
            "s_new",
            CardDraft {
                kind: CardKind::Question,
                question: Some("Which colour?".into()),
                ..CardDraft::default()
            },
            today,
        )
        .unwrap();
    assert!(l.task(&old).unwrap().hidden, "the old task was not touched");
    let card = l.cards().iter().find(|x| x.card.id == c).unwrap();
    assert_eq!(card.card.task_id, new);
}

/// D: a conversation from before CouchShip, opened in the desktop app without a word said: not
/// history any more, and still listed as having worked when it last did, not today.
#[test]
fn d1_history_opened_is_not_brought_up_as_today() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let started = T0;
    let last = T0 + 2 * MIN;
    let t = l
        .history_seen(win("s_past", Some("feat")), started, last)
        .unwrap();
    assert!(l.task(&t).unwrap().history);
    let before = turn_at(&l, &t);
    assert_eq!(before, Some(iso(last)));
    let today = T0 + 4 * DAY;
    assert_eq!(l.window_seen(win("s_past", Some("feat")), today), t);
    let x = l.task(&t).unwrap();
    assert!(!x.history, "a window of it is open");
    assert_eq!(
        x.last_turn_at, before,
        "opened, not at work: when it last worked"
    );
    // A window from before CouchShip on the branch of a task of today goes in no task of today.
    let mine = l.window_seen(win("s_today", Some("main2")), today);
    l.turn_started("s_today", today + MIN);
    let p = l
        .history_seen(win("s_past2", Some("main2")), started, last)
        .unwrap();
    assert_ne!(p, mine);
    assert!(l.task(&p).unwrap().history);
    assert_eq!(turn_at(&l, &mine), Some(iso(today + MIN)));
}

/// A task kept from an older version with two windows in it (put together by branch then): one of them
/// moves to another branch. Only that window leaves, into a task of its own; the task keeps the
/// other window, its branch and its name, as before.
#[test]
fn b5_a_window_moving_out_of_a_task_of_two_leaves_alone() {
    let mut l = Ledger::new(ME, "ep1", T0);
    let t = l.window_seen(win("s1", Some("feat")), T0);
    l.window_named("s1", "Fix checkout page");
    assert_eq!(l.window_seen_in(&t, win("s2", Some("feat")), T0 + MIN), t);
    let moved = l
        .window_moved(win("s2", Some("fix")), T0 + 2 * MIN)
        .expect("moved");
    assert_ne!(moved, t, "a task of its own");
    assert_eq!(l.window("s2").unwrap().task_id, moved);
    assert_eq!(l.task(&moved).unwrap().branch.as_deref(), Some("fix"));
    let kept = l.task(&t).unwrap();
    assert_eq!(
        kept.branch.as_deref(),
        Some("feat"),
        "the task stays on its branch"
    );
    assert_eq!(kept.name, "Fix checkout page");
    assert_eq!(kept.windows.as_deref(), Some(&["s1".to_string()][..]));
    assert_eq!(l.window("s1").unwrap().task_id, t);
}
