//! What the interview asks when the background AI cannot (out of quota, offline, an answer that
//! makes no sense): never a dead end. The screens with nothing to think about are here too.
//!
//! Every word of it has a name (`key`) and is said in the interview's language out of
//! [`crate::clone::i18n::interview::INTERVIEW`], the same table the Mac shows them from by name.

use super::{Choice, Question, Slot, Word};
use crate::clone::i18n::interview::{INTERVIEW, SOFTENERS};
use crate::clone::words::{LANGS, Lang};
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

/// The six of a word of ours, by its name.
fn row(key: &str) -> Option<&'static [&'static str; 6]> {
    static BY: OnceLock<HashMap<&'static str, &'static [&'static str; 6]>> = OnceLock::new();
    BY.get_or_init(|| INTERVIEW.iter().map(|(k, r)| (*k, r)).collect())
        .get(key)
        .copied()
}

/// A word of ours in a language, by its name; empty when there is none of that name.
pub fn say(l: Lang, key: &str) -> String {
    row(key).map_or(String::new(), |r| r[l as usize].to_string())
}

/// Whether a text is this word of ours, in any of the languages.
pub fn is(text: &str, key: &str) -> bool {
    row(key).is_some_and(|r| LANGS.iter().any(|l| r[*l as usize] == text))
}

/// A choice of ours: all of its words by its name (`{key}`, `{key}.sub`, `.echo`, `.line`).
fn opt(l: Lang, key: &str) -> Choice {
    Choice {
        t: say(l, key),
        s: say(l, &format!("{key}.sub")),
        echo: say(l, &format!("{key}.echo")),
        line: say(l, &format!("{key}.line")),
        key: key.into(),
        whole: true,
        ..Choice::default()
    }
}

/// `n` choices named `{key}.0`, `{key}.1`, ….
fn opts(l: Lang, key: &str, n: usize) -> Vec<Choice> {
    (0..n).map(|i| opt(l, &format!("{key}.{i}"))).collect()
}

fn does(c: Choice, act: &str) -> Choice {
    Choice {
        act: act.into(),
        ..c
    }
}

/// A question of ours: its title is named `key`, the line under it `sub` (empty: none). Every word
/// on it has a name, so that the page can say it in the person's language
/// (`docs/protocol/clone-setup-words.en.json` has them all, in English).
fn q(l: Lang, kind: &str, key: &str, sub: &str, mut options: Vec<Choice>) -> Question {
    for (i, o) in options.iter_mut().enumerate() {
        if o.key.is_empty() {
            o.key = format!("{key}.{i}");
        }
        o.whole = true;
    }
    let title = say(l, key);
    Question {
        kind: kind.into(),
        key: key.into(),
        title_key: if title.is_empty() {
            String::new()
        } else {
            key.into()
        },
        title,
        sub: say(l, sub),
        sub_key: sub.into(),
        options,
        ..Question::default()
    }
}

/// The line under what is picked by how like them it is.
pub fn like(l: Lang) -> String {
    say(l, "sub.like")
}

/// What a friend asks on the first screen of how the person talks.
pub fn friend_asks(l: Lang) -> String {
    say(l, "ask.friend")
}

/// What someone who came about work asks on the second.
pub fn work_asks(l: Lang) -> String {
    say(l, "ask.work")
}

/// The six ways of talking of the first batch, with friends (`work`: about work).
pub fn tones(l: Lang, work: bool) -> Vec<String> {
    let set = if work { "tone_work.free" } else { "tone" };
    (0..6).map(|i| say(l, &format!("{set}.{i}"))).collect()
}

/// The screens that are the same for everyone; none: it has to be thought of.
pub fn fixed(slot: Slot, job: &str, l: Lang) -> Option<Question> {
    Some(match slot {
        Slot::Gender => q(l, "gender", "gender", "sub.why", opts(l, "gender", 2)),
        Slot::Age => q(l, "age", "age", "sub.why", opts(l, "age", 4)),
        Slot::Free => q(l, "free", "free", "sub.write", vec![]),
        Slot::Fork => q(
            l,
            "work_fork",
            "work_fork",
            "work_fork.sub",
            opts(l, "work_fork", 2),
        ),
        Slot::Price => q(l, "price", "price", "price.sub", opts(l, "price", 3)),
        Slot::FreeWork => q(l, "free_work", "free_work", "sub.write", vec![]),
        Slot::Pro => Question {
            tag: job.into(),
            args: vec![word(job)],
            ..q(l, "pro", "pro", "pro.sub", opts(l, "pro", 2))
        },
        Slot::Materials => q(l, "materials", "materials", "materials.sub", vec![]),
        _ => return None,
    })
}

fn eithers(l: Lang) -> Vec<Question> {
    [
        "correcting",
        "group_fight",
        "gift",
        "praised",
        "after_fight",
        "wrong_wave",
    ]
    .map(|k| q(l, "either", k, "sub.first", opts(l, k, 2)))
    .into()
}

fn scenes(l: Lang) -> Vec<Question> {
    ["owes_you", "right_behind", "haircut", "wrong_group"]
        .map(|k| q(l, "scene", k, "sub.like", opts(l, k, 3)))
        .into()
}

fn views(l: Lang) -> Vec<Question> {
    [
        "arguing_view",
        "comfort_view",
        "saying_no_view",
        "late_view",
    ]
    .map(|k| q(l, "view", k, "sub.like", opts(l, k, 3)))
    .into()
}

/// How many hobbies there are to pick from (`hobbies.0` …).
const HOBBIES: usize = 10;

/// Which of ours a hobby is, in any language.
fn hobby_at(hobby: &str) -> Option<usize> {
    (0..HOBBIES).find(|i| is(hobby, &format!("hobbies.{i}")))
}

fn hobbies(l: Lang) -> Question {
    q(
        l,
        "hobbies",
        "hobbies",
        "hobbies.sub",
        opts(l, "hobbies", HOBBIES),
    )
}

/// A word of the person's or of ours (in any of the languages); ours has a name.
pub fn word(text: &str) -> Word {
    // The kinds of words a page puts into a sentence of ours.
    let a_word = |k: &str| {
        let p: Vec<&str> = k.split('.').collect();
        let n = |s: &str| s.parse::<usize>().is_ok();
        match p.as_slice() {
            ["hobbies" | "serves" | "work_what" | "gender" | "age", i] => n(i),
            ["work_kind", _, i] => n(i),
            ["job", _] | ["anyone"] => true,
            ["does", what] => *what != "sub",
            _ => false,
        }
    };
    let key = INTERVIEW
        .iter()
        .find(|(k, r)| a_word(k) && r.contains(&text))
        .map(|(k, _)| (*k).to_string())
        .or_else(|| {
            // The two the profile says in the clone's own words.
            [
                ("Get product info and files", "does.send_materials"),
                ("Get a quote from the price list", "does.quote"),
            ]
            .into_iter()
            .find(|(s, _)| crate::clone::words::says(s, text))
            .map(|(_, k)| k.into())
        })
        .unwrap_or_default();
    Word {
        text: text.into(),
        key,
    }
}

fn hobby_more(hobby: &str, l: Lang) -> Question {
    let set = hobby_at(hobby).map_or("hobby_more.other".to_string(), |i| {
        format!("hobby_more.{i}")
    });
    let put = |t: String| t.replace("{0}", hobby);
    let options = opts(l, &set, 3)
        .into_iter()
        .map(|c| Choice {
            t: put(c.t),
            s: put(c.s),
            echo: put(c.echo),
            line: put(c.line),
            ..c
        })
        .collect();
    let q = q(l, "hobby_more", "hobby_more", "sub.first", options);
    Question {
        tag: hobby.into(),
        args: vec![word(hobby)],
        title: put(q.title.clone()),
        ..q
    }
}

/// Two batches of sentences; asked again, they take turns.
fn tone(batch: u32, l: Lang) -> Question {
    let set = if batch.is_multiple_of(2) {
        "tone"
    } else {
        "tone_more"
    };
    q(l, "tone", "tone", "sub.tone", opts(l, set, 6))
}

/// `price`: what was said of money on the screen before (0 free, 1 a list, else each time).
fn tone_work(batch: u32, asker: &str, price: Option<usize>, l: Lang) -> Question {
    let set = if batch.is_multiple_of(2) {
        "tone_work"
    } else {
        "tone_work_more"
    };
    let money = match price {
        Some(0) => "free",
        Some(1) => "list",
        _ => "talk",
    };
    let asker = word(asker);
    let q = q(
        l,
        "tone_work",
        "tone_work",
        "sub.tone",
        opts(l, &format!("{set}.{money}"), 6),
    );
    Question {
        title: fill(&q.title, std::slice::from_ref(&asker), l),
        args: vec![asker],
        ..q
    }
}

fn work_what(l: Lang) -> Question {
    q(
        l,
        "work_what",
        "work_what",
        "sub.one",
        opts(l, "work_what", 3),
    )
}

/// The kinds of work, by what they mainly do (`work_what.0` a job, `.2` taking on work, else their own).
fn work_kind(what: &str, l: Lang) -> Question {
    let (of, n) = if is(what, "work_what.0") {
        ("job", 4)
    } else if is(what, "work_what.2") {
        ("gig", 4)
    } else {
        ("own", 3)
    };
    q(
        l,
        "work_kind",
        "work_kind",
        "sub.one",
        opts(l, &format!("work_kind.{of}"), n),
    )
}

fn serves(l: Lang) -> Question {
    q(l, "serves", "serves", "serves.sub", opts(l, "serves", 5))
}

/// The two that are always on "What to do for you": what they mean is the person's to switch.
pub fn always_offered(l: Lang) -> [Choice; 2] {
    [
        does(opt(l, "does.send_materials"), "send_materials"),
        does(opt(l, "does.quote"), "quote"),
    ]
}

/// "They are here; which of these should I do for you?" in words that fit any line of work.
pub fn does_question(mut options: Vec<Choice>, l: Lang) -> Question {
    for must in always_offered(l) {
        if !options.iter().any(|x| x.act == must.act) {
            options.push(must);
        }
    }
    // The first three are ticked already, whatever is sent or quoted left to the person.
    let picked: Vec<usize> = (0..options.len())
        .filter(|i| !["send_materials", "quote"].contains(&options[*i].act.as_str()))
        .take(3)
        .collect();
    Question {
        picked,
        options,
        ..q(l, "does", "does", "does.sub", vec![])
    }
}

fn does_default(l: Lang) -> Question {
    does_question(
        vec![
            does(opt(l, "does.answer"), "answer"),
            does(opt(l, "does.issues"), "collect"),
            does(opt(l, "does.intent"), "collect"),
        ],
        l,
    )
}

fn work_extra(l: Lang) -> Question {
    q(l, "view", "work_view", "sub.like", opts(l, "work_view", 3))
}

/// They passed over what they do: asked once more, then the other way round.
fn work_missing(told: &Told) -> Question {
    if told.batch.is_multiple_of(2) {
        work_what(told.lang)
    } else {
        work_kind(&told.what, told.lang)
    }
}

/// Every word of ours by its name, in English, as the page has to have it in each language; `{0}`,
/// `{1}`: the `args` that come with it.
pub fn texts() -> BTreeMap<String, String> {
    texts_in(Lang::En)
}

/// [`texts`] in a language (`docs/protocol/clone-setup-words.zh-CN.json` is the Chinese one, which the
/// Mac's Chinese pack is checked against).
pub fn texts_in(l: Lang) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut put = |k: String, t: &str| {
        if !k.is_empty() && !t.is_empty() {
            out.insert(k, t.to_string());
        }
    };
    let slots = [
        Slot::Gender,
        Slot::Age,
        Slot::Free,
        Slot::Fork,
        Slot::Price,
        Slot::FreeWork,
        Slot::Pro,
        Slot::Materials,
    ];
    let mut v: Vec<Question> = slots.iter().filter_map(|s| fixed(*s, "{0}", l)).collect();
    v.extend(eithers(l).into_iter().chain(scenes(l)).chain(views(l)));
    v.extend([
        hobbies(l),
        work_what(l),
        serves(l),
        does_default(l),
        work_extra(l),
    ]);
    v.extend(["work_what.0", "work_what.2", ""].map(|k| work_kind(&say(l, k), l)));
    v.extend((0..HOBBIES).map(|i| hobby_more(&say(l, &format!("hobbies.{i}")), l)));
    v.push(hobby_more("{0}", l));
    v.extend([tone(0, l), tone(1, l)]);
    for batch in [0, 1] {
        v.extend([Some(0), Some(1), Some(2)].map(|p| tone_work(batch, "{0}", p, l)));
    }
    for q in v {
        // One title for every hobby.
        let title = if q.kind == "hobby_more" {
            say(l, "hobby_more")
        } else {
            q.title.clone()
        };
        put(q.title_key.clone(), &title);
        put(q.sub_key.clone(), &q.sub);
        for c in &q.options {
            put(c.key.clone(), &c.t);
            put(format!("{}.sub", c.key), &c.s);
            put(format!("{}.echo", c.key), &c.echo);
            put(format!("{}.line", c.key), &c.line);
        }
    }
    // The words put into sentences, and the sentences that are not on a question.
    for (k, r) in INTERVIEW {
        let not_asked = [
            "job.",
            "insight.",
            "set.",
            "line.",
            "ask.",
            "projects.",
            "note.",
        ]
        .iter()
        .any(|p| k.starts_with(p));
        if not_asked || *k == "anyone" {
            put((*k).into(), r[l as usize]);
        }
    }
    out
}

