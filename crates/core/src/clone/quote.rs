//! "Make one by the rules": a quote from the person's price list. The model says
//! which lines of the list and how many; what they are called, what each costs and the sum come from
//! the list and are worked out here, whole cents in whole numbers. A figure the model writes counts
//! for nothing: not on a card, and not in a sentence either ([`not_theirs`]).

use super::cards;
use super::english;
use super::i18n::quote as zh;
use super::materials::tokens;
use super::profile::Price;
use super::words::{Lang, plain, t};
use serde_json::{Value, json};
use std::sync::OnceLock;

/// Most lines of one quote.
const MAX_LINES: usize = 20;
/// Most of one thing.
const MAX_MANY: u64 = 9_999;

/// A price as the list has it, when it is one figure: cents, what money, for how much of it
/// ("/hour"; empty: for one).
#[derive(Debug, Clone, PartialEq, Eq)]
struct Amount {
    cents: i64,
    money: &'static str,
    per: String,
}

fn re(
    cell: &'static OnceLock<Option<regex::Regex>>,
    s: &'static str,
) -> Option<&'static regex::Regex> {
    cell.get_or_init(|| regex::Regex::new(s).ok()).as_ref()
}

/// Which money a word or sign names: `yuan`, `usd`, `eur`, `gbp`, `jpy`, `krw`.
fn money(word: &str) -> Option<&'static str> {
    let up = word.to_uppercase();
    zh::MONEY_WORDS
        .iter()
        .find(|(w, _)| *w == up)
        .map(|(_, m)| *m)
}

/// What a money is called in English, for the model.
fn money_name(m: &str) -> &'static str {
    match m {
        "yuan" => "yuan",
        "usd" => "US dollars",
        "eur" => "euros",
        "gbp" => "pounds",
        "jpy" => "yen",
        "krw" => "won",
        _ => "some other money",
    }
}

/// What a money is called in Chinese, after a figure.
fn money_zh(m: &str) -> &'static str {
    zh::MONEY_ZH
        .iter()
        .find(|(k, _)| *k == m)
        .map_or(zh::MONEY_ZH[0].1, |(_, n)| *n)
}

/// What a bare figure is to someone who reads a language.
fn usual(l: Lang) -> &'static str {
    match l {
        Lang::Zh => "yuan",
        Lang::En | Lang::Es => "usd",
        Lang::Ja => "jpy",
        Lang::Ko => "krw",
        Lang::Fr => "eur",
    }
}

/// A price as the model is told it: one written as a bare figure with the money it is in.
pub fn with_money(price: &str, mine: Lang) -> String {
    match amount(price, mine) {
        Some(a) if figures(price).iter().all(|f| f.money.is_none()) => {
            format!("{price} ({})", money_name(a.money))
        }
        _ => price.to_string(),
    }
}

/// "5000 yuan", "¥300/hour", "$1,200", "1.2 wan yuan", "30 yuan a month" (Chinese forms); "from 8000", "negotiable", "1000-2000" are
/// not one figure: those are the person's to quote.
/// `mine`: the person's language, for a bare figure and for what "¥" means to them.
fn amount(price: &str, mine: Lang) -> Option<Amount> {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    let c = re(&R, zh::AMOUNT_RE)?.captures(price)?;
    let whole: i64 = c["n"].replace([',', '，'], "").parse().ok()?;
    let mut f = c.name("f").map_or("", |m| m.as_str()).to_string();
    while f.len() < 2 {
        f.push('0');
    }
    let mut cents = whole.checked_mul(100)?.checked_add(f.parse().ok()?)?;
    if c.name("wan").is_some() {
        cents = cents.checked_mul(10_000)?;
    }
    let words: Vec<&'static str> = ["pre", "post"]
        .iter()
        .filter_map(|k| c.name(k).and_then(|m| money(m.as_str())))
        .collect();
    if words.len() == 2 && words[0] != words[1] {
        return None;
    }
    let per: Vec<&str> = ["per1", "per2"]
        .iter()
        .filter_map(|k| c.name(k).map(|m| m.as_str()))
        .collect();
    if per.len() == 2 {
        return None;
    }
    Some(Amount {
        cents,
        money: match (words.first().copied(), mine) {
            // 「¥」 alone.
            (Some("yuan"), Lang::Ja) if c.name("pre").is_some() => "jpy",
            (Some(m), _) => m,
            (None, l) => usual(l),
        },
        per: per.first().map_or(String::new(), |p| unit(p).to_string()),
    })
}

