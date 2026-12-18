//! The cards the clone puts into a conversation (see protocol-people):
//! a question with choices, a matter written up, three lines of why they came, a quote.
//! One shape for both ways: a web visitor's reply carries it as `actions` (the server takes exactly
//! the fields listed there), a contact's `chat.say` as `card`.
//!
//! Every word of one came out of a model that read what a stranger wrote: each field is looked at
//! for its type and cut to length here, and what the clone made is kept (`clone_cards`), so that a
//! card coming back is believed for its number only, never for what is written on it.

use super::words::{Lang, t};
use crate::people::db::PeopleDb;
use pocketpane_crypto::people::new_id;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

/// A quote is good for this long ("valid for 7 days, to be re-quoted after that").
pub const QUOTE_MS: i64 = 7 * 86_400_000;
/// New matters written up for one person in a day (the web's server takes three a day too).
pub const MATTERS_A_DAY: i64 = 3;

/// One line of text as a card takes it: no control characters, at most `max` letters.
pub fn line(v: &Value, max: usize) -> String {
    let s: String = v
        .as_str()
        .unwrap_or("")
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    s.trim().chars().take(max).collect()
}

/// The same with room for a language that needs more letters for as much.
pub fn fit(v: &Value, zh: usize, latin: usize) -> String {
    let wide =
        v.as_str().unwrap_or("").chars().any(|c| {
            ('\u{3040}'..='\u{9fff}').contains(&c) || ('\u{ac00}'..='\u{d7af}').contains(&c)
        });
    line(v, if wide { zh } else { latin })
}

/// A question with choices (`clarify`): the one proposed first; "None fit, write my own" is the page's.
pub fn clarify(got: &Value) -> Option<Value> {
    let question = fit(&got["question"], 100, 180);
    if question.is_empty() {
        return None;
    }
    let mut options: Vec<Value> = vec![];
    for o in got["options"].as_array().into_iter().flatten().take(6) {
        let label = fit(if o.is_string() { o } else { &o["label"] }, 40, 80);
        if label.is_empty() || options.iter().any(|x| x["label"] == label.as_str()) {
            continue;
        }
        let mut x = json!({ "label": label });
        let note = fit(&o["note"], 80, 160);
        if !note.is_empty() {
            x["note"] = json!(note);
        }
        options.push(x);
    }
    let mut c = json!({ "kind": "clarify", "question": question });
    // One choice is none.
    if options.len() > 1 {
        c["options"] = json!(options);
        if got["multi"] == true {
            c["multi"] = json!(true);
        }
    }
    Some(c)
}

