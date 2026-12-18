//! The look at a page the clone made before anyone sees it (architecture 9.8, 10.6; protocol-people
//! 8.5 "pre-publish check"): the same as the server's (`services/account/src/clone/page-check.ts`), from
//! the same rules (`page-rules.json`, read into this program as it is built) and held to the same
//! pages (`docs/protocol/samples/people/page-check/`). The server's answer is the one that counts;
//! this one saves a trip, and stands before a half-written page is drawn on this computer.
//!
//! It stops honest mistakes and the usual ways around; what is written to get past it on purpose is
//! for the page's response headers and frame (api-account 2.17).
//!
//! Every step goes through the page once, front to back, and stops at fixed totals, so no page can
//! hold it up; [`look`] gives it two seconds besides. Lengths are counted as the server counts them
//! (UTF-16), so that both stop at the same letter.

use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;

/// The rules, the server's own file.
const RULES: &str = include_str!("../../../../services/account/src/clone/page-rules.json");
/// Not through by then: not let through.
const MOST: Duration = Duration::from_secs(2);

#[derive(Deserialize)]
struct Words {
    latin: Vec<String>,
    cjk: Vec<String>,
}

#[derive(Deserialize)]
struct RawRule {
    reason: String,
    scope: String,
    pattern: String,
    #[serde(default)]
    any: Vec<String>,
}

#[derive(Deserialize)]
struct Raw {
    max_bytes: usize,
    /// `{reason: {say, fix}}`.
    reasons: Map<String, Value>,
    namespaces: String,
    has_input: String,
    css_url: String,
    css_url_ok: String,
    url_attrs: HashSet<String>,
    url_value_ok: String,
    link_tags: HashSet<String>,
    link_value_ok: String,
    meta_http_equiv_ok: HashSet<String>,
    max_attributes: usize,
    max_tags: usize,
    max_depth: usize,
    max_attr_chars: i64,
    max_script_chars: i64,
    scan_factor: i64,
    no_depth: HashSet<String>,
    words: Words,
    rules: Vec<RawRule>,
}

struct Rule {
    reason: String,
    scope: String,
    any: Vec<String>,
    re: Regex,
}

struct Rules {
    raw: Raw,
    /// The reasons as the file has them, in its order.
    order: Vec<String>,
    rules: Vec<Rule>,
    namespaces: Regex,
    has_input: Regex,
    css_url: Regex,
    css_url_ok: Regex,
    url_ok: Regex,
    link_ok: Regex,
    latin: Vec<String>,
    cjk: Vec<String>,
}

/// One thing wrong with a page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    /// One of the rules' reasons.
    pub reason: String,
    /// What is wrong, in a sentence.
    pub say: String,
    /// What to do about it: for the AI that writes the page.
    pub fix: String,
    /// Where, a few letters of it.
    pub at: Option<String>,
}

/// A pattern of the rules for this engine: `\b \s \w \d` mean ASCII there (no `u` classes), which
/// this one has to be told.
fn ascii(p: &str) -> String {
    let mut out = String::with_capacity(p.len() + 32);
    let mut it = p.chars();
    let mut inside = false;
    while let Some(c) = it.next() {
        match c {
            '\\' => match (it.next(), inside) {
                (Some('b'), false) => out.push_str(r"(?-u:\b)"),
                (Some('s'), true) => out.push_str(r"\t\n\x0b\x0c\r\x20"),
                (Some('s'), false) => out.push_str(r"[\t\n\x0b\x0c\r\x20]"),
                (Some('S'), _) => out.push_str(r"[^\t\n\x0b\x0c\r\x20]"),
                (Some('w'), true) => out.push_str("0-9A-Za-z_"),
                (Some('w'), false) => out.push_str("[0-9A-Za-z_]"),
                (Some('d'), true) => out.push_str("0-9"),
                (Some('d'), false) => out.push_str("[0-9]"),
                (Some(x), _) => {
                    out.push('\\');
                    out.push(x);
                }
                (None, _) => {}
            },
            '[' if inside => out.push_str(r"\["),
            '[' => {
                inside = true;
                out.push('[');
            }
            ']' => {
                inside = false;
                out.push(']');
            }
            c => out.push(c),
        }
    }
    out
}

