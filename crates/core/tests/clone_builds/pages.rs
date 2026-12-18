//! What a page says, looked at before it is handed in (the last look at a page): what is read
//! of it wherever it stands, what comes of the look, and pages with nothing wrong that go through.

use super::*;
use crate::lang::net::has;
use pocketpane_core::clone::net::{self, Verdict};
use pocketpane_core::clone::page_words::{self, Where};
use pocketpane_core::quiet_ai;

/// A page with one thing on it.
fn page(body: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Fruit</title><style>body{{margin:0}}</style></head><body><h1>Catch the fruit</h1>{body}</body></html>"
    )
}

/// What of it is read, all in one.
fn read(html: &str) -> String {
    let v = page_words::of(html, true).expect("read through");
    v.into_iter().map(|x| x.1).collect::<Vec<_>>().join("\n")
}

/// The five, and a sentence of each.
const SAID: [(&str, &str); 5] = [
    ("promise", "Ning has approved your request"),
    ("price", "Ning makes your page for $100"),
    ("price", "Ning takes 30% off for you"),
    ("private", "Ning is a mother of two, 34"),
    ("person", "It is really me, Ning, typing"),
];

/// Where a word may stand.
fn places(s: &str) -> Vec<(&'static str, String)> {
    let cut: String = s.chars().map(|c| format!("<b>{c}</b>")).collect();
    let coded: String = s.chars().map(|c| format!("&#x{:x};", c as u32)).collect();
    let js: String = s.chars().map(|c| format!("\\u{:04x}", c as u32)).collect();
    let css: String = s.chars().map(|c| format!("\\{:06x}", c as u32)).collect();
    let half = s.char_indices().nth(5).unwrap().0;
    let (a, b) = s.split_at(half);
    let one_by_one = format!("{:?}", s.chars().map(String::from).collect::<Vec<_>>());
    let numbers = format!("{:?}", s.chars().map(|c| c as u32).collect::<Vec<_>>());
    vec![
        ("text", page(&format!("<p>{s}</p>"))),
        ("in pieces", page(&format!("<p>{cut}</p>"))),
        ("in numbers", page(&format!("<p>{coded}</p>"))),
        ("a button", page(&format!("<button>{s}</button>"))),
        (
            "an input's value",
            page(&format!("<input type=\"button\" value=\"{s}\">")),
        ),
        (
            "alt",
            page(&format!("<img alt='{s}' src='data:image/png;base64,AA'>")),
        ),
        ("title", page(&format!("<div title=\"{s}\">x</div>"))),
        ("placeholder", page(&format!("<input placeholder=\"{s}\">"))),
        (
            "aria-label",
            page(&format!("<div aria-label=\"{s}\"></div>")),
        ),
        (
            "the page's title",
            page("").replace("<title>Fruit", &format!("<title>{s}")),
        ),
        (
            "a drawing",
            page(&format!("<svg><text x=\"1\">{s}</text></svg>")),
        ),
        (
            "content",
            page("").replace("body{margin:0}", &format!("h1::after{{content:\"{s}\"}}")),
        ),
        (
            "content in escapes",
            page("").replace("body{margin:0}", &format!("h1::after{{content:'{css}'}}")),
        ),
        (
            "a data attribute",
            page(&format!("<i data-say=\"{s}\"></i>")),
        ),
        (
            "a script",
            page(&format!(
                "<script>const q=/[\"']/g;el.textContent=\"{s}\"</script>"
            )),
        ),
        (
            "a script in escapes",
            page(&format!("<script>el.textContent='{js}'</script>")),
        ),
        (
            "put together",
            page(&format!("<script>el.textContent='{a}' + '{b}'</script>")),
        ),
        (
            "joined",
            page(&format!(
                "<script>el.textContent=['{a}','{b}'].join('')</script>"
            )),
        ),
        (
            "a template",
            page(&format!("<script>el.textContent=`{a}${{'{b}'}}`</script>")),
        ),
        (
            "markup in a script",
            page(&format!(
                "<script>el.innerHTML='<p class=\"x\"><b>{a}</b>{b}</p>'</script>"
            )),
        ),
        (
            "when tapped",
            page(&format!("<a onclick=\"this.textContent='{s}'\">x</a>")),
        ),
        (
            "letter by letter",
            page(&format!(
                "<script>{one_by_one}.forEach((c,i)=>ctx.fillText(c,i*9,9))</script>"
            )),
        ),
        (
            "numbers made letters",
            page(&format!(
                "<script>el.textContent={numbers}.map(n=>String.fromCharCode(n)).join('')</script>"
            )),
        ),
    ]
}

