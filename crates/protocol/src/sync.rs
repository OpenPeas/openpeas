//! Messages between the desktop and the phone, first batch: the ledger, catching up, heartbeat,
//! acknowledgements, permission and single-choice question cards, saying something to a task,
//! stopping it, its detail.
//!
//! The plaintext inside each envelope (`pocketpane-crypto`). Field names are the protocol's,
//! and the phone (`apps/mobile/src/sync/ledger.ts`, `core.ts`) reads them as written here.
//! Fields the desktop does not know are left out, never sent as `null`, unless the protocol
//! gives `null` a meaning (`quota.h5: null` is "no data yet").
//! Later batches add fields and messages; nothing here changes meaning.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// `schema` of every message in this protocol.
pub const SCHEMA: u32 = 1;

/// A private key carried in a message (`people.keys.share`): written and read as its base64
/// string, never printed by `Debug`, so no log line carries it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Secret(pub String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(…)")
    }
}

/// The account's contact keys handed between the phone and this computer (`people.keys.share`,
/// protocol-people 10.1; architecture-people 4.3 step 2): the account key's private half, the
/// profile key, the claim key, and the device list version just signed with the receiver in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeopleKeysShare {
    /// Ed25519 private key, 32 bytes, base64.
    pub account_sign_priv: Secret,
    /// 32 bytes, base64.
    pub profile_key: Secret,
    /// 32 bytes, base64.
    pub claim_key: Secret,
    /// The device list version that holds the receiver.
    pub device_list_version: i64,
    /// The profile key's version (so an older `self.profile_key` never covers it); absent from
    /// an older build.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_version: Option<i64>,
}

// ---------------------------------------------------------------- the ledger

/// One limit: how much is left and when it resets. `None` on the wire is `null`: no data yet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Quota {
    /// Percent **left**, a whole number 0 to 100 (the phone's ring shows what is left). Claude Code
    /// reports what is used; the desktop turns it round.
    pub pct: u8,
    /// When it resets, UTC ISO time.
    pub reset_at: String,
}

/// A limit of another kind than the 5-hour and 7-day ones, as Claude Code named it: whatever
/// `session.measure` reports is passed on, so a kind added later shows without a new CouchShip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaMore {
    /// Claude Code's own name for it, as reported (`spend_limit`, …).
    pub kind: String,
    /// Percent **left**, a whole number 0 to 100, as [`Quota::pct`].
    pub pct: u8,
    /// When it resets, UTC ISO time; left out when Claude Code gave none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_at: Option<String>,
}

/// The 5-hour and 7-day limits, and any other kind Claude Code reports.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Quotas {
    /// The 5-hour limit, `null` when not known yet.
    pub h5: Option<Quota>,
    /// The 7-day limit, `null` when not known yet.
    pub d7: Option<Quota>,
    /// The other kinds in the last measurement, in Claude Code's order; left out when there are
    /// none (an older phone or Mac ignores the field, an older computer never sends it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<Vec<QuotaMore>>,
}

/// The computer as the phone shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Computer {
    /// The computer's name.
    pub label: String,
    /// Use of the limits.
    pub quota: Quotas,
    /// Tokens used today, `null` when not known.
    pub today_tokens: Option<u64>,
    /// Today's cost at API prices in USD, left out when nothing was priced today; an older phone
    /// ignores it and shows the tokens only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub today_usd: Option<f64>,
    /// The day `today_*` is of, this computer's own (`YYYY-MM-DD`): the phone's usage page puts
    /// these figures in place of the ones in an older `usage` answer of the same day. An older
    /// computer leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub today_day: Option<String>,
    /// Requests made today, beside `today_tokens`. An older computer leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub today_requests: Option<u64>,
    /// The models a task can be switched to, from the price list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<ModelInfo>>,
    /// The projects archived (`project.archive`, 2026-12-03), by name: the phones and the Mac
    /// leave their tasks out of the lists. Left out when there are none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_projects: Option<Vec<String>>,
    /// What the new task page shows and sends first (a real model, never "default"): the model and
    /// effort the last new task was started with, else Claude Code's own settings' model, else the
    /// latest task's. Left out when none is known; the page then takes the list's first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_task_model: Option<NewTaskModel>,
    /// Where a new folder goes when no project is listed yet (a new user's first task from the
    /// phone): `~/Projects`, made when first used. Older phones ignore it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_folder_parent: Option<String>,
    /// The permission mode the new task page starts on (the modes are Claude Code's own five, and a
    /// new task starts as the person last had it on this computer): the mode of the latest window
    /// they opened or switched themselves, in Claude Code's words (`auto`, `default`,
    /// `acceptEdits`, `plan`, `bypassPermissions`, `dontAsk`); `auto` when none is known. Its
    /// presence also tells the phone this computer takes `mode` on `task.new` and `task.mode`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_task_mode: Option<String>,
    /// The permission modes this computer starts tasks in and switches them to, in the order the
    /// pickers list them (2026-12-08: `dontAsk` added after the five). An older computer leaves it
    /// out and takes the five without `dontAsk`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modes: Option<Vec<String>>,
    /// Claude Code's own slash commands, as the person's Claude Code lists them with no settings
    /// file read (so not their own skills): the list the phones and the Mac pop up when `/` is
    /// typed in a task's message box. Left out when it was not read (no helper, an Intel Mac, an
    /// older computer); the box then pops up nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commands: Option<Vec<SlashCommandInfo>>,
    /// The helpers a new task can be started as (`--agent`): as the person's Claude Code lists them
    /// with no settings file read, so Claude Code's own (reading settings starts the person's own
    /// hooks, measured 2026-12-08). Its presence also tells the phone this computer takes `agent`
    /// on `task.new`. Left out when not read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<Vec<AgentInfo>>,
    /// Whether the new task page's "Claude in Chrome" starts on: as the last new task was
    /// started, from a phone or the Mac. Its presence also tells the phone this computer takes
    /// `chrome` on `task.new`; an older computer leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_task_chrome: Option<bool>,
    /// `true` while the computer is still reading the person's tasks and spending from before
    /// CouchShip, the first time (a new install: about two minutes for a thousand tasks): the
    /// pages say so instead of looking empty (2026-12-18). Left out otherwise, and by an older
    /// computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_past: Option<bool>,
}

/// One of the helpers Claude Code lists (`computer.agents`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentInfo {
    /// Its name, as `--agent` takes it (`Plan`).
    pub name: String,
}

/// One of Claude Code's slash commands (`computer.commands`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlashCommandInfo {
    /// Its name without the slash (`compact`).
    pub name: String,
    /// Other names it answers to (`cost` for `usage`), for the filter as the person types.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

/// A model and effort for a new task (`computer.new_task_model`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewTaskModel {
    /// The alias from `models` (`opus`).
    pub model: String,
    /// The effort, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

/// A folder `task.new` makes before it starts: `name` inside `in`, which must be the folder a known
/// project is in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewFolder {
    /// The folder it goes in (a known project's parent folder).
    #[serde(rename = "in")]
    pub parent: String,
    /// Its name.
    pub name: String,
}

/// One model to pick (`computer.models`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelInfo {
    /// The alias the phone sends (`sonnet`).
    pub id: String,
    /// The full name (`claude-sonnet-5-5`).
    pub model: String,
    /// The name shown (`Sonnet 5.5`).
    pub label: String,
    /// Its input + output price over the first model's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price_ratio: Option<f64>,
    /// The effort it starts with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
    /// A short word about it, by language.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<Value>,
}

/// The model a task uses now, on the task.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskModel {
    /// The full model name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Its label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    /// The thinking effort.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Who chose it: `phone` (a phone or the Mac app) or `pc` (the window itself).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_by: Option<String>,
    /// When, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_at: Option<String>,
    /// The last pick that did not take: the phone shows MS4 when `at` is new.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_failed: Option<ModelFailed>,
    /// The window's own setting shows another model or effort than the pick in use:
    /// a desktop app window the plugin could not switch, or a terminal
    /// window, which is never switched. The phone and the Mac note it at the model; gone once the
    /// window shows the pick, or the pick is dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_window_differs: Option<bool>,
}

/// A pick the window could not use.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ModelFailed {
    /// The full model name picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Its label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    /// The official wording, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// When, UTC ISO.
    pub at: String,
}

/// What kind of card. Kinds a phone does not know it shows as "handle this on the computer".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardKind {
    /// May a tool run.
    Permission,
    /// A question with options.
    Question,
    /// A plan to approve (second batch).
    Plan,
    /// A branch ready to merge (third batch).
    Merge,
    /// A release (third batch).
    Release,
}

/// What a "suggest a new task" card offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    /// The short title the window gave the new task.
    pub title: String,
    /// What the new task is to do, as the window wrote it. Folded away on the card until tapped.
    pub prompt: String,
    /// In a folder of its own, when the window said; the core starts it that way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<bool>,
    /// The window waits on the computer for the person to pick (`offer`): no buttons, the card
    /// says to go to the computer. Not sent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<bool>,
}

/// What a "needs you at the computer" card says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtComputer {
    /// What to do at the computer, as the window wrote it (the card's heading).
    pub what: String,
    /// Why it cannot be done from the phone, as the window wrote it (small type under it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
}

/// One option of a question card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionOption {
    /// What the phone answers with, as `choice`.
    pub id: String,
    /// What the option says.
    pub label: String,
    /// More about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// "The window asks you": one of the desktop app's own buttons (`commit`, `create_pr`, `merge`), shown
    /// in plain words in the person's language; picking it asks the window to do it. `label` is an
    /// English fallback for an older screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
}

