//! The sender's side in other languages (G4): the card in the language of my sentence, what I read in
//! mine, what goes back to the other side in theirs.

use super::*;
use pocketpane_core::clone::words;

fn han(s: &str) -> bool {
    s.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))
}

fn set(f: &Fake, mine: &str, theirs: &str) {
    words::mine_is(&f.db, mine).unwrap();
    words::phone_is(&f.db, &json!(mine));
    words::heard(&f.db, BOB, &json!(theirs)).unwrap();
    f.db.update_contact(BOB, NOW, |m| {
        m.insert("name".into(), json!("Bob"));
    })
    .unwrap();
}

/// An English sentence makes an English card, English reasons and English notices, whoever it is
/// for; the prompts say so.
#[tokio::test]
async fn an_english_sentence_is_english_to_the_end() {
    let side = Mutex::new(Fake::new());
    let srv = Srv::default();
    set(&*side.lock().await, "en", "zh-CN");
    let ai = Canned::new(vec![
        says(
            json!({ "title": "Export button on the notes page", "too_big": 0, "questions": [
            { "text": "Change the iPhone layout too?", "options": [
                { "label": "Leave the iPhone alone", "note": "Only the iPad changes" },
                { "label": "Change both", "note": "More to test" } ] } ] }),
        ),
        says(
            json!({ "title": "Export button on the notes page", "one_line": "Show export on iPad",
            "want": "The export button shows in both columns",
            "items": [ { "text": "The button shows in both columns", "level": "must" },
                       { "text": "Add a share button", "level": "must" } ] }),
        ),
        says(
            json!({ "reqs": [ { "item_id": "it_2", "text": "Add a share button", "strength": "must" } ] }),
        ),
        says(
            json!({ "mismatches": [ { "item_id": "it_2", "kind": "invented" },
                                     { "kind": "missing_limit", "quote": "before Friday" } ] }),
        ),
    ]);
    let env = env();
    let raw = json!({ "what": "draft", "step": "start", "draft_id": "dr_en", "to": BOB, "turn": 1,
                      "said": "Please show the export button on iPad before Friday", "project": "app", "lang": "en" });
    ask_send::act(&side, &&srv, &ai, &env, &raw).await;
    ask_send::round(&side, &&srv, &ai, &env).await.unwrap();
    let no = ask_send::act(
        &side,
        &&srv,
        &ai,
        &env,
        &json!({ "what": "draft", "step": "answer", "draft_id": "dr_en", "answers": [], "turn": 2 }),
    )
    .await;
    assert_eq!(no.1["card_text"], "Questions still to answer: 1");
    let answers =
        json!([{ "question_id": "q_1", "picks": ["Leave the iPhone alone"], "text": "for now" }]);
    ask_send::act(
        &side,
        &&srv,
        &ai,
        &env,
        &json!({ "what": "draft", "step": "answer", "draft_id": "dr_en", "answers": answers, "turn": 3 }),
    )
    .await;
    for _ in 0..3 {
        ask_send::round(&side, &&srv, &ai, &env).await.unwrap();
    }
    let f = side.lock().await;
    let d = f.last("self.ask.draft");
    assert_eq!(d["stage"], "ready", "{d}");
    assert_eq!(
        d["brief"]["title"], "Export button on the notes page",
        "not cut short"
    );
    assert_eq!(
        d["brief"]["your_choices"],
        json!(["Change the iPhone layout too? Leave the iPhone alone; for now"])
    );
    assert_eq!(
        d["mismatches"][0]["text"],
        "You didn’t say this. Your clone added it"
    );
    assert_eq!(
        d["mismatches"][1]["text"],
        "You said “before Friday”, and it’s missing here"
    );
    for (_, p, _) in &f.out {
        assert!(!han(&p.to_string()), "{p}");
    }
    let first = &f.notices("ask_ask_first")[0];
    assert_eq!(
        (&first["line"], &first["buttons"]),
        (&json!("Questions for you: 1"), &json!(["Answer"]))
    );
    for j in ai.jobs().iter().take(2) {
        assert!(
            j.system.contains("a person reads in English"),
            "{}",
            j.system
        );
    }
    assert!(ai.jobs()[0].system.contains("don't guess he / she"));
}

