//! What the engine does for a matter someone entrusted to me (package C3c, [`crate::ask_take`]):
//! a task started for it the way a new task is (V5: `claude --bg`, `task.new`), looked at, told
//! that the requirements changed, stopped. Nothing else of contacts is in the engine.
//!
//! It runs the way the person picked for whoever entrusted it ("how to let it run"): automatic,
//! edits without asking, or ask at every step, never
//! with every permission on. A start with nothing picked (a phone handing a matter on) runs in the
//! mode the person's own new tasks run in; one started without the person tapping "Accept" (the
//! third tier) is never started with every permission on (architecture 9.4, limit 2). The new task
//! page's remembered choices are not touched.

use super::*;

/// Where a request for a matter's task is told apart from a phone's (`Launch::msg_id`).
pub(super) const ASK_REQ: &str = "ask:";

/// What the engine keeps for matters' tasks. Not kept over a restart: [`crate::ask_take`] keeps where
/// each matter is and asks again.
#[derive(Debug, Default)]
pub(super) struct AskTasks {
    /// The request → the matter's title, the task's name once it starts.
    titles: HashMap<String, String>,
    /// How the starts went, until the taker takes them.
    started: Vec<(String, Result<String, String>)>,
    /// `task.say`'s id → the matter's card that goes into the window with those words
    /// (`people_card`, only to a plugin that takes it).
    cards: HashMap<String, Value>,
    /// `window/instance` of plugins that know contacts (`people: true` in their hello).
    plugins: HashSet<String>,
    /// What the commands of a matter's task printed (`tool_output`): task → (when it started, the
    /// command) → the output, for the person who sees that window ([`crate::ask_log`]). Not kept
    /// over a restart: a command that ran before it has no output there.
    outputs: HashMap<String, HashMap<(String, String), String>>,
}

/// Outputs kept for one task at most (the oldest go first).
const OUTPUTS_KEPT: usize = 400;

/// A file or folder outside the project that a matter's task touched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Looked {
    /// As the person reads it.
    name: String,
    /// The call, until it is done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    call: Option<String>,
}

/// What a matter's task is doing now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskTaskLook {
    /// At work.
    Busy,
    /// It stopped for the person: a permission, a question, a card.
    WaitsForMe,
    /// Not at work, nothing asked.
    Idle,
}

/// How the person let a person's matters run (`take_mode`) →
/// the mode in the app's words and CouchShip's tier:
/// - `auto` (automatic): Claude Code asks (`default`) and CouchShip's routine-auto answers by its rules, never
///   by a model: routine runs, deleting, pushing and the rest of its list ask me.
///   Not Claude Code's own auto mode: it pushes and resets without asking (test-log 11-06 T1).
/// - `edits` (edit files without asking): Claude Code's `acceptEdits`; any other command asks me, and deleting
///   asks too (`permissions.ask`, [`crate::launcher::take_edits_settings`]).
/// - `ask` (ask at every step): Claude Code's `default`, CouchShip's "ask me every time".
pub fn ask_take_mode(how: &str) -> Option<(String, &'static str)> {
    match how {
        "auto" => Some(("default".into(), "auto")),
        "edits" => Some(("acceptEdits".into(), "ask")),
        "ask" => Some(("default".into(), "ask")),
        _ => None,
    }
}

impl Engine {
    /// The projects a matter can be opened in: id, name, folder, last used (the newest first).
    pub fn ask_projects(&self) -> Vec<(String, String, String, String)> {
        let mut v: Vec<_> = self
            .ledger
            .projects()
            .iter()
            .filter(|p| p.exists)
            .map(|p| {
                (
                    p.id.clone(),
                    p.name.clone(),
                    p.path.clone(),
                    p.last_used.clone(),
                )
            })
            .collect();
        v.sort_by(|a, b| b.3.cmp(&a.3));
        v
    }

