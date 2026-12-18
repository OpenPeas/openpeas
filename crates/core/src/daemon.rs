//! `couchship-core run --config <file>`: the resident program. One store, the plugin socket,
//! the relay connection and the timers (resends every half second, heartbeat every 10 s).
//!
//! First batch: keys and the phone list come from the config file (a development setup like
//! `apps/mobile/scripts/dev-pc-offer.ts`). Pairing, the keychain and the account service move
//! into the core in C9.

use crate::plugins::{self, Core};
use crate::relay::{self, Address, RelayConfig};
use crate::runtime::Runtime;
use crate::store::SqliteStore;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_crypto::{Me, Peer};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The config file.
#[derive(Deserialize)]
pub struct Config {
    /// Where the store and sockets live; `~/Library/Application Support/CouchShip` by default.
    #[serde(default)]
    pub data_dir: Option<PathBuf>,
    /// Development: this computer's keys written in the file (otherwise pairing gives them).
    #[serde(default)]
    pub me: Option<KeyedDevice>,
    /// Development: the phones written in the file (otherwise pairing's list).
    #[serde(default)]
    pub phones: Vec<KeyedDevice>,
    /// Development: the relay written in the file (otherwise credentials from the account service).
    #[serde(default)]
    pub relay: Option<RelayFile>,
    /// Pairing with the account service (C9): keys in the keychain, phones and relay from there.
    #[serde(default)]
    pub pairing: Option<PairingFile>,
    /// The computer's name on the phones.
    #[serde(default = "default_label")]
    pub label: String,
    /// Heartbeat interval, ms (10 s).
    #[serde(default = "default_heartbeat")]
    pub heartbeat_ms: u64,
    /// The `claude` program new tasks start with (C15); `claude` on the PATH by default.
    #[serde(default)]
    pub claude: Option<PathBuf>,
    /// Development: more arguments for `claude --bg` (`--plugin-dir …` until the plugin is installed).
    #[serde(default)]
    pub claude_args: Vec<String>,
    /// The app's plugin folder, a marketplace (C21): what is installed into Claude Code, and the
    /// plugin version windows are compared with. None in development: no installer.
    #[serde(default)]
    pub plugin_market: Option<PathBuf>,
    /// Keep the Mac awake while a task runs (C19; the setting can turn it off).

    #[serde(default = "yes")]
    pub keep_awake: bool,
    /// No phone push while the person is at the computer (C19; the setting can turn it off).
    #[serde(default = "yes")]
    pub quiet_when_present: bool,
    /// Where the price file is downloaded from at start and daily: our website by default; a
    /// self-hosted setup can point it elsewhere (`file://` for a local test), and an empty string
    /// turns the download off (the built-in list is used).
    #[serde(default = "default_prices_url")]
    pub prices_url: String,
}

fn default_prices_url() -> String {
    crate::prices::DEFAULT_URL.into()
}

/// The price file: the copy downloaded before is taken at once (before the model list goes out);
/// then the file is downloaded now and once a day, and a newer sound one replaces the list and the
/// phones get the models again. Failures keep the list and are logged.
fn start_prices(core: &std::sync::Arc<Core>, url: &str, data_dir: &std::path::Path) {
    crate::prices::load_saved(data_dir);
    if url.trim().is_empty() {
        return;
    }
    let (core, url, dir) = (core.clone(), url.to_string(), data_dir.to_path_buf());
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(24 * 3600));
        loop {
            t.tick().await;
            match crate::prices::fetch(&url).await {
                Ok(text) => match crate::prices::accept(&text, &dir) {
                    Ok(true) => {
                        eprintln!("core: price file {} taken", crate::prices::version());
                        let _ = core.step(|e| e.models_changed());
                    }
                    Ok(false) => {}
                    Err(e) => eprintln!("core: price file refused: {e}"),
                },
                Err(e) => eprintln!("core: price file not downloaded: {e}"),
            }
        }
    });
}

/// The models, slash commands and helpers the person's own Claude Code offers
/// ([`crate::claude_models`]): read at start, then again when Claude Code was updated (its program
/// is another file) or six hours went by, looked at every hour. A new list goes to the phones and
/// the Mac at once; without the helper, or when a read fails, the price file's models stay.
fn start_claude_models(core: &std::sync::Arc<Core>, claude: Option<PathBuf>) {
    let Some(dir) = crate::claude_models::helper_dir() else {
        eprintln!("core: no model helper in the app; the price file's models are used");
        return;
    };
    let claude = claude.unwrap_or_else(|| "claude".into());
    let env = crate::launcher::clean_env(std::env::vars());
    let core = core.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(3600));
        let (mut seen, mut last): (Option<PathBuf>, Option<std::time::Instant>) = (None, None);
        loop {
            t.tick().await;
            let program = std::fs::canonicalize(&claude).ok();
            let due = last.is_none_or(|l| l.elapsed() >= Duration::from_secs(6 * 3600))
                || program != seen;
            if !due {
                continue;
            }
            last = Some(std::time::Instant::now());
            match crate::claude_models::read(&dir, &claude, &env).await {
                Ok(read) => {
                    seen = program;
                    let n = read.models.len();
                    let m = crate::claude_models::commands_count(&read);
                    let models = crate::prices::set_claude_models(Some(read.models));
                    let a = read.agents.as_ref().map_or(0, Vec::len);
                    let commands = crate::claude_models::set_commands(read.commands);
                    let agents = crate::claude_models::set_agents(read.agents);
                    if models || commands || agents {
                        eprintln!(
                            "core: Claude Code offers {n} models, {m} slash commands and {a} helpers; the phones get them"
                        );
                        let _ = core.step(|e| e.models_changed());
                    }
                }
                Err(e) => eprintln!("core: models not read from Claude Code: {e}"),
            }
        }
    });
}

/// How often the limits are read without a window ([`start_claude_limits`]).
const LIMITS_EVERY: Duration = Duration::from_secs(10 * 60);

/// The 5-hour and 7-day limits, read at start without a message (a new
/// install showed "no quota data yet" until some window answered) and every ten minutes after, so
/// a limit that reset shows so while no window talks. The windows' own measures still come in
/// between. Read nothing (the official call changed, not a subscription): nothing changes.
fn start_claude_limits(core: &std::sync::Arc<Core>, claude: Option<PathBuf>) {
    let Some(dir) = crate::claude_models::helper_dir() else {
        return;
    };
    let claude = claude.unwrap_or_else(|| "claude".into());
    let env = crate::launcher::clean_env(std::env::vars());
    let core = core.clone();
    tokio::spawn(async move {
        // The computer's row is made just after the start.
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut t = tokio::time::interval(LIMITS_EVERY);
        let mut said = false;
        loop {
            t.tick().await;
            match crate::claude_models::limits(&dir, &claude, &env).await {
                Ok(l) if !l.is_empty() => {
                    let now = core.now();
                    let _ = core.step(|e| e.limits_read(&l, now));
                    if !said {
                        eprintln!("core: limits read from Claude Code without a window");
                        said = true;
                    }
                }
                Ok(_) => {
                    if !said {
                        eprintln!(
                            "core: Claude Code gave no limits; the windows' measures are used"
                        );
                        said = true;
                    }
                }
                Err(e) => eprintln!("core: limits not read from Claude Code: {e}"),
            }
        }
    });
}

fn yes() -> bool {
    true
}

/// Whether the person is at the computer, for the island summary's `quiet` (C19).
static PRESENT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Every 10 seconds (C19; 5 until 2026-12-04, each look starts a program): is the person at the computer (`ioreg` idle time), does any task run.
/// Runs `caffeinate -i` while one does; pushes "things need you" (`push`) only when away.
fn start_presence(
    core: &std::sync::Arc<Core>,
    keep_awake: bool,
    quiet_when_present: bool,
    push: Option<std::sync::Arc<crate::pairing::service::Pairing>>,
) {
    use std::sync::atomic::Ordering::Relaxed;
    // What the person set in settings wins over the config (B6).
    let (pk, pq) = core.read(|e| (e.prefs().keep_awake, e.prefs().presence_quiet));
    crate::presence::KEEP_AWAKE.store(pk.unwrap_or(keep_awake), Relaxed);
    crate::presence::QUIET_WHEN_PRESENT.store(pq.unwrap_or(quiet_when_present), Relaxed);
    let core = core.clone();
    tokio::spawn(async move {
        use crate::presence::{
            KEEP_AWAKE, KeepAwake, Notifier, QUIET_WHEN_PRESENT, at_computer, idle_ms,
        };
        let (mut awake, mut notify) = (KeepAwake::default(), Notifier::default());
        let mut caffeinate: Option<tokio::process::Child> = None;
        let mut t = tokio::time::interval(Duration::from_secs(10));
        loop {
            t.tick().await;
            let idle = tokio::process::Command::new("ioreg")
                .args(["-c", "IOHIDSystem", "-d", "4"])
                .output()
                .await
                .ok()
                .and_then(|o| idle_ms(&String::from_utf8_lossy(&o.stdout)));
            let present = QUIET_WHEN_PRESENT.load(Relaxed) && at_computer(idle);
            PRESENT.store(present, std::sync::atomic::Ordering::Relaxed);
            let (waiting, running) = core.read(|e| {
                let l = e.ledger();
                let open = |c: &&pocketpane_ledger::CardRow| {
                    matches!(c.state, pocketpane_ledger::CardState::Open)
                };
                (
                    l.cards().iter().filter(open).count(),
                    l.tasks().iter().any(|t| t.task.busy),
                )
            });
            match awake.next(KEEP_AWAKE.load(Relaxed) && running) {
                Some(true) => {
                    // `-i`: no idle sleep while it lives; killed when nothing runs.
                    caffeinate = crate::presence::keep_awake_with("caffeinate", &["-i"]);
                }
                Some(false) => {
                    if let Some(mut c) = caffeinate.take() {
                        let _ = c.kill().await;
                    }
                }
                None => {
                    // Asked to keep awake and the helper quit: the system said no.
                    if caffeinate.is_some() {
                        crate::presence::still_awake(&mut caffeinate);
                    }
                }
            }
            if let Some(count) = notify.next(waiting, present)
                && let Some(p) = &push
            {
                match p.push_notify(count).await {
                    Ok(s) if s < 300 => {}
                    Ok(s) => eprintln!("core: push answered {s}"),
                    Err(e) => eprintln!("core: push: {e}"),
                }
            }
        }
    });
}

/// The computer's offset from UTC in minutes (`date +%z`, e.g. `+0800` → 480); 0 when unknown.
fn local_tz_minutes() -> i32 {
    let out = std::process::Command::new("date").arg("+%z").output();
    let Ok(out) = out else { return 0 };
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let (sign, rest) = match s.split_at_checked(1) {
        Some(("-", r)) => (-1, r),
        Some(("+", r)) => (1, r),
        _ => return 0,
    };
    let (h, m) = (
        rest.get(0..2).and_then(|x| x.parse::<i32>().ok()),
        rest.get(2..4).and_then(|x| x.parse::<i32>().ok()),
    );
    match (h, m) {
        (Some(h), Some(m)) => sign * (h * 60 + m),
        _ => 0,
    }
}

