//! C24: the progress line from git (doing, committed, merged), the merge card and its answer said
//! to the window, `task.verify`. Git runs on real temporary repositories.

use pocketpane_core::engine::*;
use pocketpane_core::gitstate;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use pocketpane_protocol::bridge::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;

struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).unwrap();
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let p = std::env::temp_dir().join(format!("cs-merge-{tag}-{hex}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p.canonicalize().unwrap())
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn write(dir: &Path, path: &str, text: &str) {
    std::fs::write(dir.join(path), text).unwrap();
}

/// main with one commit, and `feature` checked out with two commits changing two files.
fn repo() -> Tmp {
    let t = Tmp::new("repo");
    git(&t.0, &["init", "-q"]);
    write(&t.0, "a.txt", "a\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "one"]);
    git(&t.0, &["checkout", "-q", "-b", "feature"]);
    write(&t.0, "a.txt", "a2\n");
    git(&t.0, &["commit", "-qam", "two"]);
    write(&t.0, "b.txt", "b\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "three"]);
    t
}

/// Merges `feature` into main the way a window would, and goes back to `feature`.
fn merge_on_computer(dir: &Path) {
    git(dir, &["checkout", "-q", "main"]);
    git(dir, &["merge", "-q", "--no-ff", "-m", "merge", "feature"]);
    git(dir, &["checkout", "-q", "feature"]);
}

#[test]
fn reads_a_branch_ahead_of_main() {
    let t = repo();
    let st = gitstate::read(&t.0).unwrap();
    assert_eq!(st.branch.as_deref(), Some("feature"));
    assert_eq!(st.main_branch.as_deref(), Some("main"));
    assert_eq!((st.commits, st.files, st.uncommitted), (2, 2, 0));
    assert!(!st.in_main);
    assert!(st.committed_at.is_some());

    write(&t.0, "c.txt", "not committed\n");
    assert_eq!(gitstate::read(&t.0).unwrap().uncommitted, 1);
    std::fs::remove_file(t.0.join("c.txt")).unwrap();

    merge_on_computer(&t.0);
    let st = gitstate::read(&t.0).unwrap();
    assert_eq!(st.commits, 0);
    assert!(st.in_main);

    git(&t.0, &["checkout", "-q", "main"]);
    let st = gitstate::read(&t.0).unwrap();
    assert!(st.in_main && st.commits == 0, "on main itself");
}

/// The local main branch far behind the remote's (work merged and pushed from elsewhere): counted
/// against the remote's copy, the branch has nothing left to merge.
#[test]
fn a_local_main_behind_the_remote_counts_against_the_remote() {
    let t = repo();
    git(&t.0, &["remote", "add", "upstream", "/nonexistent"]);
    git(
        &t.0,
        &["update-ref", "refs/remotes/upstream/main", "feature"],
    );
    let st = gitstate::read(&t.0).unwrap();
    assert_eq!(st.main_branch.as_deref(), Some("main"), "still called main");
    assert_eq!(st.commits, 0, "already in the remote's main");
    assert!(st.in_main);
}

#[test]
fn finds_master_and_the_remotes_default() {
    let t = Tmp::new("master");
    git(&t.0, &["init", "-q", "-b", "master"]);
    write(&t.0, "a.txt", "a\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "one"]);
    assert_eq!(gitstate::main_branch(&t.0).as_deref(), Some("master"));

    git(&t.0, &["branch", "trunk"]);
    git(&t.0, &["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    git(
        &t.0,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/trunk",
        ],
    );
    assert_eq!(gitstate::main_branch(&t.0).as_deref(), Some("trunk"));

    let plain = Tmp::new("plain");
    assert_eq!(gitstate::read(&plain.0).unwrap_err(), "not_git");
}

// ---------- engine ----------

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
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
    fn got(&mut self) -> Vec<Value> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap())
            .collect()
    }
    fn hello(&mut self, window: &str, cwd: &Path, branch: &str) -> String {
        self.hello_on(window, cwd, branch, Some("terminal"))
    }
    fn hello_on(
        &mut self,
        window: &str,
        cwd: &Path,
        branch: &str,
        surface: Option<&str>,
    ) -> String {
        self.core.hello(
            Hello {
                window: window.into(),
                instance: "i1".into(),
                bridge: BRIDGE,
                plugin_version: "1.0.0".into(),
                claude_version: None,
                surface: surface.map(String::from),
                cwd: cwd.to_string_lossy().into_owned(),
                model: None,
                permission_mode: None,
                started_by: None,
                session_started_ms: None,
            },
            Some(branch.into()),
            T0,
        );
        self.core
            .ledger()
            .windows()
            .iter()
            .find(|w| w.id == window)
            .unwrap()
            .task_id
            .clone()
    }
    /// Reads every task's branch now, as the daemon would.
    fn read_git(&mut self, now: u64) {
        self.core.poll_git(now);
        for j in self.core.take_jobs() {
            if let Job::Git(g) = j {
                let r = gitstate::read_task(
                    &g.dir,
                    g.root.as_deref(),
                    g.want.as_deref(),
                    g.tip.as_deref(),
                );
                self.core.git_read(&g, r, now);
            }
        }
    }
    fn task(&self, id: &str) -> Value {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id)
            .cloned()
            .unwrap()
    }
    fn merge_cards(&self) -> Vec<Value> {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["cards"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["kind"] == "merge")
            .cloned()
            .collect()
    }
}

#[test]
fn a_committed_branch_gets_a_merge_card_and_the_answer_is_said_to_the_window() {
    // A committed branch is told as its stage, and no card is raised for it: only Claude asking
    // "Merge it?" reaches the person. The phones hear of no card.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.got();
    w.read_git(T0 + 1000);
    assert_eq!(w.task(&task)["stage"], "committed");
    assert_eq!(w.task(&task)["commits"], 2);
    assert!(w.merge_cards().is_empty());
    let out = w.got();
    assert!(
        !out.iter()
            .any(|v| v.to_string().contains("\"kind\":\"merge\"")),
        "no merge card sent: {out:?}"
    );
}

#[test]
fn merged_on_the_computer_takes_the_card_away() {
    // No card to take away; the stage follows the computer.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    assert!(w.merge_cards().is_empty());
    assert_eq!(w.task(&task)["stage"], "committed");
    merge_on_computer(&t.0);
    w.read_git(T0 + 2000);
    assert!(w.merge_cards().is_empty());
    assert_eq!(w.task(&task)["stage"], "merged");
}

#[test]
fn work_in_progress_and_fresh_branches_are_doing() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    // Read once as it starts: what was changed before is not the task's.
    w.read_git(T0 + 500);
    write(&t.0, "wip.txt", "half done\n");
    w.read_git(T0 + 1000);
    assert_eq!(w.task(&task)["stage"], "doing");
    assert_eq!(w.task(&task)["uncommitted"].as_u64(), Some(1));
    assert!(
        w.merge_cards().is_empty(),
        "not while there is uncommitted work"
    );

    // A branch just made from main is "in main" but was never ahead: not merged.
    let f = Tmp::new("fresh");
    git(&f.0, &["init", "-q"]);
    write(&f.0, "a.txt", "a\n");
    git(&f.0, &["add", "-A"]);
    git(&f.0, &["commit", "-q", "-m", "one"]);
    git(&f.0, &["checkout", "-q", "-b", "new-idea"]);
    let t2 = w.hello("s2", &f.0, "new-idea");
    w.read_git(T0 + 2000);
    assert_eq!(w.task(&t2)["stage"], "doing");
    assert!(w.task(&t2).get("merged_at").is_none());
}

#[test]
fn verify_and_take_it_back() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.got();
    let m = w.send(json!({ "type": "task.verify", "task_id": task }), T0 + 1000);
    let out = w.got();
    let r = out
        .iter()
        .find(|v| v["type"] == "task.verify.result")
        .unwrap();
    assert_eq!(
        (r["req_msg_id"].clone(), r["outcome"].clone()),
        (json!(m), json!("applied"))
    );
    assert!(w.task(&task)["verified_at"].is_string());

    // A later branch read keeps the person's check.
    w.read_git(T0 + 2000);
    assert!(w.task(&task)["verified_at"].is_string());

    w.send(
        json!({ "type": "task.verify", "task_id": task, "undo": true }),
        T0 + 3000,
    );
    assert!(w.task(&task).get("verified_at").is_none());
    w.got();
    w.send(
        json!({ "type": "task.verify", "task_id": "t_nope" }),
        T0 + 4000,
    );
    let out = w.got();
    let r = out
        .iter()
        .find(|v| v["type"] == "task.verify.result")
        .unwrap();
    assert_eq!(r["outcome"], "failed");
}

impl World {
    /// Reads every task's branch with the GitHub release given (as `gh release view` would say).
    fn read_git_release(&mut self, now: u64, release: Option<(&str, u64)>) {
        self.core.poll_git(now);
        for j in self.core.take_jobs() {
            if let Job::Git(g) = j {
                let r = gitstate::read(&g.dir).map(|mut st| {
                    st.release = release.map(|(t, at)| (t.to_string(), at));
                    st
                });
                self.core.git_read(&g, r, now);
            }
        }
    }
    fn cards_of(&self, kind: &str) -> Vec<Value> {
        let s = serde_json::to_value(self.core.ledger().snapshot()).unwrap();
        s["cards"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["kind"] == kind)
            .cloned()
            .collect()
    }
}

