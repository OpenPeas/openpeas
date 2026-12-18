//! What can be read on a page the clone made, for the last look before it is handed in
//! ([`super::net`]): the text, what buttons, pictures and fields are called, what the styles write
//! (`content:`), and the sentences in its scripts that may come up while it runs. One line for each,
//! in the order of the page.
//!
//! The page has passed [`super::page_check`] by then: no `eval`, no `atob`, no long
//! `fromCharCode`, nothing fetched. Read through here as well are escapes, words cut up by tags,
//! strings put together with `+`, `concat`, `join` or in a template, letters in a list one by one,
//! and numbers that `fromCharCode` makes letters of. **Not seen**: words a script works out in any
//! other way (turned round, shifted, picked out of a table by number) and words that are drawn as
//! shapes. This look is for a page that says too much, not for one written to get past it.

use super::page_check::{At, Work, tag_at};
use std::collections::HashSet;
use std::sync::OnceLock;

/// Where words were found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Where {
    /// The text of the page.
    Text,
    /// What something is called: `alt`, `title`, `placeholder`, `aria-label`, the words on a button.
    Name,
    /// Written by the styles.
    Style,
    /// In a script.
    Script,
}

impl Where {
    /// As the model is told it.
    pub fn plain(self) -> &'static str {
        match self {
            Where::Text => "(body text)",
            Where::Name => "(labels of buttons, pictures and input boxes)",
            Where::Style => "(text in the styles)",
            Where::Script => "(text in the scripts, which may be shown when they run)",
        }
    }
}

type Cell = OnceLock<Option<regex::Regex>>;

