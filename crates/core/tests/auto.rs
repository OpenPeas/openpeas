//! C25b: the automatic tier in the core — the task's tier and time away, the main switch, each
//! project's rules, the 30-day record, and the decision laid out for the plugin instead of a card.

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const H: u64 = 3_600_000;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-auto-{tag}-{hex}"));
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
    n: u32,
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
    let core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    World {
        core,
        phone,
        pc_pub,
        n: 0,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.clone(),
                sent_at: now,
                expires_at: now + 600_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    fn got(&mut self, kind: &str) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .filter(|v| v["type"] == kind)
            .collect()
    }
    fn hello(&mut self, window: &str, cwd: &Path) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: Some("terminal".into()),
                cwd: cwd.to_string_lossy().into_owned(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some("main".into()),
            T0,
        );
        // The socket side records the folder as a project once it has looked at it.
        self.core
            .project_seen(&cwd.to_string_lossy(), false, true, T0);
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
    /// The plugin asks about a command: what Claude Code gets back, or `None` for a card.
    fn ask(&mut self, window: &str, command: &str, now: u64) -> Option<Value> {
        self.n += 1;
        let card_id = format!("k{}", self.n);
        let route = self
            .core
            .card(
                CardRequest {
                    window: window.into(),
                    instance: "i1".into(),
                    card_id: card_id.clone(),
                    tool: "Bash".into(),
                    input: json!({ "command": command }),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
            .unwrap();
        assert_eq!(route, CardRoute::Ask);
        match self.core.decision(&card_id, now) {
            Decision::Decided { decision } => Some(decision),
            Decision::Waiting => None,
            Decision::Pass => panic!("passed"),
        }
    }
    /// `ask`, for a command run from the phone that Claude did not show (`must_ask`).
    fn ask_must(&mut self, window: &str, command: &str, now: u64) -> Option<Value> {
        self.n += 1;
        let card_id = format!("k{}", self.n);
        let req = CardRequest {
            window: window.into(),
            instance: "i1".into(),
            card_id: card_id.clone(),
            tool: "Bash".into(),
            input: json!({ "command": command }),
            suggestions: None,
            permission_mode: None,
            agent: None,
            must_ask: true,
        };
        assert_eq!(self.core.card(req, now).unwrap(), CardRoute::Ask);
        match self.core.decision(&card_id, now) {
            Decision::Decided { decision } => Some(decision),
            Decision::Waiting => None,
            Decision::Pass => panic!("passed"),
        }
    }
    fn tier(&self, task: &str) -> Value {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == task)
            .cloned()
            .unwrap()
    }
    fn state(&mut self, now: u64) -> Value {
        self.got("auto.state");
        self.send(json!({ "type": "auto.request" }), now);
        self.got("auto.state").pop().unwrap()
    }
}

/// A project folder that declares `npm test` and has a lock file.
fn project() -> Tmp {
    let t = Tmp::new("proj");
    std::fs::write(
        t.0.join("package.json"),
        r#"{"scripts":{"test":"node --test","build":"tsc"}}"#,
    )
    .unwrap();
    std::fs::write(t.0.join("package-lock.json"), "{}").unwrap();
    t
}

#[test]
fn the_automatic_tier_decides_before_a_card() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    // Ask every time: a card (a command that only looks goes without one: see below).
    assert_eq!(w.ask("s1", "npm test", T0), None);

    let m = w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 2 }),
        T0 + 1,
    );
    let r = w.got("task.tier.result");
    assert_eq!(
        (r[0]["req_msg_id"].clone(), r[0]["outcome"].clone()),
        (json!(m), json!("applied"))
    );
    assert_eq!(w.tier(&task)["tier"], "auto");
    // No time limit any more: an older phone's `away_hours` is ignored.
    assert!(
        w.tier(&task).get("away_until").is_none(),
        "{}",
        w.tier(&task)
    );

    assert_eq!(
        w.ask("s1", "git status", T0 + 10),
        Some(json!({"behavior": "allow"}))
    );
    assert_eq!(
        w.ask("s1", "npm test", T0 + 11),
        Some(json!({"behavior": "allow"}))
    );
    assert_eq!(
        w.ask("s1", "git reset --hard", T0 + 12),
        None,
        "CouchShip refuses nothing by itself: the person is asked"
    );
    assert_eq!(
        w.ask("s1", "npm publish", T0 + 13),
        None,
        "always the phone"
    );
    assert_eq!(
        w.ask("s1", "rm notes.txt", T0 + 14),
        None,
        "on the list of what is always asked: the phone"
    );
    let cards = w.core.ledger().cards().len();
    assert_eq!(cards, 4, "only the asks became cards (and the first one)");

    let st = w.state(T0 + 20);
    assert_eq!(st["enabled"], true);
    assert_eq!(st["today"], json!({ "allowed": 2, "denied": 0 }));
    let items = st["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["verdict"], "allow", "newest first");
    assert_eq!(items[0]["rule_id"], "base.checks");
    assert_eq!(items[0]["locked"], true);
    assert_eq!(items[0]["command"], "npm test");
    assert_eq!(items[0]["task_id"], json!(task));

    // Hours later: still the automatic tier (no time limit).
    w.core.tick(T0 + 1 + 9 * H);
    assert_eq!(w.tier(&task)["tier"], "auto");
    assert!(w.tier(&task).get("away_until").is_none());
    assert_eq!(
        w.ask("s1", "npm test", T0 + 9 * H + 10),
        Some(json!({"behavior": "allow"}))
    );
}