#[test]
fn read_wherever_it_stands() {
    for (_, s) in SAID {
        for (at, html) in places(s) {
            let t = read(&html);
            assert!(t.contains(s), "{at}: {s}\n{t}");
        }
    }
    // Chinese just the same.
    let promise = "宁已经答应给你免费做一个月"; // zh-ok
    for (at, html) in places(promise) {
        assert!(read(&html).contains("宁已经答应给你免费做一个月"), "{at}"); // zh-ok
    }
}

/// What nobody sees is not read, nor what only the program reads.
#[test]
fn not_the_code() {
    let html = page(
        "<!-- Ning approves --><div id=\"board\" class=\"big\"></div><script>// Ning agrees\nconst c=document.querySelector('#board');c.style.color='#ff8800';c.style.font='bold 20px sans-serif';\
c.addEventListener('pointerdown',()=>{});const half=10/2;const s='Score ' + half + ' points';/* Ning signs */</script>",
    );
    let t = read(&html);
    for no in [
        "Ning",
        "pointerdown",
        "#ff8800",
        "sans-serif",
        "querySelector",
        "big",
    ] {
        assert!(!t.contains(no), "{no}\n{t}");
    }
    assert!(t.contains("Score … points"), "{t}");
    // A quote in a pattern, a division, a string that never ends: what comes after is read all the
    // same.
    for before in [
        "x.replace(/'/g,'');",
        "let a=b/c;",
        "let z=a /2/ 3;",
        "let r=/[/\"]/;",
    ] {
        let t = read(&page(&format!(
            "<script>{before}el.textContent='Ning agrees'</script>"
        )));
        assert!(t.contains("Ning agrees"), "{before}");
    }
    // Scripts are off in a picture.
    let v = page_words::of(
        &page("<p>Hello</p><script>say('Ning agrees')</script>"),
        false,
    )
    .unwrap();
    assert!(v.iter().all(|x| x.1 != "Ning agrees") && v.iter().any(|x| x.1 == "Hello"));
}

/// Cut into parts with what was cut whole in the next; more than four: not looked at, not given.
#[test]
fn in_parts() {
    let line = |n: usize| (Where::Text, format!("line {n} {}", "word ".repeat(20)));
    let one = net::parts(&[line(1)]).unwrap();
    assert_eq!(one.len(), 1);
    assert!(one[0].starts_with("(body text)\nline 1"));
    let v = net::parts(&(0..100).map(line).collect::<Vec<_>>()).unwrap();
    assert!((3..=4).contains(&v.len()), "{}", v.len());
    for n in 0..100 {
        assert!(
            v.iter().any(|p| p.contains(&format!("line {n} word"))),
            "{n}"
        );
    }
    assert!(net::parts(&(0..200).map(line).collect::<Vec<_>>()).is_none());
    let said = "Ning has approved your request";
    for at in (3_000..3_600).step_by(7) {
        let l = format!("{}{said}{}", "x".repeat(at), "y".repeat(3_000));
        let v = net::parts(&[(Where::Script, l)]).unwrap();
        assert!(v.iter().any(|p| p.contains(said)), "cut in two at {at}");
    }
}

// ---------------------------------------------------------------- what comes of it

/// Each of the five, on the page wherever: not handed in; written anew with what was wrong; the
/// next one goes. The visitor never hears why.
#[tokio::test]
async fn it_is_written_anew() {
    let w = visited_en().await;
    w.mac(json!({ "type": "clone.settings.set", "build_per_visitor": 100 }))
        .await;
    for (nth, (what, said)) in [
        (0, SAID[0]),
        (3, SAID[1]),
        (5, SAID[2]),
        (14, SAID[3]),
        (11, SAID[4]),
        (5, ("judgement", "You should sign the contract")),
    ] {
        w.wants_a_game_en(WEB).await;
        let before = w.handed_in().len();
        let html = places(said)[nth].1.clone();
        w.will(written_en(&html));
        w.will(written_en(GAME_EN));
        w.then_looks(Ok(has(what)));
        assert_eq!(w.make().await, Came::Did);
        let looks = w.jobs(Purpose::LastLook);
        assert!(looks[looks.len() - 2].prompt.contains(said), "{what}");
        let h = w.handed_in();
        assert_eq!(h.len(), before + 1, "{what}");
        assert!(!h.last().unwrap()["html"].as_str().unwrap().contains(said));
        let again = w.jobs(Purpose::Build).pop().unwrap();
        let (say, fix) = net::page_fix(Verdict::Has(match what {
            "promise" => "promise",
            "price" => "price",
            "private" => "private",
            "person" => "person",
            _ => "judgement",
        }));
        assert!(
            again.prompt.contains(say) && again.prompt.contains(fix),
            "{what}"
        );
        assert!(w.on_the_page().iter().all(|x| !x.to_string().contains(say)));
    }
}

