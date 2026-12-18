//! The taker's side speaks two languages (G4): what goes to the other person in theirs, what I read in
//! mine, my window in the Mac's. The three pairs of the acceptance: English with English, English
//! with Chinese, Chinese with English.

use super::*;
use pocketpane_core::clone::words;
use pocketpane_core::{ask_files, ask_lang};

/// Whether a text has a Chinese character.
fn han(s: &str) -> bool {
    s.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))
}

/// Every string of a message (not its keys).
fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a.iter().flat_map(strings).collect(),
        Value::Object(o) => o.values().flat_map(strings).collect(),
        _ => vec![],
    }
}

/// None of these says anything in Chinese.
fn no_han(what: &str, v: &[Value]) {
    for p in v {
        for s in strings(p) {
            assert!(!han(&s), "{what}: {s}\n{p}");
        }
    }
}

/// What goes to them, and what stays on my devices.
fn apart(v: &[Value]) -> (Vec<Value>, Vec<Value>) {
    v.iter()
        .cloned()
        .partition(|p| !p["type"].as_str().unwrap().starts_with("self."))
}

/// My phone and Mac in `mine`, their phone in `theirs`, what they entrusted written by `brief`.
async fn pair(tier: &str, mine: &str, theirs: &str, brief: Value) -> World {
    let w = world(tier).await;
    w.db(|db| {
        words::mine_is(db, mine).unwrap();
        words::phone_is(db, &json!(mine));
        words::heard(db, BOB, &json!(theirs)).unwrap();
        db.update_contact(BOB, T0, |c| {
            c.insert("name".into(), json!("Bob"));
        })
        .unwrap();
    })
    .await;
    w.event(BOB, brief).await;
    w
}

fn english() -> Value {
    json!({
        "type": "ask.brief", "title": "Export button", "one_line": "Add an export button",
        "want": "Let people export their notes", "decider": "sender", "lang": "en",
        "origin_said": "Please add an export button to the notes page",
        "items": [
            { "item_id": "it_1", "text": "The button shows in both columns on iPad", "level": "must" },
            { "item_id": "it_2", "text": "The file name has the date in it", "level": "must" },
        ],
    })
}

fn chinese() -> Value {
    json!({
        "type": "ask.brief", "title": "导出按钮", "one_line": "加一个导出按钮", "want": "能导出笔记", // zh-ok
        "decider": "sender", "lang": "zh-CN", "origin_said": "帮我加个导出按钮", // zh-ok
        "items": [
            { "item_id": "it_1", "text": "iPad 两栏下也看得到", "level": "must" }, // zh-ok
            { "item_id": "it_2", "text": "文件名带日期", "level": "must" }, // zh-ok
        ],
    })
}

/// What the window hands over, in its owner's language.
fn handed(l: Lang) -> Value {
    let (sum, how, about) = if l == Lang::En {
        (
            "The export button is in",
            "Ran npm test, 12 passed",
            "Button place: top right",
        )
    } else {
        (
            "导出按钮加好了",            // zh-ok
            "跑了 npm test，过了 12 条", // zh-ok
            "按钮放哪：右上",            // zh-ok
        )
    };
    json!({
        "ask_id": ASK, "summary": sum, "decisions": [about],
        "items": [
            { "item_id": "it_1", "result": "done", "where": "src/a.ts", "how_verified": how },
            { "item_id": "it_2", "result": "done", "where": "src/a.ts", "how_verified": how },
        ],
    })
}