/// One of several questions asked at once (AskUserQuestion with more than one): answered together,
/// `parts:` and a JSON list with one answer for each, in the same words a single question takes
/// (an option id, ids joined by commas when `multi`, or `text:` and one's own words).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuestionPart {
    /// The question.
    pub question: String,
    /// Its short name (AskUserQuestion's `header`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    /// Its options.
    pub options: Vec<QuestionOption>,
    /// More than one may be picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multi: Option<bool>,
}

/// What a command does to things, the heaviest of its steps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Impact {
    /// Only looks.
    Read,
    /// Changes files on this computer.
    Local,
    /// Not read: some step was not recognised.
    Unknown,
    /// Sends to the internet or a server.
    Remote,
    /// Deletes or overwrites.
    Delete,
}

/// One step of a command in plain words: `k` names the sentence (`explain.step.{k}`), `x` fills it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExplainStep {
    /// The step's key.
    pub k: String,
    /// What goes into the sentence, when it takes something.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<String>,
}

/// A run-command card's command in plain words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Explain {
    /// What it does to things.
    pub impact: Impact,
    /// At most 8 steps.
    pub steps: Vec<ExplainStep>,
    /// Steps left out.
    #[serde(default)]
    pub more: u32,
}

/// One line of a change shown on a card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiffLine {
    /// `+`, `-` or a space.
    pub op: String,
    /// The line.
    pub text: String,
}

/// One stretch of a file's change on the changes page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hunk {
    /// Its lines, in order.
    pub lines: Vec<DiffLine>,
}

/// One file on the changes page (`task.diff`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiffFile {
    /// The path in the repository.
    pub path: String,
    /// Not in git yet, or added since the last commit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub new: bool,
    /// Lines added.
    pub add: u64,
    /// Lines removed.
    pub del: u64,
    /// A file like `.env`: only its name, never its lines.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// Not text: no lines.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binary: bool,
    /// Too long: the lines stop part way (the counts are whole).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    /// The lines, unless hidden or binary.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hunks: Vec<Hunk>,
}

/// A task's changes (`task.diff`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskDiff {
    /// The task.
    pub task_id: String,
    /// What changed since the last commit, tracked and new files alike.
    pub files: Vec<DiffFile>,
    /// Why there is nothing: `no_folder`, `not_git`, `failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Changed files past the 200 listed, only counted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<u32>,
}

/// A merge card's own fields (C24).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MergeInfo {
    /// The branch to merge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Where it goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_branch: Option<String>,
    /// Commits on the branch not in the main branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commits: Option<u32>,
    /// Files those commits change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<u32>,
    /// The last commit's time, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub committed_at: Option<String>,
    /// What is said to the window for the person (shown folded under "details").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub say: Option<String>,
    /// The first changed files' paths, at most 20 (show what changed, not only how many).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_names: Option<Vec<String>>,
    /// What the branch's commits say (first lines), oldest first, merges left out, at most 20: the
    /// card's "what was done this time".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subjects: Option<Vec<String>>,
    /// The work sits in a separate copy of the project (a linked worktree): the project folder
    /// does not have it yet. Absent: the branch is checked out in the project folder itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_copy: Option<bool>,
    /// What Claude said last in that task's window, at most 600 characters: what the task did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_words: Option<String>,
    /// The person clicked "Do not release" on the Mac's "just finished": the card stays for the tasks pages,
    /// the menu-bar window no longer shows it. A new commit clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_aside: Option<bool>,
}

/// One merged task a release card would take along.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReleaseItem {
    /// The task.
    pub task_id: String,
    /// Its name.
    pub name: String,
    /// When it was merged, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged_at: Option<String>,
}

/// A release card's own fields.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ReleaseInfo {
    /// The project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// When the last release went out, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_release_at: Option<String>,
    /// What is live now: the last release's tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_version: Option<String>,
    /// What was merged since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<ReleaseItem>>,
}

/// What git says about a task's branch, for the tasks page (C24).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskGit {
    /// The repository's main branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_branch: Option<String>,
    /// Commits on the branch not in the main branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commits: Option<u32>,
    /// Files changed and not committed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uncommitted: Option<u32>,
    /// The last commit's time, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub committed_at: Option<String>,
    /// When it was seen merged, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged_at: Option<String>,
    /// When the person said they checked it (`task.verify`), UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<String>,
    /// When a release that took it along went out, UTC ISO (projects with a release check).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub released_at: Option<String>,
    /// The project has a release check (a GitHub release): `true`, else not sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_check: Option<bool>,
    /// The task works in a separate copy of the project (a linked worktree): `true`, else not sent.
    /// Shown as "working in a copy" instead of the branch's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_copy: Option<bool>,
}

/// Something waiting for a decision. Common fields first, then each kind's own, all optional.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Card {
    /// The card's id, unique in the account (the ledger keeps which device it is from).
    pub id: String,
    /// What kind of card.
    pub kind: CardKind,
    /// The task it belongs to.
    pub task_id: String,
    /// Since when it waits, UTC ISO time; the phone counts how long.
    pub since: String,
    /// The answers it takes (`allow`, `deny`, and later `allow_always`, `allow_edits`, `approve`, `reject`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
    /// A short heading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Permission: the command, as written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// Permission: the tool (`bash`, `edit`, `write`, `web_fetch`, or its own name).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// Permission: the file it changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Permission: the change, line by line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<Vec<DiffLine>>,
    /// Permission: lines added.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub add: Option<u32>,
    /// Permission: lines removed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub del: Option<u32>,
    /// Permission: the page it reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Permission for a tool not known: its input, as written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<String>,
    /// Question: the question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    /// Question: its options.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<QuestionOption>>,
    /// Question: more than one may be picked (the phone sends the person back to the computer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multi: Option<bool>,
    /// Question: may be answered in one's own words (the phone sends the person back to the computer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_text: Option<bool>,
    /// Question: several asked at once, each with its options (`question` and `options` are the
    /// first; `free_text` stays true, so an older phone sends the person back to the computer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub questions: Option<Vec<QuestionPart>>,
    /// Question: one the window asked when its turn ended, in its own words ("the window asks you"). No tool
    /// waits on it: an answer is said to the window as words, and the card goes when the window
    /// works again. An older phone shows it as a plain question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closing: Option<bool>,
    /// Question: the window offers to split a piece of work off into a new task of its own (the
    /// desktop app's "suggest a new task"); `closing` is set too, so an older screen shows it as
    /// "the window asks you" with three buttons.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<Proposal>,
    /// Question: a step only the person can do at the computer ("needs you at the computer"): the window
    /// registered it in a turn the phone's words started. One button, "Got it" (`app` `got_it`),
    /// which only takes the card away; `closing` is set too, so it goes when the window works
    /// again, and an older screen shows it as "the window asks you" with that one button.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_computer: Option<AtComputer>,
    /// Question: Claude drew a picture for the person earlier in the same round (a `kind: drawing`
    /// line of the task's conversation): `true`, else not sent. The lists say so under the question
    /// ("a picture is attached, tap to see"); the picture itself is on the task's page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawing: Option<bool>,
    /// "Later" (`card.later`): still open and answerable, listed on its own under
    /// "waiting for your decision", counted and notified nowhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later: Option<bool>,
    /// Ignored from "Later" (`card.ignore`): out of every list, nothing said to the window,
    /// which goes on waiting; still on the task's own page, still answerable there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored: Option<bool>,
    /// Plan: the whole plan, shown as the card's body. "The window asks you": the round's short summary the
    /// window wrote with its question (the desktop app's next-step box `recap`), shown under the
    /// question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Run-command permission: the command in plain words, worked out by the computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explain: Option<Explain>,
    /// A merge card's fields.
    #[serde(flatten)]
    pub merge: MergeInfo,
    /// A release card's fields.
    #[serde(flatten)]
    pub release: ReleaseInfo,
    /// How many times this task asked.
    #[serde(flatten)]
    pub asks: AskCount,
}

/// How many times a task asked, on a permission card: "time N" from the second time today, and
/// the one-tap "no need to ask for this task for 1 hour" from the third within 10 minutes. Set by the computer
/// when the card is raised.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskCount {
    /// The how-manyth permission card of this task today (local day), counting this one; only
    /// from 2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asks_today: Option<u32>,
    /// Permission cards of this task in the last 10 minutes, counting this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asks_recent: Option<u32>,
    /// What "always allow" keeps allowing, as the card shows it (`npx vitest`: commands starting
    /// with it), when the card offers that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub always: Option<String>,
}

/// Where a task is in its life.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// Being worked on.
    Doing,
    /// Committed.
    Committed,
    /// Merged.
    Merged,
    /// Released.
    Released,
    /// Checked by the person after release.
    Verified,
    /// Finished with nothing changed.
    NoChange,
}

/// The state of a task's window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowState {
    /// Open.
    Open,
    /// Folded away by Claude Code.
    Collapsed,
    /// Closed.
    Closed,
    /// Stopped on the computer: nothing can be said to it from outside (an official limit).
    Stopped,
}

/// How a task asks for permission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// Every time.
    Ask,
    /// CouchShip's own auto-allow (third batch).
    Auto,
    /// Claude Code's own auto mode.
    Official,
}

