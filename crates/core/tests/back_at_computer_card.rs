//! In a turn the phone's words started, Claude says a step only the person can do at the computer
//! in a paragraph of its own and registers it with CouchShip's own tool. The core marks the phone's
//! words for the plugin (`from_phone`, not the Mac's), shows the step as a "back at the computer" card with
//! one button "Got it", and takes it away when the window works again, when the window ends, or
//! on "Got it"; kept across a restart while open, never brought back once gone. Made-up
//! conversations only.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, seal};
use pocketpane_ledger::CardState;
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::FromPhone;
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

fn me(id: &str, k: u8) -> Me {
    Me {
        id: id.into(),
        agree_priv: [k; 32],
    }
}

fn fresh() -> Engine {
    Engine::new(
        me(PC, 7),
        vec![Peer {
            id: PHONE.into(),
            agree_pub: me(PHONE, 9).agree_pub(),
        }],
        "ep1",
        T0,
    )
}

/// The same core as after a restart: what it saved, read back; the window says hello again.
fn restarted(e: &Engine) -> Engine {
    let mut e = Engine::load(
        me(PC, 7),
        vec![Peer {
            id: PHONE.into(),
            agree_pub: me(PHONE, 9).agree_pub(),
        }],
        &e.save(),
    )
    .unwrap();
    hello(&mut e, "w1");
    e
}