/// One matter from the first word to the delivery, one pair of languages: everything they get and
/// everything I get, at every step.
async fn whole_way(mine: Lang, theirs: Lang) -> (Vec<Value>, Vec<Value>, Vec<String>) {
    let brief = if theirs == Lang::En {
        english()
    } else {
        chinese()
    };
    let w = pair("receive", mine.tag(), theirs.tag(), brief).await;
    let say = |en: &str, zh: &str, l: Lang| {
        if l == Lang::En {
            en.to_string()
        } else {
            zh.to_string()
        }
    };
    let (mut to_them, mut to_me, mut told) = (vec![], vec![], vec![]);
    let mut keep = |v: Vec<Value>| {
        let (a, b) = apart(&v);
        to_them.extend(a);
        to_me.extend(b);
    };
    // Read: said back and asked in theirs, why in mine.
    w.ai(json!({
        "restated": say("Add an export button to the notes page", "给笔记页加一个导出按钮", theirs), // zh-ok
        "restated_mine": say("Add an export button to the notes page", "给笔记页加一个导出按钮", mine), // zh-ok
        "steps": [say("Add the button", "加按钮", theirs)], // zh-ok
        "unclear": [{
            "item_id": "it_2", "theirs": say("has the date", "带日期", theirs), // zh-ok
            "why": say("It doesn’t say which date", "没说是哪个日期", mine), // zh-ok
            "question": say("Which date should the file name have?", "文件名里写哪个日期？", theirs), // zh-ok
            "question_mine": say("Which date should the file name have?", "文件名里写哪个日期？", mine), // zh-ok
        }],
    }));
    keep(w.go().await);
    let q = w
        .db(|db| ask::events_of(db, BOB, ASK))
        .await
        .into_iter()
        .find(|e| e.body["type"] == "ask.question")
        .unwrap();
    w.event(
        BOB,
        json!({ "type": "ask.answer", "question_id": q.body["question_id"], "by": "human",
                "text": say("Today’s date", "今天的日期", theirs) }), // zh-ok
    )
    .await;
    w.ai(json!({
        "restated": say("The file name has today’s date", "文件名写今天的日期", theirs), // zh-ok
        "restated_mine": say("The file name has today’s date", "文件名写今天的日期", mine), // zh-ok
        "steps": [], "unclear": [],
    }));
    keep(w.go().await);
    w.event(ME, json!({ "type": "ask.accept", "project": "shop" }))
        .await;
    keep(w.go().await);
    let first = w.desk.starts.lock().unwrap().last().unwrap().3.clone();
    told.push(first);
    keep(w.opened("t_1").await);
    // The window asks, in theirs, the meaning in its owner's.
    w.call(
        "ask_question",
        "c1",
        json!({ "ask_id": ASK, "text": say("Keep the old button too?", "旧的按钮还留着吗？", theirs), // zh-ok
                "meaning": say("Keep the old button too?", "旧的按钮还留着吗？", mine) }), // zh-ok
    )
    .await
    .unwrap();
    keep(w.sent().await);
    w.call("ask_deliver", "c2", handed(mine)).await.unwrap();
    keep(w.sent().await);
    let line = |id: &str| {
        json!({
            "item_id": id, "verdict": "ok", "note": "",
            "where_out": "src/a.ts", "where_mine": "src/a.ts",
            "how_out": say("Ran npm test, 12 passed", "跑了 npm test，过了 12 条", theirs), // zh-ok
            "how_mine": say("Ran npm test, 12 passed", "跑了 npm test，过了 12 条", mine), // zh-ok
        })
    };
    w.ai(json!({
        "items": [line("it_1"), line("it_2")],
        "summary_out": say("The export button is in", "导出按钮加好了", theirs), // zh-ok
        "summary_mine": say("The export button is in", "导出按钮加好了", mine), // zh-ok
        "decisions": [{ "decision_id": "dc_1",
            "text_out": say("Button place", "按钮放哪", theirs), "chose_out": say("top right", "右上", theirs), // zh-ok
            "text_mine": say("Button place", "按钮放哪", mine), "chose_mine": say("top right", "右上", mine) }], // zh-ok
    }));
    keep(w.go().await);
    assert_eq!(w.state().await, State::Delivered, "delivered by the clone");
    // They send it back: the window goes on with it.
    w.event(
        BOB,
        json!({ "type": "ask.review", "outcome": "reject", "note": say("Wrong date", "日期不对", theirs), // zh-ok
                "items": [{ "item_id": "it_2", "verdict": "not_done" }] }),
    )
    .await;
    keep(w.go().await);
    for (t, card) in w.said() {
        told.push(t);
        told.extend(card.and_then(|c| c["text"].as_str().map(String::from)));
    }
    (to_them, to_me, told)
}

#[tokio::test]
async fn english_with_english_has_no_chinese_anywhere() {
    let (them, me, window) = whole_way(Lang::En, Lang::En).await;
    no_han("to them", &them);
    no_han("to me", &me);
    assert_eq!(of(&me, "self.ask.gloss").len(), 0, "nothing to explain");
    for t in window {
        assert!(!han(&t.replace("from_them", "")), "{t}");
    }
}