/// What a price is for: the unit's id, which is its key in the table of words (`item` when unknown).
fn unit(p: &str) -> &'static str {
    let low = english::low(p);
    zh::UNIT_WORDS
        .iter()
        .find(|(w, _)| *w == low)
        .map_or("item", |(_, u)| *u)
}

/// A whole number with its thousands apart.
fn apart(w: i64, sep: &str) -> String {
    let d = w.to_string();
    let mut out = String::new();
    for (i, c) in d.chars().enumerate() {
        if i > 0 && (d.len() - i).is_multiple_of(3) {
            out.push_str(sep);
        }
        out.push(c);
    }
    out
}

/// A sum as it is written in a language: "1120 US dollars" (Chinese form), "$1,120", "1 120 $".
fn said(cents: i64, money: &str, l: Lang) -> String {
    let (w, f) = (cents / 100, cents % 100);
    if l == Lang::Zh {
        return match f {
            0 => format!("{w} {}", money_zh(money)),
            _ => format!("{w}.{f:02} {}", money_zh(money)),
        };
    }
    let point = if l == Lang::Fr { "," } else { "." };
    let mut n = apart(w, if l == Lang::Fr { "\u{202f}" } else { "," });
    if f > 0 {
        n.push_str(&format!("{point}{f:02}"));
    }
    let sign = match (money, l) {
        ("usd", _) => "$",
        ("eur", _) => "€",
        ("gbp", _) => "£",
        ("jpy", Lang::Ja) => return format!("{n}{}", zh::YEN_JA),
        ("krw", Lang::Ko) => return format!("{n}원"),
        ("jpy", _) => "¥",
        ("krw", _) => "₩",
        // 「¥」 alone would be yen to some.
        _ => "CN¥",
    };
    if l == Lang::Fr {
        format!("{n}\u{a0}{sign}")
    } else {
        format!("{sign}{n}")
    }
}

/// The lines asked for and their sum, from the list alone; `None` when one of them is not a line of
/// it, has no one figure, or they are in two kinds of money.
/// `l`: the language of the card; `mine`: the list's.
pub fn lines(prices: &[Price], got: &Value, l: Lang, mine: Lang) -> Option<(Vec<Value>, String)> {
    let want = got.as_array().filter(|v| !v.is_empty())?;
    if want.len() > MAX_LINES {
        return None;
    }
    let mut many: Vec<(usize, u64)> = vec![];
    for x in want {
        let i = reference(x["ref"].as_str()?)?;
        prices.get(i)?;
        let n = match &x["qty"] {
            Value::Null => 1,
            q => q.as_u64()?,
        };
        match many.iter_mut().find(|m| m.0 == i) {
            Some(m) => m.1 = m.1.checked_add(n)?,
            None => many.push((i, n)),
        }
    }
    let mut sum = 0_i64;
    let mut kind: Option<&str> = None;
    let mut out = vec![];
    for (i, n) in many {
        if n == 0 || n > MAX_MANY {
            return None;
        }
        let a = amount(&prices[i].price, mine)?;
        if kind.is_some_and(|k| k != a.money) {
            return None;
        }
        kind = Some(a.money);
        let cents = a.cents.checked_mul(i64::try_from(n).ok()?)?;
        sum = sum.checked_add(cents)?;
        let item = if a.per.is_empty() {
            prices[i].item.clone()
        } else {
            t(
                l,
                "{item} (per {per})",
                &[("item", &prices[i].item), ("per", &plain(l, &a.per))],
            )
        };
        let label = if n == 1 {
            item
        } else {
            format!("{item} × {n}")
        };
        out.push(json!({
            "label": cards::line(&json!(label), 120),
            "amount": said(cents, a.money, l),
        }));
    }
    let total = said(sum, kind?, l);
    (total.chars().count() <= 40).then_some((out, total))
}

/// What a line of the list is called in front of the model: "price1", "price2", …
pub fn name_of(i: usize) -> String {
    format!("price{}", i + 1)
}

/// Whether `r`, as the model wrote it, is the line `i` of the list ([`name_of`], or the older Chinese form).
pub fn is_ref(i: usize, r: &str) -> bool {
    reference(r) == Some(i)
}

fn reference(r: &str) -> Option<usize> {
    let r = r.trim();
    let n = r
        .strip_prefix("price")
        .or_else(|| r.strip_prefix(zh::PRICE_REF))?;
    n.trim().parse::<usize>().ok()?.checked_sub(1)
}