/// One of the page's sentences that the model did not write (`set.…`, `line.…`), filled in.
pub fn line(key: &str, args: &[Word], l: Lang) -> String {
    let t = say(l, key);
    if key == "line.tone" {
        // "easygoing", not "a bit more easygoing".
        let soft: Vec<Word> = args
            .iter()
            .map(|w| Word {
                text: SOFTENERS
                    .iter()
                    .fold(w.text.as_str(), |t, s| t.trim_end_matches(s))
                    .into(),
                ..w.clone()
            })
            .collect();
        return fill(&t, &soft, l);
    }
    fill(&t, args, l)
}

/// `{0}`, `{1}` filled in; a sentence with one place takes them all, as a list.
pub fn fill(t: &str, args: &[Word], l: Lang) -> String {
    let v: Vec<&str> = args.iter().map(|w| w.text.as_str()).collect();
    if !t.contains("{1}") {
        return t.replace("{0}", &v.join(l.and()));
    }
    v.iter()
        .enumerate()
        .fold(t.to_string(), |t, (i, w)| t.replace(&format!("{{{i}}}"), w))
}

/// What the person told that a question has to fit.
#[derive(Debug, Clone, Default)]
pub struct Told {
    /// The language the interview is in.
    pub lang: Lang,
    /// The hobby asked about.
    pub hobby: String,
    /// "What do you mainly do".
    pub what: String,
    /// Who comes first in "Who will come to you".
    pub asker: String,
    /// What was picked for the price.
    pub price: Option<usize>,
    /// What each question asked so far is called here; not asked twice while there are others.
    pub asked: Vec<String>,
    /// `view`, `daily`, `voice` or `work`: what is missing yet.
    pub missing: String,
    /// What the person's own answers say of them, for the card.
    pub lines: Vec<Word>,
    /// Which time a set of sentences is asked for.
    pub batch: u32,
}

