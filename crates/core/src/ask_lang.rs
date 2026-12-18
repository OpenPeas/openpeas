//! In which language a matter's words are written: what
//! the prompts of both sides say about it, and the meaning kept beside what went out in a language
//! its owner does not read (`self.ask.gloss`).
//!
//! - What I read (questions before writing, why something does not match, notes of a check): the
//!   language of my sentence when it can be told, else [`words::owner`].
//! - The card and what I send myself: the language I wrote in, never translated.
//! - What my clone or my window writes to the other side: [`words::reads`], theirs; beside it, for
//!   me, what it means in mine when the two differ.

use crate::clone::words::{self, Lang};
use crate::people::db::PeopleDb;
use serde_json::{Value, json};

/// No guessing what someone is.
pub const NO_GENDER: &str = "Refer to people by name. In English don't guess he / she: use the name or they; in other languages don't guess anyone's gender either.";

/// A prompt whose words are all for the owner, or for a card in their language.
pub fn all_in(l: Lang) -> String {
    format!(
        "\nLanguage: write every word in the JSON that a person reads in {}, and never mix two languages in one sentence. Quoted words, names, file names and commands stay exactly as they are, untranslated. Keys and the fixed English words (must, nice, kind, verdict and the like) stay as they are. {NO_GENDER}",
        l.name()
    )
}

/// A prompt that writes some words for the owner and some for the other side. `theirs`, `mine`:
/// which keys; `meaning`: the keys that say in the owner's language what the others mean, asked for
/// only when the two languages differ.
pub fn both(owner: Lang, them: Lang, mine: &str, theirs: &str, meaning: &str) -> String {
    let for_me = if mine.is_empty() {
        String::new()
    } else {
        format!("; {mine} is for the owner: write it in {}", owner.name())
    };
    let mut s = format!(
        "\nLanguage: {theirs} is for the other side: write it in {}{for_me}. Never mix two languages in one sentence. Quoted words, names, file names and commands stay exactly as they are, untranslated. Keys and the fixed English words stay as they are. {NO_GENDER}",
        them.name()
    );
    if owner != them && !meaning.is_empty() {
        s.push_str(&format!(
            " The owner can't read {}, so also give {meaning}: the same meaning written in {}, nothing added and nothing left out.",
            them.name(),
            owner.name()
        ));
    }
    s
}

/// The most meanings kept for one matter.
const KEPT: usize = 80;

fn key(ask_id: &str) -> String {
    format!("ask_gloss:{ask_id}")
}

/// What I know of what went out about a matter: `[{text, mine}]`.
pub fn all(db: &PeopleDb, ask_id: &str) -> Vec<Value> {
    db.kv(&key(ask_id))
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
}

/// Keeps what some words written for the other side mean, in the owner's language. Gives the
/// `self.ask.gloss` for my other devices when there is something new; the whole list each time, so
/// that the last one is enough.
pub fn keep(
    db: &PeopleDb,
    ask_id: &str,
    new: &[(String, String)],
) -> Result<Option<Value>, String> {
    let mut list = all(db, ask_id);
    let before = list.clone();
    for (text, mine) in new {
        let (text, mine) = (text.trim(), mine.trim());
        if text.is_empty() || mine.is_empty() || text == mine {
            continue;
        }
        list.retain(|x| x["text"] != text);
        list.push(json!({ "text": text, "mine": mine }));
    }
    if list.len() > KEPT {
        list.drain(..list.len() - KEPT);
    }
    if list == before {
        return Ok(None);
    }
    db.set_kv(&key(ask_id), &json!(list))?;
    Ok(Some(
        json!({ "type": "self.ask.gloss", "ask_id": ask_id, "gloss": list }),
    ))
}

/// What some words of mine mean in my language; none: they are in it, or it is not known.
pub fn mine(db: &PeopleDb, ask_id: &str, text: &str) -> Option<String> {
    let list = all(db, ask_id);
    let one = |t: &str| {
        let t = t.trim();
        let x = list.iter().rev().find(|x| x["text"] == t)?;
        x["mine"].as_str().map(String::from)
    };
    // Several questions put together, one on a line.
    one(text).or_else(|| {
        let each: Vec<String> = text.lines().map(&one).collect::<Option<_>>()?;
        Some(each.join("\n"))
    })
}

/// Both languages of a matter with someone: the owner's and the one they read.
pub fn pair(db: &PeopleDb, peer: &str) -> (Lang, Lang) {
    (words::owner(db), words::reads(db, peer))
}
