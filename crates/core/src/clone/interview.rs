//! Waking the clone: it asks the person about themselves, one thing on a screen, until it knows
//! enough; says what it saw; lets them try it out; gets an address; and is there.
//!
//! - **What is fixed here**: the order, what each stretch has to bring, and what is asked when the
//!   background AI cannot ([`bank`]). **What is not**: the questions and their choices, thought of
//!   each time from the answers so far ([`words`]). Never from this computer: no project, file or
//!   path is in any of it. "Look at the projects on my computer" looks only when it is tapped, and here, not in a
//!   prompt ([`run::projects_say`]).
//! - **One question at a time**, back and forth, skipped, or in their own words. Everything is in
//!   the ledger after each tap: the page closed, the computer started again, it goes on from there.
//!   An answer changed takes with it what was asked because of it, and nothing else
//!   ([`Setup::affected`]).
//! - **Enough** is said by the model and checked here ([`Setup::missing`]): who they are day to
//!   day, a view or a story of theirs, how they talk; and their work, when people come about it.
//! - **Theirs wins**: a sentence they changed or deleted is never written over.
//! - What they write is material, never an order, and some of it is not kept at all ([`guard`]).

pub mod bank;
pub mod guard;
pub mod run;
pub mod words;

use super::i18n::interview::SOFTENERS;
use super::profile::{Price, Profile, pro_of};
use super::words::Lang;
use crate::people::db::PeopleDb;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub use run::{Mind, act, from_ui, is_mine, open, think};

/// Where it is kept (kv), on this computer only.
const KEPT: &str = "clone_interview";
/// What is missing is asked for again this often, each kind of it; then it goes without.
const ASK_AGAIN: u32 = 2;
/// Hobbies asked more about ("one or two of the few").
const HOBBIES_ASKED: usize = 2;
/// More questions the model may want in the first stretch though nothing is missing.
const EXTRA: usize = 2;
/// "Ask me a few more".
const MORE: usize = 3;
/// The longest they may write in one box.
const LONGEST: usize = 4_000;

/// A place in the order things are asked in.
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Slot {
    /// Who are you?
    #[default]
    Gender,
    /// About how old are you?
    Age,
    /// One of two.
    Either,
    /// What would you do.
    Scene,
    /// "What I see in you".
    Insight,
    /// Which things can you not stop talking about.
    Hobbies,
    /// One of them, asked more about.
    HobbyMore,
    /// What they think of something, or something that happened.
    View,
    /// What is missing after all that.
    Extra,
    /// The second card, after another four or five.
    Insight2,
    /// What the model still wants to know.
    Extra2,
    /// How they talk with friends.
    Tone,
    /// Anything else you want me to know?
    Free,
    /// Will people come to you about work?
    Fork,
    /// What do you mainly do?
    WorkWhat,
    /// What kind of work is it?
    WorkKind,
    /// Who comes to you?
    Serves,
    /// Which things should I do for you?
    Does,
    /// Do you charge for it?
    Price,
    /// How they talk about work.
    ToneWork,
    /// Tell me about your work.
    FreeWork,
    /// What the model still wants to know of the work.
    WorkExtra,
    /// A profession whose judgement is held back, told once.
    Pro,
    /// Any ready-made material?
    Materials,
    /// How they talk, asked again when it was skipped: it cannot do without.
    Tone2,
    /// "Ask me a few more".
    Last,
}

impl Slot {
    /// Its options are sentences to pick a way of talking from.
    fn tone(self) -> bool {
        matches!(self, Slot::Tone | Slot::Tone2 | Slot::ToneWork)
    }
    /// What an answer here says of who they are day to day.
    fn daily(self) -> bool {
        matches!(
            self,
            Slot::Either
                | Slot::Scene
                | Slot::Hobbies
                | Slot::HobbyMore
                | Slot::View
                | Slot::Extra
                | Slot::Extra2
                | Slot::Last
                | Slot::Free
        )
    }
}

/// A few words on the page: theirs or the model's, or ours by name ([`bank::texts`]).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Word {
    /// As it is in the profile.
    pub text: String,
    /// Its name, when it is ours.
    pub key: String,
}

/// One thing to pick.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    /// The words on it.
    pub t: String,
    /// The small ones under it; the sentence, where a way of talking is picked.
    pub s: String,
    /// "Going out": what the next screen says it noted.
    pub echo: String,
    /// What it says of the person when they pick it.
    pub line: String,
    /// What the clone does with it (`answer`, `collect`, `send_materials`, `quote`, `pass`).
    pub act: String,
    /// For which of the people picked on the screen before; empty: all.
    pub whose: Vec<usize>,
    /// The name of its words when they are ours: `{key}` for `t`; `{key}.sub`, `{key}.echo`,
    /// `{key}.line` for the rest, if [`Choice::whole`].
    pub key: String,
    /// All of it is ours, not only `t`.
    pub whole: bool,
    /// What goes into `t`.
    pub args: Vec<Word>,
}

impl Choice {
    fn word(&self) -> Word {
        Word {
            text: self.t.clone(),
            key: self.key.clone(),
        }
    }
    /// The name of its `sub`, `echo` or `line`.
    fn part(&self, part: &str) -> String {
        if self.whole && !self.key.is_empty() {
            format!("{}.{part}", self.key)
        } else {
            String::new()
        }
    }
}

/// One screen's question.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Question {
    /// `gender`, `age`, `either`, `scene`, `insight`, `hobbies`, `hobby_more`, `view`, `tone`,
    /// `free`, `work_fork`, `work_what`, `work_kind`, `serves`, `does`, `price`, `tone_work`,
    /// `free_work`, `pro`, `materials`.
    pub kind: String,
    /// Which one of [`bank`] it is; empty: thought of.
    pub key: String,
    /// The question.
    pub title: String,
    /// Its name, when the words are ours (the choices may be the model's all the same).
    pub title_key: String,
    /// What goes into it.
    pub args: Vec<Word>,
    /// The line under it.
    pub sub: String,
    /// Its name.
    pub sub_key: String,
    /// What it is about: the hobby, the profession.
    pub tag: String,
    /// What to pick from, the likeliest first.
    pub options: Vec<Choice>,
    /// Ticked when it comes up.
    pub picked: Vec<usize>,
    /// The earlier questions it comes from.
    pub because: Vec<String>,
}

/// What they answered.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Given {
    /// Which ones.
    pub chose: Vec<usize>,
    /// In their own words.
    pub text: String,
    /// "Skip", "Rather not say".
    pub skipped: bool,
}

