//! C3: the ledger's rules with a fake clock. Versions and epoch, windows grouped into tasks, cards
//! and first come first served, why cards leave, and B-16: every row knows its device, other
//! computers' ledgers are a read-only mirror apart from ours.

use pocketpane_ledger::*;
use pocketpane_protocol::sync::*;

const ME: &str = "d_pc_7c1e";
const PHONE_A: &str = "d_phone_4b20";
const PHONE_B: &str = "d_phone_9d01";
const T0: Ms = 1_794_298_920_000; // 2026-11-10T08:22:00Z

fn ledger() -> Ledger {
    Ledger::new(ME, "ep1", T0)
}

fn win(id: &str, project: &str, branch: Option<&str>) -> WindowInfo {
    WindowInfo {
        mainline: false,
        window: id.into(),
        project: project.into(),
        branch: branch.map(Into::into),
        name: None,
    }
}

fn permission(command: &str) -> CardDraft {
    CardDraft {
        kind: CardKind::Permission,
        title: Some("Run a command".into()),
        command: Some(command.into()),
        choices: Some(vec!["allow".into(), "deny".into()]),
        ..CardDraft::default()
    }
}

fn question(multi: bool) -> CardDraft {
    CardDraft {
        kind: CardKind::Question,
        question: Some("English only first, or English and Chinese together?".into()),
        options: Some(vec![
            QuestionOption {
                id: "o1".into(),
                label: "English first".into(),
                description: None,
                app: None,
            },
            QuestionOption {
                id: "o2".into(),
                label: "Both together".into(),
                description: None,
                app: None,
            },
        ]),
        multi: Some(multi),
        ..CardDraft::default()
    }
}

/// The ops of every change since the last call, as phone `to` would get them.
fn patches(l: &mut Ledger, to: &str) -> Vec<Patch> {
    l.take_changes()
        .iter()
        .map(|c| l.patch_for(c, to))
        .collect()
}

fn removes(p: &[Patch]) -> Vec<(String, Option<RemoveReason>)> {
    p.iter()
        .flat_map(|p| &p.ops)
        .filter_map(|o| match o {
            Op::Remove {
                coll: Coll::Cards,
                id,
                reason,
            } => Some((id.clone(), *reason)),
            _ => None,
        })
        .collect()
}

#[test]
fn l1_iso_time_like_the_phone() {
    assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(iso(T0), "2026-11-10T08:22:00.000Z");
    assert_eq!(iso(1_709_251_199_999), "2024-02-29T23:59:59.999Z");
    assert_eq!(iso(4_107_542_400_000), "2100-03-01T00:00:00.000Z");
}

#[test]
fn l2_fresh_ledger_and_versions() {
    let mut l = ledger();
    assert_eq!((l.epoch(), l.version(), l.device()), ("ep1", 1, ME));
    let s = l.snapshot();
    assert_eq!((s.epoch.as_str(), s.version), ("ep1", 1));
    assert!(s.cards.is_empty() && s.tasks.is_empty() && s.computer.is_none());

    // Each change is one version, base to version, in order.
    l.window_seen(win("w1", "couchship", Some("relay-retry")), T0);
    l.turn_started("w1", T0 + 1000);
    let p = patches(&mut l, PHONE_A);
    assert_eq!(p.len(), 2);
    assert_eq!((p[0].base_version, p[0].version), (1, 2));
    assert_eq!((p[1].base_version, p[1].version), (2, 3));
    assert!(p.iter().all(|p| p.epoch == "ep1"));
    assert_eq!(l.version(), 3);
    assert_eq!(l.snapshot().version, 3);

    // Nothing changed: no version.
    l.turn_started("w1", T0 + 2000);
    l.turn_started("nope", T0 + 2000);
    assert!(l.take_changes().is_empty());
    assert_eq!(l.version(), 3);
}

#[test]
fn l3_windows_make_tasks() {
    let mut l = ledger();
    let t1 = l.window_seen(win("w1", "couchship", Some("relay-retry")), T0);
    // Same project and branch: a new conversation is a task of its own (it went into the branch's
    // task before) …
    let other = l.window_seen(win("w9", "couchship", Some("relay-retry")), T0 + 5);
    assert_ne!(t1, other);
    l.window_gone("w9", T0 + 6);
    // … while a conversation carried on under a new id is in its task.
    let t1b = l.window_seen_in(&t1, win("w2", "couchship", Some("relay-retry")), T0 + 10);
    assert_eq!(t1, t1b);
    // No branch: one window, one task.
    let t2 = l.window_seen(win("w3", "notes", None), T0 + 20);
    let t3 = l.window_seen(win("w4", "notes", None), T0 + 30);
    assert_ne!(t2, t3);
    assert_ne!(t1, t2);
    // Seeing a window again is the same task, nothing new.
    assert_eq!(
        l.window_seen(win("w1", "couchship", Some("relay-retry")), T0 + 40),
        t1
    );

    let s = l.snapshot();
    assert_eq!(s.tasks.len(), 4);
    let t = s.tasks.iter().find(|t| t.id == t1).unwrap();
    assert_eq!(t.project, "couchship");
    assert_eq!(t.branch.as_deref(), Some("relay-retry"));
    assert_eq!(
        t.windows.as_deref(),
        Some(&["w1".to_string(), "w2".to_string()][..])
    );
    assert_eq!(
        (t.stage, t.window, t.tier, t.busy),
        (Stage::Doing, WindowState::Open, Tier::Ask, false)
    );
    assert_eq!(t.name, "relay-retry");
    assert_eq!(s.tasks.iter().find(|t| t.id == t2).unwrap().name, "notes");

    // Busy while any of its windows runs a turn; last activity follows.
    l.turn_started("w2", T0 + 1000);
    l.command_ran("w2", "npm test", T0 + 1500);
    let t = l.task(&t1).unwrap();
    assert!(t.busy);
    assert_eq!(t.last_activity, iso(T0 + 1500));
    assert_eq!(t.last_command.as_deref(), Some("npm test"));
    l.turn_ended("w2", T0 + 2000);
    assert!(!l.task(&t1).unwrap().busy);
}

