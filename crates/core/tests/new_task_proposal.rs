//! The desktop app's "suggest a new task" card (a window's `start_session` with `own_initiative`)
//! reaches the phone and the Mac, and is acted on from there: "Start" starts the task CouchShip's
//! own way and tells the window, "Do it in this window" and "No need" tell the window in words; the card
//! goes when the window withdraws it or the person acts on the computer. A task started from it
//! tells the offering window once it finishes a round, when that window is idle. Made-up
//! conversations only.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Me, Peer};
use pocketpane_ledger::CardState;
use pocketpane_protocol::bridge::*;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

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
        T0,
    )
}

fn hello(e: &mut Engine, window: &str) -> String {
    e.hello(
        Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.27".into(),
            claude_version: None,
            surface: Some("desktop".into()),
            cwd: "/tmp/cs-1208-offer/couchship".into(),
            model: None,
            permission_mode: Some("auto".into()),
            started_by: None,
            session_started_ms: None,
        },
        Some("feature".into()),
        T0,
    );
    e.ledger().window(window).unwrap().task_id.clone()
}

fn ev(e: &mut Engine, window: &str, seq: u64, at: u64, kind: EventKind) {
    e.events(
        Events {
            window: window.into(),
            instance: "i1".into(),
            events: vec![Event { seq, at, kind }],
        },
        at,
    )
    .unwrap();
}

fn turn_start(id: &str) -> EventKind {
    EventKind::TurnStart {
        turn_id: Some(id.into()),
        agent: None,
    }
}

fn turn_done(id: &str) -> EventKind {
    EventKind::TurnComplete {
        turn_id: Some(id.into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: Some(2_000),
    }
}

fn offer(id: &str, wait: bool) -> EventKind {
    EventKind::Proposal {
        id: id.into(),
        title: "Read the first line of README".into(),
        prompt: "Read the first line of README.md and report it.".into(),
        worktree: Some(false),
        wait: wait.then_some(true),
    }
}

/// The offer card, and its buttons' ids by `app`.
fn offer_card(e: &Engine) -> (String, Vec<(String, String)>) {
    let c = e
        .ledger()
        .cards()
        .iter()
        .find(|c| c.card.proposal.is_some())
        .expect("an offer card")
        .card
        .clone();
    let buttons = c
        .options
        .iter()
        .flatten()
        .map(|o| (o.app.clone().unwrap_or_default(), o.id.clone()))
        .collect();
    (c.id, buttons)
}

fn button(buttons: &[(String, String)], app: &str) -> String {
    buttons.iter().find(|(a, _)| a == app).unwrap().1.clone()
}

fn state(e: &Engine, card: &str) -> CardState {
    e.ledger()
        .cards()
        .iter()
        .find(|c| c.card.id == card)
        .unwrap()
        .state
        .clone()
}

/// The words handed to `window` next, if any.
fn said_to(e: &mut Engine, window: &str, at: u64) -> Option<(String, String)> {
    match e.next(window, "i1", at).unwrap()?.kind {
        CmdKind::Say { text } => Some((String::new(), text)),
        other => Some((format!("{other:?}"), String::new())),
    }
}

fn deliver_all(e: &mut Engine, window: &str, at: u64) -> Vec<String> {
    let mut out = vec![];
    while let Some(cmd) = e.next(window, "i1", at).unwrap() {
        if let CmdKind::Say { text } = &cmd.kind {
            out.push(text.clone());
        }
        e.result(
            CmdResult {
                cmd_id: cmd.cmd_id,
                outcome: "delivered".into(),
                message: None,
            },
            at,
        );
    }
    out
}

#[test]
fn an_offer_is_a_card_with_three_buttons_that_stays_through_the_turns_end() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    ev(&mut e, "w1", 2, T0 + 2_000, offer("task_ab12", false));
    let (card, buttons) = offer_card(&e);
    let apps: Vec<&str> = buttons.iter().map(|(a, _)| a.as_str()).collect();
    assert_eq!(apps, vec!["new_task", "here", "drop"]);
    let c = e
        .ledger()
        .cards()
        .iter()
        .find(|c| c.card.id == card)
        .unwrap()
        .card
        .clone();
    assert_eq!(
        c.closing,
        Some(true),
        "an older screen shows it as a question"
    );
    assert_eq!(c.question.as_deref(), Some("Read the first line of README"));
    let p = c.proposal.unwrap();
    assert_eq!(p.prompt, "Read the first line of README.md and report it.");
    assert_eq!(p.worktree, Some(false));
    // The turn ends with a question of its own, and a new turn starts: the offer is still there.
    ev(
        &mut e,
        "w1",
        3,
        T0 + 3_000,
        EventKind::Ask {
            question: "Shall I carry on?".into(),
            options: vec!["Yes".into()],
            buttons: vec![],
            recap: None,
        },
    );
    ev(&mut e, "w1", 4, T0 + 4_000, turn_done("u1"));
    ev(&mut e, "w1", 5, T0 + 5_000, turn_start("u2"));
    assert_eq!(state(&e, &card), CardState::Open);
    // Told again (the plugin started over): still one card.
    ev(&mut e, "w1", 6, T0 + 6_000, offer("task_ab12", false));
    assert_eq!(
        e.ledger()
            .cards()
            .iter()
            .filter(|c| c.card.proposal.is_some())
            .count(),
        1
    );
}

