//! Who the clone speaks for: the
//! person as it knows them, how they talk, what it may talk about, what it does for them, its
//! numbers. One row of the ledger (`clone_profile`), only on this computer: nothing here goes to
//! the server but the few numbers it enforces ([`Profile::server_settings`]).

use super::i18n::profile as words_of;
use super::words::{self, Lang, plain, t};
use crate::people::db::PeopleDb;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// What was wrong with a sentence of the trial, as a line of "how you talk".
/// Its text is the sentence's [`words`] key; the line keeps the text older versions stored.
pub const VOICE_NOTES: [(&str, &str); 3] = [
    ("too_formal", "Not too formal. Casual, like a text message."),
    ("too_casual", "Not too casual. A bit more measured."),
    ("too_much", "Keep it shorter. A sentence or two is enough."),
];

/// A line of "this is the you I know".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Line {
    /// `ab_…`.
    pub line_id: String,
    /// `daily`, `voice` or `work`.
    pub section: String,
    /// The sentence.
    pub text: String,
    /// "For my eyes only": never in front of the clone when it talks with someone.
    pub private: bool,
    /// What the person thinks of something, or something that happened to them.
    pub view: bool,
    /// In the person's own words ("edited"): never written over ([`super::interview`]).
    pub edited: bool,
    /// The questions of the interview it comes from.
    pub from: Vec<String>,
    /// The name of a sentence of ours (written without the model), for the page's own language;
    /// empty once they changed it.
    pub key: String,
    /// What goes into it.
    pub args: Vec<super::interview::Word>,
}

/// One kind of thing to talk about.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Topic {
    /// Its id (`work`, `family`, …).
    pub topic_id: String,
    /// As the page shows it.
    pub label: String,
    /// The person lets the clone talk about it.
    pub on: bool,
    /// Off unless turned on by the person.
    pub sensitive: bool,
}

/// A profession whose judgement the clone does not give by itself.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Pro {
    /// Lawyer, doctor, accountant, financial adviser; none: the switch is not shown.
    pub job: Option<String>,
    /// The person said it may.
    pub on: bool,
    /// Since when, ms ("the day it was allowed"); none while it may not.
    pub since_ms: Option<i64>,
    /// As it came up in the interview, when no line of the page names it.
    pub heard: Option<String>,
    /// The profession they were told of what it means for (explained once).
    pub told_job: Option<String>,
}

/// What it does for the person.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Does {
    /// Answers from what it was given.
    pub answer: bool,
    /// Sends the files marked "can send".
    pub send_materials: bool,
    /// Quotes from the price list.
    pub quote: bool,
    /// Asks again after some days (each nodded first).
    pub follow_up: bool,
    /// Takes files people hand in.
    pub accept_files: bool,
    /// In the person's own line's words.
    pub custom: Vec<String>,
}

impl Default for Does {
    fn default() -> Does {
        Does {
            answer: true,
            send_materials: true,
            quote: true,
            follow_up: false,
            accept_files: true,
            custom: vec![],
        }
    }
}

/// One line of the price list.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Price {
    /// What.
    pub item: String,
    /// How much, as written.
    pub price: String,
}

/// "Make one by the rules": what the person wants asked and how it is filled in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Rule {
    /// Its name: "Sign-up".
    pub name: String,
    /// A few lines: "ask for name, number of people, which day".
    pub text: String,
}

/// Rules at most, the longest name and the longest text.
pub const RULES: (usize, usize, usize) = (10, 30, 500);

/// A file or folder it may answer from.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Material {
    /// Where, absolute.
    pub path: String,
    /// "Can send": it may be given away whole.
    pub can_send: bool,
    /// What the page says about it when it could not be read whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Which kinds of things it is about ([`Topic::topic_id`]), as the person said.
    pub topics: Vec<String>,
    /// Given once it was awake and not said yet: asked on the page.
    pub ask_topics: bool,
}

/// What it shows off with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Skills {
    /// "Say a name, get a small game".
    pub game: bool,
    /// "Make a small web page".
    pub page: bool,
    /// "Make an intro page for the other side".
    pub intro: bool,
    /// "Quiz me".
    pub quiz: bool,
}

