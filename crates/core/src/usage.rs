//! Usage on this computer (C17, schema 2): every model request's four token counts (`turn.step`),
//! priced one request at a time with the public price list ([`crate::prices`]) and added up by
//! local day, project, task, model and subagent; the cost Claude Code itself reports per session
//! (`session.measure`, a running total) turned into steps and kept apart, to reconcile against
//! ("Other"); the 5-hour and 7-day limits as percent **left**, and every other kind Claude Code
//! reports passed on as it named it; and one warning per reset when 20% or less of the 5-hour or
//! 7-day limit is left.
//!
//! A model the price list does not have (a new one, before the list on the website is updated) is
//! not priced: its tokens count, its money is left out and its tokens are reported apart
//! (`unpriced_tok`), never as $0.
//!
//! Days are the computer's local days (`tz_minutes`, the offset from UTC). What happened on this
//! computer since CouchShip was installed, and on a Mac with the helper also what Claude Code's own
//! record still has from before: read once, kept apart in `past` as the same day totals, never
//! mixed with what was counted since. The runs since the install that the plugin was not in
//! (`claude -p --safe-mode`) come from the same record a few minutes later ([`Usage::late`]) and
//! count like the plugin's.

use crate::prices;
use pocketpane_protocol::sync::{Quota, QuotaMore, Quotas};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const DAY: i64 = 86_400_000;
/// At or below this percent left the limit is nearly used up.
pub const LOW_PCT: u8 = 20;
/// The most tasks one `usage` lists.
pub const MAX_TASKS: usize = 200;
/// The most other kinds of limit passed on, and the longest name of one: what a page can show.
pub const MAX_MORE: usize = 8;
const MAX_KIND: usize = 64;

/// One model request's tokens.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tokens {
    /// Input (not read from or written to the cache).
    pub input: u64,
    /// Output, thinking included.
    pub output: u64,
    /// Read from the prompt cache.
    pub cache_read: u64,
    /// Written to the prompt cache.
    pub cache_creation: u64,
}

impl Tokens {
    /// All four: the "token" the pages show.
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache_read + self.cache_creation
    }
    fn add(&mut self, o: Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_creation += o.cache_creation;
    }
    fn wire(&self) -> Value {
        json!({ "in": self.input, "out": self.output, "cr": self.cache_read, "cw": self.cache_creation })
    }
}

/// One rate-limit window `session.measure` reports.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RateLimit {
    /// `five_hour`, `seven_day`, a gateway's `spend_limit`, or whatever Claude Code adds later.
    pub kind: String,
    /// Percent used.
    pub percent_used: f64,
    /// When it resets.
    pub resets_at: Option<String>,
}

/// A limit nearly used up, to tell the account service (`POST /v1/push/event`, `quota_low`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Warning {
    /// `quota_low`, or the engine's own `result` / `reminder` (B8).
    pub kind: String,
    /// `5h` or `7d`.
    pub quota: String,
    /// When it resets.
    pub resets_at: String,
    /// "Result ready", "reminder": which task, for the push to say and open.
    pub task: Option<(String, String)>,
}

/// Requests added up under one key.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Agg {
    tok: Tokens,
    /// Input, output, cache reads, cache writes, USD at list price; zeros when not priced.
    usd: [f64; 4],
    /// The same with cache reads and writes at the input price.
    no_cache: f64,
    requests: u64,
    /// The price list had the model.
    priced: bool,
    /// The tokens of the requests the price list had no model for (their money is not in `usd`).
    #[serde(default)]
    unpriced: u64,
}

impl Agg {
    fn add(&mut self, o: &Agg) {
        let unpriced = self.unpriced_tok() + o.unpriced_tok();
        self.tok.add(o.tok);
        for (a, b) in self.usd.iter_mut().zip(o.usd) {
            *a += b;
        }
        self.no_cache += o.no_cache;
        self.requests += o.requests;
        self.priced |= o.priced;
        self.unpriced = unpriced;
    }
    fn usd(&self) -> f64 {
        self.usd.iter().sum()
    }
    /// The tokens not priced. A store written before `unpriced` was kept has none: there a key
    /// that was never priced is unpriced whole (a key is one model's).
    fn unpriced_tok(&self) -> u64 {
        if self.priced {
            self.unpriced
        } else {
            self.unpriced.max(self.tok.total())
        }
    }
}

/// One request from before CouchShip for [`Usage::set_past`].
#[derive(Debug, Clone, PartialEq)]
pub struct PastReq {
    /// When (ms).
    pub at: u64,
    /// Its project.
    pub project: String,
    /// Its task.
    pub task: String,
    /// The model.
    pub model: String,
    /// The helper's id; `None` on the main loop.
    pub agent: Option<String>,
    /// Its tokens.
    pub tokens: Tokens,
}

/// One request priced with the list, or its tokens kept as not priced.
fn priced(model: &str, subagent: bool, t: Tokens) -> Agg {
    let mut a = Agg {
        tok: t,
        requests: 1,
        ..Agg::default()
    };
    if let Some(p) = prices::price_of(model) {
        let c = prices::cost(
            p,
            subagent,
            t.input,
            t.output,
            t.cache_read,
            t.cache_creation,
        );
        a.usd = c.by_kind;
        a.no_cache = c.no_cache;
        a.priced = true;
    } else {
        a.unpriced = t.total();
    }
    a
}

/// A task as the pages name it, remembered in case the ledger forgets it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskMeta {
    /// Its name.
    pub name: String,
    /// Its project.
    pub project: String,
    /// Its branch.
    pub branch: Option<String>,
}

/// One request's place: `[day, project, task, model, agent]` ("" = the main loop).
type ReqKey = (String, String, String, String, String);