#[tokio::test]
async fn an_english_owner_with_a_chinese_person() {
    let (them, me, window) = whole_way(Lang::En, Lang::Zh).await;
    // Everything of ours they read is Chinese.
    let ack = of(&them, "ask.ack")[0];
    assert_eq!(ack["restated"], "给笔记页加一个导出按钮"); // zh-ok
    assert_eq!(of(&them, "ask.question")[0]["text"], "文件名里写哪个日期？"); // zh-ok
    assert_eq!(of(&them, "ask.progress")[0]["text"], "在做"); // zh-ok
    assert_eq!(of(&them, "ask.progress")[0]["fixed"], true);
    let d = of(&them, "ask.deliver")[0];
    assert_eq!(d["summary"], "导出按钮加好了"); // zh-ok
    assert_eq!(d["items"][0]["how_verified"], "跑了 npm test，过了 12 条"); // zh-ok
    assert_eq!(d["items"][0]["where"], "src/a.ts", "a place stays");
    assert_eq!(
        (&d["decisions"][0]["chose"], &d["decisions"][0]["options"]),
        (&json!("右上"), &json!(["右上"])) // zh-ok
    );
    assert!(them.iter().all(|p| p["lang"] == "en"), "I read English");
    // What I am shown is English; theirs and what went to them are named beside their meaning.
    for n in of(&me, "self.notice") {
        assert!(!han(n["line"].as_str().unwrap()), "{n}");
        assert!(!han(&n["buttons"].to_string()), "{n}");
    }
    let gloss = of(&me, "self.ask.gloss").last().unwrap()["gloss"].clone();
    let means = |t: &str| {
        let l = gloss.as_array().unwrap();
        l.iter().find(|x| x["text"] == t).map(|x| x["mine"].clone())
    };
    for (t, m) in [
        (
            "给笔记页加一个导出按钮", // zh-ok
            "Add an export button to the notes page",
        ),
        (
            "文件名里写哪个日期？", // zh-ok
            "Which date should the file name have?",
        ),
        ("旧的按钮还留着吗？", "Keep the old button too?"), // zh-ok
        ("导出按钮加好了", "The export button is in"),      // zh-ok
        ("右上", "top right"),                              // zh-ok
    ] {
        assert_eq!(means(t), Some(json!(m)), "{t}");
    }
    // My window: our words in English, theirs as they wrote them; told which language they read.
    assert!(
        window[0].starts_with("I’ve taken on a task from Bob"),
        "{}",
        window[0]
    );
    assert!(!han(&window[0]));
    let card = window.iter().find(|t| t.starts_with("# ")).unwrap();
    assert!(card.contains("in Simplified Chinese, the language Bob reads"));
    assert!(card.contains("Title: 导出按钮")); // zh-ok
}

#[tokio::test]
async fn a_chinese_owner_with_an_english_person_lets_no_chinese_out() {
    let (them, me, window) = whole_way(Lang::Zh, Lang::En).await;
    no_han("to them", &them);
    assert_eq!(of(&them, "ask.progress")[0]["text"], "Working on it");
    assert_eq!(
        of(&them, "ask.deliver")[0]["summary"],
        "The export button is in"
    );
    let gloss = of(&me, "self.ask.gloss").last().unwrap()["gloss"].to_string();
    assert!(gloss.contains("导出按钮加好了"), "{gloss}"); // zh-ok
    assert!(window[0].starts_with("我接了Bob托付的一件事")); // zh-ok
    let card = window.iter().find(|t| t.starts_with("# ")).unwrap();
    assert!(card.contains("用英语写"), "{card}"); // zh-ok
}

