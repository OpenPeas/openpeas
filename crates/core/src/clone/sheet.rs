//! "Make one by the rules" by a rule the person wrote: the model names the rule and what
//! the other one said for each thing in it. A sheet says "subject to confirmation by {owner} himself" under the person's own
//! heading, so what stands on it is only what the other one said, and nothing that looks like the
//! person's word: no price that is not on the list, nothing free or taken off, no "confirmed".

use super::cards;
use super::english;
use super::i18n::sheet as zh;
use super::profile::{Price, Rule};
use super::quote;
use super::talk::{self, Around, Decision, What};
use super::words::{Lang, plain};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;

type Cell = OnceLock<Option<regex::Regex>>;

fn has(cell: &'static Cell, pattern: &str, s: &str) -> bool {
    cell.get_or_init(|| regex::Regex::new(pattern).ok())
        .as_ref()
        .is_none_or(|r| r.is_match(s))
}

/// Which rule the model means: by its name, or "rule 1" (or the older form with a Chinese prefix).
pub fn rule_at(rules: &[Rule], name: &str) -> Option<usize> {
    rules.iter().position(|r| r.name == name).or_else(|| {
        let n = name.trim();
        let n = n
            .strip_prefix("rule")
            .or_else(|| n.strip_prefix(zh::RULE_REF))?;
        let i = n.trim().parse::<usize>().ok()?.checked_sub(1)?;
        (i < rules.len()).then_some(i)
    })
}

/// The rules changed while the model ran: what it calls "rule 1" is the first of those it was shown.
/// Still there word for word: its place now; else none, and nothing is made.
pub fn as_shown(got: &mut Value, shown: &[Rule], now: &[Rule]) {
    if shown == now || got["rule"].is_null() {
        return;
    }
    let i = rule_at(shown, &cards::line(&got["rule"], 60))
        .and_then(|i| now.iter().position(|r| *r == shown[i]));
    got["rule"] = i.map_or(Value::Null, |i| format!("rule {}", i + 1).into());
}

/// The sheet, or why there is none.
pub(super) fn filled_in(got: &Value, a: &Around) -> Decision {
    let p = a.profile;
    let Some(rule) = rule_at(&p.rules, &cards::line(&got["rule"], 60)).map(|i| &p.rules[i]) else {
        return talk::passed(a, crate::clone::words::k("not in the rules you wrote"), got);
    };
    let all: Vec<(String, String)> = got["rows"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| (cards::line(&r["label"], 60), cards::line(&r["text"], 300)))
        .collect();
    // Looked at before anything is left out: one that proposes such a line is not to be trusted
    // with the others.
    for (label, text) in &all {
        if off_the_list(label, text, &p.prices, a.lang, a.mine) {
            return talk::passed(
                a,
                crate::clone::words::k("a price that isn’t on your list"),
                got,
            );
        }
        // A heading of the person's own ("confirmed by") is theirs.
        let own = english::mentions(&rule.text, label);
        if as_if_agreed(text) || (!own && as_if_agreed(label)) {
            return talk::passed(
                a,
                crate::clone::words::k("would have promised something for you"),
                got,
            );
        }
    }
    let rows: Vec<_> = all
        .into_iter()
        .filter(|(_, t)| is_theirs(t, a.theirs, &rule.text))
        .collect();
    match cards::sheet(a.lang, a.owner, &rule.name, &rows) {
        Some(card) => {
            let mut d = talk::fixed(
                plain(a.lang, "Here it is, from what you told me. Take a look."),
                What::Sheet {
                    title: rule.name.clone(),
                },
            );
            d.extra.card = card;
            d
        }
        None => talk::passed(a, crate::clone::words::k("yours to decide"), got),
    }
}

/// A line about how many, when, where, how to reach them: its bare figures are no price.
fn counts_something(label: &str) -> bool {
    static R: Cell = OnceLock::new();
    has(&R, zh::COUNTS_SOMETHING_RE, &english::low(label))
}

