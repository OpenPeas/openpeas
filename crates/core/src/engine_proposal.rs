//! "Suggest a new task": a window of the Claude desktop app offers to split a piece of work off into a
//! new task of its own (`mcp__ccd_session__start_session`). The app shows a card on the computer
//! only, and starts the task only on a click there or on words the person typed in that window;
//! words CouchShip hands in are refused. So the phone and the Mac show a card of their own, and
//! "Start" starts the task CouchShip's own way, as the new task page does.
//!
//! The card is a "Window asks you" card (`closing`) with `proposal` set: an older screen shows a question
//! with three buttons. It does not go when the window works again (its turn ends, a new one starts):
//! the app's card stays until it is picked. It goes when the window withdraws it, when a session
//! started from that window shows up (the person clicked it on the computer), or when the person
//! types in that window on the computer (they saw the app's card there; a ✕ there tells nobody).

use super::*;

/// The card's buttons: `app` key, English fallback label for an older screen.
pub(super) const PROPOSAL_BUTTONS: [(&str, &str); 3] = [
    ("new_task", "Start it as a new task"),
    ("here", "Do it in this window"),
    ("drop", "Not needed"),
];

/// How much of the new task's last words the asking window is told when it finishes a round.
const DONE_HEAD_CHARS: usize = 300;

/// What a proposal card offers, as kept by the core: the app's id for its own card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct ProposalCard {
    /// The window that offered it.
    pub window: String,
    /// The card raised here.
    pub card: String,
}

/// Everything the core keeps for these cards (saved with the state, part `proposals`): after a
/// restart a card still goes when its offer is withdrawn or acted on, and a task started from one
/// still tells its window when it finishes a round.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct ProposalBook {
    /// The app's id for its own card → ours.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub cards: BTreeMap<String, ProposalCard>,
    /// Tasks started from one: their window → (the window that offered it, the title).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub runs: BTreeMap<String, (String, String)>,
    /// Words for an offering window held while its turn runs.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub held: BTreeMap<String, Vec<String>>,
    /// The last `note:` request said to a window.
    #[serde(default)]
    pub next_note: u64,
}

/// Where the person tapped, as the window reads it. The phone and the Mac know these lines by it
/// (`ownText.ts`, `ProcessTimeline.swift`).
fn said_from(on_mac: bool) -> &'static str {
    if on_mac {
        "From this Mac"
    } else {
        "From their phone"
    }
}

