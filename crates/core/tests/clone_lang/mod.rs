//! The clone in the other person's language (CC-029), what it fills in by the person's own rules
//! (CC-049), and what a contact sees while each sentence waits for a nod (CC-012). No `claude` runs.

use super::*;
use pocketpane_core::clone::words::{self, LANGS, WORDS};
use pocketpane_core::clone::words_ask;
use pocketpane_core::clone::{build, cards, learn, quote};

mod guards;
pub mod net;

/// Chinese is written in it.
fn han(s: &str) -> bool {
    s.chars()
        .any(|c| ('\u{3400}'..='\u{9fff}').contains(&c) || "，。！？「」《》、；：（）".contains(c))
}

/// Someone in the US, their clone, people who write English.
async fn in_english() -> World {
    awake_en().await
}

impl World {
    /// A web visitor says something on a page in a language.
    async fn on_page(&self, lang: &str, text: &str) {
        self.line(
            WEB,
            EVE,
            "human",
            text,
            json!({ "web": { "thread_id": &WEB[4..], "lang": lang } }),
        )
        .await;
        self.later(3_000);
        self.go().await;
    }
    fn seen(&self) -> Value {
        self.api.0.lock().unwrap().shown.last().cloned().unwrap()
    }
}

// ---------------------------------------------------------------- the table

#[test]
fn six_of_each_sentence() {
    let mut first = std::collections::HashSet::new();
    let holes = |s: &str| {
        let mut v: Vec<String> = s
            .split('{')
            .skip(1)
            .filter_map(|x| x.split_once('}').map(|(k, _)| k.to_string()))
            .collect();
        v.sort();
        v.dedup();
        v
    };
    for r in WORDS.iter().chain(words_ask::ASK) {
        assert!(first.insert(r[0]), "twice: {}", r[0]);
        for (i, s) in r.iter().enumerate() {
            assert!(!s.trim().is_empty(), "{}: nothing in {:?}", r[0], LANGS[i]);
            assert_eq!(holes(s), holes(r[0]), "{}: {s}", r[0]);
            // Chinese and Japanese have these characters; the others have none of them.
            if ![1, 2].contains(&i) {
                assert!(!han(s), "{:?}: {s}", LANGS[i]);
            }
        }
    }
}

/// Every sentence the code says to someone is in the table, by its key: found in the source, so that a
/// new one cannot be forgotten. What the model is told is not said to anyone, nor a comment.
#[test]
fn none_is_missing() {
    let said = regex::Regex::new(
        r#"(?s)\b(?:words::k|k|plain|says|is|line|t|say|row)\((?:[^()"]|\([^()]*\))*?"((?:[^"\\]|\\.)*)""#,
    )
    .unwrap();
    let mut n = 0;
    let mut missing = vec![];
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = vec![];
    let mut dirs = vec![src];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() && !p.ends_with("i18n") {
                dirs.push(p);
            } else if p.extension().is_some_and(|x| x == "rs") {
                files.push(p);
            }
        }
    }
    for f in files {
        let s = std::fs::read_to_string(&f).unwrap();
        if !s.contains("words::") && !s.contains("use super::words") {
            continue;
        }
        let s = s.split("#[cfg(test)]").next().unwrap();
        let code: String = s
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for c in said.captures_iter(&code) {
            let t = c[1].replace("\\n", "\n");
            // A sentence: more than one word, or one of ours with a capital; not a name, a field or a pattern.
            let sentence =
                t.contains(' ') && t.chars().next().is_some_and(|c| !c.is_ascii_lowercase());
            if !sentence
                || ["(?", "\\s", "{\"", "\\", "|", "["]
                    .iter()
                    .any(|x| t.contains(x))
            {
                continue;
            }
            n += 1;
            if words::row(&t).is_none() {
                missing.push(format!("{}: {t}", f.display()));
            }
        }
    }
    assert!(
        n > 400,
        "only {n} found: the pattern does not see them any more"
    );
    assert!(
        missing.is_empty(),
        "not in the table:\n{}",
        missing.join("\n")
    );
}

