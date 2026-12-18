//! Everything the clone says in fixed words, in the six languages: to the other person in theirs, to
//! its person in theirs. A sentence is looked up by its key, its English, so the code says what it
//! says ([`super::i18n`] has the tables); `tests/clone_lang` sees to it that none is missing.
//!
//! Whose language: the one they wrote in this time, when that can be told ([`written`]); else (an
//! emoji, a number, an address) a web visitor's is the page's (`web.lang` of what they said), a
//! contact's their phone's (`lang` of what they said, of their `contact.hello`), else what they wrote
//! in before, else the person's own. What the model writes is in the very same. The person's is the
//! Mac's (`lang` of the interview and of the settings page).
//! What the model writes is in the language they speak at that moment ([`super::talk::system`]).

use crate::people::db::{Message, PeopleDb};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::OnceLock;

/// One of the six.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    /// English.
    En,
    /// Chinese.
    #[default]
    Zh,
    /// Japanese.
    Ja,
    /// Korean.
    Ko,
    /// French.
    Fr,
    /// Spanish.
    Es,
}

/// All of them, in the order of the table.
pub const LANGS: [Lang; 6] = [Lang::En, Lang::Zh, Lang::Ja, Lang::Ko, Lang::Fr, Lang::Es];

impl Lang {
    /// Of a tag (`zh-CN`, `zh-Hans`, `en-US`); none: not one of the six.
    pub fn of(tag: &str) -> Option<Lang> {
        let t = tag.trim().to_lowercase();
        let first = t.split(['-', '_']).next().unwrap_or("");
        Some(match first {
            "zh" => Lang::Zh,
            "en" => Lang::En,
            "ja" => Lang::Ja,
            "ko" => Lang::Ko,
            "fr" => Lang::Fr,
            "es" => Lang::Es,
            _ => return None,
        })
    }
    /// As the server and the phones write it.
    pub fn tag(self) -> &'static str {
        ["en", "zh-CN", "ja", "ko", "fr", "es"][self as usize]
    }
    /// As the model is told it.
    pub fn name(self) -> &'static str {
        [
            "English",
            "Simplified Chinese",
            "Japanese",
            "Korean",
            "French",
            "Spanish",
        ][self as usize]
    }
    /// What it is called in another one.
    pub fn called(self, in_: Lang) -> String {
        let en = [
            "English",
            "Simplified Chinese",
            "Japanese",
            "Korean",
            "French",
            "Spanish",
        ][self as usize];
        plain(in_, en)
    }
    /// How many letters take the room of `n` Chinese ones.
    pub fn room(self, n: usize) -> usize {
        match self {
            Lang::Zh | Lang::Ja | Lang::Ko => n,
            _ => n * 5 / 2,
        }
    }
    /// Between the things of a list.
    pub fn and(self) -> &'static str {
        match self {
            Lang::Zh | Lang::Ja => "、",
            _ => ", ",
        }
    }
    /// After what a line is about.
    pub fn colon(self) -> &'static str {
        match self {
            Lang::Zh | Lang::Ja => "：",
            Lang::Fr => " : ",
            _ => ": ",
        }
    }
    /// Between sentences put in one line.
    pub fn semi(self) -> &'static str {
        match self {
            Lang::Zh | Lang::Ja => "；",
            Lang::Fr => " ; ",
            _ => "; ",
        }
    }
    /// After a sentence, another following it.
    pub fn stop(self) -> &'static str {
        match self {
            Lang::Zh | Lang::Ja => "。",
            _ => ". ",
        }
    }
}