/// The phone sends `body`, sealed as a real phone does.
fn phone_sends(e: &mut Engine, body: Value, now: u64) {
    let id = pocketpane_crypto::new_msg_id().unwrap();
    let env = seal(
        &me(PHONE, 9),
        &Peer {
            id: PC.into(),
            agree_pub: me(PC, 7).agree_pub(),
        },
        Head {
            msg_id: id,
            sent_at: now,
            expires_at: now + 300_000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    e.receive(&serde_json::to_string(&env).unwrap(), now);
}

fn hello(e: &mut Engine, window: &str) -> String {
    e.hello(
        Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.40".into(),
            claude_version: None,
            surface: Some("desktop".into()),
            cwd: "/tmp/cs-1208-atpc/app".into(),
            model: None,
            permission_mode: Some("auto".into()),
            started_by: None,
            session_started_ms: None,
        },
        Some("main".into()),
        T0,
    );
    e.ledger().window(window).unwrap().task_id.clone()
}

fn ev(e: &mut Engine, seq: u64, at: u64, kind: EventKind) {
    e.events(
        Events {
            window: "w1".into(),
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

fn step(what: &str, why: Option<&str>) -> EventKind {
    EventKind::AtComputer {
        what: what.into(),
        why: why.map(Into::into),
    }
}

/// The open "back at the computer" cards' ids.
fn open_steps(e: &Engine) -> Vec<String> {
    e.ledger()
        .cards()
        .iter()
        .filter(|c| c.card.at_computer.is_some() && c.state == CardState::Open)
        .map(|c| c.card.id.clone())
        .collect()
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

/// Every command handed to the window now, each taken as delivered.
fn handed(e: &mut Engine, at: u64) -> Vec<Cmd> {
    let mut out = vec![];
    while let Some(cmd) = e.next("w1", "i1", at).unwrap() {
        e.result(
            CmdResult {
                cmd_id: cmd.cmd_id.clone(),
                outcome: "delivered".into(),
                message: None,
            },
            at,
        );
        out.push(cmd);
    }
    out
}

#[test]
fn the_phones_words_are_marked_for_the_plugin_and_the_macs_are_not() {
    let mut e = fresh();
    let task = hello(&mut e, "w1");
    phone_sends(
        &mut e,
        json!({"type": "task.say", "schema": 1, "task_id": task, "text": "Install the new version"}),
        T0 + 1_000,
    );
    let cmds = handed(&mut e, T0 + 1_100);
    assert_eq!(cmds.len(), 1);
    assert!(cmds[0].from_phone, "a phone's words");
    let wire = serde_json::to_value(&cmds[0]).unwrap();
    assert_eq!(wire["kind"], "say");
    assert_eq!(wire["text"], "Install the new version");
    assert_eq!(
        wire["from_phone"], true,
        "flat beside the words, as the plugin reads it"
    );

    e.ui_act(
        FromPhone::read(json!({"type": "task.say", "task_id": task, "text": "Sent from the Mac"}))
            .unwrap(),
        T0 + 2_000,
    );
    let cmds = handed(&mut e, T0 + 2_100);
    assert_eq!(cmds.len(), 1);
    assert!(!cmds[0].from_phone, "the Mac's words");
    let wire = serde_json::to_value(&cmds[0]).unwrap();
    assert!(
        wire.get("from_phone").is_none(),
        "not sent when false: {wire}"
    );
}

#[test]
fn a_step_is_a_card_with_one_got_it_button_once_per_step() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, 1, T0 + 1_000, turn_start("u1"));
    ev(
        &mut e,
        2,
        T0 + 2_000,
        step(
            " Type the login password in the box that pops up in the terminal ",
            Some("The password can only be typed on this computer"),
        ),
    );
    let open = open_steps(&e);
    assert_eq!(open.len(), 1);
    let c = e
        .ledger()
        .cards()
        .iter()
        .find(|c| c.card.id == open[0])
        .unwrap()
        .card
        .clone();
    assert_eq!(
        c.closing,
        Some(true),
        "an older screen shows it as a question"
    );
    assert_eq!(
        c.question.as_deref(),
        Some("Type the login password in the box that pops up in the terminal")
    );
    let a = c.at_computer.clone().unwrap();
    assert_eq!(
        a.what,
        "Type the login password in the box that pops up in the terminal"
    );
    assert_eq!(
        a.why.as_deref(),
        Some("The password can only be typed on this computer")
    );
    let buttons: Vec<(String, Option<String>)> = c
        .options
        .iter()
        .flatten()
        .map(|o| (o.id.clone(), o.app.clone()))
        .collect();
    assert_eq!(
        buttons,
        vec![("o1".to_string(), Some("got_it".to_string()))]
    );
    // The same step told again in the round: still one card. Another step: a card of its own.
    ev(
        &mut e,
        3,
        T0 + 3_000,
        step(
            "Type the login password in the box that pops up in the terminal",
            None,
        ),
    );
    assert_eq!(open_steps(&e).len(), 1);
    ev(
        &mut e,
        4,
        T0 + 4_000,
        step(
            "Plug in the phone",
            Some("It has to be plugged into this computer with a cable"),
        ),
    );
    assert_eq!(open_steps(&e).len(), 2);
    // Nothing to say: empty.
    ev(&mut e, 5, T0 + 5_000, step("  ", None));
    assert_eq!(open_steps(&e).len(), 2);
    // The round ends by itself: the cards stay till the window works again.
    ev(
        &mut e,
        6,
        T0 + 6_000,
        EventKind::TurnComplete {
            turn_id: Some("u1".into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: Some(5_000),
        },
    );
    assert_eq!(open_steps(&e).len(), 2);
}

#[test]
fn got_it_on_the_phone_or_the_mac_takes_it_away_and_says_nothing_to_the_window() {
    // The phone.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        1,
        T0 + 1_000,
        step("Sign in to GitHub in the browser", None),
    );
    let card = open_steps(&e)[0].clone();
    phone_sends(
        &mut e,
        json!({"type": "card.answer", "schema": 1, "card_id": card, "choice": "o1"}),
        T0 + 2_000,
    );
    assert!(
        matches!(state(&e, &card), CardState::Applied { .. }),
        "{:?}",
        state(&e, &card)
    );
    assert!(
        handed(&mut e, T0 + 2_100).is_empty(),
        "nothing said to the window"
    );

    // The Mac.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        1,
        T0 + 1_000,
        step("Sign in to GitHub in the browser", None),
    );
    let card = open_steps(&e)[0].clone();
    assert!(e.ui_answer(&card, "o1", None, T0 + 2_000));
    assert!(
        matches!(state(&e, &card), CardState::Applied { .. }),
        "{:?}",
        state(&e, &card)
    );
    assert!(
        handed(&mut e, T0 + 2_100).is_empty(),
        "nothing said to the window"
    );
}

#[test]
fn it_goes_when_the_window_works_again_or_ends() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        1,
        T0 + 1_000,
        step("Click Allow in the box that pops up on the computer", None),
    );
    let card = open_steps(&e)[0].clone();
    ev(&mut e, 2, T0 + 2_000, turn_start("u2"));
    assert!(open_steps(&e).is_empty());
    assert!(
        matches!(state(&e, &card), CardState::Closed(_)),
        "{:?}",
        state(&e, &card)
    );

    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        1,
        T0 + 1_000,
        step("Click Allow in the box that pops up on the computer", None),
    );
    let card = open_steps(&e)[0].clone();
    ev(
        &mut e,
        2,
        T0 + 2_000,
        EventKind::SessionEnd {
            reason: Some("exit".into()),
        },
    );
    assert!(open_steps(&e).is_empty());
    assert!(
        matches!(state(&e, &card), CardState::Closed(_)),
        "{:?}",
        state(&e, &card)
    );
}