    /// A folder the person picked to open a matter in: listed as a project (the way the new task
    /// page's "Choose another folder…" lists one; a worktree goes by its repository), named by the folder.
    /// Its id, name, folder; `Err`: `gone`.
    pub fn ask_add_folder(
        &mut self,
        path: &str,
        now: Ms,
    ) -> Result<(String, String, String), String> {
        let (root, git, exists) = crate::launcher::project_folder(path);
        if !exists {
            return Err("gone".into());
        }
        self.project_seen(&root, git, true, now);
        let p = self
            .ledger
            .projects()
            .iter()
            .find(|p| p.id == project_id(&root))
            .ok_or("gone")?;
        Ok((p.id.clone(), p.name.clone(), p.path.clone()))
    }

    /// The mode a matter's task runs in: the person's own; started without their tap, never with
    /// every permission on.
    pub(super) fn ask_mode(&self, untapped: bool) -> String {
        let m = self.new_task_mode();
        if untapped && matches!(m.as_str(), "bypassPermissions" | "dontAsk") {
            "default".into()
        } else {
            m
        }
    }

    /// Starts the matter's task; [`Engine::ask_take_started`] says how it went. `text` is the fixed
    /// first sentence (the other person's words are in the inbox file, never on a command line).
    pub fn ask_start_task(
        &mut self,
        ask_id: &str,
        project_id: &str,
        title: &str,
        text: &str,
        untapped: bool,
        how: Option<&str>,
    ) -> Result<(), String> {
        let p = self
            .ledger
            .project(project_id)
            .filter(|p| p.exists)
            .cloned()
            .ok_or("gone")?;
        let (mode, tier) = match how.and_then(ask_take_mode) {
            Some(x) => x,
            None => {
                let m = self.ask_mode(untapped);
                let t = if m == "auto" { "official" } else { "ask" };
                (m, t)
            }
        };
        let cli = crate::launcher::cli_mode(&mode).ok_or("this mode cannot be started")?;
        let req = format!("{ASK_REQ}{ask_id}");
        // Waiting to start, or starting: its name is kept until the start is known.
        if self.ask_tasks.titles.contains_key(&req) {
            return Ok(());
        }
        if let Some(t) = tier_of(tier) {
            self.new_tiers.insert(req.clone(), (t, None));
        }
        self.ledger.set_archived(&p.name, false);
        self.ask_tasks.titles.insert(req.clone(), title.into());
        self.launches.push(Launch {
            msg_id: req,
            phone: UI.into(),
            project_id: p.id.clone(),
            request: crate::launcher::Request {
                dir: p.path.clone().into(),
                text: text.into(),
                mode: cli.into(),
                worktree: true,
                resume: None,
                fork: false,
                restore: None,
                model: None,
                effort: None,
                agent: None,
                chrome: false,
                from_phone: None,
            },
            kind: LaunchKind::New,
        });
        Ok(())
    }

    /// The matters whose task started, or did not, since last asked: the task, or why not.
    pub fn ask_take_started(&mut self) -> Vec<(String, Result<String, String>)> {
        std::mem::take(&mut self.ask_tasks.started)
    }

    /// From [`Engine::new_result`]: the end of a start asked for a matter.
    pub(super) fn ask_started_note(
        &mut self,
        req: &str,
        outcome: NewOutcome,
        task_id: Option<&str>,
        message: Option<&str>,
    ) {
        let Some(ask) = req.strip_prefix(ASK_REQ) else {
            return;
        };
        // Called by the matter's title, not by CouchShip's sentence it starts with.
        let title = self.ask_tasks.titles.remove(req);
        let window = task_id.and_then(|t| {
            let w = self.ledger.windows().iter().find(|w| w.task_id == t)?;
            Some(w.id.clone())
        });
        if let (Some(title), Some(w)) = (title, window) {
            self.ledger.task_renamed_by(&w, &title);
        }
        let r = match (outcome, task_id) {
            (NewOutcome::Started, Some(t)) => Ok(t.to_string()),
            (NewOutcome::NotTrusted, _) => Err("not_trusted".into()),
            _ => Err(message.unwrap_or("not started").to_string()),
        };
        self.ask_tasks.started.push((ask.into(), r));
        // The matter goes on now, not at the next round.
        crate::ask_take::wake();
    }