fn fresh(v: Vec<Question>, asked: &[String]) -> Question {
    let n = asked
        .iter()
        .filter(|k| v.iter().any(|q| q.key == **k))
        .count();
    let i = v
        .iter()
        .position(|q| !asked.contains(&q.key))
        .unwrap_or(n % v.len());
    v.into_iter().nth(i).unwrap_or_default()
}

/// What the sentence of "what I see in you" says before the lines it is made of: "you" in Chinese,
/// whose lines have no subject; nothing in the languages whose lines have their own "You".
pub fn you(l: Lang) -> String {
    say(l, "insight.1")
        .split("{0}")
        .next()
        .unwrap_or("")
        .to_string()
}

/// A question for a slot, whatever happens.
pub fn question(slot: Slot, told: &Told) -> Question {
    let l = told.lang;
    match slot {
        Slot::Either => fresh(eithers(l), &told.asked),
        Slot::Scene => fresh(scenes(l), &told.asked),
        Slot::Insight | Slot::Insight2 => {
            let end = |w: &Word| Word {
                text: w.text.trim_end_matches(['。', '.']).to_string(),
                ..w.clone()
            };
            let card = |v: &[Word]| {
                let key = format!("insight.{}", v.len());
                let ended: Vec<Word> = v.iter().map(end).collect();
                Choice {
                    t: fill(&say(l, &key), &ended, l),
                    key,
                    args: v.to_vec(),
                    ..Choice::default()
                }
            };
            let lines = &told.lines;
            let mut v = vec![card(&lines[..lines.len().min(2)])];
            if lines.len() > 1 {
                v.extend(lines.iter().take(3).map(|x| card(std::slice::from_ref(x))));
            }
            q(l, "insight", "insight", "", v)
        }
        Slot::Hobbies => hobbies(l),
        Slot::HobbyMore => hobby_more(&told.hobby, l),
        Slot::View => fresh(views(l), &told.asked),
        Slot::Extra | Slot::Extra2 | Slot::Last => {
            match told.missing.as_str() {
                "view" => return fresh(views(l), &told.asked),
                "voice" => return tone(told.batch, l),
                "work" => return work_missing(told),
                _ => {}
            }
            let mut v = eithers(l);
            v.extend(scenes(l));
            v.extend(views(l));
            fresh(v, &told.asked)
        }
        Slot::Tone | Slot::Tone2 => tone(told.batch, l),
        Slot::WorkWhat => work_what(l),
        Slot::WorkKind => work_kind(&told.what, l),
        Slot::Serves => serves(l),
        Slot::Does => does_default(l),
        Slot::ToneWork => tone_work(told.batch, &told.asker, told.price, l),
        Slot::WorkExtra if told.missing == "work" => work_missing(told),
        Slot::WorkExtra => work_extra(l),
        _ => fixed(slot, "", l).unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the page translates from is the whole table, word for word, and nothing more.
    #[test]
    fn every_word_of_the_table_is_ours() {
        let all = texts();
        assert_eq!(all.len(), INTERVIEW.len());
        for (k, r) in INTERVIEW {
            assert_eq!(all.get(*k).map(String::as_str), Some(r[0]), "{k}");
        }
    }

    /// In Chinese, it is as it always was.
    #[test]
    fn in_chinese_as_before() {
        let t = Told::default();
        let g = question(Slot::Gender, &t);
        assert_eq!(g.title, "你是？"); // zh-ok
        assert_eq!(g.sub_key, "sub.why");
        let h = question(
            Slot::HobbyMore,
            &Told {
                hobby: "做饭".into(), // zh-ok
                ..Told::default()
            },
        );
        assert_eq!(h.title, "做饭这件事，你是哪种？"); // zh-ok
        assert_eq!(h.options[0].key, "hobby_more.0.0");
        let w = question(
            Slot::ToneWork,
            &Told {
                asker: "客户".into(), // zh-ok
                price: Some(0),
                ..Told::default()
            },
        );
        assert_eq!(w.title, "客户问你「收费吗」，你会怎么回？"); // zh-ok
        assert_eq!(
            line("line.tone", &[word("随和一点")], Lang::Zh), // zh-ok
            "说话随和。"                                      // zh-ok
        );
        assert_eq!(you(Lang::Zh), "你"); // zh-ok
        assert_eq!(you(Lang::En), "");
    }

    /// Ours in any of the languages is known by its name, whichever it was kept in.
    #[test]
    fn a_word_in_any_language() {
        assert_eq!(word("上班").key, "work_what.0"); // zh-ok
        for l in LANGS {
            assert_eq!(word(&say(l, "work_what.0")).key, "work_what.0");
            assert_eq!(word(&say(l, "serves.0")).key, "serves.0");
        }
        assert_eq!(
            word("Get product info and files").key,
            "does.send_materials"
        );
        assert_eq!(word("whatever they typed").key, "");
        let en = Told {
            lang: Lang::En,
            what: "接活".into(), // zh-ok
            ..Told::default()
        };
        assert_eq!(
            question(Slot::WorkKind, &en).options[0].key,
            "work_kind.gig.0"
        );
    }
}
