//! C16: reading `claude agents --json --all` (shape as Claude Code 2.1.322 prints it, 2026-11-11).

use pocketpane_core::daemon::{agent_pids, agents_from_json, app_folder};
use pocketpane_core::engine::AgentSeen;

#[test]
fn a1_sessions_and_status_failed_ones_left_out() {
    let text = r#"[
      {"pid": 4032, "cwd": "/work/a", "kind": "interactive", "startedAt": 1794323068299,
       "sessionId": "ca6e351b-c535-424e-8554-78de99bdb691", "name": "a-4f", "status": "busy"},
      {"pid": 11764, "id": "e7a8e8a5", "cwd": "/work/b", "kind": "background", "startedAt": 1794452996306,
       "sessionId": "e7a8e8a5-ebc6-4aa8-baa2-f59acdce05c3", "name": "create a file", "status": "idle", "state": "done"},
      {"pid": 68384, "id": "d35ebad2", "cwd": "/work/b", "kind": "background", "sessionId": "d35ebad2-a517-43e3-aab7-0ed8cf107dc7",
       "status": "waiting", "waitingFor": "permission prompt", "state": "blocked"},
      {"id": "14ff62c6", "cwd": "/work/b", "kind": "background", "sessionId": "14ff62c6-33a7-4d93-9e9c-0b1cca3095fe", "state": "failed"}
    ]"#;
    let a = agents_from_json(text).unwrap();
    // The window's title comes along: it is the task's name. `kind: background`: nobody at its own
    // dialog, its cards are held (2026-11-23).
    let s = |session: &str, status: &str, name: Option<&str>, background: bool| AgentSeen {
        session: session.into(),
        status: status.into(),
        name: name.map(String::from),
        background,
        waiting_for: None,
        app: None,
    };
    assert_eq!(
        a,
        [
            s(
                "ca6e351b-c535-424e-8554-78de99bdb691",
                "busy",
                Some("a-4f"),
                false
            ),
            s(
                "e7a8e8a5-ebc6-4aa8-baa2-f59acdce05c3",
                "idle",
                Some("create a file"),
                true
            ),
            AgentSeen {
                // What it waits for comes along.
                waiting_for: Some("permission prompt".into()),
                ..s(
                    "d35ebad2-a517-43e3-aab7-0ed8cf107dc7",
                    "waiting",
                    None,
                    true
                )
            },
        ]
    );
    assert_eq!(agents_from_json("not json"), None);
    // The pids, to find the app a waiting window is open in.
    let pids = agent_pids(text);
    assert_eq!(
        pids.get("ca6e351b-c535-424e-8554-78de99bdb691"),
        Some(&4032)
    );
    assert_eq!(pids.get("14ff62c6-33a7-4d93-9e9c-0b1cca3095fe"), None);
}

#[test]
fn a2_the_app_a_window_is_open_in_from_its_process_path() {
    // "Open that window" brings the app to the front; helpers other apps keep under a
    // Library folder (the Claude app's own `claude.app`) are not the window's app.
    assert_eq!(
        app_folder("/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"),
        Some((
            "Terminal".into(),
            "/System/Applications/Utilities/Terminal.app".into()
        ))
    );
    assert_eq!(
        app_folder(
            "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)"
        ),
        Some((
            "Visual Studio Code".into(),
            "/Applications/Visual Studio Code.app".into()
        ))
    );
    assert_eq!(
        app_folder(
            "/var/app/Library/Application Support/Claude/claude-code/2.1.331/abc/claude.app/Contents/MacOS/claude"
        ),
        None
    );
    assert_eq!(app_folder("/bin/zsh"), None);
    assert_eq!(app_folder("-zsh"), None);
}

/// Already open in a terminal, "open on the computer" goes to that one.
#[test]
fn finds_the_terminal_a_background_window_is_open_in() {
    let ps = "  101 /u/me/.local/bin/claude attach 080a9053\n  102 claude attach 269e13fa\n  \
              103 /u/me/.local/bin/claude agents\n  104 grep claude attach-080a9053\n";
    assert_eq!(pocketpane_core::daemon::attached(ps, "080a9053"), [101]);
    assert_eq!(pocketpane_core::daemon::attached(ps, "269e13fa"), [102]);
    assert!(pocketpane_core::daemon::attached(ps, "11111111").is_empty());
}

/// "Answerable from the phone": before an answer goes to a window, whether it still waits.
#[test]
fn still_waits_only_when_the_list_says_waiting_now() {
    let list = r#"[
        {"sessionId": "a", "kind": "interactive", "status": "waiting", "waitingFor": "input needed"},
        {"sessionId": "b", "kind": "interactive", "status": "busy"}]"#;
    let gone = Err(pocketpane_core::engine::NOT_WAITING.to_string());
    assert_eq!(pocketpane_core::daemon::still_waits(list, "a"), Ok(()));
    assert_eq!(pocketpane_core::daemon::still_waits(list, "b"), gone);
    assert_eq!(pocketpane_core::daemon::still_waits(list, "c"), gone);
    assert!(pocketpane_core::daemon::still_waits("oops", "a").is_err());
}
