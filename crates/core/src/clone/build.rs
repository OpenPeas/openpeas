//! "Making things on the spot":
//! a small game, a page, a page about themselves, made on the spot for whoever talks with the clone.
//!
//! - **Asked first** ([`propose`]): a game two questions, a page one or two, a page about them three.
//!   The model thinks of them; how many, and what is made in the end, is counted and decided here.
//! - **In line** (`clone_builds`): one is made at a time on this computer, the others wait and are
//!   told so; the talk goes on meanwhile ([`make_next`] runs beside the rounds).
//! - **Only words**: the model writes one page, with no tools, with nothing in front of
//!   it but what they want and what anyone may see ([`super::build_page`]).
//! - **Looked at** here ([`super::page_check`], [`build_page::keeps_back`]), what it says once more
//!   by a small model ([`net::page_job`], the same last look a sentence gets), then by the server;
//!   what does not pass is written anew, three times in all; then it is said that it did not work.
//! - **Counted** before anything is spent: three for a person, so many a day for
//!   everyone, what came to nothing too (a number nobody is told of). Changing what was made costs
//!   none. The server counts again, and its word is the last.
//! - What goes to the other person are words of the clone's: asked at the moment each goes whether
//!   it may speak, as for everything it says.

use super::build_page::{self, Before};
use super::build_shot::Shots;
use super::page_check::{self, Problem};
use super::profile::Profile;
use super::talk::{self, Around, Decision, Extra, What};
use super::words::{self, Lang, plain, t};
use super::{
    BUILD, Env, Hold, Say, Words, cards, give, home_here, materials, midnight, name_of, net, owner,
    page_words, post_web, say, tier_of, wake, who_is,
};
use crate::ask_take::{AWAKE, ONLINE, Tier};
use crate::people::db::PeopleDb;
use crate::people::node::{Api, Node, Phones, Status};
use crate::quiet_ai::{Job, Purpose, Runner, Seen, Trouble, escape, guessed, record, theirs};
use pocketpane_crypto::people::{hex, new_id};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;
use tokio::sync::{Mutex, Notify};

/// Written this often at most before it is said that it did not work (CC-443).
const WRITES: usize = 3;
/// What came to nothing (the number nobody is told of): for a person, for
/// everyone, in a day.
pub const FAILED_FOR_ONE: i64 = 3;
/// For everyone.
pub const FAILED_FOR_ALL: i64 = 20;
/// The server makes no more than this in a day for anyone.
const MOST_A_DAY: i64 = 50;
/// How often one thing may be changed (the server's `REVISE_MAX` counts the first too).
const MOST_CHANGES: i64 = 19;
/// A question of its stays open this long.
const ASKING_MS: i64 = 30 * 60_000;
/// One that could not be begun in this time (the computer was off, the clone offline) is not made
/// any more.
const OLD_MS: i64 = 3 * 3_600_000;
/// The pages as the server lists them (kv).
const PAGES: &str = "clone_pages";

// ---------------------------------------------------------------- the words

/// "I can't make any more today, come back tomorrow."
pub const TODAY: &str = "I can’t make any more today. Come back tomorrow.";
/// "I can't make that one, pick another."
pub const FAILED: &str = "I couldn’t make that one. Try something else?";
/// One at a time for a person.
pub const BUSY: &str = "I’m still making the last one. Let’s do this after.";
/// A thing the person does not let it make.
pub const NOT_ON: &str = "I’m not making those right now, but I can help with other things.";
/// What they want changed is put away.
pub const PUT_AWAY: &str =
    "That page has been put away, so I can’t change it. Say the word and I’ll make a new one.";
/// Changed as often as may be.
pub const CHANGED_ENOUGH: &str = "That one has been changed enough. I can make a new one instead.";

/// "That's all of those for now, I'd have to ask {owner} for more."
pub fn used_up(l: Lang, owner: &str) -> String {
    t(
        l,
        words::k("You’ve used them all up. To make another I need to ask {owner}."),
        &[("owner", owner)],
    )
}

/// "{owner} has to make this one himself, I'll pass on what you want." By the name.
pub fn beyond(l: Lang, owner: &str) -> String {
    t(
        l,
        words::k("{owner} would need to make that. Let me get the details and pass them on."),
        &[("owner", owner)],
    )
}

/// I nodded to one more.
pub fn one_more(l: Lang, owner: &str, title: &str) -> String {
    t(
        l,
        words::k("{owner} said yes, so I’ll make you another: {title}."),
        &[("owner", owner), ("title", title)],
    )
}

fn done_words(kind: Kind) -> &'static str {
    match kind {
        // And asks once whether to change it; changing is not counted.
        Kind::Game => words::k(
            "It’s ready. I played it through first. Want a different twist, or faster? Just say and I’ll change it.",
        ),
        _ => words::k("It’s ready. I looked it over first. Want anything changed? Just say."),
    }
}

// ---------------------------------------------------------------- what is wanted

/// What can be made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// A small game.
    Game,
    /// A page.
    Page,
    /// A page about the one who asks.
    Intro,
}

impl Kind {
    /// The protocol's word.
    pub fn word(self) -> &'static str {
        match self {
            Kind::Game => "game",
            Kind::Page => "page",
            Kind::Intro => "intro",
        }
    }
    fn of(v: &Value) -> Option<Kind> {
        serde_json::from_value(v.clone()).ok()
    }
    /// What it is called, in English: for the model.
    pub fn english(self) -> &'static str {
        match self {
            Kind::Game => "little game",
            Kind::Page => "little page",
            Kind::Intro => "intro",
        }
    }
    /// What it is called.
    pub fn plain(self) -> &'static str {
        match self {
            Kind::Game => words::k("Little game"),
            Kind::Page => words::k("Little page"),
            Kind::Intro => words::k("Intro page"),
        }
    }
    fn on(self, p: &Profile) -> bool {
        match self {
            Kind::Game => p.skills.game,
            Kind::Page => p.skills.page,
            Kind::Intro => p.skills.intro,
        }
    }
    /// The fewest and the most questions before it is made.
    fn questions(self) -> (usize, usize) {
        match self {
            // Not asked first any more: the first version from what they said ("do not ask, just make the first version");
            // the page about them still needs its three.
            Kind::Game => (0, 0),
            Kind::Page => (0, 0),
            Kind::Intro => (3, 3),
        }
    }
}

/// The three of the page about them.
pub const INTRO_ASKS: [&str; 3] = [
    "What’s your name?",
    "What do you do?",
    "What would you like people to know about you?",
];

/// The question at a place when the model has none that will do.
fn own_question(l: Lang, kind: Kind, nth: usize) -> Value {
    let (q, o): (&str, &[(&str, &str)]) = match (kind, nth) {
        (Kind::Intro, n) => (INTRO_ASKS[n.min(2)], &[]),
        (Kind::Game, 0) => (
            words::k("What kind of game?"),
            &[
                (
                    words::k("Catch things"),
                    words::k("Things fall, and the more you catch the higher you score"),
                ),
                (
                    words::k("Dodge things"),
                    words::k("Move left and right, last as long as you can"),
                ),
                (
                    words::k("Tap fast"),
                    words::k("Quickest fingers, 30 seconds"),
                ),
            ],
        ),
        (Kind::Game, _) => (
            words::k("What should it look like?"),
            &[
                (words::k("Fruit and orchards"), words::k("Bright and sweet")),
                (
                    words::k("Stars at night"),
                    words::k("Deep blue sky, twinkling"),
                ),
                (words::k("Little animals"), words::k("Round, and they move")),
            ],
        ),
        (Kind::Page, 0) => (
            words::k("What is the page for?"),
            &[
                (
                    words::k("Invite people"),
                    words::k("A birthday or party, with time and place"),
                ),
                (
                    words::k("Make a checklist"),
                    words::k("Item by item, tick them off"),
                ),
                (
                    words::k("Surprise someone"),
                    words::k("A few words that come to life when opened"),
                ),
            ],
        ),
        (Kind::Page, _) => (words::k("What should it say?"), &[]),
    };
    let mut c = json!({ "kind": "clarify", "question": plain(l, q) });
    if !o.is_empty() {
        c["options"] = o
            .iter()
            .map(|(a, n)| json!({ "label": plain(l, a), "note": plain(l, n) }))
            .collect();
    }
    c
}

/// What is to be made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Want {
    /// Which.
    pub kind: Kind,
    /// Its name, without theirs.
    pub title: String,
    /// What they are called; empty: not known.
    pub name: String,
    /// What they want, in a sentence.
    pub ask: String,
    /// What they were asked, and what they said.
    pub qa: Vec<(String, String)>,
    /// What to change of the one there is.
    #[serde(default)]
    pub change: Option<String>,
}

impl Want {
    fn nothing() -> Want {
        Want {
            kind: Kind::Page,
            title: String::new(),
            name: String::new(),
            ask: String::new(),
            qa: vec![],
            change: None,
        }
    }
    /// What they said themselves.
    pub fn their_words(&self) -> String {
        let mut v: Vec<&str> = self.qa.iter().map(|x| x.1.as_str()).collect();
        v.extend(self.change.as_deref());
        v.push(&self.name);
        v.join("\n")
    }
    /// Without what the model put into words of it that is the person's to keep ([`keeps`]).
    fn without(&self, p: &Profile, kept: &[materials::Kept]) -> Want {
        let mut w = self.clone();
        let theirs = self.their_words();
        for t in [&mut w.title, &mut w.ask] {
            if keeps(p, kept, &theirs, t) {
                t.clear();
            }
        }
        w
    }
    /// As it is called: "Lin Xiao catches fruit".
    pub fn full_title(&self, l: Lang) -> String {
        let own = plain(l, self.kind.plain());
        let t = self.title.trim();
        let t = match (self.kind, t) {
            (Kind::Intro, "") => match self.qa.first() {
                Some((_, a)) if !a.trim().is_empty() => a.trim(),
                _ if !self.name.is_empty() => &self.name,
                _ => &own,
            },
            (_, "") => &own,
            (_, t) => t,
        };
        let whole = if self.kind == Kind::Game && !t.contains(&self.name) {
            words::t(l, "{name}’s {title}", &[("name", &self.name), ("title", t)])
        } else {
            t.into()
        };
        whole.chars().take(l.room(30)).collect()
    }
    /// Everything they said of it.
    pub fn said(&self) -> String {
        let mut v = vec![self.title.clone(), self.ask.clone()];
        v.extend(self.qa.iter().map(|x| x.1.clone()));
        v.extend(self.change.clone());
        v.join("\n")
    }
}

/// Whether a few words the model wrote say something of the person's to keep: a line of what it
/// knows of them, or six letters in a row of a file that is not "may be sent".
/// `theirs`: what the other person said themselves.
fn keeps(p: &Profile, kept: &[materials::Kept], theirs: &str, t: &str) -> bool {
    build_page::tells(p, theirs, t) || build_page::copies(p, kept, theirs, t, 6)
}

/// A thing being asked about before it is made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Asking {
    /// Which.
    pub kind: Kind,
    /// Answered already.
    pub qa: Vec<(String, String)>,
    /// Asked last.
    pub question: String,
    /// When.
    pub at_ms: i64,
}