impl Default for Skills {
    fn default() -> Skills {
        Skills {
            game: true,
            page: true,
            intro: true,
            quiz: true,
        }
    }
}

/// A question of "Quiz me".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Quiz {
    /// `qz_…`.
    pub quiz_id: String,
    /// The question.
    pub text: String,
    /// The choices.
    pub options: Vec<String>,
    /// Which one is right.
    pub answer: usize,
    /// Asked.
    pub on: bool,
    /// A true word about the person, said with the answer; may be empty.
    pub fact: String,
    /// The person looked it over: never asked before.
    pub seen: bool,
}

/// How the person talks.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Voice {
    /// With friends: "easygoing, straight to the point".
    pub friends: String,
    /// With people who come about work; empty: as with friends.
    pub work: String,
    /// What they often say.
    pub phrases: Vec<String>,
    /// A question and how they would answer it, the newest first.
    pub examples: Vec<(String, String)>,
}

impl Voice {
    /// How they answer a question; what was there for the same one goes.
    pub fn example(&mut self, q: &str, a: &str) {
        let (q, a) = (cut(q, 200), cut(a, 500));
        self.examples.retain(|(x, _)| *x != q);
        if !a.is_empty() {
            self.examples.insert(0, (q, a));
        }
        self.examples.truncate(12);
    }
}

/// The clone's profile.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    /// When waking it began.
    pub started_ms: Option<i64>,
    /// When it woke (since then it stands in for the person).
    pub awake_ms: Option<i64>,
    /// Male, female; only to learn the voice from.
    pub gender: Option<String>,
    /// The age group.
    pub age: Option<String>,
    /// "If asked, do not say whether I am a man or a woman".
    pub hide_gender: bool,
    /// "If asked, do not say how old I am".
    pub hide_age: bool,
    /// The clone's own name, only for how it introduces itself.
    pub name: String,
    /// "One-line intro": on top of the web page and on the link when it is shared; anyone reads it.
    pub one_liner: String,
    /// "This is the you I know".
    pub lines: Vec<Line>,
    /// The questions whose lines they deleted: not written again.
    pub gone: Vec<String>,
    /// What they would not say though asked again (`daily`, `view`, `voice`, `work`): it goes
    /// without, and says so.
    pub without: Vec<String>,
    /// How the person talks.
    pub voice: Voice,
    /// People come about work (the branch of the interview).
    pub work: Option<bool>,
    /// Whom it receives ("people who use it", "people who want to work together").
    pub serves: Vec<String>,
    /// What it may talk about.
    pub topics: Vec<Topic>,
    /// "Never talk about".
    pub no_go: Vec<String>,
    /// Small talk is in (yes unless turned off).
    pub chitchat: bool,
    /// The profession and its switch.
    pub pro: Pro,
    /// What it does.
    #[serde(rename = "do")]
    pub does: Does,
    /// `none`, `price_list`, `each_time` (skipped: each time).
    pub pricing: String,
    /// The price list.
    pub prices: Vec<Price>,
    /// What else it fills in by.
    pub rules: Vec<Rule>,
    /// What it may answer from.
    pub materials: Vec<Material>,
    /// What it shows off with.
    pub skills: Skills,
    /// The questions about the person.
    pub quiz: Vec<Quiz>,
    /// Things made on the spot for one person, ever.
    pub build_per_visitor: u32,
    /// Things made on the spot for everyone in a day.
    pub build_daily_limit: u32,
    /// People ask first.
    pub approval_required: bool,
    /// Sentences a person may say to it in a day; none: no limit.
    pub visitor_daily_limit: Option<u32>,
    /// All of them together; none: no limit.
    pub total_daily_limit: Option<u32>,
    /// The next short id.
    pub next: u64,
}

