//! This computer as one device of the account for contacts (architecture-people 4, 5, 13;
//! protocol-people 2, 3, 5～8): its keys, its account's device list, sending through the server's
//! mailbox and reading it, every message kept in the ledger.
//!
//! Every computer of mine is a device of its own: each gets its own copy of every message, keeps
//! it, and sends a copy of what it says to my other devices (CC-215: the conversation is on every
//! computer). The server is told only that this computer is online (`POST /v1/people/presence {}`,
//! architecture 0.3, 13.3); that someone uses it goes end to end to my own devices
//! (`self.pc.active`, at most every 5 minutes).
//!
//! Driven from outside: [`Node::bootstrap`] once (and on a `config` doorbell), [`Node::poll`] on an
//! `inbox` doorbell, [`Node::tick`] every few seconds. Times are passed in (tests).

use super::contact_meta;
use super::db::{Message, Outgoing, PeopleDb};
use super::keys::{
    AccountSecrets, SEQ_BLOCK, STALE, SecretStore, Secrets, SeqVault, UNREGISTERED, seq_key,
};
use pocketpane_crypto::identity::{
    Identity, create_identity, device_key_id, is_person, is_server, person_id_of, record_hash,
    sign_home, verify_home, verify_identity,
};
use pocketpane_crypto::people::{
    DeviceSecrets, ListRefused, PEOPLE_V, PEOPLE_V2, PeopleEnvelope, PeopleError, Pin, SealHead,
    account_fpr, b64, join_code, join_commit, key32, kind_of_type, new_id, open_envelope,
    random_bytes, seal_envelope, sign_device_list, sign_public, unb64, verify_device_list,
};
use pocketpane_protocol::sync::{PeopleKeysShare, Secret, ToPhone};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;

/// What this computer says it can do (protocol-people 1.2). `ask/1`: it receives and keeps a
/// matter's events (they are folded by C3); `clone/1` only where my clone lives ([`Node::caps`]),
/// `made/1` comes with making pages.
pub const PC_CAPS: &[&str] = &["people/1", "ask/1", crate::ask_log::CAP];
/// It speaks of people by their person id (architecture-identity): said once this computer's
/// account has one ([`Node::caps`]); messages go only to devices that say it too.
pub const PERSON_CAP: &str = "people/2";
/// While the server has no identities yet (`api_version` 10): looked at again this often.
pub const LEGACY_AGAIN_MS: i64 = 60 * 60_000;

/// A skipped running number not filled in this long shows "A message may be missing".
pub const GAP_AFTER_MS: i64 = 10 * 60_000;
/// `self.pc.active` at most this often.
pub const ACTIVE_EVERY_MS: i64 = 5 * 60_000;
/// `POST /v1/people/presence` this often.
pub const PRESENCE_EVERY_MS: i64 = 60_000;
/// Most items in one `self.history.batch` (protocol-people 6).
pub const HISTORY_BATCH_MAX: usize = 200;
/// Most plaintext in one batch: an envelope holds about 42 KiB of plaintext (8.1).
pub const HISTORY_BATCH_BYTES: usize = 30_000;
/// A retracted message must be retracted within this (17.9).
pub const RETRACT_WITHIN_MS: i64 = 2 * 60_000;
/// Bad signatures in a row from one device before its person gets "The other side's device key changed".
pub const BAD_SIG_WARN: u32 = 3;

/// An answer of the account service.
#[derive(Debug, Clone)]
pub struct Reply {
    /// HTTP status (0: not sent).
    pub status: u16,
    /// The JSON body (null when none).
    pub body: Value,
    /// `Retry-After`, seconds.
    pub retry_after: Option<u64>,
}

impl Reply {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
    fn code(&self) -> &str {
        self.body["error"]["code"].as_str().unwrap_or("")
    }
}

/// The account service, each request signed with this device's identity.
pub trait Api: Send + Sync {
    /// One request.
    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> impl Future<Output = Result<Reply, String>> + Send;

    /// The server's address as this computer has it (`https://…`, no path), for a server that does
    /// not say its own (`server-config` `server`).
    fn base(&self) -> Option<String> {
        None
    }

    /// My identity just confirmed (`{person_id, records, home}`): kept beside the pairing, to
    /// check a move against when my server refuses me or is gone (architecture-identity 8.1).
    fn remember_identity(&self, _identity: &Value) {}

    /// A file as it is, not JSON (`POST /v1/web/threads/{id}/files`, api-account 2.16): its name in
    /// `X-File-Name`.
    fn upload(
        &self,
        path: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> impl Future<Output = Result<Reply, String>> + Send {
        let e = format!("{path}: no way to send {name} ({} bytes) here", bytes.len());
        async move { Err(e) }
    }
}

/// The phones paired with this computer, over the sync channel (`people.keys.*`, protocol-sync).
pub trait Phones: Send + Sync {
    /// Their device ids.
    fn paired(&self) -> Vec<String>;
    /// Sends one message to one of them.
    fn send(&self, phone: &str, m: ToPhone);
}

/// Where this computer is for contacts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// Not started, or the server could not be reached yet.
    Off,
    /// The server's `api_version` is below 10: no contacts (8.6).
    ServerTooOld,
    /// Not in an account.
    NotSignedIn,
    /// The server has other keys for this device (409 on `PUT /v1/people/keys`).
    KeysTaken,
    /// In the account's device list, without the account keys yet: asked my phones.
    NeedKeys,
    /// Has the account keys and is in the list.
    Ready,
}

/// What changed, for whoever shows it (the Mac's UI, the phones; later packages).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    /// A conversation (`peer`: the other person, me, or `web:{thread}`).
    Conversation(String),
    /// What is kept of a contact (keys, profile key, warning).
    Contact(String),
    /// A new device asking for the keys, or this computer's own join.
    Join(String),
    /// [`Status`].
    Status,
    /// A `self.*` value (`type|id`).
    SelfMeta(String),
    /// A matter folded again (`ask_id`; C3a's [`crate::ask`]).
    Ask(String),
}

/// A device of an account, from its list (or my own registered, not yet listed one).
#[derive(Debug, Clone)]
struct DeviceKeys {
    box_pub: [u8; 32],
    sign_pub: [u8; 32],
    caps: Vec<String>,
    pending: bool,
}

fn device_keys(d: &Value, pending: bool) -> Option<(String, DeviceKeys)> {
    Some((
        d.get("device_id")?.as_str()?.to_string(),
        DeviceKeys {
            box_pub: key32(d.get("box_pub")?.as_str()?)?,
            sign_pub: key32(d.get("sign_pub")?.as_str()?)?,
            caps: d
                .get("caps")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|c| c.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
            pending,
        },
    ))
}

fn list_devices(list: &Value) -> Vec<(String, DeviceKeys)> {
    list.get("devices")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|d| device_keys(d, false)).collect())
        .unwrap_or_default()
}

fn iso(ms: i64) -> String {
    pocketpane_ledger::iso(ms.max(0) as u64)
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(String::from)
}

/// How one try to send went.
enum Sent {
    /// Done with it (sent, or given up and marked).
    Done,
    /// Try again later; what is queued after it for the same person waits too.
    Later,
}

/// Why a device list was not kept.
#[derive(Debug, Clone, PartialEq, Eq)]
enum ListErr {
    /// Refused by the receiver's rules (3.1).
    Refused(ListRefused),
    /// Not a `device_list` of `schema` 1.
    Shape,
    /// The ledger could not keep it.
    Db(String),
}

impl std::fmt::Display for ListErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ListErr::Refused(r) => f.write_str(r.code()),
            ListErr::Shape => f.write_str("not_a_device_list"),
            ListErr::Db(e) => write!(f, "ledger: {e}"),
        }
    }
}

/// What looking up a device list gave, when not the list.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Look {
    /// No list for that account (not a contact, gone).
    Unreachable,
    /// Another account key than the one first seen.
    KeyChanged,
    /// The list breaks the rules (3.1).
    Refused(String),
    /// Could not be fetched or kept just now: try again, take nothing as missing.
    Failed(String),
}

impl From<Look> for String {
    fn from(l: Look) -> String {
        match l {
            Look::Unreachable => "unreachable".into(),
            Look::KeyChanged => "key_changed".into(),
            Look::Refused(c) => format!("list refused: {c}"),
            Look::Failed(e) => e,
        }
    }
}

/// Who sent an envelope, as far as the lists say.
enum Found {
    /// The server's id of the device, and its keys.
    Keys(String, DeviceKeys),
    NotListed,
    KeyChanged,
}

/// The ledger key that says the person accepted an account's new key and its held messages are
/// still being taken in.
/// The fingerprints my phone read off this person's own screen (`self.contact.meta`
/// `scanned_fpr`, architecture 2.4); empty: not added by a code.
fn scanned(db: &PeopleDb, account: &str) -> Vec<String> {
    db.self_meta(&format!("self.contact.meta|{account}"))
        .and_then(|m| {
            Some(
                m["scanned_fpr"]
                    .as_array()?
                    .iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect(),
            )
        })
        .unwrap_or_default()
}

/// Whether an account key (as in a device list) has one of these fingerprints.
fn is_one_of(account_sign_pub: &str, fprs: &[String]) -> bool {
    unb64(account_sign_pub).is_some_and(|k| fprs.contains(&account_fpr(&k)))
}

fn accepted_key(account: &str) -> String {
    format!("accepted_key|{account}")
}

/// What the server answers (409) when none of the receiver's devices can take it, and the message's
/// status meanwhile.
const NEEDS_UPDATE: &str = "needs_update";
/// The ledger key of what was seen of a person's identity: `{seq, hash, server, home_version}`.
fn identity_key(person: &str) -> String {
    format!("identity|{person}")
}
/// The ledger key for the version of my own profile key (the key is in the keychain).
const MY_PROFILE_VERSION: &str = "my_profile_version";
/// My account as the server last told this device (kv): `{account, device}`.
pub(crate) const MY_ACCOUNT: &str = "my_account";

/// Contacts per `self.contacts.snapshot`.
pub const CONTACTS_PER_SNAPSHOT: usize = 100;

/// This computer for contacts.
pub struct Node<A: Api, P: Phones> {
    api: A,
    phones: P,
    db: PeopleDb,
    store: Box<dyn SecretStore>,
    device_id: String,
    device_name: String,
    app_version: String,
    secrets: Option<Secrets>,
    /// Me: the person id once there is one, the server's own id before.
    me: Option<String>,
    /// My account on this server (`a_…`): device lists and "which server I am on" say it.
    local: Option<String>,
    /// The server I am on; set: people go by their person id, envelopes are version 2.
    /// None: a server without identities (`api_version` 10).
    server: Option<String>,
    status: Status,
    web: Option<([u8; 32], [u8; 32])>,
    pending: Vec<Value>,
    /// My identity as it last came with my list.
    identity: Option<Value>,
    bad_sig: HashMap<String, u32>,
    last_active_ms: Option<i64>,
    last_present_ms: Option<i64>,
    started_ms: Option<i64>,
    last_presence_ms: Option<i64>,
    answer_joins: bool,
    changes: Vec<Change>,
    seq_vault: Option<Box<dyn SeqVault>>,
    reserved: Option<BTreeMap<String, u64>>,
    email: Option<String>,
    /// Register again at the next look (what it can do changed).
    register: bool,
}

impl<A: Api, P: Phones> Node<A, P> {
    /// This computer (`device_id`: its pairing identity; `device_name`: what my other devices show).
    pub fn new(
        api: A,
        phones: P,
        db: PeopleDb,
        store: Box<dyn SecretStore>,
        device_id: &str,
        device_name: &str,
        app_version: &str,
    ) -> Node<A, P> {
        Node {
            api,
            phones,
            db,
            store,
            device_id: device_id.into(),
            device_name: device_name.into(),
            app_version: app_version.into(),
            secrets: None,
            me: None,
            local: None,
            server: None,
            status: Status::Off,
            web: None,
            pending: vec![],
            identity: None,
            bad_sig: HashMap::new(),
            last_active_ms: None,
            last_present_ms: None,
            started_ms: None,
            last_presence_ms: None,
            answer_joins: false,
            changes: vec![],
            seq_vault: None,
            reserved: None,
            email: None,
            register: false,
        }
    }

    /// Where the running numbers are kept ahead, in blocks of [`SEQ_BLOCK`] (protocol-people 6,
    /// "running numbers never go back"): the desktop's keychain item beside the keys. Without one (tests that do
    /// not need it) the numbers are only in the ledger.
    pub fn set_seq_vault(&mut self, v: Box<dyn SeqVault>) {
        self.seq_vault = Some(v);
        self.reserved = None;
    }

    /// The next running number for `to`. With a vault: a number past the block kept there writes
    /// the next block's end (`n + 99`) first, then takes it; no row in the ledger (lost) goes on
    /// after the block's end, never from 1 again (the phone's `allocSeq`).
    fn alloc_seq(&mut self, me: &str, to: &str) -> Result<u64, String> {
        let Some(v) = self.seq_vault.as_ref() else {
            return self.db.next_out_seq(to);
        };
        if self.reserved.is_none() {
            self.reserved = Some(v.load()?);
        }
        let k = seq_key(me, to);
        let upto = self
            .reserved
            .as_ref()
            .and_then(|m| m.get(&k).copied())
            .unwrap_or(0);
        let next = self.db.peek_out_seq(to, upto);
        if next > upto {
            let mut m = self.reserved.clone().unwrap_or_default();
            m.insert(k, next + SEQ_BLOCK - 1);
            v.save(&m)?;
            self.reserved = Some(m);
        }
        self.db.next_out_seq_from(to, upto)
    }

    /// Where it is.
    pub fn status(&self) -> Status {
        self.status
    }
    /// My account.
    pub fn me(&self) -> Option<&str> {
        self.me.as_deref()
    }
    /// My account, before the server was reached too: as of the last time it was (this device's).
    pub fn known_account(&self) -> Option<String> {
        self.me.clone().or_else(|| {
            let k = self.db.kv(MY_ACCOUNT)?;
            (k["device"] == self.device_id.as_str()).then(|| s(&k, "account"))?
        })
    }

    /// This device.
    pub fn device_id(&self) -> &str {
        &self.device_id
    }
    /// The ledger rows.
    pub fn db(&self) -> &PeopleDb {
        &self.db
    }
    /// Whether this computer answers a new device's join itself (it can show the 6 digits and
    /// "Allow"). Off until the Mac has that screen; my phone answers meanwhile.
    pub fn set_answer_joins(&mut self, on: bool) {
        self.answer_joins = on;
    }
    /// What changed since the last call.
    pub fn take_changes(&mut self) -> Vec<Change> {
        std::mem::take(&mut self.changes)
    }
    /// The account's claim key (for `ask_ref`, C3c), once this computer has it.
    pub fn claim_key(&self) -> Option<[u8; 32]> {
        self.secrets
            .as_ref()
            .and_then(|s| s.account.as_ref())
            .map(|a| a.claim_key)
    }

    fn set_status(&mut self, s: Status) {
        if self.status != s {
            self.status = s;
            self.changes.push(Change::Status);
        }
    }

    fn change(&mut self, c: Change) {
        if !self.changes.contains(&c) {
            self.changes.push(c);
        }
    }

