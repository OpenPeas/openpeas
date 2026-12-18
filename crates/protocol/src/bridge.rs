//! Between the plugin in each Claude Code window and the core, first batch: hello, events, cards
//! and their decisions, commands and their results.
//!
//! Unknown fields are ignored and unknown event kinds are skipped, so a newer plugin works with an
//! older core within the same `/v1`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The bridge version in this build (`bridge` in hello).
pub const BRIDGE: u32 = 1;

/// The first plugin version whose `wake` takes [`CmdKind::Wake`]'s `text`. The plugin says the Mac
/// app's version (bundle-core.sh stamps it); a window keeps the plugin it opened with, and a
/// desktop one is never told to reload, so older ones are still about.
pub const WAKE_WORDS_SINCE: &str = "0.1.36";

/// The first plugin version that looks up the desktop sessions' names ([`CmdKind::Titles`] with
/// `sessions`). An older one answers "unknown command" or reads a list it may not.
/// (`desktop_id`'s `parent` comes from 0.1.37 on.)
pub const TITLES_SINCE: &str = "0.1.42";

/// The first plugin version that sets a desktop session's permission mode ([`CmdKind::SetMode`],
/// and `mode` on [`CmdKind::Wake`]). An older one answers "unknown command" to
/// the first and leaves the second out.
pub const SET_MODE_SINCE: &str = "1.0.26";

/// The first plugin version that starts a task in the desktop app itself ([`CmdKind::Start`]).
/// An older one answers "unknown command".
pub const START_SINCE: &str = "1.0.24";

/// The first plugin version that archives a desktop session ([`CmdKind::Archive`]).
/// An older one answers "unknown command".
pub const ARCHIVE_SINCE: &str = "1.0.2";

/// `POST /v1/hello`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hello {
    /// The window (`$.session.id()`).
    pub window: String,
    /// This load of the plugin.
    pub instance: String,
    /// The bridge version the plugin speaks.
    pub bridge: u32,
    /// The plugin's version.
    #[serde(default)]
    pub plugin_version: String,
    /// Claude Code's version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_version: Option<String>,
    /// `terminal` or `desktop`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<String>,
    /// The window's folder.
    pub cwd: String,
    /// The model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The permission mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// `user` or `bg`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// When the window's session began, ms (the fallback hook reads its transcript file's birth
    /// time; B9: a hook-only window that began after CouchShip was installed means the plugin did
    /// not load, `plugin_broken`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_started_ms: Option<u64>,
}

/// The answer to hello.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HelloReply {
    /// Whether the core works with this plugin.
    pub accept: bool,
    /// The core's version.
    pub core_version: String,
    /// The app has a newer plugin.
    pub newer_plugin: bool,
    /// Cards of this window still waiting from before a core restart.
    pub reopen_cards: Vec<String>,
    /// The window's cards are held: while the core is away the plugin waits for it, however long,
    /// also with a question asked in that time.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hold: bool,
    /// When not accepted: `plugin_too_old` or `core_too_old`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// One thing that happened in the window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    /// Increasing within an instance; the core drops repeats by `(instance, seq)`.
    pub seq: u64,
    /// When, milliseconds since the epoch.
    pub at: u64,
    /// What.
    #[serde(flatten)]
    pub kind: EventKind,
}

/// One rate-limit window as `session.measure` reports it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MeasuredLimit {
    /// Claude Code's own name for the window: `five_hour`, `seven_day`, a gateway's `spend_limit`
    /// (the three its types name), or whatever it adds later. The core passes every kind on
    /// (`quota.more`); measured 2026-12-07: a subscription reports the first two only.
    pub kind: String,
    /// Percent used.
    pub percent_used: f64,
    /// When it resets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
}

/// A desktop session's name in the app's list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DesktopTitle {
    /// What the app calls it (`local_…`).
    pub id: String,
    /// Its name there.
    pub title: String,
}

