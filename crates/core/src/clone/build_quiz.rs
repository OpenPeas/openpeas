//! "Quiz the clone": the clone thinks of a batch of
//! questions about the person, the person looks them over, and only those are ever asked, three to a
//! round. Asking and counting need no model: which is right is written with the question.

use super::build::Play;
use super::i18n::quiz;
use super::learn::alike;
use super::materials::tokens;
use super::profile::{Profile, Quiz};
use super::words::{self, Lang, plain, t};
use super::{Env, cards, mine, own_card, owner, talk};
use crate::people::db::PeopleDb;
use crate::people::node::{Api, Node, Phones, Status};
use crate::quiet_ai::{Answer, Failure, Job, Purpose, Runner, Trouble, escape, record};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;

/// Questions of one round.
const ROUND: usize = 3;
/// A round left lying this long is over.
const GOING_MS: i64 = 30 * 60_000;
/// Asked of a batch, and kept in all.
const BATCH: usize = 12;
const MOST: usize = 200;
/// I am told that they run out this often at most.
const LOW_MS: i64 = 7 * 86_400_000;
/// The first batch was thought of (kv).
pub(super) const FIRST: &str = "clone_quiz_first";

/// A round going on with someone.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Going {
    /// Its questions.
    pub ids: Vec<String>,
    /// The one asked last.
    pub at: usize,
    /// Answered right.
    pub right: usize,
    /// When it was asked.
    pub at_ms: i64,
}

/// What is said, and whether the questions run out.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Turn {
    /// The words, the card.
    pub say: super::Say,
    /// To be told to me.
    pub low: bool,
}

/// Looked over by the person, and on.
fn asked(p: &Profile) -> impl Iterator<Item = &Quiz> {
    p.quiz
        .iter()
        .filter(move |q| p.skills.quiz && q.on && q.seen && fits(p, q))
}

/// Whether there is one to ask.
pub fn ready(p: &Profile) -> bool {
    asked(p).next().is_some()
}

/// What may be said of the person today: something may have been taken back since it was written.
fn fits(p: &Profile, q: &Quiz) -> bool {
    let mut t = format!("{}\n{}", q.text, q.fact);
    for o in &q.options {
        t.push('\n');
        t.push_str(o);
    }
    !(p.no_go.iter().any(|w| super::english::mentions(&t, w))
        || (p.hide_gender && talk::says_gender(&t))
        || (p.hide_age && talk::says_age(&t))
        || p.lines
            .iter()
            .any(|l| l.private && !l.text.is_empty() && t.contains(l.text.trim()))
        || crate::outgoing::looks_secret(&t)
        || crate::outgoing::absolute(&t))
}

/// One of `n`, by chance.
fn chance(n: usize) -> usize {
    let mut b = [0u8; 8];
    if n < 2 || getrandom::fill(&mut b).is_err() {
        return 0;
    }
    (u64::from_le_bytes(b) % n as u64) as usize
}

fn shuffled<T>(mut v: Vec<T>) -> Vec<T> {
    for i in (1..v.len()).rev() {
        v.swap(i, chance(i + 1));
    }
    v
}

fn question(l: Lang, q: &Quiz, note: &str) -> super::Say {
    // Ours in their language; one the person wrote themselves as it is.
    let text = words::row(&q.text).map_or(q.text.clone(), |_| plain(l, &q.text));
    let mut card = json!({
        "kind": "quiz", "question": text,
        "options": q.options.iter().map(|o| json!({ "label": o })).collect::<Vec<_>>(),
    });
    if !note.is_empty() {
        card["note"] = json!(note);
    }
    let mut s = super::Say::own(cards::words(l, &card));
    s.extra.card = card;
    s.extra.bare = true;
    s
}

/// The server's switch for what the clone does on the spot (`clone_policy.build`): off takes "Quiz me" too. The questions
/// I looked over stay and come back with it.
fn open(db: &PeopleDb) -> bool {
    db.kv(super::BUILD).is_some_and(|b| b != "off")
}