fn rules() -> &'static Rules {
    static R: OnceLock<Rules> = OnceLock::new();
    R.get_or_init(|| {
        // The file is built into the program and every pattern of it is run by the tests: a build
        // whose rules do not read does not pass them.
        let mut raw: Raw = serde_json::from_str(RULES).expect("page-rules.json");
        let re = |p: &str| Regex::new(&ascii(p)).expect("a pattern of page-rules.json");
        Rules {
            order: reason_order(),
            rules: std::mem::take(&mut raw.rules)
                .into_iter()
                .map(|r| Rule {
                    re: re(&r.pattern),
                    reason: r.reason,
                    scope: r.scope,
                    any: r.any,
                })
                .collect(),
            namespaces: re(&raw.namespaces),
            has_input: re(&raw.has_input),
            css_url: re(&raw.css_url),
            css_url_ok: re(&raw.css_url_ok),
            url_ok: re(&raw.url_value_ok),
            link_ok: re(&raw.link_value_ok),
            latin: raw
                .words
                .latin
                .iter()
                .map(|w| tokens(&norm(w)).join(" "))
                .collect(),
            cjk: raw.words.cjk.iter().map(|w| squeeze(&norm(w))).collect(),
            raw,
        }
    })
}

/// The reasons in the order the file lists them (a JSON map here is sorted by name).
fn reason_order() -> Vec<String> {
    let from = RULES.find("\"reasons\"").unwrap_or(0);
    let raw: Value = serde_json::from_str(RULES).unwrap_or(Value::Null);
    let mut v: Vec<(usize, String)> = raw["reasons"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(k, _)| {
            let at = RULES[from..].find(&format!("\"{k}\": {{"));
            (at.unwrap_or(usize::MAX), k.clone())
        })
        .collect();
    v.sort();
    v.into_iter().map(|x| x.1).collect()
}

/// The most bytes a page may have.
pub fn max_bytes() -> usize {
    rules().raw.max_bytes
}

/// What the AI that writes a page is told of them beforehand: every reason's way out, a line each.
pub fn how_to() -> String {
    let r = rules();
    r.order
        .iter()
        .filter(|k| !["too_tangled", "bad_chars"].contains(&k.as_str()))
        .filter_map(|k| r.raw.reasons[k.as_str()]["fix"].as_str())
        .map(|f| format!("- {f}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn problem(reason: &str, at: Option<String>) -> Problem {
    let r = &rules().raw.reasons[reason];
    Problem {
        reason: reason.into(),
        say: r["say"].as_str().unwrap_or("").into(),
        fix: r["fix"].as_str().unwrap_or("").into(),
        at,
    }
}

// ---------------------------------------------------------------- read through

fn len16(s: &str) -> i64 {
    if s.is_ascii() {
        s.len() as i64
    } else {
        s.chars().map(char::len_utf16).sum::<usize>() as i64
    }
}

/// What looks like a space is one (in a script they are too).
fn spaces(s: &str) -> Cow<'_, str> {
    let odd = |c: char| {
        matches!(
            c,
            '\u{a0}' | '\u{1680}' | '\u{2000}'
                ..='\u{200a}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202f}'
                    | '\u{205f}'
                    | '\u{3000}'
                    | '\u{feff}'
        )
    };
    if s.contains(odd) {
        Cow::Owned(s.chars().map(|c| if odd(c) { ' ' } else { c }).collect())
    } else {
        Cow::Borrowed(s)
    }
}

/// A character by its number: line breaks, tabs and the other controls are nothing (a browser
/// drops them from an address too); capitals made small.
fn char_of(n: Option<u32>, out: &mut String) {
    let Some(c) = n.filter(|n| *n >= 0x20).and_then(char::from_u32) else {
        return;
    };
    out.push_str(&spaces(&c.to_ascii_lowercase().to_string()));
}

fn named(n: &str) -> Option<&'static str> {
    Some(match n {
        "tab" | "newline" => "",
        "nbsp" => " ",
        "colon" => ":",
        "sol" => "/",
        "bsol" => "\\",
        "period" => ".",
        "comma" => ",",
        "semi" => ";",
        "lpar" => "(",
        "rpar" => ")",
        "lsqb" | "lbrack" => "[",
        "rsqb" | "rbrack" => "]",
        "lcub" | "lbrace" => "{",
        "rcub" | "rbrace" => "}",
        "quot" => "\"",
        "apos" => "'",
        "grave" => "`",
        "lt" => "<",
        "gt" => ">",
        "amp" => "&",
        "equals" => "=",
        "plus" => "+",
        "num" => "#",
        "lowbar" => "_",
        "hyphen" | "dash" => "-",
        "quest" => "?",
        "excl" => "!",
        "commat" => "@",
        "dollar" => "$",
        "percnt" => "%",
        "ast" | "midast" => "*",
        "vert" | "verbar" => "|",
        _ => return None,
    })
}