/// What happened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EventKind {
    /// What the Claude desktop app calls this session (`local_…`, not the session id).
    DesktopId {
        /// That id.
        id: String,
        /// The desktop session it was started from (`parentSessionId`), if any: the task it was
        /// split off from.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
    },
    /// The desktop app's sessions and their names as the app lists them now, put-away ones too
    /// (asked with [`CmdKind::Titles`]): a name changed there renames the task.
    DesktopTitles {
        /// Each session.
        titles: Vec<DesktopTitle>,
    },
    /// The window's working folder is now `cwd` (C22: the desktop app starts a session in a spare
    /// folder and then moves it to the one picked; `/cd`; a worktree move). The plugin reports it
    /// from `classic.CwdChanged` and when `$.session.root()` differs at a turn's start.
    Cwd {
        /// The folder, absolute.
        cwd: String,
        /// Its git branch: filled in by the core when the event arrives (the plugin does not send it).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch: Option<String>,
    },
    /// A turn started.
    TurnStart {
        /// The turn.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        /// A sub-agent's, if any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
    },
    /// A turn ended.
    TurnComplete {
        /// The turn.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        /// A sub-agent's, if any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        /// It was stopped.
        #[serde(default)]
        aborted: bool,
        /// Why it ended, as Claude Code gives it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        /// How long it took, in milliseconds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ms: Option<u64>,
    },
    /// A tool started.
    ToolStart {
        /// The tool.
        tool: String,
        /// The call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        /// A sub-agent's, if any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        /// Bash: the command.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
        /// The file read or written.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file: Option<String>,
        /// A helper's (Agent) task as Claude wrote it, a web search's words
        ///.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        what: Option<String>,
        /// A helper's (Agent) whole task as Claude sent it (its `prompt`, cut), for the page that
        /// tells the work left running.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        brief: Option<String>,
    },
    /// What a call names on the disk (L2 F16), told before it runs: whether a task opened for
    /// someone else's matter touched anything outside its project.
    ToolPaths {
        /// The call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        /// The files and folders it was given.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        paths: Vec<String>,
        /// Its command, or a piece of a long one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        script: Option<String>,
        /// It was refused after all: it touched nothing.
        #[serde(default)]
        refused: bool,
    },
    /// A tool finished.
    ToolDone {
        /// The tool.
        #[serde(default)]
        tool: String,
        /// The call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        /// It failed.
        #[serde(default)]
        is_error: bool,
        /// It went on in the background as this task.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        background_task: Option<String>,
        /// A command gone to the background: the file Claude Code writes its output to, as its
        /// result says (「Output is being written to: …」), for the page that tells it (a
        /// background command's page showed only its one line).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output_file: Option<String>,
        /// The Claude desktop app's drawing tool (`mcp__…__show_widget`) showed the person a
        /// picture: what it drew, for the phone and the Mac to draw in the same place. Only the
        /// main loop's, only a call that did not fail.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        drawing: Option<Drawing>,
    },
    /// The window registered what it asks the person before its turn ends ("Window asks you"): the
    /// desktop app's next-step box (`mcp__ccd_turn__wrap_up` with `ask`). The core raises a
    /// question card when the turn ends by itself, and closes it when the window works again.
    Ask {
        /// The question, as written.
        question: String,
        /// The replies offered as buttons, as written (the person's words back to the window).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        options: Vec<String>,
        /// All its buttons in their order, the desktop app's own among them (`app`); when there,
        /// the core uses these instead of `options`.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        buttons: Vec<AskButton>,
        /// The round's short summary written with the question (the next-step box `recap`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recap: Option<String>,
    },
    /// The window offered to split a piece of work off into a new task of its own (the desktop
    /// app's "Suggest a new task" card: `mcp__ccd_session__start_session` from the main
    /// loop). `own_initiative`: a card the person may start later, the call already
    /// returned with the app's id for it. `offer`: the call waits for the person to pick on the
    /// computer (`wait`), and nothing here can pick for them.
    Proposal {
        /// The app's id for its card (`task_id` in the tool's result; for `offer`, the call's id).
        id: String,
        /// The short title the window gave it.
        title: String,
        /// What the new task is to do, as the window wrote it (`prompt`, with `background` after it).
        prompt: String,
        /// In a folder of its own (`use_worktree`), when the window said.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree: Option<bool>,
        /// `offer`: the window waits on the computer for the person's pick.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        wait: Option<bool>,
    },
    /// A step only the person can do at the computer ("Needs doing at the computer"): the window called
    /// CouchShip's own tool (`mcp__couchship__at_computer`) from the main loop. The core raises a
    /// card at once; it goes when the window works again, when the window ends, or when the person
    /// taps "Got it".
    AtComputer {
        /// What to do there.
        what: String,
        /// Why it cannot be done from the phone.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        why: Option<String>,
    },
    /// A proposal above is over: the window withdrew it (`mcp__ccd_session__dismiss_task`), or the
    /// `offer` call came back (picked on the computer).
    ProposalGone {
        /// Its id, as in [`EventKind::Proposal`].
        id: String,
    },
    /// Claude's answer, a piece at a time.
    Text {
        /// The turn.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        /// The step in the turn it was said in (`turn.step` `index`):
        /// each step's words are their own message. None: the turn's answer at its end.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<u32>,
        /// Said before a tool call: the turn goes on after it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mid: Option<bool>,
        /// The text.
        text: String,
    },
    /// What the main loop is doing inside one model request, as it streams (a 22-second think
    /// looked like a stuck window): `thinking` (the request went out), `writing` (words are coming,
    /// `text` so far), `tool` (a tool call is being written, `tool` and `what`), `done` (the step
    /// is over: its words come as [`EventKind::Text`]).
    Live {
        /// The turn.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        /// The step in the turn (`turn.step` `index`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<u32>,
        /// `thinking`, `writing`, `tool` or `done`.
        phase: String,
        /// `tool`: the tool's name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool: Option<String>,
        /// `tool`: the file's name, the command, the search.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        what: Option<String>,
        /// `writing`: the words so far (at most 4000 characters).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    /// Something said to the window.
    Prompt {
        /// `pc`, `phone` or `plugin`.
        origin: String,
        /// What.
        text: String,
        /// The names of the files attached, none: no files.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<String>>,
        /// The pictures among them, each sent on its own with `POST /v1/images`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<crate::sync::ImageRef>>,
    },
    /// The main loop's model and effort as last sent, reported when they change.
    Model {
        /// The full model name.
        id: String,
        /// The effort, when the request names one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        /// The window's own model or effort changed (`/model`, `/effort` typed on the computer):
        /// the pick from a phone or the Mac is dropped and the window's wins.
        #[serde(default)]
        pc_changed: bool,
    },
    /// Whether the window's own setting shows the pick from a phone or the Mac, reported when that
    /// changes: `false` when a desktop app window could not be switched to it (or a terminal
    /// window, never switched); the requests use the pick either way. The core keeps it as the
    /// task's `model_window_differs`.
    ModelShown {
        /// The window shows the pick (or nobody picked).
        shown: bool,
    },
    /// A main-loop request was refused because the model picked cannot be used. The plugin drops
    /// the pick; the core puts the task back on the model it had before and records `model_failed`.
    ModelRefused {
        /// The full model name the request named.
        model: String,
        /// The official wording, when there is one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// The window closed, or goes on as another one (`/clear`, `/resume`: that one says hello).
    SessionEnd {
        /// Why.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// One model request's tokens, from `turn.step`'s result (C17).
    Usage {
        /// The model that answered; "" when the plugin got none.
        #[serde(default)]
        model: String,
        /// Input tokens.
        #[serde(default)]
        input_tokens: u64,
        /// Output tokens.
        #[serde(default)]
        output_tokens: u64,
        /// Tokens read from the prompt cache.
        #[serde(default)]
        cache_read_input_tokens: u64,
        /// Tokens written to the prompt cache.
        #[serde(default)]
        cache_creation_input_tokens: u64,
        /// A sub-agent's, if any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
    },
    /// `session.measure`: the limits and the session's cost so far (C17).
    Measure {
        /// The rate-limit windows the last response reported.
        #[serde(default)]
        rate_limits: Vec<MeasuredLimit>,
        /// What the session cost so far, USD; absent where Claude Code keeps none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cost_usd: Option<f64>,
    },
    /// The window's checklist changed: the plugin turns the main
    /// loop's checklist tool calls into one of these; the core keeps the task's list and applies
    /// each to it.
    Checklist(ChecklistChange),
    /// What the window left running as its turn ended: the main loop's classic `Stop` hook lists
    /// background commands, subagents, monitors and workflows still at work; when they end Claude
    /// Code wakes the window with a new turn. Empty: nothing is left. Also sent empty after the
    /// phone's stop ended everything.
    Background {
        /// How many are left running.
        #[serde(default)]
        n: u32,
        /// The first few of them.
        #[serde(default)]
        tasks: Vec<BackgroundItem>,
    },
    /// A helper's report as it reaches the window (`agent.report`): its final words, cut.
    HelperReport {
        /// The helper (`agentId`, the background piece's id).
        agent: String,
        /// `completed`, `failed`, `stopped`.
        #[serde(default)]
        status: String,
        /// What it wrote.
        #[serde(default)]
        text: String,
    },
    /// What a command of the main loop printed: told just
    /// before its [`EventKind::ToolDone`], cut by the plugin (the start and the end kept). The core
    /// keeps it only for a task opened for someone else's matter, whose window that person sees
    /// (protocol-people 4.8 `ask.log`).
    ToolOutput {
        /// The call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        /// What it printed, as Claude saw it.
        #[serde(default)]
        output: String,
    },
    /// A kind this core does not use (`model` and newer ones).
    #[serde(other)]
    Other,
}

/// A picture Claude drew for the person, as the plugin reports it with the call's end
/// ([`EventKind::ToolDone`] `drawing`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Drawing {
    /// The call's `title`: a short name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The SVG or the HTML fragment, as Claude wrote it; none when it was too big to send.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// Longer than the plugin sends ([`crate::sync::MAX_DRAWING`]): only that there is one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub too_big: bool,
}

/// One piece of work left running ([`EventKind::Background`]).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackgroundItem {
    /// Claude Code's own id for it, what `TaskStop` takes (stopped one by one from the phone or the
    /// Mac). None from an older plugin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// `shell`, `subagent`, `monitor`, `workflow`, as Claude Code labels it.
    #[serde(default)]
    pub r#type: String,
    /// The window's own plain sentence for it (Bash's `description`, what a subagent was sent to
    /// do), else a command's first line; an older plugin sends the command first.
    #[serde(default)]
    pub what: String,
}

