//! Found on a real phone: a task opened from the "suggest a new task" card finished a round, and the
//! window that proposed it never heard "done". The real order: `claude --bg` prints a short id and
//! starts, the plugin reports in under the full id (the core renames it), the task is handed to the
//! desktop app at once and woken by another session's words (that round answers only "OK"), the first
//! sentence is handed in only after that round ends, then one more round is finished.
//! What was remembered was the short id, which no longer matched after the rename; the waking round
//! must not count as done either. Made-up data.

#![allow(dead_code)] // the world is the one auto_first_turn.rs uses, as it is

use pocketpane_core::engine::*;
use pocketpane_core::launcher::Started;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::Who;
use serde_json::Value;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const DIR: &str = "/tmp/pp-rs-offer-handover/couchship";
const SHORT: &str = "5aeeeee1";
const ID: &str = "5aeeeee1-2d4b-4a34-8642-d941c4e466b8";
const NEW: &str = "1.0.34";

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    seq: u64,
}

fn world() -> World {
    std::fs::create_dir_all(DIR).unwrap();
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let peer = Peer {
        id: PHONE.into(),
        agree_pub: phone.agree_pub(),
    };
    let mut core = Engine::new(pc, vec![peer], "ep1", T0);
    core.set_prefs(|p| p.home = Some("desktop".into()));
    core.set_detail_gap(0);
    World {
        core,
        phone,
        pc_pub,
        seq: 0,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let head = Head {
            msg_id: id.clone(),
            sent_at: now,
            expires_at: now + 600_000,
        };
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        let env = seal(&self.phone, &pc, head, body.to_string().as_bytes()).unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    /// What the phone was told since the last look, by type.
    fn told(&mut self, kind: &str) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .filter(|v: &Value| v["type"] == kind)
            .collect()
    }
    #[allow(clippy::too_many_arguments)]
    fn hello(
        &mut self,
        window: &str,
        instance: &str,
        surface: &str,
        version: &str,
        mode: Option<&str>,
        now: u64,
    ) {
        let h = Hello {
            window: window.into(),
            instance: instance.into(),
            bridge: BRIDGE,
            plugin_version: version.into(),
            claude_version: None,
            surface: Some(surface.into()),
            cwd: DIR.into(),
            model: None,
            permission_mode: mode.map(String::from),
            started_by: None,
            session_started_ms: None,
        };
        // Each window on a branch of its own (the new task's is `x`): a task of its own.
        let branch = if window == ID {
            "x".to_string()
        } else {
            format!("b-{window}")
        };
        self.core.hello(h, Some(branch), now);
    }
    /// An open window of the desktop app that can wake others, its plugin `version`, itself in `mode`.
    fn helper(&mut self, window: &str, version: &str, mode: Option<&str>, now: u64) {
        self.hello(window, "i1", "desktop", version, mode, now);
        let id = format!("local_{window}");
        self.event(window, "i1", EventKind::DesktopId { id, parent: None }, now);
    }
    fn event(&mut self, window: &str, instance: &str, kind: EventKind, now: u64) {
        self.seq += 1;
        let events = vec![Event {
            seq: self.seq,
            at: now,
            kind,
        }];
        let e = Events {
            window: window.into(),
            instance: instance.into(),
            events,
        };
        self.core.events(e, now).unwrap();
    }
    fn task(&self) -> String {
        let ws = self.core.ledger().windows();
        ws.iter().find(|w| w.id == ID).unwrap().task_id.clone()
    }
    /// The plugin of `window` takes its next command.
    fn take(&mut self, window: &str, instance: &str, now: u64) -> Option<Cmd> {
        self.core.next(window, instance, now).unwrap()
    }
    fn done(&mut self, cmd: &Cmd, outcome: &str, message: Option<&str>, now: u64) {
        let r = CmdResult {
            cmd_id: cmd.cmd_id.clone(),
            outcome: outcome.into(),
            message: message.map(String::from),
        };
        self.core.result(r, now);
    }
    /// The task's "you said" lines, as the pages get them.
    fn yous(&self) -> Vec<String> {
        let ms = self.core.task_detail(&self.task()).messages;
        ms.unwrap_or_default()
            .into_iter()
            .filter(|m| m.who == Who::You)
            .map(|m| m.text)
            .collect()
    }
    /// What Claude said and how its turns ended, as the pages get them.
    fn claude(&self) -> Vec<String> {
        let ms = self.core.task_detail(&self.task()).messages;
        ms.unwrap_or_default()
            .into_iter()
            .filter_map(|m| match m.who {
                Who::Claude => Some(m.text),
                Who::Note => m
                    .note
                    .filter(|n| n.kind == "turn")
                    .map(|n| format!("[turn {}]", n.outcome)),
                _ => None,
            })
            .collect()
    }
}