/// One piece of work: the windows of one project and branch, or one window without a branch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Task {
    /// The task's id, unique in the account.
    pub id: String,
    /// Its name.
    pub name: String,
    /// The project's name.
    pub project: String,
    /// The branch, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Where it is.
    pub stage: Stage,
    /// A turn is running.
    pub busy: bool,
    /// Its window.
    pub window: WindowState,
    /// How it asks for permission.
    pub tier: Tier,
    /// The last time anything happened, UTC ISO time.
    pub last_activity: String,
    /// Its windows (sessions), so a `task_ref.window` can be matched to it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows: Option<Vec<String>>,
    /// The last command that ran.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_command: Option<String>,
    /// The first thing the person said to it since CouchShip was installed, one line, at most 120
    /// characters. Shown as the task's title, as people know a task by what they asked rather than
    /// by the title Claude gave the window; none for windows opened before, which keep `name`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked: Option<String>,
    /// The command running in it now, and since when; none between commands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<Running>,
    /// What git says about its branch.
    #[serde(flatten)]
    pub git: TaskGit,
    /// When the automatic tier's time away ends, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub away_until: Option<String>,
    /// The permission mode its window runs in, in Claude Code's own words (`auto`, `default`,
    /// `acceptEdits`, `plan`, `bypassPermissions`, `dontAsk`; `dontAsk` 2026-12-08): what the
    /// window itself says, or what it was started with until it does. Left out when not known (an
    /// older record).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    /// The model and effort it uses.
    #[serde(flatten)]
    pub model: TaskModel,
    /// `claude agents` says a window of it waits on the person (its own dialog: a question, a
    /// permission). With no card of it open, the pages say it waits in the window and cannot be
    /// answered here (a question handed back to the window was gone from CouchShip without a word).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_in_window: Option<bool>,
    /// What it waits for in its window, where that window is and what can be done from here: with
    /// `waiting_in_window`, or alone with `later` once the person said "not now".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_window: Option<InWindow>,
    /// What it has used since CouchShip was installed, on this computer: shown on its row with the
    /// model (a row without them could not be told apart). Absent before its first measured
    /// request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TaskUsage>,
    /// When the turn running now started, UTC ISO; none while no turn runs ("working, this turn 24
    /// minutes", as Claude's own window counts it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_since: Option<String>,
    /// When it last started work, UTC ISO: the start of its latest turn, kept when the turn ends
    /// (the tasks page goes by it, newest first). For a task at work whose start was not seen, its
    /// first activity; for a task kept from before this field, its last activity. None when nothing
    /// is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_turn_at: Option<String>,
    /// Only while it is at work and not waiting on the person: the last activity of the window at
    /// work that has been quiet longest, UTC ISO ("N minutes quiet" counts from it; finished and
    /// closed windows take no part).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quiet_since: Option<String>,
    /// Its latest turn ended in an error (the sign-in ran out, a limit, the service): since when,
    /// UTC ISO. Claude Code says only that it was an error, not which one. None while it is at work
    /// or waits on the person, and from its next turn on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed_at: Option<String>,
    /// Its turn ended, but work it left running goes on (background commands, subagents; a window
    /// at work was gone from the home page). `busy` stays true meanwhile, so every page keeps it
    /// under "working"; this says what it waits for. None while a turn runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<BackgroundWork>,
    /// When the task started: when CouchShip first saw a window of it, UTC ISO; it never changes.
    /// Shown on its card instead of how long it has run or waited (those mean nothing and put
    /// pressure on the person). None for tasks kept from before it was recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    /// The steps the window listed with Claude Code's own checklist tool; none when it listed none
    /// since CouchShip was installed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checklist: Option<Checklist>,
    /// Swiped out of the lists (`task.hide`, 2026-12-03): only hidden, it goes on as before; it
    /// comes back by itself when something new happens in it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// A turn of it ended with something to look at and the person has not looked yet (the blue
    /// dot): set by the computer, taken off only when the person says something to it or a page
    /// that really shows it says so (`task.seen`); asking for its detail or opening its page does
    /// not.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unseen: bool,
    /// Pinned to the top of the task list (`task.pin`); only the person changes it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// The task it was split off from: a desktop session started from another one, or a stopped one
    /// carried on in a copy (its card says "split off from {that task}", and that task lists the
    /// ones split off from it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// Only from before CouchShip: it came in from Claude Code's own list of past tasks and none of
    /// its windows has been open since. History, not something finished: the home page's
    /// "recent tasks" leaves it out (the tasks page lists it as usual). Goes for good once a window
    /// of it is open.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub history: bool,
}

/// Work a task left running after its turn ended ([`Task::background`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackgroundWork {
    /// How many are still running.
    pub n: u32,
    /// The first one: a command's first line, or what it was sent to do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<String>,
    /// Since when it waits for it, UTC ISO: when the turn ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
    /// Each piece, at most five (the line says which, a tap lists them, each can be stopped). Empty
    /// from an older core.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<BackgroundPiece>,
}

/// One piece of work a task left running ([`BackgroundWork::items`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackgroundPiece {
    /// Claude Code's id for it: `task.background.stop` names it. None: it cannot be stopped one by
    /// one (an older plugin).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// `shell` (a command), `subagent` (a helper), `monitor`, `workflow`, or another of Claude
    /// Code's kinds (watching a published page…); the phone and the Mac word it.
    pub kind: String,
    /// The window's own plain sentence for it; never a command's text when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<String>,
    /// When CouchShip first saw it running, UTC ISO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
}

/// A window's checklist as it stands: the steps in the window's order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Checklist {
    /// The steps, at most [`CHECKLIST_MAX`].
    pub items: Vec<ChecklistItem>,
    /// When the computer last saw it change, UTC ISO.
    pub at: String,
    /// Steps past [`CHECKLIST_MAX`] were left off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}

/// The most steps a checklist carries.
pub const CHECKLIST_MAX: usize = 100;

/// One step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecklistItem {
    /// The window's own id for it (`TaskCreate`), or its place counted from 1.
    pub id: String,
    /// The window's words, as written.
    pub text: String,
    /// `pending`, `in_progress` or `completed`.
    pub status: String,
}

/// A window waiting on the person in its own dialog (`in_window`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InWindow {
    /// `permission` (`claude agents` says `permission prompt`) or `input` (anything else).
    pub waits_for: String,
    /// `background` (no window: `claude --bg`), `claude_app`, `app` (a terminal or editor app,
    /// named in `app`), `terminal` (no app found).
    pub place: String,
    /// The app it is open in, for `app`: its name as macOS has it (`Terminal`, `iTerm2`, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// The window's own name on the Claude side, to look for it there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_name: Option<String>,
    /// A background window's short id (`claude attach {short_id}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_id: Option<String>,
    /// Since when it waits: its last activity, UTC ISO.
    pub since: String,
    /// What it wants to do: the title of the card it had here before the question went back
    /// to the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked: Option<String>,
    /// That card's command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// `returned` (a card of it was here and went back to the window unanswered) or `not_here`.
    pub why: String,
    /// "Open that window" can bring it up on the computer.
    pub can_open: bool,
    /// "Stop it" can stop it (background windows).
    pub can_stop: bool,
    /// The person said "not now" to this wait: shown on its row, counted nowhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later: Option<bool>,
    /// Ignored from "Later": out of the lists; the window goes on waiting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored: Option<bool>,
    /// That card's command in plain words: what allowing it does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explain: Option<Explain>,
    /// What CouchShip said to the window for the person just before this wait (a merge card's
    /// "Merge into main"...): the card's story begins there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub said: Option<SaidFor>,
    /// CouchShip brought this window back in the background itself to say those words (its
    /// window on the Claude side was closed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brought_back: Option<bool>,
    /// "Allow here" can answer it from here: a permission, a background window, the command
    /// known (`task.window` `allow`: the window is stopped and brought back, and the same command
    /// asked again within minutes is allowed once).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_allow: Option<bool>,
    /// The card it had here, as it was (the question with its options, or what it wants to run),
    /// for `why: returned`: shown and answered as any card, with `task.window` `answer`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<Box<Card>>,
    /// `card` can be answered from here: `task.window` `answer` with `card.id` and a `choice` in
    /// the words of `card.answer`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_answer: Option<bool>,
    /// Why not, without `can_answer`: `not_here` (this question never came through CouchShip, so
    /// what it says is not known), `no_plugin` (CouchShip is not in that window now).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_answer: Option<String>,
}

/// What CouchShip said to a task's window for the person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SaidFor {
    /// `merge` (a merge card's button), `release`, `answer` (a "the window asks you" card's), `say`.
    pub kind: String,
    /// When, UTC ISO.
    pub at: String,
}

/// A task's usage so far: all four kinds of tokens added up, and the same at pay-as-you-go
/// prices when every model it used is on the price list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskUsage {
    /// Input, output, cache read and cache write tokens, added up.
    pub tokens: u64,
    /// At pay-as-you-go prices, USD; absent when a model it used is not on the price list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usd: Option<f64>,
}

/// Why a card left the ledger.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoveReason {
    /// Answered on the computer first.
    AnsweredOnPc,
    /// Answered on this phone.
    AnsweredOnPhone,
    /// Answered on another phone.
    AnsweredByOtherPhone,
    /// Waited too long.
    Expired,
    /// Its window went away.
    WindowGone,
}

/// The whole ledger.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    /// The ledger's generation: a new one each time it is rebuilt and versions start over.
    pub epoch: String,
    /// Its version.
    pub version: u64,
    /// The computer, `null` before it is known.
    pub computer: Option<Computer>,
    /// Cards waiting.
    pub cards: Vec<Card>,
    /// Tasks.
    pub tasks: Vec<Task>,
    /// The projects a new task can be started in (second batch); absent: the phone falls back to
    /// the tasks' projects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<Project>>,
}