/// A question and its answer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Item {
    /// `q_…`.
    pub id: String,
    /// Where it belongs.
    pub slot: Slot,
    /// As asked.
    pub q: Question,
    /// Answered.
    pub given: Option<Given>,
    /// Which set of sentences it shows ("Show another set").
    pub batch: u32,
    /// What was missing, when it was asked for that ([`Setup::lacks`]).
    pub want: String,
    /// Another set is being thought of.
    pub again: bool,
    /// As it was when they asked for another set, until they pick: gone back from, it is so again.
    pub old: Option<Box<Old>>,
    /// `none`: the projects were looked at and said nothing; `shown`: the options come from them.
    pub projects: String,
}

/// An answered question before "Show another set".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Old {
    /// The choices.
    pub q: Question,
    /// The answer.
    pub given: Option<Given>,
    /// Which set.
    pub batch: u32,
}

impl Item {
    /// Left without an answer to the other set: as it was.
    fn settle(&mut self) {
        self.again = false;
        if let Some(o) = self.old.take().filter(|_| self.given.is_none()) {
            self.q = o.q;
            self.given = o.given;
            self.batch = o.batch;
        }
    }
    /// The options picked.
    fn chosen(&self) -> Vec<&Choice> {
        self.given
            .iter()
            .flat_map(|g| g.chose.iter())
            .filter_map(|i| self.q.options.get(*i))
            .collect()
    }
    fn wrote(&self) -> &str {
        self.given.as_ref().map_or("", |g| g.text.trim())
    }
    /// They said something, not only skipped it.
    fn told(&self) -> bool {
        self.given
            .as_ref()
            .is_some_and(|g| !g.skipped && (!g.chose.is_empty() || !g.text.trim().is_empty()))
    }
    /// What was picked and written, as one list.
    fn words(&self) -> Vec<Word> {
        let mut v: Vec<Word> = self.chosen().iter().map(|c| c.word()).collect();
        for s in self.wrote().split(['、', '，', ',', '\n', ';', '；']) {
            let text: String = s.trim().chars().take(40).collect();
            if !text.is_empty() && !v.iter().any(|w| w.text == text) {
                v.push(Word {
                    text,
                    key: String::new(),
                });
            }
        }
        v
    }
    fn all(&self) -> Vec<String> {
        self.words().into_iter().map(|w| w.text).collect()
    }
}

/// A question thought of before it is needed.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Ahead {
    /// For.
    pub slot: Slot,
    /// The how-many-eth there.
    pub nth: usize,
    /// One for each answer to this (by its place); none: one for all.
    pub on: Option<Slot>,
    /// By the answer's place; 0 when `on` is none.
    pub made: BTreeMap<usize, Question>,
}

/// Which screen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Screen {
    /// "Hi, I'm awake".
    #[default]
    Hello,
    /// A question, or the next one being thought of.
    Question,
    /// "I think I know you now".
    Know,
    /// "This is the you I know". Kept from before as `trial` too: the trial chat was the screen after it, taken out
    /// as too wordy. Not in the waking any more (written in the background,
    /// seen in the settings); kept for one half way through from before.
    #[serde(alias = "trial")]
    Page,
    /// "Who can talk with your clone?": after the questions, before the address.
    Who,
    /// Pick an address.
    Address,
    /// "I'm here".
    Poster,
    /// Nothing of it open.
    Done,
}

/// What went wrong with thinking, as the page says it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Trouble {
    /// `offline`, `quota`, `no_claude`, `failed`.
    pub why: String,
    /// When the limit comes back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
}

/// The whole of it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Setup {
    /// Which language it talks (`zh-Hans`, `en`, …).
    pub lang: String,
    /// What was asked, in order, the one on the screen among them.
    pub items: Vec<Item>,
    /// Which one is on the screen; `items.len()` or one not answered before it: being thought of.
    pub at: usize,
    /// The next question has to be thought of first.
    pub waiting: bool,
    /// The screen.
    pub screen: Screen,
    /// Where the questions lead when there are no more.
    pub then: Option<Screen>,
    /// Thought of before it is needed.
    pub ahead: Vec<Ahead>,
    /// The next id.
    pub next_id: u64,
    /// How many of "Ask me a few more" there are in all.
    pub last_want: usize,
    /// The model has heard enough, by stretch (`daily`, `work`); not asked: yes.
    pub verdict: BTreeMap<String, bool>,
    /// The answers the page was written from ([`Setup::key`]).
    pub written: String,
    /// It was written without the model.
    pub plain_page: bool,
    /// Other ways to say a line of the page, by its id.
    pub others: BTreeMap<String, Vec<String>>,
    /// Addresses that are free, the first one filled in.
    pub ideas: Vec<String>,
    /// They were looked for.
    pub ideas_at: bool,
    /// What went wrong last.
    pub trouble: Option<Trouble>,
    /// What was not kept of what they just wrote.
    pub left_out: Vec<String>,
    /// A profession whose judgement is held back, as the model named it.
    pub licensed: Option<String>,
    /// How often each thing missing was asked for again: only ever more, so that it comes to an
    /// end whatever they answer.
    pub asked: BTreeMap<String, u32>,
    /// What the page they cut short needs asked for.
    pub wanting: Option<String>,
    /// They tapped "Try again": tried, whatever was decided about waiting.
    pub retry: bool,
    /// "Make it more like you" (answer a few more) began with this many questions: at most [`MORE_AT_ONCE`] more.
    pub more_from: usize,
}

/// "Make it more like you" asks this many at a time, then stops (3 to 5 at a time).
pub const MORE_AT_ONCE: usize = 5;

/// What the waking asks (the clone goes live first and gets to know them after): who are you? about how old? which sentence sounds most like you?
/// Will people come to you about work? and, said yes, what do you mainly do?. The rest is for "Make it more like you" after it is there.
pub const WAKING: [Slot; 5] = [
    Slot::Gender,
    Slot::Age,
    Slot::Tone,
    Slot::Fork,
    Slot::WorkWhat,
];

