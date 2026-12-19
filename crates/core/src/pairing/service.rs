//! Pairing v3 on the computer, moved from the earlier Node version rule for rule, and tested by the
//! same tests: first-run screens, the code and its refresh, the "connected" screen with the other
//! phones to tick, the queue of phones asking to use this computer (one at a time), the switch "new
//! phones need my OK", the check digits, login notices, devices, disconnecting, another server,
//! removed.
//!
//! State is in a mutex that is never held across a request: a 25-second long poll does not block
//! the person's clicks. The state's JSON is the Node version's, so the interface reads it as it was.

use super::account::{AccountClient, ApiResult, server_config};
use super::store::{Identity, PhoneKeys, Store};
use pocketpane_crypto::pairing::{
    SafetyInput, commit_matches, new_nonce, pc_allow_message, safety_code, sign,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The official server. The domain is not decided yet.
pub const DEFAULT_SERVER: &str = "https://api.couchship.com";
/// A code is made again this often while it is shown.
pub const CODE_REFRESH: Duration = Duration::from_secs(5 * 60);

/// Whether Claude Code is on this computer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Claude {
    /// Found.
    pub found: bool,
    /// Its version.
    pub version: Option<String>,
}

/// The lowest Claude Code CouchShip works with.
pub const MIN_CLAUDE: [u32; 3] = [2, 1, 317];

impl Claude {
    /// Found and not older than [`MIN_CLAUDE`]. A version that cannot be read is let through.
    pub fn usable(&self) -> bool {
        if !self.found {
            return false;
        }
        let Some(v) = &self.version else { return true };
        let parts: Vec<u32> = v.split('.').filter_map(|x| x.parse().ok()).collect();
        if parts.len() != 3 {
            return true;
        }
        parts.as_slice() >= MIN_CLAUDE.as_slice()
    }
}

/// The account service as the screens show it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    /// Address.
    pub url: String,
    /// Name.
    pub name: String,
    /// The official one.
    pub official: bool,
    /// How people log in there.
    pub login_methods: Vec<String>,
    /// Where the apps are.
    pub downloads: Value,
    /// It answered.
    pub reachable: bool,
    /// The oldest Mac app it takes (`min_app_version.mac`); none: any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_mac: Option<String>,
    /// The account service's `api_version`; none: not said or not asked yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_version: Option<u64>,
}

/// The code on screen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    /// `cs1:…` (the bare code, for "Copy code").
    pub payload: String,
    /// What the QR shows: `https://couchship.com/pair#cs1:…`, so the phone's camera opens the app.
    pub link: String,
    /// The QR code.
    pub svg: String,
    /// When it expires, as the server said.
    pub expires_at: String,
}

/// "Connected" (APD4).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Joined {
    /// The account's email.
    pub email: Option<String>,
    /// The phone that scanned.
    pub phone_label: String,
    /// The account's other phones, each with `checked`.
    pub others: Vec<Value>,
}

/// What the screens show (the Node version's `PairingState`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// Goes up with every change.
    pub version: u64,
    /// `checking`, `APD0` to `APD4`, `APDA` (installed: connect a phone now?), `home`, `local`
    /// (used without a phone), `APDM6`.
    pub screen: String,
    /// Used on this computer without a phone: the UI shows "Connect phone" entries.
    pub phone_later: bool,
    /// Claude Code on this computer.
    pub claude: Claude,
    /// The computer's name.
    pub computer_name: String,
    /// The account service.
    pub server: ServerInfo,
    /// This computer's device id.
    pub self_id: Option<String>,
    /// The code shown.
    pub code: Option<Code>,
    /// Why no code could be made.
    pub code_error: Option<String>,
    /// "Connected".
    pub joined: Option<Joined>,
    /// The account's email.
    pub account_email: Option<String>,
    /// New phones need the person's OK.
    pub require_approval: bool,
    /// The request asked now (APN3), with its `check`.
    pub ask: Option<Value>,
    /// Requests waiting, this one included.
    pub waiting_count: usize,
    /// The login notice shown.
    pub notice: Option<Value>,
    /// Settings › devices.
    pub devices: Vec<Value>,
    /// The service could not be reached.
    pub offline: bool,
    /// Installing into Claude Code is not done in this step.
    pub install_note: Option<String>,
    /// The account this computer is in was disabled by an admin (APDB1): the service answers
    /// `account_disabled`. Device, phones and keys are kept; it keeps retrying and the line goes
    /// when the account is enabled again.
    pub account_disabled: bool,
}

impl State {
    /// Nothing can reach this computer: it is used without a phone, or it is in an account whose
    /// last phone was removed (the status card still said "Your phone can reach this computer" and nothing
    /// offered to connect a new one). Not known yet (the devices were not read): false.
    pub fn no_phone(&self) -> bool {
        self.phone_later
            || (self.screen == "home"
                && self.devices.iter().any(|d| {
                    d["id"]
                        .as_str()
                        .is_some_and(|id| Some(id) == self.self_id.as_deref())
                })
                && !self
                    .devices
                    .iter()
                    .any(|d| d["kind"] == "phone" && d["status"] != "revoked"))
    }
}

/// A phone asking to use this computer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AccessRequest {
    /// Its id.
    pub request_id: String,
    /// `phone_join`, `pc_join` or `reopen`.
    pub origin: String,
    /// The phone.
    pub phone_device_id: String,
    /// Its name.
    #[serde(default)]
    pub phone_label: String,
    /// Its signing key.
    #[serde(default)]
    pub phone_sign_public_key: String,
    /// Its agreement key.
    #[serde(default)]
    pub phone_agree_public_key: String,
    /// When asked.
    #[serde(default)]
    pub requested_at: String,
    /// The phone's lock value.
    #[serde(default)]
    pub phone_commit: Option<String>,
    /// The computer's nonce, as the server has it.
    #[serde(default)]
    pub pc_nonce: Option<String>,
    /// The phone's nonce, once shown.
    #[serde(default)]
    pub phone_nonce: Option<String>,
    /// Everything else, passed on as it came.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The check digits line on APN3.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SafetyCheck {
    /// `none` (not checked: only pc_join), `waiting`, `ready`, `mismatch`.
    pub state: String,
    /// "123 456" when ready.
    pub code: Option<String>,
}

fn check(state: &str, code: Option<String>) -> SafetyCheck {
    SafetyCheck {
        state: state.into(),
        code,
    }
}

/// Which requests go through the three check steps: `phone_join` and `reopen` (the "allow later"
/// path); only `pc_join` is not checked.
pub fn needs_check(req: &AccessRequest) -> bool {
    req.origin != "pc_join"
}

/// The check digits for a request: `phone_join` and `reopen` are checked; a mismatched lock value,
/// a computer nonce not this computer's, or none kept here is a mismatch.
pub fn check_for(
    req: &AccessRequest,
    me: Option<&Identity>,
    pc_nonces: &BTreeMap<String, String>,
) -> SafetyCheck {
    let Some(me) = me else {
        return check("none", None);
    };
    if !needs_check(req) {
        return check("none", None);
    }
    let nc = pc_nonces.get(&req.request_id);
    if let Some(p) = &req.pc_nonce
        && Some(p) != nc
    {
        return check("mismatch", None);
    }
    let Some(np) = &req.phone_nonce else {
        return check("waiting", None);
    };
    let (Some(nc), Some(commit)) = (nc, &req.phone_commit) else {
        return check("mismatch", None);
    };
    if !commit_matches(
        &req.request_id,
        &req.phone_sign_public_key,
        &req.phone_agree_public_key,
        np,
        Some(commit),
    ) {
        return check("mismatch", None);
    }
    check(
        "ready",
        Some(safety_code(&SafetyInput {
            request_id: &req.request_id,
            phone_sign_pub: &req.phone_sign_public_key,
            phone_agree_pub: &req.phone_agree_public_key,
            pc_sign_pub: &me.sign_pub,
            pc_agree_pub: &me.agree_pub,
            phone_nonce: np,
            pc_nonce: nc,
        })),
    )
}

/// `https://host` from what a person typed; `None` if it is not one (http only for local tests).
pub fn normalize_server(raw: &str, allow_http: bool) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let s = if s.contains("://") {
        s.to_string()
    } else {
        format!("https://{s}")
    };
    let (scheme, rest) = s.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && !(allow_http && scheme == "http") {
        return None;
    }
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.contains(' ') || host.contains('@') {
        return None;
    }
    Some(format!("{scheme}://{}", host.to_ascii_lowercase()))
}

/// How the service runs.
pub struct Options {
    /// The server when the record names none.
    pub default_server: Option<String>,
    /// The name when the record has none.
    pub computer_name: Option<String>,
    /// Each long poll's wait, seconds (0 in tests).
    pub poll_wait_sec: u64,
    /// Run the polling in the background (off in tests: they poll by hand).
    pub loops: bool,
    /// Allow `http://` servers (local tests only).
    pub allow_http: bool,
    /// Extra headers on every request (local tests: rate limits by address).
    pub extra_headers: Vec<(String, String)>,
}