/// An automatic decision has no card. The half-minute clean-up dropped it before the plugin came
/// for it, the plugin got 「pass」 and the window asked in its own dialog (17:42:43, decided in
/// 0.15 s, the window waited until the next message). Kept until taken.
#[test]
fn an_automatic_decision_waits_for_the_plugin_through_the_clean_up() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto" }),
        T0 + 1,
    );
    let route = w
        .core
        .card(
            CardRequest {
                window: "s1".into(),
                instance: "i1".into(),
                card_id: "k_race".into(),
                tool: "Bash".into(),
                input: json!({ "command": "git status" }),
                suggestions: None,
                permission_mode: None,
                agent: None,
                must_ask: false,
            },
            T0 + 10,
        )
        .unwrap();
    assert_eq!(route, CardRoute::Ask);
    // The clean-up (every 30 s) comes between the card and the plugin's poll.
    w.core.tick(T0 + 40_000);
    w.core.tick(T0 + 80_000);
    assert_eq!(
        w.core.decision("k_race", T0 + 80_001),
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    // Taken twice (a poll that timed out and came again): the same answer.
    assert_eq!(
        w.core.decision("k_race", T0 + 80_002),
        Decision::Decided {
            decision: json!({"behavior": "allow"})
        }
    );
    // Long after, gone: nothing waits that long (the hook's own limit is minutes).
    w.core.tick(T0 + 2 * H);
    assert_eq!(w.core.decision("k_race", T0 + 2 * H + 1), Decision::Pass);
}

/// Under “Ask me every time” a command that only looks goes without a card, on the auto-allow log and
/// “operation log”; anything else still asks; the switch turns it off.
#[test]
fn ask_every_time_lets_what_only_looks_through() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    let dir = t.0.to_string_lossy().to_string();
    assert_eq!(
        w.ask(
            "s1",
            &format!("cd {dir} && pwd; ls -la | head -8; git status --short 2>&1 | head"),
            T0
        ),
        Some(json!({"behavior": "allow"}))
    );
    assert_eq!(
        w.ask("s1", "git log --oneline -3", T0 + 1),
        Some(json!({"behavior": "allow"}))
    );
    assert_eq!(w.ask("s1", "npm test", T0 + 2), None, "tests still ask");
    assert_eq!(
        w.ask("s1", "ls > out.txt", T0 + 3),
        None,
        "a write still asks"
    );
    // This switch keeps “still ask outside the project”; only the regular automatic tier lets reads outside through.
    assert_eq!(
        w.ask("s1", "cd /etc && cat hosts", T0 + 4),
        None,
        "outside the project asks"
    );
    assert_eq!(w.core.ledger().cards().len(), 3);
    let st = w.state(T0 + 5);
    assert_eq!(st["read_only"], true);
    assert_eq!(st["items"][0]["rule_id"], "base.read_only");
    assert_eq!(st["items"][0]["verdict"], "allow");
    let log = w.core.log_items();
    assert_eq!(log[0]["kind"], "auto_read", "{log:?}");
    assert_eq!(log[0]["task_id"], json!(task));
    // Off: it asks again.
    w.send(
        json!({ "type": "auto.read_only", "enabled": false }),
        T0 + 6,
    );
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    assert_eq!(w.ask("s1", "git status", T0 + 7), None);
    assert_eq!(w.state(T0 + 8)["read_only"], false);
}