/// The usage of some days (the recap's "how much used").
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Span {
    /// All tokens.
    pub tokens: u64,
    /// The money at API prices; `None` when nothing was priced and Claude Code reported none.
    pub usd: Option<f64>,
    /// Each task's, most money first.
    pub tasks: Vec<SpanTask>,
}

/// One task's usage in a [`Span`].
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SpanTask {
    /// The task's id.
    pub task: String,
    /// Its name as remembered.
    pub name: String,
    /// Its project as remembered.
    pub project: String,
    /// Its tokens.
    pub tokens: u64,
    /// Its money, as [`Span::usd`].
    pub usd: Option<f64>,
}

/// How the usage from before CouchShip is read now: 2 = every request in Claude Code's record files, compactions
/// and all (`apps/desktop/helper/sessions.mjs` usage). A Mac that read
/// it the old way reads it once more.
pub const PAST_READING: u32 = 2;

/// The usage kept in the core's store.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Usage {
    /// When CouchShip started counting.
    pub installed_at: u64,
    /// Minutes from UTC of the computer's clock.
    pub tz_minutes: i32,
    /// The requests, added up: JSON `[day, project, task, model, agent]` → totals.
    #[serde(default)]
    requests: BTreeMap<String, Agg>,
    /// The requests from before CouchShip, read once from Claude Code's own record
    /// ([`Usage::set_past`]): the same keys and totals as `requests`, only numbers, never words.
    #[serde(default)]
    past: BTreeMap<String, Agg>,
    /// The first of those (ms); `None` when there were none or they were not read.
    #[serde(default)]
    past_from: Option<u64>,
    /// They were read (on a Mac without the helper they never are).
    #[serde(default)]
    past_done: bool,
    /// How they were read ([`PAST_READING`]): read the old way (0: through `getSessionMessages`, which gives only
    /// what came after the last compaction), they are read once more.
    #[serde(default)]
    past_v: u32,
    /// How far the runs the plugin was not in are counted (ms): requests before it are in
    /// `requests` ([`Usage::late`]). `None` until the first reading.
    #[serde(default)]
    late_to: Option<u64>,
    /// Claude Code's own cost: JSON `[day, project, task]` → USD (session.measure steps).
    #[serde(default)]
    official: BTreeMap<String, f64>,
    /// window → its session's cost so far.
    #[serde(default)]
    last_cost: BTreeMap<String, f64>,
    /// task → its name, project and branch when its requests came.
    #[serde(default)]
    tasks: BTreeMap<String, TaskMeta>,
    /// The limits last measured.
    #[serde(default)]
    quota: Quotas,
    /// `5h` / `7d` → the reset already warned about.
    #[serde(default)]
    warned: BTreeMap<String, String>,
    /// The requests by local hour, the last 30 days: JSON `[day, hour]` → totals (the Mac's "today"
    /// bars, added in the same step as `requests`, so the hours of a day add up to the day).
    #[serde(default)]
    hours: BTreeMap<String, Agg>,
    /// Claude Code's own cost by local hour, the last 30 days: JSON `[day, hour]` → USD.
    #[serde(default)]
    official_hours: BTreeMap<String, f64>,
    /// Warn when a limit is at 20% or less (the Mac's switch, on unless turned off).
    #[serde(default = "yes")]
    quota_alert: bool,
    /// The background runs for contacts: JSON
    /// `[day, peer, ask_id]` → totals (`ask_id` "" when a run was for no matter: the clone talking
    /// with someone). Apart from `requests`: they are `claude -p` without a session, never in Claude
    /// Code's own record, so nothing is counted twice; and apart in the page, its own row "Contacts".
    #[serde(default)]
    contacts: BTreeMap<String, Agg>,
    /// session → the requests of the last while counted from its plugin (`false`) or filled in from Claude Code's
    /// record (`true`), each `(fingerprint, when)`: so that the record and the plugin count each request once whichever
    /// comes first (a plugin drops what it cannot tell an absent core).
    #[serde(default)]
    marks: BTreeMap<String, Vec<(u64, u64, bool)>>,
    /// From when the filling is done (ms): the first reading only sets it, the plugin having told what came before it
    /// without marks (a version before this one).
    #[serde(default)]
    fill_from: Option<u64>,
    #[serde(skip)]
    warnings: Vec<Warning>,
}

/// Whether the pages show Claude Code's own figure (its session's running cost) where it is not below ours. Off since
/// Off: every request is now counted from the plugin and, what it could not tell, from Claude Code's
/// record, and that count is what "equivalent API cost" means (every request counted); Claude Code's figure came out 17% above it on one
/// day on one Mac and 7% below on another. Still kept, so it can be shown again.
const OWN_FIGURE: bool = false;

/// Marks older than this before where the filling stands are let go.
const MARKS_KEPT_MS: u64 = 3_600_000;

/// A request's fingerprint: its model and its four token counts, the same in Claude Code's record as in what the
/// plugin hears. FNV-1a: kept in the file, so the same across builds.
fn fingerprint(model: &str, t: &Tokens) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |b: &[u8]| {
        for x in b {
            h ^= u64::from(*x);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    };
    eat(model.as_bytes());
    for n in [t.input, t.output, t.cache_read, t.cache_creation] {
        eat(&[0xff]);
        eat(&n.to_le_bytes());
    }
    h
}

/// One background run for contacts, for [`Usage::contact_run`].
#[derive(Debug, Clone, PartialEq)]
pub struct ContactRun {
    /// When (ms).
    pub at: u64,
    /// The person it was about (`web:{thread}` for a web visitor).
    pub peer: String,
    /// The matter, if it was for one.
    pub ask_id: Option<String>,
    /// The model the API reported.
    pub model: String,
    /// Its tokens.
    pub tokens: Tokens,
}

fn yes() -> bool {
    true
}

