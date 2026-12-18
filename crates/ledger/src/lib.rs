//! The desktop's book of record: windows, tasks, cards waiting for a decision.
//!
//! Pure on purpose: no network, no disk, no clock of its own. Everything that happens comes in
//! as a call with the time it happened; what the phones must hear comes out as changes (one
//! version each, [`Ledger::take_changes`]) and answer results ([`Ledger::take_results`]). So every
//! rule can be tested without a running Claude Code, a phone or a relay. I/O lives in the core.
//!
//! The core has one writer: every call here is made in order from one queue, so "first in the
//! ledger wins" (architecture.md) is decided by the order of calls, not by locks.
//!
//! Other computers (B-16): every row carries its device, and what is known of another computer's
//! ledger is kept as a read-only [`Mirror`], apart from ours. Our versions and epoch count only our
//! own rows; mirrors never reach our phones' patches.

pub mod explain;
pub mod rules;

use pocketpane_protocol::bridge::ChecklistChange;
use pocketpane_protocol::sync::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

/// Milliseconds since the Unix epoch.
pub type Ms = u64;

/// How often a window at work that is heard from is written down as active
/// ([`Ledger::window_active`]).
pub const ACTIVE_EVERY_MS: Ms = 60_000;

/// UTC ISO time with milliseconds, the way the phone writes it (`Date.prototype.toISOString`).
pub fn iso(ms: Ms) -> String {
    let days = (ms / 86_400_000) as i64;
    let in_day = ms % 86_400_000;
    // Days to civil date (H. Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1000 % 60,
        in_day % 1000
    )
}

/// The other way: `YYYY-MM-DDTHH:MM:SS(.mmm)Z` to milliseconds; `None` for anything else.
pub fn parse_iso(s: &str) -> Option<Ms> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' {
        return None;
    }
    // `Z`, or an offset `+08:00` / `-05:00` (RFC 3339; the daily batches' times).
    let (offset_ms, body_end): (i64, usize) = if s.ends_with('Z') {
        (0, s.len() - 1)
    } else {
        let at = s.len().checked_sub(6)?;
        let t = s.get(at..)?.as_bytes();
        if !(t[0] == b'+' || t[0] == b'-') || t[3] != b':' {
            return None;
        }
        let oh = s.get(at + 1..at + 3)?.parse::<i64>().ok()?;
        let om = s.get(at + 4..at + 6)?.parse::<i64>().ok()?;
        let sign = if t[0] == b'+' { 1 } else { -1 };
        (sign * (oh * 60 + om) * 60_000, at)
    };
    if body_end < 19 {
        return None;
    }
    let n = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (hh, mm, ss) = (n(11, 13)?, n(14, 16)?, n(17, 19)?);
    let ms = if body_end > 19 && b[19] == b'.' {
        n(20, 23.min(body_end)).unwrap_or(0)
    } else {
        0
    };
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let t = days * 86_400_000 + ((hh * 60 + mm) * 60 + ss) * 1000 + ms - offset_ms;
    u64::try_from(t).ok()
}

/// After an answer to a question a window asked as its turn ended: which question it answers, for
/// Claude (a window brought back asked it again without this, 2026-11-25). Sent to the window, never
/// shown as the person's words ("You said: check it (The user's answer, sent from…").
/// It says where the person is: a phone's answer means they are away from this computer (it read
/// "on their phone or Mac" for both until 2026-12-13, and Claude could not tell).
pub const ANSWER_NOTE_PHONE: &str =
    "The user's answer, sent from the CouchShip app on their phone, to your question:";
/// The same for one given on this computer.
pub const ANSWER_NOTE_MAC: &str =
    "The user's answer, given in the CouchShip app on this Mac, to your question:";
/// All of them, the one before 2026-12-13 too: what is kept from then is read with it.
const ANSWER_NOTES: [&str; 3] = [
    ANSWER_NOTE_PHONE,
    ANSWER_NOTE_MAC,
    "The user's answer, sent from the CouchShip app on their phone or Mac, to your question:",
];

/// The words to say to the window for `reply` to `question`, answered on a phone or on this Mac.
pub fn with_answer_note(reply: &str, question: &str, on_mac: bool) -> String {
    let note = if on_mac {
        ANSWER_NOTE_MAC
    } else {
        ANSWER_NOTE_PHONE
    };
    format!("{reply}\n\n({note} \"{question}\")")
}

/// The person's words in what was said for them: without the note of [`with_answer_note`] at the
/// end. Everything else they wrote stays as it is, brackets, quotes and English included.
pub fn own_words(text: &str) -> &str {
    let Some(i) = ANSWER_NOTES.iter().filter_map(|n| text.rfind(n)).max() else {
        return text;
    };
    let (head, note) = text.split_at(i);
    // Only the whole note, as it is put there: in brackets, on its own, up to the end.
    match head.strip_suffix('(') {
        Some(h) if note.trim_end().ends_with("\")") && h.ends_with("\n\n") => h.trim_end(),
        _ => text,
    }
}

/// The same for one line kept before the fix: the blank lines are spaces there and the note may be
/// cut off anywhere at the line's end ("… (The user's answer, sent fr…").
fn own_line(line: &str) -> &str {
    let mut at = line.len();
    while let Some(i) = line[..at].rfind(" (") {
        let rest = &line[i + 2..];
        let cut = rest.strip_suffix('…');
        let is_note = match cut {
            Some(c) if c.len() >= 16 => ANSWER_NOTES
                .iter()
                .any(|n| n.starts_with(c) || c.starts_with(n)),
            _ => ANSWER_NOTES.iter().any(|n| rest.starts_with(n)) && rest.ends_with("\")"),
        };
        if is_note {
            return line[..i].trim_end();
        }
        at = i;
    }
    line
}

/// Notes the apps put in front of the person's words, not said by them: Claude Code's and the
/// Claude desktop app's reminders, a slash command's echo, pasted text (the rows showed
/// "<system-reminder> You are operating in a git worktree…" as what was asked).
const NOT_SAID: [&str; 8] = [
    "system-reminder",
    "command-name",
    "command-message",
    "command-args",
    "command-contents",
    "local-command-stdout",
    "local-command-caveat",
    "pasted_content",
];

/// The person's own words in `text`, without the apps' notes ([`NOT_SAID`]), as one line of at most
/// 120 characters; none when nothing of theirs is left. Where the computer's own note about a
/// phone's file starts in words given to the window (the pictures sent along with them): never the
/// person's words, never a name.
const PHONE_FILE_NOTE: &str = "I sent a file from my phone";
/// The same for a file put in on the Mac.
const MAC_FILE_NOTE: &str = "I put a file in for you: ";

/// `text` without the computer's notes about files from the phone (and what follows them).
pub fn without_file_notes(text: &str) -> &str {
    if let Some(i) = text.find(PHONE_FILE_NOTE) {
        return text[..i].trim_end();
    }
    // Put in on the Mac: only the computer's whole note is one.
    if let Some((i, _)) = text
        .match_indices(MAC_FILE_NOTE)
        .find(|(i, _)| text[*i..].contains(" KB). Please take a look at it."))
    {
        return text[..i].trim_end();
    }
    // A name cut short in the middle of the note ("… I sent a file from my ph").
    let mut from = 0;
    while let Some(j) = text[from..].find("I sent") {
        let i = from + j;
        let rest = text[i..].trim_end();
        if i > 0 && PHONE_FILE_NOTE.starts_with(rest) {
            return text[..i].trim_end();
        }
        from = i + 1;
    }
    text
}

/// A task's name as shown: the person's words only, on one line.
fn shown_name(name: &str) -> String {
    let cut = without_file_notes(name);
    let one = cut.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.is_empty() {
        name.trim().to_string()
    } else {
        one
    }
}

/// What the person said, as one line: notes the computer added for Claude and tags not shown are
/// taken out; nothing left gives `None`.
pub fn said_line(text: &str) -> Option<String> {
    let mut rest = without_file_notes(own_words(text)).to_string();
    for tag in NOT_SAID {
        while let Some(start) = rest.find(&format!("<{tag}")) {
            let close = format!("</{tag}>");
            let end = rest[start..]
                .find(&close)
                .map(|i| start + i + close.len())
                .unwrap_or(rest.len());
            rest.replace_range(start..end, " ");
        }
    }
    let line = rest.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return None;
    }
    Some(if line.chars().count() > 120 {
        line.chars().take(119).collect::<String>() + "…"
    } else {
        line
    })
}

/// A checklist after `change`. Steps without an id are numbered by place; a list left empty is
/// none. Kept to [`CHECKLIST_MAX`] steps.
pub fn apply_checklist(
    cur: Option<&Checklist>,
    change: &ChecklistChange,
    now: Ms,
) -> Option<Checklist> {
    const PENDING: &str = "pending";
    const DOING: &str = "in_progress";
    const DONE: &str = "completed";
    let known = |s: &str| matches!(s, PENDING | DOING | DONE);
    let mut items: Vec<ChecklistItem> = cur.map(|c| c.items.clone()).unwrap_or_default();
    let mut truncated = cur.and_then(|c| c.truncated).unwrap_or(false);
    if let Some(all) = &change.items {
        truncated = all.len() > CHECKLIST_MAX;
        items = all
            .iter()
            .filter(|s| !s.text.trim().is_empty())
            .take(CHECKLIST_MAX)
            .enumerate()
            .map(|(i, s)| ChecklistItem {
                id: s.id.clone().unwrap_or_else(|| (i + 1).to_string()),
                text: s.text.trim().to_string(),
                status: if known(&s.status) {
                    s.status.clone()
                } else {
                    PENDING.into()
                },
            })
            .collect();
    }
    if let Some(a) = change.add.as_ref().filter(|a| !a.text.trim().is_empty()) {
        let id =
            a.id.clone()
                .unwrap_or_else(|| (items.len() + 1).to_string());
        let n = items.len();
        match items.iter_mut().find(|i| i.id == id) {
            Some(i) => i.text = a.text.trim().to_string(),
            None if n < CHECKLIST_MAX => items.push(ChecklistItem {
                id,
                text: a.text.trim().to_string(),
                status: if known(&a.status) {
                    a.status.clone()
                } else {
                    PENDING.into()
                },
            }),
            None => truncated = true,
        }
    }
    if let Some(u) = &change.update
        && let Some(id) = &u.id
    {
        if u.status == "deleted" {
            items.retain(|i| &i.id != id);
        } else if let Some(i) = items.iter_mut().find(|i| &i.id == id) {
            if known(&u.status) {
                i.status = u.status.clone();
            }
            if !u.text.trim().is_empty() {
                i.text = u.text.trim().to_string();
            }
        }
    }
    for n in &change.done {
        if let Some(i) = (*n as usize).checked_sub(1).and_then(|k| items.get_mut(k)) {
            i.status = DONE.into();
        }
    }
    if let Some(i) = change
        .start
        .and_then(|n| (n as usize).checked_sub(1))
        .and_then(|k| items.get_mut(k))
    {
        i.status = DOING.into();
    }
    if change.advance {
        for i in items.iter_mut().filter(|i| i.status == DOING) {
            i.status = DONE.into();
        }
        if let Some(i) = items.iter_mut().find(|i| i.status == PENDING) {
            i.status = DOING.into();
        }
    }
    // The next-step box: done only when nothing is left not started.
    if change.wrap_up && !items.iter().any(|i| i.status == PENDING) {
        for i in &mut items {
            i.status = DONE.into();
        }
    }
    if change.all_done {
        for i in &mut items {
            i.status = DONE.into();
        }
    }
    // The turn ended normally without the box: only the steps in progress are done.
    if change.turn_done {
        for i in items.iter_mut().filter(|i| i.status == DOING) {
            i.status = DONE.into();
        }
    }
    if items.is_empty() {
        return None;
    }
    Some(Checklist {
        items,
        at: iso(now),
        truncated: truncated.then_some(true),
    })
}

#[cfg(test)]
mod iso_tests {
    #[test]
    fn iso_round_trip() {
        for ms in [0, 1_763_300_000_123, 951_782_400_000] {
            assert_eq!(super::parse_iso(&super::iso(ms)), Some(ms));
        }
        assert_eq!(
            super::parse_iso("2026-11-16T03:58:54Z"),
            Some(1794801534000)
        );
        assert_eq!(super::parse_iso("nope"), None);
    }
}

/// A window as the plugin first reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowInfo {
    /// The window's id (its Claude Code session).
    pub window: String,
    /// The project's name.
    pub project: String,
    /// The git branch, if the folder is a repository.
    pub branch: Option<String>,
    /// A name for its task; otherwise the branch, otherwise the project.
    pub name: Option<String>,
    /// It works on the project's main line: in the project's own folder (not a worktree), on the
    /// project's main branch. Such a window is a task of its own, one conversation one task; moved
    /// off the main line it goes by its branch.
    pub mainline: bool,
}

/// A card as the plugin raises it. The ledger gives it its id, task and time.
#[derive(Debug, Clone, PartialEq)]
pub struct CardDraft {
    /// The plugin's id for it; `None` and the ledger makes one.
    pub id: Option<String>,
    /// Since when it waits, if known; otherwise when it is raised.
    pub since: Option<String>,
    /// What kind of card.
    pub kind: CardKind,
    /// The answers it takes.
    pub choices: Option<Vec<String>>,
    /// A short heading.
    pub title: Option<String>,
    /// Permission: the command.
    pub command: Option<String>,
    /// Permission: the tool.
    pub tool: Option<String>,
    /// Permission: the file it changes.
    pub file: Option<String>,
    /// Permission: the change, line by line.
    pub diff: Option<Vec<DiffLine>>,
    /// Permission: lines added.
    pub add: Option<u32>,
    /// Permission: lines removed.
    pub del: Option<u32>,
    /// Permission: the page it reads.
    pub url: Option<String>,
    /// Permission for a tool not known: its input.
    pub params: Option<String>,
    /// Question: the question.
    pub question: Option<String>,
    /// Question: its options.
    pub options: Option<Vec<QuestionOption>>,
    /// Question: more than one may be picked.
    pub multi: Option<bool>,
    /// Question: may be answered in one's own words.
    pub free_text: Option<bool>,
    /// Question: several asked at once.
    pub questions: Option<Vec<QuestionPart>>,
    /// Question: asked by the window as its turn ended ("the window asks you").
    pub closing: Option<bool>,
    /// Question: a picture was drawn for the person earlier in the same round.
    pub drawing: Option<bool>,
    /// Question: a "suggest a new task" card's offer.
    pub proposal: Option<pocketpane_protocol::sync::Proposal>,
    /// Question: a "needs you at the computer" card's step.
    pub at_computer: Option<pocketpane_protocol::sync::AtComputer>,
    /// Plan: the whole plan.
    pub text: Option<String>,
    /// A merge card's fields (C24).
    pub merge: MergeInfo,
    /// A release card's fields.
    pub release: ReleaseInfo,
    /// How many times its task asked, set by the core.
    pub asks: pocketpane_protocol::sync::AskCount,
}