    /// A matter's state folded again from what is kept (architecture 6.2), after one of its
    /// events was taken by the server or came in. Before its brief: nothing yet.
    fn refold_ask(&mut self, peer: &str, ask_id: &str, now: i64) {
        let Some(me) = self.me.clone() else {
            return;
        };
        match crate::ask::refold(&self.db, &me, peer, ask_id, now) {
            Ok(Some(_)) => {
                self.change(Change::Ask(ask_id.into()));
                // The sentences that went into a version, now the fold says which: the line under
                // each to my devices ("Recorded in <title> version N").
                for p in crate::ask::reads_to_tell(&self.db, ask_id, now) {
                    if let Err(err) = self.queue(&me, p, "none", vec![], None, now) {
                        eprintln!("people: self.ask.read not queued: {err}");
                    }
                }
            }
            Ok(None) => {}
            Err(err) => eprintln!("people: matter not folded: {err}"),
        }
    }

    /// Every matter folded once when the ledger was just brought up to the matters' tables (a C2
    /// ledger that already held events); nothing otherwise.
    pub fn refold_all_asks(&mut self, now: i64) {
        let Some(me) = self.me.clone() else {
            return;
        };
        match crate::ask::refold_all(&self.db, &me, now) {
            Ok(done) => {
                for a in done {
                    self.change(Change::Ask(a));
                }
            }
            Err(err) => eprintln!("people: matters not folded: {err}"),
        }
    }

    /// The matter a kept message hangs on, folded again (an `ask.*`, or a web visitor's matter's
    /// `self.ask.event`; a sentence that came after the version written down from it: whose words
    /// that version is in is known only now).
    fn refold_for(&mut self, peer: &str, kind: &str, plain: &Value, now: i64) {
        if kind == "ask" {
            if let Some(a) = s(plain, "ask_id") {
                self.refold_ask(peer, &a, now);
            }
        } else if kind == "chat" {
            if let Some(a) = s(&plain["context"], "ask_id")
                && crate::ask::waits_for_words(&self.db, peer, &a)
            {
                self.refold_ask(peer, &a, now);
            }
        } else if s(plain, "type").as_deref() == Some("self.ask.event")
            && let (Some(a), Some(t)) =
                (s(&plain["event"], "ask_id"), s(&plain["web"], "thread_id"))
        {
            self.refold_ask(&format!("web:{t}"), &a, now);
        }
    }

    pub(crate) async fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Reply, String> {
        self.api.call(method, path, body).await
    }

    // ================================================================ starting

    /// Reads the server's settings and my account, registers this computer's keys, and brings
    /// my device list up to date (architecture 4.3): the first device creates the account key;
    /// a computer without the account keys asks my paired phones for them (`people.keys.request`).
    pub async fn bootstrap(&mut self, now: i64) -> Status {
        match self.start(now).await {
            Ok(s) => self.set_status(s),
            Err(e) => {
                eprintln!("people: not started: {e}");
                self.set_status(Status::Off);
            }
        }
        self.status
    }

    async fn start(&mut self, now: i64) -> Result<Status, String> {
        let cfg = self.call("GET", "/v1/server-config", None).await?;
        if !cfg.ok() {
            return Err(format!("server-config answered {}", cfg.status));
        }
        if cfg.body["api_version"].as_u64().unwrap_or(0) < 10 {
            return Ok(Status::ServerTooOld);
        }
        // Before the mailbox is read (architecture 14.4).
        crate::clone::take_policy(&self.db, &cfg.body)?;
        self.web = match (
            cfg.body["web_box_pub"].as_str().and_then(key32),
            cfg.body["web_sign_pub"].as_str().and_then(key32),
        ) {
            (Some(b), Some(s)) => Some((b, s)),
            _ => None,
        };
        let prof = self.call("GET", "/v1/me/profile", None).await?;
        let Some(me) = prof.body["account"]["id"].as_str().map(String::from) else {
            return Ok(Status::NotSignedIn);
        };
        self.local = Some(me.clone());
        self.server = if cfg.body["api_version"].as_u64().unwrap_or(0) < 11 {
            None
        } else {
            Some(
                cfg.body["server"]
                    .as_str()
                    .map(String::from)
                    .or_else(|| self.api.base())
                    .filter(|s| is_server(s))
                    .ok_or("the server's address is not known")?,
            )
        };
        // Who I was here before stays who I am until the server has been asked.
        let me = match self.server {
            Some(_) => self.db.person_was(&me).unwrap_or(me),
            None => me,
        };
        self.me = Some(me.clone());
        self.email = prof.body["email"].as_str().map(String::from);
        // For the next start without a network (who is in which window is known by it).
        self.remember_me()?;
        // This computer's contact keys: made once per device; a new pairing identity, new keys.
        let secrets = match self.store.load()? {
            Some(s) if s.device_id == self.device_id => s,
            old => {
                if old.is_some() {
                    self.store.forget()?;
                }
                let s = Secrets::generate(&self.device_id)?;
                self.store.save(&s)?;
                s
            }
        };
        self.secrets = Some(secrets.clone());
        let put = self
            .call(
                "PUT",
                "/v1/people/keys",
                Some(json!({
                    "box_pub": secrets.box_pub_b64(), "sign_pub": secrets.sign_pub_b64(),
                    "caps": self.caps(), "app_version": self.app_version,
                })),
            )
            .await?;
        if put.status == 409 {
            self.db
                .log_security(now, "keys_taken", Some(&me), Some(&self.device_id), None);
            return Ok(Status::KeysTaken);
        }
        if !put.ok() {
            return Err(format!("PUT /v1/people/keys answered {}", put.status));
        }
        let st = self.refresh_own(now).await?;
        // Those I know may have updated while this computer was off.
        self.refresh_ids(now).await?;
        Ok(st)
    }

    fn remember_me(&self) -> Result<(), String> {
        self.db.set_kv(
            MY_ACCOUNT,
            &json!({ "account": self.me, "device": self.device_id }),
        )
    }

    /// Whether the server has no identities yet: looked at again now and then.
    pub fn legacy(&self) -> bool {
        self.server.is_none()
    }

    // ================================================================ identity (architecture-identity 2, 3, 10)

    /// My identity as the server has it (`{person_id, records, home}`); none only when it says so.
    async fn fetch_identity(&self) -> Result<Option<Value>, String> {
        let r = self.call("GET", "/v1/people/identity", None).await?;
        match r.status {
            404 => Ok(None),
            _ if r.ok() => Ok(Some(r.body["identity"].clone())),
            st => Err(format!("my identity answered {st}")),
        }
    }

    /// My identity, made when there is none yet (a device with the account key; the server keeps
    /// the first one, so two of mine at once end up with the same), and "which server I am on" signed
    /// again after a reset by email. Not with the account key I hold: refused.
    async fn ensure_identity(&mut self, now: i64) -> Result<(), String> {
        let Some(server) = self.server.clone() else {
            return Ok(());
        };
        let local = self.local.clone().ok_or("no account")?;
        let a = self.account().ok_or("no account key")?.clone();
        // It came with my list; asked for by itself only when it did not.
        let mut cur = match self.identity.take() {
            Some(i) => Some(i),
            None => self.fetch_identity().await?,
        };
        if cur.is_none() {
            let rec = create_identity(&a.sign_priv, &a.sign_pub_b64(), &iso(now))
                .map_err(|e| e.to_string())?;
            let home = sign_home(
                &person_id_of(&rec),
                1,
                &server,
                &local,
                0,
                &iso(now),
                &a.sign_priv,
            );
            let r = self
                .call(
                    "PUT",
                    "/v1/people/identity",
                    Some(json!({ "record": rec, "home": home })),
                )
                .await?;
            if !r.ok() && r.status != 409 {
                return Err(format!("PUT identity answered {}", r.status));
            }
            cur = self.fetch_identity().await?;
        }
        let cur = cur.ok_or("no identity")?;
        let id = verify_identity(&cur["records"])
            .filter(|i| i.key() == a.sign_pub_b64() && cur["person_id"] == i.person_id.as_str())
            .ok_or("my identity is not signed with my account key")?;
        self.api.remember_identity(&cur);
        if cur["home"]["identity_seq"].as_u64().unwrap_or(0)
            < id.resets.last().copied().unwrap_or(0) as u64
        {
            let home = sign_home(
                &id.person_id,
                cur["home"]["version"].as_i64().unwrap_or(0) + 1,
                &server,
                &local,
                id.keys.len() - 1,
                &iso(now),
                &a.sign_priv,
            );
            let r = self
                .call("PUT", "/v1/people/identity", Some(json!({ "home": home })))
                .await?;
            if !r.ok() && r.status != 409 {
                return Err(format!("PUT identity answered {}", r.status));
            }
        }
        self.adopt_me(&cur, now)
    }

    /// I am `ps_…` from here on: what is kept under the server's own id goes over to it.
    fn adopt_me(&mut self, mine: &Value, now: i64) -> Result<(), String> {
        let id = verify_identity(&mine["records"]).ok_or("my identity does not check")?;
        let local = self.local.clone().ok_or("no account")?;
        if self.me.as_deref() != Some(id.person_id.as_str()) {
            self.db.rename_person(&local, &id.person_id, now)?;
            self.me = Some(id.person_id.clone());
            self.remember_me()?;
            self.change(Change::Status);
        }
        Ok(())
    }

    /// Those I know who have a person id now (at the start, and when the contacts changed).
    pub async fn refresh_ids(&mut self, now: i64) -> Result<(), String> {
        if self.server.is_none() || !self.me.as_deref().is_some_and(is_person) {
            return Ok(());
        }
        let r = self.call("GET", "/v1/people/ids", None).await?;
        if !r.ok() {
            return Err(format!("ids answered {}", r.status));
        }
        for x in r.body["items"].as_array().cloned().unwrap_or_default() {
            let (Some(was), Some(person)) = (s(&x, "was"), s(&x, "person_id")) else {
                continue;
            };
            if Some(&was) == self.local.as_ref() || !is_person(&person) {
                continue;
            }
            if self.db.rename_person(&was, &person, now)? {
                self.change(Change::Contact(person.clone()));
                self.change(Change::Conversation(person));
            }
        }
        Ok(())
    }

    /// Who a list claims to be from really is them: the records check from the first on, make this
    /// very id, lead to the key the list is signed with, and go on from what was seen before (a
    /// server cannot take back or swap what it showed). None for an account without one yet.
    fn check_identity(
        &self,
        account: &str,
        list: &Value,
        identity: &Value,
    ) -> Result<Option<Identity>, ListErr> {
        if !is_person(account) {
            return Ok(None);
        }
        let bad = ListErr::Refused(ListRefused::Identity);
        let id = verify_identity(&identity["records"]).ok_or(bad.clone())?;
        let ok = id.person_id == account
            && list["account_sign_pub"] == id.key()
            && verify_home(&identity["home"], &id);
        let seen = self.db.kv(&identity_key(account));
        let goes_on = seen.is_none_or(|x| {
            let i = x["seq"].as_u64().unwrap_or(0) as usize;
            x["hash"] == record_hash(&identity["records"][i]).as_str()
        });
        if ok && goes_on {
            Ok(Some(id))
        } else {
            Err(bad)
        }
    }

    /// Keeps how far their identity was seen, and which server they are on (only ever a newer one).
    fn keep_identity(&self, account: &str, identity: &Value) -> Result<(), String> {
        let key = identity_key(account);
        let n = identity["records"].as_array().map_or(0, Vec::len);
        let Some(last) = n.checked_sub(1) else {
            return Ok(());
        };
        let home = &identity["home"];
        let old = self.db.kv(&key);
        let (server, version) = match &old {
            Some(o) if o["home_version"].as_i64() >= home["version"].as_i64() => {
                (o["server"].clone(), o["home_version"].clone())
            }
            _ => (home["server"].clone(), home["version"].clone()),
        };
        self.db.set_kv(
            &key,
            &json!({
                "seq": last, "hash": record_hash(&identity["records"][last]),
                "server": server, "home_version": version,
            }),
        )
    }

    /// The server they are on, as far as known; mine otherwise.
    fn server_of(&self, account: &str) -> Option<String> {
        let mine = self.server.clone()?;
        self.db
            .kv(&identity_key(account))
            .and_then(|x| s(&x, "server"))
            .or(Some(mine))
    }