/// Hourly totals are kept this many days.
const HOURS_KEPT: i64 = 30;

fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Money on the wire: not rounded to cents (the phone rounds what it shows), at most 8 places, as
/// Claude Code reports it.
fn money(v: f64) -> f64 {
    (v * 100_000_000.0).round() / 100_000_000.0
}

fn label(model: &str) -> String {
    prices::label_of(model)
}

/// What the phone asks for (`usage.request`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ask {
    /// `week` (the last 7 days) or `month` (30); anything else is a week.
    pub range: String,
    /// One task only (the task's usage page).
    pub task_id: Option<String>,
}

#[derive(Default)]
struct Group {
    agg: Agg,
    /// (task, agent) pairs of the subagents in it.
    agents: BTreeSet<(String, String)>,
    main: bool,
    /// model → USD, for a task's models.
    models: BTreeMap<String, f64>,
}

impl Group {
    fn take(&mut self, k: &ReqKey, a: &Agg) {
        self.agg.add(a);
        if k.4.is_empty() {
            self.main = true;
        } else {
            self.agents.insert((k.2.clone(), k.4.clone()));
        }
        *self.models.entry(k.3.clone()).or_default() += a.usd();
    }
    fn usd(&self) -> Option<f64> {
        self.agg.priced.then(|| money(self.agg.usd()))
    }
}

/// Most money first, then most tokens, then by name.
fn by_money(v: &mut [(String, Group)]) {
    v.sort_by(|a, b| {
        b.1.agg
            .priced
            .cmp(&a.1.agg.priced)
            .then(b.1.agg.usd().total_cmp(&a.1.agg.usd()))
            .then(b.1.agg.tok.total().cmp(&a.1.agg.tok.total()))
            .then(a.0.cmp(&b.0))
    });
}

impl Usage {
    /// Counting from `now`, days in the computer's time zone.
    pub fn new(now: u64, tz_minutes: i32) -> Usage {
        Usage {
            installed_at: now,
            tz_minutes,
            quota_alert: true,
            ..Usage::default()
        }
    }

    fn day_no(&self, at: u64) -> i64 {
        (at as i64 + i64::from(self.tz_minutes) * 60_000).div_euclid(DAY)
    }

    fn day_name(n: i64) -> String {
        let (y, m, d) = civil(n);
        format!("{y:04}-{m:02}-{d:02}")
    }

    /// The local hour of `at`, 0 to 23.
    fn hour(&self, at: u64) -> u32 {
        ((at as i64 + i64::from(self.tz_minutes) * 60_000).rem_euclid(DAY) / 3_600_000) as u32
    }

    fn hour_key(&self, at: u64) -> String {
        json!([self.day(at), self.hour(at)]).to_string()
    }

    /// Drops hourly totals older than 30 days.
    fn prune_hours(&mut self, at: u64) {
        let oldest = Self::day_name(self.day_no(at) - HOURS_KEPT + 1);
        let keep =
            |k: &String| serde_json::from_str::<(String, u32)>(k).is_ok_and(|(d, _)| d >= oldest);
        self.hours.retain(|k, _| keep(k));
        self.official_hours.retain(|k, _| keep(k));
    }

    /// The limits last measured, kept over a restart.
    pub fn last_quotas(&self) -> Quotas {
        self.quota.clone()
    }

    /// Whether the 20% warning is on (the Mac's switch).
    pub fn quota_alert(&self) -> bool {
        self.quota_alert
    }

    /// Turns the 20% warning on or off. Off: no notification on the computer, no push to the
    /// phones.
    pub fn set_quota_alert(&mut self, on: bool) {
        self.quota_alert = on;
    }

    /// The local day of `at`, `YYYY-MM-DD`.
    pub fn day(&self, at: u64) -> String {
        Self::day_name(self.day_no(at))
    }

    /// The task's name, project and branch, for the pages (kept when the ledger drops the task).
    pub fn remember_task(&mut self, task: &str, meta: TaskMeta) {
        self.tasks.insert(task.into(), meta);
    }

    /// One model request: its four token counts, priced now with the list (a long Haiku 5.5
    /// prompt pays the higher tier for this request alone). `model` is "" when the plugin got no
    /// model name; `agent` is the subagent's id, `None` on the main loop.
    pub fn request(
        &mut self,
        at: u64,
        project: &str,
        task: &str,
        model: &str,
        agent: Option<&str>,
        t: Tokens,
    ) {
        let a = priced(model, agent.is_some(), t);
        let k = json!([self.day(at), project, task, model, agent.unwrap_or("")]).to_string();
        self.requests.entry(k).or_default().add(&a);
        let h = self.hour_key(at);
        self.hours.entry(h).or_default().add(&a);
        self.prune_hours(at);
    }

    /// One background run for contacts, priced with the list as every other request (the main
    /// loop's cache tier: `-p` is no subagent); returns its money, `None` when the list has not got
    /// the model.
    pub fn contact_run(&mut self, r: &ContactRun) -> Option<f64> {
        let a = priced(&r.model, false, r.tokens);
        let k = json!([self.day(r.at), r.peer, r.ask_id.as_deref().unwrap_or("")]).to_string();
        self.contacts.entry(k).or_default().add(&a);
        a.priced.then(|| a.usd())
    }