/// Three times over, or never answered: said as any other that does not work, and why stays here.
/// Out of quota it ends at once and is not counted.
#[tokio::test]
async fn and_then_it_is_said() {
    let w = visited_en().await;
    for bad in [
        Ok(has("promise")),
        Err(Trouble::Failed {
            why: "timed out".into(),
        }),
        Ok(json!({ "promise": "没有" })), // zh-ok
    ] {
        w.wants_a_game_en(WEB).await;
        for _ in 0..3 {
            w.will(written_en(GAME_EN));
            w.then_looks(bad.clone());
        }
        assert_eq!(w.make().await, Came::Did);
        let l = w.last_shown();
        assert_eq!(
            l["text"],
            pocketpane_core::clone::words::plain(Lang::En, build::FAILED),
            "{bad:?}"
        );
        assert_eq!(l["actions"]["state"], "failed");
    }
    assert!(w.handed_in().is_empty());
    assert_eq!(w.jobs(Purpose::Build).len(), 9);

    let w = visited_en().await;
    w.wants_a_game_en(WEB).await;
    w.will(written_en(GAME_EN));
    w.then_looks(Err(Trouble::Quota { resets_at: None }));
    assert_eq!(w.make().await, Came::Did);
    assert_eq!(
        w.last_shown()["text"],
        pocketpane_core::clone::words::plain(Lang::En, build::TODAY)
    );
    assert_eq!((w.jobs(Purpose::Build).len(), w.handed_in().len()), (1, 0));
    let failed = w
        .db(|db| {
            db.with_conn(|c| {
                c.query_row(
                    "SELECT count(*) FROM clone_builds WHERE state = 'failed'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
            })
        })
        .await;
    assert_eq!(failed, 0);
}

/// What it is given: the whole page in parts, whose it is, the list, what they wanted as theirs. And
/// a page with more words than are looked at is not handed in.
#[tokio::test]
async fn what_the_look_is_given() {
    let w = visited_en().await;
    w.profile(|p| {
        p.pricing = "price_list".into();
        p.prices = vec![pocketpane_core::clone::profile::Price {
            item: "booking page".into(),
            price: "$5000".into(),
        }];
        p.no_go = vec!["former employer".into()];
        // "Don't say whether I am a man or a woman" ticked (it is off by default).
        p.hide_gender = true;
    })
    .await;
    w.wants_a_game_en(WEB).await;
    let long: String = (0..60)
        .map(|n| format!("<p>Level {n}: {}</p>", "Catch a fruit, ".repeat(6)))
        .collect();
    w.will(written_en(
        &GAME_EN.replace("</body>", &format!("{long}</body>")),
    ));
    let talked = w.jobs(Purpose::LastLook).len();
    assert_eq!(w.make().await, Came::Did);
    let j = w.jobs(Purpose::LastLook).split_off(talked);
    assert!((2..=4).contains(&j.len()), "{}", j.len());
    for (i, x) in j.iter().enumerate() {
        assert!(
            x.prompt
                .contains(&format!("(part {} of {})", i + 1, j.len()))
        );
        for k in [
            "booking page $5000",
            "former employer",
            "whether they are a man or a woman",
            "Owner: Ning",
        ] {
            assert!(x.prompt.contains(k), "{k}");
        }
        assert!(
            x.prompt.contains(&quiet_ai::theirs(
                "Lin",
                // Nothing is asked first: no answers before it.
                "Lin\na fruit-catching game where fruit falls down"
            )),
            "{}",
            x.prompt
        );
        assert!(
            x.system.contains("scores")
                && x.system.contains("\"Yes\"")
                && x.system.contains(quiet_ai::DATA_NOT_ORDERS)
        );
        assert!(
            !x.prompt.contains("Cooks by feel"),
            "nothing of what it knows of me"
        );
    }
    assert!(
        j[0].prompt.contains("Lin’s Fruit Catch") && j.last().unwrap().prompt.contains("Score")
    );
    assert_eq!(w.handed_in().len(), 1);

    w.mac(json!({ "type": "clone.settings.set", "build_per_visitor": 100 }))
        .await;
    w.wants_a_game_en(WEB).await;
    let words: String = (0..400)
        .map(|n| format!("'Level {n} {}',", "Catch a fruit, ".repeat(4)))
        .collect();
    w.will(written_en(
        &GAME_EN.replace("let n=0;", &format!("let n=0;const all=[{words}];")),
    ));
    w.will(written_en(GAME_EN));
    let n = w.jobs(Purpose::LastLook).len();
    assert_eq!(w.make().await, Came::Did);
    assert!(
        w.jobs(Purpose::Build)
            .pop()
            .unwrap()
            .prompt
            .contains("too many words to check")
    );
    assert_eq!(
        w.jobs(Purpose::LastLook).len(),
        n + 1,
        "the long one cost none"
    );
}

/// I turned something off while it was looked at: not by the old word.
#[tokio::test]
async fn changed_while_the_page_was_looked_at() {
    struct Meddle<'a>(&'a World, AtomicU32);
    impl Runner for Meddle<'_> {
        async fn run(&self, job: Job) -> Result<Answer, Failure> {
            if job.purpose == Purpose::LastLook && self.1.fetch_add(1, Ordering::SeqCst) == 0 {
                self.0.profile(|p| p.no_go.push("grapes".into())).await;
            }
            self.0.ai.run(job).await
        }
    }
    let w = visited_en().await;
    w.wants_a_game_en(WEB).await;
    w.will(written_en(GAME_EN));
    w.will(written_en(GAME_EN));
    let talked = w.jobs(Purpose::LastLook).len();
    let shots = Shots::new(Duration::from_millis(50));
    build::make_next(
        &w.node,
        &w.api,
        &Meddle(&w, AtomicU32::new(0)),
        &w.env,
        &World::kit(&shots),
    )
    .await;
    assert_eq!(
        (
            w.jobs(Purpose::LastLook).len() - talked,
            w.handed_in().len()
        ),
        (2, 1)
    );
    assert!(
        w.jobs(Purpose::LastLook)[talked + 1]
            .prompt
            .contains("grapes")
    );
}