/// What of the games goes on with one person (`clone_play`); forgotten with them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Play {
    /// Being asked about.
    pub asking: Option<Asking>,
    /// "Quiz me" going on.
    pub quiz: Option<super::build_quiz::Going>,
    /// The questions they had.
    pub quizzed: Vec<String>,
    /// When they were given the card to show around.
    pub recap_ms: i64,
}

impl Play {
    /// What is kept of a person.
    pub fn of(db: &PeopleDb, peer: &str) -> Play {
        db.with_conn(|c| {
            c.query_row(
                "SELECT json FROM clone_play WHERE peer = ?1",
                params![peer],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
        })
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default()
    }
    /// Keeps it.
    pub fn save(&self, db: &PeopleDb, peer: &str, now: i64) {
        let r = db.with_conn(|c| {
            c.execute(
                "INSERT INTO clone_play (peer, json, at_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(peer) DO UPDATE SET json = excluded.json, at_ms = excluded.at_ms",
                params![peer, json!(self).to_string(), now],
            )
            .map(|_| ())
        });
        if let Err(e) = r {
            eprintln!("clone: {e}");
        }
    }
}

// ---------------------------------------------------------------- how it stands

/// Why nothing more is made now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Full {
    /// Theirs are used up: mine to say.
    Visitor,
    /// Today's are.
    Day,
    /// Too much came to nothing today: not a change either.
    Tired,
}

/// The last thing made for someone, still to be opened.
#[derive(Debug, Clone, PartialEq)]
pub struct Last {
    /// The page.
    pub page_id: String,
    /// What it is.
    pub want: Want,
    /// Changed so often.
    pub changes: i64,
}

/// How making things stands for one person, at this moment.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Now {
    /// It may be done at all: the server's switch, the clone speaking by itself.
    pub on: bool,
    /// No more.
    pub full: Option<Full>,
    /// Being asked about.
    pub asking: Option<Asking>,
    /// What they have.
    pub last: Option<Last>,
    /// Theirs is being made, or waits.
    pub busy: bool,
    /// So many are before a new one.
    pub ahead: i64,
}

fn number<T: rusqlite::ToSql>(db: &PeopleDb, sql: &str, p: &[T]) -> i64 {
    db.with_conn(|c| {
        c.query_row(sql, rusqlite::params_from_iter(p), |r| r.get(0))
            .unwrap_or(i64::MAX)
    })
}

/// How many were made today, as the settings page counts (a change is none).
pub fn made_today(db: &PeopleDb, midnight: i64) -> i64 {
    number(
        db,
        "SELECT count(*) FROM clone_builds WHERE state = 'done' AND revises IS NULL AND done_ms >= ?1",
        &[midnight],
    )
}

/// When the day these are counted by began: UTC's, as the server counts.
fn utc_midnight(now: i64) -> i64 {
    midnight(now, 0)
}

/// Whether one more may be made for someone (before anything is spent), whichever
/// way they came: what is in line for them counts as made. `but`: the one it is asked for.
pub fn full(
    db: &PeopleDb,
    p: &Profile,
    account: &str,
    now: i64,
    but: Option<&str>,
) -> Option<Full> {
    let who = who_is(account);
    if too_many_failed(db, &who, utc_midnight(now)) || told_full(db, p, Some(&who), now) {
        return Some(Full::Tired);
    }
    let theirs = number(
        db,
        "SELECT count(*) FROM clone_builds WHERE who = ?1 AND revises IS NULL AND build_id <> ?2
           AND state IN ('done', 'held', 'queued', 'doing')",
        &[who.as_str(), but.unwrap_or("")],
    );
    let limit = i64::from(p.build_per_visitor);
    // The server counted more than is known here (woken again, another computer before).
    let told = db.kv(&full_key(&who)).and_then(|v| v.as_i64());
    let allowed = db.kv(&allowed_key(&who)).and_then(|v| v.as_i64());
    if allowed.is_none_or(|a| theirs >= a) && (theirs >= limit || told.is_some_and(|l| limit <= l))
    {
        return Some(Full::Visitor);
    }
    day_full(db, p, now, but).then_some(Full::Day)
}

fn full_key(who: &str) -> String {
    format!("clone_build_full|{who}")
}

/// So many of theirs in all may be made after I nodded to one more ([`nodded`]).
fn allowed_key(who: &str) -> String {
    format!("clone_build_allowed|{who}")
}

/// The server said that today's are used up, and I have not allowed more since.
fn told_full(db: &PeopleDb, p: &Profile, who: Option<&str>, now: i64) -> bool {
    db.kv(&day_key(who)).is_some_and(|v| {
        let until = v["until"].as_i64().unwrap_or(0);
        let limit = v["limit"].as_i64().unwrap_or(0);
        now < until && i64::from(p.build_daily_limit) <= limit
    })
}

/// Everyone's are used up for today.
fn day_full(db: &PeopleDb, p: &Profile, now: i64, but: Option<&str>) -> bool {
    let line = number(
        db,
        "SELECT count(*) FROM clone_builds WHERE state IN ('held', 'queued', 'doing')
           AND revises IS NULL AND build_id <> ?1",
        &[but.unwrap_or("")],
    );
    let most = i64::from(p.build_daily_limit).min(MOST_A_DAY);
    made_today(db, utc_midnight(now)).saturating_add(line) >= most || told_full(db, p, None, now)
}

