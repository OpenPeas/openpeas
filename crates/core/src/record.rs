//! The operation records and the days (C26; `log`, `daily.recap`): what was done on this computer's
//! tasks from a phone or the Mac (who, which task, what), kept the retention days; and per local
//! day what the program can count itself for "what you did on {day}": tasks done, merges, releases, files
//! and lines changed (from git), commands run, Claude's minutes, automatic allows, cards answered
//! on a phone. A day's numbers are kept for good (they are small; "since install" needs them); which
//! tasks and times they were (the lists) only the retention days. Usage comes from
//! [`crate::usage`], not from here.

use pocketpane_ledger::{Ms, iso};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

use crate::usage::Span;

/// The most records one `log` carries (newest first).
pub const MAX_SENT: usize = 300;
/// A recap only looks back this many days.
pub const RECAP_DAYS: i64 = 7;
/// The most of each list a period carries (newest or biggest first); the rest is counted in `more`.
pub const MAX_LISTED: usize = 100;
/// The most automatic allows, and the most phone answers, a day's lists keep; the rest are only
/// counted (a loop allowed thousands of times a day must not swell the state).
pub const MAX_DAY_LISTED: usize = 300;
/// The longest command or answer text kept in a list.
const TEXT_CHARS: usize = 120;

/// One thing done.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LogItem {
    /// When.
    pub at: Ms,
    /// `answer`, `say`, `stop`, `new`, `merge`, `release`, `tier`, `verify`, `fork`, `file`,
    /// `model`, `remove_device`, `rename`.
    pub kind: String,
    /// The device: a phone's id, or `pc` for this computer's own window (the Mac app).
    pub device: String,
    /// The task, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// Its name then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_name: Option<String>,
    /// What: the words said, the choice, the tier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `voice` when the words were spoken on the phone; typed is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    /// An answered request: what it was about, one line (the question, what the command was for).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    /// My clone's lines (`kind: "clone"`): whose conversation, as a hash: all of someone who asked to
    /// be forgotten can go, and my phone opens that conversation (it knows whom it talks with and
    /// hashes the same way, `clone::who_is`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub who: Option<String>,
    /// Something my clone did: its sentence and what went into it (`clone::words::Line`), so that
    /// it is read in the language the person has now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub say: Option<Value>,
}

/// One thing in a day's lists: a task done, merged or released, an automatic allow, a card answered
/// on a phone.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Event {
    /// The task's id; "" when none.
    #[serde(default)]
    pub task: String,
    /// Its name then.
    #[serde(default)]
    pub name: String,
    /// Its project then.
    #[serde(default)]
    pub project: String,
    /// When.
    pub at: Ms,
    /// The command allowed, the answer given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl Event {
    /// A thing done on a task at `at`.
    pub fn new(task: &str, name: &str, project: &str, at: Ms) -> Event {
        Event {
            task: task.into(),
            name: name.into(),
            project: project.into(),
            at,
            text: None,
        }
    }

    /// With the command or answer, cut short.
    pub fn with_text(mut self, text: &str) -> Event {
        let t: String = text.trim().chars().take(TEXT_CHARS).collect();
        self.text = (!t.is_empty()).then_some(t);
        self
    }

    fn out(&self, with_text: bool) -> Value {
        let mut v = json!({ "task_ref": self.task, "name": self.name, "project": self.project, "at": iso(self.at) });
        if self.task.is_empty()
            && let Some(o) = v.as_object_mut()
        {
            o.remove("task_ref");
        }
        if with_text {
            v["text"] = json!(self.text.clone().unwrap_or_default());
        }
        v
    }
}

/// One task's work on a day: the files its new commits changed, their lines, its commands, Claude's
/// time on it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskWork {
    /// Its name then.
    #[serde(default)]
    pub name: String,
    /// Its project then.
    #[serde(default)]
    pub project: String,
    /// The files changed, by path (each counted once a day).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub files: BTreeSet<String>,
    /// Lines added.
    #[serde(default)]
    pub added: u64,
    /// Lines removed.
    #[serde(default)]
    pub removed: u64,
    /// Commands run on the main loop.
    #[serde(default)]
    pub commands: u32,
    /// Claude's time on the main loop, ms.
    #[serde(default)]
    pub claude_ms: u64,
}

/// A day's lists: which tasks and times the numbers were (kept the retention days).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Detail {
    /// Tasks done for the first time.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub done: Vec<Event>,
    /// Merges.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub merges: Vec<Event>,
    /// Releases.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub releases: Vec<Event>,
    /// Automatic allows.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub auto: Vec<Event>,
    /// Cards answered on a phone.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub phone: Vec<Event>,
    /// Task id → its work.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub tasks: BTreeMap<String, TaskWork>,
    /// Automatic allows past [`MAX_DAY_LISTED`]: counted, not listed.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub auto_more: u32,
    /// Phone answers past [`MAX_DAY_LISTED`]: counted, not listed.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub phone_more: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl Detail {
    /// Nothing listed.
    pub fn is_empty(&self) -> bool {
        self.done.is_empty()
            && self.merges.is_empty()
            && self.releases.is_empty()
            && self.auto.is_empty()
            && self.phone.is_empty()
            && self.tasks.is_empty()
            && self.auto_more == 0
            && self.phone_more == 0
    }
}

