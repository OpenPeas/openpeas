//! The Dynamic Island summary (C18): what this computer tells the account service so the phone's
//! island and lock-screen card can show it while the app is closed. The rules are the phone's own
//! (apps/mobile/src/liveactivity/state.ts, `topOf` and `buildLaState`) so both show the same; the
//! computer picks and cuts, it never builds sentences (the phone words them in its own language),
//! and a command that looks like it carries a secret is never sent.

use pocketpane_protocol::sync::{Card, CardKind, Snapshot, Task};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

/// The head of a command, characters (about 100, two lines on the expanded Dynamic Island).
pub const CMD_HEAD_MAX: usize = 100;
/// At most this many single-choice options on the island.
pub const OPTIONS_MAX: usize = 3;
/// Each option at most this wide: a CJK character counts 2, others 1 (as in state.ts).
pub const OPTION_WIDTH_MAX: usize = 8;

fn wide(c: char) -> bool {
    matches!(c as u32,
        0x1100..=0x115F | 0x2E80..=0xA4CF | 0xAC00..=0xD7A3 | 0xF900..=0xFAFF | 0xFE30..=0xFE4F
        | 0xFF00..=0xFF60 | 0xFFE0..=0xFFE6)
}

/// How wide a label is.
pub fn text_width(s: &str) -> usize {
    s.chars().map(|c| if wide(c) { 2 } else { 1 }).sum()
}

/// The head of a command: whitespace (newlines too) as one space; over 100 characters cut with "…".
pub fn cmd_head(cmd: &str) -> String {
    let flat = cmd.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= CMD_HEAD_MAX {
        return flat;
    }
    let mut s: String = flat.chars().take(CMD_HEAD_MAX - 1).collect();
    s.push('…');
    s
}

fn patterns() -> &'static [Regex] {
    static P: OnceLock<Vec<Regex>> = OnceLock::new();
    P.get_or_init(|| {
        [
            r"\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}",
            r"\bsk_(live|test)_[A-Za-z0-9]{8,}",
            r"\bgh[pousr]_[A-Za-z0-9]{16,}",
            r"\bgithub_pat_[A-Za-z0-9_]{16,}",
            r"\bglpat-[A-Za-z0-9_-]{12,}",
            r"\bxox[abposr]-[A-Za-z0-9-]{8,}",
            r"\bAKIA[0-9A-Z]{12,}",
            r"\bAIza[0-9A-Za-z_-]{20,}",
            r"\bnpm_[A-Za-z0-9]{20,}",
            r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
            r"(?i)\bauthorization\s*:",
            r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}",
            r"(?i)\bx-api-key\s*:",
            r"(?i)[a-z][a-z0-9+.-]*://[^\s/:@]+:[^\s/@]+@",
            r#"(?i)(pass(word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|auth[_-]?token)[A-Za-z0-9_]*["']?\s*[=:]"#,
            r#"[A-Za-z0-9]_KEY["']?\s*[=:]"#,
            r"(?i)--?(pass(word|wd)?|secret|token|api[_-]?key|apikey|access[_-]?key|auth|credentials?)(\s+|=)\S",
            r"\bmysql\b.*\s-p\S+",
            r"\bsshpass\b.*\s-p\s*\S",
            r"\bcurl\b.*\s(-u|--user)\s+\S+:\S+",
        ]
        .iter()
        .map(|p| Regex::new(p).expect("a fixed pattern"))
        .collect()
    })
}

/// Looks like it carries a key, password or token (state.ts `looksSecret`; when unsure, yes:
/// a false alarm only costs the "allow" button, a miss sends a key to Apple).
pub fn looks_secret(cmd: &str) -> bool {
    if patterns().iter().any(|r| r.is_match(cmd)) {
        return true;
    }
    // A long random-looking run: 32+ of [A-Za-z0-9+_=-] with both letters and digits (no `/`, so
    // long paths are not taken; a 40-digit git commit is, rather more than fewer).
    let ok = |c: char| c.is_ascii_alphanumeric() || "+_=-".contains(c);
    cmd.split(|c: char| !ok(c)).any(|w| {
        w.len() >= 32
            && w.chars().any(|c| c.is_ascii_digit())
            && w.chars().any(|c| c.is_ascii_alphabetic())
    })
}