impl Default for Profile {
    fn default() -> Profile {
        let topic = |id: &str, label: &str, sensitive: bool| Topic {
            topic_id: id.into(),
            label: label.into(),
            on: !sensitive,
            sensitive,
        };
        Profile {
            started_ms: None,
            awake_ms: None,
            gender: None,
            age: None,
            // Not ticked unless they tick it.
            hide_gender: false,
            hide_age: false,
            name: String::new(),
            one_liner: String::new(),
            lines: vec![],
            gone: vec![],
            without: vec![],
            voice: Voice::default(),
            work: None,
            serves: vec![],
            topics: vec![
                topic("work", words::k("Work and working together"), false),
                topic("hobby", words::k("Hobbies and everyday life"), false),
                topic("family", words::k("Family matters"), true),
                topic("health", words::k("Health|topic"), true),
                topic("money", words::k("Income and savings"), true),
            ],
            no_go: vec![],
            chitchat: true,
            pro: Pro::default(),
            does: Does::default(),
            pricing: "each_time".into(),
            prices: vec![],
            rules: vec![],
            materials: vec![],
            skills: Skills::default(),
            quiz: vec![],
            build_per_visitor: 3,
            build_daily_limit: 20,
            approval_required: true,
            visitor_daily_limit: Some(50),
            total_daily_limit: Some(500),
            next: 1,
        }
    }
}

/// As many letters as the server keeps of it, counted as it counts them (UTF-16, as JavaScript's
/// `length`): most emoji are two.
pub const ONE_LINER: usize = 60;

/// Longer than [`ONE_LINER`].
fn long(t: &str) -> bool {
    t.encode_utf16().count() > ONE_LINER
}

/// On one line, and without what the server takes for a control character: what was pasted keeps its
/// words, its tabs and line breaks are spaces.
pub fn one_line(t: &str) -> String {
    t.split(|c: char| c.is_whitespace() || c.is_control() || ('\u{2028}'..='\u{2029}').contains(&c))
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Why a change was not made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    /// The protocol's word (10.3 「C5a」): `bad_request`, `project_folder`, `no_file`, `store`,
    /// `sensitive` (C5d).
    pub error: &'static str,
    /// Which setting.
    pub field: String,
    /// For the person, when there is something to say.
    pub card_text: Option<String>,
}

/// [`Refused`] for a value that is not one the setting takes.
pub fn bad(field: &str) -> Refused {
    Refused {
        error: "bad_request",
        field: field.into(),
        card_text: None,
    }
}

/// The profession a description of work names, if it is one whose judgement is held back.
pub fn pro_of(text: &str) -> Option<&'static str> {
    let low = text.to_lowercase();
    // English ones as words of their own: 「cpa」 is not in 「cpap」.
    let has = |w: &str| {
        low.match_indices(w).any(|(i, _)| {
            !w.is_ascii()
                || (!low[..i].ends_with(|c: char| c.is_ascii_alphanumeric())
                    && !low[i + w.len()..]
                        .starts_with(|c: char| c.is_ascii_alphabetic() && c != 's'))
        })
    };
    words_of::PROFESSIONS
        .iter()
        .find(|(_, _, words)| words.iter().any(|w| has(w)))
        .map(|(_, stored, _)| *stored)
}

fn cut(s: &str, n: usize) -> String {
    s.trim().chars().take(n).collect()
}

impl Profile {
    /// As kept; the defaults when nothing is.
    pub fn load(db: &PeopleDb) -> Profile {
        db.with_conn(|c| {
            c.query_row("SELECT json FROM clone_profile WHERE id = 1", [], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .ok()
            .flatten()
        })
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
    }

    /// Keeps it.
    pub fn save(&self, db: &PeopleDb, now: i64) -> Result<(), String> {
        let mut p = self.clone();
        // The day they opened it, for as long as it is open.
        p.pro.since_ms = p.pro.on.then(|| p.pro.since_ms.unwrap_or(now));
        let j = serde_json::to_string(&p).map_err(|e| e.to_string())?;
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO clone_profile (id, json, updated_ms) VALUES (1, ?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_ms = excluded.updated_ms",
                params![j, now],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
        })
    }

    /// A short id of its own.
    pub fn new_id(&mut self, prefix: &str) -> String {
        let id = format!("{prefix}_{}", self.next);
        self.next += 1;
        id
    }

    /// Adds a line of "this is the you I know" (the interview; the page).
    pub fn add_line(&mut self, section: &str, text: &str, view: bool) -> String {
        let line_id = self.new_id("ab");
        self.lines.push(Line {
            line_id: line_id.clone(),
            section: section.into(),
            text: cut(text, 300),
            view,
            ..Line::default()
        });
        self.look_for_pro();
        line_id
    }

