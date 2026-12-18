//! The test transport (C4): the phone's sync scenario tests drive the real engine through
//! `couchship-core test-stdio`, one JSON line in, one out (`apps/mobile/scripts/rust-pc.ts`). The
//! test owns the clock: every line carries `now`.
//!
//! The plugin is a stand-in here: after every step it says hello for each open window, takes
//! every decision waiting, and reports every command done (`say` delivered, `stop` stopped).
//! The real plugin is tested on its own (C6, C7) and in a real window (C8).

use crate::engine::{Engine, Given};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_crypto::{Me, Peer};
use pocketpane_ledger::{CardDraft, CardState};
use pocketpane_protocol::bridge::{BRIDGE, CmdKind, CmdResult, Hello};
use pocketpane_protocol::sync::{Card, DiffFile, Project, Task, TaskDetail, WindowState};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};

const STANDIN: &str = "standin";

/// The phone tests' `PcState`, the part the first batch has.
#[derive(Deserialize, Default)]
struct State {
    #[serde(default)]
    tasks: Vec<Task>,
    #[serde(default)]
    cards: Vec<Card>,
    #[serde(default)]
    details: HashMap<String, TaskDetail>,
    /// Today's batch, as the phone gets it (C15).
    #[serde(default)]
    daily: Option<Value>,
    /// What each task's changes page shows (C23), as `task.diff` carries it.
    #[serde(default)]
    diffs: HashMap<String, Value>,
    /// The automatic tier as `auto.state` shows it: `enabled` and the decisions (`items`).
    #[serde(default)]
    auto: Option<Value>,
    /// "On {day} you did" as `daily.recap` carries it; null: none.
    #[serde(default)]
    recap: Option<Value>,
    /// The test keeps the phone's file parts and the saved files: the core asks it for the parts
    /// (`files` in the reply, then `file_parts`).
    #[serde(default)]
    blobs: Option<Value>,
}

impl From<State> for Given {
    fn from(s: State) -> Given {
        Given {
            tasks: s.tasks,
            cards: s.cards,
            details: s.details,
        }
    }
}

fn key(v: &Value, name: &str) -> Result<[u8; 32], String> {
    let s = v
        .get(name)
        .and_then(Value::as_str)
        .ok_or(format!("no {name}"))?;
    STANDARD
        .decode(s)
        .map_err(|e| e.to_string())?
        .try_into()
        .map_err(|_| format!("{name} is not 32 bytes"))
}

fn random_epoch() -> String {
    let mut b = [0u8; 6];
    getrandom::fill(&mut b).expect("system randomness");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

struct Session {
    core: Engine,
    hello: HashSet<String>,
    /// New tasks the stand-in started (their session ids are made from it).
    launched: u32,
    /// task → its changes, for the stand-in git (C23).
    diffs: HashMap<String, Vec<DiffFile>>,
    /// The test keeps a blob store (`blobs` in the given state).
    blobs: bool,
    /// Files the phone sent, waiting for their parts from the test (blob id → the job).
    files: HashMap<String, crate::engine::FileJob>,
    /// Those not yet named to the test.
    files_new: Vec<String>,
    /// Where the stand-in saves received files (a fresh temporary folder).
    inbox_dir: std::path::PathBuf,
}

/// The test's parts, as the account service would hand them.
struct Parts(Vec<Option<Vec<u8>>>);

impl crate::inbox::Blobs for Parts {
    async fn part(&self, _blob_id: &str, index: u32) -> Result<Option<Vec<u8>>, String> {
        Ok(self.0.get(index as usize).cloned().flatten())
    }
    async fn delete(&self, _blob_id: &str) {}
}

/// A decision of the automatic tier as the phone's `auto.state` shows it.
fn auto_item(v: &Value, tasks: &[Task]) -> Result<crate::auto::Item, String> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let task = tasks.iter().find(|t| t.id == s("task_id"));
    Ok(crate::auto::Item {
        id: s("id"),
        at: pocketpane_ledger::parse_iso(&s("at")).ok_or("auto item: no at")?,
        verdict: s("verdict"),
        task_id: s("task_id"),
        task_name: task.map(|t| t.name.clone()).unwrap_or_default(),
        project: task.map(|t| t.project.clone()).unwrap_or_default(),
        rule_id: s("rule_id"),
        rule_label: s("rule_label"),
        command: s("command"),
        locked: v.get("locked").and_then(Value::as_bool) == Some(true),
        diff: v
            .get("diff")
            .and_then(|d| serde_json::from_value(d.clone()).ok()),
    })
}

