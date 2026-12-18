//! A new task started from the phone in Auto asked about every command in its first turn.
//!
//! What happened: the task starts in the background, is handed to the Claude desktop app as soon as
//! its first turn begins, and is woken there by another desktop session's note. The note told it to
//! do the person's request, so the work ran in the note's turn — not a turn of the person's, and
//! before the mode they picked was on the session (the app takes a session handed over as Manual).
//!
//! Now the note asks for nothing; the person's first words are handed in again by the task's own
//! plugin, as theirs, once it says it is ready (the note's turn over, the mode on the session).
//! Made-up tasks only.

use pocketpane_core::engine::*;
use pocketpane_core::launcher::Started;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::{Who, WindowState};
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
/// A folder that is there: the desktop app is only asked to wake a session whose folder is.
const DIR: &str = "/tmp/pp-rs-first-turn/couchship";
/// The new task's window, as `claude --bg` prints it and as its plugin says it.
const SHORT: &str = "3c723d67";
const ID: &str = "3c723d67-aaaa-bbbb-cccc-ddddeeeeffff";
/// The plugin this build ships (the woken task loads it), and one that sets a session's mode.
const NEW: &str = "1.0.29";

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

/// A new task sent from the phone in `mode` with `words`, its first turn just begun in the
/// background, then stopped and handed to the desktop app (the Mac says so). `helpers`: the desktop
/// windows open (name, plugin version, own mode).
fn handed_over(mode: &str, words: &str, helpers: &[(&str, &str, Option<&str>)]) -> World {
    handed_over_from(false, mode, words, helpers)
}

/// As [`handed_over`], the task started on the phone, or (`mac`) on the Mac.
fn handed_over_from(
    mac: bool,
    mode: &str,
    words: &str,
    helpers: &[(&str, &str, Option<&str>)],
) -> World {
    let mut w = world();
    for (i, (name, version, own)) in helpers.iter().enumerate() {
        w.helper(name, version, *own, T0 + i as u64);
    }
    w.core.project_seen(DIR, true, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let new = json!({"type": "task.new", "project_id": pid, "text": words, "mode": mode, "worktree": true});
    if mac {
        w.core.ui_act(
            pocketpane_protocol::sync::FromPhone::read(new).unwrap(),
            T0 + 5,
        );
    } else {
        w.send(new, T0 + 5);
    }
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "started with `claude --bg`");
    let s = Started {
        session: SHORT.into(),
        branch: Some("x".into()),
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 10);
    w.hello(ID, "i1", "none", NEW, None, T0 + 100);
    let start = EventKind::TurnStart {
        turn_id: Some("u1".into()),
        agent: None,
    };
    w.event(ID, "i1", start, T0 + 200);
    // The background window tells the words it was started with as typed there (`claude --bg -- …`).
    let typed = EventKind::Prompt {
        origin: "pc".into(),
        text: words.into(),
        attachments: None,
        images: None,
    };
    w.event(ID, "i1", typed, T0 + 210);
    assert_eq!(
        w.core.to_hand_over(T0 + 1_000),
        [(ID.to_string(), DIR.to_string())],
        "handed over as soon as its first turn begins"
    );
    // `claude stop` ends the session in the middle of its turn: the turn's end is never told.
    w.core.handing_over(ID, T0 + 1_050);
    w.event(ID, "i1", EventKind::SessionEnd { reason: None }, T0 + 1_200);
    w.core.handed_over(ID, true, T0 + 1_500);
    if !mac {
        w.told("task.new.result");
    }
    w
}

fn wake_of(c: &Cmd) -> (String, Option<String>) {
    let CmdKind::Wake { text, mode, .. } = &c.kind else {
        panic!("not a wake: {:?}", c.kind)
    };
    (text.clone().unwrap_or_default(), mode.clone())
}

