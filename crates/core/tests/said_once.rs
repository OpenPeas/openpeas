//! Every way a sentence from a phone (or the Mac) gets into a task's conversation, one test each;
//! the computer keeps one line for one thing said, and two for what was really said twice. Made-up
//! conversations only.

use pocketpane_core::engine::*;
use pocketpane_core::launcher::Started;
use pocketpane_crypto::{Head, Me, Peer, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::PathBuf;

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-1207-said-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    seq: u64,
}

fn world() -> World {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let mut core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    core.set_detail_gap(0);
    World {
        core,
        phone,
        pc_pub,
        seq: 0,
    }
}

impl World {
    fn send_as(&mut self, id: &str, body: Value, now: u64, ttl: u64) {
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.into(),
                sent_at: now,
                expires_at: now + ttl,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
    }
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        self.send_as(&id, body, now, 600_000);
        id
    }
    fn hello(&mut self, window: &str, cwd: &str, branch: &str, surface: &str, now: u64) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.8".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: cwd.into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some(branch.into()),
            now,
        );
        self.task(window)
    }
    fn task(&self, window: &str) -> String {
        self.core.ledger().window(window).unwrap().task_id.clone()
    }
    fn event(&mut self, window: &str, kind: EventKind, now: u64) {
        self.seq += 1;
        self.core
            .events(
                Events {
                    window: window.into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq: self.seq,
                        at: now,
                        kind,
                    }],
                },
                now,
            )
            .unwrap_or_else(|e| panic!("the core did not take an event of {window}: {e:?}"));
    }
    fn turn(&mut self, window: &str, now: u64) {
        self.event(
            window,
            EventKind::TurnStart {
                turn_id: Some(format!("u{now}")),
                agent: None,
            },
            now,
        );
    }
}

// ------------------------------------------------------------------ what the tests look at

/// The task's "You said" lines as the pages get them: `(where from, the words)`.
fn yous(w: &World, task: &str) -> Vec<(String, String)> {
    w.core
        .task_detail(task)
        .messages
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.who == pocketpane_protocol::sync::Who::You)
        .map(|m| {
            let via = serde_json::to_value(m.via).unwrap();
            (via.as_str().unwrap_or("?").to_string(), m.text)
        })
        .collect()
}

fn one(words: &str) -> Vec<(String, String)> {
    vec![("phone".to_string(), words.to_string())]
}

/// The window telling of words as typed on the computer: what it does with a phone's words too.
fn echo(w: &mut World, window: &str, text: &str, now: u64) {
    w.event(
        window,
        EventKind::Prompt {
            origin: "pc".into(),
            text: text.into(),
            attachments: None,
            images: None,
        },
        now,
    );
}

fn say(w: &mut World, task: &str, text: &str, now: u64) -> String {
    w.send(
        json!({"type": "task.say", "task_id": task, "text": text}),
        now,
    )
}

/// The plugin takes the next command of the window.
fn take(w: &mut World, window: &str, now: u64) -> Cmd {
    w.core
        .next(window, "i1", now)
        .unwrap()
        .unwrap_or_else(|| panic!("nothing for {window} to take"))
}

fn done(w: &mut World, cmd: &Cmd, outcome: &str, now: u64) {
    w.core.result(
        CmdResult {
            cmd_id: cmd.cmd_id.clone(),
            outcome: outcome.into(),
            message: None,
        },
        now,
    );
}

fn window(w: &mut World, id: &str) -> String {
    w.hello(
        id,
        "/work/code/shop/.claude/worktrees/x",
        "x",
        "desktop",
        T0,
    )
}

fn turn_ends(w: &mut World, window: &str, aborted: bool, now: u64) {
    w.event(
        window,
        EventKind::TurnComplete {
            turn_id: None,
            agent: None,
            aborted,
            reason: None,
            ms: Some(30_000),
        },
        now,
    );
}

const WORDS: &str = "What does that mean? I do not understand.";

// ------------------------------------------------------------------ each way a sentence gets in

/// (1) The window idle, nothing told back (a terminal window: its plugin's own submission).
#[test]
fn s01_said_to_an_idle_window() {
    let mut w = world();
    let t = window(&mut w, "s1");
    say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    done(&mut w, &c, "delivered", T0 + 500);
    assert_eq!(yous(&w, &t), one(WORDS));
}

/// (2) The window tells the same words back as typed, after it took them.
#[test]
fn s02_told_back_after_it_was_taken() {
    let mut w = world();
    let t = window(&mut w, "s1");
    say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    done(&mut w, &c, "delivered", T0 + 500);
    echo(&mut w, "s1", WORDS, T0 + 560);
    assert_eq!(yous(&w, &t), one(WORDS));
}