    /// A profession named in what the person said of their work turns its switch up, off (by default no
    /// professional judgement); none named any more, on the page or in the interview, takes it away.
    fn look_for_pro(&mut self) {
        let job = self
            .lines
            .iter()
            .filter(|l| l.section == "work")
            .find_map(|l| pro_of(&l.text))
            .map(String::from)
            .or_else(|| self.pro.heard.clone());
        if self.pro.job != job {
            self.pro = Pro {
                job,
                on: false,
                since_ms: None,
                heard: self.pro.heard.clone(),
                told_job: self.pro.told_job.clone(),
            };
        }
    }

    /// The profession as the interview heard it, whether or not a line of the page names it.
    pub fn heard_pro(&mut self, job: Option<&str>) {
        self.pro.heard = job.map(String::from);
        self.look_for_pro();
    }

    /// One more kind of thing to talk about; a sensitive one is off until they turn it on.
    pub fn add_topic(&mut self, label: &str, sensitive: bool) {
        let topic_id = self.new_id("tp");
        self.topics.push(Topic {
            topic_id,
            label: cut(label, 20),
            on: !sensitive,
            sensitive,
        });
    }

    /// How they talk is what the page says of it, once it says anything.
    pub fn settle_voice(&mut self) {
        let v: Vec<&str> = self
            .lines
            .iter()
            .filter(|l| l.section == "voice" && !l.private)
            .map(|l| l.text.trim())
            .collect();
        if !v.is_empty() {
            self.voice.friends = v.join(" ");
        }
    }

    /// What was wrong with a sentence in the trial, as a line of the page: seen there, and theirs
    /// to change.
    pub fn note_voice(&mut self, why: &str) {
        let say = VOICE_NOTES;
        let Some(text) = say
            .iter()
            .find(|(w, _)| *w == why)
            .map(|(_, t)| words::k(t))
        else {
            return;
        };
        // The other way round now: the first one goes.
        let against = match why {
            "too_formal" => "too_casual",
            "too_casual" => "too_formal",
            _ => why,
        };
        let drop: Vec<&str> = say
            .iter()
            .filter(|(w, _)| *w == against || *w == why)
            .map(|(_, t)| *t)
            .collect();
        self.lines
            .retain(|l| !drop.iter().any(|k| words::is(&l.text, k)));
        let id = self.add_line("voice", text, false);
        if let Some(l) = self.lines.iter_mut().find(|l| l.line_id == id) {
            l.edited = true;
            l.key = format!("note.{why}");
        }
        self.settle_voice();
    }

    /// It knows enough to say "I more or less know you": who the person is day to day, a
    /// view or a story of theirs, how they talk; and what they do, when people come about work.
    pub fn enough(&self) -> bool {
        self.lacks().is_empty()
    }