fn too_many_failed(db: &PeopleDb, who: &str, midnight: i64) -> bool {
    let failed = "SELECT count(*) FROM clone_builds WHERE state = 'failed' AND done_ms >= ?1";
    let one = db.with_conn(|c| {
        c.query_row(
            &format!("{failed} AND who = ?2"),
            params![midnight, who],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(i64::MAX)
    });
    one >= FAILED_FOR_ONE || number(db, failed, &[midnight]) >= FAILED_FOR_ALL
}

/// What [`propose`] goes by. `direct`: the clone's words go without my nod just now.
pub fn stands(
    db: &PeopleDb,
    p: &Profile,
    peer: &str,
    account: &str,
    direct: bool,
    now: i64,
) -> Now {
    Now {
        on: direct && switch_on(db, Shots::desk()),
        full: full(db, p, account, now, None),
        asking: Play::of(db, peer)
            .asking
            .filter(|a| now - a.at_ms < ASKING_MS),
        last: last(db, peer, now),
        // On the web and as my contact they are one person.
        busy: number(
            db,
            "SELECT count(*) FROM clone_builds WHERE who = ?1 AND state IN ('held', 'queued', 'doing')",
            &[&who_is(account)],
        ) > 0,
        ahead: number::<i64>(
            db,
            "SELECT count(*) FROM clone_builds WHERE state IN ('queued', 'doing')",
            &[],
        ),
    }
}

/// The server's switch. "Screenshots only" needs the Mac's window to draw it.
fn switch_on(db: &PeopleDb, shots: &Shots) -> bool {
    match db.kv(BUILD).as_ref().and_then(Value::as_str) {
        Some("on") => true,
        Some("screenshot_only") => shots.there(),
        _ => false,
    }
}

fn last(db: &PeopleDb, peer: &str, now: i64) -> Option<Last> {
    let (page_id, want): (String, String) = db.with_conn(|c| {
        c.query_row(
            "SELECT page_id, want FROM clone_builds
             WHERE peer = ?1 AND state = 'done' AND page_id IS NOT NULL AND expires_ms > ?2 AND html <> ''
             ORDER BY done_ms DESC LIMIT 1",
            params![peer, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten()
    })?;
    Some(Last {
        want: serde_json::from_str(&want).ok()?,
        changes: number(
            db,
            "SELECT count(*) FROM clone_builds WHERE revises = ?1 AND state = 'done'",
            &[&page_id],
        ),
        page_id,
    })
}

/// What the model has to know of it to take it up again, before the conversation. `l`: the
/// language they talk in, which the title is put in.
pub fn told_model(b: &Now, name: &str, l: Lang) -> String {
    let mut s = String::new();
    if let Some(a) = &b.asking {
        let k = (a.kind.english(), a.kind.word());
        s.push_str(&format!(
            "You are asking the visitor about the {} they want made (page_kind={}): ",
            k.0, k.1
        ));
        for (q, x) in &a.qa {
            s.push_str(&format!(
                "asked \"{}\", they answered: {}; ",
                escape(q),
                theirs(name, x)
            ));
        }
        s.push_str(&format!(
            "the question just asked is \"{}\". If their message answers it, write kind build and page_kind {}; if they say they no longer want it or talk about something else, write what fits that.\n",
            escape(&a.question),
            k.1
        ));
    }
    if b.busy {
        s.push_str("One is being made for them now; it will be sent to them by itself when it is ready, and you can keep chatting meanwhile. If they ask for another new one: write kind build as usual, and in reply say in your own words that you will make the next one once this one is done.\n");
    }
    // What stops a new one, told before: it says so in its own words, which
    // [`propose`] takes; the written sentences are for when it did not write one.
    if !b.on || matches!(b.full, Some(Full::Day | Full::Tired)) {
        s.push_str("Nothing more can be made for them today. If they ask for one: write kind build as usual, and in reply say in your own words that it can't be done today and they can come back tomorrow; do not say you are starting on it, and keep chatting about other things.\n");
    } else if b.full == Some(Full::Visitor) {
        s.push_str("They have used up how many things you may make for them. If they still want one: write kind build as usual (CouchShip will ask), and in reply say in your own words that they have used them up and you will ask whether more can be made; do not say you are starting on it.\n");
    }
    if b.last.as_ref().is_some_and(|l| l.changes >= MOST_CHANGES) {
        s.push_str("The one made for them has already been changed many times and cannot be changed again. If they still want changes: write kind build and again true, and in reply say in your own words that it has been changed enough and you can make a new one if they like.\n");
    }
    if let Some(last) = &b.last {
        s.push_str(&format!(
            "Made for them: {} (page_kind={}). If they want it changed, write kind build and again true.\n",
            theirs(name, &last.want.full_title(l)),
            last.want.kind.word()
        ));
    }
    s
}

/// What the model is told it can propose, for the things that are on.
pub fn told_rules(p: &Profile, o: &str) -> String {
    let mut s = String::new();
    let on: Vec<String> = [Kind::Game, Kind::Page, Kind::Intro]
        .into_iter()
        .filter(|k| k.on(p))
        .map(|k| format!("{} (page_kind={})", k.english(), k.word()))
        .collect();
    if !on.is_empty() {
        s.push_str(&format!(
            "- build: they want you to make them something on the spot. You can make: {}. Only a single web page that works as soon as it is opened counts; topic is other. **Do not ask first: make the first version straight from what they just said.** title is its name, at most 10 characters in Chinese or 4 words in other languages, without their name (e.g. \"Catch the Fruit\"); ask says in one sentence what is wanted, and anything they did not say you decide the usual way, **without writing about {o}'s daily life or tastes**; reply is one sentence in your own words saying you are starting right away (e.g. \"OK, making it now, a minute or two\"). For an intro page CouchShip decides what to ask, so leave question empty. If they want the one already made changed, write again true. If while it is being made they ask how you do it or whether you opened Claude Code, tell the truth: you are writing a web page right now with Claude Code on {o}'s computer, and once it is ready it goes online for them to use.\n\
- If the web page they want cannot be made (it needs {o}'s projects, a backend, a login or a real app): still write build, with beyond true, question as the one thing to ask first, and reply saying in your own words why it can't be done and that it will go to {o}.\n\
- After two or three exchanges, offer once, from what you have talked about, something you can make on the spot (e.g. \"You run? Want me to make you a little pace calculator page?\"): write kind chat, and just mention it; write build once they say yes. Offer only once per conversation: if you offered earlier and they did not take it up, do not offer again.\n\
- If their replies are flat (\"mm\", \"oh\", \"fine\", \"just looking\" and the like): stop asking about the same thing, change the subject, and right away offer once something you can make on the spot, concrete enough to answer in one word (e.g. \"How about I make you a little game right now? Just name something you like.\"); this time you need not wait for two or three exchanges, and it counts as that one offer. If they answer \"OK\", \"sure\" or \"go\", write build straight away from what you have talked about.\n",
            on.join(", ")
        ));
    }
    if super::build_quiz::ready(p) {
        s.push_str("- quiz: they want you to quiz them, or another round: write kind quiz and leave the rest empty; CouchShip writes the questions, do not make up questions yourself. When their replies are flat you may also offer \"Want me to quiz you?\", and write quiz once they say yes.\n");
    }
    s
}

// ---------------------------------------------------------------- what comes of a proposal

fn said(l: Lang, s: &str) -> Decision {
    talk::fixed(plain(l, s), What::Said)
}

/// Not made, for a reason it was told before ([`told_model`]): its own words why when it wrote some that keep
/// nothing of the person's (they go through the one way out after this, as every word does), else the written ones.
fn own_or(got: &Value, a: &Around, written: String) -> String {
    got["reply"]
        .as_str()
        .map(str::trim)
        .filter(|r| {
            !r.is_empty() && r.chars().count() <= 200 && !keeps(a.profile, a.kept, a.theirs, r)
        })
        .map_or(written, String::from)
}

/// [`said`] in its own words.
fn told(got: &Value, a: &Around, s: &str) -> Decision {
    talk::fixed(own_or(got, a, plain(a.lang, s)), What::Said)
}

/// "Make me a..." as the model understood it: a question, what is begun, or why it is not.
pub(super) fn propose(got: &Value, a: &Around) -> Decision {
    let (p, b, l) = (a.profile, a.build, a.lang);
    if got["beyond"] == true {
        // Its own words why not and that it goes to the owner; else the written one.
        let own = got["reply"]
            .as_str()
            .map(str::trim)
            .filter(|r| !r.is_empty() && r.chars().count() <= 120 && !keeps(p, a.kept, a.theirs, r))
            .map(String::from);
        let mut d = talk::fixed(own.unwrap_or_else(|| beyond(l, a.owner)), What::Said);
        let card = cards::clarify(got).unwrap_or_else(
            || json!({ "kind": "clarify", "question": plain(l, "What should it be like?") }),
        );
        d.extra.card = card;
        return d;
    }
    let Some(kind) = Kind::of(&got["page_kind"]).or_else(|| b.asking.as_ref().map(|x| x.kind))
    else {
        return said(l, NOT_ON);
    };
    if !kind.on(p) {
        return said(l, NOT_ON);
    }
    if !b.on {
        return told(got, a, TODAY);
    }
    if b.busy {
        return told(got, a, BUSY);
    }
    let name = match a.name {
        // Not known: what they are called to the person then.
        n if words::row("Someone").is_some_and(|r| r.contains(&n)) => String::new(),
        n => cards::fit(&json!(n), 12, 24),
    };
    // A name that happens to be such a word (Dick) is a name; one that is meant as one is left out.
    let name = if page_check::is_a_name(&name) {
        name
    } else {
        String::new()
    };
    if got["again"] == true
        && let Some(last) = &b.last
    {
        if last.changes >= MOST_CHANGES {
            return told(got, a, CHANGED_ENOUGH);
        }
        if b.full == Some(Full::Tired) {
            return told(got, a, TODAY);
        }
        let mut want = last.want.clone();
        want.change = Some(a.asked.chars().take(500).collect());
        return begins(
            l,
            &plain(l, "OK, I’ll change it."),
            want,
            Some(last.page_id.clone()),
        );
    }
    // "Only saying one finds out there are none left" is worse after two questions than before.
    if matches!(b.full, Some(Full::Day | Full::Tired)) {
        return told(got, a, TODAY);
    }
    // Put into words by one who knows the person: nothing of them goes along with it.
    // Nor of a file that is not "may be sent", however nicely it was asked to put it there.
    let quiet = |t: String| {
        if keeps(p, a.kept, a.theirs, &t) {
            String::new()
        } else {
            t
        }
    };
    // A title with such a word in it would be turned back every time: then it has ours.
    let title = quiet(cards::fit(&got["title"], 14, 40));
    let title = if page_check::clean(&title) {
        title
    } else {
        String::new()
    };
    let mut want = Want {
        kind,
        title,
        name,
        ask: quiet(cards::fit(&got["ask"], 300, 600)),
        qa: b
            .asking
            .as_ref()
            .filter(|x| x.kind == kind)
            .map(|x| {
                let mut v = x.qa.clone();
                v.push((x.question.clone(), a.asked.chars().take(300).collect()));
                v
            })
            .unwrap_or_default(),
        change: None,
    };
    if b.full == Some(Full::Visitor) {
        if want.ask.is_empty() {
            want.ask = a.asked.chars().take(300).collect();
        }
        return talk::fixed(
            own_or(got, a, used_up(l, a.owner)),
            What::BuildMore { want },
        );
    }
    if want.ask.is_empty() {
        want.ask = quiet(a.asked.chars().take(300).collect());
    }
    let (least, most) = kind.questions();
    let nth = want.qa.len();
    let asked =
        cards::clarify(got).filter(|c| !keeps(p, a.kept, a.theirs, &cards::words(Lang::Zh, c)));
    if nth < least || (nth < most && asked.is_some()) {
        let card = match (kind, asked) {
            (Kind::Intro, _) | (_, None) => own_question(l, kind, nth),
            // Three choices each time; fewer, and it is ours.
            (Kind::Game, Some(c)) if c["options"].as_array().is_none_or(|o| o.len() < 2) => {
                own_question(l, kind, nth)
            }
            (_, Some(mut c)) => {
                if let Some(o) = c["options"].as_array_mut() {
                    o.truncate(3);
                }
                if let Some(m) = c.as_object_mut() {
                    m.remove("multi");
                }
                c
            }
        };
        let question = card["question"].as_str().unwrap_or("").to_string();
        let mut d = talk::carded(
            l,
            card,
            What::BuildAsked(Asking {
                kind,
                qa: want.qa,
                question: question.clone(),
                at_ms: a.now,
            }),
            false,
        );
        d.text = question;
        return d;
    }
    // Its own words that it begins, when it wrote some; else CouchShip's.
    let own = got["reply"]
        .as_str()
        .map(str::trim)
        .filter(|r| !r.is_empty() && r.chars().count() <= 120 && !keeps(p, a.kept, a.theirs, r))
        .map(String::from);
    let mut s = match kind {
        _ if own.is_some() => own.unwrap_or_default(),
        Kind::Intro => plain(l, "OK, I’ll make you an intro page."),
        Kind::Game if l == Lang::Zh && !want.name.is_empty() && !want.title.is_empty() => t(
            l,
            "OK, making {title} for {name}.",
            &[("title", &want.title), ("name", &want.name)],
        ),
        _ => t(l, "OK, making {title}.", &[("title", &want.full_title(l))]),
    };
    if b.ahead > 0 {
        let n = b.ahead.to_string();
        s.push_str(&t(
            l,
            " {n} ahead of you, then it’s your turn.",
            &[("n", &n)],
        ));
    }
    begins(l, &s, want, None)
}

/// "OK, making {what} for {name}." with the card that fills as it goes; its number comes with the row.
fn begins(l: Lang, text: &str, want: Want, revises: Option<String>) -> Decision {
    let mut d = talk::fixed(text.into(), What::Said);
    d.extra.card = json!({
        "kind": "build_run", "title": want.full_title(l), "page_kind": want.kind.word(),
    });
    d.what = What::Build { want, revises };
    d
}

/// Puts a thing in line; its number.
pub(super) fn enqueue(
    db: &PeopleDb,
    peer: &str,
    account: &str,
    want: &Want,
    revises: Option<&str>,
    extra: bool,
    now: i64,
) -> Result<String, String> {
    // Nodded to: begun once the words that say so have gone ([`let_begin`]).
    let state = if extra { "held" } else { "queued" };
    let id = new_id("bd").map_err(|e| e.to_string())?;
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO clone_builds (build_id, peer, account, who, want, state, revises, extra, at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                peer,
                account,
                who_is(account),
                json!(want).to_string(),
                state,
                revises,
                extra,
                now
            ],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })?;
    Ok(id)
}

/// What an answer leaves here before it goes: the number of a thing to make on its card.
pub(super) fn begin(
    db: &PeopleDb,
    peer: &str,
    account: &str,
    l: Lang,
    got: &mut Decision,
    now: i64,
) {
    let mut play = Play::of(db, peer);
    let was = play.clone();
    match &got.what {
        What::Build { want, revises } => {
            match enqueue(db, peer, account, want, revises.as_deref(), false, now) {
                Ok(id) => got.extra.card["build_id"] = json!(id),
                Err(e) => {
                    eprintln!("clone: {e}");
                    *got = said(l, TODAY);
                }
            }
            play.asking = None;
        }
        What::BuildAsked(a) => play.asking = Some(a.clone()),
        What::BuildMore { .. } => play.asking = None,
        _ => {}
    }
    if play != was {
        play.save(db, peer, now);
    }
}

/// "{name} wants your clone to make another one": mine to nod to.
pub(super) fn ask_me<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    name: &str,
    want: &Want,
    now: i64,
) {
    let who = owner(n.db());
    let (l, m) = (words::theirs(n.db(), peer), words::mine(n.db()));
    let many = Profile::load(n.db()).build_per_visitor.to_string();
    let what = match cards::fit(&json!(want.ask), 120, 200) {
        a if a.is_empty() => want.full_title(m),
        a => a,
    };
    let what = t(
        m,
        words::k("{kind}: {what}"),
        &[("kind", &plain(m, want.kind.plain())), ("what", &what)],
    );
    let mut s = Say::own(one_more(l, &who, &want.full_title(l)));
    s.extra.build = Some(want.clone());
    // What they want put on it speaks for me: my card says so. The page itself is looked at anyway.
    let asked = format!("{}\n{what}", want.full_title(m));
    s.extra.heed = super::english::names(&asked, &who)
        && net::caught(
            &asked,
            &net::Of {
                profile: &Profile::load(n.db()),
                owner: &who,
                name,
                asked: "",
                known: "",
                cited: ("", ""),
                mine: m,
                their_card: false,
            },
        );
    super::hold(
        n,
        &Hold {
            peer,
            say: &s,
            reason: "build",
            reply_to: None,
            kind: "build_more",
            title: &t(
                m,
                "{name} wants your clone to make one more",
                &[("name", name)],
            ),
            line: &t(
                m,
                words::k("{what}. Everyone gets {n} in all, and {name} has used theirs."),
                &[("what", &what), ("n", &many), ("name", name)],
            ),
            buttons: &[words::k("Not now|build"), words::k("Make it")],
        },
        now,
    );
}