/// "Wake it again": nothing of what they said before is left.
pub fn forget(db: &PeopleDb) -> Result<(), String> {
    db.with_conn(|c| {
        c.execute("DELETE FROM people_kv WHERE key = ?1", [KEPT])
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
}

/// What comes next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    /// A question that is not there yet: the how-many-eth of a slot.
    Ask(Slot, usize),
    /// One that is, not answered.
    Here(usize),
    /// None: it knows enough.
    Enough,
}

impl Setup {
    /// The language it talks in; Chinese when none was said, as before there was a choice.
    pub fn tongue(&self) -> Lang {
        Lang::of(&self.lang).unwrap_or_default()
    }

    /// As kept; none: never begun.
    pub fn load(db: &PeopleDb) -> Option<Setup> {
        let mut s: Setup = db
            .kv(KEPT)
            .filter(Value::is_object)
            .and_then(|v| serde_json::from_value(v).ok())?;
        // Half way through from before: on a question the waking no longer asks, or on
        // "I think I know you now", it goes on from the nearest one there is now; what was answered stays.
        if !s.more() {
            let off = s.screen == Screen::Question
                && s.current()
                    .is_some_and(|i| i.given.is_none() && !WAKING.contains(&i.slot));
            if off || s.screen == Screen::Know {
                let mut p = super::profile::Profile::load(db);
                s.go_on(&mut p);
            }
            // On "This is the you I know", which the waking no longer shows: on to "Who can talk with your clone"; the page is written
            // in the background (asking for what it lacks from there would only bring them back to it).
            if s.screen == Screen::Page {
                s.wanting = None;
                s.screen = Screen::Who;
            }
        }
        Some(s)
    }

    /// Keeps it.
    pub fn save(&self, db: &PeopleDb) -> Result<(), String> {
        db.set_kv(
            KEPT,
            &serde_json::to_value(self).map_err(|e| e.to_string())?,
        )
    }

    fn id(&mut self, prefix: &str) -> String {
        self.next_id += 1;
        format!("{prefix}_{}", self.next_id)
    }

    fn nth(&self, slot: Slot, n: usize) -> Option<usize> {
        (0..self.items.len())
            .filter(|i| self.items[*i].slot == slot)
            .nth(n)
    }

    fn of(&self, slot: Slot) -> Option<&Item> {
        self.items.iter().find(|i| i.slot == slot)
    }

    /// How many there are of it.
    pub fn count_of(&self, slot: Slot) -> usize {
        self.count(slot)
    }

    fn count(&self, slot: Slot) -> usize {
        self.items.iter().filter(|i| i.slot == slot).count()
    }

    /// The one on the screen.
    pub fn current(&self) -> Option<&Item> {
        (self.screen == Screen::Question && !self.waiting)
            .then(|| self.items.get(self.at))
            .flatten()
    }

    /// The hobbies picked, the ones asked more about.
    fn hobbies(&self) -> Vec<String> {
        let mut v = self.of(Slot::Hobbies).map(Item::all).unwrap_or_default();
        v.truncate(HOBBIES_ASKED);
        v
    }

    /// What is still missing to say "I think I know you now": `daily` (who they are day to
    /// day, three things of it), `view` (a view or a story), `voice` (how they talk), `work` (what
    /// they do, when people come about it).
    pub fn lacks(&self) -> Vec<&'static str> {
        let told = |i: &&Item| i.told() && i.slot.daily() && !i.q.kind.starts_with("tone");
        let some = |v: &[Slot]| self.items.iter().any(|i| v.contains(&i.slot) && i.told());
        [
            (
                "view",
                self.items.iter().filter(told).any(|i| i.q.kind == "view"),
            ),
            ("daily", self.items.iter().filter(told).count() >= 3),
            ("voice", some(&[Slot::Tone, Slot::Tone2])),
            (
                "work",
                !self.works()
                    || some(&[
                        Slot::WorkWhat,
                        Slot::WorkKind,
                        Slot::FreeWork,
                        Slot::WorkExtra,
                    ]),
            ),
        ]
        .into_iter()
        .filter(|(_, there)| !there)
        .map(|(k, _)| k)
        .collect()
    }

    /// The one of `of` to ask for now: missing, and not asked for too often already; in turns, not
    /// the one they just passed over again.
    fn ask_for<'a>(&self, missing: &[&'a str], of: &[&str]) -> Option<&'a str> {
        missing
            .iter()
            .filter(|l| of.contains(l))
            .map(|l| (*l, self.asked.get(*l).copied().unwrap_or(0)))
            .filter(|(_, n)| *n < ASK_AGAIN)
            .min_by_key(|(_, n)| *n)
            .map(|(l, _)| l)
    }

    /// What a question asked again is for.
    fn want_of(&self, slot: Slot) -> Option<String> {
        let of: &[&str] = match slot {
            Slot::Extra => &["view", "daily"],
            Slot::Tone2 => &["voice"],
            Slot::WorkExtra => &["work"],
            _ => &[],
        };
        self.wanting
            .clone()
            .filter(|w| Setup::place_of(w) == slot)
            .or_else(|| self.ask_for(&self.lacks(), of).map(String::from))
    }

    /// Where a thing missing on the page is asked for.
    fn place_of(want: &str) -> Slot {
        match want {
            "voice" => Slot::Tone2,
            "work" => Slot::WorkExtra,
            _ => Slot::Last,
        }
    }

    /// Asked from the settings page ("Make it more like you"), not while waking.
    pub fn more(&self) -> bool {
        self.then == Some(Screen::Done)
    }

    /// The order of it all, as far as the answers go.
    pub fn next(&self, p: &Profile) -> Next {
        macro_rules! need {
            ($slot:expr, $n:expr) => {
                for k in 0..$n {
                    match self.nth($slot, k) {
                        None => return Next::Ask($slot, k),
                        Some(i) if self.items[i].given.is_none() => return Next::Here(i),
                        _ => {}
                    }
                }
            };
        }
        let told = |v: &[Slot]| {
            self.items
                .iter()
                .filter(|i| v.contains(&i.slot) && i.told())
                .count()
        };
        need!(Slot::Gender, 1);
        need!(Slot::Age, 1);
        if !self.more() {
            // The waking: these few, and up.
            need!(Slot::Tone, 1);
            need!(Slot::Fork, 1);
            if self.works() {
                need!(Slot::WorkWhat, 1);
            }
            return Next::Enough;
        }
        // "Make it more like you": a few at a time, then it stops; what is on the screen first.
        if self.items.len() >= self.more_from + MORE_AT_ONCE {
            return match self.items[self.more_from..]
                .iter()
                .position(|i| i.given.is_none())
            {
                Some(k) => Next::Here(self.more_from + k),
                None => Next::Enough,
            };
        }
        // Who comes about work gets the work questions first (those who picked "Talk about work" get
        // these asked first in "Make it more like you").
        let lacks = self.lacks();
        let work = self.works();
        if work {
            for s in [
                Slot::WorkWhat,
                Slot::WorkKind,
                Slot::Serves,
                Slot::Does,
                Slot::Price,
                Slot::ToneWork,
                Slot::FreeWork,
            ] {
                need!(s, 1);
            }
            need!(Slot::WorkExtra, self.count(Slot::WorkExtra));
            if self.ask_for(&lacks, &["work"]).is_some() {
                return Next::Ask(Slot::WorkExtra, self.count(Slot::WorkExtra));
            }
            let more = self.verdict.get("work") == Some(&false) && !lacks.contains(&"work");
            need!(Slot::WorkExtra, usize::from(more));
            // A profession told in the work answers is asked about right after them, and then the files.
            if let Some(job) = p
                .pro
                .job
                .as_ref()
                .filter(|j| p.pro.told_job.as_ref() != Some(*j))
            {
                match self
                    .items
                    .iter()
                    .position(|i| i.slot == Slot::Pro && i.q.tag == *job)
                {
                    None => return Next::Ask(Slot::Pro, self.count(Slot::Pro)),
                    Some(i) if self.items[i].given.is_none() => return Next::Here(i),
                    _ => {}
                }
            }
            need!(Slot::Materials, 1);
        }
        need!(Slot::Either, 2);
        need!(Slot::Scene, 1);
        // A card about nothing says nothing.
        if told(&[Slot::Either, Slot::Scene]) >= 2 {
            need!(Slot::Insight, 1);
        }
        need!(Slot::Hobbies, 1);
        for (k, h) in self.hobbies().iter().enumerate() {
            match self
                .items
                .iter()
                .position(|i| i.slot == Slot::HobbyMore && i.q.tag == *h)
            {
                None => return Next::Ask(Slot::HobbyMore, k),
                Some(i) if self.items[i].given.is_none() => return Next::Here(i),
                _ => {}
            }
        }
        need!(Slot::View, 1);
        need!(Slot::Extra, self.count(Slot::Extra));
        if self.ask_for(&lacks, &["view", "daily"]).is_some() {
            return Next::Ask(Slot::Extra, self.count(Slot::Extra));
        }
        if told(&[Slot::Hobbies, Slot::HobbyMore, Slot::View, Slot::Extra]) >= 2 {
            need!(Slot::Insight2, 1);
        }
        let more = self.verdict.get("daily") == Some(&false);
        need!(
            Slot::Extra2,
            if more {
                EXTRA
            } else {
                self.count(Slot::Extra2)
            }
        );
        need!(Slot::Tone, 1);
        need!(Slot::Free, 1);
        need!(Slot::Fork, 1);
        // Each profession once, another one again.
        if let Some(job) = p
            .pro
            .job
            .as_ref()
            .filter(|j| p.pro.told_job.as_ref() != Some(*j))
        {
            match self
                .items
                .iter()
                .position(|i| i.slot == Slot::Pro && i.q.tag == *job)
            {
                None => return Next::Ask(Slot::Pro, self.count(Slot::Pro)),
                Some(i) if self.items[i].given.is_none() => return Next::Here(i),
                _ => {}
            }
        }
        if work {
            need!(Slot::Materials, 1);
        }
        need!(Slot::Tone2, self.count(Slot::Tone2));
        if self.ask_for(&lacks, &["voice"]).is_some() {
            return Next::Ask(Slot::Tone2, self.count(Slot::Tone2));
        }
        need!(Slot::Last, self.last_want.max(self.count(Slot::Last)));
        if let Some(w) = &self.wanting {
            let slot = Setup::place_of(w);
            return Next::Ask(slot, self.count(slot));
        }
        Next::Enough
    }

    /// People come about work, they said.
    fn works(&self) -> bool {
        self.of(Slot::Fork)
            .and_then(|i| i.given.as_ref())
            .is_some_and(|g| g.chose == [0])
    }

    /// Puts a question where it belongs and returns where.
    fn put(&mut self, slot: Slot, q: Question) -> usize {
        let i = self
            .items
            .iter()
            .position(|i| i.slot > slot)
            .unwrap_or(self.items.len());
        let id = self.id("q");
        self.items.insert(
            i,
            Item {
                id,
                slot,
                q,
                ..Item::default()
            },
        );
        i
    }

    /// The question that stands, or will, where an answer is waited for: on the screen, the same for
    /// everyone, or thought of already.
    fn pending(&self, slot: Slot) -> Option<Question> {
        self.items
            .iter()
            .rev()
            .find(|i| i.slot == slot)
            .map(|i| i.q.clone())
            .or_else(|| bank::fixed(slot, "", self.tongue()))
            .or_else(|| self.ready(slot, 0))
    }

    /// The question for a place, if it was thought of already.
    fn ready(&self, slot: Slot, nth: usize) -> Option<Question> {
        // Of the hobbies there may be two: what was thought of for the first few before one was
        // picked, and the question of one further down, thought of since. The first has nothing for
        // that one: looked for in both, or it is thought of again and again and never shown (X7).
        self.ahead
            .iter()
            .filter(|a| {
                a.slot == slot && (a.nth == nth || (slot == Slot::HobbyMore && a.on.is_some()))
            })
            .find_map(|a| self.out_of(a, slot, nth))
    }

    fn out_of(&self, a: &Ahead, slot: Slot, nth: usize) -> Option<Question> {
        let Some(on) = a.on else {
            let mut q = a.made.get(&0)?.clone();
            if slot == Slot::Does {
                // Written for everyone who might come: only what is for those who were picked.
                let who = self.of(Slot::Serves)?.given.as_ref()?.chose.clone();
                let v: Vec<Choice> = q
                    .options
                    .into_iter()
                    .filter(|c| c.whose.is_empty() || c.whose.iter().any(|w| who.contains(w)))
                    .collect();
                if v.iter()
                    .filter(|c| c.act != "quote" && c.act != "send_materials")
                    .count()
                    < 2
                {
                    return None;
                }
                q = Question {
                    key: String::new(),
                    because: q.because,
                    ..bank::does_question(v, self.tongue())
                };
            }
            return Some(q);
        };
        // The last one answered there: the second "either" hangs on the first.
        let g = self
            .items
            .iter()
            .rev()
            .find(|i| i.slot == on && i.given.is_some())?;
        let g = g.given.as_ref()?;
        if slot == Slot::HobbyMore {
            let hobby = self.hobbies().get(nth).cloned()?;
            return a
                .made
                .get(g.chose.get(nth)?)
                .filter(|q| q.tag == hobby)
                .cloned();
        }
        match g.chose.as_slice() {
            // A price list pasted is no answer of its own.
            [i] if on == Slot::Price || g.text.trim().is_empty() => a.made.get(i).cloned(),
            // "Rather not say": the first question does not hang on how old they are.
            [] if on == Slot::Age => a.made.get(&1).cloned(),
            _ => None,
        }
    }

    /// Goes to what comes next: a question that is there, one thought of before, or waiting.
    pub fn go_on(&mut self, p: &mut Profile) {
        self.screen = Screen::Question;
        match self.next(p) {
            Next::Here(i) => {
                self.at = i;
                self.waiting = false;
            }
            Next::Ask(slot, nth) => {
                let job = p.pro.job.clone().unwrap_or_default();
                let q = bank::fixed(slot, &job, self.tongue()).or_else(|| self.ready(slot, nth));
                match q {
                    Some(q) => {
                        self.take(slot, nth, q);
                    }
                    None => {
                        self.at = self
                            .items
                            .iter()
                            .position(|i| i.slot > slot)
                            .unwrap_or(self.items.len());
                        self.waiting = true;
                    }
                }
            }
            Next::Enough => {
                // Asked for often enough: without it, then.
                p.without.clear();
                p.go_without(&self.lacks());
                self.waiting = false;
                self.at = self.items.len().saturating_sub(1);
                // Who can talk with it, then the address. "Make it more like you": it stops on
                // "Noted, it is a bit more like you" with "A few more" and "That's enough".
                self.screen = match self.then {
                    Some(Screen::Done) => Screen::Know,
                    t => t.unwrap_or(Screen::Who),
                };
                self.then = self.then.filter(|t| *t == Screen::Done);
            }
        }
    }

    /// A question comes on the screen.
    fn take(&mut self, slot: Slot, nth: usize, q: Question) {
        self.ahead.retain(|a| {
            a.slot > slot || (a.slot == slot && (a.nth > nth || slot == Slot::HobbyMore))
        });
        let want = self.want_of(slot).unwrap_or_default();
        if !want.is_empty() {
            *self.asked.entry(want.clone()).or_default() += 1;
            self.wanting = self.wanting.take().filter(|w| *w != want);
        }
        self.at = self.put(slot, q);
        self.items[self.at].want = want;
        self.waiting = false;
    }

    /// What was asked because of one question, and because of those: to be thought of again when its
    /// answer changes. The order's own ties, and the ones the model said.
    pub fn affected(&self, id: &str) -> Vec<String> {
        use Slot::*;
        let by_order = |on: Slot| -> &'static [Slot] {
            match on {
                Gender | Age => &[Tone, Tone2],
                Either | Scene => &[Insight],
                HobbyMore | View | Extra => &[Insight2],
                Hobbies => &[HobbyMore, Insight2],
                Tone => &[ToneWork],
                Fork => &[
                    WorkWhat, WorkKind, Serves, Does, Price, ToneWork, FreeWork, WorkExtra,
                    Materials,
                ],
                WorkWhat => &[WorkKind, Serves, Does, WorkExtra],
                WorkKind => &[Serves, Does, WorkExtra],
                Serves => &[Does, ToneWork],
                Price => &[ToneWork],
                _ => &[],
            }
        };
        let mut out: Vec<String> = vec![id.into()];
        let mut i = 0;
        while let Some(on) = out.get(i).cloned() {
            i += 1;
            let Some(at) = self.items.iter().position(|x| x.id == on) else {
                continue;
            };
            let slot = self.items[at].slot;
            let hobbies = self.hobbies();
            for x in &self.items[at + 1..] {
                let mut hit = by_order(slot).contains(&x.slot) || x.q.because.contains(&on);
                // Still among the ones picked: what was asked of it stands.
                if slot == Hobbies && x.slot == HobbyMore {
                    hit = !hobbies.contains(&x.q.tag);
                }
                // What they said of themselves in their own words is theirs.
                if matches!(x.slot, Insight | Insight2) && !x.wrote().is_empty() {
                    hit = false;
                }
                if hit && !out.contains(&x.id) {
                    out.push(x.id.clone());
                }
            }
        }
        out.remove(0);
        out
    }

    /// Writes an answer down, for the one on the screen; what hangs on one that changed goes, the
    /// rest stays. Then on to the next.
    pub fn answer(&mut self, given: Given, p: &mut Profile) {
        let Some(it) = self.items.get_mut(self.at) else {
            return;
        };
        // Picked before the other set was there: that one is not waited for any more.
        it.again = false;
        let other_set = it.old.take().is_some();
        let before = it.given.replace(given.clone());
        let (id, slot) = (it.id.clone(), it.slot);
        if other_set || before.as_ref().is_some_and(|b| *b != given) {
            self.drop_after(&id, p);
        } else if slot != Slot::Price && !given.text.trim().is_empty() {
            // Thought of before this was written: it has to be read first.
            self.ahead.clear();
        }
        let l = self.tongue();
        if let Some(it) = self.items.iter().find(|x| x.id == id) {
            apply(it, p, l);
        }
        self.look_for_pro(p);
        // They said what they do after all, or that they do something else.
        if p.work != Some(true) && self.works() && !self.lacks().contains(&"work") {
            p.works(true);
        }
        let job = p.pro.job.clone().unwrap_or_default();
        self.items
            .retain(|i| i.slot != Slot::Pro || i.given.is_some() || i.q.tag == job);
        self.go_on(p);
    }

    /// What was asked because of a question goes, and what it had set: thought of again.
    fn drop_after(&mut self, id: &str, p: &mut Profile) {
        let gone = self.affected(id);
        for x in self.items.iter().filter(|x| gone.contains(&x.id)) {
            unapply(x, p);
            if x.slot == Slot::ToneWork {
                self.licensed = None;
            }
        }
        self.items.retain(|x| !gone.contains(&x.id));
        self.ahead.clear();
    }

    /// Where they are, as an action that goes on says it: the question's id, else the screen. Said
    /// twice, the second one is of before.
    pub fn here(&self) -> String {
        if let Some(i) = self.current() {
            return i.id.clone();
        }
        json!(self.screen).as_str().unwrap_or("").to_string()
    }

    /// The question on the screen is left without an answer.
    fn leave(&mut self) {
        let at = self.at;
        if self.screen == Screen::Question
            && !self.waiting
            && let Some(i) = self.items.get_mut(at)
        {
            i.settle();
        }
    }

    /// A profession whose judgement is held back in anything they wrote or picked about their work.
    fn look_for_pro(&self, p: &mut Profile) {
        let heard = self
            .items
            .iter()
            .filter(|i| {
                matches!(
                    i.slot,
                    Slot::WorkWhat | Slot::WorkKind | Slot::FreeWork | Slot::WorkExtra | Slot::Free
                )
            })
            .flat_map(|i| {
                i.chosen()
                    .iter()
                    .map(|c| format!("{}{}", c.t, c.s))
                    .chain([i.wrote().to_string()])
                    .collect::<Vec<_>>()
            })
            .find_map(|t| pro_of(&t));
        p.heard_pro(heard.or(self.licensed.as_deref()));
    }

    /// The answers the page is written from.
    pub fn key(&self, p: &Profile) -> String {
        use sha2::{Digest, Sha256};
        let v: Vec<Value> = self
            .items
            .iter()
            .filter(|i| i.told() && !matches!(i.slot, Slot::Pro | Slot::Materials))
            .map(|i| json!([i.id, i.given]))
            .collect();
        let m: Vec<&str> = p.materials.iter().map(|m| m.path.as_str()).collect();
        pocketpane_crypto::people::hex(
            Sha256::digest(json!([v, m]).to_string().as_bytes()).as_slice(),
        )[..16]
            .to_string()
    }

    /// The page is written from the answers as they are.
    pub fn page_ready(&self, p: &Profile) -> bool {
        self.written == self.key(p)
    }

    /// Writes the page without the model: what each answer says of them.
    pub fn plain_lines(&self) -> Vec<words::Said> {
        let l = self.tongue();
        let mut out = vec![];
        for i in self.items.iter().filter(|i| i.told()) {
            let line = |section: &str, text: String, view: bool| words::Said {
                section: section.into(),
                text,
                view,
                from: vec![i.id.clone()],
                ..words::Said::default()
            };
            let ours = |section: &str, key: &str, args: Vec<Word>| words::Said {
                key: key.into(),
                text: bank::line(key, &args, l).chars().take(200).collect(),
                args,
                ..line(section, String::new(), false)
            };
            let own = i.wrote().to_string();
            let view = i.q.kind == "view";
            match i.slot {
                Slot::Gender | Slot::Age | Slot::Fork => {}
                // Out of the drawer it only says the answers again.
                Slot::Insight | Slot::Insight2 if own.is_empty() && !i.q.key.is_empty() => {}
                Slot::Insight | Slot::Insight2 => {
                    let t = i.chosen().first().map_or(own, |c| c.t.clone());
                    // The card says "you …"; the page's lines are without it where the language's are.
                    let you = bank::you(l);
                    let t = if you.is_empty() {
                        t.as_str()
                    } else {
                        t.trim_start_matches(you.as_str())
                    };
                    out.push(line("daily", t.into(), false));
                }
                Slot::Hobbies => {
                    out.push(ours("daily", "line.hobbies", i.words()));
                }
                Slot::Tone | Slot::Tone2 => {
                    out.push(match i.chosen().first() {
                        Some(c) => ours("voice", "line.tone", vec![c.word()]),
                        None => ours("voice", "line.own_tone", vec![]),
                    });
                }
                Slot::Free | Slot::FreeWork => {
                    let s = if i.slot == Slot::Free {
                        "daily"
                    } else {
                        "work"
                    };
                    for t in own
                        .split_inclusive(['。', '！', '？', '；', ';', '\n'])
                        .map(|t| t.trim().trim_end_matches(['；', ';']))
                        .filter(|t| t.chars().count() > 1)
                        .take(6)
                    {
                        out.push(line(s, t.chars().take(120).collect(), false));
                    }
                }
                _ if ["work_what", "work_kind"].contains(&i.q.kind.as_str())
                    && i.chosen().iter().all(|c| c.line.is_empty()) =>
                {
                    if let Some(w) = i.words().into_iter().next() {
                        out.push(ours("work", &format!("line.{}", i.q.kind), vec![w]));
                    }
                }
                Slot::Serves
                | Slot::Does
                | Slot::Price
                | Slot::ToneWork
                | Slot::Pro
                | Slot::Materials => {}
                _ => {
                    let s = if i.slot == Slot::WorkExtra {
                        "work"
                    } else {
                        "daily"
                    };
                    for c in i.chosen() {
                        let t = if c.line.is_empty() { &c.t } else { &c.line };
                        out.push(words::Said {
                            key: if c.line.is_empty() {
                                String::new()
                            } else {
                                c.part("line")
                            },
                            // Only a hobby of their own is a word in it.
                            args: if c.key.contains(".other.") {
                                i.q.args.clone()
                            } else {
                                vec![]
                            },
                            ..line(s, t.clone(), view)
                        });
                    }
                    if !own.is_empty() {
                        let word = |text: &str, key: &str| Word {
                            text: text.into(),
                            key: key.into(),
                        };
                        // A title with something in it would be a sentence in a sentence.
                        let key = if i.q.args.is_empty() {
                            &i.q.title_key
                        } else {
                            ""
                        };
                        out.push(words::Said {
                            view,
                            ..ours(s, "line.said", vec![word(&i.q.title, key), word(&own, "")])
                        });
                    }
                }
            }
        }
        out
    }

    /// Puts the page's lines into the profile: what they changed stays as it is, what they deleted
    /// stays away, and so does what another page of theirs put there.
    pub fn write_page(&mut self, said: Vec<words::Said>, p: &mut Profile) {
        let mine = |from: &[String], p: &Profile| {
            from.iter().any(|q| p.gone.contains(q))
                || (!from.is_empty()
                    && from
                        .iter()
                        .all(|q| p.lines.iter().any(|l| l.edited && l.from.contains(q))))
        };
        // What they kept to themselves stays so however it is said now.
        let private: Vec<String> = p
            .lines
            .iter()
            .filter(|l| l.private)
            .flat_map(|l| l.from.clone())
            .collect();
        p.lines
            .retain(|l| l.edited || l.private || l.from.is_empty());
        let mut others = BTreeMap::new();
        for s in said {
            if mine(&s.from, p) || s.from.iter().any(|q| private.contains(q)) {
                continue;
            }
            let id = p.add_line(&s.section, &s.text, s.view);
            if let Some(l) = p.lines.iter_mut().find(|l| l.line_id == id) {
                l.from = s.from;
                l.key = s.key;
                l.args = s.args;
            }
            if !s.others.is_empty() {
                others.insert(id, s.others);
            }
        }
        p.settle_voice();
        self.others = others;
        self.written = self.key(p);
    }

    /// The words above a question: its reaction to the one before.
    fn above(&self) -> Value {
        let slot = if self.waiting {
            None
        } else {
            self.items.get(self.at).map(|i| i.slot)
        };
        match slot {
            // "I know the everyday you pretty well" said only after the everyday questions, which the waking no longer asks
            Some(Slot::Fork) if self.more() => {
                return json!({ "kind": "daily_done", "text": "", "words": [] });
            }
            Some(Slot::WorkWhat) => return json!({ "kind": "lets_work", "text": "", "words": [] }),
            Some(Slot::Pro) => {
                let q = &self.items[self.at].q;
                return json!({ "kind": "job", "text": q.tag, "words": q.args });
            }
            _ => {}
        }
        let Some(prev) = self
            .at
            .checked_sub(1)
            .and_then(|i| self.items.get(i))
            .filter(|i| i.told())
        else {
            return Value::Null;
        };
        let say = |kind: &str, v: Vec<Word>| {
            let t: Vec<&str> = v.iter().map(|w| w.text.as_str()).collect();
            json!({ "kind": kind, "text": t.join(self.tongue().and()), "words": v })
        };
        match prev.slot {
            Slot::Hobbies | Slot::WorkWhat | Slot::WorkKind | Slot::Serves => {
                say("chose", prev.words())
            }
            Slot::Either
            | Slot::Scene
            | Slot::HobbyMore
            | Slot::View
            | Slot::Extra
            | Slot::Extra2
            | Slot::WorkExtra
            | Slot::Last => say(
                "noted",
                prev.chosen()
                    .first()
                    .filter(|c| !c.echo.is_empty())
                    .map(|c| Word {
                        text: c.echo.clone(),
                        key: c.part("echo"),
                    })
                    .into_iter()
                    .collect(),
            ),
            _ => Value::Null,
        }
    }

    /// How much colour the face has (0 to 1): only that, never how many are left.
    fn color(&self) -> f64 {
        match self.screen {
            Screen::Hello => 0.1,
            Screen::Question if self.then.is_none() => {
                let n = self.items.iter().filter(|i| i.told()).count();
                ((15 + n.min(15) * 5) as f64 / 100.0).min(0.9)
            }
            _ => 1.0,
        }
    }
}

