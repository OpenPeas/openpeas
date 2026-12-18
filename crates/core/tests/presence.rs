//! C19: keep the Mac awake while a task runs; while the person is at the computer (moved the
//! keyboard or mouse in the last few minutes) the phone gets no push, and when they leave whatever
//! was not pushed is.

use pocketpane_core::presence::*;

#[test]
fn p1_idle_time_from_ioreg() {
    // `ioreg -c IOHIDSystem -d 4` on this Mac (2026-11-11): nanoseconds.
    let text = "    | |   \"HIDIdleTimeDelta\" = 3\n    | |     \"HIDIdleTime\" = 17182158250\n";
    assert_eq!(idle_ms(text), Some(17_182));
    assert_eq!(idle_ms("nothing"), None);
    assert!(at_computer(Some(5_000)));
    assert!(!at_computer(Some(AWAY_AFTER_MS)));
    assert!(
        !at_computer(None),
        "unknown: treated as away, so the phone still hears"
    );
}

#[test]
fn p2_push_only_away_and_only_what_was_not_pushed() {
    let mut n = Notifier::default();
    assert_eq!(n.next(1, true), None, "at the computer: no push");
    assert_eq!(n.next(1, true), None);
    assert_eq!(n.next(1, false), Some(1), "left: what waited is pushed now");
    assert_eq!(n.next(1, false), None, "once");
    assert_eq!(n.next(3, false), Some(3), "more came while away");
    assert_eq!(n.next(2, false), None, "fewer: nothing new");
    assert_eq!(n.next(0, false), None);
    assert_eq!(n.next(1, true), None);
    assert_eq!(
        n.next(0, false),
        None,
        "answered on the computer before leaving: nothing to push"
    );
    assert_eq!(n.next(150, false), Some(99), "the server takes 1 to 99");
}

#[test]
fn p3_keep_awake_while_something_runs() {
    let mut k = KeepAwake::default();
    assert_eq!(k.next(true), Some(true), "start caffeinate");
    assert_eq!(k.next(true), None);
    assert_eq!(k.next(false), Some(false), "stop it");
    assert_eq!(k.next(false), None);
}

/// When the system will not keep the Mac awake (the helper cannot start, or quits at once), the
/// core says so (`keep_awake_refused`, shown in settings), not only in its log.
#[tokio::test]
async fn p4_a_refused_keep_awake_is_known() {
    use std::sync::atomic::Ordering::Relaxed;
    let child = keep_awake_with("/nonexistent/caffeinate", &[]);
    assert!(child.is_none());
    assert!(KEEP_AWAKE_REFUSED.load(Relaxed), "could not start");
    // One that keeps running clears it.
    let mut ok = keep_awake_with("/bin/sleep", &["5"]);
    assert!(ok.is_some());
    assert!(!KEEP_AWAKE_REFUSED.load(Relaxed), "taken");
    assert!(still_awake(&mut ok));
    // One that quits at once is a refusal too, noticed on the next check.
    let mut quits = keep_awake_with("/usr/bin/false", &[]);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(!still_awake(&mut quits));
    assert!(KEEP_AWAKE_REFUSED.load(Relaxed), "quit at once");
}