/// (3) The other order: the window tells the words back before the plugin answers that it took
/// them (its events go out every 50 ms, its answer when the submission returns).
#[test]
fn s03_told_back_before_it_is_known_taken() {
    let mut w = world();
    let t = window(&mut w, "s1");
    say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    echo(&mut w, "s1", WORDS, T0 + 60);
    done(&mut w, &c, "delivered", T0 + 500);
    assert_eq!(yous(&w, &t), one(WORDS));
}

/// (4) The window at work: the words wait for its turn, twenty minutes; told back as they go in,
/// in either order.
#[test]
fn s04_said_while_it_works_and_taken_much_later() {
    for echo_first in [false, true] {
        let mut w = world();
        let t = window(&mut w, "s1");
        w.turn("s1", T0 + 1);
        say(&mut w, &t, WORDS, T0 + 10);
        let c = take(&mut w, "s1", T0 + 11);
        let later = T0 + 20 * 60_000;
        if echo_first {
            echo(&mut w, "s1", WORDS, later);
            done(&mut w, &c, "delivered", later + 400);
        } else {
            done(&mut w, &c, "delivered", later);
            echo(&mut w, "s1", WORDS, later + 400);
        }
        assert_eq!(yous(&w, &t), one(WORDS), "echo first: {echo_first}");
    }
}

/// (5) "Stop and say it first": said while it works, then it is stopped so that the words
/// go in at once; the turn they start is stopped too.
#[test]
fn s05_stopped_so_the_words_go_first() {
    for echo_first in [false, true] {
        let mut w = world();
        let t = window(&mut w, "s1");
        w.turn("s1", T0 + 1);
        say(&mut w, &t, WORDS, T0 + 10);
        let c = take(&mut w, "s1", T0 + 11);
        w.send(json!({"type": "task.stop", "task_id": t}), T0 + 3_000);
        let stop = take(&mut w, "s1", T0 + 3_010);
        assert!(matches!(stop.kind, CmdKind::Stop), "{:?}", stop.kind);
        done(&mut w, &stop, "stopped", T0 + 3_200);
        turn_ends(&mut w, "s1", true, T0 + 3_300);
        w.turn("s1", T0 + 3_400);
        if echo_first {
            echo(&mut w, "s1", WORDS, T0 + 3_410);
            done(&mut w, &c, "delivered", T0 + 3_900);
        } else {
            done(&mut w, &c, "delivered", T0 + 3_410);
            echo(&mut w, "s1", WORDS, T0 + 3_900);
        }
        turn_ends(&mut w, "s1", true, T0 + 33_000);
        // Nothing more is handed to the window: the words went in once.
        assert!(w.core.next("s1", "i1", T0 + 34_000).unwrap().is_none());
        assert_eq!(yous(&w, &t), one(WORDS), "echo first: {echo_first}");
    }
}

/// (5b) "Send now" under words that wait: the stop names the words. While they still wait in the
/// window it is a stop like (5); once they are in, or for words that never waited there (typed as
/// the answer to a card, 11:04 that day: the turn at work was already theirs, stopping it left the
/// task dead), nothing is stopped.
#[test]
fn s05b_send_now_stops_only_while_the_words_still_wait() {
    // Still waiting: the window is stopped so that they go in.
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    let said = say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    w.send(
        json!({"type": "task.stop", "task_id": t, "say_msg_id": said}),
        T0 + 3_000,
    );
    let stop = take(&mut w, "s1", T0 + 3_010);
    assert!(matches!(stop.kind, CmdKind::Stop), "{:?}", stop.kind);
    done(&mut w, &stop, "stopped", T0 + 3_200);
    turn_ends(&mut w, "s1", true, T0 + 3_300);
    w.turn("s1", T0 + 3_400);
    done(&mut w, &c, "delivered", T0 + 3_410);
    echo(&mut w, "s1", WORDS, T0 + 3_900);
    assert_eq!(yous(&w, &t), one(WORDS));

    // Already in (the tap and the window taking them crossed): the turn at work is theirs, and stays.
    w.send(
        json!({"type": "task.stop", "task_id": t, "say_msg_id": said}),
        T0 + 4_000,
    );
    assert!(w.core.next("s1", "i1", T0 + 4_010).unwrap().is_none());

    // Words the core never held as waiting in a window: nothing is stopped either.
    w.send(
        json!({"type": "task.stop", "task_id": t, "say_msg_id": "not-a-say"}),
        T0 + 5_000,
    );
    assert!(w.core.next("s1", "i1", T0 + 5_010).unwrap().is_none());

    // A plain stop (the round button) still stops it.
    w.send(json!({"type": "task.stop", "task_id": t}), T0 + 6_000);
    let stop = take(&mut w, "s1", T0 + 6_010);
    assert!(matches!(stop.kind, CmdKind::Stop), "{:?}", stop.kind);
}