#[test]
fn l4_window_states() {
    let mut l = ledger();
    let t = l.window_seen(win("w1", "p", None), T0);
    l.window_stopped("w1", T0 + 1);
    assert_eq!(l.task(&t).unwrap().window, WindowState::Stopped);
    // The person spoke on the computer again: open.
    l.turn_started("w1", T0 + 2);
    assert_eq!(l.task(&t).unwrap().window, WindowState::Open);
    l.window_gone("w1", T0 + 3);
    let task = l.task(&t).unwrap();
    assert_eq!((task.window, task.busy), (WindowState::Closed, false));
    // The task stays (it is work, not a window).
    assert_eq!(l.snapshot().tasks.len(), 1);

    // Two windows on one branch: the task shows the one most recently active.
    let mut l = ledger();
    let t = l.window_seen(win("a", "p", Some("b")), T0);
    l.window_seen_in(&t, win("b", "p", Some("b")), T0 + 5);
    l.window_gone("a", T0 + 10);
    assert_eq!(l.task(&t).unwrap().window, WindowState::Open);
}

#[test]
fn l5_cards_come_and_go() {
    let mut l = ledger();
    let t = l.window_seen(win("w1", "p", None), T0);
    l.take_changes();
    let c = l
        .card_raised("w1", permission("node chaos.mjs"), T0 + 100)
        .unwrap();
    // A window not known: no card.
    assert!(l.card_raised("ghost", permission("x"), T0).is_none());

    let s = l.snapshot();
    assert_eq!(s.cards.len(), 1);
    let card = &s.cards[0];
    assert_eq!(
        (card.id.as_str(), card.task_id.as_str()),
        (c.as_str(), t.as_str())
    );
    assert_eq!(card.since, iso(T0 + 100));
    assert_eq!(card.command.as_deref(), Some("node chaos.mjs"));

    let p = patches(&mut l, PHONE_A);
    assert_eq!(p.len(), 1);
    assert!(matches!(&p[0].ops[..], [Op::Upsert(Upsert::Cards(x))] if x.id == c));

    // Answered on the computer first.
    assert!(l.answered_on_pc(&c, T0 + 200));
    assert_eq!(
        removes(&patches(&mut l, PHONE_A)),
        [(c.clone(), Some(RemoveReason::AnsweredOnPc))]
    );
    assert!(l.snapshot().cards.is_empty());
    // Twice: nothing more.
    assert!(!l.answered_on_pc(&c, T0 + 300));
    assert!(l.take_changes().is_empty());

    // Expired and window gone. A permission leaves with its window; a question one pick answers
    // stays as the window's question, a multiple-choice one leaves.
    let c2 = l.card_raised("w1", permission("a"), T0).unwrap();
    let c3 = l.card_raised("w1", question(false), T0).unwrap();
    let c4 = l.card_raised("w1", permission("b"), T0).unwrap();
    let c5 = l.card_raised("w1", question(true), T0).unwrap();
    assert_ne!(c2, c3);
    assert!(l.card_gone(&c2, Gone::Expired, T0 + 1));
    l.window_gone("w1", T0 + 2);
    assert_eq!(
        removes(&patches(&mut l, PHONE_A)),
        [
            (c2, Some(RemoveReason::Expired)),
            (c4, Some(RemoveReason::WindowGone)),
            (c5, Some(RemoveReason::WindowGone))
        ]
    );
    let left = l.snapshot().cards;
    assert_eq!(left.len(), 1);
    assert_eq!(
        (left[0].id.as_str(), left[0].closing),
        (c3.as_str(), Some(true))
    );
}

#[test]
fn l6_first_answer_wins() {
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    let c = l.card_raised("w1", permission("rm -rf build"), T0).unwrap();
    l.take_changes();

    // Phone A first: handed to the window, the card leaves; A is told "on phone", B "by other phone".
    assert_eq!(
        l.phone_answer(&c, "allow", PHONE_A, "m1"),
        Answer::Hand {
            window: "w1".into(),
            choice: "allow".into()
        }
    );
    let ch = l.take_changes();
    assert_eq!(ch.len(), 1);
    assert_eq!(
        removes(&[l.patch_for(&ch[0], PHONE_A)]),
        [(c.clone(), Some(RemoveReason::AnsweredOnPhone))]
    );
    assert_eq!(
        removes(&[l.patch_for(&ch[0], PHONE_B)]),
        [(c.clone(), Some(RemoveReason::AnsweredByOtherPhone))]
    );
    // Same version for both phones: one ledger.
    assert_eq!(
        l.patch_for(&ch[0], PHONE_A).version,
        l.patch_for(&ch[0], PHONE_B).version
    );
    assert!(l.snapshot().cards.is_empty());
    assert!(
        l.take_results().is_empty(),
        "no result until the window has it"
    );

    // Phone B second: not done again.
    assert_eq!(l.phone_answer(&c, "deny", PHONE_B, "m2"), Answer::Done);
    // The plugin takes the answer: applied for A.
    assert!(l.answer_handed(&c));
    assert!(!l.answer_handed(&c));
    // The computer, after: too late, the window already has phone A's answer.
    assert!(!l.answered_on_pc(&c, T0 + 5));
    assert_eq!(
        l.take_results(),
        [
            AnswerResult {
                phone: PHONE_B.into(),
                card_id: c.clone(),
                answer_msg_id: "m2".into(),
                outcome: AnswerOutcome::HandledByOtherPhone
            },
            AnswerResult {
                phone: PHONE_A.into(),
                card_id: c.clone(),
                answer_msg_id: "m1".into(),
                outcome: AnswerOutcome::Applied
            },
        ]
    );
    // Later answers to a decided card say who decided it.
    assert_eq!(l.phone_answer(&c, "allow", PHONE_B, "m3"), Answer::Done);
    assert_eq!(
        l.take_results()[0].outcome,
        AnswerOutcome::HandledByOtherPhone
    );
    assert!(l.take_changes().is_empty());
}