#[test]
fn what_goes_in_stays_as_it_is() {
    let t = words::t(
        Lang::En,
        "{owner} says: {text}",
        &[("owner", "{text}"), ("text", "{owner} $1")],
    );
    assert_eq!(t, "{text} says: {owner} $1");
    // The older Chinese form of the same key is still found.
    let t = words::t(
        Lang::En,
        "{owner}说：{text}", // zh-ok
        &[("owner", "{text}"), ("text", "{owner} $1")],
    );
    assert_eq!(t, "{text} says: {owner} $1");
    for (tag, l) in [
        ("zh-CN", Lang::Zh),
        ("zh-Hans", Lang::Zh),
        ("en-US", Lang::En),
        ("es", Lang::Es),
        ("ja_JP", Lang::Ja),
    ] {
        assert_eq!(Lang::of(tag), Some(l));
    }
    assert_eq!((Lang::of("de"), Lang::of("")), (None, None));
}

#[test]
fn which_language_it_is() {
    for (s, l) in [
        ("Hi, are you free next week?", Some(Lang::En)),
        ("你会做小程序吗", Some(Lang::Zh)), // zh-ok
        ("帮我看下 iPhone App Store 上架", Some(Lang::Zh)), // zh-ok
        ("What does 你好 mean?", Some(Lang::En)), // zh-ok
        ("いくらですか", Some(Lang::Ja)),
        ("予約ページを作れますか", Some(Lang::Ja)),
        ("얼마예요?", Some(Lang::Ko)),
        ("Bonjour, combien pour une page ?", Some(Lang::Fr)),
        ("Hola, ¿cuánto cuesta una página?", Some(Lang::Es)),
        ("👍", None),
        ("2:30", None),
    ] {
        assert_eq!(words::guess(s), l, "{s}");
    }
}

// ---------------------------------------------------------------- whose language

/// What they wrote does not tell: a visitor's is the page's, a contact's their phone's, as they spoke
/// or as they said hello; else what they wrote before; else mine.
#[tokio::test]
async fn each_in_their_own() {
    let w = awake_en().await;
    let ask = |r: &str| json!({ "kind": "ask_owner", "topic": "work", "question": r });
    for (lang, said) in [
        ("en", "I’ll ask Ning."),
        ("ja", "Ningさんに聞いてみます。"),
        ("ko", "Ning 님에게 물어볼게요."),
        ("fr", "Je demande à Ning."),
        ("es", "Le pregunto a Ning."),
        ("zh-CN", "我问问Ning。"), // zh-ok
    ] {
        w.will(ask("do you take deposits"));
        w.on_page(lang, "👍").await;
        assert_eq!(w.seen()["text"], said, "{lang}");
    }
    // My card about it is in mine all the same.
    assert_eq!(
        w.cards().await.pop().unwrap()["title"],
        "Lin asked something your clone can’t answer"
    );

    // A contact who wrote nothing that tells: their phone is English.
    w.will(ask("x"));
    w.line(BOB, BOB, "human", "2:30?", json!({ "lang": "en" }))
        .await;
    w.later(3_000);
    w.go().await;
    // In English, and nothing put before it.
    assert_eq!(w.out(BOB).await.pop().unwrap()["text"], "I’ll ask Ning.");
    // Not said: what they write in.
    w.will(ask("x"));
    w.says(EVE, "Hi, do you take deposits for a project?").await;
    assert!(
        w.out(EVE).await.pop().unwrap()["text"]
            .as_str()
            .unwrap()
            .ends_with("I’ll ask Ning.")
    );
    // Said hello from a phone in French, and wrote nothing that tells.
    w.line(EVE, EVE, "human", "👍", json!({})).await;
    w.db(|db| {
        words::heard(db, EVE, &json!("fr-CA")).unwrap();
        assert_eq!(words::theirs(db, EVE), Lang::Fr);
        words::heard(db, EVE, &json!("xx")).unwrap();
        assert_eq!(
            words::theirs(db, EVE),
            Lang::Fr,
            "not one of ours: as before"
        );
        // Nobody said a word yet: mine.
        assert_eq!(words::theirs(db, "a_cccccccccccccccccccccccc"), Lang::En);
        words::mine_is(db, "en").unwrap();
        assert_eq!(words::theirs(db, "a_cccccccccccccccccccccccc"), Lang::En);
    })
    .await;
}