/// (6) "Send again": the same message sent again from the phone (the line was slow) is one message.
#[test]
fn s06_the_same_message_sent_again() {
    let mut w = world();
    let t = window(&mut w, "s1");
    let body = json!({"type": "task.say", "task_id": t, "text": WORDS});
    w.send_as(
        "11111111-1111-4111-8111-111111111111",
        body.clone(),
        T0 + 10,
        600_000,
    );
    w.send_as(
        "11111111-1111-4111-8111-111111111111",
        body,
        T0 + 31_000,
        600_000,
    );
    let c = take(&mut w, "s1", T0 + 31_010);
    assert!(
        w.core.next("s1", "i1", T0 + 31_020).unwrap().is_none(),
        "handed once"
    );
    echo(&mut w, "s1", WORDS, T0 + 31_050);
    done(&mut w, &c, "delivered", T0 + 31_500);
    assert_eq!(yous(&w, &t), one(WORDS));
}

/// (6b) Not taken the first time (the plugin said so), said again as a new message: one line, the
/// one that went in.
#[test]
fn s06b_not_taken_then_said_again() {
    let mut w = world();
    let t = window(&mut w, "s1");
    say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    done(&mut w, &c, "failed", T0 + 500);
    assert_eq!(yous(&w, &t), vec![]);
    say(&mut w, &t, WORDS, T0 + 5_000);
    let c = take(&mut w, "s1", T0 + 5_010);
    echo(&mut w, "s1", WORDS, T0 + 5_060);
    done(&mut w, &c, "delivered", T0 + 5_500);
    assert_eq!(yous(&w, &t), one(WORDS));
}

/// (7) "Bring it back and send": the window is closed, the words bring it back in the background; the window
/// that comes up tells them as its first prompt.
#[test]
fn s07_a_closed_window_brought_back_with_the_words() {
    let dir = "/work/code/shop/.claude/worktrees/x".to_string();
    let mut w = world();
    let t = w.hello("s1", &dir, "x", "terminal", T0);
    w.event("s1", EventKind::SessionEnd { reason: None }, T0 + 1_000);
    w.send(
        json!({"type": "task.say", "task_id": t, "text": WORDS, "resume": true}),
        T0 + 5_000,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "brought back once");
    // It comes up under a new id (`claude --bg --resume` gives one), in the same task.
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "r2".into(),
            branch: None,
        }),
        None,
        T0 + 7_000,
    );
    assert_eq!(yous(&w, &t), one(WORDS), "recorded as it is brought back");
    let t2 = w.hello("r2", &dir, "x", "terminal", T0 + 9_000);
    assert_eq!(t2, t, "the same task");
    w.turn("r2", T0 + 9_100);
    echo(&mut w, "r2", WORDS, T0 + 9_200);
    assert_eq!(yous(&w, &t), one(WORDS));
}

/// (8) With a picture: the window is given the words and, under them, where the picture is; it
/// tells all of that back.
#[test]
fn s08_words_with_what_the_computer_added_under_them() {
    for echo_first in [false, true] {
        let mut w = world();
        let t = window(&mut w, "s1");
        say(&mut w, &t, WORDS, T0 + 10);
        let c = take(&mut w, "s1", T0 + 11);
        let CmdKind::Say { text, .. } = &c.kind else {
            panic!("{:?}", c.kind)
        };
        let given = format!("{text}\n\n[CouchShip: a picture came with this, at /tmp/x/a.png]");
        if echo_first {
            echo(&mut w, "s1", &given, T0 + 60);
            done(&mut w, &c, "delivered", T0 + 500);
        } else {
            done(&mut w, &c, "delivered", T0 + 500);
            echo(&mut w, "s1", &given, T0 + 560);
        }
        assert_eq!(yous(&w, &t), one(WORDS), "echo first: {echo_first}");
    }
}