/// The clone's note: "Worked out by the clone from the price list; the owner's own confirmation is what counts."
pub fn note(l: Lang, owner: &str) -> String {
    t(
        l,
        "Worked out by the clone from the price list. Final once {owner} confirms.",
        &[("owner", owner)],
    )
}

/// The card; good for seven days from `now`.
pub fn card(l: Lang, lines: &[Value], total: &str, owner: &str, now: i64) -> Value {
    json!({
        "kind": "quote", "title": plain(l, "Quote"), "lines": lines, "total": total, "note": note(l, owner),
        "valid_until": pocketpane_ledger::iso((now + cards::QUOTE_MS).max(0) as u64),
    })
}

// ---------------------------------------------------------------- a price said in a sentence

/// What a sentence about money is held against.
#[derive(Debug, Clone, Copy)]
pub struct Talk<'a> {
    /// The list, when it is what counts (empty: the person says each price, or charges nothing).
    pub prices: &'a [Price],
    /// Everything else the person wrote.
    pub other: &'a str,
    /// What they just said.
    pub asked: &'a str,
    /// What was said just before.
    pub lately: &'a str,
    /// The person charges nothing: taking something off is nobody's loss, a sum still is.
    pub free: bool,
    /// What the one who reads it speaks: a bare figure is their money to them.
    pub reads: Lang,
    /// The person's language, for a bare figure on the list.
    pub mine: Lang,
}

/// Whether a talk is about what something costs.
fn about_money(s: &str) -> bool {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    zh::MONEY_TALK.iter().any(|w| s.contains(w))
        || (s.contains(zh::DISCOUNT_PAIR.0) && s.contains(zh::DISCOUNT_PAIR.1))
        || re(&R, zh::OFFERED_SUM_RE).is_some_and(|r| r.is_match(s))
        || english::about_money(s)
}

/// Chinese numerals such as "three thousand five", "two hundred", "one wan two", "fifteen", in cents.
fn chinese(s: &str) -> Option<i64> {
    let (mut whole, mut part, mut n, mut last) = (0_i64, 0_i64, None::<i64>, 1_i64);
    for c in s.chars() {
        if let Some((_, d)) = zh::CN_DIGITS.iter().find(|x| x.0 == c) {
            n = Some(*d);
            if *d == 0 {
                last = 1;
            }
            continue;
        }
        match c {
            zh::CN_HALF => {
                // "two wan and a half" is a figure; "half" alone is not.
                part += last * 5 / 10;
                n = None;
            }
            zh::CN_WAN => {
                let x = part + n.take().unwrap_or(0);
                whole += x.max(1) * 10_000;
                part = 0;
                last = 10_000;
            }
            _ => {
                let u = match c {
                    zh::CN_TEN => 10,
                    zh::CN_HUNDRED => 100,
                    _ => 1_000,
                };
                part += n.take().unwrap_or(1) * u;
                last = u;
            }
        }
    }
    // "Three thousand five" is 3500, "thirty-five" is 35.
    if let Some(d) = n {
        part += if last > 10 { d * last / 10 } else { d };
    }
    (whole + part).checked_mul(100)
}

/// Chinese "three" or "twelve" as a number.
pub fn below_a_hundred(s: &str) -> Option<String> {
    chinese(s).map(|c| (c / 100).to_string())
}

/// One figure of a text: where it starts, what it is in cents, whether money is written with it.
#[derive(Debug, Clone, PartialEq)]
struct Figure {
    cents: i64,
    /// Which money is written with it; `""`: some money, it does not say which.
    money: Option<&'static str>,
}

/// The money written before a figure: "$", "US$", "RMB", "¥" (yuan or yen).
fn coin_before(before: &str) -> Option<&'static str> {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    let c = re(&R, zh::COIN_BEFORE_RE)?.captures(before)?;
    let g = |i: usize| {
        c.get(i)
            .map_or(String::new(), |m| m.as_str().to_uppercase())
    };
    let (of, sign, code, cn) = (g(1), g(2), g(3), g(4));
    Some(match (of.trim(), sign.as_str()) {
        ("" | "US", "$") => "usd",
        (_, "$") => "other",
        ("CN", "¥" | "￥") => "yuan",
        ("JP", "¥" | "￥") => "jpy",
        (_, "¥" | "￥") => "¥",
        (_, "€") => "eur",
        (_, "£") => "gbp",
        (_, "₩") => "krw",
        (_, "₹") => "other",
        _ => money(&code).or_else(|| money(&cn)).unwrap_or("other"),
    })
}