    /// What is missing for [`Profile::enough`]; what they would not say is not asked for for ever.
    pub fn lacks(&self) -> Vec<&'static str> {
        let n = |s: &str| self.lines.iter().filter(|l| l.section == s).count();
        [
            ("view", self.lines.iter().any(|l| l.view)),
            ("daily", n("daily") >= 3),
            (
                "voice",
                !self.voice.friends.trim().is_empty() || n("voice") > 0,
            ),
            ("work", self.work != Some(true) || n("work") > 0),
        ]
        .into_iter()
        .filter(|(k, there)| !there && !self.without.iter().any(|w| w == k))
        .map(|(k, _)| k)
        .collect()
    }

    /// It goes without these. No work said: it does not talk about work at all, whoever asks is
    /// passed on to the person.
    pub fn go_without(&mut self, what: &[&str]) {
        for w in what {
            match *w {
                "work" => self.works(false),
                "voice" if self.voice.friends.trim().is_empty() => {
                    self.voice.friends = words::k("Natural and brief").into();
                }
                _ => {}
            }
            if !self.without.iter().any(|x| x == w) {
                self.without.push((*w).into());
            }
        }
    }

    /// Whether people come to it about work, and the switch that goes with it.
    pub fn works(&mut self, on: bool) {
        self.work = Some(on);
        if let Some(t) = self.topics.iter_mut().find(|t| t.topic_id == "work") {
            t.on = on;
        }
        self.without.retain(|w| w != "work");
    }

    /// `asleep`, `waking`, `awake`.
    pub fn stage(&self) -> &'static str {
        match (self.awake_ms, self.started_ms) {
            (Some(_), _) => "awake",
            (None, Some(_)) => "waking",
            (None, None) => "asleep",
        }
    }

    /// Whether a topic is off (one this profile has not got: not off, the rest decides).
    pub fn topic_off(&self, id: &str) -> bool {
        self.topics
            .iter()
            .any(|t| (t.topic_id == id || t.label == id) && !t.on)
    }

    /// What it does for the person, as they put it, and the two with a switch of their own.
    pub fn does_list(&self, l: Lang) -> Vec<String> {
        let mut v = self.does.custom.clone();
        if self.does.send_materials && self.materials.iter().any(|m| m.can_send) {
            v.push(plain(l, "Get product info and files"));
        }
        if self.does.quote && self.pricing == "price_list" && !self.prices.is_empty() {
            v.push(plain(l, "Get a quote from the price list"));
        }
        v
    }

    /// What the opening says it can do: the person's own lines' words
    /// first, else the general ones that are on; at most four.
    pub fn can_help(&self, l: Lang, owner: &str) -> Vec<String> {
        let own = self.does.custom.len();
        let mut v = self.does_list(l);
        if own > 0 {
            // What can be sent and quoted is on it too, whatever else there is.
            let room = 4usize.saturating_sub(v.len() - own).min(own);
            v.drain(room..own);
            return v;
        }
        if self.does.answer {
            v.insert(0, t(l, "Get answers about {owner}", &[("owner", owner)]));
        }
        v.push(t(
            l,
            crate::clone::words::k("Tell {owner} exactly what you need"),
            &[("owner", owner)],
        ));
        v.truncate(4);
        v
    }

    /// How it says who it is: always that it is an AI; its own name only here.
    pub fn intro(&self, l: Lang, owner: &str) -> String {
        match self.name.trim() {
            "" => t(l, "I’m {owner}’s clone, an AI.", &[("owner", owner)]),
            n => t(
                l,
                crate::clone::words::k("I’m {name}, {owner}’s clone. I’m an AI."),
                &[("owner", owner), ("name", n)],
            ),
        }
    }

    /// The three sentences it opens with (CC-029, CC-114); the third only with something to play.
    pub fn opening(&self, l: Lang, owner: &str) -> Vec<String> {
        let mut v = vec![
            t(
                l,
                crate::clone::words::k("Hi! {intro} {owner} can see what you say here, any time."),
                &[("intro", &self.intro(l, owner)), ("owner", owner)],
            ),
            t(
                l,
                crate::clone::words::k(
                    "I can help you:\n{list}\nIf I don’t know or can’t decide, {owner} will get back to you.",
                ),
                &[
                    ("list", &self.can_help(l, owner).join("\n")),
                    ("owner", owner),
                ],
            ),
        ];
        let s = &self.skills;
        if s.game || s.page || s.intro || super::build_quiz::ready(self) {
            v.push(plain(l, "Want to try something fun first?"));
        }
        v
    }

    /// What the server keeps of it, to enforce or to show a visitor before anyone talked
    /// (architecture 9.2; protocol-people 9 for the last two).
    pub fn server_settings(&self, mine: Lang, owner: &str) -> Value {
        let s = &self.skills;
        let kinds: Vec<&str> = [
            (s.game, "game"),
            (s.page, "page"),
            (s.intro, "intro"),
            // No button for what is not there yet: none looked over, none on.
            (super::build_quiz::ready(self), "quiz"),
        ]
        .into_iter()
        .filter_map(|(on, k)| on.then_some(k))
        .collect();
        json!({
            "approval_required": self.approval_required,
            "visitor_daily_limit": self.visitor_daily_limit,
            "total_daily_limit": self.total_daily_limit,
            "build_per_visitor": self.build_per_visitor,
            "build_daily_limit": self.build_daily_limit,
            "builds_enabled_kinds": kinds.join(","),
            "accept_files": self.does.accept_files,
            "can_help": self.can_help(mine, owner),
            // A visitor's page is in their own language (CC-029).
            "can_help_by_lang": super::words::LANGS
                .iter()
                .map(|l| (l.tag().to_string(), json!(self.can_help(*l, owner))))
                .collect::<serde_json::Map<_, _>>(),
            "clone_name": self.name.trim(),
            "card_one_liner": self.one_liner.trim(),
        })
    }

    /// Sentences of "this is the you I know" that could stand as the [`Profile::one_liner`]: of the work
    /// first, nothing of what is kept back, whole sentences about them (no "asked …, said: …" of the
    /// interview, no opinion). Only proposed, never put there by itself. The page takes the first that
    /// fits as it is written there.
    pub fn one_liner_ideas(&self) -> Vec<&Line> {
        let may = |l: &&Line| {
            let t = l.text.trim();
            !l.private
                && !l.view
                && !t.is_empty()
                && !long(&one_line(t))
                && !["line.said", "line.own_tone"].contains(&l.key.as_str())
                && !t.contains(['「', '」', '“', '”'])
                && !(l.section == "work" && self.topic_off("work"))
                && !(l.section == "daily" && self.topic_off("hobby"))
                && !self
                    .no_go
                    .iter()
                    .any(|w| !w.is_empty() && t.contains(w.as_str()))
                && !(self.hide_gender && super::talk::says_gender(t))
                && !(self.hide_age && super::talk::says_age(t))
        };
        let of = |s: &'static str| self.lines.iter().filter(move |l| l.section == s);
        of("work").chain(of("daily")).filter(may).take(6).collect()
    }

    /// What a material is about, as they said (`clone.materials.topics`): those are talked about
    /// from now on. `add`: a kind there was none of yet. False: no such material, no such kind.
    pub fn say_topics(&mut self, path: &str, ids: &[String], add: &str) -> bool {
        let mut ids: Vec<String> = ids.to_vec();
        if !self.materials.iter().any(|m| m.path == path)
            || !ids
                .iter()
                .all(|i| self.topics.iter().any(|t| t.topic_id == *i))
        {
            return false;
        }
        let add = cut(add, 20);
        if !add.is_empty() {
            if !self.topics.iter().any(|t| t.label == add) {
                if self.topics.len() >= 30 {
                    return false;
                }
                // They wrote it themselves to have it talked about.
                self.add_topic(&add, false);
            }
            ids.extend(
                self.topics
                    .iter()
                    .find(|t| t.label == add)
                    .map(|t| t.topic_id.clone()),
            );
        }
        for t in &mut self.topics {
            t.on |= ids.contains(&t.topic_id);
        }
        for m in self.materials.iter_mut().filter(|m| m.path == path) {
            m.ask_topics = false;
            m.topics.clone_from(&ids);
        }
        true
    }

    /// `clone.settings.set` without its materials (those need the disk: [`super::materials`]): every
    /// field named is checked before anything changes; one that is wrong, and nothing does.
    pub fn set(&mut self, mine: Lang, a: &Value) -> Result<(), Refused> {
        let mut p = self.clone();
        let o = a.as_object().ok_or_else(|| bad("type"))?;
        for (k, v) in o {
            let flag = || v.as_bool().ok_or_else(|| bad(k));
            let number = || {
                v.as_u64()
                    .filter(|n| *n <= 100_000)
                    .map(|n| n as u32)
                    .ok_or_else(|| bad(k))
            };
            let limit = || {
                if v.is_null() {
                    Ok(None)
                } else {
                    number().map(Some)
                }
            };
            match k.as_str() {
                "type" | "materials" => {}
                "about_me" => p.set_lines(mine, v)?,
                "name" => {
                    let n = v.as_str().ok_or_else(|| bad(k))?.trim();
                    if n.chars().count() > 10 || n.contains(['\n', '<', '>']) {
                        return Err(bad(k));
                    }
                    p.name = n.into();
                }
                "one_liner" => {
                    let t = one_line(v.as_str().ok_or_else(|| bad(k))?);
                    if long(&t) || t.contains(['<', '>']) {
                        return Err(bad(k));
                    }
                    let c = super::interview::guard::clean(&t);
                    if !c.left_out.is_empty() || crate::outgoing::absolute(&t) {
                        return Err(Refused {
                            error: "sensitive",
                            field: k.clone(),
                            card_text: Some(super::interview::guard::say(mine, &c.left_out)),
                        });
                    }
                    p.one_liner = t;
                }
                "hide_gender" => p.hide_gender = flag()?,
                "hide_age" => p.hide_age = flag()?,
                "topics" => {
                    for (id, on) in v.as_object().ok_or_else(|| bad(k))? {
                        let on = on.as_bool().ok_or_else(|| bad(k))?;
                        p.topics
                            .iter_mut()
                            .find(|t| t.topic_id == *id)
                            .ok_or_else(|| bad(k))?
                            .on = on;
                    }
                }
                "no_go" => p.no_go = strings(v, 50, 60).ok_or_else(|| bad(k))?,
                "serves" => p.serves = strings(v, 20, 40).ok_or_else(|| bad(k))?,
                "chitchat" => p.chitchat = flag()?,
                "pro_judgement" => {
                    let on = flag()?;
                    // Nothing to open without such a profession.
                    if on && p.pro.job.is_none() {
                        return Err(bad(k));
                    }
                    p.pro.on = on;
                }
                "do" => p.set_does(v)?,
                "pricing" => {
                    let w = v.as_str().unwrap_or("");
                    if !["none", "price_list", "each_time"].contains(&w) {
                        return Err(bad(k));
                    }
                    p.pricing = w.into();
                }
                "prices" => p.prices = prices(v).ok_or_else(|| bad(k))?,
                "rules" => p.rules = rules(v, mine)?,
                // Which language the Mac is in ([`super::words::mine_is`], kept by the caller).
                "lang" => {}
                "skills" => {
                    for (s, on) in v.as_object().ok_or_else(|| bad(k))? {
                        let on = on.as_bool().ok_or_else(|| bad(k))?;
                        match s.as_str() {
                            "game" => p.skills.game = on,
                            "page" => p.skills.page = on,
                            "intro" => p.skills.intro = on,
                            "quiz" => p.skills.quiz = on,
                            _ => return Err(bad(k)),
                        }
                    }
                }
                "build_per_visitor" => p.build_per_visitor = number()?,
                "build_daily_limit" => p.build_daily_limit = number()?,
                "approval_required" => p.approval_required = flag()?,
                "visitor_daily_limit" => p.visitor_daily_limit = limit()?,
                "total_daily_limit" => p.total_daily_limit = limit()?,
                // Said, not skipped in silence: the page thinks it changed something.
                _ => return Err(bad(k)),
            }
        }
        *self = p;
        Ok(())
    }

    fn set_lines(&mut self, mine: Lang, v: &Value) -> Result<(), Refused> {
        let f = "about_me";
        for x in v.as_array().ok_or_else(|| bad(f))? {
            let section = x["section"].as_str().unwrap_or("");
            if !["daily", "voice", "work"].contains(&section) {
                return Err(bad(f));
            }
            let id = x["line_id"].as_str().unwrap_or("");
            let text = cut(x["text"].as_str().unwrap_or(""), 300);
            // Never kept, here neither (an identity number, a password, the door they live behind).
            let c = super::interview::guard::clean(&text);
            if !c.left_out.is_empty() {
                return Err(Refused {
                    error: "sensitive",
                    field: f.into(),
                    card_text: Some(super::interview::guard::say(mine, &c.left_out)),
                });
            }
            if id.is_empty() {
                if text.is_empty() {
                    return Err(bad(f));
                }
                let id = self.add_line(section, &text, false);
                if let Some(l) = self.lines.iter_mut().find(|l| l.line_id == id) {
                    l.edited = true;
                    l.private = x["private"].as_bool().unwrap_or(false);
                }
                continue;
            }
            let i = self
                .lines
                .iter()
                .position(|l| l.line_id == id)
                .ok_or_else(|| bad(f))?;
            if text.is_empty() {
                let l = self.lines.remove(i);
                self.gone.extend(l.from);
                // The last thing said of how they talk is gone: it is not known any more.
                if l.section == "voice" && !self.lines.iter().any(|l| l.section == "voice") {
                    self.voice.friends.clear();
                }
            } else {
                if self.lines[i].text != text {
                    self.lines[i].edited = true;
                    self.lines[i].text = text;
                    self.lines[i].key.clear();
                    self.lines[i].args.clear();
                }
                if let Some(on) = x["private"].as_bool() {
                    self.lines[i].private = on;
                }
            }
        }
        self.look_for_pro();
        self.settle_voice();
        Ok(())
    }

    fn set_does(&mut self, v: &Value) -> Result<(), Refused> {
        for (d, on) in v.as_object().ok_or_else(|| bad("do"))? {
            if d == "custom" {
                self.does.custom = strings(on, 10, 60).ok_or_else(|| bad("do"))?;
                continue;
            }
            let on = on.as_bool().ok_or_else(|| bad("do"))?;
            match d.as_str() {
                "answer" => self.does.answer = on,
                "send_materials" => self.does.send_materials = on,
                "quote" => self.does.quote = on,
                "follow_up" => self.does.follow_up = on,
                "accept_files" => self.does.accept_files = on,
                _ => return Err(bad("do")),
            }
        }
        Ok(())
    }
}