/// The sessions `claude agents --json` lists: the session id and `status` (a finished one that
/// failed has none and is left out).
pub fn agents_from_json(text: &str) -> Option<Vec<crate::engine::AgentSeen>> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    Some(
        v.as_array()?
            .iter()
            .filter_map(|a| {
                Some(crate::engine::AgentSeen {
                    session: a.get("sessionId")?.as_str()?.to_string(),
                    status: a.get("status")?.as_str()?.to_string(),
                    name: a.get("name").and_then(|n| n.as_str()).map(String::from),
                    background: a.get("kind").and_then(|k| k.as_str()) == Some("background"),
                    waiting_for: a
                        .get("waitingFor")
                        .and_then(|n| n.as_str())
                        .map(String::from),
                    app: None,
                })
            })
            .collect(),
    )
}

/// The pids `claude agents --json` gives, by session id.
pub fn agent_pids(text: &str) -> HashMap<String, u32> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else {
        return HashMap::new();
    };
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| {
            let s = a.get("sessionId")?.as_str()?.to_string();
            let pid = u32::try_from(a.get("pid")?.as_u64()?).ok()?;
            Some((s, pid))
        })
        .collect()
}

/// The app a process runs in: up its parents to the first one inside an `.app` folder that is not a
/// helper kept under a `Library` folder (the Claude app keeps its own `claude.app` under
/// `Application Support`). Its name and its `.app` folder: what "open that window" brings to the
/// front. `ps` per step; only for windows that wait.
pub fn app_of(pid: u32) -> Option<(String, String)> {
    let mut p = pid;
    for _ in 0..20 {
        if p <= 1 {
            return None;
        }
        let out = std::process::Command::new("/bin/ps")
            .args(["-o", "ppid=,comm=", "-p", &p.to_string()])
            .output()
            .ok()?;
        let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let (pp, comm) = line.split_once(char::is_whitespace)?;
        if let Some(app) = app_folder(comm.trim()) {
            return Some(app);
        }
        p = pp.trim().parse().ok()?;
    }
    None
}

/// The outermost `.app` folder in an executable's path and its name, unless it lies under a
/// `/Library/` folder (helpers kept by other apps).
pub fn app_folder(path: &str) -> Option<(String, String)> {
    if path.contains("/Library/") {
        return None;
    }
    let end = path.find(".app/")? + 4;
    let folder = &path[..end];
    let name = folder
        .rsplit('/')
        .next()?
        .trim_end_matches(".app")
        .to_string();
    (!name.is_empty()).then(|| (name, folder.to_string()))
}

/// Whether a window runs in the Claude desktop app (true) or a terminal (false), from the app it is
/// in ([`app_of`]) and its `tty`. Anything else (an editor's) says nothing about where the person
/// uses Claude.
pub fn place_of(app: Option<&str>, tty: &str) -> Option<bool> {
    if app == Some("Claude") {
        return Some(true);
    }
    let tty = tty.trim();
    (!tty.is_empty() && !tty.starts_with('?')).then_some(false)
}

/// [`place_of`] a running process. A few `ps`, once per window.
fn place(pid: u32) -> Option<bool> {
    let app = app_of(pid).map(|(name, _)| name);
    let tty = std::process::Command::new("/bin/ps")
        .args(["-o", "tty=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    place_of(app.as_deref(), &String::from_utf8_lossy(&tty.stdout))
}

/// How often `claude agents --json` is asked when nothing is at work.
const QUIET_LOOK_S: u64 = 120;

/// Every 30 seconds the ledger is checked against `claude agents --json` (C16, architecture.md),
/// every 2 minutes when nothing is at work; each fix is logged. When the command fails nothing is
/// changed.
fn start_reconcile(core: &std::sync::Arc<Core>, claude: Option<PathBuf>) {
    let core = core.clone();
    let claude = claude.unwrap_or_else(|| "claude".into());
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(30));
        let mut last: Option<std::time::Instant> = None;
        loop {
            t.tick().await;
            // Nothing at work (no window busy or waiting, no card open): every 2 minutes instead
            // (each look starts Claude Code, about 0.3 s and 150 MB). Windows with the plugin say
            // hello at once whatever this does. A turn that ended a moment ago counts as at work
            // too: its subagents may run on, or it may wait in a dialog of its own, and two minutes
            // off the home page was too long.
            let now_ms = core.now();
            let quiet = core.read(|e| {
                let l = e.ledger();
                let open = |c: &pocketpane_ledger::CardRow| {
                    matches!(c.state, pocketpane_ledger::CardState::Open)
                };
                let recent = |at: &str| {
                    pocketpane_ledger::parse_iso(at)
                        .is_some_and(|t| now_ms.saturating_sub(t) < QUIET_LOOK_S * 1_000)
                };
                !l.cards().iter().any(open)
                    && l.tasks().iter().all(|t| {
                        !t.task.busy && t.task.in_window.is_none() && !recent(&t.task.last_activity)
                    })
            });
            if quiet && last.is_some_and(|at| at.elapsed() < Duration::from_secs(QUIET_LOOK_S)) {
                continue;
            }
            last = Some(std::time::Instant::now());
            let out = crate::apart::command(&claude)
                .args(["agents", "--json"])
                .env_clear()
                .envs(crate::launcher::clean_env(std::env::vars()))
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true)
                .output();
            let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(10), out).await else {
                continue;
            };
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            let Some(mut agents) = out
                .status
                .success()
                .then(|| agents_from_json(&text))
                .flatten()
            else {
                continue;
            };
            // Windows that wait, not in the background: the app they are open in.
            let pids = agent_pids(&text);
            for a in agents
                .iter_mut()
                .filter(|a| a.status == "waiting" && !a.background)
            {
                if let Some(&pid) = pids.get(&a.session) {
                    a.app = tokio::task::spawn_blocking(move || app_of(pid))
                        .await
                        .ok()
                        .flatten();
                }
            }
            // Windows not seen before: in the desktop app or a terminal (where the person uses
            // Claude).
            let new: Vec<(String, u32)> = core.read(|e| {
                agents
                    .iter()
                    .filter(|a| !a.background && !e.ran_known(&a.session))
                    .filter_map(|a| Some((a.session.clone(), *pids.get(&a.session)?)))
                    .collect()
            });
            if !new.is_empty() {
                let at = tokio::task::spawn_blocking(move || {
                    new.into_iter()
                        .filter_map(|(w, pid)| Some((w, place(pid)?)))
                        .collect::<Vec<_>>()
                })
                .await
                .unwrap_or_default();
                if !at.is_empty() {
                    let _ = core.step(|e| at.iter().for_each(|(w, d)| e.ran_in(w, *d)));
                }
            }
            let now = core.now();
            if let Ok(fixes) = core.step(|e| e.reconcile(&agents, now)) {
                for f in fixes {
                    eprintln!("core: ledger fixed: {f}");
                }
            }
        }
    });
}

/// Every 5 seconds, the daily task's batch files in `daily/inbox/` go to the core (C15, as the Node
/// version's inbox): taken ones to `daily/processed/`, refused ones to `daily/rejected/`. The daily
/// suggestions job: when "daily suggestions" is on,
/// the core checks every minute; once the person stopped (no window did anything for 30 minutes),
/// or right after the computer started or woke with nothing made for today, it writes the work log
/// not read yet (7 days at most) and runs the bundled prompt with `claude -p` on Opus, allowed only
/// to read the log and write the batch into `daily/inbox/` (the inbox loop takes it from there).
/// The person's own Claude usage; nothing else is touched. `COUCHSHIP_DAILY_NOW=1` runs it once at
/// start (development and the real-window check). Public for the tests (`tests/daily_turn_on.rs`).
#[doc(hidden)]
pub fn start_daily_job(
    core: &std::sync::Arc<Core>,
    claude: Option<PathBuf>,
    data_dir: &std::path::Path,
) {
    let core = core.clone();
    let dir = data_dir.join("daily");
    let claude = claude.unwrap_or_else(|| "claude".into());
    let mut force = std::env::var("COUCHSHIP_DAILY_NOW").is_ok_and(|v| v == "1");
    tokio::spawn(async move {
        use crate::daily::{JobState, Seen, Why};
        let state_file = dir.join("state.json");
        // Started: as after a wake, today's batch is made at once if there is none.
        let mut woke = true;
        let mut ticked = core.now();
        loop {
            // Turned on just now: the first batch is made at once.
            let mut kicked = force;
            if !force {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                    _ = crate::daily::KICK.notified() => kicked = true,
                }
            }
            force = false;
            // The tasks from before CouchShip still coming in (a new install: up to two minutes):
            // today's batch waits for them, or it is made from what little came in so far
            // (2026-12-18). Ten minutes at most.
            let waited = std::time::Instant::now();
            while crate::claude_sessions::READING.load(std::sync::atomic::Ordering::SeqCst)
                && waited.elapsed() < Duration::from_secs(600)
            {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            let now = core.now();
            // A minute's sleep that took far longer: the computer slept and woke.
            if now.saturating_sub(ticked) > 5 * 60_000 {
                woke = true;
            }
            ticked = now;
            let (on, at, tz, latest, last_activity, device) = core.read(|e| {
                (
                    e.prefs().daily,
                    e.prefs().daily_time.clone(),
                    e.usage().tz_minutes,
                    e.daily().day(),
                    e.last_activity(now),
                    e.device_id().to_string(),
                )
            });
            let mut st = JobState::load(&state_file, &dir.join("last-run"), |d| {
                pocketpane_ledger::parse_iso(&format!("{d}T00:00:00Z"))
                    .map(|t| (t as i64 - i64::from(tz) * 60_000).max(0) as u64)
            });
            let today = crate::daily::local_day(now, tz);
            if latest.as_str() >= today.as_str() {
                woke = false;
            }
            let seen = Seen {
                now,
                tz,
                send_at: &at,
                last_activity,
                latest_day: &latest,
                on,
                turned_on: kicked,
                woke,
            };
            // "Think again" from a phone: now, for today, from the last 7 days; the new ones are added
            // on top of today's batch when it comes in.
            let again = on && crate::daily::AGAIN.swap(false, std::sync::atomic::Ordering::SeqCst);
            let plan = if again {
                Some(crate::daily::Plan {
                    why: Why::Again,
                    day: today.clone(),
                    from: now.saturating_sub(7 * 86_400_000),
                    show_at: now,
                })
            } else {
                crate::daily::plan(&seen, &st)
            };
            let Some(plan) = plan else {
                continue;
            };
            let _ = std::fs::create_dir_all(dir.join("inbox"));
            let _ = std::fs::create_dir_all(dir.join("worklog"));
            st.runs.retain(|r| now.saturating_sub(*r) < 86_400_000);
            st.runs.push(now);
            st.save(&state_file);
            eprintln!("core: daily job: {:?} for {}", plan.why, plan.day);
            set_daily_running(&core, true);
            let made = run_daily_once(&core, &claude, &dir, &plan, now, tz, &device).await;
            if made {
                st.read_until = now;
                st.save(&state_file);
                if plan.day == today {
                    woke = false;
                }
            } else {
                // Nothing came: tried again when the person next stops. "Could not make it" is shown only
                // when there is nothing else to show.
                let nothing = core.read(|e| e.daily().shown(&today).is_none());
                if plan.why == Why::TurnedOn || nothing {
                    let v = crate::daily::failed_batch(&device, &plan.day, core.now(), tz);
                    let now = core.now();
                    match core.step(|e| e.daily_batch(v, now)) {
                        Ok(Ok(())) => {
                            eprintln!("core: daily job: no batch for {}, filed failed", plan.day)
                        }
                        Ok(Err(e)) => eprintln!("core: daily job: failed batch refused: {e}"),
                        Err(e) => eprintln!("core: daily job: failed batch not kept: {e:?}"),
                    }
                }
            }
            // A "think again" (or the first batch just turned on) still "thinking" once its run is
            // over: ended.
            if plan.why == Why::Again || plan.why == Why::TurnedOn {
                let now = core.now();
                let _ = core.step(|e| e.again_settled(made, now));
            }
            set_daily_running(&core, false);
        }
    });
}