/// “how many times auto-allow answered for you”: every automatic allow, the ones that only look included, counts on its
/// day with the command; what still asks does not.
#[test]
fn o14_automatic_allows_count_for_the_recap() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    assert!(w.ask("s1", "git status", T0).is_some());
    assert!(w.ask("s1", "git log --oneline -3", T0 + 1).is_some());
    assert_eq!(w.ask("s1", "npm test", T0 + 2), None, "asks: not counted");
    let r = w.core.recap(T0 + 86_400_000).expect("a recap");
    let d = &r["periods"]["day"];
    assert_eq!(d["stats"]["auto"], 2, "{d}");
    assert_eq!(
        d["lists"]["auto"][0]["text"], "git log --oneline -3",
        "newest first"
    );
    assert_eq!(d["lists"]["auto"][0]["task_ref"], json!(task));
    assert_eq!(d["lists"]["auto"][1]["text"], "git status");
}

#[test]
fn the_main_switch_turns_the_automatic_tier_off() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto" }),
        T0,
    );
    assert!(
        w.tier(&task).get("away_until").is_none(),
        "no time away: stays"
    );
    w.got("auto.result");
    w.send(json!({ "type": "auto.switch", "enabled": false }), T0 + 1);
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    assert_eq!(w.tier(&task)["tier"], "ask");
    assert_eq!(w.ask("s1", "npm test", T0 + 2), None);
    assert_eq!(w.state(T0 + 3)["enabled"], false);
}

#[test]
fn rules_are_added_checked_and_taken_back() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto" }),
        T0,
    );
    let project_id = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();

    w.send(json!({ "type": "auto.rule.add", "project_id": project_id, "kind": "allow", "pattern": "git push" }), T0 + 1);
    let r = w.got("auto.result");
    assert_eq!(
        (r[0]["outcome"].clone(), r[0]["rule"].clone()),
        (json!("hits_baseline"), json!("base.push"))
    );
    w.send(json!({ "type": "auto.rule.add", "project_id": project_id, "kind": "allow", "pattern": "git" }), T0 + 2);
    assert_eq!(w.got("auto.result")[0]["outcome"], "too_broad");

    w.send(json!({ "type": "auto.rule.add", "project_id": project_id, "kind": "allow", "pattern": "npm run build" }), T0 + 3);
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    assert_eq!(
        w.ask("s1", "npm run build -- --watch", T0 + 4),
        Some(json!({"behavior": "allow"}))
    );
    let st = w.state(T0 + 5);
    let rule = st["rules"][0].clone();
    assert_eq!(
        (rule["pattern"].clone(), rule["kind"].clone()),
        (json!("npm run build"), json!("allow"))
    );
    assert_eq!(st["items"][0]["rule_id"], rule["id"]);
    assert_eq!(st["items"][0]["rule_label"], "npm run build");

    // The person refuses something that would be allowed.
    w.send(json!({ "type": "auto.rule.add", "project_id": project_id, "kind": "deny", "pattern": "npm test" }), T0 + 6);
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    assert_eq!(w.ask("s1", "npm test", T0 + 7).unwrap()["behavior"], "deny");

    // Taken back: asks again; a built-in rule can't be taken back.
    w.send(
        json!({ "type": "auto.rule.revoke", "rule_id": rule["id"] }),
        T0 + 8,
    );
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    // Regular auto lets what is not on the list through anyway: no longer by that rule.
    let a = w.ask("s1", "npm run build", T0 + 9).unwrap();
    assert_eq!(a["behavior"], "allow");
    w.send(
        json!({ "type": "auto.rule.revoke", "rule_id": "base.force_push" }),
        T0 + 10,
    );
    assert_eq!(w.got("auto.result")[0]["outcome"], "locked");
    w.send(
        json!({ "type": "auto.rule.revoke", "rule_id": "r_nope" }),
        T0 + 11,
    );
    assert_eq!(w.got("auto.result")[0]["outcome"], "failed");
}

/// Adds the person's own refusal for the project; its id.
fn refuse(w: &mut World, t: &Tmp, pattern: &str) -> String {
    let pid = pocketpane_core::engine::project_id(&t.0.to_string_lossy());
    w.send(
        json!({ "type": "auto.rule.add", "project_id": pid, "kind": "deny", "pattern": pattern }),
        T0 + 4,
    );
    assert_eq!(w.got("auto.result")[0]["outcome"], "applied");
    let st = w.state(T0 + 4);
    st["rules"][0]["id"].as_str().unwrap().to_string()
}

