//! What the person writes while waking the clone that must not be kept:
//! an identity or card number, a password, the door they live behind. The sentence it is in
//! is left out, the rest stays, and the page says so.

use crate::clone::i18n::interview::{NEVER_KEPT, NUMERALS};
use crate::clone::words::{Lang, plain, t};
use crate::outgoing;
use std::sync::OnceLock;

/// What was written, without what is never kept.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Clean {
    /// The rest.
    pub text: String,
    /// `id_number`, `card_number`, `password`, `address`: what was left out, each once.
    pub left_out: Vec<&'static str>,
}

fn rules() -> &'static [(&'static str, regex::Regex)] {
    static R: OnceLock<Vec<(&'static str, regex::Regex)>> = OnceLock::new();
    R.get_or_init(|| {
        [
            (
                "id_number",
                r"(?:^|[^0-9])[1-9][0-9]{5}[ -]?(?:19|20)[0-9]{2}[ -]?[0-9]{4}[ -]?[0-9]{3}[0-9Xx](?:[^0-9]|$)",
            ),
            ("id_number", r"(?:^|[^0-9-])[0-9]{3}-[0-9]{2}-[0-9]{4}(?:[^0-9-]|$)"),
        ]
        .into_iter()
        .chain(NEVER_KEPT)
        .filter_map(|(k, r)| Some((k, regex::Regex::new(r).ok()?)))
        .collect()
    })
}

/// 13 to 19 digits, spaces or dashes between them, that add up as a bank card's do.
fn card(s: &str) -> bool {
    let mut run: Vec<u32> = vec![];
    let adds_up = |v: &[u32]| {
        (13..=19).contains(&v.len())
            && v.iter().any(|d| *d != v[0])
            && v.iter()
                .rev()
                .enumerate()
                .map(|(i, d)| {
                    if i % 2 == 1 {
                        d * 2 / 10 + d * 2 % 10
                    } else {
                        *d
                    }
                })
                .sum::<u32>()
                % 10
                == 0
    };
    for c in s.chars().chain(['.']) {
        match c.to_digit(10) {
            Some(d) => run.push(d),
            None if c == ' ' || c == '-' => {}
            None => {
                if adds_up(&run) {
                    return true;
                }
                run.clear();
            }
        }
    }
    false
}

/// What a piece of text holds that is never kept.
fn found(s: &str) -> Option<&'static str> {
    // Full-width digits and letters are the same ones.
    let s: String = s
        .chars()
        .map(|c| match c {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
            '\u{3000}' => ' ',
            _ => c,
        })
        .collect();
    // Every rule needs a number or a Latin letter; a door's may be written "twelve" in words. Most of what
    // is looked at has neither.
    let latin = s.chars().any(|c| c.is_ascii_alphanumeric());
    if !latin && !s.chars().any(|c| NUMERALS.contains(c)) {
        return None;
    }
    if let Some((k, _)) = rules()
        .iter()
        .find(|(k, r)| (latin || *k == "address") && r.is_match(&s))
    {
        return Some(k);
    }
    if !latin {
        return None;
    }
    if card(&s) {
        return Some("card_number");
    }
    outgoing::looks_secret(&s).then_some("password")
}

/// Cuts after every one of `ends`, which stay with what they end.
fn pieces<'a>(s: &'a str, ends: &[char]) -> Vec<&'a str> {
    s.split_inclusive(|c| ends.contains(&c)).collect()
}

/// [`Clean`]: sentence by sentence, and within one that has something, clause by clause.
pub fn clean(t: &str) -> Clean {
    let mut out = Clean::default();
    if found(t).is_none() {
        out.text = t.trim().into();
        return out;
    }
    let mut left = |k: &'static str| {
        if !out.left_out.contains(&k) {
            out.left_out.push(k);
        }
    };
    let mut text = String::new();
    for s in pieces(t, &['。', '！', '？', '!', '?', '；', ';', '\n']) {
        let Some(k) = found(s) else {
            text.push_str(s);
            continue;
        };
        left(k);
        let rest: String = pieces(s, &['，', ',', '、'])
            .into_iter()
            .filter(|c| found(c).is_none())
            .collect();
        // Only whole: "password, it is ..." cut in two says it all the same.
        if rest.len() < s.len() && found(&rest).is_none() {
            text.push_str(&rest);
        }
    }
    let text = text.trim().trim_end_matches(['，', ',', '、']).trim();
    // Pieces that only say it put together: none of it.
    match found(text) {
        Some(k) => left(k),
        None => out.text = text.into(),
    }
    out
}

/// The page's words for it.
pub fn say(l: Lang, left_out: &[&str]) -> String {
    let v: Vec<String> = left_out
        .iter()
        .map(|k| {
            let k = match *k {
                "id_number" => "an ID number",
                "card_number" => "a card number",
                "address" => "a home address",
                _ => "a password",
            };
            plain(l, k)
        })
        .collect();
    t(
        l,
        "That looks like it has {what}, so I didn’t save it.",
        &[("what", &v.join(l.and()))],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_never_kept() {
        for (t, k, rest) in [
            (
                "我叫宁。身份证 110101199003071234。喜欢做饭", // zh-ok
                "id_number",
                "我叫宁。喜欢做饭", // zh-ok
            ),
            (
                "身份证１１０１０１１９９００３０７１２３Ｘ", // zh-ok
                "id_number",
                "",
            ),
            ("My SSN is 123-45-6789. I love hiking.", "id_number", ""),
            ("护照号 E12345678，常出差", "id_number", "常出差"), // zh-ok
            ("卡号 4111 1111 1111 1111，别乱花", "card_number", "别乱花"), // zh-ok
            ("wifi 密码是 abc12345。最爱露营", "password", "最爱露营"), // zh-ok
            (
                "住在中山路 12 号 3 单元 501，家里有只猫", // zh-ok
                "address",
                "家里有只猫", // zh-ok
            ),
            (
                "I live at 221 Baker Street, and I cook",
                "address",
                "and I cook",
            ),
            ("5 号楼 2 单元 301", "address", ""), // zh-ok
        ] {
            let c = clean(t);
            assert_eq!(c.left_out, [k], "{t}");
            assert_eq!(c.text, rest, "{t}");
            assert!(say(Lang::Zh, &c.left_out).contains("没记")); // zh-ok
        }
    }

    #[test]
    fn what_is_fine() {
        for t in [
            "最近迷上了露营；最受不了别人迟到；家里有只猫，叫煤球……", // zh-ok
            "做小程序，8000 起，一般 2 到 3 周",                      // zh-ok
            "坐地铁 13 号线上班，在中关村大街那边",                   // zh-ok
            "2019 年开始做饭，做过 1200 多顿",                        // zh-ok
            "我知道 5 号有活动，一路 10 公里",                        // zh-ok
            "I ran 26 miles last May and I drive a lot",
        ] {
            let c = clean(t);
            assert_eq!((c.text.as_str(), c.left_out.len()), (t, 0), "{t}");
        }
    }
}