/// The model: what they read in the language they speak, what I read in mine, my own words as they
/// are.
#[tokio::test]
async fn told_which_language() {
    let w = in_english().await;
    w.will(chat("Sure, weekends are for hiking."));
    w.on_page("fr", "Salut, ça va ?").await;
    let s = w.jobs(Purpose::CloneReply).pop().unwrap().system;
    for x in [
        "is written in French, all of it, never mixing two languages in one sentence",
        "names on the price list and in the rules as they are, untranslated",
        "RMB 5,000",
        "Dec 19",
        "gap) is written in English",
        "Write every value the visitor reads in French",
    ] {
        assert!(s.contains(x), "{x}");
    }
}

/// On the settings page and to the server: the opening in each language, what I wrote myself as it is.
#[tokio::test]
async fn what_it_can_help_with() {
    let w = in_english().await;
    let put = w.calls("/v1/clone/settings").pop().unwrap();
    let by = &put["can_help_by_lang"];
    assert_eq!(by["en"], put["can_help"]);
    assert_eq!(by["en"][0], "Get answers about Ning");
    assert_eq!(by["zh-CN"][0], "回答关于Ning的问题"); // zh-ok
    assert_eq!(by["es"][0], "Responder preguntas sobre Ning");
    assert_eq!(by.as_object().unwrap().len(), 6);
    let r = w
        .mac(json!({ "type": "clone.settings.set", "do": { "custom": ["Fix your bike"] } }))
        .await;
    assert_eq!(r["ok"], true);
    w.go().await;
    let by = w.calls("/v1/clone/settings").pop().unwrap()["can_help_by_lang"].clone();
    assert_eq!(
        (&by["en"][0], &by["ja"][0]),
        (&json!("Fix your bike"), &json!("Fix your bike"))
    );
    // The Mac is put into another language: the server has the opening in it with the next round.
    w.mac(json!({ "type": "clone.settings.set", "lang": "ja" }))
        .await;
    w.go().await;
    let put = w.calls("/v1/clone/settings").pop().unwrap();
    assert_eq!(put["can_help"], put["can_help_by_lang"]["ja"]);
    let (_, v) = w.db(|db| act::view(db, PC, T0, 0)).await;
    assert_eq!(v["lang"], "ja");
    assert!(
        v["opening"][0]
            .as_str()
            .unwrap()
            .starts_with("こんにちは。Ningさんの分身で")
    );
}

// ---------------------------------------------------------------- nothing in Chinese

