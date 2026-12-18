//! Today's suggestions in the core (C15), moved from the Node version: the daily task writes a
//! batch file into the inbox folder; the core checks it, keeps it and sends it to the phones (less
//! what the person said never to suggest again); the phones' actions are recorded here, once per
//! `action_id`.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// A batch bigger than this is refused.
pub const MAX_BATCH_BYTES: usize = 64 * 1024;

/// The daily job is making a batch now: the Mac's "Today" shows "Reading your records…" while there is
/// no batch for today yet.
pub static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// "Think again" asked: the next run is [`Why::Again`].
pub static AGAIN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The batch coming in is from a "Think again" run: its suggestions go on top of the day's, the ones
/// already given kept as they are ([`merge_again`]).
pub static MERGE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Daily suggestions were just turned on: the job makes the first batch now instead of waiting for
/// the person to stop. A permit is kept if the job is busy.
pub static KICK: std::sync::LazyLock<tokio::sync::Notify> =
    std::sync::LazyLock::new(tokio::sync::Notify::new);

/// The batch the core files itself when the daily run ended without one (`claude` failed, timed
/// out, wrote nothing usable): `skipped` with `failed`, so "Today" says "today's suggestions could not be made" rather
/// than waiting forever. Revision 0, so a real batch for the day still replaces it.
pub fn failed_batch(device: &str, day: &str, now: u64, tz_minutes: i32) -> Value {
    let at = pocketpane_ledger::iso(now);
    serde_json::json!({
        "type": "daily.batch",
        "schema": 1,
        "device_id": device,
        "created_at": at,
        "batch_id": format!("b_failed_{day}_{now}"),
        "revision": 0,
        "day": day,
        "status": "skipped",
        "notice": "failed",
        "valid_until": end_of(day, tz_minutes),
        "show_at": at,
        "source": { "generated_at": at, "windows_read": 0, "windows_empty": 0, "verified": "none" },
        "suggestions": [],
        "revisit": [],
    })
}

/// Why a batch was not taken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rejected {
    /// Bigger than [`MAX_BATCH_BYTES`].
    TooLarge,
    /// Written for another computer.
    WrongDevice,
    /// Not a `daily.batch`, or a field missing.
    Schema(String),
    /// Not newer than the one kept (same day and revision or older).
    Stale,
}

impl std::fmt::Display for Rejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Rejected::TooLarge => write!(f, "too large"),
            Rejected::WrongDevice => write!(f, "written for another computer"),
            Rejected::Schema(m) => write!(f, "not a daily batch: {m}"),
            Rejected::Stale => write!(f, "older than the batch kept"),
        }
    }
}

/// A recorded action: its outcome and detail, given again to the same `action_id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Done {
    /// `applied`, `unknown_item`, `failed`.
    pub outcome: String,
    /// Why, for `unknown_item` and `failed`.
    pub reason: Option<String>,
    /// For a started task: `{ task_ref }`.
    pub detail: Option<Value>,
}

/// The daily state kept in the core's store.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Daily {
    /// The latest batch. Made when the person stops, it is often for tomorrow morning (its `day`).
    pub batch: Option<Value>,
    /// The batch before it, kept while the latest one is for a day still to come: what "Today"
    /// shows today.
    #[serde(default)]
    pub prev: Option<Value>,
    /// "Never suggest again": stable key → the day it was said.
    pub never: BTreeMap<String, String>,
    /// "Not today": (stable key, day).
    pub ignored: BTreeSet<(String, String)>,
    /// What each `action_id` came to.
    pub actions: BTreeMap<String, Done>,
    /// "Time to revisit" items put off to tomorrow (`snooze`): stable key → the day it was said.
    #[serde(default)]
    pub snoozed: BTreeMap<String, String>,
    /// Started from a phone: (stable key, day).
    #[serde(default)]
    pub started: BTreeSet<(String, String)>,
    /// `action_id` → (stable key, day) of a start not yet known to have worked (not kept).
    #[serde(skip)]
    pub starting: BTreeMap<String, (String, String)>,
    /// "Do later": stable key → the suggestion as it was when put off, kept until it is started,
    /// marked done or ignored, whatever later batches say.
    #[serde(default)]
    pub later: BTreeMap<String, Later>,
    /// "Done": stable key → the day it was said. Never suggested again.
    #[serde(default)]
    pub done: BTreeMap<String, String>,
    /// What the person did about each suggestion, the last 30 days, oldest first: handed to the
    /// daily job so the next suggestions fit better.
    #[serde(default)]
    pub feedback: Vec<Feedback>,
    /// The days each suggestion was shown, the last 30 (a suggestion shown 3 days with nothing done
    /// about it is put back): stable key → what it was and its days.
    #[serde(default)]
    pub shown_days: BTreeMap<String, Shown>,
    /// "Your habits": what the daily job learned from the feedback, kept and shown in settings.
    #[serde(default)]
    pub habits: Vec<Habit>,
    /// Habits the person deleted: never written back.
    #[serde(default)]
    pub habits_removed: BTreeSet<String>,
    /// What an ignore's reason made of a suggestion ("never mention again" is gone, the reason says it):
    /// stable key → `never` (`not_important`, `wrong`) or `done` (`already_done`), taken back with
    /// the ignore.
    #[serde(default)]
    pub by_reason: BTreeMap<String, String>,
}

/// A suggestion put off ("Do later"), as it was then.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Later {
    /// The day it was put off.
    pub since: String,
    /// The suggestion (or "Time to revisit" item) as shown, with `stable_key`.
    pub item: Value,
    /// It was a "Time to revisit" item.
    #[serde(default)]
    pub revisit: bool,
}

/// One thing the person did about a suggestion.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Feedback {
    /// The day.
    pub day: String,
    /// The suggestion's key.
    pub stable_key: String,
    /// Its title then.
    #[serde(default)]
    pub title: String,
    /// Its project key then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_key: Option<String>,
    /// `can_run`, `look_only`, `cannot_help`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    /// `start`, `done`, `later`, `ignore`, `never`, `snooze`, `stop_reminding`, or `note` (only
    /// words to Claude).
    pub action: String,
    /// Why (`already_done`, `not_important`, `bad_timing`, `wrong`), when given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// What the person told Claude about it, when given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// For `start`: the action's id, to find the task it started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_id: Option<String>,
}

/// What a suggestion was and the days it was shown.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Shown {
    /// Its title.
    pub title: String,
    /// Its project key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_key: Option<String>,
    /// `can_run`, `look_only`, `cannot_help`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    /// The days, `YYYY-MM-DD`, oldest first.
    pub days: Vec<String>,
}

/// One of "Your habits".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Habit {
    /// Its id.
    pub id: String,
    /// The sentence, in the person's language.
    pub text: String,
    /// The day it was first written.
    pub since: String,
}

/// Feedback and shown days are kept this many days.
pub const FEEDBACK_DAYS: i64 = 30;
/// At most this many habits.
pub const MAX_HABITS: usize = 10;
/// The reasons a person can give.
pub const REASONS: [&str; 4] = ["already_done", "not_important", "bad_timing", "wrong"];

/// Days between two `YYYY-MM-DD` (b − a).
fn days_between(a: &str, b: &str) -> i64 {
    let n = |d: &str| {
        pocketpane_ledger::parse_iso(&format!("{d}T00:00:00Z")).map(|t| (t / 86_400_000) as i64)
    };
    match (n(a), n(b)) {
        (Some(x), Some(y)) => y - x,
        _ => 0,
    }
}

fn str_field(v: &Value, k: &str) -> Option<String> {
    v.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn str_of<'a>(v: &'a Value, k: &str) -> Result<&'a str, Rejected> {
    v.get(k)
        .and_then(Value::as_str)
        .ok_or_else(|| Rejected::Schema(format!("no {k}")))
}

/// At most this many suggestions and revisit items in a batch.
pub const MAX_SUGGESTIONS: usize = 10;
/// At most this many revisit items.
pub const MAX_REVISIT: usize = 20;