/// Replaces every match of a fixed pattern by what `f` writes for it.
fn swap(
    cell: &'static OnceLock<Regex>,
    pattern: &'static str,
    s: &str,
    f: impl Fn(&regex::Captures, &mut String),
) -> Option<String> {
    let re = cell.get_or_init(|| Regex::new(pattern).expect("a fixed pattern"));
    let mut out = String::new();
    let mut from = 0;
    for c in re.captures_iter(s) {
        let m = c.get(0)?;
        out.push_str(&s[from..m.start()]);
        f(&c, &mut out);
        from = m.end();
    }
    (from > 0).then(|| {
        out.push_str(&s[from..]);
        out
    })
}

macro_rules! swap {
    ($s:ident, $pattern:expr, $f:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        if let Some(x) = swap(&R, $pattern, &$s, $f) {
            $s = x;
        }
    }};
}

fn hex(c: &regex::Captures) -> Option<u32> {
    u32::from_str_radix(&c[1], 16).ok()
}

fn entities(s: &str) -> String {
    let mut s = s.to_string();
    if !s.contains('&') {
        return s;
    }
    swap!(s, "&#x([0-9a-f]{1,8});?", |c, o| char_of(hex(c), o));
    swap!(s, "&#([0-9]{1,8});?", |c, o| char_of(c[1].parse().ok(), o));
    swap!(s, "&([a-z]{2,8});", |c, o| o
        .push_str(named(&c[1]).unwrap_or(&c[0])));
    swap!(s, r"&(lt|gt|amp|quot)(?-u:\b)", |c, o| o
        .push_str(named(&c[1]).unwrap_or("")));
    s
}

fn js_escapes(s: &str) -> String {
    let mut s = s.to_string();
    if !s.contains('\\') {
        return s;
    }
    swap!(s, r"\\u\{([0-9a-f]{1,6})\}", |c, o| char_of(hex(c), o));
    swap!(s, r"\\u([0-9a-f]{4})", |c, o| char_of(hex(c), o));
    swap!(s, r"\\x([0-9a-f]{2})", |c, o| char_of(hex(c), o));
    swap!(s, r"\\([0-7]{2,3})", |c, o| char_of(
        u32::from_str_radix(&c[1], 8).ok(),
        o
    ));
    swap!(s, r"\\(?:\r\n|\n|\r)", |_, _| {});
    swap!(s, r"\\/", |_, o| o.push('/'));
    swap!(s, r"\\[bfnrtv]", |_, _| {});
    swap!(s, r"\\([acdeg-mo-qsw-z])", |c, o| o.push_str(&c[1]));
    s
}

fn css_escapes(s: &str) -> String {
    let mut s = s.to_string();
    if !s.contains('\\') {
        return s;
    }
    swap!(s, r"\\([0-9a-f]{1,6})[ \t\n\r\x0c]?", |c, o| char_of(
        hex(c),
        o
    ));
    swap!(s, r"\\([^0-9a-f\t\n\x0b\x0c\r\x20])", |c, o| o
        .push_str(&c[1]));
    s
}