/// (9) A new task's first words: recorded when it is started, told again by its window.
#[test]
fn s09_a_new_tasks_first_words() {
    let p = Tmp::new("new");
    let dir = p.0.to_string_lossy().into_owned();
    let mut w = world();
    w.core.project_seen(&dir, false, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.send(
        json!({"type": "task.new", "project_id": pid, "text": WORDS, "tier": "ask", "worktree": false, "plan_first": false}),
        T0,
    );
    let l = w.core.take_launches();
    w.core.launched(
        &l[0],
        Ok(Started {
            session: "n1".into(),
            branch: None,
        }),
        None,
        T0 + 4_000,
    );
    w.hello("n1", &dir, "main", "terminal", T0 + 9_000);
    w.turn("n1", T0 + 9_100);
    echo(&mut w, "n1", WORDS, T0 + 9_200);
    let t = w.task("n1");
    assert_eq!(yous(&w, &t), one(WORDS));
    // 10. What was written while it opened is said once it has its id: as any words (s01–s04).
    say(&mut w, &t, "also remove the amount", T0 + 9_500);
    let c = take(&mut w, "n1", T0 + 9_510);
    echo(&mut w, "n1", "also remove the amount", T0 + 9_560);
    done(&mut w, &c, "delivered", T0 + 9_900);
    assert_eq!(
        yous(&w, &t),
        vec![
            ("phone".to_string(), WORDS.to_string()),
            ("phone".to_string(), "also remove the amount".to_string())
        ]
    );
}

/// (11) Said from CouchShip on the Mac: the same road as a phone's.
#[test]
fn s11_said_from_the_mac() {
    for echo_first in [false, true] {
        let mut w = world();
        let t = window(&mut w, "s1");
        let m = pocketpane_protocol::sync::FromPhone::read(
            json!({"type": "task.say", "task_id": t, "text": WORDS}),
        )
        .unwrap();
        w.core.ui_act(m, T0 + 10);
        let c = take(&mut w, "s1", T0 + 11);
        if echo_first {
            echo(&mut w, "s1", WORDS, T0 + 60);
            done(&mut w, &c, "delivered", T0 + 500);
        } else {
            done(&mut w, &c, "delivered", T0 + 500);
            echo(&mut w, "s1", WORDS, T0 + 560);
        }
        assert_eq!(
            yous(&w, &t).len(),
            1,
            "echo first: {echo_first}: {:?}",
            yous(&w, &t)
        );
    }
}

/// (12) The same words really said twice stay two, whatever the order the window tells them in.
#[test]
fn s12_the_same_words_said_twice_are_two() {
    for echo_first in [false, true] {
        let mut w = world();
        let t = window(&mut w, "s1");
        for i in 0..2u64 {
            let at = T0 + 10 + i * 5_000;
            say(&mut w, &t, "continue", at);
            let c = take(&mut w, "s1", at + 1);
            if echo_first {
                echo(&mut w, "s1", "continue", at + 50);
                done(&mut w, &c, "delivered", at + 400);
            } else {
                done(&mut w, &c, "delivered", at + 400);
                echo(&mut w, "s1", "continue", at + 450);
            }
        }
        assert_eq!(
            yous(&w, &t),
            vec![
                ("phone".to_string(), "continue".to_string()),
                ("phone".to_string(), "continue".to_string())
            ],
            "echo first: {echo_first}"
        );
    }
}

/// (13) Typed on the computer, the same words as said from the phone a while ago, with nothing of
/// the phone's on its way: the person's own second message, kept.
#[test]
fn s13_typed_on_the_computer_later_is_its_own() {
    let mut w = world();
    let t = window(&mut w, "s1");
    say(&mut w, &t, "continue", T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    done(&mut w, &c, "delivered", T0 + 400);
    echo(&mut w, "s1", "continue", T0 + 450);
    // Half an hour on, at the computer.
    echo(&mut w, "s1", "continue", T0 + 30 * 60_000);
    assert_eq!(
        yous(&w, &t),
        vec![
            ("phone".to_string(), "continue".to_string()),
            ("pc".to_string(), "continue".to_string())
        ]
    );
    // And typed there with nothing from a phone at all.
    echo(&mut w, "s1", "say it another way", T0 + 31 * 60_000);
    assert_eq!(yous(&w, &t).len(), 3);
}

/// (14) Typed in the message box while "The window asks you" waits: the words are the answer to its card, said
/// to the window that asked. One line, in either order.
#[test]
fn s14_typed_as_the_answer_to_what_the_window_asked() {
    for echo_first in [false, true] {
        let mut w = world();
        let t = window(&mut w, "s1");
        w.turn("s1", T0 + 1);
        w.event(
            "s1",
            EventKind::Ask {
                question: "Should this round be written down?".into(),
                options: vec![],
                buttons: vec![],
                recap: None,
            },
            T0 + 100,
        );
        turn_ends(&mut w, "s1", false, T0 + 200);
        let card = w
            .core
            .ledger()
            .cards()
            .iter()
            .find(|c| c.card.closing == Some(true))
            .expect("asked as its turn ended")
            .card
            .id
            .clone();
        w.send(
            json!({"type": "card.answer", "card_id": card, "choice": format!("text:{WORDS}")}),
            T0 + 5_000,
        );
        let c = take(&mut w, "s1", T0 + 5_010);
        if echo_first {
            echo(&mut w, "s1", WORDS, T0 + 5_060);
            done(&mut w, &c, "delivered", T0 + 5_500);
        } else {
            done(&mut w, &c, "delivered", T0 + 5_500);
            echo(&mut w, "s1", WORDS, T0 + 5_560);
        }
        assert_eq!(yous(&w, &t), one(WORDS), "echo first: {echo_first}");
    }
}

/// (15) Words still waiting to be handed (the plugin has not taken them): the same words typed on
/// the computer meanwhile are the person's own, and both stay.
#[test]
fn s15_typed_there_while_the_phones_words_still_wait() {
    let mut w = world();
    let t = window(&mut w, "s1");
    say(&mut w, &t, "continue", T0 + 10);
    echo(&mut w, "s1", "continue", T0 + 300);
    let c = take(&mut w, "s1", T0 + 30 * 60_000);
    done(&mut w, &c, "delivered", T0 + 30 * 60_000 + 400);
    assert_eq!(
        yous(&w, &t),
        vec![
            ("pc".to_string(), "continue".to_string()),
            ("phone".to_string(), "continue".to_string())
        ]
    );
}

/// (16) A conversation kept from before, with a sentence in it twice (from the phone, and told
/// back as typed on the computer): shown once. What was really said twice from the phone, and
/// what was typed twice on the computer, stay two; nothing kept is changed.
#[test]
fn s16_a_conversation_kept_with_twins_shows_each_once() {
    let mut w = world();
    let t = window(&mut w, "s1");
    let line = |via: &str, text: &str, at: u64| json!({"who": "you", "via": via, "text": text, "at": pocketpane_ledger::iso(at)});
    // Said from a phone (`task.say`): with the time the phone sent it.
    let said = |text: &str, at: u64| json!({"who": "you", "via": "phone", "text": text, "at": pocketpane_ledger::iso(at), "sent_at": pocketpane_ledger::iso(at - 200)});
    let kept = json!({"task_id": t, "messages": [
        // The echo first, then the phone's own (the order not covered before).
        line("pc", WORDS, T0 + 1_000),
        said(WORDS, T0 + 1_400),
        {"who": "note", "kind": "turn", "outcome": "stopped", "ms": 30_000, "text": "", "at": pocketpane_ledger::iso(T0 + 31_000)},
        // Really said twice from the phone: two.
        said("continue", T0 + 60_000),
        said("continue", T0 + 65_000),
        // With what the computer put under the words.
        said("look at this picture", T0 + 120_000),
        line("pc", "look at this picture\n\n(a picture came with this)", T0 + 120_300),
        // Typed twice on the computer, no phone's line near: two.
        line("pc", "ok", T0 + 600_000),
        line("pc", "ok", T0 + 601_000),
        // The same words, but an hour apart: each its own.
        said("release", T0 + 3_600_000),
        line("pc", "release", T0 + 2 * 3_600_000),
        // Typed as the answer to "The window asks you": recorded when answered and again
        // when said to the window, neither with a time of sending. One.
        line("phone", "What does that mean? I do not understand.", T0 + 3 * 3_600_000),
        line("phone", "What does that mean? I do not understand.", T0 + 3 * 3_600_000 + 2_000),
        // Said from a phone, then the same words typed on the computer a little later: that order
        // was one message already then, so this one is the person's own. Two.
        said("run it once more", T0 + 4 * 3_600_000),
        line("pc", "run it once more", T0 + 4 * 3_600_000 + 40_000),
        // Said from the Mac (no `via`), told back by the window after: one.
        {"who": "you", "text": "said from the Mac", "at": pocketpane_ledger::iso(T0 + 5 * 3_600_000)},
        line("pc", "said from the Mac", T0 + 5 * 3_600_000 + 300),
    ]});
    w.core.put_details(vec![(t.clone(), kept.to_string())]);
    let shown: Vec<(String, String)> = yous(&w, &t);
    let want: Vec<(String, String)> = [
        ("phone", WORDS),
        ("phone", "continue"),
        ("phone", "continue"),
        ("phone", "look at this picture"),
        ("pc", "ok"),
        ("pc", "ok"),
        ("phone", "release"),
        ("pc", "release"),
        ("phone", "What does that mean? I do not understand."),
        ("phone", "run it once more"),
        ("pc", "run it once more"),
        ("?", "said from the Mac"),
    ]
    .iter()
    .map(|(a, b)| (a.to_string(), b.to_string()))
    .collect();
    assert_eq!(shown, want);
    // What is kept is as it was: only what is shown leaves the twin out.
    let stored: Value = serde_json::from_str(&w.core.detail_json(&t).unwrap()).unwrap();
    assert_eq!(stored["messages"].as_array().unwrap().len(), 17);
}

// ------------------------------------------------------------------ "The window asks you" with nothing in it

fn ask(w: &mut World, window: &str, question: &str, options: &[&str], now: u64) {
    w.event(
        window,
        EventKind::Ask {
            question: question.into(),
            options: options.iter().map(|o| o.to_string()).collect(),
            buttons: vec![],
            recap: None,
        },
        now,
    );
}

/// The "The window asks you" cards the pages are given now: `(the question, how many buttons)`.
fn closing_cards(w: &World) -> Vec<(String, usize)> {
    w.core
        .ledger()
        .snapshot()
        .cards
        .into_iter()
        .filter(|c| c.closing == Some(true))
        .map(|c| {
            (
                c.question.unwrap_or_default(),
                c.options.map_or(0, |o| o.len()),
            )
        })
        .collect()
}

/// No card with nothing asked: an empty question, or one of blanks only.
#[test]
fn c1_nothing_asked_is_no_card() {
    for q in ["", "   ", "\n\t"] {
        let mut w = world();
        window(&mut w, "s1");
        w.turn("s1", T0 + 1);
        ask(&mut w, "s1", q, &["ok"], T0 + 100);
        turn_ends(&mut w, "s1", false, T0 + 200);
        assert_eq!(closing_cards(&w), vec![], "{q:?}");
    }
}

/// A turn that was stopped asks nothing, and what it had registered does not wait for the next.
#[test]
fn c2_a_stopped_turn_raises_no_card() {
    let mut w = world();
    window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    ask(&mut w, "s1", "Which layout?", &["A", "B"], T0 + 100);
    turn_ends(&mut w, "s1", true, T0 + 200);
    assert_eq!(closing_cards(&w), vec![]);
    w.turn("s1", T0 + 1_000);
    turn_ends(&mut w, "s1", false, T0 + 2_000);
    assert_eq!(
        closing_cards(&w),
        vec![],
        "not kept for the next turn's end"
    );
}

/// The card is there while the window waits, and goes when the window works again: after words
/// said to it, after its own typed answer, after words typed on the computer.
#[test]
fn c3_the_card_goes_when_the_window_works_again() {
    for how in ["say", "typed answer", "typed on the computer"] {
        let mut w = world();
        let t = window(&mut w, "s1");
        w.turn("s1", T0 + 1);
        ask(&mut w, "s1", "Which layout?", &[], T0 + 100);
        turn_ends(&mut w, "s1", false, T0 + 200);
        assert_eq!(
            closing_cards(&w),
            vec![("Which layout?".to_string(), 0)],
            "{how}"
        );
        match how {
            "say" => {
                say(&mut w, &t, WORDS, T0 + 5_000);
                let c = take(&mut w, "s1", T0 + 5_010);
                done(&mut w, &c, "delivered", T0 + 5_400);
            }
            "typed answer" => {
                let card = w.core.ledger().cards()[0].card.id.clone();
                w.send(
                    json!({"type": "card.answer", "card_id": card, "choice": format!("text:{WORDS}")}),
                    T0 + 5_000,
                );
                let c = take(&mut w, "s1", T0 + 5_010);
                done(&mut w, &c, "delivered", T0 + 5_400);
            }
            _ => echo(&mut w, "s1", WORDS, T0 + 5_400),
        }
        w.turn("s1", T0 + 5_500);
        assert_eq!(closing_cards(&w), vec![], "{how}: the window works again");
        // And the turn that followed, stopped: still no card.
        turn_ends(&mut w, "s1", true, T0 + 35_500);
        assert_eq!(closing_cards(&w), vec![], "{how}: after the stopped turn");
        assert_eq!(yous(&w, &t).len(), 1, "{how}: {:?}", yous(&w, &t));
    }
}

// ------------------------------------------------------------------ "Send now" left it "Stopped"

/// The window's main loop asks a question with options (AskUserQuestion's hook).
fn question(w: &mut World, window: &str, card: &str, now: u64) {
    w.core
        .card(
            CardRequest {
                window: window.into(),
                instance: "i1".into(),
                card_id: card.into(),
                tool: "AskUserQuestion".into(),
                input: json!({"questions": [{"question": "Which home-page guide?", "header": "Guide",
                    "options": [{"label": "one sentence, one button"}, {"label": "as it is now"}], "multiSelect": false}]}),
                suggestions: None,
                permission_mode: Some("default".into()),
                agent: None,
                must_ask: false,
            },
            now,
        )
        .unwrap();
}

fn busy(w: &World, window: &str) -> bool {
    w.core.ledger().window(window).unwrap().busy
}

/// The "Stopped · worked N minutes" lines of the task's conversation.
fn stopped_lines(w: &World, task: &str) -> usize {
    w.core
        .task_detail(task)
        .messages
        .unwrap_or_default()
        .into_iter()
        .filter(|m| {
            m.note
                .as_ref()
                .is_some_and(|n| n.kind == "turn" && n.outcome == "stopped")
        })
        .count()
}

/// The words waited, "Send now" stopped the turn, Claude Code put them in at once, and
/// the stop's own answer came after their new turn had started (the plugin settles 300 ms and
/// stops what runs in the background before it answers). That answer ended the new turn: the task
/// read "Stopped · worked 5 minutes", idle, until `claude agents` put it right 26 seconds later. The
/// person took it as dead and said "continue". Now the task stays at work and no "Stopped" line is
/// written; the stop button still writes one.
#[test]
fn s05c_send_now_leaves_the_task_at_work() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    let said = say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    w.send(
        json!({"type": "task.stop", "task_id": t, "say_msg_id": said}),
        T0 + 3_000,
    );
    let stop = take(&mut w, "s1", T0 + 3_010);
    assert!(matches!(stop.kind, CmdKind::Stop), "{:?}", stop.kind);
    // As measured: the cut turn ends, the words start the next, then the stop answers.
    turn_ends(&mut w, "s1", true, T0 + 3_100);
    w.turn("s1", T0 + 3_110);
    echo(&mut w, "s1", WORDS, T0 + 3_120);
    done(&mut w, &c, "delivered", T0 + 3_130);
    done(&mut w, &stop, "stopped", T0 + 3_500);
    assert!(busy(&w, "s1"), "at work on the words, not stopped");
    assert_eq!(w.core.task_detail(&t).stopped_at, None);
    assert_eq!(stopped_lines(&w, &t), 0);
    assert_eq!(yous(&w, &t), one(WORDS));

    // The other order (the stop answers first) ends the same.
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    let said = say(&mut w, &t, WORDS, T0 + 10);
    let c = take(&mut w, "s1", T0 + 11);
    w.send(
        json!({"type": "task.stop", "task_id": t, "say_msg_id": said}),
        T0 + 3_000,
    );
    let stop = take(&mut w, "s1", T0 + 3_010);
    done(&mut w, &stop, "stopped", T0 + 3_050);
    turn_ends(&mut w, "s1", true, T0 + 3_100);
    w.turn("s1", T0 + 3_110);
    done(&mut w, &c, "delivered", T0 + 3_130);
    assert!(busy(&w, "s1"));
    assert_eq!(stopped_lines(&w, &t), 0);

    // The round stop button: stopped, and said so.
    w.send(json!({"type": "task.stop", "task_id": t}), T0 + 6_000);
    let stop = take(&mut w, "s1", T0 + 6_010);
    turn_ends(&mut w, "s1", true, T0 + 6_100);
    done(&mut w, &stop, "stopped", T0 + 6_300);
    assert!(!busy(&w, "s1"));
    assert!(w.core.task_detail(&t).stopped_at.is_some());
    assert_eq!(stopped_lines(&w, &t), 1);
}

/// 12-18: none of a question's options fit, the person typed their own words instead. They waited
/// under "It reads this once it finishes what it is doing" although the window, waiting on that question, would never be
/// done by itself. Now they go in at once: the core stops the turn by itself, the phone asked no
/// stop and is told none.
#[test]
fn s05d_words_instead_of_an_option_go_in_at_once() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    question(&mut w, "s1", "q1", T0 + 100);
    say(&mut w, &t, WORDS, T0 + 5_000);
    let c = take(&mut w, "s1", T0 + 5_010);
    assert!(matches!(c.kind, CmdKind::Say { .. }), "{:?}", c.kind);
    let stop = take(&mut w, "s1", T0 + 5_020);
    assert!(matches!(stop.kind, CmdKind::Stop), "{:?}", stop.kind);
    turn_ends(&mut w, "s1", true, T0 + 5_100);
    w.turn("s1", T0 + 5_110);
    echo(&mut w, "s1", WORDS, T0 + 5_120);
    done(&mut w, &c, "delivered", T0 + 5_130);
    done(&mut w, &stop, "stopped", T0 + 5_500);
    assert!(busy(&w, "s1"));
    assert_eq!(stopped_lines(&w, &t), 0);
    assert_eq!(yous(&w, &t), one(WORDS));
    assert!(w.core.next("s1", "i1", T0 + 6_000).unwrap().is_none());

    // At work with no question waiting: the words wait for the turn, as before.
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    say(&mut w, &t, WORDS, T0 + 5_000);
    let _ = take(&mut w, "s1", T0 + 5_010);
    assert!(w.core.next("s1", "i1", T0 + 5_020).unwrap().is_none());
}

