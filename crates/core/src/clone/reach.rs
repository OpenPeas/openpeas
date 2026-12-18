//! The clone speaking first: asking
//! again after some days, each sentence nodded by me, twice for one thing and once in seven days
//! for a person at most; and telling those who came something I say, once I send it, to everyone
//! who did not say "stop receiving".

use super::i18n::reach as zh;
use super::learn::alike;
use super::memory;
use crate::ask_take::{self, Tier, tier_of};
use crate::people::db::PeopleDb;
use pocketpane_crypto::people::new_id;
use rusqlite::params;

const DAY_MS: i64 = 86_400_000;
/// "At most 2 times per person per matter".
pub const TIMES: i64 = 2;
/// "At most 1 time per person per 7 days".
pub const APART_MS: i64 = 7 * DAY_MS;
/// The nodded sentence got no answer for this long: the second time.
const AGAIN_MS: i64 = 7 * DAY_MS;

fn e(x: rusqlite::Error) -> String {
    x.to_string()
}

/// What to ask again about, as the model proposed it and [`super::talk`] looked at it.
#[derive(Debug, Clone, PartialEq)]
pub struct Follow {
    /// In how many days.
    pub days: i64,
    /// What about.
    pub about: String,
    /// The sentence.
    pub say: String,
}

/// One kept.
#[derive(Debug, Clone, PartialEq)]
pub struct Kept {
    /// `fu_…`.
    pub follow_id: String,
    /// Whom.
    pub peer: String,
    /// What about.
    pub about: String,
    /// The sentence.
    pub say: String,
    /// How often it went.
    pub times: i64,
    /// When it is due.
    pub due_ms: i64,
    /// When it last went (0: never).
    pub sent_ms: i64,
    /// When it was last set.
    pub at_ms: i64,
    /// `waiting`, `asked` (its sentence waits for my nod), `over`.
    pub state: String,
}

const COLUMNS: &str = "follow_id, peer, about, say, times, due_ms, sent_ms, at_ms, state";

/// All of a person's (`None`: everyone's).
pub fn follows(db: &PeopleDb, peer: Option<&str>) -> Vec<Kept> {
    db.with_conn(|c| {
        c.prepare(&format!(
            "SELECT {COLUMNS} FROM clone_follow_ups WHERE ?1 IS NULL OR peer = ?1 ORDER BY due_ms, follow_id"
        ))
        .and_then(|mut q| {
            q.query_map(params![peer], |r| {
                Ok(Kept {
                    follow_id: r.get(0)?,
                    peer: r.get(1)?,
                    about: r.get(2)?,
                    say: r.get(3)?,
                    times: r.get(4)?,
                    due_ms: r.get(5)?,
                    sent_ms: r.get(6)?,
                    at_ms: r.get(7)?,
                    state: r.get(8)?,
                })
            })
            .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    })
}

/// Sets a reminder. One waits for each person, the newest; the same thing again goes on counting
/// where it was, and after its second time it is not set any more.
pub fn set(db: &PeopleDb, peer: &str, f: &Follow, now: i64) -> Result<(), String> {
    let all = follows(db, Some(peer));
    let same = all.iter().find(|k| alike(&k.about, &f.about));
    if same.is_some_and(|k| k.times >= TIMES) {
        return Ok(());
    }
    let id = match same {
        Some(k) => k.follow_id.clone(),
        None => new_id("fu").map_err(|x| x.to_string())?,
    };
    let due = now + f.days.clamp(1, 60) * DAY_MS;
    db.with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(e)?;
        tx.execute(
            "UPDATE clone_follow_ups SET state = 'over' WHERE peer = ?1 AND state <> 'over'",
            params![peer],
        )
        .map_err(e)?;
        tx.execute(
            "INSERT INTO clone_follow_ups (follow_id, peer, about, say, due_ms, at_ms, state)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'waiting')
             ON CONFLICT(follow_id) DO UPDATE SET say = excluded.say, due_ms = excluded.due_ms,
               at_ms = excluded.at_ms, state = 'waiting'",
            params![id, peer, f.about, f.say, due, now],
        )
        .map_err(e)?;
        tx.commit().map_err(e)
    })
}

/// Where one stands now.
pub fn mark(db: &PeopleDb, follow_id: &str, state: &str) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_follow_ups SET state = ?2 WHERE follow_id = ?1",
            params![follow_id, state],
        )
        .map(|_| ())
        .map_err(e)
    })
}

/// I nodded and it went: counted; due once more a week on, if that is not the last.
pub fn sent(db: &PeopleDb, peer: &str, now: i64) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_follow_ups SET times = times + 1, sent_ms = ?2, at_ms = ?2, due_ms = ?2 + ?3,
               state = CASE WHEN times + 1 >= ?4 THEN 'over' ELSE 'waiting' END
             WHERE peer = ?1 AND state = 'asked'",
            params![peer, now, AGAIN_MS, TIMES],
        )
        .map(|_| ())
        .map_err(e)
    })
}