    /// The usage page's "Contacts" for the days in `window`: all of it, by person (most money first),
    /// each person by matter (tap to see what was spent on whom and on which matters).
    fn contacts_report(&self, window: &BTreeSet<String>) -> Value {
        let mut total = Agg::default();
        let mut by_peer: BTreeMap<String, (Agg, BTreeMap<String, Agg>)> = BTreeMap::new();
        for (k, a) in &self.contacts {
            let Ok((day, peer, ask)) = serde_json::from_str::<(String, String, String)>(k) else {
                continue;
            };
            if !window.contains(&day) {
                continue;
            }
            total.add(a);
            let p = by_peer.entry(peer).or_default();
            p.0.add(a);
            p.1.entry(ask).or_default().add(a);
        }
        let usd = |a: &Agg| a.priced.then(|| money(a.usd()));
        // As every other row: tokens of models the list has not got said apart, left out when none.
        let with_unpriced = |mut v: Value, a: &Agg| {
            if a.unpriced_tok() > 0 {
                v["unpriced_tok"] = json!(a.unpriced_tok());
            }
            v
        };
        let order = |a: &Agg, b: &Agg| {
            b.usd()
                .total_cmp(&a.usd())
                .then(b.tok.total().cmp(&a.tok.total()))
        };
        let mut peers: Vec<_> = by_peer.into_iter().collect();
        peers.sort_by(|a, b| order(&a.1.0, &b.1.0).then(a.0.cmp(&b.0)));
        let peers_out: Vec<Value> = peers
            .iter()
            .map(|(peer, (a, asks))| {
                let mut asks: Vec<(&String, &Agg)> = asks.iter().collect();
                asks.sort_by(|x, y| order(x.1, y.1).then(x.0.cmp(y.0)));
                let asks_out: Vec<Value> = asks
                    .iter()
                    .map(|(id, a)| {
                        with_unpriced(
                            json!({
                                "ask_id": if id.is_empty() { Value::Null } else { json!(id) },
                                "tok": a.tok.wire(),
                                "usd": usd(a),
                                "runs": a.requests,
                            }),
                            a,
                        )
                    })
                    .collect();
                with_unpriced(
                    json!({
                        "peer": peer,
                        "tok": a.tok.wire(),
                        "usd": usd(a),
                        "runs": a.requests,
                        "asks": asks_out,
                    }),
                    a,
                )
            })
            .collect();
        with_unpriced(
            json!({
                "tok": total.tok.wire(),
                "usd": usd(&total),
                "runs": total.requests,
                "by_peer": peers_out,
            }),
            &total,
        )
    }

    /// A session's cost so far (a running total): the step since the last one counts on `at`'s
    /// day, as Claude Code's own figure.
    ///
    /// The first figure from a window is its session's whole total, which can hold what it spent
    /// before CouchShip was watching (a window already open at the install, or resumed): that one
    /// counts at most what the task's requests since the install came to and Claude Code's figure
    /// has not covered yet (the install day showed about $110 spent before the install). A new
    /// session's first figure is 0 or its first request, so nothing of it is lost.
    pub fn cost(&mut self, at: u64, window: &str, project: &str, task: &str, usd: f64) {
        let step = match self.last_cost.insert(window.into(), usd) {
            Some(last) => usd - last,
            None => usd.min(self.unclaimed(task)),
        };
        if step > 0.0 {
            *self
                .official
                .entry(json!([self.day(at), project, task]).to_string())
                .or_default() += step;
            let h = self.hour_key(at);
            *self.official_hours.entry(h).or_default() += step;
        }
    }

    /// The task's requests at API prices since the install, less Claude Code's figure already
    /// counted for it; never below 0. Only what was counted since: the part from before CouchShip
    /// read from Claude Code's record is not in Claude Code's first figure's reckoning.
    fn unclaimed(&self, task: &str) -> f64 {
        let ours: f64 = self
            .requests
            .iter()
            .filter_map(|(k, a)| serde_json::from_str::<ReqKey>(k).ok().map(|k| (k, a)))
            .filter(|(k, _)| k.2 == task)
            .map(|(_, a)| a.usd())
            .sum();
        let theirs: f64 = self
            .official
            .iter()
            .filter_map(|(k, v)| {
                serde_json::from_str::<(String, String, String)>(k)
                    .ok()
                    .filter(|(_, _, t)| t == task)
                    .map(|_| *v)
            })
            .sum();
        (ours - theirs).max(0.0)
    }

    /// Every request total, those counted since the install and those read from before.
    fn keyed(&self) -> impl Iterator<Item = (ReqKey, &Agg)> {
        self.requests
            .iter()
            .chain(self.past.iter())
            .filter_map(|(k, a)| serde_json::from_str::<ReqKey>(k).ok().map(|k| (k, a)))
    }

    /// The requests from before CouchShip still want reading (a Mac with the helper, once; once more when they
    /// were read the old way).
    pub fn past_wanted(&self) -> bool {
        !self.past_done || self.past_v < PAST_READING
    }

    /// The requests from before CouchShip, read once from Claude Code's own record: each `(when,
    /// project, task, model, helper, tokens)`, priced one request at a time as [`Usage::request`]
    /// does, kept apart from what was counted since. Only those before the install count (the rest
    /// the plugin counted). Replaces what was kept before.
    pub fn set_past(&mut self, reqs: impl IntoIterator<Item = PastReq>) {
        self.put_past(reqs);
        self.past_done = true;
        self.past_v = PAST_READING;
    }

    /// As [`Usage::set_past`], for the most recent tasks read first (2026-12-18: the whole took
    /// almost two minutes on a new install, today's spend showed $0.00 all that time): kept the
    /// same way, still wanting the whole, which replaces it.
    pub fn set_past_early(&mut self, reqs: impl IntoIterator<Item = PastReq>) {
        self.put_past(reqs);
    }

    fn put_past(&mut self, reqs: impl IntoIterator<Item = PastReq>) {
        let mut past: BTreeMap<String, Agg> = BTreeMap::new();
        let mut from: Option<u64> = None;
        for r in reqs.into_iter().filter(|r| r.at < self.installed_at) {
            let a = priced(&r.model, r.agent.is_some(), r.tokens);
            let k = json!([
                self.day(r.at),
                r.project,
                r.task,
                r.model,
                r.agent.unwrap_or_default()
            ])
            .to_string();
            past.entry(k).or_default().add(&a);
            from = Some(from.map_or(r.at, |f| f.min(r.at)));
        }
        self.past = past;
        self.past_from = from;
    }