#[test]
fn official_auto_mode_gets_the_persons_refusals_only() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    // Started in Claude Code's auto mode (task.new tier official, as the launcher records it).
    w.core.with_ledger(T0, |l| {
        l.set_tier(&task, pocketpane_protocol::sync::Tier::Official, None);
    });
    let pre = |w: &mut World, c: &str| {
        w.core
            .pre_tool("s1", "i1", "Bash", &json!({ "command": c }), T0 + 5)
            .unwrap()
    };
    assert_eq!(
        pre(&mut w, "git reset --hard HEAD~1"),
        CheckAnswer::None,
        "left to Claude Code"
    );
    let rule = refuse(&mut w, &t, "git reset");
    let CheckAnswer::Deny { reason, rule_id } = pre(&mut w, "git reset --hard HEAD~1") else {
        panic!("not refused")
    };
    assert!(reason.contains("The user's CouchShip rule"));
    assert_eq!(rule_id, rule);
    assert_eq!(
        pre(&mut w, "git status"),
        CheckAnswer::None,
        "never an allow before the tool runs"
    );
    assert_eq!(
        pre(&mut w, "npm publish"),
        CheckAnswer::None,
        "left to Claude Code's own mode"
    );
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "ask" }),
        T0 + 6,
    );
    assert_eq!(w.got("task.tier.result")[0]["outcome"], "official_locked");

    // Ask every time: nothing before the tool runs.
    let t2 = Tmp::new("p2");
    w.hello("s2", &t2.0);
    let none = w
        .core
        .pre_tool(
            "s2",
            "i1",
            "Bash",
            &json!({ "command": "git reset --hard" }),
            T0 + 7,
        )
        .unwrap();
    assert_eq!(none, CheckAnswer::None);
}

#[test]
fn a_new_task_starts_in_the_tier_it_asked_for() {
    let t = project();
    let mut w = world();
    w.hello("s0", &t.0);
    let project_id = w.core.ledger().snapshot().projects.unwrap()[0].id.clone();
    let m = w.send(
        json!({ "type": "task.new", "project_id": project_id, "text": "add a test", "tier": "auto", "away_hours": 8, "worktree": false }),
        T0,
    );
    let launches = w.core.take_launches();
    assert_eq!(launches.len(), 1);
    assert_eq!(launches[0].msg_id, m);
    w.core.launched(
        &launches[0],
        Ok(pocketpane_core::launcher::Started {
            session: "s9".into(),
            branch: None,
        }),
        Some("main".into()),
        T0 + 100,
    );
    let task = w
        .core
        .ledger()
        .windows()
        .iter()
        .find(|x| x.id == "s9")
        .unwrap()
        .task_id
        .clone();
    assert_eq!(w.tier(&task)["tier"], "auto");
    // the regular automatic tier with no time limit, whatever an older phone sent.
    assert!(
        w.tier(&task).get("away_until").is_none(),
        "{}",
        w.tier(&task)
    );
}

/// A window started in the terminal in Claude Code's own auto mode (the core recorded "ask every
/// time" for it) still gets the person's refusals before the tool runs, from the permission mode
/// the plugin passes along; in the default mode the person is asked as before.
#[test]
fn a_window_in_claude_codes_own_auto_mode_gets_the_persons_refusals() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    let pre = |w: &mut World, c: &str, mode: Option<&str>| {
        w.core
            .pre_tool_in("s1", "i1", "Bash", &json!({ "command": c }), mode, T0 + 5)
            .unwrap()
    };
    let modes = ["auto", "bypassPermissions", "dontAsk", "acceptEdits"];
    for mode in modes {
        for c in ["git reset --hard", "rm -rf build", "git push --force"] {
            assert_eq!(pre(&mut w, c, Some(mode)), CheckAnswer::None, "{mode}: {c}");
        }
    }
    let rule = refuse(&mut w, &t, "git reset");
    for mode in modes {
        let CheckAnswer::Deny { rule_id, .. } = pre(&mut w, "git reset --hard", Some(mode)) else {
            panic!("{mode}: not refused")
        };
        assert_eq!(rule_id, rule);
        assert_eq!(
            pre(&mut w, "git status", Some(mode)),
            CheckAnswer::None,
            "{mode}: never an allow"
        );
    }
    // Seen in auto mode, the task shows the official automatic mode: a call that says no mode still gets the person's
    // refusals, as any official-automatic window does.
    assert!(matches!(
        pre(&mut w, "git reset --hard", None),
        CheckAnswer::Deny { .. }
    ));
    // Switched to the mode that asks: Ask me every time again, the person is asked as before.
    for mode in [Some("default"), Some("plan"), None] {
        assert_eq!(
            pre(&mut w, "git reset --hard", mode),
            CheckAnswer::None,
            "{mode:?}"
        );
    }
}