/// The note's turn in the woken session: begins, Claude says 「OK」, ends.
fn note_turn(w: &mut World, from: u64) {
    let start = EventKind::TurnStart {
        turn_id: Some("n1".into()),
        agent: None,
    };
    w.event(ID, "i2", start, from);
    let ok = EventKind::Text {
        turn_id: Some("n1".into()),
        step: Some(0),
        mid: None,
        text: "OK".into(),
    };
    w.event(ID, "i2", ok, from + 900);
    let over = EventKind::TurnComplete {
        turn_id: Some("n1".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: Some(1_000),
    };
    w.event(ID, "i2", over, from + 1_000);
}

/// Woken there, its own plugin up, the note answered, and asked whether it is ready.
fn woken(w: &mut World, helper: &str) -> Cmd {
    let c = w
        .take(helper, "i1", T0 + 1_600)
        .expect("a desktop window is asked to wake it");
    w.done(&c, "woken", Some("mode asked"), T0 + 2_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    note_turn(w, T0 + 2_700);
    w.take(ID, "i2", T0 + 2_700)
        .expect("asked whether it is ready")
}

// ------------------------------------------------------------------ the first turn is the person's

#[test]
fn picked_auto_the_note_asks_nothing_and_the_persons_words_start_the_turn() {
    let mut w = handed_over(
        "auto",
        "Look at today's visitor count",
        &[("here", "1.0.26", Some("auto"))],
    );
    // The desktop window is asked to wake it and to set the mode picked; the note does not tell it
    // to do the request (it did: 「do it now」, and the work ran in that note's turn).
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    let (note, mode) = wake_of(&c);
    assert_eq!(mode.as_deref(), Some("auto"));
    assert!(
        !note.contains("do it now"),
        "the note still tells it to do the request: {note}"
    );
    assert!(note.contains("do not use any tools") && note.contains("reply only \"OK\""));
    assert!(note.contains("do not repeat what is already done above"));
    w.done(&c, "woken", Some("mode asked"), T0 + 2_500);
    // Up there: asked whether it is ready, with the mode that is being set. No words yet.
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    let ready = w
        .take(ID, "i2", T0 + 2_700)
        .expect("asked whether it is ready");
    assert_eq!(
        ready.kind,
        CmdKind::Ready {
            mode: Some("auto".into())
        }
    );
    assert!(
        w.take(ID, "i2", T0 + 2_800).is_none(),
        "the words wait until it says it is ready"
    );
    // Ready (the note's turn over, the app has the session in Auto): the person's own words go in,
    // by the task's own plugin, as theirs.
    w.done(
        &ready,
        "delivered",
        Some("turn over; mode auto"),
        T0 + 6_000,
    );
    let say = w.take(ID, "i2", T0 + 6_100).expect("the first words go in");
    assert_eq!(
        say.kind,
        CmdKind::Say {
            text: "Look at today's visitor count".into()
        }
    );
    w.done(&say, "delivered", None, T0 + 6_200);
    // One message in the conversation, nothing told to the phone about a second, no copy started.
    assert_eq!(w.yous(), ["Look at today's visitor count"]);
    assert!(w.told("task.say.result").is_empty());
    assert!(
        w.core.take_launches().is_empty(),
        "never in the background as well"
    );
    assert!(w.take(ID, "i2", T0 + 6_300).is_none());
    assert!(w.take("here", "i1", T0 + 6_300).is_none(), "woken once");
}

#[test]
fn picked_manual_nothing_is_set_and_nothing_makes_it_auto() {
    // "Ask me every time": no mode goes with the wake, none is waited for, the task stays as picked.
    let mut w = handed_over(
        "default",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    let (note, mode) = wake_of(&c);
    assert_eq!(mode, None, "Manual is how the app takes it: nothing to set");
    assert!(!note.contains("do it now"));
    w.done(&c, "woken", None, T0 + 2_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    let ready = w.take(ID, "i2", T0 + 2_700).unwrap();
    assert_eq!(ready.kind, CmdKind::Ready { mode: None });
    w.done(
        &ready,
        "delivered",
        Some("turn over; no mode asked"),
        T0 + 4_000,
    );
    let say = w.take(ID, "i2", T0 + 4_100).unwrap();
    assert_eq!(
        say.kind,
        CmdKind::Say {
            text: "Tidy the home page".into()
        }
    );
    let task = w.task();
    assert_eq!(
        w.core.ledger().task(&task).unwrap().mode.as_deref(),
        Some("default")
    );
    // Plan and Accept edits are set like Auto: each as picked, never another.
    for picked in ["plan", "acceptEdits"] {
        let mut w = handed_over(
            picked,
            "Tidy the home page",
            &[("here", "1.0.26", Some("auto"))],
        );
        let c = w.take("here", "i1", T0 + 1_600).unwrap();
        assert_eq!(wake_of(&c).1.as_deref(), Some(picked));
    }
}

/// Measured 2026-12-05: the hand-over is told done before the app has the session, the first wake
/// comes back 「not found」 and the same window asks again two seconds later. That second try left
/// the mode out, and the one asking of the task was already spent: the mode was never set.
#[test]
fn woken_too_early_the_next_try_still_carries_the_mode() {
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    let not_found =
        "Message not delivered: session local_3c723d67 not found. (delivery: undelivered)";
    w.done(&c, "failed", Some(not_found), T0 + 1_700);
    w.core.tick(T0 + 3_800);
    let again = w.take("here", "i1", T0 + 3_800).expect("asked again");
    assert_eq!(wake_of(&again).1.as_deref(), Some("auto"), "the mode again");
    assert_eq!(again.kind, c.kind, "the same request");
    w.done(&again, "woken", Some("mode asked"), T0 + 4_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 4_600);
    let ready = w.take(ID, "i2", T0 + 4_700).unwrap();
    assert_eq!(
        ready.kind,
        CmdKind::Ready {
            mode: Some("auto".into())
        }
    );
}

#[test]
fn a_window_in_auto_is_the_one_asked_to_set_auto() {
    // From a window in Auto the app's approval is auto mode's own check; from any other the app
    // asks the person. The Manual one was at work last: it is still not the one asked.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[
            ("auto-one", "1.0.26", Some("auto")),
            ("manual-one", "1.0.26", Some("default")),
        ],
    );
    assert!(w.take("manual-one", "i1", T0 + 1_600).is_none());
    let c = w
        .take("auto-one", "i1", T0 + 1_600)
        .expect("the Auto window");
    assert_eq!(wake_of(&c).1.as_deref(), Some("auto"));
    // None in Auto: the latest at work that can set it (the person allows it once, as before).
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("manual-one", "1.0.26", Some("default"))],
    );
    let c = w.take("manual-one", "i1", T0 + 1_600).unwrap();
    assert_eq!(wake_of(&c).1.as_deref(), Some("auto"));
}