    /// Whether the plugin reported this session's usage.
    pub fn plugin_counts(&self, session: &str) -> bool {
        self.last_cost.contains_key(session)
    }

    /// One request a window's plugin told: counted, unless the record has filled it in already.
    #[allow(clippy::too_many_arguments)]
    pub fn live_request(
        &mut self,
        session: &str,
        at: u64,
        project: &str,
        task: &str,
        model: &str,
        agent: Option<&str>,
        t: Tokens,
    ) -> bool {
        let fp = fingerprint(model, &t);
        let marks = self.marks.entry(session.into()).or_default();
        if let Some(i) = marks.iter().position(|m| m.0 == fp && m.2) {
            marks.remove(i);
            return false;
        }
        marks.push((fp, at, false));
        self.request(at, project, task, model, agent, t);
        self.prune_marks();
        true
    }

    /// A person's window's requests from Claude Code's record, from where the filling stands up to `to`: those its
    /// plugin told are matched off, the rest (the core was away) counted. Called before [`Usage::late`], which moves
    /// where it stands. Returns how many were counted.
    pub fn fill(
        &mut self,
        session: &str,
        reqs: impl IntoIterator<Item = PastReq>,
        to: u64,
    ) -> usize {
        let Some(since) = self.fill_from else {
            return 0;
        };
        let from = self.late_from().max(since);
        let mut n = 0;
        for r in reqs.into_iter().filter(|r| r.at >= from && r.at < to) {
            let fp = fingerprint(&r.model, &r.tokens);
            let marks = self.marks.entry(session.into()).or_default();
            if let Some(i) = marks.iter().position(|m| m.0 == fp && !m.2) {
                marks.remove(i);
                continue;
            }
            marks.push((fp, r.at, true));
            self.request(
                r.at,
                &r.project,
                &r.task,
                &r.model,
                r.agent.as_deref(),
                r.tokens,
            );
            n += 1;
        }
        self.prune_marks();
        n
    }

    /// After a reading: from the first one on, the filling is done.
    pub fn filled_to(&mut self, to: u64) {
        if self.fill_from.is_none() {
            self.fill_from = Some(to);
        }
    }

    fn prune_marks(&mut self) {
        let keep = self.late_from().saturating_sub(MARKS_KEPT_MS);
        self.marks.retain(|_, v| {
            v.retain(|m| m.1 >= keep);
            !v.is_empty()
        });
    }

    /// From when the runs the plugin was not in are still to be counted.
    pub fn late_from(&self) -> u64 {
        self.late_to.unwrap_or(0).max(self.installed_at)
    }

    /// The requests since the install of runs the plugin was not in, read from Claude Code's own
    /// record: those from [`Usage::late_from`] up to `to`, so each counts once however often it is
    /// read. They go where the plugin's go. There is no figure of Claude Code's own for them, so the
    /// list price stands in for it: else a day's total, which is Claude Code's figure when it has
    /// one, would leave them out.
    pub fn late(&mut self, reqs: impl IntoIterator<Item = PastReq>, to: u64) {
        let from = self.late_from();
        for r in reqs.into_iter().filter(|r| r.at >= from && r.at < to) {
            self.request(
                r.at,
                &r.project,
                &r.task,
                &r.model,
                r.agent.as_deref(),
                r.tokens,
            );
            let a = priced(&r.model, r.agent.is_some(), r.tokens);
            if a.priced {
                let k = json!([self.day(r.at), r.project, r.task]).to_string();
                *self.official.entry(k).or_default() += a.usd();
                let h = self.hour_key(r.at);
                *self.official_hours.entry(h).or_default() += a.usd();
            }
        }
        self.late_to = Some(to.max(from));
    }

    /// The first day counted: the install day, or the first day read from before it.
    pub fn counted_from(&self) -> u64 {
        self.past_from
            .map_or(self.installed_at, |f| f.min(self.installed_at))
    }

    /// Today's tokens (the Pane's "today on this computer").
    pub fn day_total(&self, at: u64) -> u64 {
        let today = self.day(at);
        self.keyed()
            .filter(|(k, _)| k.0 == today)
            .map(|(_, a)| a.tok.total())
            .sum()
    }

    /// Today's requests, beside [`Usage::day_total`].
    pub fn day_requests(&self, at: u64) -> u64 {
        let today = self.day(at);
        self.keyed()
            .filter(|(k, _)| k.0 == today)
            .map(|(_, a)| a.requests)
            .sum()
    }

    /// Today's cost at API prices (the status cards): every request counted (Claude Code's own figure only while
    /// [`OWN_FIGURE`] is on) — the same number as the usage page's "today"; `None` when nothing used today was
    /// priced.
    pub fn day_usd(&self, at: u64) -> Option<f64> {
        let today = self.day(at);
        let (mut ours, mut priced) = (0.0, false);
        for (k, a) in self.keyed() {
            if k.0 == today {
                ours += a.usd();
                priced |= a.priced;
            }
        }
        let official: Vec<f64> = self
            .official
            .iter()
            .filter_map(|(k, v)| {
                serde_json::from_str::<(String, String, String)>(k)
                    .ok()
                    .filter(|(d, _, _)| *d == today)
                    .map(|_| *v)
            })
            .collect();
        let official_sum: f64 = official.iter().sum();
        if OWN_FIGURE && !official.is_empty() && official_sum + 1e-9 >= ours {
            return Some(money(official_sum));
        }
        priced.then(|| money(ours))
    }