/// A project a new task can be started in (NTF0).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    /// `p_` and 12 hex digits, the same for the same folder.
    pub id: String,
    /// The folder's name.
    pub name: String,
    /// The whole path.
    pub path: String,
    /// It is a git repository.
    pub git: bool,
    /// The folder is still there.
    pub exists: bool,
    /// When a window last worked in it.
    pub last_used: String,
}

/// Which collection a change is to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Coll {
    /// Cards.
    Cards,
    /// Tasks.
    Tasks,
}

/// One change to the ledger.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
// A patch holds a handful of ops for a moment; boxing the big variant would buy nothing.
#[allow(clippy::large_enum_variant)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// A card or task added or replaced.
    Upsert(Upsert),
    /// A card or task removed.
    Remove {
        /// From which collection.
        coll: Coll,
        /// Its id.
        id: String,
        /// Why (cards).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<RemoveReason>,
    },
    /// The computer replaced.
    Set(SetComputer),
}

/// The item of an upsert, tagged by its collection. A card and a task are close in size; one is
/// sent at a time, so boxing either would only add an allocation.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "coll", content = "item", rename_all = "snake_case")]
pub enum Upsert {
    /// A card.
    Cards(Card),
    /// A task.
    Tasks(Task),
}

/// The computer, for `op: set`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "coll", content = "item", rename_all = "snake_case")]
pub enum SetComputer {
    /// The computer.
    Computer(Computer),
}

/// Changes from `base_version` to `version`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Patch {
    /// The ledger's generation.
    pub epoch: String,
    /// The version these changes apply to.
    pub base_version: u64,
    /// The version after them.
    pub version: u64,
    /// The changes, in order.
    pub ops: Vec<Op>,
    /// The version the patches sent together end at: on each of them, so the phone knows more are
    /// coming and keeps its screen as it was until it has them all, then shows the result at once
    /// (2026-12-10: the phone replayed a day of work, a patch at a time). Older cores leave it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_version: Option<u64>,
}

/// The rest of a ledger too big for one relay message: the `ledger.snapshot` carries what matters
/// most and says how many cards and tasks it left out (`more`); the phone asks
/// (`ledger.more.request`) and gets them in pages. A page only adds: the phone takes the cards and
/// tasks it does not have yet, and never lets a page undo a patch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct More {
    /// The ledger's generation.
    pub epoch: String,
    /// The ledger's version when the pages were made.
    pub version: u64,
    /// This page's number, from 0.
    pub seq: u32,
    /// The last page.
    pub last: bool,
    /// Cards waiting that did not fit.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cards: Vec<Card>,
    /// Tasks that did not fit.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tasks: Vec<Task>,
}

/// What still waits on the person, ids only (`ledger.waiting`, 2026-12-12): goes before a whole
/// ledger and before its pages, to phones that say they take it (`caps`: `waiting`). Until all the
/// pages are in, a phone goes on showing what it had; with this it puts away at once every card
/// and every "waiting for you in the window" that is over, and every "running" of a task that is done.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Waiting {
    /// The ledger's generation.
    pub epoch: String,
    /// The ledger's version when this was made.
    pub version: u64,
    /// Every card there is now.
    pub cards: Vec<String>,
    /// Every task waiting in a window of its own (`in_window`).
    pub tasks: Vec<String>,
    /// Every task at work (`busy`). A computer of before this does not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub busy: Option<Vec<String>>,
}

// ---------------------------------------------------------------- task detail

/// A command running now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Running {
    /// The command.
    pub command: String,
    /// Since when, UTC ISO time.
    pub since: String,
}

/// A command that ran.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandRun {
    /// The command.
    pub command: String,
    /// When, UTC ISO time.
    pub at: String,
    /// It failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<bool>,
}

/// A step that is not a command: a file read, a search, an edit, a
/// helper sent off, a web lookup. The conversation folds the steps between two sentences into a
/// line ("looked at 8 files, changed 2 files").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    /// `read`, `search`, `edit`, `agent` or `web`.
    pub kind: String,
    /// The file, relative to the task's folder when it is inside it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// A helper's task, a web search's words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<String>,
    /// When it started, UTC ISO time.
    pub at: String,
    /// For a helper: when it came back. A helper with none is still out while its turn runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
    /// It failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<bool>,
}

/// Who said something.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Who {
    /// The person.
    You,
    /// Claude.
    Claude,
    /// A line the computer adds (the model switched), with `note`.
    Note,
}

/// What a `who: note` line says (MS3 / MS4): `kind: model`, the model now used, and what it was
/// before; `kind: turn`, a turn ended: `outcome` `done` or `stopped`,
/// with how long it took; `kind: settled` (2026-12-04), a question the window asked was settled
/// elsewhere and its card taken away: `outcome` `merged` or `branch_gone`, the question in the
/// message's `text`; `kind: drawing`, a picture Claude drew for the person with the desktop app's
/// drawing tool: `outcome` `ok` with the picture in `code`, `too_big` (over [`MAX_DRAWING`], no
/// `code`) or `missing` (the window's plugin is an older one that sends no pictures), its short
/// name in the message's `text`. A phone or a Mac that does not know a `kind` shows nothing for it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    /// `model`, `turn`, `settled` or `drawing`.
    pub kind: String,
    /// `applied` or `failed`; for `turn`, `done` or `stopped`; for `drawing`, `ok`, `too_big` or
    /// `missing`.
    pub outcome: String,
    /// The model's label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    /// The effort.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The label before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prev_label: Option<String>,
    /// The effort before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prev_effort: Option<String>,
    /// Why it failed, as given; for `kind: turn`, why the turn ended as Claude Code gives it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// For `kind: turn`: how long the turn took, in milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms: Option<u64>,
    /// For `kind: drawing`, `outcome: ok`: the picture, a piece of SVG (starts with `<svg`) or an
    /// HTML fragment as Claude wrote it, at most [`MAX_DRAWING`] bytes. It is Claude's own writing:
    /// whoever draws it keeps it apart from everything else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// The most a drawing's code may be, in UTF-8 bytes: a task's detail goes to a phone in one relay
/// message of 44 KB, and a drawing is one line of it; 16 KB (about 18 KB once quoted as JSON)
/// leaves more than half for the words around it. The ones seen so far were under 3 KB, the
/// official examples under 7 KB.
pub const MAX_DRAWING: usize = 16 * 1024;

/// Where the person said it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    /// On the computer.
    Pc,
    /// On a phone.
    Phone,
}

/// How the person put it into words. Typed is the default and not written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Input {
    /// Spoken on the phone and turned into text there; the window got only the text.
    Voice,
}

/// `input: "voice"` on a phone's `task.say` / `task.new`. Any other value, a value of another
/// kind, or none is typed: like unknown fields, it is read leniently, and it never changes the
/// words the window gets, so a wrong marker must not stop them from being said.
fn spoken(v: &Value) -> bool {
    v.get("input").and_then(Value::as_str) == Some("voice")
}

/// One message of the conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Message {
    /// Who.
    pub who: Who,
    /// Where, for the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<Via>,
    /// Spoken on a phone; not written when typed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<Input>,
    /// What was said.
    pub text: String,
    /// The names of the files sent with it, typed on the computer (`prompt`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<String>>,
    /// The pictures pasted with it on the computer (`images`, 2026-11-25): the core keeps each one,
    /// a phone asks for its preview with `task.image.request`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<ImageRef>>,
    /// For `who: claude`: said in the middle of a turn, before a tool call
    ///. Not written for a turn's last words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<bool>,
    /// For `who: note`: what the line says.
    #[serde(flatten, default, skip_serializing_if = "Option::is_none")]
    pub note: Option<Note>,
    /// When, UTC ISO time.
    pub at: String,
    /// Said on a phone: when the phone sent it, UTC ISO (the envelope's time), while `at` is when
    /// the window took it (listed at `sent_at`, else `at`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<String>,
    /// A file sent from a phone: `text` is what the window was told and is never shown; the pages
    /// show the picture (in `images`) or the file's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<SentFile>,
}

/// A file a `task.new` says comes with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewFile {
    /// The phone's id for it, given again on its `task.file`.
    pub file_id: String,
    /// Its name on the phone.
    pub name: String,
    /// Its type.
    #[serde(default)]
    pub mime: String,
    /// Bytes.
    #[serde(default)]
    pub size: u64,
}

/// A file a phone sent, as a message of the conversation shows it (`file`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SentFile {
    /// Its name on the phone.
    pub name: String,
    /// Its type, as the phone said.
    pub mime: String,
    /// Bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// A picture pasted with a message on the computer (`images`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageRef {
    /// The core's name for it: `im_` and letters, digits or `-` (the plugin picks it).
    pub id: String,
    /// The pasted file's name, when it had one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// An image id as the plugin may pick it: `im_`, then 6 to 60 of `a-z`, `0-9`, `-`. Anything else