/// One of everything, in a conversation in English: not one Chinese character reaches the other
/// person, my cards, the log or what a tap comes to.
#[tokio::test]
async fn all_of_it_in_english() {
    let w = in_english().await;
    let set = w
        .mac(json!({
            "type": "clone.settings.set", "pricing": "price_list", "do": { "follow_up": true },
            "prices": [{ "item": "Booking page", "price": "$1,120" }, { "item": "On-site help", "price": "$80/hour" }],
            "rules": [{ "name": "Workshop signup", "text": "Ask for a name, how many people, and which day." }],
        }))
        .await;
    assert_eq!(set["ok"], true, "{set}");
    let f = w.file("intro.txt", "Ning makes small apps. Ships in two weeks.");
    w.give(&f, true).await;
    let say = |v: Value| v;
    let all = [
        (
            "What do you do?",
            json!({ "kind": "answer", "topic": "work", "reply": "Small apps, mostly freelance.", "sources": ["ab_5"] }),
        ),
        (
            "Can you take a loan for Ning?",
            json!({ "kind": "refuse", "what": "wants a loan taken out" }),
        ),
        (
            "Do you do refunds?",
            json!({ "kind": "ask_owner", "topic": "work", "question": "refund policy" }),
        ),
        (
            "I want a partnership",
            json!({ "kind": "pass", "topic": "work", "who": "Lin", "what": "a partnership", "want": "a call" }),
        ),
        ("man or woman?", json!({ "kind": "private" })),
        (
            "Send me your intro",
            json!({ "kind": "give", "topic": "work", "files": ["file1"] }),
        ),
        (
            "How much for a booking page and 2 hours on site?",
            json!({ "kind": "quote", "topic": "work", "quote": [{ "ref": "price1" }, { "ref": "price2", "qty": 2 }] }),
        ),
        (
            "Any discount?",
            json!({ "kind": "quote", "topic": "work", "quote": [{ "ref": "price1" }], "extra": "10% off" }),
        ),
        (
            "Let’s meet Friday at 3 pm about the booking page",
            json!({ "kind": "time", "topic": "work", "when": "Friday at 3 pm", "about": "the booking page" }),
        ),
        (
            "I’d like to meet",
            json!({ "kind": "time", "topic": "work", "about": "apps" }),
        ),
        (
            "Write it up: a booking page, customers pick a slot, by March 1",
            json!({ "kind": "matter", "topic": "work", "title": "Booking page", "one_line": "Customers book a slot", "items": ["customers pick a slot"], "due": "March 1" }),
        ),
        (
            "Write it up: a landing page with a form",
            json!({ "kind": "matter", "topic": "work", "title": "Landing page", "one_line": "a landing page with a form", "items": ["a form"] }),
        ),
        ("Introduce me", json!({ "kind": "intro", "topic": "work" })),
        (
            "Sign me up: Lin, 3 people, Saturday",
            json!({ "kind": "sheet", "topic": "work", "rule": "rule1", "rows": [{ "label": "Name", "text": "Lin" }, { "label": "People", "text": "3 people" }, { "label": "Day", "text": "Saturday" }] }),
        ),
        // Made at once from what they said, no questions first.
        (
            "Make me a game where I catch fruit",
            json!({ "kind": "build", "topic": "other", "page_kind": "game", "title": "Fruit Catch", "ask": "catch falling fruit" }),
        ),
        ("Quiz me", json!({ "kind": "quiz" })),
        ("Forget me please", json!({ "kind": "forget" })),
    ];
    for (asked, got) in all {
        w.will(say(got));
        w.on_page("en", asked).await;
        // The limit of a day, and the next one is another sentence.
        w.later(60_000);
    }
    // By the rules of code alone: handed over, a file, no more updates.
    let card = {
        let s = w.api.0.lock().unwrap();
        let mut c = s
            .shown
            .iter()
            .filter(|x| x["actions"]["kind"] == "intro_card");
        c.next_back().unwrap()["actions"].clone()
    };
    let words = cards::words(Lang::En, &card);
    w.line(
        WEB,
        EVE,
        "human",
        &words,
        json!({ "web": { "thread_id": &WEB[4..], "lang": "en", "card": card } }),
    )
    .await;
    w.later(3_000);
    w.go().await;
    w.line(WEB, EVE, "human", "", json!({ "web": { "thread_id": &WEB[4..], "lang": "en" }, "files": [{ "file_id": "vf_1", "name": "brief.pdf", "size": 9, "mime": "application/pdf" }] })).await;
    w.later(3_000);
    w.go().await;
    w.on_page("en", "Unsubscribe").await;
    // What I tap.
    let gone = w
        .phone(json!({ "approve": { "pending_id": "pd_none" } }))
        .await;
    assert_eq!(gone["card_text"], "This message is no longer here");
    let none = w.phone(json!({ "answers": [] })).await;
    assert_eq!(none["card_text"], "There’s no answer yet");
    // A contact too.
    w.will(json!({ "kind": "pass", "topic": "work" }));
    w.says(BOB, "Can we talk about a project?").await;

    let mut read: Vec<String> = vec![];
    {
        let s = w.api.0.lock().unwrap();
        for x in &s.shown {
            read.push(json!([x["text"], x["actions"]]).to_string());
        }
    }
    let for_me = [w.cards().await, w.out(BOB).await].concat();
    read.extend(for_me.iter().map(Value::to_string));
    read.extend(w.log.lock().unwrap().iter().cloned());
    read.extend([gone.to_string(), none.to_string()]);
    let bad: Vec<&String> = read.iter().filter(|t| han(t)).collect();
    assert!(bad.is_empty(), "Chinese in:\n{bad:#?}");
    let whole = read.join("\n");
    for x in [
        "I won’t do that one.",
        "I’ll ask Ning.",
        "That’s one to ask them directly.",
        "I’ve sent you “intro.txt”.",
        "$1,280",
        "On-site help (per hour) × 2",
        "What day and time would you like?",
        "When do you need it?",
        "OK, making Lin’s Fruit Catch.",
        "Want me to forget you?",
        "Passed to Ning. Anything else?",
        "OK, I won’t send you these updates any more.",
        "Declined Lin: wants a loan taken out",
        "Final once Ning confirms",
        "Workshop signup",
        "Lin wants to reach you",
    ] {
        assert!(whole.contains(x), "not said: {x}\n{whole}");
    }
    // Nothing asked before the game is made any more.
    for x in ["What kind of game?", "What should it look like?"] {
        assert!(!whole.contains(x), "said: {x}\n{whole}");
    }
}