/// What one local day had.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Day {
    /// Projects worked in (kept the retention days).
    #[serde(default)]
    pub projects: BTreeSet<String>,
    /// Windows that ran (kept the retention days).
    #[serde(default)]
    pub windows: BTreeSet<String>,
    /// New commits seen on task branches.
    #[serde(default)]
    pub commits: u32,
    /// Branches seen merged.
    #[serde(default)]
    pub merges: u32,
    /// Releases that took tasks along.
    #[serde(default)]
    pub releases: u32,
    /// Some project had a release check that day.
    #[serde(default)]
    pub release_check: bool,
    /// Something was done that day (stays when the windows are forgotten).
    #[serde(default)]
    pub active: bool,
    /// Tasks merged or released for the first time.
    #[serde(default)]
    pub done: u32,
    /// Files changed: each task's different files, added up.
    #[serde(default)]
    pub files: u32,
    /// Lines added by new commits on task branches.
    #[serde(default)]
    pub lines_added: u64,
    /// Lines removed by them.
    #[serde(default)]
    pub lines_removed: u64,
    /// Commands run on the main loop.
    #[serde(default)]
    pub commands: u32,
    /// Claude's time on the main loop, ms.
    #[serde(default)]
    pub claude_ms: u64,
    /// Automatic allows.
    #[serde(default)]
    pub auto: u32,
    /// Cards answered on a phone.
    #[serde(default)]
    pub phone: u32,
    /// The lists (kept the retention days).
    #[serde(default, skip_serializing_if = "Detail::is_empty")]
    pub detail: Detail,
}

impl Day {
    fn any(&self) -> bool {
        self.active || !self.windows.is_empty() || self.commits > 0 || self.merges > 0
    }

    fn work(&mut self, task: &str, name: &str, project: &str) -> &mut TaskWork {
        let w = self.detail.tasks.entry(task.to_string()).or_default();
        w.name = name.into();
        w.project = project.into();
        w
    }
}

/// The records.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Record {
    /// Oldest first.
    #[serde(default)]
    pub log: Vec<LogItem>,
    /// Local day (`YYYY-MM-DD`) → what it had; numbers for good, lists the retention days.
    #[serde(default)]
    pub days: BTreeMap<String, Day>,
    /// The day the phones were last sent `daily.recap` on its first record.
    #[serde(default)]
    pub recap_sent: String,
    /// The first day the newer numbers were counted (done, files, lines, commands, Claude's time,
    /// automatic allows, phone answers): days before it lack them.
    #[serde(default)]
    pub counting_since: String,
    /// The first day whose lists are whole: earlier ones were forgotten by the retention days.
    #[serde(default)]
    pub detail_since: String,
    /// Tasks already counted done (a task is done once, the day it is first merged or released).
    #[serde(default)]
    pub done_ids: BTreeSet<String>,
    /// Task → its branch's last commit counted for files and lines.
    #[serde(default)]
    pub tips: BTreeMap<String, String>,
    /// Commit → the task it was first counted for and the day, the retention days: a
    /// commit another task's branch brings in (a worktree moved onto that branch, a merge of it)
    /// is not counted again, and that task is not done when they reach the main branch.
    #[serde(default)]
    pub commits: BTreeMap<String, Owner>,
}

/// Which task a commit was counted for, and the day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Owner {
    /// The task.
    pub task: String,
    /// The local day (`YYYY-MM-DD`) it was counted.
    pub day: String,
}

fn day_no(day: &str) -> Option<i64> {
    let ms = pocketpane_ledger::parse_iso(&format!("{day}T00:00:00Z"))?;
    Some(ms as i64 / 86_400_000)
}

fn day_name(n: i64) -> String {
    iso((n * 86_400_000) as Ms)[..10].to_string()
}

/// One period's numbers being added up.
#[derive(Default)]
struct Sum {
    done: u64,
    merges: u64,
    releases: u64,
    files: u64,
    added: u64,
    removed: u64,
    commands: u64,
    claude_ms: u64,
    auto: u64,
    phone: u64,
}

fn listed(mut v: Vec<Value>, key: &str, more: &mut Map<String, Value>) -> Value {
    if v.len() > MAX_LISTED {
        more.insert(key.into(), json!(v.len() - MAX_LISTED));
        v.truncate(MAX_LISTED);
    }
    Value::Array(v)
}

/// Whole minutes, rounded.
fn minutes(ms: u64) -> u64 {
    (ms + 30_000) / 60_000
}