#[test]
fn do_it_here_and_not_needed_tell_the_window_in_words() {
    for (app, says) in [("here", "Do it here"), ("drop", "not needed")] {
        let mut e = fresh();
        hello(&mut e, "w1");
        ev(&mut e, "w1", 1, T0 + 1_000, offer("task_ab12", false));
        let (card, buttons) = offer_card(&e);
        assert!(e.ui_answer(&card, &button(&buttons, app), None, T0 + 2_000));
        let words = deliver_all(&mut e, "w1", T0 + 3_000);
        assert_eq!(words.len(), 1, "{app}");
        assert!(words[0].contains(says), "{app}: {}", words[0]);
        assert!(
            words[0].contains("task_id task_ab12"),
            "{app}: {}",
            words[0]
        );
        assert!(e.take_launches().is_empty());
        assert!(
            matches!(state(&e, &card), CardState::Applied { .. }),
            "{app}"
        );
    }
}

#[test]
fn start_starts_the_task_tells_the_window_and_relays_its_first_round() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    ev(&mut e, "w1", 2, T0 + 2_000, offer("task_ab12", false));
    let (card, buttons) = offer_card(&e);
    assert!(e.ui_answer(&card, &button(&buttons, "new_task"), None, T0 + 3_000));
    // Nothing said yet: the task is started first, CouchShip's own way.
    assert!(said_to(&mut e, "w1", T0 + 3_100).is_none());
    let l = e.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].kind, LaunchKind::Proposal(card.clone()));
    assert_eq!(
        l[0].request.text,
        "Read the first line of README.md and report it."
    );
    assert!(
        l[0].request.worktree,
        "always a folder of its own, whatever the window said"
    );
    assert_eq!(l[0].request.mode, "auto", "the window's own mode");
    e.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "bg01".into(),
            branch: None,
        }),
        None,
        T0 + 4_000,
    );
    assert!(matches!(state(&e, &card), CardState::Applied { .. }));
    assert_ne!(e.ledger().window("bg01").unwrap().task_id, task);
    // The offering window is at work: told when its turn ends, not in the middle.
    assert!(said_to(&mut e, "w1", T0 + 4_100).is_none());
    ev(&mut e, "w1", 3, T0 + 5_000, turn_done("u1"));
    let words = deliver_all(&mut e, "w1", T0 + 5_100);
    assert_eq!(words.len(), 1);
    assert!(
        words[0].contains("started the new task you offered"),
        "{}",
        words[0]
    );
    assert!(
        words[0].contains("dismiss_task (task_id task_ab12)"),
        "{}",
        words[0]
    );
    // What the core said is not the person's words in the window's conversation.
    let d = e.detail_json(&task).unwrap_or_default();
    assert!(!d.contains("started the new task you offered"));
    // The window withdraws its offer: nothing changes here (the card is done already).
    ev(
        &mut e,
        "w1",
        4,
        T0 + 6_000,
        EventKind::ProposalGone {
            id: "task_ab12".into(),
        },
    );
    assert!(matches!(state(&e, &card), CardState::Applied { .. }));
    // The new task's first round ends by itself: the idle window is told, with its last words.
    hello_bg(&mut e, "bg01");
    ev(&mut e, "bg01", 1, T0 + 7_000, turn_start("b1"));
    ev(
        &mut e,
        "bg01",
        2,
        T0 + 8_000,
        EventKind::Text {
            turn_id: Some("b1".into()),
            step: None,
            mid: None,
            text: "The first line of README is # CouchShip".into(),
        },
    );
    ev(&mut e, "bg01", 3, T0 + 9_000, turn_done("b1"));
    let words = deliver_all(&mut e, "w1", T0 + 9_100);
    assert_eq!(words.len(), 1);
    assert!(words[0].contains("finished a round"), "{}", words[0]);
    assert!(
        words[0].contains("The first line of README is # CouchShip"),
        "{}",
        words[0]
    );
    // Once.
    ev(&mut e, "bg01", 4, T0 + 10_000, turn_start("b2"));
    ev(&mut e, "bg01", 5, T0 + 11_000, turn_done("b2"));
    assert!(deliver_all(&mut e, "w1", T0 + 11_100).is_empty());
}

