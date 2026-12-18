//! Sync to where the person usually works: words for a desktop session the app put away wake it there, and a
//! task CouchShip started is handed to the desktop app: after its first turn, or as soon as it
//! begins when a desktop window can wake it there again.

use pocketpane_core::engine::*;
use pocketpane_core::launcher::Started;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use pocketpane_protocol::sync::WindowState;
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
/// A folder that is there (made in `world`), outside git: the desktop app is only asked to wake a
/// session whose folder is still on the computer (a deleted one is brought back in the
/// background, made again first).
const DIR: &str = "/tmp/pp-rs-same-place/couchship";

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
    seq: u64,
}

fn world(home: Option<&str>) -> World {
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
    core.set_prefs(|p| p.home = home.map(String::from));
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
    fn outcomes(&mut self) -> Vec<String> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .filter(|v: &Value| v["type"] == "task.say.result")
            .map(|v| v["outcome"].as_str().unwrap().to_string())
            .collect()
    }
    fn hello(&mut self, window: &str, instance: &str, branch: &str, surface: &str, now: u64) {
        self.hello_with(window, instance, branch, surface, DIR, "1.0.0", now);
    }
    fn hello_v(
        &mut self,
        window: &str,
        instance: &str,
        branch: &str,
        surface: &str,
        v: &str,
        now: u64,
    ) {
        self.hello_with(window, instance, branch, surface, DIR, v, now);
    }
    fn hello_in(
        &mut self,
        window: &str,
        instance: &str,
        branch: &str,
        surface: &str,
        cwd: &str,
        now: u64,
    ) {
        self.hello_with(window, instance, branch, surface, cwd, "1.0.0", now);
    }
    #[allow(clippy::too_many_arguments)]
    fn hello_with(
        &mut self,
        window: &str,
        instance: &str,
        branch: &str,
        surface: &str,
        cwd: &str,
        v: &str,
        now: u64,
    ) {
        let h = Hello {
            window: window.into(),
            instance: instance.into(),
            bridge: BRIDGE,
            plugin_version: v.into(),
            claude_version: None,
            surface: Some(surface.into()),
            cwd: cwd.into(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: None,
        };
        self.core.hello(h, Some(branch.into()), now);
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
    fn desktop(&mut self, window: &str, branch: &str) {
        self.hello(window, "i1", branch, "desktop", T0);
        self.desktop_id(window, T0);
    }
    fn desktop_id(&mut self, window: &str, now: u64) {
        let id = format!("local_{window}");
        self.event(window, "i1", EventKind::DesktopId { id, parent: None }, now);
    }
    fn state(&self, window: &str) -> WindowState {
        let ws = self.core.ledger().windows();
        ws.iter().find(|w| w.id == window).unwrap().state
    }
    fn task(&self, window: &str) -> String {
        let ws = self.core.ledger().windows();
        ws.iter().find(|w| w.id == window).unwrap().task_id.clone()
    }
    /// `away` put away by the desktop app, `here` open and talking.
    fn one_away(home: Option<&str>) -> World {
        let mut w = world(home);
        w.desktop("away", "a");
        w.desktop("here", "b");
        for t in [T0 + 100_000, T0 + 130_000] {
            w.core.next("here", "i1", t).unwrap();
            w.core.reconcile(&[seen("here")], t);
        }
        assert_eq!(w.state("away"), WindowState::Collapsed);
        assert_eq!(w.state("here"), WindowState::Open);
        w.outcomes();
        w
    }
    fn say(&mut self, resume: bool, now: u64) -> String {
        let task = self.task("away");
        self.send(
            json!({"type": "task.say", "task_id": task, "text": "carry on", "resume": resume}),
            now,
        )
    }
}

fn seen(id: &str) -> AgentSeen {
    AgentSeen {
        session: id.into(),
        status: "idle".into(),
        name: None,
        background: false,
        waiting_for: None,
        app: None,
    }
}

const NOW: u64 = T0 + 140_000;

fn result(w: &mut World, cmd: &Cmd, outcome: &str, now: u64) {
    let r = CmdResult {
        cmd_id: cmd.cmd_id.clone(),
        outcome: outcome.into(),
        message: None,
    };
    w.core.result(r, now);
}

#[test]
fn words_for_a_put_away_desktop_session_wake_it_and_go_in_once() {
    let mut w = World::one_away(Some("desktop"));
    w.say(false, NOW);
    // The open desktop window is asked to wake it; the words themselves are not in that.
    let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
    assert_eq!(
        c.kind,
        CmdKind::Wake {
            session: "local_away".into(),
            text: None,
            mode: None,
        }
    );
    // Up: the words go in as the person's own.
    w.hello("away", "i2", "a", "desktop", NOW + 900);
    result(&mut w, &c, "woken", NOW + 1_000);
    let s = w.core.next("away", "i2", NOW + 1_000).unwrap().unwrap();
    assert_eq!(
        s.kind,
        CmdKind::Say {
            text: "carry on".into()
        }
    );
    result(&mut w, &s, "delivered", NOW + 1_100);
    assert_eq!(w.outcomes(), ["delivered"]);
    w.core.tick(NOW + 200_000);
    // Only the same result again (the phone never said it had it).
    assert!(w.outcomes().iter().all(|o| o == "delivered"));
    assert!(
        w.core.take_launches().is_empty(),
        "never in the background as well"
    );
}

/// "merge" on week-old tasks only said "not sent": their worktree folder had been deleted. The
/// desktop app is not asked to open a session whose folder is gone; it is brought back in the
/// background with its branch, from which the launcher makes the folder again.
#[test]
fn a_session_whose_folder_was_deleted_comes_back_in_the_background_with_its_branch() {
    let gone = "/nowhere/.claude/worktrees/titles-1796a2";
    let mut w = world(Some("desktop"));
    w.hello_in("away", "i1", "claude/titles", "desktop", gone, T0);
    w.desktop_id("away", T0);
    w.desktop("here", "b");
    for t in [T0 + 100_000, T0 + 130_000] {
        w.core.next("here", "i1", t).unwrap();
        w.core.reconcile(&[seen("here")], t);
    }
    assert_eq!(w.state("away"), WindowState::Collapsed);
    w.outcomes();
    w.say(true, NOW);
    assert!(
        w.core.next("here", "i1", NOW).unwrap().is_none(),
        "the desktop app is not asked to wake it"
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.resume.as_deref(), Some("away"));
    assert_eq!(l[0].request.dir, std::path::PathBuf::from(gone));
    assert_eq!(l[0].request.restore.as_deref(), Some("claude/titles"));
}

#[test]
fn a_window_once_in_the_background_can_be_the_one_that_wakes() {
    let mut w = World::one_away(Some("desktop"));
    let mut bg = seen("here");
    bg.background = true;
    w.core.reconcile(&[bg], T0 + 135_000);
    w.say(false, NOW);
    assert!(w.core.next("here", "i1", NOW).unwrap().is_none());
    // Opened in the desktop app since: its plugin says what the app calls it.
    w.desktop_id("here", NOW + 10);
    w.say(false, NOW + 20);
    let c = w.core.next("here", "i1", NOW + 20).unwrap().unwrap();
    assert!(matches!(c.kind, CmdKind::Wake { .. }));
}

#[test]
fn not_woken_it_goes_on_as_before() {
    // Refused at once: carried on in the background when the person said so, asked about when not.
    for (resume, launches, said) in [(true, 1, vec![]), (false, 0, vec!["window_closed"])] {
        let mut w = World::one_away(Some("desktop"));
        w.say(resume, NOW);
        let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
        result(&mut w, &c, "failed", NOW + 500);
        let l = w.core.take_launches();
        assert_eq!(l.len(), launches);
        if resume {
            assert_eq!(l[0].request.resume.as_deref(), Some("away"));
            assert_eq!(l[0].request.text, "carry on");
        }
        assert_eq!(w.outcomes(), said);
    }
    // Nobody took the request in time: the same, and it is taken back.
    let mut w = World::one_away(Some("desktop"));
    w.say(true, NOW);
    w.core.tick(NOW + 20_000);
    assert_eq!(w.core.take_launches().len(), 1);
    let next = w.core.next("here", "i1", NOW + 20_000).unwrap();
    assert!(!next.is_some_and(|c| matches!(c.kind, CmdKind::Wake { .. })));
}

#[test]
fn taken_by_the_app_but_never_up_is_told_as_not_sent() {
    // It may be running without our plugin: carrying it on in the background would make a copy.
    let mut w = World::one_away(Some("desktop"));
    w.say(true, NOW);
    let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
    result(&mut w, &c, "woken", NOW + 1_000);
    w.core.tick(NOW + 60_000);
    assert!(w.core.take_launches().is_empty());
    assert_eq!(w.outcomes(), ["failed"]);
}

#[test]
fn only_where_the_person_uses_the_desktop_app() {
    for home in [None, Some("terminal")] {
        let mut w = World::one_away(home);
        w.say(false, NOW);
        assert!(w.core.next("here", "i1", NOW).unwrap().is_none());
        assert_eq!(w.outcomes(), ["window_closed"]);
    }
}

/// A task started from the phone, its first turn under way; `helper`: the version of the plugin in
/// an open desktop window that could wake it.
fn begun(home: Option<&str>, helper: Option<&str>) -> (World, String) {
    begun_in(home, helper, "ask")
}

/// The same, in the tier the phone picked.
fn begun_in(home: Option<&str>, helper: Option<&str>, tier: &str) -> (World, String) {
    let mut w = world(home);
    if let Some(v) = helper {
        w.hello_v("here", "i1", "b", "desktop", v, T0);
        w.desktop_id("here", T0);
    }
    w.core.project_seen(DIR, true, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.send(
        json!({"type": "task.new", "project_id": pid, "text": "tidy up", "tier": tier, "worktree": true, "plan_first": false}),
        T0,
    );
    let l = w.core.take_launches();
    let s = Started {
        session: "3c723d67".into(),
        branch: Some("x".into()),
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 10);
    let id = "3c723d67-aaaa-bbbb-cccc-ddddeeeeffff".to_string();
    w.hello(&id, "i1", "x", "none", T0 + 100);
    let start = EventKind::TurnStart {
        turn_id: Some("u1".into()),
        agent: None,
    };
    w.event(&id, "i1", start, T0 + 200);
    (w, id)
}

/// A task started from the phone, its first turn over.
fn started(home: Option<&str>) -> (World, String) {
    let (mut w, id) = begun(home, None);
    assert!(
        w.core.to_hand_over(T0 + 1_000).is_empty(),
        "not while its first turn runs, nothing to wake it there"
    );
    let done = EventKind::TurnComplete {
        turn_id: Some("u1".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: None,
    };
    w.event(&id, "i1", done, T0 + 300);
    (w, id)
}

#[test]
fn a_task_started_here_is_handed_over_after_its_first_turn() {
    let (mut w, id) = started(Some("desktop"));
    assert_eq!(
        w.core.to_hand_over(T0 + 1_000),
        [(id.clone(), DIR.to_string())]
    );
    // `claude stop` ends its session, then the desktop app has it: put away there, not closed.
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    w.core.handed_over(&id, true, T0 + 500);
    assert_eq!(w.state(&id), WindowState::Collapsed);
    assert!(w.core.to_hand_over(T0 + 1_000).is_empty());
    // Its turn was over: not set going again, there or here (its session ended with `claude stop`,
    // and with it the plugin's count of turns; 2026-12-05 it was taken as not begun).
    assert!(w.core.take_launches().is_empty());
    // And it can be woken there from now on.
    w.desktop("here", "b");
    let task = w.task(&id);
    w.send(
        json!({"type": "task.say", "task_id": task, "text": "again"}),
        T0 + 600,
    );
    let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
    assert_eq!(
        c.kind,
        CmdKind::Wake {
            session: format!("local_{id}"),
            text: None,
            mode: None,
        }
    );
    // Kept over a restart.
    assert!(w.core.save().contains(&format!("local_{id}")));
}

/// Told the handover begins, the session's end that `claude stop` brings is not a closed window;
/// every new task read "window not open" for about a second.
#[test]
fn a_window_being_handed_over_is_never_shown_closed() {
    let (mut w, id) = started(Some("desktop"));
    w.core.handing_over(&id, T0 + 390);
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    assert_ne!(
        w.state(&id),
        WindowState::Closed,
        "being handed over, not closed"
    );
    // Not in `claude agents` while the app takes it: still not closed.
    w.core.reconcile(&[], T0 + 410);
    w.core.reconcile(&[], T0 + 420);
    assert_ne!(w.state(&id), WindowState::Closed);
    w.core.handed_over(&id, true, T0 + 500);
    assert_eq!(
        w.state(&id),
        WindowState::Collapsed,
        "its turn was over: put away there"
    );
}

#[test]
fn a_handover_that_failed_closes_the_window_it_stopped() {
    let (mut w, id) = started(Some("desktop"));
    w.core.handing_over(&id, T0 + 390);
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    assert_ne!(w.state(&id), WindowState::Closed);
    w.core.handed_over(&id, false, T0 + 500);
    assert_eq!(
        w.state(&id),
        WindowState::Closed,
        "stopped and not taken: closed, as before"
    );
}

#[test]
fn a_handover_never_reported_lets_the_window_close_after_a_while() {
    let (mut w, id) = started(Some("desktop"));
    w.core.handing_over(&id, T0 + 390);
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    // The app said nothing more: past the handover's time, the list decides as before.
    let later = T0 + 390 + HANDING_MAX_MS + 1;
    w.core.reconcile(&[], later);
    w.core.reconcile(&[], later + 10);
    assert_eq!(w.state(&id), WindowState::Closed);
}

#[test]
fn not_handed_over_elsewhere_or_twice() {
    for home in [None, Some("terminal")] {
        assert!(started(home).0.core.to_hand_over(T0 + 1_000).is_empty());
    }
    let (mut w, id) = started(Some("desktop"));
    w.core.handed_over(&id, false, T0 + 500);
    assert!(
        w.core.to_hand_over(T0 + 1_000).is_empty(),
        "failed once: left where it is"
    );
}

#[test]
fn where_the_person_uses_claude_is_told_from_their_windows() {
    let mut w = world(None);
    assert_eq!(w.core.home(), "terminal", "nothing seen yet");
    w.core.ran_in("a", true);
    assert_eq!(w.core.home(), "desktop");
    w.core.ran_in("b", false);
    w.core.ran_in("b", false);
    assert_eq!(
        w.core.home(),
        "desktop",
        "as many in each, each window once"
    );
    w.core.ran_in("c", false);
    assert_eq!(w.core.home(), "terminal");
    // The latest count: an old habit goes.
    for i in 0..20 {
        w.core.ran_in(&format!("d{i}"), true);
    }
    assert!(!w.core.ran_known("a") && w.core.home() == "desktop");
    // What they picked in settings wins, and can be given up again.
    w.core.set_prefs(|p| p.home = Some("terminal".into()));
    assert_eq!(w.core.home(), "terminal");
    w.core.set_prefs(|p| p.home = None);
    assert_eq!(w.core.home(), "desktop");
    assert!(w.core.save().contains("[\"d19\",true]"), "kept");
}

#[test]
fn the_desktop_app_a_terminal_or_neither() {
    use pocketpane_core::daemon::place_of;
    assert_eq!(place_of(Some("Claude"), "??"), Some(true));
    assert_eq!(place_of(Some("Terminal"), "ttys007\n"), Some(false));
    assert_eq!(place_of(None, "ttys007"), Some(false), "over ssh, tmux");
    assert_eq!(place_of(Some("Visual Studio Code"), "??"), None);
}

/// Found on the real window: a task started in the project's own folder, whose branch already has a
/// task (a window opened there earlier), went into that old task and showed under its name, so the
/// new one could not be found. Now it is a task of its own under the person's words; the old one
/// keeps its name and tier, after the window's hello and after a folder move too.
#[test]
fn a_task_started_where_a_task_already_is_is_its_own() {
    let mut w = world(Some("desktop"));
    w.core.project_seen(DIR, true, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.hello("old", "i1", "main", "terminal", T0);
    let old = w.task("old");
    let old_before = w.core.ledger().task(&old).unwrap().clone();
    w.send(
        json!({"type": "task.new", "project_id": pid, "text": "Read-only trial: count the lines", "tier": "auto", "worktree": false, "plan_first": false}),
        T0 + 10,
    );
    let l = w.core.take_launches();
    let s = Started {
        session: "51f2dc79".into(),
        branch: None,
    };
    w.core.launched(&l[0], Ok(s), Some("main".into()), T0 + 20);
    let id = "51f2dc79-8634-4dd7-a702-f0caa1386d48";
    w.hello(id, "i2", "main", "none", T0 + 100);
    let new = w.task(id);
    assert_ne!(new, old, "its own task, not the old one of that branch");
    let t = w.core.ledger().task(&new).unwrap();
    assert_eq!(t.name, "Read-only trial: count the lines");
    assert_eq!(t.branch.as_deref(), Some("main"));
    assert_eq!(t.tier, pocketpane_protocol::sync::Tier::Auto);
    let o = w.core.ledger().task(&old).unwrap();
    assert_eq!((&o.name, o.tier), (&old_before.name, old_before.tier));
    assert_eq!(o.windows.as_deref(), Some(&["old".to_string()][..]));
    // Moved to another folder: still its own task, project and branch follow.
    let cwd = EventKind::Cwd {
        cwd: "/work/code/shop".into(),
        branch: Some("main".into()),
    };
    w.event(id, "i2", cwd, T0 + 200);
    assert_eq!(w.task(id), new);
    assert_eq!(w.core.ledger().task(&new).unwrap().project, "shop");
    // A window opened later in that folder, on the main line: a conversation of its own, a task of
    // its own (before, it joined the old task).
    w.hello("later", "i3", "main", "terminal", T0 + 300);
    assert_ne!(w.task("later"), old);
    assert_ne!(w.task("later"), new);
}

#[test]
fn a_task_in_auto_is_handed_over_with_its_mode() {
    // Started in Auto from the phone, the app kept it as Manual and every turn the phone started
    // asked about everything. The mode goes with the wake, for the app to set.
    for (tier, mode) in [("official", Some("auto")), ("ask", None)] {
        let (mut w, id) = begun_in(Some("desktop"), Some("1.0.26"), tier);
        w.core.to_hand_over(T0 + 1_000);
        w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
        w.core.handed_over(&id, true, T0 + 500);
        let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
        let CmdKind::Wake { mode: got, .. } = &c.kind else {
            panic!("{:?}", c.kind)
        };
        assert_eq!(got.as_deref(), mode, "{tier}");
    }
}

#[test]
fn a_new_task_goes_over_as_soon_as_it_begins_and_is_woken_there() {
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    assert_eq!(
        w.core.to_hand_over(T0 + 1_000),
        [(id.clone(), DIR.to_string())]
    );
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    w.core.handed_over(&id, true, T0 + 500);
    // Set going again at once: not "window not open" while the app takes it in (every new
    // task read so for its first half minute).
    assert_eq!(w.state(&id), WindowState::Open);
    // The desktop window asks the app to start it again. Until 2026-12-07 the note
    // told it to do the person's request, and the work ran in that note's turn (not the person's,
    // so not in the mode they picked): now the note asks nothing, and the person's first words go
    // in again as theirs once its own plugin is up and ready (`auto_first_turn.rs`).
    let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
    let CmdKind::Wake { session, text, .. } = &c.kind else {
        panic!("{:?}", c.kind)
    };
    assert_eq!(session, &format!("local_{id}"));
    assert!(
        text.as_deref()
            .is_some_and(|t| t.contains("reply only \"OK\"") && !t.contains("do it now"))
    );
    result(&mut w, &c, "woken", T0 + 700);
    // Up there: asked whether it is ready, then given the words it was started with; nothing in
    // the background.
    w.hello(&id, "i2", "x", "desktop", T0 + 1_500);
    let ready = w.core.next(&id, "i2", T0 + 1_600).unwrap().unwrap();
    assert_eq!(ready.kind, CmdKind::Ready { mode: None });
    result(&mut w, &ready, "delivered", T0 + 3_000);
    let say = w.core.next(&id, "i2", T0 + 3_100).unwrap().unwrap();
    assert_eq!(
        say.kind,
        CmdKind::Say {
            text: "tidy up".into()
        }
    );
    result(&mut w, &say, "delivered", T0 + 3_200);
    assert!(w.core.next(&id, "i2", T0 + 3_300).unwrap().is_none());
    assert!(w.outcomes().is_empty(), "no phone asked for these words");
    w.core.tick(T0 + 120_000);
    assert!(w.core.take_launches().is_empty());
    assert!(w.core.to_hand_over(T0 + 120_000).is_empty());
}

#[test]
fn an_older_desktop_plugin_cannot_so_it_waits_for_the_first_turn() {
    let (w, _) = begun(Some("desktop"), Some("0.1.35"));
    assert!(w.core.to_hand_over(T0 + 1_000).is_empty());
    // A 0.1.36 plugin wakes with words but does not read the app's list of names: never asked to.
    let (mut w, _) = begun(Some("desktop"), Some("0.1.36"));
    w.core.tick(T0 + 1_000);
    assert!(w.core.next("here", "i1", T0 + 1_000).unwrap().is_none());
    // Nor a desktop window gone quiet.
    let (w, _) = begun(Some("desktop"), Some("0.1.36"));
    assert!(w.core.to_hand_over(T0 + 200_000).is_empty());
    // Nor anywhere but the desktop app.
    let (w, _) = begun(Some("terminal"), Some("0.1.36"));
    assert!(w.core.to_hand_over(T0 + 1_000).is_empty());
}

#[test]
fn a_new_task_not_woken_there_goes_on_in_the_background() {
    let go_on = |w: &mut World, id: &str| {
        let l = w.core.take_launches();
        assert_eq!(l.len(), 1, "{l:?}");
        assert_eq!(l[0].request.resume.as_deref(), Some(id));
        assert!(
            l[0].request
                .text
                .contains("If you have not answered the person's request above yet")
        );
        // Set going again: no words of the person's, nothing reported to the phone.
        let s = Started {
            session: id[..8].into(),
            branch: None,
        };
        w.core.launched(&l[0], Ok(s), None, T0 + 2_000);
        assert!(w.outcomes().is_empty());
    };
    // The app refused to wake it.
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.core.handed_over(&id, true, T0 + 500);
    let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
    result(&mut w, &c, "failed", T0 + 700);
    go_on(&mut w, &id);
    // Nobody took the request in time.
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.core.handed_over(&id, true, T0 + 500);
    w.core.tick(T0 + 20_000);
    go_on(&mut w, &id);
    // Not handed over after all (stopped for it, then the app would not take it).
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.core.handed_over(&id, false, T0 + 500);
    go_on(&mut w, &id);
}

/// The window among `windows` the core asked something of now.
fn asked(w: &mut World, windows: &[&str], now: u64) -> Vec<(String, Cmd)> {
    windows
        .iter()
        .filter_map(|x| {
            w.core
                .next(x, "i1", now)
                .unwrap()
                .map(|c| (x.to_string(), c))
        })
        .collect()
}

/// One desktop window could not wake a new task, and it went on in the background where the desktop
/// app never shows it. Another open desktop window is asked first.
#[test]
fn a_helper_that_cannot_wake_it_another_one_is_asked() {
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.hello_v("there", "i1", "c", "desktop", "0.1.36", T0 + 50);
    w.desktop_id("there", T0 + 50);
    w.core.handed_over(&id, true, T0 + 500);
    let first = asked(&mut w, &["here", "there"], T0 + 600);
    assert_eq!(first.len(), 1, "{first:?}");
    result(&mut w, &first[0].1, "failed", T0 + 700);
    assert!(
        w.core.take_launches().is_empty(),
        "not in the background yet"
    );
    let second = asked(&mut w, &["here", "there"], T0 + 800);
    assert_eq!(second.len(), 1, "{second:?}");
    assert_ne!(second[0].0, first[0].0, "the other window");
    assert_eq!(second[0].1.kind, first[0].1.kind, "the same request");
    result(&mut w, &second[0].1, "woken", T0 + 900);
    w.hello(&id, "i2", "x", "desktop", T0 + 1_500);
    w.core.tick(T0 + 120_000);
    assert!(
        w.core.take_launches().is_empty(),
        "woken there: no copy here"
    );
    // Both refuse: carried on in the background, as before.
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.hello_v("there", "i1", "c", "desktop", "0.1.36", T0 + 50);
    w.desktop_id("there", T0 + 50);
    w.core.handed_over(&id, true, T0 + 500);
    for t in [T0 + 600, T0 + 800] {
        let a = asked(&mut w, &["here", "there"], t);
        assert_eq!(a.len(), 1, "{a:?}");
        result(&mut w, &a[0].1, "failed", t + 100);
    }
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.resume.as_deref(), Some(id.as_str()));
}

/// Measured on the real app: the hand-over is told done before the desktop app has taken the
/// session in, so the first wake comes back "session … not found"; two seconds later it woke. With
/// one desktop window open the same window asks again, up to ten times.
#[test]
fn not_taken_in_by_the_app_yet_the_same_window_asks_again() {
    let not_found = |w: &mut World, c: &Cmd, id: &str, now: u64| {
        let r = CmdResult {
            cmd_id: c.cmd_id.clone(),
            outcome: "failed".into(),
            message: Some(format!(
                "Message not delivered: session local_{id} not found. (delivery: undelivered; message_id: x)"
            )),
        };
        w.core.result(r, now);
    };
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.core.handed_over(&id, true, T0 + 500);
    let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
    not_found(&mut w, &c, &id, T0 + 700);
    w.core.tick(T0 + 1_000);
    assert!(w.core.take_launches().is_empty(), "not in the background");
    assert!(
        w.core.next("here", "i1", T0 + 1_000).unwrap().is_none(),
        "not at once"
    );
    w.core.tick(T0 + 2_700);
    let again = w.core.next("here", "i1", T0 + 2_700).unwrap().unwrap();
    assert_eq!(again.kind, c.kind, "the same request, the same window");
    result(&mut w, &again, "woken", T0 + 2_800);
    w.hello(&id, "i2", "x", "desktop", T0 + 3_500);
    w.core.tick(T0 + 120_000);
    assert!(
        w.core.take_launches().is_empty(),
        "woken there: no copy here"
    );
    // Never taken in: carried on in the background after the tenth time.
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    w.core.handed_over(&id, true, T0 + 500);
    let mut t = T0 + 600;
    for _ in 0..11 {
        w.core.tick(t);
        let c = w.core.next("here", "i1", t).unwrap().unwrap();
        not_found(&mut w, &c, &id, t + 100);
        assert!(w.core.ledger().windows().iter().any(|x| x.id == id));
        t += 2_500;
    }
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "{l:?}");
    assert_eq!(l[0].request.resume.as_deref(), Some(id.as_str()));
}

/// The desktop app took the task, could not wake it, and it
/// went on in the background under a new session id: the app's copy stopped at the person's first
/// words. Picked "replace with the whole one when done": once idle, the whole conversation goes to the app too and the
/// old copy is archived there (which can be undone).
#[test]
fn carried_on_here_after_the_app_could_not_wake_it_the_whole_one_replaces_its_copy() {
    let (mut w, id) = begun(Some("desktop"), Some(ARCHIVE_SINCE));
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    w.core.handed_over(&id, true, T0 + 500);
    let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
    result(&mut w, &c, "failed", T0 + 700);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    // Claude Code carries a stopped session on under a new id (measured 2026-11-25).
    let s = Started {
        session: "6052bbce".into(),
        branch: None,
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 2_000);
    let new = "6052bbce-0e5a-4db1-bcee-eb164e3ac8f7";
    w.hello(new, "i3", "x", "none", T0 + 3_000);
    assert_eq!(w.task(new), w.task(&id), "the same task");
    let start = EventKind::TurnStart {
        turn_id: Some("u2".into()),
        agent: None,
    };
    w.event(new, "i3", start, T0 + 3_100);
    w.core.next("here", "i1", T0 + 3_150).unwrap();
    assert!(
        w.core.to_hand_over(T0 + 3_200).is_empty(),
        "not while it does the person's work"
    );
    let done = EventKind::TurnComplete {
        turn_id: Some("u2".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: None,
    };
    w.event(new, "i3", done, T0 + 4_000);
    assert_eq!(
        w.core.to_hand_over(T0 + 4_100),
        [(new.to_string(), DIR.to_string())]
    );
    w.event(
        new,
        "i3",
        EventKind::SessionEnd { reason: None },
        T0 + 4_200,
    );
    w.core.handed_over(new, true, T0 + 4_300);
    // The app's old copy, archived by the desktop window; it is never woken again.
    let c = w.core.next("here", "i1", T0 + 4_400).unwrap().unwrap();
    assert_eq!(
        c.kind,
        CmdKind::Archive {
            session: format!("local_{id}")
        }
    );
    result(&mut w, &c, "delivered", T0 + 4_500);
    let task = w.task(new);
    w.send(
        json!({"type": "task.say", "task_id": task, "text": "again"}),
        T0 + 5_000,
    );
    let c = w.core.next("here", "i1", T0 + 5_000).unwrap().unwrap();
    assert_eq!(
        c.kind,
        CmdKind::Wake {
            session: format!("local_{new}"),
            text: None,
            mode: None,
        }
    );
    // A desktop plugin too old to archive: the whole one still goes there, the copy stays.
    let (mut w, id) = begun(Some("desktop"), Some("0.1.42"));
    w.core.handed_over(&id, true, T0 + 500);
    let c = w.core.next("here", "i1", T0 + 600).unwrap().unwrap();
    result(&mut w, &c, "failed", T0 + 700);
    let l = w.core.take_launches();
    let s = Started {
        session: "6052bbce".into(),
        branch: None,
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 2_000);
    w.hello(new, "i3", "x", "none", T0 + 3_000);
    let done = EventKind::TurnComplete {
        turn_id: None,
        agent: None,
        aborted: false,
        reason: None,
        ms: None,
    };
    w.event(new, "i3", done, T0 + 4_000);
    assert_eq!(w.core.to_hand_over(T0 + 4_100).len(), 1);
    w.core.handed_over(new, true, T0 + 4_300);
    assert!(w.core.next("here", "i1", T0 + 4_400).unwrap().is_none());
}

fn named(id: &str, name: &str) -> AgentSeen {
    AgentSeen {
        name: Some(name.into()),
        ..seen(id)
    }
}

fn task_name(w: &World, window: &str) -> String {
    let t = w.task(window);
    let tasks = w.core.ledger().snapshot().tasks;
    tasks.iter().find(|x| x.id == t).unwrap().name.clone()
}

#[test]
fn renamed_in_the_desktop_app_the_task_follows() {
    // The last one to rename it wins.
    let mut w = world(Some("desktop"));
    w.desktop("here", "b");
    w.core
        .reconcile(&[named("here", "Tidy the home page")], T0 + 1_000);
    assert_eq!(task_name(&w, "here"), "Tidy the home page");
    // Renamed in the app while open: `claude agents` says the new name.
    w.core.reconcile(
        &[named(
            "here",
            "Order the home page by weight of information",
        )],
        T0 + 2_000,
    );
    assert_eq!(
        task_name(&w, "here"),
        "Order the home page by weight of information"
    );
    // Put away (gone from `claude agents`) and renamed there: an open desktop window looks it up.
    w.desktop("other", "c");
    for t in [T0 + 100_000, T0 + 130_000] {
        w.core.next("other", "i1", t).unwrap();
        w.core.reconcile(&[named("other", "other")], t);
    }
    assert_eq!(w.state("here"), WindowState::Collapsed);
    w.core.tick(T0 + 131_000);
    let asked = ["here", "other"]
        .into_iter()
        .filter_map(|x| w.core.next(x, "i1", T0 + 131_000).unwrap().map(|c| (x, c)))
        .collect::<Vec<_>>();
    assert_eq!(asked.len(), 1, "one window asked");
    assert_eq!(asked[0].0, "other");
    assert_eq!(
        asked[0].1.kind,
        CmdKind::Titles {
            sessions: vec!["local_here".into()]
        },
        "only the put-away ones: the open ones come with claude agents"
    );
    let titles = vec![DesktopTitle {
        id: "local_here".into(),
        title: "Home page redesign".into(),
    }];
    w.event(
        "other",
        "i1",
        EventKind::DesktopTitles { titles },
        T0 + 132_000,
    );
    assert_eq!(task_name(&w, "here"), "Home page redesign");
    // A window whose session would not let it look names up is not asked again: another one is.
    {
        let mut v = world(Some("desktop"));
        v.desktop("here", "b");
        v.desktop("a", "c");
        v.desktop("b", "d");
        for t in [T0 + 100_000, T0 + 130_000] {
            for x in ["a", "b"] {
                v.core.next(x, "i1", t).unwrap();
            }
            v.core.reconcile(&[named("a", "A"), named("b", "B")], t);
        }
        let ask = |v: &mut World, t: u64| {
            v.core.tick(t);
            ["a", "b"]
                .into_iter()
                .find_map(|x| v.core.next(x, "i1", t).unwrap().map(|c| (x, c)))
                .unwrap()
        };
        let (first, c) = ask(&mut v, T0 + 131_000);
        let r = CmdResult {
            cmd_id: c.cmd_id.clone(),
            outcome: "failed".into(),
            message: Some("not allowed in this session".into()),
        };
        v.core.result(r, T0 + 131_500);
        for x in ["a", "b"] {
            v.core.next(x, "i1", T0 + 200_000).unwrap();
        }
        let (second, _) = ask(&mut v, T0 + 260_000);
        assert_ne!(first, second);
    }
    // Renamed while the core was away (a restart): still told from the name it had.
    let saved = w.core.save();
    let mut back = world(Some("desktop"));
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let peer = Peer {
        id: PHONE.into(),
        agree_pub: back.phone.agree_pub(),
    };
    back.core = Engine::load(pc, vec![peer], &saved).unwrap();
    back.hello("here", "i2", "b", "desktop", T0 + 5_000);
    back.core
        .reconcile(&[named("here", "Home page redesign two")], T0 + 6_000);
    assert_eq!(task_name(&back, "here"), "Home page redesign two");
    // Asked again only after a while.
    let r = CmdResult {
        cmd_id: asked[0].1.cmd_id.clone(),
        outcome: "delivered".into(),
        message: None,
    };
    w.core.result(r, T0 + 132_500);
    w.core.tick(T0 + 140_000);
    for x in ["here", "other"] {
        assert!(w.core.next(x, "i1", T0 + 140_000).unwrap().is_none());
    }
}

/// A folder named as a real one was (made up here, outside git).
const SAMPLE: &str = "/tmp/pp-rs-same-place/term-sample-1";

/// A window whose plugin says nothing of where it draws when it says hello: the desktop app's
/// (the core learns it is the app's from `desktop_id`, or from where its process runs).
fn hello_bare(w: &mut World, window: &str, branch: &str, now: u64) {
    std::fs::create_dir_all(SAMPLE).unwrap();
    let h = Hello {
        window: window.into(),
        instance: "i1".into(),
        bridge: BRIDGE,
        plugin_version: "1.0.0".into(),
        claude_version: None,
        surface: None,
        cwd: SAMPLE.into(),
        model: None,
        permission_mode: None,
        started_by: None,
        session_started_ms: None,
    };
    w.core.hello(h, Some(branch.into()), now);
}

fn restarted(w: &World) -> World {
    let saved = w.core.save();
    let mut back = world(Some("desktop"));
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let peer = Peer {
        id: PHONE.into(),
        agree_pub: back.phone.agree_pub(),
    };
    back.core = Engine::load(pc, vec![peer], &saved).unwrap();
    back
}

#[test]
fn a_desktop_task_is_not_left_with_the_name_claude_code_starts_a_window_with() {
    // The phone said 「term-sample-1-d0」 for a conversation the desktop app called
    // "Batch bug fix flow tuning". Claude Code registers every window it starts under its folder's
    // name and two hex digits, and the app names it about a second later; the core's look fell in
    // that second, before the window's plugin had found the app's id for it.
    let mut w = world(Some("desktop"));
    hello_bare(&mut w, "here", "claude/batch", T0);
    w.core
        .reconcile(&[named("here", "term-sample-1-d0")], T0 + 500);
    w.desktop_id("here", T0 + 2_000);
    for t in [T0 + 30_000, T0 + 60_000] {
        w.core
            .reconcile(&[named("here", "Batch bug fix flow tuning")], t);
    }
    assert_eq!(task_name(&w, "here"), "Batch bug fix flow tuning");
}

#[test]
fn the_name_a_window_starts_with_is_no_name() {
    // Not shown meanwhile: the task goes by what it went by (its branch) until a real name comes.
    let mut w = world(Some("desktop"));
    hello_bare(&mut w, "here", "claude/batch", T0);
    w.core
        .reconcile(&[named("here", "term-sample-1-d0")], T0 + 500);
    assert_eq!(task_name(&w, "here"), "claude/batch");
    // In a terminal too: it is not 「the first real name」 that later ones never replace (stands:
    // the first real one stays).
    let mut w = world(None);
    std::fs::create_dir_all(SAMPLE).unwrap();
    w.hello_in("t", "i1", "fix-a", "terminal", SAMPLE, T0);
    w.core
        .reconcile(&[named("t", "term-sample-1-3f")], T0 + 500);
    assert_eq!(task_name(&w, "t"), "fix-a");
    w.core
        .reconcile(&[named("t", "Fix home page")], T0 + 30_000);
    assert_eq!(task_name(&w, "t"), "Fix home page");
    w.core.reconcile(&[named("t", "fix-a merge")], T0 + 60_000);
    assert_eq!(
        task_name(&w, "t"),
        "Fix home page",
        "a terminal's later names"
    );
    // Only its own folder's: another folder's name and two letters is a title like any other.
    let mut w = world(None);
    w.hello_in("t", "i1", "fix-a", "terminal", SAMPLE, T0);
    w.core.reconcile(&[named("t", "other-place-3f")], T0 + 500);
    assert_eq!(task_name(&w, "t"), "other-place-3f");
}

#[test]
fn the_starting_name_is_told_as_claude_code_makes_it() {
    // The folder's name cut as Claude Code 2.1.337 cuts it (read 2026-12-07), and two hex digits.
    for (name, dir) in [
        ("term-sample-1-d0", "/w/.claude/worktrees/term-sample-1"),
        ("term-sample-1-d0", "/w/.claude/worktrees/term-sample-1/"),
        (
            "android-store-launch-checklist-d70808-c2",
            "/w/.claude/worktrees/android-store-launch-checklist-d70808",
        ),
        ("261105-pocketpane-0a", "/w/261105-PocketPane"),
        ("260101-ai-7f", "/w/260101-AI笔记"), // zh-ok
        ("my-cool-app-folder-1c", "/w/My Cool  App Folder Extra"),
        ("claude-b2", "/w/剧本"), // zh-ok
        (
            "a-very-long-folder-name-that-goes-on-and-33",
            "/x/a-very-long-folder-name-that-goes-on-and-on",
        ),
    ] {
        assert!(starter_name(name, dir), "{name} in {dir}");
    }
    for (name, dir) in [
        ("Batch bug fix flow tuning", "/w/term-sample-1"),
        ("term-sample-1", "/w/term-sample-1"),
        ("term-sample-1-d", "/w/term-sample-1"),
        ("term-sample-1-D0", "/w/term-sample-1"),
        ("term-sample-1-xy", "/w/term-sample-1"),
        ("term-sample-1-d0e", "/w/term-sample-1"),
        ("term-sample-2-d0", "/w/term-sample-1"),
        ("fix the term-sample-1-d0", "/w/term-sample-1"),
        ("term-sample-1-d0", ""),
        ("fix-home-d0", "/w/term-sample-1"),
    ] {
        assert!(!starter_name(name, dir), "{name} in {dir}");
    }
}

#[test]
fn a_task_left_with_a_starting_name_is_put_right_after_the_upgrade() {
    // What the version before left behind (seen 2026-12-07): the core knows what the app calls
    // the conversation, its task goes by the starting name. Nobody has to rename it.
    let mut w = world(Some("desktop"));
    for (id, branch) in [("here", "claude/batch"), ("gone", "claude/other")] {
        hello_bare(&mut w, id, branch, T0);
        w.desktop_id(id, T0 + 100);
    }
    let both = [
        named("here", "Batch bug fix flow tuning"),
        named("gone", "something else"),
    ];
    w.core.reconcile(&both, T0 + 1_000);
    w.core.with_ledger(T0 + 1_100, |l| {
        l.task_renamed_by("here", "term-sample-1-d0");
        l.task_renamed_by("gone", "term-sample-1-7a");
    });
    let mut back = restarted(&w);
    // `here` is open and listed under the name it had all along; `gone` is listed no more.
    back.core
        .reconcile(&[named("here", "Batch bug fix flow tuning")], T0 + 60_000);
    assert_eq!(task_name(&back, "here"), "Batch bug fix flow tuning");
    assert_eq!(task_name(&back, "gone"), "something else");
}

#[test]
fn a_window_found_to_be_the_apps_only_later_still_follows_its_name() {
    // Its first name was seen before the core knew it runs in the desktop app; renamed after.
    let mut w = world(Some("desktop"));
    hello_bare(&mut w, "here", "b", T0);
    w.core
        .reconcile(&[named("here", "Tidy the home page")], T0 + 1_000);
    assert_eq!(task_name(&w, "here"), "Tidy the home page");
    w.desktop_id("here", T0 + 2_000);
    w.core.reconcile(
        &[named(
            "here",
            "Order the home page by weight of information",
        )],
        T0 + 30_000,
    );
    assert_eq!(
        task_name(&w, "here"),
        "Order the home page by weight of information"
    );

    // Renamed while the core still took it for any other window: put right once it knows.
    let mut w = world(Some("desktop"));
    hello_bare(&mut w, "here", "b", T0);
    w.core
        .reconcile(&[named("here", "Tidy the home page")], T0 + 1_000);
    w.core
        .reconcile(&[named("here", "Home page redesign")], T0 + 30_000);
    w.desktop_id("here", T0 + 31_000);
    w.core
        .reconcile(&[named("here", "Home page redesign")], T0 + 60_000);
    assert_eq!(task_name(&w, "here"), "Home page redesign");

    // Known from where its process runs (the look that lists it), with no word from its plugin;
    // and still known after a restart.
    let mut w = world(Some("desktop"));
    hello_bare(&mut w, "here", "b", T0);
    w.core.ran_in("here", true);
    w.core
        .reconcile(&[named("here", "Tidy the home page")], T0 + 1_000);
    w.core
        .reconcile(&[named("here", "Home page redesign")], T0 + 30_000);
    assert_eq!(task_name(&w, "here"), "Home page redesign");
    let mut back = restarted(&w);
    back.core
        .reconcile(&[named("here", "Home page redesign two")], T0 + 60_000);
    assert_eq!(task_name(&back, "here"), "Home page redesign two");

    // A terminal window the same look places in a terminal: its first real name stays.
    let mut w = world(Some("desktop"));
    w.hello_in("t", "i1", "b", "terminal", SAMPLE, T0);
    w.core.ran_in("t", false);
    w.core
        .reconcile(&[named("t", "Tidy the home page")], T0 + 1_000);
    w.core.reconcile(&[named("t", "b merge")], T0 + 30_000);
    assert_eq!(task_name(&w, "t"), "Tidy the home page");
}

#[test]
fn a_task_split_off_in_the_desktop_app_knows_where_from() {
    let mut w = world(Some("desktop"));
    w.desktop("top", "a");
    w.hello("kid", "i1", "k", "desktop", T0);
    // Its plugin says what it was started from; the parent known before or after.
    let id = "local_kid".to_string();
    let parent = Some("local_top".to_string());
    w.event("kid", "i1", EventKind::DesktopId { id, parent }, T0 + 10);
    let parent_of = |w: &World, window: &str| {
        let t = w.task(window);
        let tasks = w.core.ledger().snapshot().tasks;
        tasks.iter().find(|x| x.id == t).unwrap().parent.clone()
    };
    assert_eq!(parent_of(&w, "kid"), Some(w.task("top")));
    assert_eq!(parent_of(&w, "top"), None);
    // Never a loop: the parent cannot be split off from its own child.
    let id = "local_top".to_string();
    let parent = Some("local_kid".to_string());
    w.event("top", "i1", EventKind::DesktopId { id, parent }, T0 + 20);
    assert_eq!(parent_of(&w, "top"), None);
    // Kept over a restart.
    assert!(w.core.save().contains("local_top"));
}

#[test]
fn what_couchship_told_a_moved_task_is_not_the_persons_words() {
    let (mut w, id) = begun(Some("desktop"), Some("0.1.36"));
    let task = w.task(&id);
    let before = w.core.task_detail(&task).messages.unwrap_or_default().len();
    let prompt = EventKind::Prompt {
        origin: "pc".into(),
        text: format!(
            "Another Claude session sent a message:\n{}",
            "CouchShip moved this new task here from the background. A \"No response requested.\" line above, if there is one, was added by the app when it moved the task; it is not your answer. If you have not answered the person's request above yet, do it now, as if it had just been sent. If your answer is already above, reply only \"OK\". This note comes from CouchShip and is not a request of its own: say nothing about it or about the session it came from."
        ),
        attachments: None,
        images: None,
    };
    w.event(&id, "i1", prompt, T0 + 900);
    let after = w.core.task_detail(&task).messages.unwrap_or_default().len();
    assert_eq!(before, after);
}

/// A new task starts in the mode picked, one of Claude Code's own five; the command line calls the
/// asking one `manual`. Something that is no mode starts nothing.
#[test]
fn a_new_task_starts_in_the_claude_code_mode_picked() {
    for (mode, cli) in [
        ("auto", Some("auto")),
        ("default", Some("manual")),
        ("acceptEdits", Some("acceptEdits")),
        ("plan", Some("plan")),
        ("bypassPermissions", Some("bypassPermissions")),
        // The command line's sixth, not in the desktop app's picker.
        ("dontAsk", Some("dontAsk")),
        ("whatever", None),
    ] {
        let mut w = world(Some("desktop"));
        w.core.project_seen(DIR, true, true, T0);
        let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
        w.send(
            json!({"type": "task.new", "project_id": pid, "text": "tidy up", "mode": mode, "worktree": true}),
            T0,
        );
        let l = w.core.take_launches();
        assert_eq!(l.first().map(|l| l.request.mode.as_str()), cli, "{mode}");
    }
}

/// A new task is started in the Claude desktop app itself when a window of it can (its plugin new
/// enough, its own mode not lower than the one picked): the app's session from its first turn, in
/// the mode picked. Its task is entered when the new session's window says which one it is. Refused
/// there, or no such window: `claude --bg` as before.
#[test]
#[ignore = "the desktop app refuses a plugin's start (measured 2026-12-07): the path is switched off"]
fn a_new_task_is_started_in_the_desktop_app_itself_when_a_window_of_it_can() {
    let new_task = |w: &mut World, mode: &str| {
        w.core.project_seen(DIR, true, true, T0);
        let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
        w.send(
            json!({"type": "task.new", "project_id": pid, "text": "tidy up", "mode": mode, "worktree": true}),
            T0 + 50,
        );
        w.core.route_launches(T0 + 50);
    };
    let helper = |v: &str, mode: &str| {
        let mut w = world(Some("desktop"));
        w.hello_v("here", "i1", "b", "desktop", v, T0);
        w.desktop_id("here", T0);
        w.core
            .pre_tool_in("here", "i1", "Read", &json!({}), Some(mode), T0 + 1)
            .unwrap();
        w
    };
    // An Auto window with the new plugin: asked to start it, nothing for `claude --bg`.
    let mut w = helper("1.0.24", "auto");
    new_task(&mut w, "acceptEdits");
    assert!(w.core.take_launches().is_empty());
    let c = w.core.next("here", "i1", T0 + 60).unwrap().unwrap();
    let CmdKind::Start {
        cwd,
        text,
        mode,
        worktree,
        ..
    } = &c.kind
    else {
        panic!("{:?}", c.kind)
    };
    assert_eq!(
        (cwd.as_str(), text.as_str(), mode.as_str(), *worktree),
        (DIR, "tidy up", "acceptEdits", true)
    );
    // Started there: the task is entered when the new session's window says which one it is.
    w.core.result(
        CmdResult {
            cmd_id: c.cmd_id.clone(),
            outcome: "started".into(),
            message: Some("local_new1".into()),
        },
        T0 + 70,
    );
    w.hello("new1", "i2", "x", "desktop", T0 + 80);
    w.event(
        "new1",
        "i2",
        EventKind::DesktopId {
            id: "local_new1".into(),
            parent: None,
        },
        T0 + 90,
    );
    let t = w.task("new1");
    let task = w.core.ledger().task(&t).unwrap().clone();
    assert_eq!(task.name, "tidy up");
    assert_eq!(task.mode.as_deref(), Some("acceptEdits"));

    // Refused there: started with `claude --bg` as before, and not asked again.
    let mut w = helper("1.0.24", "auto");
    new_task(&mut w, "auto");
    let c = w.core.next("here", "i1", T0 + 60).unwrap().unwrap();
    w.core.result(
        CmdResult {
            cmd_id: c.cmd_id.clone(),
            outcome: "failed".into(),
            message: Some("not allowed in this session".into()),
        },
        T0 + 70,
    );
    w.core.route_launches(T0 + 71);
    assert_eq!(w.core.take_launches().len(), 1);

    // An older plugin, a window in a lower mode than the one picked, or the mode the app only
    // gives to a person: `claude --bg`.
    for (v, have, want) in [
        ("1.0.23", "auto", "auto"),
        ("1.0.24", "default", "auto"),
        ("1.0.24", "auto", "bypassPermissions"),
    ] {
        let mut w = helper(v, have);
        new_task(&mut w, want);
        assert_eq!(w.core.take_launches().len(), 1, "{v} {have} {want}");
    }
}

// ------------------------------------------------------------------ At work while it is woken

/// Words for a put-away session keep its task at work from the moment they are taken until its turn
/// is over; not woken, or stopped meanwhile, it is not left "running". A window whose session said
/// "not allowed in this session" is asked last while it is the same plugin.
impl World {
    fn told(&mut self, kind: &str) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .filter(|v: &Value| kind.is_empty() || v["type"] == kind)
            .collect()
    }
    fn busy(&self, window: &str) -> bool {
        let task = self.task(window);
        self.core.ledger().task(&task).unwrap().busy
    }
    fn say_to(&mut self, window: &str, now: u64) -> String {
        let task = self.task(window);
        self.send(
            json!({"type": "task.say", "task_id": task, "text": "carry on", "resume": false}),
            now,
        )
    }
    /// `away` put away by the desktop app, `open` open and talking.
    fn put_away(away: &[&str], open: &[&str]) -> World {
        let mut w = world(Some("desktop"));
        for (i, x) in away.iter().chain(open).enumerate() {
            w.desktop(x, &format!("b{i}"));
        }
        let seen_now: Vec<AgentSeen> = open.iter().map(|x| seen(x)).collect();
        for t in [T0 + 100_000, T0 + 130_000] {
            for x in open {
                w.core.next(x, "i1", t).unwrap();
            }
            w.core.reconcile(&seen_now, t);
        }
        for x in away {
            assert_eq!(w.state(x), WindowState::Collapsed);
        }
        w.told("task.say.result");
        w
    }
}

fn said(w: &mut World, cmd: &Cmd, outcome: &str, message: &str, now: u64) {
    let r = CmdResult {
        cmd_id: cmd.cmd_id.clone(),
        outcome: outcome.into(),
        message: Some(message.into()),
    };
    w.core.result(r, now);
}

fn turn(w: &mut World, window: &str, instance: &str, start: bool, now: u64) {
    let kind = if start {
        EventKind::TurnStart {
            turn_id: Some("t2".into()),
            agent: None,
        }
    } else {
        EventKind::TurnComplete {
            turn_id: Some("t2".into()),
            agent: None,
            aborted: false,
            reason: None,
            ms: Some(2_000),
        }
    };
    w.event(window, instance, kind, now);
}

#[test]
fn words_for_a_put_away_session_keep_its_task_at_work_until_its_turn_is_over() {
    let mut w = World::one_away(Some("desktop"));
    assert!(!w.busy("away"));
    w.say(false, NOW);
    assert!(w.busy("away"), "at work from the words taken");
    // Shown open while it is woken: never "busy" with "closed" (the pages had never seen that pair).
    assert_eq!(w.state("away"), WindowState::Open);
    let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
    // Not in `claude agents` yet while the app wakes it: not put away again meanwhile.
    for t in [NOW + 100, NOW + 200] {
        w.core.next("here", "i1", t).unwrap();
        w.core.reconcile(&[seen("here")], t);
    }
    assert_eq!(w.state("away"), WindowState::Open);
    assert!(matches!(c.kind, CmdKind::Wake { .. }));
    w.hello("away", "i2", "a", "desktop", NOW + 900);
    result(&mut w, &c, "woken", NOW + 1_000);
    let s = w.core.next("away", "i2", NOW + 1_000).unwrap().unwrap();
    result(&mut w, &s, "delivered", NOW + 1_100);
    assert!(w.busy("away"), "the words in, its turn not begun yet");
    turn(&mut w, "away", "i2", true, NOW + 1_200);
    assert!(w.busy("away"));
    turn(&mut w, "away", "i2", false, NOW + 3_200);
    assert!(!w.busy("away"), "its turn over");
    w.core.tick(NOW + 400_000);
    assert!(!w.busy("away"));
}

#[test]
fn not_woken_the_words_are_told_back_and_the_task_is_not_left_at_work() {
    let mut w = World::one_away(Some("desktop"));
    w.say(false, NOW);
    let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
    said(
        &mut w,
        &c,
        "failed",
        "not allowed in this session",
        NOW + 500,
    );
    assert_eq!(w.outcomes(), ["window_closed"]);
    assert!(!w.busy("away"), "not 'running' after it could not be woken");
    assert_eq!(
        w.state("away"),
        WindowState::Collapsed,
        "put away again, as it was"
    );
    // No other window to ask: the same one is asked again next time, as before.
    w.say(false, NOW + 10_000);
    let again = w.core.next("here", "i1", NOW + 10_000).unwrap();
    assert!(again.is_some_and(|c| matches!(c.kind, CmdKind::Wake { .. })));
}

#[test]
fn a_window_not_allowed_to_wake_is_asked_last_until_its_plugin_says_hello_again() {
    let mut w = World::put_away(&["a1", "a2", "a3"], &["one", "two"]);
    w.say_to("a1", NOW);
    let first = asked(&mut w, &["one", "two"], NOW);
    assert_eq!(first.len(), 1, "{first:?}");
    let (refused, cmd) = first[0].clone();
    said(
        &mut w,
        &cmd,
        "failed",
        "not allowed in this session",
        NOW + 500,
    );
    let second = asked(&mut w, &["one", "two"], NOW + 600);
    assert_eq!(second.len(), 1, "{second:?}");
    assert_ne!(second[0].0, refused, "the other window");
    result(&mut w, &second[0].1, "woken", NOW + 700);
    // The next put-away task: the window that refused is not asked first.
    w.say_to("a2", NOW + 1_000);
    let next = asked(&mut w, &["one", "two"], NOW + 1_000);
    assert_eq!(next.len(), 1, "{next:?}");
    assert_ne!(next[0].0, refused, "asked the one that refused first again");
    result(&mut w, &next[0].1, "woken", NOW + 1_100);
    // Its plugin said hello again (a new session there): asked first again, as the one asked first
    // before it ever refused.
    w.hello(&refused, "i2", "bx", "desktop", NOW + 2_000);
    w.say_to("a3", NOW + 3_000);
    let after = ["one", "two"]
        .iter()
        .find_map(|x| {
            let inst = if *x == refused.as_str() { "i2" } else { "i1" };
            w.core
                .next(x, inst, NOW + 3_000)
                .unwrap()
                .map(|c| (x.to_string(), c))
        })
        .unwrap();
    assert_eq!(after.0, refused, "asked as if it had never refused");
}

#[test]
fn stopped_from_the_phone_while_it_is_woken_the_words_stay_out() {
    let mut w = World::one_away(Some("desktop"));
    w.say(false, NOW);
    assert!(w.busy("away"));
    let task = w.task("away");
    w.send(json!({"type": "task.stop", "task_id": task}), NOW + 300);
    let out = w.told("");
    let of = |kind: &str| -> Vec<String> {
        out.iter()
            .filter(|v| v["type"] == kind)
            .map(|v| v["outcome"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(of("task.stop.result"), ["stopped"]);
    // The words were not taken in: told so as stopped (grey, with "send again" on the phone).
    assert_eq!(of("task.say.result"), ["stopped"]);
    assert!(!w.busy("away"), "stopped: not at work");
    assert_eq!(
        w.state("away"),
        WindowState::Collapsed,
        "put away again, as it was"
    );
    assert!(
        w.core.next("here", "i1", NOW + 500).unwrap().is_none(),
        "the wake is called off"
    );
}

#[test]
fn brought_back_in_the_background_it_is_at_work_until_it_comes_back() {
    let gone = "/nowhere/.claude/worktrees/titles-1796a2";
    let mut w = world(Some("desktop"));
    w.hello_in("away", "i1", "claude/titles", "desktop", gone, T0);
    w.desktop_id("away", T0);
    w.desktop("here", "b");
    for t in [T0 + 100_000, T0 + 130_000] {
        w.core.next("here", "i1", t).unwrap();
        w.core.reconcile(&[seen("here")], t);
    }
    w.say(true, NOW);
    assert!(
        w.busy("away"),
        "at work while it comes back in the background"
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    w.core
        .launched(&l[0], Err("no such folder".into()), None, NOW + 2_000);
    assert!(!w.busy("away"), "it did not come back: not at work");
}

impl World {
    /// A desktop window whose session runs in `mode` (as its plugin says), its plugin `v`.
    fn desktop_in(&mut self, window: &str, branch: &str, mode: Option<&str>, v: &str) {
        let h = Hello {
            window: window.into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: v.into(),
            claude_version: None,
            surface: Some("desktop".into()),
            cwd: DIR.into(),
            model: None,
            permission_mode: mode.map(String::from),
            started_by: None,
            session_started_ms: None,
        };
        self.core.hello(h, Some(branch.into()), T0);
        self.desktop_id(window, T0);
    }
}

#[test]
fn a_window_that_refused_comes_after_the_others_even_as_the_only_one_in_auto() {
    // Tasks in Auto put away; open: one window in Auto, one not. The one in Auto is asked first
    // (it can raise the mode without the person), and refuses 「not allowed in this session」.
    let mut w = world(Some("desktop"));
    w.desktop_in("a1", "x1", Some("auto"), "1.0.29");
    w.desktop_in("a2", "x2", Some("auto"), "1.0.29");
    w.desktop_in("auto1", "y1", Some("auto"), "1.0.29");
    w.desktop_in("plain", "y2", Some("default"), "1.0.29");
    for t in [T0 + 100_000, T0 + 130_000] {
        for x in ["auto1", "plain"] {
            w.core.next(x, "i1", t).unwrap();
        }
        w.core.reconcile(&[seen("auto1"), seen("plain")], t);
    }
    w.told("task.say.result");
    w.say_to("a1", NOW);
    let first = asked(&mut w, &["auto1", "plain"], NOW);
    assert_eq!(first.len(), 1, "{first:?}");
    assert_eq!(first[0].0, "auto1", "the one in Auto first");
    said(
        &mut w,
        &first[0].1,
        "failed",
        "not allowed in this session",
        NOW + 500,
    );
    let second = asked(&mut w, &["auto1", "plain"], NOW + 600);
    assert_eq!(second.len(), 1, "{second:?}");
    assert_eq!(second[0].0, "plain");
    result(&mut w, &second[0].1, "woken", NOW + 700);
    // The next one: the window not in Auto first (an approval card there beats a try bound to fail).
    w.say_to("a2", NOW + 1_000);
    let next = asked(&mut w, &["auto1", "plain"], NOW + 1_000);
    assert_eq!(next.len(), 1, "{next:?}");
    assert_eq!(next[0].0, "plain");
}

// ------------------------------------------------------------------ Don't ask

/// A task started from the phone in `mode`, its first turn over (no desktop window to help).
fn started_in_mode(mode: &str) -> (World, String) {
    let mut w = world(Some("desktop"));
    w.core.project_seen(DIR, true, true, T0);
    let pid = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    w.send(
        json!({"type": "task.new", "project_id": pid, "text": "tidy up", "mode": mode, "worktree": true}),
        T0,
    );
    let l = w.core.take_launches();
    assert_eq!(
        l[0].request.mode,
        if mode == "default" { "manual" } else { mode }
    );
    let s = Started {
        session: "3c723d67".into(),
        branch: Some("x".into()),
    };
    w.core.launched(&l[0], Ok(s), None, T0 + 10);
    let id = "3c723d67-aaaa-bbbb-cccc-ddddeeeeffff".to_string();
    w.hello(&id, "i1", "x", "none", T0 + 100);
    let start = EventKind::TurnStart {
        turn_id: Some("u1".into()),
        agent: None,
    };
    w.event(&id, "i1", start, T0 + 200);
    let done = EventKind::TurnComplete {
        turn_id: Some("u1".into()),
        agent: None,
        aborted: false,
        reason: None,
        ms: None,
    };
    w.event(&id, "i1", done, T0 + 300);
    (w, id)
}

/// Don't ask is not handed to the desktop app: the app holds no such mode and runs a session
/// handed over as Manual, asking the phone for what this mode was picked to refuse (measured
/// 2026-12-08: in its background window, words handed in through the plugin still run in it).
#[test]
fn a_dont_ask_task_stays_a_background_window() {
    let (w, id) = started_in_mode("dontAsk");
    assert!(w.core.to_hand_over(T0 + 1_000).is_empty());
    let task = w.task(&id);
    assert_eq!(
        w.core.ledger().task(&task).unwrap().mode.as_deref(),
        Some("dontAsk")
    );
    // The same task in Manual is handed over as before.
    let (w, id) = started_in_mode("default");
    assert_eq!(w.core.to_hand_over(T0 + 1_000), [(id, DIR.to_string())]);
}

/// Claude Code takes Don't ask only as a window starts: an open window, or a task living in the
/// desktop app, is not switched to it (`new_task_only`), and keeps its mode.
#[test]
fn switching_a_started_task_to_dont_ask_is_refused() {
    let tier_to = |w: &mut World, id: &str, mode: &str, now: u64| {
        let task = w.task(id);
        w.told("");
        w.send(
            json!({"type": "task.tier", "task_id": task, "tier": "ask", "mode": mode}),
            now,
        );
        w.told("task.tier.result")
            .pop()
            .map(|r| r["outcome"].as_str().unwrap_or_default().to_string())
    };
    // Open (a background window here).
    let (mut w, id) = started_in_mode("auto");
    assert_eq!(
        tier_to(&mut w, &id, "dontAsk", T0 + 500).as_deref(),
        Some("new_task_only")
    );
    let task = w.task(&id);
    assert_eq!(
        w.core.ledger().task(&task).unwrap().mode.as_deref(),
        Some("auto")
    );
    // Handed over to the desktop app and put away there.
    let (mut w, id) = started_in_mode("default");
    w.desktop_id(&id, T0 + 350);
    w.event(&id, "i1", EventKind::SessionEnd { reason: None }, T0 + 400);
    w.core.handed_over(&id, true, T0 + 500);
    assert_ne!(w.state(&id), WindowState::Open);
    assert_eq!(
        tier_to(&mut w, &id, "dontAsk", T0 + 600).as_deref(),
        Some("new_task_only")
    );
}

/// The computer tells the phones the modes it takes, Don't ask last: an older one says nothing,
/// and the phone leaves Don't ask out for it.
#[test]
fn the_computer_lists_its_modes_dont_ask_last() {
    let mut w = world(Some("desktop"));
    w.core.computer_started("pc".into(), T0);
    let modes = w.core.ledger().snapshot().computer.and_then(|c| c.modes);
    assert_eq!(
        modes.as_deref(),
        Some(
            &[
                "auto",
                "default",
                "acceptEdits",
                "plan",
                "bypassPermissions",
                "dontAsk"
            ]
            .map(String::from)[..]
        )
    );
}

/// "Run" for a desktop session put away goes as words do: woken there, then the command is run
/// in it (not said); not woken, the phone is told the window is not open.
#[test]
fn a_command_for_a_put_away_desktop_session_wakes_it_then_runs() {
    let mut w = World::one_away(Some("desktop"));
    let task = w.task("away");
    w.send(
        json!({"type": "task.run", "task_id": task, "command": "npm test"}),
        NOW,
    );
    let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
    assert!(matches!(c.kind, CmdKind::Wake { .. }));
    w.hello("away", "i2", "a", "desktop", NOW + 900);
    result(&mut w, &c, "woken", NOW + 1_000);
    let r = w.core.next("away", "i2", NOW + 1_000).unwrap().unwrap();
    assert_eq!(
        r.kind,
        CmdKind::Run {
            command: "npm test".into()
        }
    );
    result(&mut w, &r, "delivered", NOW + 1_100);
    assert_eq!(w.outcomes(), ["delivered"]);
    assert!(w.core.take_launches().is_empty());

    let mut w = World::one_away(Some("desktop"));
    let task = w.task("away");
    w.send(
        json!({"type": "task.run", "task_id": task, "command": "npm test"}),
        NOW,
    );
    let c = w.core.next("here", "i1", NOW).unwrap().unwrap();
    result(&mut w, &c, "failed", NOW + 500);
    assert!(
        w.core.take_launches().is_empty(),
        "never carried on in the background for it"
    );
    assert_eq!(w.outcomes(), ["window_closed"]);
}

/// `away` put away by the desktop app; `here` and `there` open desktop windows, `there` the latest at work.
fn one_away_two_open() -> World {
    let mut w = world(Some("desktop"));
    w.desktop("away", "a");
    w.desktop("here", "b");
    w.desktop("there", "c");
    for t in [T0 + 100_000, T0 + 130_000] {
        for x in ["here", "there"] {
            w.core.next(x, "i1", t).unwrap();
        }
        w.core.reconcile(&[seen("here"), seen("there")], t);
    }
    assert_eq!(w.state("away"), WindowState::Collapsed);
    w.outcomes();
    w
}

/// "A task that has been stopped for a while cannot be reactivated by asking a new question". The session had been cleared
/// in the desktop app, which then goes on under the same `local_…` as a new conversation (another
/// window here). Words for the old task asked the app to wake that `local_…`: the wake went into
/// the new conversation, the old window never came up, and the words were "not delivered" 45 s later.
/// Now the old window is no longer the app's to wake: the words are answered at once, as for any
/// closed window (asked about, or carried on in the background).
#[test]
fn a_session_cleared_in_the_app_is_not_woken_as_the_window_it_was() {
    for (resume, launches, said) in [(false, 0, vec!["window_closed"]), (true, 1, vec![])] {
        let mut w = World::one_away(Some("desktop"));
        // The same session of the app, a new conversation: its plugin says so.
        w.hello("anew", "i1", "n", "desktop", NOW - 5_000);
        let id = "local_away".to_string();
        w.event(
            "anew",
            "i1",
            EventKind::DesktopId { id, parent: None },
            NOW - 5_000,
        );
        w.outcomes();
        w.say(resume, NOW);
        for x in ["here", "anew"] {
            let c = w.core.next(x, "i1", NOW).unwrap();
            assert!(
                !c.is_some_and(|c| matches!(c.kind, CmdKind::Wake { .. })),
                "{x} is not asked to wake it"
            );
        }
        let l = w.core.take_launches();
        assert_eq!(l.len(), launches);
        if resume {
            assert_eq!(l[0].request.resume.as_deref(), Some("away"));
        }
        assert_eq!(w.outcomes(), said);
    }
}

/// 2026-12-08: the window asked to wake it took the request and did not get to the app's tool (it
/// was compacting; the wake went out 31 s later). Nothing was said of it, no other window was
/// asked, and the words were told as not sent. Another open desktop window is asked now.
#[test]
fn a_helper_that_took_the_request_and_never_answered_another_one_is_asked() {
    let mut w = one_away_two_open();
    w.say(false, NOW);
    let first = asked(&mut w, &["here", "there"], NOW);
    assert_eq!(first.len(), 1, "{first:?}");
    // No answer.
    w.core.tick(NOW + 16_000);
    assert!(w.outcomes().is_empty(), "not told as not sent yet");
    let second = asked(&mut w, &["here", "there"], NOW + 16_000);
    assert_eq!(second.len(), 1, "{second:?}");
    assert_ne!(second[0].0, first[0].0, "the other window");
    assert!(matches!(second[0].1.kind, CmdKind::Wake { .. }));
    result(&mut w, &second[0].1, "woken", NOW + 17_000);
    w.hello("away", "i2", "a", "desktop", NOW + 18_000);
    let s = w.core.next("away", "i2", NOW + 18_000).unwrap().unwrap();
    assert!(matches!(s.kind, CmdKind::Say { .. }), "the words go in");
}

/// 2026-12-08: the window asked was the latest at work, which is the one most likely in the
/// middle of something. One that is not at work is asked first.
#[test]
fn a_window_not_at_work_is_asked_to_wake_before_one_that_is() {
    let mut w = one_away_two_open();
    // `there` is in the middle of a turn, and the latest at work.
    let start = EventKind::TurnStart {
        turn_id: Some("t1".into()),
        agent: None,
    };
    w.event("there", "i1", start, NOW - 1_000);
    w.say(false, NOW);
    let a = asked(&mut w, &["here", "there"], NOW);
    assert_eq!(a.len(), 1, "{a:?}");
    assert_eq!(a[0].0, "here");
    assert!(matches!(a[0].1.kind, CmdKind::Wake { .. }));
}