fn newest(mut v: Vec<&Event>, text: bool) -> Vec<Value> {
    v.sort_by_key(|e| std::cmp::Reverse(e.at));
    v.into_iter().map(|e| e.out(text)).collect()
}

fn biggest(mut v: Vec<(u64, Value)>) -> Vec<Value> {
    v.sort_by_key(|a| std::cmp::Reverse(a.0));
    v.into_iter().map(|(_, x)| x).collect()
}

impl Record {
    /// Records one thing done.
    pub fn add(&mut self, item: LogItem) {
        self.log.push(item);
    }

    /// The record just added.
    pub fn last_mut(&mut self) -> Option<&mut LogItem> {
        self.log.last_mut()
    }

    /// Forgets records older than `days`, and the days' lists (and windows, projects) older than
    /// that; the days' numbers stay for good. `days` 0 forgets everything ("don't record").
    pub fn prune(&mut self, now: Ms, days: u32, today: &str) {
        if days == 0 {
            self.clear();
            return;
        }
        let keep = Ms::from(days) * 86_400_000;
        self.log.retain(|i| i.at + keep > now);
        let Some(t) = day_no(today) else { return };
        let mut since = self.detail_since.clone();
        for (d, day) in self.days.iter_mut() {
            let Some(n) = day_no(d) else { continue };
            if t - n < i64::from(days) {
                continue;
            }
            if !day.windows.is_empty() || !day.detail.is_empty() {
                day.active |= day.any();
                day.windows.clear();
                day.projects.clear();
                day.detail = Detail::default();
            }
            let next = day_name(n + 1);
            if next > since {
                since = next;
            }
        }
        self.detail_since = since;
        let oldest = day_name(t - i64::from(days) + 1);
        self.commits.retain(|_, o| o.day >= oldest);
    }

    /// Forgets every record (Settings › Work log › Clear all).
    pub fn clear(&mut self) {
        self.log.clear();
        self.days.clear();
        self.done_ids.clear();
        self.detail_since.clear();
        self.commits.clear();
    }

    /// The task another task's commit is: counted for that one first.
    pub fn other_owner(&self, commit: &str, task: &str) -> Option<&str> {
        self.commits
            .get(commit)
            .map(|o| o.task.as_str())
            .filter(|t| *t != task)
    }

    /// The rows of a task's new commits that are its own: a commit already counted for another
    /// task is left out; the rest are noted as this task's.
    pub fn own_rows(
        &mut self,
        today: &str,
        task: &str,
        commits: Vec<(String, crate::gitstate::Rows)>,
    ) -> crate::gitstate::Rows {
        let mut out = Vec::new();
        for (sha, rows) in commits {
            if self.other_owner(&sha, task).is_some() {
                continue;
            }
            self.commits.entry(sha).or_insert_with(|| Owner {
                task: task.into(),
                day: today.into(),
            });
            out.extend(rows);
        }
        out
    }

    /// The day has records (a window, a commit, a merge, anything counted).
    pub fn has(&self, day: &str) -> bool {
        self.days.get(day).is_some_and(Day::any)
    }

    /// The day's entry.
    pub fn day(&mut self, day: &str) -> &mut Day {
        self.days.entry(day.to_string()).or_default()
    }

    /// Notes the first day the newer numbers count (this version first counting).
    pub fn start_counting(&mut self, today: &str) {
        if self.counting_since.is_empty() {
            self.counting_since = today.into();
        }
    }

    /// The day's entry, something being counted on it.
    fn work_day(&mut self, today: &str) -> &mut Day {
        self.start_counting(today);
        let d = self.day(today);
        d.active = true;
        d
    }

    /// A task merged (`merged`) and/or released (`released`): the merge, the release, and the
    /// task done if it is its first time.
    pub fn task_done(&mut self, today: &str, ev: Event, merged: bool, released: bool) {
        if !merged && !released {
            return;
        }
        let first = self.done_ids.insert(ev.task.clone());
        let d = self.work_day(today);
        if merged {
            d.merges += 1;
            d.detail.merges.push(ev.clone());
        }
        if released {
            d.releases += 1;
            d.detail.releases.push(ev.clone());
        }
        if first {
            d.done += 1;
            d.detail.done.push(ev);
        }
    }

    /// Files a task's new commits changed, `(path, added, removed)`: each file counted once a day
    /// for each task, its lines every time.
    pub fn task_files(
        &mut self,
        today: &str,
        task: &str,
        name: &str,
        project: &str,
        rows: &[(String, u64, u64)],
    ) {
        if rows.is_empty() {
            return;
        }
        let d = self.work_day(today);
        let (mut new, mut added, mut removed) = (0u32, 0u64, 0u64);
        let w = d.work(task, name, project);
        for (path, a, r) in rows {
            if w.files.insert(path.clone()) {
                new += 1;
            }
            w.added += a;
            w.removed += r;
            added += a;
            removed += r;
        }
        d.files += new;
        d.lines_added += added;
        d.lines_removed += removed;
    }

