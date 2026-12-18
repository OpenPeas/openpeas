//! The settings page's side of the core (package D5b, put right after it was looked over): one field
//! the server will not take, the clone on another computer, who is muted, the line about me, the
//! quiz's question, what came of the files.

use super::*;
use pocketpane_core::clone::build_quiz;
use pocketpane_core::clone::links::Page;
use pocketpane_core::clone::words::{LANGS, plain};

async fn view(w: &World) -> Value {
    w.db(|db| act::view(db, PC, w.at(), 0).1).await
}

fn set(k: &str, v: Value) -> Value {
    let mut a = json!({ "type": "clone.settings.set" });
    a[k] = v;
    a
}

/// 60 as the server counts: an emoji is two.
#[tokio::test]
async fn the_line_about_me_is_as_long_as_the_server_takes_it() {
    let w = awake().await;
    let long = format!("{}😀", "x".repeat(59));
    assert_eq!(
        w.mac(set("one_liner", json!(long))).await["error"],
        "bad_request"
    );
    let fits = format!("{}😀", "x".repeat(58));
    assert_eq!(w.mac(set("one_liner", json!(fits))).await["ok"], true);
    assert_eq!(view(&w).await["one_liner"], fits.as_str());
    // Pasted with a tab and a line break: spaces, not a 400 later on.
    let pasted = " Builds\tmini apps,\r\n weekends\u{2028}hiking ";
    assert_eq!(w.mac(set("one_liner", json!(pasted))).await["ok"], true);
    assert_eq!(
        view(&w).await["one_liner"],
        "Builds mini apps, weekends hiking"
    );
    w.go().await;
    assert_eq!(
        w.calls("/v1/clone/settings").last().unwrap()["card_one_liner"],
        "Builds mini apps, weekends hiking"
    );
}

/// One field the server will not take: the others get there, the page says which did not, and it goes
/// again once it is another.
#[tokio::test]
async fn one_field_refused_does_not_hold_the_others() {
    let w = awake().await;
    w.api.0.lock().unwrap().wont =
        vec![("card_one_liner".into(), "field card_one_liner is too long")];
    w.mac(set("one_liner", json!("builds mini apps"))).await;
    w.mac(set("approval_required", json!(false))).await;
    w.mac(set("visitor_daily_limit", json!(20))).await;
    w.go().await;
    let last = w.calls("/v1/clone/settings").pop().unwrap();
    assert!(last["card_one_liner"].is_null());
    assert_eq!(
        (&last["approval_required"], &last["visitor_daily_limit"]),
        (&json!(false), &json!(20))
    );
    assert_eq!(view(&w).await["not_sent"], json!(["one_liner"]));
    // Another setting later goes at once, without trying the refused one again.
    let many = w.calls("/v1/clone/settings").len();
    w.mac(set("build_per_visitor", json!(5))).await;
    w.go().await;
    let calls = w.calls("/v1/clone/settings");
    assert_eq!(calls.len(), many + 1);
    assert_eq!(calls.last().unwrap()["build_per_visitor"], 5);
    assert_eq!(view(&w).await["not_sent"], json!(["one_liner"]));
    // Nothing left to send: not again every round.
    w.later(60_000);
    w.go().await;
    assert_eq!(w.calls("/v1/clone/settings").len(), many + 1);
    // Written anew, it is tried.
    w.api.0.lock().unwrap().wont.clear();
    w.mac(set("one_liner", json!("builds apps"))).await;
    assert_eq!(view(&w).await["not_sent"], json!([]), "on its way");
    w.go().await;
    assert_eq!(
        w.calls("/v1/clone/settings").last().unwrap()["card_one_liner"],
        "builds apps"
    );
    assert_eq!(view(&w).await["not_sent"], json!([]));
}

/// A field an older server does not know is no mistake of mine; a 400 that names nothing leaves the
/// numbers going.
#[tokio::test]
async fn an_older_server_and_one_that_does_not_say_why() {
    let w = awake().await;
    w.api.0.lock().unwrap().wont =
        vec![("can_help_by_lang".into(), "unknown field can_help_by_lang")];
    w.mac(set("total_daily_limit", json!(200))).await;
    w.go().await;
    let last = w.calls("/v1/clone/settings").pop().unwrap();
    assert!(last["can_help_by_lang"].is_null() && last["can_help"].is_array());
    assert_eq!(last["total_daily_limit"], 200);
    assert_eq!(view(&w).await["not_sent"], json!([]));

    w.api.0.lock().unwrap().wont = vec![("card_one_liner".into(), "malformed request")];
    w.mac(set("one_liner", json!("builds mini apps"))).await;
    w.mac(set("total_daily_limit", json!(500))).await;
    w.go().await;
    let last = w.calls("/v1/clone/settings").pop().unwrap();
    assert_eq!(last["total_daily_limit"], 500);
    assert_eq!(view(&w).await["not_sent"], json!(["one_liner"]));
}

/// It lives on another computer: the server's 409 is that, not a lost connection; the page has that
/// computer's name, from my account's devices: the signed list has none (contacts read it).
#[tokio::test]
async fn it_lives_on_the_other_computer() {
    let w = awake().await;
    assert_eq!(view(&w).await["home_name"], Value::Null);
    w.api.0.lock().unwrap().settings["home_device_id"] = json!(OTHER_PC);
    // Past the time between two looks at the server (`SERVER_IDLE_MS`).
    w.later(11 * 60_000);
    w.go().await;
    let list = w.api.0.lock().unwrap().list.to_string();
    assert!(!list.contains("书房"), "{list}"); // zh-ok
    assert_eq!(view(&w).await["home_name"], "书房的 Mac"); // zh-ok
    let on = json!({ "type": "clone.online.set", "online": false });
    assert_eq!(w.mac(on.clone()).await["error"], "not_home");
    // Another answer is no lost connection either.
    w.api.0.lock().unwrap().online_says = Some((403, "forbidden"));
    assert_eq!(w.mac(on.clone()).await["error"], "failed");
    w.api.0.lock().unwrap().online_says = None;
    w.api.0.lock().unwrap().down = true;
    assert_eq!(w.mac(on).await["error"], "offline");
}