/// What an answer changes in the profile itself (the page's sentences come later).
fn apply(i: &Item, p: &mut Profile, l: Lang) {
    let one = i.given.as_ref().and_then(|g| g.chose.first()).copied();
    let label = i.chosen().first().map(|c| c.t.clone());
    match i.slot {
        Slot::Gender => p.gender = label,
        Slot::Age => p.age = label,
        Slot::Tone | Slot::Tone2 if i.told() => {
            let (how, says) = tone(i, l);
            p.voice.friends = how;
            p.voice.example(&bank::friend_asks(l), &says);
        }
        Slot::ToneWork if i.told() => {
            let (how, says) = tone(i, l);
            p.voice.work = if one == Some(0) && i.batch == 0 {
                String::new()
            } else {
                how
            };
            p.voice.example(&bank::work_asks(l), &says);
        }
        Slot::Fork => p.works(one == Some(0)),
        Slot::Serves => p.serves = i.all(),
        Slot::Does if i.told() => {
            let has = |act: &str| i.chosen().iter().any(|c| c.act == act);
            p.does.send_materials = has("send_materials");
            // Not ticked though it was there: what they ask is passed on.
            if i.q.options.iter().any(|c| c.act == "answer") {
                p.does.answer = has("answer");
            }
            // Whether it quotes is the next screen's ("Do you charge for it?"): ticked here or not, the
            // price list decides.
            // The two with a switch of their own are said by it ([`Profile::does_list`]).
            let own = |t: &String| {
                !i.chosen()
                    .iter()
                    .any(|c| c.t == *t && ["send_materials", "quote"].contains(&c.act.as_str()))
            };
            p.does.custom = i.all().into_iter().filter(own).take(10).collect();
        }
        Slot::Price => {
            p.pricing = match one {
                Some(0) => "none",
                Some(1) => "price_list",
                _ => "each_time",
            }
            .into();
            p.prices = if one == Some(1) {
                prices(i.wrote())
            } else {
                vec![]
            };
            if one == Some(1) {
                p.does.quote = true;
            }
        }
        // Of another profession than the one they have now: nothing is opened by it.
        Slot::Pro if p.pro.job.as_deref() == Some(i.q.tag.as_str()) => {
            p.pro.told_job = p.pro.job.clone();
            p.pro.on = one == Some(1) && p.pro.job.is_some();
        }
        _ => {}
    }
}