/// Small words that tell French, Spanish and English.
const FR: [&str; 46] = [
    "je", "vous", "bonjour", "est", "une", "des", "les", "pour", "pas", "merci", "combien", "avec",
    "dans", "votre", "salut", "oui", "c", "ça", "êtes", "sur", "qui", "quel", "quelle", "bonsoir",
    "comment", "où", "quand", "pourquoi", "suis", "avez", "voulez", "c'est", "un", "le", "la",
    "et", "en", "du", "au", "mais", "cher", "gratuit", "s'il", "plaît", "besoin", "voudrais",
];
const ES: [&str; 46] = [
    "hola", "gracias", "es", "una", "el", "los", "las", "para", "por", "cuánto", "cuanto", "qué",
    "con", "usted", "tu", "sí", "buenos", "días", "cómo", "está", "puedes", "y", "cuál", "buenas",
    "tardes", "noches", "dónde", "cuándo", "quiero", "necesito", "tiene", "tienes", "puede",
    "favor", "de", "un", "la", "en", "que", "no", "pero", "muy", "gratis", "quisiera", "hacer",
    "precio",
];
const EN: [&str; 67] = [
    "the", "is", "you", "i", "a", "to", "and", "for", "what", "how", "do", "can", "hi", "hello",
    "of", "my", "are", "it", "in", "your", "me", "please", "thanks", "we", "was", "were", "does",
    "did", "don't", "with", "this", "that", "have", "has", "would", "could", "should", "there",
    "who", "when", "where", "why", "which", "about", "need", "want", "make", "yes", "thank",
    "good", "just", "not", "be", "on", "at", "if", "so", "but", "much", "many", "any", "will",
    "help", "know", "like", "work", "free",
];

/// How many of them are in a text (low letters).
fn telling(low: &str) -> usize {
    low.split(|c: char| !c.is_alphabetic() && c != '\'')
        .filter(|w| FR.contains(w) || ES.contains(w) || EN.contains(w))
        .count()
}

/// What a text is written in, when that can be told: a few words, not a name alone.
pub fn guess(s: &str) -> Option<Lang> {
    let n = |f: &dyn Fn(char) -> bool| s.chars().filter(|c| f(*c)).count();
    let kana = n(&|c| ('\u{3040}'..='\u{30ff}').contains(&c));
    let hangul = n(&|c| ('\u{ac00}'..='\u{d7af}').contains(&c));
    let han = n(&|c| ('\u{3400}'..='\u{9fff}').contains(&c));
    let latin = n(&|c| c.is_alphabetic() && (c as u32) < 0x250);
    let low = s.to_lowercase();
    let words: Vec<&str> = low
        .split(|c: char| !c.is_alphabetic() || (c as u32) > 0x24f)
        .filter(|w| !w.is_empty())
        .collect();
    let east = kana + hangul + han;
    // A product's name or a path in a Chinese sentence does not make it English.
    if east > 0 && east >= words.len() {
        return Some(if kana * 6 >= han.max(1) && kana > 0 {
            Lang::Ja
        } else if hangul > han {
            Lang::Ko
        } else {
            Lang::Zh
        });
    }
    if latin < 2 {
        return None;
    }
    let many = |list: &[&str]| words.iter().filter(|w| list.contains(w)).count();
    let (fr, es, en) = (many(&FR), many(&ES), many(&EN));
    Some(if fr > en && fr >= es {
        Lang::Fr
    } else if es > en {
        Lang::Es
    } else {
        Lang::En
    })
}

/// What someone wrote just now is in, when it says so: 「👍」, 「2:30」, 「ok」, a name, an address do
/// not.
pub fn written(s: &str) -> Option<Lang> {
    static R: OnceLock<Option<regex::Regex>> = OnceLock::new();
    let r = R.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\b(?:https?://|www\.)\S+|\S+@\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:/\S*)?\b|\b(?:ok|okay|hi|hey|hello|bye|lol|haha|wow|no|app|pdf|iphone|android)\b",
        )
        .ok()
    });
    let s = r.as_ref()?.replace_all(s, " ");
    let l = guess(&s)?;
    if [Lang::Zh, Lang::Ja, Lang::Ko].contains(&l) {
        return Some(l);
    }
    // Letters alone: a word of the language, or enough of them in plain English.
    let low = s.to_lowercase();
    let words = low
        .split(|c: char| !c.is_alphabetic() && c != '\'')
        .filter(|w| !w.is_empty())
        .count();
    let known = telling(&low) > 0;
    (known || (words > 2 && super::net::known_tongue(&s))).then_some(l)
}

/// The person's own language (kv).
const MINE: &str = "clone_lang";

/// The Mac said which one it is in.
pub fn mine_is(db: &PeopleDb, tag: &str) -> Result<bool, String> {
    let Some(l) = Lang::of(tag) else {
        return Ok(false);
    };
    let v = json!(l.tag());
    if db.kv(MINE) == Some(v.clone()) {
        return Ok(false);
    }
    db.set_kv(MINE, &v)?;
    Ok(true)
}