fn strings(v: &Value, most: usize, long: usize) -> Option<Vec<String>> {
    let v = v.as_array()?;
    if v.len() > most {
        return None;
    }
    v.iter()
        .map(|x| x.as_str().map(|s| cut(s, long)))
        .collect::<Option<Vec<_>>>()
        .map(|v| v.into_iter().filter(|s| !s.is_empty()).collect())
}

/// The rules as the page sends them, all of them each time: `[{name, text}]`.
fn rules(v: &Value, mine: Lang) -> Result<Vec<Rule>, Refused> {
    let f = "rules";
    let (most, name, text) = RULES;
    let v = v
        .as_array()
        .filter(|v| v.len() <= most)
        .ok_or_else(|| bad(f))?;
    let mut out: Vec<Rule> = vec![];
    for x in v {
        let w = |k: &str| x[k].as_str().unwrap_or("").trim().to_string();
        let r = Rule {
            name: w("name"),
            text: w("text"),
        };
        let long = r.name.chars().count() > name || r.text.chars().count() > text;
        if r.name.is_empty() || r.text.is_empty() || long || out.iter().any(|o| o.name == r.name) {
            return Err(bad(f));
        }
        // It is told to the model word for word, and what it fills in is read by others.
        let c = super::interview::guard::clean(&format!("{}\n{}", r.name, r.text));
        if !c.left_out.is_empty() {
            return Err(Refused {
                error: "sensitive",
                field: f.into(),
                card_text: Some(super::interview::guard::say(mine, &c.left_out)),
            });
        }
        out.push(r);
    }
    Ok(out)
}

/// `[{item, price}]`, or the list pasted as text: one line each, the price after the last colon or
/// run of spaces (a line without one is kept whole).
pub(super) fn prices(v: &Value) -> Option<Vec<Price>> {
    if let Some(t) = v.as_str() {
        return Some(
            t.lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .take(200)
                .map(|l| {
                    let (a, b) = l
                        .rsplit_once(['：', ':', '\t'])
                        // "Mini-program: from 8000" is cut at the colon, not before "from".
                        .or_else(|| l.rsplit_once(' '))
                        .filter(|(a, b)| !a.trim().is_empty() && !b.trim().is_empty())
                        .unwrap_or((l, ""));
                    Price {
                        item: cut(a, 100),
                        price: cut(b, 100),
                    }
                })
                .collect(),
        );
    }
    let v = v.as_array()?;
    if v.len() > 200 {
        return None;
    }
    v.iter()
        .map(|x| {
            let item = cut(x["item"].as_str()?, 100);
            (!item.is_empty()).then(|| Price {
                item,
                price: cut(x["price"].as_str().unwrap_or(""), 100),
            })
        })
        .collect()
}