/// The stand-in computer's project folder.
const STANDIN_PROJECT: &str = "/standin/couchship";

impl Session {
    /// The stand-in plugin, until nothing more happens.
    fn plugin(&mut self, now: u64) {
        loop {
            let mut progress = false;
            // The stand-in git: the changes the test laid out, none otherwise.
            for j in self.core.take_jobs() {
                match j {
                    crate::engine::Job::Diff(d) => {
                        let files = self.diffs.get(&d.task_id).cloned().unwrap_or_default();
                        self.core.diff_read(&d, Ok((files, 0)), now);
                    }
                    crate::engine::Job::Changes(c) => {
                        let files = self.diffs.get(&c.task_id).cloned().unwrap_or_default();
                        self.core.changes_read(&c, Ok(files), now);
                    }
                    // No git behind the stand-in folders: the stages stay as the test laid them out.
                    crate::engine::Job::Git(g) => {
                        self.core.git_read(&g, Err("not_git".into()), now)
                    }
                    // No Claude Code behind the stand-in: nothing to stop.
                    crate::engine::Job::Stop(_) => {}
                    // Nothing is opened or stopped from a test: it goes as if done.
                    crate::engine::Job::Window(w) => self.core.window_done(&w, Ok(()), now),
                    // No account behind the stand-in: a whole picture is not kept here.
                    crate::engine::Job::Picture(p) => {
                        self.core
                            .picture_sent(&p, Err("the stand-in has no account".into()), now)
                    }
                    // No Claude Code record behind the stand-in: nothing earlier to read.
                    crate::engine::Job::Past(p) => {
                        self.core.past_read(&p, Ok(Default::default()), now)
                    }
                    // The test's blob store: the parts are asked for in the reply (`files`).
                    crate::engine::Job::File(f) if self.blobs => {
                        self.files_new.push(f.incoming.blob_id.clone());
                        self.files.insert(f.incoming.blob_id.clone(), f);
                    }
                    // No blob store laid out: the file fails as on a computer the service lost.
                    crate::engine::Job::File(f) => self.core.file_received(
                        &f,
                        crate::inbox::Received {
                            outcome: "failed",
                            path: None,
                            message: Some("the stand-in has no blob store".into()),
                            frames: vec![],
                        },
                        now,
                    ),
                }
                progress = true;
            }
            // The stand-in launcher: every new task starts (its window says hello below).
            for l in self.core.take_launches() {
                self.launched += 1;
                // Brought back: the same session; anything else (a copy too) a new one.
                let same = l.request.resume.clone().filter(|_| !l.request.fork);
                let started = crate::launcher::Started {
                    session: same.unwrap_or_else(|| format!("{:08x}", 0x5a00_0000 + self.launched)),
                    branch: l
                        .request
                        .worktree
                        .then(|| format!("worktree-standin-{}", self.launched)),
                };
                self.core
                    .launched(&l, Ok(started), Some("main".into()), now);
                progress = true;
            }
            let windows: Vec<(String, WindowState)> = self
                .core
                .ledger()
                .windows()
                .iter()
                .map(|w| (w.id.clone(), w.state))
                .collect();
            for (w, state) in windows {
                if matches!(state, WindowState::Closed | WindowState::Collapsed) {
                    continue;
                }
                if !self.hello.contains(&w) {
                    self.core.hello(
                        Hello {
                            window: w.clone(),
                            instance: STANDIN.into(),
                            bridge: BRIDGE,
                            plugin_version: "standin".into(),
                            claude_version: None,
                            surface: None,
                            cwd: "/standin".into(),
                            model: None,
                            permission_mode: None,
                            started_by: None,
                            session_started_ms: None,
                        },
                        None,
                        now,
                    );
                    self.hello.insert(w.clone());
                    progress = true;
                }
                while let Ok(Some(cmd)) = self.core.next(&w, STANDIN, now) {
                    let outcome = match cmd.kind {
                        CmdKind::Say { .. } => "delivered",
                        CmdKind::Run { .. } => "delivered",
                        CmdKind::Stop => "stopped",
                        CmdKind::StopTask { .. } => "stopped",
                        CmdKind::Wake { .. } => "failed",
                        CmdKind::SetMode { .. } => "failed",
                        CmdKind::Start { .. } => "failed",
                        CmdKind::Titles { .. } => "failed",
                        CmdKind::Archive { .. } => "failed",
                        CmdKind::Ready { .. } => "delivered",
                        CmdKind::Model { .. } => "delivered",
                        CmdKind::Answer { .. } => "answered",
                    };
                    self.core.result(
                        CmdResult {
                            cmd_id: cmd.cmd_id,
                            outcome: outcome.into(),
                            message: None,
                        },
                        now,
                    );
                    progress = true;
                }
            }
            let answered: Vec<String> = self
                .core
                .ledger()
                .cards()
                .iter()
                .filter(|c| matches!(c.state, CardState::Answering { .. }))
                .map(|c| c.card.id.clone())
                .collect();
            for id in answered {
                self.core.decision(&id, now);
                // Progress only if the card moved on; otherwise a broken core would spin here.
                let still = self
                    .core
                    .ledger()
                    .cards()
                    .iter()
                    .any(|c| c.card.id == id && matches!(c.state, CardState::Answering { .. }));
                progress |= !still;
            }
            if !progress {
                return;
            }
        }
    }