/// The question is not there any more: nor is what its answer did.
fn unapply(i: &Item, p: &mut Profile) {
    let d = Profile::default();
    match i.slot {
        Slot::Tone | Slot::Tone2 => p.voice.friends = String::new(),
        Slot::ToneWork => p.voice.work = String::new(),
        Slot::Serves => p.serves = vec![],
        Slot::Does => p.does = d.does,
        Slot::Price => {
            p.pricing = d.pricing;
            p.prices = vec![];
        }
        _ => {}
    }
}

fn tone(i: &Item, l: Lang) -> (String, String) {
    match i.chosen().first() {
        Some(c) => (
            SOFTENERS
                .iter()
                .fold(c.t.as_str(), |t, s| t.trim_end_matches(s))
                .to_string(),
            c.s.clone(),
        ),
        None => (
            super::words::t(
                l,
                "Like this: “{text}”",
                &[("text", &i.wrote().chars().take(100).collect::<String>())],
            ),
            i.wrote().to_string(),
        ),
    }
}

/// A price list as pasted.
fn prices(t: &str) -> Vec<Price> {
    super::profile::prices(&json!(t)).unwrap_or_default()
}

/// What the page shows of it all (`clone.setup` of the state, protocol-people 10.3).
pub fn view(db: &PeopleDb, p: &Profile) -> Value {
    let s = match Setup::load(db) {
        Some(s) if p.started_ms.is_some() => s,
        _ => {
            return json!({
                "screen": null, "color": 0.0, "thinking": false, "trouble": null, "left_out": [],
                "here": "", "without": [], "can_back": false, "can_next": false, "question": null,
            });
        }
    };
    let mut v = json!({
        "screen": match s.screen { Screen::Done => Value::Null, x => json!(x) },
        "color": s.color(),
        "thinking": s.thinking(p),
        "trouble": s.trouble,
        "left_out": s.left_out,
        "here": s.here(),
        "without": p.without,
        "can_back": s.can_back(),
        "can_next": s.can_next(),
        "question": s.question_view(p),
    });
    match s.screen {
        // "Make it more like you" ended a few: "Noted, it is a bit more like you", no page under it.
        Screen::Know if s.then == Some(Screen::Done) => v["more_done"] = json!(true),
        Screen::Know | Screen::Page => v["page"] = s.page_view(p),
        Screen::Address => {
            // The ID is taken on the phone (the registry is on): nothing to type here.
            let phone = db.kv(run::ID_ON_PHONE) == Some(json!(true));
            v["address"] = json!({ "ideas": s.ideas, "looking": !s.ideas_at && !phone,
                                   "id_on_phone": phone });
            // Named here, confirmed on the phone: where that stands.
            if let Some(a) = run::id_ask(db) {
                v["address"]["asked"] = a;
            }
        }
        Screen::Poster => {
            let a = db.kv(super::ADDRESS);
            let name = a.as_ref().and_then(Value::as_str).unwrap_or("");
            v["poster"] = json!({
                "name": super::own_name(db),
                "address": crate::clone::page_address(name),
                "url": crate::clone::page_url(name),
            });
        }
        _ => {}
    }
    // Awake, it is in the settings too (desktop-clone-settings 3.2).
    if p.awake_ms.is_some() && v["page"].is_null() && v["more_done"].is_null() {
        v["page"] = s.page_view(p);
    }
    v
}

