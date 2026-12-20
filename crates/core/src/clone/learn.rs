//! What the clone did not know: asked of the person
//! at once when someone waits for it ([`super::talk::What::AskOwner`]), kept for everyone when they
//! say "always answer like this" (`clone_learned`: shown on the Mac's page, deleted there); the rest, what several
//! people asked and what it found missing, gathered into one card a day at most (`clone_gaps`).

use super::materials::tokens;
use super::words::{Lang, t};
use crate::outgoing;
use crate::people::db::PeopleDb;
use pocketpane_crypto::people::new_id;
use rusqlite::params;
use serde_json::{Value, json};

/// Answers kept for everyone at most: the newest.
const MAX_LEARNED: usize = 200;
/// Things on the day's card at most ("two or three at a time").
const A_DAY: usize = 3;
/// What was asked longer ago than this is not brought up any more.
const OLD_MS: i64 = 14 * 86_400_000;
/// The day's card comes after this hour where the computer is, not at midnight.
const FROM_HOUR: i64 = 10;
/// With one thing only it waits for a second one until this hour: "two or three at a time".
const ONE_FROM_HOUR: i64 = 18;

fn e(x: rusqlite::Error) -> String {
    x.to_string()
}

/// Whether two sentences ask the same: half of the shorter one's words are in the other.
pub fn alike(a: &str, b: &str) -> bool {
    let (a, b) = (tokens(a), tokens(b));
    let few = a.len().min(b.len());
    few > 0 && a.intersection(&b).count() * 2 >= few
}

// ---------------------------------------------------------------- "From now on, answer others like this"

/// An answer of mine the clone gives to anyone.
#[derive(Debug, Clone, PartialEq)]
pub struct Learned {
    /// `le_…`.
    pub learned_id: String,
    /// What is asked.
    pub question: String,
    /// What I said.
    pub answer: String,
}

/// All of them, the newest first.
pub fn all(db: &PeopleDb) -> Vec<Learned> {
    db.with_conn(|c| {
        c.prepare(
            "SELECT learned_id, question, answer FROM clone_learned ORDER BY at_ms DESC, learned_id",
        )
        .and_then(|mut q| {
            q.query_map([], |r| {
                Ok(Learned {
                    learned_id: r.get(0)?,
                    question: r.get(1)?,
                    answer: r.get(2)?,
                })
            })
            .map(|v| v.flatten().take(MAX_LEARNED).collect())
        })
        .unwrap_or_default()
    })
}

/// Keeps an answer for everyone; the same question again takes the older answer's place. `Err`:
/// what the card says, it cannot be one.
pub fn keep(db: &PeopleDb, question: &str, answer: &str, now: i64) -> Result<(), &'static str> {
    let cut = |s: &str, n| s.trim().chars().take(n).collect::<String>();
    let (q, a) = (cut(question, 200), cut(answer, 1000));
    if q.is_empty() || a.is_empty() {
        return Err(crate::clone::words::k("There’s no answer yet"));
    }
    if outgoing::looks_secret(&a) || outgoing::absolute(&a) {
        return Err(crate::clone::words::k(
            "This looks like it has a password or a path on your Mac, so it wasn’t saved.",
        ));
    }
    let id =
        new_id("le").map_err(|_| crate::clone::words::k("That didn’t work. Tap to try again."))?;
    db.with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(e)?;
        tx.execute("DELETE FROM clone_learned WHERE question = ?1", params![q])
            .map_err(e)?;
        tx.execute(
            "INSERT INTO clone_learned (learned_id, question, answer, at_ms) VALUES (?1, ?2, ?3, ?4)",
            params![id, q, a, now],
        )
        .map_err(e)?;
        tx.commit().map_err(e)
    })
    .map_err(|x| {
        eprintln!("clone: {x}");
        crate::clone::words::k("That didn’t work. Tap to try again.")
    })
}

/// Takes one back; false when it is not there.
pub fn delete(db: &PeopleDb, learned_id: &str) -> Result<bool, String> {
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM clone_learned WHERE learned_id = ?1",
            params![learned_id],
        )
        .map(|n| n > 0)
        .map_err(e)
    })
}

// ---------------------------------------------------------------- questions

/// A question of the clone's to me (`clone_questions`).
#[derive(Debug, Clone, PartialEq)]
pub struct Question {
    /// `cq_…`.
    pub question_id: String,
    /// Who waits for the answer; empty: nobody, it is of the day's card.
    pub peer: String,
    /// The question.
    pub text: String,
    /// `open`, `answered`, `closed`.
    pub state: String,
    /// My answer.
    pub answer: Option<String>,
    /// When.
    pub at_ms: i64,
}