    /// A batch as the phone sees it, made whole as the daily task writes it.
    fn whole_batch(&self, mut b: Value) -> Value {
        if let Some(m) = b.as_object_mut() {
            m.insert("type".into(), json!("daily.batch"));
            m.insert("schema".into(), json!(1));
            m.insert("device_id".into(), json!(self.core.ledger().device()));
        }
        b
    }

    fn step(&mut self, op: &str, v: &Value, now: u64) -> Result<Value, String> {
        let state = || -> Result<State, String> {
            serde_json::from_value(v.get("state").cloned().unwrap_or(json!({})))
                .map_err(|e| format!("state: {e}"))
        };
        let value = match op {
            "receive" => {
                let raw = v.get("raw").and_then(Value::as_str).ok_or("no raw")?;
                self.core.receive(raw, now);
                Value::Null
            }
            "given" => {
                let st = state()?;
                let daily = st.daily.clone();
                if let Some(a) = &st.auto {
                    let items = a
                        .get("items")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default()
                        .iter()
                        .map(|i| auto_item(i, &st.tasks))
                        .collect::<Result<Vec<_>, _>>()?;
                    // Oldest first, as the computer keeps them.
                    let mut items = items;
                    items.sort_by_key(|i| i.at);
                    let on = a.get("enabled").and_then(Value::as_bool) != Some(false);
                    self.core.lay_out_auto(on, items);
                }
                if let Some(r) = &st.recap {
                    self.core.lay_out_recap(r.as_object().cloned());
                }
                if st.blobs.is_some() {
                    self.blobs = true;
                }
                self.diffs = st
                    .diffs
                    .iter()
                    .map(|(k, v)| {
                        let files = v.get("files").cloned().unwrap_or(json!([]));
                        serde_json::from_value(files)
                            .map(|f| (k.clone(), f))
                            .map_err(|e| format!("diffs: {e}"))
                    })
                    .collect::<Result<_, _>>()?;
                self.core.given(st.into(), now);
                // Laid out, not sent: the phone gets it when it asks (connects).
                if let Some(b) = daily.map(|b| self.whole_batch(b)) {
                    self.core.set_daily_batch(b);
                }
                Value::Null
            }
            "send_daily" => {
                // The daily task wrote a new batch: the core checks it and sends it, or not.
                let b = v.get("daily").cloned().ok_or("no daily")?;
                let b = self.whole_batch(b);
                let taken = self.core.daily_batch(b, now).is_ok();
                json!(taken)
            }
            "heartbeat" => {
                self.core.heartbeat(now);
                Value::Null
            }
            "tick" => {
                self.core.tick(now);
                Value::Null
            }
            "card_appears" => {
                let card: Card = serde_json::from_value(v.get("card").cloned().unwrap_or_default())
                    .map_err(|e| format!("card: {e}"))?;
                self.core.with_ledger(now, |l| {
                    let w = l.window_for_task(&card.task_id);
                    l.card_raised(&w, CardDraft::from(card), now);
                });
                Value::Null
            }
            "answered_on_pc" => {
                let id = v
                    .get("card_id")
                    .and_then(Value::as_str)
                    .ok_or("no card_id")?;
                self.core.with_ledger(now, |l| l.answered_on_pc(id, now));
                Value::Null
            }
            "restart_fresh" => {
                self.core.rebuild(&random_epoch(), now);
                self.hello.clear();
                self.core.given(state()?.into(), now);
                self.core.announce(now);
                Value::Null
            }
            "handled" => {
                let t = v.get("type").and_then(Value::as_str).ok_or("no type")?;
                Value::Array(self.core.executed(t).into_iter().cloned().collect())
            }
            "version" => json!(self.core.ledger().version()),
            "file_parts" => {
                let id = v
                    .get("blob_id")
                    .and_then(Value::as_str)
                    .ok_or("no blob_id")?;
                let job = self.files.remove(id).ok_or("no such file")?;
                let parts = v
                    .get("parts")
                    .and_then(Value::as_array)
                    .ok_or("no parts")?
                    .iter()
                    .map(|p| p.as_str().and_then(|b| STANDARD.decode(b).ok()))
                    .collect();
                std::fs::create_dir_all(&self.inbox_dir).map_err(|e| e.to_string())?;
                let rt = tokio::runtime::Builder::new_current_thread()
                    .build()
                    .map_err(|e| e.to_string())?;
                let r = rt.block_on(crate::inbox::receive(
                    &Parts(parts),
                    &self.inbox_dir,
                    &job.incoming,
                ));
                let saved = r.path.as_ref().and_then(|p| {
                    let data = std::fs::read(self.inbox_dir.join(p)).ok()?;
                    let name = p.rsplit('/').next().unwrap_or(p).to_string();
                    Some(json!({ "name": name, "data": STANDARD.encode(data) }))
                });
                self.core.file_received(&job, r, now);
                saved.unwrap_or(Value::Null)
            }
            other => return Err(format!("unknown op {other}")),
        };
        self.plugin(now);
        Ok(value)
    }
}