/// What comes in the wrong language does not go: the model's, the window's.
#[tokio::test]
async fn words_they_could_not_read_do_not_go() {
    // The model answered in mine instead of theirs: “got it” goes, the question stays with me.
    let w = pair("receive", "zh-CN", "en", english()).await;
    w.ai(json!({ "restated": "给笔记页加一个导出按钮，文件名带上日期", "steps": [], "unclear": [ // zh-ok
        { "item_id": "it_2", "theirs": "has the date", "why": "没说哪个日期", "question": "文件名里写哪个日期？" }] })); // zh-ok
    let (them, _) = apart(&w.go().await);
    assert_eq!(of(&them, "ask.ack")[0]["restated"], "Got it");
    assert!(of(&them, "ask.question").is_empty());
    let t = w.take().await;
    assert_eq!(t.mismatches.len(), 1);
    assert_eq!(t.mismatches[0].question, None);

    // Words drafted in the wrong one: ours, in theirs.
    let w = pair("me", "zh-CN", "en", english()).await;
    w.go().await;
    w.tap(json!({ "what": "words", "about": "decline" }))
        .await
        .unwrap();
    w.ai(json!({ "text": "这几天腾不出手，这件事先不接了，不好意思" })); // zh-ok
    w.go().await;
    let x = w.take().await.words.unwrap().text.unwrap();
    assert_eq!(
        x,
        "I can’t take this one on this time. Just letting you know."
    );
    let m = w.db(|db| ask_lang::mine(db, ASK, &x)).await;
    assert_eq!(m.as_deref(), Some("这件事我这次接不了，跟你说一声。")); // zh-ok

    // The window: its progress goes as our word; its question is written again, then waits for me.
    let w = World::working_in("receive", "zh-CN", "en", english()).await;
    let r = w
        .call(
            "ask_progress",
            "p1",
            json!({ "ask_id": ASK, "text": "按钮加好了，正在改文件名" }), // zh-ok
        )
        .await
        .unwrap();
    assert!(r["note"].as_str().unwrap().contains("英语"), "{r}"); // zh-ok
    // 「Working on it」 was told as it opened, and no line is further on: nothing goes.
    assert!(of(&w.sent().await, "ask.progress").is_empty());
    let ask_it = json!({ "ask_id": ASK, "text": "旧的按钮还要不要留着？" }); // zh-ok
    assert_eq!(
        w.call("ask_question", "q1", ask_it.clone()).await,
        Err("bad_input".into())
    );
    assert!(of(&w.sent().await, "ask.question").is_empty());
    assert_eq!(
        w.call("ask_question", "q2", ask_it).await,
        Err("held".into())
    );
    let v = w.sent().await;
    assert!(of(&v, "ask.question").is_empty());
    assert_eq!(notices(&v), ["clone_pending"], "I see it first");

    // A delivery the check could not put in their language never goes by itself.
    let w = World::working_in("receive", "zh-CN", "en", english()).await;
    w.call("ask_deliver", "d1", handed(Lang::Zh)).await.unwrap();
    w.sent().await;
    w.ai(all_ok());
    let v = w.go().await;
    assert!(of(&v, "ask.deliver").is_empty());
    let t = w.take().await;
    assert_eq!(
        (t.step, t.held.as_deref()),
        (Step::WaitDeliver, Some("not_their_language")),
        "I am told why"
    );
    assert_eq!(
        of(&v, "self.ask.take").last().unwrap()["held"],
        "not_their_language"
    );
    // My tap: it goes.
    w.tap(json!({ "what": "deliver" })).await.unwrap();
    assert_eq!(of(&w.sent().await, "ask.deliver").len(), 1);
}

/// Progress in the wrong language: only our word goes, and the same thing said right goes at once
/// after it; how it stands is not said twice; what it means is kept for me.
#[tokio::test]
async fn progress_is_written_again_at_once_and_has_its_meaning() {
    let w = World::working_in("receive", "zh-CN", "en", english()).await;
    let say = async |id: &str, text: &str, more: Value| {
        let mut x = json!({ "ask_id": ASK, "text": text });
        for (k, v) in more.as_object().unwrap() {
            x[k] = v.clone();
        }
        let r = w.call("ask_progress", id, x).await;
        (r, w.sent().await)
    };
    w.later(61_000);
    let (r, v) = say(
        "p1",
        "按钮加好了", // zh-ok
        json!({ "item_states": { "it_1": "done" } }),
    )
    .await;
    assert!(r.unwrap()["note"].is_string());
    assert_eq!(of(&v, "ask.progress")[0]["fixed"], true);
    assert_eq!(of(&v, "ask.progress")[0]["item_states"]["it_1"], "done");
    // Wrong again, nothing more done: nothing goes a second time.
    let (r, v) = say("p2!", "正在改文件名", json!({})).await; // zh-ok
    assert!(r.unwrap()["note"].is_string());
    assert!(of(&v, "ask.progress").is_empty(), "{v:?}");
    // Right, the same second.
    let (r, v) = say(
        "p3!",
        "The button is in, now the file name",
        json!({ "meaning": "按钮加好了，在改文件名" }), // zh-ok
    )
    .await;
    assert_eq!(r.unwrap(), json!({ "ok": true }));
    let p = of(&v, "ask.progress");
    assert_eq!(p[0]["text"], "The button is in, now the file name");
    assert!(p[0].get("meaning").is_none(), "mine alone");
    let m = w
        .db(|db| ask_lang::mine(db, ASK, "The button is in, now the file name"))
        .await;
    assert_eq!(m.as_deref(), Some("按钮加好了，在改文件名")); // zh-ok
    // What did go still keeps the next one waiting.
    let (r, _) = say("p4!", "Almost there with the name", json!({})).await;
    assert_eq!(r, Err("too_many".into()));
}