/// My phone in English, the sentence in Chinese: the card and the reasons in Chinese, the cards
/// around it in English.
#[tokio::test]
async fn the_sentence_says_which_language() {
    let side = Mutex::new(Fake::new());
    let srv = Srv::default();
    set(&*side.lock().await, "en", "en");
    let ai = Canned::new(vec![says(
        json!({ "title": "导出按钮", "questions": [ // zh-ok
        { "text": "iPhone 上要不要也改？", "options": [{ "label": "不动" }, { "label": "一起改" }] } ] }), // zh-ok
    )]);
    let env = env();
    let raw = json!({ "what": "draft", "step": "start", "draft_id": "dr_zh", "to": BOB, "turn": 1,
                      "said": "把导出按钮在 iPad 上弄出来" }); // zh-ok
    ask_send::act(&side, &&srv, &ai, &env, &raw).await;
    ask_send::round(&side, &&srv, &ai, &env).await.unwrap();
    assert!(
        ai.jobs()[0]
            .system
            .contains("a person reads in Simplified Chinese")
    );
    let f = side.lock().await;
    assert_eq!(
        f.notices("ask_ask_first")[0]["line"],
        "Questions for you: 1"
    );
}

/// A delivery checked: the note in my language, what goes back to them in theirs; 「not tested」 and
/// 「Tested, works」 are no proof in English either.
#[tokio::test]
async fn a_check_is_in_both_languages() {
    let run = async |mine: &str, theirs: &str, items: Value, said: Value| {
        let side = Mutex::new(Fake::new());
        let srv = Srv::default();
        {
            let f = side.lock().await;
            set(&f, mine, theirs);
            let d = ev(
                "ask.deliver",
                M2,
                json!({ "summary": "Done", "items": items }),
            );
            matter(
                &f,
                &[
                    (M2, ev("ask.accept", M1, json!({ "by": "human" }))),
                    (M3, d),
                ],
                PC,
                None,
            );
            ask::set_claimed(&f.db, ASK, PC, NOW).unwrap();
        }
        let ai = Canned::new(vec![says(said)]);
        ask_send::round(&side, &&srv, &ai, &env()).await.unwrap();
        let f = side.lock().await;
        (
            f.last("self.ask.check")["items"].clone(),
            f.last("self.ask.gloss")["gloss"].clone(),
            ai.jobs()[0].system.clone(),
        )
    };
    let items = json!([
        { "item_id": "it_1", "result": "done", "where": "src/a.ts", "how_verified": "Tested, works fine", "evidence": [] },
        { "item_id": "it_2", "result": "done", "where": "n/a", "how_verified": "Not tested yet", "evidence": [] },
    ]);
    let ok = json!({ "items": [ { "item_id": "it_1", "verdict": "ok", "note": "Looks right" },
                                { "item_id": "it_2", "verdict": "ok", "note": "Looks right" } ] });
    // Both in English: no green tick, no Chinese, nothing said twice.
    let (c, gloss, _) = run("en", "en", items.clone(), ok.clone()).await;
    assert_eq!(c[0]["verdict"], "doubt", "{c}");
    assert_eq!(
        c[0]["note"],
        "It only says “Tested, works fine”, not how it was tested or what came up"
    );
    assert_eq!(c[1]["note"], "They haven’t tested it yet");
    assert!(c[0].get("say").is_none() && gloss.is_null());
    assert!(!han(&c.to_string()));
    // I read Chinese, they read English.
    let said = json!({ "items": [
        { "item_id": "it_1", "verdict": "missing", "note": "按钮只在一栏里有", "say": "The button only shows in one column" }, // zh-ok
        { "item_id": "it_2", "verdict": "doubt", "note": "看不到日期", "say": "看不到日期，请查一下" } ] }); // zh-ok
    let (c, gloss, system) = run("zh-CN", "en", items, said).await;
    assert_eq!(c[0]["note"], "按钮只在一栏里有"); // zh-ok
    assert_eq!(c[0]["say"], "The button only shows in one column");
    assert_eq!(c[1]["say"], "Not sure yet", "Chinese does not go to them");
    assert_eq!(gloss[0]["mine"], "按钮只在一栏里有"); // zh-ok
    assert!(
        system.contains("write it in English")
            && system.contains("write it in Simplified Chinese")
            && system.contains("add nothing to say that note doesn't have"),
        "{system}"
    );
    let means = |gloss: &Value, t: &str| {
        let l = gloss.as_array().unwrap();
        l.iter().find(|x| x["text"] == t).map(|x| x["mine"].clone())
    };
    // What went is our plain word: its meaning is that word's, not what my note says of it.
    assert_eq!(c[1]["note"], "看不到日期"); // zh-ok
    assert_eq!(means(&gloss, "Not sure yet"), Some(json!("还说不清行不行"))); // zh-ok
    // A key or a path of this computer never goes in what is sent back.
    let key = format!("sk-{}-{}", "ant", "a1B2".repeat(12));
    let items = json!([
        { "item_id": "it_1", "result": "done", "where": "src/a.ts", "how_verified": "Ran npm test, 4 passed", "evidence": [] },
        { "item_id": "it_2", "result": "done", "where": "src/b.ts", "how_verified": "Ran npm test, 4 passed", "evidence": [] },
    ]);
    let said = json!({ "items": [
        { "item_id": "it_1", "verdict": "missing", "note": "和我电脑上的那份不一样", "say": "It differs from ~/notes/plan.md" }, // zh-ok
        { "item_id": "it_2", "verdict": "doubt", "note": "钥匙写在里面了", "say": format!("It has the key {key} in it") } ] }); // zh-ok
    let (c, gloss, _) = run("zh-CN", "en", items, said).await;
    assert_eq!(c[0]["say"], "It’s not what this item asks for");
    assert_eq!(c[0]["note"], "和我电脑上的那份不一样", "mine stays"); // zh-ok
    assert_eq!(c[1]["say"], "Not sure yet");
    assert_eq!(
        means(&gloss, "It’s not what this item asks for"),
        Some(json!("和这条要的不一样")) // zh-ok
    );
}