fn hello_bg(e: &mut Engine, window: &str) {
    e.hello(
        Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.27".into(),
            claude_version: None,
            surface: Some("cli".into()),
            cwd: "/tmp/cs-1208-offer/couchship".into(),
            model: None,
            permission_mode: Some("auto".into()),
            started_by: Some("bg".into()),
            session_started_ms: None,
        },
        Some("feature".into()),
        T0 + 6_500,
    );
}

#[test]
fn a_start_that_fails_leaves_the_card_open_to_try_again() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, offer("task_ab12", false));
    let (card, buttons) = offer_card(&e);
    assert!(e.ui_answer(&card, &button(&buttons, "new_task"), None, T0 + 2_000));
    let l = e.take_launches();
    e.launched(&l[0], Err("no claude".into()), None, T0 + 3_000);
    assert_eq!(state(&e, &card), CardState::Open);
    assert!(said_to(&mut e, "w1", T0 + 3_100).is_none());
}

#[test]
fn the_card_goes_when_withdrawn_or_seen_on_the_computer() {
    // Withdrawn by the window.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, offer("task_ab12", false));
    let (card, _) = offer_card(&e);
    ev(
        &mut e,
        "w1",
        2,
        T0 + 2_000,
        EventKind::ProposalGone {
            id: "task_ab12".into(),
        },
    );
    assert!(matches!(state(&e, &card), CardState::Closed(_)));
    // The person typed in that window on the computer.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, offer("task_ab12", false));
    let (card, _) = offer_card(&e);
    ev(
        &mut e,
        "w1",
        2,
        T0 + 2_000,
        EventKind::Prompt {
            origin: "pc".into(),
            text: "not in a new task, thanks".into(),
            attachments: None,
            images: None,
        },
    );
    assert!(matches!(state(&e, &card), CardState::Closed(_)));
    // A session the app started from that window said hello (clicked on the computer).
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        "w1",
        1,
        T0 + 500,
        EventKind::DesktopId {
            id: "local_aaa".into(),
            parent: None,
        },
    );
    ev(&mut e, "w1", 2, T0 + 1_000, offer("task_ab12", false));
    let (card, _) = offer_card(&e);
    hello(&mut e, "w2");
    ev(
        &mut e,
        "w2",
        1,
        T0 + 2_000,
        EventKind::DesktopId {
            id: "local_bbb".into(),
            parent: Some("local_aaa".into()),
        },
    );
    assert!(matches!(state(&e, &card), CardState::Closed(_)));
}