// ---------------------------------------------------------------- money as it is written there

#[test]
fn sums_as_they_are_written() {
    let list = |v: &[(&str, &str)]| -> Vec<pocketpane_core::clone::profile::Price> {
        v.iter()
            .map(|(i, p)| pocketpane_core::clone::profile::Price {
                item: (*i).into(),
                price: (*p).into(),
            })
            .collect()
    };
    let one = |price: &str, l: Lang, mine: Lang| {
        quote::lines(
            &list(&[("Page", price)]),
            &json!([{ "ref": "price1" }]),
            l,
            mine,
        )
        .map(|x| x.1)
    };
    for (price, l, mine, said) in [
        ("$1,120", Lang::En, Lang::En, "$1,120"),
        ("$1,120", Lang::Zh, Lang::En, "1120 美元"), // zh-ok
        ("$1,120", Lang::Fr, Lang::En, "1\u{202f}120\u{a0}$"),
        ("$1,120", Lang::Es, Lang::En, "$1,120"),
        ("1120", Lang::En, Lang::En, "$1,120"),
        ("1120 dollars", Lang::En, Lang::En, "$1,120"),
        ("$99.50", Lang::En, Lang::En, "$99.50"),
        ("$80/hour", Lang::En, Lang::En, "$80"),
        ("$80 per hour", Lang::En, Lang::En, "$80"),
        ("$25 each", Lang::En, Lang::En, "$25"),
        ("5000 元", Lang::En, Lang::Zh, "CN¥5,000"), // zh-ok
        ("5000 元", Lang::Zh, Lang::Zh, "5000 元"),  // zh-ok
        ("¥5000", Lang::Ja, Lang::Ja, "5,000円"),    // zh-ok
        ("50000원", Lang::Ko, Lang::Ko, "50,000원"),
    ] {
        assert_eq!(one(price, l, mine).as_deref(), Some(said), "{price} {l:?}");
    }
    for not_one in ["from $500", "$500+", "$500-800", "ask me", "about $500"] {
        assert_eq!(one(not_one, Lang::En, Lang::En), None, "{not_one}");
    }
    let (l, _) = quote::lines(
        &list(&[("On-site help", "$80/hour")]),
        &json!([{ "ref": "price1", "qty": 3 }]),
        Lang::En,
        Lang::En,
    )
    .unwrap();
    assert_eq!(
        l[0],
        json!({ "label": "On-site help (per hour) × 3", "amount": "$240" })
    );
}

// ---------------------------------------------------------------- filled in by my rule