/// What a checklist tool call did, as the plugin sends it. Several may be set; they apply in
/// this order: `items`, `add`, `update`, `done`, `start`, `advance`, `wrap_up`, `all_done`, `turn_done`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecklistChange {
    /// The whole list (the desktop app's plan with `items`, `TaskList`, `TodoWrite`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<ChecklistStep>>,
    /// A step added at the end (`TaskCreate`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub add: Option<ChecklistStep>,
    /// A step changed by its id (`TaskUpdate`); `status` `deleted` takes it off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update: Option<ChecklistStep>,
    /// Steps done, by place counted from 1 (the desktop app's plan `done`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub done: Vec<u32>,
    /// The step started, by place counted from 1 (the desktop app's plan `start`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<u32>,
    /// The step in progress is done and the next one not started begins (the plan `advance`).
    #[serde(default)]
    pub advance: bool,
    /// Every step is done: the turn that called the desktop app's next-step box ended with no
    /// subagent still at work (before, every call of the box).
    #[serde(default)]
    pub all_done: bool,
    /// The desktop app's next-step box was called: the list is done only if no step is still not
    /// started (the steps in progress are then done); otherwise it stays as the plan last said
    /// (wrapped up with four helpers at work, the phone said 9/9).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wrap_up: bool,
    /// A turn of the desktop app's plan ended normally without the next-step box, no subagent at
    /// work: the steps in progress are done, as the desktop app shows them; the ones not started
    /// stay (the window had answered, the list still said 0/1).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub turn_done: bool,
}