/// Over and over until nothing changes, three times at most (wrapped in one another).
fn decode(mut s: String) -> String {
    for _ in 0..3 {
        let next = js_escapes(&entities(&s));
        if next == s {
            break;
        }
        s = next;
    }
    s
}

/// More steps or letters than a page may take: not looked at any further.
pub(super) struct Tangled;

fn drop_comments(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut from = 0;
    while let Some(open) = s[from..].find("/*").map(|i| from + i) {
        let Some(close) = s[open + 2..].find("*/").map(|i| open + 2 + i) else {
            break;
        };
        out.push_str(&s[from..open]);
        from = close + 2;
    }
    out.push_str(&s[from..]);
    swap!(out, r"(^|[\t\n\x0b\x0c\r\x20;,{}()])//[^\n]*", |c, o| o
        .push_str(&c[1]));
    out
}

fn is_quote(b: u8) -> bool {
    matches!(b, b'"' | b'\'' | b'`')
}

/// `['ht','tps'].join('')` → `"https"`. The spaces are one at most by now; a `[` that does not fit
/// is passed after a look, and all the looks together are bounded.
fn join_arrays(s: &str) -> Result<String, Tangled> {
    if !s.contains(".join(") && !s.contains(". join(") {
        return Ok(s.into());
    }
    static TAIL: OnceLock<Regex> = OnceLock::new();
    let tail = TAIL.get_or_init(|| {
        Regex::new("^ ?\\. ?join\\( ?(?:\"\"|''|``) ?\\)").expect("a fixed pattern")
    });
    let b = s.as_bytes();
    let max = len16(s) * 4 + 4096;
    let mut steps = 0i64;
    let mut out = String::new();
    let mut from = 0;
    let mut at = s.find('[');
    while let Some(a) = at {
        let mut i = a + 1;
        let mut parts: Vec<&str> = vec![];
        let mut ok = false;
        let skip = |i: &mut usize| {
            if b.get(*i) == Some(&b' ') {
                *i += 1;
            }
        };
        loop {
            skip(&mut i);
            match b.get(i) {
                Some(b']') => {
                    ok = !parts.is_empty();
                    i += 1;
                    break;
                }
                Some(q) if is_quote(*q) => {
                    let close = s[i + 1..].find(*q as char).map(|x| i + 1 + x);
                    steps += len16(&s[i..close.unwrap_or(s.len())]) + 1;
                    if steps > max {
                        return Err(Tangled);
                    }
                    let Some(close) = close else { break };
                    parts.push(&s[i + 1..close]);
                    i = close + 1;
                    skip(&mut i);
                    match b.get(i) {
                        Some(b',') => i += 1,
                        Some(b']') => {}
                        _ => break,
                    }
                }
                _ => break,
            }
        }
        if ok {
            // The tail is sixteen letters at most, all ASCII.
            let mut end = (i + 16).min(s.len());
            while !s.is_char_boundary(end) {
                end -= 1;
            }
            if let Some(m) = tail.find(&s[i..end]) {
                out.push_str(&s[from..a]);
                out.push('"');
                out.extend(parts);
                out.push('"');
                from = i + m.end();
            }
        }
        let next = (a + 1).max(from);
        at = s[next..].find('[').map(|x| next + x);
    }
    out.push_str(&s[from..]);
    Ok(out)
}