#[test]
fn kept_across_a_restart_while_open_and_not_brought_back_once_gone() {
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        1,
        T0 + 1_000,
        step(
            "Type the login password in the box that pops up in the terminal",
            None,
        ),
    );
    let card = open_steps(&e)[0].clone();
    let mut e = restarted(&e);
    assert_eq!(
        open_steps(&e),
        vec![card.clone()],
        "still there after a restart"
    );
    // Got it, then a restart: gone for good.
    assert!(e.ui_answer(&card, "o1", None, T0 + 2_000));
    let e = restarted(&e);
    assert!(open_steps(&e).is_empty(), "not brought back");
    // One that went when the window worked again does not come back either.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, 1, T0 + 1_000, step("Plug in the phone", None));
    ev(&mut e, 2, T0 + 2_000, turn_start("u2"));
    let e = restarted(&e);
    assert!(open_steps(&e).is_empty(), "not brought back");
}

#[test]
fn words_typed_as_an_answer_to_it_go_to_the_window_as_they_are() {
    // An older screen sends what is typed while the card is up as the card's answer.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(
        &mut e,
        1,
        T0 + 1_000,
        step("Sign in to GitHub in the browser", None),
    );
    let card = open_steps(&e)[0].clone();
    assert!(e.ui_answer(&card, "text: Signed in, carry on ", None, T0 + 2_000));
    let said: Vec<String> = handed(&mut e, T0 + 2_100)
        .into_iter()
        .filter_map(|c| match c.kind {
            CmdKind::Say { text } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(said, vec!["Signed in, carry on".to_string()]);
}

#[test]
fn asking_something_as_the_same_turn_ends_leaves_it_up() {
    // The desktop app's next-step box asks a question nearly every turn: the step left in that turn
    // stays; the window's older questions go as before; the next turn takes the step away.
    let mut e = fresh();
    hello(&mut e, "w1");
    ev(&mut e, 1, T0 + 1_000, turn_start("u1"));
    ev(
        &mut e,
        2,
        T0 + 2_000,
        step(
            "Type the login password in the box that pops up in the terminal",
            None,
        ),
    );
    let card = open_steps(&e)[0].clone();
    ev(
        &mut e,
        3,
        T0 + 3_000,
        EventKind::Ask {
            question: "Tell me when it is typed?".into(),
            options: vec!["Typed".into()],
            buttons: vec![],
            recap: None,
        },
    );
    ev(
        &mut e,
        4,
        T0 + 4_000,
        EventKind::TurnComplete {
            turn_id: Some("u1".into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: Some(3_000),
        },
    );
    assert_eq!(
        open_steps(&e),
        vec![card.clone()],
        "still up with the question"
    );
    let asks = e
        .ledger()
        .cards()
        .iter()
        .filter(|c| {
            c.card.closing == Some(true)
                && c.card.at_computer.is_none()
                && c.state == CardState::Open
        })
        .count();
    assert_eq!(asks, 1, "the question is a card of its own");
    ev(&mut e, 5, T0 + 5_000, turn_start("u2"));
    assert!(open_steps(&e).is_empty());
    assert!(matches!(state(&e, &card), CardState::Closed(_)));
}