impl Default for CardDraft {
    fn default() -> Self {
        CardDraft {
            id: None,
            since: None,
            kind: CardKind::Permission,
            choices: None,
            title: None,
            command: None,
            tool: None,
            file: None,
            diff: None,
            add: None,
            del: None,
            url: None,
            params: None,
            question: None,
            options: None,
            multi: None,
            free_text: None,
            questions: None,
            closing: None,
            drawing: None,
            proposal: None,
            at_computer: None,
            text: None,
            merge: MergeInfo::default(),
            release: ReleaseInfo::default(),
            asks: Default::default(),
        }
    }
}

impl From<Card> for CardDraft {
    /// A whole card as a draft: its id and time kept, its task given by the window it is raised in.
    fn from(c: Card) -> Self {
        CardDraft {
            id: Some(c.id),
            since: Some(c.since),
            kind: c.kind,
            choices: c.choices,
            title: c.title,
            command: c.command,
            tool: c.tool,
            file: c.file,
            diff: c.diff,
            add: c.add,
            del: c.del,
            url: c.url,
            params: c.params,
            question: c.question,
            options: c.options,
            multi: c.multi,
            free_text: c.free_text,
            questions: c.questions,
            closing: c.closing,
            drawing: c.drawing,
            proposal: c.proposal,
            at_computer: c.at_computer,
            text: c.text,
            merge: c.merge,
            release: c.release,
            asks: c.asks,
        }
    }
}

impl CardDraft {
    fn into_card(self, id: String, task_id: String, since: String) -> Card {
        // Run-command cards carry the command in plain words.
        let explain = (self.kind == CardKind::Permission && self.tool.as_deref() == Some("bash"))
            .then(|| self.command.as_deref().map(explain::explain))
            .flatten();
        Card {
            id,
            kind: self.kind,
            task_id,
            since: self.since.unwrap_or(since),
            choices: self.choices,
            title: self.title,
            command: self.command,
            tool: self.tool,
            file: self.file,
            diff: self.diff,
            add: self.add,
            del: self.del,
            url: self.url,
            params: self.params,
            question: self.question,
            options: self.options,
            multi: self.multi,
            free_text: self.free_text,
            questions: self.questions,
            closing: self.closing,
            drawing: self.drawing,
            proposal: self.proposal,
            at_computer: self.at_computer,
            later: None,
            ignored: None,
            explain,
            text: self.text,
            merge: self.merge,
            release: self.release,
            asks: self.asks,
        }
    }
}

/// Why a card left without an answer, as the plugin reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gone {
    /// It waited too long.
    Expired,
    /// The plugin stopped waiting: the turn ended or the hook was cancelled.
    WindowGone,
}

/// What the core does with a phone's answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// It is the first: hand `choice` to `window`. Its result comes later, when the plugin
    /// takes it ([`Ledger::answer_handed`]) or something else decides the card first.
    Hand {
        /// The window to hand it to.
        window: String,
        /// The answer.
        choice: String,
    },
    /// Nothing to hand; any result is already in [`Ledger::take_results`] or follows the first answer's.
    Done,
}

/// The `card.answer.result` one phone must get.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnswerResult {
    /// The phone that answered.
    pub phone: String,
    /// The card.
    pub card_id: String,
    /// That answer's `msg_id`.
    pub answer_msg_id: String,
    /// What became of it.
    pub outcome: AnswerOutcome,
}

/// Where a phone's `task.say` or `task.stop` goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// To this window.
    Window(String),
    /// Nowhere: answer `task.say.result` with this.
    Say(SayOutcome),
    /// Nowhere: answer `task.stop.result` with this.
    Stop(StopOutcome),
}

/// Why another computer's ledger could not be taken in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MirrorError {
    /// Another epoch, a gap, or nothing known yet: ask that computer for the whole ledger.
    NeedSnapshot,
    /// That is this computer: its ledger is ours, not a mirror.
    OwnDevice,
}

// ---------------------------------------------------------------- rows

/// One window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WindowRow {
    /// The computer it is on.
    pub device: String,
    /// Its id.
    pub id: String,
    /// The task it belongs to.
    pub task_id: String,
    /// Its state.
    pub state: WindowState,
    /// A turn is running.
    pub busy: bool,
    /// The last time it did anything.
    pub last_activity: Ms,
    /// When its running turn started; none while no turn runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_since: Option<Ms>,
    /// When its latest turn started, kept when the turn ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_turn: Option<Ms>,
    /// `claude agents` says it waits on the person in its own dialog: what the core made of it.
    /// Kept per window, so another window of the same task does not wipe it (a window waiting two
    /// days was taken as at work, the other window said "not waiting").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<InWindow>,
    /// Its turn ended with work left running (background commands, subagents): the task counts as
    /// at work until a new turn starts or the window goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<BackgroundWork>,
    /// Being set going again by CouchShip since then: stopped and handed to the desktop app before
    /// its first turn was over, or woken there for words from a phone. The task counts as at work
    /// meanwhile, whatever the window says (the hand-over put it down as not at work for three
    /// seconds, "running" gone from the phone). The core sets it and takes it off
    /// ([`Ledger::window_starting`]); it goes with the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starting: Option<Ms>,
    /// What it was before it was shown open for being woken (put away, closed): what it goes back to
    /// when it does not come up ([`Ledger::window_not_started`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starting_was: Option<WindowState>,
    /// The last time it was heard from as it worked: a step of any tool, a helper's step, a piece
    /// of its answer, its question answered ([`Ledger::window_active`]). "N minutes without response" counts
    /// from the later of this and `last_activity`; nothing else reads it (`last_activity` is what
    /// the lists sort by and what a card gone back to its window is found by).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heard: Option<Ms>,
    /// When its latest turn ended in an error ([`Ledger::turn_failed`]); gone from its next turn on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<Ms>,
}

/// What starts the branch half of the key of a task that is its own whatever its project and
/// branch ([`Ledger::window_seen_alone`]); the window's id follows.
const OWN: &str = "\u{1}";
/// The same for a window on its project's main line ([`WindowInfo::mainline`]): one conversation
/// one task, until the window moves off the main line.
const MAIN: &str = "\u{2}";

/// One task.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskRow {
    /// The computer it is on.
    pub device: String,
    /// The task as the phones see it.
    pub task: Task,
    /// Project and branch; for a window without a branch, the window; for a task of its own,
    /// [`OWN`] and the window.
    key: (String, String),
}

/// Who decided a card, as the ledger keeps it. A phone is told "on phone" or "by other phone"
/// depending on whether it is that phone ([`Ledger::patch_for`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Decided {
    /// Answered on the computer.
    Pc,
    /// Answered on this phone.
    Phone(String),
    /// Waited too long.
    Expired,
    /// Its window went away.
    WindowGone,
}

/// Where a card is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CardState {
    /// Waiting.
    Open,
    /// A phone answered first; the plugin has not taken the answer yet.
    Answering {
        /// The phone.
        phone: String,
        /// Its answer's `msg_id`, then any later ones from the same phone, which share its fate.
        msgs: Vec<String>,
        /// The answer.
        choice: String,
    },
    /// The plugin took the phone's answer.
    Applied {
        /// The phone.
        phone: String,
    },
    /// Decided otherwise.
    Closed(Decided),
}

/// One card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardRow {
    /// The computer it is on.
    pub device: String,
    /// The window that asked.
    pub window: String,
    /// The card as the phones see it.
    pub card: Card,
    /// Where it is.
    pub state: CardState,
}

// ---------------------------------------------------------------- changes

#[derive(Debug, Clone, PartialEq)]
// As with `Op`: a change holds a few ops for a moment; boxing would buy nothing.
#[allow(clippy::large_enum_variant)]
enum LOp {
    Upsert(Upsert),
    RemoveCard(String, Decided),
    RemoveTask(String),
    Computer(Computer),
}

/// One version's changes. Rendered for each phone by [`Ledger::patch_for`].
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    /// The version they apply to.
    pub base_version: u64,
    /// The version after them.
    pub version: u64,
    ops: Vec<LOp>,
}

impl Change {
    /// A card came, changed or left: what the person waits on, told at once.
    pub fn has_card(&self) -> bool {
        self.ops
            .iter()
            .any(|o| matches!(o, LOp::Upsert(Upsert::Cards(_)) | LOp::RemoveCard(..)))
    }
}

/// Which version last changed each task and card (2026-12-04). A phone that was away gets what
/// changed since the version it has, each thing once, as it is now ([`Ledger::patches_since`]):
/// not every step in between, which piled up by the thousand for a phone in a pocket.
#[derive(Debug, Default)]
pub struct Since {
    epoch: String,
    /// Complete for phones at this version or later.
    from: u64,
    to: u64,
    /// `true`: removed then.
    tasks: HashMap<String, (u64, bool)>,
    /// Why it left, if it did.
    cards: HashMap<String, (u64, Option<Decided>)>,
    computer: u64,
}

impl Since {
    /// Nothing changed yet after `version` of `epoch`.
    pub fn at(epoch: &str, version: u64) -> Since {
        Since {
            epoch: epoch.into(),
            from: version,
            to: version,
            ..Since::default()
        }
    }

    /// Takes note of a change of the ledger of `epoch`. One that does not follow the last starts
    /// over.
    pub fn note(&mut self, epoch: &str, c: &Change) {
        if self.epoch != epoch || self.to != c.base_version {
            *self = Since {
                epoch: epoch.into(),
                from: c.base_version,
                ..Since::default()
            };
        }
        self.to = c.version;
        for o in &c.ops {
            match o {
                LOp::Upsert(Upsert::Tasks(t)) => {
                    self.tasks.insert(t.id.clone(), (c.version, false));
                }
                LOp::Upsert(Upsert::Cards(x)) => {
                    self.cards.insert(x.id.clone(), (c.version, None));
                }
                LOp::RemoveTask(id) => {
                    self.tasks.insert(id.clone(), (c.version, true));
                }
                LOp::RemoveCard(id, why) => {
                    self.cards
                        .insert(id.clone(), (c.version, Some(why.clone())));
                }
                LOp::Computer(_) => self.computer = c.version,
            }
        }
    }
}

// ---------------------------------------------------------------- mirrors

/// What is known of another computer's ledger. Read only: it changes only by that computer's
/// snapshots and patches, under the phone's rules.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mirror {
    snapshot: Snapshot,
}

impl Mirror {
    /// That ledger's epoch.
    pub fn epoch(&self) -> &str {
        &self.snapshot.epoch
    }
    /// That ledger's version.
    pub fn version(&self) -> u64 {
        self.snapshot.version
    }
    /// Its computer.
    pub fn computer(&self) -> Option<&Computer> {
        self.snapshot.computer.as_ref()
    }
    /// Its tasks.
    pub fn tasks(&self) -> &[Task] {
        &self.snapshot.tasks
    }
    /// Its cards.
    pub fn cards(&self) -> &[Card] {
        &self.snapshot.cards
    }

    fn apply(&mut self, ops: &[Op]) {
        let s = &mut self.snapshot;
        for op in ops {
            match op {
                Op::Upsert(Upsert::Cards(c)) => put(&mut s.cards, c.clone(), |x| &x.id),
                Op::Upsert(Upsert::Tasks(t)) => put(&mut s.tasks, t.clone(), |x| &x.id),
                Op::Remove {
                    coll: Coll::Cards,
                    id,
                    ..
                } => s.cards.retain(|x| &x.id != id),
                Op::Remove {
                    coll: Coll::Tasks,
                    id,
                    ..
                } => s.tasks.retain(|x| &x.id != id),
                Op::Set(SetComputer::Computer(c)) => s.computer = Some(c.clone()),
            }
        }
    }
}

fn put<T>(v: &mut Vec<T>, item: T, id: impl Fn(&T) -> &String) {
    match v.iter().position(|x| id(x) == id(&item)) {
        Some(i) => v[i] = item,
        None => v.push(item),
    }
}

// ---------------------------------------------------------------- the ledger

/// This computer's ledger, plus read-only mirrors of others. Serializes for the core's store;
/// changes and results not yet taken are not part of it (the core takes them every step).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ledger {
    me: String,
    epoch: String,
    version: u64,
    /// Ids are `{kind}_{n}_{epoch}_{device}`: unique in the account, never reused across epochs
    /// (an answer to a card of an old epoch must not hit a new one).
    next_id: u64,
    computer: Option<Computer>,
    windows: Vec<WindowRow>,
    tasks: Vec<TaskRow>,
    cards: Vec<CardRow>,
    #[serde(skip)]
    changes: Vec<Change>,
    #[serde(skip)]
    results: Vec<AnswerResult>,
    mirrors: BTreeMap<String, Mirror>,
    /// Projects a new task can start in (second batch): the folders windows worked in.
    #[serde(default)]
    projects: Vec<Project>,
    /// What a core of 2026-12-05 (0.1.32) left wrong is put right: done once, by the core
    /// ([`Ledger::fixed_1205`]).
    #[serde(default)]
    fixed_1205: bool,
    /// The same for what 0.1.33 left: tasks split off under the project's name ([`Ledger::restore_split_names`]).
    #[serde(default)]
    fixed_1205b: bool,
}

/// Which window state a task shows when it has several: the liveliest.
fn rank(s: WindowState) -> u8 {
    match s {
        WindowState::Open => 3,
        WindowState::Stopped => 2,
        WindowState::Collapsed => 1,
        WindowState::Closed => 0,
    }
}

impl Ledger {
    /// A new, empty ledger at version 1. `epoch` is new for every rebuild (the core picks it at random).
    pub fn new(me: &str, epoch: &str, _now: Ms) -> Ledger {
        Ledger {
            me: me.into(),
            epoch: epoch.into(),
            version: 1,
            next_id: 0,
            computer: None,
            windows: vec![],
            tasks: vec![],
            cards: vec![],
            changes: vec![],
            results: vec![],
            mirrors: BTreeMap::new(),
            projects: vec![],
            fixed_1205: true,
            fixed_1205b: true,
        }
    }