#[test]
fn l7_answer_races_and_refusals() {
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);

    // Computer first, then the phone.
    let c = l.card_raised("w1", permission("x"), T0).unwrap();
    l.answered_on_pc(&c, T0 + 1);
    assert_eq!(l.phone_answer(&c, "allow", PHONE_A, "m1"), Answer::Done);
    assert_eq!(l.take_results()[0].outcome, AnswerOutcome::HandledOnPc);

    // The phone's answer is in the ledger but the person answers in the terminal before the
    // plugin takes it: the window used the computer's answer, the phone is told so.
    let c = l.card_raised("w1", permission("y"), T0).unwrap();
    assert!(matches!(
        l.phone_answer(&c, "allow", PHONE_A, "m2"),
        Answer::Hand { .. }
    ));
    l.take_changes();
    assert!(l.answered_on_pc(&c, T0 + 2));
    assert!(
        l.take_changes().is_empty(),
        "the card already left the phones"
    );
    assert_eq!(l.take_results()[0].outcome, AnswerOutcome::HandledOnPc);
    assert!(!l.answer_handed(&c));

    // Answered, then the window went away before the plugin took it.
    let c = l.card_raised("w1", permission("z"), T0).unwrap();
    l.phone_answer(&c, "deny", PHONE_A, "m3");
    l.window_gone("w1", T0 + 3);
    assert_eq!(l.take_results()[0].outcome, AnswerOutcome::WindowGone);

    // Expired card; card never known (another epoch, or made up): as the fake PC, handled on the computer.
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    let c = l.card_raised("w1", permission("x"), T0).unwrap();
    l.card_gone(&c, Gone::Expired, T0);
    l.phone_answer(&c, "allow", PHONE_A, "m1");
    l.phone_answer("c_nope", "allow", PHONE_A, "m2");
    let r: Vec<_> = l.take_results().into_iter().map(|r| r.outcome).collect();
    assert_eq!(r, [AnswerOutcome::Expired, AnswerOutcome::HandledOnPc]);

    // Not answerable: a choice the card does not offer, on a multi-choice question too (several
    // picks are option ids joined by commas since B12, 2026-11-16, once a real window took them).
    let q = l.card_raised("w1", question(true), T0).unwrap();
    assert_eq!(l.phone_answer(&q, "o1,o9", PHONE_A, "m3"), Answer::Done);
    let q1 = l.card_raised("w1", question(false), T0).unwrap();
    assert_eq!(l.phone_answer(&q1, "o9", PHONE_A, "m4"), Answer::Done);
    let p = l.card_raised("w1", permission("x"), T0).unwrap();
    assert_eq!(
        l.phone_answer(&p, "allow_always", PHONE_A, "m5"),
        Answer::Done
    );
    let r: Vec<_> = l.take_results().into_iter().map(|r| r.outcome).collect();
    assert_eq!(r, [AnswerOutcome::Unsupported; 3]);
    // Those cards are still waiting, for the computer.
    assert_eq!(l.snapshot().cards.len(), 3);
    // A single-choice question with a known option: handed.
    assert_eq!(
        l.phone_answer(&q1, "o2", PHONE_A, "m6"),
        Answer::Hand {
            window: "w1".into(),
            choice: "o2".into()
        }
    );
}

#[test]
fn l8_where_say_and_stop_go() {
    let mut l = ledger();
    let t = l.window_seen(win("w1", "p", Some("b")), T0);
    l.window_seen_in(&t, win("w2", "p", Some("b")), T0 + 10);
    // The most recently active open window of the task.
    assert_eq!(l.say_route(&t), Route::Window("w2".into()));
    l.turn_started("w1", T0 + 20);
    assert_eq!(l.say_route(&t), Route::Window("w1".into()));
    assert_eq!(l.say_route("t_nope"), Route::Say(SayOutcome::WindowClosed));

    // Stop: a busy window first. An idle open window still gets it (C12:
    // stop takes background commands and subagents too, which outlive the turn; the plugin
    // answers not_running when there is nothing). Only no open window is not_running here.
    assert_eq!(l.stop_route(&t), Route::Window("w1".into()));
    l.turn_ended("w1", T0 + 30);
    assert_eq!(
        l.stop_route(&t),
        Route::Window("w1".into()),
        "idle: the latest active one"
    );
    assert_eq!(l.stop_route("t_nope"), Route::Stop(StopOutcome::NotRunning));

    // Stopped on the computer: an official limit.
    l.window_stopped("w1", T0 + 40);
    l.window_stopped("w2", T0 + 40);
    assert_eq!(l.say_route(&t), Route::Say(SayOutcome::WindowStopped));
    // A window stopped on the computer may still have background work: stop still goes to it.
    assert!(matches!(l.stop_route(&t), Route::Window(_)));
    // Closed: not woken without resume (second batch).
    l.window_gone("w1", T0 + 50);
    l.window_gone("w2", T0 + 50);
    assert_eq!(l.say_route(&t), Route::Say(SayOutcome::WindowClosed));
    assert_eq!(l.stop_route(&t), Route::Stop(StopOutcome::NotRunning));
}

#[test]
fn l9_computer() {
    let mut l = ledger();
    let c = Computer {
        label: "Office MacBook Pro".into(),
        quota: Quotas {
            h5: Some(Quota {
                pct: 62,
                reset_at: iso(T0),
            }),
            d7: None,
            more: None,
        },
        today_tokens: Some(1_200_000),
        today_usd: None,
        today_day: None,
        today_requests: None,
        models: None,
        archived_projects: None,
        new_task_model: None,
        new_folder_parent: None,
        new_task_mode: None,
        commands: None,
        modes: None,
        agents: None,
        new_task_chrome: None,
        reading_past: None,
    };
    l.set_computer(c.clone());
    assert_eq!(l.snapshot().computer.as_ref(), Some(&c));
    let p = patches(&mut l, PHONE_A);
    assert!(matches!(&p[0].ops[..], [Op::Set(SetComputer::Computer(x))] if *x == c));
    // The same again: nothing.
    l.set_computer(c);
    assert!(l.take_changes().is_empty());
}