// ------------------------------------------------------------------ a question, once answered

/// The window asks two questions at once (AskUserQuestion's hook).
fn two_questions(w: &mut World, window: &str, card: &str, now: u64) {
    w.core
        .card(
            CardRequest {
                window: window.into(),
                instance: "i1".into(),
                card_id: card.into(),
                tool: "AskUserQuestion".into(),
                input: json!({"questions": [
                    {"question": "How is land handed out?", "header": "Land",
                     "options": [{"label": "Auction"}, {"label": "First come"}], "multiSelect": false},
                    {"question": "What do visitors look at?", "header": "Visitors",
                     "options": [{"label": "Reviews"}, {"label": "Looks"}, {"label": "Price"}], "multiSelect": true}]}),
                suggestions: None,
                permission_mode: Some("default".into()),
                agent: None,
                must_ask: false,
            },
            now,
        )
        .unwrap();
}

/// What the conversation keeps: `(who, words)`, in the order the pages place them (by time).
fn said(w: &World, task: &str) -> Vec<(String, String)> {
    let mut ms = w.core.task_detail(task).messages.unwrap_or_default();
    ms.retain(|m| m.who != pocketpane_protocol::sync::Who::Note);
    ms.sort_by(|a, b| {
        let at = |m: &pocketpane_protocol::sync::Message| m.sent_at.clone().unwrap_or(m.at.clone());
        at(a).cmp(&at(b))
    });
    ms.into_iter()
        .map(|m| {
            let who = serde_json::to_value(m.who).unwrap();
            (who.as_str().unwrap_or("?").to_string(), m.text)
        })
        .collect()
}