/// My nod to one more: the server is told to let this one through for them (`POST
/// /v1/clone/builds/allow`, api-account 2.17), then it is in line, its card on the words that say
/// so. An error: why it cannot be now; nothing has changed then. `key`: the same nod again is the
/// same one.
pub(super) async fn nodded<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    peer: &str,
    want: &Want,
    key: &str,
    now: i64,
) -> Result<Value, &'static str> {
    let again = words::k("That didn’t work. Tap to try again.");
    let account = {
        let n = node.lock().await;
        let db = n.db();
        if !super::on(db, n.device_id()) {
            return Err(words::k(
                "Your clone is offline. Tap again once it’s online.",
            ));
        }
        if !(switch_on(db, Shots::desk()) && crate::ask_take::auto_reply(db)) {
            return Err(words::k("It can’t make things on the spot right now"));
        }
        let account =
            account_of(db, peer).ok_or(words::k("This person can’t be found any more"))?;
        let p = Profile::load(db);
        if day_full(db, &p, now, None) || too_many_failed(db, &who_is(&account), utc_midnight(now))
        {
            return Err(words::k("It has made enough today. Try again tomorrow"));
        }
        account
    };
    let b = json!({ "visitor_account": account, "client_id": key });
    let left = match api.call("POST", "/v1/clone/builds/allow", Some(b)).await {
        Ok(r) if r.status < 300 => r.body["builds_left"].as_i64(),
        Ok(r) => {
            eprintln!("clone: one more allowed answered {}", r.status);
            return Err(match r.status {
                404 => words::k("They can no longer receive this"),
                _ => again,
            });
        }
        Err(e) => {
            eprintln!("clone: one more allowed: {e}");
            return Err(again);
        }
    };
    let n = node.lock().await;
    let db = n.db();
    let who = who_is(&account);
    let theirs = number(
        db,
        "SELECT count(*) FROM clone_builds WHERE who = ?1 AND state = 'done' AND revises IS NULL",
        &[&who],
    );
    // As the server counts: so many more than there are. None: no limit there.
    let _ = db.set_kv(
        &allowed_key(&who),
        &json!(theirs + left.unwrap_or(1).max(1)),
    );
    let id = enqueue(db, peer, &account, want, None, true, now).map_err(|e| {
        eprintln!("clone: {e}");
        again
    })?;
    Ok(json!({
        "kind": "build_run", "build_id": id, "title": want.full_title(words::theirs(db, peer)),
        "page_kind": want.kind.word(),
    }))
}

/// The words about it went: it may begin.
pub(super) fn let_begin(db: &PeopleDb, build_id: &str) {
    set(db, build_id, "queued", 0);
}

/// Not begun after all (the words about it did not go).
pub(super) fn take_back(db: &PeopleDb, build_id: &str) {
    set(db, build_id, "dropped", 0);
}

fn account_of(db: &PeopleDb, peer: &str) -> Option<String> {
    if !peer.starts_with("web:") {
        return Some(peer.into());
    }
    db.conversation(peer)
        .iter()
        .rev()
        .find(|m| m.dir == "in" && m.by.as_deref() == Some("human"))
        .map(|m| m.from_account.clone())
}

// ---------------------------------------------------------------- the one being made

/// A thing in line.
#[derive(Debug, Clone)]
struct Row {
    /// The language of the one it is for.
    lang: Lang,
    id: String,
    peer: String,
    account: String,
    who: String,
    want: Want,
    revises: Option<String>,
    tries: i64,
    at_ms: i64,
    /// Written and on its way to the server when this computer stopped: handed in again as it was.
    saved: Option<Saved>,
}

/// A page as it is handed in: kept before it goes, under the number it goes by, so that a computer
/// that stops halfway hands in the same one and nothing is written or counted twice.
#[derive(Debug, Clone)]
struct Saved {
    client_id: String,
    html: String,
    shot: Option<Vec<u8>>,
}

fn change(db: &PeopleDb, sql: &str, p: impl rusqlite::Params) -> usize {
    db.with_conn(|c| c.execute(sql, p)).unwrap_or_else(|e| {
        eprintln!("clone: {e}");
        0
    })
}

fn set(db: &PeopleDb, id: &str, state: &str, done: i64) {
    change(
        db,
        "UPDATE clone_builds SET state = ?2, done_ms = ?3
         WHERE build_id = ?1 AND state IN ('held', 'queued', 'doing')",
        params![id, state, done],
    );
}

const COLUMNS: &str =
    "build_id, peer, account, who, want, revises, tries, at_ms, client_id, html, shot";

/// Those in line, the first one first.
fn in_line(db: &PeopleDb, only_next: bool) -> Vec<Row> {
    let sql = format!(
        "SELECT {COLUMNS} FROM clone_builds WHERE state = 'queued' ORDER BY at_ms, rowid LIMIT {}",
        if only_next { 1 } else { 100 }
    );
    let rows: Vec<(Row, String)> = db.with_conn(|c| {
        c.prepare(&sql)
            .and_then(|mut q| {
                q.query_map([], |r| {
                    let client: Option<String> = r.get(8)?;
                    let html: String = r.get(9)?;
                    let shot: Option<Vec<u8>> = r.get(10)?;
                    Ok((
                        Row {
                            lang: Lang::Zh,
                            id: r.get(0)?,
                            peer: r.get(1)?,
                            account: r.get(2)?,
                            who: r.get(3)?,
                            want: Want::nothing(),
                            revises: r.get(5)?,
                            tries: r.get(6)?,
                            at_ms: r.get(7)?,
                            saved: client.map(|client_id| Saved {
                                client_id,
                                html,
                                shot,
                            }),
                        },
                        r.get::<_, String>(4)?,
                    ))
                })
                .map(|v| v.flatten().collect())
            })
            .unwrap_or_default()
    });
    rows.into_iter()
        .filter_map(|(mut r, want)| match serde_json::from_str(&want) {
            Ok(w) => {
                r.want = w;
                r.lang = words::theirs(db, &r.peer);
                Some(r)
            }
            Err(e) => {
                eprintln!("clone: {e}");
                set(db, &r.id, "dropped", 0);
                None
            }
        })
        .collect()
}

/// What a core that stopped halfway was making is in line again; what it had not said yet it would
/// make is not made (my nod still waits).
pub(super) fn settle(db: &PeopleDb) {
    db.with_conn(|c| {
        let _ = c.execute_batch(
            "UPDATE clone_builds SET state = 'queued' WHERE state = 'doing';
             UPDATE clone_builds SET state = 'dropped' WHERE state = 'held';",
        );
    });
}

/// What the Mac's window and the clock are to [`make_next`].
pub struct Kit<'a> {
    /// Who draws.
    pub shots: &'a Shots,
    /// How often it is looked at how far it is, and whether it is wanted still.
    pub look: Duration,
    /// How often a half-written page is drawn (15 seconds).
    pub draw: Duration,
    /// How often those who wait are shown that it goes on: their page gives up on a card that
    /// says nothing new for ten minutes.
    pub alive: Duration,
    /// The first wait before the server is asked again.
    pub again: Duration,
}

impl Default for Kit<'_> {
    fn default() -> Self {
        Kit {
            shots: Shots::desk(),
            look: Duration::from_secs(1),
            draw: Duration::from_secs(15),
            alive: Duration::from_secs(4 * 60),
            again: Duration::from_secs(5),
        }
    }
}

/// Half-written pages drawn at most.
const DRAWN: usize = 4;

/// What [`make_next`] came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Came {
    /// There was nothing to make.
    Nothing,
    /// There is something to make or to say, but not now (no network).
    Later,
    /// One was made, or it was said that it was not.
    Did,
}

static STIR: OnceLock<Notify> = OnceLock::new();

/// Looks for something to make now.
pub(super) fn stir() {
    STIR.get_or_init(Notify::new).notify_one();
}

/// One after the other, beside the rounds, for as long as the clone's loop runs.
pub(super) async fn run<A, P, R, C>(node: &Mutex<Node<A, P>>, api: &C, ai: &R, env: &Env)
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let woken = STIR.get_or_init(Notify::new);
    loop {
        let ready = node.lock().await.status() == Status::Ready;
        let came = if ready {
            make_next(node, api, ai, env, &Kit::default()).await
        } else {
            Came::Nothing
        };
        let wait = match came {
            Came::Did => continue,
            Came::Later => Duration::from_secs(15),
            Came::Nothing => {
                if ready {
                    super::build_quiz::first(node, ai, env).await;
                }
                Duration::from_secs(600)
            }
        };
        tokio::select! {
            () = woken.notified() => {}
            () = tokio::time::sleep(wait) => {}
        }
    }
}