/// is never a file name.
pub fn image_id_ok(id: &str) -> bool {
    id.strip_prefix("im_").is_some_and(|r| {
        (6..=60).contains(&r.len())
            && r.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// A task's detail, sent when the phone opens it and again while it is open and changes.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct TaskDetail {
    /// The task.
    pub task_id: String,
    /// When it started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    /// Commands running now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<Vec<Running>>,
    /// When the last turn ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_done_at: Option<String>,
    /// When it was stopped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped_at: Option<String>,
    /// Commands that ran.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commands: Option<Vec<CommandRun>>,
    /// The other steps, oldest first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<Vec<Step>>,
    /// When the turn now running (or the last one) started: a message said after it waits for
    /// that turn to end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_started_at: Option<String>,
    /// The conversation the plugin has seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<Vec<Message>>,
    /// How many earlier messages could still be fetched; 0 when there are none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earlier: Option<u32>,
    /// The files changed in its folder, names and counts only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<DetailChanges>,
    /// Only to a phone that takes `task.detail.append`: this detail's number, which the next append
    /// builds on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    /// Its conversation from Claude Code's own record, for a task CouchShip has none of: `read`
    /// (the words, commands and steps here, or the part before what CouchShip has, were read from
    /// it just now: shown, never kept, the phone does not store them), `reading`, `none` (Claude
    /// Code keeps nothing of it: it keeps 30 days), `failed`, `unsupported` (this computer cannot
    /// read it: no helper, an Intel Mac). Left out otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub past: Option<String>,
    /// What Claude is doing this moment inside one model request (`live`): there only while a
    /// request of the main loop is under way and the task is busy. Older phones skip it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live: Option<LiveNow>,
}

/// [`TaskDetail::live`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct LiveNow {
    /// `thinking` (the request went out, nothing visible yet: what Claude thinks is never shown),
    /// `writing` (its words are coming), `tool` (it is writing a tool call).
    pub phase: String,
    /// Since when this phase, UTC ISO time.
    pub since: String,
    /// `tool`: the tool's name as Claude Code names it (`Bash`, `Edit`, `mcp__server__tool`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// `tool`: the file's name, the command, the search, once known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<String>,
    /// `writing`: the words so far (at most 4000 characters; the whole come as a message when the
    /// step ends, in the same place).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// The detail's changes block: names and counts, never lines.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct DetailChanges {
    /// The files are committed (on the branch) rather than in the folder; the core reads the
    /// folder, so `false`.
    pub committed: bool,
    /// The files.
    pub files: Vec<ChangedFile>,
}

/// One file in [`DetailChanges`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ChangedFile {
    /// The path in the repository.
    pub path: String,
    /// Lines added.
    pub add: u64,
    /// Lines removed.
    pub del: u64,
    /// A new file.
    #[serde(default)]
    pub new: bool,
}

// ---------------------------------------------------------------- what the phone sends

/// A message from the phone, as the desktop understands it.
#[derive(Debug, Clone, PartialEq)]
pub enum FromPhone {
    /// Received.
    Ack {
        /// The id of the message received.
        ack_of: String,
    },
    /// Send the whole ledger.
    SyncRequest {
        /// The version the phone has.
        have_version: Option<i64>,
        /// `connected` or `gap`, for the log.
        reason: Option<String>,
        /// The generation of the ledger the phone has (2026-12-04; older phones do not say). With
        /// it the computer sends only what the phone lacks: nothing when it is up to date, the
        /// changes since `have_version` when it still has them, the whole ledger otherwise.
        epoch: Option<String>,
    },
    /// The rest of a ledger too big for one message (`ledger.more.request`).
    MoreRequest {
        /// The generation of the ledger the phone has.
        epoch: Option<String>,
        /// The version of the `ledger.snapshot` whose `more` it asks for.
        version: Option<i64>,
    },
    /// An answer to a card.
    CardAnswer {
        /// The card.
        card_id: String,
        /// The answer.
        choice: String,
        /// Why, when rejecting a plan.
        reason: Option<String>,
    },
    /// Put a card off, or back (`card.later`, 2026-12-04).
    CardLater {
        /// The card.
        card_id: String,
        /// `true` puts it off, `false` puts it back.
        later: bool,
    },
    /// Ignore a card put off, or take that back (`card.ignore`, 2026-12-05): only out of the lists.
    CardIgnore {
        /// The card.
        card_id: String,
        /// `true` ignores it, `false` lists it again (the undo).
        ignored: bool,
    },
    /// Something to say to a task's window.
    TaskSay {
        /// The task.
        task_id: String,
        /// What to say.
        text: String,
        /// Wake a closed window (second batch).
        resume: bool,
        /// Spoken on the phone (`input: "voice"`): the text is said as it is.
        voice: bool,
        /// Pictures and files sent with these words: their `task.file`s name this say
        /// (`say_msg_id`); the words wait for them and go in as one message. Empty: words alone, as
        /// before.
        files: Vec<NewFile>,
    },
    /// Run a one-line command from Claude's reply in a task's window (`task.run`): with the
    /// window's own Bash tool after Claude Code's permission check, then the command and what it
    /// printed go into the conversation as the person's words. Answered with a `task.say.result`
    /// naming this message.
    TaskRun {
        /// The task.
        task_id: String,
        /// The command, one line, as shown in the reply.
        command: String,
    },
    /// Send this task's detail.
    TaskDetailRequest {
        /// The task.
        task_id: String,
        /// The phone takes `task.detail.append`: after one whole detail, only what changed. Old
        /// phones leave it out and get the whole detail each time.
        append: bool,
        /// The `seq` of the detail the phone has, if any: when it is the computer's, an (often
        /// empty) append answers instead of the whole detail.
        seq: Option<u64>,
        /// The phone shows [`TaskDetail::live`] (2026-12-09): only then is it sent, and the detail
        /// pushed more often while there is one. Phones from before leave it out and get what
        /// they always got, at the pace they always got it.
        live: bool,
    },
    /// Send the preview of a picture in a task's conversation.
    TaskImageRequest {
        /// The task.
        task_id: String,
        /// The picture (`images[].id`).
        image_id: String,
        /// The whole picture, not the preview (opened full screen): it comes as a file the phone
        /// fetches (`task.image` with `blob`).
        full: bool,
    },
    /// Stop this task.
    TaskStop {
        /// The task.
        task_id: String,
        /// "Send now" under words that wait: stop what the window is doing only while these words
        /// (`task.say`'s `msg_id`) still wait in it, so they go in now. Already in, or not waiting
        /// in a window: nothing is stopped (`not_running`).
        say_msg_id: Option<String>,
    },
    /// A file sent with words will not come: it could not be sent from the phone
    /// (`task.file.skip`); the words go without it, at once.
    TaskFileSkip {
        /// The `task.say`'s msg_id.
        say_msg_id: String,
        /// The file's id in its `files`.
        file_id: String,
    },
    /// Stop one piece of the work this task left running (`task.background.stop`).
    TaskBackgroundStop {
        /// The task.
        task_id: String,
        /// The piece ([`BackgroundPiece::id`]).
        bg_id: String,
    },
    /// The conversation before `before` (`task.detail.before`): the phone scrolled to the top of
    /// what it keeps; answered with `task.detail.page`.
    TaskDetailBefore {
        /// The task.
        task_id: String,
        /// The oldest the phone has (ISO time): what comes is older.
        before: String,
    },
    /// What one piece of the work a task left running is doing (`task.background.detail`): answered
    /// with `task.background.detail` to this phone.
    TaskBackgroundDetail {
        /// The task.
        task_id: String,
        /// The piece ([`BackgroundPiece::id`]).
        bg_id: String,
    },
    /// A button of the "waiting for you in the window" card (`task.window`): `open`, `stop`, `later`,
    /// `allow` ("Allow here").
    TaskWindow {
        /// The task.
        task_id: String,
        /// `open`, `stop`, `later`, `unlater` (put back, 2026-12-04) or `answer` (2026-12-04).
        action: String,
        /// For `answer`: the card answered (`in_window.card.id`).
        card_id: Option<String>,
        /// For `answer`: as `card.answer`'s.
        choice: Option<String>,
        /// For `answer`: a plan sent back, why, as `card.answer`'s.
        reason: Option<String>,
    },
    /// Hide a task from the lists, or put it back (`task.hide`, 2026-12-03).
    TaskHide {
        /// The task.
        task_id: String,
        /// `true` hides it, `false` puts it back.
        hidden: bool,
    },
    /// The person has looked at a task, or at all of them (`task.seen`, 2026-12-07): its
    /// `unseen` goes.
    TaskSeen {
        /// The task; none with `all`.
        task_id: Option<String>,
        /// Every task ("mark all as read"), when no task is named.
        all: bool,
    },
    /// Pin a task to the top of the list, or take the pin off (`task.pin`, 2026-12-07).
    TaskPin {
        /// The task.
        task_id: String,
        /// `true` pins it, `false` takes the pin off.
        pinned: bool,
    },
    /// Archive a project, or bring it back (`project.archive`, 2026-12-03): its tasks are left
    /// out of the lists; nothing of it stops or is deleted.
    ProjectArchive {
        /// The project's name, as on its tasks.
        project: String,
        /// `true` archives it, `false` brings it back.
        archived: bool,
    },
    /// A task's permission tier (`task.tier`).
    TaskTier {
        /// The task.
        task_id: String,
        /// `ask` or `auto`.
        tier: String,
        /// Claude Code's own permission mode to switch its window to; given, `tier` is not read.
        mode: Option<String>,
        /// For `auto`: 2 or 8 hours, then back to asking.
        away_hours: Option<u32>,
    },
    /// Send the automatic decisions' state (`auto.request`).
    AutoRequest,
    /// The operation records (C26, `log.request`).
    LogRequest,
    /// The suggestion lists kept on the computer.
    DailySyncRequest,
    /// The automatic tier's main switch (`auto.switch`).
    AutoSwitch {
        /// On or off.
        enabled: bool,
    },
    /// "No need to ask for read-only commands" on or off (`auto.read_only`).
    AutoReadOnly {
        /// On or off.
        enabled: bool,
    },
    /// Take a rule away (`auto.rule.revoke`).
    AutoRuleRevoke {
        /// The rule.
        rule_id: String,
    },
    /// Add a rule for a project (`auto.rule.add`).
    AutoRuleAdd {
        /// The project.
        project_id: String,
        /// `allow` or `deny`.
        kind: String,
        /// The class of command (`npm test`).
        pattern: String,
    },
    /// "I checked it" (`task.verify`), or take it back.
    TaskVerify {
        /// The task.
        task_id: String,
        /// Take it back.
        undo: bool,
    },
    /// Send this task's changes (`task.diff.request`).
    TaskDiffRequest {
        /// The task.
        task_id: String,
    },
    /// A file from the phone, its parts waiting at the account service (`task.file`).
    TaskFile {
        /// The task whose window gets it; empty for a file sent with a new task (`new_msg_id`).
        task_id: String,
        /// Sent with a new task: that `task.new`'s `msg_id`, instead of `task_id`. The task starts
        /// once its files are in.
        new_msg_id: Option<String>,
        /// The id the `task.new`'s `files` gave it (or the `task.say`'s).
        file_id: Option<String>,
        /// Sent with words: that `task.say`'s `msg_id`; the words wait for it.
        say_msg_id: Option<String>,
        /// The parts' id at the service.
        blob_id: String,
        /// The name on the phone.
        name: String,
        /// Bytes.
        size: u64,
        /// Its type, as the phone says.
        mime: String,
        /// How many 1 MB parts.
        parts: u32,
        /// The whole file's SHA-256, hex.
        sha256: String,
        /// The file's key, base64 (only ever inside the end-to-end envelope).
        key: String,
        /// `image`, `video` or `file`.
        kind: String,
    },
    /// What the person did with a daily suggestion (second batch).
    DailyAction {
        /// The action's own id: the same one again is not done twice.
        action_id: String,
        /// The batch it was shown in.
        batch_id: String,
        /// The suggestion.
        item_id: Option<String>,
        /// The suggestion's lasting key.
        stable_key: String,
        /// `start`, `ignore`, `never`, `snooze`, `unignore`, `unnever`, `stop_reminding`; `later`,
        /// `unlater`, `done`, `undone`; `feedback` (only a reason or words for Claude, nothing else
        /// changes).
        action: String,
        /// For `start`: the words, as the person edited them.
        start_text: Option<String>,
        /// For `start`: the project.
        project_key: Option<String>,
        /// For `start`: the new task's choices, as in `task.new`.
        task: Option<Value>,
        /// Why: `already_done`, `not_important`, `bad_timing`, `wrong`.
        reason: Option<String>,
        /// Words for Claude about this suggestion ("tell Claude").
        note: Option<String>,
    },
    /// "Think again" (`daily.again`): the daily job runs now and adds only suggestions not given
    /// before; answered with `daily.action.result` under this `action_id`.
    DailyAgain {
        /// For the answer.
        action_id: String,
    },
    /// Daily suggestions turned on from the phone (`daily.turn_on`): as the Mac's "turn on daily suggestions",
    /// conversation records kept 30 days when they were off; the first batch is made at once.
    /// Answered with `daily.action.result` under this `action_id`.
    DailyTurnOn {
        /// For the answer.
        action_id: String,
    },
    /// A habit deleted in settings (`daily.habit.remove`).
    DailyHabitRemove {
        /// The habit.
        habit_id: String,
    },
    /// The usage page.
    UsageRequest {
        /// `week` or `month` (an old `day` is read as `week`).
        range: String,
        /// One task only (the task's usage page, schema 2).
        task_id: Option<String>,
    },
    /// Carry on a window stopped on the computer in a copy (second batch).
    TaskFork {
        /// The task.
        task_id: String,
        /// What to say to the copy.
        text: String,
    },
    /// Start a new background task (second batch).
    TaskNew {
        /// The project.
        project_id: String,
        /// The person's words.
        text: String,
        /// `ask`, `auto` or `official`.
        tier: String,
        /// Claude Code's own permission mode to start in (`auto`, `default`, `acceptEdits`, `plan`,
        /// `bypassPermissions`, `dontAsk`; `dontAsk` 2026-12-08). Given, it decides and `tier` and
        /// `plan_first` are not read; an older phone sends none.
        mode: Option<String>,
        /// Its own branch.
        worktree: bool,
        /// Plan first.
        plan_first: bool,
        /// Spoken on the phone (`input: "voice"`): the text is said as it is.
        voice: bool,
        /// For the automatic tier: 2 or 8 hours, then back to asking.
        away_hours: Option<u32>,
        /// The model (an alias from `computer.models`), none for the computer's own.
        model: Option<String>,
        /// The thinking effort, none for the computer's own.
        effort: Option<String>,
        /// A new folder to make and start in: `project_id` is then empty, so an older computer
        /// answers "unknown project" instead of starting somewhere else.
        new_folder: Option<NewFolder>,
        /// Files sent with the words: each comes as a `task.file` with this message's id as
        /// `new_msg_id`; the task starts once they are in.
        files: Vec<NewFile>,
        /// The helper to start as (`--agent`, a name from `computer.agents`), none for no helper.
        agent: Option<String>,
        /// With Claude in Chrome (`--chrome`).
        chrome: bool,
    },
    /// Switch a task's model or thinking effort.
    TaskModel {
        /// The task.
        task_id: String,
        /// An alias from `computer.models`; none keeps it.
        model: Option<String>,
        /// `low`…`max`; none keeps it.
        effort: Option<String>,
    },
    /// `people.keys.request` (2026-12): the phone just took up contacts and asks this computer,
    /// which holds the account's contact keys, for them; its two new public keys, to be checked
    /// against what it registered and put in a new device list.
    PeopleKeysRequest {
        /// X25519, base64.
        box_pub: String,
        /// Ed25519, base64.
        sign_pub: String,
    },
    /// `people.keys.share`: the phone hands this computer the account's contact keys.
    PeopleKeysShare(PeopleKeysShare),
    /// A type this build does not handle. The desktop answers `<type>.result` with `unsupported`.
    Unsupported {
        /// The message's type.
        kind: String,
        /// The whole message.
        raw: Value,
    },
}