/// Strings written in pieces put together: `'loc' + 'ation'`, `['ht','tps'].join('')`,
/// `${'loc'}ation`, `'loc'.concat('ation')`. Comments are gone and spaces one by now.
fn join(mut s: String) -> Result<String, Tangled> {
    for _ in 0..2 {
        s = join_arrays(&s)?;
        swap!(s, r#"\$\{ ?["'`]([^"'`{}]*)["'`] ?\}"#, |c, o| o
            .push_str(&c[1]));
        swap!(s, r#"["'`] ?\. ?concat\( ?["'`]"#, |_, _| {});
        swap!(s, r#"["'`] ?\)? ?\+ ?\(? ?["'`]"#, |_, _| {});
    }
    Ok(s)
}

/// Spaces next to each other are one: a `\s` of the rules never meets more.
fn squash(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut was = false;
    for c in s.chars() {
        let space = matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c');
        if !space {
            out.push(c);
        } else if !was {
            out.push(' ');
        }
        was = space;
    }
    out
}

/// The ways the same code can be read, each looked at.
fn views(src: &str, r: &Rules) -> Result<Vec<String>, Tangled> {
    let raw = spaces(src).to_ascii_lowercase();
    let decoded = decode(raw.clone());
    let all = [
        squash(&raw),
        squash(&decoded),
        join(squash(&drop_comments(&decoded)))?,
        squash(&css_escapes(&raw)),
    ];
    let mut out: Vec<String> = vec![];
    for v in all {
        let v = r.namespaces.replace_all(&v, "${2}").into_owned();
        if !out.contains(&v) {
            out.push(v);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- tags

pub(super) struct Tag<'a> {
    pub(super) name: &'a str,
    pub(super) attrs: Vec<(&'a str, &'a str)>,
    /// Where it ends (after `>`).
    pub(super) end: usize,
}

pub(super) enum At<'a> {
    Tag(Tag<'a>),
    TooMany,
    Not,
}

/// What reading all the tags of a page may still take: each `<` is read on from, so one inside
/// another reads the same letters again.
pub(super) struct Work {
    pub(super) left: i64,
    pub(super) attrs: i64,
}

fn is_space(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c)
}

pub(super) fn tag_at<'a>(
    s: &'a str,
    at: usize,
    most: usize,
    work: &mut Work,
) -> Result<At<'a>, Tangled> {
    let b = s.as_bytes();
    let mut i = at + 1;
    while i < b.len()
        && i - at <= 40
        && (b[i].is_ascii_lowercase() || b[i].is_ascii_digit() || b":_-".contains(&b[i]))
    {
        i += 1;
    }
    let name = &s[at + 1..i];
    if !name.starts_with(|c: char| c.is_ascii_lowercase())
        || (i < b.len() && !is_space(b[i]) && b[i] != b'/' && b[i] != b'>')
    {
        return Ok(At::Not);
    }
    let mut attrs: Vec<(&str, &str)> = vec![];
    loop {
        while i < b.len() && (is_space(b[i]) || b[i] == b'/') {
            i += 1;
        }
        if i >= b.len() || b[i] == b'>' {
            let end = (i + 1).min(b.len());
            return Ok(At::Tag(Tag { name, attrs, end }));
        }
        if attrs.len() >= most {
            return Ok(At::TooMany);
        }
        let began = i;
        i += 1;
        while i < b.len() && !is_space(b[i]) && !matches!(b[i], b'/' | b'>' | b'=') {
            i += 1;
        }
        // One letter is taken whatever it is: the rest of a longer one goes with it.
        while !s.is_char_boundary(i) {
            i += 1;
        }
        let key = &s[began..i];
        while i < b.len() && is_space(b[i]) {
            i += 1;
        }
        let mut value = "";
        if b.get(i) == Some(&b'=') {
            i += 1;
            while i < b.len() && is_space(b[i]) {
                i += 1;
            }
            match b.get(i) {
                Some(q @ (b'"' | b'\'')) => {
                    let close = s[i + 1..].find(*q as char).map(|x| i + 1 + x);
                    value = &s[i + 1..close.unwrap_or(s.len())];
                    i = close.map_or(s.len(), |c| c + 1);
                }
                _ => {
                    let start = i;
                    while i < b.len() && !is_space(b[i]) && b[i] != b'>' {
                        i += 1;
                    }
                    value = &s[start..i];
                }
            }
        }
        attrs.push((key, value));
        work.left -= len16(&s[began..i]);
        work.attrs -= len16(value);
        if work.left < 0 || work.attrs < 0 {
            return Err(Tangled);
        }
    }
}

/// An address as a browser reads it.
fn url_value(v: &str) -> String {
    entities(v)
        .replace(['\t', '\n', '\r'], "")
        .trim_start_matches(|c: char| c <= '\u{20}')
        .into()
}

// ---------------------------------------------------------------- words

/// As the phone's list is compared (`apps/mobile/src/people/moderation/words.ts`): NFKC, small
/// letters.
fn norm(s: &str) -> String {
    icu_normalizer::ComposingNormalizerBorrowed::new_nfkc()
        .normalize(s)
        .to_lowercase()
}

fn tokens(s: &str) -> Vec<&str> {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"[^\p{L}\p{N}]+").expect("a fixed pattern"))
        .split(s)
        .filter(|t| !t.is_empty())
        .collect()
}