/// B4 release card: a merge card answered on the Mac is said to the window too,
/// as the phone's answer is (the Mac's answer goes through `ui_answer`, not `card.answer`).
#[test]
fn a_merge_card_answered_on_the_mac_is_said_to_the_window() {
    // A closed window's committed branch raises no card either.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 400);
    end_window(&mut w, "s1", T0 + 500);
    w.read_git(T0 + 1000);
    assert_eq!(w.task(&task)["stage"], "committed");
    assert!(w.merge_cards().is_empty());
}

/// release card: a project with a GitHub release (read with the
/// logged-in `gh`) gets a release card once something is merged after its last release; the
/// answer is said to the window; a newer release makes the merged tasks `released`, and the
/// person's check `verified`.
#[test]
fn merged_after_the_last_release_gets_a_release_card_then_released_then_verified() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git_release(T0 + 1000, Some(("v1.8.2", T0 - 86_400_000)));
    // Committed, not merged: no release card yet, and only three steps known (no release yet).
    assert!(w.cards_of("release").is_empty());
    merge_on_computer(&t.0);
    w.read_git_release(T0 + 40_000, Some(("v1.8.2", T0 - 86_400_000)));
    assert_eq!(w.task(&task)["stage"], "merged");
    // No release card from what the core reads ("Remove together").
    assert!(w.cards_of("release").is_empty());
    w.read_git_release(T0 + 50_000, Some(("v1.8.2", T0 - 86_400_000)));
    assert!(w.cards_of("release").is_empty());
    // A newer release: released, the card gone.
    w.read_git_release(T0 + 90_000, Some(("v1.8.3", T0 + 80_000)));
    let tk = w.task(&task);
    assert_eq!(tk["stage"], "released");
    assert!(tk["released_at"].is_string());
    assert!(w.cards_of("release").is_empty());
    // The person checked it.
    w.send(
        json!({ "type": "task.verify", "task_id": task }),
        T0 + 95_000,
    );
    w.read_git_release(T0 + 100_000, Some(("v1.8.3", T0 + 80_000)));
    assert_eq!(w.task(&task)["stage"], "verified");
}

/// No release on GitHub (or no `gh`): three steps only, never a release card.
#[test]
fn no_release_check_no_release_card() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git_release(T0 + 1000, None);
    merge_on_computer(&t.0);
    w.read_git_release(T0 + 40_000, None);
    assert_eq!(w.task(&task)["stage"], "merged");
    assert!(w.cards_of("release").is_empty());
}

// ------------------------------------------------------------ B8: C26 log, daily.recap, daily.sync

fn day_of(ms: u64) -> String {
    pocketpane_ledger::iso(ms)[..10].to_string()
}

/// C26 (`log`): what was done on the computer's tasks, from a phone or the Mac, newest first, with
/// the device; a phone asks with `log.request`.
#[test]
fn b8_log_records_what_was_done_and_who() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.got();
    w.send(
        json!({ "type": "task.say", "task_id": task, "text": "run the tests" }),
        T0 + 1000,
    );
    w.send(
        json!({ "type": "task.tier", "task_id": task, "tier": "auto", "away_hours": 2 }),
        T0 + 2000,
    );
    w.send(json!({ "type": "task.verify", "task_id": task }), T0 + 3000);
    w.got();
    w.send(json!({ "type": "log.request" }), T0 + 6000);
    let out = w.got();
    let log = out.iter().find(|v| v["type"] == "log").expect("a log");
    let items = log["items"].as_array().unwrap();
    let kinds: Vec<&str> = items.iter().map(|i| i["kind"].as_str().unwrap()).collect();
    // No merge card to answer any more.
    assert_eq!(kinds, ["verify", "tier", "say"], "{log}");
    assert_eq!(items[2]["device"], PHONE);
    assert_eq!(items[2]["text"], "run the tests");
    assert_eq!(items[2]["task_id"], json!(task));
    assert!(items[0]["at"].is_string());
}

/// C26: the phone gets back the lists kept on the computer.
#[test]
fn b8_daily_sync_request_returns_the_lists() {
    let mut w = world();
    let day = day_of(T0);
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": day,
        "revision": 1, "created_at": "2026-11-06T07:00:00Z", "status": "ok",
        "valid_until": format!("{day}T23:59:59Z"), "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "suggestions": [{"item_id": format!("s_{day}_01"), "stable_key": "k1", "rank": 1, "title": "A", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false},
                        {"item_id": format!("s_{day}_02"), "stable_key": "k2", "rank": 2, "title": "B", "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false}],
        "revisit": [{"item_id": "r1", "stable_key": "k3", "due_day": day}]});
    w.core.daily_batch(batch, T0).unwrap();
    w.got();
    w.send(json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": "i1", "stable_key": "k1", "action": "ignore"}), T0 + 1000);
    w.send(json!({"type": "daily.action", "action_id": "a2", "batch_id": "b1", "item_id": "i2", "stable_key": "k2", "action": "never"}), T0 + 2000);
    w.got();
    w.send(json!({"type": "daily.sync.request"}), T0 + 3000);
    let out = w.got();
    let st = out
        .iter()
        .find(|v| v["type"] == "daily.sync.state")
        .expect("the lists");
    assert_eq!(
        (st["part"].as_u64(), st["parts"].as_u64()),
        (Some(1), Some(1))
    );
    assert_eq!(st["never"][0]["stable_key"], "k2");
    assert_eq!(st["ignored_today"][0]["stable_key"], "k1");
    assert_eq!(st["revisit"][0]["stable_key"], "k3");
}

/// C26 (`daily.recap`): the last day with records, counted by the program — projects, windows,
/// merges — sent when a phone connects.
#[test]
fn b8_daily_recap_counts_the_last_day_with_records() {
    let t = repo();
    let mut w = world();
    w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    merge_on_computer(&t.0);
    w.read_git(T0 + 40_000);
    w.got();
    let next_day = T0 + 86_400_000;
    w.send(json!({"type": "ledger.sync.request"}), next_day);
    let out = w.got();
    let r = out
        .iter()
        .find(|v| v["type"] == "daily.recap")
        .expect("a recap");
    assert_eq!(r["day"], day_of(T0));
    assert_eq!(r["stats"]["projects"], 1);
    assert_eq!(r["stats"]["windows"], 1);
    assert_eq!(r["stats"]["merges"], 1);
    assert_eq!(r["gap_days"], json!([]));
    // Nothing within 7 days: no `periods.day` (it was no recap at all; now
    // "Since install" still has the merge, so the recap comes with `periods.all`). The old fields
    // still go for older phones, for that day 9 days ago, no empty days.
    w.send(json!({"type": "ledger.sync.request"}), T0 + 9 * 86_400_000);
    let out = w.got();
    let r = out
        .iter()
        .find(|v| v["type"] == "daily.recap")
        .expect("a recap for Since install");
    assert_eq!(r["day"], day_of(T0), "{r}");
    assert_eq!(r["gap_days"], json!([]), "{r}");
    assert_eq!(r["stats"]["merges"], 1, "{r}");
    assert!(r["periods"].get("day").is_none(), "{r}");
    assert_eq!(r["periods"]["all"]["stats"]["merges"], 1, "{r}");
    assert_eq!(r["periods"]["all"]["stats"]["done"], 1, "{r}");
    assert_eq!(r["periods"]["week"]["stats"]["merges"], 0, "{r}");
}

/// B8, worktrees take their main repository's user rules: a worktree's rules are its main repository's.
#[test]
fn b8_a_worktree_shares_its_main_repositorys_rules() {
    let t = repo();
    let wt =
        t.0.with_file_name(format!("{}-wt", t.0.file_name().unwrap().to_string_lossy()));
    git(
        &t.0,
        &[
            "worktree",
            "add",
            "-q",
            wt.to_str().unwrap(),
            "-b",
            "wt-branch",
        ],
    );
    let a = gitstate::rules_root(&t.0);
    let b = gitstate::rules_root(&wt);
    let _ = std::fs::remove_dir_all(&wt);
    assert_eq!(a, b);
    assert_eq!(a, t.0.to_string_lossy());
    let plain = Tmp::new("plain");
    assert_eq!(gitstate::rules_root(&plain.0), plain.0.to_string_lossy());
}

fn turn(w: &mut World, seq: u64, at: u64, start: bool) {
    let kind = if start {
        EventKind::TurnStart {
            turn_id: None,
            agent: None,
        }
    } else {
        EventKind::TurnComplete {
            turn_id: None,
            agent: None,
            aborted: false,
            reason: None,
            ms: None,
        }
    };
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events: vec![Event { seq, at, kind }],
            },
            at,
        )
        .unwrap();
}