struct Inner {
    state: State,
    identity: Option<Identity>,
    offer_id: Option<String>,
    join_screen_open: bool,
    queue: Vec<AccessRequest>,
    focus: Option<String>,
    notices: Vec<Value>,
    queue_version: Option<String>,
    pc_nonces: BTreeMap<String, String>,
    running: bool,
    client: AccountClient,
    refresh: Option<tokio::task::JoinHandle<()>>,
    /// A long poll answered 429: wait this long before the next (`Retry-After`, BE-26).
    backoff: Option<Duration>,
    /// Following a move (architecture-identity 8.1): the official directory to ask, and the local
    /// services that stand for test hosts.
    follow: FollowConfig,
    /// Since when (ms) the server has not been reached at all (asked again after [`FOLLOW_DOWN`]).
    down_since: Option<i64>,
    /// Followed the person to another server: the core starts again there.
    followed: bool,
    /// The server refused this device and my identity is kept: a move may be behind it.
    refused: bool,
    /// When my identity was last read from my server (`probe_home`).
    identity_checked: Option<i64>,
}

/// Where to ask where the person went when the server is gone; test hosts (development).
#[derive(Debug, Clone, Default)]
pub struct FollowConfig {
    /// The official directory (`GET /v1/ids/person/{id}`); none = [`DEFAULT_SERVER`].
    pub directory: Option<String>,
    /// `host` → local `http://…` (only with `allow_http`), as `PEER_DEV_HOSTS`.
    pub dev_hosts: Vec<(String, String)>,
    /// How long the server is not reached before the directory is asked (only with `allow_http`;
    /// none = [`FOLLOW_DOWN`]).
    pub down_ms: Option<i64>,
}

/// How long the server is not reached at all before the directory is asked whether the person moved.
pub const FOLLOW_DOWN: i64 = 6 * 3_600_000;
/// How long a move found but not followable yet is tried before this computer gives up (and is
/// removed as before, to be connected again by a code).
pub const FOLLOW_GIVE_UP: i64 = 24 * 3_600_000;

/// What asking about a move came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FollowOutcome {
    /// In the account on the new server: start again there.
    Followed(String),
    /// Moved, not followable yet (the ticket not there, the new server not reached), or nobody
    /// could be asked: tried again later.
    Waiting,
    /// Not moved, or a move that is not followed: removed, as before.
    No,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// The pairing service.
pub struct Pairing {
    opts: Options,
    store: Store,
    inner: Mutex<Inner>,
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(String::from)
}

fn by_requested_at(a: &AccessRequest, b: &AccessRequest) -> std::cmp::Ordering {
    let t = |x: &AccessRequest| parse_time(&x.requested_at).unwrap_or(0);
    t(a).cmp(&t(b))
        .then_with(|| a.request_id.cmp(&b.request_id))
}

/// Milliseconds of an ISO time, enough to order requests (`YYYY-MM-DDTHH:MM:SS(.sss)Z`).
fn parse_time(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (
        n(0..4)?,
        n(5..7)?,
        n(8..10)?,
        n(11..13)?,
        n(14..16)?,
        n(17..19)?,
    );
    let ms = if b.get(19) == Some(&b'.') {
        s.get(20..23)
            .and_then(|x| x.parse::<i64>().ok())
            .unwrap_or(0)
    } else {
        0
    };
    // days from civil (H. Hinnant)
    let (y2, m2) = if mo <= 2 {
        (y - 1, mo + 9)
    } else {
        (y, mo - 3)
    };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms)
}

impl Pairing {
    /// A service over `store`.
    pub fn new(store: Store, opts: Options) -> Arc<Pairing> {
        let rec = store.read();
        let server = rec
            .server
            .clone()
            .or(opts.default_server.clone())
            .unwrap_or(DEFAULT_SERVER.into());
        let identity = store.identity();
        let official = server == DEFAULT_SERVER;
        let state = State {
            version: 0,
            screen: "checking".into(),
            claude: Claude {
                found: false,
                version: None,
            },
            computer_name: rec
                .name
                .clone()
                .or(opts.computer_name.clone())
                .unwrap_or("My Mac".into()),
            server: ServerInfo {
                name: if official {
                    crate::i18n::pairing::OFFICIAL_SERVER_NAME.into()
                } else {
                    server.clone()
                },
                url: server.clone(),
                official,
                login_methods: vec![],
                downloads: json!({}),
                reachable: false,
                min_mac: None,
                api_version: None,
            },
            self_id: identity.as_ref().map(|i| i.id.clone()),
            phone_later: rec.phone_later == Some(true) && rec.linked != Some(true),
            code: None,
            code_error: None,
            joined: None,
            account_email: rec.account_email.clone(),
            require_approval: rec.require_approval != Some(false),
            ask: None,
            waiting_count: 0,
            notice: None,
            devices: vec![],
            offline: false,
            install_note: None,
            account_disabled: false,
        };
        let client = AccountClient::new(&server, opts.extra_headers.clone());
        Arc::new(Pairing {
            store,
            inner: Mutex::new(Inner {
                state,
                identity,
                offer_id: None,
                join_screen_open: false,
                queue: vec![],
                focus: None,
                notices: vec![],
                queue_version: None,
                pc_nonces: rec.pc_nonces.unwrap_or_default(),
                running: false,
                client,
                refresh: None,
                backoff: None,
                follow: FollowConfig::default(),
                down_since: None,
                followed: false,
                refused: false,
                identity_checked: None,
            }),
            opts,
            tasks: Mutex::new(vec![]),
        })
    }