    /// A task opened for a matter before (its start was never told: CouchShip started again in
    /// between): the one whose first words are CouchShip's sentence with the matter's id.
    pub fn ask_task_of(&self, ask_id: &str) -> Option<String> {
        self.ledger
            .tasks()
            .iter()
            .map(|t| &t.task)
            .find(|t| {
                t.asked
                    .as_deref()
                    .is_some_and(|a| crate::ask_take::opened_for(a, Some(ask_id)))
            })
            .map(|t| t.id.clone())
    }

    /// A command of a matter's task printed this (`tool_output`): kept for [`Engine::ask_transcript`].
    pub(super) fn ask_output(&mut self, task_id: &str, cmd: &str, started: &str, output: String) {
        let theirs = self
            .ledger
            .task(task_id)
            .is_some_and(|t| Self::ask_named_by_them(t.asked.as_deref()));
        if !theirs {
            return;
        }
        let m = self.ask_tasks.outputs.entry(task_id.into()).or_default();
        m.insert((started.into(), cmd.into()), output);
        while m.len() > OUTPUTS_KEPT {
            let Some(k) = m.keys().min().cloned() else {
                break;
            };
            m.remove(&k);
        }
    }

    /// Everything of a task's window as the other person of its matter sees it (protocol-people
    /// 4.8): what the person said, what Claude said, the commands with
    /// what they printed, the other steps, each turn's end; in time order, nothing cut or hidden
    /// yet ([`crate::ask_log::shape`] does that). None: no such task here.
    pub fn ask_transcript(&self, task_id: &str) -> Option<Vec<Value>> {
        self.ledger.task(task_id)?;
        let d = self.own_detail(task_id);
        let outs = self.ask_tasks.outputs.get(task_id);
        let mut v: Vec<Value> = vec![];
        for m in d.messages.iter().flatten() {
            let e = match m.who {
                Who::You => {
                    if m.text.trim().is_empty() && m.attachments.is_none() && m.images.is_none() {
                        continue;
                    }
                    // A file sent from a phone: its words were for the window, never shown.
                    let text = if m.file.is_some() {
                        ""
                    } else {
                        m.text.as_str()
                    };
                    let mut e = json!({ "at": m.at, "who": "you", "text": text });
                    if let Some(via) = m.via {
                        e["via"] = json!(via);
                    }
                    let mut files: Vec<String> = m.attachments.clone().unwrap_or_default();
                    files.extend(m.images.iter().flatten().filter_map(|i| i.name.clone()));
                    if let Some(f) = &m.file {
                        files.push(f.name.clone());
                    }
                    if !files.is_empty() {
                        e["files"] = json!(files);
                    }
                    e
                }
                Who::Claude => {
                    if m.text.trim().is_empty() {
                        continue;
                    }
                    let mut e = json!({ "at": m.at, "who": "claude", "text": m.text });
                    if m.mid == Some(true) {
                        e["mid"] = json!(true);
                    }
                    e
                }
                Who::Note => match &m.note {
                    Some(n) if n.kind == "turn" => {
                        let mut e = json!({ "at": m.at, "who": "note", "kind": "turn",
                            "outcome": n.outcome });
                        if let Some(ms) = n.ms {
                            e["ms"] = json!(ms);
                        }
                        e
                    }
                    _ => continue,
                },
            };
            v.push(e);
        }
        let running: Vec<&str> = d
            .running
            .iter()
            .flatten()
            .map(|r| r.command.as_str())
            .collect();
        for c in d.commands.iter().flatten() {
            let mut e = json!({ "at": c.at, "who": "cmd", "command": c.command });
            if c.error == Some(true) {
                e["error"] = json!(true);
            }
            let out = outs.and_then(|o| o.get(&(c.at.clone(), c.command.clone())));
            match out {
                Some(o) => e["output"] = json!(o),
                None if running.contains(&c.command.as_str()) => e["running"] = json!(true),
                None => {}
            }
            v.push(e);
        }
        for s in d.steps.iter().flatten() {
            let mut e = json!({ "at": s.at, "who": "step", "kind": s.kind });
            if let Some(f) = &s.file {
                e["file"] = json!(f);
            }
            if let Some(w) = &s.what {
                e["what"] = json!(w);
            }
            if s.error == Some(true) {
                e["error"] = json!(true);
            }
            v.push(e);
        }
        v.sort_by(|a, b| a["at"].as_str().cmp(&b["at"].as_str()));
        // The task's folder, then the project's own (the matter's card is there; a task in a copy
        // of its own works in a folder inside it or beside it), made relative; the home folder is
        // made `~` where it goes out (crate::ask_log::shape).
        let folders: Vec<String> = [self.task_dir(task_id), self.project_folder(task_id)]
            .into_iter()
            .flatten()
            .collect();
        for e in &mut v {
            for k in ["text", "command", "output", "file", "what"] {
                if let Some(t) = e[k].as_str() {
                    let t = folders
                        .iter()
                        .fold(t.to_string(), |t, f| crate::ask_log::plain_path(&t, f));
                    e[k] = json!(t);
                }
            }
        }
        Some(v)
    }

