//! C15: `claude --bg`, moved from the Node version (the earlier Node version's cases C1-C10,
//! W1-W6), against the same stand-in script `tests/fake-claude.sh`.

use pocketpane_core::clone::words::Lang;
use pocketpane_core::launcher::*;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

fn fake() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-claude.sh")
}

/// A project folder outside the repository (inside it, the repository's .git counts) whose
/// `.fake-mode` sets what the stand-in does; `git` makes it a repository.
fn project(name: &str, mode: &str, git: bool) -> PathBuf {
    let d = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("pp-rs-launcher-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    if git {
        assert!(
            Command::new("git")
                .args(["init", "-q"])
                .arg(&d)
                .status()
                .unwrap()
                .success()
        );
    }
    std::fs::write(d.join(".fake-mode"), mode).unwrap();
    d
}

fn log(dir: &Path) -> Vec<String> {
    std::fs::read_to_string(dir.join(".fake-log"))
        .unwrap()
        .lines()
        .map(String::from)
        .collect()
}

fn env() -> Vec<(String, String)> {
    vec![
        (
            "PATH".into(),
            std::env::var("PATH").unwrap_or("/usr/bin:/bin".into()),
        ),
        (
            "HOME".into(),
            std::env::var("HOME").unwrap_or("/tmp".into()),
        ),
    ]
}

fn opts() -> Launcher {
    Launcher {
        claude: fake(),
        env: env(),
        // Generous here: the fake claude only has to start, and dozens of test processes start at
        // once on a busy machine; c5 checks the time limit itself with 500 ms.
        timeout: Duration::from_secs(30),
        worktree_name: Box::new(|| "couchship-test-0001".into()),
        extra: vec![],
    }
}

fn req(dir: &Path) -> Request {
    Request {
        dir: dir.to_path_buf(),
        text: "x".into(),
        mode: "manual".into(),
        worktree: false,
        resume: None,
        fork: false,
        restore: None,
        model: None,
        effort: None,
        agent: None,
        chrome: false,
        from_phone: Some(true),
    }
}

#[tokio::test]
async fn r1_resume_and_fork_session() {
    // C16: a closed window comes back with `--resume {id}` (same session); a window stopped on the
    // computer is carried on in a copy with `--fork-session` too. No --worktree / --settings: the
    // session already has its folder and branch.
    let dir = project("r1", "ok", true);
    opts()
        .start(Request {
            resume: Some("3c723d67-1b2c-4d5e-8f90-a1b2c3d4e5f6".into()),
            worktree: true,
            text: "carry on".into(),
            ..req(&dir)
        })
        .await
        .unwrap();
    let a = log(&dir);
    let i = a.iter().position(|x| x == "--resume").unwrap();
    assert_eq!(a[i + 1], "3c723d67-1b2c-4d5e-8f90-a1b2c3d4e5f6");
    assert!(i < a.iter().position(|x| x == "--").unwrap());
    assert!(!a.contains(&"--fork-session".into()));
    assert!(!a.contains(&"--worktree".into()));
    // `--settings` only for the "ask first when unsure" hook, never the folder.
    assert!(a.iter().all(|x| !x.contains("bgIsolation")), "{a:?}");
    assert_eq!(a.last().map(String::as_str), Some("carry on"));
    opts()
        .start(Request {
            resume: Some("3c723d67".into()),
            fork: true,
            ..req(&dir)
        })
        .await
        .unwrap();
    let a = log(&dir);
    assert!(a.contains(&"--resume".into()) && a.contains(&"--fork-session".into()));
}