/// Cuts a batch the daily task wrote to the limits instead of refusing it: drops
/// suggestions without a basis, keeps the first 10 suggestions and 20 revisit, then drops from the
/// end until it fits in [`MAX_BATCH_BYTES`]. Returns what was cut, for the log.
pub fn trim(v: &mut Value) -> Vec<String> {
    let mut cut = Vec::new();
    if let Some(s) = v.get_mut("suggestions").and_then(Value::as_array_mut) {
        let before = s.len();
        s.retain(|x| {
            x.get("basis")
                .and_then(Value::as_array)
                .is_some_and(|b| !b.is_empty())
        });
        if before > s.len() {
            cut.push(format!("{} without basis", before - s.len()));
        }
        if s.len() > MAX_SUGGESTIONS {
            cut.push(format!(
                "{} suggestions over {MAX_SUGGESTIONS}",
                s.len() - MAX_SUGGESTIONS
            ));
            s.truncate(MAX_SUGGESTIONS);
        }
    }
    if let Some(r) = v.get_mut("revisit").and_then(Value::as_array_mut)
        && r.len() > MAX_REVISIT
    {
        cut.push(format!(
            "{} revisit over {MAX_REVISIT}",
            r.len() - MAX_REVISIT
        ));
        r.truncate(MAX_REVISIT);
    }
    let size = |v: &Value| serde_json::to_string(v).map(|s| s.len()).unwrap_or(0);
    let mut dropped = 0;
    while size(v) > MAX_BATCH_BYTES {
        let popped = ["revisit", "suggestions"].iter().any(|k| {
            v.get_mut(*k)
                .and_then(Value::as_array_mut)
                .and_then(Vec::pop)
                .is_some()
        });
        if !popped {
            break;
        }
        dropped += 1;
    }
    if dropped > 0 {
        cut.push(format!("{dropped} items over {MAX_BATCH_BYTES} bytes"));
    }
    cut
}

/// Why one suggestion cannot go to the phones, or `None`.
fn bad_item(x: &Value, day: &str) -> Option<String> {
    let s = |k: &str| x.get(k).and_then(Value::as_str);
    let id = s("item_id")?;
    let n = id.strip_prefix(&format!("s_{day}_"));
    if !n.is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
        return Some(format!("{id}: item_id is not s_{{day}}_{{n}}"));
    }
    if s("stable_key").is_none_or(str::is_empty) {
        return Some(format!("{id}: no stable_key"));
    }
    if x.get("rank").and_then(Value::as_u64).is_none_or(|r| r == 0) {
        return Some(format!("{id}: no rank"));
    }
    match s("title") {
        Some(t) if !t.trim().is_empty() && t.chars().count() <= 80 => {}
        _ => return Some(format!("{id}: title missing or over 80")),
    }
    if s("why").is_some_and(|d| d.chars().count() > 120) {
        return Some(format!("{id}: why over 120"));
    }
    if s("detail").is_some_and(|d| d.chars().count() > 400) {
        return Some(format!("{id}: detail over 400"));
    }
    if !matches!(
        s("action_kind"),
        Some("can_run" | "look_only" | "cannot_help")
    ) {
        return Some(format!("{id}: action_kind"));
    }
    if !x.get("requires_human").is_some_and(Value::is_boolean) {
        return Some(format!("{id}: no requires_human"));
    }
    if let Some(r) = x.get("task_ref")
        && !r.is_null()
        && r.get("branch").and_then(Value::as_str).is_none()
        && r.get("window").and_then(Value::as_str).is_none()
    {
        return Some(format!("{id}: task_ref without branch or window"));
    }
    None
}

// Labels the daily task sometimes puts at the start of `detail` instead of writing `why`
// (seen 2026-11-24 with Haiku on a 1.9 MB log: all nine items, `why` left out).
use crate::i18n::daily::WHY_LABELS;

/// A `detail` that opens with a "why today: …." sentence (one of [`WHY_LABELS`]) gives that sentence to `why` (when `why` is
/// missing) and keeps the rest as `detail`: the card's second line is `why`.
pub fn split_why(v: &mut Value) {
    let Some(items) = v.get_mut("suggestions").and_then(Value::as_array_mut) else {
        return;
    };
    for x in items {
        let Some(d) = x.get("detail").and_then(Value::as_str) else {
            continue;
        };
        let Some(rest) = WHY_LABELS.iter().find_map(|l| d.strip_prefix(l)) else {
            continue;
        };
        let end = rest
            .char_indices()
            .find(|&(i, c)| c == '。' || c == '\n' || (c == '.' && rest[i + 1..].starts_with(' ')))
            .map_or(rest.len(), |(i, c)| i + c.len_utf8());
        let why = rest[..end].trim().trim_end_matches(['。', '.']).to_string();
        let detail = rest[end..].trim().to_string();
        let has_why = x
            .get("why")
            .and_then(Value::as_str)
            .is_some_and(|w| !w.trim().is_empty());
        if !has_why && !why.is_empty() {
            x["why"] = Value::String(why);
        }
        if detail.is_empty() {
            x.as_object_mut().map(|o| o.remove("detail"));
        } else {
            x["detail"] = Value::String(detail);
        }
    }
}

/// Takes out the suggestions the phones could not show right: a missing field, too long, a value it
/// cannot have. The rest of the batch goes out. Returns why each went, for the log.
pub fn drop_bad_items(v: &mut Value) -> Vec<String> {
    let day = v
        .get("day")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut why = vec![];
    if let Some(s) = v.get_mut("suggestions").and_then(Value::as_array_mut) {
        s.retain(|x| match bad_item(x, &day) {
            Some(w) => {
                why.push(w);
                false
            }
            None if x.get("item_id").and_then(Value::as_str).is_none() => {
                why.push("an item without item_id".into());
                false
            }
            None => true,
        });
    }
    why
}

impl Daily {
    /// Checks a batch the daily task wrote (as the Node version's `ingestBatch`).
    pub fn check(&self, v: &Value, me: &str) -> Result<(), Rejected> {
        if serde_json::to_string(v)
            .map(|s| s.len())
            .unwrap_or(usize::MAX)
            > MAX_BATCH_BYTES
        {
            return Err(Rejected::TooLarge);
        }
        if v.get("device_id").and_then(Value::as_str) != Some(me) {
            return Err(Rejected::WrongDevice);
        }
        if v.get("type").and_then(Value::as_str) != Some("daily.batch") {
            return Err(Rejected::Schema("type is not daily.batch".into()));
        }
        str_of(v, "batch_id")?;
        let day = str_of(v, "day")?;
        let rev = v
            .get("revision")
            .and_then(Value::as_u64)
            .ok_or_else(|| Rejected::Schema("no revision".into()))?;
        if !v.get("suggestions").is_some_and(Value::is_array) {
            return Err(Rejected::Schema("no suggestions".into()));
        }
        // The rest of the required fields.
        let status = str_of(v, "status")?;
        if !matches!(status, "ok" | "none" | "skipped") {
            return Err(Rejected::Schema(format!("status {status}")));
        }
        if status == "skipped" && v.get("notice").and_then(Value::as_str).is_none() {
            return Err(Rejected::Schema("skipped without notice".into()));
        }
        str_of(v, "valid_until")?;
        if !v.get("source").is_some_and(Value::is_object) {
            return Err(Rejected::Schema("no source".into()));
        }
        if !v.get("revisit").is_some_and(Value::is_array) {
            return Err(Rejected::Schema("no revisit".into()));
        }
        if let Some(cur) = &self.batch {
            let cday = cur.get("day").and_then(Value::as_str).unwrap_or("");
            let crev = cur.get("revision").and_then(Value::as_u64).unwrap_or(0);
            if day < cday || (day == cday && rev <= crev) {
                return Err(Rejected::Stale);
            }
        }
        Ok(())
    }

    /// Keeps a batch [`Daily::check`] passed. One for a later day than the latest moves the latest
    /// to `prev` (today's, still shown until its day comes); one for the same day replaces it. For
    /// a "Think again" run's batch, how many suggestions it put on top.
    pub fn accept(&mut self, v: Value) -> Option<usize> {
        let day = |b: &Value| {
            b.get("day")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        // "Think again": added to the same morning's batch, not in its place.
        let again = MERGE.swap(false, std::sync::atomic::Ordering::SeqCst);
        let mut added = None;
        let v = match &self.batch {
            Some(cur) if again && day(cur) == day(&v) => {
                added = Some(new_count(cur, &v));
                merge_again(cur, v)
            }
            // A "Think again" with no batch today yet: all of it is new.
            _ if again => {
                added = Some(
                    v.get("suggestions")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len),
                );
                v
            }
            _ => v,
        };
        self.note_shown(&v);
        self.take_habits(&v);
        match self.batch.take() {
            Some(cur) if day(&cur) < day(&v) => self.prev = Some(cur),
            _ => {}
        }
        self.batch = Some(v);
        added
    }