/// "Working on it" on or off, and the Mac UI's waiting requests woken to show it.
fn set_daily_running(core: &Core, on: bool) {
    crate::daily::RUNNING.store(on, std::sync::atomic::Ordering::SeqCst);
    core.changes().notify_waiters();
}

/// One run of the daily job: the work log from `plan.from` written, the latest batch beside it,
/// `claude -p` (Opus, high effort) given the prompt; what it writes lands in the inbox, stamped
/// there with this run's revision and times. The computer is kept from idle sleep while it runs
/// (a closed lid still sleeps). `true` when the batch for `plan.day` came in. Errors are logged.
async fn run_daily_once(
    core: &Core,
    claude: &std::path::Path,
    dir: &std::path::Path,
    plan: &crate::daily::Plan,
    now: u64,
    tz: i32,
    device: &str,
) -> bool {
    let Some(prompt) = daily_prompt() else {
        eprintln!("core: daily job: no prompt file");
        return false;
    };
    let (read_from, read_to) = (
        crate::daily::local_day(plan.from, tz),
        crate::daily::local_day(now, tz),
    );
    let log_file = dir.join("worklog").join(format!("{}.md", plan.day));
    // Days from before the install: their tasks' conversations read from Claude Code's own record
    // (a new install's first suggestions were empty otherwise).
    let past = read_past_for_worklog(core, plan.from).await;
    let worklog = core.read(|e| e.worklog_with(plan.from, now, &past));
    if let Err(e) = std::fs::write(&log_file, worklog) {
        eprintln!("core: daily job: {e}");
        return false;
    }
    // The latest batch, to update when it is for the same morning and not to repeat otherwise.
    let latest = core.read(|e| e.daily().batch.clone());
    let prev_file = dir.join("worklog").join("previous.json");
    let prev_text = latest
        .as_ref()
        .and_then(|b| serde_json::to_string_pretty(b).ok())
        .unwrap_or_else(|| "null".into());
    let _ = std::fs::write(&prev_file, prev_text);
    // What the person did about earlier suggestions.
    let feedback_file = dir.join("worklog").join("feedback.json");
    let (feedback, feedback_n) = core.read(|e| (e.daily_feedback(now), e.daily_feedback_count()));
    let _ = std::fs::write(
        &feedback_file,
        serde_json::to_string_pretty(&feedback).unwrap_or_else(|_| "{}".into()),
    );
    let revision = latest
        .as_ref()
        .filter(|b| b.get("day").and_then(serde_json::Value::as_str) == Some(plan.day.as_str()))
        .and_then(|b| b.get("revision").and_then(serde_json::Value::as_u64))
        .map_or(1, |r| r + 1);
    let stamp = crate::daily::Stamp {
        day: plan.day.clone(),
        revision,
        show_at: pocketpane_ledger::iso(plan.show_at),
        valid_until: crate::daily::end_of(&plan.day, tz),
        read_from: read_from.clone(),
        read_to: read_to.clone(),
        feedback_n,
        made_at: pocketpane_ledger::iso(now),
    };
    let prompt = prompt
        .replace("{WORKLOG_FILE}", &log_file.to_string_lossy())
        .replace("{PREVIOUS_FILE}", &prev_file.to_string_lossy())
        .replace("{FEEDBACK_FILE}", &feedback_file.to_string_lossy())
        .replace("{DEVICE_ID}", device)
        .replace("{INBOX_DIR}", &dir.join("inbox").to_string_lossy())
        .replace("{READ_FROM}", &read_from)
        .replace("{READ_TO}", &read_to)
        .replace("{REVISION}", &revision.to_string())
        .replace("{VALID_UNTIL}", &stamp.valid_until)
        .replace("{SHOW_AT}", &stamp.show_at)
        .replace("{DAY}", &plan.day);
    // "Think again": more ideas, none of the ones already given.
    let prompt = if plan.why == crate::daily::Why::Again {
        crate::daily::MERGE.store(true, std::sync::atomic::Ordering::SeqCst);
        format!(
            "{prompt}\n\n## The person asked for more ideas just now\n\nThey tapped \"think again\" on their phone: today's suggestions in {} were not enough. Write only NEW suggestions for {}: none the same as or close to one already in that file (any state), at most 5, each with its basis as usual. Keep `revisit` and `habits` as they are in that file. If nothing new is worth suggesting, write the batch with an empty `suggestions` list.\n",
            prev_file.to_string_lossy(),
            plan.day
        )
    } else {
        prompt
    };
    *crate::daily::STAMP
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(stamp);
    let mut env = crate::launcher::clean_env(std::env::vars());
    // This run is not a task to show: its plugin finds no core.
    env.retain(|(k, _)| k != "COUCHSHIP_DATA_DIR");
    env.push((
        "COUCHSHIP_DATA_DIR".into(),
        dir.join("no-core").to_string_lossy().into_owned(),
    ));
    // No idle sleep while it runs (`caffeinate -i`, killed when dropped).
    let _awake = tokio::process::Command::new("caffeinate")
        .arg("-i")
        .kill_on_drop(true)
        .spawn()
        .ok();
    let run = crate::apart::command(claude)
        .args([
            "-p",
            &prompt,
            "--model",
            "opus",
            "--effort",
            "high",
            "--permission-mode",
            "acceptEdits",
        ])
        .args([
            "--allowedTools",
            "Read,Write",
            "--disallowedTools",
            "Bash,WebFetch,WebSearch",
        ])
        .current_dir(dir)
        .env_clear()
        .envs(env)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(Duration::from_secs(25 * 60), run).await {
        Ok(Ok(o)) if o.status.success() => eprintln!("core: daily job ran for {}", plan.day),
        Ok(Ok(o)) => eprintln!(
            "core: daily job exited {}: {}",
            o.status,
            String::from_utf8_lossy(&o.stderr)
        ),
        Ok(Err(e)) => eprintln!("core: daily job: {e}"),
        Err(_) => eprintln!("core: daily job took too long"),
    }
    // The batch the run wrote is taken from the inbox every 5 seconds: give it the time.
    let mut made = false;
    for _ in 0..4 {
        tokio::time::sleep(Duration::from_secs(3)).await;
        made = core.read(|e| {
            e.daily().batch.as_ref().is_some_and(|b| {
                b.get("day").and_then(serde_json::Value::as_str) == Some(plan.day.as_str())
                    && b.get("revision").and_then(serde_json::Value::as_u64) == Some(revision)
            })
        });
        if made {
            break;
        }
    }
    *crate::daily::STAMP
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    made
}

/// The daily prompt: in the app (`Contents/Resources/daily-suggestions.md`), or
/// `COUCHSHIP_DAILY_PROMPT` in development.
fn daily_prompt() -> Option<String> {
    if let Ok(p) = std::env::var("COUCHSHIP_DAILY_PROMPT") {
        return std::fs::read_to_string(p).ok();
    }
    let exe = std::env::current_exe().ok()?;
    let res = exe
        .parent()?
        .parent()?
        .join("Resources")
        .join("daily-suggestions.md");
    std::fs::read_to_string(res).ok()
}

/// Takes the batches the daily run writes (public for the tests: `tests/daily_turn_on.rs`).
#[doc(hidden)]
pub fn start_daily_inbox(core: &std::sync::Arc<Core>, data_dir: &std::path::Path) {
    let inbox = data_dir.join("daily").join("inbox");
    let core = core.clone();
    tokio::spawn(async move {
        if let Err(e) = std::fs::create_dir_all(&inbox) {
            eprintln!("core: daily inbox {}: {e}", inbox.display());
            return;
        }
        let mut t = tokio::time::interval(Duration::from_secs(5));
        loop {
            t.tick().await;
            let r = crate::daily::scan_inbox(&inbox, |mut v| {
                let now = core.now();
                // The running job's revision, times and days read, whatever Claude wrote there.
                if let Some(st) = crate::daily::STAMP
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_ref()
                {
                    st.apply(&mut v);
                }
                core.step(|e| e.daily_batch(v, now)).unwrap_or_else(|_| {
                    Err(crate::daily::Rejected::Schema("could not keep it".into()))
                })
            });
            match r {
                Ok(filed) => {
                    for f in filed {
                        eprintln!("core: daily inbox {f:?}");
                    }
                }
                Err(e) => eprintln!("core: daily inbox: {e}"),
            }
        }
    });
}

/// Runs `claude --bg` for each new task the phones ask for, one at a time, and gives the outcome
/// back to the core (C15).
/// The installer and the bundled plugin version, when the config names the app's plugin folder (C21).
fn start_installer(core: &std::sync::Arc<Core>, cfg: &Config, data_dir: &std::path::Path) {
    set_installer(cfg, data_dir);
    crate::install::load_installed_at(data_dir);
    // Updated from the version with the old names: its plugin and hook are replaced once.
    tokio::spawn(async {
        if let Some(i) = crate::install::INSTALLER.get()
            && let Some(r) = i.migrate().await
        {
            eprintln!("core: moved the previous version's plugin and hook: {r}");
        }
    });
    if let Some(market) = &cfg.plugin_market {
        let v = crate::install::bundled_version(market);
        let _ = core.step(|e| e.set_bundled_plugin(v));
    }
    start_claude_watch(cfg.claude.clone());
}

/// Looks for `claude` now and every 5 minutes (B9 `no_claude`): `claude --version` with the
/// core's own environment, the way new tasks start it.
fn start_claude_watch(claude: Option<PathBuf>) {
    let claude = claude.unwrap_or_else(|| "claude".into());
    *crate::launcher::CLAUDE_PATH
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(claude.clone());
    tokio::spawn(async move {
        loop {
            crate::launcher::look_for_claude(&claude).await;
            tokio::time::sleep(Duration::from_secs(300)).await;
        }
    });
}

/// The installer, before pairing too: the first-run "Install" step runs it.
fn set_installer(cfg: &Config, data_dir: &std::path::Path) {
    let _ = crate::install::DATA_DIR.set(data_dir.to_path_buf());
    let Some(market) = cfg.plugin_market.clone() else {
        return;
    };
    if crate::install::INSTALLER.get().is_some() {
        return;
    }
    let me = std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let _ = crate::install::INSTALLER.set(crate::install::Installer {
        claude: cfg.claude.clone().unwrap_or_else(|| "claude".into()),
        config_dir: std::env::var("CLAUDE_CONFIG_DIR").ok().map(PathBuf::from),
        market,
        backup_dir: data_dir.to_path_buf(),
        hook_command: format!("'{me}' hook"),
        env: crate::launcher::clean_env(std::env::vars()),
    });
}