/// A matter written up (`ask_card`): its name, one line, how it is done. `None`: something is
/// missing.
pub fn matter(got: &Value) -> Option<Value> {
    let title = fit(&got["title"], 30, 60);
    let items: Vec<String> = got["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|x| line(x, 200))
        .filter(|x| !x.is_empty())
        .take(10)
        .collect();
    let one_line = fit(&got["one_line"], 120, 200);
    (!title.is_empty() && !one_line.is_empty() && !items.is_empty()).then(
        || json!({ "kind": "ask_card", "title": title, "one_line": one_line, "items": items }),
    )
}

/// "Do one by the owner's rules" (`sheet`): the name of the rule, a line for each thing
/// asked, and whose word is the last one. `None`: nothing on it.
pub fn sheet(l: Lang, owner: &str, title: &str, rows: &[(String, String)]) -> Option<Value> {
    let rows: Vec<Value> = rows
        .iter()
        .map(|(a, b)| (line(&json!(a), 60), line(&json!(b), 300)))
        .filter(|(a, b)| !a.is_empty() && !b.is_empty())
        .take(20)
        .map(|(a, b)| json!({ "label": a, "text": b }))
        .collect();
    (!rows.is_empty()).then(|| {
        json!({
            "kind": "sheet", "title": line(&json!(title), 80), "rows": rows,
            "note": t(l, "Final once {owner} confirms", &[("owner", owner)]),
        })
    })
}

/// Three lines of why they came (`intro_card`).
pub fn intro(who: &str, about: &str, want: &str) -> Value {
    let l = |s: &str, n| line(&json!(s), n);
    json!({ "kind": "intro_card", "who": l(who, 120), "about": l(about, 200), "want": l(want, 200) })
}

/// "What my clone and {owner}'s clone talked about": three lines to show around, with where to find the
/// clone. The web's page makes its own.
pub fn recap(l: Lang, owner: &str, items: &Value, address: Option<&str>) -> Option<Value> {
    let items: Vec<String> = items
        .as_array()?
        .iter()
        .map(|x| fit(x, 40, 80))
        .filter(|x| !x.is_empty())
        .take(3)
        .collect();
    if items.is_empty() {
        return None;
    }
    let mut c = json!({
        "kind": "recap", "title": t(l, "What {owner}’s clone and I talked about", &[("owner", owner)]), "items": items,
    });
    if let Some(a) = address {
        c["url"] = json!(super::page_url(a));
    }
    Some(c)
}

/// What a card says, as words (what the clone told them, its own memory of the talk, a client that
/// draws no cards).
pub fn words(l: Lang, c: &Value) -> String {
    let s = |k: &str| c[k].as_str().unwrap_or("");
    let list = |k: &str, f: fn(&Value) -> String| {
        c[k].as_array()
            .into_iter()
            .flatten()
            .map(f)
            .collect::<Vec<_>>()
            .join(match l {
                Lang::Zh => "；",
                Lang::Ja => "、",
                _ => "; ",
            })
    };
    match s("kind") {
        "clarify" if c["options"].as_array().is_none_or(Vec::is_empty) && l != Lang::Zh => {
            s("question").into()
        }
        "clarify" => t(
            l,
            crate::clone::words::k("{text} ({card})"),
            &[
                ("text", s("question")),
                (
                    "card",
                    &list("options", |o| {
                        let (l, n) = (o["label"].as_str(), o["note"].as_str());
                        match n {
                            Some(n) => format!("{}，{n}", l.unwrap_or("")),
                            None => l.unwrap_or("").into(),
                        }
                    }),
                ),
            ],
        ),
        "ask_card" => t(
            l,
            crate::clone::words::k("Written up: {title}. {one_line}. Done when: {items}"),
            &[
                ("title", s("title")),
                // The table puts the stop.
                ("one_line", s("one_line").trim_end_matches(['。', '.'])),
                ("items", &list("items", |x| x.as_str().unwrap_or("").into())),
            ],
        ),
        "intro_card" => t(
            l,
            crate::clone::words::k(
                "In three lines: Who: {who}; About: {about}; Hoping for: {want}",
            ),
            &[
                ("who", s("who")),
                ("about", s("about")),
                ("want", s("want")),
            ],
        ),
        "quote" => t(
            l,
            crate::clone::words::k("Quote: {lines}. Total {total}. {note}"),
            &[
                (
                    "lines",
                    &list("lines", |l| {
                        format!(
                            "{} {}",
                            l["label"].as_str().unwrap_or(""),
                            l["amount"].as_str().unwrap_or("")
                        )
                    }),
                ),
                ("total", s("total")),
                ("note", s("note")),
            ],
        ),
        "sheet" => {
            let rows: Vec<String> = c["rows"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|r| {
                    format!(
                        "{}{}{}",
                        r["label"].as_str().unwrap_or(""),
                        l.colon(),
                        r["text"].as_str().unwrap_or("")
                    )
                })
                .collect();
            format!("{}\n{}\n{}", s("title"), rows.join("\n"), s("note"))
        }
        "quiz" if c["score"].is_number() => t(
            l,
            crate::clone::words::k("{score} right out of {total}. {note}"),
            &[
                ("score", &c["score"].to_string()),
                ("total", s("total")),
                ("note", s("note")),
            ],
        ),
        "quiz" => {
            let q = t(
                l,
                crate::clone::words::k("{text} ({card})"),
                &[
                    ("text", s("question")),
                    (
                        "card",
                        &list("options", |o| o["label"].as_str().unwrap_or("").into()),
                    ),
                ],
            );
            format!("{}{q}", s("note"))
        }
        "build_done" if !s("title").is_empty() => {
            t(l, "Finished: {title}", &[("title", s("title"))])
        }
        "recap" => format!(
            "{}{}{}",
            s("title"),
            l.colon(),
            list("items", |x| x.as_str().unwrap_or("").into())
        ),
        _ => String::new(),
    }
}

/// Every string on a card, for the one look before it goes: no field can be forgotten.
pub fn every_word(c: &Value) -> String {
    strings(c).join("\n")
}

/// The sentences the model wrote on a question with choices, or on the card to show around, put
/// through `f`.
pub fn reworded(c: &mut Value, f: &dyn Fn(&str) -> String) {
    let put = |v: &mut Value| {
        if let Some(s) = v.as_str() {
            *v = json!(f(s));
        }
    };
    match c["kind"].as_str() {
        Some("clarify") => {
            put(&mut c["question"]);
            for o in c
                .get_mut("options")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
            {
                put(&mut o["label"]);
                if o["note"].is_string() {
                    put(&mut o["note"]);
                }
            }
        }
        Some("recap") => c
            .get_mut("items")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .for_each(put),
        _ => {}
    }
}

/// The same one by one.
pub fn strings(c: &Value) -> Vec<String> {
    fn each(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(s) => out.push(s.clone()),
            Value::Array(a) => a.iter().for_each(|x| each(x, out)),
            Value::Object(m) => m
                .iter()
                .filter(|(k, _)| {
                    !["kind", "card_id", "valid_until", "build_id", "page_kind"]
                        .contains(&k.as_str())
                })
                .for_each(|(_, x)| each(x, out)),
            _ => {}
        }
    }
    let mut out = vec![];
    each(c, &mut out);
    out
}