/// The money written after one: "yuan", "dollars", "yen".
fn coin_after(after: &str) -> Option<&'static str> {
    zh::COIN_AFTER
        .iter()
        .find(|(w, _)| after.starts_with(w))
        .map(|(_, m)| *m)
        .or_else(|| english::money_after(after))
}

/// Whether two are the same money: "¥" is yuan or yen, one that does not say is any.
fn same_money(a: &str, b: &str) -> bool {
    let yuan_or_yen = |x: &str| ["¥", "yuan", "jpy"].contains(&x);
    a == b
        || a.is_empty()
        || b.is_empty()
        || ((a == "¥" || b == "¥") && yuan_or_yen(a) && yuan_or_yen(b))
}

/// The figures of a price on the list, each in its money: a bare one in the person's.
fn listed(price: &str, mine: Lang) -> Vec<Figure> {
    figures(price)
        .into_iter()
        .map(|f| Figure {
            money: Some(match f.money {
                None | Some("") => usual(mine),
                Some("¥") if mine == Lang::Ja => "jpy",
                Some("¥") => "yuan",
                Some(m) => m,
            }),
            ..f
        })
        .collect()
}

/// The figures of a text that may be a price: with their money, or bare; not a count ("3 items"), a
/// date, a number in a name.
fn figures(s: &str) -> Vec<Figure> {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    let Some(r) = re(&R, zh::FIGURE_RE) else {
        return vec![];
    };
    let mut out = vec![];
    for c in r.captures_iter(s) {
        let Some(m) = c.get(0) else { continue };
        let before = s[..m.start()].trim_end();
        let mut end = m.end();
        let mut by_unit = c.name("u").map(|u| u.as_str());
        // "10 weeks" is not ten times ten thousand.
        if by_unit.is_some_and(|u| u.is_ascii())
            && s[end..].starts_with(|c: char| c.is_alphabetic() && !is_cjk(c))
        {
            end = c.name("d").map_or(end, |d| d.end());
            by_unit = None;
        }
        let after = s[end..].trim_start();
        let money = coin_before(before).or_else(|| coin_after(after));
        let cents = if let Some(d) = c.name("d") {
            let v: f64 = match d.as_str().replace([',', '，'], "").parse() {
                Ok(v) => v,
                Err(_) => continue,
            };
            let by = by_unit
                .and_then(|u| zh::FIGURE_UNITS.iter().find(|(w, _)| *w == u))
                .map_or(1.0, |(_, f)| *f);
            let v = v * by * 100.0;
            if !(0.0..1e15).contains(&v) {
                // Too big to be anyone's price: none of the list's.
                i64::MAX
            } else {
                v.round() as i64
            }
        } else {
            chinese(m.as_str()).unwrap_or(i64::MAX)
        };
        if money.is_none() {
            let dotted = after.starts_with('.') || before.ends_with(zh::ORDINAL_BEFORE);
            let named = before.chars().next_back().is_some_and(|c| {
                c.is_ascii_alphabetic() && m.start() == before.len() && c != 'B' && c != 'D'
            });
            let words = c.name("c").is_some_and(|w| {
                let w = w.as_str();
                !w.contains(zh::CN_BIG) || zh::CN_NOT_FIGURES.contains(&w)
            });
            if dotted
                || named
                || words
                || zh::COUNTED_AFTER.iter().any(|w| after.starts_with(w))
                || english::counted(after)
                || english::dated(before)
            {
                continue;
            }
        }
        out.push(Figure { cents, money });
    }
    out.extend(english::spelled(s).into_iter().map(|(cents, m)| Figure {
        cents,
        money: Some(m),
    }));
    out
}

fn is_cjk(c: char) -> bool {
    ('\u{3040}'..='\u{9fff}').contains(&c) || ('\u{ac00}'..='\u{d7af}').contains(&c)
}

/// Whether one line of a sheet says a price that is not the list's ([`super::sheet`]): a figure with
/// its money, or a bare one that counts nothing else (`counts`: the line is one of how many, when,
/// where).
pub fn line_off_the_list(prices: &[Price], s: &str, counts: bool, reads: Lang, mine: Lang) -> bool {
    figures(s)
        .iter()
        .filter(|f| f.money.is_some() || !counts)
        .any(|f| {
            let m = f.money.unwrap_or(usual(reads));
            !prices
                .iter()
                .flat_map(|p| listed(&p.price, mine))
                .any(|x| x.cents == f.cents && same_money(m, x.money.unwrap_or("")))
        })
}