/// I said no: not asked about again.
pub fn dropped(db: &PeopleDb, peer: &str) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_follow_ups SET state = 'over' WHERE peer = ?1 AND state = 'asked'",
            params![peer],
        )
        .map(|_| ())
        .map_err(e)
    })
}

/// Whether a person was asked again within the last seven days, about anything.
pub fn too_soon(db: &PeopleDb, peer: &str, now: i64) -> bool {
    follows(db, Some(peer))
        .iter()
        .any(|k| k.sent_ms > 0 && now - k.sent_ms < APART_MS)
}

/// The reminders whose sentence is put in front of me now; those for nothing (they came back, I
/// spoke, not received any more, switched off) are ended. `spoke(peer, since)`: the conversation
/// went on.
pub fn due(db: &PeopleDb, on: bool, now: i64, spoke: impl Fn(&str, i64) -> bool) -> Vec<Kept> {
    let mut out = vec![];
    for k in follows(db, None) {
        if k.state != "waiting" {
            continue;
        }
        if spoke(&k.peer, k.at_ms) || !on || !may_reach(db, &k.peer) {
            if let Err(x) = mark(db, &k.follow_id, "over") {
                eprintln!("clone: {x}");
            }
            continue;
        }
        if k.due_ms <= now && k.times < TIMES && !too_soon(db, &k.peer, now) {
            out.push(k);
        }
    }
    out
}

// ---------------------------------------------------------------- "Stop receiving"

/// A contact's `chat.no_broadcast` (a button under what was told everyone).
pub const STOP_TYPE: &str = "chat.no_broadcast";

/// "Stop sending me notifications" as a sentence: what the web page's button says for them.
pub fn says_stop(s: &str) -> bool {
    let ours = [
        crate::clone::words::k("Stop sending me updates"),
        crate::clone::words::k("Stop these updates"),
        crate::clone::words::k("Unsubscribe"),
    ];
    if ours.iter().any(|w| super::words::says(w, s)) {
        return true;
    }
    let t: String = s.chars().filter(|c| c.is_alphanumeric()).collect();
    [
        crate::clone::words::k("Stop sending me updates"),
        crate::clone::words::k("Stop these updates"),
        crate::clone::words::k("Unsubscribe"),
    ]
    .iter()
    .chain(zh::STOP_WORDS_ZH)
    .any(|w| *w == t)
}

/// They do not want to be told things any more.
pub fn stop(db: &PeopleDb, peer: &str, now: i64) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute(
            "INSERT OR IGNORE INTO clone_unsubscribed (peer, at_ms) VALUES (?1, ?2)",
            params![peer, now],
        )
        .map(|_| ())
        .map_err(e)
    })
}

/// Whether they said so, on this computer or in a message that came to any of mine.
pub fn stopped(db: &PeopleDb, peer: &str) -> bool {
    db.with_conn(|c| {
        c.query_row(
            "SELECT (SELECT count(*) FROM clone_unsubscribed WHERE peer = ?1)
                  + (SELECT count(*) FROM people_messages WHERE peer = ?1 AND type = ?2 AND dir = 'in'
                       AND status = 'ok')",
            params![peer, STOP_TYPE],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(1)
            > 0
    })
}

/// Whether the clone may speak to someone first at all.
fn may_reach(db: &PeopleDb, peer: &str) -> bool {
    tier_of(db, peer) != Tier::Me && ask_take::is_contact(db, peer)
}

/// Who a word to everyone who came goes to: `all`, `app` (contacts), `web`.
pub fn recipients(db: &PeopleDb, to: &str) -> Vec<memory::Person> {
    memory::all(db)
        .into_iter()
        .filter(|p| {
            let web = p.peer.starts_with("web:");
            match to {
                "app" => !web,
                "web" => web,
                _ => true,
            }
        })
        .filter(|p| may_reach(db, &p.peer) && !stopped(db, &p.peer))
        .collect()
}

/// The same at the moment a word goes to one of them: I may have it offline since (I sent it
/// myself), but not have taken them over, deleted them, nor they said no.
fn still_wanted(db: &PeopleDb, peer: &str) -> bool {
    let mine = db
        .self_meta(&format!("self.contact.meta|{peer}"))
        .is_some_and(|m| m["tier"] == "me");
    !mine && ask_take::is_contact(db, peer) && !stopped(db, peer)
}

/// The button tapped twice within this long is one word.
const TWICE_MS: i64 = 10 * 60_000;

/// One more to be told (`clone_told`): a row for each person, all of them or none, so that a
/// computer that stops halfway knows who is left. The same word again while it goes, or just
/// after, is the same one. How many it is for.
pub fn begin(db: &PeopleDb, text: &str, to: &str, now: i64) -> Result<usize, String> {
    let people = recipients(db, to);
    let id = new_id("tell").map_err(|x| x.to_string())?;
    db.with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(e)?;
        let had: i64 = tx
            .query_row(
                "SELECT count(*) FROM clone_told WHERE told_id =
                   (SELECT told_id FROM clone_told WHERE text = ?1 AND whom = ?2
                      AND (at_ms > ?3 OR state = 'wait') ORDER BY at_ms DESC LIMIT 1)",
                params![text, to, now - TWICE_MS],
                |r| r.get(0),
            )
            .map_err(e)?;
        if had > 0 {
            return Ok(had as usize);
        }
        for p in &people {
            tx.execute(
                "INSERT INTO clone_told (told_id, peer, text, whom, state, at_ms) VALUES (?1, ?2, ?3, ?4, 'wait', ?5)",
                params![id, p.peer, text, to, now],
            )
            .map_err(e)?;
        }
        tx.commit().map_err(e)?;
        Ok(people.len())
    })
}