/// The language the clone writes to its person in.
pub fn mine(db: &PeopleDb) -> Lang {
    db.kv(MINE)
        .and_then(|v| Lang::of(v.as_str()?))
        .or_else(|| {
            let p = super::profile::Profile::load(db);
            let all: Vec<&str> = p.lines.iter().map(|l| l.text.as_str()).collect();
            guess(&all.join("\n"))
        })
        .unwrap_or_default()
}

fn hello_key(peer: &str) -> String {
    format!("clone_lang|{peer}")
}

/// A contact's `contact.hello` said which language their phone is in.
pub fn heard(db: &PeopleDb, peer: &str, tag: &Value) -> Result<(), String> {
    match tag.as_str().and_then(Lang::of) {
        Some(l) => db.set_kv(&hello_key(peer), &json!(l.tag())),
        None => Ok(()),
    }
}

/// Which language my phone is in (kv).
const PHONE: &str = "phone_lang";

/// My phone said which language it is in (`lang` of an `ask.run`, of what I said to someone).
pub fn phone_is(db: &PeopleDb, tag: &Value) {
    if let Some(l) = tag.as_str().and_then(Lang::of)
        && db.kv(PHONE) != Some(json!(l.tag()))
        && let Err(e) = db.set_kv(PHONE, &json!(l.tag()))
    {
        eprintln!("words: the phone's language not kept: {e}");
    }
}

/// The language the owner reads a matter's cards and notices in: their phone's (they are shown
/// there), else the Mac's, else as [`mine`].
pub fn owner(db: &PeopleDb) -> Lang {
    owner_known(db).unwrap_or_else(|| mine(db))
}

/// The same when it was told, by the phone or the Mac; none: only guessed at. What others are told
/// I read is never a guess.
pub fn owner_known(db: &PeopleDb) -> Option<Lang> {
    [PHONE, MINE]
        .iter()
        .find_map(|k| db.kv(k).and_then(|v| Lang::of(v.as_str()?)))
}

/// The language of what goes into a window of the owner's: the Mac's, else their phone's.
pub fn window(db: &PeopleDb) -> Lang {
    db.kv(MINE)
        .and_then(|v| Lang::of(v.as_str()?))
        .unwrap_or_else(|| owner(db))
}

/// What is written from a sentence of the owner's (a matter's card, the questions before it): the
/// sentence's language when it can be told, else the one they read.
pub fn said_in(db: &PeopleDb, said: &str) -> Lang {
    written(said).unwrap_or_else(|| owner(db))
}

/// The language someone reads what my side writes about a matter in: the one their CouchShip (or
/// their page) is in; not known, what they wrote; else mine. Not [`theirs`]: what they happened to
/// write last in the chat does not change it.
pub fn reads(db: &PeopleDb, peer: &str) -> Lang {
    if let Some(l) = db
        .kv(&hello_key(peer))
        .and_then(|v| Lang::of(v.as_str()?))
        .filter(|_| !peer.starts_with("web:"))
    {
        return l;
    }
    let said: Vec<Value> = db
        .conversation(peer)
        .into_iter()
        .rev()
        .filter(|m| m.dir == "in")
        .filter_map(|m| m.plain)
        .take(20)
        .collect();
    let tag = |p: &Value| {
        [&p["web"]["lang"], &p["lang"]]
            .into_iter()
            .find_map(|t| t.as_str().and_then(Lang::of))
    };
    said.iter()
        .find_map(tag)
        .or_else(|| {
            said.iter().find_map(|p| {
                ["text", "origin_said", "want", "title"]
                    .iter()
                    .find_map(|k| written(p[*k].as_str()?))
            })
        })
        .unwrap_or_else(|| owner(db))
}

