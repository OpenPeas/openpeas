//! Contacts on this computer (2026-12, architecture-people; package C2): the computer is a device
//! of the account like the phone, sends and reads contacts' messages through the server's mailbox,
//! end to end, and keeps them in the ledger file (`core.sqlite`, tables `people_*`).
//!
//! - [`keys`]: where its contact keys are kept;
//! - [`db`]: the rows;
//! - [`node`]: the logic (keys with my phones, sending, reading, history, new devices);
//! - here: the runtime that drives it, and the two doors in: a phone's `people.keys.*` over the
//!   sync channel ([`from_phone`], from the engine) and the server's doorbell on the relay
//!   ([`ring`], topic `pp/v1/d/{device}/from/svc/people`).
//!
//! Without the runtime (not in an account, a server below `api_version` 10) both doors say no:
//! the engine answers the phone `unsupported`, as an old computer does.

pub mod contact_meta;
pub mod contacts;
pub mod db;
pub mod desk;
pub mod desk_ask;
pub mod desk_task;
pub mod files;
pub mod keys;
pub mod node;

use crate::pairing::service::Pairing;
use crate::plugins::Core;
use node::{Api, Node, Phones, Reply, Status};
use pocketpane_protocol::sync::{FromPhone, ToPhone};
use serde_json::Value;
use std::future::Future;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

/// Something for the runtime.
#[derive(Debug)]
pub enum Input {
    /// The doorbell's payload (`{"t":"inbox","seq":N}` or `{"t":"config"}`).
    Ring(String),
    /// A phone's `people.keys.request` / `people.keys.share`.
    Phone(String, Box<FromPhone>),
}

static INPUT: OnceLock<UnboundedSender<Input>> = OnceLock::new();

/// A phone's `people.keys.*`, from the engine; false when the runtime does not run.
pub fn from_phone(phone: &str, m: FromPhone) -> bool {
    INPUT
        .get()
        .is_some_and(|tx| tx.send(Input::Phone(phone.into(), Box::new(m))).is_ok())
}

/// The doorbell, from the relay; false when the runtime does not run.
pub fn ring(payload: &str) -> bool {
    INPUT
        .get()
        .is_some_and(|tx| tx.send(Input::Ring(payload.into())).is_ok())
}

/// The relay's line is up again (subscribed after a start or a drop), from the relay. The doorbell
/// is QoS 0 and kept for nobody: what rang while the line was down is lost, so what it could have
/// said is read now (j30 s30, 2026-12-14: the computer said it was online over HTTP before its
/// line was up, my phone put the clone online that moment, and the clone heard of it 5 minutes
/// later). False when the runtime does not run; it reads all that when it starts anyway.
pub fn relay_up() -> bool {
    ring(UP)
}
const UP: &str = r#"{"t":"up"}"#;

/// Whether a relay topic is the contacts' doorbell.
pub fn is_doorbell(topic: &str) -> bool {
    topic.ends_with("/from/svc/people")
}

/// Kept once this computer asked my other devices for what was said before.
pub const HISTORY_ASKED: &str = "desk.history_asked";

static LISTS_AT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(i64::MIN);

/// The server rang about contacts: the lists fetched again, at most every 30 seconds.
fn desk_again(now: i64) {
    let last = LISTS_AT.load(std::sync::atomic::Ordering::SeqCst);
    if last == i64::MIN || now - last >= 30_000 {
        LISTS_AT.store(now, std::sync::atomic::Ordering::SeqCst);
        contacts::again();
        desk::stir();
    } else {
        // Rung again inside the 30 seconds: not dropped (a contact just added would otherwise wait
        // for the five-minute look), fetched once those 30 seconds are up.
        contacts::again_at(last + 30_000);
    }
}

/// How often the runtime looks at the clock: presence, `self.pc.active`, what is queued.
pub const TICK: Duration = Duration::from_secs(5);
/// The mailbox read without a doorbell this often (a doorbell lost while offline).
pub const POLL_EVERY_MS: i64 = 5 * 60_000;