/// One step as the plugin read it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecklistStep {
    /// The window's id for it, when the tool has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Its words; empty in an `update` that leaves them.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// `pending`, `in_progress`, `completed` (`deleted` in an `update`); empty: left as it is.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub status: String,
}

/// `POST /v1/events`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Events {
    /// The window.
    pub window: String,
    /// The instance.
    pub instance: String,
    /// What happened, in order.
    pub events: Vec<Event>,
}

/// `POST /v1/cards`: the window asks for permission or asks a question.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardRequest {
    /// The window.
    pub window: String,
    /// The instance.
    pub instance: String,
    /// The plugin's id for the card; the same again after a core restart.
    pub card_id: String,
    /// The tool, as Claude Code names it (`Bash`, `Edit`, `AskUserQuestion`, ...).
    pub tool: String,
    /// The tool's input, as given.
    #[serde(default)]
    pub input: Value,
    /// Claude Code's permission suggestions, as given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestions: Option<Value>,
    /// The permission mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// A sub-agent's, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// A person must answer it: no automatic tier, no "Allow here" a moment ago decides it. Sent
    /// for a `run` command Claude did not show in this window, which the phone may have sent
    /// whatever it says.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub must_ask: bool,
}

/// `POST /v1/check`: before a tool runs (`classic.PreToolUse`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CheckRequest {
    /// The window.
    pub window: String,
    /// The plugin instance.
    pub instance: String,
    /// The tool's name.
    pub tool: String,
    /// The tool's input.
    #[serde(default)]
    pub input: Value,
    /// The permission mode the refusals go by: the window's, as its hooks last said it, or
    /// `bypassPermissions` standing in for it when Claude Code let the call through with nobody
    /// asked (protocol-bridge.md 7).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// The window's own permission mode, as its hooks last said it in a turn the person started,
    /// never the stand-in: what its task shows (2026-12-09). None when none was seen yet, and from
    /// a plugin older than this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_mode: Option<String>,
}