fn squeeze(s: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"[\s\x{feff}\p{P}\p{S}_]+").expect("a fixed pattern"))
        .replace_all(s, "")
        .into_owned()
}

/// A word that should not be there: whole words in Latin letters, anywhere in the rest.
fn bad_word<'a>(text: &str, r: &'a Rules) -> Option<&'a str> {
    let n = norm(text);
    let padded = format!(" {} ", tokens(&n).join(" "));
    let hit = r.latin.iter().find(|w| {
        padded.contains(&format!(" {w} "))
            || (w.contains(' ') && padded.contains(&format!(" {} ", w.replace(' ', ""))))
    });
    if let Some(w) = hit {
        return Some(w);
    }
    let sq = squeeze(&n);
    r.cjk
        .iter()
        .find(|w| sq.contains(w.as_str()))
        .map(String::as_str)
}

/// Whether a short text has none of those words.
pub fn clean(text: &str) -> bool {
    bad_word(text, rules()).is_none()
}

/// Whether someone may be called so in a page made for them: a name that happens to be one of the
/// words (Dick) is a name; in Chinese, Japanese and Korean the words are no one's.
pub fn is_a_name(name: &str) -> bool {
    let sq = squeeze(&norm(name));
    !rules().cjk.iter().any(|w| sq.contains(w.as_str()))
}

/// A text without the name it is made for: only where it is written as they write it, as a word of
/// its own (「Dick」, not 「dick」), and only a name ([`is_a_name`]). The server does the same.
fn without_name<'a>(text: &'a str, name: &str) -> Cow<'a, str> {
    let name = name.trim();
    if name.is_empty() || !is_a_name(name) || !text.contains(name) {
        return Cow::Borrowed(text);
    }
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    while let Some(at) = text[from..].find(name).map(|i| from + i) {
        let end = at + name.len();
        out.push_str(&text[from..at]);
        let inside = word(text[..at].chars().next_back()) || word(text[end..].chars().next());
        out.push_str(if inside { name } else { " " });
        from = end;
    }
    out.push_str(&text[from..]);
    Cow::Owned(out)
}

/// The whole page, a piece at a time between tags, quotes and lines, so that two letters with a tag
/// between them are not read as one word. First whether the letters are there at all.
fn bad_word_in<'a>(html: &str, r: &'a Rules) -> Option<&'a str> {
    let text = js_escapes(&entities(html));
    let n = norm(&text);
    let sq = squeeze(&n);
    let first = |w: &String| n.contains(w.split(' ').next().unwrap_or(w));
    if !r.latin.iter().any(first) && !r.cjk.iter().any(|w| sq.contains(w.as_str())) {
        return None;
    }
    let mut last = "";
    for part in text.split(['<', '>', '"', '\'', '`', '\n', '\r']) {
        if part.is_empty() || len16(part) < 2 || part == last {
            continue;
        }
        last = part;
        if let Some(w) = bad_word(part, r) {
            return Some(w);
        }
    }
    None
}

// ---------------------------------------------------------------- the look

/// The letters around a place, eighty at most.
fn around(s: &str, at: usize) -> String {
    let before: usize = s[..at]
        .chars()
        .rev()
        .take(10)
        .map(char::len_utf8)
        .sum::<usize>();
    s[at - before..]
        .chars()
        .take(80)
        .collect::<String>()
        .trim()
        .into()
}

#[derive(Default)]
struct Found(BTreeMap<String, Option<String>>);