/// Drives a node until `rx` closes: started (again every minute until it is), the mailbox read on
/// a doorbell and every [`POLL_EVERY_MS`], [`Node::tick`] every [`TICK`] and as soon as something
/// is queued.
pub async fn run<A: Api, P: Phones>(
    node: Arc<tokio::sync::Mutex<Node<A, P>>>,
    mut rx: UnboundedReceiver<Input>,
    present: impl Fn() -> bool + Send,
    now: impl Fn() -> i64 + Send,
) {
    let mut started_at: Option<i64> = None;
    let mut polled_at: Option<i64> = None;
    let mut t = tokio::time::interval(TICK);
    let queued = node.lock().await.db().queued();
    loop {
        let mut to_send = false;
        let input = tokio::select! {
            i = rx.recv() => match i { Some(i) => Some(i), None => return },
            _ = t.tick() => None,
            () = queued.notified() => {
                to_send = true;
                None
            }
        };
        let at = now();
        let mut n = node.lock().await;
        let st = n.status();
        // Not started: tried every minute; waiting for the keys: my phones asked again every 10.
        let again = if st == Status::NeedKeys {
            600_000
        } else {
            60_000
        };
        // A server without identities may have them by now.
        let again = if st == Status::Ready && n.legacy() {
            node::LEGACY_AGAIN_MS
        } else {
            again
        };
        if (st != Status::Ready || n.legacy()) && started_at.is_none_or(|s| at - s >= again) {
            started_at = Some(at);
            n.bootstrap(at).await;
            polled_at = None;
        }
        match input {
            // My clone went on or offline, moved, or its settings changed.
            Some(Input::Ring(p)) if p.contains("\"clone\"") => {
                crate::clone::look_again();
            }
            Some(Input::Ring(p)) => {
                let v: Value = serde_json::from_str(&p).unwrap_or(Value::Null);
                if v["t"] == "config" {
                    started_at = Some(at);
                    n.bootstrap(at).await;
                    crate::clone::look_again();
                }
                // The line came up again: what may have rung meanwhile (the mailbox is read below).
                if v["t"] == "up" {
                    crate::clone::look_again();
                }
                // Someone muted, or no more, on the phone: the clone's page shows it. A request, a
                // new contact, someone gone: the lists again (mac-contacts).
                if v["t"] == "contacts" {
                    // Someone may have a person id since.
                    if let Err(e) = n.refresh_ids(at).await {
                        eprintln!("people: ids: {e}");
                    }
                    crate::clone::look_again();
                    desk_again(at);
                }
                polled_at = None;
            }
            Some(Input::Phone(phone, m)) => match *m {
                FromPhone::PeopleKeysRequest { box_pub, sign_pub } => {
                    n.phone_keys_request(&phone, &box_pub, &sign_pub, at).await;
                }
                FromPhone::PeopleKeysShare(share) => {
                    n.phone_keys_share(&phone, &share, at).await;
                }
                _ => {}
            },
            None => {}
        }
        if polled_at.is_none_or(|p| at - p >= POLL_EVERY_MS) && n.me().is_some() {
            polled_at = Some(at);
            let got = n.poll(at).await;
            if let Err(e) = &got {
                eprintln!("people: mailbox: {e}");
            }
            // "Accept" tapped on the phone opens its task now, not at the taker's next round.
            crate::ask_take::wake();
            // A question to answer, a delivery to check: now too, not up to 15 s later (checkpoint A).
            crate::ask_send::wake();
            // What they, or I on my phone, just said may change a matter.
            crate::ask::wake();
            // Someone may have said something the clone answers.
            if !matches!(got, Ok(0)) {
                crate::clone::wake();
            }
        }
        // My phone holds its pushes while I am at this computer and it can ring:
        // the switch "No phone pushes while I am at the computer", used in the last 3 minutes, the Mac able to ring.
        contacts::set_hold(
            crate::presence::QUIET_WHEN_PRESENT.load(std::sync::atomic::Ordering::Relaxed)
                && present()
                && desk::mac_can_ring(),
        );
        n.tick(present(), at).await;
        // The first time this computer is ready, what was said before comes over from my other
        // devices (once; what comes so is never counted as not looked at).
        if n.status() == Status::Ready && n.db().kv(HISTORY_ASKED).is_none() {
            match n.request_history(None, at) {
                Ok(_) => {
                    let _ = n.db().set_kv(HISTORY_ASKED, &serde_json::json!(at));
                }
                Err(e) => eprintln!("people: history not asked: {e}"),
            }
        }
        // Out of the account: the files and pictures fetched for the Mac's page go with it
        // (the rows stay, as before, for the same account coming back).
        if n.status() == Status::NotSignedIn {
            desk::clear(n.db());
        }
        // The Mac's own page of contacts (mac-contacts).
        desk::look(&mut n, at);
        // What was waiting for it to be sent ("counts only once sent") goes on now.
        if to_send {
            crate::ask_take::wake();
            crate::ask_send::wake();
            crate::ask::wake();
        }
        // Who is in which window, for the windows' plugins (C4).
        crate::task_people::publish(n.db(), n.known_account().as_deref());
    }
}