/// "merge" on tasks a week old only ever said "not sent": their worktree folder had been deleted
/// (the branch was still there), and bringing the window back stopped at "the project folder is
/// not there". Now the folder is made again from the branch at the same path and the session comes
/// back there.
#[tokio::test]
async fn rw1_a_deleted_worktree_is_made_again_from_its_branch() {
    let repo = project("rw1", "ok", true);
    let git = |args: &[&str]| {
        let ok = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-C"])
            .arg(&repo)
            .args(args)
            .output()
            .unwrap();
        assert!(
            ok.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&ok.stderr)
        );
    };
    git(&["add", ".fake-mode"]);
    git(&["commit", "-q", "-m", "one"]);
    git(&["branch", "claude/titles"]);
    let wt = repo.join(".claude/worktrees/titles");
    git(&[
        "worktree",
        "add",
        "-q",
        wt.to_str().unwrap(),
        "claude/titles",
    ]);
    std::fs::remove_dir_all(&wt).unwrap(); // a cleanup deleted it; git still lists it

    // Without the branch to make it from: as before.
    let err = opts()
        .start(Request {
            resume: Some("bd561692".into()),
            ..req(&wt)
        })
        .await
        .unwrap_err();
    assert_eq!(err, "the project folder is not there");

    // A branch that is not there: said, not started.
    let err = opts()
        .start(Request {
            resume: Some("bd561692".into()),
            restore: Some("claude/nowhere".into()),
            ..req(&wt)
        })
        .await
        .unwrap_err();
    assert!(
        err.starts_with("the task's folder was deleted, and could not be made again"),
        "{err}"
    );
    assert!(!wt.exists());

    // With it: the folder is back on its branch and the session carried on in it.
    opts()
        .start(Request {
            resume: Some("bd561692".into()),
            restore: Some("claude/titles".into()),
            text: "merge".into(),
            ..req(&wt)
        })
        .await
        .unwrap();
    let head = Command::new("git")
        .arg("-C")
        .arg(&wt)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&head.stdout).trim(),
        "claude/titles"
    );
    let a = log(&wt);
    let i = a.iter().position(|x| x == "--resume").unwrap();
    assert_eq!(a[i + 1], "bd561692");
    assert_eq!(a.last().map(String::as_str), Some("merge"));

    // A folder that is there is left as it is (nothing made, no git run).
    opts()
        .start(Request {
            resume: Some("bd561692".into()),
            restore: Some("claude/nowhere".into()),
            ..req(&wt)
        })
        .await
        .unwrap();
    let _ = std::fs::remove_dir_all(&repo);
}