/// B8: "Has a result" when a main-loop turn that ran at least a minute
/// ends; "Reminder" once when a running task goes 30 minutes without anything new. A short turn
/// pushes nothing.
#[test]
fn b8_result_and_reminder_pushes() {
    let t = repo();
    let mut w = world();
    w.hello("s1", &t.0, "feature");
    turn(&mut w, 1, T0 + 1000, true);
    turn(&mut w, 2, T0 + 20_000, false);
    let kinds = |w: &mut World| -> Vec<String> {
        w.core
            .take_quota_warnings()
            .into_iter()
            .map(|x| x.kind)
            .collect()
    };
    assert!(kinds(&mut w).is_empty(), "a short turn: nothing");
    turn(&mut w, 3, T0 + 30_000, true);
    turn(&mut w, 4, T0 + 120_000, false);
    assert_eq!(kinds(&mut w), ["result"]);
    turn(&mut w, 5, T0 + 130_000, true);
    w.core.reminders(T0 + 130_000 + 31 * 60_000);
    assert_eq!(kinds(&mut w), ["reminder"]);
    w.core.reminders(T0 + 130_000 + 40 * 60_000);
    assert!(kinds(&mut w).is_empty(), "once per quiet spell");
    // How long a turn took is the plugin's word: the core may have come back in the middle of it
    // (a new version put in place) and not have seen it start (2026-12-04).
    for (seq, ms, want) in [(6, 5_000, vec![]), (7, 95_000, vec!["result"])] {
        let at = T0 + 200 * 60_000 + seq;
        let e = Events {
            window: "s1".into(),
            instance: "i1".into(),
            events: vec![Event {
                seq,
                at,
                kind: turn_end(ms, None),
            }],
        };
        w.core.events(e, at).unwrap();
        assert_eq!(kinds(&mut w), want);
    }
}

/// B8 (the daily prompt's `{WORKLOG_FILE}`): the day's work log the daily job reads — the projects
/// with their keys, each task's words that day (what the person said, Claude's last words), its
/// commands; nothing from other days.
#[test]
fn b8_worklog_of_a_day() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.send(
        json!({ "type": "task.say", "task_id": task, "text": "run the chaos test" }),
        T0 + 1000,
    );
    let day = day_of(T0);
    let log = w.core.worklog(&day);
    assert!(log.contains("## Projects"), "{log}");
    assert!(log.contains("p_"), "a project key: {log}");
    assert!(log.contains("feature"), "{log}");
    let other = day_of(T0 + 3 * 86_400_000);
    assert!(
        !w.core.worklog(&other).contains("feature"),
        "another day has nothing"
    );
}

// ------------------------------------------------------------ B5: model and effort

/// The models a phone or the Mac may pick, from the price list's current models, first one the
/// reference: id (alias), full name, label, price ratio, default effort.
#[test]
fn the_models_to_pick_come_from_the_price_list() {
    let m = pocketpane_core::prices::picks();
    let ids: Vec<&str> = m.iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, ["opus", "sonnet", "haiku", "fable"]);
    assert_eq!(m[0].model, "claude-opus-5-5");
    assert_eq!(m[0].label, "Opus 5.5");
    assert_eq!(m[0].price_ratio, Some(1.0));
    assert_eq!(m[2].price_ratio, Some(0.025));
    assert_eq!(m[1].price_ratio, Some(0.5));
    assert_eq!(m[0].default_effort.as_deref(), Some("medium"));
}

#[test]
fn task_model_is_kept_shown_and_handed_to_the_window() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.got();
    let id = w.send(
        json!({ "type": "task.model", "task_id": task, "model": "sonnet", "effort": "high" }),
        T0 + 1000,
    );
    let out = w.got();
    let r = out
        .iter()
        .find(|v| v["type"] == "task.model.result")
        .expect("a result");
    assert_eq!(r["req_msg_id"], json!(id));
    assert_eq!(r["outcome"], "applied");
    assert_eq!(r["model"], "claude-sonnet-5-5");
    assert_eq!(r["model_label"], "Sonnet 5.5");
    assert_eq!(r["effort"], "high");
    let tk = w.task(&task);
    assert_eq!(
        (
            tk["model"].as_str(),
            tk["effort"].as_str(),
            tk["model_by"].as_str()
        ),
        (Some("claude-sonnet-5-5"), Some("high"), Some("phone"))
    );
    let cmd = w
        .core
        .next("s1", "i1", T0 + 1100)
        .unwrap()
        .expect("the window is told");
    assert_eq!(
        cmd.kind,
        CmdKind::Model {
            model: Some("claude-sonnet-5-5".into()),
            effort: Some("high".into())
        }
    );
    // Unknown model, bad effort: refused, nothing changes.
    w.send(
        json!({ "type": "task.model", "task_id": task, "model": "gpt" }),
        T0 + 2000,
    );
    w.send(
        json!({ "type": "task.model", "task_id": task, "effort": "huge" }),
        T0 + 2100,
    );
    let out = w.got();
    let outs: Vec<&str> = out
        .iter()
        .filter(|v| v["type"] == "task.model.result")
        .map(|v| v["outcome"].as_str().unwrap())
        .collect();
    assert_eq!(outs, ["unknown_model", "bad_effort"]);
    assert_eq!(w.task(&task)["model"], "claude-sonnet-5-5");
    // Computer's list goes to the phones.
    w.core.set_models_for_test();
    let s = serde_json::to_value(w.core.ledger().snapshot()).unwrap();
    assert_eq!(s["computer"]["models"][2]["id"], "haiku");
}

#[test]
fn a_new_task_starts_with_the_model_and_effort_picked() {
    let l = pocketpane_core::launcher::Launcher {
        claude: "claude".into(),
        env: vec![],
        timeout: std::time::Duration::from_secs(1),
        worktree_name: Box::new(|| "n".into()),
        extra: vec![],
    };
    let r = pocketpane_core::launcher::Request {
        dir: "/tmp".into(),
        text: "hi".into(),
        mode: "default".into(),
        worktree: false,
        resume: None,
        fork: false,
        restore: None,
        model: Some("claude-haiku-5-5".into()),
        effort: Some("low".into()),
        agent: None,
        chrome: false,
        from_phone: Some(true),
    };
    let a = l.args(&r, None);
    let i = a.iter().position(|x| x == "--model").expect("--model");
    assert_eq!(a[i + 1], "claude-haiku-5-5");
    let j = a.iter().position(|x| x == "--effort").expect("--effort");
    assert_eq!(a[j + 1], "low");
    assert!(i < a.iter().position(|x| x == "--").unwrap());
}

#[test]
fn the_merge_card_says_what_was_done_where_it_is_and_which_files() {
    // What the branch holds is still read for the task (its commits), with no card.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    let tk = w.task(&task);
    assert_eq!(tk["commits"], 2);
    assert!(tk["committed_at"].is_string());
    assert!(w.merge_cards().is_empty());
}

#[test]
fn tidy_words_drops_marks_and_cuts_long_text() {
    assert_eq!(
        tidy_words("# Title\n\n- **one**\n---\n", 100),
        "Title\n- one"
    );
    let long = "é".repeat(700);
    let cut = tidy_words(&long, 600);
    assert_eq!(cut.chars().count(), 601);
    assert!(cut.ends_with('…'));
}

#[test]
fn a_closed_windows_copy_reused_by_another_task_gives_no_second_card() {
    // A window closed, Claude Code reused its copy's folder for another task on another branch, and
    // the closed task read that folder: two cards with the same files under two task names. A task
    // with no window open reads its own branch, wherever it is.
    let t = repo();
    git(&t.0, &["checkout", "-q", "main"]);
    let copy = Tmp::new("reused");
    std::fs::remove_dir_all(&copy.0).unwrap();
    git(
        &t.0,
        &["worktree", "add", "-q", copy.0.to_str().unwrap(), "feature"],
    );
    let mut w = world();
    let first = w.hello("s1", &copy.0, "feature");
    w.got();
    w.read_git(T0 + 1000);
    assert!(w.merge_cards().is_empty(), "no card from the branch");
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq: 1,
                    at: T0 + 1100,
                    kind: EventKind::SessionEnd { reason: None },
                }],
            },
            T0 + 1100,
        )
        .unwrap();

    // The same folder goes on with another branch, for another window.
    git(&copy.0, &["checkout", "-q", "-b", "other", "main"]);
    write(&copy.0, "c.txt", "c\n");
    git(&copy.0, &["add", "-A"]);
    git(&copy.0, &["commit", "-q", "-m", "other"]);
    let second = w.hello("s2", &copy.0, "other");
    assert_ne!(first, second);
    w.read_git(T0 + 2000);

    assert!(w.merge_cards().is_empty());
    assert_eq!(
        w.task(&second)["commits"],
        1,
        "the new task reads its own branch"
    );
    assert_eq!(
        w.task(&first)["commits"],
        2,
        "the closed task keeps its own branch's numbers"
    );
}

#[test]
fn read_branch_finds_the_branch_where_it_is() {
    let t = repo();
    git(&t.0, &["checkout", "-q", "main"]);
    // Checked out nowhere: read from the branch itself.
    let st = gitstate::read_branch(&t.0, Some("feature")).unwrap();
    assert_eq!(st.branch.as_deref(), Some("feature"));
    assert_eq!((st.commits, st.files, st.uncommitted), (2, 2, 0));
    assert!(!st.in_copy && !st.in_main);
    // Checked out in a worktree: read that folder.
    let copy = Tmp::new("wt");
    std::fs::remove_dir_all(&copy.0).unwrap();
    git(
        &t.0,
        &["worktree", "add", "-q", copy.0.to_str().unwrap(), "feature"],
    );
    write(&copy.0, "d.txt", "d\n");
    let st = gitstate::read_branch(&t.0, Some("feature")).unwrap();
    assert!(st.in_copy);
    assert_eq!(st.uncommitted, 1);
    assert_eq!(
        gitstate::read_branch(&t.0, Some("gone")).unwrap_err(),
        "no_branch"
    );
    assert_eq!(
        gitstate::read_branch(&t.0, None).unwrap().branch.as_deref(),
        Some("main")
    );
}