/// How a thing ended when no page came of it.
enum Off {
    /// It cannot be made: said, counted among those that came to nothing.
    Failed,
    /// Not their doing nor the page's (out of quota, the service away): said, not counted.
    NotNow(&'static str),
    /// Theirs are used up at the server: mine to say.
    UsedUp,
    /// I took them over, put it offline, woke it anew: the clone says nothing more, only their card
    /// is closed.
    Cut,
    /// They were forgotten while it was made: counted and closed there ([`forget`]).
    Gone,
    /// It lives on another computer now: nothing of this one's goes any more.
    Moved,
    /// Written, and the server could not be reached: handed in again as it is.
    Later,
}

/// Why a thing is not to go on at this moment, as it is kept here.
fn cut(db: &PeopleDb, device: &str, row: &Row) -> Option<Off> {
    let there = number(
        db,
        "SELECT count(*) FROM clone_builds WHERE build_id = ?1 AND state IN ('queued', 'doing') AND peer <> ''",
        &[&row.id],
    );
    if there != 1 {
        Some(Off::Gone)
    } else if db.kv(AWAKE) != Some(json!(true)) || db.kv(ONLINE) != Some(json!(true)) {
        Some(Off::Cut)
    } else if !home_here(db, device) {
        Some(Off::Moved)
    } else if tier_of(db, &row.peer) == Tier::Me || !crate::ask_take::is_contact(db, &row.peer) {
        Some(Off::Cut)
    } else {
        None
    }
}

/// The clone lives on another computer, says the server: what was in line here is nobody's.
fn moved_away(db: &PeopleDb, device: &str) -> bool {
    let away = db
        .kv(super::HOME)
        .is_some_and(|h| h.is_string() && h != json!(device));
    if away {
        db.with_conn(|c| {
            let _ = c.execute_batch(
                "UPDATE clone_builds SET state = 'dropped' WHERE state IN ('held', 'queued', 'doing');
                 DELETE FROM clone_build_owed;",
            );
        });
    }
    away
}

/// Makes the next thing in line and gives it to whom it is for. `kit`: who draws, how often it is
/// looked at.
pub async fn make_next<A, P, R, C>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    ai: &R,
    env: &Env,
    kit: &Kit<'_>,
) -> Came
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let owed = pay(node, api, env).await;
    let nothing = if owed { Came::Later } else { Came::Nothing };
    if in_line(node.lock().await.db(), true).is_empty() {
        return nothing;
    }
    let now = (env.now)();
    let g = super::check(node, api, now).await;
    let row = {
        let n = node.lock().await;
        if !g.read {
            return Came::Later;
        }
        if moved_away(n.db(), n.device_id()) {
            return Came::Nothing;
        }
        if n.db().kv(super::UNSENT) == Some(json!("home")) {
            // Woken here a moment ago, and the server does not know yet.
            return Came::Later;
        }
        in_line(n.db(), true).into_iter().next()
    };
    let Some(row) = row else { return nothing };
    // What it changes may have been put away, or held back, since it was made.
    let put_away = match (&row.revises, &row.saved) {
        (Some(page), None) => match open_there(api, page).await {
            Some(open) => !open,
            None => return Came::Later,
        },
        _ => false,
    };
    let off = {
        let n = node.lock().await;
        let db = n.db();
        let p = Profile::load(db);
        // Counted once more: what was made meanwhile for them, for everyone.
        let full = match (&row.revises, &row.saved) {
            (_, Some(_)) => None,
            (Some(_), _) => too_many_failed(db, &row.who, utc_midnight(now)).then_some(Full::Tired),
            _ => full(db, &p, &row.account, now, Some(&row.id)),
        };
        if let Some(o) = cut(db, n.device_id(), &row) {
            Some(o)
        } else if put_away {
            Some(Off::NotNow(PUT_AWAY))
        } else if !g.direct
            || !switch_on(db, kit.shots)
            || (row.tries >= 2 && row.saved.is_none())
            || matches!(full, Some(Full::Day | Full::Tired))
        {
            Some(Off::NotNow(TODAY))
        } else if full == Some(Full::Visitor) {
            Some(Off::UsedUp)
        } else if now - row.at_ms > OLD_MS {
            Some(Off::NotNow(words::k(
                "That one didn’t get made. If you still want it, tell me and I’ll start over.",
            )))
        } else {
            let taken = change(
                db,
                "UPDATE clone_builds SET state = 'doing', tries = tries + 1
                 WHERE build_id = ?1 AND state = 'queued'",
                params![row.id],
            );
            (taken != 1).then_some(Off::Gone)
        }
    };
    if let Some(page) = row.revises.as_deref().filter(|_| put_away) {
        let_go_of(node.lock().await.db(), page);
    }
    let off = match off {
        Some(o) => o,
        None => match make(node, api, ai, env, kit, &row).await {
            Ok(()) => {
                pay(node, api, env).await;
                return Came::Did;
            }
            Err(o) => o,
        },
    };
    let came = ended(node, env, &row, off).await;
    pay(node, api, env).await;
    came
}

/// What is said and kept of a thing no page came of.
async fn ended<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    env: &Env,
    row: &Row,
    off: Off,
) -> Came {
    let now = (env.now)();
    let mut n = node.lock().await;
    let m = words::mine(n.db());
    let title = row.want.full_title(m);
    let name = name_of(n.db(), &row.peer);
    let who = owner(n.db());
    let (state, text) = match off {
        Off::Later => {
            change(
                n.db(),
                "UPDATE clone_builds SET state = 'queued' WHERE build_id = ?1 AND state = 'doing'",
                params![row.id],
            );
            return Came::Later;
        }
        Off::Gone => return Came::Did,
        Off::Moved => {
            moved_away(n.db(), n.device_id());
            set(n.db(), &row.id, "dropped", now);
            return Came::Did;
        }
        Off::Failed => ("failed", plain(row.lang, FAILED)),
        Off::NotNow(s) => ("dropped", plain(row.lang, s)),
        Off::UsedUp => ("dropped", used_up(row.lang, &who)),
        // The clone has no say any more: the card closes without a word.
        Off::Cut => ("dropped", String::new()),
    };
    set(n.db(), &row.id, state, now);
    owe(
        n.db(),
        &row.id,
        &row.peer,
        &text,
        &failed_card(row),
        &[],
        now,
    );
    if matches!(off, Off::UsedUp) {
        ask_me(&mut n, &row.peer, &name, &row.want, now);
    }
    (env.log)(
        &words::line(
            m,
            words::k("Couldn’t make “{title}” for {name}"),
            &[("name", &name), ("title", &title)],
        ),
        &name,
        &who_is(&row.peer),
    );
    drop(n);
    wake();
    Came::Did
}

fn run_card(row: &Row, steps: &Value) -> Value {
    let mut c = json!({
        "kind": "build_run", "build_id": row.id, "title": row.want.full_title(row.lang),
        "page_kind": row.want.kind.word(),
    });
    if steps.is_array() {
        c["steps"] = steps.clone();
    }
    c
}

fn failed_card(row: &Row) -> Value {
    let mut c = run_card(row, &Value::Null);
    c["state"] = json!("failed");
    c
}

// ---------------------------------------------------------------- what they are still owed

/// How it came out, kept until they have it: a card that says "making it" must not be left so. One
/// for each thing, the last word of it.
fn owe(
    db: &PeopleDb,
    build_id: &str,
    peer: &str,
    text: &str,
    card: &Value,
    files: &[Value],
    now: i64,
) {
    change(
        db,
        "INSERT INTO clone_build_owed (build_id, peer, client_id, text, card, files, at_ms, next_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)
         ON CONFLICT(build_id) DO UPDATE SET client_id = excluded.client_id, text = excluded.text,
           card = excluded.card, files = excluded.files, at_ms = excluded.at_ms, next_ms = 0, tries = 0",
        params![
            build_id,
            peer,
            new_id("rc").unwrap_or_else(|_| format!("rc_{build_id}")),
            text,
            card.to_string(),
            json!(files).to_string(),
            now
        ],
    );
}

/// A day; by then their page has long said "that did not work out".
const OWED_MS: i64 = 86_400_000;

struct Owed {
    build_id: String,
    peer: String,
    client_id: String,
    text: String,
    card: Value,
    files: Vec<Value>,
    at_ms: i64,
    tries: i64,
}

/// Says what is owed; whether something is left. Words go only while the clone may speak to them;
/// a card that closes goes whatever was decided since (a visitor's server takes none from a clone
/// that is offline: then it waits, and their page closes it by itself after ten minutes).
pub(super) async fn pay<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
) -> bool {
    let now = (env.now)();
    let rows: Vec<Owed> = {
        let n = node.lock().await;
        change(
            n.db(),
            "DELETE FROM clone_build_owed WHERE at_ms < ?1",
            params![now - OWED_MS],
        );
        n.db().with_conn(|c| {
            c.prepare(
                "SELECT build_id, peer, client_id, text, card, files, at_ms, tries FROM clone_build_owed
                 WHERE next_ms <= ?1 ORDER BY rowid",
            )
            .and_then(|mut q| {
                q.query_map(params![now], |r| {
                    Ok(Owed {
                        build_id: r.get(0)?,
                        peer: r.get(1)?,
                        client_id: r.get(2)?,
                        text: r.get(3)?,
                        card: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or(Value::Null),
                        files: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
                        at_ms: r.get(6)?,
                        tries: r.get(7)?,
                    })
                })
                .map(|v| v.flatten().collect())
            })
            .unwrap_or_default()
        })
    };
    if !rows.is_empty() {
        let g = super::check(node, api, now).await;
        if !g.read {
            return true;
        }
        {
            let n = node.lock().await;
            if moved_away(n.db(), n.device_id()) {
                return false;
            }
        }
        for mut o in rows {
            let done = pay_one(node, api, g, &mut o, now).await;
            let n = node.lock().await;
            if done {
                // A newer word of the same thing may have taken its place meanwhile.
                change(
                    n.db(),
                    "DELETE FROM clone_build_owed WHERE build_id = ?1 AND client_id = ?2",
                    params![o.build_id, o.client_id],
                );
            } else {
                let wait = (5_000i64 << o.tries.clamp(0, 6)).min(60_000);
                change(
                    n.db(),
                    "UPDATE clone_build_owed SET tries = tries + 1, next_ms = ?3
                     WHERE build_id = ?1 AND client_id = ?2",
                    params![o.build_id, o.client_id, now + wait],
                );
            }
        }
    }
    let n = node.lock().await;
    number::<i64>(n.db(), "SELECT count(*) FROM clone_build_owed", &[]) > 0
}

/// One of them; whether it is off the list.
async fn pay_one<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    g: super::Gate,
    o: &mut Owed,
    now: i64,
) -> bool {
    {
        let n = node.lock().await;
        let db = n.db();
        if tier_of(db, &o.peer) == Tier::Me || super::memory::forgotten_at(db, &o.peer) >= o.at_ms {
            // Mine to talk with now, or nobody it knows: no word, only what became of it.
            o.text.clear();
        }
    }
    let extra = Extra {
        card: o.card.clone(),
        bare: o.text.is_empty(),
        ..Extra::default()
    };
    if o.peer.starts_with("web:") {
        {
            // "OK, making you..." has not gone yet: not before it.
            let n = node.lock().await;
            let first = number(
                n.db(),
                "SELECT count(*) FROM clone_unsent WHERE peer = ?1 AND tries >= 0",
                &[o.peer.as_str()],
            );
            if first > 0 && g.on {
                return false;
            }
        }
        let b = json!({ "text": o.text, "client_id": o.client_id, "extra": extra });
        return match post_web(api, &o.peer, &b, o.files.clone(), "clone").await {
            super::Went::Yes => true,
            super::Went::Never(e) => {
                eprintln!("clone: what became of a page: {e}");
                true
            }
            super::Went::Offline | super::Went::Later(_) => false,
        };
    }
    let mut n = node.lock().await;
    if !crate::ask_take::is_contact(n.db(), &o.peer) {
        return true;
    }
    if !o.text.is_empty() && !(g.on && g.direct) {
        return false;
    }
    let kept = json!(extra).to_string();
    let speaks = !o.text.is_empty();
    let also = |c: &rusqlite::Connection, id: &str| {
        // Looked at again as it goes, like its other words; a card that closes goes as it is.
        if speaks {
            c.execute(
                "INSERT INTO clone_auto (msg_id, extra) VALUES (?1, ?2)",
                params![id, kept],
            )
            .map_err(|e| e.to_string())?;
        }
        c.execute(
            "DELETE FROM clone_build_owed WHERE build_id = ?1 AND client_id = ?2",
            params![o.build_id, o.client_id],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    };
    let mut w = Words {
        text: &o.text,
        card: Some(&extra.card),
        files: o.files.clone(),
        ..Words::default()
    };
    let r = if speaks {
        say(&mut n, &o.peer, w, None, now, &also)
    } else {
        w.files.clear();
        quietly(&mut n, &o.peer, &extra.card, now, &also)
    };
    match r {
        Ok(_) => true,
        Err(e) => {
            eprintln!("clone: what was made could not be told: {e}");
            false
        }
    }
}

/// A card alone to a contact: it rings nobody.
fn quietly<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    card: &Value,
    now: i64,
    also: &dyn Fn(&rusqlite::Connection, &str) -> Result<(), String>,
) -> Result<String, String> {
    let p = json!({ "type": "chat.say", "text": "", "by": "clone", "card": card });
    n.queue_with(None, peer, p, "none", vec![], None, now, also)
}