/// Whether [`begin`] would only find the word it has already.
pub fn told_before(db: &PeopleDb, text: &str, to: &str, now: i64) -> bool {
    db.with_conn(|c| {
        c.query_row(
            "SELECT count(*) FROM clone_told WHERE text = ?1 AND whom = ?2 AND (at_ms > ?3 OR state = 'wait')",
            params![text, to, now - TWICE_MS],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
            > 0
    })
}

/// One person a word is still for.
#[derive(Debug, Clone, PartialEq)]
pub struct Tell {
    /// `tell_…`.
    pub told_id: String,
    /// Whom.
    pub peer: String,
    /// The word.
    pub text: String,
    /// Tries so far.
    pub tries: i64,
}

/// Who is to be told now. Old news (a day), and those it is not for any more, are let go.
pub fn to_tell(db: &PeopleDb, now: i64) -> Vec<Tell> {
    let all: Vec<(Tell, i64)> = db.with_conn(|c| {
        let _ = c.execute(
            "DELETE FROM clone_told WHERE at_ms < ?1 AND state <> 'wait'",
            params![now - 7 * DAY_MS],
        );
        c.prepare(
            "SELECT told_id, peer, text, tries, at_ms FROM clone_told
             WHERE state = 'wait' AND next_ms <= ?1 ORDER BY at_ms, peer LIMIT 100",
        )
        .and_then(|mut q| {
            q.query_map(params![now], |r| {
                let t = Tell {
                    told_id: r.get(0)?,
                    peer: r.get(1)?,
                    text: r.get(2)?,
                    tries: r.get(3)?,
                };
                Ok((t, r.get(4)?))
            })
            .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    });
    all.into_iter()
        .filter(|(t, at)| {
            let ok = now - at < DAY_MS && still_wanted(db, &t.peer);
            if !ok {
                let _ = db.with_conn(|c| told(c, t, "no"));
            }
            ok
        })
        .map(|x| x.0)
        .collect()
}

/// What became of one: `sent`, `no`.
pub fn told(c: &rusqlite::Connection, t: &Tell, state: &str) -> Result<(), String> {
    c.execute(
        "UPDATE clone_told SET state = ?3 WHERE told_id = ?1 AND peer = ?2 AND state = 'wait'",
        params![t.told_id, t.peer, state],
    )
    .map_err(e)
    .and_then(|n| {
        if n == 1 {
            Ok(())
        } else {
            Err("told already".into())
        }
    })
}

/// Could not be told now: again after a while.
pub fn tell_later(db: &PeopleDb, t: &Tell, now: i64) {
    let wait = (10_000_i64 << t.tries.clamp(0, 6)).min(10 * 60_000);
    db.with_conn(|c| {
        let _ = c.execute(
            "UPDATE clone_told SET tries = tries + 1, next_ms = ?3 WHERE told_id = ?1 AND peer = ?2",
            params![t.told_id, t.peer, now + wait],
        );
    });
}

/// CouchShip's words for writing it out.
pub fn system(owner: &str) -> String {
    let o = crate::quiet_ai::escape(owner);
    format!(
        "You are {o}'s digital clone. {o} said something that is to be sent to the people who have come to you; rewrite it as one or two smooth sentences, said the way people text, in the clone's voice: you are passing on {o}'s words, so whatever they do, name {o} (\"{o} is off next week\"), and the whole thing has no \"I\" in it at all. Add nothing they did not say: no pleasantries (\"Hello\", \"Thank you for your patience\", \"We apologize for any inconvenience\"), no things they did not say they would do (\"I'll check with you later\"); in languages with a polite form of \"you\" (Chinese nín, French vous, Spanish usted), use it only if they used it. Write in the language they wrote it in, keep the meaning, add no time, place, price or promise, and no greeting or sign-off. At the end output only one JSON object: {{\"text\":\"the rewritten words\"}}."
    )
}

/// The Chinese first-person singular in what it wrote out is its person, never the clone, and the one who reads it takes it for
/// the clone: the name in its place (told so, the small model writes it all the same). The plural
/// stays.
pub fn by_name(text: &str, owner: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text.chars().peekable();
    while let Some(c) = rest.next() {
        if c == zh::I_ZH
            && rest.peek() != Some(&zh::PLURAL_ZH)
            && !out.ends_with(zh::NOT_I_BEFORE_ZH)
        {
            out.push_str(owner);
        } else {
            out.push(c);
        }
    }
    out
}