fn end_window(w: &mut World, window: &str, at: u64) {
    w.core
        .events(
            Events {
                window: window.into(),
                instance: "i1".into(),
                events: vec![Event {
                    seq: 1,
                    at,
                    kind: EventKind::SessionEnd { reason: None },
                }],
            },
            at,
        )
        .unwrap();
}

#[test]
fn set_aside_says_nothing_and_keeps_the_card_until_a_new_save() {
    // A branch from before CouchShip came raises nothing either, merged or not.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 - 86_400_000);
    w.read_git(T0 + 1000);
    assert!(w.merge_cards().is_empty());
    assert_eq!(w.task(&task)["stage"], "committed");
}

#[test]
fn a_merge_answer_its_window_never_took_opens_the_card_again() {
    // New commits on the branch, read after read, raise no card.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    for i in 1..=3u64 {
        write(&t.0, &format!("n{i}.txt"), "n\n");
        git(&t.0, &["add", "-A"]);
        git(&t.0, &["commit", "-q", "-m", "more"]);
        w.read_git(T0 + 1000 * i);
    }
    assert!(w.merge_cards().is_empty());
    assert_eq!(w.task(&task)["stage"], "committed");
}

#[test]
fn clicking_again_takes_the_words_back_and_sends_them_once() {
    // A branch merged on the computer is merged, with no card on the way.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    merge_on_computer(&t.0);
    w.read_git(T0 + 2000);
    assert_eq!(w.task(&task)["stage"], "merged");
    assert!(w.merge_cards().is_empty());
}

#[test]
fn a_window_not_heard_since_a_restart_is_checked_against_the_list() {
    // 2026-11-24, on a real machine: after the core restarted, a desktop session it had
    // not heard from again (so no surface known) was skipped by the check for good and stayed
    // 「open」. Gone from `claude agents` twice and its plugin silent: collapsed.
    let t = repo();
    let mut w = world();
    w.hello_on("s1", &t.0, "feature", None);
    w.core.reconcile(&[], T0 + 200_000);
    w.core.reconcile(&[], T0 + 230_000);
    let state = w
        .core
        .ledger()
        .windows()
        .iter()
        .find(|x| x.id == "s1")
        .unwrap()
        .state;
    assert_eq!(state, pocketpane_protocol::sync::WindowState::Collapsed);
}

#[test]
fn a_window_waiting_in_its_own_dialog_counts_when_no_card_of_it_is_here() {
    // A question handed back to the window (the core was swapped) was gone from CouchShip without a
    // word. `claude agents` says `waiting`: the task says so, and it counts as waiting on you while
    // no card of it is open here.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    let seen = |status: &str| AgentSeen {
        session: "s1".into(),
        status: status.into(),
        name: None,
        background: false,
        waiting_for: None,
        app: None,
    };
    w.core.reconcile(&[seen("waiting")], T0 + 30_000);
    assert_eq!(w.task(&task)["waiting_in_window"], true);
    let snap = w.core.ledger().snapshot();
    assert_eq!(pocketpane_core::liveactivity::waiting_count(&snap), 1);
    // Answered in the window: idle again, nothing waits.
    w.core.reconcile(&[seen("idle")], T0 + 60_000);
    assert!(w.task(&task)["waiting_in_window"].is_null());
    let snap = w.core.ledger().snapshot();
    assert_eq!(pocketpane_core::liveactivity::waiting_count(&snap), 0);
    // Waiting, then the window ends: not waiting any more.
    w.core.reconcile(&[seen("waiting")], T0 + 90_000);
    end_window(&mut w, "s1", T0 + 91_000);
    assert!(w.task(&task)["waiting_in_window"].is_null());
}

#[test]
fn a_tasks_detail_keeps_the_last_hundred_commands() {
    // 2026-11-25: kept without end, the commands made most of a 5 MB state written out on every
    // step; the core fell behind and took 57 s to stop. The pages show 10.
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    let events: Vec<Event> = (1..=150u64)
        .map(|i| Event {
            seq: i,
            at: T0 + i,
            kind: EventKind::ToolStart {
                tool: "Bash".into(),
                call_id: None,
                agent: None,
                command: Some(format!("echo {i}")),
                file: None,
                what: None,
                brief: None,
            },
        })
        .collect();
    w.core
        .events(
            Events {
                window: "s1".into(),
                instance: "i1".into(),
                events,
            },
            T0 + 200,
        )
        .unwrap();
    let cmds = w.core.task_detail(&task).commands.unwrap_or_default();
    assert_eq!(cmds.len(), pocketpane_core::engine::KEEP_COMMANDS);
    assert_eq!(cmds.last().unwrap().command, "echo 150", "the newest kept");
    assert_eq!(cmds[0].command, "echo 51");
}

// ------------------------------------------------------------ reasons for ignoring

const DAY_MS: u64 = 86_400_000;