    /// This computer's device id.
    pub fn device(&self) -> &str {
        &self.me
    }
    /// The epoch.
    pub fn epoch(&self) -> &str {
        &self.epoch
    }
    /// The version.
    pub fn version(&self) -> u64 {
        self.version
    }

    /// The whole ledger for a phone: our computer, cards still waiting, tasks. No mirrors.
    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            epoch: self.epoch.clone(),
            version: self.version,
            computer: self.computer.clone(),
            cards: self
                .cards
                .iter()
                .filter(|c| c.state == CardState::Open)
                .map(|c| c.card.clone())
                .collect(),
            tasks: self.tasks.iter().map(|t| t.task.clone()).collect(),
            projects: (!self.projects.is_empty()).then(|| {
                let mut p = self.projects.clone();
                p.sort_by(|a, b| b.last_used.cmp(&a.last_used).then(a.name.cmp(&b.name)));
                p
            }),
        }
    }

    /// A project a window worked in. True when the phones should get the whole ledger again: a new
    /// project, or one whose folder or repository changed. A later `last_used` alone is kept and
    /// goes out with the next whole ledger (projects rarely change).
    pub fn project_seen(&mut self, p: Project) -> bool {
        match self.projects.iter_mut().find(|x| x.id == p.id) {
            Some(x) => {
                let changed =
                    (&x.name, &x.path, x.git, x.exists) != (&p.name, &p.path, p.git, p.exists);
                *x = p;
                changed
            }
            None => {
                self.projects.push(p);
                true
            }
        }
    }

    /// The projects as kept, to fold old entries into their repositories (an older core listed
    /// each Claude Code worktree as a project of its own).
    pub fn projects_mut(&mut self) -> &mut Vec<Project> {
        &mut self.projects
    }

    /// The projects.
    pub fn projects(&self) -> &[Project] {
        &self.projects
    }

    /// A project by id; or by folder name, the most recently used, as a phone without the project
    /// list names it (it falls back to the tasks' projects).
    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|p| p.id == id).or_else(|| {
            self.projects
                .iter()
                .filter(|p| p.name == id)
                .max_by(|a, b| a.last_used.cmp(&b.last_used))
        })
    }

    /// A window got another id: `claude --bg` prints a short session id, the window's plugin
    /// says hello with the whole one (C15).
    pub fn window_renamed(&mut self, old: &str, new: &str) {
        if self.windows.iter().any(|w| w.id == new) {
            return;
        }
        if let Some(w) = self.windows.iter_mut().find(|w| w.id == old) {
            w.id = new.into();
        }
    }

    /// The changes since the last call, oldest first. Each is one version.
    pub fn take_changes(&mut self) -> Vec<Change> {
        std::mem::take(&mut self.changes)
    }

    /// A change as `phone` gets it: who answered a card is "this phone" or "another phone".
    pub fn patch_for(&self, c: &Change, phone: &str) -> Patch {
        Patch {
            epoch: self.epoch.clone(),
            base_version: c.base_version,
            version: c.version,
            to_version: None,
            ops: c
                .ops
                .iter()
                .map(|o| match o {
                    LOp::Upsert(u) => Op::Upsert(u.clone()),
                    LOp::Computer(x) => Op::Set(SetComputer::Computer(x.clone())),
                    LOp::RemoveTask(id) => Op::Remove {
                        coll: Coll::Tasks,
                        id: id.clone(),
                        reason: None,
                    },
                    LOp::RemoveCard(id, why) => Op::Remove {
                        coll: Coll::Cards,
                        id: id.clone(),
                        reason: Some(match why {
                            Decided::Pc => RemoveReason::AnsweredOnPc,
                            Decided::Phone(p) if p == phone => RemoveReason::AnsweredOnPhone,
                            Decided::Phone(_) => RemoveReason::AnsweredByOtherPhone,
                            Decided::Expired => RemoveReason::Expired,
                            Decided::WindowGone => RemoveReason::WindowGone,
                        }),
                    },
                })
                .collect(),
        }
    }

    /// What `phone`, at version `have`, lacks: one patch after another up to now, each at most
    /// about `budget` bytes of JSON, everything changed once and as it is now. `None` when that
    /// cannot be told from `s` (from before what it knows, another epoch) or one version's
    /// changes are too big for a patch: the whole ledger then.
    pub fn patches_since(
        &self,
        s: &Since,
        have: u64,
        phone: &str,
        budget: usize,
    ) -> Option<Vec<Patch>> {
        if have == self.version {
            return Some(vec![]);
        }
        if s.epoch != self.epoch || s.to != self.version || have < s.from || have > self.version {
            return None;
        }
        let mut ops: Vec<(u64, LOp)> = vec![];
        for (id, (v, gone)) in s.tasks.iter().filter(|(_, (v, _))| *v > have) {
            match self.task(id) {
                Some(t) if !gone => ops.push((*v, LOp::Upsert(Upsert::Tasks(t.clone())))),
                _ => ops.push((*v, LOp::RemoveTask(id.clone()))),
            }
        }
        for (id, (v, why)) in s.cards.iter().filter(|(_, (v, _))| *v > have) {
            match (why, self.cards.iter().find(|c| &c.card.id == id)) {
                (None, Some(c)) => ops.push((*v, LOp::Upsert(Upsert::Cards(c.card.clone())))),
                (why, _) => ops.push((
                    *v,
                    LOp::RemoveCard(id.clone(), why.clone().unwrap_or(Decided::WindowGone)),
                )),
            }
        }
        if s.computer > have
            && let Some(c) = &self.computer
        {
            ops.push((s.computer, LOp::Computer(c.clone())));
        }
        // In the order things last changed: after each patch the phone has all there was up to
        // its version, so it can stop at any of them and ask on from there.
        ops.sort_by_key(|(v, _)| *v);
        let size = |o: &LOp| match o {
            LOp::Upsert(u) => serde_json::to_string(u).map_or(0, |x| x.len()),
            LOp::Computer(c) => serde_json::to_string(c).map_or(0, |x| x.len()),
            LOp::RemoveTask(_) | LOp::RemoveCard(..) => 120,
        };
        let mut out: Vec<Change> = vec![];
        let (mut cur, mut bytes, mut base, mut at) = (vec![], 0, have, have);
        let mut it = ops.into_iter().peekable();
        while let Some((v, o)) = it.next() {
            let (mut group, mut n) = (vec![o], 0);
            while let Some((_, o)) = it.next_if(|(w, _)| *w == v) {
                group.push(o);
            }
            n += group.iter().map(size).sum::<usize>();
            if n > budget {
                return None;
            }
            if bytes + n > budget {
                out.push(Change {
                    base_version: base,
                    version: at,
                    ops: std::mem::take(&mut cur),
                });
                (base, bytes) = (at, 0);
            }
            cur.extend(group);
            (bytes, at) = (bytes + n, v);
        }
        out.push(Change {
            base_version: base,
            version: self.version,
            ops: cur,
        });
        // Each says where they end, so the phone waits for the last before it shows any.
        Some(
            out.iter()
                .map(|c| Patch {
                    to_version: Some(self.version),
                    ..self.patch_for(c, phone)
                })
                .collect(),
        )
    }

    /// After a stop that was not clean: the last versions given to the phones may be past what was
    /// written. Skipping well past them, no version is ever used for two different things; the
    /// phones see a gap and ask.
    pub fn skip_versions(&mut self) {
        self.version += 1_000_000;
    }

    /// This computer, if known.
    pub fn computer(&self) -> Option<&Computer> {
        self.computer.as_ref()
    }

    /// The ledger for the store without its windows, tasks and cards (a row each there): JSON.
    pub fn save_base(&self) -> String {
        #[derive(Serialize)]
        struct Base<'a> {
            me: &'a str,
            epoch: &'a str,
            version: u64,
            next_id: u64,
            computer: &'a Option<Computer>,
            mirrors: &'a BTreeMap<String, Mirror>,
            projects: &'a [Project],
            fixed_1205: bool,
            fixed_1205b: bool,
        }
        serde_json::to_string(&Base {
            me: &self.me,
            epoch: &self.epoch,
            version: self.version,
            next_id: self.next_id,
            computer: &self.computer,
            mirrors: &self.mirrors,
            projects: &self.projects,
            fixed_1205: self.fixed_1205,
            fixed_1205b: self.fixed_1205b,
        })
        .expect("the ledger serializes")
    }

    /// Answer results to send since the last call, in order.
    pub fn take_results(&mut self) -> Vec<AnswerResult> {
        std::mem::take(&mut self.results)
    }

    /// Starts over: a new epoch, version 1, no windows, tasks or cards. Changes not yet taken are
    /// dropped (they belong to the old epoch). Mirrors are other computers' and stay.
    pub fn rebuild(&mut self, epoch: &str) {
        self.epoch = epoch.into();
        self.version = 1;
        self.windows.clear();
        self.tasks.clear();
        self.cards.clear();
        self.changes.clear();
    }

    fn commit(&mut self, ops: Vec<LOp>) {
        if ops.is_empty() {
            return;
        }
        let base = self.version;
        self.version += 1;
        self.changes.push(Change {
            base_version: base,
            version: self.version,
            ops,
        });
    }

    fn new_id(&mut self, kind: &str) -> String {
        self.next_id += 1;
        format!("{kind}_{}_{}_{}", self.next_id, self.epoch, self.me)
    }

    /// The computer's name and use, for the phones. The archived projects are the ledger's own
    /// ([`Ledger::set_archived`]) and stay as they are.
    pub fn set_computer(&mut self, mut c: Computer) {
        c.archived_projects = self
            .computer
            .as_ref()
            .and_then(|x| x.archived_projects.clone());
        self.put_computer(c);
    }

    fn put_computer(&mut self, c: Computer) {
        if self.computer.as_ref() == Some(&c) {
            return;
        }
        self.computer = Some(c.clone());
        self.commit(vec![LOp::Computer(c)]);
    }

    // ------------------------------------------------------------ windows and tasks

    /// A window the plugin reports. Its task is the one it was in (the same conversation opened
    /// again), else a new one, whatever other task is on its project and branch. Returns the task's
    /// id.
    pub fn window_seen(&mut self, w: WindowInfo, now: Ms) -> String {
        self.window_seen_as(w, false, now)
    }

    /// A window that is a task of its own whatever its project and branch: a copy carried on from
    /// a window stopped on the computer (`task.fork`, C16). Returns the new task's id.
    pub fn window_seen_alone(&mut self, w: WindowInfo, now: Ms) -> String {
        self.window_seen_as(w, true, now)
    }

    /// A window carrying on a task's conversation (brought back under a new id, C16): in that
    /// task, whatever its project and branch (a task of its own, or of the main line, would
    /// otherwise get another task). Returns the task's id.
    pub fn window_seen_in(&mut self, task_id: &str, w: WindowInfo, now: Ms) -> String {
        if self.window(&w.window).is_some() || self.task(task_id).is_none() {
            return self.window_seen(w, now);
        }
        self.windows.push(WindowRow {
            device: self.me.clone(),
            id: w.window,
            task_id: task_id.into(),
            state: WindowState::Open,
            busy: false,
            last_activity: now,
            turn_since: None,
            last_turn: None,
            waiting: None,
            background: None,
            starting: None,
            starting_was: None,
            heard: None,
            failed: None,
        });
        let ops = self.refresh(task_id).into_iter().collect();
        self.commit(ops);
        task_id.into()
    }

    /// A known window into `task_id`: one that carries that task's conversation on under a new
    /// id whose plugin said hello before the start was known (2026-12-09), so it was taken for a
    /// window of its folder's branch. The task it leaves goes when nothing is left in it and no
    /// card of it is open. Whether it moved.
    pub fn window_into(&mut self, task_id: &str, window: &str) -> bool {
        let Some(i) = self.windows.iter().position(|x| x.id == window) else {
            return false;
        };
        let old = self.windows[i].task_id.clone();
        if old == task_id || self.task(task_id).is_none() {
            return false;
        }
        self.windows[i].task_id = task_id.into();
        let mut ops: Vec<LOp> = self.refresh(task_id).into_iter().collect();
        let empty = !self.windows.iter().any(|x| x.task_id == old);
        let carded = self.cards.iter().any(|c| {
            c.card.task_id == old
                && matches!(c.state, CardState::Open | CardState::Answering { .. })
        });
        if empty && !carded {
            self.tasks.retain(|t| t.task.id != old);
            ops.push(LOp::RemoveTask(old));
        } else {
            ops.extend(self.refresh(&old));
        }
        self.commit(ops);
        true
    }

    /// A conversation from before CouchShip saw it (read with the official SDK's `listSessions`
    /// when the core starts): a closed window, in the task of its project and branch as any window,
    /// or a new task under its title that started at `started`. Its last activity is `last`.
    /// History only: not at work, nothing new to look at, no card; a new task is marked `history`
    /// (not in the home page's "recent tasks") until a window of it opens. `None` when the window
    /// is known already (nothing changes).
    pub fn history_seen(&mut self, w: WindowInfo, started: Ms, last: Ms) -> Option<String> {
        if self.window(&w.window).is_some() {
            return None;
        }
        Some(self.window_seen_full(w, false, Some(started), last))
    }

    /// A window that came in from before CouchShip with the wrong last activity (the file's time,
    /// 2026-12-08): set to `last`, while its task is still history and the window closed; the task
    /// takes it as when it last worked. Whether it changed.
    pub fn history_retime(&mut self, window: &str, last: Ms) -> bool {
        let Some(w) = self.windows.iter().find(|w| w.id == window) else {
            return false;
        };
        let task_id = w.task_id.clone();
        let history = self.task(&task_id).is_some_and(|t| t.history);
        if !history || w.state != WindowState::Closed || w.last_activity == last {
            return false;
        }
        if let Some(w) = self.windows.iter_mut().find(|w| w.id == window) {
            w.last_activity = last;
        }
        // Its last turn was taken from the same wrong time: worked out again from its windows.
        if let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) {
            t.task.last_turn_at = None;
        }
        let ops = self.refresh(&task_id).into_iter().collect();
        self.commit(ops);
        true
    }

    fn window_seen_as(&mut self, w: WindowInfo, alone: bool, now: Ms) -> String {
        self.window_seen_full(w, alone, None, now)
    }

    /// `past`: a window from before CouchShip ([`Ledger::history_seen`]), closed, its task started
    /// then; `now` is its last activity.
    fn window_seen_full(
        &mut self,
        w: WindowInfo,
        alone: bool,
        past: Option<Ms>,
        now: Ms,
    ) -> String {
        if let Some(i) = self.windows.iter().position(|x| x.id == w.window) {
            let task_id = self.windows[i].task_id.clone();
            // Known before it was said to be its own (2026-12-09 on one computer: a new
            // task's plugin said hello before `claude --bg` had named it, and it was taken for a
            // window of its folder's branch): the task it has to itself is its own from now on,
            // as if it had been seen in the usual order ([`Ledger::window_moved`] keeps it apart).
            // Put with other windows (its folder's branch had a task): taken out into its own.
            if alone && self.windows.iter().filter(|x| x.task_id == task_id).count() > 1 {
                let row = self.windows.remove(i);
                let task = self.window_seen_full(w, true, past, now);
                if let Some(r) = self.windows.iter_mut().find(|x| x.id == row.id) {
                    r.state = row.state;
                    r.busy = row.busy;
                    r.background = row.background.clone();
                }
                let mut ops: Vec<LOp> = self.refresh(&task).into_iter().collect();
                ops.extend(self.refresh(&task_id));
                self.commit(ops);
                return task;
            }
            if alone {
                let own = format!("{OWN}{}", w.window);
                if let Some(t) = self
                    .tasks
                    .iter_mut()
                    .find(|t| t.task.id == task_id && t.key.1 != own)
                {
                    t.key.1 = own;
                    let next = t.task.clone();
                    self.commit(vec![LOp::Upsert(Upsert::Tasks(next))]);
                }
            }
            if matches!(
                self.windows[i].state,
                WindowState::Closed | WindowState::Collapsed
            ) {
                self.windows[i].state = WindowState::Open;
                self.windows[i].last_activity = now;
                let ops = self.refresh(&task_id).into_iter().collect();
                self.commit(ops);
            }
            return task_id;
        }
        // One conversation, one task: a new window is a task of its own even on a branch another
        // task is on. It used to go into the task of its project and branch, and a window opened
        // days later on that branch brought the old task up as today's. The same conversation
        // opened again is the same window (above), so the same task.
        let key = (
            w.project.clone(),
            match (&w.branch, alone) {
                // Its own whatever it does later: [`Ledger::window_moved`] keeps it apart.
                (_, true) => format!("{OWN}{}", w.window),
                (Some(_), false) if w.mainline => format!("{MAIN}{}", w.window),
                (_, false) => format!("{OWN}{}", w.window),
            },
        );
        let task_id = match self.tasks.iter().find(|t| t.key == key) {
            Some(t) => t.task.id.clone(),
            None => {
                let id = self.new_id("t");
                let name = w
                    .name
                    .clone()
                    .or_else(|| w.branch.clone())
                    .unwrap_or_else(|| w.project.clone());
                self.tasks.push(TaskRow {
                    device: self.me.clone(),
                    key,
                    task: Task {
                        id: id.clone(),
                        name,
                        project: w.project.clone(),
                        branch: w.branch.clone(),
                        stage: Stage::Doing,
                        busy: false,
                        window: WindowState::Open,
                        tier: Tier::Ask,
                        last_activity: iso(now),
                        windows: Some(vec![]),
                        last_command: None,
                        asked: None,
                        running: None,
                        away_until: None,
                        mode: None,
                        git: TaskGit::default(),
                        model: TaskModel::default(),
                        waiting_in_window: None,
                        in_window: None,
                        usage: None,
                        turn_since: None,
                        last_turn_at: None,
                        quiet_since: None,
                        failed_at: None,
                        background: None,
                        started_at: Some(iso(past.unwrap_or(now))),
                        checklist: None,
                        hidden: false,
                        unseen: false,
                        pinned: false,
                        parent: None,
                        history: past.is_some(),
                    },
                });
                id
            }
        };
        self.windows.push(WindowRow {
            device: self.me.clone(),
            id: w.window,
            task_id: task_id.clone(),
            state: if past.is_some() {
                WindowState::Closed
            } else {
                WindowState::Open
            },
            busy: false,
            last_activity: now,
            turn_since: None,
            last_turn: None,
            waiting: None,
            background: None,
            starting: None,
            starting_was: None,
            heard: None,
            failed: None,
        });
        // A new task always gets its upsert (refresh compares with the row just pushed).
        let ops = match self.refresh(&task_id) {
            Some(op) => vec![op],
            None => vec![LOp::Upsert(Upsert::Tasks(
                self.task(&task_id).unwrap().clone(),
            ))],
        };
        self.commit(ops);
        task_id
    }

    /// A window's working folder moved (C22: the desktop app starts a session in a spare folder,
    /// then moves it to the one picked; `/cd`). Its task follows the new project and branch, in
    /// place (same id, so its cards and the phones' screens stay with it; a name the person gave
    /// stays, the automatic one follows). One conversation is one task wherever it goes: it is
    /// never put into the task of the branch it moved to (first for tasks started from CouchShip,
    /// before, a window moved onto an old task's branch went into that task and brought it up as
    /// today's). Returns the window's task now, `None` when nothing changed.
    pub fn window_moved(&mut self, w: WindowInfo, now: Ms) -> Option<String> {
        let i = self.windows.iter().position(|x| x.id == w.window)?;
        let old = self.windows[i].task_id.clone();
        let ti = self.tasks.iter().position(|t| t.task.id == old)?;
        let t = &mut self.tasks[ti];
        if t.task.project == w.project && t.task.branch == w.branch {
            return None;
        }
        // A task kept from an older version with other windows in it (they were put together by
        // branch): only the window that moved leaves, into a task of its own (its conversation is
        // one task); the task keeps its other windows where they are, as before.
        if self.windows.iter().filter(|x| x.task_id == old).count() > 1 {
            let row = self.windows.remove(i);
            let task = self.window_seen_as(w, false, now);
            if let Some(r) = self.windows.iter_mut().find(|x| x.id == row.id) {
                r.state = row.state;
                r.busy = row.busy;
                r.background = row.background.clone();
            }
            let mut ops: Vec<LOp> = self.refresh(&task).into_iter().collect();
            ops.extend(self.refresh(&old));
            self.commit(ops);
            return Some(task);
        }
        let t = &mut self.tasks[ti];
        let automatic =
            t.task.branch.as_deref() == Some(t.task.name.as_str()) || t.task.name == t.task.project;
        // A task of its own (started from CouchShip, a copy carried on) stays so; one on the main
        // line keeps the main line's mark while it is there (the main-line splitting below).
        let own = t.key.1.starts_with(OWN);
        t.key = (
            w.project.clone(),
            if w.mainline && w.branch.is_some() && !own {
                format!("{MAIN}{}", w.window)
            } else {
                format!("{OWN}{}", w.window)
            },
        );
        t.task.project = w.project.clone();
        t.task.branch = w.branch.clone();
        if automatic {
            t.task.name = shown_name(
                &w.name
                    .clone()
                    .or_else(|| w.branch.clone())
                    .unwrap_or_else(|| w.project.clone()),
            );
        }
        let next = t.task.clone();
        self.commit(vec![LOp::Upsert(Upsert::Tasks(next))]);
        Some(old)
    }

    /// Recomputes a task from its windows; the upsert if it changed.
    fn refresh(&mut self, task_id: &str) -> Option<LOp> {
        let ws: Vec<&WindowRow> = self
            .windows
            .iter()
            .filter(|w| w.task_id == task_id)
            .collect();
        let t = self.tasks.iter_mut().find(|t| t.task.id == task_id)?;
        let mut next = t.task.clone();
        next.windows = Some(ws.iter().map(|w| w.id.clone()).collect());
        // Work left running after the turn keeps it at work: the pages list it under "working" with
        // what it waits for, not as finished.
        let behind: Vec<&BackgroundWork> = ws
            .iter()
            .filter(|w| !w.busy && w.state == WindowState::Open)
            .filter_map(|w| w.background.as_ref())
            .collect();
        // Being set going again by CouchShip counts as at work.
        let at_work = ws.iter().any(|w| w.busy || w.starting.is_some());
        next.busy = at_work || !behind.is_empty();
        next.background = if at_work || behind.is_empty() {
            None
        } else {
            Some(BackgroundWork {
                n: behind.iter().map(|b| b.n).sum(),
                what: behind.iter().find_map(|b| b.what.clone()),
                since: behind.iter().filter_map(|b| b.since.clone()).min(),
                items: behind
                    .iter()
                    .flat_map(|b| b.items.iter().cloned())
                    .take(5)
                    .collect(),
            })
        };
        // The longest-running turn of its windows (one window almost always).
        next.turn_since = ws
            .iter()
            .filter(|w| w.busy)
            .filter_map(|w| w.turn_since)
            .min()
            .map(iso);
        if let Some(main) = ws.iter().max_by_key(|w| (rank(w.state), w.last_activity)) {
            next.window = main.state;
        }
        // From before CouchShip until a window of it is open.
        if next.history && ws.iter().any(|w| w.state != WindowState::Closed || w.busy) {
            next.history = false;
        }
        if let Some(last) = ws.iter().map(|w| w.last_activity).max() {
            next.last_activity = iso(last);
        }
        // Waiting on the person in its own dialog: any of its windows. The one shown is one not put
        // off ("not now"), the longest waiting first.
        let waits: Vec<&InWindow> = ws.iter().filter_map(|w| w.waiting.as_ref()).collect();
        next.in_window = waits
            .iter()
            .min_by(|a, b| {
                (a.later == Some(true))
                    .cmp(&(b.later == Some(true)))
                    .then(a.since.cmp(&b.since))
            })
            .map(|i| (*i).clone());
        next.waiting_in_window = waits.iter().any(|i| i.later != Some(true)).then_some(true);
        // "N minutes quiet": only windows at work and not waiting on the person; the one quiet
        // longest. None while the task waits on the person. Quiet since it was last heard from,
        // whatever it did then ([`Ledger::window_active`]).
        next.quiet_since = if next.waiting_in_window == Some(true) {
            None
        } else {
            ws.iter()
                .filter(|w| w.busy && w.state == WindowState::Open && w.waiting.is_none())
                .map(|w| w.last_activity.max(w.heard.unwrap_or(0)))
                .min()
                .map(iso)
        };
        // Stopped by an error, and nothing of it has started work since. At work again or waiting
        // on the person says more.
        next.failed_at = ws
            .iter()
            .filter_map(|w| w.failed)
            .max()
            .filter(|_| !next.busy && next.waiting_in_window != Some(true))
            .filter(|at| ws.iter().all(|w| w.last_turn.is_none_or(|t| t <= *at)))
            .map(iso);
        // When it last started work: kept when the turn ends.
        let kept = next.last_turn_at.as_deref().and_then(parse_iso);
        let latest = ws.iter().filter_map(|w| w.last_turn).max();
        match latest.max(kept) {
            Some(at) if Some(at) != kept => next.last_turn_at = Some(iso(at)),
            Some(_) => {}
            // At work, its start not seen: its first activity.
            None if next.busy => {
                next.last_turn_at = next
                    .started_at
                    .clone()
                    .or_else(|| next.turn_since.clone())
                    .or_else(|| Some(next.last_activity.clone()));
            }
            // Never started work since CouchShip saw it: its last activity, so every task has one
            // (the phones take a task without it as from an older computer).
            None => next.last_turn_at = Some(next.last_activity.clone()),
        }
        if next == t.task {
            return None;
        }
        t.task = next.clone();
        Some(LOp::Upsert(Upsert::Tasks(next)))
    }

    fn touch(&mut self, window: &str, f: impl FnOnce(&mut WindowRow) -> bool) -> Vec<LOp> {
        let Some(w) = self.windows.iter_mut().find(|w| w.id == window) else {
            return vec![];
        };
        if !f(w) {
            return vec![];
        }
        let task_id = w.task_id.clone();
        self.refresh(&task_id).into_iter().collect()
    }

    /// Tasks kept from before `started_at` was in the ledger get it from their details. `at` gives
    /// a task's, by its id.
    pub fn fill_started(&mut self, at: impl Fn(&str) -> Option<String>) {
        let mut ops = vec![];
        for t in self
            .tasks
            .iter_mut()
            .filter(|t| t.task.started_at.is_none())
        {
            if let Some(when) = at(&t.task.id) {
                t.task.started_at = Some(when);
                ops.push(LOp::Upsert(Upsert::Tasks(t.task.clone())));
            }
        }
        if !ops.is_empty() {
            self.commit(ops);
        }
    }

    /// A window that was open when CouchShip came: its task took the moment CouchShip first saw it
    /// as when it started; Claude Code's own record says when the session really began. Only ever
    /// earlier. Whether it changed.
    pub fn started_earlier(&mut self, task_id: &str, at: Ms) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        let now = t.task.started_at.as_deref().and_then(parse_iso);
        if now.is_some_and(|n| n <= at) {
            return false;
        }
        t.task.started_at = Some(iso(at));
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// A ledger kept by an older core, brought up to date once it is loaded:
    /// - a task's `in_window` goes to the window it came from, now that waits are kept per window;
    /// - a task without `last_turn_at` gets its last activity, quietly: the phones take the same
    ///   when it is missing;
    /// - a task of a project's main line (its key is the project's main branch) is split, one task
    ///   per window (sixteen unrelated windows were one task). The first window keeps the task, its
    ///   conversation and its name; each other window becomes a task of its own with its cards.
    ///   Each gets the project's name until the core names it from its own conversation or its
    ///   window's title comes (never the old task's name: unrelated talks were folded into
    ///   "daily suggestions" by it).
    ///
    /// Returns the tasks split off, `(old task, new task, window)`. Run again, it changes nothing.
    pub fn upgrade(&mut self) -> Vec<(String, String, String)> {
        // Waits: from the task to the window it came from.
        let waits: Vec<(String, InWindow)> = self
            .tasks
            .iter()
            .filter_map(|t| Some((t.task.id.clone(), t.task.in_window.clone()?)))
            .collect();
        for (task, info) in waits {
            let mine = |w: &WindowRow| w.task_id == task;
            if self.windows.iter().any(|w| mine(w) && w.waiting.is_some()) {
                continue;
            }
            let short = info.short_id.clone().unwrap_or_default();
            let pick = self
                .windows
                .iter()
                .position(|w| mine(w) && !short.is_empty() && w.id.starts_with(&short))
                .or_else(|| {
                    self.windows
                        .iter()
                        .position(|w| mine(w) && w.busy && w.state == WindowState::Open)
                })
                .or_else(|| {
                    self.windows
                        .iter()
                        .position(|w| mine(w) && w.state != WindowState::Closed)
                })
                .or_else(|| self.windows.iter().position(mine));
            if let Some(i) = pick {
                self.windows[i].waiting = Some(info);
            }
        }
        for t in self
            .tasks
            .iter_mut()
            .filter(|t| t.task.last_turn_at.is_none())
        {
            t.task.last_turn_at = Some(t.task.last_activity.clone());
        }
        // The main line: one task per window.
        let mut split = vec![];
        let mut ops = vec![];
        let main_tasks: Vec<String> = self
            .tasks
            .iter()
            .filter(|t| {
                let b = &t.key.1;
                let special = b.starts_with('\0') || b.starts_with(OWN) || b.starts_with(MAIN);
                let main = match t.task.git.main_branch.as_deref() {
                    Some(m) => b == m,
                    None => b == "main" || b == "master",
                };
                !special && main && t.task.branch.as_deref() == Some(b.as_str())
            })
            .map(|t| t.task.id.clone())
            .collect();
        for old in main_tasks {
            let ids: Vec<String> = self
                .windows
                .iter()
                .filter(|w| w.task_id == old)
                .map(|w| w.id.clone())
                .collect();
            let ti = self.tasks.iter().position(|t| t.task.id == old).unwrap();
            let first = ids.first().cloned().unwrap_or_else(|| old.clone());
            self.tasks[ti].key.1 = format!("{MAIN}{first}");
            if ids.len() < 2 {
                continue;
            }
            let base = self.tasks[ti].task.clone();
            for wid in &ids[1..] {
                let id = self.new_id("t");
                let w = self.windows.iter_mut().find(|w| &w.id == wid).unwrap();
                w.task_id = id.clone();
                let since = w.turn_since.unwrap_or(w.last_activity).min(w.last_activity);
                let mut t = base.clone();
                t.id = id.clone();
                // Its own name comes from its own conversation (the core, [`Ledger::rename_split`])
                // or its window's title; till then the project's, which either replaces.
                t.name = base.project.clone();
                t.windows = Some(vec![wid.clone()]);
                t.last_command = None;
                t.asked = None;
                t.running = None;
                t.usage = None;
                t.checklist = None;
                t.in_window = None;
                t.waiting_in_window = None;
                t.turn_since = None;
                t.quiet_since = None;
                t.failed_at = None;
                t.background = w.background.clone();
                t.started_at = Some(iso(since));
                t.last_turn_at = Some(iso(w.last_turn.or(w.turn_since).unwrap_or(w.last_activity)));
                self.tasks.push(TaskRow {
                    device: self.me.clone(),
                    key: (base.project.clone(), format!("{MAIN}{wid}")),
                    task: t,
                });
                for c in self.cards.iter_mut().filter(|c| &c.window == wid) {
                    c.card.task_id = id.clone();
                    if matches!(c.state, CardState::Open | CardState::Answering { .. }) {
                        ops.push(LOp::Upsert(Upsert::Cards(c.card.clone())));
                    }
                }
                self.refresh(&id);
                ops.push(LOp::Upsert(Upsert::Tasks(self.task(&id).unwrap().clone())));
                split.push((old.clone(), id, wid.clone()));
            }
            // What ran in a window split off is not the old task's any more.
            let keeper_busy = self.windows.iter().any(|w| w.task_id == old && w.busy);
            if !keeper_busy {
                self.tasks[ti].task.running = None;
            }
            self.refresh(&old);
            ops.push(LOp::Upsert(Upsert::Tasks(self.task(&old).unwrap().clone())));
        }
        self.commit(ops);
        split
    }

    /// Whether what a core of 2026-12-05 (0.1.32) left wrong was put right; see
    /// [`Ledger::mark_fixed_1205`].
    pub fn fixed_1205(&self) -> bool {
        self.fixed_1205
    }

    /// Put right: not done again.
    pub fn mark_fixed_1205(&mut self) {
        self.fixed_1205 = true;
    }

    /// Tasks of a project's main line with the same name, two or more of a project and name: what
    /// a core of 2026-12-05 (0.1.32) split off under the old task's name.
    pub fn same_name_main_groups(&self) -> Vec<Vec<String>> {
        let mut by: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
        for t in self.tasks.iter().filter(|t| t.key.1.starts_with(MAIN)) {
            by.entry((t.task.project.clone(), t.task.name.clone()))
                .or_default()
                .push(t.task.id.clone());
        }
        by.into_values().filter(|v| v.len() > 1).collect()
    }

    /// A task split off the main line gets its own name: what the person first said in it (`asked`
    /// too). Without such words, a window still open gets the project's name, which its own title
    /// replaces; a closed one keeps `old_name`, the task it was split from (2026-12-05: windows
    /// that run by themselves, a daily suggestion, a job every 30 minutes, say nothing of the
    /// person's; under the project's name they were hundreds of rows no longer folded into one).
    /// False when nothing changed.
    pub fn rename_split(&mut self, task_id: &str, said: Option<&str>, old_name: &str) -> bool {
        let open = self
            .windows
            .iter()
            .any(|w| w.task_id == task_id && w.state == WindowState::Open);
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        let line = said.and_then(said_line);
        let name = match &line {
            Some(l) => l.chars().take(40).collect(),
            None if open => t.task.project.clone(),
            None => old_name.to_string(),
        };
        if t.task.name == name && t.task.asked == line {
            return false;
        }
        t.task.name = name;
        t.task.asked = line;
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// Once, for what a core of 0.1.33 left: tasks of the main line split off, under the project's
    /// name with nothing the person said and no window open, get back the name of the task they
    /// were split from. That one is the earliest started task of the main line of the same project
    /// with a name of its own, made before them (the split tasks' ids come after it). Returns how
    /// many were renamed. Names made before the computer's note about a phone's files was left out
    /// of them: the person's words only, on one line. Returns how many changed.
    pub fn clean_names(&mut self) -> usize {
        let mut ops = vec![];
        for t in &mut self.tasks {
            if t.task.name.contains("I sent") || t.task.name.contains('\n') {
                let name = shown_name(&t.task.name);
                if name != t.task.name {
                    t.task.name = name;
                    ops.push(LOp::Upsert(Upsert::Tasks(t.task.clone())));
                }
            }
        }
        let n = ops.len();
        if n > 0 {
            self.commit(ops);
        }
        n
    }

    /// Once per store (the 12-05 fix): tasks on the main branch left named after their project get a
    /// name back from an earlier task in that project; returns how many changed.
    pub fn restore_split_names(&mut self) -> usize {
        if self.fixed_1205b {
            return 0;
        }
        self.fixed_1205b = true;
        let num = |id: &str| id.split('_').nth(1).and_then(|n| n.parse::<u64>().ok());
        let open: HashSet<&str> = self
            .windows
            .iter()
            .filter(|w| w.state == WindowState::Open)
            .map(|w| w.task_id.as_str())
            .collect();
        let main = |t: &TaskRow| t.key.1.starts_with(MAIN);
        let held: Vec<(String, String, u64)> = self
            .tasks
            .iter()
            .filter(|t| main(t) && t.task.name == t.task.project && t.task.asked.is_none())
            .filter(|t| !open.contains(t.task.id.as_str()))
            .filter_map(|t| Some((t.task.id.clone(), t.task.project.clone(), num(&t.task.id)?)))
            .collect();
        let mut first: HashMap<String, u64> = HashMap::new();
        for (_, p, n) in &held {
            let e = first.entry(p.clone()).or_insert(*n);
            *e = (*e).min(*n);
        }
        let mut names: HashMap<String, String> = HashMap::new();
        for (p, n) in &first {
            let from = self
                .tasks
                .iter()
                .filter(|t| main(t) && &t.task.project == p && t.task.name != t.task.project)
                .filter(|t| num(&t.task.id).is_some_and(|m| m < *n))
                .min_by(|a, b| a.task.started_at.cmp(&b.task.started_at));
            if let Some(t) = from {
                names.insert(p.clone(), t.task.name.clone());
            }
        }
        let mut ops = vec![];
        for (id, p, _) in held {
            let Some(name) = names.get(&p) else {
                continue;
            };
            if let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == id) {
                t.task.name = shown_name(name);
                ops.push(LOp::Upsert(Upsert::Tasks(t.task.clone())));
            }
        }
        let n = ops.len();
        self.commit(ops);
        n
    }

    /// When the task last started work, set back to `at` (a time made up by a look at `claude
    /// agents`), its windows too. False when nothing changed.
    pub fn set_last_turn(&mut self, task_id: &str, at: Ms) -> bool {
        for w in self.windows.iter_mut().filter(|w| w.task_id == task_id) {
            if w.last_turn.is_some_and(|l| l > at) {
                w.last_turn = Some(at);
            }
        }
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.last_turn_at.as_deref() == Some(iso(at).as_str()) {
            return false;
        }
        t.task.last_turn_at = Some(iso(at));
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// `claude agents` lists the window at work (or waiting on the person) while the ledger had it
    /// idle: at work now, but no turn is known to have started (a window waiting for two days came
    /// first on the tasks page after a restart). `last_turn_at` stays.
    pub fn turn_found(&mut self, window: &str, now: Ms) {
        let ops = self.touch(window, |w| {
            if w.busy && w.state == WindowState::Open {
                return false;
            }
            // No made-up start either: the window's own next turn start counts as one.
            w.busy = true;
            w.state = WindowState::Open;
            w.last_activity = now;
            true
        });
        self.commit(ops);
    }

    /// A turn started. A window stopped on the computer is open again: the person spoke there.
    pub fn turn_started(&mut self, window: &str, now: Ms) {
        let ops = self.touch(window, |w| {
            // "This turn N minutes" counts from the turn's start; a repeated start keeps it.
            // A new turn: what was left running woke it, or the person spoke.
            let behind = w.background.take().is_some() | w.failed.take().is_some();
            if w.busy && w.state == WindowState::Open {
                let fresh = w.turn_since.is_none();
                w.turn_since.get_or_insert(now);
                if fresh {
                    w.last_turn = Some(now);
                }
                return fresh || behind;
            }
            w.turn_since = Some(now);
            w.last_turn = Some(now);
            w.busy = true;
            w.state = WindowState::Open;
            w.last_activity = now;
            true
        });
        self.commit(ops);
    }

    /// A turn ended.
    pub fn turn_ended(&mut self, window: &str, now: Ms) {
        let ops = self.touch(window, |w| {
            let failed = w.failed.take().is_some();
            if !w.busy {
                return failed;
            }
            w.busy = false;
            w.turn_since = None;
            w.last_activity = now;
            true
        });
        self.commit(ops);
    }

    /// The turn that just ended ([`Ledger::turn_ended`] first) ended in an error: the task says so
    /// until something of it starts work again (two tasks cut off by a sign-in that ran out read
    /// "Done" and were gone from the home page).
    pub fn turn_failed(&mut self, window: &str, now: Ms) {
        let ops = self.touch(window, |w| {
            w.failed = Some(now);
            true
        });
        self.commit(ops);
    }

    /// What the window left running as its turn ended; `n` 0 takes it off. Kept until a new turn
    /// starts or the window goes, whichever comes first, whether this comes before or after the
    /// turn's end.
    pub fn background_left(&mut self, window: &str, n: u32, what: Option<String>, now: Ms) {
        self.background_pieces(window, n, what, vec![], now);
    }

    /// The same with each piece: a piece seen before keeps when it was first seen.
    pub fn background_pieces(
        &mut self,
        window: &str,
        n: u32,
        what: Option<String>,
        items: Vec<BackgroundPiece>,
        now: Ms,
    ) {
        let ops = self.touch(window, |w| {
            let before = w
                .background
                .as_ref()
                .map(|b| b.items.clone())
                .unwrap_or_default();
            let items = items
                .into_iter()
                .map(|mut p| {
                    let seen = before.iter().find(|b| b.id.is_some() && b.id == p.id);
                    p.since = seen
                        .and_then(|b| b.since.clone())
                        .or_else(|| Some(iso(now)));
                    p
                })
                .collect();
            let next = (n > 0).then(|| BackgroundWork {
                n,
                what: what.filter(|s| !s.trim().is_empty()),
                // Kept from the first report while the same work goes on.
                since: w
                    .background
                    .as_ref()
                    .and_then(|b| b.since.clone())
                    .or_else(|| Some(iso(now))),
                items,
            });
            if next == w.background {
                return false;
            }
            w.background = next;
            true
        });
        self.commit(ops);
    }

    /// One piece stopped from the phone or the Mac: off the list at once, before the window reports
    /// what is left.
    pub fn background_stopped(&mut self, window: &str, id: &str) {
        let ops = self.touch(window, |w| {
            let Some(b) = w.background.as_mut() else {
                return false;
            };
            let had = b.items.len();
            b.items.retain(|p| p.id.as_deref() != Some(id));
            if b.items.len() == had {
                return false;
            }
            b.n = b.n.saturating_sub(1);
            if b.n == 0 {
                w.background = None;
            } else if let Some(first) = b.items.first() {
                b.what = first.what.clone();
            }
            true
        });
        self.commit(ops);
    }

    /// The window's checklist tool did `change`: applied to its task's list. False when nothing
    /// changed.
    pub fn checklist_changed(&mut self, window: &str, change: &ChecklistChange, now: Ms) -> bool {
        let Some(task_id) = self.window(window).map(|w| w.task_id.clone()) else {
            return false;
        };
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        let next = apply_checklist(t.task.checklist.as_ref(), change, now);
        let same = match (&next, &t.task.checklist) {
            (Some(a), Some(b)) => a.items == b.items && a.truncated == b.truncated,
            (None, None) => true,
            _ => false,
        };
        if same {
            return false;
        }
        t.task.checklist = next;
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// Tasks that are over (merged, released, checked, or finished with nothing changed) and not
    /// at work: every step of their list is done. A window often stops ticking its own list (a
    /// terminal window checked 3 of 6 and did the rest without saying so): the home page said the
    /// task was merged, its page still said "3/6, on step 5" (a task that has ended now counts all
    /// steps as done). A list changed after the merge is new work and is left as it is. The ids
    /// changed.
    pub fn finish_checklists(&mut self) -> Vec<String> {
        let mut ops = Vec::new();
        let mut done = Vec::new();
        for t in self.tasks.iter_mut() {
            let over = matches!(
                t.task.stage,
                Stage::Merged | Stage::Released | Stage::Verified | Stage::NoChange
            );
            if !over || t.task.busy {
                continue;
            }
            let ended = t.task.git.merged_at.as_deref().and_then(parse_iso);
            let Some(c) = t.task.checklist.as_mut() else {
                continue;
            };
            if c.items.iter().all(|i| i.status == "completed") {
                continue;
            }
            let listed = parse_iso(&c.at);
            if let (Some(l), Some(e)) = (listed, ended)
                && l > e
            {
                continue;
            }
            for i in &mut c.items {
                i.status = "completed".into();
            }
            // Its time stays: the page puts a list done before the last turn back where it was,
            // folded into "checklist: all 6 steps done".
            done.push(t.task.id.clone());
            ops.push(LOp::Upsert(Upsert::Tasks(t.task.clone())));
        }
        if !ops.is_empty() {
            self.commit(ops);
        }
        done
    }

    /// The first thing the person said to the task (since install) becomes its `asked`, kept as
    /// one line of at most 120 characters. Later words leave it. False when nothing changed.
    pub fn asked(&mut self, task_id: &str, text: &str) -> bool {
        let Some(line) = said_line(text) else {
            return false;
        };
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.asked.is_some() {
            return false;
        }
        t.task.asked = Some(line);
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// What the task has used so far, for its row. Only a change the rows can show (another
    /// 10 000 tokens) is a new version, so a busy task does not send one per request. False
    /// when nothing changed.
    pub fn task_usage(&mut self, task_id: &str, usage: TaskUsage) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        let step = |u: &TaskUsage| u.tokens / 10_000;
        let same = t
            .task
            .usage
            .as_ref()
            .is_some_and(|u| step(u) == step(&usage) && u.usd.is_some() == usage.usd.is_some());
        if same || usage.tokens == 0 {
            return false;
        }
        t.task.usage = Some(usage);
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// The window's title from Claude Code's own list becomes its task's name, the same as in the
    /// Claude sidebar: the first real title only. A title Claude Code makes up later (after a merge
    /// said for the person, "website-invoice-request-flow merge") does not replace the one the
    /// person knows the task by; a stand-in name (the branch, the project) still gives way. False
    /// when nothing changed or there is no such window.
    pub fn window_named(&mut self, window: &str, name: &str) -> bool {
        let Some(task_id) = self.window(window).map(|w| w.task_id.clone()) else {
            return false;
        };
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.name == name {
            return false;
        }
        let stand_in = t.task.name.trim().is_empty()
            || t.task.branch.as_deref() == Some(t.task.name.as_str())
            || t.task.name == t.task.project;
        if !stand_in {
            return false;
        }
        t.task.name = shown_name(name);
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
        true
    }

    /// Closed cards raised more than `keep` ago leave the ledger (2700 closed cards, 9 MB, were
    /// written out again on every window event). The phones were told when each closed; what still
    /// looks at a closed card does so within minutes (a late answer, a card back after a restart).
    /// Kept: the newest closed card of each window not closed, for "waiting for you in the window" to know what
    /// its window still asks. Nothing goes to the phones. Returns how many left.
    pub fn forget_old_cards(&mut self, now: Ms, keep: Ms) -> usize {
        let before = now.saturating_sub(keep);
        let live: HashSet<&str> = self
            .windows
            .iter()
            .filter(|w| w.state != WindowState::Closed)
            .map(|w| w.id.as_str())
            .collect();
        // The newest closed card of each live window (cards are in the order they came).
        let mut newest: HashMap<&str, usize> = HashMap::new();
        for (i, c) in self.cards.iter().enumerate() {
            if matches!(c.state, CardState::Closed(_)) && live.contains(c.window.as_str()) {
                newest.insert(c.window.as_str(), i);
            }
        }
        let keep_rows: HashSet<usize> = newest.into_values().collect();
        let old: Vec<bool> = self
            .cards
            .iter()
            .enumerate()
            .map(|(i, c)| {
                matches!(c.state, CardState::Closed(_))
                    && !keep_rows.contains(&i)
                    && parse_iso(&c.card.since).is_some_and(|t| t < before)
            })
            .collect();
        let n = old.iter().filter(|x| **x).count();
        if n > 0 {
            let mut it = old.into_iter();
            self.cards.retain(|_| !it.next().unwrap_or(false));
        }
        n
    }

    /// First words kept before the notes for Claude were left out of them (2026-11-25, 2026-12-03):
    /// cleaned once the kept ledger is read again, and told to the phones as a change.
    pub fn tidy_asked(&mut self) {
        let ops: Vec<LOp> = self
            .tasks
            .iter_mut()
            .filter_map(|t| {
                let was = t.task.asked.clone()?;
                let now = said_line(&was).map(|l| own_line(&l).to_string());
                (now.as_deref() != Some(&was)).then(|| {
                    t.task.asked = now;
                    LOp::Upsert(Upsert::Tasks(t.task.clone()))
                })
            })
            .collect();
        if !ops.is_empty() {
            self.commit(ops);
        }
    }

    /// Work records cleared: no task keeps the person's words.
    pub fn forget_asked(&mut self) {
        let ops: Vec<LOp> = self
            .tasks
            .iter_mut()
            .filter(|t| t.task.asked.is_some())
            .map(|t| {
                t.task.asked = None;
                LOp::Upsert(Upsert::Tasks(t.task.clone()))
            })
            .collect();
        self.commit(ops);
    }

    /// The command running in `window`'s task now (the latest one started), or none.
    pub fn running_now(&mut self, window: &str, running: Option<Running>) {
        let Some(task_id) = self.window(window).map(|w| w.task_id.clone()) else {
            return;
        };
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return;
        };
        if t.task.running == running {
            return;
        }
        t.task.running = running;
        let op = LOp::Upsert(Upsert::Tasks(t.task.clone()));
        self.commit(vec![op]);
    }

    /// `claude agents` says the window waits on the person (`waiting`, with what the core made
    /// of it) or not (`None`): the task's `in_window`, and `waiting_in_window` unless the person
    /// said "not now" to this wait (`later`).
    ///
    /// Kept per window: the task waits while any of its windows does, whatever the others say.
    pub fn window_waiting(&mut self, window: &str, info: Option<InWindow>) {
        let ops = self.touch(window, |w| {
            if w.waiting == info {
                return false;
            }
            w.waiting = info;
            true
        });
        self.commit(ops);
    }

    /// The window whose wait the task shows (`in_window`): the one the "waiting for you in the window" buttons
    /// act on.
    pub fn waiting_window(&self, task_id: &str) -> Option<&str> {
        let shown = self.task(task_id)?.in_window.as_ref()?;
        self.windows
            .iter()
            .find(|w| w.task_id == task_id && w.waiting.as_ref() == Some(shown))
            .map(|w| w.id.as_str())
    }

    /// A window at work was heard from: a step of any tool, a helper's step, a piece of its answer,
    /// its question answered. Only commands and the turn's start and end counted before, so a
    /// window that searched the web, drove a browser or sent helpers for half an hour read "N
    /// minutes without response", and so did one whose question the person had just answered after a long wait
    /// ("35 minutes without response" on a task that had gone on a minute before; its last command was 35
    /// minutes old, the rest of that time it had waited for their answers). At most once in
    /// [`ACTIVE_EVERY_MS`]: the pages count in minutes, and each change goes to the phones. Kept
    /// apart from `last_activity` (`heard`): only "N minutes without response" reads it.
    pub fn window_active(&mut self, window: &str, now: Ms) {
        if !self.active_due(window, now) {
            return;
        }
        let ops = self.touch(window, |w| {
            w.heard = Some(now);
            true
        });
        self.commit(ops);
    }

    /// Whether [`Ledger::window_active`] would write anything: the window is at work and was last
    /// heard from [`ACTIVE_EVERY_MS`] ago or more. Asked first by the core, which saves the ledger
    /// after every step that took it to change.
    pub fn active_due(&self, window: &str, now: Ms) -> bool {
        self.window(window).is_some_and(|w| {
            let last = w.last_activity.max(w.heard.unwrap_or(0));
            w.busy && now >= last.saturating_add(ACTIVE_EVERY_MS)
        })
    }

    /// A command ran in the window.
    pub fn command_ran(&mut self, window: &str, command: &str, now: Ms) {
        let mut ops = self.touch(window, |w| {
            w.last_activity = now;
            true
        });
        let Some(task_id) = self.window(window).map(|w| w.task_id.clone()) else {
            return;
        };
        let t = self
            .tasks
            .iter_mut()
            .find(|t| t.task.id == task_id)
            .unwrap();
        if t.task.last_command.as_deref() != Some(command) {
            t.task.last_command = Some(command.into());
            ops.retain(|o| !matches!(o, LOp::Upsert(Upsert::Tasks(_))));
            ops.push(LOp::Upsert(Upsert::Tasks(t.task.clone())));
        }
        self.commit(ops);
    }

    /// What git says about a task's branch (C24): its stage on the progress line and the
    /// fields the tasks page shows. `verified_at` is the person's and is kept. False when
    /// nothing changed or there is no such task.
    pub fn task_git(&mut self, task_id: &str, stage: Stage, git: TaskGit) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        let git = TaskGit {
            verified_at: t.task.git.verified_at.clone(),
            ..git
        };
        if t.task.stage == stage && t.task.git == git {
            return false;
        }
        t.task.stage = stage;
        t.task.git = git;
        let up = t.task.clone();
        self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        true
    }

    /// A task swiped out of the lists, or put back (`task.hide`). False for an unknown task.
    pub fn set_hidden(&mut self, task_id: &str, hidden: bool) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.hidden != hidden {
            t.task.hidden = hidden;
            let up = t.task.clone();
            self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        }
        true
    }

    /// A turn of the task ended with something to look at, not looked at yet (the blue dot). False
    /// for an unknown task; nothing sent when it was so already.
    pub fn mark_unseen(&mut self, task_id: &str) -> bool {
        self.put_unseen(task_id, true)
    }

    /// The person looked at the task, or said something to it (`task.seen`): the dot goes. False
    /// for an unknown task; nothing sent when it had none.
    pub fn set_seen(&mut self, task_id: &str) -> bool {
        self.put_unseen(task_id, false)
    }

    fn put_unseen(&mut self, task_id: &str, unseen: bool) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.unseen != unseen {
            t.task.unseen = unseen;
            let up = t.task.clone();
            self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        }
        true
    }

    /// Every task looked at (`task.seen` `all`): all the dots go in one change; none had one,
    /// nothing is sent.
    pub fn set_seen_all(&mut self) {
        let ops: Vec<LOp> = self
            .tasks
            .iter_mut()
            .filter(|t| t.task.unseen)
            .map(|t| {
                t.task.unseen = false;
                LOp::Upsert(Upsert::Tasks(t.task.clone()))
            })
            .collect();
        self.commit(ops);
    }

    /// A task pinned to the top of the list, or the pin taken off (`task.pin`). False for an
    /// unknown task.
    pub fn set_pinned(&mut self, task_id: &str, pinned: bool) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.pinned != pinned {
            t.task.pinned = pinned;
            let up = t.task.clone();
            self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        }
        true
    }

    /// The window's name changed where the person can rename it (the Claude desktop app): its task
    /// takes the new name, whatever it was called before (the last one to rename it wins). True
    /// when it changed.
    pub fn task_renamed_by(&mut self, window: &str, name: &str) -> bool {
        let name = name.trim();
        let Some(task_id) = self.window(window).map(|w| w.task_id.clone()) else {
            return false;
        };
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        let name = shown_name(name);
        if name.is_empty() || t.task.name == name {
            return false;
        }
        t.task.name = name;
        let up = t.task.clone();
        self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        true
    }

    /// The task `task_id` was split off from `parent`. Never itself, never one split off from it
    /// (no loop). True when it changed.
    pub fn set_parent(&mut self, task_id: &str, parent: &str) -> bool {
        if task_id == parent || !self.tasks.iter().any(|t| t.task.id == parent) {
            return false;
        }
        // Walking up from the parent must not come back to this task.
        let mut up = Some(parent.to_string());
        let mut seen = 0;
        while let Some(p) = up {
            if p == task_id || seen > 64 {
                return false;
            }
            seen += 1;
            up = self
                .tasks
                .iter()
                .find(|t| t.task.id == p)
                .and_then(|t| t.task.parent.clone());
        }
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.parent.as_deref() == Some(parent) {
            return false;
        }
        t.task.parent = Some(parent.to_string());
        let up = t.task.clone();
        self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        true
    }

    /// A project archived, or brought back (`project.archive`). False for a project no task
    /// here has, or before the computer is known.
    pub fn set_archived(&mut self, project: &str, archived: bool) -> bool {
        let Some(mut c) = self.computer.clone() else {
            return false;
        };
        let mut names = c.archived_projects.take().unwrap_or_default();
        let was = names.iter().any(|n| n == project);
        if archived && !was {
            if !self.tasks.iter().any(|t| t.task.project == project) {
                return false;
            }
            names.push(project.into());
        } else if !archived {
            names.retain(|n| n != project);
        }
        c.archived_projects = (!names.is_empty()).then_some(names);
        self.put_computer(c);
        true
    }

    /// A task's permission tier and, for the automatic tier, when its time away ends (C25).
    /// False for an unknown task.
    pub fn set_tier(&mut self, task_id: &str, tier: Tier, away_until: Option<String>) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.tier != tier || t.task.away_until != away_until {
            t.task.tier = tier;
            t.task.away_until = away_until;
            let up = t.task.clone();
            self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        }
        true
    }

    /// The permission mode a task's window runs in, in Claude Code's words. False when unknown
    /// or unchanged.
    pub fn set_mode(&mut self, task_id: &str, mode: &str) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.mode.as_deref() == Some(mode) {
            return false;
        }
        t.task.mode = Some(mode.into());
        let up = t.task.clone();
        self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        true
    }

    /// "I checked it" (`task.verify`), or taken back. False for an unknown task.
    pub fn task_verified(&mut self, task_id: &str, at: Option<String>) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.git.verified_at != at {
            t.task.git.verified_at = at;
            let up = t.task.clone();
            self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        }
        true
    }

    /// The model and effort a task uses now. False for an unknown task.
    pub fn set_task_model(&mut self, task_id: &str, m: TaskModel) -> bool {
        let Some(t) = self.tasks.iter_mut().find(|t| t.task.id == task_id) else {
            return false;
        };
        if t.task.model != m {
            t.task.model = m;
            let up = t.task.clone();
            self.commit(vec![LOp::Upsert(Upsert::Tasks(up))]);
        }
        true
    }

    /// The window was stopped on the computer (learned when Claude Code refuses what a phone says to it).
    pub fn window_stopped(&mut self, window: &str, _now: Ms) {
        let ops = self.touch(window, |w| {
            if w.state == WindowState::Stopped {
                return false;
            }
            w.state = WindowState::Stopped;
            w.busy = false;
            w.background = None;
            true
        });
        self.commit(ops);
    }

    /// A Claude desktop app session no longer listed by `claude agents` (closed or put away in the
    /// app): `collapsed`, its cards kept (the app may bring it back); `false` puts a collapsed
    /// window back to open when it is listed again.
    pub fn window_collapsed(&mut self, window: &str, collapsed: bool) {
        let ops = self.touch(window, |w| {
            let (from, to) = if collapsed {
                (WindowState::Open, WindowState::Collapsed)
            } else {
                (WindowState::Collapsed, WindowState::Open)
            };
            if w.state != from {
                return false;
            }
            w.state = to;
            w.busy = false;
            w.background = None;
            true
        });
        self.commit(ops);
        if collapsed {
            self.window_waiting(window, None);
        }
    }

    /// The window is being set going again by CouchShip from `at`: its task counts as at work
    /// meanwhile. `open`: woken in the desktop app, so it is shown open too (a put-away or closed
    /// window at work was a pair the pages had never seen: "running" counted it, its card said
    /// "closed"), and goes back to what it was if it does not come up. Counts as activity, so the
    /// task does not read as long quiet. False when nothing changed.
    pub fn window_starting(&mut self, window: &str, at: Ms, open: bool) -> bool {
        let mut changed = false;
        let ops = self.touch(window, |w| {
            let reopen = open && matches!(w.state, WindowState::Collapsed | WindowState::Closed);
            if w.starting.is_some() && !reopen {
                return false;
            }
            w.starting.get_or_insert(at);
            if reopen {
                w.starting_was.get_or_insert(w.state);
                w.state = WindowState::Open;
            }
            w.last_activity = w.last_activity.max(at);
            changed = true;
            true
        });
        self.commit(ops);
        changed
    }

    /// It came up (its turn began or ended): no longer being set going; it stays as it is.
    pub fn window_started(&mut self, window: &str) -> bool {
        self.starting_off(window, false)
    }

    /// It did not come up (not woken, words not taken, stopped, too long): no longer at work on that
    /// account, and shown as it was before it was woken.
    pub fn window_not_started(&mut self, window: &str) -> bool {
        self.starting_off(window, true)
    }

    fn starting_off(&mut self, window: &str, back: bool) -> bool {
        let mut changed = false;
        let ops = self.touch(window, |w| {
            let was = w.starting_was.take();
            if w.starting.take().is_none() && was.is_none() {
                return false;
            }
            if let Some(was) = was.filter(|_| back && w.state == WindowState::Open && !w.busy) {
                w.state = was;
            }
            changed = true;
            true
        });
        self.commit(ops);
        changed
    }

    /// A background window handed to the Claude desktop app: put away there, not closed; its
    /// conversation goes on when it is opened or spoken to.
    pub fn window_handed(&mut self, window: &str) {
        let ops = self.touch(window, |w| {
            if !matches!(w.state, WindowState::Open | WindowState::Closed) {
                return false;
            }
            w.state = WindowState::Collapsed;
            w.busy = false;
            w.background = None;
            true
        });
        self.commit(ops);
        self.window_waiting(window, None);
    }

    /// The window went away. Its cards leave with `window_gone`; a phone answer not yet taken by
    /// the plugin is told `window_gone`.
    pub fn window_gone(&mut self, window: &str, _now: Ms) {
        let mut ops = self.touch(window, |w| {
            if w.state == WindowState::Closed {
                return false;
            }
            w.state = WindowState::Closed;
            w.busy = false;
            w.background = None;
            w.starting = None;
            w.starting_was = None;
            true
        });
        // A merge or release card is about the work, which outlives the window: it stays, and
        // its answer brings the window back (2026-11-24: closing it raised a new one on the
        // next read, and an answer on its way was lost with it).
        let ids: Vec<String> = self
            .cards
            .iter()
            .filter(|c| c.window == window)
            .filter(|c| !outlives_window(&c.card))
            .map(|c| c.card.id.clone())
            .collect();
        for id in ids {
            // A question with options still open when its window went (stopped, crashed, the
            // computer restarted): kept as "the window asks you", its answer brings the window back with the
            // pick in words.
            if let Some(c) = self.cards.iter_mut().find(|c| {
                c.card.id == id && c.state == CardState::Open && answerable_in_words(&c.card)
            }) {
                c.card.closing = Some(true);
                ops.push(LOp::Upsert(Upsert::Cards(c.card.clone())));
                continue;
            }
            ops.extend(self.close(&id, Decided::WindowGone));
        }
        self.commit(ops);
        self.window_waiting(window, None);
    }

    /// Puts a task back as it was (from storage after a restart, or a test's given state), with
    /// its windows (`w_{task id}` when it lists none) in the task's state. Not a change: nothing
    /// new happened, so no version.
    pub fn restore_task(&mut self, mut t: Task, now: Ms) {
        if self.task(&t.id).is_some() {
            return;
        }
        // Kept before Claude's own notes were left out of the first words (2026-11-25).
        // The same for CouchShip's own note after an answer (2026-12-03).
        t.asked = t
            .asked
            .as_deref()
            .and_then(said_line)
            .map(|l| own_line(&l).to_string());
        // Named before the computer's note about a phone's pictures was left out.
        if t.name.contains("I sent") || t.name.contains('\n') {
            t.name = shown_name(&t.name);
        }
        let ids = t
            .windows
            .clone()
            .unwrap_or_else(|| vec![format!("w_{}", t.id)]);
        for (i, id) in ids.iter().enumerate() {
            if self.window(id).is_none() {
                self.windows.push(WindowRow {
                    device: self.me.clone(),
                    id: id.clone(),
                    task_id: t.id.clone(),
                    state: t.window,
                    // At work only through work left running: that, not a turn.
                    busy: t.busy && t.background.is_none() && i == 0,
                    last_activity: now,
                    turn_since: t
                        .turn_since
                        .as_deref()
                        .and_then(parse_iso)
                        .filter(|_| t.busy && i == 0),
                    last_turn: None,
                    waiting: t.in_window.clone().filter(|_| i == 0),
                    background: t.background.clone().filter(|_| i == 0),
                    starting: None,
                    starting_was: None,
                    heard: None,
                    failed: t
                        .failed_at
                        .as_deref()
                        .and_then(parse_iso)
                        .filter(|_| i == 0),
                });
            }
        }
        let key = (
            t.project.clone(),
            t.branch.clone().unwrap_or_else(|| format!("\0{}", ids[0])),
        );
        self.tasks.push(TaskRow {
            device: self.me.clone(),
            task: t,
            key,
        });
    }

    /// Puts a waiting card back. Its window is its task's first; a card whose task is not known
    /// gets a window `w_{task id}` of its own. False if a card with that id is already here.
    pub fn restore_card(&mut self, mut c: Card) -> bool {
        if self.cards.iter().any(|x| x.card.id == c.id) {
            return false;
        }
        // A run-command card saved by an older core gets its plain words and "could not tell" too.
        if c.kind == CardKind::Permission && c.tool.as_deref() == Some("bash") {
            if c.explain.is_none() {
                c.explain = c.command.as_deref().map(explain::explain);
            }
            if let Some(ch) = c.choices.as_mut()
                && ch.iter().any(|x| x == "allow")
                && !ch.iter().any(|x| x == "explain")
            {
                ch.push("explain".into());
            }
        }
        let window = self.window_for_task(&c.task_id);
        self.cards.push(CardRow {
            device: self.me.clone(),
            window,
            card: c,
            state: CardState::Open,
        });
        true
    }

    /// The task's first window; for a task with none, a window `w_{task id}` made for it
    /// (restored or given cards, whose window the plugin has not reported yet).
    pub fn window_for_task(&mut self, task_id: &str) -> String {
        if let Some(w) = self.windows.iter().find(|w| w.task_id == task_id) {
            return w.id.clone();
        }
        let id = format!("w_{task_id}");
        self.windows.push(WindowRow {
            device: self.me.clone(),
            id: id.clone(),
            task_id: task_id.into(),
            state: WindowState::Open,
            busy: false,
            last_activity: 0,
            turn_since: None,
            last_turn: None,
            waiting: None,
            background: None,
            starting: None,
            starting_was: None,
            heard: None,
            failed: None,
        });
        id
    }

    /// A window by id.
    pub fn window(&self, id: &str) -> Option<&WindowRow> {
        self.windows.iter().find(|w| w.id == id)
    }

    /// One of our tasks by id.
    pub fn task(&self, id: &str) -> Option<&Task> {
        self.tasks.iter().find(|t| t.task.id == id).map(|t| &t.task)
    }

    /// Our windows.
    pub fn windows(&self) -> &[WindowRow] {
        &self.windows
    }
    /// Our tasks.
    pub fn tasks(&self) -> &[TaskRow] {
        &self.tasks
    }
    /// Our cards, decided ones too (the core prunes them).
    pub fn cards(&self) -> &[CardRow] {
        &self.cards
    }

    // ------------------------------------------------------------ cards

    /// A window asks something. `None` for a window not known.
    pub fn card_raised(&mut self, window: &str, d: CardDraft, now: Ms) -> Option<String> {
        let task_id = self.window(window)?.task_id.clone();
        if let Some(id) = &d.id
            && let Some(c) = self.cards.iter_mut().find(|c| &c.card.id == id)
        {
            // Registered again after a restart: the same card, if from the same window.
            if c.window != window {
                return None;
            }
            // Dropped as gone with its window while the window lived on (its plugin came back
            // after the restart's grace, 2026-11-25: the question then went to a background
            // window's own dialog nobody saw): the window is plainly there, open it again.
            if matches!(c.state, CardState::Closed(Decided::WindowGone)) {
                c.state = CardState::Open;
                let card = c.card.clone();
                let id = id.clone();
                self.commit(vec![LOp::Upsert(Upsert::Cards(card))]);
                return Some(id);
            }
            return Some(id.clone());
        }
        let id = d.id.clone().unwrap_or_else(|| self.new_id("c"));
        let card = d.into_card(id.clone(), task_id.clone(), iso(now));
        self.cards.push(CardRow {
            device: self.me.clone(),
            window: window.into(),
            card: card.clone(),
            state: CardState::Open,
        });
        let mut ops = vec![LOp::Upsert(Upsert::Cards(card))];
        // Something new to decide in a task swiped out of the lists: back in them (`task.hide`).
        if let Some(t) = self
            .tasks
            .iter_mut()
            .find(|t| t.task.id == task_id && t.task.hidden)
        {
            t.task.hidden = false;
            ops.push(LOp::Upsert(Upsert::Tasks(t.task.clone())));
        }
        self.commit(ops);
        Some(id)
    }

    /// A merge card still open whose branch moved on in what it shows (the files, the window's
    /// last words): the new fields go to the phones. False when nothing changed or it is not open.
    pub fn merge_refreshed(&mut self, id: &str, merge: MergeInfo) -> bool {
        let Some(c) = self
            .cards
            .iter_mut()
            .find(|c| c.card.id == id && matches!(c.state, CardState::Open))
        else {
            return false;
        };
        if c.card.merge == merge {
            return false;
        }
        c.card.merge = merge;
        let card = c.card.clone();
        self.commit(vec![LOp::Upsert(Upsert::Cards(card))]);
        true
    }

    /// A merge or release card's answer that its window never took (the window went away before
    /// its plugin asked for the words, 2026-11-24): the card is open again, for the person to
    /// answer anew (an answer from long ago is not carried out by surprise). False if it was not
    /// on its way.
    pub fn card_reopen(&mut self, id: &str) -> bool {
        let Some(c) = self.cards.iter_mut().find(|c| {
            c.card.id == id
                && outlives_window(&c.card)
                && matches!(c.state, CardState::Answering { .. })
        }) else {
            return false;
        };
        c.state = CardState::Open;
        let card = c.card.clone();
        self.commit(vec![LOp::Upsert(Upsert::Cards(card))]);
        true
    }

    /// "Later" on an open card, or back: it stays open and can be answered, but counts
    /// nowhere. Not a merge or release card, which the tasks pages keep. False when nothing
    /// changed.
    pub fn card_later(&mut self, id: &str, later: bool) -> bool {
        let Some(c) = self.cards.iter_mut().find(|c| {
            c.card.id == id
                && c.state == CardState::Open
                && !matches!(c.card.kind, CardKind::Merge | CardKind::Release)
        }) else {
            return false;
        };
        if c.card.later.unwrap_or(false) == later && (later || c.card.ignored.is_none()) {
            return false;
        }
        c.card.later = later.then_some(true);
        // Put back: not ignored any more either (an ignored card put back was in no list).
        if !later {
            c.card.ignored = None;
        }
        let card = c.card.clone();
        self.commit(vec![LOp::Upsert(Upsert::Cards(card))]);
        true
    }

    /// "Ignore" on a card put off (`card.ignore`): out of the lists, nothing said to the window;
    /// `false` lists it again. False if not open or unchanged.
    pub fn card_ignore(&mut self, id: &str, ignored: bool) -> bool {
        let Some(c) = self.cards.iter_mut().find(|c| {
            c.card.id == id
                && c.state == CardState::Open
                && !matches!(c.card.kind, CardKind::Merge | CardKind::Release)
        }) else {
            return false;
        };
        if c.card.ignored.unwrap_or(false) == ignored {
            return false;
        }
        c.card.ignored = ignored.then_some(true);
        let card = c.card.clone();
        self.commit(vec![LOp::Upsert(Upsert::Cards(card))]);
        true
    }

    /// "Do not release" on an open merge card: nothing is said to the window, the card stays open for the
    /// tasks pages and leaves the Mac's "just finished". False if not open.
    pub fn merge_set_aside(&mut self, id: &str) -> bool {
        let Some(c) = self.cards.iter_mut().find(|c| {
            c.card.id == id && c.card.kind == CardKind::Merge && matches!(c.state, CardState::Open)
        }) else {
            return false;
        };
        if c.card.merge.set_aside == Some(true) {
            return false;
        }
        c.card.merge.set_aside = Some(true);
        let card = c.card.clone();
        self.commit(vec![LOp::Upsert(Upsert::Cards(card))]);
        true
    }

    /// Ends a card that is open or answering. The ops for the phones (none if it had already left them).
    fn close(&mut self, id: &str, why: Decided) -> Vec<LOp> {
        let Some(c) = self.cards.iter_mut().find(|c| c.card.id == id) else {
            return vec![];
        };
        let outcome = match why {
            Decided::Pc => AnswerOutcome::HandledOnPc,
            Decided::Expired => AnswerOutcome::Expired,
            Decided::WindowGone => AnswerOutcome::WindowGone,
            Decided::Phone(_) => AnswerOutcome::HandledByOtherPhone,
        };
        match std::mem::replace(&mut c.state, CardState::Closed(why.clone())) {
            CardState::Open => vec![LOp::RemoveCard(id.into(), why)],
            CardState::Answering { phone, msgs, .. } => {
                for m in msgs {
                    self.results.push(AnswerResult {
                        phone: phone.clone(),
                        card_id: id.into(),
                        answer_msg_id: m,
                        outcome,
                    });
                }
                vec![]
            }
            done => {
                c.state = done;
                vec![]
            }
        }
    }

    /// The plugin says a card ended without an answer. False if it was already decided.
    pub fn card_gone(&mut self, id: &str, why: Gone, _now: Ms) -> bool {
        let why = match why {
            Gone::Expired => Decided::Expired,
            Gone::WindowGone => Decided::WindowGone,
        };
        self.decide_on_pc(id, why)
    }

    /// What a card that went back to its window asked is over there (the tool ran, the turn ended):
    /// answered on the computer. False when it was not back in its window.
    pub fn back_settled(&mut self, id: &str) -> bool {
        let Some(c) = self.cards.iter_mut().find(|c| {
            c.card.id == id
                && matches!(
                    c.state,
                    CardState::Closed(Decided::WindowGone | Decided::Expired)
                )
        }) else {
            return false;
        };
        c.state = CardState::Closed(Decided::Pc);
        true
    }

    /// The person answered on the computer. False if the window already has a phone's answer.
    pub fn answered_on_pc(&mut self, id: &str, _now: Ms) -> bool {
        self.decide_on_pc(id, Decided::Pc)
    }

    fn decide_on_pc(&mut self, id: &str, why: Decided) -> bool {
        let live = self.cards.iter().any(|c| {
            c.card.id == id && matches!(c.state, CardState::Open | CardState::Answering { .. })
        });
        if live {
            let ops = self.close(id, why);
            self.commit(ops);
        }
        live
    }

    /// An answer given on this computer's own window (the Mac mini window): first come first served
    /// like a phone's, handed to the window the same way, but the phones see it go as answered on
    /// the computer. False when the card is not open or does not take this answer.
    pub fn pc_answer(&mut self, id: &str, choice: &str) -> bool {
        let me = self.me.clone();
        let Some(row) = self.cards.iter_mut().find(|c| c.card.id == id) else {
            return false;
        };
        if row.state != CardState::Open || !answerable(&row.card, choice) {
            return false;
        }
        row.state = CardState::Answering {
            phone: me,
            msgs: vec![],
            choice: choice.into(),
        };
        self.commit(vec![LOp::RemoveCard(id.into(), Decided::Pc)]);
        true
    }

    /// A phone's answer, first come first served. The first answer of an open card is handed to its
    /// window; any other gets its result straight away, except a repeat from the phone that
    /// answered first, which shares that answer's fate.
    pub fn phone_answer(&mut self, id: &str, choice: &str, phone: &str, msg: &str) -> Answer {
        let result = |outcome| AnswerResult {
            phone: phone.into(),
            card_id: id.into(),
            answer_msg_id: msg.into(),
            outcome,
        };
        let Some(i) = self.cards.iter().position(|c| c.card.id == id) else {
            // Never ours (another epoch, another computer's card): as the fake PC does.
            self.results.push(result(AnswerOutcome::HandledOnPc));
            return Answer::Done;
        };
        let row = &mut self.cards[i];
        let outcome = match &mut row.state {
            CardState::Open => {
                if !answerable(&row.card, choice) {
                    self.results.push(result(AnswerOutcome::Unsupported));
                    return Answer::Done;
                }
                row.state = CardState::Answering {
                    phone: phone.into(),
                    msgs: vec![msg.into()],
                    choice: choice.into(),
                };
                let window = row.window.clone();
                self.commit(vec![LOp::RemoveCard(
                    id.into(),
                    Decided::Phone(phone.into()),
                )]);
                return Answer::Hand {
                    window,
                    choice: choice.into(),
                };
            }
            CardState::Answering { phone: p, msgs, .. } if p == phone => {
                msgs.push(msg.into());
                return Answer::Done;
            }
            CardState::Applied { phone: p } if p == phone => AnswerOutcome::Applied,
            // Answered in this computer's own window or menu-bar card (pc_answer keeps the
            // computer's id there): the phone is told so, not that another phone took it.
            CardState::Answering { phone: p, .. } | CardState::Applied { phone: p }
                if *p == self.me =>
            {
                AnswerOutcome::HandledOnPc
            }
            CardState::Answering { .. } | CardState::Applied { .. } => {
                AnswerOutcome::HandledByOtherPhone
            }
            CardState::Closed(Decided::Pc) => AnswerOutcome::HandledOnPc,
            CardState::Closed(Decided::Phone(p)) if p == phone => AnswerOutcome::Applied,
            CardState::Closed(Decided::Phone(_)) => AnswerOutcome::HandledByOtherPhone,
            CardState::Closed(Decided::Expired) => AnswerOutcome::Expired,
            CardState::Closed(Decided::WindowGone) => AnswerOutcome::WindowGone,
        };
        self.results.push(result(outcome));
        Answer::Done
    }

    /// The plugin took the phone's answer: `applied`. False if there was none waiting.
    pub fn answer_handed(&mut self, id: &str) -> bool {
        let Some(c) = self.cards.iter_mut().find(|c| c.card.id == id) else {
            return false;
        };
        let CardState::Answering { phone, msgs, .. } = &c.state else {
            return false;
        };
        let (phone, msgs) = (phone.clone(), msgs.clone());
        c.state = CardState::Applied {
            phone: phone.clone(),
        };
        for m in msgs {
            self.results.push(AnswerResult {
                phone: phone.clone(),
                card_id: id.into(),
                answer_msg_id: m,
                outcome: AnswerOutcome::Applied,
            });
        }
        true
    }

    // ------------------------------------------------------------ say and stop

    fn live_windows(&self, task_id: &str) -> impl Iterator<Item = &WindowRow> {
        self.windows.iter().filter(move |w| w.task_id == task_id)
    }

    /// Where a phone's `task.say` goes: the task's most recently active open window. A task whose
    /// windows are all stopped on the computer is `window_stopped`; closed ones are not woken
    /// (`resume` is the second batch).
    pub fn say_route(&self, task_id: &str) -> Route {
        if let Some(w) = self
            .live_windows(task_id)
            .filter(|w| w.state == WindowState::Open)
            .max_by_key(|w| w.last_activity)
        {
            return Route::Window(w.id.clone());
        }
        if self
            .live_windows(task_id)
            .any(|w| w.state == WindowState::Stopped)
        {
            return Route::Say(SayOutcome::WindowStopped);
        }
        Route::Say(SayOutcome::WindowClosed)
    }

    /// Where a phone's `task.stop` goes: the task's busy window, else its most recently active
    /// window that is not closed. An idle window still gets it: background commands and
    /// subagents outlive the turn (C12), and the plugin answers
    /// `not_running` when nothing is left. No window that is not closed: `not_running` here.
    pub fn stop_route(&self, task_id: &str) -> Route {
        let open = || {
            self.live_windows(task_id)
                .filter(|w| w.state != WindowState::Closed)
        };
        match open()
            .filter(|w| w.busy)
            .max_by_key(|w| w.last_activity)
            .or_else(|| open().max_by_key(|w| w.last_activity))
        {
            Some(w) => Route::Window(w.id.clone()),
            None => Route::Stop(StopOutcome::NotRunning),
        }
    }

    // ------------------------------------------------------------ other computers

    /// Another computer's whole ledger replaces what we knew of it.
    pub fn mirror_snapshot(&mut self, device: &str, s: Snapshot) -> Result<(), MirrorError> {
        if device == self.me {
            return Err(MirrorError::OwnDevice);
        }
        self.mirrors.insert(device.into(), Mirror { snapshot: s });
        Ok(())
    }

    /// Another computer's patch, under the phone's rules: same epoch and next version, or ask for
    /// the whole again; older ones are ignored.
    pub fn mirror_patch(&mut self, device: &str, p: &Patch) -> Result<(), MirrorError> {
        if device == self.me {
            return Err(MirrorError::OwnDevice);
        }
        let Some(m) = self.mirrors.get_mut(device) else {
            return Err(MirrorError::NeedSnapshot);
        };
        if p.epoch != m.snapshot.epoch {
            return Err(MirrorError::NeedSnapshot);
        }
        if p.version <= m.snapshot.version {
            return Ok(());
        }
        if p.base_version != m.snapshot.version {
            return Err(MirrorError::NeedSnapshot);
        }
        m.apply(&p.ops);
        m.snapshot.version = p.version;
        Ok(())
    }

    /// What we know of another computer.
    pub fn mirror(&self, device: &str) -> Option<&Mirror> {
        self.mirrors.get(device)
    }

    /// Our tasks and every mirror's, each with its device.
    pub fn all_tasks(&self) -> Vec<(&str, &Task)> {
        let mine = self.tasks.iter().map(|t| (t.device.as_str(), &t.task));
        let theirs = self
            .mirrors
            .iter()
            .flat_map(|(d, m)| m.tasks().iter().map(move |t| (d.as_str(), t)));
        mine.chain(theirs).collect()
    }
}