fn turn(w: &mut World, window: &str, instance: &str, id: &str, words: &str, from: u64) {
    w.event(
        window,
        instance,
        EventKind::TurnStart {
            turn_id: Some(id.into()),
            agent: None,
        },
        from,
    );
    w.event(
        window,
        instance,
        EventKind::Text {
            turn_id: Some(id.into()),
            step: Some(0),
            mid: None,
            text: words.into(),
        },
        from + 500,
    );
    w.event(
        window,
        instance,
        EventKind::TurnComplete {
            turn_id: Some(id.into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: Some(1_000),
        },
        from + 1_000,
    );
}

/// The words handed to `window` since, each taken and delivered; any other command is taken as done.
fn said_to(w: &mut World, window: &str, instance: &str, now: u64) -> Vec<String> {
    let mut out = vec![];
    while let Some(c) = w.take(window, instance, now) {
        let outcome = match &c.kind {
            CmdKind::Say { text } => {
                out.push(text.clone());
                "delivered"
            }
            CmdKind::Wake { .. } => "woken",
            _ => "delivered",
        };
        w.done(&c, outcome, None, now);
    }
    out
}

#[test]
fn a_task_started_from_an_offer_tells_its_window_once_its_first_real_round_is_done() {
    let _ = Value::Null;
    let mut w = world();
    // The offering window: a desktop window in Auto, which also wakes the new task there.
    w.helper("here", NEW, Some("auto"), T0);
    w.core.project_seen(DIR, true, true, T0);
    w.event(
        "here",
        "i1",
        EventKind::Proposal {
            id: "task_ab12".into(),
            title: "Read the first line of README".into(),
            prompt: "Read the first line of README.md and report it.".into(),
            worktree: Some(false),
            wait: None,
        },
        T0 + 100,
    );
    let card = w
        .core
        .ledger()
        .cards()
        .iter()
        .find(|c| c.card.proposal.is_some())
        .unwrap()
        .card
        .clone();
    let start = card
        .options
        .iter()
        .flatten()
        .find(|o| o.app.as_deref() == Some("new_task"))
        .unwrap()
        .id
        .clone();
    assert!(w.core.ui_answer(&card.id, &start, None, T0 + 200));
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert!(l[0].request.worktree, "always a folder of its own");
    // `claude --bg` printed the short id; the window is told it started and withdraws its card.
    let s = Started {
        session: SHORT.into(),
        branch: Some("x".into()),
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 300);
    let told = said_to(&mut w, "here", "i1", T0 + 400);
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].contains("task_id task_ab12"));
    // Its plugin says hello with the whole id, its first turn begins, and it is handed over.
    w.hello(ID, "i1", "none", NEW, None, T0 + 500);
    w.event(
        ID,
        "i1",
        EventKind::TurnStart {
            turn_id: Some("u1".into()),
            agent: None,
        },
        T0 + 600,
    );
    w.event(
        ID,
        "i1",
        EventKind::Prompt {
            origin: "pc".into(),
            text: "Read the first line of README.md and report it.".into(),
            attachments: None,
            images: None,
        },
        T0 + 610,
    );
    assert_eq!(
        w.core.to_hand_over(T0 + 1_000),
        [(ID.to_string(), DIR.to_string())]
    );
    w.core.handing_over(ID, T0 + 1_050);
    w.event(ID, "i1", EventKind::SessionEnd { reason: None }, T0 + 1_200);
    w.core.handed_over(ID, true, T0 + 1_500);
    // Woken in the desktop app by a note from the offering window; its plugin comes up again.
    let wake = w.take("here", "i1", T0 + 1_600).expect("asked to wake it");
    assert!(matches!(wake.kind, CmdKind::Wake { .. }), "{:?}", wake.kind);
    w.done(&wake, "woken", Some("mode asked"), T0 + 2_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    // The note's turn ends first, and not with a bare 「OK」 this time: still not a round of the task's.
    turn(&mut w, ID, "i2", "n1", "OK, I am here.", T0 + 2_700);
    assert!(
        said_to(&mut w, "here", "i1", T0 + 3_800).is_empty(),
        "the note's turn is not the task's round"
    );
    // Ready: the first words go in, then the task's own round ends by itself.
    let ready = w
        .take(ID, "i2", T0 + 3_900)
        .expect("asked whether it is ready");
    w.done(
        &ready,
        "delivered",
        Some("turn over; mode auto"),
        T0 + 4_000,
    );
    let say = w.take(ID, "i2", T0 + 4_100).expect("the first words go in");
    assert!(matches!(say.kind, CmdKind::Say { .. }));
    w.done(&say, "delivered", None, T0 + 4_200);
    turn(
        &mut w,
        ID,
        "i2",
        "u2",
        "The first line of README is # CouchShip",
        T0 + 4_300,
    );
    let done = said_to(&mut w, "here", "i1", T0 + 6_000);
    assert_eq!(done.len(), 1, "{done:?}");
    assert!(done[0].contains("finished a round"), "{}", done[0]);
    assert!(
        done[0].contains("The first line of README is # CouchShip"),
        "{}",
        done[0]
    );
    // Once.
    turn(&mut w, ID, "i2", "u3", "Anything else?", T0 + 7_000);
    assert!(said_to(&mut w, "here", "i1", T0 + 9_000).is_empty());
}