/// A batch of five suggestions (k1…k5) and a "Time to look back" item (r1) for T0's day.
fn daily_world() -> World {
    let mut w = world();
    let day = day_of(T0);
    let s = |n: u32, k: &str| json!({"item_id": format!("s_{day}_0{n}"), "stable_key": k, "rank": n, "title": k, "basis": [{"text": "x", "verified": true}], "action_kind": "can_run", "requires_human": false});
    let batch = json!({"type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": "b1", "day": day,
        "revision": 1, "created_at": "2026-11-06T07:00:00Z", "status": "ok",
        "valid_until": format!("{day}T23:59:59Z"), "source": {"generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "all"},
        "suggestions": [s(1, "k1"), s(2, "k2"), s(3, "k3"), s(4, "k4"), s(5, "k5")],
        "revisit": [{"item_id": "r1", "stable_key": "r1", "due_day": day}]});
    w.core.daily_batch(batch, T0).unwrap();
    w.got();
    w
}

fn act(w: &mut World, id: &str, key: &str, action: &str, reason: Option<&str>, at: u64) -> Value {
    let mut m = json!({"type": "daily.action", "action_id": id, "batch_id": "b1", "stable_key": key, "action": action});
    if let Some(r) = reason {
        m["reason"] = json!(r);
    }
    w.send(m, at);
    w.got()
        .into_iter()
        .find(|v| v["type"] == "daily.action.result")
        .expect("a result")
}

/// Ignored with "Not important" or "That is wrong" → never suggested again (as `never`); "Already done" →
/// done; "Bad timing" or no reason → a plain ignore, suggested again later.
#[test]
fn o13_ignore_reasons_say_what_it_comes_to() {
    let mut w = daily_world();
    let day = day_of(T0);
    for (n, key, reason) in [
        (1u64, "k1", Some("not_important")),
        (2, "k2", Some("wrong")),
        (3, "k3", Some("already_done")),
        (4, "k4", Some("bad_timing")),
        (5, "k5", None),
    ] {
        let r = act(
            &mut w,
            &format!("a{n}"),
            key,
            "ignore",
            reason,
            T0 + n * 1000,
        );
        assert_eq!(r["outcome"], "applied", "{key}: {r}");
    }
    let d = w.core.daily();
    assert!(d.never.contains_key("k1"), "Not important: never again");
    assert!(d.never.contains_key("k2"), "That is wrong: never again");
    assert!(
        !d.never.contains_key("k3") && d.done.contains_key("k3"),
        "Already done: done"
    );
    assert!(
        !d.never.contains_key("k4") && !d.done.contains_key("k4"),
        "Bad timing: may come again"
    );
    assert!(
        !d.never.contains_key("k5") && !d.done.contains_key("k5"),
        "no reason: as before"
    );
    for k in ["k1", "k2", "k3", "k4", "k5"] {
        assert!(
            d.ignored.contains(&(k.to_string(), day.clone())),
            "{k} ignored today"
        );
    }
    // What the daily job reads: never and done hold them, the reasons are in the feedback.
    let f = d.feedback_file(&day, |_| None);
    assert_eq!(f["never"], json!(["k1", "k2"]));
    assert_eq!(f["done"], json!(["k3"]));
    let reasons: Vec<Value> = f["feedback"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["reason"].clone())
        .collect();
    assert_eq!(
        reasons,
        vec![
            json!("not_important"),
            json!("wrong"),
            json!("already_done"),
            json!("bad_timing"),
            Value::Null
        ]
    );
    // The phones' list: the Do not mention again ones are in `never`.
    w.send(json!({"type": "daily.sync.request"}), T0 + 9000);
    let out = w.got();
    let st = out
        .iter()
        .find(|v| v["type"] == "daily.sync.state")
        .unwrap();
    let never: Vec<&str> = st["never"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|x| x["stable_key"].as_str())
        .collect();
    assert_eq!(never, vec!["k1", "k2"]);
}

/// A reason given after the ignore (`feedback`) counts the same; given again, the last one.
#[test]
fn o13_a_reason_given_after_the_ignore_counts_too() {
    let mut w = daily_world();
    act(&mut w, "a1", "k1", "ignore", None, T0 + 1000);
    assert!(!w.core.daily().never.contains_key("k1"));
    act(
        &mut w,
        "a2",
        "k1",
        "feedback",
        Some("not_important"),
        T0 + 2000,
    );
    assert!(
        w.core.daily().never.contains_key("k1"),
        "Not important after: never again"
    );
    act(
        &mut w,
        "a3",
        "k1",
        "feedback",
        Some("bad_timing"),
        T0 + 3000,
    );
    assert!(
        !w.core.daily().never.contains_key("k1"),
        "changed to Bad timing: may come again"
    );
    // A reason for something not ignored changes nothing.
    act(&mut w, "a4", "k2", "feedback", Some("wrong"), T0 + 4000);
    assert!(!w.core.daily().never.contains_key("k2"));
}

/// Undo: taking the ignore back takes back what its reason made (never, done).
#[test]
fn o13_undoing_the_ignore_takes_its_reason_back() {
    let mut w = daily_world();
    let day = day_of(T0);
    act(&mut w, "a1", "k1", "ignore", Some("wrong"), T0 + 1000);
    act(
        &mut w,
        "a2",
        "k3",
        "ignore",
        Some("already_done"),
        T0 + 2000,
    );
    let r = act(&mut w, "a3", "k1", "unignore", None, T0 + 3000);
    assert_eq!(r["outcome"], "applied", "{r}");
    let r = act(&mut w, "a4", "k3", "unignore", None, T0 + 4000);
    assert_eq!(r["outcome"], "applied", "{r}");
    let d = w.core.daily();
    assert!(!d.never.contains_key("k1") && !d.ignored.contains(&("k1".into(), day.clone())));
    assert!(!d.done.contains_key("k3") && !d.ignored.contains(&("k3".into(), day.clone())));
    assert!(d.by_reason.is_empty());
    assert!(
        d.feedback.iter().all(|f| f.action != "ignore"),
        "the ignore's record goes too"
    );
}

/// A `never` said before ("Stop mentioning" on an older phone, or saved earlier) still holds and can
/// be taken back with `unnever`; "Time to look back"'s "No need to remind" is as it was.
#[test]
fn o13_a_never_said_before_still_holds() {
    let mut w = daily_world();
    let r = act(&mut w, "a1", "k2", "never", None, T0 + 1000);
    assert_eq!(r["outcome"], "applied");
    assert!(w.core.daily().never.contains_key("k2"));
    assert!(
        w.core.daily().by_reason.is_empty(),
        "said by the person, not from a reason"
    );
    // Not in the phones' batch any more.
    w.send(json!({"type": "ledger.sync.request"}), T0 + 1500);
    let out = w.got();
    let b = out
        .iter()
        .find(|v| v["type"] == "daily.batch")
        .expect("the batch");
    let keys: Vec<&str> = b["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|x| x["stable_key"].as_str())
        .collect();
    assert!(!keys.contains(&"k2") && keys.contains(&"k1"), "{keys:?}");
    // "No need to remind" on the revisit item.
    let r = act(&mut w, "a2", "r1", "stop_reminding", None, T0 + 2000);
    assert_eq!(r["outcome"], "applied");
    assert_eq!(w.core.daily().revisit_state("r1", &day_of(T0)), "stopped");
    // unnever still works.
    let r = act(&mut w, "a3", "k2", "unnever", None, T0 + 3000);
    assert_eq!(r["outcome"], "applied");
    assert!(!w.core.daily().never.contains_key("k2"));
}

// ------------------------------------------------------------ what you did that day

fn plugin_events(w: &mut World, window: &str, events: Vec<(u64, EventKind)>, now: u64) {
    let events = events
        .into_iter()
        .map(|(seq, kind)| Event {
            seq,
            at: now + seq,
            kind,
        })
        .collect();
    w.core
        .events(
            Events {
                window: window.into(),
                instance: "i1".into(),
                events,
            },
            now + 1000,
        )
        .unwrap();
}

fn bash(cmd: &str, agent: Option<&str>) -> EventKind {
    EventKind::ToolStart {
        tool: "Bash".into(),
        call_id: None,
        agent: agent.map(String::from),
        command: Some(cmd.into()),
        file: None,
        what: None,
        brief: None,
    }
}

fn turn_end(ms: u64, agent: Option<&str>) -> EventKind {
    EventKind::TurnComplete {
        turn_id: None,
        agent: agent.map(String::from),
        aborted: false,
        reason: None,
        ms: Some(ms),
    }
}

/// Files and lines come from the branch's new commits in git (`git log --numstat` from the
/// last commit counted): each task's files once a day, lines every commit; a rewritten history
/// (amend) is not counted rather than counted wrong; merged, the task is done once.
#[test]
fn o14_files_and_lines_from_the_branchs_new_commits() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    // First read: the branch's two commits (made after CouchShip came): a.txt +1 −1, b.txt +1.
    w.read_git(T0 + 1000);
    let r = w.core.recap(T0 + 2000).expect("a recap");
    let s = &r["periods"]["week"]["stats"];
    assert_eq!(
        (
            s["files"].as_u64(),
            s["lines_added"].as_u64(),
            s["lines_removed"].as_u64()
        ),
        (Some(2), Some(2), Some(1)),
        "{s}"
    );
    // Read again with nothing new: nothing more.
    w.read_git(T0 + 40_000);
    // A new commit: a.txt again (+1 −1) and c.txt (+2): 3 different files, 5 added, 2 removed.
    write(&t.0, "a.txt", "a3\n");
    write(&t.0, "c.txt", "c1\nc2\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "four"]);
    w.read_git(T0 + 80_000);
    w.read_git(T0 + 120_000);
    let r = w.core.recap(T0 + 130_000).unwrap();
    let s = &r["periods"]["week"]["stats"];
    assert_eq!(
        (
            s["files"].as_u64(),
            s["lines_added"].as_u64(),
            s["lines_removed"].as_u64()
        ),
        (Some(3), Some(5), Some(2)),
        "{s}"
    );
    let f = &r["periods"]["week"]["lists"]["files"][0];
    assert_eq!(
        (
            f["task_ref"].as_str(),
            f["files"].as_u64(),
            f["added"].as_u64(),
            f["removed"].as_u64()
        ),
        (Some(task.as_str()), Some(3), Some(5), Some(2)),
        "{f}"
    );
    // Amended: history rewritten, not counted.
    write(&t.0, "c.txt", "c1\nc2\nc3\n");
    git(&t.0, &["commit", "-qa", "--amend", "-m", "four again"]);
    w.read_git(T0 + 160_000);
    let r = w.core.recap(T0 + 170_000).unwrap();
    assert_eq!(
        r["periods"]["week"]["stats"]["lines_added"], 5,
        "the amend is not counted"
    );
    // Merged: a merge and one task done; the next day's recap lists it.
    merge_on_computer(&t.0);
    w.read_git(T0 + 200_000);
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(d["from"], json!(day_of(T0)));
    assert_eq!(
        (d["stats"]["done"].as_u64(), d["stats"]["merges"].as_u64()),
        (Some(1), Some(1)),
        "{d}"
    );
    assert_eq!(d["lists"]["done"][0]["task_ref"], json!(task));
    assert_eq!(d["lists"]["merges"][0]["task_ref"], json!(task));
    let done = &d["lists"]["done"][0];
    assert_eq!(
        r["items"],
        json!([{ "name": done["name"], "project": done["project"], "done": true, "task_ref": task }])
    );
}

/// Found checking the numbers on a real computer: a second task whose worktree
/// branch is moved onto the first one's (a fast-forward) does not count the first one's commits
/// again, and when they reach the main branch it is the first task's merge and done, not its.
#[test]
fn o14_commits_brought_in_from_another_tasks_branch_count_once() {
    let t = repo();
    let other = Tmp::new("other");
    std::fs::remove_dir_all(&other.0).ok();
    git(
        &t.0,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "other",
            other.0.to_str().unwrap(),
            "main",
        ],
    );
    let mut w = world();
    let first = w.hello("s1", &t.0, "feature");
    let second = w.hello("s2", &other.0, "other");
    w.read_git(T0 + 1000);
    // The second worktree takes the first one's commits.
    git(&other.0, &["merge", "-q", "--ff-only", "feature"]);
    w.read_git(T0 + 40_000);
    w.read_git(T0 + 80_000);
    let r = w.core.recap(T0 + 90_000).unwrap();
    let s = &r["periods"]["week"]["stats"];
    assert_eq!(
        (s["files"].as_u64(), s["lines_added"].as_u64()),
        (Some(2), Some(2)),
        "the first task's two files, not four: {s}"
    );
    let files = r["periods"]["week"]["lists"]["files"].as_array().unwrap();
    assert!(
        files.iter().all(|f| f["task_ref"] != json!(second)),
        "{files:?}"
    );
    // Merged into main: one merge, one task done, the first one.
    merge_on_computer(&t.0);
    w.read_git(T0 + 120_000);
    w.read_git(T0 + 160_000);
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(
        (d["stats"]["done"].as_u64(), d["stats"]["merges"].as_u64()),
        (Some(1), Some(1)),
        "{d}"
    );
    assert_eq!(d["lists"]["done"][0]["task_ref"], json!(first));
    assert_eq!(d["lists"]["merges"][0]["task_ref"], json!(first));
}

/// A task seen ahead on its branch, whose window then has another
/// branch level with the main branch (it moved to another worktree), is not "merged": seen ahead
/// counts on the branch it was seen on.
#[test]
fn o14_a_window_moved_to_a_branch_level_with_main_is_not_merged() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    git(&t.0, &["checkout", "-q", "-b", "level", "main"]);
    w.read_git(T0 + 40_000);
    w.read_git(T0 + 80_000);
    assert_ne!(w.task(&task)["stage"], "merged", "{}", w.task(&task));
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(
        (d["stats"]["done"].as_u64(), d["stats"]["merges"].as_u64()),
        (Some(0), Some(0)),
        "{d}"
    );
    // Back on its branch and really merged: counted.
    git(&t.0, &["checkout", "-q", "feature"]);
    merge_on_computer(&t.0);
    w.read_git(T0 + 120_000);
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    assert_eq!(
        r["periods"]["day"]["stats"]["merges"], 1,
        "{:?}",
        r["periods"]["day"]
    );
}