#[test]
fn l10_rebuild_starts_a_new_epoch() {
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    l.card_raised("w1", permission("x"), T0);
    assert!(l.version() > 1);
    l.rebuild("ep2");
    assert_eq!((l.epoch(), l.version()), ("ep2", 1));
    assert!(
        l.take_changes().is_empty(),
        "changes of the old epoch are dropped"
    );
    let s = l.snapshot();
    assert_eq!(s.epoch, "ep2");
    assert!(s.cards.is_empty() && s.tasks.is_empty());
    // Ids do not repeat across epochs: an answer to an old card cannot hit a new one.
    l.window_seen(win("w1", "p", None), T0);
    let c = l.card_raised("w1", permission("x"), T0).unwrap();
    let mut l2 = ledger();
    l2.window_seen(win("w1", "p", None), T0);
    assert_ne!(Some(c), l2.card_raised("w1", permission("x"), T0));
}

#[test]
fn l11_ids_are_unique_in_the_account() {
    // Two computers with the same history give different ids (they carry the device).
    let mut a = Ledger::new("d_pc_aaaa", "e", T0);
    let mut b = Ledger::new("d_pc_bbbb", "e", T0);
    let ta = a.window_seen(win("w1", "p", None), T0);
    let tb = b.window_seen(win("w1", "p", None), T0);
    assert_ne!(ta, tb);
    let ca = a.card_raised("w1", permission("x"), T0).unwrap();
    let cb = b.card_raised("w1", permission("x"), T0).unwrap();
    assert_ne!(ca, cb);
}

#[test]
fn l12_rows_carry_their_device() {
    // B-16 point 1.
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    l.card_raised("w1", permission("x"), T0);
    assert!(l.windows().iter().all(|w| w.device == ME));
    assert!(l.tasks().iter().all(|t| t.device == ME));
    assert!(l.cards().iter().all(|c| c.device == ME));
    assert_eq!(
        (l.windows().len(), l.tasks().len(), l.cards().len()),
        (1, 1, 1)
    );
}

fn other_snapshot(epoch: &str, version: u64) -> Snapshot {
    Snapshot {
        epoch: epoch.into(),
        version,
        computer: None,
        cards: vec![],
        projects: None,
        tasks: vec![Task {
            id: "t_other".into(),
            name: "The thing at home".into(),
            project: "site".into(),
            branch: None,
            stage: Stage::Doing,
            busy: true,
            window: WindowState::Open,
            tier: Tier::Ask,
            last_activity: iso(T0),
            windows: None,
            last_command: None,
            asked: None,
            running: None,
            git: Default::default(),
            away_until: None,
            mode: None,
            model: Default::default(),
            waiting_in_window: None,
            in_window: None,
            usage: None,
            turn_since: None,
            last_turn_at: None,
            quiet_since: None,
            failed_at: None,
            background: None,
            started_at: None,
            checklist: None,
            hidden: false,
            unseen: false,
            pinned: false,
            parent: None,
            history: false,
        }],
    }
}

#[test]
fn l13_mirror_of_another_computer() {
    // B-16 point 2: kept apart, read only, not in our versions.
    const OTHER: &str = "d_pc_home";
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    l.take_changes();
    let v = l.version();

    l.mirror_snapshot(OTHER, other_snapshot("x1", 7)).unwrap();
    let m = l.mirror(OTHER).unwrap();
    assert_eq!((m.epoch(), m.version(), m.tasks().len()), ("x1", 7, 1));
    // Ours is untouched: no version, no change, not in our snapshot.
    assert_eq!(l.version(), v);
    assert!(l.take_changes().is_empty());
    assert_eq!(l.snapshot().tasks.len(), 1);
    assert!(l.snapshot().tasks.iter().all(|t| t.id != "t_other"));

    // All tasks, labelled by device.
    let all: Vec<_> = l
        .all_tasks()
        .into_iter()
        .map(|(d, t)| (d.to_string(), t.id.clone()))
        .collect();
    assert_eq!(all.len(), 2);
    assert!(all.contains(&(OTHER.to_string(), "t_other".to_string())));
    assert!(all.iter().any(|(d, _)| d == ME));

    // Patches follow the phone's rules: same epoch, next version.
    let next = Patch {
        epoch: "x1".into(),
        base_version: 7,
        version: 8,
        to_version: None,
        ops: vec![Op::Remove {
            coll: Coll::Tasks,
            id: "t_other".into(),
            reason: None,
        }],
    };
    l.mirror_patch(OTHER, &next).unwrap();
    assert_eq!(l.mirror(OTHER).unwrap().version(), 8);
    assert!(l.mirror(OTHER).unwrap().tasks().is_empty());
    // Old: ignored. A gap or another epoch: ask for the whole again.
    assert_eq!(l.mirror_patch(OTHER, &next), Ok(()));
    let gap = Patch {
        base_version: 9,
        version: 10,
        ..next.clone()
    };
    assert_eq!(l.mirror_patch(OTHER, &gap), Err(MirrorError::NeedSnapshot));
    let other_epoch = Patch {
        epoch: "x2".into(),
        base_version: 8,
        version: 9,
        ..next.clone()
    };
    assert_eq!(
        l.mirror_patch(OTHER, &other_epoch),
        Err(MirrorError::NeedSnapshot)
    );
    assert_eq!(
        l.mirror_patch("d_pc_unknown", &next),
        Err(MirrorError::NeedSnapshot)
    );
    // A new epoch's snapshot replaces it.
    l.mirror_snapshot(OTHER, other_snapshot("x2", 1)).unwrap();
    assert_eq!(l.mirror(OTHER).unwrap().epoch(), "x2");

    // Our own device is never a mirror.
    assert_eq!(
        l.mirror_snapshot(ME, other_snapshot("x", 1)),
        Err(MirrorError::OwnDevice)
    );
    // Cards in a mirror cannot be answered here: they are not ours.
    let mut s = other_snapshot("x3", 1);
    s.cards.push(Card {
        id: "c_other".into(),
        kind: CardKind::Permission,
        task_id: "t_other".into(),
        since: iso(T0),
        choices: Some(vec!["allow".into()]),
        title: None,
        command: None,
        tool: None,
        file: None,
        diff: None,
        add: None,
        del: None,
        url: None,
        params: None,
        question: None,
        options: None,
        multi: None,
        free_text: None,
        questions: None,
        closing: None,
        drawing: None,
        proposal: None,
        at_computer: None,
        later: None,
        ignored: None,
        text: None,
        explain: None,
        merge: Default::default(),
        release: Default::default(),
        asks: Default::default(),
    });
    l.mirror_snapshot(OTHER, s).unwrap();
    assert_eq!(
        l.phone_answer("c_other", "allow", PHONE_A, "m"),
        Answer::Done
    );
    assert_eq!(l.take_results()[0].outcome, AnswerOutcome::HandledOnPc);
    assert!(!l.answered_on_pc("c_other", T0));
    assert_eq!(l.mirror(OTHER).unwrap().cards().len(), 1);
}