/// The core stopped while a card waited. Its plugin could not wait and handed the question back to
/// Claude Code's own dialog, so the card the restarted core reads back is no one's: unless the
/// plugin registers it again soon after the start, it leaves the phones (window gone), and a
/// phone's answer to it is told so instead of "received".
#[test]
fn a_card_from_before_a_restart_leaves_unless_its_plugin_comes_back_for_it() {
    let t = project();
    let mut w = world();
    w.hello("s1", &t.0);
    assert_eq!(w.ask("s1", "touch a", T0 + 1), None);
    assert_eq!(w.ask("s1", "touch b", T0 + 2), None);
    let saved = w.core.save();
    let pc = || Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phones = vec![Peer {
        id: PHONE.into(),
        agree_pub: w.phone.agree_pub(),
    }];
    w.core = Engine::load(pc(), phones, &saved).unwrap();
    let start = T0 + 60_000;
    w.core.tick(start);
    w.hello("s1", &t.0);
    // The plugin of the second card was between two polls and registers it again.
    assert_eq!(
        w.core
            .card(
                CardRequest {
                    window: "s1".into(),
                    instance: "i1".into(),
                    card_id: "k2".into(),
                    tool: "Bash".into(),
                    input: json!({ "command": "touch b" }),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                start + 1_000,
            )
            .unwrap(),
        CardRoute::Ask
    );
    w.core.take_out();
    w.core.tick(start + 5_000);
    let live = |w: &World| -> Vec<String> {
        w.core
            .ledger()
            .snapshot()
            .cards
            .into_iter()
            .map(|c| c.id)
            .collect()
    };
    assert_eq!(live(&w), ["k1", "k2"], "still there right after the start");
    w.core.tick(start + 30_000);
    assert_eq!(live(&w), ["k2"], "the one no plugin came back for left");
    w.send(
        json!({"type": "card.answer", "schema": 1, "card_id": "k1", "choice": "allow"}),
        start + 31_000,
    );
    assert_eq!(w.got("card.answer.result")[0]["outcome"], "window_gone");
}

/// A permission card says how many times its task asked today (from the second) and in the last 10
/// minutes.
#[test]
fn a_card_says_how_many_times_its_task_asked() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    for (i, cmd) in ["npm test", "npm run build", "npm test -- --watch=false"]
        .iter()
        .enumerate()
    {
        assert_eq!(w.ask("s1", cmd, T0 + i as u64 * 60_000), None);
    }
    let cards: Vec<_> = w
        .core
        .ledger()
        .cards()
        .iter()
        .filter(|c| c.card.task_id == task)
        .map(|c| c.card.clone())
        .collect();
    assert_eq!(cards[0].asks.asks_today, None, "the first: no count");
    assert_eq!(cards[0].asks.asks_recent, Some(1));
    assert_eq!(cards[1].asks.asks_today, Some(2));
    assert_eq!(cards[2].asks.asks_today, Some(3));
    assert_eq!(cards[2].asks.asks_recent, Some(3));
    // Half an hour later: today goes on, recent starts again.
    assert_eq!(w.ask("s1", "npm run lint", T0 + 40 * 60_000), None);
    let last = w
        .core
        .ledger()
        .cards()
        .iter()
        .rfind(|c| c.card.task_id == task)
        .unwrap()
        .card
        .clone();
    assert_eq!(last.asks.asks_today, Some(4));
    assert_eq!(last.asks.asks_recent, Some(1));
    let v = serde_json::to_value(&last).unwrap();
    assert_eq!(v["asks_today"], 4, "flat in the card: {v}");
}