fn start_launcher(
    core: &std::sync::Arc<Core>,
    claude: Option<PathBuf>,
    extra: Vec<String>,
    data_dir: &std::path::Path,
) {
    // The task's plugin must find this core, wherever its folder is (tests run it elsewhere).
    let mut env = crate::launcher::clean_env(std::env::vars());
    env.retain(|(k, _)| k != "COUCHSHIP_DATA_DIR");
    env.push((
        "COUCHSHIP_DATA_DIR".into(),
        data_dir.to_string_lossy().into_owned(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<crate::engine::Launch>();
    core.set_launcher(tx);
    let core = core.clone();
    tokio::spawn(async move {
        let l = crate::launcher::Launcher {
            claude: claude.unwrap_or_else(|| "claude".into()),
            env,
            timeout: Duration::from_secs(20),
            worktree_name: Box::new(|| {
                let mut b = [0u8; 2];
                let _ = getrandom::fill(&mut b);
                crate::launcher::temp_worktree_name(now_ms(), &format!("{:02x}{:02x}", b[0], b[1]))
            }),
            extra,
        };
        while let Some(job) = rx.recv().await {
            let out = l.start(job.request.clone()).await;
            let branch = core.branch_of(&job.request.dir.to_string_lossy());
            let now = core.now();
            if core.step(|e| e.launched(&job, out, branch, now)).is_err() {
                eprintln!("core: could not keep a new task's outcome");
            }
        }
    });
}

/// Size of a file part (the phone's `PART_SIZE`).
const PART_SIZE: usize = 1024 * 1024;

/// A picture whole to the account service as a file for the phone: the same sealing as the phone's
/// files (AES-256-GCM per 1 MB part, `"{blob}|{index}"` bound), a new key and id, the SHA-256 of
/// the whole. `{blob_id, key, parts, sha256, size}` and the MIME type.
async fn send_picture(
    svc: &crate::pairing::service::Pairing,
    image_id: &str,
) -> Result<(serde_json::Value, String), String> {
    use base64::Engine as _;
    use sha2::Digest as _;
    let id = image_id.to_string();
    let (bytes, mime) = tokio::task::spawn_blocking(move || crate::images::original(&id))
        .await
        .map_err(|_| "reading the picture failed".to_string())?
        .ok_or_else(|| "the picture is not kept on this computer".to_string())?;
    let mut key = [0u8; 32];
    let mut raw = [0u8; 12];
    getrandom::fill(&mut key).map_err(|_| "no randomness".to_string())?;
    getrandom::fill(&mut raw).map_err(|_| "no randomness".to_string())?;
    let blob_id = format!(
        "b_{}",
        raw.iter().map(|b| format!("{b:02x}")).collect::<String>()
    );
    let parts: Vec<&[u8]> = bytes.chunks(PART_SIZE).collect();
    for (i, plain) in parts.iter().enumerate() {
        let sealed = pocketpane_crypto::seal_blob_part(&key, &blob_id, i as u32, plain)
            .map_err(|_| "sealing failed".to_string())?;
        let mut tries = 0;
        loop {
            match svc.blob_put(&blob_id, i as u32, &sealed).await {
                Ok(s) if s < 300 => break,
                r if tries >= 2 => return Err(format!("putting a part: {r:?}")),
                _ => {
                    tries += 1;
                    tokio::time::sleep(Duration::from_millis(800 * tries)).await;
                }
            }
        }
    }
    let sha = sha2::Sha256::digest(&bytes);
    let blob = serde_json::json!({
        "blob_id": blob_id,
        "key": base64::engine::general_purpose::STANDARD.encode(key),
        "parts": parts.len(),
        "sha256": sha.iter().map(|b| format!("{b:02x}")).collect::<String>(),
        "size": bytes.len(),
    });
    Ok((blob, mime.to_string()))
}

/// The account service holds the parts of files the phone sends.
struct ServiceBlobs(std::sync::Arc<crate::pairing::service::Pairing>);

impl crate::inbox::Blobs for ServiceBlobs {
    async fn part(&self, blob_id: &str, index: u32) -> Result<Option<Vec<u8>>, String> {
        self.0.blob_part(blob_id, index).await
    }
    async fn delete(&self, blob_id: &str) {
        match self.0.blob_delete(blob_id).await {
            Ok(s) if s < 300 || s == 404 => {}
            Ok(s) => eprintln!("core: deleting a received file answered {s}"),
            Err(e) => eprintln!("core: deleting a received file: {e}"),
        }
    }
}

/// Does the work the engine hands off (C23): reading git and receiving files off the runtime's
/// threads. Without an account (`pairing` none, development) files fail at once.
fn start_jobs(
    core: &std::sync::Arc<Core>,
    pairing: Option<std::sync::Arc<crate::pairing::service::Pairing>>,
    claude: Option<PathBuf>,
    run: PathBuf,
) {
    let claude = claude.unwrap_or_else(|| "claude".into());
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<crate::engine::Job>();
    core.set_jobs(tx);
    // A detail's changes are read here, off the step, from now on.
    let _ = core.step(|e| e.read_changes_off_step());
    let core = core.clone();
    tokio::spawn(async move {
        let branches =
            std::sync::Arc::new(std::sync::Mutex::new(crate::gitstate::Reader::default()));
        while let Some(job) = rx.recv().await {
            match job {
                // A window brought back in the background, idle now: the official `claude stop`, so
                // the desktop app can open it again.
                crate::engine::Job::Stop(w) => {
                    let claude = crate::launcher::CLAUDE_PATH
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone()
                        .unwrap_or_else(|| "claude".into());
                    let out = crate::apart::command(&claude)
                        .args(["stop", crate::launcher::short_id(&w)])
                        .env_clear()
                        .envs(crate::launcher::clean_env(std::env::vars()))
                        .stdin(std::process::Stdio::null())
                        .kill_on_drop(true)
                        .output();
                    match tokio::time::timeout(Duration::from_secs(15), out).await {
                        Ok(Ok(o)) if o.status.success() => {
                            eprintln!("core: stopped {w}, brought back and idle")
                        }
                        Ok(Ok(o)) => eprintln!(
                            "core: claude stop {w}: {}",
                            String::from_utf8_lossy(&o.stderr).trim()
                        ),
                        _ => eprintln!("core: claude stop {w} did not finish"),
                    }
                }
                crate::engine::Job::Git(g) => {
                    let job = g.clone();
                    let branches = branches.clone();
                    let at_work = core.read(|e| e.at_work(&g.task_id, core.now()));
                    let out = tokio::task::spawn_blocking(move || {
                        let mut b = branches.lock().unwrap_or_else(|e| e.into_inner());
                        b.read(
                            &job.task_id,
                            &job.dir,
                            job.root.as_deref(),
                            job.want.as_deref(),
                            job.tip.as_deref(),
                            at_work,
                        )
                    })
                    .await
                    .unwrap_or_else(|_| Err("failed".into()));
                    let now = core.now();
                    if core.step(|e| e.git_read(&g, out, now)).is_err() {
                        eprintln!("core: could not keep a task's branch");
                    }
                }
                crate::engine::Job::File(f) => {
                    let r = match &pairing {
                        Some(p) => {
                            crate::inbox::receive(&ServiceBlobs(p.clone()), &f.dir, &f.incoming)
                                .await
                        }
                        None => crate::inbox::Received {
                            outcome: "failed",
                            path: None,
                            message: Some("not in an account".into()),
                            frames: vec![],
                        },
                    };
                    // A video: 4 frames next to it for the window (B10), off the core's thread.
                    let mut r = r;
                    if let (true, Some(path)) = (
                        r.outcome == "saved" && f.mime.starts_with("video/"),
                        r.path.clone(),
                    ) {
                        let dir = f.dir.clone();
                        r.frames = tokio::task::spawn_blocking(move || {
                            crate::inbox::video_frames(std::path::Path::new(&dir), &path)
                        })
                        .await
                        .unwrap_or_default();
                    }
                    // A picture: kept with a preview too, for the conversation on the phones and
                    // the Mac (only the file's name showed).
                    if let (true, Some(path)) = (
                        r.outcome == "saved" && f.mime.starts_with("image/"),
                        r.path.clone(),
                    ) {
                        let (file, id, mime) = (
                            f.dir.join(&path),
                            crate::engine::image_id_for(&f.msg_id),
                            f.mime.clone(),
                        );
                        let _ = tokio::task::spawn_blocking(move || {
                            let bytes = std::fs::read(&file).ok()?;
                            crate::images::save(&id, &mime, &bytes).ok()
                        })
                        .await;
                    }
                    if r.outcome != "saved" {
                        eprintln!("core: a file from the phone: {}", r.outcome);
                    }
                    let now = core.now();
                    if core.step(|e| e.file_received(&f, r, now)).is_err() {
                        eprintln!("core: could not keep a received file's outcome");
                    }
                }
                crate::engine::Job::Diff(d) => {
                    let (dir, had) = (d.dir.clone(), d.had.clone());
                    // Only the task's own: what its folder had before is left out as it is read.
                    let out = tokio::task::spawn_blocking(move || {
                        crate::diffread::read_own(&dir, had.as_ref())
                    })
                    .await
                    .unwrap_or_else(|_| Err("failed".into()));
                    let now = core.now();
                    if core.step(|e| e.diff_read(&d, out, now)).is_err() {
                        eprintln!("core: could not send a task's changes");
                    }
                }
                // A detail's changes (2026-12-07: read on the step, 38 s of `git diff` held all).
                crate::engine::Job::Changes(c) => {
                    let (dir, had) = (c.dir.clone(), c.had.clone());
                    let out = tokio::task::spawn_blocking(move || {
                        crate::diffread::read_own(&dir, had.as_ref()).map(|(f, _)| f)
                    })
                    .await
                    .unwrap_or_else(|_| Err("failed".into()));
                    let now = core.now();
                    if core.step(|e| e.changes_read(&c, out, now)).is_err() {
                        eprintln!("core: could not keep a task's changes");
                    }
                }
                // A picture opened full screen on a phone: sealed in parts with a key of its own,
                // put on the account service, then the phone is told where it is.
                crate::engine::Job::Picture(p) => {
                    let out = match &pairing {
                        Some(svc) => send_picture(svc, &p.image_id).await,
                        None => Err("not in an account".into()),
                    };
                    let now = core.now();
                    if core.step(|e| e.picture_sent(&p, out, now)).is_err() {
                        eprintln!("core: could not tell a phone about a picture");
                    }
                }
                crate::engine::Job::Window(w) => {
                    let out = window_job(&w, &claude, &run).await;
                    if let Err(e) = &out {
                        eprintln!("core: {} a waiting window: {e}", w.action);
                    }
                    let now = core.now();
                    let _ = core.step(|e| e.window_done(&w, out, now));
                }
                // A task's conversation from Claude Code's own record: read on its own, so a long
                // one holds nothing else up; kept in memory only.
                crate::engine::Job::Past(p) => {
                    let core = core.clone();
                    tokio::spawn(async move {
                        let out = read_past(&p).await;
                        let now = core.now();
                        if core.step(|e| e.past_read(&p, out, now)).is_err() {
                            eprintln!("core: could not show a conversation read from Claude Code");
                        }
                    });
                }
            }
        }
    });
}

/// The conversations of the tasks from before CouchShip the daily job's log wants
/// ([`crate::engine::Engine::worklog_past_wanted`]), each as a detail; one not read is left out.
async fn read_past_for_worklog(
    core: &Core,
    from: u64,
) -> HashMap<String, pocketpane_protocol::sync::TaskDetail> {
    let jobs = core.read(|e| e.worklog_past_wanted(from));
    let mut out = HashMap::new();
    if jobs.is_empty() {
        return out;
    }
    let t = std::time::Instant::now();
    for p in &jobs {
        match read_past(p).await {
            Ok(talk) if !talk.is_empty() => {
                out.insert(
                    p.task_id.clone(),
                    pocketpane_protocol::sync::TaskDetail {
                        task_id: p.task_id.clone(),
                        messages: Some(talk.messages),
                        steps: Some(talk.steps),
                        commands: Some(talk.commands),
                        ..Default::default()
                    },
                );
            }
            Ok(_) => {}
            Err(e) => eprintln!("core: daily job: a task from before not read: {e}"),
        }
    }
    eprintln!(
        "core: daily job: {} of {} tasks from before read in {} ms",
        out.len(),
        jobs.len(),
        t.elapsed().as_millis()
    );
    out
}

/// A [`crate::engine::PastJob`]: its windows' conversations read with the helper in one run and
/// put together.
async fn read_past(p: &crate::engine::PastJob) -> Result<crate::claude_sessions::PastTalk, String> {
    let dir = crate::claude_sessions::helper_dir().ok_or("no helper in the app")?;
    let env = crate::launcher::clean_env(std::env::vars());
    let talks = crate::claude_sessions::read(&dir, &env, &p.windows).await?;
    let mut all = crate::claude_sessions::PastTalk::default();
    for t in talks {
        let folder = p
            .windows
            .iter()
            .find(|(w, _)| *w == t.id)
            .and_then(|(_, f)| f.as_deref());
        all.join(crate::claude_sessions::to_detail(&t.items, folder));
    }
    Ok(all)
}

/// The person's tasks from before CouchShip: at each start, those Claude Code still keeps and the
/// ledger has not got come in as history. Without the helper (an Intel Mac, a build without it)
/// nothing comes in, and an opened task with no conversation says this computer cannot read it.
fn start_past_sessions(core: &std::sync::Arc<Core>) {
    let Some(dir) = crate::claude_sessions::helper_dir() else {
        eprintln!("core: no helper in the app; tasks from before CouchShip are not read");
        let _ = core.step(|e| e.set_past_reader(false));
        return;
    };
    let _ = core.step(|e| e.set_past_reader(true));
    // The daily job waits for this reading (2026-12-18: a new install's first suggestions were
    // made before the tasks came in, from one window).
    crate::claude_sessions::READING.store(true, std::sync::atomic::Ordering::SeqCst);
    let now = core.now();
    let _ = core.step(|e| e.set_reading_past(true, now));
    let env = crate::launcher::clean_env(std::env::vars());
    let core = core.clone();
    tokio::spawn(async move {
        past_sessions_once(&core, &dir, &env).await;
        crate::claude_sessions::READING.store(false, std::sync::atomic::Ordering::SeqCst);
        let now = core.now();
        let _ = core.step(|e| e.set_reading_past(false, now));
    });
}

/// How recently a task from before CouchShip changed for its usage to be read first
/// ([`past_sessions_once`]): today's spend shows in seconds, the rest follows.
const PAST_USAGE_FIRST_MS: u64 = 36 * 3_600_000;

/// [`start_past_sessions`]' reading: the list (a few seconds) goes in at once with when each task
/// started, the last message times (half a minute for a thousand, 2026-12-18) put right after;
/// then, the first time, the usage, the most recent tasks' first.
async fn past_sessions_once(core: &std::sync::Arc<Core>, dir: &Path, env: &[(String, String)]) {
    let t = std::time::Instant::now();
    let mut list = match crate::claude_sessions::list(dir, env).await {
        Ok(list) => list,
        Err(e) => {
            eprintln!("core: tasks from before not read from Claude Code: {e}");
            return;
        }
    };
    let listed = list.len();
    let read_ms = t.elapsed().as_millis();
    // Which want their last message time: asked before they come in.
    let want = core.read(|e| e.past_to_time(&list));
    let now = core.now();
    let wanted = core.read(|e| e.past_usage_wanted(&list));
    match core.step(|e| e.past_sessions(list.clone(), now)) {
        Ok(n) => eprintln!(
            "core: Claude Code keeps {listed} tasks ({read_ms} ms); {n} came in from before, {} ms in all",
            t.elapsed().as_millis()
        ),
        Err(e) => eprintln!("core: tasks from before not kept: {e:?}"),
    }
    // Their usage from before CouchShip, once, beside the times: the recent ones' first.
    let usage = async {
        let Some((before, sessions)) = wanted else {
            return;
        };
        let t3 = std::time::Instant::now();
        let recent_from = core.now().saturating_sub(PAST_USAGE_FIRST_MS);
        let recent: std::collections::HashSet<&str> = list
            .iter()
            .filter(|s| s.modified.is_some_and(|m| m >= recent_from))
            .map(|s| s.id.as_str())
            .collect();
        let (first, rest): (Vec<_>, Vec<_>) = sessions
            .iter()
            .cloned()
            .partition(|(id, _)| recent.contains(id.as_str()));
        if !first.is_empty() && !rest.is_empty() {
            match crate::claude_sessions::usage(dir, env, before, &first).await {
                Ok(read) => {
                    let now = core.now();
                    let _ = core.step(|e| e.past_usage_early(&list, read, now));
                    eprintln!(
                        "core: usage of {} recent tasks from before read first in {} ms",
                        first.len(),
                        t3.elapsed().as_millis()
                    );
                }
                Err(e) => eprintln!("core: usage of the recent tasks from before not read: {e}"),
            }
        }
        let read = match crate::claude_sessions::usage(dir, env, before, &sessions).await {
            // And the record files the list does not have; not read: without them.
            Ok(mut read) => {
                match crate::claude_sessions::usage_rest(dir, env, before).await {
                    Ok(rest) => read.extend(rest),
                    Err(e) => eprintln!("core: usage of unlisted records not read: {e}"),
                }
                Ok(read)
            }
            Err(e) => Err(e),
        };
        match read {
            Ok(read) => {
                let n: usize = read.iter().map(|u| u.r.len()).sum();
                let now = core.now();
                match core.step(|e| e.past_usage(&list, read, now)) {
                    Ok(()) => eprintln!(
                        "core: usage from before CouchShip: {n} requests of {} tasks read in {} ms",
                        sessions.len(),
                        t3.elapsed().as_millis()
                    ),
                    Err(e) => eprintln!("core: usage from before not kept: {e:?}"),
                }
            }
            // Read whole or not at all: tried again at the next start.
            Err(e) => eprintln!("core: usage from before not read from Claude Code: {e}"),
        }
    };
    // When each that came in (or came in with the file's time) was last worked in.
    let times = async {
        if want.is_empty() {
            return None;
        }
        let t2 = std::time::Instant::now();
        let said = crate::claude_sessions::last_said(dir, env, &want).await;
        eprintln!(
            "core: last message times of {} tasks from before read in {} ms",
            want.len(),
            t2.elapsed().as_millis()
        );
        Some(said)
    };
    let (said, ()) = tokio::join!(times, usage);
    if let Some(said) = said {
        for s in &mut list {
            s.said = said.get(&s.id).copied();
        }
        let now = core.now();
        match core.step(|e| e.past_said(&list, now)) {
            Ok(n) => eprintln!("core: {n} tasks from before took their last message time"),
            Err(e) => eprintln!("core: last message times not kept: {e:?}"),
        }
    }
}

/// The first look for runs the plugin was not in: after every window open across the core's start
/// has said hello again (the plugin tries every minute at the slowest), so none is taken for one.
const LATE_FIRST: std::time::Duration = std::time::Duration::from_secs(180);
/// And then this often (a look takes the helper about a second).
const LATE_EVERY: std::time::Duration = std::time::Duration::from_secs(600);
/// Requests newer than this wait for the next look: a window that just started has said hello by
/// then, and Claude Code has written them down.
const LATE_GAP_MS: u64 = 120_000;

/// The usage of the runs CouchShip's plugin was not in (`claude -p --safe-mode`, a program that
/// loads no settings), from Claude Code's own record every few minutes. Without the helper (an Intel
/// Mac) they are not counted, as the usage page says.
fn start_late_usage(core: &std::sync::Arc<Core>) {
    let Some(dir) = crate::claude_sessions::helper_dir() else {
        return;
    };
    let env = crate::launcher::clean_env(std::env::vars());
    let core = core.clone();
    tokio::spawn(async move {
        tokio::time::sleep(LATE_FIRST).await;
        loop {
            if let Err(e) = late_usage_once(&core, &dir, &env).await {
                // Nothing is counted: the next look starts from the same place.
                eprintln!("core: usage of runs without the plugin not read: {e}");
            }
            tokio::time::sleep(LATE_EVERY).await;
        }
    });
}

async fn late_usage_once(core: &Core, dir: &Path, env: &[(String, String)]) -> Result<(), String> {
    let t = std::time::Instant::now();
    let to = core.now().saturating_sub(LATE_GAP_MS);
    let from = core.read(|e| e.usage().late_from());
    if to <= from {
        return Ok(());
    }
    let list = crate::claude_sessions::recent(dir, env, from).await?;
    let (want, fill) = core.read(|e| (e.late_usage_wanted(&list), e.fill_usage_wanted(&list)));
    let both: Vec<_> = want.iter().chain(fill.iter()).cloned().collect();
    let read = if both.is_empty() {
        vec![]
    } else {
        crate::claude_sessions::usage_each(dir, env, to, &both).await?
    };
    let now = core.now();
    // The person's windows first: the runs' reading moves where the counting stands.
    let filled = core
        .step(|e| e.fill_usage(&list, &read, to, now))
        .map_err(|e| format!("not kept: {e:?}"))?;
    core.step(|e| e.late_usage(&list, read, to, now))
        .map_err(|e| format!("not kept: {e:?}"))?;
    if !both.is_empty() {
        eprintln!(
            "core: usage of {} runs without the plugin and {} windows read in {} ms; {filled} requests their plugins could not tell filled in",
            want.len(),
            fill.len(),
            t.elapsed().as_millis()
        );
    }
    Ok(())
}

/// The processes showing a background window (`claude attach {short}`), from `ps -axo pid=,args=`.
pub fn attached(ps: &str, short: &str) -> Vec<u32> {
    ps.lines()
        .filter_map(|l| {
            let mut w = l.split_whitespace();
            let pid = w.next()?.parse().ok()?;
            let mut w = w.skip_while(|x| *x != "claude" && !x.ends_with("/claude"));
            w.next()?;
            (w.next()? == "attach" && w.next()?.starts_with(short)).then_some(pid)
        })
        .collect()
}

/// Whether `claude agents --json` says the window waits on the person now.
pub fn still_waits(list: &str, window: &str) -> Result<(), String> {
    let agents = agents_from_json(list).ok_or("could not read claude agents")?;
    match agents.iter().find(|a| a.session == window) {
        Some(a) if a.status == "waiting" => Ok(()),
        _ => Err(crate::engine::NOT_WAITING.into()),
    }
}

/// "Open that window" and "Stop it" (`task.window`). A background window opens in
/// Terminal with `claude attach` (a `.command` file `open` hands to Terminal: no permission to
/// script it is needed; leaving Terminal leaves the session running); the Claude app and other
/// apps are brought to the front with `open`. Stopping is `claude stop`, the conversation kept.
async fn window_job(
    w: &crate::engine::WindowJob,
    claude: &std::path::Path,
    run: &std::path::Path,
) -> Result<(), String> {
    let short: String = w
        .short_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect();
    if short.is_empty() {
        return Err("no window id".into());
    }
    let run_cmd = |mut c: tokio::process::Command| async move {
        c.stdin(std::process::Stdio::null()).kill_on_drop(true);
        match tokio::time::timeout(Duration::from_secs(15), c.output()).await {
            Ok(Ok(o)) if o.status.success() => Ok(()),
            Ok(Ok(o)) => Err(String::from_utf8_lossy(&o.stderr)
                .trim()
                .chars()
                .take(200)
                .collect()),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("timed out".into()),
        }
    };
    match (w.action.as_str(), w.place.as_str()) {
        // Answered from here: only looked whether it still waits, now and not up to 30 seconds ago.
        // A command allowed on the computer meanwhile runs, and an answer would cut it short.
        ("answer", _) => {
            let mut c = crate::apart::command(claude);
            c.args(["agents", "--json"])
                .env_clear()
                .envs(crate::launcher::clean_env(std::env::vars()))
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true);
            let out = match tokio::time::timeout(Duration::from_secs(10), c.output()).await {
                Ok(Ok(o)) if o.status.success() => o,
                Ok(Ok(o)) => {
                    let e = String::from_utf8_lossy(&o.stderr);
                    return Err(e.trim().chars().take(200).collect());
                }
                Ok(Err(e)) => return Err(e.to_string()),
                Err(_) => return Err("timed out".into()),
            };
            still_waits(&String::from_utf8_lossy(&out.stdout), &w.window)
        }
        // "Allow here": stopped here, brought back by the core with words once this answers, the
        // same command then allowed once.
        ("stop" | "allow", "background") => {
            let mut c = crate::apart::command(claude);
            c.args(["stop", &short])
                .env_clear()
                .envs(crate::launcher::clean_env(std::env::vars()));
            run_cmd(c).await
        }
        ("open", "background") => {
            // Already open in a terminal: that one, not a second one like it.
            let ps = std::process::Command::new("/bin/ps")
                .args(["-axo", "pid=,args="])
                .output()
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .unwrap_or_default();
            if let Some((_, app)) = attached(&ps, &short)
                .into_iter()
                .filter_map(app_of)
                .find(|(name, _)| name != "CouchShip")
            {
                let mut c = tokio::process::Command::new("/usr/bin/open");
                c.args(["-a", &app]);
                return run_cmd(c).await;
            }
            std::fs::create_dir_all(run).map_err(|e| e.to_string())?;
            let file = run.join(format!("open-{short}.command"));
            let dir = w.dir.clone().unwrap_or_else(|| "~".into());
            let q = |x: &str| format!("'{}'", x.replace('\'', "'\\''"));
            let body = format!(
                "#!/bin/zsh -l\ncd {} 2>/dev/null || true\nexec {} attach {short}\n",
                q(&dir),
                q(&claude.to_string_lossy()),
            );
            std::fs::write(&file, body).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700))
                    .map_err(|e| e.to_string())?;
            }
            let mut c = tokio::process::Command::new("/usr/bin/open");
            c.args(["-a", "Terminal"]).arg(&file);
            run_cmd(c).await
        }
        ("open", "claude_app") => {
            let mut c = tokio::process::Command::new("/usr/bin/open");
            c.args(["-b", "com.anthropic.claudefordesktop"]);
            run_cmd(c).await
        }
        ("open", "app") => {
            let Some(app) = w.app.as_deref().filter(|a| a.ends_with(".app")) else {
                return Err("no app".into());
            };
            let mut c = tokio::process::Command::new("/usr/bin/open");
            c.args(["-a", app]);
            run_cmd(c).await
        }
        _ => Err("cannot".into()),
    }
}