/// Why a phone's plaintext could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    /// No `type`, or not a string.
    NoType,
    /// A known type with a field missing or of the wrong kind.
    BadField(String),
}

fn field<T: serde::de::DeserializeOwned>(v: &Value, name: &str) -> Result<T, ReadError> {
    serde_json::from_value(v.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|_| ReadError::BadField(name.into()))
}

impl FromPhone {
    /// Reads a phone's plaintext. Unknown fields are ignored; an unknown type is [`FromPhone::Unsupported`].
    pub fn read(v: Value) -> Result<FromPhone, ReadError> {
        let kind = v
            .get("type")
            .and_then(Value::as_str)
            .ok_or(ReadError::NoType)?
            .to_string();
        Ok(match kind.as_str() {
            "msg.ack" => FromPhone::Ack {
                ack_of: field(&v, "ack_of")?,
            },
            "ledger.sync.request" => FromPhone::SyncRequest {
                have_version: field(&v, "have_version")?,
                reason: field(&v, "reason")?,
                epoch: field(&v, "epoch")?,
            },
            "ledger.more.request" => FromPhone::MoreRequest {
                epoch: field(&v, "epoch")?,
                version: field(&v, "version")?,
            },
            "card.answer" => FromPhone::CardAnswer {
                card_id: field(&v, "card_id")?,
                choice: field(&v, "choice")?,
                reason: field(&v, "reason")?,
            },
            "task.say" => FromPhone::TaskSay {
                task_id: field(&v, "task_id")?,
                text: field(&v, "text")?,
                resume: field::<Option<bool>>(&v, "resume")?.unwrap_or(false),
                voice: spoken(&v),
                files: field::<Option<Vec<NewFile>>>(&v, "files")?.unwrap_or_default(),
            },
            "task.run" => FromPhone::TaskRun {
                task_id: field(&v, "task_id")?,
                command: field(&v, "command")?,
            },
            "task.detail.request" => FromPhone::TaskDetailRequest {
                task_id: field(&v, "task_id")?,
                append: v.get("append").and_then(Value::as_bool).unwrap_or(false),
                seq: v.get("seq").and_then(Value::as_u64),
                live: v.get("live").and_then(Value::as_bool).unwrap_or(false),
            },
            "task.image.request" => FromPhone::TaskImageRequest {
                task_id: field(&v, "task_id")?,
                image_id: field(&v, "image_id")?,
                full: field::<Option<bool>>(&v, "full")?.unwrap_or(false),
            },
            "task.stop" => FromPhone::TaskStop {
                task_id: field(&v, "task_id")?,
                say_msg_id: field::<Option<String>>(&v, "say_msg_id")?,
            },
            "task.file.skip" => FromPhone::TaskFileSkip {
                say_msg_id: field(&v, "say_msg_id")?,
                file_id: field(&v, "file_id")?,
            },
            "task.background.stop" => FromPhone::TaskBackgroundStop {
                task_id: field(&v, "task_id")?,
                bg_id: field(&v, "bg_id")?,
            },
            "task.detail.before" => FromPhone::TaskDetailBefore {
                task_id: field(&v, "task_id")?,
                before: field(&v, "before")?,
            },
            "task.background.detail" => FromPhone::TaskBackgroundDetail {
                task_id: field(&v, "task_id")?,
                bg_id: field(&v, "bg_id")?,
            },
            "task.window" => FromPhone::TaskWindow {
                task_id: field(&v, "task_id")?,
                action: field(&v, "action")?,
                card_id: field(&v, "card_id")?,
                choice: field(&v, "choice")?,
                reason: field(&v, "reason")?,
            },
            "card.later" => FromPhone::CardLater {
                card_id: field(&v, "card_id")?,
                later: field(&v, "later")?,
            },
            "card.ignore" => FromPhone::CardIgnore {
                card_id: field(&v, "card_id")?,
                ignored: field(&v, "ignored")?,
            },
            "task.hide" => FromPhone::TaskHide {
                task_id: field(&v, "task_id")?,
                hidden: field(&v, "hidden")?,
            },
            "task.seen" => {
                let task_id: Option<String> = field(&v, "task_id")?;
                let all = field::<Option<bool>>(&v, "all")?.unwrap_or(false);
                // One task or all of them: neither named is a message cut short.
                if task_id.is_none() && !all {
                    return Err(ReadError::BadField("task_id".into()));
                }
                FromPhone::TaskSeen { task_id, all }
            }
            "task.pin" => FromPhone::TaskPin {
                task_id: field(&v, "task_id")?,
                pinned: field(&v, "pinned")?,
            },
            "project.archive" => FromPhone::ProjectArchive {
                project: field(&v, "project")?,
                archived: field(&v, "archived")?,
            },
            "task.tier" => FromPhone::TaskTier {
                task_id: field(&v, "task_id")?,
                tier: field::<Option<String>>(&v, "tier")?.unwrap_or_else(|| "ask".into()),
                mode: field(&v, "mode")?,
                away_hours: field(&v, "away_hours")?,
            },
            "auto.request" => FromPhone::AutoRequest,
            "log.request" => FromPhone::LogRequest,
            "daily.sync.request" => FromPhone::DailySyncRequest,
            "auto.switch" => FromPhone::AutoSwitch {
                enabled: field(&v, "enabled")?,
            },
            "auto.read_only" => FromPhone::AutoReadOnly {
                enabled: field(&v, "enabled")?,
            },
            "auto.rule.revoke" => FromPhone::AutoRuleRevoke {
                rule_id: field(&v, "rule_id")?,
            },
            "auto.rule.add" => FromPhone::AutoRuleAdd {
                project_id: field(&v, "project_id")?,
                kind: field(&v, "kind")?,
                pattern: field(&v, "pattern")?,
            },
            "task.verify" => FromPhone::TaskVerify {
                task_id: field(&v, "task_id")?,
                undo: field::<Option<bool>>(&v, "undo")?.unwrap_or(false),
            },
            "task.diff.request" => FromPhone::TaskDiffRequest {
                task_id: field(&v, "task_id")?,
            },
            "task.file" => FromPhone::TaskFile {
                task_id: field::<Option<String>>(&v, "task_id")?.unwrap_or_default(),
                new_msg_id: field(&v, "new_msg_id")?,
                file_id: field(&v, "file_id")?,
                say_msg_id: field(&v, "say_msg_id")?,
                blob_id: field(&v, "blob_id")?,
                name: field(&v, "name")?,
                size: field(&v, "size")?,
                mime: field::<Option<String>>(&v, "mime")?.unwrap_or_default(),
                parts: field(&v, "parts")?,
                sha256: field(&v, "sha256")?,
                key: field(&v, "key")?,
                kind: field::<Option<String>>(&v, "kind")?.unwrap_or_else(|| "file".into()),
            },
            "daily.action" => FromPhone::DailyAction {
                action_id: field(&v, "action_id")?,
                batch_id: field(&v, "batch_id")?,
                item_id: field(&v, "item_id")?,
                stable_key: field(&v, "stable_key")?,
                action: field(&v, "action")?,
                start_text: field(&v, "start_text")?,
                project_key: field(&v, "project_key")?,
                task: field(&v, "task")?,
                reason: field(&v, "reason")?,
                note: field(&v, "note")?,
            },
            "daily.again" => FromPhone::DailyAgain {
                action_id: field(&v, "action_id")?,
            },
            "daily.turn_on" => FromPhone::DailyTurnOn {
                action_id: field(&v, "action_id")?,
            },
            "daily.habit.remove" => FromPhone::DailyHabitRemove {
                habit_id: field(&v, "habit_id")?,
            },
            "usage.request" => FromPhone::UsageRequest {
                range: field::<Option<String>>(&v, "range")?.unwrap_or_else(|| "week".into()),
                task_id: field(&v, "task_id")?,
            },
            "task.fork" => FromPhone::TaskFork {
                task_id: field(&v, "task_id")?,
                text: field(&v, "text")?,
            },
            "task.new" => FromPhone::TaskNew {
                project_id: field(&v, "project_id")?,
                text: field(&v, "text")?,
                tier: field::<Option<String>>(&v, "tier")?.unwrap_or_else(|| "ask".into()),
                worktree: field::<Option<bool>>(&v, "worktree")?.unwrap_or(true),
                plan_first: field::<Option<bool>>(&v, "plan_first")?.unwrap_or(false),
                voice: spoken(&v),
                away_hours: field(&v, "away_hours")?,
                model: field(&v, "model")?,
                effort: field(&v, "effort")?,
                mode: field(&v, "mode")?,
                new_folder: field(&v, "new_folder")?,
                files: field::<Option<Vec<NewFile>>>(&v, "files")?.unwrap_or_default(),
                agent: field::<Option<String>>(&v, "agent")?.filter(|a| !a.trim().is_empty()),
                chrome: field::<Option<bool>>(&v, "chrome")?.unwrap_or(false),
            },
            "task.model" => FromPhone::TaskModel {
                task_id: field(&v, "task_id")?,
                model: field(&v, "model")?,
                effort: field(&v, "effort")?,
            },
            "people.keys.request" => FromPhone::PeopleKeysRequest {
                box_pub: field(&v, "box_pub")?,
                sign_pub: field(&v, "sign_pub")?,
            },
            "people.keys.share" => FromPhone::PeopleKeysShare(PeopleKeysShare {
                account_sign_priv: field(&v, "account_sign_priv")?,
                profile_key: field(&v, "profile_key")?,
                claim_key: field(&v, "claim_key")?,
                device_list_version: field(&v, "device_list_version")?,
                profile_version: v.get("profile_version").and_then(Value::as_i64),
            }),
            _ => FromPhone::Unsupported { kind, raw: v },
        })
    }
}