/// Whom I muted on the phone shows when the list is opened, and what was only turned down for the
/// clone is not taken for it.
#[tokio::test]
async fn who_is_muted_is_asked_anew() {
    let w = awake().await;
    for p in [BOB, EVE] {
        w.will(json!({ "kind": "chat", "topic": "", "reply": "Hello." }));
        w.says(p, "Hello").await;
    }
    let muted = |v: &Value| -> Vec<bool> {
        let p = v["people"].as_array().unwrap();
        let mut p: Vec<_> = p
            .iter()
            .map(|x| (x["name"].to_string(), x["muted"] == true))
            .collect();
        p.sort();
        p.into_iter().map(|x| x.1).collect()
    };
    assert_eq!(muted(&view(&w).await), [false, false]);
    // Both "only notify me about decisions" on the server now: one by my hand on the phone, one by this computer.
    {
        let mut s = w.api.0.lock().unwrap();
        s.contacts = vec![
            json!({ "account_id": BOB, "notify": "decisions", "quiet_by_clone": false }),
            json!({ "account_id": EVE, "notify": "decisions", "quiet_by_clone": true }),
        ];
    }
    assert_eq!(
        muted(&view(&w).await),
        [false, false],
        "as of the last time"
    );
    let again = json!({ "type": "clone.people.refresh" });
    assert_eq!(w.mac(again.clone()).await["ok"], true);
    assert_eq!(muted(&view(&w).await), [true, false], "Bob, Eve");
    w.api.0.lock().unwrap().contacts_down = true;
    assert_eq!(w.mac(again).await["error"], "offline");
    assert_eq!(muted(&view(&w).await), [true, false]);
}

#[tokio::test]
async fn a_bell_for_the_contacts_is_heard_too() {
    let w = awake().await;
    w.will(json!({ "kind": "chat", "topic": "", "reply": "Hello." }));
    w.says(BOB, "Hello").await;
    w.api.0.lock().unwrap().contacts =
        vec![json!({ "account_id": BOB, "notify": "muted", "quiet_by_clone": false })];
    w.go().await;
    assert_eq!(
        view(&w).await["people"][0]["muted"],
        false,
        "not asked every round"
    );
    // What the loop does when the bell rings ([`clone::look_again`]).
    w.round.lock().await.look_again();
    w.go().await;
    assert_eq!(view(&w).await["people"][0]["muted"], true);
}

/// Proposed: whole sentences anyone may read, of the length that is kept.
#[tokio::test]
async fn what_is_proposed_for_the_line_about_me() {
    let w = awake().await;
    w.profile(|p| {
        p.lines.clear();
        // By its name, whatever it is written like in another language; and by its marks, once changed.
        p.add_line("work", "问「忙什么」，说：接活", false); // zh-ok
        let said = p.add_line("work", "Asked what it is, said: websites", false);
        for l in p.lines.iter_mut().filter(|l| l.line_id == said) {
            l.key = "line.said".into();
        }
        p.add_line("work", &"x".repeat(61), false);
        p.add_line("work", "Cannot stand people being late", true);
        p.add_line("work", "Builds websites for small shops", false);
        p.add_line("daily", "Loves hiking on weekends", false);
    })
    .await;
    let ideas: Vec<String> = view(&w).await["one_liner_ideas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["text"].as_str().unwrap().into())
        .collect();
    assert_eq!(
        ideas,
        [
            "Builds websites for small shops",
            "Loves hiking on weekends"
        ]
    );
    w.mac(set("one_liner", json!("builds websites"))).await;
    assert_eq!(view(&w).await["one_liner_ideas"], json!([]));
}

/// The question of the quiz is ours: the page says it in its own language, whichever it was written
/// in; one of my own stays. The Mac has the same six of it as the table here.
#[tokio::test]
async fn the_quiz_s_question_is_named() {
    let w = awake().await;
    let add = |t: &str| json!({ "type": "clone.quiz.add", "text": t, "options": ["a", "b", "c"], "answer": 1 });
    for l in LANGS {
        assert_eq!(w.mac(add(&plain(l, build_quiz::ASKS))).await["ok"], true);
    }
    w.mac(add("Which mountain do I go to most?")).await;
    let v = view(&w).await;
    let q = v["quiz"].as_array().unwrap();
    assert!(q[..6].iter().all(|q| q["text_key"] == "quiz.which"));
    assert_eq!(q[6]["text_key"], Value::Null);
    let mac = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/desktop/mac/strings/clone_settings.py"),
    )
    .unwrap();
    let row = mac.lines().find(|l| l.contains("'cset.quizAsk'")).unwrap();
    for l in LANGS {
        let s = plain(l, build_quiz::ASKS);
        assert!(row.contains(&format!("'{s}'")), "{s} is not in {row}");
    }
}

/// What is kept comes back with the answer, as the state will have it.
#[tokio::test]
async fn the_files_come_back_with_the_answer() {
    let w = awake().await;
    let path = w.file("schedule.md", "Saturday morning: painting class.");
    let r = w
        .mac(set(
            "materials",
            json!([{ "path": path, "can_send": true }]),
        ))
        .await;
    assert_eq!(r["materials"], view(&w).await["materials"]);
    assert_eq!(r["materials"][0]["can_send"], true);
    assert!(w.mac(set("chitchat", json!(true))).await["materials"].is_null());
    let _ = Page::default();
}