/// Whether a text is surely not in a language: written for someone who reads `l`, it has to be
/// written again. A name, a command, a path or a quoted button does not make it another language.
pub fn not_in(l: Lang, s: &str) -> bool {
    let n = |f: &dyn Fn(char) -> bool| s.chars().filter(|c| f(*c)).count();
    let kana = n(&|c| ('\u{3040}'..='\u{30ff}').contains(&c));
    let hangul = n(&|c| ('\u{ac00}'..='\u{d7af}').contains(&c));
    let han = n(&|c| ('\u{3400}'..='\u{9fff}').contains(&c));
    let east = kana + hangul + han;
    let low = s.to_lowercase();
    let words: Vec<&str> = low
        .split(|c: char| !c.is_alphabetic() || (c as u32) > 0x24f)
        .filter(|w| !w.is_empty())
        .collect();
    let many = |list: &[&str]| words.iter().filter(|w| list.contains(w)).count();
    let (fr, es, en) = (many(&FR), many(&ES), many(&EN));
    // A sentence in Latin letters, not a command or its output.
    let latin = fr.max(es).max(en);
    let latin = latin > 3 || (latin > 1 && words.len() > 3);
    match l {
        Lang::Zh => kana > 1 || hangul > han || (han == 0 && latin),
        Lang::Ja => hangul > kana + han || (kana == 0 && (han > 7 || (han == 0 && latin))),
        Lang::Ko => hangul == 0 && (kana + han > 3 || latin),
        // Two characters weigh as a word.
        _ if east > 1 && east > words.len() * 2 => true,
        Lang::En => fr.max(es) > 3 && fr.max(es) > en * 2,
        Lang::Fr => es.max(en) > 3 && es.max(en) > fr * 2,
        Lang::Es => fr.max(en) > 3 && fr.max(en) > es * 2,
    }
}

/// Whether it has a letter of the East in it (Chinese, Japanese, Korean).
pub fn eastern(s: &str) -> bool {
    s.chars()
        .any(|c| matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}'))
}

/// The language of the other person in a conversation (see the top of this file).
pub fn theirs(db: &PeopleDb, peer: &str) -> Lang {
    let all = db.conversation(peer);
    // What they said this time: the last of it, and what was answered together with it.
    let turn = |m: &Message| -> Option<i64> {
        db.with_conn(|c| {
            c.query_row(
                "SELECT at_ms FROM clone_turns WHERE from_account = ?1 AND msg_id = ?2",
                rusqlite::params![m.from_account, m.msg_id],
                |r| r.get(0),
            )
            .ok()
        })
    };
    let mut now: Vec<&Message> = vec![];
    for m in all.iter().rev() {
        if m.dir != "in" || m.by.as_deref() != Some("human") {
            if now.is_empty() {
                continue;
            }
            break;
        }
        if now.first().is_some_and(|l| turn(l) != turn(m)) {
            break;
        }
        now.push(m);
    }
    this_time(db, peer, &now)
}

/// The same for the sentences being answered now.
pub fn this_time(db: &PeopleDb, peer: &str, now: &[&Message]) -> Lang {
    let t: Vec<&str> = now
        .iter()
        .filter_map(|m| m.plain.as_ref()?["text"].as_str())
        .collect();
    if let Some(l) = written(&t.join("\n")) {
        return l;
    }
    let all = db.conversation(peer);
    let said: Vec<Value> = all
        .into_iter()
        .rev()
        .filter(|m| m.dir == "in" && m.by.as_deref() == Some("human"))
        .filter_map(|m| m.plain)
        .take(20)
        .collect();
    let tagged = said.iter().find_map(|p| {
        [&p["web"]["lang"], &p["lang"]]
            .into_iter()
            .find_map(|t| t.as_str().and_then(Lang::of))
    });
    tagged
        .or_else(|| db.kv(&hello_key(peer)).and_then(|v| Lang::of(v.as_str()?)))
        .or_else(|| {
            let t: Vec<&str> = said.iter().filter_map(|p| p["text"].as_str()).collect();
            guess(&t.join("\n"))
        })
        .unwrap_or_else(|| mine(db))
}

/// A sentence in a language, by its key (its English; the Chinese of older versions works too).
pub fn plain(l: Lang, key: &str) -> String {
    t(l, key, &[])
}

/// Whether what was kept or said is this sentence, by its key in any form (English, or the Chinese key
/// of older versions).
pub fn is(said: &str, key: &str) -> bool {
    match (row(said), row(key)) {
        (Some(a), Some(b)) => std::ptr::eq(a, b),
        _ => said == key,
    }
}

/// A sentence's cell in a language: the English one without the note after `|` of its key.
pub fn cell(r: &'static [&'static str; 6], l: Lang) -> &'static str {
    let s = r[l as usize];
    match l {
        Lang::En => s.split('|').next().unwrap_or(s),
        _ => s,
    }
}