    /// The batch's suggestions as shown on its day.
    fn note_shown(&mut self, v: &Value) {
        let Some(day) = v.get("day").and_then(Value::as_str).map(String::from) else {
            return;
        };
        for x in v
            .get("suggestions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(k) = str_field(x, "stable_key") else {
                continue;
            };
            let e = self.shown_days.entry(k).or_default();
            e.title = str_field(x, "title").unwrap_or_default();
            e.project_key = str_field(x, "project_key");
            e.action_kind = str_field(x, "action_kind");
            if !e.days.contains(&day) {
                e.days.push(day.clone());
            }
        }
        self.prune_feedback(&day);
    }

    /// "Your habits" the daily job wrote (`habits`: sentences): kept, at most ten, never one the
    /// person deleted; the job writes the whole list each time, so it replaces the kept one.
    fn take_habits(&mut self, v: &Value) {
        let Some(list) = v.get("habits").and_then(Value::as_array) else {
            return;
        };
        let day = v
            .get("day")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut out: Vec<Habit> = vec![];
        for t in list.iter().filter_map(Value::as_str) {
            let t = t.trim();
            if t.is_empty() || t.chars().count() > 120 || self.habits_removed.contains(t) {
                continue;
            }
            if out.iter().any(|h| h.text == t) {
                continue;
            }
            let kept = self.habits.iter().find(|h| h.text == t);
            out.push(Habit {
                id: kept.map_or_else(|| format!("h_{}_{}", day, out.len() + 1), |h| h.id.clone()),
                text: t.into(),
                since: kept.map_or_else(|| day.clone(), |h| h.since.clone()),
            });
            if out.len() == MAX_HABITS {
                break;
            }
        }
        self.habits = out;
    }

    /// A habit deleted in settings: gone, and never written back.
    pub fn remove_habit(&mut self, id: &str) -> bool {
        let Some(i) = self.habits.iter().position(|h| h.id == id) else {
            return false;
        };
        let h = self.habits.remove(i);
        self.habits_removed.insert(h.text);
        true
    }

    /// Drops feedback and shown days older than 30 days before `today`.
    pub fn prune_feedback(&mut self, today: &str) {
        self.feedback
            .retain(|f| days_between(&f.day, today) <= FEEDBACK_DAYS);
        for s in self.shown_days.values_mut() {
            s.days.retain(|d| days_between(d, today) <= FEEDBACK_DAYS);
        }
        self.shown_days.retain(|_, s| !s.days.is_empty());
    }

    /// Records one thing done about a suggestion.
    #[allow(clippy::too_many_arguments)]
    pub fn note_feedback(
        &mut self,
        day: &str,
        key: &str,
        item: Option<&Value>,
        action: &str,
        reason: Option<String>,
        note: Option<String>,
        action_id: Option<String>,
    ) {
        let from_shown = self.shown_days.get(key);
        let later = self.later.get(key).map(|l| &l.item);
        let src = item.or(later);
        let title = src
            .and_then(|i| str_field(i, "title"))
            .or_else(|| from_shown.map(|s| s.title.clone()))
            .unwrap_or_default();
        let project_key = src
            .and_then(|i| str_field(i, "project_key"))
            .or_else(|| from_shown.and_then(|s| s.project_key.clone()));
        let action_kind = src
            .and_then(|i| str_field(i, "action_kind"))
            .or_else(|| from_shown.and_then(|s| s.action_kind.clone()));
        let reason = reason.filter(|r| REASONS.contains(&r.as_str()));
        let note = note
            .map(|n| n.trim().chars().take(500).collect::<String>())
            .filter(|n| !n.is_empty());
        self.feedback.push(Feedback {
            day: day.into(),
            stable_key: key.into(),
            title,
            project_key,
            action_kind,
            action: action.into(),
            reason,
            note,
            action_id,
        });
        self.prune_feedback(day);
    }

    /// The feedback for the daily job (`{FEEDBACK_FILE}`): the habits, then each suggestion of
    /// the last 30 days with what the person did, and the ones shown days on end with nothing done.
    /// `task_of` says what became of a task an action started.
    pub fn feedback_file(&self, today: &str, task_of: impl Fn(&str) -> Option<String>) -> Value {
        let mut items: Vec<Value> = vec![];
        for f in &self.feedback {
            let mut v = json!({
                "day": f.day, "stable_key": f.stable_key, "title": f.title, "action": f.action,
            });
            if let Some(p) = &f.project_key {
                v["project_key"] = json!(p);
            }
            if let Some(k) = &f.action_kind {
                v["action_kind"] = json!(k);
            }
            if let Some(r) = &f.reason {
                v["reason"] = json!(r);
            }
            if let Some(n) = &f.note {
                v["note"] = json!(n);
            }
            if let Some(t) = f.action_id.as_deref().and_then(&task_of) {
                v["task_outcome"] = json!(t);
            }
            items.push(v);
        }
        // Shown on 3 days or more, nothing ever done about it: not wanted much.
        let acted: BTreeSet<&str> = self
            .feedback
            .iter()
            .map(|f| f.stable_key.as_str())
            .collect();
        let unanswered: Vec<Value> = self
            .shown_days
            .iter()
            .filter(|(k, s)| s.days.len() >= 3 && !acted.contains(k.as_str()) && !self.later.contains_key(*k))
            .map(|(k, s)| json!({ "stable_key": k, "title": s.title, "days_shown": s.days.len(), "last_shown": s.days.last() }))
            .collect();
        json!({
            "today": today,
            "habits": self.habits.iter().map(|h| h.text.clone()).collect::<Vec<_>>(),
            "habits_removed": self.habits_removed.iter().cloned().collect::<Vec<_>>(),
            "feedback": items,
            "shown_without_answer": unanswered,
            "never": self.never.keys().cloned().collect::<Vec<_>>(),
            "done": self.done.keys().cloned().collect::<Vec<_>>(),
            "later": self.later.keys().cloned().collect::<Vec<_>>(),
        })
    }

    /// How many things the feedback file holds ("based on your last {N} pieces of feedback").
    pub fn feedback_count(&self) -> usize {
        self.feedback.len()
    }

    /// The batch to show on `today`: the latest whose day has come, else the one before it. It may
    /// be an older day's (nothing made since): its open suggestions are shown with "made
    /// on {that day}".
    pub fn shown(&self, today: &str) -> Option<&Value> {
        let come = |b: &&Value| {
            b.get("day")
                .and_then(Value::as_str)
                .is_some_and(|d| d <= today)
        };
        self.batch
            .as_ref()
            .filter(come)
            .or_else(|| self.prev.as_ref().filter(come))
    }

    /// The batch for the phones (the latest: they keep it until its day comes): without what the
    /// person said never to suggest again, and without the header fields the core writes itself.
    pub fn for_phone(&self) -> Option<serde_json::Map<String, Value>> {
        self.outward(self.batch.as_ref()?)
    }

    /// The batch the Mac's "Today" shows on `today`, as [`Daily::for_phone`] gives it, each item
    /// saying what was already done about it (`taken`: `ignore`, `start`, `snooze`, `never`), so
    /// the page shows it handled (an ignored card used to stay as it was).
    pub fn for_ui(&self, today: &str) -> Option<serde_json::Map<String, Value>> {
        let shown = self.shown(today)?;
        let day = shown
            .get("day")
            .and_then(Value::as_str)
            .unwrap_or(today)
            .to_string();
        let mut b = self.outward(shown)?;
        for list in ["suggestions", "revisit"] {
            if let Some(Value::Array(items)) = b.get_mut(list) {
                for x in items.iter_mut() {
                    let Some(k) = x
                        .get("stable_key")
                        .and_then(Value::as_str)
                        .map(String::from)
                    else {
                        continue;
                    };
                    if let Some(t) = self.taken(&k, &day, today) {
                        x["taken"] = json!(t);
                    }
                }
            }
        }
        Some(b)
    }

    fn outward(&self, b: &Value) -> Option<serde_json::Map<String, Value>> {
        let mut b = b.as_object()?.clone();
        for k in ["type", "schema", "device_id", "created_at"] {
            b.remove(k);
        }
        let gone = |x: &Value| {
            x.get("stable_key")
                .and_then(Value::as_str)
                .is_some_and(|k| {
                    self.never.contains_key(k)
                        || self.done.contains_key(k)
                        || self.later.contains_key(k)
                })
        };
        if let Some(Value::Array(s)) = b.get_mut("suggestions") {
            s.retain(|x| !gone(x));
        }
        if let Some(Value::Array(s)) = b.get_mut("revisit") {
            s.retain(|x| {
                !x.get("stable_key")
                    .and_then(Value::as_str)
                    .is_some_and(|k| self.later.contains_key(k))
            });
        }
        // "Do later": only when there is any (the batch otherwise goes out as written).
        if !self.later.is_empty() {
            b.insert("later".into(), Value::Array(self.later_list()));
        }
        Some(b)
    }

    /// "Do later": put off, oldest first, kept until handled; each as it was, with `later_since`.
    pub fn later_list(&self) -> Vec<Value> {
        let mut later: Vec<(&String, &Later)> = self.later.iter().collect();
        later.sort_by(|a, b| a.1.since.cmp(&b.1.since).then(a.0.cmp(b.0)));
        later
            .into_iter()
            .map(|(_, l)| {
                let mut v = l.item.clone();
                v["later_since"] = json!(l.since);
                if l.revisit {
                    v["revisit"] = json!(true);
                }
                v
            })
            .collect()
    }

    /// The suggestion an action is about, in the batch kept: by `item_id`, else `stable_key`. An
    /// action on an older batch is matched by `stable_key` alone (item ids are renumbered each
    /// batch).
    pub fn item(&self, batch_id: &str, item_id: Option<&str>, key: &str) -> Option<&Value> {
        let id = |b: &&Value| b.get("batch_id").and_then(Value::as_str) == Some(batch_id);
        // The batch the phone saw first (the latest or the one before it), then the others.
        let first = self
            .batch
            .as_ref()
            .filter(id)
            .or(self.prev.as_ref().filter(id));
        [first, self.batch.as_ref(), self.prev.as_ref()]
            .into_iter()
            .flatten()
            .find_map(|b| Self::item_of(b, batch_id, item_id, key))
    }

    /// The day of the batch an action is about (the one with `batch_id`, else the latest): what
    /// "Ignore" and "Start" are recorded against.
    pub fn day_of(&self, batch_id: &str) -> String {
        let id = |b: &&Value| b.get("batch_id").and_then(Value::as_str) == Some(batch_id);
        self.prev
            .as_ref()
            .filter(id)
            .or(self.batch.as_ref())
            .and_then(|b| b.get("day"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    }

    fn item_of<'a>(
        b: &'a Value,
        batch_id: &str,
        item_id: Option<&str>,
        key: &str,
    ) -> Option<&'a Value> {
        // "Time to revisit" items are matched by their stable key.
        if let Some(r) = b.get("revisit").and_then(Value::as_array).and_then(|r| {
            r.iter()
                .find(|x| x.get("stable_key").and_then(Value::as_str) == Some(key))
        }) {
            return Some(r);
        }
        let s = b.get("suggestions")?.as_array()?;
        if b.get("batch_id").and_then(Value::as_str) != Some(batch_id) {
            return s
                .iter()
                .find(|x| x.get("stable_key").and_then(Value::as_str) == Some(key));
        }
        item_id
            .and_then(|id| {
                s.iter()
                    .find(|x| x.get("item_id").and_then(Value::as_str) == Some(id))
            })
            .or_else(|| {
                s.iter()
                    .find(|x| x.get("stable_key").and_then(Value::as_str) == Some(key))
            })
    }

    /// Today's suggestions not yet handled (the Mac mini window's "today N suggestions", at most
    /// 10); `None` when the batch kept is not today's.
    pub fn pending(&self, today: &str) -> Option<usize> {
        let b = self.shown(today)?;
        if b.get("day").and_then(Value::as_str) != Some(today) {
            return None;
        }
        let n = b
            .get("suggestions")?
            .as_array()?
            .iter()
            .filter(|x| {
                let k = x.get("stable_key").and_then(Value::as_str).unwrap_or("");
                !self.never.contains_key(k)
                    && !self.done.contains_key(k)
                    && !self.later.contains_key(k)
                    && !self.ignored.contains(&(k.into(), today.into()))
            })
            .count();
        Some(n.min(10))
    }

    /// What was already done about a suggestion on `day`, as the action that did it: `never`
    /// (also `stop_reminding`), `ignore`, `snooze`, `start`; `None` when nothing was.
    /// `today` is the computer's day now (a snooze lasts the day it was said).
    pub fn taken(&self, key: &str, day: &str, today: &str) -> Option<&'static str> {
        if self.never.contains_key(key) {
            Some("never")
        } else if self.done.contains_key(key) {
            Some("done")
        } else if self.later.contains_key(key) {
            Some("later")
        } else if self.started.contains(&(key.into(), day.into())) {
            Some("start")
        } else if self.ignored.contains(&(key.into(), day.into())) {
            Some("ignore")
        } else if self.snoozed.get(key).is_some_and(|d| d.as_str() == today) {
            Some("snooze")
        } else {
            None
        }
    }

    /// A "Time to revisit" item's state for `daily.sync.state` on `day`: `dismissed` (stop
    /// reminding), `snoozed` (put off today, due again tomorrow), else `pending`.
    /// Whether this revisit item was put off today (it is due again tomorrow).
    pub fn snoozed_today(&self, key: &str, day: &str) -> bool {
        self.snoozed.get(key).is_some_and(|d| d.as_str() == day)
    }

    /// The revisit item's state in the schema's words.
    pub fn revisit_state(&self, key: &str, day: &str) -> &'static str {
        // The schema's three (daily-suggestions.schema.json): "stop reminding me" is `stopped`; put off
        // today ("Ignore") is `done` for today, with tomorrow as its due day.
        if self.never.contains_key(key) {
            "stopped"
        } else if self.snoozed_today(key, day) {
            "done"
        } else {
            "pending"
        }
    }

    /// What a reason given with an ignore (or after it, with `feedback`) makes of the suggestion:
    /// `not_important` and `wrong` are never suggested again (as `never` was), `already_done` is
    /// done; `bad_timing` and no reason are a plain ignore. A reason given again replaces the one
    /// before. `day` is the batch's day (as `never` keeps it), `today` the computer's (as `done`
    /// keeps it). Something the person said themselves (`never`, `done` not from a reason) is left
    /// as it is.
    pub fn ignore_reason(&mut self, key: &str, reason: Option<&str>, day: &str, today: &str) {
        let to = match reason {
            Some("not_important" | "wrong") => Some("never"),
            Some("already_done") => Some("done"),
            _ => None,
        };
        // A reason changed ("not important" then "bad timing"): what the first made goes.
        if reason.is_some() {
            self.undo_reason(key);
        }
        match to {
            Some("never") if !self.never.contains_key(key) => {
                self.never.insert(key.into(), day.into());
                self.by_reason.insert(key.into(), "never".into());
            }
            Some("done") if !self.done.contains_key(key) => {
                self.done.insert(key.into(), today.into());
                self.by_reason.insert(key.into(), "done".into());
            }
            _ => {}
        }
    }

    /// The ignore taken back (`unignore`): what its reason made goes with it.
    pub fn undo_reason(&mut self, key: &str) {
        match self.by_reason.remove(key).as_deref() {
            Some("never") => {
                self.never.remove(key);
            }
            Some("done") => {
                self.done.remove(key);
            }
            _ => {}
        }
    }

    /// The ignore of `key` on the batch of `day` made `today` (the computer's day): its record in
    /// the feedback. Only that one takes a reason given after it as what it comes to (a reason for
    /// an ignore days ago is only feedback).
    pub fn todays_ignore(&self, key: &str, day: &str, today: &str) -> Option<usize> {
        if !self.ignored.contains(&(key.into(), day.into())) {
            return None;
        }
        self.feedback
            .iter()
            .rposition(|f| f.stable_key == key && f.action == "ignore")
            .filter(|&i| self.feedback[i].day == today)
    }

    /// A reason (and words) given after today's ignore: put on its record, replacing the one
    /// before (not one more record each time it is changed).
    pub fn reason_for_ignore(&mut self, i: usize, reason: Option<String>, note: Option<String>) {
        let Some(f) = self.feedback.get_mut(i) else {
            return;
        };
        if let Some(r) = reason.filter(|r| REASONS.contains(&r.as_str())) {
            f.reason = Some(r);
        }
        if let Some(n) = note
            .map(|n| n.trim().chars().take(500).collect::<String>())
            .filter(|n| !n.is_empty())
        {
            f.note = Some(n);
        }
    }

    /// The ignore taken back (`unignore`): its record goes from the feedback, and the reasons
    /// given for `key` after it (words said stay, without the reason).
    pub fn forget_ignore(&mut self, key: &str) {
        let Some(i) = self
            .feedback
            .iter()
            .rposition(|f| f.stable_key == key && f.action == "ignore")
        else {
            return;
        };
        self.feedback.remove(i);
        let mut n = 0;
        self.feedback.retain_mut(|f| {
            n += 1;
            if n <= i || f.stable_key != key || f.action != "note" {
                return true;
            }
            f.reason = None;
            f.note.is_some()
        });
    }

    /// The day of the batch kept.
    pub fn day(&self) -> String {
        self.batch
            .as_ref()
            .and_then(|b| b.get("day"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    }
}

/// What became of one inbox file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Filed {
    /// Taken; moved to `processed/`.
    Accepted(String),
    /// Older than the one kept; moved to `processed/` with a reason.
    Stale(String),
    /// Not taken; moved to `rejected/` with a reason.
    Rejected(String, String),
}