fn pair(asked: &str, answered: &str) -> Vec<(String, String)> {
    vec![
        ("claude".to_string(), asked.to_string()),
        ("you".to_string(), answered.to_string()),
    ]
}

/// Regression: four questions
/// answered on the phone, picks and own words, left nothing in the conversation. Now what Claude
/// asked and what was answered stay, numbered alike, each once.
#[test]
fn q1_several_questions_answered_on_the_phone_stay_in_the_conversation() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    two_questions(&mut w, "s1", "q2", T0 + 100);
    let choice = format!("parts:{}", json!(["text:Set price, first come", "o2,o3"]));
    w.send(
        json!({"type": "card.answer", "card_id": "q2", "choice": choice}),
        T0 + 60_000,
    );
    assert_eq!(
        said(&w, &t),
        pair(
            "1. How is land handed out?\n2. What do visitors look at?",
            "1. Set price, first come\n2. Looks, Price"
        )
    );
    assert_eq!(
        yous(&w, &t),
        one("1. Set price, first come\n2. Looks, Price")
    );
}

/// One question, an option picked: the question and the option's words.
#[test]
fn q2_one_question_picked_on_the_phone() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    question(&mut w, "s1", "q1", T0 + 100);
    w.send(
        json!({"type": "card.answer", "card_id": "q1", "choice": "o1"}),
        T0 + 9_000,
    );
    assert_eq!(
        said(&w, &t),
        pair("Which home-page guide?", "one sentence, one button")
    );
}