/// The pairing part of the config.
#[derive(Deserialize)]
pub struct PairingFile {
    /// The account service, `https://`.
    pub server: String,
    /// `keychain` (default) or `files` (development: keys in the pairing folder).
    #[serde(default)]
    pub keys: Option<String>,
    /// Allow an `http://` server (local tests only).
    #[serde(default)]
    pub allow_http: bool,
    /// Development, until the Mac UI (second batch): go straight to the code, and finish the
    /// "connected" screen with every other phone ticked.
    #[serde(default)]
    pub auto: bool,
    /// Where to ask where the person went when their server is gone (architecture-identity 8.1);
    /// none = the official server.
    #[serde(default)]
    pub directory: Option<String>,
    /// Development only (with `allow_http`): `host=port,…`, the local services that stand for
    /// those hosts (as the account service's `PEER_DEV_HOSTS`).
    #[serde(default)]
    pub dev_hosts: Option<String>,
    /// Development only (with `allow_http`): how long the server is not reached before the
    /// directory is asked; none = 6 hours.
    #[serde(default)]
    pub follow_down_ms: Option<i64>,
}

fn default_label() -> String {
    "This computer".into()
}
fn default_heartbeat() -> u64 {
    10_000
}

/// A device id with a key, base64.
#[derive(Deserialize)]
pub struct KeyedDevice {
    /// Device id.
    pub id: String,
    /// This computer's private agreement key.
    #[serde(default)]
    pub agree_priv: Option<String>,
    /// A phone's public agreement key.
    #[serde(default)]
    pub agree_pub: Option<String>,
}