#[test]
fn an_offer_the_window_waits_on_has_no_buttons_and_goes_when_picked_there() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, offer("toolu_01", true));
    let (card, buttons) = offer_card(&e);
    assert!(buttons.is_empty());
    let c = e
        .ledger()
        .cards()
        .iter()
        .find(|c| c.card.id == card)
        .unwrap()
        .card
        .clone();
    assert_eq!(c.proposal.unwrap().wait, Some(true));
    ev(
        &mut e,
        "w1",
        2,
        T0 + 2_000,
        EventKind::ProposalGone {
            id: "toolu_01".into(),
        },
    );
    assert!(matches!(state(&e, &card), CardState::Closed(_)));
}

/// The same core as after a restart: what it saved, read back; its windows say hello again.
fn restarted(e: &Engine, windows: &[&str]) -> Engine {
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
        &e.save(),
    )
    .unwrap();
    for w in windows {
        if *w == "bg01" {
            hello_bg(&mut e, w);
        } else {
            hello(&mut e, w);
        }
    }
    e
}

#[test]
fn after_a_restart_the_card_still_goes_and_the_started_task_still_tells_its_window() {
    // An offer, then the core restarts: the window withdrawing it still takes the card away.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, offer("task_ab12", false));
    let (card, _) = offer_card(&e);
    let mut e = restarted(&e, &["w1"]);
    assert_eq!(state(&e, &card), CardState::Open);
    ev(
        &mut e,
        "w1",
        2,
        T0 + 2_000,
        EventKind::ProposalGone {
            id: "task_ab12".into(),
        },
    );
    assert!(matches!(state(&e, &card), CardState::Closed(_)));

    // Typed in that window on the computer after a restart: the card goes too.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, offer("task_ab12", false));
    let (card, _) = offer_card(&e);
    let mut e = restarted(&e, &["w1"]);
    ev(
        &mut e,
        "w1",
        2,
        T0 + 2_000,
        EventKind::Prompt {
            origin: "pc".into(),
            text: "no new task".into(),
            attachments: None,
            images: None,
        },
    );
    assert!(matches!(state(&e, &card), CardState::Closed(_)));

    // Started from the card while the window works; the core restarts before that turn ends and
    // again before the new task's round ends: the window still gets both, the card's id in the first.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, "w1", 1, T0 + 1_000, turn_start("u1"));
    ev(&mut e, "w1", 2, T0 + 2_000, offer("task_ab12", false));
    let (card, buttons) = offer_card(&e);
    assert!(e.ui_answer(&card, &button(&buttons, "new_task"), None, T0 + 3_000));
    let l = e.take_launches();
    e.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "bg01".into(),
            branch: None,
        }),
        None,
        T0 + 4_000,
    );
    let mut e = restarted(&e, &["w1", "bg01"]);
    ev(&mut e, "w1", 3, T0 + 5_000, turn_done("u1"));
    let words = deliver_all(&mut e, "w1", T0 + 5_100);
    assert_eq!(words.len(), 1, "{words:?}");
    assert!(
        words[0].contains("dismiss_task (task_id task_ab12)"),
        "{}",
        words[0]
    );
    let mut e = restarted(&e, &["w1", "bg01"]);
    ev(&mut e, "bg01", 1, T0 + 7_000, turn_start("b1"));
    ev(
        &mut e,
        "bg01",
        2,
        T0 + 8_000,
        EventKind::Text {
            turn_id: Some("b1".into()),
            step: None,
            mid: None,
            text: "The first line of README is # CouchShip".into(),
        },
    );
    ev(&mut e, "bg01", 3, T0 + 9_000, turn_done("b1"));
    let words = deliver_all(&mut e, "w1", T0 + 9_100);
    assert_eq!(words.len(), 1, "{words:?}");
    assert!(words[0].contains("finished a round"), "{}", words[0]);
}