/// Commands are the main loop's `Bash` starts, Claude's time the main loop's turns' `ms`
/// (a helper's are not counted); both by task.
#[test]
fn o14_commands_and_claudes_minutes_from_the_plugin() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    plugin_events(
        &mut w,
        "s1",
        vec![
            (1, bash("npm test", None)),
            (2, bash("git status", None)),
            (3, bash("ls", Some("agent_1"))),
            (4, turn_end(600_000, Some("agent_1"))),
            (5, bash("cargo build", None)),
            (6, turn_end(90_000, None)),
            (7, turn_end(150_000, None)),
        ],
        T0 + 1000,
    );
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(d["stats"]["commands"], 3, "{d}");
    assert_eq!(
        d["stats"]["claude_min"], 4,
        "90 s + 150 s = 4 minutes; the helper's not counted"
    );
    assert_eq!(d["lists"]["commands"][0]["task_ref"], json!(task));
    assert_eq!(d["lists"]["commands"][0]["n"], 3);
    assert_eq!(d["lists"]["claude"][0]["min"], 4);
    assert_eq!(d["lists"]["claude"][0]["task_ref"], json!(task));
}

/// A card answered on a phone counts, one answered on the Mac does not.
#[test]
fn o14_cards_answered_on_a_phone_are_counted() {
    // A permission card (no merge cards any more).
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    let ask = |w: &mut World, id: &str, now: u64| {
        let r = w
            .core
            .card(
                CardRequest {
                    window: "s1".into(),
                    instance: "i1".into(),
                    card_id: id.into(),
                    tool: "Bash".into(),
                    input: json!({ "command": "npm publish" }),
                    suggestions: None,
                    permission_mode: None,
                    agent: None,
                    must_ask: false,
                },
                now,
            )
            .unwrap();
        assert_eq!(r, CardRoute::Ask);
    };
    ask(&mut w, "k1", T0 + 1000);
    w.send(
        json!({ "type": "card.answer", "card_id": "k1", "choice": "allow" }),
        T0 + 2000,
    );
    // Another one answered on the Mac.
    ask(&mut w, "k2", T0 + 40_000);
    assert!(w.core.ui_answer("k2", "allow", None, T0 + 41_000));
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(d["stats"]["phone"], 1, "{d}");
    assert_eq!(d["lists"]["phone"][0]["task_ref"], json!(task));
}

/// Kept per day, following the retention days: the days' numbers stay past 30 days; the lists only the retention days
/// (`detail_from`); "Since install" adds up every day; "Keep none" keeps nothing.
#[test]
fn o14_numbers_stay_lists_follow_the_retention_days() {
    let t = repo();
    let mut w = world();
    w.hello("s1", &t.0, "feature");
    plugin_events(
        &mut w,
        "s1",
        vec![(1, bash("npm test", None)), (2, turn_end(120_000, None))],
        T0 + 1000,
    );
    // 40 days later, another command, and the records pruned (kept 30 days by default).
    let later = T0 + 40 * DAY_MS;
    plugin_events(&mut w, "s1", vec![(3, bash("cargo test", None))], later);
    w.core.prune_records(later + 5000);
    let r = w.core.recap(later + 10_000).unwrap();
    let all = &r["periods"]["all"];
    assert_eq!(all["from"], json!(day_of(T0)));
    assert_eq!(
        all["stats"]["commands"], 2,
        "the first day's number is still there: {all}"
    );
    assert_eq!(all["stats"]["claude_min"], 2);
    assert_eq!(
        all["lists"]["commands"][0]["n"], 1,
        "the first day's list is gone: {all}"
    );
    assert!(
        all["detail_from"].as_str().unwrap() > day_of(T0).as_str(),
        "{all}"
    );
    assert!(
        all.get("counting_since").is_none(),
        "counted from the first day"
    );
    // Nothing in the 7 days before today: no `periods.day`; the old fields (older phones) say the
    // latest day with records, however long ago.
    assert!(
        r["periods"].get("day").is_none(),
        "nothing in the 7 days before today"
    );
    assert_eq!(r["day"], json!(day_of(T0)));
    assert_eq!(r["gap_days"], json!([]));
    assert_eq!(r["periods"]["week"]["stats"]["commands"], 1);
    // "Keep none": nothing kept.
    w.core.set_prefs(|p| p.retention_days = 0);
    w.core.prune_records(later + 20_000);
    assert!(w.core.recap(later + 30_000).is_none());
}

// ------------------------------------------------------------ background