/// One pass over the inbox folder (as the Node version's `processInbox`): every `.json`, in name
/// order, given to `take`; then moved to `processed/` or `rejected/` (with `<name>.reason.txt`)
/// next to the inbox. The daily task writes `.tmp` first and renames, so a half-written file is
/// never read.
pub fn scan_inbox(
    inbox: &Path,
    mut take: impl FnMut(Value) -> Result<(), Rejected>,
) -> std::io::Result<Vec<Filed>> {
    let base = inbox.parent().unwrap_or(inbox);
    let (done, bad) = (base.join("processed"), base.join("rejected"));
    std::fs::create_dir_all(&done)?;
    std::fs::create_dir_all(&bad)?;
    let mut names: Vec<String> = std::fs::read_dir(inbox)?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".json"))
        .collect();
    names.sort();
    let mut out = vec![];
    for n in names {
        let from = inbox.join(&n);
        let parsed = std::fs::read_to_string(&from)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok());
        let r = match parsed {
            None => Err(Rejected::Schema("not JSON".into())),
            Some(v) => take(v),
        };
        let (to, reason, filed) = match r {
            Ok(()) => (done.join(&n), None, Filed::Accepted(n.clone())),
            Err(Rejected::Stale) => (
                done.join(&n),
                Some(Rejected::Stale.to_string()),
                Filed::Stale(n.clone()),
            ),
            Err(e) => (
                bad.join(&n),
                Some(e.to_string()),
                Filed::Rejected(n.clone(), e.to_string()),
            ),
        };
        std::fs::rename(&from, &to)?;
        if let Some(r) = reason {
            std::fs::write(
                to.with_file_name(format!("{n}.reason.txt")),
                format!("{r}\n"),
            )?;
        }
        out.push(filed);
    }
    Ok(out)
}