    /// The first local day anything was used since the install (the recap's "since install" starts no
    /// later). Not the usage read from before CouchShip: the recap's other numbers (tasks done,
    /// merges, files) are counted only since, and its usage is of the same days.
    pub fn first_day(&self) -> Option<String> {
        self.requests
            .keys()
            .filter_map(|k| serde_json::from_str::<ReqKey>(k).ok())
            .map(|k| k.0)
            .min()
    }

    /// The usage of the local days `from` to `to` (both included) for the recap: the tokens, and
    /// the money the same way as [`Usage::day_usd`] (see [`OWN_FIGURE`]); and each task's the same way, most money
    /// first.
    pub fn span(&self, from: &str, to: &str) -> Span {
        let inside = |d: &str| d >= from && d <= to;
        let mut tokens = 0u64;
        // Ours, whether priced, Claude Code's figure, whether it gave one: of each day, as on the usage page.
        let mut days: BTreeMap<String, (f64, bool, f64, bool)> = BTreeMap::new();
        let mut tasks: BTreeMap<String, (u64, f64, bool, f64, bool)> = BTreeMap::new();
        for (k, a) in self.keyed() {
            if !inside(&k.0) {
                continue;
            }
            tokens += a.tok.total();
            let d = days.entry(k.0.clone()).or_default();
            d.0 += a.usd();
            d.1 |= a.priced;
            if !k.2.is_empty() {
                let t = tasks.entry(k.2.clone()).or_default();
                t.0 += a.tok.total();
                t.1 += a.usd();
                t.2 |= a.priced;
            }
        }
        for (k, v) in &self.official {
            let Ok((d, _, t)) = serde_json::from_str::<(String, String, String)>(k) else {
                continue;
            };
            if !inside(&d) {
                continue;
            }
            let e = days.entry(d).or_default();
            e.2 += v;
            e.3 = true;
            if !t.is_empty() {
                let e = tasks.entry(t).or_default();
                e.3 += v;
                e.4 = true;
            }
        }
        let pick = |ours: f64, priced: bool, official: f64, has: bool| {
            if OWN_FIGURE && has && official + 1e-9 >= ours {
                Some(money(official))
            } else {
                priced.then(|| money(ours))
            }
        };
        let mut rows: Vec<SpanTask> = tasks
            .into_iter()
            .map(|(task, (tok, o, p, off, has))| {
                let meta = self.tasks.get(&task).cloned().unwrap_or_default();
                SpanTask {
                    usd: pick(o, p, off, has),
                    task,
                    name: meta.name,
                    project: meta.project,
                    tokens: tok,
                }
            })
            .filter(|r| r.tokens > 0 || r.usd.is_some_and(|u| u > 0.0))
            .collect();
        rows.sort_by(|a, b| {
            b.usd
                .unwrap_or(0.0)
                .total_cmp(&a.usd.unwrap_or(0.0))
                .then(b.tokens.cmp(&a.tokens))
                .then(a.task.cmp(&b.task))
        });
        let each: Vec<f64> = days
            .values()
            .filter_map(|(o, p, off, has)| pick(*o, *p, *off, *has))
            .collect();
        Span {
            tokens,
            usd: (!each.is_empty()).then(|| money(each.iter().sum())),
            tasks: rows,
        }
    }

    /// One task's usage since install, for its row: all its tokens, and the money the same way as
    /// [`Usage::day_usd`] (see [`OWN_FIGURE`]).
    pub fn task_total(&self, task: &str) -> pocketpane_protocol::sync::TaskUsage {
        let (mut tokens, mut ours, mut priced) = (0, 0.0, false);
        for (k, a) in self.keyed() {
            if k.2 == task {
                tokens += a.tok.total();
                ours += a.usd();
                priced |= a.priced;
            }
        }
        let official: Vec<f64> = self
            .official
            .iter()
            .filter_map(|(k, v)| {
                serde_json::from_str::<(String, String, String)>(k)
                    .ok()
                    .filter(|(_, _, t)| t == task)
                    .map(|_| *v)
            })
            .collect();
        let official_sum: f64 = official.iter().sum();
        let usd = if OWN_FIGURE && !official.is_empty() && official_sum + 1e-9 >= ours {
            Some(money(official_sum))
        } else {
            priced.then(|| money(ours))
        };
        pocketpane_protocol::sync::TaskUsage { tokens, usd }
    }

    /// [`Usage::quotas`] for the 5-hour and 7-day limits read without a window
    /// ([`crate::claude_models::limits`], 2026-12-18): the other kinds stay as a window last
    /// measured them.
    pub fn main_quotas(&mut self, limits: &[RateLimit]) -> Quotas {
        let more = self.quota.more.clone();
        // Its times written as the windows write theirs (`…T02:00:00.000Z`, not `…T02:00:00+00:00`): the same
        // reset is the same one, warned of once (2026-12-18: each source in turn warned again).
        let main: Vec<RateLimit> = limits
            .iter()
            .filter(|l| l.kind == "five_hour" || l.kind == "seven_day")
            .map(|l| RateLimit {
                resets_at: l.resets_at.as_deref().map(|r| {
                    pocketpane_ledger::parse_iso(r)
                        .map_or_else(|| r.to_string(), pocketpane_ledger::iso)
                }),
                ..l.clone()
            })
            .collect();
        let mut q = self.quotas(&main);
        self.quota.more = more.clone();
        q.more = more;
        q
    }