/// One of them.
pub fn question(db: &PeopleDb, id: &str) -> Option<Question> {
    questions(db, "question_id = ?1", id).into_iter().next()
}

/// Those waiting for me.
pub fn open(db: &PeopleDb) -> Vec<Question> {
    questions(db, "state = ?1", "open")
}

fn questions(db: &PeopleDb, filter: &str, x: &str) -> Vec<Question> {
    db.with_conn(|c| {
        c.prepare(&format!(
            "SELECT question_id, peer, text, state, answer, at_ms FROM clone_questions
             WHERE {filter} ORDER BY at_ms, question_id"
        ))
        .and_then(|mut q| {
            q.query_map(params![x], |r| {
                Ok(Question {
                    question_id: r.get(0)?,
                    peer: r.get(1)?,
                    text: r.get(2)?,
                    state: r.get(3)?,
                    answer: r.get(4)?,
                    at_ms: r.get(5)?,
                })
            })
            .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    })
}

/// Answered, or no longer wanted.
pub fn close(db: &PeopleDb, id: &str, state: &str, answer: Option<&str>) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_questions SET state = ?2, answer = coalesce(?3, answer) WHERE question_id = ?1",
            params![id, state, answer],
        )
        .map(|_| ())
        .map_err(e)
    })
}

/// A question of the day's card put off ("Skip for now"): it goes, and so does what it came of, so
/// it is gathered again when someone asks it again.
pub fn skip(db: &PeopleDb, q: &Question) -> Result<(), String> {
    close(db, &q.question_id, "closed", None)?;
    for g in gaps(db)
        .into_iter()
        .filter(|g| g.asked && alike(&g.text, &q.text))
    {
        db.with_conn(|c| {
            c.execute(
                "DELETE FROM clone_gaps WHERE gap_id = ?1",
                params![g.gap_id],
            )
            .map(|_| ())
            .map_err(e)
        })?;
    }
    Ok(())
}

/// The names those of `who` (hashes of their conversations) gave themselves, three at most; one
/// who gave none, or is forgotten, is left out.
fn asked_by(c: &rusqlite::Connection, who: &[String]) -> Vec<String> {
    let peers: Vec<String> = c
        .prepare("SELECT peer FROM clone_people UNION SELECT DISTINCT peer FROM clone_turns")
        .and_then(|mut q| {
            q.query_map([], |r| r.get::<_, String>(0))
                .map(|v| v.flatten().collect())
        })
        .unwrap_or_default();
    let mut out: Vec<String> = vec![];
    for p in peers {
        if !who.contains(&super::who_is(&p)) {
            continue;
        }
        let name = if p.starts_with("web:") {
            c.query_row(
                "SELECT json FROM people_kv WHERE key = ?1",
                params![format!("clone_visitor|{p}")],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|j| serde_json::from_str::<Value>(&j).ok())
            .and_then(|v| v.as_str().map(String::from))
        } else {
            c.query_row(
                "SELECT json FROM people_contacts WHERE account_id = ?1",
                params![p],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|j| serde_json::from_str::<Value>(&j).ok())
            .and_then(|v| {
                v["profile"]["name"]
                    .as_str()
                    .or_else(|| v["name"].as_str())
                    .map(String::from)
            })
        };
        let Some(name) = name
            .map(|n| n.trim().chars().take(40).collect::<String>())
            .filter(|n| !n.is_empty())
        else {
            continue;
        };
        if !out.contains(&name) && out.len() < 3 {
            out.push(name);
        }
    }
    out
}

// ---------------------------------------------------------------- the day's card

/// Something the clone was asked and could not say, or found missing: one more person (`who`: a hash
/// of their conversation, never their name). `missing`: the clone itself says it lacks it.
pub fn note(db: &PeopleDb, text: &str, who: &str, missing: bool, now: i64) -> Result<(), String> {
    let text: String = text.trim().chars().take(120).collect();
    if text.is_empty() || all(db).iter().any(|l| alike(&l.question, &text)) {
        return Ok(());
    }
    let same = gaps(db).into_iter().find(|g| alike(&g.text, &text));
    db.with_conn(|c| {
        if let Some(mut g) = same {
            if !g.who.iter().any(|w| w == who) {
                g.who.push(who.into());
            }
            c.execute(
                "UPDATE clone_gaps SET who = ?2, missing = max(missing, ?3), last_ms = ?4 WHERE gap_id = ?1",
                params![g.gap_id, json!(g.who).to_string(), missing, now],
            )
        } else {
            let id = new_id("gp").map_err(|x| x.to_string())?;
            c.execute(
                "INSERT INTO clone_gaps (gap_id, text, who, missing, last_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, text, json!([who]).to_string(), missing, now],
            )
        }
        .map(|_| ())
        .map_err(e)
    })
}