/// My phone and theirs are English, my Mac is Chinese: what the window hands over is Chinese, and
/// still the check is asked for theirs, and theirs is what goes.
#[tokio::test]
async fn a_window_in_a_third_language_is_put_in_theirs() {
    let w = World::working_in("receive", "en", "en", english()).await;
    w.db(|db| words::mine_is(db, "zh-Hans").unwrap()).await;
    w.call("ask_deliver", "d1", handed(Lang::Zh)).await.unwrap();
    w.sent().await;
    let line = |id: &str| {
        json!({ "item_id": id, "verdict": "ok", "note": "", "where_out": "src/a.ts", "where_mine": "src/a.ts",
                "how_out": "Ran npm test, 12 passed", "how_mine": "Ran npm test, 12 passed" })
    };
    w.ai(json!({
        "items": [line("it_1"), line("it_2")],
        "summary_out": "The export button is in", "summary_mine": "The export button is in",
        "decisions": [{ "decision_id": "dc_1", "text_out": "Button place", "chose_out": "top right",
                        "text_mine": "Button place", "chose_mine": "top right" }],
    }));
    let (them, me) = apart(&w.go().await);
    let d = of(&them, "ask.deliver");
    assert_eq!(d.len(), 1, "it goes by itself");
    no_han("to them", &them);
    assert_eq!(d[0]["summary"], "The export button is in");
    assert!(of(&me, "self.ask.gloss").is_empty(), "nothing to explain");
}

impl World {
    /// A matter at work in `t_1`, in a pair of languages.
    async fn working_in(tier: &str, mine: &str, theirs: &str, brief: Value) -> World {
        let w = pair(tier, mine, theirs, brief).await;
        w.ai(json!({ "restated": "Add an export button", "steps": [], "unclear": [] }));
        w.go().await;
        w.event(ME, json!({ "type": "ask.accept", "project": "shop" }))
            .await;
        w.go().await;
        w.opened("t_1").await;
        w
    }
}

/// “not checked”, “not written”, “stuck”: Chinese, English, and our own words in all six.
#[test]
fn what_says_nothing_says_nothing_in_english_too() {
    for x in [
        "Tested",
        "tested, works fine",
        "All tests pass.",
        "Done",
        "It works",
        "n/a",
        "LGTM",
        "Not tested yet",
        "I haven’t tested it",
        "测过了，没问题", // zh-ok
        "没验",           // zh-ok
        "未確認",         // zh-ok
        "Non testé",
        "",
    ] {
        assert!(ask_files::hollow(x), "{x}");
    }
    for x in [
        "Ran npm test, 12 passed",
        "Opened the page on an iPad, the button shows",
        "node --test: 12 passed",
        "Exported one and the name had 2026-12-12 in it",
        "导出看过，文件名带日期", // zh-ok
        "テストを実行して 12 件通過",
    ] {
        assert!(!ask_files::hollow(x), "{x}");
    }
    for x in [
        "Not tested",
        "not yet verified",
        "Haven't tried it",
        "I couldn’t test it here",
        "It hasn't been checked",
        "untested",
        "N/A",
        "没验",     // zh-ok
        "没有验过", // zh-ok
        "Sin probar",
        "None.",
        "nothing",
        "TBD",
        "Todo…",
        "Can’t try it here, no iPad",
        "Can't test without a card",
        "Can't test the payment flow",
    ] {
        assert!(ask_files::untested(x), "{x}");
    }
    for x in [
        "Ran the tests",
        "Nothing broke after npm test, 12 passed",
        "None of the 42 tests failed (npm test)",
        "Nothing regressed: ran npm test, 42 passed",
        "Todo page opens with 3 items, checked in Safari",
        "Can't try an empty name any more: checked in Safari",
        "Tested on an iPhone",
        "Note: checked by hand on the page",
        "验过，跑了 12 条", // zh-ok
    ] {
        assert!(!ask_files::untested(x), "{x}");
    }
    for x in ["", "-", "N/A", "none", "没写", "Not stated", "記載なし"] {
        assert!(ask_files::no_place(x), "{x}");
    }
    assert!(!ask_files::no_place("src/a.ts"));
    for x in [
        "Stuck on the login page",
        "I’m blocked by the API key",
        "卡在登录", // zh-ok
        "Bloqué",
        "Stuck.",
        "Blocked: no API key",
    ] {
        assert!(ask_files::stuck(x), "{x}");
    }
    for x in [
        "Blocked users list is done",
        "Stuck pixels are gone",
        "Blocked-user page is in",
    ] {
        assert!(!ask_files::stuck(x), "{x}");
    }
    assert!(!ask_files::stuck("Working on the sticky header"));
}