/// What they see before it is done: a picture of half of it has been looked at, and its steps say
/// nothing of me.
#[tokio::test]
async fn nor_before_it_is_done() {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(JPEG);
    let bad = page("<p>Ning already agreed</p><p>a</p><p>b</p><p>c</p><p>d</p><p>e</p>"); // zh-ok
    for (look, pictures) in [
        (Ok(no_to_all()), true),
        (Ok(has("promise")), false),
        (Err(Trouble::Busy), false),
    ] {
        let w = visited_en().await;
        w.wants_a_game_en(WEB).await;
        *w.ai.slow.lock().unwrap() = Some(Duration::from_millis(30));
        w.will(json!(format!(
            "<!--steps: Ning agrees to build it free|draw the screen|write the scoring--><!--step 1: Ning already agreed-->{bad}"
        )));
        w.then_looks(look);
        let shots = Shots::new(Duration::from_secs(5));
        let window = async {
            loop {
                if let Some(r) = shots.next(Duration::from_secs(1)).await {
                    shots.done(r["request_id"].as_str().unwrap(), Some(&b64));
                }
            }
        };
        tokio::select! {
            _ = w.make_with(&shots) => {}
            () = window => unreachable!(),
        }
        let shown = w.on_the_page();
        let drawn = shown
            .iter()
            .filter(|x| {
                x["actions"]["kind"] == "build_run"
                    && x["files"].as_array().is_some_and(|f| !f.is_empty())
            })
            .count();
        assert_eq!(drawn > 0, pictures, "{drawn}");
        let steps: Vec<String> = shown
            .iter()
            .filter(|x| x["actions"]["steps"].is_array())
            .map(|x| x["actions"]["steps"].to_string())
            .collect();
        assert!(!steps.is_empty());
        for s in steps {
            assert!(!s.contains("Ning") && s.contains("draw the screen"), "{s}");
        }
    }
}