impl CheckRequest {
    /// The mode the window's task shows: `window_mode`; from a plugin that does not send it,
    /// `permission_mode` unless that is `bypassPermissions`, which such a plugin also sends as a
    /// stand-in for a window in any mode (tasks in Auto read "Allow all").
    pub fn shown_mode(&self) -> Option<&str> {
        self.window_mode.as_deref().or(self
            .permission_mode
            .as_deref()
            .filter(|m| *m != "bypassPermissions"))
    }
}

/// The answer to `POST /v1/check`: a refusal only by a rule the person added.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "verdict", rename_all = "snake_case")]
pub enum CheckAnswer {
    /// Refuse it: tell Claude `reason`.
    Deny {
        /// For Claude, in English.
        reason: String,
        /// The rule.
        rule_id: String,
    },
    /// No opinion: go on as usual (never an allow).
    None,
}

/// The answer to `POST /v1/cards`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "route", rename_all = "snake_case")]
pub enum CardRoute {
    /// Wait for a person: poll the decision.
    Ask,
    /// The core does not handle this one: let the window ask as usual.
    Pass,
}

/// `GET /v1/cards/{card_id}/decision`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Decision {
    /// Not yet: ask again.
    Waiting,
    /// Return this to Claude Code (`behavior`, and `message`, `updatedInput`, `updatedPermissions` when there are).
    Decided {
        /// The decision as `PermissionRequest` returns it.
        decision: Value,
    },
    /// The core no longer waits: let the window ask as usual.
    Pass,
}

/// `POST /v1/cards/{card_id}/settled`: why the plugin stopped waiting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Settled {
    /// The tool started: answered on the computer.
    ToolStarted,
    /// The turn ended.
    TurnEnded,
    /// The hook was cancelled.
    Aborted,
}

/// A command for a window (`GET /v1/next`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cmd {
    /// The command's id.
    pub cmd_id: String,
    /// What to do.
    #[serde(flatten)]
    pub kind: CmdKind,
    /// [`CmdKind::Say`]: words a phone sent (not the Mac's, not the core's own): the plugin tells
    /// Claude the person is away from the computer. Not sent otherwise; an older plugin leaves it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub from_phone: bool,
    /// [`CmdKind::Say`]: a matter's card (`{ask_id, text}`) the plugin puts in as material right
    /// before the words (protocol-bridge 10.1). Only to a plugin that said `people: true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub people_card: Option<Value>,
}

