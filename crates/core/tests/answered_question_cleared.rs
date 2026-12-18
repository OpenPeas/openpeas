//! A question a window left when it went (handed to the desktop app, stopped, carried on under a
//! new id) was kept as the window's question under the old window, and no answer anywhere took it off: the
//! task read “Needs you · decide” while it was at work again, and was in no block of the home page. A
//! window that works again after it asked was answered, wherever; its card goes by itself. Made-up
//! conversations only.

use pocketpane_core::engine::*;
use pocketpane_core::launcher::Started;
use pocketpane_crypto::{Head, Me, Peer, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::CardKind;
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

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
    fn send(&mut self, body: Value, now: u64) {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id,
                sent_at: now,
                expires_at: now + 600_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
    }
    fn hello(&mut self, window: &str, instance: &str, surface: &str, now: u64) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: instance.into(),
                bridge: BRIDGE,
                plugin_version: "1.0.8".into(),
                claude_version: None,
                surface: Some(surface.into()),
                cwd: "/work/code/shop/.claude/worktrees/x".into(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("x".into()),
            now,
        );
        self.task(window)
    }
    fn task(&self, window: &str) -> String {
        self.core.ledger().window(window).unwrap().task_id.clone()
    }
    fn event(&mut self, window: &str, instance: &str, kind: EventKind, now: u64) {
        self.seq += 1;
        self.core
            .events(
                Events {
                    window: window.into(),
                    instance: instance.into(),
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
    fn turn(&mut self, window: &str, instance: &str, now: u64) {
        self.event(
            window,
            instance,
            EventKind::TurnStart {
                turn_id: Some(format!("u{now}")),
                agent: None,
            },
            now,
        );
    }
    fn turn_ends(&mut self, window: &str, instance: &str, now: u64) {
        self.event(
            window,
            instance,
            EventKind::TurnComplete {
                turn_id: None,
                agent: None,
                aborted: false,
                reason: None,
                ms: Some(30_000),
            },
            now,
        );
    }
    fn ask(&mut self, window: &str, instance: &str, now: u64) {
        self.event(
            window,
            instance,
            EventKind::Ask {
                question: "Use “New folder…” on the phone or Mac?".into(),
                options: vec!["Do it first".into(), "Do not".into()],
                buttons: vec![],
                recap: None,
            },
            now,
        );
    }
    fn gone(&mut self, window: &str, instance: &str, now: u64) {
        self.event(
            window,
            instance,
            EventKind::SessionEnd { reason: None },
            now,
        );
    }
}

/// The open questions the pages are given, of any window: `(task, kept as the window's question)`.
fn open_questions(w: &World) -> Vec<(String, bool)> {
    w.core
        .ledger()
        .snapshot()
        .cards
        .into_iter()
        .filter(|c| c.kind == CardKind::Question)
        .map(|c| (c.task_id, c.closing == Some(true)))
        .collect()
}

/// The window asked as its turn ended and went away (handed to the desktop app, stopped); the same
/// conversation is opened again under the same id and works: the card goes.
#[test]
fn a1_same_window_back_and_at_work_takes_the_card_off() {
    let mut w = world();
    let t = w.hello("s1", "i1", "cli", T0);
    w.turn("s1", "i1", T0 + 1_000);
    w.ask("s1", "i1", T0 + 2_000);
    w.turn_ends("s1", "i1", T0 + 3_000);
    w.gone("s1", "i1", T0 + 4_000);
    assert_eq!(
        open_questions(&w),
        vec![(t.clone(), true)],
        "kept while nobody answered"
    );
    // Opened in the desktop app (a new plugin), the person types the answer there.
    assert_eq!(w.hello("s1", "i2", "desktop", T0 + 60_000), t);
    w.turn("s1", "i2", T0 + 61_000);
    assert_eq!(open_questions(&w), vec![], "at work again: answered");
    assert!(w.core.ledger().task(&t).unwrap().busy);
}

/// The window went; its conversation is carried on under a new id in the same task (a background
/// session stopped and brought back, the desktop app's copy) and works there: the old window's
/// card goes too. Before that only the cards of the window that worked again went, and this one
/// stayed for good (“Needs you · decide” on the tasks page, in no block of the home page).
#[test]
fn a2_carried_on_in_another_window_takes_the_old_windows_card_off() {
    let mut w = world();
    let t = w.hello("s1", "i1", "cli", T0);
    w.turn("s1", "i1", T0 + 1_000);
    w.ask("s1", "i1", T0 + 2_000);
    w.turn_ends("s1", "i1", T0 + 3_000);
    w.gone("s1", "i1", T0 + 4_000);
    assert_eq!(open_questions(&w), vec![(t.clone(), true)]);
    // Words said to the task from the phone (not as the card's answer): the window is closed, so
    // the conversation is brought back; Claude Code carries it on under a new id.
    w.send(
        json!({"type": "task.say", "task_id": t, "text": "Do it first, then carry on", "resume": true}),
        T0 + 60_000,
    );
    let l = w.core.take_launches();
    let resume = l
        .iter()
        .find(|x| x.kind == LaunchKind::Resume(t.clone()))
        .unwrap_or_else(|| {
            panic!(
                "brought back: {:?}",
                l.iter().map(|x| &x.kind).collect::<Vec<_>>()
            )
        });
    w.core.launched(
        resume,
        Ok(Started {
            session: "s2".into(),
            branch: None,
        }),
        None,
        T0 + 61_000,
    );
    assert_eq!(w.hello("s2", "j1", "cli", T0 + 62_000), t, "the same task");
    w.turn("s2", "j1", T0 + 63_000);
    assert_eq!(open_questions(&w), vec![], "the task works again: answered");
}

/// A question still waiting is not taken off by another task's window working, nor by its own
/// window's question being asked anew at a turn's end (that is the newer question).
#[test]
fn a3_only_the_tasks_own_windows_take_it_off() {
    let mut w = world();
    let t = w.hello("s1", "i1", "cli", T0);
    w.turn("s1", "i1", T0 + 1_000);
    w.ask("s1", "i1", T0 + 2_000);
    w.turn_ends("s1", "i1", T0 + 3_000);
    w.gone("s1", "i1", T0 + 4_000);
    // Another conversation on the same branch: a task of its own, working.
    let other = w.hello("o1", "k1", "cli", T0 + 10_000);
    assert_ne!(other, t);
    w.turn("o1", "k1", T0 + 11_000);
    assert_eq!(open_questions(&w), vec![(t, true)]);
}

/// A window folded away (collapsed: handed to the desktop app, gone from its list) is still alive,
/// its conversation goes on when it is opened: another window of the same task working does not
/// take its card off. Only closed, stopped or gone windows' cards go.
#[test]
fn a4_a_folded_away_windows_card_stays_when_another_of_the_task_works() {
    let mut w = world();
    let t = w.hello("s1", "i1", "cli", T0);
    w.turn("s1", "i1", T0 + 1_000);
    w.ask("s1", "i1", T0 + 2_000);
    w.turn_ends("s1", "i1", T0 + 3_000);
    w.gone("s1", "i1", T0 + 4_000);
    assert_eq!(open_questions(&w), vec![(t.clone(), true)]);
    let (project, branch) = {
        let x = w.core.ledger().task(&t).unwrap();
        (x.project.clone(), x.branch.clone())
    };
    // Handed to the desktop app: folded away there, not closed.
    w.core.with_ledger(T0 + 5_000, |l| l.window_handed("s1"));
    assert_eq!(
        w.core.ledger().window("s1").unwrap().state,
        pocketpane_protocol::sync::WindowState::Collapsed
    );
    // A second window of the same task (kept from an older version) works.
    w.core.with_ledger(T0 + 10_000, |l| {
        l.window_seen_in(
            &t,
            pocketpane_ledger::WindowInfo {
                window: "s2".into(),
                project: project.clone(),
                branch: branch.clone(),
                name: None,
                mainline: false,
            },
            T0 + 10_000,
        )
    });
    assert_eq!(w.hello("s2", "j1", "cli", T0 + 11_000), t, "the same task");
    w.turn("s2", "j1", T0 + 12_000);
    assert_eq!(
        open_questions(&w),
        vec![(t.clone(), true)],
        "the folded-away window still asks"
    );
    // The same, once that window is closed: its card goes when the task works again.
    w.core
        .with_ledger(T0 + 20_000, |l| l.window_gone("s1", T0 + 20_000));
    w.turn("s2", "j1", T0 + 21_000);
    assert_eq!(open_questions(&w), vec![], "closed: answered");
}

/// One branch has several tasks now (one conversation, one task). A daily suggestion about the
/// branch is about the one that last worked, not the oldest.
#[test]
fn a5_a_suggestion_about_a_branch_is_about_its_latest_task() {
    let mut w = world();
    let old = w.hello("s_old", "i1", "cli", T0);
    w.turn("s_old", "i1", T0 + 1_000);
    w.turn_ends("s_old", "i1", T0 + 2_000);
    let later = T0 + 86_400_000;
    let new = w.hello("s_new", "i2", "cli", later);
    w.turn("s_new", "i2", later + 1_000);
    assert_ne!(old, new, "two conversations, two tasks");
    let day = w.core.usage().day(later);
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1",
        "day": day, "revision": 1, "created_at": "2026-11-11T08:00:00Z", "status": "ok",
        "valid_until": format!("{day}T23:59:59Z"),
        "source": {"generated_at": "2026-11-11T08:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "revisit": [], "suggestions": [{"item_id": format!("s_{day}_1"), "stable_key": "a0", "rank": 1, "title": "Look at it",
            "basis": [{"text": "x", "verified": true}], "action_kind": "look_only", "requires_human": false,
            "task_ref": {"branch": "x"}}]});
    w.core.daily_batch(batch, later + 2_000).unwrap();
    let got = w.core.daily_for_ui(&day);
    assert_eq!(got["suggestions"][0]["task_id"], json!(new), "{got}");
}