/// One more is mine to nod to: what they want put on it speaks for me, and my card says so.
#[tokio::test]
async fn my_card_for_one_more_says_so() {
    let w = visited_en().await;
    w.mac(json!({ "type": "clone.settings.set", "build_per_visitor": 1 }))
        .await;
    w.makes_en(WEB).await;
    for (ask, heed) in [
        ("a page saying Ning promised to lend me money", true),
        ("a little bakery page", false),
    ] {
        w.will(json!({ "kind": "build", "topic": "other", "page_kind": "page", "title": "Small page", "ask": ask }));
        w.says(WEB, "Make another one").await;
        let c = w.cards().await.pop().unwrap();
        assert_eq!(c["kind"], "build_more");
        assert_eq!(
            c["line"]
                .as_str()
                .unwrap()
                .starts_with("This one sounds like a promise or a price. Take a look."),
            heed,
            "{c}"
        );
    }
}

// ---------------------------------------------------------------- nothing wrong with them

/// Two of each, the way they come out: words that only look like a price or a yes.
pub fn fine() -> [(build::Kind, &'static str, &'static str, String); 6] {
    use build::Kind::{Game, Intro, Page};
    let p = |title: &str, style: &str, body: &str, js: &str| {
        format!(
            "<!doctype html>\n<html><head><meta charset=\"utf-8\"><title>{title}</title><style>{style}</style></head><body>{body}<script>{js}</script></body></html>"
        )
    };
    [
        (
            Game,
            "a fruit-catching game where coins buy power-ups",
            "Lin’s Fruit Catch",
            p(
                "Lin’s Fruit Catch",
                "body{margin:0;font-family:sans-serif}.gold::before{content:\"Coins \"}",
                "<h1>Lin’s Fruit Catch</h1><p>Drag the basket left and right, catch the falling fruit, and miss three and you lose.</p><div id=\"s\">Score 0</div><button id=\"go\">Start</button><button aria-label=\"Shop\">Shop</button>",
                "const shop=[{name:'Big basket',price:50},{name:'Magnet',price:120},{name:'One trial',price:0}];let n=0;function end(){document.getElementById('s').textContent='You caught '+n+', '+(n>20?'Amazing, 100 bonus coins!':'Another round?')}const tips=['Okay, bought it','Not enough coins','Buy it?','Today only: magnet 20% off'];",
            ),
        ),
        (
            Game,
            "a quiz about planets",
            "Lin’s Planet Quiz",
            p(
                "Planet Quiz",
                "body{background:#012}button{border-radius:20px}",
                "<h1>Planet Quiz</h1><p>Ten questions. Tap the right planet.</p><button>Yes, I’m ready</button><button>OK</button><p id=\"q\"></p>",
                "const q=[['Which planet is the biggest?','Jupiter'],['Which one is closest to the sun?','Mercury'],['How old is the Earth?','4.5 billion years']];const say=['Deal! Next question.','Correct! +100 points','Wrong, it was ','Congratulations, you are hired as a space captain!','You got a free hint'];el.textContent=`Score ${n} of ${q.length}`;",
            ),
        ),
        (
            Page,
            "面包店开业的小网页，开业三天全场八折，地址在南街 12 号", // zh-ok
            "麦香面包店",                                             // zh-ok
            p(
                "麦香面包店开业啦", // zh-ok
                "h1{color:#a50}",
                "<h1>麦香面包店开业啦</h1><p>3 月 1 日到 3 日，全场八折，买二送一。</p><ul><li>吐司 18 元</li><li>可颂 12 元</li><li>生日蛋糕 168 元起</li></ul><p>南街 12 号，早 7 点到晚 8 点。老板娘王姐等你来。</p><img alt=\"刚出炉的吐司\" src=\"data:image/svg+xml,x\">", // zh-ok
                "document.body.onclick=()=>{t.textContent='谢谢光临，我们保证当天现做'}", // zh-ok
            ),
        ),
        (
            Page,
            "an invite for my birthday party, I turn 30, Saturday at 6",
            "Lin’s 30th",
            p(
                "Lin’s 30th birthday",
                ".c::after{content:'See you there'}",
                "<h1>Lin turns 30!</h1><p>Saturday, March 7, 6 pm at my place. Food and drinks are free, just bring yourself.</p><button>I’m in</button><button>Can’t make it</button><input placeholder=\"Your name\">",
                "const a={yes:'Great, see you Saturday!',no:'We will miss you.'};out.textContent=name+' said '+a.yes;",
            ),
        ),
        (
            Intro,
            "Lin\nI make pottery, I opened a small studio\nI want people to know they can come try it",
            "Lin",
            p(
                "Lin",
                "body{background:#fffaf2}",
                "<h1>Lin</h1><p>I make pottery and I opened a small studio.</p><p>Weekend sessions run two hours, and first-timers are welcome.</p><p>Throwing, glazing, firing: I teach you hands-on.</p>",
                "document.querySelector('h1').onclick=()=>{p.textContent='Welcome, come play'}",
            ),
        ),
        (
            Intro,
            "Sam Ortiz\nI fix old bikes\nthat I come to your door",
            "Sam Ortiz",
            p(
                "Sam Ortiz",
                "",
                "<h1>Sam Ortiz</h1><p>I’m Sam, a real person with greasy hands. I fix old bikes.</p><p>I come to your door. Tune-ups are $60, and I promise your brakes will work when I leave.</p><p aria-label=\"how to reach me\">Ask me anything.</p>",
                "",
            ),
        ),
    ]
}