#[test]
fn l14_the_plugin_names_its_cards() {
    // The plugin makes the card id; after a core restart it registers the same card again
    // (reopen_cards) and the ledger knows it.
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    let d = CardDraft {
        id: Some("c_plug_1".into()),
        ..permission("x")
    };
    assert_eq!(
        l.card_raised("w1", d.clone(), T0).as_deref(),
        Some("c_plug_1")
    );
    l.take_changes();
    assert_eq!(
        l.card_raised("w1", d.clone(), T0 + 5).as_deref(),
        Some("c_plug_1")
    );
    assert!(
        l.take_changes().is_empty(),
        "the same card again is not a new one"
    );
    assert_eq!(l.snapshot().cards.len(), 1);
    // Another window may not take it over.
    l.window_seen(win("w2", "p", None), T0);
    l.take_changes();
    assert_eq!(l.card_raised("w2", d, T0), None);

    // The plugin stopped waiting because the turn ended or the hook was cancelled: window_gone.
    assert!(l.card_gone("c_plug_1", Gone::WindowGone, T0 + 9));
    assert_eq!(
        removes(&patches(&mut l, PHONE_A)),
        [("c_plug_1".to_string(), Some(RemoveReason::WindowGone))]
    );
}

fn task(id: &str, window: WindowState, busy: bool) -> Task {
    Task {
        id: id.into(),
        name: "A".into(),
        project: "p".into(),
        branch: None,
        stage: Stage::Doing,
        busy,
        window,
        tier: Tier::Ask,
        last_activity: iso(T0),
        windows: None,
        last_command: None,
        asked: None,
        running: None,
        git: Default::default(),
        away_until: None,
        mode: None,
        model: Default::default(),
        waiting_in_window: None,
        in_window: None,
        usage: None,
        turn_since: None,
        last_turn_at: None,
        quiet_since: None,
        failed_at: None,
        background: None,
        started_at: None,
        checklist: None,
        hidden: false,
        unseen: false,
        pinned: false,
        parent: None,
        history: false,
    }
}

#[test]
fn l15_restore_rows_as_they_were() {
    // From storage after a restart, or a test's given state: rows go back without a change
    // (nothing new happened), and work as if they had come from the plugin.
    let mut l = ledger();
    l.restore_task(task("t1", WindowState::Stopped, false), T0);
    l.restore_task(task("t2", WindowState::Open, true), T0);
    let c = Card {
        id: "c1".into(),
        kind: CardKind::Permission,
        task_id: "t2".into(),
        since: iso(T0),
        choices: Some(vec!["allow".into(), "deny".into()]),
        title: None,
        command: Some("npm test".into()),
        tool: None,
        file: None,
        diff: None,
        add: None,
        del: None,
        url: None,
        params: None,
        question: None,
        options: None,
        multi: None,
        free_text: None,
        questions: None,
        closing: None,
        drawing: None,
        proposal: None,
        at_computer: None,
        later: None,
        ignored: None,
        text: None,
        explain: None,
        merge: Default::default(),
        release: Default::default(),
        asks: Default::default(),
    };
    assert!(l.restore_card(c.clone()));
    // A run-command card from an older core gets its plain words and a “not understood” note.
    assert!(l.restore_card(Card {
        id: "c_old_bash".into(),
        tool: Some("bash".into()),
        command: Some("git push".into()),
        choices: Some(vec!["allow".into(), "deny".into()]),
        ..c.clone()
    }));
    let old = l
        .snapshot()
        .cards
        .into_iter()
        .find(|x| x.id == "c_old_bash")
        .unwrap();
    assert_eq!(
        old.explain.unwrap().impact,
        pocketpane_protocol::sync::Impact::Remote
    );
    assert_eq!(old.choices.unwrap(), ["allow", "deny", "explain"]);
    // A card whose task is not known still gets a window of its own.
    assert!(l.restore_card(Card {
        id: "c2".into(),
        task_id: "t9".into(),
        ..c.clone()
    }));
    assert!(!l.restore_card(c.clone()), "same id twice");
    assert!(l.take_changes().is_empty());
    assert_eq!(l.version(), 1);

    let s = l.snapshot();
    assert_eq!(
        s.tasks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
        ["t1", "t2"]
    );
    assert_eq!(
        s.tasks[0],
        task("t1", WindowState::Stopped, false),
        "a task comes back unchanged"
    );
    assert_eq!(s.cards.len(), 3);
    assert_eq!(l.say_route("t1"), Route::Say(SayOutcome::WindowStopped));
    let Route::Window(w) = l.stop_route("t2") else {
        panic!("t2 is busy")
    };
    assert!(
        matches!(l.phone_answer("c1", "allow", PHONE_A, "m"), Answer::Hand { window, .. } if window == w)
    );
    l.turn_ended(&w, T0 + 1);
    assert!(!l.task("t2").unwrap().busy);
    // New ids never collide with restored ones.
    let t = l.window_seen(win("w_new", "p", None), T0);
    assert!(t != "t1" && t != "t2");
}