/// `YYYY-MM-DDTHH:MM:SS(.fff)Z` → seconds since 1970; 0 when unreadable.
fn secs(iso: &str) -> u64 {
    let n = |a: usize, b: usize| iso.get(a..b).and_then(|s| s.parse::<i64>().ok());
    let (Some(y), Some(m), Some(d), Some(hh), Some(mm), Some(ss)) =
        (n(0, 4), n(5, 7), n(8, 10), n(11, 13), n(14, 16), n(17, 19))
    else {
        return 0;
    };
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86_400 + hh * 3600 + mm * 60 + ss).unwrap_or(0)
}

/// One card on the island (state.ts `topOf`, without `pc_id` and `pc`: the server fills those).
pub fn top_of(c: &Card, task: &str) -> Value {
    let mut t = Map::new();
    t.insert("card".into(), json!(c.id));
    t.insert("task_id".into(), json!(c.task_id));
    t.insert("task".into(), json!(task));
    t.insert("since".into(), json!(secs(&c.since)));
    let mut put = |k: &str, v: Value| {
        t.insert(k.into(), v);
    };
    let allowable = c
        .choices
        .as_ref()
        .is_some_and(|ch| ch.iter().any(|x| x == "allow"));
    let act = |ok: bool| if ok { "allow" } else { "open" };
    match c.kind {
        CardKind::Permission => {
            let tool = c.tool.clone().unwrap_or_else(|| {
                if c.command.is_some() {
                    "bash".into()
                } else {
                    String::new()
                }
            });
            match tool.as_str() {
                "edit" | "write" => {
                    put("k", json!("edit"));
                    put("t", json!(c.file.clone().unwrap_or_default()));
                    put("act", json!("open"));
                }
                "web_fetch" => {
                    put("k", json!("web"));
                    put("act", json!(act(allowable)));
                }
                "bash" => {
                    let cmd = c.command.clone().unwrap_or_default();
                    put("k", json!("cmd"));
                    let title_secret = c.title.as_deref().is_some_and(looks_secret);
                    if let Some(title) = c.title.as_ref().filter(|_| !title_secret) {
                        put("t", json!(title));
                    }
                    if looks_secret(&cmd) || title_secret {
                        // The words stay, the command does not; only "open".
                        put("act", json!("open"));
                    } else {
                        if !cmd.is_empty() {
                            put("cmd", json!(cmd_head(&cmd)));
                        }
                        put("act", json!(act(allowable)));
                    }
                }
                other => {
                    put("k", json!("tool"));
                    put("t", json!(other));
                    put("act", json!(act(allowable)));
                }
            }
        }
        CardKind::Question => {
            let opts: Vec<Value> = c
                .options
                .iter()
                .flatten()
                .map(|o| json!({ "id": o.id, "label": o.label }))
                .collect();
            // "Window asks you" only offers "Open" on the lock screen.
            let single =
                c.multi != Some(true) && c.free_text != Some(true) && c.closing != Some(true);
            let fit = !opts.is_empty()
                && opts.len() <= OPTIONS_MAX
                && opts
                    .iter()
                    .all(|o| text_width(o["label"].as_str().unwrap_or("")) <= OPTION_WIDTH_MAX);
            put("k", json!("question"));
            if let Some(q) = &c.question {
                put("t", json!(q));
            }
            if single && fit {
                put("act", json!("options"));
                put("opts", Value::Array(opts));
            } else {
                put("act", json!("open"));
            }
        }
        CardKind::Plan => {
            put("k", json!("plan"));
            if let Some(title) = &c.title {
                put("t", json!(title));
            }
            put("act", json!("open"));
        }
        CardKind::Merge | CardKind::Release => {
            put(
                "k",
                json!(if c.kind == CardKind::Merge {
                    "merge"
                } else {
                    "release"
                }),
            );
            if let Some(title) = &c.title {
                put("t", json!(title));
            }
            put("act", json!("open"));
        }
    }
    Value::Object(t)
}