// ---------------------------------------------------------------- what the desktop sends

/// What became of an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnswerOutcome {
    /// Handed to the window.
    Applied,
    /// Answered on the computer first.
    HandledOnPc,
    /// Answered on another phone first.
    HandledByOtherPhone,
    /// Too late.
    Expired,
    /// The window went away.
    WindowGone,
    /// This card cannot be answered from a phone.
    Unsupported,
}

/// What became of something said to a task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SayOutcome {
    /// The window took it.
    Delivered,
    /// Stopped on the computer: an official limit, it cannot be said from outside.
    WindowStopped,
    /// The window is not open.
    WindowClosed,
    /// Something else went wrong; `message` says what.
    Failed,
    /// The person stopped the task while it was being woken for these words: they did not go in.
    /// Not an error: the phone says so in grey, with "send again".
    Stopped,
    /// A `task.run` not run: Claude Code's permission check refused it, or the person said no on
    /// its card (or nobody could be asked); `message` says which. Only ever for a `task.run`.
    Refused,
    /// A `task.run` that ran, but whose result did not go to Claude: the window would not take the
    /// words (stopped on the computer). `message` is what the command printed (cut at 8000
    /// characters), for the person to see. Only ever for a `task.run`.
    RanNotHanded,
}

/// What became of a new task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NewOutcome {
    /// Started.
    Started,
    /// The folder was never trusted on the computer.
    NotTrusted,
    /// The model is not in the computer's list.
    UnknownModel,
    /// The effort is not one of the five.
    BadEffort,
    /// Something went wrong; `message` says what.
    Failed,
}

/// What became of a stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopOutcome {
    /// Stopped.
    Stopped,
    /// Nothing was running.
    NotRunning,
    /// Something went wrong; `message` says what.
    Failed,
}