#[test]
fn nobody_there_can_set_the_mode_so_the_first_turn_is_done_here_as_picked() {
    // A desktop window whose plugin wakes with words but cannot set a mode (older than 1.0.26).
    let begun = |mode: &str| {
        let mut w = world();
        w.helper("old", "0.1.42", None, T0);
        w.core.project_seen(DIR, true, true, T0);
        let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
        w.send(
            json!({"type": "task.new", "project_id": pid, "text": "Tidy up", "mode": mode, "worktree": true}),
            T0 + 5,
        );
        let l = w.core.take_launches();
        assert_eq!(
            l[0].request.mode,
            if mode == "auto" { "auto" } else { "manual" }
        );
        let s = Started {
            session: SHORT.into(),
            branch: Some("x".into()),
        };
        w.core.launched(&l[0], Ok(s), None, T0 + 10);
        w.hello(ID, "i1", "none", NEW, None, T0 + 100);
        let start = EventKind::TurnStart {
            turn_id: Some("u1".into()),
            agent: None,
        };
        w.event(ID, "i1", start, T0 + 200);
        w
    };
    // Auto: handed over there now, the app would run its first turn as Manual. It stays here,
    // where it was started in Auto, and goes over once that turn is over.
    let mut w = begun("auto");
    assert!(w.core.to_hand_over(T0 + 1_000).is_empty());
    let over = EventKind::TurnComplete {
        turn_id: Some("u1".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: None,
    };
    w.event(ID, "i1", over, T0 + 9_000);
    assert_eq!(w.core.to_hand_over(T0 + 10_000).len(), 1);
    // Manual needs nothing set: over at once, as before.
    let w = begun("default");
    assert_eq!(w.core.to_hand_over(T0 + 1_000).len(), 1);
}

// ------------------------------------------------------------------ once, and in order

#[test]
fn the_notes_ok_is_not_a_turn_of_the_tasks() {
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let ready = woken(&mut w, "here");
    let task = w.task();
    // 「OK」 and the end of the note's turn: not in the conversation, nothing new to look at, and
    // the task is still at work (the person's words are on their way in).
    assert_eq!(
        w.claude(),
        Vec::<String>::new(),
        "no 「OK」, no turn of the task's"
    );
    let row = w
        .core
        .ledger()
        .windows()
        .iter()
        .find(|x| x.id == ID)
        .unwrap()
        .clone();
    assert!(row.busy && row.state == WindowState::Open);
    assert!(!w.core.ledger().task(&task).unwrap().unseen);
    w.done(
        &ready,
        "delivered",
        Some("turn over; mode auto"),
        T0 + 4_000,
    );
    let say = w.take(ID, "i2", T0 + 4_100).unwrap();
    w.done(&say, "delivered", None, T0 + 4_200);
    // The turn the person's words start is the task's: shown, and something to look at when over.
    let start = EventKind::TurnStart {
        turn_id: Some("u2".into()),
        agent: None,
    };
    w.event(ID, "i2", start, T0 + 4_300);
    let said = EventKind::Text {
        turn_id: Some("u2".into()),
        step: Some(0),
        mid: None,
        text: "OK".into(),
    };
    w.event(ID, "i2", said, T0 + 9_000);
    let over = EventKind::TurnComplete {
        turn_id: Some("u2".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: Some(4_700),
    };
    w.event(ID, "i2", over, T0 + 9_100);
    assert_eq!(w.claude(), ["OK", "[turn done]"]);
    assert!(w.core.ledger().task(&task).unwrap().unseen);
    assert_eq!(w.yous(), ["Tidy the home page"]);
}

#[test]
fn told_back_as_typed_there_it_is_still_one_message() {
    let echo = |w: &mut World, now: u64| {
        let p = EventKind::Prompt {
            origin: "pc".into(),
            text: "Tidy the home page".into(),
            attachments: None,
            images: None,
        };
        w.event(ID, "i2", p, now);
    };
    // After its plugin answered that the words went in.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let ready = woken(&mut w, "here");
    w.done(&ready, "delivered", None, T0 + 4_000);
    let say = w.take(ID, "i2", T0 + 4_100).unwrap();
    w.done(&say, "delivered", None, T0 + 4_200);
    echo(&mut w, T0 + 4_250);
    assert_eq!(w.yous(), ["Tidy the home page"]);
    // The same words typed there later are a second message: said twice.
    echo(&mut w, T0 + 60_000);
    assert_eq!(w.yous(), ["Tidy the home page", "Tidy the home page"]);
    // Before its plugin answered.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let ready = woken(&mut w, "here");
    w.done(&ready, "delivered", None, T0 + 4_000);
    let say = w.take(ID, "i2", T0 + 4_100).unwrap();
    echo(&mut w, T0 + 4_150);
    w.done(&say, "delivered", None, T0 + 4_200);
    assert_eq!(w.yous(), ["Tidy the home page"]);
    // The note itself, should a window tell it as typed: never the person's words.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    let note = wake_of(&c).0;
    w.done(&c, "woken", None, T0 + 2_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    let p = EventKind::Prompt {
        origin: "pc".into(),
        text: format!("Another Claude session sent a message:\n{note}"),
        attachments: None,
        images: None,
    };
    w.event(ID, "i2", p, T0 + 2_700);
    assert_eq!(w.yous(), ["Tidy the home page"]);
}

#[test]
fn what_was_written_while_it_opened_follows_the_first_words_and_a_picked_model_goes_before() {
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let task = w.task();
    // Written on the phone while the task was being moved: its window is not up yet.
    w.send(
        json!({"type": "task.say", "task_id": task, "text": "Check the footer too"}),
        T0 + 1_550,
    );
    w.send(
        json!({"type": "task.model", "task_id": task, "model": "sonnet"}),
        T0 + 1_560,
    );
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    w.done(&c, "woken", Some("mode asked"), T0 + 2_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    let mut order = vec![];
    for t in 0..6u64 {
        let Some(c) = w.take(ID, "i2", T0 + 2_700 + t * 100) else {
            break;
        };
        order.push(match &c.kind {
            CmdKind::Model { .. } => "model".to_string(),
            CmdKind::Ready { .. } => "ready".to_string(),
            CmdKind::Say { text } => text.clone(),
            other => format!("{other:?}"),
        });
        w.done(&c, "delivered", None, T0 + 2_750 + t * 100);
    }
    // (The model is given when it is picked and again when the window says hello, as before.)
    order.dedup();
    assert_eq!(
        order,
        [
            "model",
            "ready",
            "Tidy the home page",
            "Check the footer too"
        ]
    );
    assert_eq!(w.yous(), ["Tidy the home page", "Check the footer too"]);
}

// ------------------------------------------------------------------ never left stopped at 「OK」

#[test]
fn an_older_plugin_there_does_not_know_the_question_and_the_words_go_in_at_once() {
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let ready = woken(&mut w, "here");
    w.done(&ready, "failed", Some("unknown command"), T0 + 2_800);
    let say = w.take(ID, "i2", T0 + 2_900).expect("the words go in");
    assert_eq!(
        say.kind,
        CmdKind::Say {
            text: "Tidy the home page".into()
        }
    );
}

#[test]
fn never_up_or_the_words_refused_it_is_told_to_go_on_by_a_note_as_before() {
    let old_note = |w: &mut World, now: u64| {
        let c = w
            .take("here", "i1", now)
            .expect("the desktop window is asked again");
        let (note, mode) = wake_of(&c);
        assert!(
            note.contains("If you have not answered the person's request above yet, do it now")
        );
        assert_eq!(mode, None);
        assert!(
            w.core.take_launches().is_empty(),
            "the app has it awake: no copy here"
        );
        c
    };
    // The app took the wake, its plugin never said hello.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    w.done(&c, "woken", None, T0 + 2_500);
    w.core.tick(T0 + 10_000);
    assert!(w.take("here", "i1", T0 + 10_000).is_none(), "not yet");
    w.core.tick(T0 + 2_500 + 21_000);
    let c = old_note(&mut w, T0 + 2_500 + 21_000);
    // Once: up after all, nothing is handed in a second time.
    w.done(&c, "woken", None, T0 + 25_000);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 26_000);
    assert!(w.take(ID, "i2", T0 + 26_100).is_none());
    // The window would not take the words (stopped on the computer).
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let ready = woken(&mut w, "here");
    w.done(&ready, "delivered", None, T0 + 4_000);
    let say = w.take(ID, "i2", T0 + 4_100).unwrap();
    w.done(
        &say,
        "window_stopped",
        Some("Mod complete stop"),
        T0 + 4_200,
    );
    old_note(&mut w, T0 + 4_300);
    assert_eq!(w.yous(), ["Tidy the home page"]);
    assert!(w.told("task.say.result").is_empty());
}

#[test]
fn stopped_from_the_phone_meanwhile_the_words_stay_out() {
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let ready = woken(&mut w, "here");
    let task = w.task();
    w.send(json!({"type": "task.stop", "task_id": task}), T0 + 3_000);
    // The stop gets past the wait; the answer to the question no longer brings the words.
    let stop = w.take(ID, "i2", T0 + 3_100).expect("the stop is not held");
    assert_eq!(stop.kind, CmdKind::Stop);
    w.done(&stop, "stopped", None, T0 + 3_200);
    w.done(&ready, "delivered", None, T0 + 4_000);
    assert!(w.take(ID, "i2", T0 + 4_100).is_none());
    w.core.tick(T0 + 60_000);
    assert!(
        w.take("here", "i1", T0 + 60_000).is_none(),
        "nor told to go on"
    );
}

#[test]
fn not_woken_at_all_it_goes_on_in_the_background_in_the_mode_picked() {
    // The only desktop window refuses: carried on here with `claude --bg --resume`, whose prompt
    // is a turn of its own in the mode the task was started in.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    w.done(
        &c,
        "failed",
        Some("not allowed in this session"),
        T0 + 1_700,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.resume.as_deref(), Some(ID));
    assert_eq!(l[0].request.mode, "auto");
    assert!(l[0].request.text.contains("do it now"));
    // Up later after all (opened in the app by hand): nothing is handed in a second time.
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 30_000);
    assert!(w.take(ID, "i2", T0 + 30_100).is_none());
}

/// The other road: nobody there to wake it when it began, so its first turn was done here (in the
/// mode it was started in) and it was handed over after. The first words the phone sends later wake
/// it, and its mode is set with that wake — asked of the app only after the note has gone. They
/// went in the moment its plugin said hello: whether that turn ran in the mode picked was a race.
#[test]
fn handed_over_after_its_first_turn_the_next_words_wait_for_the_mode_too() {
    let later = |mode: &str| {
        let mut w = world();
        w.core.project_seen(DIR, true, true, T0);
        let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
        w.send(
            json!({"type": "task.new", "project_id": pid, "text": "Tidy up", "mode": mode, "worktree": true}),
            T0 + 5,
        );
        let l = w.core.take_launches();
        let s = Started {
            session: SHORT.into(),
            branch: Some("x".into()),
        };
        w.core.launched(&l[0], Ok(s), None, T0 + 10);
        w.hello(ID, "i1", "none", NEW, None, T0 + 100);
        let start = EventKind::TurnStart {
            turn_id: Some("u1".into()),
            agent: None,
        };
        w.event(ID, "i1", start, T0 + 200);
        assert!(
            w.core.to_hand_over(T0 + 1_000).is_empty(),
            "nobody to wake it there"
        );
        let over = EventKind::TurnComplete {
            turn_id: Some("u1".into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: None,
        };
        w.event(ID, "i1", over, T0 + 5_000);
        assert_eq!(w.core.to_hand_over(T0 + 6_000).len(), 1);
        w.core.handing_over(ID, T0 + 6_050);
        w.event(ID, "i1", EventKind::SessionEnd { reason: None }, T0 + 6_100);
        w.core.handed_over(ID, true, T0 + 6_500);
        assert!(w.core.take_launches().is_empty());
        // A desktop window opened since; the person writes from the phone.
        w.helper("here", "1.0.26", Some("auto"), T0 + 7_000);
        assert!(
            w.take("here", "i1", T0 + 7_100).is_none(),
            "its turn was over: not woken"
        );
        let task = w.task();
        w.send(
            json!({"type": "task.say", "task_id": task, "text": "Look at the footer again"}),
            T0 + 8_000,
        );
        w
    };
    let mut w = later("auto");
    let c = w.take("here", "i1", T0 + 8_100).unwrap();
    let (note, mode) = wake_of(&c);
    assert_eq!((note.as_str(), mode.as_deref()), ("", Some("auto")));
    w.done(&c, "woken", Some("mode asked"), T0 + 9_000);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 9_100);
    let ready = w
        .take(ID, "i2", T0 + 9_200)
        .expect("asked whether it is ready");
    assert_eq!(
        ready.kind,
        CmdKind::Ready {
            mode: Some("auto".into())
        }
    );
    assert!(w.take(ID, "i2", T0 + 9_300).is_none(), "the words wait");
    w.done(
        &ready,
        "delivered",
        Some("turn over; mode auto"),
        T0 + 12_000,
    );
    let say = w.take(ID, "i2", T0 + 12_100).unwrap();
    assert_eq!(
        say.kind,
        CmdKind::Say {
            text: "Look at the footer again".into()
        }
    );
    w.done(&say, "delivered", None, T0 + 12_200);
    assert_eq!(w.yous(), ["Tidy up", "Look at the footer again"]);
    assert_eq!(
        w.told("task.say.result").len(),
        1,
        "the phone is told, as for any words"
    );
    // Manual: nothing set, nothing waited for, the words go in at once as before.
    let mut w = later("default");
    let c = w.take("here", "i1", T0 + 8_100).unwrap();
    assert_eq!(wake_of(&c).1, None);
    w.done(&c, "woken", None, T0 + 9_000);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 9_100);
    let say = w.take(ID, "i2", T0 + 9_200).unwrap();
    assert!(matches!(say.kind, CmdKind::Say { .. }));
}