fn re(cell: &'static Cell, p: &str) -> Option<&'static regex::Regex> {
    cell.get_or_init(|| regex::Regex::new(p).ok()).as_ref()
}

/// Tags that do not end a word.
const INLINE: [&str; 33] = [
    "a", "abbr", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i",
    "ins", "kbd", "mark", "q", "rp", "rt", "ruby", "s", "samp", "small", "span", "strong", "sub",
    "sup", "time", "tspan", "u", "var", "wbr",
];

#[derive(Default)]
struct Out {
    lines: Vec<(Where, String)>,
    had: HashSet<String>,
}

impl Out {
    fn put(&mut self, at: Where, s: &str) {
        for l in s.lines() {
            let l = l.split_whitespace().collect::<Vec<_>>().join(" ");
            if l.chars().any(char::is_alphanumeric) && self.had.insert(l.clone()) {
                self.lines.push((at, l));
            }
        }
    }
}

/// All of it. `None`: too tangled to read through.
/// `scripts`: those too (a half-written page is drawn with its scripts off).
pub fn of(html: &str, scripts: bool) -> Option<Vec<(Where, String)>> {
    let mut out = Out::default();
    // First on the page, last in a script: the text leads.
    let mut code: Vec<String> = vec![];
    markup(html, Where::Text, &mut out, &mut code)?;
    if scripts {
        code.reverse();
        let mut steps = 0;
        while let Some(c) = code.pop() {
            steps += 1;
            if steps > 20_000 {
                return None;
            }
            script(&c, &mut out, &mut code)?;
        }
    }
    let order = |w: Where| match w {
        Where::Text => 0,
        Where::Name => 1,
        Where::Style => 2,
        Where::Script => 3,
    };
    out.lines.sort_by_key(|(w, _)| order(*w));
    Some(out.lines)
}

fn markup(html: &str, at: Where, out: &mut Out, code: &mut Vec<String>) -> Option<()> {
    let low = html.to_ascii_lowercase();
    let mut work = Work {
        left: html.len() as i64 * 12 + 65_536,
        attrs: 4 * 1024 * 1024,
    };
    let mut text = String::new();
    let mut i = 0;
    while i < html.len() {
        let Some(open) = low[i..].find('<').map(|x| i + x) else {
            text.push_str(&html[i..]);
            break;
        };
        text.push_str(&html[i..open]);
        let rest = &low[open..];
        if rest.starts_with("<!--") {
            i = rest.find("-->").map_or(html.len(), |e| open + e + 3);
            continue;
        }
        if rest.starts_with("<!") || rest.starts_with("<?") || rest.starts_with("</") {
            let name: String = rest[2..]
                .chars()
                .take_while(char::is_ascii_alphanumeric)
                .collect();
            if !INLINE.contains(&name.as_str()) {
                text.push('\n');
            }
            i = rest.find('>').map_or(html.len(), |e| open + e + 1);
            continue;
        }
        let t = match tag_at(&low, open, 200, &mut work).ok()? {
            At::Tag(t) => t,
            At::TooMany => return None,
            At::Not => {
                text.push('<');
                i = open + 1;
                continue;
            }
        };
        if !INLINE.contains(&t.name) {
            text.push('\n');
        }
        // The same places in the page as it is written, capitals and all.
        let as_is = |v: &str| {
            let from = v.as_ptr() as usize - low.as_ptr() as usize;
            entities(&html[from..from + v.len()])
        };
        let of_meta = t.name != "meta"
            || t.attrs.iter().any(|(k, v)| {
                ["name", "property"].contains(k)
                    && ["description", "title", "og:", "twitter:", "name"]
                        .iter()
                        .any(|w| v.contains(w))
            });
        for (k, v) in &t.attrs {
            // An attribute without a value is a word of the program's, not of the tag's text.
            if v.is_empty() {
                continue;
            }
            let shown = [
                "alt",
                "title",
                "placeholder",
                "label",
                "value",
                "summary",
                "abbr",
            ]
            .contains(k)
                || k.starts_with("aria-")
                    && ![
                        "aria-labelledby",
                        "aria-describedby",
                        "aria-controls",
                        "aria-owns",
                    ]
                    .contains(k)
                || k.starts_with("data-")
                || (t.name == "meta" && *k == "content" && of_meta);
            if shown {
                out.put(Where::Name, &as_is(v));
            } else if *k == "style" {
                styles(&as_is(v), out);
            } else if k.starts_with("on") {
                code.push(as_is(v));
            }
        }
        i = t.end;
        if t.name == "script" || t.name == "style" {
            let close = low[i..]
                .find(&format!("</{}", t.name))
                .map_or(html.len(), |e| i + e);
            if t.name == "style" {
                styles(&html[i..close], out);
            } else {
                code.push(html[i..close].to_string());
            }
            i = close;
        }
    }
    out.put(at, &entities(&text));
    Some(())
}

fn put_char(n: Option<u32>, out: &mut String) {
    match n.and_then(char::from_u32) {
        Some(c) if c.is_control() => out.push(' '),
        // Nothing to see, put between the letters of a word.
        Some('\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}' | '\u{ad}') | None => {}
        Some(c) => out.push(c),
    }
}

fn entities(s: &str) -> String {
    static R: Cell = OnceLock::new();
    let bare: String = s
        .chars()
        .filter(|c| {
            !matches!(
                c,
                '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}' | '\u{ad}'
            )
        })
        .collect();
    let Some(r) = re(
        &R,
        r"&(?:#[xX]([0-9A-Fa-f]{1,8})|#([0-9]{1,8})|([A-Za-z]{2,12}));?",
    ) else {
        return bare;
    };
    let mut s = bare;
    // 「&amp;#89;」.
    for _ in 0..3 {
        if !s.contains('&') {
            break;
        }
        let next = r
            .replace_all(&s, |c: &regex::Captures| {
                let mut o = String::new();
                if let Some(x) = c.get(1) {
                    put_char(u32::from_str_radix(x.as_str(), 16).ok(), &mut o);
                } else if let Some(x) = c.get(2) {
                    put_char(x.as_str().parse().ok(), &mut o);
                } else {
                    o.push_str(match &c[3] {
                        "amp" => "&",
                        "lt" => "<",
                        "gt" => ">",
                        "quot" => "\"",
                        "apos" => "'",
                        "nbsp" | "ensp" | "emsp" | "thinsp" => " ",
                        "shy" | "zwj" | "zwnj" => "",
                        "yen" => "¥",
                        "euro" => "€",
                        "pound" => "£",
                        "dollar" => "$",
                        "percnt" => "%",
                        "rsquo" | "lsquo" => "'",
                        "ldquo" | "rdquo" => "\"",
                        "hellip" => "…",
                        "mdash" | "ndash" => "-",
                        _ => &c[0],
                    });
                }
                o
            })
            .into_owned();
        if next == s {
            break;
        }
        s = next;
    }
    s
}

// ---------------------------------------------------------------- styles

/// Every string of a style sheet, but the names of fonts: 「content:」, and a variable it may take it
/// from.
fn styles(css: &str, out: &mut Out) {
    static C: Cell = OnceLock::new();
    static S: Cell = OnceLock::new();
    static E: Cell = OnceLock::new();
    let (Some(c), Some(s), Some(e)) = (
        re(&C, r"(?s)/\*.*?\*/"),
        re(&S, r#"(?s)"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'"#),
        re(&E, r"(?s)\\([0-9A-Fa-f]{1,6})[ \t\n]?|\\(.)"),
    ) else {
        return;
    };
    let css = c.replace_all(css, "");
    let mut line = String::new();
    let mut last = 0;
    for m in s.captures_iter(&css) {
        let Some(all) = m.get(0) else { continue };
        let before = &css[last..all.start()];
        // 「"De" "al"」 is one word.
        if !before.trim().is_empty() {
            out.put(Where::Style, &std::mem::take(&mut line));
        }
        last = all.end();
        let rule = css[..all.start()]
            .rsplit([';', '{', '}'])
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if rule.starts_with("font") || rule.starts_with("src") || rule.ends_with("url(") {
            continue;
        }
        let t = m.get(1).or(m.get(2)).map_or("", |x| x.as_str());
        line.push_str(&e.replace_all(t, |c: &regex::Captures| {
            let mut o = String::new();
            match (c.get(1), c.get(2)) {
                (Some(x), _) => put_char(u32::from_str_radix(x.as_str(), 16).ok(), &mut o),
                (_, Some(x)) if x.as_str() != "\n" => o.push_str(x.as_str()),
                _ => {}
            }
            o
        }));
    }
    out.put(Where::Style, &line);
}

// ---------------------------------------------------------------- scripts

/// One string of a script and what stands before it.
struct Piece {
    before: String,
    text: String,
}

/// The strings of a script in their order. A template's `${…}` is one string with what is around
/// it when it holds nothing but a string, else 「…」, and the strings in it stand before it.
fn strings(s: &str, deep: usize) -> (Vec<Piece>, String) {
    let c: Vec<char> = s.chars().collect();
    let mut out: Vec<Piece> = vec![];
    let mut gap = String::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let next = c.get(i + 1).copied();
        if ch == '/' && next == Some('/') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else if ch == '/' && next == Some('*') {
            i += 2;
            while i < c.len() && !(c[i] == '*' && c.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i += 2;
        } else if ch == '/' && begins_pattern(&gap) {
            // A pattern: its quotes open nothing. None is longer than this.
            let (mut j, mut class) = (i + 1, false);
            while j < c.len().min(i + 1_000) && c[j] != '\n' && (class || c[j] != '/') {
                match c[j] {
                    '\\' => j += 1,
                    '[' => class = true,
                    ']' => class = false,
                    _ => {}
                }
                j += 1;
            }
            if c.get(j) == Some(&'/') {
                gap.push_str("/re/");
                i = j + 1;
            } else {
                gap.push('/');
                i += 1;
            }
        } else if matches!(ch, '"' | '\'' | '`') {
            let mut t = String::new();
            i += 1;
            while i < c.len() && c[i] != ch {
                if c[i] == '\\' {
                    i = escape(&c, i + 1, &mut t);
                } else if ch == '`' && c[i] == '$' && c.get(i + 1) == Some(&'{') && deep < 6 {
                    let end = closes(&c, i + 2);
                    let inner: String = c[i + 2..end].iter().collect();
                    let (v, tail) = strings(&inner, deep + 1);
                    match v.as_slice() {
                        [one] if one.before.trim().is_empty() && tail.trim().is_empty() => {
                            t.push_str(&one.text);
                        }
                        _ => {
                            t.push('…');
                            out.extend(v.into_iter().map(|p| Piece {
                                before: format!(";{}", p.before),
                                ..p
                            }));
                        }
                    }
                    i = end + 1;
                } else {
                    // A line of a script that ends inside quotes is no string.
                    if c[i] == '\n' && ch != '`' {
                        break;
                    }
                    put_char(
                        Some(c[i] as u32).map(|n| if n == 10 { 32 } else { n }),
                        &mut t,
                    );
                    i += 1;
                }
            }
            i += 1;
            out.push(Piece {
                before: std::mem::take(&mut gap),
                text: t,
            });
        } else {
            gap.push(ch);
            i += 1;
        }
    }
    (out, gap)
}

/// After these a `/` begins a pattern, not a division.
fn begins_pattern(before: &str) -> bool {
    let t = before.trim_end();
    t.is_empty()
        || t.ends_with([
            '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '>',
        ])
        || t.ends_with("return")
        || t.ends_with("typeof")
}

/// Where the `}` is that ends what began at `from`, strings in it passed over.
fn closes(c: &[char], from: usize) -> usize {
    let (mut deep, mut i, mut quote) = (0usize, from, None::<char>);
    while i < c.len() {
        match (quote, c[i]) {
            (Some(_), '\\') => i += 1,
            (Some(q), x) if x == q => quote = None,
            (Some(_), _) => {}
            (None, x @ ('"' | '\'' | '`')) => quote = Some(x),
            (None, '{') => deep += 1,
            (None, '}') if deep == 0 => return i,
            (None, '}') => deep -= 1,
            _ => {}
        }
        i += 1;
    }
    c.len()
}

/// Reads an escape after its `\`; where it ends.
fn escape(c: &[char], i: usize, out: &mut String) -> usize {
    let number = |from: usize, n: usize, radix: u32| {
        let t: String = c.iter().skip(from).take(n).collect();
        (t.chars().count() == n)
            .then(|| u32::from_str_radix(&t, radix).ok())
            .flatten()
    };
    match c.get(i) {
        Some('n' | 'r' | 't' | 'v' | 'f' | 'b') => out.push(' '),
        Some('\n') | None => {}
        Some('x') => {
            put_char(number(i + 1, 2, 16), out);
            return i + 3;
        }
        Some('u') if c.get(i + 1) == Some(&'{') => {
            let end = (i + 2..c.len()).find(|j| c[*j] == '}').unwrap_or(c.len());
            put_char(number(i + 2, end - i - 2, 16), out);
            return end + 1;
        }
        Some('u') => {
            let first = number(i + 1, 4, 16);
            // Two that make one.
            if let Some(h @ 0xd800..=0xdbff) = first
                && let Some(l @ 0xdc00..=0xdfff) = number(i + 7, 4, 16)
            {
                put_char(Some(0x1_0000 + ((h - 0xd800) << 10) + (l - 0xdc00)), out);
                return i + 11;
            }
            put_char(first, out);
            return i + 5;
        }
        Some(x) => out.push(*x),
    }
    i + 1
}

fn script(code: &str, out: &mut Out, more: &mut Vec<String>) -> Option<()> {
    static PLUS: Cell = OnceLock::new();
    static AROUND: Cell = OnceLock::new();
    static JOIN: Cell = OnceLock::new();
    let plus = re(&PLUS, r"^\s*\)?\s*(?:\+=?|\.\s*concat\s*\()\s*\(?\s*$")?;
    // `'You have ' + n + ' points'`.
    let around = re(&AROUND, r"^\s*\+[^;{}=]{1,120}\+\s*\(?\s*$")?;
    let join = re(&JOIN, r"^\s*,?\s*\]\s*\.\s*join\s*\(\s*$")?;
    let (v, _) = strings(code, 0);
    let mut line = String::new();
    // A list of strings, one by one.
    let mut list: Vec<&str> = vec![];
    for p in &v {
        let listed = p.before.trim() == ",";
        if join.is_match(&p.before) {
            // `['De','al'].join('')`: this one is what goes between.
            say(&list.join(&p.text), out, more);
            list.clear();
            say(&std::mem::take(&mut line), out, more);
            continue;
        }
        if !listed {
            letters(&list, out, more);
            list.clear();
        }
        list.push(&p.text);
        if plus.is_match(&p.before) {
            line.push_str(&p.text);
        } else if around.is_match(&p.before) {
            line.push('…');
            line.push_str(&p.text);
        } else {
            say(&std::mem::take(&mut line), out, more);
            line.clone_from(&p.text);
        }
    }
    letters(&list, out, more);
    say(&line, out, more);
    numbers(code, out);
    Some(())
}

/// Letters of a word in a list, put down one after the other.
fn letters(list: &[&str], out: &mut Out, more: &mut Vec<String>) {
    if list.len() > 2 && list.iter().all(|x| x.chars().count() <= 3) {
        say(&list.concat(), out, more);
    }
}

/// `[68, 101, 97, 108].map(c => String.fromCharCode(c))`: the letters the numbers are.
fn numbers(code: &str, out: &mut Out) {
    static R: Cell = OnceLock::new();
    if !code.contains("fromCharCode") && !code.contains("fromCodePoint") {
        return;
    }
    let Some(r) = re(
        &R,
        r"(?:(?:0x[0-9A-Fa-f]{2,5}|\d{2,6})\s*,\s*){3,}(?:0x[0-9A-Fa-f]{2,5}|\d{2,6})",
    ) else {
        return;
    };
    for m in r.find_iter(code) {
        let mut t = String::new();
        for n in m.as_str().split(',') {
            let n = n.trim();
            put_char(
                n.strip_prefix("0x")
                    .map_or_else(|| n.parse().ok(), |h| u32::from_str_radix(h, 16).ok()),
                &mut t,
            );
        }
        out.put(Where::Script, &t);
    }
}

/// A string of a script that may come up: one with markup in it is read as markup.
fn say(s: &str, out: &mut Out, more: &mut Vec<String>) {
    static TAG: Cell = OnceLock::new();
    if re(&TAG, r"</?[A-Za-z][^<>]*>?").is_some_and(|r| r.is_match(s)) {
        // Too tangled: as it is.
        if markup(s, Where::Script, out, more).is_none() {
            out.put(Where::Script, s);
        }
    } else if !of_the_code(s) {
        out.put(Where::Script, &entities(s));
    }
}

/// A string only the program reads: a colour, a size, a selector, a font, an event. Any word that
/// might as well be shown is kept.
fn of_the_code(s: &str) -> bool {
    static R: Cell = OnceLock::new();
    const KNOWN: [&str; 96] = [
        "2d",
        "webgl",
        "use strict",
        "click",
        "dblclick",
        "input",
        "change",
        "load",
        "resize",
        "scroll",
        "keydown",
        "keyup",
        "keypress",
        "mousedown",
        "mouseup",
        "mousemove",
        "mouseover",
        "mouseout",
        "mouseenter",
        "mouseleave",
        "touchstart",
        "touchend",
        "touchmove",
        "touchcancel",
        "pointerdown",
        "pointerup",
        "pointermove",
        "pointercancel",
        "pointerleave",
        "contextmenu",
        "visibilitychange",
        "orientationchange",
        "animationend",
        "transitionend",
        "DOMContentLoaded",
        "beforeunload",
        "div",
        "span",
        "p",
        "button",
        "canvas",
        "svg",
        "img",
        "ul",
        "li",
        "ol",
        "br",
        "h1",
        "h2",
        "h3",
        "section",
        "circle",
        "rect",
        "path",
        "line",
        "g",
        "text",
        "ellipse",
        "polygon",
        "none",
        "block",
        "inline",
        "flex",
        "grid",
        "hidden",
        "visible",
        "absolute",
        "relative",
        "fixed",
        "center",
        "middle",
        "top",
        "bottom",
        "round",
        "butt",
        "sine",
        "square",
        "triangle",
        "sawtooth",
        "transparent",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Enter",
        "Escape",
        "Space",
        "Tab",
        "KeyA",
        "KeyD",
        "KeyS",
        "KeyW",
        "aria-label",
        "aria-live",
        "aria-pressed",
        "disabled",
    ];
    let t = s.trim();
    KNOWN.contains(&t)
        || re(&R, r"(?x)^(?:\#[0-9A-Fa-f]{3,8}|[\d.\s-]+(?:px|r?em|vh|vw|vmin|vmax|%|m?s|deg|fr|pt)?
            |(?:rgba?|hsla?|translate\w*|rotate\w*|scale\w*|url|linear-gradient|radial-gradient|calc|cubic-bezier|var)\(.*
            |(?:(?:bold|italic|normal|\d{3})\ )*[\d.]*(?:px|r?em)\ .*(?:sans-serif|serif|monospace|system-ui|cursive)
            |data:[a-z]+/.*|https?:/*|[MmLlHhVvCcSsQqTtAaZz]\s*-?[\d.]+[\d\s.,MmLlHhVvCcSsQqTtAaZz-]*)$")
            .is_some_and(|r| r.is_match(t))
}