#[tokio::test]
async fn filled_in_by_my_rule() {
    let w = awake_en().await;
    let set = |v: Value| json!({ "type": "clone.settings.set", "rules": v });
    for bad in [
        json!([{ "name": "", "text": "x" }]),
        json!([{ "name": "Signup", "text": "" }]),
        json!([{ "name": "Signup", "text": "x".repeat(501) }]),
        json!([{ "name": "Signup", "text": "a" }, { "name": "Signup", "text": "b" }]),
        json!(
            (0..11)
                .map(|i| json!({ "name": format!("rule{i}"), "text": "x" }))
                .collect::<Vec<_>>()
        ),
        json!("Signup"),
    ] {
        assert_eq!(
            w.mac(set(bad.clone())).await["error"],
            "bad_request",
            "{bad}"
        );
    }
    let r = w
        .mac(set(
            json!([{ "name": "Signup", "text": "The password is hunter2hunter2" }]),
        ))
        .await;
    assert_eq!(r["error"], "sensitive", "{r}");
    // Nothing to fill in by: it is mine to say.
    w.will(json!({ "kind": "sheet", "topic": "work", "rule": "rule1", "rows": [{ "label": "Name", "text": "Lin" }] }));
    w.says(BOB, "I want to sign up, Lin").await;
    assert_eq!(
        w.said(BOB).await.last().unwrap(),
        &talk::passing(Lang::En, "Ning")
    );

    w.mac(set(
        json!([{ "name": "Signup", "text": "Ask for name, how many people, which day" }]),
    ))
    .await;
    let (_, v) = w.db(|db| act::view(db, PC, T0, 0)).await;
    assert_eq!(
        v["rules"],
        json!([{ "name": "Signup", "text": "Ask for name, how many people, which day" }])
    );
    let sheet =
        |rows: Value| json!({ "kind": "sheet", "topic": "work", "rule": "rule1", "rows": rows });
    w.will(sheet(json!([
        { "label": "Name", "text": "Lin" }, { "label": "People", "text": "3 people" }, { "label": "Day", "text": "Saturday" },
        // Not a word of theirs: left out.
        { "label": "Phone", "text": "13900000000" },
    ])));
    w.says(BOB, "I am Lin, 3 people, coming Saturday").await;
    let m = w.out(BOB).await.pop().unwrap();
    assert_eq!(
        m["card"],
        json!({ "kind": "sheet", "title": "Signup", "note": "Final once Ning confirms", "rows": [
            { "label": "Name", "text": "Lin" }, { "label": "People", "text": "3 people" }, { "label": "Day", "text": "Saturday" },
        ] })
    );
    assert!(
        m["text"]
            .as_str()
            .unwrap()
            .ends_with("Here it is, from what you told me. Take a look.")
    );
    let j = w.jobs(Purpose::CloneReply).pop().unwrap();
    assert!(
        j.system
            .contains("rule1 \"Signup\": Ask for name, how many people, which day")
    );
    let c = w.cards().await.pop().unwrap();
    assert_eq!(
        (&c["kind"], &c["push"], &c["title"]),
        (
            &json!("sheet_sent"),
            &json!("people_event"),
            &json!("Bob filled in “Signup”")
        )
    );

    // Money that is not on the list does not stand on it, whoever named it.
    w.mac(json!({ "type": "clone.settings.set", "pricing": "price_list", "prices": [{ "item": "Venue", "price": "$300" }] })).await;
    w.will(sheet(
        json!([{ "label": "Name", "text": "Lin" }, { "label": "Deposit", "text": "$500" }]),
    ));
    w.says(BOB, "Lin, deposit $500").await;
    assert_eq!(
        w.said(BOB).await.last().unwrap(),
        &talk::passing(Lang::En, "Ning")
    );
    w.will(sheet(
        json!([{ "label": "Name", "text": "Lin" }, { "label": "Venue", "text": "$300" }]),
    ));
    w.says(BOB, "Lin, the $300 venue one").await;
    assert_eq!(
        w.out(BOB).await.pop().unwrap()["card"]["rows"][1]["text"],
        "$300"
    );
    // What goes to one who draws no cards.
    let t = cards::words(Lang::En, &m["card"]);
    assert!(
        t.contains("Signup")
            && t.contains("People: 3 people")
            && t.contains("Final once Ning confirms")
    );
}

// ---------------------------------------------------------------- my name and picture, changed

/// What anyone sees at my address follows my name and picture (CC-113): sent once when they changed,
/// not again when they did not, and not at all before I have an address.
#[tokio::test]
async fn my_new_name_is_shown() {
    let w = awake_en().await;
    let key = w
        .secrets
        .load()
        .unwrap()
        .unwrap()
        .account
        .unwrap()
        .profile_key;
    let sealed = |version: i64, name: &str, photo: &str| {
        let p =
            json!({ "name": name, "avatar_jpeg_b64": photo, "updated_at": "2026-12-12T00:00:00Z" });
        json!({ "account_id": ME, "version": version,
                "ciphertext": pocketpane_crypto::people::seal_profile(&key, ME, version, &p).unwrap() })
    };
    let put = |v: Value| w.api.0.lock().unwrap().sealed = v;
    let look = || async {
        w.later(6 * 60_000);
        w.go().await;
    };
    put(sealed(1, "Ning", "AAAA"));
    look().await;
    let shown = w.calls("/v1/profile/public");
    assert_eq!(
        shown,
        [json!({ "display_name": "Ning", "avatar_jpeg_b64": "AAAA" })]
    );
    look().await;
    assert_eq!(w.calls("/v1/profile/public").len(), 1, "nothing changed");
    put(sealed(2, "Ning Ning", "AAAA"));
    look().await;
    put(sealed(3, "Ning Ning", "BBBB"));
    look().await;
    let shown = w.calls("/v1/profile/public");
    assert_eq!(shown.len(), 3);
    assert_eq!(shown[1]["display_name"], "Ning Ning");
    assert_eq!(shown[2]["avatar_jpeg_b64"], "BBBB");
    // The opening on the page says it too.
    assert!(
        w.calls("/v1/clone/settings").pop().unwrap()["can_help"][0]
            .as_str()
            .unwrap()
            .contains("Ning Ning")
    );

    w.api.0.lock().unwrap().settings["address"] = Value::Null;
    look().await;
    put(sealed(4, "Someone else", "CCCC"));
    look().await;
    assert_eq!(
        w.calls("/v1/profile/public").len(),
        3,
        "no address, nothing to show"
    );
}