// ---------------------------------------------------------------- the desktop's

/// The account service through the pairing identity.
#[derive(Clone)]
pub struct PairingApi(pub Arc<Pairing>);

impl Api for PairingApi {
    fn remember_identity(&self, identity: &Value) {
        self.0.remember_identity(identity);
    }

    fn base(&self) -> Option<String> {
        let url = self.0.state().server.url.to_lowercase();
        let (scheme, rest) = url.split_once("://")?;
        Some(format!("{scheme}://{}", rest.split('/').next()?))
    }

    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> impl Future<Output = Result<Reply, String>> + Send {
        let p = self.0.clone();
        let (method, path) = (method.to_string(), path.to_string());
        async move {
            let r = p.people_request(&method, &path, body).await?;
            Ok(Reply {
                status: r.status,
                body: r.body,
                retry_after: r.retry_after.and_then(|s| s.trim().parse().ok()),
            })
        }
    }

    fn upload(
        &self,
        path: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> impl Future<Output = Result<Reply, String>> + Send {
        let p = self.0.clone();
        let (path, name) = (path.to_string(), name.to_string());
        async move {
            let r = p.people_upload(&path, &name, bytes).await?;
            Ok(Reply {
                status: r.status,
                body: r.body,
                retry_after: r.retry_after.and_then(|s| s.trim().parse().ok()),
            })
        }
    }
}

/// The paired phones, through the engine's sync channel.
pub struct CorePhones {
    /// The core.
    pub core: Arc<Core>,
    /// Who is paired.
    pub pairing: Arc<Pairing>,
}

impl Phones for CorePhones {
    fn paired(&self) -> Vec<String> {
        self.pairing.phones().into_keys().collect()
    }
    fn send(&self, phone: &str, m: ToPhone) {
        let now = self.core.now();
        let _ = self.core.step(|e| e.send_people(phone, m, now));
    }
}

/// The desktop's node.
pub type DesktopNode = Node<PairingApi, CorePhones>;

/// The running node, for later packages (a matter's events, people in a window, the clone).
pub static DESKTOP: OnceLock<Arc<tokio::sync::Mutex<DesktopNode>>> = OnceLock::new();

/// Starts contacts on this computer (in an account, with a phone): keys in `dir/pairing` when
/// the pairing keys are files, else in the keychain beside them.
pub fn start_desktop(
    core: &Arc<Core>,
    pairing: &Arc<Pairing>,
    dir: &Path,
    keys_in_files: bool,
    label: &str,
    claude: Option<&Path>,
    present: fn() -> bool,
) -> Result<(), String> {
    let device = pairing.state().self_id.ok_or("no identity")?;
    let store: Box<dyn keys::SecretStore> = if keys_in_files {
        Box::new(keys::FileSecrets::new(&dir.join("pairing")))
    } else {
        #[cfg(target_os = "macos")]
        {
            Box::new(keys::KeychainSecrets::new("CouchShip", "people-keys"))
        }
        #[cfg(not(target_os = "macos"))]
        {
            return Err("no keychain on this system".into());
        }
    };
    // The running numbers' blocks, beside the keys (so numbers never go back).
    let seq: Box<dyn keys::SeqVault> = if keys_in_files {
        Box::new(keys::FileSeqVault::new(&dir.join("pairing")))
    } else {
        #[cfg(target_os = "macos")]
        {
            Box::new(keys::KeychainSeqVault::new("CouchShip", "people-seq"))
        }
        #[cfg(not(target_os = "macos"))]
        {
            return Err("no keychain on this system".into());
        }
    };
    let db = db::PeopleDb::open(&dir.join("core.sqlite"))?;
    // The person's own pictures and files of contacts, beside the ledger (mac-contacts).
    contacts::set_dir(&dir.join("people"));
    let mut node = Node::new(
        PairingApi(pairing.clone()),
        CorePhones {
            core: core.clone(),
            pairing: pairing.clone(),
        },
        db,
        store,
        &device,
        label,
        env!("CARGO_PKG_VERSION"),
    );
    node.set_seq_vault(seq);
    // The Mac shows a new device's 6 digits and "Allow" itself now.
    node.set_answer_joins(true);
    // Who is in which window as the ledger has it, before anything is asked of the server: without
    // a network a new window must know the names too (else a sentence for someone goes to Claude).
    let c0 = core.clone();
    crate::task_people::on_change(move || c0.bump());
    crate::task_people::publish(node.db(), node.known_account().as_deref());
    // A ledger my clone was never woken on says so before any loop looks (C5a).
    crate::clone::settle(node.db());
    let node = Arc::new(tokio::sync::Mutex::new(node));
    let (tx, rx) = unbounded_channel();
    INPUT.set(tx).map_err(|_| "contacts already started")?;
    let _ = DESKTOP.set(node.clone());
    // The person at this computer using contacts (mac-contacts).
    {
        let c = core.clone();
        desk::open(&node, PairingApi(pairing.clone()), move || c.now() as i64);
    }
    // My contacts' names, apart from the mailbox (C4).
    let (names, api, c0) = (node.clone(), PairingApi(pairing.clone()), core.clone());
    tokio::spawn(async move {
        let mut t = tokio::time::interval(TICK);
        loop {
            t.tick().await;
            crate::task_people::refresh_names(&names, &api, c0.now() as i64).await;
        }
    });
    // The clone reading my own words in open matters (C3a; architecture 8, V4's way of running
    // claude, never a working window).
    let (c1, c2, c3, c4) = (core.clone(), core.clone(), core.clone(), core.clone());
    // The 5-hour or 7-day limit used up on the usage page: nothing is started (architecture 8.3).
    let limits: crate::quiet_ai::LimitsFrom = Arc::new(move || {
        let at = c4.now() as i64;
        c4.step(|e| crate::quiet_ai::limits_from_quotas(&e.usage().last_quotas(), at))
            .unwrap_or_default()
    });
    // One background AI for all three loops: they share its limit on runs at once.
    let ai = Arc::new(crate::quiet_ai::QuietAi::for_desktop(dir, claude).with_limits_from(limits));
    // The sender's side of entrusting a matter (C3b): drafts, claims, checks, reviews.
    if let Some(rx) = crate::ask_send::channel() {
        let (c5, c6, c7, c8, c9, c10, c11) = (
            core.clone(),
            core.clone(),
            core.clone(),
            core.clone(),
            core.clone(),
            core.clone(),
            core.clone(),
        );
        let files = pairing.clone();
        let env = crate::ask_send::Env {
            now: Box::new(move || c5.now() as i64),
            tz_minutes: Box::new(move || c6.step(|e| e.usage().tz_minutes).unwrap_or(0)),
            project_dir: Box::new(move |p| crate::ask_send::ledger_project_dir(&c7, p)),
            on_run: Box::new(move |r| {
                let _ = c8.step(|e| e.contact_run(&r));
            }),
            reply: Box::new(move |phone, v| {
                // The Mac's own requests (mac-contacts) are answered to it, not to a phone.
                if desk_ask::result(phone, &v) {
                    return;
                }
                let now = c9.now();
                let _ = c9.step(|e| e.send_people_raw(phone, v, now));
            }),
            // The taker's side's requests come in the same way (C3c).
            taker: Some(crate::ask_take::entry(
                &node,
                crate::ask_take::EngineDesk(core.clone()),
                ai.clone(),
                move || c10.now() as i64,
                move |r| {
                    let _ = c11.step(|e| e.contact_run(&r));
                },
            )),
            part: Some(Box::new(move |blob, i| {
                let p = files.clone();
                Box::pin(async move { p.blob_part(&blob, i).await })
            })),
        };

        tokio::spawn(crate::ask_send::run_sender(
            node.clone(),
            PairingApi(pairing.clone()),
            ai.clone(),
            env,
            rx,
        ));
    }
    // My clone: answering people, the Mac's page of it, the phone's nods (C5a).
    if let Some(rx) = crate::clone::channel() {
        let c: [Arc<Core>; 8] = std::array::from_fn(|_| core.clone());
        let [k1, k2, k3, k4, k5, k6, k7, k8] = c;
        let env = Arc::new(crate::clone::Env {
            now: Box::new(move || k1.now() as i64),
            tz_minutes: Box::new(move || k2.step(|e| e.usage().tz_minutes).unwrap_or(0)),
            on_run: Box::new(move |r| {
                let _ = k3.step(|e| e.contact_run(&r));
            }),
            log: Box::new(move |text, about, who| {
                let now = k4.now();
                let _ = k4.step(|e| e.log_clone(text, about, who, now));
            }),
            unlog: Box::new(move |who, line| {
                let now = k8.now();
                let _ = k8.step(|e| e.forget_clone_log(who, line, now));
            }),
            phone: {
                let pairing = pairing.clone();
                Box::new(move |phone, v| {
                    let now = k5.now();
                    let to: Vec<String> = match phone {
                        Some(p) => vec![p.into()],
                        None => pairing.phones().into_keys().collect(),
                    };
                    for p in to {
                        let _ = k5.step(|e| e.send_people_raw(&p, v.clone(), now));
                    }
                })
            },
            projects: Box::new(move || {
                k6.step(|e| e.ask_projects())
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(_, _, path, _)| path.into())
                    .collect()
            }),
            changed: Box::new(move || k7.bump()),
        });
        crate::clone::act::open_door(&node, PairingApi(pairing.clone()), &env);
        tokio::spawn(crate::clone::run_clone(
            node.clone(),
            PairingApi(pairing.clone()),
            ai.clone(),
            env,
            rx,
        ));
    }
    tokio::spawn(crate::ask::run_reader(
        node.clone(),
        ai.clone(),
        move || c1.now() as i64,
        move || c2.step(|e| e.usage().tz_minutes).unwrap_or(0),
        move |r| {
            let _ = c3.step(|e| e.contact_run(&r));
        },
    ));
    // The matters people entrusted to me (C3c): read by the tier, opened as tasks, delivered.
    let (t1, t2, t3) = (core.clone(), core.clone(), core.clone());
    tokio::spawn(crate::ask_take::run_taker(
        node.clone(),
        crate::ask_take::EngineDesk(core.clone()),
        ai,
        PairingApi(pairing.clone()),
        move || t1.now() as i64,
        present,
        move || t2.step(|e| e.usage().tz_minutes).unwrap_or(0),
        move |r| {
            let _ = t3.step(|e| e.contact_run(&r));
        },
    ));
    let core = core.clone();
    tokio::spawn(run(node, rx, present, move || core.now() as i64));
    Ok(())
}