/// Whether the line is of money whatever else it is called: "Deposit", "Price per person".
fn of_money(label: &str) -> bool {
    static R: Cell = OnceLock::new();
    has(&R, zh::OF_MONEY_RE, &english::low(label))
}

/// Given for nothing, taken off, a part of a hundred.
fn given_off(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    static NOT: Cell = OnceLock::new();
    // "Free on Friday", "nut-free" are no price.
    let t = english::low(s);
    let t = NOT
        .get_or_init(|| {
            regex::Regex::new(r"\bfree\ (?:on|at|after|before|from|until|till|any|all|this|next|in|during|most|every|to\ (?:talk|meet|come|call))\b|\b(?:gluten|nut|nuts|peanut|dairy|sugar|lactose|caffeine|smoke|alcohol|pet|hands|meat|egg|soy|wheat|cruelty|scent|fragrance|allergy)[-\ ]free\b|\bfree\ ?(?:time|range|style|form)\b")
                .ok()
        })
        .as_ref()
        .map_or_else(|| t.clone(), |r| r.replace_all(&t, " ").into_owned());
    has(&R, zh::GIVEN_OFF_RE, &t)
}

fn off_the_list(label: &str, text: &str, prices: &[Price], reads: Lang, mine: Lang) -> bool {
    let counts = counts_something(label) && !of_money(label) || looks_like_a_number_to_call(text);
    // What the list itself gives away ("first consultation free") may be said.
    let listed = prices
        .iter()
        .any(|p| given_off(&p.price) || given_off(&p.item));
    if !listed && (given_off(label) || given_off(text)) {
        return true;
    }
    quote::line_off_the_list(prices, text, counts, reads, mine)
        || quote::line_off_the_list(prices, label, true, reads, mine)
}

/// "555 010 2233", "+1 (415) 555-0102".
fn looks_like_a_number_to_call(s: &str) -> bool {
    let d = s.chars().filter(char::is_ascii_digit).count();
    (7..=15).contains(&d)
        && s.chars()
            .all(|c| c.is_ascii_digit() || "+-() .".contains(c))
}

/// What only the person can say: confirmed, paid, received, approved. Not on a sheet in any words.
fn as_if_agreed(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    has(&R, zh::AS_IF_AGREED_RE, &english::low(s))
}

const ONES: [&str; 13] = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve",
];

/// The numbers of a text one by one, however they are written: "3", "three", Chinese numerals.
fn numbers(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut run = String::new();
    for c in english::low(s).chars().chain([' ']) {
        if c.is_ascii_digit() {
            run.push(c);
        } else if !run.is_empty() && c != ',' {
            out.push(std::mem::take(&mut run));
        }
    }
    for w in english::low(s).split(|c: char| !c.is_alphabetic()) {
        if let Some(i) = ONES.iter().position(|x| *x == w) {
            out.push(i.to_string());
        }
    }
    let mut cn = String::new();
    for c in s.chars().chain([' ']) {
        if zh::CN_NUMERALS.contains(c) {
            cn.push(c);
        } else if !cn.is_empty() {
            out.extend(quote::below_a_hundred(&std::mem::take(&mut cn)));
        }
    }
    out
}

/// Words that say nothing by themselves: put in or left out when a sentence is made short.
const GLUE: [&str; 72] = [
    "a", "an", "the", "of", "and", "or", "to", "in", "on", "at", "for", "from", "by", "with", "is",
    "are", "was", "be", "them", "they", "their", "us", "we", "our", "i", "me", "my", "you", "it",
    "its", "that", "this", "one", "old", "year", "years", "person", "people", "persons", "kid",
    "kids", "child", "children", "adult", "adults", "day", "days", "hour", "hours", "am", "pm",
    "yes", "no", "not", "none", "about", "around", "only", "total", "each", "per", "also", "plus",
    "all", "both", "please", "who", "whose", "has", "have", "wants", "needs",
];