/// A round begins: questions this person did not have yet.
pub(super) fn begin(db: &PeopleDb, l: Lang, p: &Profile, peer: &str, now: i64) -> Turn {
    if !open(db) {
        return Turn {
            say: super::Say::own(plain(
                l,
                "My questions aren’t ready yet. Come back in a few days.",
            )),
            low: false,
        };
    }
    let mut play = Play::of(db, peer);
    let fresh: Vec<&Quiz> = asked(p)
        .filter(|q| !play.quizzed.contains(&q.quiz_id))
        .collect();
    let low = fresh.len() <= ROUND;
    let own = |t: &str| Turn {
        say: super::Say::own(plain(l, t)),
        low,
    };
    if fresh.is_empty() {
        return own(if ready(p) {
            words::k("You’ve had all my questions. Come back in a few days for new ones.")
        } else {
            words::k("My questions aren’t ready yet. Come back in a few days.")
        });
    }
    let round: Vec<&Quiz> = shuffled(fresh).into_iter().take(ROUND).collect();
    play.quizzed.push(round[0].quiz_id.clone());
    play.asking = None;
    play.quiz = Some(Going {
        ids: round.iter().map(|q| q.quiz_id.clone()).collect(),
        at: 0,
        right: 0,
        at_ms: now,
    });
    play.save(db, peer, now);
    Turn {
        say: question(l, round[0], ""),
        low,
    }
}

/// Which choice a sentence is: its words, or its number.
fn chosen(q: &Quiz, said: &str) -> Option<usize> {
    let bare = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    let t = bare(said);
    if t.is_empty() {
        return None;
    }
    if let Some(i) = q.options.iter().position(|o| bare(o) == t) {
        return Some(i);
    }
    quiz::CHOICE_NAMES
        .iter()
        .take(q.options.len())
        .position(|n| n.contains(&t.as_str()))
}

/// What they said while a round goes on, when it is an answer, or asks for one more round; none:
/// the model reads it.
pub(super) fn answered(
    db: &PeopleDb,
    l: Lang,
    p: &Profile,
    peer: &str,
    who: &str,
    said: &str,
    now: i64,
) -> Option<Turn> {
    if words::says("Play again", said) && p.skills.quiz && !Play::of(db, peer).quizzed.is_empty() {
        return Some(begin(db, l, p, peer, now));
    }
    let mut play = Play::of(db, peer);
    let mut g = play.quiz.take().filter(|g| now - g.at_ms < GOING_MS)?;
    let q = asked(p).find(|q| g.ids.get(g.at) == Some(&q.quiz_id))?;
    let i = chosen(q, said)?;
    let mut note = if i == q.answer {
        g.right += 1;
        plain(l, "Right! ")
    } else {
        t(
            l,
            words::k("Not quite. It’s “{answer}”. "),
            &[("answer", &q.options[q.answer])],
        )
    };
    note.push_str(q.fact.trim());
    let note = note.trim_end();
    let mut note = note.to_string();
    if !note.ends_with(['。', '！', '？', '!', '?', '.', '…']) {
        note.push(if matches!(l, Lang::Zh | Lang::Ja) {
            '。'
        } else {
            '.'
        });
    }
    if !matches!(l, Lang::Zh | Lang::Ja) {
        // The next question stands behind it where no card is drawn.
        note.push(' ');
    }
    let done = g.at + 1;
    // One may have been turned off since the round began.
    let next = (done..g.ids.len()).find_map(|at| {
        let q = asked(p).find(|q| q.quiz_id == g.ids[at])?;
        Some((at, q))
    });
    let say = match next {
        Some((at, q)) => {
            g.at = at;
            g.at_ms = now;
            play.quizzed.push(q.quiz_id.clone());
            play.quiz = Some(g);
            question(l, q, &note)
        }
        None => {
            let mut s = super::Say::own(note);
            s.extra.card = json!({
                "kind": "quiz", "score": g.right, "total": done.to_string(), "note": remark(l, g.right, done, who),
            });
            s
        }
    };
    play.save(db, peer, now);
    Some(Turn { say, low: false })
}

/// A word on how it went.
fn remark(l: Lang, right: usize, of: usize, who: &str) -> String {
    let s = match right {
        r if r == of => words::k("All correct. You really know {owner}."),
        0 => words::k("None this time. Chat with me more and you’ll get to know {owner}."),
        r if r * 2 >= of => {
            words::k("Nice. A bit more chatting and you’ll know {owner} like an old friend.")
        }
        _ => words::k("Not quite there yet. I’ll tell you more about {owner} as we go."),
    };
    t(l, s, &[("owner", who)])
}

/// "The quiz questions are running low": told once a week at most.
pub(super) fn low<A: Api, P: Phones>(n: &mut Node<A, P>, now: i64) {
    const KEY: &str = "clone_quiz_low";
    if n.db()
        .kv(KEY)
        .and_then(|v| v.as_i64())
        .is_some_and(|t| now - t < LOW_MS)
    {
        return;
    }
    let _ = n.db().set_kv(KEY, &json!(now));
    let m = words::mine(n.db());
    let c = own_card(
        "clone_quiz",
        &format!("low|{now}"),
        &plain(m, "The quiz about you is running out of questions"),
        &plain(
            m,
            words::k(
                "On your Mac, go to Settings › Your clone › Quiz questions to get more. They’re only asked once you click “Use these”.",
            ),
        ),
    );
    mine(n, c, "people_event", now);
}