    /// The ability a device must have for what I send.
    fn cap(&self) -> &'static str {
        if self.server.is_some() {
            PERSON_CAP
        } else {
            "people/1"
        }
    }

    /// What this computer can do: `clone/1` too where my clone lives.
    fn caps(&self) -> Vec<&'static str> {
        let mut v = PC_CAPS.to_vec();
        if self.server.is_some() {
            v.push(PERSON_CAP);
        }
        if crate::clone::home_here(&self.db, &self.device_id) {
            v.push("clone/1");
        }
        v
    }

    /// What this computer can do changed: registered again at the next look.
    pub(crate) fn register_again(&mut self) {
        self.register = true;
    }

    /// My account's email, as the server last said (only for the Mac's own page; never logged).
    pub fn own_email(&self) -> Option<&str> {
        self.email.as_deref()
    }

    /// My account and the key my own name and picture are sealed with ([`crate::clone`] opens them:
    /// the server is asked without holding this up).
    pub(crate) fn own_profile_key(&self) -> Option<(String, [u8; 32])> {
        Some((self.me.clone()?, self.account()?.profile_key))
    }

    fn my_entry(&self, now: i64) -> Value {
        let s = self.secrets.as_ref().expect("keys");
        json!({
            "device_id": self.device_id, "kind": "pc",
            "box_pub": s.box_pub_b64(), "sign_pub": s.sign_pub_b64(),
            "caps": self.caps(), "added_at": iso(now),
        })
    }

    /// The account keys in use (not ones still to be registered, not a stale one).
    fn account(&self) -> Option<&AccountSecrets> {
        self.secrets
            .as_ref()
            .filter(|s| s.account_note.is_none())
            .and_then(|s| s.account.as_ref())
    }

    fn note(&self) -> Option<&str> {
        self.secrets
            .as_ref()
            .and_then(|s| s.account_note.as_deref())
    }

    /// Keeps the account keys (and what they are) in the keychain; returns once they are kept.
    fn save_account(
        &mut self,
        a: Option<AccountSecrets>,
        note: Option<&str>,
    ) -> Result<(), String> {
        let s = self.secrets.as_mut().ok_or("no keys")?;
        s.account_note = a.as_ref().and(note.map(String::from));
        s.account = a;
        let copy = s.clone();
        self.store.save(&copy)
    }

    /// My own list as the server has it: none only when it says so (404, or no list); any other
    /// failure is an error, never "no devices".
    async fn fetch_own(&mut self) -> Result<Option<Value>, String> {
        let me = self.me.clone().ok_or("no account")?;
        let r = self
            .call("GET", &format!("/v1/people/device-list/{me}"), None)
            .await?;
        if r.status == 404 {
            return Ok(None);
        }
        if !r.ok() {
            return Err(format!("own device list answered {}", r.status));
        }
        self.pending = r.body["pending_devices"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let identity = r.body["identity"].clone();
        self.identity = (self.server.is_some() && !identity.is_null()).then_some(identity);
        let l = r.body["device_list"].clone();
        Ok((!l.is_null()).then_some(l))
    }

    /// My own list: fetched, checked, kept; this computer added when it has the account key.
    async fn refresh_own(&mut self, now: i64) -> Result<Status, String> {
        let me = self.me.clone().ok_or("no account")?;
        let Some(list) = self.fetch_own().await? else {
            // Seen one before: the server lost or hides it; not started again from nothing.
            if self.db.pin(&me).is_some() {
                return Err("my device list is gone from the server".into());
            }
            return self.become_first(now).await;
        };
        // Who I am first: the list says it, and what I keep of it goes by it.
        if let Some(i) = self.identity.clone() {
            self.adopt_me(&i, now)?;
        }
        let me = self.me.clone().ok_or("no account")?;
        match self.keep_list(&me, &list, now) {
            Ok(()) => {}
            Err(ListErr::Refused(ListRefused::KeyChanged)) => {
                // My account key was reset on another device.
                self.db
                    .log_security(now, "own_key_changed", Some(&me), None, None);
                self.db.forget_device_list(&me)?;
                self.keep_list(&me, &list, now)
                    .map_err(|e| format!("own list: {e}"))?;
            }
            Err(e) => return Err(format!("own list refused: {e}")),
        }
        let list_pub = s(&list, "account_sign_pub").unwrap_or_default();
        let held = self
            .secrets
            .as_ref()
            .and_then(|s| s.account.clone())
            .map(|a| a.sign_pub_b64() == list_pub);
        match (held, self.note()) {
            // Made here and the list is signed with it: the server took it after all.
            (Some(true), Some(UNREGISTERED)) | (Some(true), Some(STALE)) => {
                let a = self.secrets.as_ref().and_then(|s| s.account.clone());
                self.save_account(a, None)?;
            }
            // Made here, never taken, another device was first: never used, dropped.
            (Some(false), Some(UNREGISTERED)) => self.save_account(None, None)?,
            // Another key signs my list now: kept, not used, until the new one comes.
            (Some(false), None) => {
                let a = self.secrets.as_ref().and_then(|s| s.account.clone());
                self.save_account(a, Some(STALE))?;
            }
            _ => {}
        }
        if self.account().is_none() {
            self.ask_phones_for_keys();
            return Ok(Status::NeedKeys);
        }
        let mine = list_devices(&list);
        let me_listed = mine.iter().find(|(id, _)| id == &self.device_id);
        let keys = self.secrets.as_ref().expect("keys");
        let current = me_listed.is_some_and(|(_, k)| {
            k.box_pub == pocketpane_crypto::people::box_public(&keys.box_priv)
                && k.sign_pub == sign_public(&keys.sign_priv)
                && (self.server.is_none() || k.caps.iter().any(|c| c == PERSON_CAP))
        });
        self.ensure_identity(now).await?;
        // Whose list it is, for those who know me by my person id.
        let named = self.server.is_none() || s(&list, "person_id") == self.me;
        if !current || !named {
            let entry = self.my_entry(now);
            self.add_to_list(entry, now).await?;
        }
        Ok(Status::Ready)
    }

    /// No list for my account yet: this computer is the first device. The account key is kept in
    /// the keychain before it is offered (marked not registered), and the same one is offered
    /// again after a failure (the server answers 200 to the same key again); a 409 means another
    /// device was first, and this one is dropped.
    async fn become_first(&mut self, now: i64) -> Result<Status, String> {
        let keep = self.note() == Some(UNREGISTERED)
            || (self.note().is_none() && self.account().is_some());
        if !keep {
            self.save_account(Some(AccountSecrets::generate()?), Some(UNREGISTERED))?;
        }
        if self.note() == Some(UNREGISTERED) {
            let a = self
                .secrets
                .as_ref()
                .and_then(|s| s.account.clone())
                .ok_or("no account key")?;
            let put = self
                .call(
                    "PUT",
                    "/v1/people/account-key",
                    Some(json!({ "account_sign_pub": a.sign_pub_b64() })),
                )
                .await?;
            if put.status == 409 {
                self.save_account(None, None)?;
                self.ask_phones_for_keys();
                return Ok(Status::NeedKeys);
            }
            if !put.ok() {
                return Err(format!("PUT account-key answered {}", put.status));
            }
            self.save_account(Some(a), None)?;
        }
        self.ensure_identity(now).await?;
        let entry = self.my_entry(now);
        self.add_to_list(entry, now).await?;
        Ok(Status::Ready)
    }

    fn ask_phones_for_keys(&mut self) {
        let Some(s) = &self.secrets else { return };
        for phone in self.phones.paired() {
            self.phones.send(
                &phone,
                ToPhone::PeopleKeysRequest {
                    box_pub: s.box_pub_b64(),
                    sign_pub: s.sign_pub_b64(),
                },
            );
        }
    }

    /// Checks a list against what is remembered and keeps it.
    fn keep_list(&mut self, account: &str, list: &Value, now: i64) -> Result<(), ListErr> {
        if list["type"] != "device_list" || list["schema"] != 1 {
            return Err(ListErr::Shape);
        }
        let pin = self.db.pin(account);
        // My own from before I had a person id still says only the server's: it is mine all the
        // same, and is signed again with both.
        let whose = match (&self.me, &self.local) {
            (Some(m), Some(l)) if m == account && list["person_id"].is_null() => l,
            _ => account,
        };
        let new_pin =
            verify_device_list(list, whose, pin.as_ref(), None).map_err(ListErr::Refused)?;
        self.db
            .set_device_list(account, list, &new_pin, now)
            .map_err(ListErr::Db)
    }

    /// Changes my list: the server's latest fetched, `f` applied to its devices, signed one
    /// version above and uploaded; on a 409 (another device changed it meanwhile) fetched and
    /// merged again, never the old list with a new number. A failure to fetch is an error, never
    /// an empty list.
    async fn update_list(&mut self, now: i64, f: impl Fn(&mut Vec<Value>)) -> Result<i64, String> {
        let me = self.me.clone().ok_or("no account")?;
        let a = self.account().ok_or("no account key")?.clone();
        for _ in 0..4 {
            let (mut devices, server_v) = match self.fetch_own().await? {
                Some(l) => {
                    self.keep_list(&me, &l, now)
                        .map_err(|e| format!("own list: {e}"))?;
                    if s(&l, "account_sign_pub").as_deref() != Some(&a.sign_pub_b64()) {
                        return Err("my list is signed with another account key".into());
                    }
                    let v = l["version"].as_i64().unwrap_or(0);
                    (l["devices"].as_array().cloned().unwrap_or_default(), v)
                }
                None if self.db.pin(&me).is_some() => {
                    return Err("my device list is gone from the server".into());
                }
                None => (vec![], 0),
            };
            f(&mut devices);
            // Contacts read this list too: what my devices are called is not for them, only
            // whether each is a phone or a computer. (`name` stays: older versions ask for it.)
            for d in &mut devices {
                d["name"] = d["kind"].clone();
            }
            let version = server_v.max(self.db.pin(&me).map_or(0, |p| p.version)) + 1;
            let mut list = json!({
                "type": "device_list", "schema": 1, "account_id": self.local, "version": version,
                "issued_at": iso(now), "account_sign_pub": a.sign_pub_b64(), "devices": devices,
            });
            if is_person(&me) {
                list["person_id"] = json!(me);
            }
            let list = sign_device_list(list, &a.sign_priv);
            let r = self
                .call("PUT", "/v1/people/device-list", Some(list.clone()))
                .await?;
            if r.ok() {
                self.keep_list(&me, &list, now)
                    .map_err(|e| format!("own list: {e}"))?;
                return Ok(version);
            }
            if r.status != 409 {
                return Err(format!("PUT device-list answered {}", r.status));
            }
        }
        Err("PUT device-list: still conflicting".into())
    }

    /// Adds (or replaces) one device in my list.
    async fn add_to_list(&mut self, entry: Value, now: i64) -> Result<i64, String> {
        let id = s(&entry, "device_id").unwrap_or_default();
        self.update_list(now, move |devices| {
            devices.retain(|d| s(d, "device_id").as_deref() != Some(&id));
            devices.push(entry.clone());
        })
        .await
    }

    // ================================================================ keys with my own phones (protocol-sync 10.1)

    /// A paired phone asks for the account keys (`people.keys.request`): it is added to my list
    /// with the keys it registered, and gets them (`people.keys.share`).
    pub async fn phone_keys_request(
        &mut self,
        phone: &str,
        box_pub: &str,
        sign_pub: &str,
        now: i64,
    ) {
        if let Err(e) = self.share_with_phone(phone, box_pub, sign_pub, now).await {
            eprintln!("people: keys for a phone not shared: {e}");
        }
    }

    async fn share_with_phone(
        &mut self,
        phone: &str,
        box_pub: &str,
        sign_pub: &str,
        now: i64,
    ) -> Result<(), String> {
        if self.status != Status::Ready {
            return Err(format!("{:?}", self.status));
        }
        if !self.phones.paired().iter().any(|p| p == phone) {
            return Err("not a paired phone".into());
        }
        let me = self.me.clone().ok_or("no account")?;
        // The keys it registered: listed already, or registered and not listed yet.
        self.refresh_own(now).await?;
        let listed = self
            .db
            .device_list(&me)
            .map(|(l, _)| l)
            .unwrap_or(Value::Null);
        let same = |d: &Value| {
            s(d, "device_id").as_deref() == Some(phone)
                && s(d, "box_pub").as_deref() == Some(box_pub)
                && s(d, "sign_pub").as_deref() == Some(sign_pub)
        };
        let in_list = listed["devices"]
            .as_array()
            .is_some_and(|a| a.iter().any(same));
        let version = if in_list {
            listed["version"].as_i64().unwrap_or(0)
        } else {
            let Some(p) = self.pending.iter().find(|d| same(d)).cloned() else {
                self.db.log_security(
                    now,
                    "keys_request_unregistered",
                    Some(&me),
                    Some(phone),
                    None,
                );
                return Err("the phone's keys are not registered".into());
            };
            let entry = json!({
                "device_id": phone, "kind": "phone",
                "box_pub": box_pub, "sign_pub": sign_pub,
                "caps": p.get("caps").cloned().unwrap_or(json!(["people/1"])),
                "added_at": iso(now),
            });
            self.add_to_list(entry, now).await?
        };
        let a = self.account().ok_or("no account key")?;
        self.phones.send(
            phone,
            ToPhone::PeopleKeysShare(PeopleKeysShare {
                account_sign_priv: Secret(b64(&a.sign_priv)),
                profile_key: Secret(b64(&a.profile_key)),
                claim_key: Secret(b64(&a.claim_key)),
                device_list_version: version,
                profile_version: Some(self.my_profile_version()),
            }),
        );
        Ok(())
    }

    /// A paired phone hands this computer the account keys (`people.keys.share`): kept when the
    /// account key is the one my list is signed with; this computer is then added to the list.
    pub async fn phone_keys_share(&mut self, phone: &str, share: &PeopleKeysShare, now: i64) {
        if let Err(e) = self
            .take_keys(Some(phone), share_keys(share), share.profile_version, now)
            .await
        {
            eprintln!("people: keys from a phone not taken: {e}");
        }
    }

    async fn take_keys(
        &mut self,
        phone: Option<&str>,
        keys: Option<AccountSecrets>,
        profile_version: Option<i64>,
        now: i64,
    ) -> Result<(), String> {
        if let Some(p) = phone
            && !self.phones.paired().iter().any(|x| x == p)
        {
            return Err("not a paired phone".into());
        }
        let keys = keys.ok_or("keys are not 32 bytes")?;
        let me = self.me.clone().ok_or("no account")?;
        let list = self.fetch_own().await?.ok_or("no device list")?;
        if self.keep_list(&me, &list, now) == Err(ListErr::Refused(ListRefused::KeyChanged)) {
            // The new key after a reset: the list is taken as the first one.
            self.db.forget_device_list(&me)?;
        }
        self.keep_list(&me, &list, now)
            .map_err(|e| format!("own list: {e}"))?;
        if s(&list, "account_sign_pub").as_deref() != Some(&keys.sign_pub_b64()) {
            self.db
                .log_security(now, "keys_not_the_lists", Some(&me), phone, None);
            return Err("not the key my list is signed with".into());
        }
        // Only now is a stale key replaced.
        self.save_account(Some(keys), None)?;
        if let Some(v) = profile_version {
            self.db.set_kv(MY_PROFILE_VERSION, &json!(v))?;
        }
        let st = self.refresh_own(now).await?;
        self.set_status(st);
        Ok(())
    }

    // ================================================================ sending

    /// Queues a plaintext for `to` (another account, or me for `self.*`). `only_device`: only that
    /// device of mine (`self.device.challenge` / `.welcome`). Returns the message id.
    pub fn queue(
        &mut self,
        to: &str,
        plain: Value,
        push_class: &str,
        blob_ids: Vec<String>,
        only_device: Option<&str>,
        now: i64,
    ) -> Result<String, String> {
        self.queue_as(None, to, plain, push_class, blob_ids, only_device, now)
    }

    /// [`Node::queue`] under a message id of the caller's (what is asked for twice is one message:
    /// the caller looks whether it is there first).
    #[allow(clippy::too_many_arguments)]
    pub fn queue_as(
        &mut self,
        msg_id: Option<&str>,
        to: &str,
        plain: Value,
        push_class: &str,
        blob_ids: Vec<String>,
        only_device: Option<&str>,
        now: i64,
    ) -> Result<String, String> {
        self.queue_with(
            msg_id,
            to,
            plain,
            push_class,
            blob_ids,
            only_device,
            now,
            &|_, _| Ok(()),
        )
    }

    /// [`Node::queue_as`] for a message to someone else, with `also` (given the message's id) in the
    /// same transaction: both or neither.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn queue_with(
        &mut self,
        msg_id: Option<&str>,
        to: &str,
        mut plain: Value,
        push_class: &str,
        blob_ids: Vec<String>,
        only_device: Option<&str>,
        now: i64,
        also: &dyn Fn(&rusqlite::Connection, &str) -> Result<(), String>,
    ) -> Result<String, String> {
        let me = self.me.clone().ok_or("no account")?;
        let t = s(&plain, "type").ok_or("no type")?;
        // A matter's files (its attachments, a delivery's screenshots, a draft's card): named to the
        // service, or the other side could not fetch them and a draft's would go after a day.
        let blob_ids = if blob_ids.is_empty() && (t.starts_with("ask.") || t == "self.ask.draft") {
            super::files::blob_ids(&plain)
        } else {
            blob_ids
        };
        let kind = kind_of_type(&t).to_string();
        if !["chat", "ask", "contact", "self"].contains(&kind.as_str()) {
            return Err(format!("{t}: not a type of protocol-people"));
        }
        if (kind == "self") != (to == me) {
            return Err("self.* only to me, everything else not to me".into());
        }
        if let Some(m) = plain.as_object_mut() {
            m.entry("schema").or_insert(json!(1));
            m.entry("created_at").or_insert(json!(iso(now)));
            // Which language I read: what their side writes to me about the matter is in it. Not
            // known, nothing is said: a guess would have them write in it.
            if kind == "ask"
                && let Some(mine) = crate::clone::words::owner_known(&self.db)
            {
                m.entry("lang").or_insert(json!(mine.tag()));
            }
        }
        let msg_id = match msg_id {
            Some(id) => id.to_string(),
            None => new_id("m").map_err(|e| e.to_string())?,
        };
        let out = Outgoing {
            msg_id: msg_id.clone(),
            to_account: to.into(),
            kind: kind.clone(),
            plain: plain.to_string(),
            push_class: push_class.into(),
            blob_ids,
            only_device: only_device.map(String::from),
            dev_seq: None,
            tries: 0,
            next_ms: now,
            last_error: None,
            created_ms: now,
        };
        if kind == "self" || [crate::ask_log::TYPE, crate::ask_log::WANT].contains(&t.as_str()) {
            // A matter's window is no step of it and no sentence (crate::ask_log keeps it).
            self.db.queue(&out)?;
            // Counts here from now on (what I send to myself does not come back here).
            if t == crate::task_people::TYPE {
                crate::task_people::record(&self.db, &msg_id, &plain, None, now)?;
            }
            // What this computer tells my devices of a matter, kept as theirs is: the Mac's own
            // pages read it too (mac-contacts batch 3, `people::desk_ask`).
            if super::desk_ask::TOLD.contains(&t.as_str()) {
                let mut kept = plain.clone();
                kept["at"] = json!(now);
                let key = meta_key(&t, &plain, &self.device_id);
                let _ = self.db.put_self_meta(&key, &kept, now);
            }
        } else {
            let said = Message {
                from_account: me.clone(),
                msg_id: msg_id.clone(),
                peer: to.into(),
                dir: "out".into(),
                kind,
                r#type: Some(t),
                from_device: Some(self.device_id.clone()),
                server_ms: None,
                sent_at: Some(iso(now)),
                ask_id: ask_id_of(&plain),
                by: s(&plain, "by"),
                status: "sending".into(),
                plain: Some(plain),
                seq: None,
                got_ms: now,
            };
            self.db
                .queue_said_with(&out, &said, &|c| also(c, &msg_id))?;
            self.change(Change::Conversation(to.into()));
        }
        Ok(msg_id)
    }

    /// Says something to a contact (`chat.say`, `by: human`); `ask_id`: the matter it hangs on
    /// (CC-405: what is typed in the main conversation hangs on none).
    pub fn say(
        &mut self,
        to: &str,
        text: &str,
        ask_id: Option<&str>,
        now: i64,
    ) -> Result<String, String> {
        let mut p = json!({ "type": "chat.say", "text": text, "by": "human" });
        if let Some(a) = ask_id {
            p["context"] = json!({ "ask_id": a });
        }
        self.queue(to, p, "people_msg", vec![], None, now)
    }

    /// Ignores a matter, or takes it back: marked here and told to my
    /// other devices (`self.ask.ignore`); never sent to the other person.
    pub fn ignore_ask(&mut self, ask_id: &str, ignored: bool, now: i64) -> Result<(), String> {
        let me = self.me.clone().ok_or("no account")?;
        let p = json!({ "type": "self.ask.ignore", "ask_id": ask_id, "ignored": ignored });
        crate::ask::take_ignore(&self.db, &p, now)?;
        self.queue(&me, p, "none", vec![], None, now)?;
        self.change(Change::Ask(ask_id.into()));
        Ok(())
    }

    /// Sends what is due, in the order queued; one person's next message waits for the one
    /// before it (the receiver counts them).
    pub async fn flush(&mut self, now: i64) {
        // Waiting for the keys, only the steps of joining go (3.2: registered, not yet listed).
        let joining = self.status == Status::NeedKeys;
        if self.status != Status::Ready && !joining {
            return;
        }
        let mut waiting: HashSet<String> = HashSet::new();
        for o in self.db.outbox() {
            if waiting.contains(&o.to_account) {
                continue;
            }
            if joining && !o.plain.contains("\"type\":\"self.device.") {
                continue;
            }
            if o.next_ms > now {
                waiting.insert(o.to_account.clone());
                continue;
            }
            // What my clone wrote by itself: asked at the moment it goes whether it still may (I
            // may have gone offline, answered myself, woken it on another computer meanwhile).
            if o.kind == "chat" && crate::clone::is_auto(&self.db, &o.msg_id) {
                match crate::clone::still(self, &o, now).await {
                    Some(true) => {}
                    Some(false) => continue,
                    None => {
                        self.later(&o, now, "clone", None);
                        waiting.insert(o.to_account.clone());
                        continue;
                    }
                }
            }
            match self.send_one(&o, now).await {
                Sent::Done => {}
                Sent::Later => {
                    waiting.insert(o.to_account.clone());
                }
            }
        }
    }

    async fn send_one(&mut self, o: &Outgoing, now: i64) -> Sent {
        let Some(me) = self.me.clone() else {
            return Sent::Later;
        };
        let dev_seq = match o.dev_seq {
            Some(n) => n,
            None => match self.alloc_seq(&me, &o.to_account) {
                Ok(n) => {
                    if let Err(e) = self.db.set_outgoing_seq(&o.msg_id, n) {
                        // Not fixed to it: given back, tried again with the next number.
                        let _ = self.db.release_out_seq(&o.to_account, n);
                        return self.later(o, now, &e, None);
                    }
                    n
                }
                Err(e) => return self.later(o, now, &e, None),
            },
        };
        let r = match self.try_send(o, dev_seq, now).await {
            Ok(r) => r,
            // Nobody to send to (no list): given up.
            Err(e) if e == "unreachable" => return self.give_up(o, &me, dev_seq, "unreachable"),
            // A new account key the person has not accepted: it waits (the page: "I can send as usual"),
            // and goes when they tap "Got it" (sent again only then).
            Err(e) if e == "key_changed" => return self.later(o, now, "key_changed", Some(600)),
            Err(e) if e == NEEDS_UPDATE => return self.wait_for_update(o, &me, now),
            Err(e) => {
                super::contacts::note_answer(None);
                return self.later(o, now, &e, None);
            }
        };
        // Whether the network and the agreement hold, for the Mac's page.
        super::contacts::note_answer(Some(r.status));
        match r.status {
            409 if r.code() == NEEDS_UPDATE => self.wait_for_update(o, &me, now),
            200..=299 => {
                let _ = self.db.unqueue(&o.msg_id);
                if o.kind != "self" {
                    let seq = r.body["seq"].as_i64().unwrap_or(0);
                    let at = r.body["server_ms"].as_i64().unwrap_or(now);
                    let _ = self.db.set_sent(&me, &o.msg_id, seq, at);
                    self.change(Change::Conversation(o.to_account.clone()));
                }
                // Only what the server took counts in a matter (6.2: by the server's time).
                if let Ok(p) = serde_json::from_str::<Value>(&o.plain) {
                    if s(&p, "type").as_deref() == Some(crate::task_people::TYPE) {
                        // When it counts from, as my other devices see it.
                        let at = r.body["server_ms"].as_i64().unwrap_or(now);
                        let kept =
                            crate::task_people::record(&self.db, &o.msg_id, &p, Some(at), now);
                        if let Err(err) = kept {
                            eprintln!("people: who is in a window not kept: {err}");
                        }
                    }
                    if s(&p, "type").as_deref() == Some("self.ask.event") {
                        // A web visitor's matter: its events live only in these (protocol 9), so
                        // this device keeps its own too, as my other devices keep theirs.
                        let at = r.body["server_ms"].as_i64().unwrap_or(now);
                        let _ = self.db.insert_message(&Message {
                            from_account: me.clone(),
                            msg_id: o.msg_id.clone(),
                            peer: me.clone(),
                            dir: "in".into(),
                            kind: "self".into(),
                            r#type: Some("self.ask.event".into()),
                            from_device: Some(self.device_id.clone()),
                            server_ms: Some(at),
                            sent_at: Some(iso(now)),
                            ask_id: ask_id_of(&p),
                            by: None,
                            status: "ok".into(),
                            plain: Some(p.clone()),
                            seq: r.body["seq"].as_i64(),
                            got_ms: now,
                        });
                    }
                    self.refold_for(&o.to_account, &o.kind, &p, now);
                }
                Sent::Done
            }
            404 => self.give_up(o, &me, dev_seq, "unreachable"),
            400 => {
                eprintln!("people: the server refused a {} message (400)", o.kind);
                self.give_up(o, &me, dev_seq, "failed")
            }
            428 => {
                // The terms are to be accepted first: kept, tried again every 10 minutes.
                if o.kind != "self" {
                    let _ = self
                        .db
                        .set_message_status(&me, &o.msg_id, "terms_required", None);
                }
                self.later(o, now, "terms_required", Some(600))
            }
            429 if r.code() != "rate" => self.give_up(o, &me, dev_seq, "limit"),
            429 => {
                let wait = r.retry_after.unwrap_or(30);
                self.later(o, now, "rate", Some(wait))
            }
            st => self.later(o, now, &format!("answered {st}"), r.retry_after),
        }
    }

    /// One try: built, sent; a stale list fetched again and tried once more.
    async fn try_send(&mut self, o: &Outgoing, dev_seq: u64, now: i64) -> Result<Reply, String> {
        // No copy at all: every device of theirs runs a version that cannot take it. Looked at
        // again on the server first (they may have updated since), and never sent empty: the
        // server would call that a bad request and the words would be given up.
        let none = |b: &Value| b["copies"].as_object().is_none_or(|c| c.is_empty());
        let body = self.build(o, dev_seq, false, now).await?;
        if o.kind == "self" || !none(&body) {
            let mut r = self
                .call("POST", "/v1/people/send", Some(body.clone()))
                .await?;
            // A matter's file the service no longer keeps (a draft left for long, handed to someone
            // else after a month): the matter itself still goes, the file reads as expired there.
            if r.status == 400 && !o.blob_ids.is_empty() && o.kind != "chat" {
                let mut bare = body;
                if let Some(m) = bare.as_object_mut() {
                    m.remove("blob_ids");
                }
                r = self.call("POST", "/v1/people/send", Some(bare)).await?;
            }
            if r.status != 409 || !matches!(r.code(), "stale_device_list" | NEEDS_UPDATE) {
                return Ok(r);
            }
        }
        let body = self.build(o, dev_seq, true, now).await?;
        if o.kind != "self" && none(&body) {
            return Err(NEEDS_UPDATE.into());
        }
        self.call("POST", "/v1/people/send", Some(body)).await
    }

    /// Their CouchShip is too old for it: kept, and it goes by itself once they have updated.
    fn wait_for_update(&mut self, o: &Outgoing, me: &str, now: i64) -> Sent {
        let _ = self
            .db
            .set_message_status(me, &o.msg_id, NEEDS_UPDATE, None);
        self.change(Change::Conversation(o.to_account.clone()));
        self.later(o, now, NEEDS_UPDATE, Some(300))
    }

    /// Not sent and not to be tried again: marked; its running number goes to the next one (the
    /// server never took it, so the receiver would see a skip that is none).
    fn give_up(&mut self, o: &Outgoing, me: &str, dev_seq: u64, status: &str) -> Sent {
        let _ = self.db.unqueue(&o.msg_id);
        let _ = self.db.release_out_seq(&o.to_account, dev_seq);
        if o.kind != "self" {
            let _ = self.db.set_message_status(me, &o.msg_id, status, None);
            self.change(Change::Conversation(o.to_account.clone()));
        }
        Sent::Done
    }

    /// Taken back before it went. A try whose answer was lost may have reached the server, so its
    /// number is not given to another message then (that one would look like a rewind and be lost).
    pub(crate) fn withdraw(&mut self, o: &Outgoing) -> Result<(), String> {
        let me = self.me.clone().ok_or("no account")?;
        self.db.unqueue(&o.msg_id)?;
        if let Some(n) = o.dev_seq.filter(|_| o.tries == 0) {
            self.db.release_out_seq(&o.to_account, n)?;
        }
        self.db
            .set_message_status(&me, &o.msg_id, "withdrawn", None)?;
        self.change(Change::Conversation(o.to_account.clone()));
        Ok(())
    }

    /// Tried again later: 2, 4, 8 … seconds, at most 5 minutes (or as the server says).
    fn later(&mut self, o: &Outgoing, now: i64, why: &str, after_s: Option<u64>) -> Sent {
        let tries = o.tries + 1;
        let wait_ms = after_s.map_or_else(
            || (1_000i64 << tries.min(9)).min(300_000),
            |s| (s as i64).saturating_mul(1000),
        );
        let _ = self.db.retry_later(&o.msg_id, tries, now + wait_ms, why);
        Sent::Later
    }

    /// The request body: one copy for each device of the receiver (with [`Node::cap`]; `ask/1` for a
    /// matter), and one for each other device of mine (`to_account` still the receiver, so my
    /// devices know whose conversation it is and count it the same way).
    async fn build(
        &mut self,
        o: &Outgoing,
        dev_seq: u64,
        fresh: bool,
        now: i64,
    ) -> Result<Value, String> {
        let me = self.me.clone().ok_or("no account")?;
        let secrets = self.secrets.clone().ok_or("no keys")?;
        // To my own devices the server cannot check the copies (a challenge goes to one device
        // only): my list is fetched fresh, so a device added elsewhere is not left out.
        let own_fresh = fresh || (o.kind == "self" && o.only_device.is_none());
        let own = self.list_of(&me, own_fresh, now).await?;
        let cap = self.cap();
        let mine: Vec<(String, DeviceKeys)> = list_devices(&own)
            .into_iter()
            .filter(|(id, k)| id != &self.device_id && k.caps.iter().any(|c| c == cap))
            .collect();
        let (targets, version, self_copies) = if o.kind == "self" {
            let targets = match &o.only_device {
                Some(d) => {
                    let mut all = list_devices(&own);
                    all.extend(self.pending.iter().filter_map(|p| device_keys(p, true)));
                    all.into_iter().filter(|(id, _)| id == d).take(1).collect()
                }
                None => mine.clone(),
            };
            (targets, own["version"].as_i64().unwrap_or(0), vec![])
        } else {
            let theirs = self.list_of(&o.to_account, fresh, now).await?;
            let targets: Vec<(String, DeviceKeys)> = list_devices(&theirs)
                .into_iter()
                .filter(|(_, k)| {
                    k.caps.iter().any(|c| c == cap)
                        && (o.kind != "ask" || k.caps.iter().any(|c| c == "ask/1"))
                })
                .collect();
            (targets, theirs["version"].as_i64().unwrap_or(0), mine)
        };
        let from = DeviceSecrets {
            box_priv: secrets.box_priv,
            sign_priv: secrets.sign_priv,
        };
        let plain = self.fill(o)?;
        // The window I said it in is for my own devices only.
        let for_them = without_window(&plain);
        // With a person id the envelope says each device's own id and both servers.
        let servers = self
            .server
            .clone()
            .and_then(|mine| Some((mine, self.server_of(&o.to_account)?)));
        let on_wire = |id: &str, k: &DeviceKeys| match servers {
            Some(_) => device_key_id(&k.sign_pub),
            None => id.to_string(),
        };
        let from_device = match servers {
            Some(_) => device_key_id(&sign_public(&secrets.sign_priv)),
            None => self.device_id.clone(),
        };
        let seal = |to_device: &str, k: &DeviceKeys, plain: &str| -> Result<String, String> {
            let e = seal_envelope(
                SealHead {
                    msg_id: o.msg_id.clone(),
                    kind: o.kind.clone(),
                    from_account: me.clone(),
                    from_device: from_device.clone(),
                    to_account: o.to_account.clone(),
                    to_device: to_device.into(),
                    sent_at: iso(o.created_ms),
                    dev_seq,
                    servers: servers.clone(),
                },
                plain.as_bytes(),
                &from,
                &k.box_pub,
            )
            .map_err(|e| e.to_string())?;
            Ok(b64(&serde_json::to_vec(&e).expect("json")))
        };
        let mut copies = serde_json::Map::new();
        for (id, k) in &targets {
            let p = if o.kind == "self" { &plain } else { &for_them };
            let id = on_wire(id, k);
            copies.insert(id.clone(), json!(seal(&id, k, p)?));
        }
        let mut selfs = serde_json::Map::new();
        for (id, k) in &self_copies {
            let id = on_wire(id, k);
            selfs.insert(id.clone(), json!(seal(&id, k, &plain)?));
        }
        let mut body = json!({
            "to_account": o.to_account, "msg_id": o.msg_id, "kind": o.kind,
            "device_list_version": version, "copies": copies, "self_copies": selfs,
            "push_class": o.push_class,
        });
        if !o.blob_ids.is_empty() {
            body["blob_ids"] = json!(o.blob_ids);
        }
        Ok(body)
    }

    /// An account's device list: the one kept, or fetched (`fresh`, or none kept) and checked.
    /// A changed account key is refused: the person gets "{name} changed phone or reset their keys" and
    /// nothing is sent to or taken from the new key until they accept it. A failure to fetch
    /// ([`Look::Failed`]) is told apart from a list that says no.
    /// The same for somebody whose code my phone scanned (`scanned_fpr`): a key that is not the one
    /// on their screen is never used, whoever was seen first.
    async fn list_of(&mut self, account: &str, fresh: bool, now: i64) -> Result<Value, Look> {
        let want = scanned(&self.db, account);
        let kept = self.db.device_list(account);
        let wrong = !want.is_empty()
            && kept
                .as_ref()
                .is_some_and(|(_, p)| !is_one_of(&p.account_sign_pub, &want));
        if !fresh
            && !wrong
            && let Some((l, _)) = kept
        {
            return Ok(l);
        }
        // The right one is kept and they made a new account key since: a changed key, as with anybody.
        let first = wrong || self.db.pin(account).is_none();
        let r = self
            .call("GET", &format!("/v1/people/device-list/{account}"), None)
            .await
            .map_err(Look::Failed)?;
        let own = Some(account) == self.me.as_deref();
        if r.status == 404 && !own {
            return Err(Look::Unreachable);
        }
        if !r.ok() {
            return Err(Look::Failed(format!("device list answered {}", r.status)));
        }
        let list = r.body["device_list"].clone();
        let identity = r.body["identity"].clone();
        if list.is_null() {
            return Err(if own {
                Look::Failed("my device list is missing".into())
            } else {
                Look::Unreachable
            });
        }
        if own {
            self.pending = r.body["pending_devices"]
                .as_array()
                .cloned()
                .unwrap_or_default();
        }
        if !own {
            match self.check_identity(account, &list, &identity) {
                Ok(None) => {}
                Ok(Some(id)) => {
                    // Their own keys lead from the one known to this one: no question to ask. A
                    // reset by email is none of theirs and stays a changed key.
                    if let Some((l, p)) = self.db.device_list(account)
                        && p.account_sign_pub != id.key()
                        && id.continues(&p.account_sign_pub)
                    {
                        let pin = Pin {
                            account_sign_pub: id.key().into(),
                            ..p
                        };
                        self.db
                            .set_device_list(account, &l, &pin, now)
                            .map_err(Look::Failed)?;
                    }
                }
                Err(e) => {
                    self.db
                        .log_security(now, &format!("list_{e}"), Some(account), None, None);
                    // As with a list older than one seen: the kept one is used.
                    return match self.db.device_list(account) {
                        Some((l, _)) if !wrong => Ok(l),
                        _ => Err(Look::Refused(e.to_string())),
                    };
                }
            }
        }
        if !want.is_empty() && !own {
            let warned = self.db.contact(account).is_some_and(|(_, w)| w == 2);
            let same = is_one_of(list["account_sign_pub"].as_str().unwrap_or(""), &want);
            if !same && first {
                self.db
                    .set_key_warning(account, 2, now)
                    .map_err(Look::Failed)?;
                if !warned {
                    self.db
                        .log_security(now, "scanned_key_mismatch", Some(account), None, None);
                    self.change(Change::Contact(account.into()));
                }
                return Err(Look::KeyChanged);
            }
            if same && (wrong || warned) {
                // The very key that was on their screen: whatever was taken before is no longer it.
                verify_device_list(&list, account, None, None)
                    .map_err(|e| Look::Refused(ListErr::Refused(e).to_string()))?;
                self.db.forget_device_list(account).map_err(Look::Failed)?;
                self.db
                    .set_key_warning(account, 0, now)
                    .map_err(Look::Failed)?;
                self.change(Change::Contact(account.into()));
            }
        }
        match self.keep_list(account, &list, now) {
            Ok(()) => {
                if !own && is_person(account) {
                    self.keep_identity(account, &identity)
                        .map_err(Look::Failed)?;
                }
                Ok(list)
            }
            Err(ListErr::Db(e)) => Err(Look::Failed(e)),
            Err(ListErr::Refused(ListRefused::KeyChanged)) if !own => {
                self.db
                    .set_key_warning(account, 2, now)
                    .map_err(Look::Failed)?;
                self.db
                    .log_security(now, "account_key_changed", Some(account), None, None);
                self.change(Change::Contact(account.into()));
                Err(Look::KeyChanged)
            }
            Err(e) => {
                self.db
                    .log_security(now, &format!("list_{e}"), Some(account), None, None);
                // A list older than one seen (the server held it back): the kept one is used.
                match self.db.device_list(account) {
                    Some((l, _)) if e == ListErr::Refused(ListRefused::Rollback) => Ok(l),
                    _ => Err(Look::Refused(e.to_string())),
                }
            }
        }
    }

    /// The person accepted a contact's new account key ("Got it" on "Key changed"): the next
    /// list is taken as the first one, and what came from the new key meanwhile (held) is
    /// checked again and taken in.
    pub async fn accept_new_key(&mut self, account: &str, now: i64) -> Result<usize, String> {
        // Kept first: an interrupted taking in goes on by itself (every poll and tick).
        self.db.set_kv(&accepted_key(account), &json!(now))?;
        self.db.forget_device_list(account)?;
        self.bad_sig
            .retain(|k, _| !k.starts_with(&format!("{account}|")));
        for o in self.db.outbox() {
            if o.to_account == account && o.last_error.as_deref() == Some("key_changed") {
                self.db.retry_later(&o.msg_id, o.tries, now, "")?;
            }
        }
        self.take_held(account, now).await
    }

    /// My phone scanned a code of theirs (the first time, or again in person): the key this
    /// computer uses is checked against it. The same: what waited goes on (what is held is taken in
    /// with the next round, [`Self::retry_held`]).
    async fn check_scanned(&mut self, account: &str, now: i64) -> Result<(), String> {
        if scanned(&self.db, account).is_empty() {
            return Ok(());
        }
        // Warned of before: the kept list may be the very one, looked at again all the same.
        let warned = self.db.contact(account).is_some_and(|(_, w)| w == 2);
        match self.list_of(account, warned, now).await {
            Ok(_) => {
                for o in self.db.outbox() {
                    if o.to_account == account && o.last_error.as_deref() == Some("key_changed") {
                        self.db.retry_later(&o.msg_id, o.tries, now, "")?;
                    }
                }
                Ok(())
            }
            // Not reached: looked at again with the next message to or from them.
            Err(_) => Ok(()),
        }
    }

    /// Takes in what is held from an account; the warning goes only when all of it is in.
    async fn take_held(&mut self, account: &str, now: i64) -> Result<usize, String> {
        let mut n = 0;
        for (msg_id, item) in self.db.held(account) {
            self.ingest(&item, now).await?;
            self.db.unhold(account, &msg_id)?;
            n += 1;
        }
        self.db.set_key_warning(account, 0, now)?;
        self.db.set_kv(&accepted_key(account), &Value::Null)?;
        self.change(Change::Contact(account.into()));
        if n > 0 {
            self.change(Change::Conversation(account.into()));
        }
        Ok(n)
    }

    /// Held messages of a person whose new key was accepted (or who has no warning any more), not
    /// all taken in yet (the network went away halfway): taken in now.
    pub async fn retry_held(&mut self, now: i64) {
        for account in self.db.held_accounts() {
            let accepted = self
                .db
                .kv(&accepted_key(&account))
                .is_some_and(|v| !v.is_null());
            let warned = self.db.contact(&account).is_some_and(|(_, w)| w == 2);
            if !accepted && warned {
                continue;
            }
            if let Err(e) = self.take_held(&account, now).await {
                eprintln!("people: held messages not taken in yet: {e}");
                return;
            }
        }
    }

    // ================================================================ reading the mailbox

    /// Reads the mailbox from where it was left, keeps everything, then acknowledges.
    pub async fn poll(&mut self, now: i64) -> Result<usize, String> {
        if self.me.is_none() || self.secrets.is_none() {
            return Ok(0);
        }
        let n = self.read_inbox(now).await?;
        self.retry_held(now).await;
        Ok(n)
    }

    async fn read_inbox(&mut self, now: i64) -> Result<usize, String> {
        let mut n = 0;
        for _ in 0..50 {
            let after = self.db.cursor(&self.device_id);
            let r = self
                .call(
                    "GET",
                    &format!("/v1/people/inbox?after={after}&limit=100"),
                    None,
                )
                .await?;
            if !r.ok() {
                return Err(format!("inbox answered {}", r.status));
            }
            let items = r.body["items"].as_array().cloned().unwrap_or_default();
            let mut upto = after;
            let mut failed = None;
            for it in &items {
                let seq = it["seq"].as_i64().unwrap_or(0);
                if seq <= upto {
                    continue;
                }
                // Not kept (a list that could not be fetched, the ledger): this round stops here,
                // and this one and what follows are not acknowledged (3.9).
                if let Err(e) = self.ingest(it, now).await {
                    failed = Some(e);
                    break;
                }
                if let Err(e) = self.db.set_cursor(&self.device_id, seq) {
                    failed = Some(e);
                    break;
                }
                upto = seq;
                n += 1;
            }
            if upto > after {
                let ack = self
                    .call(
                        "POST",
                        "/v1/people/inbox/ack",
                        Some(json!({ "upto_seq": upto })),
                    )
                    .await?;
                if !ack.ok() {
                    eprintln!("people: ack answered {}", ack.status);
                }
            }
            if let Some(e) = failed {
                return Err(e);
            }
            if r.body["more"] != json!(true) || items.is_empty() {
                break;
            }
        }
        Ok(n)
    }

    /// The keys of a sending device: in its account's checked list (fetched again once when it is
    /// not there: a new device); for me also my registered, not yet listed devices. Not listed
    /// and could not be fetched are two different answers: the second is an error.
    async fn sender(&mut self, account: &str, device: &str, now: i64) -> Result<Found, String> {
        let mine = Some(account) == self.me.as_deref();
        let find = |node: &Self, list: &Value| {
            // Version 2 envelopes say the device's own id, older ones the server's.
            let is = |(id, k): &(String, DeviceKeys)| {
                id == device || (device.starts_with("dk_") && device_key_id(&k.sign_pub) == device)
            };
            list_devices(list).into_iter().find(is).or_else(|| {
                if !mine {
                    return None;
                }
                node.pending
                    .iter()
                    .filter_map(|p| device_keys(p, true))
                    .find(is)
            })
        };
        match self.list_of(account, false, now).await {
            Ok(l) => {
                if let Some((id, k)) = find(self, &l) {
                    return Ok(Found::Keys(id, k));
                }
            }
            Err(Look::KeyChanged) => return Ok(Found::KeyChanged),
            Err(Look::Failed(e)) => return Err(e),
            Err(Look::Unreachable | Look::Refused(_)) => {}
        }
        match self.list_of(account, true, now).await {
            Ok(l) => Ok(find(self, &l).map_or(Found::NotListed, |(id, k)| Found::Keys(id, k))),
            Err(Look::KeyChanged) => Ok(Found::KeyChanged),
            Err(Look::Failed(e)) => Err(e),
            Err(Look::Unreachable | Look::Refused(_)) => Ok(Found::NotListed),
        }
    }

    /// What somebody said in the server's own ids (`a_…`), said by person id where that is known.
    fn by_person(&self, v: Value) -> Value {
        match v {
            Value::String(t) if t.len() == 26 && t.starts_with("a_") => {
                Value::String(self.db.person_was(&t).unwrap_or(t))
            }
            Value::Array(a) => a.into_iter().map(|x| self.by_person(x)).collect(),
            Value::Object(m) => m.into_iter().map(|(k, x)| (k, self.by_person(x))).collect(),
            v => v,
        }
    }

    async fn ingest(&mut self, it: &Value, now: i64) -> Result<(), String> {
        let seq = it["seq"].as_i64();
        let server_ms = it["server_ms"].as_i64();
        let env_v = match &it["envelope"] {
            Value::String(t) => unb64(t)
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .unwrap_or(Value::Null),
            v => v.clone(),
        };
        let Ok(wire) = serde_json::from_value::<PeopleEnvelope>(env_v) else {
            self.db.log_security(now, "bad_envelope", None, None, None);
            return Ok(());
        };
        // Version 1 says the server's own ids: checked and opened as it came, then everybody in it
        // goes by the person id. (From those who have not updated, or sent before I did.)
        let mut e = wire.clone();
        if e.v == PEOPLE_V {
            for a in [&mut e.from_account, &mut e.to_account] {
                if let Some(p) = self.db.person_was(a) {
                    *a = p;
                }
            }
        }
        let servers_ok = [&e.from_server, &e.to_server]
            .iter()
            .all(|s| s.as_deref().is_some_and(is_server));
        if e.v != PEOPLE_V && !(e.v == PEOPLE_V2 && servers_ok) {
            // A newer envelope: nothing here can check it (CC-438: an old build does not break).
            self.db.log_security(
                now,
                "unknown_envelope_version",
                Some(&e.from_account),
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        }
        let my_key = self
            .secrets
            .as_ref()
            .map(|s| device_key_id(&sign_public(&s.sign_priv)));
        let here = |d: &str| {
            if e.v == PEOPLE_V2 {
                Some(d) == my_key.as_deref()
            } else {
                d == self.device_id
            }
        };
        if !here(&e.to_device) {
            self.db.log_security(
                now,
                "not_for_this_device",
                Some(&e.from_account),
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        }
        if it["sealed_by"] == "server" || e.from_device == "svc:web" || e.from_account == "svc:web"
        {
            return self.ingest_web(&e, &wire, seq, server_ms, now);
        }
        let me = self.me.clone().ok_or("no account")?;
        let mine = e.from_account == me;
        // Who may send what to whom (protocol-people 6): `self` only among my devices; a copy of
        // what another device of mine said is addressed to the other person.
        let addressed = if mine {
            (e.kind == "self") == (e.to_account == me) && !here(&e.from_device)
        } else {
            e.kind != "self" && e.to_account == me
        };
        if !addressed {
            self.db.log_security(
                now,
                "misaddressed",
                Some(&e.from_account),
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        }
        let peer = if !mine {
            e.from_account.clone()
        } else if e.kind == "self" {
            me.clone()
        } else {
            e.to_account.clone()
        };
        if self.db.has_message(&e.from_account, &e.msg_id) {
            return Ok(());
        }
        let k = match self.sender(&e.from_account, &e.from_device, now).await? {
            Found::Keys(id, k) => {
                // The ledger and what is said of devices know them by the server's id.
                e.from_device = id;
                k
            }
            Found::NotListed => {
                self.db.log_security(
                    now,
                    "unknown_device",
                    Some(&e.from_account),
                    Some(&e.from_device),
                    Some(&e.msg_id),
                );
                return Ok(());
            }
            Found::KeyChanged => {
                // Kept as it came until the person accepts the new key (then checked again).
                self.db.hold(&e.from_account, &e.msg_id, it, now)?;
                self.db.log_security(
                    now,
                    "held_key_changed",
                    Some(&e.from_account),
                    Some(&e.from_device),
                    Some(&e.msg_id),
                );
                return Ok(());
            }
        };
        let secrets = self.secrets.clone().ok_or("no keys")?;
        let sig_key = format!("{}|{}", e.from_account, e.from_device);
        let plain = match open_envelope(&wire, &secrets.box_priv, &k.box_pub, &k.sign_pub) {
            Ok(p) => {
                self.bad_sig.remove(&sig_key);
                if wire.v == PEOPLE_V {
                    self.by_person(p)
                } else {
                    p
                }
            }
            Err(PeopleError::BadSig) => {
                let n = self.bad_sig.entry(sig_key).or_insert(0);
                *n += 1;
                let warn = *n >= BAD_SIG_WARN;
                self.db.log_security(
                    now,
                    "bad_sig",
                    Some(&e.from_account),
                    Some(&e.from_device),
                    Some(&e.msg_id),
                );
                if warn && !mine {
                    self.db.set_key_warning(&e.from_account, 1, now)?;
                    self.change(Change::Contact(e.from_account.clone()));
                }
                // "A message could not be received, ask them to resend", nothing of it kept; under its own id, so
                // the real one with this id still comes in.
                self.db.insert_message(&Message {
                    from_account: e.from_account.clone(),
                    msg_id: format!("badsig:{}", e.msg_id),
                    peer: peer.clone(),
                    dir: "in".into(),
                    kind: "local".into(),
                    r#type: None,
                    from_device: Some(e.from_device.clone()),
                    server_ms,
                    sent_at: None,
                    ask_id: None,
                    by: None,
                    status: "unreadable".into(),
                    plain: Some(json!({ "unreadable": "bad_sig" })),
                    seq,
                    got_ms: now,
                })?;
                self.change(Change::Conversation(peer));
                return Ok(());
            }
            Err(PeopleError::KindMismatch) => {
                self.db.log_security(
                    now,
                    "kind_mismatch",
                    Some(&e.from_account),
                    Some(&e.from_device),
                    Some(&e.msg_id),
                );
                return Ok(());
            }
            Err(err) => {
                // Signed by the sender, not readable here: the conversation shows "A message could not be received".
                self.db.log_security(
                    now,
                    err.code(),
                    Some(&e.from_account),
                    Some(&e.from_device),
                    Some(&e.msg_id),
                );
                self.db.insert_message(&Message {
                    from_account: e.from_account.clone(),
                    msg_id: e.msg_id.clone(),
                    peer: peer.clone(),
                    dir: if mine { "out" } else { "in" }.into(),
                    kind: e.kind.clone(),
                    r#type: None,
                    from_device: Some(e.from_device.clone()),
                    server_ms,
                    sent_at: Some(e.sent_at.clone()),
                    ask_id: None,
                    by: None,
                    status: "unreadable".into(),
                    plain: Some(json!({ "unreadable": err.code() })),
                    seq,
                    got_ms: now,
                })?;
                self.change(Change::Conversation(peer));
                return Ok(());
            }
        };
        let t = s(&plain, "type").unwrap_or_default();
        // A registered, not yet listed device of mine may only ask to join (3.2).
        if k.pending && t != "self.device.join" && t != "self.device.reveal" {
            self.db.log_security(
                now,
                "pending_device_sent",
                Some(&me),
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        }
        // My own devices' `self.*`: some go to one device only (a challenge, a welcome), so their
        // numbers skip for the others; repeats are dropped by the message id alone.
        if mine && e.kind == "self" {
            return self
                .handle(&e, plain, &t, &peer, mine, seq, server_ms, now)
                .await;
        }
        // The sender device's running number for this account: the first one seen is where it
        // starts (a new device, a new contact: no skips before it); a rewind is dropped; a skip is
        // remembered, and filled in when the late one comes.
        let n = e.dev_seq;
        if n == 0 {
            self.db.log_security(
                now,
                "no_dev_seq",
                Some(&e.from_account),
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        }
        let (max, missing) = match self.db.dev_seq(&e.from_device, &e.to_account) {
            None => (n, BTreeMap::new()),
            Some((mut max, mut missing)) => {
                if n > max {
                    let from = (max + 1).max(n.saturating_sub(1000));
                    for k in from..n {
                        missing.insert(k, now);
                    }
                    max = n;
                } else if missing.remove(&n).is_none() {
                    self.db.log_security(
                        now,
                        "rewind",
                        Some(&e.from_account),
                        Some(&e.from_device),
                        Some(&e.msg_id),
                    );
                    return Ok(());
                }
                // A week on, a skip is forgotten (what comes then is a rewind).
                missing.retain(|_, at| now - at.abs() < 7 * 86_400_000);
                (max, missing)
            }
        };
        self.handle(&e, plain, &t, &peer, mine, seq, server_ms, now)
            .await?;
        self.db
            .set_dev_seq(&e.from_device, &e.to_account, max, &missing, &peer)?;
        Ok(())
    }

    /// Whether a device of mine is a phone (by my own device list).
    fn is_phone(&self, device: &str) -> bool {
        self.me
            .as_deref()
            .and_then(|me| self.db.device_list(me))
            .is_some_and(|(l, _)| {
                let all = l["devices"].as_array().into_iter().flatten();
                all.into_iter()
                    .any(|d| d["device_id"] == device && d["kind"] == "phone")
            })
    }

    #[allow(clippy::too_many_arguments)]
    async fn handle(
        &mut self,
        e: &PeopleEnvelope,
        mut plain: Value,
        t: &str,
        peer: &str,
        mine: bool,
        seq: Option<i64>,
        server_ms: Option<i64>,
        now: i64,
    ) -> Result<(), String> {
        let at = server_ms.unwrap_or(now);
        if !mine {
            // Which window of mine something is in is never theirs to say.
            strip(&mut plain, &["window"]);
        }
        // Which language they, or my phone, are in: what they say carries it (`contact.hello` below).
        // My other computers say theirs too in an `ask.*`: only a phone's counts.
        if !mine && e.kind != "contact" && !peer.starts_with("web:") {
            crate::clone::words::heard(&self.db, &e.from_account, &plain["lang"])?;
        } else if mine
            && (["chat.say", "contact.hello"].contains(&t)
                || (e.kind == "ask" && self.is_phone(&e.from_device)))
        {
            crate::clone::words::phone_is(&self.db, &plain["lang"]);
        }
        match t {
            // A matter's window: kept apart, never a step of it nor a
            // sentence of the conversation.
            crate::ask_log::TYPE | crate::ask_log::WANT if e.kind == "ask" => {
                return crate::ask_log::arrived(self, &e.from_account, mine, &plain, now);
            }
            "chat.retract" => {
                if let Some(target) = s(&plain, "target_msg_id")
                    && let Some(m) = self.db.message(&e.from_account, &target)
                    && m.server_ms.is_none_or(|t0| at - t0 <= RETRACT_WITHIN_MS)
                {
                    self.db.set_message_status(
                        &e.from_account,
                        &target,
                        "retracted",
                        Some(&retracted(&m)),
                    )?;
                }
            }
            "contact.hello" | "contact.profile_key" if !mine => {
                let fpr_ok = match self.db.pin(&e.from_account) {
                    Some(p) => unb64(&p.account_sign_pub).is_some_and(|k| {
                        account_fpr(&k) == s(&plain, "account_sign_fpr").unwrap_or_default()
                    }),
                    None => true,
                };
                if fpr_ok {
                    let pk = s(&plain, "profile_key");
                    let ver = plain.get("profile_version").cloned();
                    let caps = plain.get("caps").cloned();
                    let hello = t == "contact.hello";
                    if hello {
                        crate::clone::words::heard(&self.db, &e.from_account, &plain["lang"])?;
                        crate::task_people::contact_back(&self.db, &e.from_account, at, now)?;
                        crate::task_people::look_again(&self.db);
                    }
                    self.db.update_contact(&e.from_account, now, |c| {
                        if let Some(k) = pk {
                            c.insert("profile_key".into(), json!(k));
                        }
                        if let Some(v) = ver {
                            c.insert("profile_version".into(), v);
                        }
                        if let Some(cs) = caps {
                            c.insert("caps".into(), cs);
                        }
                    })?;
                } else {
                    self.db.log_security(
                        now,
                        "fpr_mismatch",
                        Some(&e.from_account),
                        Some(&e.from_device),
                        Some(&e.msg_id),
                    );
                    self.db.set_key_warning(&e.from_account, 1, now)?;
                }
                self.change(Change::Contact(e.from_account.clone()));
                strip(&mut plain, &["profile_key"]);
            }
            "contact.hello" | "contact.profile_key" => strip(&mut plain, &["profile_key"]),
            // They want my clone to forget them.
            "contact.forget_me" if !mine => {
                let id = s(&plain, "request_id");
                crate::clone::forget_asked(self, peer, id.as_deref(), at, now)?;
            }
            // I deleted a web chat on a phone of mine: what was said leaves this computer too, and
            // the clone forgets them. What they handed over (a matter) is mine to go on with.
            "self.web.removed" if mine => {
                if let Some(t) = s(&plain, "thread_id") {
                    let p = format!("web:{t}");
                    crate::clone::forget_asked(self, &p, None, at, now)?;
                    self.db.drop_chat(&p)?;
                    self.change(Change::Conversation(p));
                }
            }
            "self.device.join" if mine => self.on_join(e, &plain, now)?,
            "self.device.challenge" if mine => self.on_challenge(e, &plain, now)?,
            "self.device.reveal" if mine => self.on_reveal(e, &plain, now)?,
            "self.device.welcome" if mine => {
                self.on_welcome(&plain, now).await;
                strip(
                    &mut plain,
                    &["account_sign_priv", "profile_key", "claim_key"],
                );
            }
            "self.history.request" if mine => self.answer_history(&plain, now)?,
            "self.profile_key" if mine => {
                self.on_profile_key(&plain)?;
                strip(&mut plain, &["profile_key"]);
            }
            "self.contacts.snapshot" if mine => {
                let n = self.import_contacts(&plain, now)?;
                plain = json!({
                    "type": t, "request_id": plain.get("request_id"), "contacts": n,
                    "more": plain.get("more"),
                });
            }
            "self.history.batch" if mine => {
                let n = self.import_history(&plain, now)?;
                // Whose fingerprints came with it: checked against the key here.
                if s(&plain, "peer") == self.me {
                    let met: Vec<String> = plain["items"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|i| i["plain"]["type"] == contact_meta::TYPE)
                        .filter_map(|i| s(&i["plain"], "peer"))
                        .collect();
                    for who in met {
                        self.check_scanned(&who, now).await?;
                    }
                }
                plain = json!({
                    "type": t, "request_id": plain.get("request_id"), "peer": plain.get("peer"),
                    "items": n, "more": plain.get("more"),
                });
            }
            _ if mine && e.kind == "self" => {
                if t == crate::task_people::TYPE {
                    crate::task_people::record(&self.db, &e.msg_id, &plain, Some(at), now)?;
                }
                let key = meta_key(t, &plain, &e.from_device);
                let kept = if t == contact_meta::TYPE {
                    contact_meta::take(&self.db, &plain, at, false)?
                } else {
                    self.db.put_self_meta(&key, &plain, at)?
                };
                if kept {
                    self.change(Change::SelfMeta(key));
                    if t == contact_meta::TYPE
                        && let Some(who) = s(&plain, "peer")
                    {
                        self.check_scanned(&who, now).await?;
                    }
                    if t == "self.ask.ignore"
                        && let Some(a) = s(&plain, "ask_id")
                        && crate::ask::take_ignore(&self.db, &plain, now).is_ok()
                    {
                        self.change(Change::Ask(a));
                    }
                }
                // Another computer of mine read that sentence: this one never reads it too.
                if t == "self.ask.read"
                    && let Some(me) = self.me.clone()
                    && let Err(err) = crate::ask::take_read(&self.db, &me, &plain, now)
                {
                    eprintln!("people: a reading from my other device not kept: {err}");
                }
            }
            _ => {}
        }
        self.db.insert_message(&Message {
            from_account: e.from_account.clone(),
            msg_id: e.msg_id.clone(),
            peer: peer.into(),
            dir: if mine && e.kind != "self" {
                "out"
            } else {
                "in"
            }
            .into(),
            kind: e.kind.clone(),
            r#type: Some(t.into()),
            from_device: Some(e.from_device.clone()),
            server_ms,
            sent_at: Some(e.sent_at.clone()),
            ask_id: ask_id_of(&plain),
            by: s(&plain, "by"),
            status: "ok".into(),
            plain: Some(plain.clone()),
            seq,
            got_ms: now,
        })?;
        self.change(Change::Conversation(peer.into()));
        self.refold_for(peer, &e.kind, &plain, now);
        Ok(())
    }

    /// The web channel (protocol-people 9): sealed by the server with `server-config`'s web keys;
    /// only a visitor's `chat.say`, `ask.brief`, `chat.no_broadcast` and the server's
    /// `web.forget_me`, in the thread's own conversation (`web:{thread_id}`).
    fn ingest_web(
        &mut self,
        e: &PeopleEnvelope,
        wire: &PeopleEnvelope,
        seq: Option<i64>,
        server_ms: Option<i64>,
        now: i64,
    ) -> Result<(), String> {
        let Some((wbox, wsign)) = self.web else {
            self.db.log_security(
                now,
                "web_without_keys",
                None,
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        };
        let secrets = self.secrets.clone().ok_or("no keys")?;
        let plain = match open_envelope(wire, &secrets.box_priv, &wbox, &wsign) {
            Ok(p) => {
                let mut p = if wire.v == PEOPLE_V {
                    self.by_person(p)
                } else {
                    p
                };
                strip(&mut p, &["window"]);
                p
            }
            Err(err) => {
                self.db.log_security(
                    now,
                    &format!("web_{}", err.code()),
                    None,
                    Some(&e.from_device),
                    Some(&e.msg_id),
                );
                return Ok(());
            }
        };
        let t = s(&plain, "type").unwrap_or_default();
        let thread = plain["web"]["thread_id"].as_str().map(String::from);
        let allowed = matches!(
            t.as_str(),
            "chat.say" | "ask.brief" | "web.forget_me" | crate::clone::reach::STOP_TYPE
        );
        let Some(thread) = thread.filter(|_| allowed) else {
            self.db.log_security(
                now,
                "web_refused",
                None,
                Some(&e.from_device),
                Some(&e.msg_id),
            );
            return Ok(());
        };
        let peer = format!("web:{thread}");
        self.db.insert_message(&Message {
            from_account: e.from_account.clone(),
            msg_id: e.msg_id.clone(),
            peer: peer.clone(),
            dir: "in".into(),
            kind: e.kind.clone(),
            r#type: Some(t),
            from_device: Some(e.from_device.clone()),
            server_ms,
            sent_at: Some(e.sent_at.clone()),
            ask_id: ask_id_of(&plain),
            by: s(&plain, "by"),
            status: "ok".into(),
            plain: Some(plain.clone()),
            seq,
            got_ms: now,
        })?;
        if plain["type"] == "web.forget_me" {
            crate::clone::forget_asked(self, &peer, None, server_ms.unwrap_or(now), now)?;
        }
        if plain["type"] == crate::clone::reach::STOP_TYPE {
            crate::clone::reach::stop(&self.db, &peer, now)?;
        }
        self.refold_for(&peer, &e.kind, &plain, now);
        self.change(Change::Conversation(peer));
        Ok(())
    }

    /// Skips not filled in for [`GAP_AFTER_MS`]: one line "A message may be missing" per sending device
    /// for the skips that came due together (a local row, `type: local.gap`); filled in later, the
    /// message still comes in.
    pub fn note_gaps(&mut self, now: i64) -> Result<(), String> {
        let mut due: BTreeMap<(String, String, String), Vec<u64>> = BTreeMap::new();
        for (dev, to, peer, n, seen) in self.db.gaps() {
            // Noted already (marked negative), or not due yet.
            if seen < 0 || now - seen < GAP_AFTER_MS || peer.is_empty() {
                continue;
            }
            due.entry((dev, to, peer)).or_default().push(n);
        }
        for ((dev, to, peer), ns) in due {
            let Some((max, mut missing)) = self.db.dev_seq(&dev, &to) else {
                continue;
            };
            for n in &ns {
                if let Some(at) = missing.get_mut(n) {
                    *at = -at.abs();
                }
            }
            self.db.insert_message(&Message {
                from_account: "local".into(),
                msg_id: format!("gap:{dev}:{to}:{}", ns[0]),
                peer: peer.clone(),
                dir: "in".into(),
                kind: "local".into(),
                r#type: Some("local.gap".into()),
                from_device: Some(dev.clone()),
                server_ms: Some(now),
                sent_at: None,
                ask_id: None,
                by: None,
                status: "gap".into(),
                plain: Some(json!({
                    "type": "local.gap", "from_device": dev, "dev_seq": ns, "count": ns.len(),
                })),
                seq: None,
                got_ms: now,
            })?;
            self.db.set_dev_seq(&dev, &to, max, &missing, &peer)?;
            self.change(Change::Conversation(peer));
        }
        Ok(())
    }

    // ================================================================ history for a new device of mine (6)

    /// A new device of mine asks for the history: what was said with each person and the matters'
    /// events, in batches of at most 200, to all my other devices (each keeps what it lacks).
    fn answer_history(&mut self, req: &Value, now: i64) -> Result<(), String> {
        let me = self.me.clone().ok_or("no account")?;
        let request_id = s(req, "request_id").unwrap_or_default();
        let since = req
            .get("since")
            .and_then(Value::as_str)
            .and_then(pocketpane_ledger::parse_iso)
            .map_or(0, |ms| ms as i64);
        let rows = self.db.history(since).into_iter().map(|m| {
            let item = json!({
                "msg_id": m.msg_id, "server_ms": m.server_ms, "from_account": m.from_account,
                "from_device": m.from_device, "plain": m.plain,
            });
            (m.peer, item)
        });
        // Who is in which window first, under my own account, whatever `since` says:
        // what was said is put in its window by it.
        let windows = crate::task_people::history(&self.db, &me, &self.device_id)
            .into_iter()
            .chain(contact_meta::history(&self.db, &me, &self.device_id))
            .map(|item| (me.clone(), item));
        let mut batches: Vec<(String, Vec<Value>)> = vec![];
        let mut size = 0usize;
        for (peer, item) in windows.chain(rows) {
            let n = item.to_string().len();
            let start_new = match batches.last() {
                Some((p, items)) => {
                    p != &peer || items.len() >= HISTORY_BATCH_MAX || size + n > HISTORY_BATCH_BYTES
                }
                None => true,
            };
            if start_new {
                batches.push((peer, vec![]));
                size = 0;
            }
            size += n;
            batches.last_mut().expect("batch").1.push(item);
        }
        // The contacts' rows first (their profile keys, so the new device shows names and
        // pictures), filled in from the ledger when sealed, never kept in the outbox.
        let accounts: Vec<String> = self.db.contacts().into_iter().map(|(a, _)| a).collect();
        let chunks: Vec<&[String]> = accounts.chunks(CONTACTS_PER_SNAPSHOT).collect();
        for (i, chunk) in chunks.iter().enumerate() {
            self.queue(
                &me,
                json!({
                    "type": "self.contacts.snapshot", "request_id": request_id,
                    "fill": "contacts", "accounts": chunk, "more": i + 1 < chunks.len(),
                }),
                "none",
                vec![],
                None,
                now,
            )?;
        }
        let count = batches.len();
        for (i, (peer, items)) in batches.into_iter().enumerate() {
            self.queue(
                &me,
                json!({
                    "type": "self.history.batch", "request_id": request_id, "peer": peer,
                    "items": items, "more": i + 1 < count,
                }),
                "none",
                vec![],
                None,
                now,
            )?;
        }
        Ok(())
    }

    /// Asks my other devices for the history (this computer is new, or lost its ledger).
    pub fn request_history(&mut self, since_ms: Option<i64>, now: i64) -> Result<String, String> {
        let me = self.me.clone().ok_or("no account")?;
        let request_id = new_id("hr").map_err(|e| e.to_string())?;
        self.queue(
            &me,
            json!({
                "type": "self.history.request", "request_id": request_id,
                "since": since_ms.map(iso),
            }),
            "none",
            vec![],
            None,
            now,
        )?;
        Ok(request_id)
    }

    /// My other device made a new profile key (after removing or blocking someone): kept with the
    /// account keys in the keychain, only when newer than the one here (an old one never covers a
    /// new one). Its version is not secret and goes in the ledger.
    fn on_profile_key(&mut self, p: &Value) -> Result<(), String> {
        let (Some(key), Some(ver)) = (
            s(p, "profile_key").and_then(|k| key32(&k)),
            p["profile_version"].as_i64(),
        ) else {
            return Ok(());
        };
        let have = self.db.kv(MY_PROFILE_VERSION).and_then(|v| v.as_i64());
        if have.is_some_and(|h| ver <= h) {
            return Ok(());
        }
        let Some(mut a) = self.account().cloned() else {
            // No keys here yet: the ones that come with them are the current ones.
            return Ok(());
        };
        a.profile_key = key;
        self.save_account(Some(a), None)?;
        self.db.set_kv(MY_PROFILE_VERSION, &json!(ver))?;
        let me = self.me.clone().unwrap_or_default();
        self.change(Change::Contact(me));
        Ok(())
    }

    /// The version of my profile key as far as this device knows (0 when never told).
    fn my_profile_version(&self) -> i64 {
        self.db
            .kv(MY_PROFILE_VERSION)
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
    }

    /// A contacts snapshot from my other device: profile keys and what they can do, newer kept.
    fn import_contacts(&mut self, snap: &Value, now: i64) -> Result<usize, String> {
        let mut n = 0;
        for c in snap["contacts"].as_array().cloned().unwrap_or_default() {
            let Some(account) = s(&c, "account_id") else {
                continue;
            };
            let Some(key) = s(&c, "profile_key").filter(|k| key32(k).is_some()) else {
                continue;
            };
            let ver = c["profile_version"].as_i64().unwrap_or(0);
            let have = self
                .db
                .contact(&account)
                .and_then(|(j, _)| j["profile_version"].as_i64());
            if have.is_some_and(|h| h >= ver) {
                continue;
            }
            let caps = c.get("caps").cloned();
            self.db.update_contact(&account, now, |m| {
                m.insert("profile_key".into(), json!(key));
                m.insert("profile_version".into(), json!(ver));
                if let Some(cs) = caps {
                    m.insert("caps".into(), cs);
                }
            })?;
            self.change(Change::Contact(account));
            n += 1;
        }
        Ok(n)
    }

    /// The plaintext to seal: as queued, with what is never kept in the ledger filled in now —
    /// the account keys of a `welcome` (from the keychain), the profile keys of a contacts
    /// snapshot (from the contacts' rows).
    fn fill(&self, o: &Outgoing) -> Result<String, String> {
        // Only among my own devices: a contact never gets anything filled in.
        if o.kind != "self" || !o.plain.contains("\"fill\":") {
            return Ok(o.plain.clone());
        }
        let mut p: Value = serde_json::from_str(&o.plain).map_err(|e| e.to_string())?;
        let t = s(&p, "type").unwrap_or_default();
        match p["fill"].as_str() {
            Some("account_keys") if t == "self.device.welcome" && o.only_device.is_some() => {
                let a = self.account().ok_or("no account key")?;
                p["account_sign_priv"] = json!(b64(&a.sign_priv));
                p["profile_key"] = json!(b64(&a.profile_key));
                p["claim_key"] = json!(b64(&a.claim_key));
                p["profile_version"] = json!(self.my_profile_version());
            }
            Some("contacts") if t == "self.contacts.snapshot" => {
                let list: Vec<Value> = p["accounts"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|a| a.as_str())
                    .filter_map(|a| {
                        let (c, _) = self.db.contact(a)?;
                        let mut v = json!({
                            "account_id": a, "profile_key": c.get("profile_key")?,
                            "profile_version": c.get("profile_version").cloned().unwrap_or(json!(0)),
                        });
                        if let Some(caps) = c.get("caps") {
                            v["caps"] = caps.clone();
                        }
                        Some(v)
                    })
                    .collect();
                p["contacts"] = json!(list);
                strip(&mut p, &["accounts"]);
            }
            _ => {}
        }
        strip(&mut p, &["fill"]);
        Ok(p.to_string())
    }

    fn import_history(&mut self, batch: &Value, now: i64) -> Result<usize, String> {
        let me = self.me.clone().ok_or("no account")?;
        let Some(peer) = s(batch, "peer") else {
            return Ok(0);
        };
        let mut n = 0;
        for it in batch["items"].as_array().cloned().unwrap_or_default() {
            let (Some(msg_id), Some(from)) = (s(&it, "msg_id"), s(&it, "from_account")) else {
                continue;
            };
            // Who is in which window, under my own account: only what I said, only those two kinds.
            if peer == me {
                if from != me {
                    continue;
                }
                let p = &it["plain"];
                if p["type"] == contact_meta::TYPE {
                    if let (Some(at), Some(who)) = (it["server_ms"].as_i64(), s(p, "peer"))
                        && contact_meta::take(&self.db, p, at, true)?
                    {
                        self.change(Change::SelfMeta(format!("{}|{who}", contact_meta::TYPE)));
                        n += 1;
                    }
                } else if crate::task_people::from_history(&self.db, &it, now)? {
                    n += 1;
                }
                continue;
            }
            let mut plain = it["plain"].clone();
            if from != me {
                strip(&mut plain, &["window"]);
            }
            let t = s(&plain, "type").unwrap_or_default();
            let kind = kind_of_type(&t).to_string();
            if !["chat", "ask", "contact"].contains(&kind.as_str()) {
                continue;
            }
            // Only between me and that person.
            if from != me && from != peer {
                continue;
            }
            let fresh = self.db.insert_message(&Message {
                from_account: from.clone(),
                msg_id,
                peer: peer.clone(),
                dir: if from == me { "out" } else { "in" }.into(),
                kind,
                r#type: Some(t),
                from_device: s(&it, "from_device"),
                server_ms: it["server_ms"].as_i64(),
                sent_at: s(&plain, "created_at"),
                ask_id: ask_id_of(&plain),
                by: s(&plain, "by"),
                status: "ok".into(),
                plain: Some(plain),
                seq: None,
                got_ms: now,
            })?;
            if fresh {
                n += 1;
            }
        }
        if n > 0 {
            self.change(Change::Conversation(peer));
        }
        Ok(n)
    }

    // ================================================================ a new device takes the keys (3.2)

    /// Old side: a new device of mine says it wants to join. Only a computer that can show the
    /// 6 digits and the "Allow" button answers with a `challenge` ([`Node::set_answer_joins`]);
    /// until the Mac has that screen, it only notes the join and leaves it to my phone.
    fn on_join(&mut self, e: &PeopleEnvelope, p: &Value, now: i64) -> Result<(), String> {
        if self.account().is_none() || self.db.join(&e.msg_id).is_some() {
            return Ok(());
        }
        let me = self.me.clone().ok_or("no account")?;
        let mut j = json!({
            "join_msg_id": e.msg_id, "side": "old", "device_id": e.from_device,
            "device_name": p.get("device_name"), "box_pub": p.get("box_pub"),
            "sign_pub": p.get("sign_pub"), "caps": p.get("caps"), "commit": p.get("commit"),
            "state": "seen",
        });
        if !self.answer_joins {
            self.db.set_join(&e.msg_id, &j, now)?;
            return Ok(());
        }
        let nonce_a = random_bytes(32).map_err(|e| e.to_string())?;
        j["nonce_a"] = json!(b64(&nonce_a));
        j["state"] = json!("challenged");
        self.db.set_join(&e.msg_id, &j, now)?;
        self.queue(
            &me,
            json!({ "type": "self.device.challenge", "join_msg_id": e.msg_id, "nonce_a": b64(&nonce_a) }),
            "none",
            vec![],
            Some(&e.from_device),
            now,
        )?;
        self.change(Change::Join(e.msg_id.clone()));
        Ok(())
    }

    /// Old side: the new device shows its nonce; matched against its commit, both sides now show
    /// the same 6 digits and the person decides here ([`Node::approve_join`]).
    fn on_reveal(&mut self, e: &PeopleEnvelope, p: &Value, now: i64) -> Result<(), String> {
        let Some(id) = s(p, "join_msg_id") else {
            return Ok(());
        };
        let Some(mut j) = self.db.join(&id) else {
            return Ok(());
        };
        if j["side"] != "old"
            || j["state"] != "challenged"
            || s(&j, "device_id").as_deref() != Some(&e.from_device)
        {
            return Ok(());
        }
        let nonce_b = s(p, "nonce_b").and_then(|n| unb64(&n)).unwrap_or_default();
        let ok = s(&j, "commit").as_deref() == Some(&join_commit(&nonce_b));
        if !ok {
            let me = self.me.clone();
            self.db.log_security(
                now,
                "join_commit_mismatch",
                me.as_deref(),
                Some(&e.from_device),
                Some(&id),
            );
            j["state"] = json!("void");
        } else {
            let code = join_code(
                &unb64(&s(&j, "box_pub").unwrap_or_default()).unwrap_or_default(),
                &unb64(&s(&j, "sign_pub").unwrap_or_default()).unwrap_or_default(),
                &unb64(&s(&j, "nonce_a").unwrap_or_default()).unwrap_or_default(),
                &nonce_b,
            );
            j["state"] = json!("confirm");
            j["code"] = json!(code);
        }
        self.db.set_join(&id, &j, now)?;
        self.change(Change::Join(id));
        Ok(())
    }

    /// Joins waiting for the person: `(join_msg_id, device_name, 6 digits)`.
    pub fn joins_waiting(&self) -> Vec<(String, String, String)> {
        self.db
            .joins()
            .into_iter()
            .filter(|j| j["side"] == "old" && j["state"] == "confirm")
            .map(|j| {
                (
                    s(&j, "join_msg_id").unwrap_or_default(),
                    s(&j, "device_name").unwrap_or_default(),
                    s(&j, "code").unwrap_or_default(),
                )
            })
            .collect()
    }

    /// The person saw the same 6 digits on both and allowed it: the device goes into my list, and
    /// gets the keys (`welcome`, only to it, after the list has it).
    pub async fn approve_join(&mut self, id: &str, now: i64) -> Result<(), String> {
        let mut j = self.db.join(id).ok_or("no such join")?;
        if j["state"] != "confirm" {
            return Err("not waiting".into());
        }
        let me = self.me.clone().ok_or("no account")?;
        let device = s(&j, "device_id").unwrap_or_default();
        let kind = self
            .pending
            .iter()
            .find(|p| s(p, "device_id").as_deref() == Some(&device))
            .and_then(|p| s(p, "kind"))
            .unwrap_or_else(|| "phone".into());
        let entry = json!({
            "device_id": device, "kind": kind,
            "box_pub": j.get("box_pub"), "sign_pub": j.get("sign_pub"),
            "caps": j.get("caps"), "added_at": iso(now),
        });
        let version = self.add_to_list(entry, now).await?;
        // The keys go in when it is sealed: the outbox has only a mark.
        self.queue(
            &me,
            json!({
                "type": "self.device.welcome", "join_msg_id": id,
                "fill": "account_keys", "device_list_version": version,
            }),
            "none",
            vec![],
            Some(&device),
            now,
        )?;
        j["state"] = json!("welcomed");
        self.db.set_join(id, &j, now)?;
        self.change(Change::Join(id.into()));
        Ok(())
    }

    /// The person said the digits differ (or no): the join is void and logged.
    pub fn deny_join(&mut self, id: &str, now: i64) -> Result<(), String> {
        let mut j = self.db.join(id).ok_or("no such join")?;
        j["state"] = json!("void");
        self.db.set_join(id, &j, now)?;
        let me = self.me.clone();
        self.db.log_security(
            now,
            "join_denied",
            me.as_deref(),
            s(&j, "device_id").as_deref(),
            Some(id),
        );
        self.change(Change::Join(id.into()));
        Ok(())
    }

    /// New side: this computer, without a phone to hand it the keys, asks my other devices
    /// (`self.device.join`, to all of them).
    pub fn start_join(&mut self, now: i64) -> Result<String, String> {
        let me = self.me.clone().ok_or("no account")?;
        let s0 = self.secrets.clone().ok_or("no keys")?;
        let nonce_b = random_bytes(32).map_err(|e| e.to_string())?;
        let id = self.queue(
            &me,
            json!({
                "type": "self.device.join", "device_name": self.device_name,
                "box_pub": s0.box_pub_b64(), "sign_pub": s0.sign_pub_b64(), "caps": self.caps(),
                "commit": join_commit(&nonce_b),
            }),
            "people_decide",
            vec![],
            None,
            now,
        )?;
        self.db.set_kv(
            "my_join",
            &json!({ "join_msg_id": id, "nonce_b": b64(&nonce_b), "state": "asked" }),
        )?;
        self.change(Change::Join(id.clone()));
        Ok(id)
    }

    /// New side: the 6 digits to show, once an old device challenged.
    pub fn my_join_code(&self) -> Option<String> {
        self.db.kv("my_join").and_then(|j| s(&j, "code"))
    }

    fn on_challenge(&mut self, e: &PeopleEnvelope, p: &Value, now: i64) -> Result<(), String> {
        let Some(mut j) = self.db.kv("my_join") else {
            return Ok(());
        };
        if s(p, "join_msg_id") != s(&j, "join_msg_id") || j["state"] != "asked" {
            return Ok(());
        }
        let me = self.me.clone().ok_or("no account")?;
        let s0 = self.secrets.clone().ok_or("no keys")?;
        let nonce_a = s(p, "nonce_a").and_then(|n| unb64(&n)).unwrap_or_default();
        let nonce_b = unb64(&s(&j, "nonce_b").unwrap_or_default()).unwrap_or_default();
        let code = join_code(
            &pocketpane_crypto::people::box_public(&s0.box_priv),
            &sign_public(&s0.sign_priv),
            &nonce_a,
            &nonce_b,
        );
        self.queue(
            &me,
            json!({ "type": "self.device.reveal", "join_msg_id": j["join_msg_id"], "nonce_b": j["nonce_b"] }),
            "none",
            vec![],
            Some(&e.from_device),
            now,
        )?;
        j["state"] = json!("revealed");
        j["code"] = json!(code);
        j["old_device"] = json!(e.from_device);
        self.db.set_kv("my_join", &j)?;
        self.change(Change::Join(s(&j, "join_msg_id").unwrap_or_default()));
        Ok(())
    }

    async fn on_welcome(&mut self, p: &Value, now: i64) {
        let Some(mut j) = self.db.kv("my_join") else {
            return;
        };
        if s(p, "join_msg_id") != s(&j, "join_msg_id") || j["state"] != "revealed" {
            return;
        }
        let keys = (|| {
            Some(AccountSecrets {
                sign_priv: key32(&s(p, "account_sign_priv")?)?,
                profile_key: key32(&s(p, "profile_key")?)?,
                claim_key: key32(&s(p, "claim_key")?)?,
            })
        })();
        let ver = p["profile_version"].as_i64();
        match self.take_keys(None, keys, ver, now).await {
            Ok(()) => j["state"] = json!("done"),
            Err(e) => {
                eprintln!("people: keys from my other device not taken: {e}");
                j["state"] = json!("void");
            }
        }
        let _ = self.db.set_kv("my_join", &j);
        self.change(Change::Join(s(&j, "join_msg_id").unwrap_or_default()));
    }

    // ================================================================ every few seconds

    /// Online to the server (only that, every minute), `self.pc.active` to my own devices while
    /// someone uses this computer (at most every 5 minutes), skips due, and what is queued sent.
    pub async fn tick(&mut self, present: bool, now: i64) {
        if self.status != Status::Ready {
            return;
        }
        if std::mem::take(&mut self.register) {
            self.bootstrap(now).await;
            if self.status != Status::Ready {
                return;
            }
        }
        // Whether my phone is to be quiet while I am here: reported at once
        // when it changes, otherwise on the same beat.
        let hold = super::contacts::hold();
        let hold_moved = super::contacts::hold_reported() != Some(hold);
        if hold_moved
            || self
                .last_presence_ms
                .is_none_or(|t| now - t >= PRESENCE_EVERY_MS)
        {
            self.last_presence_ms = Some(now);
            super::contacts::reported_hold(hold);
            // A server from before `hold_push` takes only `{}`: refused once, never sent again.
            let old = super::contacts::presence_plain();
            let body = if old {
                json!({})
            } else {
                json!({ "hold_push": hold })
            };
            match self.call("POST", "/v1/people/presence", Some(body)).await {
                Ok(r) if r.ok() => {}
                Ok(r) if r.status == 400 && !old => {
                    super::contacts::set_presence_plain();
                    let r = self
                        .call("POST", "/v1/people/presence", Some(json!({})))
                        .await;
                    if let Ok(r) = r
                        && !r.ok()
                    {
                        eprintln!("people: presence answered {}", r.status);
                    }
                }
                Ok(r) => eprintln!("people: presence answered {}", r.status),
                Err(e) => eprintln!("people: presence: {e}"),
            }
        }
        // On a fixed beat whenever online, saying whether someone uses it: when it is sent tells
        // the server nothing (architecture 13.3, plan decision 35).
        if present {
            self.last_present_ms = Some(now);
        }
        if self
            .last_active_ms
            .is_none_or(|t| now - t >= ACTIVE_EVERY_MS)
        {
            self.last_active_ms = Some(now);
            let in_use = self
                .last_present_ms
                .is_some_and(|t| now - t < ACTIVE_EVERY_MS);
            let started = *self.started_ms.get_or_insert(now);
            if let Some(me) = self.me.clone() {
                // The same length whether used or not (the server sees how long it is): 0 / 1, and
                // always a time (since this computer started, when nobody used it yet).
                let _ = self.queue(
                    &me,
                    json!({
                        "type": "self.pc.active", "device_id": self.device_id,
                        "in_use": u8::from(in_use),
                        "last_active_at": iso(self.last_present_ms.unwrap_or(started)),
                    }),
                    "none",
                    vec![],
                    None,
                    now,
                );
            }
        }
        self.retry_held(now).await;
        if let Err(e) = self.note_gaps(now) {
            eprintln!("people: gaps: {e}");
        }
        self.flush(now).await;
    }

    // ================================================================ the person at this computer
    // (mac-contacts 2026-12-14: what the phone does when its person taps, for crate::people::desk)

    /// My fingerprint, as a `contact.hello` and my code carry it.
    pub fn own_fpr(&self) -> Option<String> {
        let a = self.account()?;
        Some(account_fpr(&sign_public(&a.sign_priv)))
    }

    /// Says hello to a new contact with my profile key (`contact.hello`, as the phone's
    /// `sayHellos`): they read my name and picture with it.
    pub fn hello(&mut self, to: &str, lang: Option<&str>, now: i64) -> Result<String, String> {
        let a = self.account().ok_or("no account keys")?;
        let mut p = json!({
            "type": "contact.hello", "profile_key": b64(&a.profile_key),
            "profile_version": self.my_profile_version(),
            "account_sign_fpr": account_fpr(&sign_public(&a.sign_priv)),
            "caps": PC_CAPS,
        });
        if let Some(l) = lang {
            p["lang"] = json!(l);
        }
        self.queue(to, p, "none", vec![], None, now)
    }

    /// A new profile key after removing or blocking someone (architecture 4.5, the phone's
    /// `rotateProfileKey`): kept first (nothing is sent when it cannot be), my name and picture
    /// sealed with it under the next version (`profile`: what the server has now, none: I have none
    /// there), then given to everyone left and to my own devices.
    pub async fn rotate_profile_key(
        &mut self,
        profile: Option<(i64, Value)>,
        others: &[String],
        now: i64,
    ) -> Result<i64, String> {
        let me = self.me.clone().ok_or("no account")?;
        let mut a = self.account().cloned().ok_or("no account keys")?;
        let key = key32(&b64(&random_bytes(32).map_err(|e| e.to_string())?)).ok_or("no key")?;
        a.profile_key = key;
        self.save_account(Some(a.clone()), None)?;
        let mut version = self.my_profile_version();
        if let Some((v, mut p)) = profile {
            version = version.max(v) + 1;
            p["updated_at"] = json!(iso(now));
            let sealed = pocketpane_crypto::people::seal_profile(&key, &me, version, &p)
                .map_err(|e| e.to_string())?;
            let r = self
                .call(
                    "PUT",
                    "/v1/profile/sealed",
                    Some(json!({ "version": version, "ciphertext": sealed })),
                )
                .await?;
            if !r.ok() {
                return Err(format!("sealed profile answered {}", r.status));
            }
        }
        self.db.set_kv(MY_PROFILE_VERSION, &json!(version))?;
        let fpr = account_fpr(&sign_public(&a.sign_priv));
        let p = json!({
            "profile_key": b64(&key), "profile_version": version, "account_sign_fpr": fpr,
            "reason": "rotated",
        });
        for to in others {
            let mut x = p.clone();
            x["type"] = json!("contact.profile_key");
            self.queue(to, x, "none", vec![], None, now)?;
        }
        let mut x = p;
        x["type"] = json!("self.profile_key");
        self.queue(&me, x, "none", vec![], None, now)?;
        self.change(Change::Contact(me));
        Ok(version)
    }

    /// Someone removed or blocked here: what was said, their device list and their profile key
    /// leave this computer (the phone's `forgetPeer`; matters handed over stay, as on a phone of
    /// mine removing them).
    pub fn forget_contact(&mut self, account: &str) -> Result<(), String> {
        self.db.drop_chat(account)?;
        self.db.forget_device_list(account)?;
        self.db.forget_contact(account)?;
        self.change(Change::Conversation(account.into()));
        self.change(Change::Contact(account.into()));
        Ok(())
    }

    /// A message of mine sent again now ("Not delivered, tap to resend").
    /// Still in the outbox: tried now. Given up (`failed`, `unreachable`, `limit`, …): queued again
    /// under the same id (the server keeps one per id). False: nothing of mine by that id to send.
    pub fn resend(&mut self, msg_id: &str, now: i64) -> Result<bool, String> {
        let me = self.me.clone().ok_or("no account")?;
        let Some(m) = self.db.message(&me, msg_id).filter(|m| m.dir == "out") else {
            return Ok(false);
        };
        if !self.db.retry_now(msg_id, now)? {
            if ["sent", "ok", "retracted", "sending"].contains(&m.status.as_str()) {
                return Ok(false);
            }
            let plain = m.plain.clone().ok_or("nothing kept to send")?;
            let blobs = super::files::blob_ids(&plain);
            self.db.queue(&Outgoing {
                msg_id: msg_id.into(),
                to_account: m.peer.clone(),
                kind: m.kind.clone(),
                plain: plain.to_string(),
                push_class: if m.kind == "chat" {
                    "people_msg"
                } else {
                    "none"
                }
                .into(),
                blob_ids: blobs,
                only_device: None,
                dev_seq: None,
                tries: 0,
                next_ms: now,
                last_error: None,
                created_ms: now,
            })?;
        }
        self.db.set_message_status(&me, msg_id, "sending", None)?;
        self.change(Change::Conversation(m.peer));
        Ok(true)
    }

    /// Marks a change for whoever shows it (crate::people::desk's own writes).
    pub(crate) fn touched(&mut self, c: Change) {
        self.change(c);
    }

    /// A contact's name and picture (the sealed profile, opened with the profile key they sent).
    pub async fn profile_of(&mut self, account: &str) -> Option<Value> {
        let (c, _) = self.db.contact(account)?;
        let key = key32(c.get("profile_key")?.as_str()?)?;
        let r = self
            .call("GET", &format!("/v1/profile/sealed/{account}"), None)
            .await
            .ok()?;
        if !r.ok() {
            return None;
        }
        self.db.open_profile(
            &key,
            account,
            r.body["version"].as_i64()?,
            r.body["ciphertext"].as_str()?,
        )
    }

    /// For tests: a pin kept for `account`.
    #[doc(hidden)]
    pub fn pin_of(&self, account: &str) -> Option<Pin> {
        self.db.pin(account)
    }
}

fn share_keys(share: &PeopleKeysShare) -> Option<AccountSecrets> {
    Some(AccountSecrets {
        sign_priv: key32(&share.account_sign_priv.0)?,
        profile_key: key32(&share.profile_key.0)?,
        claim_key: key32(&share.claim_key.0)?,
    })
}

/// The matter a plaintext hangs on: `ask_id` of an `ask.*` / `self.ask.*`, `context.ask_id` of a
/// `chat.say` (CC-405: what is said in a matter's page or a window about it).
fn ask_id_of(p: &Value) -> Option<String> {
    s(p, "ask_id").or_else(|| p["context"]["ask_id"].as_str().map(String::from))
}

/// The key a `self.*` value is kept under: its type and what it is about.
fn meta_key(t: &str, p: &Value, from_device: &str) -> String {
    // Several for one person: each under its own id.
    let own = match t {
        "self.clone.pending" => s(p, "pending_id"),
        _ => None,
    };
    if let Some(id) = own {
        return format!("{t}|{id}");
    }
    let id = [
        "peer",
        "ask_id",
        "draft_id",
        "pending_id",
        "notice_id",
        "task_id",
        "project",
        "device_id",
    ]
    .iter()
    .find_map(|k| s(p, k))
    .unwrap_or_else(|| from_device.to_string());
    format!("{t}|{id}")
}

/// What is left of a sentence taken back: where it was said, not what (the line "Took back a sentence"
/// stays in the same window).
fn retracted(m: &Message) -> Value {
    let mut p = json!({ "type": m.r#type, "retracted": true });
    for k in ["window", "context", "reply_to"] {
        if let Some(v) = m.plain.as_ref().and_then(|x| x.get(k)) {
            p[k] = v.clone();
        }
    }
    p
}

/// A plaintext for the other person: without the window I said it in.
fn without_window(plain: &str) -> String {
    if !plain.contains("\"window\"") {
        return plain.into();
    }
    match serde_json::from_str::<Value>(plain) {
        Ok(mut p) => {
            strip(&mut p, &["window"]);
            p.to_string()
        }
        Err(_) => plain.into(),
    }
}

fn strip(p: &mut Value, keys: &[&str]) {
    if let Some(m) = p.as_object_mut() {
        for k in keys {
            m.remove(*k);
        }
    }
}