// ------------------------------------------------------------ when the job runs (2026-11-25)
//
// Replacing 「every day at 11:30, yesterday only, Haiku」: a batch is made when the person stops
// (no window has done anything for 30 minutes), for the next morning; made again from what is new
// when they stop again (3 a day at most, an hour apart: the relay takes one batch an hour); made at
// once when the computer starts or wakes with nothing made for today; and it reads everything not
// read yet, 7 days at most. The phones show it from its day and notify at `show_at` (the setting,
// 7:30 by default).

const MINUTE: u64 = 60_000;
const DAY_MS: u64 = 86_400_000;
/// No window did anything for this long: the person stopped.
pub const STOPPED_FOR: u64 = 30 * MINUTE;
/// At most this many runs a day (the turn-on run not counted).
pub const RUNS_A_DAY: usize = 3;
/// Two runs at least this far apart (the relay's limit on daily batches).
pub const RUN_GAP: u64 = 60 * MINUTE;
/// This long before the batch reaches the phones it is gone over once more (made at 4:44 and shown
/// at 7:30, 5 of 10 suggestions were done by then; a run takes about 3 minutes).
pub const BEFORE_SHOW: u64 = 15 * MINUTE;
/// Records older than this are not read.
pub const READ_BACK: u64 = 7 * DAY_MS;

/// `day`'s last second in the computer's zone, 7 days on: until when a batch made for `day` is
/// shown (`valid_until`: its open suggestions stay while nothing newer is made).
pub fn end_of(day: &str, tz_minutes: i32) -> String {
    let sign = if tz_minutes < 0 { '-' } else { '+' };
    let off = tz_minutes.unsigned_abs();
    let last = pocketpane_ledger::parse_iso(&format!("{day}T00:00:00Z"))
        .map(|t| pocketpane_ledger::iso(t + 7 * DAY_MS))
        .and_then(|t| t.get(0..10).map(String::from))
        .unwrap_or_else(|| day.to_string());
    format!("{last}T23:59:59{sign}{:02}:{:02}", off / 60, off % 60)
}

/// What the job keeps between runs (`daily/state.json`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct JobState {
    /// Records up to here were read by a run that made a batch.
    #[serde(default)]
    pub read_until: u64,
    /// When the recent runs started (the last day's, for the cap and the gap).
    #[serde(default)]
    pub runs: Vec<u64>,
}

impl JobState {
    /// Read from `path`; from the old `last-run` file (the day of the last 11:30 run, which read
    /// the day before) when there is none.
    pub fn load(path: &Path, last_run: &Path, midnight: impl Fn(&str) -> Option<u64>) -> JobState {
        if let Some(s) = std::fs::read_to_string(path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
        {
            return s;
        }
        let read_until = std::fs::read_to_string(last_run)
            .ok()
            .and_then(|d| midnight(d.trim()))
            .unwrap_or(0);
        JobState {
            read_until,
            runs: vec![],
        }
    }

    /// Written back (a failed write only means some records may be read twice).
    pub fn save(&self, path: &Path) {
        if let Ok(t) = serde_json::to_string(self) {
            let _ = std::fs::write(path, t);
        }
    }
}

/// Why a run starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// Just turned on: the first batch, for today, from the last 7 days.
    TurnedOn,
    /// The computer started or woke and there is nothing for today yet.
    Woke,
    /// The person stopped.
    Stopped,
    /// Windows worked since the batch was made and it is about to be shown: gone over again.
    BeforeShow,
    /// The person asked for more ("Think again"): new ones only, added on top.
    Again,
}

/// How many of `v`'s suggestions are not in `cur` (by `stable_key` or `title`), as [`merge_again`]
/// counts them new.
pub fn new_count(cur: &Value, v: &Value) -> usize {
    let old: Vec<&Value> = cur
        .get("suggestions")
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    v.get("suggestions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|x| {
            !old.iter().any(|o| {
                (str_field(o, "stable_key").is_some()
                    && str_field(o, "stable_key") == str_field(x, "stable_key"))
                    || (str_field(o, "title").is_some()
                        && str_field(o, "title") == str_field(x, "title"))
            })
        })
        .count()
}