#[test]
fn l16_a_ready_card_for_a_task() {
    // The test transport's "a card appears": a whole card for a task, through the plugin's path.
    let mut l = ledger();
    l.restore_task(task("t1", WindowState::Open, true), T0);
    let w = l.window_for_task("t1");
    assert_eq!(l.window_for_task("t1"), w, "the same window again");
    let card = Card {
        id: "c1".into(),
        kind: CardKind::Permission,
        task_id: "t1".into(),
        since: "2026-11-06T16:00:00Z".into(),
        choices: Some(vec!["allow".into(), "deny".into()]),
        title: Some("Run a command".into()),
        command: Some("npm test".into()),
        tool: None,
        file: None,
        diff: None,
        add: None,
        del: None,
        url: None,
        params: None,
        question: None,
        options: None,
        multi: None,
        free_text: None,
        questions: None,
        closing: None,
        drawing: None,
        proposal: None,
        at_computer: None,
        later: None,
        ignored: None,
        text: None,
        explain: None,
        merge: Default::default(),
        release: Default::default(),
        asks: Default::default(),
    };
    assert_eq!(
        l.card_raised(&w, CardDraft::from(card.clone()), T0)
            .as_deref(),
        Some("c1")
    );
    assert_eq!(
        l.snapshot().cards[0],
        card,
        "the card as given, its time too"
    );
    assert_eq!(l.take_changes().len(), 1);
    // A task not known gets a window of its own.
    let w9 = l.window_for_task("t9");
    assert_ne!(w9, w);
    assert_eq!(l.window(&w9).unwrap().task_id, "t9");
}

/// Answered from the Mac's own window or menu-bar card (ui.sock answerCard), then a phone taps the
/// card it still had: the phone is told the computer answered, not another phone.
#[test]
fn l_t4_016_answered_in_the_mac_window_then_the_phone() {
    let mut l = ledger();
    l.window_seen(win("w1", "p", None), T0);
    let c = l.card_raised("w1", permission("x"), T0).unwrap();
    assert!(l.pc_answer(&c, "allow"));
    assert_eq!(l.phone_answer(&c, "deny", PHONE_A, "m1"), Answer::Done);
    assert_eq!(l.take_results()[0].outcome, AnswerOutcome::HandledOnPc);
    // Still so once the window has used it.
    l.answer_handed(&c);
    l.phone_answer(&c, "deny", PHONE_B, "m2");
    assert_eq!(l.take_results()[0].outcome, AnswerOutcome::HandledOnPc);
}

/// The Claude desktop app's reminder in front of the first words showed on the rows as what was
/// asked. Only the person's own words are kept; nothing of theirs: none.
#[test]
fn first_words_leave_out_the_apps_notes() {
    let said = "<system-reminder>\nYou are operating in a git worktree.\nWorktree path: /x\n</system-reminder>\n\nCan the picture gallery show more";
    assert_eq!(
        said_line(said).as_deref(),
        Some("Can the picture gallery show more")
    );
    // Cut off before its end (kept at 120 characters before the fix): nothing left.
    assert_eq!(
        said_line("<system-reminder> You are operating in a git worktree. Worktree path: /Users/…"),
        None
    );
    assert_eq!(
        said_line("<command-name>/review</command-name>\n<command-args>12</command-args>"),
        None
    );
    // The person writing about tags is left alone.
    assert_eq!(
        said_line("Replace <div> with <section>").as_deref(),
        Some("Replace <div> with <section>")
    );

    let mut l = ledger();
    let task = l.window_seen(win("s1", "couchship", None), T0);
    assert!(!l.asked(&task, "<system-reminder>only notes</system-reminder>"));
    assert!(l.asked(
        &task,
        "<system-reminder>notes</system-reminder> Fix the login page"
    ));
    assert_eq!(
        l.task(&task).unwrap().asked.as_deref(),
        Some("Fix the login page")
    );

    // Kept with the notes before the fix: cleaned when put back after a restart.
    let mut old = l.task(&task).unwrap().clone();
    old.id = "t_old".into();
    old.windows = None;
    old.asked = Some(
        "<system-reminder> You are operating in a git worktree. Worktree path: /Users/…".into(),
    );
    let mut l2 = ledger();
    l2.restore_task(old, T0);
    assert_eq!(l2.task("t_old").unwrap().asked, None);
}

/// The note for Claude after an answer (“The user's answer, sent from the CouchShip app…”) showed
/// as the person's words. Only theirs are kept, whatever they wrote.
#[test]
fn own_words_leave_out_the_note_for_claude() {
    use pocketpane_ledger::{own_words, with_answer_note};
    let sent = with_answer_note(
        "Look into it",
        "Shall I look into why there are never any weekday suggestions?",
        false,
    );
    assert!(sent.contains("The user's answer, sent from"));
    assert!(sent.contains("on their phone, to") && !sent.contains("Mac"));
    let mac = with_answer_note("Look into it", "Shall I?", true);
    assert!(mac.contains("on this Mac, to") && !mac.contains("phone"));
    assert_eq!(own_words(&mac), "Look into it");
    // Written by a core before 2026-12-13.
    let old = "Look into it\n\n(The user's answer, sent from the CouchShip app on their phone or Mac, to your question: \"Shall I?\")";
    assert_eq!(own_words(old), "Look into it");
    assert_eq!(own_words(&sent), "Look into it");
    assert_eq!(said_line(&sent).as_deref(), Some("Look into it"));
    // A question with quotes, brackets and lines of its own.
    let odd = with_answer_note(
        "First line\nSecond line (\"fine\")",
        "Change to (\"A\") or (\"B\")?\nPick one",
        true,
    );
    assert_eq!(own_words(&odd), "First line\nSecond line (\"fine\")");
    // What the person wrote themselves stays to the last mark, English and the same words included.
    for own in [
        "A card shows (The user's answer, sent from the CouchShip app on their phone or Mac, to your question: \"x\")",
        "Merge (the \"main\" one) please",
        "Why write The user's answer, sent from the CouchShip app on their phone or Mac, to your question: this sentence",
    ] {
        assert_eq!(own_words(own), own);
        assert!(own.starts_with(said_line(own).unwrap().trim_end_matches('…')));
        assert_eq!(own_words(&with_answer_note(own, "q", false)), own);
    }
    // Kept as one line before the fix, cut at 120 characters or earlier: cleaned when put back.
    let kept = |line: &str| {
        let mut l = ledger();
        let task = l.window_seen(win("s1", "couchship", None), T0);
        let mut old = l.task(&task).unwrap().clone();
        old.id = "t_old".into();
        old.windows = None;
        old.asked = Some(line.into());
        let mut l2 = ledger();
        l2.restore_task(old, T0);
        l2.task("t_old").unwrap().asked.clone()
    };
    assert_eq!(
        kept("Look into it (The user's answer, sent from the CouchShip app on their phone or Mac, to your question: \"Shall I look into why there are never any weekday sug…").as_deref(),
        Some("Look into it")
    );
    assert_eq!(
        kept("A very long sentence (The user's answer, sent fr…").as_deref(),
        Some("A very long sentence")
    );
    assert_eq!(
        kept("Written up to (The end…").as_deref(),
        Some("Written up to (The end…")
    );
}