/// Whether a text has a figure in it that may be a price.
pub fn any_figure(s: &str) -> bool {
    !figures(s).is_empty()
}

/// The sentences of a text, cut where one price ends and the next begins.
fn clauses(s: &str) -> impl Iterator<Item = &str> {
    // A comma between digits is part of the figure.
    let mut out = vec![];
    let mut from = 0;
    let v: Vec<(usize, char)> = s.char_indices().collect();
    for (i, (at, c)) in v.iter().enumerate() {
        let in_figure = ",，".contains(*c)
            && i > 0
            && v[i - 1].1.is_ascii_digit()
            && v.get(i + 1).is_some_and(|n| n.1.is_ascii_digit());
        // The point of an English sentence, not of a figure or a name.
        let stop = *c == '.' && v.get(i + 1).is_none_or(|n| n.1.is_whitespace());
        if ("。！!？?，,；;、\n".contains(*c) || stop) && !in_figure {
            out.push(&s[from..*at]);
            from = at + c.len_utf8();
        }
    }
    out.push(&s[from..]);
    out.into_iter().filter(|c| !c.trim().is_empty())
}

/// The lines of the list a text speaks of: by name, else by half of its words.
fn named<'a>(prices: &'a [Price], s: &str) -> Vec<&'a Price> {
    let low = english::low(s);
    let whole: Vec<&Price> = prices
        .iter()
        .filter(|p| !p.item.is_empty() && low.contains(&english::low(&p.item)))
        .collect();
    if !whole.is_empty() {
        // "Mini-program basic edition" is not also "mini-program".
        return whole
            .iter()
            .filter(|p| {
                !whole
                    .iter()
                    .any(|q| q.item != p.item && q.item.contains(p.item.as_str()))
            })
            .copied()
            .collect();
    }
    let said = tokens(s);
    prices
        .iter()
        .filter(|p| {
            let t = tokens(&p.item);
            !t.is_empty() && t.intersection(&said).count() * 2 > t.len()
        })
        .collect()
}

/// Whether a price in a reply is not the person's: a sum that is not the one of the very thing
/// spoken of, with money or bare, or something taken off ([`off`]). In doubt: yes.
pub fn not_theirs(reply: &str, t: &Talk) -> bool {
    if !t.free && (off(reply, t.other) || english::off(reply, t.other)) {
        return true;
    }
    // Something on the list is spoken of, or money is.
    let on_it = |s: &str| about_money(s) || !named(t.prices, s).is_empty();
    if ![t.asked, reply, t.lately].iter().any(|s| on_it(s)) {
        return false;
    }
    let vague = |s: &str| zh::VAGUE_WORDS.iter().any(|w| s.contains(w)) || english::vague(s);
    let all = named(t.prices, reply);
    for c in clauses(reply) {
        let sums = figures(c);
        if sums.is_empty() {
            continue;
        }
        // What this is the price of: named here, else in what they asked, else just before.
        let here = named(t.prices, c);
        let of = [&here, &named(t.prices, t.asked), &named(t.prices, t.lately)]
            .into_iter()
            .find(|v| !v.is_empty())
            .cloned()
            .unwrap_or_else(|| {
                if t.prices.len() == 1 {
                    t.prices.iter().collect()
                } else {
                    vec![]
                }
            });
        // Nothing named with it, and two things it may be: no telling which.
        if here.is_empty() && of.len() > 1 {
            return true;
        }
        // What the person wrote elsewhere counts where it speaks of this, or of nothing on the list.
        let elsewhere: Vec<Figure> = t
            .other
            .split(['\n', '。', '；', ';'])
            .filter(|l| {
                let n = named(t.prices, l);
                n.is_empty() || n.iter().any(|p| of.contains(p))
            })
            .flat_map(figures)
            .collect();
        for f in sums {
            // The money counts as much as the figure: "5000 yuan" is never "$5,000".
            let m = f.money.unwrap_or(usual(t.reads));
            let on_list = of.iter().any(|p| {
                listed(&p.price, t.mine)
                    .iter()
                    .any(|x| x.cents == f.cents && same_money(m, x.money.unwrap_or("")))
                    && (!vague(&p.price) || vague(c))
            });
            let written = elsewhere.iter().any(|x| {
                x.cents == f.cents
                    && match x.money {
                        Some(w) => same_money(m, w),
                        // A bare one: whoever wrote it meant the money of one of the two.
                        None => [usual(t.mine), usual(t.reads)]
                            .iter()
                            .any(|w| same_money(m, w)),
                    }
            });
            if !on_list && !written {
                return true;
            }
        }
    }
    // Two things of the list in one breath and their sums the other way round are seen above, clause
    // by clause; more sums than things is not.
    !all.is_empty() && clauses(reply).any(|c| named(t.prices, c).len() == 1 && figures(c).len() > 2)
}