/// "Think again": the run's new suggestions on top of the day's batch, none given before (by key or
/// title), the earlier ones kept in order with whatever was done about them; at most twice the
/// usual number. The rest of the batch (times, revision) is the new one's.
pub fn merge_again(cur: &Value, mut v: Value) -> Value {
    let old: Vec<Value> = cur
        .get("suggestions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let seen = |x: &Value| {
        old.iter().any(|o| {
            (str_field(o, "stable_key").is_some()
                && str_field(o, "stable_key") == str_field(x, "stable_key"))
                || (str_field(o, "title").is_some()
                    && str_field(o, "title") == str_field(x, "title"))
        })
    };
    let new: Vec<Value> = v
        .get("suggestions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|x| !seen(x))
        .cloned()
        .collect();
    let mut all = new;
    all.extend(old);
    all.truncate(2 * MAX_SUGGESTIONS);
    v["suggestions"] = Value::Array(all);
    for k in ["revisit", "habits"] {
        if v.get(k).is_none()
            && let Some(x) = cur.get(k)
        {
            v[k] = x.clone();
        }
    }
    v
}

/// What the job sees each minute.
#[derive(Debug, Clone)]
pub struct Seen<'a> {
    /// Now.
    pub now: u64,
    /// The computer's offset from UTC, minutes.
    pub tz: i32,
    /// The setting: when the batch reaches the phones, local `HH:MM`.
    pub send_at: &'a str,
    /// The latest time any window did anything; 0 when none ever did.
    pub last_activity: u64,
    /// The latest batch's day, `""` without one.
    pub latest_day: &'a str,
    /// Daily suggestions on.
    pub on: bool,
    /// Just turned on.
    pub turned_on: bool,
    /// Started or woke since the last run that made something for today.
    pub woke: bool,
}

/// One run to make: for which morning, from which records, and the batch's own times.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// Why.
    pub why: Why,
    /// The morning it is for (the batch's `day`).
    pub day: String,
    /// Records read from here (up to `now`).
    pub from: u64,
    /// When the phones show it and notify (`show_at`): the morning's set time, or now when that
    /// has passed.
    pub show_at: u64,
}

/// The computer's local day of `at`, `YYYY-MM-DD`.
pub fn local_day(at: u64, tz: i32) -> String {
    let t = (at as i64 + i64::from(tz) * 60_000).max(0) as u64;
    pocketpane_ledger::iso(t)
        .get(0..10)
        .unwrap_or("")
        .to_string()
}

/// `HH:MM` as minutes after midnight (7:30 when it does not read).
fn minutes_of(hhmm: &str) -> u64 {
    hhmm.split_once(':')
        .and_then(|(h, m)| Some(h.parse::<u64>().ok()? * 60 + m.parse::<u64>().ok()?))
        .filter(|m| *m < 1440)
        .unwrap_or(7 * 60 + 30)
}

/// Whether to run now, and for what. `None`: not now.
pub fn plan(seen: &Seen, st: &JobState) -> Option<Plan> {
    let Seen { now, tz, .. } = *seen;
    let shift = i64::from(tz) * 60_000;
    let local = (now as i64 + shift).max(0) as u64;
    let midnight = (local - local % DAY_MS) as i64 - shift;
    let send = minutes_of(seen.send_at) * MINUTE;
    let today = local_day(now, tz);
    let tomorrow = local_day(now + DAY_MS, tz);
    let floor = now.saturating_sub(READ_BACK);
    let from = st.read_until.max(floor);
    let show = |day_start: i64| ((day_start + send as i64).max(0) as u64).max(now);
    if seen.turned_on {
        return Some(Plan {
            why: Why::TurnedOn,
            day: today,
            from: floor,
            show_at: show(midnight),
        });
    }
    if !seen.on || seen.last_activity <= from {
        return None;
    }
    let runs_today = st
        .runs
        .iter()
        .filter(|r| local_day(**r, tz) == today)
        .count();
    let spaced = st.runs.iter().all(|r| now.saturating_sub(*r) >= RUN_GAP);
    let into_day = local % DAY_MS;
    let check_from = send.saturating_sub(BEFORE_SHOW);
    if seen.latest_day <= today.as_str() && into_day < send {
        // One more than the day's runs: at most once, the gap sees to it.
        if into_day >= check_from {
            return spaced.then(|| Plan {
                why: Why::BeforeShow,
                day: today.clone(),
                from,
                show_at: show(midnight),
            });
        }
        // A run now would leave none for the check (an hour apart): the check does it.
        if seen.latest_day == today && into_day + RUN_GAP > check_from {
            return None;
        }
    }
    if runs_today >= RUNS_A_DAY || !spaced {
        return None;
    }
    if seen.woke && seen.latest_day < today.as_str() {
        return Some(Plan {
            why: Why::Woke,
            day: today,
            from,
            show_at: show(midnight),
        });
    }
    if now.saturating_sub(seen.last_activity) < STOPPED_FOR {
        return None;
    }
    let (day, start) = if local % DAY_MS < send {
        (today, midnight)
    } else {
        (tomorrow, midnight + DAY_MS as i64)
    };
    Some(Plan {
        why: Why::Stopped,
        day,
        from,
        show_at: show(start),
    })
}

/// What the running job made sure of in the batch it asked for, set by the inbox loop on the batch
/// the run wrote (whatever Claude put there): its revision, times and the days read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stamp {
    /// The batch's day (only a batch for this day is stamped).
    pub day: String,
    /// One more than the latest batch's for the same day, else 1.
    pub revision: u64,
    /// `show_at`, RFC 3339.
    pub show_at: String,
    /// `valid_until`, RFC 3339.
    pub valid_until: String,
    /// The days read, `YYYY-MM-DD`.
    pub read_from: String,
    /// The last day read.
    pub read_to: String,
    /// How many things the person did about suggestions were handed to the job ("based on your last {N}
    /// pieces of feedback").
    pub feedback_n: usize,
    /// When this run read the records, RFC 3339: "written at {HH:MM}" (what Claude wrote there was a guess,
    /// 4:50 for a run of 4:44).
    pub made_at: String,
}

/// The stamp of the run going on, if any.
pub static STAMP: std::sync::Mutex<Option<Stamp>> = std::sync::Mutex::new(None);

impl Stamp {
    /// Sets the stamped fields on a batch for its day; other batches are left as they are.
    pub fn apply(&self, v: &mut Value) {
        if v.get("day").and_then(Value::as_str) != Some(self.day.as_str()) {
            return;
        }
        v["revision"] = self.revision.into();
        v["show_at"] = self.show_at.clone().into();
        v["valid_until"] = self.valid_until.clone().into();
        if let Some(src) = v.get_mut("source").and_then(Value::as_object_mut) {
            src.insert("generated_at".into(), self.made_at.clone().into());
            src.insert("read_from".into(), self.read_from.clone().into());
            src.insert("read_to".into(), self.read_to.clone().into());
            src.insert("feedback_count".into(), self.feedback_n.into());
        }
    }
}

// ------------------------------------------------------------ the work log's body (2026-11-24)
//
// The 11-23 log on one machine was 1.9 MB: 86 % the commands' full text (scripts of up to
// 4 KB each), one window saying "support is fine" every 15 minutes. Haiku read only its start and end
// and missed things. So each task's part keeps what the person said in full, Claude's words cut,
// the same words said again and again folded into one line, and a few of the commands that changed
// something (read-only ones like `cat`, `grep`, `git status` dropped).

/// One message of a task on the day: time `HH:MM`, who said it, the words.
pub struct LogLine<'a> {
    /// `HH:MM`.
    pub at: &'a str,
    /// The person said it (else Claude).
    pub you: bool,
    /// The words.
    pub text: &'a str,
}

/// Claude's words said this many times or more in one task fold into one line.
const FOLD_AT: usize = 4;
/// At most this many commands are listed per task.
const MAX_COMMANDS: usize = 6;
/// Each listed command is cut to this many characters.
const COMMAND_CHARS: usize = 80;

/// What a message is about, to spot the same words said again: up to the first punctuation,
/// at most 20 characters ("support is fine: the daemon is running…" and "support is fine." are the same).
fn gist(text: &str) -> String {
    text.trim()
        .chars()
        .take_while(|c| !"：:，,。.！!；;\n".contains(*c))
        .take(20)
        .collect()
}