#[test]
fn words_that_would_run_as_a_slash_command_are_not_handed_in_twice() {
    let mut w = handed_over("default", "/compact", &[("here", "1.0.26", Some("auto"))]);
    let c = w.take("here", "i1", T0 + 1_600).unwrap();
    assert!(
        wake_of(&c).0.contains("do it now"),
        "told by the note, as before"
    );
    w.done(&c, "woken", None, T0 + 2_500);
    w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
    assert!(w.take(ID, "i2", T0 + 2_700).is_none());
}

// ------------------------------------------------------------------ At work all along

/// Measured on the real Mac, a new task read as not at work from 13.9 s to 16.8 s after it was sent
/// — stopped, handed to the desktop app and woken there — and the phone showed only the person's
/// words. Now it is at work from the hand-over until its own turn there is over, whatever `claude
/// agents` says in between.
fn busy(w: &World) -> bool {
    w.core.ledger().task(&w.task()).unwrap().busy
}

fn agent(id: &str, status: &str) -> AgentSeen {
    AgentSeen {
        session: id.into(),
        status: status.into(),
        name: None,
        background: false,
        waiting_for: None,
        app: None,
    }
}

#[test]
fn handed_over_before_its_first_turn_it_is_at_work_until_its_turn_there_is_over() {
    let mut w = handed_over(
        "auto",
        "Look at today's visitor count",
        &[("here", "1.0.26", Some("auto"))],
    );
    assert!(busy(&w), "at work while the app takes it in");
    let ready = woken(&mut w, "here");
    assert!(busy(&w), "at work after the note's turn");
    // `claude agents` says the woken session is idle before the first words go in: still at work.
    w.core
        .reconcile(&[agent("here", "idle"), agent(ID, "idle")], T0 + 4_000);
    assert!(
        busy(&w),
        "not shown as not busy while its first words are on their way in"
    );
    w.done(
        &ready,
        "delivered",
        Some("turn over; mode auto"),
        T0 + 6_000,
    );
    let say = w.take(ID, "i2", T0 + 6_100).expect("the first words go in");
    w.done(&say, "delivered", None, T0 + 6_200);
    assert!(busy(&w));
    let start = EventKind::TurnStart {
        turn_id: Some("u2".into()),
        agent: None,
    };
    w.event(ID, "i2", start, T0 + 6_300);
    assert!(busy(&w));
    let over = EventKind::TurnComplete {
        turn_id: Some("u2".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: Some(3_000),
    };
    w.event(ID, "i2", over, T0 + 9_300);
    assert!(!busy(&w), "its turn over: not at work");
    let win = w
        .core
        .ledger()
        .windows()
        .iter()
        .find(|x| x.id == ID)
        .unwrap();
    assert_eq!(win.starting, None);
}

#[test]
fn never_up_anywhere_it_is_not_left_at_work() {
    // Nobody takes the request to wake it: carried on here, at work while that comes up; it never
    // does, and a minute later the task is not "running" for good.
    let mut w = handed_over(
        "auto",
        "Tidy the home page",
        &[("here", "1.0.26", Some("auto"))],
    );
    w.core.tick(T0 + 20_000);
    assert_eq!(w.core.take_launches().len(), 1, "carried on here");
    w.core.tick(T0 + 30_000);
    assert!(busy(&w), "at work while it comes up here");
    // The minute counts from when nothing woke it any more (the first look after, at 20 s).
    w.core.tick(T0 + 70_000);
    assert!(busy(&w), "within a minute of nothing waking it");
    w.core.tick(T0 + 81_000);
    assert!(!busy(&w), "never came up: not at work");
}

/// The first words of a task a phone started, handed in again in the desktop app, carry
/// `from_phone` (the plugin tells Claude the person is away); the Mac's do not.
#[test]
fn the_first_words_handed_in_again_say_whether_a_phone_sent_them() {
    for mac in [false, true] {
        let mut w = handed_over_from(
            mac,
            "default",
            "Tidy the home page",
            &[("here", "1.0.26", Some("auto"))],
        );
        let c = w.take("here", "i1", T0 + 1_600).unwrap();
        w.done(&c, "woken", None, T0 + 2_500);
        w.hello(ID, "i2", "desktop", NEW, None, T0 + 2_600);
        let ready = w.take(ID, "i2", T0 + 2_700).unwrap();
        w.done(&ready, "delivered", Some("turn over"), T0 + 4_000);
        let say = w.take(ID, "i2", T0 + 4_100).unwrap();
        assert_eq!(
            say.kind,
            CmdKind::Say {
                text: "Tidy the home page".into()
            }
        );
        assert_eq!(say.from_phone, !mac, "mac: {mac}");
    }
}