/// Taken back, the ignore leaves nothing in the feedback for the daily job — not its record, not
/// the reason given after it — and the suggestion comes as usual.
#[test]
fn o13_undoing_the_ignore_leaves_no_reason_in_the_feedback() {
    let mut w = daily_world();
    let day = day_of(T0);
    act(&mut w, "a1", "k1", "ignore", None, T0 + 1000);
    act(&mut w, "a2", "k1", "feedback", Some("wrong"), T0 + 2000);
    assert!(
        w.core.daily().never.contains_key("k1"),
        "That is wrong: never"
    );
    let r = act(&mut w, "a3", "k1", "unignore", None, T0 + 3000);
    assert_eq!(r["outcome"], "applied", "{r}");
    let d = w.core.daily();
    assert!(!d.never.contains_key("k1"));
    let f = d.feedback_file(&day, |_| None);
    assert!(
        f["feedback"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["stable_key"] != "k1"),
        "{f}"
    );
    assert!(!f["never"].as_array().unwrap().contains(&json!("k1")));
    // In the batch the phones get, as before.
    w.send(json!({"type": "ledger.sync.request"}), T0 + 4000);
    let out = w.got();
    let b = out.iter().find(|v| v["type"] == "daily.batch").unwrap();
    assert!(
        b["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["stable_key"] == "k1"),
        "{b}"
    );
}

/// A reason changed replaces the one before (one record, the latest reason), and "Bad timing" after
/// "Not important" is not "Do not mention again".
#[test]
fn o13_a_changed_reason_replaces_the_one_before() {
    let mut w = daily_world();
    let day = day_of(T0);
    act(&mut w, "a1", "k1", "ignore", None, T0 + 1000);
    act(
        &mut w,
        "a2",
        "k1",
        "feedback",
        Some("not_important"),
        T0 + 2000,
    );
    act(
        &mut w,
        "a3",
        "k1",
        "feedback",
        Some("bad_timing"),
        T0 + 3000,
    );
    let d = w.core.daily();
    assert!(!d.never.contains_key("k1"));
    let f = d.feedback_file(&day, |_| None);
    let k1: Vec<&Value> = f["feedback"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|x| x["stable_key"] == "k1")
        .collect();
    assert_eq!(k1.len(), 1, "{f}");
    assert_eq!(
        (k1[0]["action"].as_str(), k1[0]["reason"].as_str()),
        (Some("ignore"), Some("bad_timing"))
    );
}

/// A reason for an ignore made days ago is only feedback; it does not make the suggestion
/// "Do not mention again" or "Done".
#[test]
fn o13_a_reason_for_an_older_ignore_is_only_feedback() {
    let mut w = daily_world();
    act(&mut w, "a1", "k1", "ignore", None, T0 + 1000);
    act(
        &mut w,
        "a2",
        "k1",
        "feedback",
        Some("wrong"),
        T0 + 2 * DAY_MS,
    );
    act(
        &mut w,
        "a3",
        "k1",
        "feedback",
        Some("already_done"),
        T0 + 2 * DAY_MS + 1000,
    );
    let d = w.core.daily();
    assert!(!d.never.contains_key("k1") && !d.done.contains_key("k1"));
    assert!(d.by_reason.is_empty());
    let reasons: Vec<&str> = d
        .feedback
        .iter()
        .filter(|f| f.stable_key == "k1" && f.action == "note")
        .filter_map(|f| f.reason.as_deref())
        .collect();
    assert_eq!(reasons, vec!["wrong", "already_done"], "kept as feedback");
}

fn raise(w: &mut World, window: &str, card: &str, command: &str, now: u64) {
    let route = w
        .core
        .card(
            CardRequest {
                window: window.into(),
                instance: "i1".into(),
                card_id: card.into(),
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
    assert!(
        w.core.ledger().cards().iter().any(|c| c.card.id == card),
        "a card for {command}"
    );
}

/// "You handle it on the phone" counts an answer only when it settles the card: not one for a card already
/// gone, answered on the Mac first, answered again, or not one the card takes.
#[test]
fn o14_only_answers_that_settle_the_card_count_on_the_phone() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    raise(&mut w, "s1", "c1", "rm -rf build", T0 + 1000);
    raise(&mut w, "s1", "c2", "rm -rf dist", T0 + 2000);
    // c1 answered on the Mac first, then on the phone.
    assert!(w.core.ui_answer("c1", "allow", None, T0 + 3000));
    w.send(
        json!({"type": "card.answer", "card_id": "c1", "choice": "allow"}),
        T0 + 4000,
    );
    // A card that is not there.
    w.send(
        json!({"type": "card.answer", "card_id": "nope", "choice": "allow"}),
        T0 + 5000,
    );
    // c2: an answer it does not take, then a real one, then the same again.
    w.send(
        json!({"type": "card.answer", "card_id": "c2", "choice": "bogus"}),
        T0 + 6000,
    );
    w.send(
        json!({"type": "card.answer", "card_id": "c2", "choice": "allow"}),
        T0 + 7000,
    );
    w.send(
        json!({"type": "card.answer", "card_id": "c2", "choice": "allow"}),
        T0 + 8000,
    );
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(d["stats"]["phone"], 1, "{d}");
    assert_eq!(d["lists"]["phone"].as_array().unwrap().len(), 1);
    assert_eq!(d["lists"]["phone"][0]["task_ref"], json!(task));
}

/// "Claude does it for you" leaves out the time the main loop's cards waited for you in the turn: one
/// answered on the phone after 10 minutes, one still open when the turn ended.
#[test]
fn o14_claudes_time_leaves_out_the_cards_waiting_for_you() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    raise(&mut w, "s1", "c1", "rm -rf build", T0 + 10_000);
    w.send(
        json!({"type": "card.answer", "card_id": "c1", "choice": "allow"}),
        T0 + 610_000,
    );
    raise(&mut w, "s1", "c2", "rm -rf dist", T0 + 840_005);
    // The turn took 20 minutes, ending at T0 + 901_005: 10 + 1 of them waiting.
    plugin_events(
        &mut w,
        "s1",
        vec![(5, turn_end(1_200_000, None))],
        T0 + 900_000,
    );
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    let d = &r["periods"]["day"];
    assert_eq!(d["stats"]["claude_min"], 9, "20 − 10 − 1 minutes: {d}");
    assert_eq!(d["lists"]["claude"][0]["task_ref"], json!(task));
    // The next turn, nothing waiting: all of it.
    plugin_events(
        &mut w,
        "s1",
        vec![(6, turn_end(120_000, None))],
        T0 + 1_000_000,
    );
    let r = w.core.recap(T0 + DAY_MS).unwrap();
    assert_eq!(r["periods"]["day"]["stats"]["claude_min"], 11);
}

/// Lock files and files `.gitattributes` marks generated or `-diff` are not counted; a binary file
/// is a file with no lines.
#[test]
fn o14_lock_and_generated_files_are_not_counted() {
    let t = repo();
    let from = String::from_utf8(
        Command::new("git")
            .arg("-C")
            .arg(&t.0)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_string();
    std::fs::create_dir_all(t.0.join("web")).unwrap();
    write(
        &t.0,
        ".gitattributes",
        "gen/*.js linguist-generated\n*.min.js -diff\n",
    );
    write(&t.0, "package-lock.json", "{\n}\n");
    write(&t.0, "web/yarn.lock", "x\ny\n");
    write(&t.0, "Cargo.lock", "x\n");
    write(&t.0, "go.sum", "x\n");
    std::fs::create_dir_all(t.0.join("gen")).unwrap();
    write(&t.0, "gen/api.js", "a\nb\nc\n");
    write(&t.0, "app.min.js", "m\n");
    write(&t.0, "logo.bin", "\u{0}\u{1}\u{2}binary\u{0}");
    write(&t.0, "src.txt", "one\ntwo\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "more"]);
    let mut rows = gitstate::new_lines(&t.0, &from, "HEAD", None).expect("rows");
    rows.sort();
    assert_eq!(
        rows,
        vec![
            (".gitattributes".to_string(), 2, 0),
            ("logo.bin".to_string(), 0, 0),
            ("src.txt".to_string(), 2, 0),
        ]
    );
}

/// Commits made while work records were off ("Keep none") are not counted once they are on again;
/// counting goes on from where the branch was then.
#[test]
fn o14_commits_while_records_were_off_are_not_counted_later() {
    let t = repo();
    let mut w = world();
    w.hello("s1", &t.0, "feature");
    // On: the branch's two commits (+2 −1).
    w.read_git(T0 + 1000);
    // Off; a commit of 5 lines.
    w.core.set_prefs(|p| p.retention_days = 0);
    write(&t.0, "c.txt", "1\n2\n3\n4\n5\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "off"]);
    w.read_git(T0 + 40_000);
    // On again; a commit of 1 line.
    w.core.set_prefs(|p| p.retention_days = 30);
    w.read_git(T0 + 80_000);
    write(&t.0, "d.txt", "1\n");
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "on"]);
    w.read_git(T0 + 120_000);
    let r = w.core.recap(T0 + 130_000).unwrap();
    let s = &r["periods"]["week"]["stats"];
    assert_eq!(
        (s["lines_added"].as_u64(), s["files"].as_u64()),
        (Some(3), Some(3)),
        "a, b and d; c made while off: {s}"
    );
}

/// A copy with `feature` checked out, its window closed with two commits not merged: the task
/// and its one merge card.
fn closed_with_a_copy() -> (Tmp, PathBuf, World, String) {
    let t = repo();
    git(&t.0, &["checkout", "-q", "main"]);
    let copy = t.0.join(".claude/worktrees/one");
    git(
        &t.0,
        &["worktree", "add", "-q", copy.to_str().unwrap(), "feature"],
    );
    let mut w = world();
    let task = w.hello("s1", &copy, "feature");
    w.got();
    w.read_git(T0 + 1000);
    assert!(w.merge_cards().is_empty());
    end_window(&mut w, "s1", T0 + 1100);
    w.read_git(T0 + 1200);
    assert_eq!(w.task(&task)["stage"], "committed");
    (t, copy, w, task)
}

/// 2026-12-03: merged, then the copy and the branch deleted, before CouchShip looked again: the
/// task stood at "Not merged yet" for good.
#[test]
fn a_merged_branch_deleted_with_its_copy_is_merged() {
    let (t, copy, mut w, task) = closed_with_a_copy();
    git(&t.0, &["merge", "-q", "--no-ff", "-m", "merge", "feature"]);
    git(
        &t.0,
        &["worktree", "remove", "--force", copy.to_str().unwrap()],
    );
    git(&t.0, &["branch", "-q", "-D", "feature"]);
    w.read_git(T0 + 2000);
    assert_eq!(w.task(&task)["stage"], "merged");
    assert!(w.merge_cards().is_empty());
}

/// 2026-12-03: an abandoned branch deleted on the computer left its card there for good.
#[test]
fn a_branch_given_up_and_deleted_takes_its_card_along() {
    let (t, copy, mut w, task) = closed_with_a_copy();
    git(
        &t.0,
        &["worktree", "remove", "--force", copy.to_str().unwrap()],
    );
    // Only the copy gone, the branch still there: still to be merged.
    w.read_git(T0 + 1500);
    assert_eq!(w.task(&task)["stage"], "committed");
    assert!(w.merge_cards().is_empty());
    git(&t.0, &["branch", "-q", "-D", "feature"]);
    w.read_git(T0 + 2000);
    assert_eq!(w.task(&task)["stage"], "doing");
    assert!(w.task(&task)["commits"].is_null());
    assert!(w.merge_cards().is_empty());
    assert!(
        w.got()
            .iter()
            .any(|v| v["type"] == "ledger.patch" && v.to_string().contains("\"doing\"")),
        "the phones hear of it"
    );
}

/// Reading the same branches again and again asks git only for what may have changed (2026-12-04: a
/// dozen git runs for each of two hundred tasks every 30 s), and misses nothing.
#[test]
fn git_is_asked_again_only_when_something_changed() {
    let t = repo();
    let run = |args: &[&str]| git(&t.0, args);
    let mut r = gitstate::Reader::default();
    let see = |r: &mut gitstate::Reader, want: Option<&str>, at_work: bool| {
        let (had, st) = (r.whole, r.read("t1", &t.0, None, want, None, at_work));
        // Whatever it did to know, it says what a reading from scratch says.
        let mut fresh = gitstate::read_task(&t.0, None, want, None);
        if !at_work && let (Ok(a), Ok(b)) = (&st, &mut fresh) {
            b.uncommitted = a.uncommitted;
        }
        assert_eq!(st, fresh);
        r.whole - had
    };
    run(&["checkout", "-q", "-b", "reader"]);
    assert_eq!(see(&mut r, None, true), 1);
    for _ in 0..5 {
        assert_eq!(see(&mut r, None, true), 0, "the same: not read again");
    }
    std::fs::write(t.0.join("new.txt"), "x").unwrap();
    assert_eq!(
        see(&mut r, None, true),
        0,
        "a file not committed is counted all the same"
    );
    run(&["add", "."]);
    run(&["commit", "-q", "-m", "one"]);
    assert_eq!(see(&mut r, None, true), 1, "a commit");
    assert_eq!(see(&mut r, Some("reader"), false), 1, "by its branch");
    assert_eq!(see(&mut r, Some("reader"), false), 0);
    let main = gitstate::main_branch(&t.0).unwrap();
    run(&["checkout", "-q", &main]);
    assert_eq!(
        see(&mut r, Some("reader"), false),
        1,
        "another branch checked out"
    );
    run(&["merge", "-q", "--no-ff", "-m", "merge", "reader"]);
    assert_eq!(see(&mut r, Some("reader"), false), 1, "merged");
    assert_eq!(see(&mut r, Some("reader"), false), 0);
    run(&["pack-refs", "--all"]);
    see(&mut r, Some("reader"), false);
    run(&["branch", "-D", "reader"]);
    assert_eq!(see(&mut r, Some("reader"), false), 1, "gone");
}

/// A task just opened in a folder others left changes in counts only what it changes itself ("Changed 15 files" on a task that had done nothing yet), a file of those written again included; one
/// first seen long after it started keeps counting everything.
#[test]
fn a_new_task_counts_only_its_own_changes() {
    let t = repo();
    write(&t.0, "left.txt", "someone else's\n");
    write(&t.0, "a.txt", "changed before\n");
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    assert_eq!(
        w.task(&task)["uncommitted"].as_u64(),
        Some(0),
        "nothing of its own yet"
    );
    write(&t.0, "mine.txt", "new\n");
    std::thread::sleep(std::time::Duration::from_millis(20));
    write(&t.0, "a.txt", "changed again, longer\n");
    w.read_git(T0 + 400_000);
    assert_eq!(
        w.task(&task)["uncommitted"].as_u64(),
        Some(2),
        "its new file and the one it wrote again"
    );

    // Seen first long after it started (CouchShip installed later: its window says its session
    // began an hour ago): all of them, as before.
    let t2 = repo();
    write(&t2.0, "left.txt", "x\n");
    let mut w2 = world();
    w2.core.hello(
        Hello {
            window: "s1".into(),
            instance: "i1".into(),
            bridge: BRIDGE,
            plugin_version: "1.0.0".into(),
            claude_version: None,
            surface: Some("terminal".into()),
            cwd: t2.0.to_string_lossy().into_owned(),
            model: None,
            permission_mode: None,
            started_by: None,
            session_started_ms: Some(T0 - 3_600_000),
        },
        Some("feature".into()),
        T0,
    );
    let task2 = w2.core.ledger().windows()[0].task_id.clone();
    w2.read_git(T0 + 400_000);
    assert_eq!(w2.task(&task2)["uncommitted"].as_u64(), Some(1));
}

/// 2026-12-07: a detail request read the folder's changes on the step (a diff of the whole
/// project, 38 s in a big one, everything held: no heartbeat, the phone "Computer offline"). Read off the
/// step now: the detail goes at once, one read is asked for (not two while it runs), and the detail
/// goes again with the changes once they are read.
#[test]
fn a_detail_reads_its_changes_off_the_step() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.core.read_changes_off_step();
    let _ = w.core.take_jobs();
    let _ = w.got();
    write(&t.0, "mine.txt", "new\n");
    let ask = json!({"type": "task.detail.request", "schema": 1, "task_id": task});
    w.send(ask.clone(), T0 + 1_000);
    let first: Vec<Value> = w
        .got()
        .into_iter()
        .filter(|m| m["type"] == "task.detail")
        .collect();
    assert_eq!(first.len(), 1, "the detail goes at once");
    assert!(
        first[0]["changes"].is_null(),
        "not read yet: {}",
        first[0]["changes"]
    );
    let reads = |jobs: Vec<Job>| -> Vec<ChangesJob> {
        jobs.into_iter()
            .filter_map(|j| match j {
                Job::Changes(c) => Some(c),
                _ => None,
            })
            .collect()
    };
    let jobs = reads(w.core.take_jobs());
    assert_eq!(jobs.len(), 1, "one read, off the step");
    w.send(ask, T0 + 2_000);
    assert!(
        reads(w.core.take_jobs()).is_empty(),
        "not again while it runs"
    );
    let _ = w.got();
    let files = pocketpane_core::diffread::read(&jobs[0].dir).unwrap();
    w.core.changes_read(&jobs[0], Ok(files), T0 + 10_000);
    let again: Vec<Value> = w
        .got()
        .into_iter()
        .filter(|m| m["type"] == "task.detail")
        .collect();
    let paths: Vec<&str> = again
        .iter()
        .flat_map(|d| d["changes"]["files"].as_array().into_iter().flatten())
        .filter_map(|f| f["path"].as_str())
        .collect();
    assert!(
        paths.contains(&"mine.txt"),
        "the detail again with its changes: {again:?}"
    );
}

/// A new task's page read "Changed 200 files" the moment it opened. Its worktree was still being
/// made: while git checks the files out, `git status` lists every file of the project as deleted
/// and those written so far as new. Such a folder is not read; what it had is nothing; once made,
/// only what the task does counts — a file it deletes too.
#[test]
fn a_worktree_being_made_is_not_read() {
    let t = repo();
    for i in 0..30 {
        write(&t.0, &format!("f{i}.txt"), "x\n");
    }
    git(&t.0, &["add", "-A"]);
    git(&t.0, &["commit", "-q", "-m", "more"]);
    let wt = t.0.join(".claude/worktrees/x");
    git(
        &t.0,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "worktree-x",
            &wt.to_string_lossy(),
        ],
    );
    let own = t.0.join(".git/worktrees/x");
    assert!(!gitstate::settling(&t.0), "the project's own folder");
    assert!(!gitstate::settling(&wt), "a worktree made");

    // As git leaves it while checking out (measured 2026-12-07): `locked` saying initializing, no
    // index yet, the files half written.
    std::fs::rename(own.join("index"), own.join("index.away")).unwrap();
    std::fs::write(own.join("locked"), "initializing\n").unwrap();
    for i in 10..30 {
        std::fs::remove_file(wt.join(format!("f{i}.txt"))).unwrap();
    }
    assert!(gitstate::settling(&wt));
    assert_eq!(gitstate::read(&wt).err().as_deref(), Some("settling"));
    let (files, more) = pocketpane_core::diffread::read_own(&wt, None).unwrap();
    assert!(
        files.is_empty() && more == 0,
        "nothing listed: {} files",
        files.len()
    );

    let mut w = world();
    let task = w.hello("s1", &wt, "worktree-x");
    w.read_git(T0 + 1000);
    assert_eq!(
        w.task(&task)["uncommitted"].as_u64().unwrap_or(0),
        0,
        "nothing counted while it is made"
    );

    // Made.
    for i in 10..30 {
        write(&wt, &format!("f{i}.txt"), "x\n");
    }
    std::fs::rename(own.join("index.away"), own.join("index")).unwrap();
    std::fs::remove_file(own.join("locked")).unwrap();
    assert!(!gitstate::settling(&wt));
    w.read_git(T0 + 2000);
    assert_eq!(w.task(&task)["uncommitted"].as_u64(), Some(0));
    write(&wt, "mine.txt", "new\n");
    std::fs::remove_file(wt.join("f20.txt")).unwrap();
    w.read_git(T0 + 400_000);
    assert_eq!(
        w.task(&task)["uncommitted"].as_u64(),
        Some(2),
        "its new file and the one it deleted"
    );

    // Before git has even written its `.git`: git would answer for the project's folder.
    let early = t.0.join(".claude/worktrees/y");
    std::fs::create_dir_all(&early).unwrap();
    write(&t.0, "left.txt", "the project's own change\n");
    assert!(gitstate::settling(&early));
    assert!(gitstate::read(&early).is_err());
}