impl Engine {
    /// The window offered a new task: a card, once per offer.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn proposal_raised(
        &mut self,
        window: &str,
        id: String,
        title: String,
        prompt: String,
        worktree: Option<bool>,
        wait: bool,
        at: Ms,
    ) {
        let (title, prompt) = (title.trim().to_string(), prompt.trim().to_string());
        if id.trim().is_empty() || (title.is_empty() && prompt.is_empty()) {
            return;
        }
        self.proposals_tidy();
        // Told again (a plugin started over): the card already there stays.
        if self
            .proposals
            .cards
            .get(&id)
            .is_some_and(|p| self.card_live(&p.card))
        {
            return;
        }
        let heading = if title.is_empty() {
            prompt.chars().take(58).collect()
        } else {
            title.clone()
        };
        let options = if wait {
            vec![]
        } else {
            PROPOSAL_BUTTONS
                .iter()
                .enumerate()
                .map(|(i, (app, label))| QuestionOption {
                    id: format!("o{}", i + 1),
                    label: (*label).into(),
                    description: None,
                    app: Some((*app).into()),
                })
                .collect()
        };
        let card = CardDraft {
            kind: CardKind::Question,
            since: Some(iso(at)),
            question: Some(heading),
            options: Some(options),
            multi: Some(false),
            closing: Some(true),
            proposal: Some(Proposal {
                title,
                prompt,
                worktree,
                wait: wait.then_some(true),
            }),
            ..CardDraft::default()
        };
        if let Some(card) = self.ledger.card_raised(window, card, at) {
            eprintln!("core: {window} offers a new task, card {card}");
            self.proposals.cards.insert(
                id,
                ProposalCard {
                    window: window.into(),
                    card,
                },
            );
        }
    }

    /// What the ledger no longer has is forgotten: cards it dropped, tasks whose offering window is
    /// gone, words for a window that is gone.
    fn proposals_tidy(&mut self) {
        let cards: HashSet<String> = self
            .ledger
            .cards()
            .iter()
            .map(|c| c.card.id.clone())
            .collect();
        let windows: HashSet<String> = self.ledger.windows().iter().map(|w| w.id.clone()).collect();
        self.proposals.cards.retain(|_, p| cards.contains(&p.card));
        self.proposals
            .runs
            .retain(|_, (asker, _)| windows.contains(asker));
        self.proposals.held.retain(|w, _| windows.contains(w));
    }

    fn card_live(&self, card_id: &str) -> bool {
        self.ledger.cards().iter().any(|c| {
            c.card.id == card_id && matches!(c.state, CardState::Open | CardState::Answering { .. })
        })
    }

    fn card_open(&self, card_id: &str) -> bool {
        self.ledger
            .cards()
            .iter()
            .any(|c| c.card.id == card_id && c.state == CardState::Open)
    }

    /// The app's id for the card behind ours.
    fn proposal_id_of(&self, card_id: &str) -> Option<String> {
        self.proposals
            .cards
            .iter()
            .find(|(_, p)| p.card == card_id)
            .map(|(id, _)| id.clone())
    }

    /// The offer is over in the window (withdrawn there, or the person picked on the computer).
    pub(super) fn proposal_gone(&mut self, id: &str, at: Ms) {
        let Some(p) = self.proposals.cards.get(id).cloned() else {
            return;
        };
        // Being started from here: the window withdrew it as it was told to.
        if self.card_open(&p.card) {
            self.pc_answered(&p.card, at);
        }
    }

    /// The person typed in `window` on the computer: they saw the app's own cards there.
    pub(super) fn proposals_seen_on_pc(&mut self, window: &str, at: Ms) {
        let open: Vec<String> = self
            .proposals
            .cards
            .values()
            .filter(|p| p.window == window)
            .map(|p| p.card.clone())
            .filter(|c| self.card_open(c))
            .collect();
        for c in open {
            self.pc_answered(&c, at);
        }
    }

    /// A session the app started from `parent` (its `local_…` id) said hello: the person clicked
    /// one of that window's offers on the computer. Taken away when it can only be that one.
    pub(super) fn proposal_started_on_pc(&mut self, parent: &str, at: Ms) {
        let Some(window) = self
            .desktop
            .ids
            .iter()
            .find(|(_, id)| id.as_str() == parent)
            .map(|(w, _)| w.clone())
        else {
            return;
        };
        let open: Vec<String> = self
            .proposals
            .cards
            .values()
            .filter(|p| p.window == window)
            .map(|p| p.card.clone())
            .filter(|c| self.card_open(c))
            .collect();
        if let [one] = open.as_slice() {
            self.pc_answered(one, at);
        }
    }

    /// The card's offer, if it is a proposal card.
    fn proposal_of(&self, card_id: &str) -> Option<(Card, String)> {
        let c = self.ledger.cards().iter().find(|c| c.card.id == card_id)?;
        c.card.proposal.as_ref()?;
        Some((c.card.clone(), c.window.clone()))
    }

    /// What picking `choice` says to the window: words for "Do it in this window" and "No thanks"; nothing for
    /// "Start", which starts the task first ([`Engine::proposal_picked`]).
    pub(super) fn proposal_say(&self, card: &Card, choice: &str, on_mac: bool) -> String {
        let Some(p) = &card.proposal else {
            return String::new();
        };
        let app = card
            .options
            .iter()
            .flatten()
            .find(|o| o.id == choice)
            .and_then(|o| o.app.as_deref());
        let withdraw = match self.proposal_id_of(&card.id) {
            Some(id) => format!(
                " Withdraw that offer with mcp__ccd_session__dismiss_task (task_id {id}) if it is still showing."
            ),
            None => String::new(),
        };
        let title = &p.title;
        match app {
            Some("here") => format!(
                "{} (CouchShip), the user picked \"Do it here\" for the new task you offered, \"{title}\": do it in this window, without starting another session.{withdraw}",
                said_from(on_mac)
            ),
            Some("drop") => format!(
                "{} (CouchShip), the user said the new task you offered, \"{title}\", is not needed: do not start it.{withdraw}",
                said_from(on_mac)
            ),
            _ => String::new(),
        }
    }

    /// "Start": the new task is started as one from the new task page is (same project, the window's
    /// own mode, its words as the first message). The card waits until it is started.
    pub(super) fn proposal_picked(&mut self, phone: &str, card_id: &str, choice: &str, _now: Ms) {
        let Some((card, _window)) = self.proposal_of(card_id) else {
            return;
        };
        let picked = card
            .options
            .iter()
            .flatten()
            .find(|o| o.id == choice)
            .and_then(|o| o.app.clone());
        if picked.as_deref() != Some("new_task") {
            return;
        }
        let p = card.proposal.clone().expect("a proposal card");
        let Some(task) = self.ledger.task(&card.task_id).cloned() else {
            self.ledger.card_reopen(card_id);
            return;
        };
        // The project's own folder, a worktree's main checkout when the project is not listed.
        let dir = self
            .ledger
            .project(&task.project)
            .map(|p| p.path.clone())
            .or_else(|| self.dirs.get(&_window).map(|d| main_checkout(d)));
        let Some(dir) = dir else {
            self.ledger.card_reopen(card_id);
            return;
        };
        let mode = task
            .mode
            .as_deref()
            .and_then(crate::launcher::cli_mode)
            .unwrap_or("manual");
        self.launches.push(Launch {
            msg_id: format!("proposal:{card_id}"),
            phone: phone.into(),
            project_id: task.project.clone(),
            request: crate::launcher::Request {
                dir: dir.into(),
                text: p.prompt.clone(),
                mode: mode.into(),
                // Always a folder of its own: not as the window said. Where the project is not a
                // git repository, the launcher starts it in the folder as before.
                worktree: true,
                resume: None,
                fork: false,
                restore: None,
                model: None,
                effort: None,
                agent: None,
                chrome: false,
                from_phone: Some(phone != UI),
            },
            kind: LaunchKind::Proposal(card_id.into()),
        });
        eprintln!("core: starting the new task card {card_id} offers");
    }

    /// The new task did not start: the card is open again, to be tried once more.
    pub(super) fn proposal_not_started(&mut self, card_id: &str, why: &str) {
        eprintln!("core: the new task card {card_id} offers did not start: {why}");
        self.ledger.card_reopen(card_id);
    }

    /// The new task started (`session`, entered as `task`): the card is done, and the window that
    /// offered it is told, so it withdraws its own card and does not start the task a second time.
    pub(super) fn proposal_started(&mut self, card_id: &str, session: &str, on_mac: bool, now: Ms) {
        let Some((card, window)) = self.proposal_of(card_id) else {
            return;
        };
        self.ledger.answer_handed(card_id);
        let p = card.proposal.clone().expect("a proposal card");
        let title = p.title.clone();
        let withdraw = match self.proposal_id_of(card_id) {
            Some(id) => format!(
                " Withdraw your offer now with mcp__ccd_session__dismiss_task (task_id {id}), so it is not started twice."
            ),
            None => String::new(),
        };
        let text = format!(
            "{} (CouchShip), the user started the new task you offered, \"{title}\". CouchShip started it as a task of its own: it is not one of your sessions, so it will not report back to you; CouchShip will tell you here when it finishes a round. Do not start it yourself.{withdraw}",
            said_from(on_mac)
        );
        self.proposals
            .runs
            .insert(session.into(), (window.clone(), title));
        self.proposal_note(&window, &card.task_id, text, now);
    }

    /// Words of the core's own for an offering window: now when it is idle, else when its turn ends
    /// (so a window at work is not interrupted, and one that is idle is woken once).
    fn proposal_note(&mut self, window: &str, task: &str, text: String, _now: Ms) {
        if self.turn_at.contains_key(window) {
            self.proposals
                .held
                .entry(window.into())
                .or_default()
                .push(text);
            return;
        }
        self.proposals.next_note += 1;
        let req = format!("note:{}", self.proposals.next_note);
        self.queue(UI, &req, task, window, CmdKind::Say { text });
    }

    /// `window`'s turn ended: what was held for it goes in now, all at once.
    pub(super) fn proposal_turn_ended(&mut self, window: &str, now: Ms) {
        let Some(held) = self.proposals.held.remove(window) else {
            return;
        };
        let Some(task) = self.ledger.window(window).map(|w| w.task_id.clone()) else {
            return;
        };
        self.proposal_note(window, &task, held.join("\n\n"), now);
    }

    /// The window `claude --bg` printed the short id of said hello with its whole id.
    pub(super) fn proposal_renamed(&mut self, short: &str, window: &str) {
        if short == window {
            return;
        }
        if let Some(run) = self.proposals.runs.remove(short) {
            self.proposals.runs.insert(window.into(), run);
        }
    }

    /// A task started from a proposal card ended a round by itself: the window that offered it is
    /// told, with the start of its last words, once.
    pub(super) fn proposal_run_done(&mut self, session: &str, task: &str, now: Ms) {
        // Handed to the desktop app before its first turn, the task's first words are not in yet:
        // the turn that ends now is the note's that woke it there, not a round of the task's
        // (2026-12-08 on one computer: its first words went in after that turn).
        if self.firsts.contains_key(session) {
            return;
        }
        let Some((window, title)) = self.proposals.runs.remove(session) else {
            return;
        };
        let last = self
            .detail_ref(task)
            .and_then(|d| {
                d.messages
                    .iter()
                    .flatten()
                    .rev()
                    .find(|m| m.who == Who::Claude && !m.text.trim().is_empty())
                    .map(|m| m.text.clone())
            })
            .unwrap_or_default();
        let words: String = last.split_whitespace().collect::<Vec<_>>().join(" ");
        let head: String = words.chars().take(DONE_HEAD_CHARS).collect();
        let more = if words.chars().count() > DONE_HEAD_CHARS {
            "…"
        } else {
            ""
        };
        let said = if head.is_empty() {
            String::new()
        } else {
            format!(" Its last words begin: \"{head}{more}\"")
        };
        let text = format!(
            "The new task CouchShip started from your offer, \"{title}\", finished a round.{said} Check its work if this window needs it; it is a separate task, not your session."
        );
        let Some(asker_task) = self.ledger.window(&window).map(|w| w.task_id.clone()) else {
            return;
        };
        self.proposal_note(&window, &asker_task, text, now);
    }
}

/// The main checkout of a folder that is one of Claude Code's worktrees (`…/.claude/worktrees/x`);
/// the folder itself otherwise.
pub(super) fn main_checkout(dir: &str) -> String {
    match dir.find("/.claude/worktrees/") {
        Some(i) => dir[..i].to_string(),
        None => dir.to_string(),
    }
}