/// The relay part of the config.
#[derive(Deserialize)]
pub struct RelayFile {
    /// `mqtt://`, `ws://` or `wss://`.
    pub url: String,
    /// Broker user.
    pub username: String,
    /// Broker password.
    pub password: String,
    /// Keep-alive seconds.
    #[serde(default = "default_keep_alive")]
    pub keep_alive_s: u64,
}

fn default_keep_alive() -> u64 {
    10
}

fn key(s: &Option<String>, what: &str) -> Result<[u8; 32], String> {
    let s = s.as_deref().ok_or(format!("no {what}"))?;
    STANDARD
        .decode(s)
        .map_err(|e| format!("{what}: {e}"))?
        .try_into()
        .map_err(|_| format!("{what}: not 32 bytes"))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn random_epoch() -> String {
    let mut b = [0u8; 6];
    getrandom::fill(&mut b).expect("system randomness");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The folder's git branch: `git rev-parse --abbrev-ref HEAD`; none outside a repository or
/// on a detached head.
fn git_branch(cwd: &str) -> Option<String> {
    let out = std::process::Command::new("git")
        .args(["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let b = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !b.is_empty() && b != "HEAD").then_some(b)
}

fn default_data_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("no HOME")?;
    Ok(PathBuf::from(home).join("Library/Application Support/CouchShip"))
}

/// Exit code when a computer used without a phone joined an account, or joined one again as
/// another device: the app starts the core again.
pub const RESTART_IN_ACCOUNT: i32 = 75;

/// The computer, started as `started`, is in an account again as another device (it was removed
/// and joined again): the running core must start over as that one.
pub fn joined_as_another(started: &str, now: Option<&str>, screen: &str) -> bool {
    crate::pairing::service::in_account_screen(screen) && now.is_some_and(|id| id != started)
}

/// How long a starting core waits for the one before it to be gone.
const ONLY_ONE_WAIT: Duration = Duration::from_secs(15);

/// One core per data folder, held for as long as the returned file is open (the system lets go of
/// it however the process ends). Two of them use the same identity: the relay drops one whenever the
/// other connects, over and over, and no phone gets through. `None`: another one still runs.
pub async fn only_one(
    dir: &std::path::Path,
    wait: Duration,
) -> Result<Option<std::fs::File>, String> {
    use rustix::fs::{FlockOperation, flock};
    let run = dir.join("run");
    std::fs::create_dir_all(&run).map_err(|e| e.to_string())?;
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(run.join("core.lock"))
        .map_err(|e| format!("core.lock: {e}"))?;
    let until = tokio::time::Instant::now() + wait;
    loop {
        match flock(&file, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => return Ok(Some(file)),
            Err(rustix::io::Errno::WOULDBLOCK) if tokio::time::Instant::now() < until => {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(rustix::io::Errno::WOULDBLOCK) => return Ok(None),
            Err(e) => return Err(format!("core.lock: {e}")),
        }
    }
}

/// Runs until killed.
pub async fn run(mut cfg: Config) -> Result<(), String> {
    // `claude` by its full path, also where the official installer puts it when the login
    // shell's PATH lacks that folder (launcher::find_claude): every task, check and job uses it.
    if cfg.claude.is_none() {
        cfg.claude = Some(crate::launcher::find_claude(
            &std::env::var("PATH").unwrap_or_default(),
            &std::env::var("HOME").unwrap_or_default(),
        ));
    }
    let dir = match cfg.data_dir.clone() {
        Some(d) => d,
        None => default_data_dir()?,
    };
    let Some(_only) = only_one(&dir, ONLY_ONE_WAIT).await? else {
        // Not a failure: the app does not start this one again.
        eprintln!("core: another one is running on {}, leaving", dir.display());
        return Ok(());
    };
    crate::images::set_dir(&dir);
    if let Some(p) = &cfg.pairing {
        return run_paired(&cfg, p, &dir).await;
    }
    let me_cfg = cfg
        .me
        .as_ref()
        .ok_or("no `me` and no `pairing` in the config")?;
    let relay_file = cfg
        .relay
        .as_ref()
        .ok_or("no `relay` and no `pairing` in the config")?;
    let me = Me {
        id: me_cfg.id.clone(),
        agree_priv: key(&me_cfg.agree_priv, "me.agree_priv")?,
    };
    let phones = cfg
        .phones
        .iter()
        .map(|p| {
            Ok(Peer {
                id: p.id.clone(),
                agree_pub: key(&p.agree_pub, "phone agree_pub")?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let store = SqliteStore::open(&dir.join("core.sqlite"))?;
    let mut rt = Runtime::start(me, phones, Box::new(store), random_epoch, now_ms())
        .map_err(|e| format!("{e:?}"))?;
    rt.run_lazily(now_ms()).map_err(|e| format!("{e:?}"))?;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let core = Core::new(rt, tx, Box::new(now_ms), Box::new(git_branch));
    start_launcher(&core, cfg.claude.clone(), cfg.claude_args.clone(), &dir);
    start_jobs(&core, None, cfg.claude.clone(), dir.join("run"));
    start_daily_inbox(&core, &dir);
    start_installer(&core, &cfg, &dir);
    start_reconcile(&core, cfg.claude.clone());
    start_prices(&core, &cfg.prices_url, &dir);
    start_claude_models(&core, cfg.claude.clone());
    start_claude_limits(&core, cfg.claude.clone());
    start_past_sessions(&core);
    start_late_usage(&core);
    start_presence(&core, cfg.keep_awake, cfg.quiet_when_present, None);
    let tz = local_tz_minutes();
    let _ = core.step(|e| e.set_time_zone(tz));
    let label = cfg.label.clone();
    let now = core.now();
    core.step(|e| e.computer_started(label, now))
        .map_err(|e| format!("{e:?}"))?;

    let sock = dir.join("run/plugin.sock");
    let listener = plugins::bind(&sock).map_err(|e| format!("plugin socket: {e}"))?;
    eprintln!("core: plugins at {}", sock.display());
    tokio::spawn(plugins::serve(core.clone(), listener));
    quit_on_signal(core.clone());
    // The Mac UI's socket (C20).
    let ui_sock = dir.join("run/ui.sock");
    let ui_listener = plugins::bind(&ui_sock).map_err(|e| format!("ui socket: {e}"))?;
    tokio::spawn(crate::ui::serve(core.clone(), ui_listener, None));

    let relay_cfg = RelayConfig {
        address: Address::parse(&relay_file.url)?,
        username: relay_file.username.clone(),
        password: relay_file.password.clone(),
        keep_alive_s: relay_file.keep_alive_s,
    };
    tokio::spawn(relay::run(core.clone(), relay_cfg, rx));
    timers(core, cfg.heartbeat_ms).await
}

async fn timers(core: std::sync::Arc<Core>, heartbeat_ms: u64) -> Result<(), String> {
    let mut tick = tokio::time::interval(Duration::from_millis(500));
    let mut beat = tokio::time::interval(Duration::from_millis(heartbeat_ms.max(1000)));
    loop {
        tokio::select! {
            _ = tick.tick() => {
                let n = core.now();
                let _ = core.step(|e| e.tick(n));
                core.relay_tick();
            }
            _ = beat.tick() => { let n = core.now(); let _ = core.step(|e| e.heartbeat(n)); }
        }
    }
}

/// The core with pairing (C9): the pairing service runs first; once this computer is in an
/// account, the core runs with its identity (from the keychain), the phones it let use it, and
/// relay credentials exchanged with its device signature (renewed at `refresh_after`).
///
/// Until the Mac UI (second batch) there are no screens: the code is written to the log and to
/// `run/pairing-code.txt` (600) for a phone to scan or paste; with `auto` the first-run steps and
/// the "connected" screen go by themselves. The core waits for pairing: until then windows ask on
/// the computer as usual (the plugin finds no core).
async fn run_paired(cfg: &Config, pf: &PairingFile, dir: &std::path::Path) -> Result<(), String> {
    use crate::pairing::service::{Options, Pairing, check_claude, in_account_screen};
    use crate::pairing::store::{KeyFiles, Store};
    let pdir = dir.join("pairing");
    let keys: Box<dyn crate::pairing::store::Keys> = match pf.keys.as_deref() {
        Some("files") => Box::new(KeyFiles::new(&pdir)),
        #[cfg(target_os = "macos")]
        None | Some("keychain") => Box::new(crate::pairing::store::Keychain::new(
            "CouchShip",
            "device-identity",
        )),
        Some(other) => return Err(format!("pairing.keys: {other}")),
        #[cfg(not(target_os = "macos"))]
        None => return Err("pairing.keys: no keychain on this system".into()),
    };
    let pairing = Pairing::new(
        Store::open(&pdir, keys)?,
        Options {
            default_server: Some(pf.server.clone()),
            computer_name: Some(cfg.label.clone()),
            poll_wait_sec: 25,
            loops: true,
            allow_http: pf.allow_http,
            extra_headers: vec![],
        },
    );
    pairing.set_follow(crate::pairing::service::FollowConfig {
        directory: pf.directory.clone(),
        dev_hosts: pf
            .dev_hosts
            .as_deref()
            .map(crate::pairing::follow::parse_dev_hosts)
            .unwrap_or_default(),
        down_ms: pf.follow_down_ms,
    });
    set_installer(cfg, dir);
    let claude = cfg.claude.clone().unwrap_or_else(|| "claude".into());
    pairing.start(check_claude(&claude).await).await;
    // The Mac UI draws the first-run screens from here until this computer is in an account (B3);
    // then the full UI socket takes the same path.
    let ui_sock = dir.join("run/ui.sock");
    let setup_ui = match plugins::bind(&ui_sock) {
        Ok(l) => Some(tokio::spawn(crate::ui::serve_setup(pairing.clone(), l))),
        Err(e) => {
            eprintln!("ui socket (setup): {e}");
            None
        }
    };
    let code_file = dir.join("run/pairing-code.txt");
    let mut shown = String::new();
    // Wait until this computer is in an account.
    loop {
        let st = pairing.state();
        if pf.auto {
            match st.screen.as_str() {
                "APD1" | "APD2" | "APDM6" => pairing.go_step(3).await,
                "APD4" => pairing.finish_join().await,
                _ => {}
            }
        }
        if let Some(c) = &st.code
            && c.payload != shown
        {
            shown = c.payload.clone();
            std::fs::create_dir_all(dir.join("run")).map_err(|e| e.to_string())?;
            write_600(&code_file, &format!("{}\n", c.payload))?;
            eprintln!(
                "pairing: scan or paste this code on the phone (also in {}):\n{}",
                code_file.display(),
                c.payload
            );
        }
        if in_account_screen(&st.screen) && pairing.relay_credentials().await.is_ok() {
            break;
        }
        // "Use it on the computer first": the core runs without an account and a relay.
        if pairing.without_phone() && pairing.state().self_id.is_some() {
            break;
        }
        // A disabled account (APDB1): ask again in a minute, not twice a second.
        let pause = if pairing.state().account_disabled {
            60_000
        } else {
            500
        };
        tokio::time::sleep(Duration::from_millis(pause)).await;
    }
    let _ = std::fs::remove_file(&code_file);
    if let Some(h) = setup_ui {
        h.abort();
    }
    let linked = !pairing.without_phone();
    let identity = pairing_identity(dir, pf)?;
    eprintln!("pairing: in the account as {}", identity.id);
    let started_as = identity.id.clone();
    let me = Me {
        id: identity.id.clone(),
        agree_priv: identity.agree_priv,
    };
    let peers = |p: &std::sync::Arc<Pairing>| -> Vec<Peer> {
        p.phones()
            .into_iter()
            .filter_map(|(id, k)| {
                Some(Peer {
                    id,
                    agree_pub: key(&Some(k.agree_pub), "phone").ok()?,
                })
            })
            .collect()
    };
    let store = SqliteStore::open(&dir.join("core.sqlite"))?;
    let mut rt = Runtime::start(me, peers(&pairing), Box::new(store), random_epoch, now_ms())
        .map_err(|e| format!("{e:?}"))?;
    rt.run_lazily(now_ms()).map_err(|e| format!("{e:?}"))?;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let core = Core::new(rt, tx, Box::new(now_ms), Box::new(git_branch));
    let run = dir.join("run");
    start_launcher(&core, cfg.claude.clone(), cfg.claude_args.clone(), dir);
    start_jobs(&core, Some(pairing.clone()), cfg.claude.clone(), run);
    if linked {
        // The Dynamic Island summary (C18): on every change, else every 5 minutes. A server
        // without the endpoint answers 404; that is logged and the next change is sent anyway.
        let core = core.clone();
        let pairing = pairing.clone();
        tokio::spawn(async move {
            let mut r = crate::liveactivity::Reporter::default();
            let mut t = tokio::time::interval(Duration::from_secs(2));
            // Made again only when something changed (or a minute went by: its own heartbeat), not
            // from a copy of the whole ledger every two seconds (2026-12-04).
            let mut made = None;
            loop {
                t.tick().await;
                let quiet = PRESENT.load(std::sync::atomic::Ordering::Relaxed);
                let from = Some((core.generation(), quiet, core.now() / 60_000));
                if made == from {
                    continue;
                }
                made = from;
                let s = core.read(|e| crate::liveactivity::summary(&e.ledger().snapshot(), quiet));
                if let Some(body) = r.next(s, core.now()) {
                    match pairing.push_live_activity(body).await {
                        Ok(s) if s < 300 => {}
                        Ok(s) => eprintln!("core: live activity answered {s}"),
                        Err(e) => eprintln!("core: live activity: {e}"),
                    }
                }
            }
        });
    }
    if linked {
        // Limits nearly used up: the account service pushes to the phones (C17).
        let (wtx, mut wrx) = tokio::sync::mpsc::unbounded_channel::<crate::usage::Warning>();
        core.set_warnings(wtx);
        let pairing = pairing.clone();
        tokio::spawn(async move {
            while let Some(w) = wrx.recv().await {
                // "Results" and "reminders" only while the person is away.
                if w.kind != "quota_low" && PRESENT.load(std::sync::atomic::Ordering::Relaxed) {
                    continue;
                }
                let body = if w.kind == "quota_low" {
                    serde_json::json!({ "kind": "quota_low", "quota": w.quota, "resets_at": w.resets_at })
                } else {
                    // Which task: its id opens it from the push; the name is written only for
                    // phones that show names (the account service decides).
                    match &w.task {
                        Some((id, name)) => {
                            let name: String = name.chars().take(200).collect();
                            serde_json::json!({ "kind": w.kind, "task_id": id, "task": name })
                        }
                        None => serde_json::json!({ "kind": w.kind }),
                    }
                };
                let named = body.get("task_id").is_some();
                let mut sent = pairing.push_event(body).await;
                // A self-hosted service from before task names (v1.21) refuses the two fields with
                // 400: the push goes as before, without them.
                if named && matches!(sent, Ok(400)) {
                    sent = pairing
                        .push_event(serde_json::json!({ "kind": w.kind }))
                        .await;
                }
                match sent {
                    Ok(s) if s < 300 => {}
                    Ok(s) => eprintln!("core: quota push answered {s}"),
                    Err(e) => eprintln!("core: quota push: {e}"),
                }
            }
        });
    }
    if linked {
        // Contacts (2026-12, crate::people): the mailbox, end to end, kept in core.sqlite.
        let files = pf.keys.as_deref() == Some("files");
        if let Err(e) = crate::people::start_desktop(
            &core,
            &pairing,
            dir,
            files,
            &cfg.label,
            cfg.claude.as_deref(),
            || PRESENT.load(std::sync::atomic::Ordering::Relaxed),
        ) {
            eprintln!("people: not started: {e}");
        }
    }
    start_daily_inbox(&core, dir);
    start_daily_job(&core, cfg.claude.clone(), dir);
    start_installer(&core, cfg, dir);
    start_reconcile(&core, cfg.claude.clone());
    start_prices(&core, &cfg.prices_url, dir);
    start_claude_models(&core, cfg.claude.clone());
    start_claude_limits(&core, cfg.claude.clone());
    start_past_sessions(&core);
    start_late_usage(&core);
    start_presence(
        &core,
        cfg.keep_awake,
        cfg.quiet_when_present,
        Some(pairing.clone()),
    );
    let tz = local_tz_minutes();
    let _ = core.step(|e| e.set_time_zone(tz));
    let label = cfg.label.clone();
    let now = core.now();
    core.step(|e| {
        e.set_phones(peers(&pairing), now);
        e.computer_started(label, now);
    })
    .map_err(|e| format!("{e:?}"))?;
    let sock = dir.join("run/plugin.sock");
    let listener = plugins::bind(&sock).map_err(|e| format!("plugin socket: {e}"))?;
    eprintln!("core: plugins at {}", sock.display());
    tokio::spawn(plugins::serve(core.clone(), listener));
    quit_on_signal(core.clone());
    // The Mac UI's socket (C20).
    let ui_listener = plugins::bind(&ui_sock).map_err(|e| format!("ui socket: {e}"))?;
    tokio::spawn(crate::ui::serve(
        core.clone(),
        ui_listener,
        Some(pairing.clone()),
    ));

    // The phone list follows pairing.
    {
        let (core, pairing) = (core.clone(), pairing.clone());
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                let now = core.now();
                let list = peers(&pairing);
                if core.read(|e| e.phones().iter().map(|p| p.id.clone()).collect::<Vec<_>>())
                    != list.iter().map(|p| p.id.clone()).collect::<Vec<_>>()
                {
                    let _ = core.step(|e| e.set_phones(list, now));
                }
            }
        });
    }

    if !linked {
        // No phone yet: nothing goes out (the drain keeps the channel open). Once a phone is
        // connected from the app ("Connect phone"), start over in an account with the relay: the app
        // starts again a core that exits non-zero (Pairing.swift `CoreRestart`).
        tokio::spawn(async move {
            let mut rx = rx;
            while rx.recv().await.is_some() {}
        });
        let pairing = pairing.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if in_account_screen(&pairing.state().screen) && !pairing.without_phone() {
                    eprintln!("pairing: a phone was connected; starting again with the relay");
                    std::process::exit(RESTART_IN_ACCOUNT);
                }
            }
        });
        return timers(core, cfg.heartbeat_ms).await;
    }
    // The relay with credentials, renewed before they expire (at `refresh_after`).
    {
        let creds_for = |c: &serde_json::Value,
                         fallback: &Option<String>|
         -> Result<(RelayConfig, u64), String> {
            let url = c["relayUrl"]
                .as_str()
                .map(String::from)
                .or(fallback.clone())
                .ok_or("the server gives no relay address")?;
            let wait = c["refreshAfter"]
                .as_str()
                .and_then(iso_ms)
                .map(|t| t.saturating_sub(now_ms()))
                .unwrap_or(3_600_000)
                .clamp(60_000, 24 * 3_600_000);
            Ok((
                RelayConfig {
                    address: Address::parse(&url)?,
                    username: c["username"].as_str().unwrap_or("").into(),
                    password: c["password"].as_str().unwrap_or("").into(),
                    keep_alive_s: 10,
                },
                wait,
            ))
        };
        let fallback = cfg.relay.as_ref().map(|r| r.url.clone());
        let first = pairing.relay_credentials().await?;
        let (rc, mut wait) = creds_for(&first, &fallback)?;
        let (tx_settings, settings) = tokio::sync::watch::channel(rc);
        let kick = std::sync::Arc::new(tokio::sync::Notify::new());
        tokio::spawn(relay::run_with(
            core.clone(),
            settings,
            rx,
            Some(kick.clone()),
        ));
        // Removed from the account and in one again as another device (a new identity): the
        // relay, the engine and the phones all still go by the old one, and the relay refuses the
        // old client id with the new credentials (11 minutes of "cannot reach the server" until
        // the core was restarted by hand). Start again as the new device; the app starts a core
        // that exits non-zero again (Pairing.swift `CoreRestart`).
        {
            let (core, pairing) = (core.clone(), pairing.clone());
            tokio::spawn(async move {
                let mut tick: u64 = 0;
                let probing = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                loop {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    let st = pairing.state();
                    // Followed the person to another server (architecture-identity 8.1): the
                    // relay, contacts and the engine start again there, as the same device
                    // Refused by the server with my identity kept: maybe a move; look now, not
                    // only when the relay refuses (its credentials can last a day)
                    if pairing.take_refused() {
                        let p = pairing.clone();
                        tokio::spawn(async move { p.look_into_refusal().await });
                    }
                    // Is my server there at all (once a minute)? Gone long enough: ask where I went
                    tick += 1;
                    if tick.is_multiple_of(30)
                        && !probing.swap(true, std::sync::atomic::Ordering::SeqCst)
                    {
                        let (p, flag) = (pairing.clone(), probing.clone());
                        tokio::spawn(async move {
                            p.probe_home().await;
                            flag.store(false, std::sync::atomic::Ordering::SeqCst);
                        });
                    }
                    if pairing.followed() {
                        eprintln!("pairing: followed the move; starting again on the new server");
                        core.begin_restart();
                        tokio::time::sleep(Duration::from_millis(400)).await;
                        std::process::exit(RESTART_IN_ACCOUNT);
                    }
                    if joined_as_another(&started_as, st.self_id.as_deref(), &st.screen) {
                        eprintln!(
                            "pairing: in the account again as another device; starting again as it"
                        );
                        core.begin_restart();
                        tokio::time::sleep(Duration::from_millis(400)).await;
                        std::process::exit(RESTART_IN_ACCOUNT);
                    }
                }
            });
        }
        let pairing = pairing.clone();
        tokio::spawn(async move {
            let mut last = std::time::Instant::now();
            // When the last renewal came back: a refusal soon after is the renewal itself.
            let mut renewed = std::time::Instant::now();
            let mut due = tokio::time::Instant::now() + Duration::from_millis(wait);
            loop {
                // At `refresh_after`, or sooner when the relay refused us (the account may have
                // been disabled, APDB1: the service says so) — at most once a minute.
                tokio::select! {
                    _ = tokio::time::sleep_until(due) => {}
                    _ = kick.notified() => {
                        if !renew_on_request(renewed.elapsed()) {
                            continue;
                        }
                        let since = last.elapsed();
                        if since < Duration::from_secs(60) {
                            tokio::time::sleep(Duration::from_secs(60) - since).await;
                        }
                    }
                }
                last = std::time::Instant::now();
                match pairing
                    .relay_credentials()
                    .await
                    .and_then(|c| creds_for(&c, &fallback))
                {
                    Ok((rc, w)) => {
                        eprintln!("relay: credentials renewed");
                        let _ = tx_settings.send(rc);
                        wait = w;
                        renewed = std::time::Instant::now();
                    }
                    Err(e) => {
                        eprintln!("relay: renewing credentials failed ({e}); again in a minute");
                        wait = 60_000;
                    }
                }
                due = tokio::time::Instant::now() + Duration::from_millis(wait);
            }
        });
    }
    timers(core, cfg.heartbeat_ms).await
}

/// After credentials were renewed, how long a request for new ones is taken as coming from the
/// renewal itself: renewing sets a new password on the broker, which closes the connection on the
/// old one, and a reconnect on the old password made before the new one arrived is refused
/// (2026-12-07 00:47:58: refused, then renewed again a minute later, which closed the line again —
/// every minute until the core was restarted). Asked again after this, it is a real refusal.
const RENEWED_QUIET: Duration = Duration::from_secs(20);

/// Whether a request for new credentials `since_renewed` after the last renewal is acted on.
fn renew_on_request(since_renewed: Duration) -> bool {
    since_renewed >= RENEWED_QUIET
}

#[cfg(test)]
mod renew_tests {
    use super::*;

    #[test]
    fn a_refusal_right_after_renewing_is_the_renewal_itself() {
        assert!(!renew_on_request(Duration::from_secs(1)));
        assert!(!renew_on_request(RENEWED_QUIET - Duration::from_millis(1)));
        assert!(renew_on_request(RENEWED_QUIET));
        assert!(renew_on_request(Duration::from_secs(3600)));
    }
}

fn write_600(path: &std::path::Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

fn pairing_identity(
    dir: &std::path::Path,
    pf: &PairingFile,
) -> Result<crate::pairing::store::Identity, String> {
    use crate::pairing::store::{KeyFiles, Keys};
    let keys: Box<dyn Keys> = match pf.keys.as_deref() {
        Some("files") => Box::new(KeyFiles::new(&dir.join("pairing"))),
        #[cfg(target_os = "macos")]
        _ => Box::new(crate::pairing::store::Keychain::new(
            "CouchShip",
            "device-identity",
        )),
        #[cfg(not(target_os = "macos"))]
        _ => return Err("no keychain".into()),
    };
    keys.load()?.ok_or("no identity after pairing".into())
}

/// Milliseconds of an ISO time (`…Z`), for `refresh_after`.
fn iso_ms(s: &str) -> Option<u64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (
        n(0..4)?,
        n(5..7)?,
        n(8..10)?,
        n(11..13)?,
        n(14..16)?,
        n(17..19)?,
    );
    let (y2, m2) = if mo <= 2 {
        (y - 1, mo + 9)
    } else {
        (y, mo - 3)
    };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + (153 * m2 + 2) / 5 + d - 1;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(((days * 24 + h) * 60 + mi) * 60_000 + se * 1000).ok()
}

/// SIGTERM or SIGINT (launchd, an update, Ctrl-C): decisions plugins wait on answer `away` first,
/// so their windows wait a little for the next core with their cards, then the core exits.
fn quit_on_signal(core: std::sync::Arc<plugins::Core>) {
    use tokio::signal::unix::{SignalKind, signal};
    tokio::spawn(async move {
        let (Ok(mut term), Ok(mut int)) = (
            signal(SignalKind::terminate()),
            signal(SignalKind::interrupt()),
        ) else {
            return;
        };
        tokio::select! {
            _ = term.recv() => {}
            _ = int.recv() => {}
        }
        eprintln!("core: quitting");
        core.begin_restart();
        tokio::time::sleep(Duration::from_millis(200)).await;
        std::process::exit(0);
    });
}

#[cfg(test)]
mod joined_tests {
    use super::joined_as_another;

    #[test]
    fn only_a_new_identity_back_in_an_account_starts_over() {
        // 2026-12-03: removed at 14:30, in another account at once as d_a9d9…, refused until 14:41.
        assert!(joined_as_another("d_96bef", Some("d_a9d9"), "home"));
        // Just scanned, "Done" not clicked (the phone waited for that click).
        assert!(joined_as_another("d_96bef", Some("d_a9d9"), "APD4"));
        // The same device: nothing to do.
        assert!(!joined_as_another("d_96bef", Some("d_96bef"), "home"));
        // Removed and not in an account yet (the screens that say so): wait.
        assert!(!joined_as_another("d_96bef", None, "APDM6"));
        assert!(!joined_as_another("d_96bef", Some("d_a9d9"), "APD2"));
    }
}