    /// A command run on a task's main loop.
    pub fn task_command(&mut self, today: &str, task: &str, name: &str, project: &str) {
        let d = self.work_day(today);
        d.commands += 1;
        d.work(task, name, project).commands += 1;
    }

    /// A turn of Claude's on a task's main loop that took `ms`.
    pub fn task_turn(&mut self, today: &str, task: &str, name: &str, project: &str, ms: u64) {
        if ms == 0 {
            return;
        }
        let d = self.work_day(today);
        d.claude_ms += ms;
        d.work(task, name, project).claude_ms += ms;
    }

    /// An automatic allow.
    pub fn auto_allowed(&mut self, today: &str, ev: Event) {
        let d = self.work_day(today);
        d.auto += 1;
        if d.detail.auto.len() < MAX_DAY_LISTED {
            d.detail.auto.push(ev);
        } else {
            d.detail.auto_more += 1;
        }
    }

    /// A card answered on a phone.
    pub fn phone_answered(&mut self, today: &str, ev: Event) {
        let d = self.work_day(today);
        d.phone += 1;
        if d.detail.phone.len() < MAX_DAY_LISTED {
            d.detail.phone.push(ev);
        } else {
            d.detail.phone_more += 1;
        }
    }

    /// `log`: the newest first.
    pub fn items(&self) -> Vec<Value> {
        self.items_of(None, None)
    }

    /// The same of one kind alone, as many of those; what the clone did in `lang`, or as it was
    /// written.
    pub fn items_of(
        &self,
        only: Option<&str>,
        lang: Option<crate::clone::words::Lang>,
    ) -> Vec<Value> {
        self.log
            .iter()
            .rev()
            .filter(|i| only.is_none_or(|k| i.kind == k))
            .take(MAX_SENT)
            .map(|i| {
                let mut v = serde_json::to_value(i).expect("json");
                v["at"] = json!(iso(i.at));
                if let Some(o) = v.as_object_mut() {
                    o.remove("say");
                }
                let said = lang
                    .zip(i.say.as_ref())
                    .and_then(|(l, s)| crate::clone::words::said(l, s));
                if let Some(t) = said {
                    v["text"] = json!(t);
                }
                v
            })
            .collect()
    }