struct Gap {
    gap_id: String,
    text: String,
    who: Vec<String>,
    missing: bool,
    asked: bool,
    last_ms: i64,
}

fn gaps(db: &PeopleDb) -> Vec<Gap> {
    db.with_conn(|c| {
        c.prepare(
            "SELECT gap_id, text, who, missing, asked, last_ms FROM clone_gaps ORDER BY last_ms DESC, gap_id LIMIT 500",
        )
        .and_then(|mut q| {
            q.query_map([], |r| {
                Ok(Gap {
                    gap_id: r.get(0)?,
                    text: r.get(1)?,
                    who: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default(),
                    missing: r.get(3)?,
                    asked: r.get(4)?,
                    last_ms: r.get(5)?,
                })
            })
            .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    })
}

/// Someone was forgotten: nothing here says they asked.
pub fn forget(db: &PeopleDb, who: &str) -> Result<(), String> {
    for mut g in gaps(db) {
        if !g.who.iter().any(|w| w == who) {
            continue;
        }
        g.who.retain(|w| w != who);
        db.with_conn(|c| {
            if g.who.is_empty() {
                c.execute(
                    "DELETE FROM clone_gaps WHERE gap_id = ?1",
                    params![g.gap_id],
                )
            } else {
                c.execute(
                    "UPDATE clone_gaps SET who = ?2 WHERE gap_id = ?1",
                    params![g.gap_id, json!(g.who).to_string()],
                )
            }
            .map(|_| ())
            .map_err(e)
        })?;
    }
    Ok(())
}

const DAY: &str = "clone_gaps_day";

/// The day's card: what at least two people asked, or the clone lacks, and I have not answered for
/// everyone; `None` when there is nothing, it is not time, or today's is out. One thing alone waits
/// for another till the evening, and as long as an earlier card is not answered: not a card for
/// each, day after day. Its questions are kept
/// as questions of mine (nobody waits for them).
pub fn card(db: &PeopleDb, l: Lang, midnight: i64, now: i64) -> Result<Option<Value>, String> {
    if now - midnight < FROM_HOUR * 3_600_000 || db.kv(DAY) == Some(json!(midnight)) {
        return Ok(None);
    }
    let known = all(db);
    // Still on an earlier card, or asked of me for someone who waits.
    let waiting = open(db);
    let v: Vec<Gap> = gaps(db)
        .into_iter()
        .filter(|g| !g.asked && now - g.last_ms < OLD_MS && (g.missing || g.who.len() > 1))
        .filter(|g| !known.iter().any(|l| alike(&l.question, &g.text)))
        .filter(|g| !waiting.iter().any(|q| alike(&q.text, &g.text)))
        .take(A_DAY)
        .collect();
    let earlier = waiting.iter().any(|q| q.peer.is_empty());
    let alone = v.len() == 1 && (now - midnight < ONE_FROM_HOUR * 3_600_000 || earlier);
    if v.is_empty() || alone {
        return Ok(None);
    }
    let mut out = vec![];
    db.with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(e)?;
        for g in &v {
            let id = new_id("cq").map_err(|x| x.to_string())?;
            tx.execute(
                "INSERT INTO clone_questions (question_id, peer, name, text, state, at_ms)
                 VALUES (?1, '', '', ?2, 'open', ?3)",
                params![id, g.text, now],
            )
            .map_err(e)?;
            tx.execute(
                "UPDATE clone_gaps SET asked = 1 WHERE gap_id = ?1",
                params![g.gap_id],
            )
            .map_err(e)?;
            // Who asked is written above the question on my phone:
            // the names they gave themselves, looked up now, never kept with the question.
            out.push(json!({
                "question_id": id, "text": g.text,
                "asked_by": asked_by(&tx, &g.who), "asked_n": g.who.len(),
            }));
        }
        tx.execute(
            "INSERT INTO people_kv (key, json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET json = excluded.json",
            params![DAY, json!(midnight).to_string()],
        )
        .map_err(e)?;
        tx.commit().map_err(e)
    })?;
    let line: Vec<String> = out
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let text = q["text"].as_str().unwrap_or("");
            let n = q["asked_n"].as_u64().unwrap_or(0);
            let text = if n > 1 {
                t(
                    l,
                    crate::clone::words::k("Asked by {n} people: {text}"),
                    &[("n", &n.to_string()), ("text", text)],
                )
            } else {
                text.to_string()
            };
            format!("{}. {text}", i + 1)
        })
        .collect();
    Ok(Some(json!({
        "title": t(l, "Questions your clone has for you: {n}", &[("n", &out.len().to_string())]),
        "line": line.join("\n"),
        "questions": out,
    })))
}