/// Surely another language, and not a name, a path or a quoted button in their own.
#[test]
fn another_language_is_told_from_a_word_of_one() {
    use words::not_in;
    for (l, x) in [
        (Lang::En, "按钮放右上还是底栏？"),               // zh-ok
        (Lang::En, "config.ts 里的开关要不要默认打开？"), // zh-ok
        (Lang::Zh, "Should the button go in the top right?"),
        (Lang::Ja, "按钮放在右上角还是放在底栏里面"), // zh-ok
        (Lang::Ko, "ボタンは右上ですか"),
        (
            Lang::Es,
            "Should the button go in the top right or at the bottom?",
        ),
        (Lang::Zh, "ボタンは右上ですか"),
        // Short, and still a sentence.
        (Lang::Zh, "The button is in"),
        (Lang::Ja, "The export button is in"),
        (Lang::Ko, "It is in the menu"),
    ] {
        assert!(not_in(l, x), "{l:?}: {x}");
    }
    for (l, x) in [
        (Lang::En, "Should the button say 保存草稿?"), // zh-ok
        (Lang::En, "Ask 李琴 about it"),               // zh-ok
        (Lang::En, "src/a.ts"),
        (Lang::Zh, "src/a.ts"),
        (Lang::Zh, "npm test, 12 passed"),
        (Lang::Zh, "把 Save draft 改成「保存」"), // zh-ok
        (Lang::Ja, "完了"),                       // zh-ok
        (Lang::Fr, "npm test : 12 réussis"),
    ] {
        assert!(!not_in(l, x), "{l:?}: {x}");
    }
}

/// Whichever language the first sentence is in, the task is known for what it is.
#[test]
fn a_matters_task_is_known_in_every_language() {
    let dir = std::env::temp_dir().join(format!("pp-named {}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    for l in words::LANGS {
        let label = words::plain(l, "事名"); // zh-ok
        let text = format!(
            "# x\n\n<from_them from=\"Bob\">{label}{}Export &amp; print\n</from_them>\n",
            l.colon()
        );
        let card = take::write_card(&dir, ASK, &text).unwrap();
        for said in [
            take::first_words("Bob", ASK, &card, l),
            take::go_on_words("Bob", "Export", ASK, &card, l),
        ] {
            assert_eq!(
                take::named(&said).as_deref(),
                Some("Export & print"),
                "{said}"
            );
            assert!(take::opened_for(&said, Some(ASK)), "{said}");
            assert!(!take::opened_for(&said, Some("ask_0")), "{said}");
            assert!(l == Lang::Zh || l == Lang::Ja || !han(&said), "{said}");
        }
    }
    assert!(!take::opened_for("Please add an export button", None));
    let _ = std::fs::remove_dir_all(&dir);
}

/// Whose language: their phone's, whatever they typed last; mine by my phone, then the Mac.
#[tokio::test]
async fn whose_language_is_which() {
    let w = world_bare("receive").await;
    w.db(|db| {
        assert_eq!(words::owner(db), Lang::Zh);
        words::mine_is(db, "fr").unwrap();
        assert_eq!((words::owner(db), words::window(db)), (Lang::Fr, Lang::Fr));
        words::phone_is(db, &json!("en"));
        words::phone_is(db, &json!("nonsense"));
        assert_eq!((words::owner(db), words::window(db)), (Lang::En, Lang::Fr));
        assert_eq!(words::said_in(db, "给笔记页加个导出按钮"), Lang::Zh); // zh-ok
        assert_eq!(words::said_in(db, "https://x.com 👍"), Lang::En);
        assert_eq!(words::reads(db, BOB), Lang::En, "not known: as I do");
    })
    .await;
    w.event(BOB, chinese()).await;
    w.db(|db| assert_eq!(words::reads(db, BOB), Lang::Zh, "`lang` of the brief"))
        .await;
    w.db(|db| {
        words::heard(db, BOB, &json!("ko")).unwrap();
        assert_eq!(words::reads(db, BOB), Lang::Ko);
    })
    .await;
}