/// The name a sentence is kept and sent by, from its key. Until every device reads English keys
/// (they do from this version on, see [`row`]), what is kept in the database and sent to other
/// devices stays the name older versions know: the Chinese cell. A key not in the table is itself.
pub fn k(key: &str) -> &'static str {
    match row(key) {
        Some(r) => r[Lang::Zh as usize],
        None => {
            debug_assert!(false, "not in the table: {key}");
            Box::leak(key.to_string().into_boxed_str())
        }
    }
}

/// The same with what goes into it: `{name}` by `("name", …)`. What goes in is put in as it is, braces
/// and all.
pub fn t(l: Lang, key: &str, with: &[(&str, &str)]) -> String {
    let s = row(key).map_or(key, |r| cell(r, l));
    debug_assert!(row(key).is_some(), "not in the table: {key}");
    let mut out = String::with_capacity(s.len() + 16);
    let mut rest = s;
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.find('}').map_or(rest.len(), |e| e + 1);
        let key = rest[..end].trim_matches(['{', '}']);
        match with.iter().find(|(k, _)| *k == key) {
            Some((_, v)) => out.push_str(v),
            None => out.push_str(&rest[..end]),
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// A line of the activity log: which sentence it is and what goes into it, so that it is read in the
/// language the person has now, not the one it was written in.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    /// `{key, with: {name: value}}`, as kept.
    pub say: Value,
    /// In the language it was written in.
    pub text: String,
}

impl From<&Line> for String {
    fn from(l: &Line) -> String {
        l.text.clone()
    }
}

/// [`t`], kept as a [`Line`]. `why` is a sentence of ours too, given by its key: it is said in the
/// same language as the rest. All else is names and people's own words, left as they are.
pub fn line(l: Lang, key: &str, with: &[(&str, &str)]) -> Line {
    let say = json!({
        "key": k(key),
        "with": with.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>(),
    });
    let text = said(l, &say).unwrap_or_else(|| key.into());
    Line { say, text }
}

/// A [`Line`] as kept, in a language; none: no sentence of this table (a newer one's).
pub fn said(l: Lang, say: &Value) -> Option<String> {
    let key = say["key"].as_str().filter(|k| row(k).is_some())?;
    let with: Vec<(&str, String)> = say["with"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(k, v)| {
            let v = v.as_str().unwrap_or("");
            let v = if k == "why" && row(v).is_some() {
                plain(l, v)
            } else {
                v.into()
            };
            (k.as_str(), v)
        })
        .collect();
    let with: Vec<(&str, &str)> = with.iter().map(|(k, v)| (*k, v.as_str())).collect();
    Some(t(l, key, &with))
}

/// An answer's `card_text` in the person's language, when it is one of ours.
pub fn told(l: Lang, mut v: Value) -> Value {
    if let Some(c) = v["card_text"].as_str().filter(|c| row(c).is_some()) {
        v["card_text"] = json!(plain(l, c));
    }
    v
}

/// What someone said, word for word or nearly, is this sentence in any of the languages.
pub fn says(key: &str, said: &str) -> bool {
    let bare = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    let said = bare(said);
    !said.is_empty() && row(key).is_some_and(|r| LANGS.iter().any(|l| bare(cell(r, *l)) == said))
}

/// Whether a sentence is one of CouchShip's own, word for word, with at most the person's name in it.
pub fn is_ours(l: Lang, said: &str, owner: &str) -> bool {
    let s = said.trim();
    WORDS.iter().any(|r| {
        let x = cell(r, l).trim();
        x == s || (x.contains("{owner}") && x.replace("{owner}", owner) == s)
    })
}

/// The six of a sentence: the clone's ([`WORDS`]) or one about a matter entrusted
/// ([`super::words_ask::ASK`]), one table; by its key (the English cell) or by the Chinese one, the
/// key older versions kept and sent.
pub fn row(key: &str) -> Option<&'static [&'static str; 6]> {
    type Row = &'static [&'static str; 6];
    static BY: OnceLock<HashMap<&'static str, Row>> = OnceLock::new();
    let by = BY.get_or_init(|| {
        let all = || WORDS.iter().chain(super::words_ask::ASK);
        let mut by: HashMap<&'static str, Row> = all().map(|r| (r[Lang::Zh as usize], r)).collect();
        by.extend(all().map(|r| (r[Lang::En as usize], r)));
        by
    });
    by.get(key).copied()
}

pub use super::i18n::words::WORDS;