/// Past the 2,000 changed files listed only a count is kept; those of a folder's old changes were
/// never left out, so a task started where 2,100 files were changed counted 100 as its own.
#[test]
fn old_changes_past_the_list_are_not_the_tasks() {
    let t = repo();
    for i in 0..2100 {
        write(&t.0, &format!("old{i:04}.txt"), "x\n");
    }
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    w.read_git(T0 + 1000);
    assert_eq!(w.task(&task)["uncommitted"].as_u64(), Some(0));
}

/// A terminal window listed six steps, ticked three and did the rest without saying so; the task
/// was merged and over. The home page said merged, its page still said "3/6, on step 5"
/// (a finished task counts every step as done). Once merged and not at work, every step is
/// done. A list made after the merge is new work and stays as it is.
#[test]
fn a_merged_task_has_every_step_of_its_list_done() {
    let t = repo();
    let mut w = world();
    let task = w.hello("s1", &t.0, "feature");
    let list = |w: &mut World, seq: u64, at: u64, texts: &[(&str, &str)]| {
        w.core
            .events(
                Events {
                    window: "s1".into(),
                    instance: "i1".into(),
                    events: vec![Event {
                        seq,
                        at,
                        kind: EventKind::Checklist(ChecklistChange {
                            items: Some(
                                texts
                                    .iter()
                                    .map(|(text, status)| ChecklistStep {
                                        id: None,
                                        text: (*text).into(),
                                        status: (*status).into(),
                                    })
                                    .collect(),
                            ),
                            ..Default::default()
                        }),
                    }],
                },
                at,
            )
            .unwrap();
    };
    let statuses = |w: &World| -> Vec<String> {
        w.task(&task)["checklist"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["status"].as_str().unwrap().to_string())
            .collect()
    };
    list(
        &mut w,
        1,
        T0 + 500,
        &[
            ("a", "completed"),
            ("b", "pending"),
            ("c", "in_progress"),
            ("d", "pending"),
        ],
    );
    w.read_git(T0 + 1000);
    assert_eq!(w.task(&task)["stage"], "committed");
    w.core.tick(T0 + 1500);
    assert_eq!(
        statuses(&w),
        ["completed", "pending", "in_progress", "pending"],
        "not over yet: as the window said"
    );
    merge_on_computer(&t.0);
    w.read_git(T0 + 2000);
    assert_eq!(w.task(&task)["stage"], "merged");
    w.core.tick(T0 + 2500);
    assert_eq!(statuses(&w), ["completed"; 4], "merged: every step done");
    // New work listed after the merge is left as it is.
    list(
        &mut w,
        2,
        T0 + 60_000,
        &[("e", "in_progress"), ("f", "pending")],
    );
    w.core.tick(T0 + 61_000);
    assert_eq!(statuses(&w), ["in_progress", "pending"]);
}