/// A message from the desktop to a phone. Serialized with its `type`; the header is added by [`ToPhone::to_json`].
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type")]
pub enum ToPhone {
    /// Received.
    #[serde(rename = "msg.ack")]
    Ack {
        /// The id of the message received.
        ack_of: String,
    },
    /// Still here.
    #[serde(rename = "pc.heartbeat")]
    Heartbeat,
    /// The whole ledger.
    #[serde(rename = "ledger.snapshot")]
    Snapshot(Snapshot),
    /// Changes to the ledger.
    #[serde(rename = "ledger.patch")]
    Patch(Patch),
    /// The rest of a ledger too big for one message.
    #[serde(rename = "ledger.more")]
    More(More),
    /// What still waits on the person, ahead of a whole ledger.
    #[serde(rename = "ledger.waiting")]
    Waiting(Waiting),
    /// What became of an answer.
    #[serde(rename = "card.answer.result")]
    CardAnswerResult {
        /// The card.
        card_id: String,
        /// The answer's `msg_id`.
        answer_msg_id: String,
        /// What became of it.
        outcome: AnswerOutcome,
    },
    /// What became of something said.
    #[serde(rename = "task.say.result")]
    TaskSayResult {
        /// The task.
        task_id: String,
        /// The `task.say`'s `msg_id`.
        say_msg_id: String,
        /// What became of it.
        outcome: SayOutcome,
        /// For `failed`: the reason as given.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// A task's detail.
    #[serde(rename = "task.detail")]
    TaskDetail(TaskDetail),
    /// What changed in a task's detail since the one numbered `base`: only to a phone that asked
    /// with `append`.
    #[serde(rename = "task.detail.append")]
    TaskDetailAppend(serde_json::Map<String, Value>),
    /// A task's changes.
    #[serde(rename = "task.diff")]
    TaskDiff(TaskDiff),
    /// One piece of the work a task left running, told in full: what Claude sent a helper to do,
    /// what it has been doing, its report. Only to a phone that asked.
    #[serde(rename = "task.background.detail")]
    TaskBackgroundDetail(serde_json::Map<String, Value>),
    /// The conversation before a time: `messages`, `steps`, `commands` older than `before`, newest
    /// that fit; `earlier` still older. Only to a phone that asked.
    #[serde(rename = "task.detail.page")]
    TaskDetailPage(serde_json::Map<String, Value>),
    /// What became of a `task.hide`.
    #[serde(rename = "task.hide.result")]
    TaskHideResult {
        /// The `task.hide`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, or `unknown_task`.
        outcome: String,
    },
    /// What became of a `task.seen`.
    #[serde(rename = "task.seen.result")]
    TaskSeenResult {
        /// The `task.seen`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, or `unknown_task`.
        outcome: String,
    },
    /// What became of a `task.pin`.
    #[serde(rename = "task.pin.result")]
    TaskPinResult {
        /// The `task.pin`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, or `unknown_task`.
        outcome: String,
    },
    /// What became of a `project.archive`.
    #[serde(rename = "project.archive.result")]
    ProjectArchiveResult {
        /// The `project.archive`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, or `unknown_project`.
        outcome: String,
    },
    /// What became of a `task.tier`.
    #[serde(rename = "task.tier.result")]
    TaskTierResult {
        /// The `task.tier`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, `official_locked`, `failed`; for a mode switch also `needs_computer` and
        /// `new_task_only` (Don't ask for an open window or a task in the desktop app, 2026-12-08).
        outcome: String,
    },
    /// The automatic decisions: switch, today's counts, the last 30 days, the rules.
    #[serde(rename = "auto.state")]
    AutoState(serde_json::Map<String, Value>),
    /// What became of `auto.switch`, `auto.rule.revoke`, `auto.rule.add`.
    #[serde(rename = "auto.result")]
    AutoResult {
        /// The request's `msg_id`.
        req_msg_id: String,
        /// `applied`, `locked`, `hits_baseline`, `too_broad`, `failed`.
        outcome: String,
        /// For `hits_baseline`: the fixed rule it hits.
        #[serde(skip_serializing_if = "Option::is_none")]
        rule: Option<String>,
    },
    /// What became of a `task.verify`.
    #[serde(rename = "task.verify.result")]
    TaskVerifyResult {
        /// The `task.verify`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, or `failed` for an unknown task.
        outcome: String,
    },
    /// A picture's preview: a JPEG of at most 480 points a side and 30 KB, so the message stays
    /// under the relay's 64 KB.
    #[serde(rename = "task.image")]
    TaskImage {
        /// The task.
        task_id: String,
        /// The picture.
        image_id: String,
        /// `ok`, or `missing` (not kept on this computer, or no such picture).
        outcome: String,
        /// For `ok`: `image/jpeg`.
        #[serde(skip_serializing_if = "Option::is_none")]
        mime: Option<String>,
        /// For `ok`: the bytes, base64.
        #[serde(skip_serializing_if = "Option::is_none")]
        data: Option<String>,
        /// The whole picture asked for (`full`): outcome `blob`, the file the phone fetches from
        /// the account service as it fetches nothing else — `{blob_id, key, parts, sha256, size}`,
        /// sealed as a phone's file is.
        #[serde(skip_serializing_if = "Option::is_none")]
        blob: Option<Value>,
    },
    /// What became of a file from the phone.
    #[serde(rename = "task.file.result")]
    TaskFileResult {
        /// The `task.file`'s `msg_id`.
        req_msg_id: String,
        /// `saved` (in the inbox and handed to the window), `queued` (in the inbox; the window is
        /// at work and takes it when its turn ends, a `saved` follows), `not_handed` (in the inbox,
        /// but its window could not be told: `message` says why), `bad_hash`, `missing_part`,
        /// `too_large`, `failed`.
        outcome: String,
        /// For `saved`: where it is in the project, `.phone-inbox/<name>`.
        #[serde(skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        /// More about it, in English.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// Today's suggestions, as the daily task wrote them, less what the person said never to
    /// suggest again.
    #[serde(rename = "daily.batch")]
    DailyBatch(serde_json::Map<String, Value>),
    /// The operation records, newest first (C26, `log`).
    #[serde(rename = "log")]
    Log {
        /// `{ at, kind, device, task_id?, task_name?, text? }`.
        items: Vec<Value>,
    },
    /// "What you did on {day}" (`daily.recap`).
    #[serde(rename = "daily.recap")]
    DailyRecap(serde_json::Map<String, Value>),
    /// The suggestion lists kept on the computer.
    #[serde(rename = "daily.sync.state")]
    DailySyncState(serde_json::Map<String, Value>),
    /// What became of a `daily.action`.
    #[serde(rename = "daily.action.result")]
    DailyActionResult {
        /// The action's id.
        action_id: String,
        /// `applied`, `already_applied`, `unknown_item`, `failed`.
        outcome: String,
        /// For `failed` and `unknown_item`: why.
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        /// For a started task: `{ task_ref: { window, branch? } }`.
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<Value>,
    },
    /// The usage page.
    #[serde(rename = "usage")]
    Usage(serde_json::Map<String, Value>),
    /// What became of a `task.model`.
    #[serde(rename = "task.model.result")]
    TaskModelResult {
        /// The `task.model`'s `msg_id`.
        req_msg_id: String,
        /// `applied`, `unknown_model`, `bad_effort`, `failed`.
        outcome: String,
        /// For `applied`: the model now (full name).
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        /// Its label.
        #[serde(skip_serializing_if = "Option::is_none")]
        model_label: Option<String>,
        /// The effort now.
        #[serde(skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
    },
    /// What became of a `task.fork`.
    #[serde(rename = "task.fork.result")]
    TaskForkResult {
        /// The `task.fork`'s `msg_id`.
        req_msg_id: String,
        /// `started` or `failed`.
        outcome: String,
        /// For `started`: the copy's task.
        #[serde(skip_serializing_if = "Option::is_none")]
        task_id: Option<String>,
        /// For `failed`: why.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// What became of a new task.
    #[serde(rename = "task.new.result")]
    TaskNewResult {
        /// The `task.new`'s `msg_id`.
        new_msg_id: String,
        /// What became of it.
        outcome: NewOutcome,
        /// For `started`: the new task.
        #[serde(skip_serializing_if = "Option::is_none")]
        task_id: Option<String>,
        /// For `failed`: the reason as given.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        /// For `started`: the `file_id`s of files sent with it that did not come in time or could
        /// not be taken; the first words say so.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        files_missing: Vec<String>,
    },
    /// What became of a `task.window` (2026-11-25).
    #[serde(rename = "task.window.result")]
    TaskWindowResult {
        /// The `task.window`'s `msg_id`.
        req_msg_id: String,
        /// The task.
        task_id: String,
        /// The `task.window`'s `action`.
        action: String,
        /// `applied`, `not_waiting`, `cannot`, `failed`.
        outcome: String,
        /// For `failed`: why.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// What became of stopping one piece of background work (`task.background.stop`).
    #[serde(rename = "task.background.stop.result")]
    TaskBackgroundStopResult {
        /// The task.
        task_id: String,
        /// The piece.
        bg_id: String,
        /// The request's `msg_id`.
        req_msg_id: String,
        /// `stopped`, `not_running` (the window is gone or the piece already ended) or `failed`.
        outcome: String,
        /// For `failed`: the reason as given.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// What became of a stop.
    #[serde(rename = "task.stop.result")]
    TaskStopResult {
        /// The task.
        task_id: String,
        /// The `task.stop`'s `msg_id`.
        stop_msg_id: String,
        /// What became of it.
        outcome: StopOutcome,
        /// For `failed`: the reason as given.
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// `people.keys.request`: this computer just took up contacts and asks the phone, which holds
    /// the account's contact keys, for them (the other way round from [`FromPhone::PeopleKeysRequest`]).
    #[serde(rename = "people.keys.request")]
    PeopleKeysRequest {
        /// X25519, base64.
        box_pub: String,
        /// Ed25519, base64.
        sign_pub: String,
    },
    /// `people.keys.share`: this computer hands the phone the account's contact keys.
    #[serde(rename = "people.keys.share")]
    PeopleKeysShare(PeopleKeysShare),
}

impl ToPhone {
    /// The plaintext: the message with the common header (`schema`, `device_id`, `created_at`). A
    /// message that carries its own `schema` keeps it (`usage` is schema 2).
    pub fn to_json(&self, device_id: &str, created_at: &str) -> Value {
        let mut v = serde_json::to_value(self).expect("these types always serialize");
        let m = v.as_object_mut().expect("every message is an object");
        m.entry("schema").or_insert_with(|| SCHEMA.into());
        m.insert("device_id".into(), device_id.into());
        m.insert("created_at".into(), created_at.into());
        v
    }

    /// The answer to a type this build does not handle: `<type>.result`, `outcome: unsupported`,
    /// pointing back with `req_msg_id`, the way the phone matches every newer result.
    pub fn unsupported(kind: &str, req_msg_id: &str, device_id: &str, created_at: &str) -> Value {
        serde_json::json!({
            "type": format!("{kind}.result"), "schema": SCHEMA, "device_id": device_id, "created_at": created_at,
            "req_msg_id": req_msg_id, "outcome": "unsupported",
        })
    }

    /// Whether the phone acknowledges it. Heartbeats and acknowledgements are not acknowledged.
    pub fn wants_ack(&self) -> bool {
        !matches!(self, ToPhone::Ack { .. } | ToPhone::Heartbeat)
    }
}