/// Whether a phone may give this answer to this card. Multi-choice and own-words questions are
/// answered on the computer; a choice the card does not offer is refused. Whether `choice` answers
/// card `c` (public for the core's own checks).
pub fn answer_ok(c: &Card, choice: &str) -> bool {
    answerable(c, choice)
}

/// A question that takes several picks is answered with the option ids joined by commas; one that
/// takes one's own words with `text:<words>` (B12). A card about something that stays when its
/// window goes: the work (merge, release), or what the window asked as its turn ended
/// ("the window asks you": the desktop app stops an idle session's process minutes after it
/// asks). Its answer brings the window back.
fn outlives_window(c: &Card) -> bool {
    matches!(c.kind, CardKind::Merge | CardKind::Release) || c.closing == Some(true)
}

/// A question one pick answers, which can be said to a window brought back as words.
fn answerable_in_words(c: &Card) -> bool {
    c.kind == CardKind::Question
        && c.multi != Some(true)
        && c.free_text != Some(true)
        && c.options.as_ref().is_some_and(|o| !o.is_empty())
}

fn answerable(c: &Card, choice: &str) -> bool {
    // Several questions at once: `parts:` and one answer for each.
    if c.kind == CardKind::Question
        && let Some(parts) = &c.questions
    {
        return question_parts(choice).is_some_and(|a| {
            a.len() == parts.len()
                && parts
                    .iter()
                    .zip(&a)
                    .all(|(p, x)| part_ok(&p.options, p.multi == Some(true), x))
        });
    }
    if c.kind == CardKind::Question && c.free_text == Some(true) {
        return false;
    }
    match c.kind {
        CardKind::Question => part_ok(
            c.options.as_deref().unwrap_or_default(),
            c.multi == Some(true),
            choice,
        ),
        _ => c
            .choices
            .as_ref()
            .is_some_and(|ch| ch.iter().any(|x| x == choice)),
    }
}