/// The picture where the sentence can point to it; none: it goes without.
async fn put_shot<C: Api>(api: &C, l: Lang, peer: &str, jpeg: &[u8], now: i64) -> Option<Value> {
    let name = plain(l, "screenshot.jpg");
    let name = name.as_str();
    if let Some(t) = peer.strip_prefix("web:") {
        let at = format!("/v1/web/threads/{t}/files");
        let r = api.upload(&at, name, jpeg.to_vec()).await.ok()?;
        return (r.status < 300)
            .then(|| r.body["file_id"].as_str().map(|f| json!(f)))
            .flatten();
    }
    let mut up = give::Up {
        sha256: hex(Sha256::digest(jpeg).as_slice()),
        at_ms: now,
        ..give::Up::default()
    };
    match give::to_contact(api, name, jpeg, &mut up).await {
        Ok(v) => Some(v),
        Err(_) => {
            give::drop_blob(api, &up).await;
            None
        }
    }
}

// ---------------------------------------------------------------- writing it

/// What the other person sees of it while it is made.
struct Shown {
    steps: Value,
    drawn: usize,
    /// When the next one is drawn.
    draw_at: tokio::time::Instant,
    /// When those who wait are shown that it goes on.
    alive_at: tokio::time::Instant,
    last: String,
    /// The words of the pictures looked at so far, nothing found in them.
    clean: HashSet<String>,
}

/// What of the person may not be in the page ([`build_page::keeps_back`]), looked for beside the
/// rest: a long page against two megabytes of files takes its time.
#[derive(Clone)]
struct Hush(Arc<Kept>);

struct Kept {
    p: Profile,
    kept: Vec<materials::Kept>,
    told: Vec<String>,
    open: String,
    title: String,
}

impl Hush {
    async fn look(&self, html: &str) -> Option<Problem> {
        let (k, html) = (self.0.clone(), html.to_string());
        tokio::task::spawn_blocking(move || {
            build_page::keeps_back(&k.p, &k.kept, &k.told, &k.open, &k.title, &html)
        })
        .await
        // Not looked at: not let through.
        .unwrap_or_else(|_| Some(build_page::unread()))
    }
}

#[allow(clippy::too_many_lines)]
async fn make<A, P, R, C>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    ai: &R,
    env: &Env,
    kit: &Kit<'_>,
    row: &Row,
) -> Result<(), Off>
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let kind = row.want.kind;
    let mut before = Before::default();
    let mut first = 0;
    // Handed in as it was before this computer stopped, not written again.
    if let Some(s) = &row.saved {
        match publish(node, api, env, kit, row, s).await {
            Ok(page) => {
                given_to(node, api, env, row, s, page).await;
                return Ok(());
            }
            Err(Not::Off(o)) => return Err(o),
            Err(Not::Wrong(wrong)) => {
                before = Before {
                    html: s.html.clone(),
                    wrong,
                };
                first = 1;
            }
        }
    }
    let line = match api.call("GET", "/v1/clone/settings", None).await {
        Ok(r) if r.status == 200 => cards::line(&r.body["card_one_liner"], 200),
        _ => String::new(),
    };
    let who = {
        let n = node.lock().await;
        if let Some(id) = row.revises.as_ref().filter(|_| first == 0) {
            before.html = html_of(n.db(), id);
        }
        owner(n.db())
    };
    let began = tokio::time::Instant::now();
    let mut shown = Shown {
        steps: Value::Null,
        drawn: 0,
        draw_at: began + kit.draw,
        alive_at: began + kit.alive,
        last: String::new(),
        clean: HashSet::new(),
    };
    for nth in first..WRITES {
        let (p, kept, told) = {
            let n = node.lock().await;
            if let Some(o) = cut(n.db(), n.device_id(), row) {
                return Err(o);
            }
            (
                Profile::load(n.db()),
                materials::kept(n.db()),
                talk::told(n.db(), &row.peer, &row.account),
            )
        };
        let (w, l) = (row.want.clone(), line.clone());
        // Files of two megabytes are read through: beside the rest.
        let ready = tokio::task::spawn_blocking(move || {
            // What they want was put into words by one who has all of it in front of it; a file may
            // have been taken back since.
            let want = w.without(&p, &kept);
            let given = build_page::can_send(&p, &kept, &want);
            // What they said themselves, what is "may be sent", the person's line anyone sees on the page
            // they talk on. Nothing the model put into words.
            let mut open = want.their_words();
            for x in given.iter().map(|x| x.1.as_str()).chain([l.as_str()]) {
                open.push('\n');
                open.push_str(x);
            }
            (p, kept, want, given, open)
        });
        let Ok((p, kept, want, given, open)) = ready.await else {
            return Err(Off::NotNow(TODAY));
        };
        let job = Job {
            purpose: Purpose::Build,
            system: build_page::system(kind, row.lang),
            prompt: build_page::prompt(&want, &who, &line, &given, &before, row.lang),
            want_json: false,
            ask_id: None,
            peer: Some(row.peer.clone()),
        };
        let title = want.full_title(row.lang);
        let over = Over {
            node,
            ai,
            env,
            row,
            wanted: format!("{}\n{}", want.their_words(), want.ask),
            given: given
                .iter()
                .map(|x| x.1.as_str())
                .collect::<Vec<_>>()
                .join("\n"),
            title: &title,
        };
        let hush = Hush(Arc::new(Kept {
            p,
            kept,
            told,
            open,
            title: title.clone(),
        }));
        let draft = Arc::new(StdMutex::new(String::new()));
        let into = draft.clone();
        let watch: crate::quiet_ai::Watch = Arc::new(move |s| {
            let mut d = into.lock().unwrap_or_else(|e| e.into_inner());
            match s {
                Seen::Begins => d.clear(),
                // More than any page: not kept.
                Seen::Words(t) if d.len() < 2 * page_check::max_bytes() => d.push_str(t),
                Seen::Words(_) => {}
            }
        });
        let so_far = || draft.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let wrote = std::time::Instant::now();
        let r = {
            let looking = async {
                loop {
                    tokio::time::sleep(kit.look).await;
                    {
                        let n = node.lock().await;
                        if let Some(o) = cut(n.db(), n.device_id(), row) {
                            return o;
                        }
                    }
                    let text = so_far();
                    if nth == 0 {
                        let mut p = build_page::progress(&text);
                        build_page::only_fit(&mut p, &who, row.lang);
                        shown.steps = build_page::steps(&p, row.lang, kind, false, "");
                    }
                    let half = half_drawn(kit, &mut shown, &text, &want, &hush, &over);
                    let jpeg = tokio::select! {
                        j = half => j,
                        o = wanted_still(node, kit, row) => return o,
                    };
                    show(node, api, env, row, &mut shown, jpeg).await;
                    if tokio::time::Instant::now() >= shown.alive_at {
                        shown.alive_at += kit.alive;
                        still_going(node, api, env, row, &shown.steps).await;
                    }
                }
            };
            // Given up, the run is dropped: its processes end with it ([`crate::quiet_ai`]).
            tokio::select! {
                r = ai.run_seen(job.clone(), watch) => Ok(r),
                o = looking => Err(o),
            }
        };
        let now = (env.now)();
        let ms = wrote.elapsed().as_millis() as i64;
        let spent = match &r {
            Ok(Ok(x)) => x.spent.clone(),
            Ok(Err(f)) => f.spent.clone(),
            Err(_) => vec![guessed(
                &job,
                &so_far(),
                crate::usage::Tokens::default(),
                ms,
            )],
        };
        for c in record(node.lock().await.db(), &job, &spent, now) {
            (env.on_run)(c);
        }
        let text = match r {
            Err(o) => return Err(o),
            Ok(Ok(x)) => x.text,
            Ok(Err(f)) => {
                eprintln!("clone: a page was not written: {:?}", f.trouble);
                return Err(match f.trouble {
                    Trouble::Quota { .. } | Trouble::Busy => Off::NotNow(TODAY),
                    _ => Off::Failed,
                });
            }
        };
        // "Play it myself first": the looks, the picture, the server.
        let mut steps = build_page::progress(&text);
        build_page::only_fit(&mut steps, &who, row.lang);
        if nth == 0 || shown.steps.is_null() {
            shown.steps = build_page::steps(&steps, row.lang, kind, true, "");
            show(node, api, env, row, &mut shown, None).await;
        }
        let html = build_page::page_of(&text).unwrap_or_default();
        let mut wrong = page_check::look(&title, &html, &want.name).await;
        wrong.extend(hush.look(&html).await);
        if wrong.is_empty() {
            // What it says, once more and by one who reads: last, before anybody sees it.
            tokio::select! {
                r = over.look(&html, true) => wrong.extend(r?),
                o = wanted_still(node, kit, row) => return Err(o),
            }
        }
        let came = if wrong.is_empty() {
            let s = Saved {
                client_id: new_id("build").map_err(|_| Off::NotNow(TODAY))?,
                shot: kit.shots.render(&html).await,
                html: html.clone(),
            };
            let kept = change(
                node.lock().await.db(),
                "UPDATE clone_builds SET client_id = ?2, html = ?3, shot = ?4
                 WHERE build_id = ?1 AND state = 'doing' AND peer <> ''",
                params![row.id, s.client_id, s.html, s.shot],
            );
            if kept != 1 {
                return Err(Off::Gone);
            }
            publish(node, api, env, kit, row, &s)
                .await
                .map(|page| (page, s))
        } else {
            Err(Not::Wrong(wrong))
        };
        match came {
            Ok((page, s)) => {
                given_to(node, api, env, row, &s, page).await;
                return Ok(());
            }
            Err(Not::Off(o)) => return Err(o),
            Err(Not::Wrong(w)) => {
                let why: Vec<&str> = w.iter().map(|p| p.reason.as_str()).collect();
                eprintln!("clone: a page did not pass ({})", why.join(", "));
                let all = std::mem::take(&mut before.html);
                before = Before {
                    html: if html.is_empty() { all } else { html },
                    wrong: w,
                };
                shown.steps = build_page::steps(
                    &steps,
                    row.lang,
                    kind,
                    true,
                    words::k("A few things are off, fixing them"),
                );
                show(node, api, env, row, &mut shown, None).await;
            }
        }
    }
    Err(Off::Failed)
}

/// Comes back only when the thing is not to go on ([`cut`]).
async fn wanted_still<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    kit: &Kit<'_>,
    row: &Row,
) -> Off {
    loop {
        tokio::time::sleep(kit.look).await;
        let n = node.lock().await;
        if let Some(o) = cut(n.db(), n.device_id(), row) {
            return o;
        }
    }
}

/// The last look at what a page says ([`net::page_job`]), a part of its words after the other.
struct Over<'a, A: Api, P: Phones, R> {
    node: &'a Mutex<Node<A, P>>,
    ai: &'a R,
    env: &'a Env,
    row: &'a Row,
    wanted: String,
    given: String,
    title: &'a str,
}