/// A command that only looks (`cat`, `grep`, `git status`…): every part of it, split at `&&`,
/// `;`, `|`, starts with a looking command (`cd` counts as one).
fn read_only(cmd: &str) -> bool {
    const LOOK: [&str; 22] = [
        "cd", "cat", "ls", "grep", "rg", "head", "tail", "wc", "find", "pwd", "echo", "jq", "stat",
        "file", "du", "df", "uptime", "which", "test", "true", "sleep", "tree",
    ];
    const GIT_LOOK: [&str; 8] = [
        "status",
        "diff",
        "log",
        "show",
        "branch",
        "rev-parse",
        "fetch",
        "remote",
    ];
    // Quoted text left out first: `grep "a\|b"` is one part, not two.
    let mut quote = None;
    let first: String = cmd
        .lines()
        .next()
        .unwrap_or("")
        .replace("2>&1", "")
        .replace(">&2", "")
        .chars()
        .filter(|&c| match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
                false
            }
            None if c == '\'' || c == '"' => {
                quote = Some(c);
                false
            }
            None => true,
        })
        .collect();
    first
        .split(['|', ';', '&'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .all(|p| {
            let mut w = p.split_whitespace();
            match w.next().unwrap_or("") {
                "git" => w
                    .find(|x| !x.starts_with('-'))
                    .is_some_and(|x| GIT_LOOK.contains(&x)),
                "sed" => !p.contains(" -i"),
                x => LOOK.contains(&x),
            }
        })
}

/// A command as listed: its first line without the leading `cd <folder> &&`, cut short.
fn shown_command(c: &str) -> String {
    let mut first = c.lines().next().unwrap_or("").trim();
    while let Some(rest) = first
        .strip_prefix("cd ")
        .and_then(|r| r.split_once("&&").or_else(|| r.split_once(';')))
        .map(|(_, rest)| rest.trim())
    {
        first = rest;
    }
    let cut: String = first.chars().take(COMMAND_CHARS).collect();
    if cut.len() < first.len() || c.lines().nth(1).is_some() {
        format!("`{cut}…`")
    } else {
        format!("`{cut}`")
    }
}

/// One task's lines in the work log. `cap`: how many characters of Claude's words to keep.
pub fn task_body(msgs: &[LogLine], cmds: &[&str], cap: usize) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    let mut count = std::collections::HashMap::<String, (usize, &str, &str)>::new();
    for m in msgs.iter().filter(|m| !m.you) {
        let g = gist(m.text);
        if g.is_empty() {
            continue;
        }
        let e = count.entry(g).or_insert((0, m.at, m.at));
        e.0 += 1;
        e.2 = m.at;
    }
    let mut folded = std::collections::HashSet::new();
    for m in msgs {
        if !m.you {
            let g = gist(m.text);
            if let Some(&(n, first, last)) = count.get(&g).filter(|c| c.0 >= FOLD_AT) {
                if folded.insert(g.clone()) {
                    let _ = writeln!(
                        out,
                        "- {first}–{last} Claude said the same thing {n} times: {g}"
                    );
                }
                continue;
            }
        }
        let text: String = if m.you {
            m.text.to_string()
        } else {
            let t: String = m.text.chars().take(cap).collect();
            if t.len() < m.text.len() { t + "…" } else { t }
        };
        let who = if m.you { "You said" } else { "Claude said" };
        let _ = writeln!(out, "- {} {who}: {}", m.at, text.replace('\n', " "));
    }
    if !cmds.is_empty() {
        let mut seen = std::collections::HashSet::new();
        let doing: Vec<String> = cmds
            .iter()
            .filter(|c| !read_only(c))
            .map(|c| shown_command(c))
            .filter(|c| seen.insert(c.clone()))
            .take(MAX_COMMANDS)
            .collect();
        if doing.is_empty() {
            let _ = writeln!(
                out,
                "- Ran {} commands, all of them only looked",
                cmds.len()
            );
        } else {
            let _ = writeln!(
                out,
                "- Ran {} commands; a few that changed something: {}",
                cmds.len(),
                doing.join("; ")
            );
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// "Think again" adds only new suggestions, on top; ones given before (by key or title) are not
    /// repeated; the earlier ones stay as they were.
    #[test]
    fn again_adds_new_ones_on_top() {
        let cur = serde_json::json!({"day": "2026-12-06", "revision": 1, "habits": ["h"],
            "suggestions": [{"stable_key": "a", "title": "A"}, {"stable_key": "b", "title": "B"}]});
        let v = serde_json::json!({"day": "2026-12-06", "revision": 2,
            "suggestions": [{"stable_key": "c", "title": "C"}, {"stable_key": "a2", "title": "A"},
                {"stable_key": "b", "title": "B again"}]});
        let m = merge_again(&cur, v);
        let titles: Vec<&str> = m["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["title"].as_str().unwrap())
            .collect();
        assert_eq!(titles, ["C", "A", "B"]);
        assert_eq!(m["revision"], 2);
        assert_eq!(m["habits"][0], "h", "kept from the day's batch");
    }

    /// The batch filed when a run gave none passes the same checks as a real one, says
    /// `skipped`/`failed`, and a real batch for the same day still replaces it (revision 0).
    #[test]
    fn failed_batch_is_kept_and_replaced() {
        let mut d = Daily::default();
        let f = failed_batch("d1", "2026-11-24", 1_795_000_000_000, -480);
        assert_eq!(d.check(&f, "d1"), Ok(()));
        assert_eq!(f["status"], "skipped");
        assert_eq!(f["notice"], "failed");
        // Shown 7 days while nothing newer comes.
        assert_eq!(f["valid_until"], "2026-12-01T23:59:59-08:00");
        assert_eq!(
            failed_batch("d1", "2026-11-24", 0, 330)["valid_until"],
            "2026-12-01T23:59:59+05:30"
        );
        d.batch = Some(f.clone());
        let mut real = f;
        real["revision"] = 1.into();
        real["status"] = "none".into();
        assert_eq!(d.check(&real, "d1"), Ok(()), "the day's real batch wins");
    }

    // ------------------------------------------------ when the job runs

    const H: u64 = 3_600_000;
    /// 2026-11-25 00:00 at UTC-5 (a real machine).
    const MIDNIGHT: u64 = 1_795_582_800_000;
    const TZ: i32 = -300;

    fn seen(now: u64, last: u64, latest: &str) -> Seen<'_> {
        Seen {
            now,
            tz: TZ,
            send_at: "07:30",
            last_activity: last,
            latest_day: latest,
            on: true,
            turned_on: false,
            woke: false,
        }
    }

    #[test]
    fn the_clock_is_the_computers() {
        assert_eq!(local_day(MIDNIGHT, TZ), "2026-11-25");
        assert_eq!(local_day(MIDNIGHT - 1, TZ), "2026-11-24");
        assert_eq!(end_of("2026-11-25", TZ), "2026-12-02T23:59:59-05:00");
    }

    /// Stopped at 16:30, the lid shut at 17:00: made at 17:00 for tomorrow, shown 7:30.
    #[test]
    fn stopping_in_the_afternoon_makes_tomorrows() {
        let st = JobState::default();
        let last = MIDNIGHT + 16 * H + 30 * MINUTE;
        assert_eq!(
            plan(&seen(last + 29 * MINUTE, last, "2026-11-25"), &st),
            None,
            "not yet"
        );
        let p = plan(&seen(last + 30 * MINUTE, last, "2026-11-25"), &st).unwrap();
        assert_eq!(p.why, Why::Stopped);
        assert_eq!(p.day, "2026-11-26");
        assert_eq!(p.show_at, MIDNIGHT + 24 * H + 7 * H + 30 * MINUTE);
        assert_eq!(
            p.from,
            last + 30 * MINUTE - READ_BACK,
            "nothing read yet: 7 days"
        );
    }

    /// Worked past midnight: stopped at 2:00, the batch is for this morning.
    #[test]
    fn stopping_before_the_send_time_makes_todays() {
        let last = MIDNIGHT + 2 * H;
        let p = plan(&seen(last + H, last, "2026-11-25"), &JobState::default()).unwrap();
        assert_eq!(p.day, "2026-11-25");
        assert_eq!(p.show_at, MIDNIGHT + 7 * H + 30 * MINUTE);
    }

    /// Made at 12:00, worked on, stopped again at 15:00: made again from what is new; at most 3 a
    /// day and an hour apart; nothing new, no run.
    #[test]
    fn again_only_with_new_records_capped_and_spaced() {
        let noon = MIDNIGHT + 12 * H;
        let mut st = JobState {
            read_until: noon,
            runs: vec![noon],
        };
        assert_eq!(
            plan(&seen(noon + 2 * H, noon - H, "2026-11-26"), &st),
            None,
            "nothing new"
        );
        let p = plan(
            &seen(noon + 3 * H + 30 * MINUTE, noon + 3 * H, "2026-11-26"),
            &st,
        )
        .unwrap();
        assert_eq!(p.from, noon, "only what is new");
        assert_eq!(p.day, "2026-11-26");
        st.runs = vec![noon + 3 * H];
        let soon = noon + 3 * H + 50 * MINUTE;
        assert_eq!(
            plan(&seen(soon, soon - 31 * MINUTE, "2026-11-26"), &st),
            None,
            "an hour apart"
        );
        st.runs = vec![MIDNIGHT + 8 * H, MIDNIGHT + 10 * H, noon];
        assert_eq!(
            plan(&seen(noon + 5 * H, noon + 4 * H, "2026-11-26"), &st),
            None,
            "3 a day"
        );
    }

    /// Shut right after working: nothing made. On waking the next morning with nothing for today,
    /// made at once, without waiting for a stop, and shown at once when 7:30 has passed.
    #[test]
    fn waking_with_nothing_for_today_makes_it_at_once() {
        let st = JobState {
            read_until: MIDNIGHT - 30 * H,
            runs: vec![],
        };
        let last = MIDNIGHT - 7 * H; // 17:00 yesterday
        let nine = MIDNIGHT + 9 * H;
        let mut s = seen(nine, last, "2026-11-24");
        s.woke = true;
        let p = plan(&s, &st).unwrap();
        assert_eq!(
            (p.why, p.day.as_str(), p.show_at),
            (Why::Woke, "2026-11-25", nine)
        );
        // Today's already there: waits for a stop as usual.
        let mut s = seen(nine, nine - 5 * MINUTE, "2026-11-25");
        s.woke = true;
        assert_eq!(plan(&s, &st), None);
        // Woke at 6:00: shown at 7:30.
        let mut s = seen(MIDNIGHT + 6 * H, last, "2026-11-24");
        s.woke = true;
        assert_eq!(
            plan(&s, &st).unwrap().show_at,
            MIDNIGHT + 7 * H + 30 * MINUTE
        );
    }

    /// Made at 4:44, worked on till 7:10, shown at 7:30 (half of it was done by then): gone over
    /// once more at 7:15, working or not, over the day's 3 runs too.
    #[test]
    fn gone_over_again_just_before_it_is_shown() {
        let made = MIDNIGHT + 4 * H + 44 * MINUTE;
        let check = MIDNIGHT + 7 * H + 15 * MINUTE;
        let day = "2026-11-25";
        let st = JobState {
            read_until: made,
            runs: vec![MIDNIGHT, MIDNIGHT + 2 * H, made],
        };
        assert_eq!(
            plan(&seen(check - MINUTE, check - 5 * MINUTE, day), &st),
            None,
            "not yet"
        );
        let p = plan(&seen(check, check - 5 * MINUTE, day), &st).unwrap();
        assert_eq!(
            (p.why, p.day.as_str(), p.from),
            (Why::BeforeShow, day, made)
        );
        assert_eq!(p.show_at, MIDNIGHT + 7 * H + 30 * MINUTE);
        // Nothing was done since it was made: it still stands.
        assert_eq!(plan(&seen(check, made - H, day), &st), None);
        // Done once, not again.
        let st2 = JobState {
            read_until: check,
            runs: vec![check],
        };
        assert_eq!(
            plan(&seen(check + 5 * MINUTE, check + 4 * MINUTE, day), &st2),
            None
        );
        // Stopped at 6:30: left to the check, a run now would leave it none.
        let st3 = JobState {
            read_until: made,
            runs: vec![made],
        };
        let at = MIDNIGHT + 6 * H + 30 * MINUTE;
        assert_eq!(plan(&seen(at, at - 40 * MINUTE, day), &st3), None);
        assert_eq!(
            plan(&seen(check, at - 40 * MINUTE, day), &st3).map(|p| p.why),
            Some(Why::BeforeShow)
        );
    }

    /// Off: nothing. Just turned on: today's, from the last 7 days, whatever the rest says.
    #[test]
    fn off_never_turned_on_always() {
        let last = MIDNIGHT + 10 * H;
        let mut s = seen(last + H, last, "");
        s.on = false;
        assert_eq!(plan(&s, &JobState::default()), None);
        s.turned_on = true;
        let p = plan(
            &s,
            &JobState {
                read_until: last,
                runs: vec![last],
            },
        )
        .unwrap();
        assert_eq!((p.why, p.day.as_str()), (Why::TurnedOn, "2026-11-25"));
        assert_eq!(p.from, last + H - READ_BACK);
    }

    #[test]
    fn the_old_last_run_file_says_what_was_read() {
        let dir = std::env::temp_dir().join(format!("ppd-jobstate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("last-run"), "2026-11-25\n").unwrap();
        let st = JobState::load(&dir.join("state.json"), &dir.join("last-run"), |_| Some(42));
        assert_eq!(st.read_until, 42);
        let st = JobState {
            read_until: 7,
            runs: vec![8],
        };
        st.save(&dir.join("state.json"));
        assert_eq!(
            JobState::load(&dir.join("state.json"), &dir.join("last-run"), |_| None),
            st
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn batch(day: &str, id: &str, rev: u64) -> Value {
        let mut b = failed_batch("d1", day, 0, 0);
        b["batch_id"] = id.into();
        b["revision"] = rev.into();
        b["status"] = "ok".into();
        b["notice"] = Value::Null;
        b["suggestions"] = serde_json::json!([{
            "item_id": format!("s_{day}_01"), "stable_key": format!("k-{id}"), "rank": 1,
            "title": "t", "basis": [{"text": "x", "verified": false}],
            "action_kind": "look_only", "requires_human": false
        }]);
        b
    }

    /// Tomorrow's batch made in the evening: today's stays shown (and its actions land on its
    /// day) until tomorrow; then tomorrow's is; an older day's stays shown while nothing newer.
    #[test]
    fn tomorrows_batch_waits_and_todays_stays() {
        let mut d = Daily::default();
        d.accept(batch("2026-11-25", "b_a", 1));
        assert_eq!(d.check(&batch("2026-11-26", "b_b", 1), "d1"), Ok(()));
        d.accept(batch("2026-11-26", "b_b", 1));
        assert_eq!(d.shown("2026-11-25").unwrap()["batch_id"], "b_a");
        assert_eq!(d.for_ui("2026-11-25").unwrap()["batch_id"], "b_a");
        assert_eq!(
            d.for_phone().unwrap()["batch_id"],
            "b_b",
            "the phones get it early"
        );
        assert_eq!(d.pending("2026-11-25"), Some(1));
        assert!(d.item("b_a", Some("s_2026-11-25_01"), "k-b_a").is_some());
        assert_eq!(d.day_of("b_a"), "2026-11-25");
        assert_eq!(d.day_of("b_b"), "2026-11-26");
        assert_eq!(d.shown("2026-11-26").unwrap()["batch_id"], "b_b");
        assert_eq!(
            d.shown("2026-11-29").unwrap()["batch_id"],
            "b_b",
            "nothing newer"
        );
        assert_eq!(d.pending("2026-11-29"), None, "not today's");
        // An update for the same morning replaces it; today's stays.
        d.accept(batch("2026-11-26", "b_c", 2));
        assert_eq!(d.prev.as_ref().unwrap()["batch_id"], "b_a");
        assert_eq!(d.shown("2026-11-26").unwrap()["batch_id"], "b_c");
        assert!(Daily::default().shown("2026-11-26").is_none());
    }

    #[test]
    fn the_stamp_is_set_on_the_runs_batch_only() {
        let st = Stamp {
            day: "2026-11-26".into(),
            revision: 3,
            show_at: "2026-11-26T12:30:00Z".into(),
            valid_until: "2026-12-03T23:59:59-05:00".into(),
            read_from: "2026-11-24".into(),
            read_to: "2026-11-25".into(),
            feedback_n: 7,
            made_at: "2026-11-25T22:00:00Z".into(),
        };
        let mut b = batch("2026-11-26", "b_x", 1);
        st.apply(&mut b);
        assert_eq!(b["revision"], 3);
        assert_eq!(b["show_at"], "2026-11-26T12:30:00Z");
        assert_eq!(b["source"]["read_from"], "2026-11-24");
        assert_eq!(b["source"]["read_to"], "2026-11-25");
        assert_eq!(Daily::default().check(&b, "d1"), Ok(()));
        let mut other = batch("2026-11-25", "b_y", 1);
        st.apply(&mut other);
        assert_eq!(other["revision"], 1);
    }
}