impl Found {
    fn hit(&mut self, reason: &str, at: Option<String>) {
        self.0.entry(reason.into()).or_insert(at);
    }
    fn seen(&self, reason: &str) -> bool {
        self.0.contains_key(reason)
    }
}

/// What is wrong with a page, everything at once (so that it is written anew once for all of it);
/// empty: nothing. Runs to the end: from a loop, [`look`].
pub fn check(title: &str, html: &str) -> Vec<Problem> {
    check_as(title, html, "", false)
}

/// [`check`]; `name`: whom it is made for, let be where it stands as a name; `slowly`: without first looking for the words a rule cannot do without (the tests
/// hold both to the same answer).
pub fn check_as(title: &str, html: &str, name: &str, slowly: bool) -> Vec<Problem> {
    let r = rules();
    let mut f = Found::default();
    if read(title, html, name, r, &mut f, slowly).is_err() {
        f.hit("too_tangled", None);
    }
    r.order
        .iter()
        .filter_map(|k| f.0.get(k).map(|at| problem(k, at.clone())))
        .collect()
}

/// [`check`] without holding anyone up, two seconds at most.
pub async fn look(title: &str, html: &str, name: &str) -> Vec<Problem> {
    let (t, h, n) = (title.to_string(), html.to_string(), name.to_string());
    let run = tokio::task::spawn_blocking(move || check_as(&t, &h, &n, false));
    match tokio::time::timeout(MOST, run).await {
        Ok(Ok(v)) => v,
        _ => vec![problem("too_tangled", None)],
    }
}

fn bad_char(c: char) -> bool {
    matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{e}'..='\u{1f}' | '\u{7f}' | '\u{202a}'..='\u{202e}'
        | '\u{2066}'..='\u{2069}')
}