impl<A: Api, P: Phones, R: Runner> Over<'_, A, P, R> {
    async fn with(&self, parts: Vec<String>) -> net::Page {
        let n = self.node.lock().await;
        net::page(
            parts,
            self.row.want.kind.english(),
            &self.wanted,
            &self.given,
            &Profile::load(n.db()),
            &owner(n.db()),
            &self.row.want.name,
            words::mine(n.db()),
        )
    }

    /// What is wrong with it: nothing, or one thing to be told to who writes it anew. Out of
    /// quota: nobody can write it anew either, it ends here.
    async fn look(&self, html: &str, scripts: bool) -> Result<Option<Problem>, Off> {
        let wrong = |(say, fix): (&str, &str)| {
            Ok(Some(Problem {
                reason: "last_look".into(),
                say: say.into(),
                fix: fix.into(),
                at: None,
            }))
        };
        // Half a megabyte takes its time: beside the rest.
        let (html, title) = (html.to_string(), self.title.to_string());
        let read = tokio::task::spawn_blocking(move || {
            page_words::of(&html, scripts).map(|mut lines| {
                lines.insert(0, (page_words::Where::Text, title));
                net::parts(&lines)
            })
        });
        let Ok(Some(parts)) = read.await else {
            return wrong(net::page_fix(net::Verdict::Unknown));
        };
        let Some(parts) = parts else {
            return wrong((
                "The page has too many words to check",
                "Cut the words on the whole page (the ones in scripts count too) to under 10,000 characters; no long blocks of text",
            ));
        };
        let page = self.with(parts).await;
        for nth in 0..page.parts.len() {
            let (v, trouble) = super::one_look(
                self.node,
                self.ai,
                self.env,
                net::page_job(&page, nth, &self.row.peer),
            )
            .await;
            if let Some(Trouble::Quota { .. } | Trouble::Busy) = trouble {
                return Err(Off::NotNow(TODAY));
            }
            if v != net::Verdict::Clean {
                return wrong(net::page_fix(v));
            }
        }
        // I changed something meanwhile: it was looked at by what held before.
        if self.with(page.parts.clone()).await != page {
            return wrong(net::page_fix(net::Verdict::Unknown));
        }
        Ok(None)
    }
}

/// The page as far as it is, drawn, when it is time and it may be seen.
async fn half_drawn<A: Api, P: Phones, R: Runner>(
    kit: &Kit<'_>,
    shown: &mut Shown,
    text: &str,
    want: &Want,
    hush: &Hush,
    over: &Over<'_, A, P, R>,
) -> Option<Vec<u8>> {
    if shown.drawn >= DRAWN || tokio::time::Instant::now() < shown.draw_at || !kit.shots.there() {
        return None;
    }
    let html = build_page::half(text)?;
    shown.draw_at = tokio::time::Instant::now() + kit.draw;
    // The same look as the whole page gets before it is drawn on this computer.
    if !page_check::look("", &html, &want.name).await.is_empty()
        || hush.look(&html).await.is_some()
        // The whole page has a strange address taken out; half of it is simply not shown.
        || crate::quiet_ai::strange_mail(&html, &[&want.ask])
    {
        return None;
    }
    // Scripts are off in a picture. Words seen before, and nothing found in them, are not looked
    // at again; something found: no more pictures of this one.
    let lines: Vec<String> = page_words::of(&html, false)?
        .into_iter()
        .map(|x| x.1)
        .collect();
    if lines.iter().any(|l| !shown.clean.contains(l)) {
        if !matches!(over.look(&html, false).await, Ok(None)) {
            shown.drawn = DRAWN;
            return None;
        }
        shown.clean.extend(lines);
    }
    let jpeg = kit.shots.render(&html).await?;
    shown.drawn += 1;
    Some(jpeg)
}

/// How far it is, to the one it is for, when that changed. Not worth a second try: the next one
/// says more.
async fn show<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    row: &Row,
    shown: &mut Shown,
    jpeg: Option<Vec<u8>>,
) {
    let card = run_card(row, &shown.steps);
    let said = card.to_string();
    if jpeg.is_none() && (said == shown.last || !shown.steps.is_array()) {
        return;
    }
    if post(node, api, env, row, card, jpeg).await {
        shown.last = said;
    }
}

/// The one being made and all who wait behind it: their cards again as they are, so that nobody's
/// page takes it for given up.
async fn still_going<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    row: &Row,
    steps: &Value,
) {
    let waiting = in_line(node.lock().await.db(), false);
    post(node, api, env, row, run_card(row, steps), None).await;
    for r in &waiting {
        post(node, api, env, r, run_card(r, &Value::Null), None).await;
    }
}

/// A card of how far it is; whether it may go now.
async fn post<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    row: &Row,
    card: Value,
    jpeg: Option<Vec<u8>>,
) -> bool {
    let now = (env.now)();
    if !row.peer.starts_with("web:") {
        // The server has no say in what goes to a contact: asked before each.
        let g = super::check(node, api, now).await;
        let mut n = node.lock().await;
        if !(g.on && g.direct) || cut(n.db(), n.device_id(), row).is_some() {
            return false;
        }
        if let Err(e) = quietly(&mut n, &row.peer, &card, now, &|_, _| Ok(())) {
            eprintln!("clone: {e}");
        }
        return true;
    }
    {
        let n = node.lock().await;
        // "OK, making you..." has not gone yet: not before it.
        let first = number(
            n.db(),
            "SELECT count(*) FROM clone_unsent WHERE peer = ?1 AND tries >= 0",
            &[row.peer.as_str()],
        );
        if first > 0 || cut(n.db(), n.device_id(), row).is_some() {
            return false;
        }
    }
    let mut files = vec![];
    if let Some(j) = jpeg {
        files.extend(put_shot(api, row.lang, &row.peer, &j, now).await);
    }
    let extra = Extra {
        card,
        bare: true,
        ..Extra::default()
    };
    let id = new_id("rc").unwrap_or_default();
    let b = json!({ "text": "", "client_id": id, "extra": extra });
    if let super::Went::Never(e) = post_web(api, &row.peer, &b, files, "clone").await {
        eprintln!("clone: how far a page is: {e}");
    }
    true
}

// ---------------------------------------------------------------- the server

/// A page that is there.
struct Page {
    page_id: String,
    url: String,
    title: String,
    expires_ms: i64,
    builds_left: Value,
}

enum Not {
    /// To be written anew.
    Wrong(Vec<Problem>),
    Off(Off),
}

/// The problems of a 422, as the server names them.
fn named(v: &Value) -> Vec<Problem> {
    v["details"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|d| Problem {
            reason: cards::line(&d["reason"], 40),
            say: cards::line(&d["say"], 200),
            fix: cards::line(&d["fix"], 300),
            at: d["at"].as_str().map(|_| cards::line(&d["at"], 80)),
        })
        .collect()
}

/// Whether a page can still be changed, as the server says: open, and not held back because
/// someone reported it. None: the server could not be asked. One too old to be on its list is left
/// to its answer when the new one is handed in.
async fn open_there<C: Api>(api: &C, page_id: &str) -> Option<bool> {
    let r = api.call("GET", "/v1/clone/pages", None).await.ok()?;
    let items = r.body["items"].as_array().filter(|_| r.status == 200)?;
    match items.iter().find(|x| x["page_id"] == page_id) {
        Some(x) => Some(x["state"] == "live" && x["shot_why"] != "reported"),
        None => Some(items.len() >= 200),
    }
}

/// A page that is put away is not changed any more: what is kept of it here goes.
fn let_go_of(db: &PeopleDb, page_id: &str) {
    change(
        db,
        "UPDATE clone_builds SET html = '', shot = NULL WHERE page_id = ?1",
        params![page_id],
    );
}

/// The server's word that a day's are used up: until its day is over, unless I allow more since.
fn day_key(who: Option<&str>) -> String {
    match who {
        Some(w) => format!("clone_build_day|{w}"),
        None => "clone_build_day".into(),
    }
}

/// `POST /v1/clone/pages` (api-account 2.17), the last look and the last count; the network or the
/// service away: again, under the same number.
async fn publish<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    kit: &Kit<'_>,
    row: &Row,
    s: &Saved,
) -> Result<Page, Not> {
    use base64::Engine as _;
    let failed = {
        let n = node.lock().await;
        number(
            n.db(),
            "SELECT count(*) FROM clone_builds WHERE who = ?1 AND state = 'failed' AND reported = 0",
            &[&row.who],
        )
        .clamp(0, 100)
    };
    let mut body = json!({
        "visitor_account": row.account, "kind": row.want.kind.word(),
        "title": row.want.full_title(row.lang), "html": s.html, "revises": row.revises,
        "failed_attempts": failed, "client_id": s.client_id,
    });
    if !row.want.name.is_empty() {
        body["visitor_name"] = json!(row.want.name);
    }
    if let Some(j) = &s.shot {
        body["shot_jpeg_b64"] = json!(base64::engine::general_purpose::STANDARD.encode(j));
    }
    let mut wait = kit.again;
    // Not heard whether it is there: it stays as it is and is handed in again.
    let mut out = Err(Not::Off(Off::Later));
    for nth in 0..5 {
        if nth > 0 {
            tokio::time::sleep(wait).await;
            wait *= 2;
        }
        let r = match api
            .call("POST", "/v1/clone/pages", Some(body.clone()))
            .await
        {
            Ok(r) => r,
            Err(e) => {
                eprintln!("clone: a page not handed in: {e}");
                continue;
            }
        };
        let code = r.body["error"]["code"].as_str().unwrap_or("");
        let n = node.lock().await;
        let counted = r.status < 300 || (r.status == 422 && code == "page_check_failed");
        if counted && failed > 0 {
            change(
                n.db(),
                "UPDATE clone_builds SET reported = 1 WHERE who = ?1 AND state = 'failed'",
                params![row.who],
            );
        }
        if r.status >= 300 {
            eprintln!("clone: a page answered {} {code}", r.status);
        }
        out = match (r.status, code) {
            (s, _) if s < 300 => {
                let word = |k: &str| r.body[k].as_str().unwrap_or("").to_string();
                let (page_id, url) = (word("page_id"), word("url"));
                if page_id.is_empty() || !url.starts_with("http") {
                    Err(Not::Off(Off::NotNow(TODAY)))
                } else {
                    Ok(Page {
                        page_id,
                        url,
                        title: word("title"),
                        expires_ms: r.body["expires_ms"].as_i64().unwrap_or(0),
                        builds_left: r.body["builds_left"].clone(),
                    })
                }
            }
            (422, "page_check_failed") => Err(Not::Wrong(named(&r.body))),
            (413, _) => Err(Not::Wrong(vec![Problem {
                reason: "too_big".into(),
                say: "The page is too big".into(),
                fix: "Write it shorter".into(),
                at: None,
            }])),
            (403, "build_quota") => Err(Not::Off(match r.body["which"].as_str() {
                Some("visitor") if row.revises.is_some() => Off::NotNow(CHANGED_ENOUGH),
                Some("visitor") => {
                    let l = Profile::load(n.db()).build_per_visitor;
                    let _ = n.db().set_kv(&full_key(&row.who), &json!(l));
                    let _ = n.db().set_kv(&allowed_key(&row.who), &Value::Null);
                    Off::UsedUp
                }
                Some("storage") => {
                    let mut n = n;
                    stored_full(&mut n, env);
                    Off::NotNow(TODAY)
                }
                _ => {
                    // Its day is UTC's: nobody is asked twice for nothing until it is over. What
                    // came to nothing is theirs alone.
                    let alone = r.body["scope"] == "visitor";
                    let now = (env.now)();
                    let v = json!({
                        "until": utc_midnight(now) + 86_400_000,
                        "limit": Profile::load(n.db()).build_daily_limit,
                    });
                    let _ = n.db().set_kv(&day_key(alone.then_some(&row.who)), &v);
                    Off::NotNow(TODAY)
                }
            })),
            (409, "offline") => Err(Not::Off(Off::Cut)),
            (409, "not_home") => Err(Not::Off(Off::Moved)),
            (404 | 409, _) if row.revises.is_some() && code != "shot_required" => {
                if let Some(page) = &row.revises {
                    let_go_of(n.db(), page);
                }
                Err(Not::Off(Off::NotNow(PUT_AWAY)))
            }
            // Blocked, or gone from the page: nobody to say it to.
            (404, _) => Err(Not::Off(Off::Cut)),
            (429, _) => {
                let s = r.retry_after.unwrap_or(0).min(60);
                wait = wait.max(Duration::from_secs(s).min(kit.again * 12));
                continue;
            }
            (s, _) if s >= 500 => continue,
            _ => Err(Not::Off(Off::NotNow(TODAY))),
        };
        break;
    }
    if !matches!(out, Err(Not::Off(Off::Later))) {
        // Answered: another one goes under a number of its own.
        change(
            node.lock().await.db(),
            "UPDATE clone_builds SET client_id = NULL WHERE build_id = ?1",
            params![row.id],
        );
    }
    out
}