    /// One period's `{ from, to, stats, lists }`: the days' numbers added up, each task's files
    /// counted once over the days whose lists are kept, and the usage.
    fn period(&self, from: &str, to: &str, today: &str, usage: &Span) -> Map<String, Value> {
        let mut s = Sum::default();
        let mut work: BTreeMap<&str, TaskWork> = BTreeMap::new();
        let mut files_of: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
        let (mut done, mut merges, mut releases, mut auto, mut phone) =
            (vec![], vec![], vec![], vec![], vec![]);
        // Allows and answers a day only counted (past its 300).
        let (mut auto_more, mut phone_more) = (0u64, 0u64);
        // A period that ends before it begins holds nothing (a clock set far back gives one: the
        // week's Monday falls before the first day there is). `range` panics on such bounds, and
        // this runs when a window says hello: the whole core went down with it (2026-12-04).
        let days = (from <= to).then(|| self.days.range(from.to_string()..=to.to_string()));
        for (_, d) in days.into_iter().flatten() {
            s.done += u64::from(d.done);
            s.merges += u64::from(d.merges);
            s.releases += u64::from(d.releases);
            s.added += d.lines_added;
            s.removed += d.lines_removed;
            s.commands += u64::from(d.commands);
            s.claude_ms += d.claude_ms;
            s.auto += u64::from(d.auto);
            s.phone += u64::from(d.phone);
            // A day whose lists are gone: its own count; else each task's files once over the days.
            if d.detail.tasks.is_empty() {
                s.files += u64::from(d.files);
            }
            for (id, w) in &d.detail.tasks {
                let e = work.entry(id.as_str()).or_default();
                e.name.clone_from(&w.name);
                e.project.clone_from(&w.project);
                e.added += w.added;
                e.removed += w.removed;
                e.commands += w.commands;
                e.claude_ms += w.claude_ms;
                files_of
                    .entry(id.as_str())
                    .or_default()
                    .extend(w.files.iter().map(String::as_str));
            }
            done.extend(d.detail.done.iter());
            merges.extend(d.detail.merges.iter());
            releases.extend(d.detail.releases.iter());
            auto.extend(d.detail.auto.iter());
            phone.extend(d.detail.phone.iter());
            auto_more += u64::from(d.detail.auto_more);
            phone_more += u64::from(d.detail.phone_more);
        }
        s.files += files_of.values().map(|f| f.len() as u64).sum::<u64>();
        let mut stats = json!({
            "done": s.done, "merges": s.merges, "releases": s.releases, "files": s.files,
            "lines_added": s.added, "lines_removed": s.removed, "commands": s.commands,
            "claude_min": minutes(s.claude_ms), "auto": s.auto, "phone": s.phone,
            "tokens": usage.tokens,
        });
        if let Some(u) = usage.usd {
            stats["usd"] = json!(u);
        }
        let row = |id: &str, w: &TaskWork| json!({ "task_ref": id, "name": w.name, "project": w.project });
        let files: Vec<(u64, Value)> = work
            .iter()
            .filter_map(|(id, w)| {
                let n = files_of.get(id).map_or(0, BTreeSet::len);
                (n > 0 || w.added + w.removed > 0).then(|| {
                    let mut v = row(id, w);
                    v["files"] = json!(n);
                    v["added"] = json!(w.added);
                    v["removed"] = json!(w.removed);
                    (w.added + w.removed, v)
                })
            })
            .collect();
        let commands: Vec<(u64, Value)> = work
            .iter()
            .filter(|(_, w)| w.commands > 0)
            .map(|(id, w)| {
                let mut v = row(id, w);
                v["n"] = json!(w.commands);
                (u64::from(w.commands), v)
            })
            .collect();
        let claude: Vec<(u64, Value)> = work
            .iter()
            .filter(|(_, w)| w.claude_ms > 0)
            .map(|(id, w)| {
                let mut v = row(id, w);
                v["min"] = json!(minutes(w.claude_ms));
                (w.claude_ms, v)
            })
            .collect();
        let usage_rows: Vec<Value> = usage
            .tasks
            .iter()
            .map(|t| {
                let mut v = json!({ "task_ref": t.task, "name": t.name, "project": t.project, "tokens": t.tokens });
                if let Some(u) = t.usd {
                    v["usd"] = json!(u);
                }
                v
            })
            .collect();
        let mut more = Map::new();
        let mut lists = Map::new();
        for (k, v) in [
            ("done", newest(done, false)),
            ("merges", newest(merges, false)),
            ("releases", newest(releases, false)),
            ("files", biggest(files)),
            ("commands", biggest(commands)),
            ("claude", biggest(claude)),
            ("auto", newest(auto, true)),
            ("phone", newest(phone, true)),
            ("usage", usage_rows),
        ] {
            lists.insert(k.into(), listed(v, k, &mut more));
        }
        for (k, n) in [("auto", auto_more), ("phone", phone_more)] {
            if n > 0 {
                let was = more.get(k).and_then(Value::as_u64).unwrap_or(0);
                more.insert(k.into(), json!(was + n));
            }
        }
        if !more.is_empty() {
            lists.insert("more".into(), Value::Object(more));
        }
        let mut m = Map::new();
        m.insert("from".into(), json!(from));
        m.insert("to".into(), json!(to));
        m.insert("stats".into(), stats);
        m.insert("lists".into(), Value::Object(lists));
        // Nothing counted by this version yet: it counts from today.
        let since = if self.counting_since.is_empty() {
            today
        } else {
            self.counting_since.as_str()
        };
        if from < since {
            m.insert("counting_since".into(), json!(since));
        }
        m
    }