/// The envelope alone, no session (the phone's interop test): `seal`, `open` and `key_id` with the
/// keys given, so the phone's envelope is checked against this one.
fn envelope_op(op: &str, v: &Value) -> Option<Result<Value, String>> {
    let me = || -> Result<Me, String> {
        Ok(Me {
            id: v["me"]["id"].as_str().ok_or("no me.id")?.into(),
            agree_priv: key(&v["me"], "agree_priv")?,
        })
    };
    let peer = || -> Result<Peer, String> {
        Ok(Peer {
            id: v["peer"]["id"].as_str().ok_or("no peer.id")?.into(),
            agree_pub: key(&v["peer"], "agree_pub")?,
        })
    };
    let r = match op {
        "seal" => (|| {
            let head = pocketpane_crypto::Head {
                msg_id: v["msg_id"].as_str().ok_or("no msg_id")?.into(),
                sent_at: v["sent_at"].as_u64().ok_or("no sent_at")?,
                expires_at: v["expires_at"].as_u64().ok_or("no expires_at")?,
            };
            let plain = serde_json::to_vec(&v["plaintext"]).map_err(|e| e.to_string())?;
            let e = pocketpane_crypto::seal(&me()?, &peer()?, head, &plain)
                .map_err(|e| format!("{e:?}"))?;
            serde_json::to_value(e).map_err(|e| e.to_string())
        })(),
        "open" => (|| {
            let e: pocketpane_crypto::Envelope =
                serde_json::from_value(v["envelope"].clone()).map_err(|e| e.to_string())?;
            pocketpane_crypto::open_json(&me()?, &peer()?, &e).map_err(|e| format!("{e:?}"))
        })(),
        "key_id" => key(v, "agree_pub").map(|k| json!(pocketpane_crypto::key_id(&k))),
        _ => return None,
    };
    Some(r)
}