// ---------------------------------------------------------------- thinking of them

fn system(o: &str, mine: Lang) -> String {
    format!(
        "You write quiz questions about {o}, so that people who come to chat can guess how well they know {o}. Each question is \"which of these three is false\": two sentences are true and one is made up; the made-up one must sound true and must not be unpleasant or hurtful.\n\
The two true ones may come only from \"What is known about {o}\" below; you may reword them but must not add anything. The three sentences of a question are each about a different thing: the two true ones are not about the same thing, and the made-up one is not about the same thing as either true one, still less its opposite (if a true one says no sugar, do not make up two spoons of sugar, or it is plain that one of them is false). The made-up one is about a small everyday thing not mentioned above that also sounds like something {o} would do. fact is about what lies behind one of that question's true sentences; do not bring in other questions. Nothing about money, health, family, where they live or quarrels with others, and nothing saying whether they are a man or a woman or how old they are. Keep it short: each sentence at most 24 characters in Chinese, Japanese or Korean, or about 12 words in other languages. Begin with \"{o}\" or do not say who; do not use he or she (in any language). \"{o}\" is a name: write it exactly as it is, never replaced by words like \"the owner\" (batch-2026-12-17 item 5).\n\
Output only one JSON object: {{\"quiz\":[{{\"options\":[\"three sentences\"],\"answer\":which one is made up (0, 1 or 2),\"fact\":\"one true thing to say after they answer, at most 30 characters in Chinese, Japanese or Korean, or about 15 words in other languages\"}}]}}, with {BATCH} questions; if there are not enough true things, write fewer, do not pad. Write the three sentences and fact in {}.",
        mine.name()
    )
}

/// The lines of the person it may be asked from: those anyone may hear.
fn known(p: &Profile) -> Vec<&str> {
    p.lines
        .iter()
        .filter(|l| !l.private && (l.section != "work" || !p.topic_off("work")))
        .map(|l| l.text.as_str())
        .filter(|t| !(p.hide_gender && talk::says_gender(t)) && !(p.hide_age && talk::says_age(t)))
        .collect()
}

/// What of the model's batch is kept: three sentences each, the true ones out of what it was given,
/// nothing that may not be said, none there already.
fn read(v: &Value, p: &Profile) -> Vec<(Vec<String>, usize, String)> {
    let real = tokens(&known(p).join("\n"));
    let of_them = |s: &str| tokens(s).intersection(&real).count() >= 2;
    let mut out: Vec<(Vec<String>, usize, String)> = vec![];
    let have = |s: &str, out: &[(Vec<String>, usize, String)]| {
        p.quiz.iter().any(|q| q.options.iter().any(|o| alike(o, s)))
            || out.iter().any(|q| q.0.iter().any(|o| alike(o, s)))
    };
    for q in v["quiz"].as_array().into_iter().flatten().take(BATCH + 6) {
        let options: Vec<String> = q["options"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|o| cards::fit(o, 60, 80))
            .filter(|o| !o.is_empty())
            .collect();
        let Some(answer) = q["answer"].as_u64().map(|a| a as usize).filter(|a| *a < 3) else {
            continue;
        };
        let twice = (0..options.len()).any(|i| options[..i].contains(&options[i]));
        let honest = options.len() == 3
            && !twice
            && options
                .iter()
                .enumerate()
                .all(|(i, o)| i == answer || (of_them(o) && !have(o, &out)));
        if !honest {
            continue;
        }
        let fact = Some(cards::fit(&q["fact"], 60, 120))
            .filter(|f| of_them(f))
            .unwrap_or_default();
        let lie = options[answer].clone();
        let options = shuffled(options);
        let answer = options.iter().position(|o| *o == lie).unwrap_or(0);
        let one = Quiz {
            text: words::k(ASKS).into(),
            options: options.clone(),
            fact: fact.clone(),
            ..Quiz::default()
        };
        if fits(p, &one) {
            out.push((options, answer, fact));
        }
    }
    out.truncate(BATCH);
    out
}

/// "Which of these three is false?".
pub const ASKS: &str = "Which of these three is false?";