/// What a command does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CmdKind {
    /// Say this as the person.
    Say {
        /// What.
        text: String,
    },
    /// Run this one-line command with the window's own Bash tool, only as Claude Code's permission
    /// check allows (an ask is a card for the person), then say the command and what it printed as
    /// the person. Answers `delivered` (ran, and the words went in), `refused` (`message`: why),
    /// `window_stopped`, `failed`. An older plugin reports `failed`, `unknown command`, and runs
    /// nothing.
    Run {
        /// The command.
        command: String,
    },
    /// Stop the turn and what runs in the background.
    Stop,
    /// Stop one piece of the work left running in the background, by Claude Code's id. An older
    /// plugin reports `failed`, `unknown command`.
    StopTask {
        /// Claude Code's id for it ([`BackgroundItem::id`]).
        task_id: String,
    },
    /// Wake another session of the Claude desktop app that the app put away: this window's plugin
    /// asks the app to, with the app's own tool and only when that is allowed.
    Wake {
        /// The other session's id in the desktop app (`local_…`).
        session: String,
        /// What the woken session is told, in place of the plugin's own "just reply OK": a new task
        /// handed over before its first turn is told to do it. Only to a plugin of
        /// [`WAKE_WORDS_SINCE`] or newer; an older one would say "OK" and stop there.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        /// The permission mode the person picked for the task, in the app's words (`auto`,
        /// `default`, `acceptEdits`, `plan`, `bypassPermissions`; never `dontAsk`, which the app
        /// does not hold), set on the session with the app's own tool as it is woken (a task
        /// started in Auto from the phone was kept by the app as Manual, and every turn the phone
        /// started asked about everything). None: left as the app has it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
    },
    /// Start a new task in the Claude desktop app itself, with the app's own 「new session」 tool
    /// and only when that is allowed here: the session is the app's from its first turn, in the
    /// mode picked, so the words a phone sends later run in that mode too (one started with `claude
    /// --bg` and handed over is kept by the app as Manual, and raising it needs the person's
    /// click). Answers `started` with the app's id (`local_…`) as message.
    Start {
        /// The project folder.
        cwd: String,
        /// The person's words.
        text: String,
        /// The permission mode, in the app's words; never higher than this window's own.
        mode: String,
        /// In its own worktree.
        worktree: bool,
        /// Its name in the app's list (the person's first words).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
    /// Switch another session of the Claude desktop app to a permission mode (the mode changed on
    /// the phone or the Mac in the middle of a task), with the app's own tool and only when that is
    /// allowed here.
    SetMode {
        /// The other session's id in the desktop app (`local_…`).
        session: String,
        /// The mode, in the app's words.
        mode: String,
    },
    /// Look up what these desktop sessions are called now and report it (`desktop_titles`), one at
    /// a time with the app's own 「session info」 tool and only when that is allowed. Its tool that
    /// lists them all asks the person first on 2.1.331 (seen 2026-12-05), so it is not used.
    Titles {
        /// What the app calls them (`local_…`).
        #[serde(default)]
        sessions: Vec<String>,
    },
    /// From the next model request on, use this model and effort in the main loop; a field left out
    /// keeps the window's own.
    Model {
        /// The full model name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        /// The effort.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
    },
    /// The person's answer to a card that went back to the window's own dialog. An older plugin
    /// reports `failed`, `unknown command`.
    Answer {
        /// The card, as the plugin raised it.
        card_id: String,
        /// As a decision of `GET /v1/cards/{id}/decision`.
        decision: serde_json::Value,
    },
    /// Archive another session of the Claude desktop app with the app's own tool, only when that is
    /// allowed: the copy the app kept of a task it could not wake, which stopped at the person's
    /// first words, once the whole conversation is in the app. Archived, not deleted: the app can
    /// bring it back. From [`ARCHIVE_SINCE`] on.
    Archive {
        /// The other session's id in the desktop app (`local_…`).
        session: String,
    },
    /// Say when this window is ready for the person's words: for a new task just handed to the
    /// desktop app and woken there with a note that asks nothing of it. The plugin answers
    /// `delivered` once the turn that note started is over and, with `mode`, once the app runs this
    /// session in that mode (read with the app's own 「session info」 tool), or after its own time
    /// limit; the person's first words then go in with [`CmdKind::Say`], as their own, in a turn of
    /// their own. Nothing is set or allowed by this: it only waits and looks. An older plugin
    /// reports `failed`, `unknown command`, and the words go in at once.
    Ready {
        /// The mode the session was asked to be set to as it was woken, in the app's words; None:
        /// none was asked, only the turn under way is waited for.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
    },
}

/// `POST /v1/results`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CmdResult {
    /// The command.
    pub cmd_id: String,
    /// `delivered`, `window_stopped`, `stopped`, `not_running`, `failed`, ...
    pub outcome: String,
    /// For `failed`: the reason as given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// A button on what the window asks as its turn ends (`EventKind::Ask`): a reply in the window's
/// own words, or one of the desktop app's own buttons (`app`: `commit`, `create_pr`, `merge`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskButton {
    /// A reply's words; empty for an app button.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub label: String,
    /// The desktop app's own button.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
}
