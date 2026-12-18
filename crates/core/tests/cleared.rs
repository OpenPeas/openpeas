//! `/clear` in a window, and `/resume` or `/branch` there: the same process goes on under another
//! session id (2026-12-11). Its plugin ends the old one and says hello as the new one.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Me, Peer};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::WindowState;

const T0: u64 = 1_794_298_920_000;

fn fresh() -> Engine {
    let me = |id: &str, k: u8| Me {
        id: id.into(),
        agree_priv: [k; 32],
    };
    let phone = me("d_phone_4b20", 9);
    let peer = Peer {
        id: phone.id.clone(),
        agree_pub: phone.agree_pub(),
    };
    Engine::new(me("d_pc_7c1e", 7), vec![peer], "ep1", T0)
}

fn hello(e: &mut Engine, window: &str, instance: &str, now: u64) -> HelloReply {
    e.hello(
        Hello {
            window: window.into(),
            instance: instance.into(),
            bridge: BRIDGE,
            plugin_version: "1.0.60".into(),
            claude_version: None,
            surface: Some("terminal".into()),
            cwd: "/work/p".into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        },
        Some("main".into()),
        now,
    )
}

fn tell(e: &mut Engine, window: &str, instance: &str, now: u64, kinds: Vec<EventKind>) -> bool {
    let events = kinds
        .into_iter()
        .zip(now..)
        .map(|(kind, seq)| Event { seq, at: now, kind })
        .collect();
    e.events(
        Events {
            window: window.into(),
            instance: instance.into(),
            events,
        },
        now,
    )
    .is_ok()
}

fn turn(text: &str, output: u64) -> Vec<EventKind> {
    vec![
        EventKind::Prompt {
            origin: "pc".into(),
            text: text.into(),
            attachments: None,
            images: None,
        },
        EventKind::Usage {
            model: "claude-haiku-5-5".into(),
            input_tokens: 0,
            output_tokens: output,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            agent: None,
        },
    ]
}

fn cleared() -> Vec<EventKind> {
    vec![EventKind::SessionEnd {
        reason: Some("clear".into()),
    }]
}

fn task_of(e: &Engine, window: &str) -> String {
    e.ledger().window(window).expect("window").task_id.clone()
}

#[test]
fn cl1_after_clear_the_window_is_a_new_task_with_its_own_words_and_usage() {
    let mut e = fresh();
    assert!(hello(&mut e, "w1", "i1", T0).accept);
    assert!(tell(&mut e, "w1", "i1", T0 + 10, turn("first", 100)));
    assert!(tell(&mut e, "w1", "i1", T0 + 20, cleared()));
    assert!(hello(&mut e, "w2", "i2", T0 + 30).accept);
    assert!(tell(&mut e, "w2", "i2", T0 + 40, turn("second", 7)));

    // A new conversation is a task of its own (the owner's choice, 2026-12-08).
    let (a, b) = (task_of(&e, "w1"), task_of(&e, "w2"));
    assert_ne!(a, b);
    assert_eq!(e.ledger().window("w1").unwrap().state, WindowState::Closed);
    assert_eq!(e.ledger().window("w2").unwrap().state, WindowState::Open);
    assert_eq!(e.usage().task_total(&a).tokens, 100);
    assert_eq!(e.usage().task_total(&b).tokens, 7);
    let said = |t: &str| -> Vec<String> {
        e.task_detail(t)
            .messages
            .unwrap_or_default()
            .into_iter()
            .map(|m| m.text)
            .collect()
    };
    assert_eq!(said(&a), ["first"]);
    assert_eq!(said(&b), ["second"]);

    // What the old conversation's plugin still says is not taken, and does not open it again.
    assert!(!tell(&mut e, "w1", "i1", T0 + 50, turn("late", 1)));
    assert!(!hello(&mut e, "w1", "i1", T0 + 60).accept);
}

#[test]
fn cl2_back_to_the_old_conversation_in_the_same_window_is_the_old_task() {
    let mut e = fresh();
    hello(&mut e, "w1", "i1", T0);
    let a = task_of(&e, "w1");
    tell(&mut e, "w1", "i1", T0 + 10, cleared());
    hello(&mut e, "w2", "i2", T0 + 20);
    tell(&mut e, "w2", "i2", T0 + 30, cleared());
    assert!(hello(&mut e, "w1", "i3", T0 + 40).accept);
    assert!(tell(&mut e, "w1", "i3", T0 + 50, turn("carry on", 5)));
    assert_eq!(task_of(&e, "w1"), a);
    assert_eq!(e.ledger().window("w1").unwrap().state, WindowState::Open);
    assert_eq!(e.ledger().window("w2").unwrap().state, WindowState::Closed);
    assert_eq!(e.usage().task_total(&a).tokens, 5);
}
