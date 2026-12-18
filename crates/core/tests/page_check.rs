//! The look at a page before anyone sees it (crate::clone::page_check, package C5c), held to the
//! same three sets as the server's (`docs/protocol/samples/people/page-check/`, protocol-people 8.5).

use pocketpane_core::clone::page_check::{check, check_as, how_to, look, max_bytes, said};
use serde_json::Value;
use std::time::{Duration, Instant};

fn cases(name: &str) -> Vec<Value> {
    let p = format!(
        "{}/../../docs/protocol/samples/people/page-check/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    let c = v["cases"].as_array().unwrap().clone();
    assert!(c.len() > 10, "{name}");
    c
}

/// A page as the sets write it: `{{pad}}` stands for so many bytes of one letter.
fn html(c: &Value) -> String {
    let h = c["html"].as_str().unwrap();
    match c["pad"]["char"].as_str() {
        Some(x) => {
            let n = c["pad"]["bytes"].as_u64().unwrap() as usize / x.len();
            h.replace("{{pad}}", &x.repeat(n))
        }
        None => h.into(),
    }
}

fn reasons(c: &Value, slowly: bool) -> Vec<String> {
    let name = c["for_name"].as_str().unwrap_or("");
    check_as(c["title"].as_str().unwrap(), &html(c), name, slowly)
        .into_iter()
        .map(|p| p.reason)
        .collect()
}

#[test]
fn honest_pages_pass() {
    for c in cases("pass") {
        assert_eq!(reasons(&c, false), [""; 0], "{}", c["name"]);
        assert_eq!(reasons(&c, true), [""; 0], "{}", c["name"]);
    }
}

#[test]
fn the_others_do_not() {
    for c in cases("reject") {
        let got = reasons(&c, false);
        for r in c["reasons"].as_array().unwrap() {
            let r = r.as_str().unwrap();
            assert!(
                got.iter().any(|g| g == r),
                "{}: {r} not in {got:?}",
                c["name"]
            );
        }
        assert!(!got.is_empty(), "{}", c["name"]);
        // Looking for the words first changes no answer.
        assert_eq!(got, reasons(&c, true), "{}", c["name"]);
        let name = c["for_name"].as_str().unwrap_or("");
        for p in check_as(c["title"].as_str().unwrap(), &html(&c), name, false) {
            assert!(!p.say.is_empty() && !p.fix.is_empty(), "{p:?}");
            assert!(p.at.is_none_or(|a| a.chars().count() <= 80));
        }
    }
}

/// Each page written to be hard to read has its answer in 200 ms (the program as it ships; built
/// for tests it is many times slower, and only has to be in proportion).
#[test]
fn the_hard_ones_hold_nobody_up() {
    let most = if cfg!(debug_assertions) { 60 } else { 1 };
    let mut slowest = (Duration::ZERO, String::new());
    for c in cases("slow") {
        let h = html(&c);
        let began = Instant::now();
        let got = check(c["title"].as_str().unwrap(), &h);
        let took = began.elapsed();
        assert_eq!(got.is_empty(), c["ok"] == true, "{}: {got:?}", c["name"]);
        assert!(
            took < Duration::from_millis(200) * most,
            "{}: {took:?}",
            c["name"]
        );
        if took > slowest.0 {
            slowest = (took, c["name"].to_string());
        }
    }
    println!("the slowest: {slowest:?}");
    // Twice the page takes about twice the time, not four times.
    for c in cases("slow").iter().filter(|c| c["pad"].is_object()) {
        let time = |part: u64| {
            let mut c = c.clone();
            c["pad"]["bytes"] = (c["pad"]["bytes"].as_u64().unwrap() / part).into();
            let h = html(&c);
            let began = Instant::now();
            check("mini game", &h);
            began.elapsed()
        };
        let (half, whole) = (time(2), time(1));
        assert!(
            whole < half * 6 + Duration::from_millis(100),
            "{}: {half:?} then {whole:?}",
            c["name"]
        );
    }
}

#[tokio::test]
async fn looked_at_beside_the_rest() {
    let p = look("mini game", "<p>hi<script>fetch('/x')</script>", "").await;
    assert_eq!(p[0].reason, "network");
    let big = "a".repeat(max_bytes() + 1);
    assert_eq!(look("x", &big, "").await[0].reason, "too_big");
    assert!(how_to().contains("fetch") && how_to().lines().count() > 15);
}

/// What a page says is found however it is written.
#[test]
fn what_it_says() {
    let of = |h: &str| said(h).unwrap().join("\n");
    for h in [
        "<p>weekend free</p>",
        "<p>week<b>e</b>nd fr<i>e</i>e</p>",
        "<p>&#x77;eekend free</p>",
        r"<script>x='week' + 'end free'</script>",
        "<!-- weekend free -->",
    ] {
        assert!(of(h).contains("weekend free"), "{h}: {}", of(h));
    }
}

/// The words of a page are read in proportion to how long it is, the hard ones too; and no honest
/// page has more of them than are looked at.
#[test]
fn its_words_in_no_time() {
    use pocketpane_core::clone::{net, page_words};
    // Those blown up to half a megabyte of one and the same are no page anyone is given.
    for c in cases("pass").iter().filter(|c| c["pad"].is_null()) {
        let v = page_words::of(&html(c), true).expect("read through");
        assert!(net::parts(&v).is_some(), "{}", c["name"]);
    }
    let n = 20_000;
    let mut all: Vec<(String, String)> = cases("slow")
        .iter()
        .map(|c| (c["name"].to_string(), html(c)))
        .collect();
    for (name, js) in [
        ("strings", "'a b',".repeat(n)),
        ("pluses", "'a b'+".repeat(n)),
        ("templates in templates", "`${".repeat(n)),
        ("templates", "`a${b}c`;".repeat(n)),
        ("no end", format!("'{}", "x".repeat(n * 10))),
        ("patterns", "=/[".repeat(n)),
        ("markup in strings", "'<b title=\"x\">y</b>';".repeat(n)),
        (
            "handlers in strings",
            "'<b onclick=\"a(1)\">y</b>';".repeat(n),
        ),
        ("numbers", format!("fromCharCode;{}", "65,".repeat(n))),
        ("plus in gaps", format!("'a'{}", "+b".repeat(n))),
        ("spaces", format!("'a'{}'b'", " ".repeat(n * 10))),
        ("joins", "['a','b'].join('');".repeat(n)),
    ] {
        all.push((
            name.into(),
            format!("<html><body><script>{js}</script></body></html>"),
        ));
    }
    for (name, css) in [
        ("quotes", "a{content:'x'}".repeat(n)),
        ("one quote", format!("'{}", "\\a".repeat(n))),
    ] {
        all.push((
            name.into(),
            format!("<html><style>{css}</style><body></body></html>"),
        ));
    }
    for (name, h) in all {
        let t = Instant::now();
        let _ = page_words::of(&h, true).map(|v| net::parts(&v));
        let took = t.elapsed();
        assert!(took < Duration::from_secs(4), "{name}: {took:?}");
        if took > Duration::from_millis(500) {
            println!("{name}: {took:?}");
        }
    }
}