/// What this computer reports (without `seq`): `None` when nothing waits and nothing runs (the
/// island folds away; the server learns it from the counts being 0 anyway, so the daemon still
/// reports zeros once). `quiet`: the person is at the computer.
pub fn summary(s: &Snapshot, quiet: bool) -> Option<Value> {
    let waits: Vec<&Card> = s.cards.iter().filter(|c| waits_on_you(c)).collect();
    let waiting = waiting_count(s);
    let running: Vec<_> = s.tasks.iter().filter(|t| runs(s, t)).collect();
    if waiting == 0 && running.is_empty() {
        return None;
    }
    let mut v = json!({ "waiting": waiting, "running": running.len(), "quiet": quiet });
    // The latest asked is the one shown (as on the home page: newest first).
    if let Some(c) = waits.into_iter().max_by_key(|c| secs(&c.since)) {
        let name = s
            .tasks
            .iter()
            .find(|t| t.id == c.task_id)
            .map(|t| t.name.as_str())
            .unwrap_or("");
        v["top"] = top_of(c, name);
    } else if let Some(t) = running.iter().max_by_key(|t| secs(&t.last_activity)) {
        v["latest"] = json!(t.name);
    }
    Some(v)
}

/// "running" exactly as the phone counts it (apps/mobile/src/sync/counts.ts `runsNow`; the lock
/// screen said "1 running" with nothing running on the home page): at work, not swiped away, its
/// project not archived, not waiting on the person — no card of it here (one put off with
/// "Later" too: it still stands there asking) and not in its window's own dialog. One quiet
/// for long still counts.
pub fn runs(s: &Snapshot, t: &Task) -> bool {
    t.busy
        && !t.hidden
        && !archived(s, t)
        && t.in_window.is_none()
        && t.waiting_in_window != Some(true)
        && !asked(s, t)
}

/// Its project is archived on this computer (the phone leaves those out of every count).
fn archived(s: &Snapshot, t: &Task) -> bool {
    s.computer
        .as_ref()
        .and_then(|c| c.archived_projects.as_ref())
        .is_some_and(|a| a.contains(&t.project))
}

/// A card of it is open here, "Done" aside (counts.ts `askedIds`): put off or not.
fn asked(s: &Snapshot, t: &Task) -> bool {
    s.cards
        .iter()
        .any(|c| c.task_id == t.id && c.kind != CardKind::Merge)
}

/// A card that holds something up for the person: every card but "Done" (a merge card), which
/// the tasks pages keep and the Mac's "Just finished" mentions once (not counted as waiting, not on the
/// phone's Pane or the island), and not one put off.
pub fn waits_on_you(c: &Card) -> bool {
    c.kind != CardKind::Merge && c.later != Some(true)
}

/// Tasks waiting on the person in their window's own dialog with no card of theirs here (counts.ts
/// `waitingInWindow`): answered only in the window, still waiting on you. Not one the person put
/// off there ("Ignore for now"), and not one with a card put off with "Later" (that was counted as
/// waiting again, "2 waiting for you" with nothing on the home page).
pub fn waiting_in_window<'a>(s: &'a Snapshot) -> impl Iterator<Item = &'a Task> + 'a {
    s.tasks.iter().filter(|t| {
        let waits = match &t.in_window {
            Some(w) => w.later != Some(true),
            None => t.waiting_in_window == Some(true),
        };
        waits && !asked(s, t)
    })
}

/// What waits on you: the cards but "Done", and the tasks waiting in their window.
pub fn waiting_count(s: &Snapshot) -> usize {
    s.cards.iter().filter(|c| waits_on_you(c)).count() + waiting_in_window(s).count()
}

/// When to report: on every change, otherwise every 5 minutes as a heartbeat; each with the next
/// `seq`. With nothing waiting or running, one report of zeros.
#[derive(Debug, Default)]
pub struct Reporter {
    last: Option<Value>,
    at: u64,
    seq: u64,
    started: bool,
}

/// The heartbeat (the server counts a computer offline after 12 minutes without one).
pub const HEARTBEAT_MS: u64 = 300_000;

impl Reporter {
    /// What to send now for `summary` (from [`summary`]), or nothing.
    pub fn next(&mut self, summary: Option<Value>, now: u64) -> Option<Value> {
        let body = summary.unwrap_or_else(|| json!({ "waiting": 0, "running": 0, "quiet": false }));
        let same = self.last.as_ref() == Some(&body);
        if self.started && same && now.saturating_sub(self.at) < HEARTBEAT_MS {
            return None;
        }
        self.started = true;
        self.last = Some(body.clone());
        self.at = now;
        self.seq += 1;
        let mut out = body;
        out["seq"] = json!(self.seq);
        Some(out)
    }
}