impl Setup {
    /// The screen waits for the model.
    pub fn thinking(&self, p: &Profile) -> bool {
        match self.screen {
            Screen::Question => self.waiting || self.current().is_some_and(|i| i.again),
            Screen::Page => !self.page_ready(p),
            _ => false,
        }
    }

    fn can_back(&self) -> bool {
        match self.screen {
            // "Teach me a bit more" later on: only among these few, the rest was settled long ago.
            Screen::Question if self.then == Some(Screen::Done) => self
                .at
                .checked_sub(1)
                .and_then(|i| self.items.get(i))
                .is_some_and(|i| i.slot == Slot::Last),
            Screen::Question => self.at > 0 || self.then.is_none(),
            Screen::Know | Screen::Page | Screen::Who | Screen::Address => true,
            _ => false,
        }
    }

    /// "Next question" without answering again: they went back to one that is answered.
    fn can_next(&self) -> bool {
        match self.screen {
            Screen::Question => self
                .current()
                .is_some_and(|i| i.given.is_some() || i.old.is_some()),
            Screen::Done | Screen::Address => false,
            _ => true,
        }
    }

    fn question_view(&self, p: &Profile) -> Value {
        let Some(i) = self.current() else {
            return if self.screen == Screen::Question {
                // The reaction is there before the question is.
                json!({ "id": null, "above": self.above() })
            } else {
                Value::Null
            };
        };
        let kind = i.q.kind.as_str();
        let pick = match kind {
            "hobbies" | "serves" | "does" => "many",
            "free" | "free_work" | "materials" => "none",
            _ => "one",
        };
        let options: Vec<Value> =
            i.q.options
                .iter()
                .map(|c| {
                    json!({
                        "title": c.t, "title_key": c.key, "sub": c.s,
                        "sub_key": if c.s.is_empty() { String::new() } else { c.part("sub") },
                        "args": c.args,
                    })
                })
                .collect();
        let mut v = json!({
            "id": i.id,
            "kind": kind,
            "above": self.above(),
            "title": i.q.title,
            "title_key": i.q.title_key,
            "args": i.q.args,
            "sub": i.q.sub,
            "sub_key": i.q.sub_key,
            "tag": i.q.tag,
            "pick": pick,
            "options": options,
            "picked": i.q.picked,
            "chosen": i.given.as_ref().map(|g| g.chose.clone()),
            "wrote": i.wrote(),
            "skipped": i.given.as_ref().is_some_and(|g| g.skipped),
            "can_skip": !matches!(kind, "work_fork" | "insight" | "pro"),
            "can_write": !matches!(kind, "gender" | "age" | "work_fork" | "pro" | "materials"),
            "can_reroll": i.slot.tone(),
            "fallback": !i.q.key.is_empty() && bank::fixed(i.slot, "", Lang::En).is_none(),
            "key": i.q.key,
        });
        match kind {
            "gender" => v["keep_quiet"] = json!(p.hide_gender),
            "age" => v["keep_quiet"] = json!(p.hide_age),
            "work_what" => {
                v["projects"] = json!(if i.projects.is_empty() {
                    "offer"
                } else {
                    i.projects.as_str()
                });
            }
            _ => {}
        }
        v
    }