/// Runs the transport on stdin and stdout until stdin closes.
pub fn run() -> std::io::Result<()> {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    let mut session: Option<Session> = None;
    for line in stdin.lock().lines() {
        let line = line?;
        let reply = (|| -> Result<Value, String> {
            let v: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
            let op = v.get("op").and_then(Value::as_str).ok_or("no op")?;
            if let Some(r) = envelope_op(op, &v) {
                return r.map(|value| json!({ "out": [], "value": value }));
            }
            let now = v.get("now").and_then(Value::as_u64).ok_or("no now")?;
            if op == "init" {
                let me = &v["me"];
                let phone = &v["phone"];
                let mut core = Engine::new(
                    Me {
                        id: me["id"].as_str().ok_or("no me.id")?.into(),
                        agree_priv: key(me, "agree_priv")?,
                    },
                    vec![Peer {
                        id: phone["id"].as_str().ok_or("no phone.id")?.into(),
                        agree_pub: key(phone, "agree_pub")?,
                    }],
                    &random_epoch(),
                    now,
                );
                // The phone's scenarios check what a detail says at one moment of the test's
                // clock: every change pushed at once (the gap is checked in tests/engine.rs e43).
                core.set_detail_gap(0);
                // The stand-in computer has one project a new task can start in (C15); the phone's
                // scenarios name it by its folder name, as the phone does without a project list.
                core.with_ledger(now, |l| {
                    l.project_seen(Project {
                        id: "p1".into(),
                        name: "couchship".into(),
                        path: STANDIN_PROJECT.into(),
                        git: true,
                        exists: true,
                        last_used: pocketpane_ledger::iso(now),
                    });
                });
                session = Some(Session {
                    core,
                    hello: HashSet::new(),
                    launched: 0,
                    diffs: HashMap::new(),
                    blobs: false,
                    files: HashMap::new(),
                    files_new: vec![],
                    inbox_dir: std::env::temp_dir().join(format!(
                        "cs-testio-{}-{}",
                        std::process::id(),
                        random_epoch()
                    )),
                });
                return Ok(json!({ "out": [] }));
            }
            let s = session.as_mut().ok_or("init first")?;
            let value = s.step(op, &v, now)?;
            let out: Vec<String> = s.core.take_out().into_iter().map(|p| p.payload).collect();
            // Files whose parts the core wants from the test's blob store.
            let files: Vec<Value> = std::mem::take(&mut s.files_new)
                .into_iter()
                .filter_map(|id| s.files.get(&id))
                .map(|f| json!({ "blob_id": f.incoming.blob_id, "parts": f.incoming.parts }))
                .collect();
            Ok(json!({ "out": out, "value": value, "files": files }))
        })();
        let reply = reply.unwrap_or_else(|e| json!({ "error": e }));
        writeln!(stdout, "{reply}")?;
        stdout.flush()?;
    }
    Ok(())
}