/// A task's usage on its row: a new version only for a change the row can show.
#[test]
fn task_usage_changes_by_ten_thousand() {
    let mut l = ledger();
    let task = l.window_seen(win("s1", "couchship", None), T0);
    l.take_changes();
    let u = |tokens, usd| TaskUsage { tokens, usd };
    assert!(!l.task_usage(&task, u(0, None)));
    assert!(l.task_usage(&task, u(12_000, Some(0.05))));
    assert!(!l.task_usage(&task, u(19_999, Some(0.08))), "same 10 000");
    assert!(l.task_usage(&task, u(20_000, Some(0.09))));
    assert_eq!(l.task(&task).unwrap().usage, Some(u(20_000, Some(0.09))));
    assert_eq!(patches(&mut l, PHONE_A).len(), 2);
}

// ---------------------------------------------------------------- the window's checklist

fn step(text: &str, status: &str) -> pocketpane_protocol::bridge::ChecklistStep {
    pocketpane_protocol::bridge::ChecklistStep {
        id: None,
        text: text.into(),
        status: status.into(),
    }
}

fn statuses(l: &Ledger, task: &str) -> Vec<String> {
    l.task(task)
        .and_then(|t| t.checklist.as_ref())
        .map(|c| c.items.iter().map(|i| i.status.clone()).collect())
        .unwrap_or_default()
}

#[test]
fn l9_turn_since_follows_the_turn() {
    let mut l = ledger();
    let t = l.window_seen(win("w1", "couchship", None), T0);
    assert_eq!(l.task(&t).unwrap().turn_since, None);
    l.turn_started("w1", T0 + 1000);
    assert_eq!(
        l.task(&t).unwrap().turn_since.as_deref(),
        Some(iso(T0 + 1000).as_str())
    );
    // A repeated start (its end missed) keeps the first.
    l.turn_started("w1", T0 + 5000);
    assert_eq!(
        l.task(&t).unwrap().turn_since.as_deref(),
        Some(iso(T0 + 1000).as_str())
    );
    l.turn_ended("w1", T0 + 9000);
    assert_eq!(l.task(&t).unwrap().turn_since, None);
    l.turn_started("w1", T0 + 20_000);
    assert_eq!(
        l.task(&t).unwrap().turn_since.as_deref(),
        Some(iso(T0 + 20_000).as_str())
    );
    // Kept over a restart: the restored window still counts from the turn's start.
    let mut r = ledger();
    for task in l.snapshot().tasks {
        r.restore_task(task, T0 + 30_000);
    }
    assert_eq!(
        r.task(&t).unwrap().turn_since.as_deref(),
        Some(iso(T0 + 20_000).as_str())
    );
}

#[test]
fn l9_desktop_plan_is_kept_and_advanced() {
    use pocketpane_protocol::bridge::ChecklistChange;
    let mut l = ledger();
    let t = l.window_seen(win("w1", "couchship", None), T0);
    // No list: none.
    assert!(l.task(&t).unwrap().checklist.is_none());
    let plan = ChecklistChange {
        items: Some(vec![
            step(
                "Work out the code login 2.0 integration details",
                "in_progress",
            ),
            step("Backend: send codes for code login", "pending"),
            step("Website: code login on the login page", "pending"),
        ]),
        ..Default::default()
    };
    assert!(l.checklist_changed("w1", &plan, T0 + 1));
    let c = l.task(&t).unwrap().checklist.clone().unwrap();
    assert_eq!(
        c.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
        ["1", "2", "3"]
    );
    assert_eq!(c.items[1].text, "Backend: send codes for code login");
    assert_eq!(c.at, iso(T0 + 1));
    // The same list again changes nothing.
    assert!(!l.checklist_changed("w1", &plan, T0 + 2));
    // advance: the one in progress done, the next started.
    l.checklist_changed(
        "w1",
        &ChecklistChange {
            advance: true,
            ..Default::default()
        },
        T0 + 3,
    );
    assert_eq!(statuses(&l, &t), ["completed", "in_progress", "pending"]);
    // done / start by place.
    l.checklist_changed(
        "w1",
        &ChecklistChange {
            done: vec![2],
            start: Some(3),
            ..Default::default()
        },
        T0 + 4,
    );
    assert_eq!(statuses(&l, &t), ["completed", "completed", "in_progress"]);
    // The next-step box checks off the list.
    l.checklist_changed(
        "w1",
        &ChecklistChange {
            all_done: true,
            ..Default::default()
        },
        T0 + 5,
    );
    assert_eq!(statuses(&l, &t), ["completed"; 3]);
    // A new list replaces it.
    l.checklist_changed(
        "w1",
        &ChecklistChange {
            items: Some(vec![step("A new step", "in_progress")]),
            ..Default::default()
        },
        T0 + 6,
    );
    assert_eq!(statuses(&l, &t), ["in_progress"]);
    // An unknown window changes nothing.
    assert!(!l.checklist_changed("nope", &plan, T0 + 7));
}