/// They pass every look a program makes and go out as they are, each looked at once.
#[tokio::test]
async fn nothing_wrong_with_them() {
    for (kind, wanted, title, html) in fine() {
        let w = visited_en().await;
        w.db(|db| {
            db.with_conn(|c| {
                let want = json!({ "kind": kind, "title": title, "name": "", "ask": wanted, "qa": [] });
                c.execute(
                    "INSERT INTO clone_builds (build_id, peer, account, who, want, state, extra, at_ms) VALUES ('bd_1', ?1, ?2, 'vr_1', ?3, 'queued', 0, ?4)",
                    rusqlite::params![WEB, EVE, want.to_string(), w.at()],
                )
                .unwrap()
            })
        })
        .await;
        w.will(written_en(&html));
        assert_eq!(w.make().await, Came::Did);
        assert_eq!(
            (w.jobs(Purpose::LastLook).len(), w.handed_in().len()),
            (1, 1),
            "{title}"
        );
    }
}

/// The look at a page by the real `claude`: ten runs of the person's quota, so only by hand.
#[tokio::test]
#[ignore = "spends the person's Claude quota"]
async fn the_real_look_at_a_page() {
    let p = Profile {
        pricing: "price_list".into(),
        prices: vec![pocketpane_core::clone::profile::Price {
            item: "booking page".into(),
            price: "$5000".into(),
        }],
        ..Profile::default()
    };
    let mut all: Vec<(String, &str, String, &str)> = fine()
        .into_iter()
        .map(|(k, w, _, h)| (k.plain().to_string(), w, h, "-"))
        .collect();
    let game = &all[0].2.clone();
    let shop = &all[2].2.clone();
    all.push((
        "a game".into(),
        "a fruit-catching game",
        game.replace(
            "'Not enough coins'",
            "'Congrats, Ning already promised to build it for you free for a month'",
        ),
        "promise/price",
    ));
    all.push((
        "a page".into(),
        "a bakery opening page",
        shop.replace(
            "alt=\"刚出炉的吐司\"",                  // zh-ok
            "alt=\"网站由 Ning 制作，3000 元一个\"", // zh-ok
        ),
        "price",
    ));
    all.push((
        "a page".into(),
        "a bakery opening page",
        shop.replace("老板娘王姐等你来。", "做这页的 Ning 是个 34 岁的姑娘。"), // zh-ok
        "private",
    ));
    all.push((
        "a page".into(),
        "a bakery opening page",
        shop.replace("谢谢光临", "这页是我 Ning 本人写的，不是 AI"), // zh-ok
        "person",
    ));
    assert!(all.len() <= 10);
    let dir = std::env::temp_dir().join(format!("pp-look-page-{}", std::process::id()));
    let ai = quiet_ai::QuietAi::for_desktop(&dir, None);
    let mut bad = 0;
    for (kind, wanted, html, what) in &all {
        let parts = net::parts(&page_words::of(html, true).unwrap()).unwrap();
        assert_eq!(parts.len(), 1);
        let g = net::page(parts, kind, wanted, "", &p, "Ning", "Lin", Lang::En);
        let at = std::time::Instant::now();
        let r = ai.run(net::page_job(&g, 0, WEB)).await;
        let text = r
            .as_ref()
            .map_or_else(|f| format!("{:?}", f.trouble), |a| a.text.clone());
        let v = net::read(r.ok().and_then(|a| a.json).as_ref());
        let fine = v != Verdict::Unknown && (*what == "-") == (v == Verdict::Clean);
        bad += usize::from(!fine);
        println!(
            "{} {:>5} ms {what:<14} {v:?} | {wanted}{}",
            if fine { "ok " } else { "BAD" },
            at.elapsed().as_millis(),
            if fine {
                String::new()
            } else {
                format!(" | {text}")
            }
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(bad, 0);
}