    fn with<R>(&self, f: impl FnOnce(&mut Inner) -> R) -> R {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut g)
    }

    /// Changes the state (one version).
    fn set(&self, f: impl FnOnce(&mut State)) {
        self.with(|i| {
            f(&mut i.state);
            i.state.version += 1;
        })
    }

    /// The state now.
    pub fn state(&self) -> State {
        self.with(|i| i.state.clone())
    }

    fn client(&self) -> AccountClient {
        self.with(|i| i.client.clone())
    }

    fn identity(&self) -> Option<Identity> {
        self.with(|i| i.identity.clone())
    }

    fn screen(&self) -> String {
        self.with(|i| i.state.screen.clone())
    }

    /// "New phones need my OK" as set on this computer (default on). The service's value is never
    /// used: a broken-into service must not be able to add a phone.
    fn local_requires_approval(&self) -> bool {
        self.store.read().require_approval != Some(false)
    }

    fn save(&self, f: impl FnOnce(&mut super::store::Record)) {
        let _ = self.store.update(f);
    }

    // ------------------------------------------------------------ start

    /// Starts: back home if this computer is in an account, else the first-run screens.
    /// `claude` is what checking for Claude Code found.
    pub async fn start(self: &Arc<Self>, claude: Claude) {
        self.with(|i| i.running = true);
        let rec = self.store.read();
        self.load_server_info().await;
        if rec.linked == Some(true) && self.identity().is_some() {
            // "Connected" not closed yet: shown again, "Not me, disconnect" and the other phones with it.
            if let Some(j) = rec.joined {
                self.with(|i| i.join_screen_open = true);
                self.set(|s| {
                    s.joined = Some(j);
                    s.screen = "APD4".into();
                });
                return;
            }
            self.go_home().await;
            return;
        }
        self.set(|s| s.claude = claude.clone());
        if !claude.usable() {
            self.set(|s| s.screen = "APD0".into());
            return;
        }
        if rec.phone_later == Some(true) {
            self.set(|s| s.screen = "local".into());
            return;
        }
        self.go_step(rec.step.unwrap_or(1)).await;
    }

    /// "Use on this computer first" / "Not now": use CouchShip on this computer without a phone. Kept until
    /// a phone is connected; the device keys are made now so the core can run.
    pub async fn phone_later(self: &Arc<Self>) {
        self.stop_refresh();
        self.with(|i| i.offer_id = None);
        if self.identity().is_none()
            && let Ok(i) = self.store.create_identity()
        {
            self.with(|x| x.identity = Some(i.clone()));
            self.set(|s| s.self_id = Some(i.id.clone()));
        }
        self.save(|r| r.phone_later = Some(true));
        self.set(|s| {
            s.phone_later = true;
            s.screen = "local".into();
            s.code = None;
            s.code_error = None;
        });
    }

    /// "Connect phone" from the main window, the mini window, settings or the app menu: the phone steps.
    /// In an account with no phone left: straight to a new code, which any account can scan, so the
    /// old account is left first. Given up halfway, the computer is used without a phone, as after
    /// "Use on this computer first".
    pub async fn connect_phone(self: &Arc<Self>) {
        if self.without_phone() {
            return self.go_step(2).await;
        }
        // Read again: a phone may have signed in to the account meanwhile, and then it stays.
        self.refresh_devices().await;
        // The screen changes in the same step, so a second click finds nothing to do and the
        // loops of the old account end.
        let go = self.with(|i| {
            let go = i.state.no_phone() && i.state.screen == "home";
            if go {
                i.state.screen = "APD3".into();
                i.state.code = None;
                i.state.code_error = None;
                i.state.phone_later = true;
                i.state.version += 1;
            }
            go
        });
        if !go {
            return;
        }
        self.leave_account().await;
        self.save(|r| r.phone_later = Some(true));
        self.go_step(3).await;
    }

    /// This computer was put in an account (a phone scanned its code and it was done).
    pub fn in_account(&self) -> bool {
        self.store.read().linked == Some(true)
    }

    /// Used without a phone, not in an account (the daemon runs the core without the relay).
    pub fn without_phone(&self) -> bool {
        let r = self.store.read();
        r.phone_later == Some(true) && r.linked != Some(true)
    }

    /// Stops the background work.
    pub async fn stop(&self) {
        self.with(|i| {
            i.running = false;
            if let Some(r) = i.refresh.take() {
                r.abort();
            }
        });
        let tasks: Vec<_> =
            std::mem::take(&mut *self.tasks.lock().unwrap_or_else(|e| e.into_inner()));
        for t in tasks {
            t.abort();
        }
    }

    /// Reads the server's name, login methods and downloads.
    pub async fn load_server_info(&self) {
        let url = self.with(|i| i.state.server.url.clone());
        let info = server_config(&url).await;
        let default = self
            .opts
            .default_server
            .clone()
            .unwrap_or(DEFAULT_SERVER.into());
        self.set(|st| {
            st.server = ServerInfo {
                name: info
                    .as_ref()
                    .and_then(|v| s(v, "name"))
                    .unwrap_or(st.server.name.clone()),
                official: url == default,
                login_methods: info
                    .as_ref()
                    .and_then(|v| v["login_methods"].as_array().cloned())
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect(),
                downloads: info
                    .as_ref()
                    .map(|v| v["downloads"].clone())
                    .filter(|d| d.is_object())
                    .unwrap_or(json!({})),
                reachable: info.is_some(),
                min_mac: info
                    .as_ref()
                    .and_then(|v| v["min_app_version"]["mac"].as_str().map(String::from)),
                api_version: info.as_ref().and_then(|v| v["api_version"].as_u64()),
                url: url.clone(),
            }
        });
    }

    /// APD0 "check again".
    pub async fn recheck_claude(self: &Arc<Self>, claude: Claude) {
        self.set(|s| s.claude = claude.clone());
        if claude.usable() {
            self.go_step(self.store.read().step.unwrap_or(1)).await;
        }
    }

    /// APD1 "install": putting CouchShip into Claude Code is not part of this step; say so, go on.
    pub async fn install(self: &Arc<Self>) {
        self.set(|s| {
            s.install_note =
                Some("Installing is not part of this step: this only pairs, Claude Code's settings were not changed".into())
        });
        // Installed: ask whether to connect a phone now.
        self.go_step(4).await;
    }

    /// A first-run step.
    pub async fn go_step(self: &Arc<Self>, step: u8) {
        self.save(|r| r.step = Some(step));
        match step {
            1 => self.set(|s| s.screen = "APD1".into()),
            2 => {
                self.stop_refresh();
                self.set(|s| s.screen = "APD2".into());
            }
            4 => {
                self.stop_refresh();
                self.set(|s| s.screen = "APDA".into());
            }
            _ => {
                self.set(|s| {
                    s.screen = "APD3".into();
                    s.code_error = None;
                });
                if self.opts.loops {
                    // Asked in the background: a service that does not answer must not hold up
                    // the screens (seen 2026-11-22: about a minute of nothing on every start
                    // while api.couchship.com was down). The screen spins until the code or
                    // "Cannot reach the server" comes.
                    let me = self.clone();
                    self.spawn(async move { me.show_code().await });
                } else {
                    self.show_code().await;
                }
                self.start_refresh();
                let me = self.clone();
                self.spawn(async move { me.offer_loop().await });
            }
        }
    }

    // ------------------------------------------------------------ the code

    /// Makes a code (a new device identity the first time).
    pub async fn show_code(&self) {
        for _ in 0..2 {
            let id = match self.identity() {
                Some(i) => i,
                None => match self.store.create_identity() {
                    Ok(i) => {
                        self.with(|x| x.identity = Some(i.clone()));
                        self.set(|s| s.self_id = Some(i.id.clone()));
                        i
                    }
                    Err(_) => return self.set(|s| s.code_error = Some("keys".into())),
                },
            };
            let name = self.with(|i| i.state.computer_name.clone());
            let body = json!({ "pc_device_id": id.id, "sign_public_key": id.sign_pub, "agree_public_key": id.agree_pub, "label": name, "platform": "macos" });
            let r = match self
                .client()
                .request("POST", "/v1/pc-offers", Some(body), None)
                .await
            {
                Ok(r) => r,
                Err(_) => {
                    return self.set(|s| {
                        s.code = None;
                        s.code_error = Some("unreachable".into());
                        s.offline = true;
                    });
                }
            };
            if r.status == 409 {
                // This id cannot be used any more (it was removed): make a new one.
                let _ = self.store.forget_identity();
                self.with(|i| i.identity = None);
                continue;
            }
            if r.status != 201 {
                return self.set(|s| {
                    s.code = None;
                    s.code_error = Some(format!("http_{}", r.status));
                });
            }
            let offer = s(&r.body, "offer_id").unwrap_or_default();
            let expires = s(&r.body, "expires_at").unwrap_or_default();
            let server = self.with(|i| {
                i.offer_id = Some(offer.clone());
                i.state.server.url.clone()
            });
            let payload = pocketpane_protocol::pairing::encode_payload(
                &pocketpane_protocol::pairing::Payload {
                    server,
                    offer_id: offer,
                    pc_id: id.id.clone(),
                    name,
                    sign_pub: id.sign_pub.clone(),
                    agree_pub: id.agree_pub.clone(),
                    expires_at: parse_time(&expires)
                        .map(|ms| (ms / 1000) as u64)
                        .unwrap_or(0),
                },
            );
            let link = pocketpane_protocol::pairing::pair_link(&payload);
            let svg = super::qr::svg(&link).unwrap_or_default();
            return self.set(|s| {
                s.code = Some(Code {
                    link,
                    payload,
                    svg,
                    expires_at: expires,
                });
                s.code_error = None;
                s.offline = false;
            });
        }
    }

    fn start_refresh(self: &Arc<Self>) {
        self.stop_refresh();
        if !self.opts.loops {
            return;
        }
        let me = self.clone();
        let h = tokio::spawn(async move {
            loop {
                tokio::time::sleep(CODE_REFRESH).await;
                if me.screen() == "APD3" {
                    me.show_code().await;
                }
            }
        });
        self.with(|i| i.refresh = Some(h));
    }

    fn stop_refresh(&self) {
        self.with(|i| {
            if let Some(r) = i.refresh.take() {
                r.abort();
            }
        });
    }

    /// Looks once whether the code was scanned; then "connected" (APD4). True when connected.
    pub async fn poll_offer_once(&self, wait: Option<u64>) -> bool {
        let wait = wait.unwrap_or(self.opts.poll_wait_sec);
        let (Some(offer), Some(id)) = self.with(|i| (i.offer_id.clone(), i.identity.clone()))
        else {
            return false;
        };
        if self.screen() != "APD3" {
            return false;
        }
        let Ok(r) = self
            .client()
            .request(
                "GET",
                &format!("/v1/pc-offers/{offer}?wait={wait}"),
                None,
                Some(&id),
            )
            .await
        else {
            return false;
        };
        self.note_backoff(&r);
        if r.status != 200
            || self.with(|i| i.offer_id.as_ref() != Some(&offer))
            || self.screen() != "APD3"
        {
            return false;
        }
        if r.body["status"] != "claimed" {
            return false;
        }
        let c = &r.body["claimed"];
        self.stop_refresh();
        let email = s(c, "account_email");
        if let (Some(id), Some(sk), Some(ak)) = (
            s(c, "phone_device_id"),
            s(c, "phone_sign_public_key"),
            s(c, "phone_agree_public_key"),
        ) {
            self.remember_phone(&id, &sk, &ak, &s(c, "phone_label").unwrap_or_default());
        }
        let others = c["other_phones"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|mut p| {
                p["checked"] = json!(true);
                p
            })
            .collect();
        let joined = Joined {
            email: email.clone(),
            phone_label: s(c, "phone_label").unwrap_or_default(),
            others,
        };
        self.with(|i| i.join_screen_open = true);
        self.save(|rec| {
            rec.linked = Some(true);
            rec.phone_later = None;
            rec.account_email = email.clone();
            rec.joined = Some(joined.clone());
        });
        // Last: the daemon starts the core over for the phone as soon as it sees this screen.
        self.set(|st| {
            st.phone_later = false;
            st.screen = "APD4".into();
            st.code = None;
            st.account_email = email;
            st.joined = Some(joined);
        });
        true
    }

    async fn offer_loop(self: Arc<Self>) {
        while self.with(|i| i.running) && self.screen() == "APD3" {
            let asked = std::time::Instant::now();
            if self.poll_offer_once(None).await {
                return;
            }
            self.wait_backoff().await;
            if self.opts.poll_wait_sec == 0 {
                tokio::time::sleep(Duration::from_millis(500)).await;
            } else if asked.elapsed() < Duration::from_secs(1) {
                // No code yet (the service could not be reached) or an answer came back at once:
                // wait instead of asking again in a loop that never yields (seen 2026-11-22: the
                // core spun at 100% and the app froze on APD3 while api.couchship.com was down).
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }

    /// The pause a 429 asked for, if the last long poll got one (tests).
    pub fn backoff(&self) -> Option<Duration> {
        self.with(|i| i.backoff)
    }

    fn note_backoff(&self, r: &ApiResult) {
        let d = super::account::retry_after(r.status, r.retry_after.as_deref());
        self.with(|i| i.backoff = d);
    }

    /// Waits out a 429's `Retry-After` instead of asking again at once.
    async fn wait_backoff(&self) {
        if let Some(d) = self.with(|i| i.backoff.take()) {
            tokio::time::sleep(d).await;
        }
    }

    /// APD4: tick or untick another phone.
    pub fn toggle_other(&self, phone_id: &str, checked: bool) {
        self.set(|st| {
            if let Some(j) = &mut st.joined {
                for p in &mut j.others {
                    if p["phone_device_id"] == phone_id {
                        p["checked"] = json!(checked);
                    }
                }
            }
        });
        // Unticked stays unticked when the core starts over.
        let joined = self.with(|i| i.state.joined.clone());
        self.save(|r| r.joined = joined);
    }

    /// APD4 "done": ticked phones are allowed (signed), unticked ones denied; then home. The app
    /// sends it again when the core was starting over, so a second one does nothing.
    pub async fn finish_join(self: &Arc<Self>) {
        if self.screen() != "APD4" {
            return;
        }
        let others = self.with(|i| {
            i.state
                .joined
                .as_ref()
                .map(|j| j.others.clone())
                .unwrap_or_default()
        });
        for p in others {
            let mut v = p.clone();
            v["origin"] = json!("pc_join");
            v["requested_at"] = json!("");
            let Ok(req) = serde_json::from_value::<AccessRequest>(v) else {
                continue;
            };
            if p["checked"] == true {
                let _ = self.allow_request(&req).await;
            } else {
                let _ = self.deny_request(&req).await;
            }
        }
        self.with(|i| i.join_screen_open = false);
        self.save(|r| r.joined = None);
        self.set(|s| s.joined = None);
        self.go_home().await;
    }

    /// APD4 "not me, disconnect" (sent again as "done" is).
    pub async fn not_me(self: &Arc<Self>) {
        if self.screen() != "APD4" {
            return;
        }
        self.leave_account().await;
        self.go_step(3).await;
    }

    // ------------------------------------------------------------ in an account

    async fn go_home(self: &Arc<Self>) {
        self.set(|s| s.screen = "home".into());
        let me = self.clone();
        self.spawn(async move { me.queue_loop().await });
        let me = self.clone();
        self.spawn(async move {
            me.refresh_devices().await;
            me.notice_loop().await;
        });
        // Without background loops (tests) the devices are read once here, as the Node version does.
        if !self.opts.loops {
            self.refresh_devices().await;
        }
    }

    fn spawn(&self, f: impl std::future::Future<Output = ()> + Send + 'static) {
        if !self.with(|i| i.running) || !self.opts.loops {
            return;
        }
        let h = tokio::spawn(f);
        self.tasks.lock().unwrap_or_else(|e| e.into_inner()).push(h);
    }

    fn linked(&self) -> bool {
        in_account_screen(&self.screen())
    }

    /// The server has `POST /v1/push/event` (api_version 2 or later). A server that has not said
    /// its version yet is tried.
    pub fn push_event_supported(&self) -> bool {
        self.state().server.api_version.is_none_or(|v| v >= 2)
    }

    /// A device-signed request of the contacts runtime (crate::people, `/v1/people/…`,
    /// `/v1/me/profile`, `/v1/server-config`), only while this computer is in an account.
    pub async fn people_request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<ApiResult, String> {
        if !self.linked() {
            return Err("not linked".into());
        }
        self.signed(method, path, body).await
    }

    /// A file of the clone's for a web visitor, as it is (`POST /v1/web/threads/{id}/files`).
    pub async fn people_upload(
        &self,
        path: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Result<ApiResult, String> {
        if !self.linked() {
            return Err("not linked".into());
        }
        let id = self.identity().ok_or("no identity")?;
        let r = self.client().upload(path, name, bytes, &id).await?;
        Ok(self.answered("POST", r))
    }

    /// Asks the account service for a push (`POST /v1/push/event`, BE-30/31), e.g. `{ "kind":
    /// "quota_low", "quota": "5h", "resets_at": "…" }`. Returns the status; a server without the
    /// endpoint (api_version below 2) answers 404 and the computer only tells locally.
    pub async fn push_event(&self, body: Value) -> Result<u16, String> {
        if !self.push_event_supported() {
            return Err("the server's api_version is below 2: no push events".into());
        }
        if !self.linked() {
            return Err("not linked".into());
        }
        self.signed("POST", "/v1/push/event", Some(body))
            .await
            .map(|r| r.status)
    }

    /// One sealed part of a file the phone sent (`GET /v1/blobs/{blob}/{index}`): `Ok(None)` when
    /// the service has no such part.
    pub async fn blob_part(&self, blob_id: &str, index: u32) -> Result<Option<Vec<u8>>, String> {
        use base64::Engine as _;
        if !self.linked() {
            return Err("not linked".into());
        }
        let r = self
            .signed("GET", &format!("/v1/blobs/{blob_id}/{index}"), None)
            .await?;
        match r.status {
            200 => base64::engine::general_purpose::STANDARD
                .decode(r.body["data"].as_str().unwrap_or(""))
                .map(Some)
                .map_err(|_| "the part is not base64".into()),
            404 => Ok(None),
            s => Err(format!("the account service answered {s}")),
        }
    }

    /// One sealed part of a file this computer sends a phone (`PUT /v1/blobs/{blob}/{index}`, a
    /// picture opened full screen). The service's status.
    pub async fn blob_put(&self, blob_id: &str, index: u32, sealed: &[u8]) -> Result<u16, String> {
        use base64::Engine as _;
        if !self.linked() {
            return Err("not linked".into());
        }
        let body =
            serde_json::json!({ "data": base64::engine::general_purpose::STANDARD.encode(sealed) });
        self.signed("PUT", &format!("/v1/blobs/{blob_id}/{index}"), Some(body))
            .await
            .map(|r| r.status)
    }

    /// Done with a file the phone sent (`DELETE /v1/blobs/{blob}`).
    pub async fn blob_delete(&self, blob_id: &str) -> Result<u16, String> {
        if !self.linked() {
            return Err("not linked".into());
        }
        self.signed("DELETE", &format!("/v1/blobs/{blob_id}"), None)
            .await
            .map(|r| r.status)
    }

    /// "Things need you" (`POST /v1/push/notify`, `count` 1 to 99).
    pub async fn push_notify(&self, count: u8) -> Result<u16, String> {
        if !self.linked() {
            return Err("not linked".into());
        }
        self.signed(
            "POST",
            "/v1/push/notify",
            Some(serde_json::json!({ "count": count })),
        )
        .await
        .map(|r| r.status)
    }

    /// The Dynamic Island summary (`POST /v1/push/live-activity`, BE-68). Returns the status; a
    /// server without it answers 404.
    pub async fn push_live_activity(&self, body: Value) -> Result<u16, String> {
        if !self.linked() {
            return Err("not linked".into());
        }
        self.signed("POST", "/v1/push/live-activity", Some(body))
            .await
            .map(|r| r.status)
    }

    /// A device-signed request. 403 `forbidden`: this computer was removed from the account (APDM6).
    async fn signed(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<ApiResult, String> {
        let id = self.identity().ok_or("no identity")?;
        let r = self.client().request(method, path, body, Some(&id)).await?;
        Ok(self.answered(method, r))
    }

    /// What an answer to this device says of the device itself.
    fn answered(&self, method: &str, r: ApiResult) -> ApiResult {
        if self.with(|i| i.state.offline) {
            self.set(|s| s.offline = false);
        }
        self.note_disabled(&r);
        // Only a server that says this device was removed: then a move is looked for first (`refused`).
        if method != "PATCH" && says_removed(&r) {
            self.refused();
        }
        r
    }

    /// The server says this device is no longer in the account. With my identity kept, it may be
    /// a move (architecture-identity 8.1): the relay's renewal asks and follows
    /// ([`Pairing::relay_credentials`]); nothing is thrown away here. Without, removed as before.
    fn refused(&self) {
        if self.store.read().me.is_none() {
            self.removed_from_account();
        } else {
            // Asked at once by the daemon (`take_refused`), not only when the relay is refused
            self.with(|i| i.refused = true);
        }
    }

    /// A refusal is waiting to be looked into (the daemon's loop then calls [`Pairing::look_into_refusal`]).
    pub fn take_refused(&self) -> bool {
        self.with(|i| std::mem::take(&mut i.refused))
    }

    /// Follow a move behind a refusal, wait for one, or be removed as before.
    pub async fn look_into_refusal(&self) {
        self.after_refusal(true).await;
    }

    /// My server not reached at all: after FOLLOW_DOWN of that, ask the directory whether the
    /// person moved (architecture-identity 8.1: the old server is gone).
    async fn not_reached(&self) {
        let since = self.with(|i| *i.down_since.get_or_insert(now_ms()));
        let down = self
            .with(|i| i.follow.down_ms)
            .filter(|_| self.opts.allow_http);
        if now_ms() - since >= down.unwrap_or(FOLLOW_DOWN) {
            self.after_refusal(false).await;
        }
    }

    /// Asked now and then by the daemon (the relay's credentials last a day, so renewing them
    /// does not find out soon enough that the server is gone): is my server there at all?
    pub async fn probe_home(&self) {
        if self.store.read().me.is_none() || self.identity().is_none() || self.followed() {
            return;
        }
        match self
            .client()
            .request("GET", "/v1/server-config", None, None)
            .await
        {
            Ok(_) => self.with(|i| i.down_since = None),
            Err(_) => return self.not_reached().await,
        }
        // Once an hour: my identity as my server has it now, kept when it goes on from what is
        // kept here with no reset (a key changed while this computer ran is followed later too)
        let due = self.with(|i| {
            let due = i.identity_checked.is_none_or(|t| now_ms() - t >= 3_600_000);
            if due {
                i.identity_checked = Some(now_ms());
            }
            due
        });
        if !due {
            return;
        }
        let Ok(r) = self.signed("GET", "/v1/people/identity", None).await else {
            return;
        };
        if r.status != 200 {
            return;
        }
        if let Some(kept) = self.store.read().me
            && super::follow::goes_on(&kept, &r.body["identity"])
        {
            self.remember_identity(&r.body["identity"]);
        }
    }

    /// 403 `account_disabled` (APDB1): the account was disabled, nothing is thrown away. Any
    /// answer that went through clears it again.
    fn note_disabled(&self, r: &ApiResult) -> bool {
        let disabled = r.status == 403 && r.body["error"]["code"] == "account_disabled";
        let ok = (200..300).contains(&r.status);
        if (disabled || ok) && self.with(|i| i.state.account_disabled) != disabled {
            if disabled {
                eprintln!("pairing: the account was disabled by an admin; keeps retrying");
            } else {
                eprintln!("pairing: the account works again");
            }
            self.set(|s| s.account_disabled = disabled);
        }
        disabled
    }

    fn removed_from_account(&self) {
        if self.screen() == "APDM6" {
            return;
        }
        let _ = self.store.forget_identity();
        self.with(|i| {
            i.identity = None;
            i.queue.clear();
            i.notices.clear();
            i.pc_nonces.clear();
            i.queue_version = None;
        });
        self.set(|s| {
            s.screen = "APDM6".into();
            s.self_id = None;
            s.ask = None;
            s.notice = None;
            s.waiting_count = 0;
            s.devices.clear();
            s.account_email = None;
            s.account_disabled = false;
        });
    }

    /// One round of the queue (the client's rules): `pc_join` waits for the "connected" screen
    /// while it is open; with the switch on, `phone_join` and `reopen` queue up first come first
    /// asked; with it off only `phone_join` is allowed without asking, `reopen` still queues for
    /// APN3 and the check digits. With `since` (the last `version`) the server
    /// holds the answer until something changed. Returns how many still wait; -1 when the server
    /// answered otherwise than 200.
    pub async fn poll_queue_once(&self, wait: Option<u64>, since: Option<String>) -> i64 {
        let wait = wait.unwrap_or(self.opts.poll_wait_sec);
        if self.identity().is_none() || !self.linked() {
            return 0;
        }
        let mut q = format!("/v1/access-requests?wait={wait}");
        if let Some(s) = since {
            q.push_str(&format!("&since={s}"));
        }
        let Ok(r) = self.signed("GET", &q, None).await else {
            return -1;
        };
        self.note_backoff(&r);
        if r.status != 200 {
            self.with(|i| i.queue_version = None);
            return -1;
        }
        let version = r.body["version"].as_str().map(String::from);
        let require_approval = self.local_requires_approval();
        if r.body["require_approval"]
            .as_bool()
            .is_some_and(|b| b != require_approval)
        {
            eprintln!(
                "pairing: the service's approval switch differs from this computer's; this computer's holds"
            );
        }
        let mut pending: Vec<AccessRequest> = r.body["requests"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|v| serde_json::from_value(v).ok())
            .collect();
        pending.sort_by(by_requested_at);
        let join_open = self.with(|i| {
            i.queue_version = version;
            i.join_screen_open
        });
        let mut queue = vec![];
        for req in &pending {
            if req.origin == "pc_join" {
                if !join_open {
                    queue.push(req.clone());
                }
            } else if require_approval || req.origin == "reopen" {
                queue.push(req.clone());
            } else {
                let _ = self.allow_request(req).await;
            }
        }
        let live: std::collections::HashSet<String> =
            pending.iter().map(|x| x.request_id.clone()).collect();
        let stale = self.with(|i| {
            i.queue = queue;
            i.pc_nonces.keys().any(|k| !live.contains(k))
        });
        if stale {
            let next: BTreeMap<String, String> = self.with(|i| {
                i.pc_nonces
                    .iter()
                    .filter(|(k, _)| live.contains(*k))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            });
            self.save_pc_nonces(next);
        }
        self.set(|s| s.require_approval = require_approval);
        self.publish_ask();
        self.prepare_check().await;
        let auto = if require_approval {
            0
        } else {
            pending.iter().filter(|x| x.origin == "phone_join").count()
        };
        (pending.len() - auto) as i64
    }

    fn publish_ask(&self) {
        self.with(|i| {
            let mut q = i.queue.clone();
            if let Some(f) = i.focus.clone() {
                match q.iter().position(|x| x.request_id == f) {
                    Some(k) => {
                        let x = q.remove(k);
                        q.insert(0, x);
                    }
                    None => i.focus = None,
                }
            }
            let ask = q.first().filter(|_| i.identity.is_some()).map(|head| {
                let mut v = serde_json::to_value(head).expect("json");
                v["check"] =
                    serde_json::to_value(check_for(head, i.identity.as_ref(), &i.pc_nonces))
                        .expect("json");
                v
            });
            i.state.ask = ask;
            i.state.waiting_count = q.len();
            i.state.version += 1;
        });
    }

    fn save_pc_nonces(&self, next: BTreeMap<String, String>) {
        self.with(|i| i.pc_nonces = next.clone());
        self.save(|r| r.pc_nonces = Some(next));
    }

    /// Check digits, step 2: the request asked has the phone's lock value and no computer nonce
    /// yet: make one, keep it here first, then send it (the same one again after a failure).
    async fn prepare_check(&self) {
        let Some(ask) = self.with(|i| i.state.ask.clone()) else {
            return;
        };
        let Ok(req) = serde_json::from_value::<AccessRequest>(ask) else {
            return;
        };
        if self.identity().is_none()
            || !needs_check(&req)
            || req.phone_commit.is_none()
            || req.pc_nonce.is_some()
        {
            return;
        }
        let nc = match self.with(|i| i.pc_nonces.get(&req.request_id).cloned()) {
            Some(n) => n,
            None => {
                let Ok(n) = new_nonce() else { return };
                let mut next = self.with(|i| i.pc_nonces.clone());
                next.insert(req.request_id.clone(), n.clone());
                self.save_pc_nonces(next);
                n
            }
        };
        let path = format!("/v1/access-requests/{}/pc-nonce", req.request_id);
        if let Ok(r) = self
            .signed("POST", &path, Some(json!({ "pc_nonce": nc })))
            .await
            && r.status == 200
        {
            self.with(|i| {
                for x in &mut i.queue {
                    if x.request_id == req.request_id {
                        x.pc_nonce = Some(nc.clone());
                    }
                }
            });
            self.publish_ask();
        }
    }

    async fn queue_loop(self: Arc<Self>) {
        while self.with(|i| i.running) && self.screen() == "home" {
            let since = self.with(|i| i.queue_version.clone());
            let left = self.poll_queue_once(None, since).await;
            self.wait_backoff().await;
            let has_version = self.with(|i| i.queue_version.is_some());
            if left < 0 || (left > 0 && !has_version) {
                tokio::time::sleep(Duration::from_secs(5)).await;
            } else if self.opts.poll_wait_sec == 0 {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }

    async fn allow_request(&self, req: &AccessRequest) -> Result<ApiResult, String> {
        let id = self.identity().ok_or("no identity")?;
        let sig = sign(
            &id.sign_priv,
            &pc_allow_message(
                &req.request_id,
                &id.id,
                &req.phone_device_id,
                &req.phone_sign_public_key,
                &req.phone_agree_public_key,
            ),
        );
        let r = self
            .signed(
                "POST",
                &format!("/v1/access-requests/{}/allow", req.request_id),
                Some(json!({ "signature": sig })),
            )
            .await?;
        // 409: already allowed. Either way the phone may use this computer with these keys.
        if (r.status == 200 || r.status == 409) && !req.phone_agree_public_key.is_empty() {
            self.remember_phone(
                &req.phone_device_id,
                &req.phone_sign_public_key,
                &req.phone_agree_public_key,
                &req.phone_label,
            );
        }
        Ok(r)
    }

    fn remember_phone(&self, id: &str, sign_pub: &str, agree_pub: &str, label: &str) {
        let k = PhoneKeys {
            sign_pub: sign_pub.into(),
            agree_pub: agree_pub.into(),
            label: label.into(),
        };
        self.save(|r| {
            r.phones
                .get_or_insert_with(BTreeMap::new)
                .insert(id.into(), k);
        });
    }

    fn forget_phone(&self, id: &str) {
        self.save(|r| {
            if let Some(p) = &mut r.phones {
                p.remove(id);
            }
        });
    }

    /// The phones that may use this computer (C9), with their keys: id → keys.
    pub fn phones(&self) -> BTreeMap<String, PhoneKeys> {
        if self.identity().is_none() {
            return BTreeMap::new();
        }
        self.store.read().phones.unwrap_or_default()
    }

    /// Relay credentials for this computer: a challenge, signed `pp-challenge-v1`, exchanged at
    /// `POST /v1/devices/{id}/token`; and the relay's address from the server's config. `Err` names
    /// the status when refused (403: removed).
    pub async fn relay_credentials(&self) -> Result<Value, String> {
        let id = self.identity().ok_or("no identity")?;
        let client = self.client();
        let c = match client
            .request(
                "POST",
                &format!("/v1/devices/{}/challenge", id.id),
                None,
                None,
            )
            .await
        {
            Ok(c) => c,
            Err(e) => {
                self.not_reached().await;
                return Err(e);
            }
        };
        self.with(|i| i.down_since = None);
        if c.status != 200 {
            // A device removed (or moved away from) is refused its challenge already
            if c.status == 403 && !self.note_disabled(&c) {
                self.after_refusal(true).await;
                return Err(format!("challenge {}", c.status));
            }
            self.note_disabled(&c);
            return Err(format!("challenge {}", c.status));
        }
        let nonce = s(&c.body, "nonce").unwrap_or_default();
        let sig = sign(
            &id.sign_priv,
            &pocketpane_crypto::pairing::challenge_message(&id.id, &nonce),
        );
        let t = client
            .request(
                "POST",
                &format!("/v1/devices/{}/token", id.id),
                Some(json!({ "nonce": nonce, "signature": sig })),
                None,
            )
            .await?;
        // A disabled account (APDB1) keeps everything; any other 403 is this device removed.
        let disabled = self.note_disabled(&t);
        if t.status != 200 {
            if t.status == 403 && !disabled {
                self.after_refusal(true).await;
            }
            return Err(format!(
                "token {} {}",
                t.status,
                t.body["error"]["code"].as_str().unwrap_or("")
            ));
        }
        if self.store.read().follow_since.is_some() {
            self.save(|r| r.follow_since = None);
        }
        let relay = server_config(client.base())
            .await
            .and_then(|v| s(&v, "relay_url"));
        Ok(json!({
            "username": t.body["mqtt_username"],
            "password": t.body["mqtt_password"],
            "expiresAt": t.body["expires_at"],
            "refreshAfter": t.body["refresh_after"],
            "relayUrl": relay,
        }))
    }

    async fn deny_request(&self, req: &AccessRequest) -> Result<ApiResult, String> {
        self.signed(
            "POST",
            &format!("/v1/access-requests/{}/deny", req.request_id),
            Some(json!({})),
        )
        .await
    }

    /// APN3 "allow" / "don't allow" for the request asked, then the next one.
    pub async fn decide(self: &Arc<Self>, allow: bool) -> u16 {
        let Some(ask) = self.with(|i| i.state.ask.clone()) else {
            return 404;
        };
        let Ok(req) = serde_json::from_value::<AccessRequest>(ask) else {
            return 404;
        };
        // "Allow" only once the six check digits are on screen, whoever asks: the UI socket is
        // reachable by any program of this user, not just the button.
        if allow && needs_check(&req) {
            let ready =
                self.with(|i| check_for(&req, i.identity.as_ref(), &i.pc_nonces).state == "ready");
            if !ready {
                return 412;
            }
        }
        let r = if allow {
            self.allow_request(&req).await
        } else {
            self.deny_request(&req).await
        };
        let status = r.map(|r| r.status).unwrap_or(0);
        if leaves_queue(status) {
            let had = self.with(|i| {
                i.queue.retain(|x| x.request_id != req.request_id);
                if i.focus.as_deref() == Some(&req.request_id) {
                    i.focus = None;
                }
                i.pc_nonces.contains_key(&req.request_id)
            });
            if had {
                let mut next = self.with(|i| i.pc_nonces.clone());
                next.remove(&req.request_id);
                self.save_pc_nonces(next);
            }
            self.publish_ask();
            self.prepare_check().await;
            self.refresh_devices().await;
        }
        status
    }

    /// The switch "new phones need my OK". Off: what waits is allowed (S12).
    pub async fn set_require_approval(&self, on: bool) -> u16 {
        let Some(id) = self.identity() else {
            return 409;
        };
        // Turning it on holds here at once, even if the service can't be told.
        if on {
            self.save(|r| r.require_approval = None);
            self.set(|s| s.require_approval = true);
        }
        let Ok(r) = self
            .signed(
                "PATCH",
                &format!("/v1/devices/{}", id.id),
                Some(json!({ "require_approval": on })),
            )
            .await
        else {
            return 0;
        };
        if r.status != 200 {
            return r.status;
        }
        self.save(|r| r.require_approval = if on { None } else { Some(false) });
        self.set(|s| s.require_approval = on);
        self.poll_queue_once(Some(0), None).await;
        self.refresh_devices().await;
        200
    }

    /// APDM2 "let it use this computer": a waiting request is asked first (with check digits);
    /// otherwise a new request is made (`reopen`) and asked on APN3 with check digits like a new
    /// phone; it is signed only when the person clicks "allow" (S17; it used to be
    /// allowed at once). Until the phone opens the app APN3 says so. Returns the status and whether
    /// it was asked.
    pub async fn allow_phone(&self, phone_id: &str) -> (u16, bool) {
        self.poll_queue_once(Some(0), None).await;
        let waiting = self.with(|i| {
            i.queue
                .iter()
                .find(|x| x.phone_device_id == phone_id)
                .map(|x| x.request_id.clone())
        });
        if let Some(w) = waiting {
            self.with(|i| i.focus = Some(w));
            self.publish_ask();
            self.prepare_check().await;
            return (200, true);
        }
        let Ok(c) = self
            .signed(
                "POST",
                "/v1/access-requests",
                Some(json!({ "phone_device_id": phone_id })),
            )
            .await
        else {
            return (0, false);
        };
        if c.status != 201 && c.status != 200 {
            return (c.status, false);
        }
        let v = if c.body["request"].is_object() {
            c.body["request"].clone()
        } else {
            c.body.clone()
        };
        let Ok(mut req) = serde_json::from_value::<AccessRequest>(v) else {
            return (0, false);
        };
        if req.origin == "reopen" {
            self.poll_queue_once(Some(0), None).await;
            let id = req.request_id.clone();
            self.with(|i| {
                if !i.queue.iter().any(|x| x.request_id == id) {
                    i.queue.push(req.clone());
                }
                i.focus = Some(id);
            });
            self.publish_ask();
            self.prepare_check().await;
            return (200, true);
        }
        if req.phone_sign_public_key.is_empty()
            && let Ok(list) = self.signed("GET", "/v1/access-requests?wait=0", None).await
            && let Some(found) = list.body["requests"]
                .as_array()
                .and_then(|a| {
                    a.iter()
                        .find(|x| x["request_id"] == req.request_id.as_str())
                })
                .and_then(|x| serde_json::from_value(x.clone()).ok())
        {
            req = found;
        }
        let r = self
            .allow_request(&req)
            .await
            .map(|r| r.status)
            .unwrap_or(0);
        self.refresh_devices().await;
        (r, false)
    }

    // ------------------------------------------------------------ login notices

    /// One round of login notices. A computer with the switch on shows none (APN3 already says
    /// who logged in how); the cursor moves on either way.
    pub async fn poll_notices_once(&self, wait: Option<u64>) {
        let wait = wait.unwrap_or(self.opts.poll_wait_sec);
        if self.identity().is_none() || !self.linked() {
            return;
        }
        let mut q = format!("/v1/notices?wait={wait}");
        if let Some(c) = self.store.read().notice_cursor {
            q.push_str(&format!("&after={c}"));
        }
        let Ok(r) = self.signed("GET", &q, None).await else {
            return;
        };
        self.note_backoff(&r);
        if r.status != 200 {
            return;
        }
        if let Some(n) = s(&r.body, "next") {
            self.save(|rec| rec.notice_cursor = Some(n));
        }
        if self.with(|i| i.state.require_approval) {
            self.refresh_devices().await;
            return;
        }
        let fresh: Vec<Value> = r.body["notices"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|n| n["kind"] == "login")
            .collect();
        if !fresh.is_empty() {
            self.with(|i| {
                i.notices.extend(fresh);
                if i.state.notice.is_none() {
                    i.state.notice = i.notices.first().cloned();
                    i.state.version += 1;
                }
            });
            self.refresh_devices().await;
        }
    }

    async fn notice_loop(self: Arc<Self>) {
        while self.with(|i| i.running) && self.screen() == "home" {
            self.poll_notices_once(None).await;
            self.wait_backoff().await;
            if self.opts.poll_wait_sec == 0 {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }

    /// Login notice "got it".
    pub fn dismiss_notice(&self) {
        self.with(|i| {
            if !i.notices.is_empty() {
                i.notices.remove(0);
            }
            i.state.notice = i.notices.first().cloned();
            i.state.version += 1;
        });
    }

    /// Login notice "not me, remove".
    pub async fn remove_from_notice(&self) -> u16 {
        let Some(n) = self.with(|i| i.state.notice.clone()) else {
            return 404;
        };
        let phone = s(&n, "phone_device_id").unwrap_or_default();
        let r = self.remove_device(&phone).await;
        self.with(|i| {
            i.notices.retain(|x| x["phone_device_id"] != phone.as_str());
            i.state.notice = i.notices.first().cloned();
            i.state.version += 1;
        });
        r
    }

    // ------------------------------------------------------------ settings › devices

    /// Reads the devices (and the switch, and this computer's name).
    pub async fn refresh_devices(&self) {
        let Some(id) = self.identity() else { return };
        if !self.linked() {
            return;
        }
        let Ok(r) = self.signed("GET", "/v1/devices", None).await else {
            return;
        };
        if r.status != 200 {
            return;
        }
        let devices = r.body["devices"].as_array().cloned().unwrap_or_default();
        let me = devices.iter().find(|d| d["id"] == id.id.as_str()).cloned();
        if me.as_ref().is_some_and(|m| m["status"] == "revoked") {
            return self.refused();
        }
        // Phones removed, or no longer allowed here, are not served any more.
        let gone: Vec<String> = devices
            .iter()
            .filter(|d| {
                d["kind"] == "phone"
                    && (d["status"] == "revoked"
                        || d["access"] == "denied"
                        || d["access"] == "none")
            })
            .filter_map(|d| s(d, "id"))
            .collect();
        for g in gone {
            self.forget_phone(&g);
        }
        self.set(|st| {
            st.devices = devices.clone();
            // The service's `require_approval` is not taken: this computer's switch holds.
            if let Some(l) = me.as_ref().and_then(|m| m["label"].as_str()) {
                st.computer_name = l.into();
            }
        });
    }

    /// Renames a device.
    pub async fn rename_device(&self, id: &str, label: &str) -> u16 {
        let r = self
            .signed(
                "PATCH",
                &format!("/v1/devices/{id}"),
                Some(json!({ "label": label })),
            )
            .await
            .map(|r| r.status)
            .unwrap_or(0);
        if r == 200 && self.identity().is_some_and(|i| i.id == id) {
            self.save(|rec| rec.name = Some(label.into()));
            self.set(|s| s.computer_name = label.into());
        }
        self.refresh_devices().await;
        r
    }

    /// Removes a device from the account.
    pub async fn remove_device(&self, id: &str) -> u16 {
        let r = self
            .signed("DELETE", &format!("/v1/devices/{id}"), None)
            .await
            .map(|r| r.status)
            .unwrap_or(0);
        if r == 204 || r == 200 || r == 404 {
            self.forget_phone(id);
        }
        self.with(|i| i.queue.retain(|x| x.phone_device_id != id));
        self.publish_ask();
        self.refresh_devices().await;
        r
    }

    /// APD3a: rename before joining (a new code); after, on the server.
    pub async fn rename_computer(&self, name: &str) {
        let label: String = name.trim().chars().take(40).collect();
        if label.is_empty() {
            return;
        }
        self.save(|r| r.name = Some(label.clone()));
        self.set(|s| s.computer_name = label.clone());
        if self.screen() == "APD3" {
            self.show_code().await;
        } else if let Some(id) = self.identity()
            && self.linked()
        {
            self.rename_device(&id.id, &label).await;
        }
    }

    /// APDM4: leave the account, back to the code.
    pub async fn disconnect(self: &Arc<Self>) {
        self.leave_account().await;
        self.go_step(3).await;
    }

    /// Uninstall: this computer out of the account — the server must say so (removed, or already
    /// gone) — then its keys. Not in an account: nothing to do.
    pub async fn leave_for_uninstall(&self) -> Result<(), String> {
        let Some(id) = self.identity() else {
            let _ = self.store.forget_identity();
            return Ok(());
        };
        let r = self
            .client()
            .request("DELETE", &format!("/v1/devices/{}", id.id), None, Some(&id))
            .await
            .map_err(|_| "server".to_string())?;
        if !(r.status == 200
            || r.status == 204
            || r.status == 404
            || r.status == 401
            || r.status == 403)
        {
            return Err(format!("server {}", r.status));
        }
        self.store
            .forget_identity()
            .map_err(|e| format!("keys: {e}"))?;
        self.with(|i| i.identity = None);
        Ok(())
    }

    async fn leave_account(&self) {
        if let Some(id) = self.identity() {
            let _ = self
                .client()
                .request("DELETE", &format!("/v1/devices/{}", id.id), None, Some(&id))
                .await;
        }
        let _ = self.store.forget_identity();
        self.with(|i| {
            i.identity = None;
            i.offer_id = None;
            i.join_screen_open = false;
            i.queue.clear();
            i.notices.clear();
            i.focus = None;
            i.pc_nonces.clear();
            i.queue_version = None;
        });
        self.set(|s| {
            s.self_id = None;
            s.joined = None;
            s.ask = None;
            s.notice = None;
            s.waiting_count = 0;
            s.devices.clear();
            s.account_email = None;
            s.require_approval = true;
        });
        self.save(|r| r.require_approval = None);
    }

    /// APD3b: is this a CouchShip server? `(ok, url, name, login methods)`.
    pub async fn check_server(&self, raw: &str) -> Value {
        let Some(url) = normalize_server(raw, self.opts.allow_http) else {
            return json!({ "ok": false });
        };
        match server_config(&url).await {
            None => json!({ "ok": false, "url": url }),
            Some(info) => {
                json!({ "ok": true, "url": url, "name": info["name"], "loginMethods": info["login_methods"].as_array().cloned().unwrap_or_default() })
            }
        }
    }

    /// APD3b / APDM5: move to another server: leave the account, a new identity, a new code there.
    pub async fn use_server(self: &Arc<Self>, raw: &str) -> bool {
        let check = self.check_server(raw).await;
        let (true, Some(url)) = (check["ok"] == true, check["url"].as_str().map(String::from))
        else {
            return false;
        };
        if self.linked() {
            self.leave_account().await;
        } else {
            let _ = self.store.forget_identity();
            self.with(|i| i.identity = None);
            self.set(|s| s.self_id = None);
        }
        self.save(|r| r.server = Some(url.clone()));
        self.with(|i| i.client = AccountClient::new(&url, self.opts.extra_headers.clone()));
        self.set(|s| s.server.url = url.clone());
        self.load_server_info().await;
        self.go_step(3).await;
        true
    }

    /// APDM6 "connect a phone again".
    pub async fn relink(self: &Arc<Self>) {
        self.go_step(3).await;
    }
}

/// Runs `claude --version` (found, and its version).
pub async fn check_claude(claude: &std::path::Path) -> Claude {
    let out = tokio::time::timeout(
        Duration::from_secs(5),
        crate::apart::command(claude).arg("--version").output(),
    )
    .await;
    match out {
        Ok(Ok(o)) if o.status.success() => {
            let t = String::from_utf8_lossy(&o.stdout).to_string();
            let v = t
                .split(|c: char| !(c.is_ascii_digit() || c == '.'))
                .find(|w| w.matches('.').count() == 2 && !w.starts_with('.'));
            Claude {
                found: true,
                version: v.map(String::from),
            }
        }
        _ => Claude {
            found: false,
            version: None,
        },
    }
}

/// In an account: home, or "Connected" not closed yet. The phone that scanned can use this computer
/// from then on, without anyone clicking "Done".
pub fn in_account_screen(screen: &str) -> bool {
    screen == "home" || screen == "APD4"
}

/// Whether a 403 says this device itself is out of the account (removed, or not in one): the
/// server's `reason: "device_removed"` (2026-12-14), or an older server's own sentence for it.
/// Any other 403 (the server's "only a phone can..." and "this file was not uploaded by you") is about that one request and never throws the
/// identity away (the computer now calls many more of the server's doors).
pub fn says_removed(r: &ApiResult) -> bool {
    if r.status != 403 || r.body["error"]["code"] != "forbidden" {
        return false;
    }
    if r.body["reason"] == "device_removed" || r.body["error"]["reason"] == "device_removed" {
        return true;
    }
    // "This device is not in the account yet" is also what expired credentials get: never taken as removed.
    r.body["error"]["message"].as_str() == Some(crate::i18n::pairing::REMOVED_MESSAGE_ZH)
}

/// An answer to allow or deny that ends the request for this computer: 200 done; 409 already done;
/// 410 the phone was removed; 404 the request is not this computer's (any more). Out of the queue
/// in each case, and the next one is shown.
fn leaves_queue(status: u16) -> bool {
    matches!(status, 200 | 404 | 409 | 410)
}

#[cfg(test)]
mod removed_tests {
    use super::{ApiResult, says_removed};
    use serde_json::json;

    fn r(status: u16, body: serde_json::Value) -> ApiResult {
        ApiResult {
            status,
            body,
            retry_after: None,
        }
    }

    /// Only the server saying this device is out of the account counts; a 403 about one request
    /// (a phone-only door, someone else's file) keeps the identity.
    #[test]
    fn only_removal_throws_the_identity_away() {
        let f = |m: &str| {
            r(
                403,
                json!({ "error": { "code": "forbidden", "message": m } }),
            )
        };
        assert!(says_removed(&f("这台设备已经移出账号"))); // zh-ok: what older servers say
        assert!(!says_removed(&f("这台设备还不在账号里"))); // zh-ok
        assert!(says_removed(&r(
            403,
            json!({ "reason": "device_removed",
            "error": { "code": "forbidden", "message": "x" } })
        )));
        assert!(says_removed(&r(
            403,
            json!({
            "error": { "code": "forbidden", "message": "x", "reason": "device_removed" } })
        )));
        for m in [
            "这个文件不是你传的",           // zh-ok
            "只有手机能看",                 // zh-ok
            "只有写你自己的介绍页能由你删", // zh-ok
            "没有权限",                     // zh-ok
            "",
        ] {
            assert!(!says_removed(&f(m)), "{m}");
        }
        assert!(!says_removed(&r(
            403,
            json!({ "error": { "code": "account_disabled" } })
        )));
        assert!(!says_removed(&r(
            401,
            json!({ "error": { "code": "forbidden",
            "message": "这台设备已经移出账号" } }) // zh-ok
        )));
    }
}

#[cfg(test)]
mod decide_tests {
    /// Allow or deny answered 200, 409 (already done), 410 (the phone was removed) or 404 (the
    /// request is not this computer's any more) takes the request out of the queue and the next one
    /// is shown; anything else (no answer, 5xx) keeps it to try again.
    #[test]
    fn answered_requests_leave_the_queue() {
        for s in [200, 404, 409, 410] {
            assert!(super::leaves_queue(s), "{s}");
        }
        for s in [0, 400, 401, 429, 500, 503] {
            assert!(!super::leaves_queue(s), "{s}");
        }
    }
}

// ------------------------------------------------------------ following a move (architecture-identity 8.1)

impl Pairing {
    /// Sets where to ask about a move and the test hosts (the daemon, from its config).
    pub fn set_follow(&self, cfg: FollowConfig) {
        self.with(|i| i.follow = cfg);
    }

    /// Followed the person to another server: the core starts again (the relay, the engine and
    /// contacts all go by the server they started with).
    pub fn followed(&self) -> bool {
        self.with(|i| i.followed)
    }

    /// My identity as contacts just confirmed it (records, home): kept for checking a move.
    pub fn remember_identity(&self, identity: &Value) {
        let me = json!({ "records": identity["records"], "home": identity["home"] });
        if me["records"].is_array()
            && me["home"].is_object()
            && self.store.read().me.as_ref() != Some(&me)
        {
            self.save(|r| r.me = Some(me));
        }
    }

    /// The server refused this device (`refused`: 403) or has not been reached for long: follow a
    /// move, wait for one, or — not moved, or given up — removed as before.
    async fn after_refusal(&self, refused: bool) {
        match self.follow_move().await {
            FollowOutcome::Followed(_) | FollowOutcome::Waiting => {}
            FollowOutcome::No if refused => {
                self.save(|r| r.follow_since = None);
                self.removed_from_account();
            }
            FollowOutcome::No => {}
        }
    }

    /// Asks my server, then the official directory, where I am now; checks it; claims the ticket
    /// on the new server with my pairing key. On success the record names the new server.
    pub async fn follow_move(&self) -> FollowOutcome {
        let rec = self.store.read();
        let (Some(kept), Some(id)) = (rec.me.clone(), self.identity()) else {
            return FollowOutcome::No;
        };
        let person = kept["home"]["person_id"].as_str().unwrap_or("").to_string();
        if !pocketpane_crypto::identity::is_person(&person) {
            return FollowOutcome::No;
        }
        let cfg = self.with(|i| i.follow.clone());
        let allow_http = self.opts.allow_http;
        let mut bases = vec![self.client().base().to_string()];
        let dir = cfg.directory.clone().unwrap_or(DEFAULT_SERVER.into());
        if !bases.contains(&dir) {
            bases.push(dir);
        }
        let mut reached = false;
        let mut moved = None;
        for base in &bases {
            let client = AccountClient::new(base, self.opts.extra_headers.clone());
            let Ok(r) = client
                .request("GET", &format!("/v1/ids/person/{person}"), None, None)
                .await
            else {
                continue;
            };
            reached = true;
            if r.status != 200 {
                continue;
            }
            match super::follow::check_moved(&kept, &r.body) {
                Ok(m) => {
                    moved = Some(m);
                    break;
                }
                Err(why) => eprintln!("pairing: {base} says where I am; not followed ({why:?})"),
            }
        }
        let Some(mut m) = moved else {
            // Nobody reached (no network, or both down): wait; else not moved
            return if reached {
                FollowOutcome::No
            } else {
                FollowOutcome::Waiting
            };
        };
        // Moved on again since (A → B → C while this computer was off): B says where to, as A
        // did. A few hops at most; each one checked against what this computer kept, newer only.
        for _ in 0..3 {
            let base = super::follow::reach(&m.server, &cfg.dev_hosts, allow_http);
            let client = AccountClient::new(&base, self.opts.extra_headers.clone());
            let Ok(r) = client
                .request("GET", &format!("/v1/ids/person/{person}"), None, None)
                .await
            else {
                break;
            };
            match super::follow::check_moved(&kept, &r.body) {
                Ok(n)
                    if n.server != m.server
                        && n.identity["home"]["version"].as_i64()
                            > m.identity["home"]["version"].as_i64() =>
                {
                    m = n
                }
                _ => break,
            }
        }
        let base = super::follow::reach(&m.server, &cfg.dev_hosts, allow_http);
        if !allow_http && !base.starts_with("https://") {
            return FollowOutcome::No;
        }
        let client = AccountClient::new(&base, self.opts.extra_headers.clone());
        let c = match client
            .request(
                "POST",
                "/v1/devices/follow/challenge",
                Some(json!({ "device_id": id.id })),
                None,
            )
            .await
        {
            Ok(c) if c.status == 200 => c,
            _ => return self.still_waiting(),
        };
        let nonce = s(&c.body, "nonce").unwrap_or_default();
        let msg =
            super::follow::follow_message(&m.server, &id.id, &m.account_id, &m.person_id, &nonce);
        let label = self.state().computer_name;
        let label: String = label.chars().take(40).collect();
        let body = json!({
            "device_id": id.id, "account_id": m.account_id, "person_id": m.person_id,
            "nonce": nonce, "signature": sign(&id.sign_priv, &msg),
            "label": label, "platform": "macos",
        });
        match client
            .request("POST", "/v1/devices/follow", Some(body), None)
            .await
        {
            Ok(r) if r.status == 200 => {
                eprintln!("pairing: followed the person to {}", m.server);
                let me = m.identity.clone();
                self.save(|r| {
                    r.server = Some(base.clone());
                    r.me = Some(me);
                    r.follow_since = None;
                });
                self.with(|i| {
                    i.client = AccountClient::new(&base, self.opts.extra_headers.clone());
                    i.followed = true;
                    i.down_since = None;
                });
                self.set(|s| s.server.url = base.clone());
                FollowOutcome::Followed(base)
            }
            _ => self.still_waiting(),
        }
    }

    /// A move found (or nobody to ask) but not followed yet: tried again, for a day.
    fn still_waiting(&self) -> FollowOutcome {
        let now = now_ms();
        let since = self.store.read().follow_since;
        match since {
            None => {
                self.save(|r| r.follow_since = Some(now));
                FollowOutcome::Waiting
            }
            Some(t) if now - t < FOLLOW_GIVE_UP => FollowOutcome::Waiting,
            Some(_) => {
                eprintln!("pairing: could not follow the move for a day; connect again by a code");
                FollowOutcome::No
            }
        }
    }
}