/// The card of a message, whichever way it came.
pub fn of_message(plain: &Value) -> Option<&Value> {
    [&plain["card"], &plain["web"]["card"]]
        .into_iter()
        .find(|c| c["kind"].is_string())
}

// ---------------------------------------------------------------- the ones it made

/// A card the clone made, as kept.
#[derive(Debug, Clone, PartialEq)]
pub struct Made {
    /// `card_…`.
    pub card_id: String,
    /// Whom for.
    pub peer: String,
    /// `ask_card`, `intro_card`, `quote`.
    pub kind: String,
    /// The card.
    pub json: Value,
    /// `open` (they may hand it over or change it), `handed`, `accepted`, `declined`.
    pub state: String,
    /// When.
    pub at_ms: i64,
    /// The one matter it became.
    pub ask_id: Option<String>,
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<Made> {
    Ok(Made {
        card_id: r.get(0)?,
        peer: r.get(1)?,
        kind: r.get(2)?,
        json: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or(Value::Null),
        state: r.get(4)?,
        at_ms: r.get(5)?,
        ask_id: r.get(6)?,
    })
}

const COLUMNS: &str = "card_id, peer, kind, json, state, at_ms, ask_id";

/// The cards made for a person, newest first.
pub fn of(db: &PeopleDb, peer: &str) -> Vec<Made> {
    db.with_conn(|c| {
        c.prepare(&format!(
            "SELECT {COLUMNS} FROM clone_cards WHERE peer = ?1 ORDER BY at_ms DESC, card_id LIMIT 50"
        ))
        .and_then(|mut q| {
            q.query_map(params![peer], row)
                .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    })
}

/// One of a person's cards: somebody else's number is nobody's.
pub fn get(db: &PeopleDb, peer: &str, card_id: &str) -> Option<Made> {
    db.with_conn(|c| {
        c.query_row(
            &format!("SELECT {COLUMNS} FROM clone_cards WHERE card_id = ?1 AND peer = ?2"),
            params![card_id, peer],
            row,
        )
        .optional()
        .ok()
        .flatten()
    })
}

/// Whose matters written up are not settled yet (looked at every few seconds: nobody, mostly).
pub fn unsettled(db: &PeopleDb) -> Vec<String> {
    db.with_conn(|c| {
        c.prepare(
            "SELECT DISTINCT peer FROM clone_cards WHERE kind = 'ask_card' AND state IN ('open', 'handed')",
        )
        .and_then(|mut q| q.query_map([], |r| r.get(0)).map(|v| v.flatten().collect()))
        .unwrap_or_default()
    })
}

/// The card they can still change or hand over, of one kind.
pub fn open(db: &PeopleDb, peer: &str, kind: &str) -> Option<Made> {
    of(db, peer)
        .into_iter()
        .find(|m| m.kind == kind)
        .filter(|m| m.state == "open")
}

/// How many were made for a person since, not counting one written anew.
pub fn made_since(db: &PeopleDb, peer: &str, kind: &str, since_ms: i64) -> i64 {
    db.with_conn(|c| {
        c.query_row(
            "SELECT count(*) FROM clone_cards WHERE peer = ?1 AND kind = ?2 AND first_ms >= ?3",
            params![peer, kind, since_ms],
            |r| r.get(0),
        )
        .unwrap_or(i64::MAX)
    })
}

/// A number for a card.
pub fn number() -> Result<String, String> {
    new_id("card").map_err(|e| e.to_string())
}

/// Keeps a card as it goes out; the same number again is the same card changed.
pub fn keep(
    db: &PeopleDb,
    peer: &str,
    card_id: &str,
    card: &Value,
    now: i64,
) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO clone_cards (card_id, peer, kind, json, state, first_ms, at_ms)
             VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?5)
             ON CONFLICT(card_id) DO UPDATE SET json = excluded.json, at_ms = excluded.at_ms
               WHERE clone_cards.peer = excluded.peer AND clone_cards.state = 'open'",
            params![
                card_id,
                peer,
                card["kind"].as_str().unwrap_or(""),
                card.to_string(),
                now
            ],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
}

/// Makes a card the one matter it is: the first one handed over with it. Whether it is this one.
pub fn bind(db: &PeopleDb, card_id: &str, ask_id: &str) -> Result<bool, String> {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_cards SET ask_id = ?2 WHERE card_id = ?1 AND coalesce(ask_id, ?2) = ?2",
            params![card_id, ask_id],
        )
        .map(|n| n > 0)
        .map_err(|e| e.to_string())
    })
}

/// What became of one; false when it already was.
pub fn set(db: &PeopleDb, card_id: &str, state: &str) -> Result<bool, String> {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_cards SET state = ?2 WHERE card_id = ?1 AND state <> ?2",
            params![card_id, state],
        )
        .map(|n| n > 0)
        .map_err(|e| e.to_string())
    })
}
