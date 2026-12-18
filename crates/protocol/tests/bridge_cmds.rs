//! The commands to a window are `say` (slash commands too), `stop` and `model`; `command` and
//! `reload` were never used and are not read.

use pocketpane_protocol::bridge::CmdKind;
use serde_json::json;

#[test]
fn b1_the_three_commands_and_no_others() {
    let say: CmdKind = serde_json::from_value(json!({"kind": "say", "text": "/compact"})).unwrap();
    assert_eq!(
        say,
        CmdKind::Say {
            text: "/compact".into()
        }
    );
    let stop: CmdKind = serde_json::from_value(json!({"kind": "stop"})).unwrap();
    assert_eq!(stop, CmdKind::Stop);
    let model: CmdKind =
        serde_json::from_value(json!({"kind": "model", "model": "claude-haiku-5-5"})).unwrap();
    assert_eq!(
        model,
        CmdKind::Model {
            model: Some("claude-haiku-5-5".into()),
            effort: None
        }
    );
    for gone in [
        json!({"kind": "command", "command": "compact"}),
        json!({"kind": "reload"}),
    ] {
        assert!(
            serde_json::from_value::<CmdKind>(gone.clone()).is_err(),
            "{gone}"
        );
    }
}

/// `ready` asks a new task woken in the desktop app whether it is ready for the person's first
/// words; the mode it waits for is left out when none was asked.
#[test]
fn b2_ready_with_or_without_a_mode() {
    let with: CmdKind = serde_json::from_value(json!({"kind": "ready", "mode": "auto"})).unwrap();
    assert_eq!(
        with,
        CmdKind::Ready {
            mode: Some("auto".into())
        }
    );
    let without = CmdKind::Ready { mode: None };
    assert_eq!(
        serde_json::to_value(&without).unwrap(),
        json!({"kind": "ready"})
    );
    assert_eq!(
        serde_json::from_value::<CmdKind>(json!({"kind": "ready"})).unwrap(),
        without
    );
}