/// A new task is told to ask first when something is the person's to decide:
/// everything CouchShip starts, also a conversation carried on (brought back, allowed here, copied:
/// all `--resume`, a copy with `--fork-session`), with words for carrying on and the same rules.
#[test]
fn af1_everything_couchship_starts_is_told_to_ask_first() {
    let dir = Path::new("/tmp");
    for name in [None, Some("couchship-test-0001")] {
        let a = opts().args(&req(dir), name);
        let i = a
            .iter()
            .position(|x| x == "--append-system-prompt")
            .unwrap();
        assert_eq!(a[i + 1], pocketpane_core::launcher::ASK_FIRST);
        assert!(i < a.iter().position(|x| x == "--").unwrap());
    }
    for fork in [false, true] {
        let a = opts().args(
            &Request {
                resume: Some("3c723d67".into()),
                fork,
                ..req(dir)
            },
            None,
        );
        // `--append-system-prompt` does nothing with `--resume` (measured 2026-12-05): a
        // `SessionStart` hook given with `--settings` prints it.
        assert!(!a.contains(&"--append-system-prompt".into()), "{a:?}");
        let i = a
            .iter()
            .position(|x| x == "--settings")
            .unwrap_or_else(|| panic!("{a:?}"));
        assert!(i < a.iter().position(|x| x == "--").unwrap());
        let v: serde_json::Value = serde_json::from_str(&a[i + 1]).unwrap();
        assert_eq!(v["env"]["LC_CTYPE"], "en_US.UTF-8");
        let cmd = v["hooks"]["SessionStart"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        // The shell prints the text as it is.
        let out = Command::new("/bin/sh").args(["-c", cmd]).output().unwrap();
        assert_eq!(
            String::from_utf8(out.stdout).unwrap().trim_end(),
            pocketpane_core::launcher::ASK_FIRST_CARRY_ON
        );
    }
    // Where it was sent from is said as it is, never 「a phone or the Mac」 (2026-12-13).
    for (from, says) in [
        (Some(true), "app on their phone, in"),
        (Some(false), "app on this Mac, in"),
        (None, "CouchShip app, in"),
    ] {
        let r = Request {
            from_phone: from,
            ..req(dir)
        };
        let a = opts().args(&r, None);
        let i = a.iter().position(|x| x == "--append-system-prompt");
        assert!(a[i.unwrap() + 1].contains(says), "{from:?}");
    }
    // The rules are the same; only the opening differs.
    let rules = |t: &str| {
        t.split_once('\n')
            .unwrap()
            .1
            .split_once('\n')
            .unwrap()
            .1
            .to_string()
    };
    assert_eq!(
        rules(pocketpane_core::launcher::ASK_FIRST),
        rules(pocketpane_core::launcher::ASK_FIRST_CARRY_ON)
    );
    assert!(pocketpane_core::launcher::ASK_FIRST_CARRY_ON.starts_with("# Before carrying on"));
}

/// A new task carries its name (`--name`), the first line of the person's words, so the Claude
/// desktop app lists it by that and not by its folder once handed over; at most 40 characters; a
/// task carried on keeps the name it has.
#[test]
fn nm1_a_new_task_is_named_by_the_persons_words() {
    use pocketpane_core::launcher::session_name;
    assert_eq!(
        session_name("Check last week's traffic").as_deref(),
        Some("Check last week's traffic")
    );
    assert_eq!(
        session_name("\n  Fix the login page  \n not the second line").as_deref(),
        Some("Fix the login page")
    );
    assert_eq!(session_name("a   b\tc").as_deref(), Some("a b c"));
    let long = "x".repeat(60);
    let n = session_name(&long).unwrap();
    assert_eq!(n.chars().count(), 40);
    assert!(n.ends_with('…'));
    assert_eq!(session_name("   \n "), None);
    let dir = Path::new("/tmp");
    let a = opts().args(
        &Request {
            text: "Fix the login page\nDetails in the attachment".into(),
            ..req(dir)
        },
        None,
    );
    let i = a.iter().position(|x| x == "--name").expect("named");
    assert_eq!(a[i + 1], "Fix the login page");
    assert!(i < a.iter().position(|x| x == "--").unwrap());
    let carried = opts().args(
        &Request {
            resume: Some("3c723d67".into()),
            ..req(dir)
        },
        None,
    );
    assert!(!carried.contains(&"--name".into()), "{carried:?}");
}

/// A task opened for a matter somebody entrusted: its name in Claude's lists is the matter's, not
/// "I've taken on a task from … (ask_…)" with the number in it.
#[test]
fn a_matters_task_is_called_what_the_matter_is() {
    use pocketpane_core::ask_take::{first_words, write_card};
    use pocketpane_core::launcher::session_name;
    const ASK: &str = "ask_fddbb3e1dfefc9f3ccf5dd21";
    let dir = std::env::temp_dir().join(format!("matter name {}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let dir = dir.canonicalize().unwrap();
    let named = |title: &str| {
        let body = format!(
            "# Something Li Qin handed me ({ASK}, version 1)\n\n## The brief\n\n<from_them from=\"Li Qin\">Title: {title}\nIn one line: x\n</from_them>\n"
        );
        let card = write_card(&dir, ASK, &body).unwrap();
        let text = first_words("Li Qin", ASK, &card, Lang::En);
        let a = opts().args(
            &Request {
                text: text.clone(),
                ..req(&dir)
            },
            None,
        );
        let i = a.iter().position(|x| x == "--name").expect("named");
        assert_eq!(Some(a[i + 1].clone()), session_name(&text), "the app's too");
        a[i + 1].clone()
    };
    assert_eq!(named("Clean up old logs"), "Clean up old logs");
    assert_eq!(named("a &lt;b&gt; &amp; c"), "a <b> & c");
    assert_eq!(named("--resume x"), "resume x", "never an option");
    // The card gone: the sentence, as with any task.
    std::fs::remove_dir_all(&dir).unwrap();
    let n = session_name(&first_words("Li Qin", ASK, &dir.join("x.md"), Lang::En)).unwrap();
    assert!(n.starts_with("I’ve taken on a task from Li Qin"), "{n}");
}

#[tokio::test]
async fn c1_args_bg_manual_text_after_dashes_in_the_folder() {
    let dir = project("c1", "ok", false);
    let r = opts()
        .start(Request {
            text: "Watch real users on the first night of the ad".into(),
            ..req(&dir)
        })
        .await;
    assert!(r.is_ok(), "{r:?}");
    let a = log(&dir);
    assert!(a.contains(&"--bg".into()));
    let i = a.iter().position(|x| x == "--permission-mode").unwrap();
    assert_eq!(a[i + 1], "manual");
    let dd = a.iter().position(|x| x == "--").unwrap();
    assert!(dd > i);
    assert_eq!(a[dd + 1], "Watch real users on the first night of the ad");
    let cwd = std::fs::read_to_string(dir.join(".fake-log.cwd")).unwrap();
    assert_eq!(cwd.trim(), dir.to_str().unwrap());
}

#[tokio::test]
async fn c2_session_id_full_and_short() {
    let dir = project("c2", "ok", false);
    assert_eq!(
        opts().start(req(&dir)).await,
        Ok(Started {
            session: "6f1d2c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6".into(),
            branch: None
        })
    );
    let dir = project("c2b", "short", false);
    assert_eq!(opts().start(req(&dir)).await.unwrap().session, "3c723d67");
}

#[tokio::test]
async fn c3_c4_failures_are_failures() {
    let dir = project("c3", "fail", false);
    let e = opts().start(req(&dir)).await.unwrap_err();
    assert!(e.contains("not logged in"), "{e}");
    let dir = project("c4", "noid", false);
    let e = opts().start(req(&dir)).await.unwrap_err();
    assert!(e.contains("session"), "{e}");
}

#[tokio::test]
async fn c5_timeout_kills_it() {
    let dir = project("c5", "hang", false);
    let t = Instant::now();
    let l = Launcher {
        timeout: Duration::from_millis(500),
        ..opts()
    };
    let e = l.start(req(&dir)).await.unwrap_err();
    assert!(e.contains("timed out"), "{e}");
    assert!(t.elapsed() < Duration::from_secs(5));
}

/// Claude Code's own service runs `--bg` tasks and drops the environment it was asked from
/// (2.1.346): the data folder goes in `--settings` too, so a development core's task does not say
/// hello to the installed CouchShip (2026-12-12). With --resume the same.
#[tokio::test]
async fn c6b_the_data_folder_goes_in_the_settings() {
    let dir = project("c6b", "ok", true);
    for resume in [
        None,
        Some("11111111-1111-4111-8111-111111111111".to_string()),
    ] {
        let mut l = opts();
        l.env
            .push(("COUCHSHIP_DATA_DIR".into(), "/tmp/pp elsewhere".into()));
        let a = l.args(
            &Request {
                resume: resume.clone(),
                ..req(&dir)
            },
            None,
        );
        let i = a.iter().position(|x| x == "--settings").unwrap();
        let v: serde_json::Value = serde_json::from_str(&a[i + 1]).unwrap();
        assert_eq!(v["env"]["COUCHSHIP_DATA_DIR"], "/tmp/pp elsewhere");
        assert_eq!(v["env"]["LC_CTYPE"], "en_US.UTF-8");
        assert_eq!(v["hooks"].is_object(), resume.is_some());
    }
}

#[tokio::test]
async fn c6_c10_clean_env() {
    let parent = vec![
        ("PATH".to_string(), std::env::var("PATH").unwrap()),
        ("HOME".to_string(), "/tmp".to_string()),
        ("LANG".to_string(), "zh_CN.UTF-8".to_string()),
        ("CLAUDE_CODE_SSE_PORT".to_string(), "12345".to_string()),
        ("CLAUDE_CODE_ENTRYPOINT".to_string(), "desktop".to_string()),
        (
            "ANTHROPIC_API_KEY".to_string(),
            "sk-should-not-leak".to_string(),
        ),
        ("FOO".to_string(), "bar".to_string()),
    ];
    let kept: Vec<String> = clean_env(parent.clone())
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    assert_eq!(kept, ["PATH", "HOME", "LANG"]);
    let dir = project("c6", "ok", false);
    let l = Launcher {
        env: clean_env(parent),
        ..opts()
    };
    l.start(req(&dir)).await.unwrap();
    let e = std::fs::read_to_string(dir.join(".fake-log.env")).unwrap();
    assert!(
        !e.contains("CLAUDE_CODE_") && !e.contains("ANTHROPIC_"),
        "{e}"
    );
    assert!(e.contains("PATH="));
}

#[tokio::test]
async fn c7_folder_gone_does_not_start() {
    let e = opts()
        .start(req(Path::new("/nonexistent/pp-nope")))
        .await
        .unwrap_err();
    assert!(e.contains("folder"), "{e}");
}

#[tokio::test]
async fn c8_text_passed_as_is() {
    let dir = project("c8", "ok", false);
    let tricky = "$(rm -rf ~) && echo \"x\" --dangerously-skip-permissions";
    opts()
        .start(Request {
            text: tricky.into(),
            ..req(&dir)
        })
        .await
        .unwrap();
    let a = log(&dir);
    let dd = a.iter().position(|x| x == "--").unwrap();
    assert_eq!(a[dd + 1], tricky);
    assert_eq!(
        a.iter()
            .filter(|x| *x == "--dangerously-skip-permissions")
            .count(),
        0
    );
}

#[tokio::test]
async fn c9_only_known_modes() {
    let dir = project("c9", "ok", false);
    let e = opts()
        .start(Request {
            mode: "yolo".into(),
            ..req(&dir)
        })
        .await
        .unwrap_err();
    assert!(e.contains("mode"), "{e}");
    opts()
        .start(Request {
            mode: "plan".into(),
            ..req(&dir)
        })
        .await
        .unwrap();
    let a = log(&dir);
    assert_eq!(
        a[a.iter().position(|x| x == "--permission-mode").unwrap() + 1],
        "plan"
    );
}

#[test]
fn modes_from_the_phone() {
    // Ask and regular auto both manual (our hooks decide later), official auto is auto, plan first
    // is plan (only with ask or regular auto).
    assert_eq!(mode_for("ask", false), Some("manual"));
    assert_eq!(mode_for("auto", false), Some("manual"));
    assert_eq!(mode_for("official", false), Some("auto"));
    assert_eq!(mode_for("ask", true), Some("plan"));
    assert_eq!(mode_for("official", true), None);
    assert_eq!(mode_for("yolo", false), None);
}

#[tokio::test]
async fn w1_w3_worktree_on_and_off() {
    let dir = project("w1", "ok", true);
    let r = opts()
        .start(Request {
            worktree: true,
            ..req(&dir)
        })
        .await
        .unwrap();
    assert_eq!(r.branch.as_deref(), Some("worktree-couchship-test-0001"));
    let a = log(&dir);
    let i = a.iter().position(|x| x == "--worktree").unwrap();
    assert_eq!(a[i + 1], "couchship-test-0001");
    assert!(i < a.iter().position(|x| x == "--").unwrap());
    let i = a.iter().position(|x| x == "--settings").unwrap();
    assert_eq!(a[i + 1], r#"{"env":{"LC_CTYPE":"en_US.UTF-8"}}"#);
    assert!(!a.contains(&"--add-dir".into()), "no files given");

    // Files given with the words are in the project's inbox, outside the worktree: it may read there.
    let inbox = dir.join(".phone-inbox").to_string_lossy().into_owned();
    opts()
        .start(Request {
            worktree: true,
            text: format!("look at {inbox}/a.png"),
            ..req(&dir)
        })
        .await
        .unwrap();
    let a = log(&dir);
    let i = a.iter().position(|x| x == "--add-dir").unwrap();
    assert_eq!((&a[i + 1], a[i + 2].as_str()), (&inbox, "--worktree"));

    opts().start(req(&dir)).await.unwrap();
    let a = log(&dir);
    let i = a.iter().position(|x| x == "--settings").unwrap();
    let v: serde_json::Value = serde_json::from_str(&a[i + 1]).unwrap();
    // Chinese copied inside a task is not garbled (2026-12-09).
    assert_eq!(
        v,
        serde_json::json!({ "env": { "LC_CTYPE": "en_US.UTF-8" }, "worktree": { "bgIsolation": "none" } })
    );
    assert!(!a.contains(&"--worktree".into()));
}

#[tokio::test]
async fn w4_w5_not_git_no_worktree_subfolder_is_git() {
    let dir = project("w4", "ok", false);
    let r = opts()
        .start(Request {
            worktree: true,
            ..req(&dir)
        })
        .await
        .unwrap();
    assert_eq!(r.branch, None);
    assert!(log(&dir).contains(&"--settings".into()));
    let repo = project("w5", "ok", true);
    let sub = repo.join("pkg");
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::write(sub.join(".fake-mode"), "ok").unwrap();
    assert!(in_git_repo(&sub));
    let r = opts()
        .start(Request {
            worktree: true,
            text: "use --worktree evil".into(),
            ..req(&sub)
        })
        .await
        .unwrap();
    assert!(r.branch.is_some());
    assert_eq!(log(&sub).iter().filter(|x| *x == "--worktree").count(), 1);
}

#[test]
fn w6_temporary_name_rule() {
    // 2026-11-11 08:09:10 UTC
    let n = temp_worktree_name(1_794_384_550_000, "ab12");
    assert_eq!(n, "couchship-20261111-080910-ab12");
    assert!(
        n.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    );
}
