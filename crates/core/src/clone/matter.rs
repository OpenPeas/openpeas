//! "Set up a matter" (architecture 10.3a): the clone asked until it was
//! clear and wrote it up; the person it is for hands it over — a contact's phone sends it as an
//! `ask.brief` with the card's number, the web's server sends a visitor's. From there it is a
//! matter like any other ([`crate::ask_take`]): read, accepted by me, done, checked and delivered
//! there, nothing of that is made anew here. What is added: a card handed over as it was written is
//! clear already and is not asked about again, and a visitor is told whether I take it. Everyone's
//! card is their own matter, however alike two of them are.

use super::cards::{self, Made};
use crate::ask::{self, AskRow, State};
use crate::people::db::PeopleDb;
use serde_json::{Value, json};

/// The number of the card a matter was handed over from.
fn card_id(row: &AskRow) -> Option<&str> {
    let f = &row.folded.fields;
    let web = f.get("web").and_then(|w| w["card_id"].as_str());
    if row.peer.starts_with("web:") {
        web
    } else {
        f.get("card_id").and_then(Value::as_str)
    }
}

/// The card a matter is of, when it is the one matter that card became: the first that came with
/// its number. Another with the same number is a matter like any other.
fn card_of(db: &PeopleDb, row: &AskRow) -> Option<Made> {
    let id = card_id(row)?;
    let made = cards::get(db, &row.peer, id).filter(|m| m.kind == "ask_card")?;
    if let Some(a) = &made.ask_id {
        return (*a == row.ask_id).then_some(made);
    }
    let came = |r: &AskRow| {
        let at = r.folded.versions.first().map_or(i64::MAX, |v| v.at_ms);
        (at, r.ask_id.clone())
    };
    let first = ask::list(db, Some(&row.peer))
        .into_iter()
        .filter(|r| r.role == "taker" && card_id(r) == Some(id))
        .min_by_key(came)?;
    (first.ask_id == row.ask_id && cards::bind(db, id, &row.ask_id) == Ok(true)).then_some(made)
}

/// The one line of the card a matter is, word for word as my clone wrote it for this very person
/// and nothing beside it; `None` when it is not one, or anything is added or changed (a note, a
/// file, "know first", a sentence said with it): it is read and asked about like any other then.
pub fn agreed(db: &PeopleDb, row: &AskRow) -> Option<String> {
    if row.role != "taker" || row.folded.version != 1 {
        return None;
    }
    let c = card_of(db, row)?.json;
    let f = &row.folded;
    let items: Vec<Value> = c["items"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(i, t)| json!({ "item_id": format!("it_{}", i + 1), "text": t, "level": "must" }))
        .collect();
    let web = row.peer.strip_prefix("web:");
    let fields = f.fields.iter().all(|(k, v)| match k.as_str() {
        "title" => *v == c["title"],
        "one_line" | "want" => *v == c["one_line"],
        "decider" => v == "sender",
        "card_id" => web.is_none() && *v == c["card_id"],
        "web" => web.is_some_and(|t| *v == json!({ "thread_id": t, "card_id": c["card_id"] })),
        "origin_said" => said_here(db, row, v, &c),
        _ => false,
    });
    let whole = ["title", "one_line", "want"]
        .iter()
        .all(|k| f.fields.contains_key(*k));
    // Nothing came with it: what they said to it is to be read.
    let alone = db
        .about(&row.peer, &row.ask_id)
        .iter()
        .filter(|m| m.dir == "in")
        .count()
        == 1;
    (fields && whole && alone && f.items == items)
        .then(|| c["one_line"].as_str().unwrap_or("").to_string())
}

/// "His exact words" is not on the card: a contact's phone writes the one line there. The web's server
/// puts together what the visitor said in this conversation; each line has to be one the clone was
/// told there.
fn said_here(db: &PeopleDb, row: &AskRow, v: &Value, card: &Value) -> bool {
    if *v == card["one_line"] {
        return true;
    }
    if !row.peer.starts_with("web:") {
        return false;
    }
    let told: Vec<String> = db
        .conversation(&row.peer)
        .iter()
        .filter(|m| m.r#type.as_deref() == Some("chat.say") && m.by.as_deref() == Some("human"))
        .filter_map(|m| Some(m.plain.as_ref()?["text"].as_str()?.to_string()))
        .collect();
    v.as_str().is_some_and(|s| {
        s.lines()
            .filter(|l| !l.trim().is_empty())
            .all(|l| told.iter().any(|t| t.lines().any(|x| x.trim() == l.trim())))
    })
}

/// What became of a card since.
#[derive(Debug, Clone, PartialEq)]
pub struct News {
    /// The card.
    pub card: Made,
    /// When it was handed over.
    pub at_ms: i64,
    /// `handed`, `accepted`, `declined`.
    pub state: &'static str,
    /// What I said with it.
    pub note: String,
}

/// The cards whose matter moved on and nobody was told: handed over first, then accepted or not.
pub fn news(db: &PeopleDb) -> Vec<News> {
    let mut out = vec![];
    let rows = cards::unsettled(db)
        .into_iter()
        .flat_map(|p| ask::list(db, Some(&p)));
    for row in rows {
        if row.role != "taker" {
            continue;
        }
        let Some(made) = card_of(db, &row) else {
            continue;
        };
        let state = match row.folded.state {
            Some(State::Declined) => "declined",
            Some(
                State::Working
                | State::Delivered
                | State::Accepted
                | State::AcceptedPartial
                | State::GivenUp,
            ) => "accepted",
            Some(_) => "handed",
            None => continue,
        };
        let next = match (made.state.as_str(), state) {
            ("open", _) => "handed",
            ("handed", "accepted" | "declined") => state,
            _ => continue,
        };
        let note = if next == "declined" {
            ask::events_of(db, &row.peer, &row.ask_id)
                .iter()
                .rev()
                .find(|e| e.body["type"] == "ask.decline")
                .map(|e| cards::line(&e.body["reason"], 500))
                .unwrap_or_default()
        } else {
            String::new()
        };
        out.push(News {
            card: made,
            at_ms: row.folded.versions.first().map_or(0, |v| v.at_ms),
            state: next,
            note,
        });
    }
    out
}