    /// Whether a task was opened for a matter of someone else's: its name is what they called it.
    pub fn ask_named_by_them(asked: Option<&str>) -> bool {
        asked.is_some_and(|a| crate::ask_take::opened_for(a, None))
    }

    /// A window's call names files or has a command (`tool_paths`): what of it is outside the project
    /// of a task opened for someone else's matter is kept (L2 F16). Nothing is stopped.
    pub(super) fn ask_looked(
        &mut self,
        window: &str,
        task_id: &str,
        call: Option<&str>,
        paths: &[String],
        script: Option<&str>,
        refused: bool,
    ) {
        if refused {
            return self.ask_not_looked(task_id, call);
        }
        let theirs = self
            .ledger
            .task(task_id)
            .is_some_and(|t| Self::ask_named_by_them(t.asked.as_deref()));
        if !theirs {
            return;
        }
        // The project the window began in, not the folder it may have gone to since.
        let Some(project) = self.project_folder(task_id) else {
            return;
        };
        let project = std::path::PathBuf::from(project);
        let own = start_dir(&project, self.branch_of(task_id).as_deref());
        let cwd = self
            .dirs
            .get(window)
            .cloned()
            .unwrap_or_else(|| own.clone());
        let Some(home) = std::env::var_os("HOME") else {
            return;
        };
        let place = crate::outside::Place::new(
            &[project, own.into()],
            std::path::Path::new(&cwd),
            std::path::Path::new(&home),
            window,
        );
        let mut found: Vec<String> = paths.iter().filter_map(|p| place.of_path(p)).collect();
        if let Some(s) = script {
            found.extend(place.of_command(s));
        }
        if found.is_empty() {
            return;
        }
        let kept = self.looked.entry(task_id.into()).or_default();
        for name in found {
            let l = Looked {
                name,
                call: call.map(String::from),
            };
            if kept.len() < crate::outside::KEPT && !kept.contains(&l) {
                kept.push(l);
            }
        }
    }

    /// The call touched nothing: refused, or it failed and is no command (a command that failed may
    /// have said what it read).
    pub(super) fn ask_not_looked(&mut self, task_id: &str, call: Option<&str>) {
        if call.is_some()
            && let Some(l) = self.looked.get_mut(task_id)
        {
            l.retain(|l| l.call.as_deref() != call);
            if l.is_empty() {
                self.looked.remove(task_id);
            }
        }
    }