/// "The made ones are full": told once a day.
fn stored_full<A: Api, P: Phones>(n: &mut Node<A, P>, env: &Env) {
    let now = (env.now)();
    let day = midnight(now, (env.tz_minutes)());
    if n.db().kv("clone_pages_full") == Some(json!(day)) {
        return;
    }
    let _ = n.db().set_kv("clone_pages_full", &json!(day));
    let m = words::mine(n.db());
    let c = super::own_card(
        "clone_pages_full",
        &day.to_string(),
        &plain(m, "Your clone has no room for more pages"),
        &plain(
            m,
            "Delete a few on your Mac in Settings › Your clone, and it can make more.",
        ),
    );
    super::mine(n, c, "people_event", now);
}

/// It is there: kept, and given to whom it is for.
async fn given_to<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    row: &Row,
    s: &Saved,
    page: Page,
) {
    let now = (env.now)();
    let mut files = vec![];
    if let Some(j) = &s.shot {
        files.extend(put_shot(api, row.lang, &row.peer, j, now).await);
    }
    let mut card = json!({ "kind": "build_done", "page_id": page.page_id, "build_id": row.id });
    if !row.peer.starts_with("web:") {
        // On the web's page the server writes these itself.
        card["page_kind"] = json!(row.want.kind.word());
        card["title"] = json!(page.title);
        card["url"] = json!(page.url);
        card["expires_ms"] = json!(page.expires_ms);
        card["builds_left"] = page.builds_left.clone();
    }
    {
        let n = node.lock().await;
        let name = name_of(n.db(), &row.peer);
        let there = !matches!(cut(n.db(), n.device_id(), row), Some(Off::Gone));
        change(
            n.db(),
            "UPDATE clone_builds SET state = 'done', done_ms = ?2, page_id = ?3, expires_ms = ?4,
               html = CASE WHEN peer = '' THEN '' ELSE ?5 END,
               shot = CASE WHEN peer = '' THEN NULL ELSE ?6 END
             WHERE build_id = ?1",
            params![row.id, now, page.page_id, page.expires_ms, s.html, s.shot],
        );
        if there {
            let s = plain(row.lang, done_words(row.want.kind));
            owe(n.db(), &row.id, &row.peer, &s, &card, &files, now);
            (env.log)(
                &words::line(
                    words::mine(n.db()),
                    words::k("Made “{title}” for {name}"),
                    &[("name", &name), ("title", &page.title)],
                ),
                &name,
                &who_is(&row.peer),
            );
        }
    }
    pages(node, api).await;
    wake();
}

fn html_of(db: &PeopleDb, page_id: &str) -> String {
    db.with_conn(|c| {
        c.query_row(
            "SELECT html FROM clone_builds WHERE page_id = ?1 AND state = 'done' ORDER BY done_ms DESC LIMIT 1",
            params![page_id],
            |r| r.get(0),
        )
        .unwrap_or_default()
    })
}

// ---------------------------------------------------------------- "made ones"

/// The pages as the server has them (it counts and takes down): kept for the settings page. What is
/// put away takes no room here any more.
pub(super) async fn pages<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C) {
    {
        let n = node.lock().await;
        let none = number::<i64>(n.db(), "SELECT count(*) FROM clone_builds", &[]) == 0;
        if !home_here(n.db(), n.device_id())
            || (none && n.db().kv(PAGES).is_some_and(|v| v.is_array()))
        {
            return;
        }
    }
    let Ok(r) = api.call("GET", "/v1/clone/pages", None).await else {
        return;
    };
    let Some(items) = r.body["items"].as_array().filter(|_| r.status == 200) else {
        return;
    };
    let live: Vec<Value> = items
        .iter()
        .filter(|x| x["state"] == "live" && x["page_id"].is_string())
        .map(|x| {
            json!({
                "page_id": x["page_id"], "kind": x["kind"], "title": x["title"], "url": x["url"],
                "for": x["visitor_name"], "created_ms": x["created_ms"], "expires_ms": x["expires_ms"],
                "view": x["view"], "shot_why": x["shot_why"],
            })
        })
        .collect();
    let n = node.lock().await;
    let ids: Vec<&str> = live.iter().filter_map(|x| x["page_id"].as_str()).collect();
    let ids = json!(ids).to_string();
    n.db().with_conn(|c| {
        let _ = c.execute(
            "UPDATE clone_builds SET html = '', shot = NULL WHERE page_id IS NOT NULL
             AND (html <> '' OR shot IS NOT NULL) AND page_id NOT IN (SELECT value FROM json_each(?1))",
            params![ids],
        );
    });
    if let Err(e) = n.db().set_kv(PAGES, &json!(live)) {
        eprintln!("clone: {e}");
    }
}

/// The state's `pages` (protocol-people 10.3), the newest first.
pub fn view(db: &PeopleDb, now: i64) -> Vec<Value> {
    let iso = |v: &Value| json!(pocketpane_ledger::iso(v.as_i64().unwrap_or(0).max(0) as u64));
    db.kv(PAGES)
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter(|x| x["expires_ms"].as_i64().is_none_or(|t| t > now))
        .map(|x| {
            let id = x["page_id"].as_str().unwrap_or("");
            json!({
                "page_id": id, "page_kind": x["kind"], "title": x["title"], "url": x["url"],
                "for": x["for"], "created_at": iso(&x["created_ms"]), "expires_at": iso(&x["expires_ms"]),
                "view": x["view"], "shot_why": x["shot_why"],
                "has_shot": number(db, "SELECT count(*) FROM clone_builds WHERE page_id = ?1 AND shot IS NOT NULL", &[id]) > 0,
            })
        })
        .collect()
}

/// `clone.pages.shot`: its picture.
pub fn shot_of(db: &PeopleDb, page_id: &str) -> Option<Vec<u8>> {
    db.with_conn(|c| {
        c.query_row(
            "SELECT shot FROM clone_builds WHERE page_id = ?1 AND shot IS NOT NULL ORDER BY done_ms DESC LIMIT 1",
            params![page_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten()
    })
}

/// `clone.pages.delete`: nobody opens it any more. An error: the protocol's word.
pub(super) async fn delete<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    page_id: &str,
) -> Result<(), &'static str> {
    let shaped = page_id
        .strip_prefix("pg_")
        .is_some_and(|h| (8..=40).contains(&h.len()) && h.bytes().all(|b| b.is_ascii_hexdigit()));
    if !shaped {
        return Err("bad_request");
    }
    let at = format!("/v1/clone/pages/{page_id}");
    match api.call("DELETE", &at, None).await {
        Ok(r) if r.status < 300 || r.status == 404 => {
            let n = node.lock().await;
            let db = n.db();
            let left: Vec<Value> = db
                .kv(PAGES)
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default()
                .into_iter()
                .filter(|x| x["page_id"] != page_id)
                .collect();
            let _ = db.set_kv(PAGES, &json!(left));
            db.with_conn(|c| {
                let _ = c.execute(
                    "UPDATE clone_builds SET html = '', shot = NULL WHERE page_id = ?1",
                    params![page_id],
                );
            });
            if r.status == 404 { Err("gone") } else { Ok(()) }
        }
        Ok(r) => {
            eprintln!("clone: {at} answered {}", r.status);
            Err("offline")
        }
        Err(_) => Err("offline"),
    }
}

/// Clears a person out of what was made for them (in [`super::memory::forget`]'s step): what they
/// asked for, the page as kept here. That so many were made stays, without a name: asking to be
/// forgotten gives nobody three more. Nor does it stop a page halfway for nothing: one that was
/// begun counts among those that came to nothing ([`make`] sees it and ends the run). Their card is
/// closed ([`pay`]), by a name that says nothing of them.
pub(super) fn forget(c: &rusqlite::Connection, peer: Option<&str>, now: i64) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let open: Vec<(String, String, String)> = c
        .prepare(
            "SELECT build_id, peer, want FROM clone_builds
             WHERE (?1 IS NULL OR peer = ?1) AND state IN ('queued', 'doing')",
        )
        .and_then(|mut q| {
            q.query_map(params![peer], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map(|v| v.flatten().collect())
        })
        .map_err(e)?;
    c.execute(
        // The cards that only close stay: each person's was just written.
        "DELETE FROM clone_build_owed WHERE (?1 IS NULL AND text <> '') OR peer = ?1",
        params![peer],
    )
    .map_err(e)?;
    for (id, whose, want) in open {
        let kind = serde_json::from_str::<Want>(&want).map_or(Kind::Page, |w| w.kind);
        let card = json!({
            "kind": "build_run", "build_id": id, "title": kind.plain(), "page_kind": kind.word(),
            "state": "failed",
        });
        c.execute(
            "INSERT INTO clone_build_owed (build_id, peer, client_id, text, card, files, at_ms, next_ms)
             VALUES (?1, ?2, ?3, '', ?4, '[]', ?5, 0)",
            params![
                id,
                whose,
                new_id("rc").unwrap_or_else(|_| format!("rc_{id}")),
                card.to_string(),
                now
            ],
        )
        .map_err(e)?;
    }
    c.execute(
        "UPDATE clone_builds SET peer = '', account = '', want = '{}', html = '', shot = NULL, client_id = NULL,
           done_ms = CASE WHEN state = 'doing' THEN ?2 ELSE done_ms END,
           state = CASE WHEN state = 'doing' THEN 'failed'
                        WHEN state IN ('held', 'queued') THEN 'dropped' ELSE state END
         WHERE ?1 IS NULL OR peer = ?1",
        params![peer, now],
    )
    .map_err(e)?;
    c.execute(
        "DELETE FROM clone_play WHERE ?1 IS NULL OR peer = ?1",
        params![peer],
    )
    .map(|_| ())
    .map_err(e)
}