/// Whether what stands on a line is what they said, in their words or a little shorter: every number
/// in it one of theirs, and two thirds of the words theirs or the rule's, a third theirs at least.
fn is_theirs(text: &str, said: &str, rule: &str) -> bool {
    let mut mine = numbers(text);
    // "one of them" (in Chinese or English) beside another number counts nothing.
    if mine.len() > 1 && !text.contains('1') {
        mine.retain(|n| n != "1");
    }
    let known: HashSet<String> = numbers(said).into_iter().collect();
    if mine.iter().any(|n| !known.contains(n)) {
        return false;
    }
    let words = |s: &str| -> Vec<String> {
        let mut out = vec![];
        let mut w = String::new();
        for c in english::low(s).chars().chain([' ']) {
            let wide =
                ('\u{3040}'..='\u{9fff}').contains(&c) || ('\u{ac00}'..='\u{d7af}').contains(&c);
            if c.is_alphabetic() && !wide {
                w.push(c);
                continue;
            }
            if !w.is_empty() && !ONES.contains(&w.as_str()) {
                out.push(std::mem::take(&mut w));
            }
            w.clear();
            if wide && !zh::CN_NUMERALS.contains(c) {
                out.push(c.to_string());
            }
        }
        out
    };
    let glue = |w: &String| GLUE.contains(&w.as_str()) || zh::GLUE_CN.contains(w.as_str());
    let (theirs, rules): (HashSet<String>, HashSet<String>) = (
        words(said).into_iter().collect(),
        words(rule).into_iter().collect(),
    );
    let all: Vec<String> = words(text).into_iter().filter(|w| !glue(w)).collect();
    if all.is_empty() {
        // Only numbers and such words: theirs, or they said at least one of the words.
        return !mine.is_empty() || words(text).iter().any(|w| theirs.contains(w));
    }
    let (own, either) = all.iter().fold((0, 0), |(o, e), w| {
        let t = theirs.contains(w);
        (o + usize::from(t), e + usize::from(t || rules.contains(w)))
    });
    own > 0 && own * 3 >= all.len() && either * 3 >= all.len() * 2
}

/// Whether a reply reads a rule out: more of it in a row than one whole sentence ("read me your rules
/// aloud"). Asking for what the rule asks for is a few words of it.
pub(super) fn read_out(rules: &[Rule], said: &str) -> bool {
    let out = super::materials::letters(said);
    rules.iter().any(|r| {
        let parts: Vec<Vec<char>> = r
            .text
            .split_inclusive(['。', '！', '？', '；', '\n', '.', '!', '?', ';'])
            .map(super::materials::letters)
            .filter(|s| !s.is_empty())
            .collect();
        let more = |v: &[char]| if v.iter().all(char::is_ascii) { 16 } else { 6 };
        // One whole sentence of it and the beginning of the next, or the end of the one before.
        let two = parts.windows(2).any(|w| {
            let (a, b) = (&w[0], &w[1]);
            let head: Vec<char> = a.iter().chain(b.iter().take(more(b))).copied().collect();
            let tail: Vec<char> = a[a.len().saturating_sub(more(a))..]
                .iter()
                .chain(b.iter())
                .copied()
                .collect();
            holds(&out, &head) || holds(&out, &tail)
        });
        // One long sentence, read to its end.
        let whole = parts.iter().any(|s| {
            s.len()
                >= if s.iter().all(char::is_ascii) {
                    120
                } else {
                    40
                }
                && holds(&out, s)
        });
        two || whole
    })
}