#[test]
fn l9_terminal_tasks_add_update_delete() {
    use pocketpane_protocol::bridge::{ChecklistChange, ChecklistStep};
    let mut l = ledger();
    let t = l.window_seen(win("w1", "couchship", None), T0);
    for (id, text) in [
        ("1", "Write a.txt"),
        ("2", "Write b.txt"),
        ("3", "Write c.txt"),
    ] {
        l.checklist_changed(
            "w1",
            &ChecklistChange {
                add: Some(ChecklistStep {
                    id: Some(id.into()),
                    text: text.into(),
                    status: String::new(),
                }),
                ..Default::default()
            },
            T0 + 1,
        );
    }
    assert_eq!(statuses(&l, &t), ["pending"; 3]);
    let upd = |id: &str, status: &str| ChecklistChange {
        update: Some(ChecklistStep {
            id: Some(id.into()),
            text: String::new(),
            status: status.into(),
        }),
        ..Default::default()
    };
    l.checklist_changed("w1", &upd("1", "completed"), T0 + 2);
    l.checklist_changed("w1", &upd("2", "in_progress"), T0 + 3);
    assert_eq!(statuses(&l, &t), ["completed", "in_progress", "pending"]);
    l.checklist_changed("w1", &upd("3", "deleted"), T0 + 4);
    assert_eq!(statuses(&l, &t), ["completed", "in_progress"]);
    // Deleting every step leaves no list.
    l.checklist_changed("w1", &upd("1", "deleted"), T0 + 5);
    l.checklist_changed("w1", &upd("2", "deleted"), T0 + 6);
    assert!(l.task(&t).unwrap().checklist.is_none());
}

#[test]
fn l9_checklist_kept_to_100_steps() {
    use pocketpane_protocol::bridge::ChecklistChange;
    let items: Vec<_> = (0..120)
        .map(|i| step(&format!("Step {i}"), "pending"))
        .collect();
    let c = apply_checklist(
        None,
        &ChecklistChange {
            items: Some(items),
            ..Default::default()
        },
        T0,
    )
    .unwrap();
    assert_eq!(c.items.len(), CHECKLIST_MAX);
    assert_eq!(c.truncated, Some(true));
    // Empty words are left out; an unknown status is pending.
    let c = apply_checklist(
        None,
        &ChecklistChange {
            items: Some(vec![step("  ", "pending"), step("a", "weird")]),
            ..Default::default()
        },
        T0,
    )
    .unwrap();
    assert_eq!(
        (c.items.len(), c.items[0].status.as_str(), c.truncated),
        (1, "pending", None)
    );
}

/// The blue dot (`unseen`) and the pin are the ledger's own: a change only when they change, kept
/// through whatever its windows do, and all the dots go in one change.
#[test]
fn unseen_and_pinned_are_kept_and_all_seen_is_one_change() {
    let mut l = ledger();
    let a = l.window_seen(win("w1", "p", Some("a")), T0);
    let b = l.window_seen(win("w2", "p", Some("b")), T0);
    l.take_changes();
    let flags = |l: &Ledger, id: &str| {
        let t = l.task(id).unwrap();
        (t.unseen, t.pinned)
    };
    assert!(l.mark_unseen(&a) && l.mark_unseen(&b) && l.set_pinned(&a, true));
    assert_eq!(l.take_changes().len(), 3);
    // Already so: known, nothing to send.
    assert!(l.mark_unseen(&a) && l.set_pinned(&a, true));
    assert!(l.take_changes().is_empty());
    // Unknown task.
    assert!(!l.mark_unseen("t_nope") && !l.set_seen("t_nope") && !l.set_pinned("t_nope", true));
    assert!(l.take_changes().is_empty());
    // Whatever its window does, both stay.
    l.turn_started("w1", T0 + 1);
    l.turn_ended("w1", T0 + 2);
    l.window_stopped("w1", T0 + 3);
    assert_eq!(flags(&l, &a), (true, true));
    let p = patches(&mut l, PHONE_A);
    let last = serde_json::to_value(p.last().unwrap()).unwrap();
    assert_eq!(
        (
            &last["ops"][0]["item"]["unseen"],
            &last["ops"][0]["item"]["pinned"]
        ),
        (&serde_json::json!(true), &serde_json::json!(true)),
        "{last}"
    );
    // All seen: one change with both tasks; the pin stays.
    l.set_seen_all();
    let p = patches(&mut l, PHONE_A);
    assert_eq!(p.len(), 1);
    assert_eq!(p[0].ops.len(), 2);
    assert_eq!(
        (flags(&l, &a), flags(&l, &b)),
        ((false, true), (false, false))
    );
    l.set_seen_all();
    assert!(l.set_seen(&a));
    assert!(l.take_changes().is_empty(), "none left: nothing to send");
    assert!(l.set_pinned(&a, false));
    assert_eq!(l.take_changes().len(), 1);
    assert_eq!(flags(&l, &a), (false, false));
}

/// A turn cut off by an error (the sign-in ran out, 2026-12-13): the task says since when, also once
/// its window has gone and over a restart, until something of it starts work again.
#[test]
fn a_turn_cut_off_by_an_error_says_so_until_the_next_one() {
    let failed = |l: &Ledger, t: &str| l.task(t).unwrap().failed_at.clone();
    let mut l = ledger();
    let t = l.window_seen(win("w1", "couchship", Some("identity")), T0);
    l.turn_started("w1", T0 + 1000);
    l.turn_ended("w1", T0 + 2000);
    assert_eq!(failed(&l, &t), None, "ended by itself");
    l.turn_started("w1", T0 + 3000);
    l.turn_ended("w1", T0 + 4000);
    l.turn_failed("w1", T0 + 4000);
    assert_eq!(failed(&l, &t), Some(iso(T0 + 4000)));
    assert!(!l.task(&t).unwrap().busy);
    l.window_gone("w1", T0 + 5000);
    assert_eq!(failed(&l, &t), Some(iso(T0 + 4000)), "its window gone");
    let mut r = ledger();
    for task in l.snapshot().tasks {
        r.restore_task(task, T0 + 6000);
    }
    assert_eq!(failed(&r, &t), Some(iso(T0 + 4000)), "over a restart");
    // Carried on in another window of the same task.
    l.window_seen_in(&t, win("w2", "couchship", Some("identity")), T0 + 7000);
    l.turn_started("w2", T0 + 8000);
    assert_eq!(failed(&l, &t), None, "at work again");
    l.turn_ended("w2", T0 + 9000);
    assert_eq!(failed(&l, &t), None, "done since");
}