/// The answers of a `parts:` choice, one for each question (none when it is not one).
pub fn question_parts(choice: &str) -> Option<Vec<String>> {
    serde_json::from_str(choice.strip_prefix("parts:")?).ok()
}

/// Whether `choice` answers one question: its own words (`text:…`), option ids joined by commas
/// when it takes several picks, or one option id.
fn part_ok(options: &[QuestionOption], multi: bool, choice: &str) -> bool {
    if let Some(t) = choice.strip_prefix("text:") {
        return !t.trim().is_empty();
    }
    let has = |id: &str| options.iter().any(|o| o.id == id);
    if multi {
        let ids: Vec<&str> = choice.split(',').map(str::trim).collect();
        return !ids.is_empty() && ids.iter().all(|id| has(id));
    }
    has(choice)
}

#[cfg(test)]
mod file_note_names {
    use super::*;

    /// A task opened with a picture was named with a Chinese title followed by "\n\nI sent a file from my
    /// phone: …" and the home page showed the English after the words.
    #[test]
    fn a_name_keeps_only_the_persons_words() {
        let said = "测试ios 14发送新建任务\n\nI sent a file from my phone: .phone-inbox/a.png (image/png, 20 KB). Look only."; // zh-ok
        assert_eq!(shown_name(said), "测试ios 14发送新建任务"); // zh-ok
        assert_eq!(said_line(said).as_deref(), Some("测试ios 14发送新建任务")); // zh-ok
        assert_eq!(
            shown_name("I sent a file from my phone: a.png"),
            "I sent a file from my phone: a.png"
        );
        assert_eq!(shown_name("plain name"), "plain name");
        // Kept cut short at 40 characters before the fix.
        assert_eq!(
            shown_name("测试ios 14发送新建任务 I sent a file from my ph"), // zh-ok
            "测试ios 14发送新建任务"                                       // zh-ok
        );
        assert_eq!(shown_name("I sent the report"), "I sent the report");
        assert_eq!(
            shown_name("修好 I sent the report 那页"), // zh-ok
            "修好 I sent the report 那页"              // zh-ok
        );
    }
}