/// Their clone asks: the answer in their language, where it is said by their name for it, the
/// meaning beside it for me; an answer in the wrong language goes to me instead.
#[tokio::test]
async fn an_answer_is_in_their_language() {
    let run = async |said: Value| {
        let side = Mutex::new(Fake::new());
        let srv = Srv::default();
        {
            let f = side.lock().await;
            set(&f, "zh-CN", "en");
            let q = ev(
                "ask.question",
                M1,
                json!({ "question_id": "q_1", "text": "May I touch the iPhone?", "to": "clone" }),
            );
            matter(&f, &[(M2, q)], PC, None);
            ask::set_claimed(&f.db, ASK, PC, NOW).unwrap();
        }
        let ai = Canned::new(vec![says(said)]);
        ask_send::round(&side, &&srv, &ai, &env()).await.unwrap();
        let f = side.lock().await;
        (
            f.last("ask.answer"),
            f.last("self.ask.gloss"),
            f.last("ask.escalate"),
            f.notices("ask_their_question").len(),
        )
    };
    let src = json!([{ "name": "交代", "part": "最要小心" }]); // zh-ok
    let (a, g, _, _) = run(json!({ "answer": "No, leave the iPhone layout alone.", "meaning": "不要动 iPhone。", "sources": src })).await; // zh-ok
    assert_eq!(a["text"], "No, leave the iPhone layout alone.");
    assert_eq!(
        a["sources"],
        json!([{ "name": "The brief", "part": "Watch out for" }])
    );
    assert_eq!(g["gloss"][0]["mine"], "不要动 iPhone。"); // zh-ok
    let (a, _, e, n) = run(json!({ "answer": "不要动 iPhone 那边的排法。", "sources": src })).await; // zh-ok
    assert!(a.is_null(), "{a}");
    assert_eq!((e["question_id"].as_str(), n), (Some("q_1"), 1));
}
