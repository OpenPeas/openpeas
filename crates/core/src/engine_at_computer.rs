//! "Needs doing at the computer": in a turn the phone's words started, Claude says a step
//! only the person can do at the computer (a password, a sign-in in this computer's browser, a
//! system dialog) in a paragraph of its own and registers it with CouchShip's own tool
//! (`mcp__couchship__at_computer`). The core shows it as a card on the phones and the Mac.
//!
//! The card is a "Window asks you" card (`closing`) with `at_computer` set and one button, "Got it", which
//! only takes it away (nothing is said to the window). Being `closing`, it goes when the window
//! works again (someone typed at the computer, or a phone sent words: [`Engine::close_closing`]); it
//! goes too when the window ends. It is kept in the ledger like every card: after a restart it is
//! still there while open, and one that went does not come back.

use super::*;

/// The card's one button: `app` key, English fallback label for an older screen.
pub(super) const AT_COMPUTER_BUTTON: (&str, &str) = ("got_it", "Got it");

impl Engine {
    /// The window registered a step for the computer: a card, once per step while it is open.
    pub(super) fn at_computer_raised(
        &mut self,
        window: &str,
        what: String,
        why: Option<String>,
        at: Ms,
    ) {
        let what = what.trim().to_string();
        if what.is_empty() {
            return;
        }
        let why = why.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
        // Told again (the same step in the same round, or a plugin that started over): kept as it is.
        let again = self.ledger.cards().iter().any(|c| {
            c.window == window
                && c.state == CardState::Open
                && c.card.at_computer.as_ref().is_some_and(|a| a.what == what)
        });
        if again {
            return;
        }
        let (app, label) = AT_COMPUTER_BUTTON;
        let card = CardDraft {
            kind: CardKind::Question,
            since: Some(iso(at)),
            question: Some(what.clone()),
            options: Some(vec![QuestionOption {
                id: "o1".into(),
                label: label.into(),
                description: None,
                app: Some(app.into()),
            }]),
            multi: Some(false),
            closing: Some(true),
            at_computer: Some(AtComputer { what, why }),
            ..CardDraft::default()
        };
        if let Some(card) = self.ledger.card_raised(window, card, at) {
            eprintln!("core: {window} leaves a step for the computer, card {card}");
        }
    }

    /// "Got it" picked on a phone or the Mac: the card is done, nothing goes to the window. Words
    /// typed as an answer (an older screen) are said to the window as they are ([`Engine::own_say`]).
    pub(super) fn at_computer_picked(&mut self, card_id: &str, choice: &str) {
        if choice.starts_with("text:") {
            return;
        }
        let mine = self
            .ledger
            .cards()
            .iter()
            .any(|c| c.card.id == card_id && c.card.at_computer.is_some());
        if mine {
            self.ledger.answer_handed(card_id);
        }
    }

    /// The window ended: its steps for the computer go with it (the person was at the computer).
    pub(super) fn at_computer_window_gone(&mut self, window: &str, at: Ms) {
        let open: Vec<String> = self
            .ledger
            .cards()
            .iter()
            .filter(|c| {
                c.window == window && c.card.at_computer.is_some() && c.state == CardState::Open
            })
            .map(|c| c.card.id.clone())
            .collect();
        for id in open {
            self.pc_answered(&id, at);
        }
    }
}