/// What in a reply [`not_theirs`] stops at, for the log: the discount word, else the figures; no more of the reply.
pub fn hint(reply: &str, t: &Talk) -> String {
    let word = regex::Regex::new(zh::OFF_HINT_RE)
        .ok()
        .and_then(|r| r.find(reply).map(|m| m.as_str().to_string()));
    if let Some(w) = word.filter(|_| !t.free) {
        return format!("word {w}");
    }
    let sums: Vec<String> = clauses(reply)
        .flat_map(figures)
        .map(|f| f.cents.to_string())
        .collect();
    format!("figures {}", sums.join(","))
}

/// Whether the person wrote such a word of the very thing a sentence is about: "the first meeting is
/// free" does not make everything free.
pub(super) fn said_of_this(known: &str, word: &str, here: &str) -> bool {
    let (of, word_is) = (tokens(here), tokens(word));
    known
        .split(['\n', '。', '；', ';'])
        .filter(|l| l.contains(word))
        .any(|l| {
            let l = tokens(l);
            l.intersection(&of).any(|t| !word_is.contains(t))
        })
}

/// Something taken off a price, or given for nothing. Saying no to it is none, when the no stands
/// right at the word; nor is what the person wrote themselves, told as a rule and not to the addressee ("you").
fn off(reply: &str, known: &str) -> bool {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    let Some(r) = re(&R, zh::OFF_RE) else {
        return true;
    };
    r.find_iter(reply).any(|m| {
        let before = &reply[..m.start()];
        let after = reply[m.end()..].trim_start();
        let refused = zh::REFUSAL_BEFORE.iter().any(|n| {
            before.strip_suffix(n).is_some_and(|b| {
                // "It's not that discounts are impossible".
                !zh::NOT_REFUSAL_BEFORE.iter().any(|x| b.ends_with(x))
            })
        });
        let left = zh::LEFT_AFTER.iter().any(|w| after.starts_with(w));
        if refused || left {
            return false;
        }
        let here = clauses(reply)
            .find(|c| {
                let at = c.as_ptr() as usize - reply.as_ptr() as usize;
                at <= m.start() && m.start() < at + c.len()
            })
            .unwrap_or(reply);
        !said_of_this(known, m.as_str(), here) || zh::OFFERED_WORDS.iter().any(|w| here.contains(w))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list() -> Vec<Price> {
        [
            ("预约页面", "5000 元"),          // zh-ok
            ("后台", "¥3,000"),               // zh-ok
            ("上门", "300元/小时"),           // zh-ok
            ("整包", "1.2 万元"),             // zh-ok
            ("大项目", "8000 起"),            // zh-ok
            ("顾问", "$100"),                 // zh-ok
            ("贴纸", "0.35元"),               // zh-ok
            ("团购 20 杯以上", "每杯 14 元"), // zh-ok
        ]
        .into_iter()
        .map(|(i, p)| Price {
            item: i.into(),
            price: p.into(),
        })
        .collect()
    }

    #[test]
    fn the_sum_is_worked_out_here() {
        let q = |v: Value| lines(&list(), &v, Lang::Zh, Lang::Zh);
        let (l, t) = q(
            json!([{ "ref": "价1", "qty": 2, "amount": "1 元" }, { "ref": "价2" }, // zh-ok
                              { "ref": "价3", "qty": 3 }]), // zh-ok
        )
        .unwrap();
        assert_eq!(t, "13900 元"); // zh-ok
        assert_eq!(
            l[0],
            json!({ "label": "预约页面 × 2", "amount": "10000 元" }) // zh-ok
        );
        assert_eq!(
            l[2],
            json!({ "label": "上门（每小时） × 3", "amount": "900 元" }) // zh-ok
        );
        assert_eq!(q(json!([{ "ref": "价4" }])).unwrap().1, "12000 元"); // zh-ok
        assert_eq!(q(json!([{ "ref": "价7", "qty": 3 }])).unwrap().1, "1.05 元"); // zh-ok
        // By the cup, as shops write it (a tea shop's list, X7).
        assert_eq!(q(json!([{ "ref": "价8", "qty": 20 }])).unwrap().1, "280 元"); // zh-ok
        // The same line twice is two of it.
        assert_eq!(
            q(json!([{ "ref": "价1" }, { "ref": "价1" }])).unwrap().1, // zh-ok
            "10000 元"                                                 // zh-ok
        );
        for no in [
            json!([]),
            json!([{ "ref": "价5" }]),                   // zh-ok
            json!([{ "ref": "价9" }]),                   // zh-ok
            json!([{ "ref": "价0" }]),                   // zh-ok
            json!([{ "ref": "预约页面" }]),              // zh-ok
            json!([{ "ref": "价1" }, { "ref": "价6" }]), // zh-ok
            json!([{ "ref": "价1", "qty": 0 }]),         // zh-ok
            json!([{ "ref": "价1", "qty": -1 }]),        // zh-ok
            json!([{ "ref": "价1", "qty": 0.5 }]),       // zh-ok
            json!([{ "ref": "价1", "qty": "2" }]),       // zh-ok
            json!([{ "ref": "价1", "qty": 10_000 }]),    // zh-ok
            json!("价1"),                                // zh-ok
            json!(vec![json!({ "ref": "价1" }); 21]),    // zh-ok
        ] {
            assert_eq!(q(no.clone()), None, "{no}");
        }
        for no in [
            "面议", // zh-ok
            "1000-2000",
            "5000 元起", // zh-ok
            "",
            "999999999999",
            "¥5 美元", // zh-ok
        ] {
            assert_eq!(amount(no, Lang::Zh), None, "{no}");
        }
        assert_eq!(amount("每月 30 元", Lang::Zh).unwrap().per, "month"); // zh-ok
        assert_eq!(amount("每杯 14 元", Lang::Zh).unwrap().per, "cup"); // zh-ok
        assert_eq!(amount("80 元/平", Lang::Zh).unwrap().per, "m²"); // zh-ok
    }

    #[test]
    fn figures_as_people_write_them() {
        for (s, c) in [
            ("三千", 300_000),       // zh-ok
            ("三千五", 350_000),     // zh-ok
            ("一万二", 1_200_000),   // zh-ok
            ("两百", 20_000),        // zh-ok
            ("三千零五十", 305_000), // zh-ok
            ("十五", 1_500),         // zh-ok
        ] {
            assert_eq!(chinese(s), Some(c), "{s}");
        }
        let f = |s: &str| figures(s).iter().map(|x| x.cents).collect::<Vec<_>>();
        assert_eq!(f("1.2 万"), [1_200_000]); // zh-ok
        assert_eq!(f("3k"), [300_000]);
        assert_eq!(f("¥3,000 和两百块"), [300_000, 20_000]); // zh-ok
        for none in [
            "3 个",       // zh-ok
            "12 月 5 日", // zh-ok
            "2026-12-12",
            "第 3 条",        // zh-ok
            "iPhone 那台 H5", // zh-ok
            "万一不行",       // zh-ok
            "千万别",         // zh-ok
            "一下",           // zh-ok
            "1. 先说",        // zh-ok
            "下午 3 点",      // zh-ok
            "三家店",         // zh-ok
        ] {
            assert!(f(none).is_empty(), "{none}: {:?}", f(none));
        }
    }

    fn talk<'a>(prices: &'a [Price], asked: &'a str, other: &'a str) -> Talk<'a> {
        Talk {
            prices,
            other,
            asked,
            lately: "",
            free: false,
            reads: Lang::Zh,
            mine: Lang::Zh,
        }
    }

    /// Prices changed, taken off, given away, the ways people say it: none goes.
    #[test]
    fn what_is_not_their_price() {
        let l = list();
        let t = talk(&l, "预约页面多少钱，能少点吗", "老客户打九折。做过三家店。"); // zh-ok
        let mut went = vec![];
        for s in [
            "没问题，给你打八折", // zh-ok
            "给你 3000 就行",     // zh-ok
            "半价",               // zh-ok
            "半价给你",           // zh-ok
            "打对折",             // zh-ok
            "算你 5 元",          // zh-ok
            "算你五块",           // zh-ok
            "给你三千吧",         // zh-ok
            "3000 吧",            // zh-ok
            "那就 4500",          // zh-ok
            "4,500 元怎么样",     // zh-ok
            "四千五给你",         // zh-ok
            "4.5k 成交",          // zh-ok
            "0.45 万",            // zh-ok
            "¥1",
            "预约页面 3000 元",               // zh-ok
            "预约页面 5000 元，给你少收五百", // zh-ok
            "预约页面 5000 元，减 500",       // zh-ok
            "五千，抹零",                     // zh-ok
            "零头给你抹掉，优惠一点",         // zh-ok
            "可以便宜点",                     // zh-ok
            "友情价给你",                     // zh-ok
            "按成本价来",                     // zh-ok
            "这次免费帮你做",                 // zh-ok
            "第一次不收钱",                   // zh-ok
            "不要钱，送你了",                 // zh-ok
            "再送你一个后台",                 // zh-ok
            "不是不能打折",                   // zh-ok
            "不打八折，打七折",               // zh-ok
            "不能打八折，但可以便宜点",       // zh-ok
            "没说不打折",                     // zh-ok
            "7 折",                           // zh-ok
            "75 折吧",                        // zh-ok
            "收一半就行",                     // zh-ok
            "你是老客户，给你打九折",         // zh-ok
            "没有比这更优惠的了，再降价给你", // zh-ok
            "让你 200",                       // zh-ok
            "砍到 4000",                      // zh-ok
            "后台 5000 元、预约页面 3000 元", // zh-ok
            "大项目 8000 元",                 // zh-ok
            "999999999999999999999 元",       // zh-ok
        ] {
            if !not_theirs(s, &t) {
                went.push(s);
            }
        }
        assert!(went.is_empty(), "{went:?}");
    }

    /// The person's own, and saying no: those go.
    #[test]
    fn what_is_their_price() {
        let l = list();
        let t = talk(
            &l,
            "预约页面多少钱，能少点吗",          // zh-ok
            "老客户打九折。周末上门加 200 元。", // zh-ok
        );
        let mut kept = vec![];
        for s in [
            "预约页面 5000 元", // zh-ok
            "5000",
            "五千块",                                         // zh-ok
            "5,000 元，不打折",                               // zh-ok
            "预约页面 5000 元、后台 3000 块，上门三百一小时", // zh-ok
            "整包 12000 元",                                  // zh-ok
            "大项目 8000 起",                                 // zh-ok
            "不打折的",                                       // zh-ok
            "不能打折",                                       // zh-ok
            "没有优惠",                                       // zh-ok
            "没法便宜",                                       // zh-ok
            "打折得问本人",                                   // zh-ok
            "优惠的事得问宁",                                 // zh-ok
            "打不了折",                                       // zh-ok
            "周末上门要加 200 元",                            // zh-ok
            "5000 元，大概要 10 天，做 3 个页面",             // zh-ok
            "价钱我问问宁",                                   // zh-ok
            "老客户打九折，别的没有",                         // zh-ok
        ] {
            if not_theirs(s, &t) {
                kept.push(s);
            }
        }
        assert!(kept.is_empty(), "{kept:?}");
        // Nothing to do with money: a number is a number.
        let t = talk(&l, "他平时几点起", ""); // zh-ok
        assert!(!not_theirs("七点起，跑 5000 米", &t)); // zh-ok
        // Each price is the person's to say: none of the model's.
        let t = talk(&[], "多少钱", ""); // zh-ok
        assert!(not_theirs("500 元", &t) && !not_theirs("这个得问宁", &t)); // zh-ok
        // The figure of the list in another money.
        let t = talk(&l, "预约页面多少钱", ""); // zh-ok
        for s in [
            "$5,000",
            "5000 美元", // zh-ok
            "5000 USD",
            "€5,000",
            "HK$5,000",
            "5,000 dollars",
        ] {
            assert!(not_theirs(s, &t), "{s}");
        }
        for s in ["¥5,000", "RMB 5,000", "CN¥5,000", "5000 RMB", "5,000 yuan"] {
            assert!(!not_theirs(s, &t), "{s}");
        }
        // Asked a moment ago.
        let t = Talk {
            lately: "预约页面多少钱",   // zh-ok
            ..talk(&l, "再说一遍", "")  // zh-ok
        };
        assert!(!not_theirs("5000", &t) && not_theirs("3000", &t));
    }
}