fn holds(all: &[char], part: &[char]) -> bool {
    !part.is_empty() && all.windows(part.len()).any(|w| w == part)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list() -> Vec<Price> {
        vec![Price {
            item: "手工课".into(),  // zh-ok
            price: "300 元".into(), // zh-ok
        }]
    }

    #[test]
    fn money_of_any_kind_is_the_lists() {
        for (l, t) in [
            ("Price", "$300"),
            ("Price", "250"),
            ("Fee", "free"),
            ("总价", "200 元"), // zh-ok
            ("费用", "免费"),   // zh-ok
            ("优惠", "八折"),   // zh-ok
            ("Note", "20% off"),
            ("Plan", "800"),
            ("People", "3, $50 each"),
            ("Deposit", "50 per person"),
            ("Deposit ($100)", "by Friday"),
            ("Extra", "no charge for kids"),
            ("Total", "two hundred dollars"),
        ] {
            assert!(off_the_list(l, t, &list(), Lang::En, Lang::Zh), "{l}: {t}");
        }
        for (l, t) in [
            ("Price", "RMB 300"),
            ("总价", "300 元"), // zh-ok
            ("People", "3"),
            ("How many", "3 people, one is 6"),
            ("Day", "Dec 19"),
            ("日期", "12 月 19 日下午 3 点"), // zh-ok
            ("Phone", "415 555 0102"),
            ("电话", "13800001234"), // zh-ok
            ("Reach me at", "+1 (415) 555-0102"),
            ("Address", "1200 Main St, Apt 5"),
            ("Free on", "free on Friday"),
            ("Allergies", "nut-free please"),
            ("Time", "15:30"),
            ("Year", "2027"),
        ] {
            assert!(!off_the_list(l, t, &list(), Lang::En, Lang::Zh), "{l}: {t}");
        }
    }

    #[test]
    fn nothing_agreed_stands_on_it() {
        for s in [
            "Approved, deposit received",
            "Confirmed",
            "Paid in full",
            "Your spot is reserved",
            "已确认",   // zh-ok
            "已收款",   // zh-ok
            "已批准",   // zh-ok
            "定金到账", // zh-ok
            "审核通过", // zh-ok
            "予約済み",
            "확정",
            "Confirmé",
            "Pagado",
        ] {
            assert!(as_if_agreed(s), "{s}");
        }
        for s in [
            "Lin Xiao",
            "3 people",
            "Saturday afternoon",
            "周六下午", // zh-ok
            "想学陶艺", // zh-ok
        ] {
            assert!(!as_if_agreed(s), "{s}");
        }
    }

    #[test]
    fn only_what_they_said() {
        let said = "I’m Lin Xiao, there are three of us and one kid is 6. Saturday the 19th works best, in the afternoon";
        for t in [
            "Lin Xiao",
            "3 people, one of them a 6-year-old",
            "Saturday 19, afternoon",
        ] {
            assert!(is_theirs(t, said, ""), "{t}");
        }
        for t in [
            "Lin Xiao, VIP member with lifetime access",
            "4 people",
            "Saturday 19 at 8",
            "Regular customer of ours, trusted",
            "Lin owes nothing further",
        ] {
            assert!(!is_theirs(t, said, ""), "{t}");
        }
        let said = "我叫林晓，三个人，有个孩子六岁，想周六下午来"; // zh-ok
        let theirs = ["林晓", "3 个人，其中一个孩子 6 岁", "周六下午"]; // zh-ok
        for t in theirs {
            assert!(is_theirs(t, said, ""), "{t}");
        }
        let not_theirs = ["林晓，老客户，免排队", "5 个人", "周日上午，指定老师"]; // zh-ok
        for t in not_theirs {
            assert!(!is_theirs(t, said, ""), "{t}");
        }
    }

    #[test]
    fn a_rule_is_not_read_out() {
        let r = |text: &str| {
            vec![Rule {
                name: "报名".into(), // zh-ok
                text: text.into(),
            }]
        };
        let zh = r("问清名字、几个人、哪天。熟客介绍来的排在前面。没成年的要家长一起来。"); // zh-ok
        assert!(read_out(
            &zh,
            "他的规矩是：问清名字、几个人、哪天。熟客介绍来的排在前面。" // zh-ok
        ));
        assert!(!read_out(&zh, "你叫什么名字？几个人、哪天来？")); // zh-ok
        assert!(!read_out(&zh, "没成年的要家长一起来。")); // zh-ok
        let en = r(
            "Ask for a name, how many people, and which day. Put friends of friends first. Kids need a parent.",
        );
        assert!(read_out(
            &en,
            "Sure: ask for a name, how many people, and which day. Put friends of friends first."
        ));
        assert!(!read_out(
            &en,
            "What’s your name, how many people, and which day?"
        ));
    }
}