    /// The call is done: what it touched stays, once each.
    pub(super) fn ask_did_look(&mut self, task_id: &str, call: &str) {
        if let Some(kept) = self.looked.get_mut(task_id) {
            for l in kept.iter_mut().filter(|l| l.call.as_deref() == Some(call)) {
                l.call = None;
            }
            let mut seen = BTreeSet::new();
            kept.retain(|l| l.call.is_some() || seen.insert(l.name.clone()));
        }
    }

    /// What a matter's task touched outside its project, as the person reads it.
    pub fn ask_outside(&self, task_id: &str) -> Vec<String> {
        let mut o: Vec<String> = vec![];
        for l in self.looked.get(task_id).into_iter().flatten() {
            if !o.contains(&l.name) {
                o.push(l.name.clone());
            }
        }
        o
    }

    /// What the matter's task is doing; none when the task is not known here any more.
    pub fn ask_task_look(&self, task_id: &str) -> Option<AskTaskLook> {
        let t = self.ledger.task(task_id)?;
        let card = self
            .ledger
            .cards()
            .iter()
            .any(|c| c.card.task_id == task_id && c.state == CardState::Open);
        Some(
            if card || t.in_window.is_some() || t.waiting_in_window == Some(true) {
                AskTaskLook::WaitsForMe
            } else if t.busy {
                AskTaskLook::Busy
            } else {
                AskTaskLook::Idle
            },
        )
    }

    /// Stops what the matter's task is doing (V7: `task.stop`, up to the step it is in; the files
    /// and the folder stay, the task stays).
    pub fn ask_stop_task(&mut self, task_id: &str, now: Ms) {
        self.ui_act(
            FromPhone::TaskStop {
                task_id: task_id.into(),
                say_msg_id: None,
            },
            now,
        );
    }

    /// Says CouchShip's fixed sentence (or the person's own words) in the matter's task; its window
    /// closed: brought back for it. `card` (`{ask_id, text}`) goes in with the words as material.
    pub fn ask_say_task(&mut self, task_id: &str, text: &str, card: Option<Value>, now: Ms) {
        // A matter's number, name or words are the other person's: no file is called in by them
        // (a closed window is brought back with these words on a command line).
        let text = &crate::quiet_ai::no_mentions(text);
        let id = self.ui_act(
            FromPhone::TaskSay {
                task_id: task_id.into(),
                text: text.into(),
                resume: true,
                voice: false,
                files: vec![],
            },
            now,
        );
        if let Some(mut c) = card {
            if let Some(t) = c["text"].as_str() {
                c["text"] = json!(crate::quiet_ai::no_mentions(t));
            }
            // Only for words still on their way to a window.
            let cmds = &self.commands;
            self.ask_tasks
                .cards
                .retain(|k, _| cmds.iter().any(|c| &c.req_msg_id == k));
            self.ask_tasks.cards.insert(id, c);
        }
    }

    /// A window's plugin said at hello whether it knows contacts (`people: true`).
    pub fn plugin_people(&mut self, window: &str, instance: &str, knows: bool) {
        let head = format!("{window}/");
        self.ask_tasks.plugins.retain(|p| !p.starts_with(&head));
        if knows {
            self.ask_tasks.plugins.insert(format!("{head}{instance}"));
        }
    }

    /// The card that goes with the words of request `req`, for this plugin (protocol-bridge 10.1:
    /// an older plugin would drop the card, it gets the words alone).
    pub(super) fn ask_card_for(&self, req: &str, window: &str, instance: &str) -> Option<Value> {
        self.ask_tasks
            .plugins
            .contains(&format!("{window}/{instance}"))
            .then(|| self.ask_tasks.cards.get(req).cloned())
            .flatten()
    }
}