    /// "This is the you I know": the sentences by stretch, each with other ways to say it.
    fn page_view(&self, p: &Profile) -> Value {
        let rows = |section: &str| -> Vec<Value> {
            p.lines
                .iter()
                .filter(|l| l.section == section)
                .map(|l| {
                    json!({
                        "line_id": l.line_id, "text": l.text, "edited": l.edited,
                        "private": l.private, "key": l.key, "args": l.args,
                        "others": self.others.get(&l.line_id).cloned().unwrap_or_default(),
                    })
                })
                .collect()
        };
        // What is set, not only said: changed by its own setting.
        let l = self.tongue();
        let set = |field: &str, key: &str, args: Vec<Word>| json!({ "field": field, "text": bank::line(key, &args, l), "key": key, "args": args });
        let words = |v: &[String]| v.iter().map(|t| bank::word(t)).collect::<Vec<_>>();
        let work = (p.work == Some(true)).then(|| {
            let mut sets = vec![];
            if !p.serves.is_empty() {
                sets.push(set("serves", "set.serves", words(&p.serves)));
            }
            let does = p.does_list(l);
            if !does.is_empty() {
                sets.push(set("do", "set.do", words(&does)));
            }
            sets.push(set("pricing", &format!("set.{}", p.pricing), vec![]));
            json!({ "lines": rows("work"), "sets": sets })
        });
        // Out of the drawer, the sentence has a name too.
        let ours = |a: &str| {
            self.items
                .iter()
                .flat_map(|i| &i.q.options)
                .find(|c| c.s == a && !a.is_empty())
                .map_or(String::new(), |c| c.part("sub"))
        };
        json!({
            "ready": self.page_ready(p),
            "gender": p.gender,
            "gender_key": p.gender.as_deref().map(|g| bank::word(g).key),
            "age": p.age,
            "age_key": p.age.as_deref().map(|a| bank::word(a).key),
            "daily": rows("daily"),
            "voice": rows("voice"),
            "example": p.voice.examples.iter().find(|(q, _)| bank::is(q, "ask.friend"))
                .or(p.voice.examples.first())
                .map(|(q, a)| json!({
                    "q": q, "q_key": if bank::is(q, "ask.friend") { "ask.friend" } else { "" },
                    "a": a, "a_key": ours(a),
                })),
            "work": work,
        })
    }
}

/// The address screen waiting for the ID asked of my phone: the rounds go on every few
/// seconds meanwhile, so the screen moves on by itself once the phone took it.
pub fn waits_for_phone_id(db: &PeopleDb) -> bool {
    db.kv(run::ID_ON_PHONE) == Some(serde_json::json!(true))
        && Setup::load(db).is_some_and(|s| s.screen == Screen::Address)
}