/// “no need to ask for regular things in this task from now on” on a card sets the automatic tier with no time limit: an hour
/// later it is still on (an older Mac or phone still sends `away_hours: 1`, which is ignored).
#[test]
fn from_a_card_the_automatic_tier_stays() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 1 }),
        T0,
    );
    assert_eq!(w.tier(&task)["tier"], "auto");
    assert!(
        w.tier(&task).get("away_until").is_none(),
        "{}",
        w.tier(&task)
    );
    w.core.tick(T0 + 9 * H);
    assert_eq!(w.tier(&task)["tier"], "auto");
}

/// Once “no need to ask in this task for 1 hour” is on, what still asks is what always
/// asks, so the next cards carry no `asks_recent` and neither the phone nor the Mac offers the
/// hour again; back on “Ask me every time” the count is there again.
#[test]
fn a_task_already_on_the_automatic_tier_is_not_offered_the_hour_again() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    for (i, cmd) in ["npm run a", "npm run b", "npm run c"].iter().enumerate() {
        assert_eq!(w.ask("s1", cmd, T0 + i as u64 * 1000), None);
    }
    let last = |w: &World| {
        w.core
            .ledger()
            .cards()
            .iter()
            .rfind(|c| c.card.task_id == task)
            .unwrap()
            .card
            .clone()
    };
    assert_eq!(
        last(&w).asks.asks_recent,
        Some(3),
        "the third in ten minutes: offered"
    );
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 1 }),
        T0 + 4000,
    );
    assert_eq!(w.ask("s1", "rm d.txt", T0 + 5000), None);
    assert_eq!(last(&w).asks.asks_today, Some(4), "today's count goes on");
    assert_eq!(
        last(&w).asks.asks_recent,
        None,
        "already on: not offered again"
    );
    // Back on “Ask me every time” by hand (no time limit any more), the offer may come back.
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "ask" }),
        T0 + H + 10_000,
    );
    assert_eq!(w.tier(&task)["tier"], "ask");
    for (i, cmd) in ["npm run e", "npm run f", "npm run g"].iter().enumerate() {
        assert_eq!(w.ask("s1", cmd, T0 + H + 20_000 + i as u64 * 1000), None);
    }
    assert_eq!(last(&w).asks.asks_recent, Some(3));
}

/// A's note: the rules get the window's own folder, so a relative path in a worktree under the
/// project is judged from there, not from the project's folder.
#[test]
fn relative_paths_start_in_the_windows_own_folder() {
    let t = project();
    let wt = t.0.join(".claude/worktrees/w1");
    std::fs::create_dir_all(&wt).unwrap();
    let mut w = world();
    w.core.project_seen(&t.0.to_string_lossy(), false, true, T0);
    let task = w.hello("s1", &wt);
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto" }),
        T0 + 1,
    );
    // From the worktree, `../x.txt` is still in the project: let through.
    assert_eq!(
        w.ask("s1", "echo hi > ../x.txt", T0 + 10),
        Some(json!({"behavior": "allow"}))
    );
    // Four levels up is outside the project: asked.
    assert_eq!(w.ask("s1", "echo hi > ../../../../x.txt", T0 + 11), None);
}

/// The rules regular auto lets things through by have words, not "Fixed rule".
#[test]
fn the_new_rules_have_words() {
    use pocketpane_core::auto::base_label;
    for r in ["base.routine", "base.tool", "base.web", "base.fetch"] {
        assert_ne!(base_label(r), "Fixed rule", "{r}");
    }
    assert_eq!(base_label("base.routine"), "Not on the always-ask list");
}

/// A command run from the phone or the Mac that Claude did not show in the window (the plugin sends
/// `must_ask`) is always a card: neither “no need to ask about things that only look” nor the automatic tier decides it,
/// though both still decide the same command asked otherwise.
#[test]
fn a_command_claude_did_not_show_is_always_asked() {
    let t = project();
    let mut w = world();
    let task = w.hello("s1", &t.0);
    assert_eq!(
        w.ask("s1", "git status", T0),
        Some(json!({"behavior": "allow"})),
        "only looks"
    );
    assert_eq!(
        w.ask_must("s1", "git status", T0 + 1),
        None,
        "a card all the same"
    );
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto" }),
        T0 + 2,
    );
    assert_eq!(w.got("task.tier.result")[0]["outcome"], "applied");
    assert_eq!(
        w.ask("s1", "npm test", T0 + 3),
        Some(json!({"behavior": "allow"}))
    );
    assert_eq!(
        w.ask_must("s1", "npm test", T0 + 4),
        None,
        "the automatic tier does not decide it"
    );
    assert_eq!(w.core.ledger().cards().len(), 2, "both became cards");
}
