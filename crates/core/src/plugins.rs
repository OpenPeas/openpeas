//! The plugin interface: HTTP/1.1 on the local Unix socket `~/Library/Application
//! Support/CouchShip/run/plugin.sock`.
//!
//! - The folder is 700 and the socket 600; a stale socket from a core that died is removed
//!   before listening. Every connection's process must be this user, or it is closed unread.
//! - Bodies up to 1 MB. A window that has not said hello gets 409 `hello_first`.
//! - `decision` and `next` wait up to `wait` milliseconds (the plugin asks 20 s; the Mod's fetch
//!   gives up at 30, measured) and answer as soon as something changes.

use crate::engine::{BridgeError, Engine, Publish};
use crate::runtime::{Runtime, StepError};
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::{Method, Request, Response, StatusCode};
use pocketpane_ledger::Ms;
use pocketpane_protocol::bridge::{
    CardRequest, CardRoute, CheckRequest, CmdResult, Decision, EventKind, Events, Hello, Settled,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::UnixListener;
use tokio::sync::Notify;
use tokio::sync::mpsc::UnboundedSender;

/// Largest request body.
pub const MAX_BODY: usize = 1_048_576;
/// Longest socket path used, in bytes (the plugin checks the same).
pub const MAX_SOCKET_PATH: usize = 100;
/// Longest wait a request may ask for.
const MAX_WAIT_MS: u64 = 30_000;

/// Reads a folder's git branch.
pub type BranchOf = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;
/// The time now, milliseconds since the epoch.
pub type Clock = Box<dyn Fn() -> Ms + Send + Sync>;

/// The runtime shared by the sockets and timers: one step at a time.
pub struct Core {
    rt: Mutex<Runtime>,
    changed: Notify,
    /// Goes up with every change that wakes the waiting requests: what the Mac's state is made from
    /// changed only when this did.
    generation: std::sync::atomic::AtomicU64,
    sink: UnboundedSender<Publish>,
    clock: Clock,
    branch: BranchOf,
    /// Where new tasks to start go (C15); without it they fail at once.
    launch: Mutex<Option<UnboundedSender<crate::engine::Launch>>>,
    /// Where work to do off the step goes (C23); without it it fails at once.
    jobs: Mutex<Option<UnboundedSender<crate::engine::Job>>>,
    /// Where limits nearly used up go (C17); without it they are only logged.
    warn: Mutex<Option<UnboundedSender<crate::usage::Warning>>>,
    /// The relay as the Mac shows it, and the last of it the UI was told.
    relay: Mutex<(crate::relay::Link, (bool, Ms))>,
    /// The core is quitting: decisions waited on answer `pass`.
    quitting: std::sync::atomic::AtomicBool,
    /// Quitting to come back: waiting decisions answer `away`, not `pass`.
    restarting: std::sync::atomic::AtomicBool,
}

impl Core {
    /// `sink` takes what goes to the relay; `clock` is the time; `branch` reads a folder's git branch.
    pub fn new(
        rt: Runtime,
        sink: UnboundedSender<Publish>,
        clock: Clock,
        branch: BranchOf,
    ) -> Arc<Core> {
        let start = clock();
        Arc::new(Core {
            rt: Mutex::new(rt),
            changed: Notify::new(),
            generation: std::sync::atomic::AtomicU64::new(0),
            sink,
            clock,
            branch,
            launch: Mutex::new(None),
            jobs: Mutex::new(None),
            warn: Mutex::new(None),
            relay: Mutex::new((crate::relay::Link::new(start), (true, 0))),
            quitting: std::sync::atomic::AtomicBool::new(false),
            restarting: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// The relay connected or dropped (wakes the Mac UI's waiting requests).
    pub fn set_relay(&self, up: bool) {
        let now = self.now();
        let mut r = self.relay.lock().unwrap_or_else(|e| e.into_inner());
        r.0.set(up, now);
        r.1 = r.0.shown(now);
        drop(r);
        self.bump();
    }

    /// Time passing: the relay down long enough to say so, or up long enough to stop saying it
    /// (the Mac UI is woken only when what it shows changes).
    pub fn relay_tick(&self) {
        let now = self.now();
        let mut r = self.relay.lock().unwrap_or_else(|e| e.into_inner());
        let shown = r.0.shown(now);
        if shown.0 == r.1.0 {
            return;
        }
        r.1 = shown;
        drop(r);
        self.bump();
    }

    /// The core is about to exit ("Quit CouchShip", uninstall done, SIGTERM): every decision a
    /// plugin waits on, and any asked for from now on, answers `pass`, so the window asks as usual.
    pub fn begin_quit(&self) {
        self.flush_store();
        self.quitting
            .store(true, std::sync::atomic::Ordering::SeqCst);
        self.bump();
    }

    /// What the store holds back (the usage records) written now.
    fn flush_store(&self) {
        let now = self.now();
        self.rt.lock().unwrap_or_else(|e| e.into_inner()).flush(now);
    }

    /// Stopped by the system (SIGTERM, SIGINT: an update, launchd): the core will be started again,
    /// so decisions answer `away` and the plugins wait a little for the new core with their cards.
    /// Quitting from the app or after an uninstall is `begin_quit`.
    pub fn begin_restart(&self) {
        self.restarting
            .store(true, std::sync::atomic::Ordering::SeqCst);
        self.begin_quit();
    }

    /// `begin_restart` was called.
    pub fn restarting(&self) -> bool {
        self.restarting.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// `begin_quit` was called.
    pub fn quitting(&self) -> bool {
        self.quitting.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The relay as the Mac shows it: connected, and since when (a drop shows only once it has
    /// lasted, see [`crate::relay::Link`]).
    pub fn relay(&self) -> (bool, Ms) {
        let now = self.now();
        self.relay
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .0
            .shown(now)
    }

    /// A change: counted, and the waiting requests woken.
    pub fn bump(&self) {
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.changed.notify_waiters();
    }

    /// How many changes so far (see `generation`).
    pub fn generation(&self) -> u64 {
        self.generation.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Wakes when the core changed (for long polls elsewhere, the Mac UI's).
    pub fn changes(&self) -> &Notify {
        &self.changed
    }

    /// Limits nearly used up go to `tx` (the daemon tells the account service, C17).
    pub fn set_warnings(&self, tx: UnboundedSender<crate::usage::Warning>) {
        *self.warn.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    }

    /// New tasks the phones ask for go to `tx` (the daemon's launch loop, C15).
    pub fn set_launcher(&self, tx: UnboundedSender<crate::engine::Launch>) {
        *self.launch.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    }

    /// Work to do off the step goes to `tx` (the daemon's job loop, C23).
    pub fn set_jobs(&self, tx: UnboundedSender<crate::engine::Job>) {
        *self.jobs.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    }

    /// No job loop: the work fails at once.
    fn refuse_job(&self, j: crate::engine::Job, now: Ms) {
        let _ = self.step(|e| match &j {
            crate::engine::Job::Diff(d) => e.diff_read(d, Err("failed".into()), now),
            crate::engine::Job::Changes(c) => e.changes_read(c, Err("failed".into()), now),
            crate::engine::Job::Git(g) => e.git_read(g, Err("failed".into()), now),
            crate::engine::Job::Stop(_) => {}
            crate::engine::Job::Window(w) => e.window_done(w, Err("failed".into()), now),
            crate::engine::Job::Picture(p) => e.picture_sent(p, Err("no job loop".into()), now),
            crate::engine::Job::Past(p) => e.past_read(p, Err("no job loop".into()), now),
            crate::engine::Job::File(f) => e.file_received(
                f,
                crate::inbox::Received {
                    outcome: "failed",
                    path: None,
                    message: Some("this computer cannot take files".into()),
                    frames: vec![],
                },
                now,
            ),
        });
    }

    /// No launch loop: the new task fails at once (not generic, so `step` can call it).
    fn refuse_launch(&self, l: &crate::engine::Launch, now: Ms) {
        let _ =
            self.step(|e| e.launched(l, Err("this computer cannot start tasks".into()), None, now));
    }

    /// A folder's git branch.
    pub fn branch_of(&self, cwd: &str) -> Option<String> {
        (self.branch)(cwd)
    }

    /// The time now.
    pub fn now(&self) -> Ms {
        (self.clock)()
    }

    /// One step: run, save, hand out the messages, wake anyone waiting.
    pub fn step<R>(&self, f: impl FnOnce(&mut Engine) -> R) -> Result<R, StepError> {
        // Stopping: every waiting request wakes at once, and each step writes the whole state
        // out; refused, they let the process stop now (the plugins see `away` or come back).
        if self.quitting() {
            return Err(StepError::Quitting);
        }
        let now = self.now();
        let ((r, launches, warnings, jobs), out, changed) = {
            let mut rt = self.rt.lock().unwrap_or_else(|e| e.into_inner());
            rt.run(now, |e| {
                let r = f(e);
                e.route_launches(now);
                (r, e.take_launches(), e.take_quota_warnings(), e.take_jobs())
            })?
        };
        if !warnings.is_empty() {
            let tx = self.warn.lock().unwrap_or_else(|e| e.into_inner()).clone();
            for w in warnings {
                eprintln!(
                    "core: {} limit nearly used up (resets {})",
                    w.quota, w.resets_at
                );
                if let Some(t) = &tx {
                    let _ = t.send(w);
                }
            }
        }
        let sent = !out.is_empty();
        for p in out {
            let _ = self.sink.send(p);
        }
        if !launches.is_empty() {
            let tx = self
                .launch
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            for l in launches {
                let refused = match &tx {
                    Some(t) => t.send(l).err().map(|e| e.0),
                    None => Some(l),
                };
                if let Some(l) = refused {
                    self.refuse_launch(&l, now);
                }
            }
        }
        if !jobs.is_empty() {
            let tx = self.jobs.lock().unwrap_or_else(|e| e.into_inner()).clone();
            for j in jobs {
                let refused = match &tx {
                    Some(t) => t.send(j).err().map(|e| e.0),
                    None => Some(j),
                };
                if let Some(j) = refused {
                    self.refuse_job(j, now);
                }
            }
        }
        // Only a real change wakes the waiting requests (they check through a step themselves).
        if changed || sent {
            self.bump();
        }
        Ok(r)
    }

    /// Reads the engine.
    pub fn read<R>(&self, f: impl FnOnce(&Engine) -> R) -> R {
        let rt = self.rt.lock().unwrap_or_else(|e| e.into_inner());
        f(rt.engine())
    }
}

/// Only this user's processes may talk to the core.
pub fn peer_allowed(peer_uid: Option<u32>, my_uid: u32) -> bool {
    peer_uid == Some(my_uid)
}

/// A planned restart (a new version, an update, launchd): how long plugins wait for the next core
/// with their cards, instead of the 15 s they give a core that just went away (a question waiting
/// in a window was handed back to it while CouchShip was swapped, and gone).
pub const RESTART_BACK_MS: u64 = 120_000;

/// Makes the folder (700), removes a stale socket, listens, and makes the socket 600.
pub fn bind(path: &Path) -> std::io::Result<UnixListener> {
    use std::os::unix::fs::PermissionsExt;
    // Over 100 bytes neither side uses the socket (the Mod's fetch refuses a longer `socketPath`;
    // macOS takes 104), so the core is away for plugins and the Mac app.
    let len = path.as_os_str().len();
    if len > MAX_SOCKET_PATH {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!(
                "socket path is {len} bytes, over {MAX_SOCKET_PATH}: {}",
                path.display()
            ),
        ));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let l = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(l)
}

/// The next connection. One that went wrong (the other end was gone again before it was taken) is
/// only said and waited past: giving up the listener for it would leave the windows, or the Mac
/// app, without the core until it is started again.
pub async fn accept(listener: &UnixListener) -> tokio::net::UnixStream {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => return stream,
            Err(e) => {
                eprintln!("core: a connection was not taken: {e}");
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        }
    }
}

/// Serves plugins.
pub async fn serve(core: Arc<Core>, listener: UnixListener) {
    let me = rustix::process::geteuid().as_raw();
    loop {
        let stream = accept(&listener).await;
        let peer = stream.peer_cred().ok().map(|c| c.uid());
        if !peer_allowed(peer, me) {
            continue;
        }
        let core = core.clone();
        tokio::spawn(async move {
            let svc = hyper::service::service_fn(move |req| {
                let core = core.clone();
                async move { Ok::<_, std::convert::Infallible>(handle(core, req).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(hyper_util::rt::TokioIo::new(stream), svc)
                .await;
        });
    }
}

fn reply(status: StatusCode, v: Value) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(v.to_string())))
        .expect("a valid response")
}

fn error(status: StatusCode, code: &str) -> Response<Full<Bytes>> {
    reply(status, json!({ "error": code }))
}

fn query(req: &Request<Incoming>, name: &str) -> Option<String> {
    req.uri().query()?.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

enum Fail {
    Status(StatusCode, &'static str),
}

async fn json_body<T: for<'de> Deserialize<'de>>(req: Request<Incoming>) -> Result<T, Fail> {
    json_body_max(req, MAX_BODY).await
}

/// Largest `POST /v1/images` body: a picture of [`crate::images::MAX_BYTES`] in base64, and the rest.
pub const MAX_IMAGE_BODY: usize = crate::images::MAX_BYTES / 3 * 4 + 4096;

/// A pasted picture (`POST /v1/images`).
#[derive(Deserialize)]
struct ImageBody {
    id: String,
    mime: String,
    /// The bytes, base64.
    data: String,
}

async fn json_body_max<T: for<'de> Deserialize<'de>>(
    req: Request<Incoming>,
    max: usize,
) -> Result<T, Fail> {
    let too_big = req
        .headers()
        .get(hyper::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
        .is_some_and(|n| n > max);
    if too_big {
        return Err(Fail::Status(StatusCode::PAYLOAD_TOO_LARGE, "too_large"));
    }
    let bytes = Limited::new(req.into_body(), max)
        .collect()
        .await
        .map_err(|_| Fail::Status(StatusCode::PAYLOAD_TOO_LARGE, "too_large"))?
        .to_bytes();
    serde_json::from_slice(&bytes).map_err(|_| Fail::Status(StatusCode::BAD_REQUEST, "bad_request"))
}

fn stepped<R>(r: Result<Result<R, BridgeError>, StepError>) -> Result<R, Fail> {
    match r {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(BridgeError::HelloFirst)) => Err(Fail::Status(StatusCode::CONFLICT, "hello_first")),
        Err(_) => Err(Fail::Status(StatusCode::INTERNAL_SERVER_ERROR, "store")),
    }
}

/// Waits until `check` gives an answer or `wait` runs out; `None` then.
async fn long_poll<R>(
    core: &Core,
    wait_ms: u64,
    mut check: impl FnMut(&Core) -> Result<Option<R>, Fail>,
) -> Result<Option<R>, Fail> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms.min(MAX_WAIT_MS));
    loop {
        let notified = core.changed.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(r) = check(core)? {
            return Ok(Some(r));
        }
        tokio::select! {
            _ = &mut notified => {}
            _ = tokio::time::sleep_until(deadline) => return Ok(None),
        }
    }
}

#[derive(Deserialize)]
struct SettledBody {
    reason: Settled,
}

async fn handle(core: Arc<Core>, req: Request<Incoming>) -> Response<Full<Bytes>> {
    match route(&core, req).await {
        Ok(v) => reply(StatusCode::OK, v),
        Err(Fail::Status(s, code)) => error(s, code),
    }
}

async fn route(core: &Arc<Core>, req: Request<Incoming>) -> Result<Value, Fail> {
    let path = req.uri().path().to_string();
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let wait = query(&req, "wait")
        .and_then(|w| w.parse().ok())
        .unwrap_or(20_000);
    match (req.method().clone(), parts.as_slice()) {
        (Method::POST, ["v1", "hello"]) => {
            let raw: Value = json_body(req).await?;
            // The plugin has the contacts tools and takes a matter's card (protocol-bridge 10.1).
            let people = raw["people"] == true;
            let h: Hello = serde_json::from_value(raw)
                .map_err(|_| Fail::Status(StatusCode::BAD_REQUEST, "bad_request"))?;
            let (window, instance) = (h.window.clone(), h.instance.clone());
            let branch = (core.branch)(&h.cwd);
            let now = core.now();
            let cwd = h.cwd.clone();
            let r = stepped(core.step(|e| Ok(e.hello(h, branch, now))))?;
            // The folder is a project a new task can start in (C15); a worktree's is its repository.
            let (root, git, exists) = crate::launcher::project_folder(&cwd);
            if r.accept {
                let _ = core.step(|e| {
                    e.project_seen(&root, git, exists, now);
                    e.plugin_people(&window, &instance, people);
                });
            }
            let mut v = json!(r);
            // This core has contacts: the plugin may use its contact tools (protocol-bridge 10.1).
            if r.accept && crate::people::DESKTOP.get().is_some() {
                v["people"] = json!(true);
            }
            // Who is in this window's "People", for "@name" typed in it (protocol-bridge 10.2).
            if r.accept
                && people
                && let Some(here) = crate::people_tool::here(core, &window)
            {
                v["people_here"] = json!(here);
            }
            Ok(v)
        }
        (Method::POST, ["v1", "people", "tool"]) => {
            let c: crate::people_tool::Call = json_body(req).await?;
            crate::people_tool::route(core, c)
                .await
                .ok_or(Fail::Status(StatusCode::CONFLICT, "hello_first"))
        }
        (Method::POST, ["v1", "people", "at"]) => {
            let a: crate::task_people::At = json_body(req).await?;
            if a.call_id.chars().count() < crate::task_people::CALL_ID_MIN {
                return Err(Fail::Status(StatusCode::BAD_REQUEST, "bad_request"));
            }
            crate::task_people::route(core, a)
                .await
                .ok_or(Fail::Status(StatusCode::CONFLICT, "hello_first"))
        }
        (Method::POST, ["v1", "events"]) => {
            let mut ev: Events = json_body(req).await?;
            // A window that moved (C22): its new folder's branch, read here like at hello.
            for x in &mut ev.events {
                if let EventKind::Cwd { cwd, branch } = &mut x.kind {
                    *branch = (core.branch)(cwd);
                }
            }
            let now = core.now();
            stepped(core.step(|e| e.events(ev, now)))?;
            // A turn's end may change nothing that is saved; the held requests check again anyway.
            core.bump();
            Ok(json!({}))
        }
        (Method::POST, ["v1", "images"]) => {
            use base64::Engine as _;
            let b: ImageBody = json_body_max(req, MAX_IMAGE_BODY).await?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b.data.as_bytes())
                .map_err(|_| Fail::Status(StatusCode::BAD_REQUEST, "bad_request"))?;
            // `sips` takes a moment: off the async threads.
            let saved =
                tokio::task::spawn_blocking(move || crate::images::save(&b.id, &b.mime, &bytes))
                    .await
                    .map_err(|_| Fail::Status(StatusCode::INTERNAL_SERVER_ERROR, "failed"))?;
            match saved {
                Ok(()) => {
                    // The Mac's detail shows it once the file is there.
                    core.bump();
                    Ok(json!({}))
                }
                Err(crate::images::Refused::Bad) => {
                    Err(Fail::Status(StatusCode::BAD_REQUEST, "bad_request"))
                }
                Err(crate::images::Refused::Failed) => {
                    Err(Fail::Status(StatusCode::INTERNAL_SERVER_ERROR, "failed"))
                }
            }
        }
        (Method::POST, ["v1", "cards"]) => {
            let c: CardRequest = json_body(req).await?;
            let now = core.now();
            let window = c.window.clone();
            let (r, hold) = stepped(core.step(|e| e.card(c, now).map(|r| (r, e.holds(&window)))))?;
            let mut v = json!(r);
            // A background session's card: the plugin waits for the core however long it is away.
            if hold && r == CardRoute::Ask {
                v["hold"] = json!(true);
            }
            Ok(v)
        }
        (Method::POST, ["v1", "check"]) => {
            let c: CheckRequest = json_body(req).await?;
            let now = core.now();
            let r = stepped(core.step(|e| {
                e.pre_tool_shown(
                    &c.window,
                    &c.instance,
                    &c.tool,
                    &c.input,
                    c.permission_mode.as_deref(),
                    c.shown_mode(),
                    now,
                )
            }))?;
            Ok(json!(r))
        }
        (Method::GET, ["v1", "cards", id, "decision"]) => {
            let id = id.to_string();
            let mut first = true;
            let d = long_poll(core, wait, |core| {
                if core.quitting() {
                    return Ok(Some(Decision::Pass));
                }
                // Woken by something else: no step for it.
                if !std::mem::take(&mut first) && !core.read(|e| e.decision_ready(&id)) {
                    return Ok(None);
                }
                let now = core.now();
                let d = stepped(core.step(|e| Ok(e.decision(&id, now))))?;
                Ok((d != Decision::Waiting).then_some(d))
            })
            .await?
            .unwrap_or(Decision::Waiting);
            // Stopping to come back: `away`, the plugin waits a little for the next core with its
            // card; a plugin that does not know it takes it as `pass`.
            if d == Decision::Pass && core.restarting() {
                return Ok(json!({ "state": "away", "back_in_ms": RESTART_BACK_MS }));
            }
            Ok(json!(d))
        }
        // The window asks in its own dialog after all: a card answerable from the phone. An older
        // core answers 404 and the plugin lets it be.
        (Method::POST, ["v1", "cards", id, "left"]) => {
            let mut c: CardRequest = json_body(req).await?;
            c.card_id = id.to_string();
            let now = core.now();
            stepped(core.step(|e| e.card_left(c, now)))?;
            Ok(json!({}))
        }
        (Method::POST, ["v1", "cards", id, "settled"]) => {
            let id = id.to_string();
            let b: SettledBody = json_body(req).await?;
            let now = core.now();
            stepped(core.step(|e| {
                e.settled(&id, b.reason, now);
                Ok(())
            }))?;
            Ok(json!({}))
        }
        (Method::GET, ["v1", "next"]) => {
            let (Some(w), Some(i)) = (query(&req, "window"), query(&req, "instance")) else {
                return Err(Fail::Status(StatusCode::BAD_REQUEST, "bad_request"));
            };
            // The window's turn ending lets go of it at once with no command: a held one keeps
            // `claude -p` from exiting (C1). A command waiting goes first.
            let turns = core.read(|e| e.turns_ended(&w));
            let mut first = true;
            // The people the plugin knows here; another list than that is told at once, with the
            // command when there is one (protocol-bridge 10.2). A plugin that says none is told none.
            let known = query(&req, "people");
            let others = |core: &Core| {
                let known = known.as_deref()?;
                let here = crate::people_tool::here(core, &w)?;
                (here.rev != known).then_some(here)
            };
            let cmd = long_poll(core, wait, |core| {
                let now = core.now();
                let c = match !std::mem::take(&mut first) && !core.read(|e| e.next_ready(&w, &i)) {
                    true => None,
                    false => stepped(core.step(|e| e.next(&w, &i, now)))?,
                };
                Ok(match c {
                    Some(c) => Some(Some(c)),
                    None if core.read(|e| e.turns_ended(&w)) != turns => Some(None),
                    None if others(core).is_some() => Some(None),
                    None => None,
                })
            })
            .await?
            .flatten();
            let mut v = json!({ "cmd": cmd });
            if let Some(here) = others(core) {
                v["people"] = json!(here);
            }
            Ok(v)
        }
        (Method::POST, ["v1", "results"]) => {
            let r: CmdResult = json_body(req).await?;
            let now = core.now();
            stepped(core.step(|e| {
                e.result(r, now);
                Ok(())
            }))?;
            Ok(json!({}))
        }
        _ => Err(Fail::Status(StatusCode::NOT_FOUND, "not_found")),
    }
}