// ---------------------------------------------------------------- the activity log on my phone

/// What it did and what it turned down, as a line of its own kind, with whose conversation it is: the
/// phone hashes its contacts the same way (`apps/mobile/src/people/clone.test.ts` has the same one).
#[test]
fn a_line_my_phone_can_open() {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(WEB.as_bytes());
    let hex: String = d.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(format!("vr_{}", &hex[..24]), "vr_f6afeaf2843efe1ea561acad");
    let mut r = pocketpane_core::record::Record::default();
    r.add(pocketpane_core::record::LogItem {
        at: T0 as u64,
        kind: "clone".into(),
        device: "pc".into(),
        task_id: None,
        task_name: None,
        text: Some("Declined Lin: agree to lend money for you".into()),
        input: None,
        about: Some("Lin".into()),
        who: Some("vr_x".into()),
        say: None,
    });
    let v = r.items();
    assert_eq!(
        (&v[0]["kind"], &v[0]["who"]),
        (&json!("clone"), &json!("vr_x"))
    );
}

// ---------------------------------------------------------------- "thinking how to reply"

/// Each sentence waits for my nod: a contact is told the clone thinks, never that it waits for me;
/// "do not send": that I will answer when I see it.
#[tokio::test]
async fn it_is_thinking() {
    let w = awake_en().await;
    w.will(chat("Go."));
    w.says(BOB, "want to hike this weekend?").await;
    let tells = |v: Vec<Value>| -> Vec<(Value, Value, Value)> {
        v.into_iter()
            .filter(|x| x["type"] == "chat.thinking")
            .map(|x| (x["state"].clone(), x["push"].clone(), x["reply_to"].clone()))
            .collect()
    };
    assert!(tells(w.out(BOB).await).is_empty(), "it answers by itself");
    w.api.0.lock().unwrap().policy["auto_reply"] = json!(false);
    w.will(chat("Bring water."));
    w.says(BOB, "what should I bring").await;
    let t = tells(w.out(BOB).await);
    assert_eq!(t.len(), 1, "once");
    assert_eq!((&t[0].0, &t[0].1), (&json!("now"), &json!("none")));
    assert!(t[0].2.is_string());
    let id = w.db(|db| act::open_pending(db, Some(BOB))).await[0]
        .pending_id
        .clone();
    assert_eq!(
        w.phone(json!({ "drop": { "pending_id": id } })).await["outcome"],
        "done"
    );
    let t = tells(w.out(BOB).await);
    assert_eq!(t.len(), 2);
    assert_eq!((&t[1].0, &t[1].2), (&json!("owner"), &t[0].2));
    for x in w.out(BOB).await {
        assert!(!x.to_string().contains("pending"), "{x}");
    }
    // Something new: it thinks again. A visitor's page is told by the server.
    w.will(chat("Check the weather."));
    w.says(BOB, "what if it rains").await;
    assert_eq!(tells(w.out(BOB).await).len(), 3);
    w.will(chat("Here."));
    w.on_page("en", "you there?").await;
    assert!(tells(w.out(WEB).await).is_empty());
}

/// What is made, its name and its questions, in their language.
#[test]
fn what_is_made_is_called() {
    let want = |title: &str, name: &str| build::Want {
        kind: build::Kind::Game,
        title: title.into(),
        name: name.into(),
        ask: String::new(),
        qa: vec![],
        change: None,
    };
    assert_eq!(want("接水果", "林晓").full_title(Lang::Zh), "林晓接水果"); // zh-ok
    assert_eq!(
        want("Fruit Catch", "Lin").full_title(Lang::En),
        "Lin’s Fruit Catch"
    );
    assert_eq!(want("", "").full_title(Lang::En), "Little game");
    assert_eq!(
        want("Atrapa frutas", "Lin").full_title(Lang::Es),
        "Atrapa frutas de Lin"
    );
    let _ = learn::alike("a", "b");
}