    /// The limits as the phone shows them, from `session.measure`; a warning queued when the
    /// 5-hour or 7-day one is at 20% or less for the first time before it resets.
    ///
    /// Every other kind is passed on under Claude Code's own name (`more`), in its order, with no
    /// warning: what kinds there are is Claude Code's to say, so one it adds later shows without
    /// a new CouchShip. They are the last measurement's, whole: a kind it no longer reports is
    /// gone (statusline docs: a window is dropped once its reset time passes).
    pub fn quotas(&mut self, limits: &[RateLimit]) -> Quotas {
        let mut q = Quotas::default();
        let mut more: Vec<QuotaMore> = vec![];
        for l in limits {
            // Past 100 on an exceeded spend limit: nothing left.
            let left = (100.0 - l.percent_used).round().clamp(0.0, 100.0) as u8;
            let (slot, name) = match l.kind.as_str() {
                "five_hour" => (&mut q.h5, "5h"),
                "seven_day" => (&mut q.d7, "7d"),
                kind => {
                    let kind = kind.trim();
                    if !kind.is_empty() && !more.iter().any(|m| m.kind == kind) {
                        more.push(QuotaMore {
                            kind: kind.chars().take(MAX_KIND).collect(),
                            pct: left,
                            reset_at: l.resets_at.clone().filter(|r| !r.is_empty()),
                        });
                    }
                    continue;
                }
            };
            *slot = Some(Quota {
                pct: left,
                reset_at: l.resets_at.clone().unwrap_or_default(),
            });
            if let Some(at) = &l.resets_at
                && self.quota_alert
                && left <= LOW_PCT
                && self.warned.get(name) != Some(at)
            {
                self.warned.insert(name.into(), at.clone());
                self.warnings.push(Warning {
                    kind: "quota_low".into(),
                    quota: name.into(),
                    resets_at: at.clone(),
                    task: None,
                });
            }
        }
        if q.h5.is_some() {
            self.quota.h5 = q.h5.clone();
        }
        if q.d7.is_some() {
            self.quota.d7 = q.d7.clone();
        }
        more.truncate(MAX_MORE);
        q.more = (!more.is_empty()).then_some(more);
        if !limits.is_empty() {
            self.quota.more = q.more.clone();
        }
        q
    }

    /// Queues one of the engine's own pushes (`result`, `reminder`).
    pub fn warnings_push(&mut self, w: Warning) {
        self.warnings.push(w);
    }

    /// The warnings since the last call.
    pub fn take_warnings(&mut self) -> Vec<Warning> {
        std::mem::take(&mut self.warnings)
    }