/// `clone.quiz.more`: one more batch, not asked before I looked them over.
pub async fn more<A: Api, P: Phones, R: Runner>(
    node: &Mutex<Node<A, P>>,
    ai: &R,
    env: &Env,
) -> Value {
    let job = {
        let n = node.lock().await;
        let p = Profile::load(n.db());
        let who = owner(n.db());
        if p.quiz.len() >= MOST {
            return json!({ "ok": false, "error": "too_many", "card_text": words::k("There are enough questions. Turn some off or use some first") });
        }
        let lines = known(&p);
        if lines.len() < 3 {
            return json!({ "ok": false, "error": "not_ready", "card_text": words::k("I don’t know you well enough yet. Teach me a bit more first") });
        }
        let mut s = format!("What is known about {}:\n", escape(&who));
        for l in lines {
            s.push_str(&format!("- {}\n", escape(l)));
        }
        let off: Vec<String> = p
            .topics
            .iter()
            .filter(|t| !t.on)
            .map(|t| escape(&t.label))
            .chain(p.no_go.iter().map(|w| escape(w)))
            .collect();
        if !off.is_empty() {
            s.push_str(&format!("Off limits: {}\n", off.join("; ")));
        }
        if !p.quiz.is_empty() {
            s.push_str("Already written, do not repeat:\n");
            for q in p.quiz.iter().rev().take(30) {
                s.push_str(&format!("- {}\n", escape(&q.options.join(" / "))));
            }
        }
        Job {
            purpose: Purpose::Interview,
            system: system(&escape(&who), words::mine(n.db())),
            prompt: s,
            want_json: true,
            ask_id: None,
            peer: None,
        }
    };
    let r: Result<Answer, Failure> = ai.run(job.clone()).await;
    let now = (env.now)();
    let n = node.lock().await;
    let spent = match &r {
        Ok(x) => &x.spent,
        Err(f) => &f.spent,
    };
    for c in record(n.db(), &job, spent, now) {
        (env.on_run)(c);
    }
    let failed = json!({ "ok": false, "error": "failed", "card_text": words::k("No questions came out. Tap to try again.") });
    let got = match r {
        Ok(a) => a.json.unwrap_or(Value::Null),
        Err(f) => {
            return match f.trouble {
                Trouble::Quota { .. } => {
                    json!({ "ok": false, "error": "quota", "card_text": words::k("Your Claude limit is used up. Try again once it resets.") })
                }
                _ => failed,
            };
        }
    };
    // As it is now: they may have changed something while it was thought of.
    let mut p = Profile::load(n.db());
    let made = read(&got, &p);
    if made.is_empty() {
        // No list at all is an answer gone wrong. A list with nothing new in it, or nothing that holds
        // to what is known: asking again gives the same.
        if !got["quiz"].is_array() {
            return failed;
        }
        return json!({ "ok": false, "error": "not_ready", "card_text": words::k("I don’t know you well enough yet. Teach me a bit more first") });
    }
    let many = made.len();
    for (options, answer, fact) in made {
        let quiz_id = p.new_id("qz");
        p.quiz.push(Quiz {
            quiz_id,
            text: words::k(ASKS).into(),
            options,
            answer,
            on: true,
            fact,
            seen: false,
        });
    }
    match p.save(n.db(), now) {
        Ok(()) => json!({ "ok": true, "added": many }),
        Err(e) => {
            eprintln!("clone: {e}");
            json!({ "ok": false, "error": "store" })
        }
    }
}

/// `clone.quiz.seen`: looked over, the ones named; those left on are asked from now on.
pub fn seen(p: &mut Profile, ids: &[String]) {
    for q in &mut p.quiz {
        if ids.contains(&q.quiz_id) {
            q.seen = true;
        }
    }
}

/// The first batch, once it is awake: thought of by itself, and I
/// am told that they wait for me.
pub async fn first<A: Api, P: Phones, R: Runner>(node: &Mutex<Node<A, P>>, ai: &R, env: &Env) {
    {
        let n = node.lock().await;
        let p = Profile::load(n.db());
        let due = n.status() == Status::Ready
            && super::on(n.db(), n.device_id())
            && p.skills.quiz
            && p.quiz.is_empty()
            && known(&p).len() >= 3
            && n.db().kv(FIRST).is_none_or(|v| v.is_null());
        if !due {
            return;
        }
        // Once: one that does not come off is asked for on the page.
        let _ = n.db().set_kv(FIRST, &json!(true));
    }
    let r = more(node, ai, env).await;
    if r["ok"] != true {
        return;
    }
    let now = (env.now)();
    let mut n = node.lock().await;
    let m = words::mine(n.db());
    let c = own_card(
        "clone_quiz",
        "first",
        &t(
            m,
            words::k("Your clone wrote questions about you: {n}"),
            &[("n", &r["added"].to_string())],
        ),
        &plain(
            m,
            words::k(
                "On your Mac, look them over in Settings › Your clone › Quiz questions. They’re only asked once you click “Use these”.",
            ),
        ),
    );
    mine(&mut n, c, "people_event", now);
    drop(n);
    super::wake();
}