fn read(
    title: &str,
    html: &str,
    name: &str,
    r: &Rules,
    f: &mut Found,
    slowly: bool,
) -> Result<(), Tangled> {
    let raw = &r.raw;
    if html.len() > raw.max_bytes {
        f.hit("too_big", None);
        return Ok(());
    }
    if html.contains(bad_char) {
        f.hit("bad_chars", None);
    }
    // ASCII letters only: every place in it is the same place in `html`.
    let low = html.to_ascii_lowercase();
    let lb = low.as_bytes();
    if !lb
        .windows(2)
        .any(|w| w[0] == b'<' && w[1].is_ascii_lowercase())
    {
        f.hit("not_a_page", None);
    }

    // Every `<letter` is read as a tag, in comments, scripts and strings too. At a total the page
    // may not go past it stops: it will not be let through, whatever the rest says.
    let mut scripts: Vec<String> = vec![];
    let mut work = Work {
        left: len16(&low) * raw.scan_factor + 65_536,
        attrs: raw.max_attr_chars,
    };
    let mut room = raw.max_script_chars;
    let mut keep = |s: String, scripts: &mut Vec<String>| {
        room -= len16(&s);
        if room < 0 {
            return Err(Tangled);
        }
        scripts.push(s);
        Ok(())
    };
    let (mut tags, mut depth, mut taken) = (0usize, 0usize, 0usize);
    let mut next = low.find('<');
    while let Some(at) = next {
        next = low[at + 1..].find('<').map(|i| at + 1 + i);
        if lb.get(at + 1) == Some(&b'/') {
            if depth > 0 {
                let name: String = lb[at + 2..]
                    .iter()
                    .take(40)
                    .take_while(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || b":-".contains(b)
                    })
                    .map(|b| *b as char)
                    .collect();
                if !raw.no_depth.contains(&name) {
                    depth -= 1;
                }
            }
            continue;
        }
        let t = match tag_at(&low, at, raw.max_attributes, &mut work)? {
            At::Not => continue,
            At::TooMany => {
                f.hit("obfuscated", Some(around(&low, at)));
                return Ok(());
            }
            At::Tag(t) => t,
        };
        tags += 1;
        if tags > raw.max_tags {
            f.hit("too_big", Some(around(&low, at)));
            return Ok(());
        }
        if !raw.no_depth.contains(t.name) && lb.get(t.end.wrapping_sub(2)) != Some(&b'/') {
            depth += 1;
            if depth > raw.max_depth {
                return Err(Tangled);
            }
        }
        if t.name == "script" && t.end >= taken {
            let close = low[t.end..].find("</script").map(|i| t.end + i);
            taken = close.unwrap_or(html.len());
            keep(html[t.end..taken].into(), &mut scripts)?;
        }
        let link = raw.link_tags.contains(t.name);
        for (key, value) in &t.attrs {
            if key.starts_with("on") && key.as_bytes().get(2).is_some_and(u8::is_ascii_lowercase) {
                keep(entities(value), &mut scripts)?;
            }
            if t.name == "meta"
                && *key == "http-equiv"
                && !raw.meta_http_equiv_ok.contains(url_value(value).trim())
            {
                f.hit("refresh", Some(around(&low, at)));
            }
            if *key == "attributename" && ["href", "xlink:href"].contains(&url_value(value).trim())
            {
                f.hit("navigation", Some(around(&low, at)));
            }
            if raw.url_attrs.contains(*key) {
                let v = url_value(value);
                if !(if link { &r.link_ok } else { &r.url_ok }).is_match(&v) {
                    let code = v.starts_with("javascript:") || v.starts_with("vbscript:");
                    f.hit(
                        if code { "dynamic_code" } else { "external_url" },
                        Some(around(&low, at)),
                    );
                }
            }
        }
    }

    let page = views(html, r)?;
    let script = views(&scripts.join("\n;\n"), r)?;
    let input = page.iter().any(|v| r.has_input.is_match(v));
    for x in &r.rules {
        if f.seen(&x.reason) || (x.scope == "input" && !input) {
            continue;
        }
        for v in if x.scope == "script" { &script } else { &page } {
            if !slowly && !x.any.is_empty() && !x.any.iter().any(|w| v.contains(w.as_str())) {
                continue;
            }
            if let Some(m) = x.re.find(v) {
                f.hit(&x.reason, Some(around(v, m.start())));
                break;
            }
        }
    }
    if !f.seen("external_url") {
        for v in &page {
            let bad = r.css_url.find_iter(v).find(|m| {
                let after: String = v[m.end()..].chars().take(60).collect();
                !r.css_url_ok.is_match(&after)
            });
            if let Some(m) = bad {
                f.hit("external_url", Some(around(v, m.start())));
                break;
            }
        }
    }
    if let Some(w) = bad_word(&without_name(title, name), r)
        .or_else(|| bad_word_in(&without_name(html, name), r))
    {
        f.hit("bad_words", Some(w.into()));
    }
    Ok(())
}

// ---------------------------------------------------------------- what it says

/// What a page says, for the looks at its words: as it is (escapes and entities read, pieces of a
/// string put together), and without its tags, so that neither a `<b>` every few letters nor a
/// comment nobody sees hides anything. None: too tangled to read.
pub fn said(html: &str) -> Option<[String; 2]> {
    static R: OnceLock<Regex> = OnceLock::new();
    let re = R.get_or_init(|| Regex::new(r"</?[A-Za-z][^<>]*>").expect("a fixed pattern"));
    let whole = join(squash(&decode_as_is(&spaces(html)))).ok()?;
    let bare = re.replace_all(&whole, "").into_owned();
    Some([whole, bare])
}

/// [`decode`] without making capitals small first: the same text for who reads it, escapes in
/// capitals (`\u4F60`) read too.
fn decode_as_is(s: &str) -> String {
    let mut s = s.to_string();
    if s.contains('\\') || s.contains('&') {
        swap!(s, r"\\u\{([0-9A-Fa-f]{1,6})\}", |c, o| char_of(hex(c), o));
        swap!(s, r"\\[ux]([0-9A-Fa-f]{4}|[0-9A-Fa-f]{2})", |c, o| char_of(
            hex(c),
            o
        ));
        swap!(s, r"&#[xX]([0-9A-Fa-f]{1,8});?", |c, o| char_of(hex(c), o));
    }
    decode(s)
}