/// One question, own words typed: the question, then the words once (as before, the words alone).
#[test]
fn q3_one_question_typed_on_the_phone() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    question(&mut w, "s1", "q1", T0 + 100);
    w.send(
        json!({"type": "card.answer", "card_id": "q1", "choice": format!("text:{WORDS}")}),
        T0 + 9_000,
    );
    assert_eq!(said(&w, &t), pair("Which home-page guide?", WORDS));
}

/// Answered on the Mac: the same two lines.
#[test]
fn q4_answered_on_the_mac() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    question(&mut w, "s1", "q1", T0 + 100);
    assert!(w.core.ui_answer("q1", "o2", None, T0 + 9_000));
    assert_eq!(said(&w, &t), pair("Which home-page guide?", "as it is now"));
}

/// Answered somewhere else first: a second answer adds nothing.
#[test]
fn q5_a_second_answer_adds_nothing() {
    let mut w = world();
    let t = window(&mut w, "s1");
    w.turn("s1", T0 + 1);
    question(&mut w, "s1", "q1", T0 + 100);
    assert!(w.core.ui_answer("q1", "o2", None, T0 + 9_000));
    w.send(
        json!({"type": "card.answer", "card_id": "q1", "choice": "o1"}),
        T0 + 9_500,
    );
    assert_eq!(said(&w, &t), pair("Which home-page guide?", "as it is now"));
}