    /// `daily.recap` for `today`: the latest earlier day with records within 7 days (`day`, its old
    /// `stats`, the empty days in between, the tasks done as `items`) — with none, the latest day
    /// with records however old, no empty days (for older phones) — and `periods`: that day within
    /// 7 only, the last 7 days with today, everything since the first day with records or usage.
    /// `retention` is the days the lists are kept; `first_usage` the first day with usage; `usage`
    /// gives the usage of a span of days. `None` when none of them has anything.
    pub fn recap(
        &self,
        today: &str,
        retention: u32,
        first_usage: Option<String>,
        usage: &dyn Fn(&str, &str) -> Span,
    ) -> Option<Map<String, Value>> {
        let t = day_no(today)?;
        let last = self
            .days
            .iter()
            .rev()
            .filter(|(k, v)| k.as_str() < today && v.any())
            .find(|(k, _)| day_no(k).is_some_and(|n| t - n <= RECAP_DAYS));
        let first_record = self
            .days
            .iter()
            .find(|(_, v)| v.any())
            .map(|(k, _)| k.clone());
        let from_all = match (first_record, first_usage) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
        .filter(|f| f.as_str() <= today);
        let mut periods = Map::new();
        let mut m = Map::new();
        // The old fields (older phones read only them): that day; with none in the 7 days, the
        // latest day with records however long ago (before today, else today), no empty days. Newer
        // phones read `periods` only.
        let old = last.or_else(|| {
            let mut had = self.days.iter().rev().filter(|(_, v)| v.any());
            let before = had.clone().find(|(k, _)| k.as_str() < today);
            before.or_else(|| had.find(|(k, _)| k.as_str() == today))
        });
        let mut items: Vec<Value> = vec![];
        if let Some((day, d)) = old {
            let n = day_no(day)?;
            let gap: Vec<String> = if last.is_some() {
                ((n + 1)..t)
                    .map(day_name)
                    .filter(|g| !self.days.get(g).is_some_and(Day::any))
                    .collect()
            } else {
                vec![]
            };
            let mut stats = json!({ "projects": d.projects.len(), "windows": d.windows.len(), "commits": d.commits });
            if d.release_check {
                stats["releases"] = json!(d.releases);
            } else {
                stats["merges"] = json!(d.merges);
            }
            let p = self.period(day, day, today, &usage(day, day));
            // The old `items`: the tasks done that day, made by the program.
            items = p["lists"]["done"]
                .as_array()
                .map(|v| {
                    v.iter()
                        .map(|e| json!({ "name": e["name"], "project": e["project"], "done": true, "task_ref": e["task_ref"] }))
                        .collect()
                })
                .unwrap_or_default();
            if last.is_some() {
                periods.insert("day".into(), Value::Object(p));
            }
            m.insert("day".into(), json!(day));
            m.insert("gap_days".into(), json!(gap));
            m.insert("stats".into(), stats);
        }
        let any = |p: &Map<String, Value>| {
            p["stats"]
                .as_object()
                .is_some_and(|s| s.values().any(|v| v.as_f64().is_some_and(|x| x > 0.0)))
        };
        let week_from = day_name(t - 6);
        let week = self.period(&week_from, today, today, &usage(&week_from, today));
        let mut all = from_all
            .as_deref()
            .map(|f| self.period(f, today, today, &usage(f, today)));
        if let (Some(a), Some(f)) = (all.as_mut(), from_all.as_deref()) {
            let window = day_name(t - i64::from(retention.max(1)) + 1);
            let detail_from = [f, self.detail_since.as_str(), window.as_str()]
                .into_iter()
                .max()
                .unwrap_or(f)
                .to_string();
            a.insert("detail_from".into(), json!(detail_from));
        }
        let all_any = all.as_ref().is_some_and(any);
        if periods.is_empty() && !any(&week) && !all_any {
            return None;
        }
        periods.insert("week".into(), Value::Object(week));
        if let Some(a) = all {
            periods.insert("all".into(), Value::Object(a));
        }
        m.insert("items".into(), Value::Array(items));
        m.insert("periods".into(), Value::Object(periods));
        Some(m)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::SpanTask;

    fn ms(day: &str) -> Ms {
        pocketpane_ledger::parse_iso(&format!("{day}T10:00:00Z")).unwrap()
    }

    fn none(_: &str, _: &str) -> Span {
        Span::default()
    }

    fn ev(task: &str, at: Ms) -> Event {
        Event::new(task, &format!("Task {task}"), "proj", at)
    }

    /// The three periods: `day` the last day worked before today within 7, `week` today and the 6
    /// before, `all` since the first day; files once for each task over the days, lines and the
    /// rest added up.
    #[test]
    fn three_periods_add_up_the_days() {
        let mut r = Record::default();
        let rows = |p: &[&str]| -> Vec<(String, u64, u64)> {
            p.iter().map(|x| (x.to_string(), 2, 1)).collect()
        };
        // 11-20: long ago; 11-28 and 11-30 this week; today 12-01.
        r.task_files("2026-11-20", "t1", "a", "proj", &rows(&["x.rs"]));
        r.task_command("2026-11-20", "t1", "a", "proj");
        r.task_files("2026-11-28", "t2", "b", "proj", &rows(&["y.rs", "z.rs"]));
        r.task_turn("2026-11-28", "t2", "b", "proj", 30 * 60_000);
        r.task_files("2026-11-30", "t2", "b", "proj", &rows(&["y.rs", "w.rs"]));
        r.task_done("2026-11-30", ev("t2", ms("2026-11-30")), true, false);
        r.auto_allowed(
            "2026-11-30",
            ev("t2", ms("2026-11-30")).with_text("git status"),
        );
        r.phone_answered("2026-12-01", ev("t2", ms("2026-12-01")).with_text("allow"));
        let usage = |from: &str, to: &str| Span {
            tokens: if from <= "2026-11-30" && to >= "2026-11-30" {
                1000
            } else {
                0
            },
            usd: (from <= "2026-11-30" && to >= "2026-11-30").then_some(1.25),
            tasks: vec![SpanTask {
                task: "t2".into(),
                name: "b".into(),
                project: "proj".into(),
                tokens: 1000,
                usd: Some(1.25),
            }],
        };
        let m = r.recap("2026-12-01", 30, None, &usage).expect("a recap");
        if std::env::var_os("RECAP_EXAMPLE").is_some() {
            eprintln!("{}", serde_json::to_string_pretty(&m).unwrap());
        }
        let p = &m["periods"];
        assert_eq!(m["day"], "2026-11-30");
        assert_eq!(p["day"]["from"], "2026-11-30");
        assert_eq!(p["day"]["to"], "2026-11-30");
        assert_eq!(
            p["day"]["stats"],
            json!({"done": 1, "merges": 1, "releases": 0, "files": 2, "lines_added": 4, "lines_removed": 2, "commands": 0, "claude_min": 0, "auto": 1, "phone": 0, "tokens": 1000, "usd": 1.25})
        );
        // The week: t2's y.rs once over two days (y, z, w), 11-20 not in it.
        assert_eq!(
            (p["week"]["from"].as_str(), p["week"]["to"].as_str()),
            (Some("2026-11-25"), Some("2026-12-01"))
        );
        let w = &p["week"]["stats"];
        assert_eq!(
            (
                w["files"].as_u64(),
                w["lines_added"].as_u64(),
                w["claude_min"].as_u64(),
                w["phone"].as_u64(),
                w["commands"].as_u64()
            ),
            (Some(3), Some(8), Some(30), Some(1), Some(0)),
            "{w}"
        );
        assert_eq!(
            p["week"]["lists"]["files"][0],
            json!({"task_ref": "t2", "name": "b", "project": "proj", "files": 3, "added": 8, "removed": 4})
        );
        assert_eq!(p["week"]["lists"]["phone"][0]["text"], "allow");
        assert_eq!(
            p["week"]["lists"]["usage"][0],
            json!({"task_ref": "t2", "name": "b", "project": "proj", "tokens": 1000, "usd": 1.25})
        );
        // Since the first day: everything, t1's file too.
        let a = &p["all"];
        assert_eq!(a["from"], "2026-11-20");
        assert_eq!(
            (
                a["stats"]["files"].as_u64(),
                a["stats"]["commands"].as_u64()
            ),
            (Some(4), Some(1))
        );
        assert_eq!(a["detail_from"], "2026-11-20");
        assert!(
            a.get("counting_since").is_none(),
            "counted from the first day"
        );
        // The old items: the tasks done that day.
        assert_eq!(
            m["items"],
            json!([{"name": "Task t2", "project": "proj", "done": true, "task_ref": "t2"}])
        );
    }

    /// Kept for good: a day's numbers past 30 days; its lists only the retention days.
    #[test]
    fn numbers_stay_lists_go_with_the_retention_days() {
        let mut r = Record::default();
        r.task_files("2026-10-01", "t1", "a", "proj", &[("x.rs".into(), 5, 0)]);
        r.task_command("2026-10-01", "t1", "a", "proj");
        r.task_command("2026-11-30", "t1", "a", "proj");
        r.prune(ms("2026-12-01"), 30, "2026-12-01");
        let d = &r.days["2026-10-01"];
        assert_eq!(
            (d.files, d.lines_added, d.commands),
            (1, 5, 1),
            "the numbers stay"
        );
        assert!(d.detail.is_empty(), "the lists go");
        assert!(
            !r.days["2026-11-30"].detail.is_empty(),
            "within 30 days: kept"
        );
        assert_eq!(r.detail_since, "2026-10-02");
        let m = r.recap("2026-12-01", 30, None, &none).unwrap();
        let a = &m["periods"]["all"];
        assert_eq!(
            (
                a["stats"]["files"].as_u64(),
                a["stats"]["lines_added"].as_u64(),
                a["stats"]["commands"].as_u64()
            ),
            (Some(1), Some(5), Some(2))
        );
        assert_eq!(
            a["lists"]["commands"][0]["n"], 1,
            "only the kept day listed"
        );
        assert!(a["lists"]["files"].as_array().unwrap().is_empty());
        assert_eq!(a["detail_from"], "2026-11-02", "the retention window");
        // 7 days kept: lists from 11-25 on.
        r.prune(ms("2026-12-01"), 7, "2026-12-01");
        let m = r.recap("2026-12-01", 7, None, &none).unwrap();
        assert_eq!(m["periods"]["all"]["detail_from"], "2026-11-25");
        assert_eq!(m["periods"]["all"]["stats"]["commands"], 2);
    }

    /// A store written before these numbers were kept reads: the new numbers are 0, the days before the
    /// first counted day say `counting_since`.
    #[test]
    fn an_older_store_reads() {
        let old = r#"{"log":[],"days":{"2026-11-29":{"projects":["p"],"windows":["s1","s2"],"commits":3,"merges":1,"releases":0,"release_check":false}},"recap_sent":"2026-11-29"}"#;
        let mut r: Record = serde_json::from_str(old).expect("reads");
        assert_eq!(r.days["2026-11-29"].commits, 3);
        assert_eq!(r.days["2026-11-29"].commands, 0);
        r.start_counting("2026-12-01");
        let m = r.recap("2026-12-01", 30, None, &none).unwrap();
        assert_eq!(m["day"], "2026-11-29");
        assert_eq!(
            m["stats"],
            json!({"projects": 1, "windows": 2, "commits": 3, "merges": 1}),
            "the old stats as before"
        );
        assert_eq!(m["periods"]["day"]["counting_since"], "2026-12-01");
        assert_eq!(m["periods"]["week"]["counting_since"], "2026-12-01");
        assert_eq!(m["periods"]["day"]["stats"]["merges"], 1);
        // Written again and read back the same.
        let again: Record = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
        assert_eq!(again, r);
    }

    /// Nothing anywhere: no recap. Only today: a recap without `periods.day`; the old fields say
    /// today (older phones need `day`; they show nothing for today).
    #[test]
    fn no_recap_without_anything() {
        let mut r = Record::default();
        assert!(r.recap("2026-12-01", 30, None, &none).is_none());
        r.task_command("2026-12-01", "t1", "a", "proj");
        let m = r.recap("2026-12-01", 30, None, &none).unwrap();
        assert!(m["periods"].get("day").is_none());
        assert_eq!(m["day"], "2026-12-01");
        assert_eq!(m["gap_days"], json!([]));
        assert_eq!(m["periods"]["week"]["stats"]["commands"], 1);
        assert_eq!(m["items"], json!([]));
    }

    /// No day worked in the 7 before today: the old fields still go, for the latest day with
    /// records however long ago, no empty days, its old numbers; `periods` has no `day`.
    #[test]
    fn the_old_fields_go_for_an_older_day_too() {
        let mut r = Record::default();
        let d = r.day("2026-11-10");
        d.windows.insert("s1".into());
        d.projects.insert("p".into());
        d.commits = 2;
        d.merges = 1;
        r.task_done("2026-11-10", ev("t1", ms("2026-11-10")), true, false);
        r.task_command("2026-11-02", "t1", "a", "proj");
        let m = r.recap("2026-12-01", 30, None, &none).expect("a recap");
        if std::env::var_os("RECAP_EXAMPLE").is_some() {
            eprintln!("{}", serde_json::to_string_pretty(&m).unwrap());
        }
        assert_eq!(m["day"], "2026-11-10", "the latest day with records");
        assert_eq!(m["gap_days"], json!([]));
        assert_eq!(
            m["stats"],
            json!({"projects": 1, "windows": 1, "commits": 2, "merges": 2})
        );
        assert_eq!(m["items"][0]["task_ref"], "t1");
        assert!(m["periods"].get("day").is_none(), "{m:?}");
        assert!(m["periods"].get("week").is_some() && m["periods"].get("all").is_some());
    }

    /// A day's lists keep at most 300 automatic allows and 300 phone answers; the rest are counted,
    /// and said in `more`.
    #[test]
    fn a_days_lists_are_capped() {
        let mut r = Record::default();
        for i in 0..(MAX_DAY_LISTED as u64 + 5) {
            r.auto_allowed("2026-11-30", ev("t1", ms("2026-11-30") + i));
            r.phone_answered("2026-11-30", ev("t1", ms("2026-11-30") + i));
        }
        let d = &r.days["2026-11-30"];
        assert_eq!((d.auto, d.phone), (305, 305));
        assert_eq!(
            (d.detail.auto.len(), d.detail.phone.len()),
            (MAX_DAY_LISTED, MAX_DAY_LISTED)
        );
        let m = r.recap("2026-12-01", 30, None, &none).unwrap();
        let p = &m["periods"]["day"];
        assert_eq!(p["stats"]["auto"], 305);
        assert_eq!(p["lists"]["auto"].as_array().unwrap().len(), MAX_LISTED);
        assert_eq!(p["lists"]["more"], json!({"auto": 205, "phone": 205}));
        // Read back the same.
        let again: Record = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
        assert_eq!(again, r);
    }

    /// At most 100 of a list, newest first; the rest counted in `more`.
    #[test]
    fn long_lists_are_cut_with_more() {
        let mut r = Record::default();
        for i in 0..130 {
            r.auto_allowed(
                "2026-11-30",
                ev("t1", ms("2026-11-30") + i).with_text(&format!("ls {i}")),
            );
        }
        let m = r.recap("2026-12-01", 30, None, &none).unwrap();
        let l = &m["periods"]["day"]["lists"];
        assert_eq!(l["auto"].as_array().unwrap().len(), MAX_LISTED);
        assert_eq!(l["auto"][0]["text"], "ls 129");
        assert_eq!(l["more"], json!({"auto": 30}));
        assert_eq!(m["periods"]["day"]["stats"]["auto"], 130);
    }

    /// A task is done once: merged one day and released another, done the first day only.
    #[test]
    fn a_task_is_done_once() {
        let mut r = Record::default();
        r.task_done("2026-11-28", ev("t1", ms("2026-11-28")), true, false);
        r.task_done("2026-11-29", ev("t1", ms("2026-11-29")), false, true);
        let m = r.recap("2026-12-01", 30, None, &none).unwrap();
        let w = &m["periods"]["week"]["stats"];
        assert_eq!(
            (
                w["done"].as_u64(),
                w["merges"].as_u64(),
                w["releases"].as_u64()
            ),
            (Some(1), Some(1), Some(1))
        );
        assert_eq!(
            m["periods"]["day"]["stats"]["done"], 0,
            "the 29th only released it"
        );
    }
}