    /// The `usage` message (schema 2) for `ask`. `meta` gives a task's current name, project and
    /// branch from the ledger; what was remembered stands in when it has none.
    pub fn report(&self, ask: &Ask, now: u64, meta: &dyn Fn(&str) -> Option<TaskMeta>) -> Value {
        let range = match ask.range.as_str() {
            "month" => "month",
            "day" => "day",
            "fortnight" => "fortnight",
            "all" => "all",
            _ => "week",
        };
        let today = self.day_no(now);
        let n = match range {
            "month" => 30,
            // "Last 2 weeks" and "since install": the install day to today, both counted.
            "fortnight" => 14,
            "all" => (today - self.day_no(self.counted_from()) + 1).max(1),
            "day" => 1,
            _ => 7,
        };
        let one = ask.task_id.as_deref();
        let window: BTreeSet<String> = (0..n).map(|i| Self::day_name(today - i)).collect();
        let wanted = |k: &ReqKey| match one {
            Some(t) => k.2 == t,
            None => window.contains(&k.0),
        };

        let mut total = Group::default();
        let mut days: BTreeMap<String, Group> = BTreeMap::new();
        if one.is_none() {
            for d in &window {
                days.insert(d.clone(), Group::default());
            }
        }
        let mut models: BTreeMap<String, Group> = BTreeMap::new();
        let mut projects: BTreeMap<String, Group> = BTreeMap::new();
        let mut tasks: BTreeMap<String, Group> = BTreeMap::new();
        let mut unnamed = false;
        for (k, a) in self.keyed().filter(|(k, _)| wanted(k)) {
            total.take(&k, a);
            days.entry(k.0.clone()).or_default().take(&k, a);
            if k.3.is_empty() {
                unnamed = true;
            } else {
                models.entry(k.3.clone()).or_default().take(&k, a);
            }
            projects.entry(k.1.clone()).or_default().take(&k, a);
            tasks.entry(k.2.clone()).or_default().take(&k, a);
        }

        // Claude Code's own figures: only for the whole computer, only when not below ours, only while
        // OWN_FIGURE is on (off by default).
        let mut official_days: BTreeMap<String, f64> = BTreeMap::new();
        if one.is_none() {
            for (k, v) in &self.official {
                if let Ok((d, _, _)) = serde_json::from_str::<(String, String, String)>(k)
                    && window.contains(&d)
                {
                    *official_days.entry(d).or_default() += v;
                }
            }
        }
        let reconcile = |official: Option<f64>, ours: f64| {
            official
                .filter(|o| OWN_FIGURE && *o + 1e-9 >= ours)
                .map(money)
        };
        // Day by day, as the bars show it, so that they add up to the total (2026-12-04, real figures:
        // the seven bars came to $2,972, the total over them to $2,947).
        let of_day = |d: &String, g: &Group| reconcile(official_days.get(d).copied(), g.agg.usd());
        let official_total = days.iter().any(|(d, g)| of_day(d, g).is_some()).then(|| {
            let sum = |(d, g)| of_day(d, g).unwrap_or_else(|| money(g.agg.usd()));
            money(days.iter().map(sum).sum::<f64>())
        });

        // `unpriced_tok`: the tokens of models the price list has not got, left out when none
        // (their money is not in `usd`; the page says so, never $0).
        let unpriced = |v: &mut Value, a: &Agg| {
            if a.unpriced_tok() > 0 {
                v["unpriced_tok"] = json!(a.unpriced_tok());
            }
        };
        let tok_usd = |g: &Group| {
            let mut v = json!({ "tok": g.agg.tok.wire(), "usd": g.usd() });
            unpriced(&mut v, &g.agg);
            v
        };
        let days_out: Vec<Value> = days
            .iter()
            .map(|(d, g)| {
                let mut v = tok_usd(g);
                v["day"] = json!(d);
                // A day is a number, 0 when nothing priced was used.
                v["usd"] = json!(money(g.agg.usd()));
                v["requests"] = json!(g.agg.requests);
                v["official_usd"] = json!(reconcile(official_days.get(d).copied(), g.agg.usd()));
                v
            })
            .collect();

        let mut models: Vec<(String, Group)> = models.into_iter().collect();
        by_money(&mut models);
        let models_out: Vec<Value> = models
            .iter()
            .map(|(m, g)| {
                let mut v = json!({
                    "model": m, "label": label(m), "priced": g.agg.priced,
                    "tok": g.agg.tok.wire(), "usd": g.usd(),
                    "main": g.main, "subagents": g.agents.len(),
                });
                unpriced(&mut v, &g.agg);
                v
            })
            .collect();

        let mut projects: Vec<(String, Group)> = projects.into_iter().collect();
        by_money(&mut projects);
        let projects_out: Vec<Value> = if one.is_some() {
            vec![]
        } else {
            projects
                .iter()
                .map(|(p, g)| {
                    let mut v = tok_usd(g);
                    v["project"] = json!(p);
                    v
                })
                .collect()
        };

        let mut tasks: Vec<(String, Group)> = tasks.into_iter().collect();
        by_money(&mut tasks);
        let tasks_out: Vec<Value> = tasks
            .iter()
            .take(MAX_TASKS)
            .map(|(id, g)| {
                let m = meta(id)
                    .or_else(|| self.tasks.get(id).cloned())
                    .unwrap_or_default();
                let mut used: Vec<(&String, &f64)> =
                    g.models.iter().filter(|(m, _)| !m.is_empty()).collect();
                used.sort_by(|a, b| b.1.total_cmp(a.1).then(a.0.cmp(b.0)));
                let mut v = tok_usd(g);
                v["task_id"] = json!(id);
                v["name"] = json!(m.name);
                v["project"] = json!(m.project);
                v["branch"] = json!(m.branch);
                v["models"] = json!(used.iter().map(|(m, _)| label(m)).collect::<Vec<_>>());
                v["subagents"] = json!(g.agents.len());
                v
            })
            .collect();

        // The price rows of every listed model used since install (F5).
        let mut seen: BTreeSet<&'static str> = BTreeSet::new();
        let mut price_rows = vec![];
        for (k, _) in self.keyed() {
            if let Some(p) = prices::price_of(&k.3)
                && seen.insert(p.model)
            {
                price_rows.push(p);
            }
        }
        price_rows.sort_by_key(|p| prices::all().iter().position(|q| q.model == p.model));
        let prices_out: Vec<Value> = price_rows
            .iter()
            .map(|p| {
                json!({
                    "model": p.model, "label": p.label, "in": p.rates.input, "out": p.rates.output,
                    "cr": p.rates.cache_read, "cw": p.rates.cache_write,
                })
            })
            .collect();

        // The Mac's "today": 24 local hours (not sent to the phones, main).
        let hours_out = (range == "day" && one.is_none()).then(|| {
            let today = Self::day_name(today);
            let day_official = days
                .get(&today)
                .and_then(|g| reconcile(official_days.get(&today).copied(), g.agg.usd()));
            (0..24u32)
                .map(|h| {
                    let k = json!([today, h]).to_string();
                    let a = self.hours.get(&k).cloned().unwrap_or_default();
                    // Claude Code's own figure per hour only when the day has one, unreconciled per
                    // hour, so the 24 add up to the day exactly.
                    let off = day_official
                        .map(|_| money(self.official_hours.get(&k).copied().unwrap_or(0.0)));
                    json!({ "hour": h, "tok": a.tok.wire(), "usd": money(a.usd()),
                            "official_usd": off, "requests": a.requests })
                })
                .collect::<Vec<_>>()
        });

        let t = &total.agg;
        let mut out = json!({
            "schema": 2,
            "range": range,
            "task_id": one,
            "since_install": self.day(self.installed_at),
            // The first day counted: before the install when Claude Code's record had some;
                        // "All" starts there. An older phone reads only `since_install`.
            "counted_from": self.day(self.counted_from()),
            // The runs the plugin was not in are counted from Claude Code's record (a Mac with the
            // helper): what the page says cannot be counted is less then.
            "late_counted": self.late_to.is_some(),
            "has_data": !self.requests.is_empty() || !self.past.is_empty(),
            "prices_version": prices::version(),
            "quota": self.quota,
            "total": {
                "tok": t.tok.wire(),
                "usd": money(t.usd()),
                "usd_by_kind": { "in": money(t.usd[0]), "out": money(t.usd[1]), "cr": money(t.usd[2]), "cw": money(t.usd[3]) },
                "usd_no_cache": money(t.no_cache),
                "requests": t.requests,
                "subagents": total.agents.len(),
            },
            "official_usd": official_total,
            "days": days_out,
            "by_model": if unnamed { Value::Null } else { json!(models_out) },
            "by_project": projects_out,
            "by_task": tasks_out,
            "prices": prices_out,
            "cost_currency": "USD",
        });
        unpriced(&mut out["total"], t);
        // "Contacts": the background runs, its own row, not in the total above (that one is the
        // windows' and reconciles with Claude Code's own figure). Not on a task's page.
        if one.is_none() {
            out["contacts"] = self.contacts_report(&window);
        }
        if let Some(h) = hours_out {
            out["hours"] = json!(h);
            out["hour_now"] = json!(self.hour(now));
        }
        out
    }
}
