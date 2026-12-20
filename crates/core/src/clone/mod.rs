//! My clone on this computer: what it knows of me ([`profile`]), the files it answers from ([`materials`]), answering
//! people by the tier I picked for each ([`talk`]), remembering them ([`memory`]), and the doors
//! in: the Mac's settings page and my phone ([`act`]).
//!
//! - **One home** (architecture 9.1): only the computer it was woken on answers; the server says
//!   which (`clone_settings.home_device_id`). Woken on another, that one is the home from then on
//!   and this one keeps quiet; nothing is carried over.
//! - **Off means me**: not awake, offline, or a person at "I'll do it myself": the clone reads and says
//!   nothing ([`crate::ask_take::tier_of`], the one place that decides).
//! - **The server's switch** (`clone_policy.auto_reply`, 14.4): off, or never read, every sentence
//!   waits for my nod (a web visitor's at the server, which holds it whatever is sent here).
//! - **A day's numbers** (14.3), counted on the matters' own books ([`talk::used_since`]).
//! - **Quiet** (11.3): people it receives do not ring me (`notify: decisions`); what is mine to
//!   decide does ([`crate::people`]'s `self.notice`).
//!
//! The ten things it does (C5b): the model proposes one, [`talk::decide`] looks at it, and
//! [`cards`], [`quote`], [`give`], [`matter`], [`learn`], [`reach`] do it. The interview is
//! [`interview`] (C5d); what it makes on the spot and asks about me, [`build`] and
//! [`build_quiz`] (C5c).

pub mod act;
pub mod build;
pub mod build_page;
pub mod build_quiz;
pub mod build_shot;
pub mod cards;
pub mod days;
pub mod english;
pub mod give;
pub mod i18n;
pub mod interview;
pub mod learn;
pub mod links;
pub mod materials;
pub mod matter;
pub mod memory;
pub mod net;
pub mod page_check;
pub mod page_words;
pub mod profile;
pub mod quote;
pub mod reach;
pub mod sheet;
pub mod talk;
pub mod words;
pub mod words_ask;

use crate::ask_take::{AUTO_REPLY, AWAKE, ONLINE, Tier, tier_of};
use crate::people::db::{Message, Outgoing, PeopleDb};
use crate::people::node::{Api, Node, Phones, Reply, Status};
use crate::quiet_ai::{Job, Purpose, Runner, Trouble, record, trouble_plain};
use pocketpane_crypto::people::{hex, new_id};
use profile::Profile;
use rusqlite::params;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;
use talk::{Due, Extra, What};
use tokio::sync::Mutex;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use words::{plain, t};

/// Which device the server says the clone lives on (kv; null: nowhere).
pub const HOME: &str = "clone_home_device";
/// What the computer it lives on is called, when that is not this one: `{id, name}`, from my own
/// account's devices (the signed list has no names: contacts read it).
const HOME_NAME: &str = "clone_home_name";
/// Its public name (kv; null: none yet).
pub const ADDRESS: &str = "clone_address";
/// The site the clone's page lives on: `{PAGE_SITE}/u/{name}` (the card, the QR code, the clone
/// settings, my code's link). The old couchship.com/u/ links redirect here permanently.
pub const PAGE_SITE: &str = "openpeas.com";

/// The clone page's address as shown (`openpeas.com/u/{name}`, no scheme).
pub fn page_address(name: &str) -> String {
    format!("{PAGE_SITE}/u/{name}")
}

/// The clone page's link (`https://openpeas.com/u/{name}`).
pub fn page_url(name: &str) -> String {
    format!("https://{}", page_address(name))
}
/// The server's `clone_policy.build` (kv: `on`, `off`, `screenshot_only`; never read: `off`), for C5c.
pub const BUILD: &str = "clone_policy_build";
/// My name and whether I have a picture (kv), opened from my sealed profile.
pub const MY_PROFILE: &str = "clone_my_profile";
/// A hash of the name and picture last sent to be shown at my address (kv).
const SHOWN: &str = "clone_public_shown";
/// Since when I have it online, ms (kv): what was said before came to me myself.
pub const ONLINE_SINCE: &str = "clone_online_since";
/// This computer is waking it again (kv: its own id): until it is done the server still calls it
/// the home, but nothing stands in for me (9.7).
pub(crate) const WAKING_AGAIN: &str = "clone_waking_again";
/// The server has not got the settings as they are now (kv; `"home"`: nor that this is the home).
const UNSENT: &str = "clone_settings_unsent";
/// The contacts whose `notify` this computer turned down (kv), to turn back up.
const QUIETED: &str = "clone_quieted";
/// The contacts I muted myself, as the server had them last (accounts).
const MUTED: &str = "clone_muted_by_me";
/// Whom to clear out of the log, forgotten as their request came in (kv: `[[who, at home]]`).
const LOG_LATER: &str = "clone_log_later";

/// The server's settings read again this often.
const SERVER_EVERY_MS: i64 = 5 * 60_000;
/// And this often where no clone lives: the doorbell says when something changed.
const SERVER_IDLE_MS: i64 = 30 * 60_000;
/// The contacts' `notify` looked at again this often when nothing changed.
const NOTIFY_EVERY_MS: i64 = 60 * 60_000;
/// How often the loop looks without being woken, where the clone lives.
pub const EVERY: Duration = Duration::from_secs(3);
/// And where it does not: nothing happens there by itself.
pub const IDLE_EVERY: Duration = Duration::from_millis(SERVER_IDLE_MS as u64);
/// `clone.state` sent again this often though nothing changed (a phone paired since).
const STATE_AGAIN_MS: i64 = 6 * 3_600_000;
/// One line of "Replied for you..." in the activity log for a conversation, until it was quiet this long.
const LOG_GAP_MS: i64 = 30 * 60_000;

// ---------------------------------------------------------------- what the rest of the core reads

/// Whether the clone lives on this computer: awake here, and the server says so (or has not been
/// told yet).
pub fn home_here(db: &PeopleDb, device: &str) -> bool {
    Profile::load(db).awake_ms.is_some()
        && db
            .kv(HOME)
            .is_none_or(|h| h.is_null() || h == json!(device))
}

/// Whether the clone may speak to anyone now.
pub fn on(db: &PeopleDb, device: &str) -> bool {
    home_here(db, device) && db.kv(AWAKE) == Some(json!(true)) && db.kv(ONLINE) == Some(json!(true))
}

/// Before anything else runs: a ledger the clone was never woken on says so, instead of saying
/// nothing ("the clone does nothing on its own without one", [`crate::ask_take::tier_of`]).
pub fn settle(db: &PeopleDb) {
    // A reply in the hands of a core that stopped is in nobody's: not waited for.
    db.with_conn(|c| {
        let _ = c.execute("UPDATE clone_unsent SET next_ms = 0 WHERE tries >= 0", []);
    });
    build::settle(db);
    for k in [AWAKE, ONLINE] {
        if db.kv(k).is_none() {
            let on = Profile::load(db).awake_ms.is_some();
            if let Err(e) = db.set_kv(k, &json!(on)) {
                eprintln!("clone: {e}");
            }
        }
    }
}

/// What `GET /v1/server-config` says of the clone (architecture 14.4): kept for the next start;
/// a server that does not know of it lets nothing go by itself.
pub fn take_policy(db: &PeopleDb, config: &Value) -> Result<(), String> {
    let p = &config["clone_policy"];
    let auto = json!(p["auto_reply"] == true);
    let build = json!(
        p["build"]
            .as_str()
            .filter(|b| ["on", "off", "screenshot_only"].contains(b))
            .unwrap_or("off")
    );
    // Said when it changes (2026-12-14: j30 once had every reply wait for my nod for minutes, and
    // nothing in the log said whether the server had said so).
    if db.kv(AUTO_REPLY).as_ref() != Some(&auto) || db.kv(BUILD).as_ref() != Some(&build) {
        eprintln!("clone: the server's switch: auto_reply {auto}, build {build}");
    }
    db.set_kv(AUTO_REPLY, &auto)?;
    db.set_kv(BUILD, &build)
}

/// My name, as the clone says it: a number is not a name; then my ID (the address), else the number, else what is
/// before the @ of my mail. Never "owner".
pub fn owner(db: &PeopleDb) -> String {
    let numeric = |n: &str| n.chars().all(|c| c.is_ascii_digit());
    let profile = db.kv(MY_PROFILE).unwrap_or_default();
    let name = profile["name"]
        .as_str()
        .map(str::trim)
        .filter(|n| !n.is_empty());
    if let Some(n) = name.filter(|n| !numeric(n)) {
        return n.to_string();
    }
    if let Some(a) = db
        .kv(ADDRESS)
        .and_then(|a| a.as_str().map(str::trim).map(String::from))
        .filter(|a| !a.is_empty())
    {
        return a;
    }
    if let Some(n) = name {
        return n.to_string();
    }
    profile["email"]
        .as_str()
        .and_then(|e| e.split('@').next())
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .map(String::from)
        .unwrap_or_else(|| plain(words::mine(db), words::k("the owner")))
}

/// My name as the account has it, a number too: what my page and the address go by.
pub fn own_name(db: &PeopleDb) -> String {
    named(db, |_| true)
}

/// A number is not said to anyone as my name: with none given it is the part before the @
/// (`12345@example.com`).
fn named(db: &PeopleDb, says: impl Fn(&str) -> bool) -> String {
    db.kv(MY_PROFILE)
        .and_then(|p| {
            p["name"]
                .as_str()
                .map(str::trim)
                .filter(|n| !n.is_empty() && says(n))
                .map(String::from)
        })
        .unwrap_or_else(|| plain(words::mine(db), words::k("the owner")))
}

/// Midnight where this computer is.
pub fn midnight(now: i64, tz_minutes: i32) -> i64 {
    let off = i64::from(tz_minutes) * 60_000;
    (now + off).div_euclid(86_400_000) * 86_400_000 - off
}

fn id_of(prefix: &str, what: &str) -> String {
    format!(
        "{prefix}_{}",
        &hex(Sha256::digest(what.as_bytes()).as_slice())[..24]
    )
}

// ---------------------------------------------------------------- the settings page's copy

static VIEW: StdMutex<Option<(Value, Value)>> = StdMutex::new(None);
static VIEWED: AtomicU64 = AtomicU64::new(0);

/// `profile` and `clone` of the Mac's state, and how many times they changed; none without contacts.
pub fn view() -> (Option<(Value, Value)>, u64) {
    (
        VIEW.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        VIEWED.load(Ordering::SeqCst),
    )
}

/// How many times [`view`] changed.
pub fn viewed() -> u64 {
    VIEWED.load(Ordering::SeqCst)
}

fn publish(v: (Value, Value)) -> bool {
    let mut g = VIEW.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref() == Some(&v) {
        return false;
    }
    *g = Some(v);
    VIEWED.fetch_add(1, Ordering::SeqCst);
    true
}

// ---------------------------------------------------------------- the runtime

/// Something for the loop.
#[derive(Debug)]
pub enum Input {
    /// A phone's `clone.set`: the phone, its message's id, the message.
    Phone(String, String, Value),
    /// Look now.
    Wake,
    /// Read the server's side now (its doorbell rang).
    Again,
    /// Something of the Mac's page the AI has to write (`clone.broadcast.preview`), and where its
    /// answer goes.
    Write(Value, tokio::sync::oneshot::Sender<Value>),
}

static INPUT: OnceLock<UnboundedSender<Input>> = OnceLock::new();

/// A phone's `clone.set`, from the engine; false when the loop does not run.
pub fn from_phone(phone: &str, msg_id: &str, raw: Value) -> bool {
    act::heard(msg_id, &raw);
    INPUT.get().is_some_and(|tx| {
        tx.send(Input::Phone(phone.into(), msg_id.into(), raw))
            .is_ok()
    })
}

/// Something came in, or a setting changed.
pub fn wake() {
    build::stir();
    if let Some(tx) = INPUT.get() {
        let _ = tx.send(Input::Wake);
    }
}

/// Has the loop's AI write something for the Mac's page; none when the loop does not run.
pub(crate) async fn write(a: Value) -> Option<Value> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    INPUT.get()?.send(Input::Write(a, tx)).ok()?;
    rx.await.ok()
}

/// The server's doorbell: on or offline, the home, the settings or the switch changed
/// (`{"t":"clone"}`, `{"t":"config"}`; protocol-people 9).
pub fn look_again() {
    if let Some(tx) = INPUT.get() {
        let _ = tx.send(Input::Again);
    }
}

/// The channel the loop reads; once per process.
pub fn channel() -> Option<UnboundedReceiver<Input>> {
    let (tx, rx) = unbounded_channel();
    INPUT.set(tx).ok().map(|_| rx)
}

/// Writes a line of the activity log: the words, the other person's name, a hash of whose
/// conversation it is.
pub type Log = Box<dyn Fn(&words::Line, &str, &str) + Send + Sync>;
/// Clears someone (their hash) out of the activity log, this line in their place.
pub type Unlog = Box<dyn Fn(&str, &words::Line) + Send + Sync>;
/// Sends one of my phones a message over the sync channel (`None`: all of them).
pub type ToPhones = Box<dyn Fn(Option<&str>, Value) + Send + Sync>;

/// What the clone needs of the desktop around it.
pub struct Env {
    /// The time, ms.
    pub now: Box<dyn Fn() -> i64 + Send + Sync>,
    /// This computer's offset from UTC.
    pub tz_minutes: Box<dyn Fn() -> i32 + Send + Sync>,
    /// A background run, for the usage page's "Contacts".
    pub on_run: Box<dyn Fn(crate::usage::ContactRun) + Send + Sync>,
    /// The activity log (`kind: "clone"`).
    pub log: Log,
    /// Someone was forgotten.
    pub unlog: Unlog,
    /// My phones.
    pub phone: ToPhones,
    /// The folders tasks ran in (never taken whole as material).
    pub projects: Box<dyn Fn() -> Vec<PathBuf> + Send + Sync>,
    /// The Mac's state has to be made again.
    pub changed: Box<dyn Fn() + Send + Sync>,
}

/// What the loop keeps between rounds.
#[derive(Debug, Default)]
pub struct Round {
    server_at: Option<i64>,
    notify_at: Option<i64>,
    notify_for: String,
    /// The server could not be told something: not again before this.
    retry_at: i64,
    stated_at: i64,
    /// Nothing runs before this (out of quota, the API busy).
    until: i64,
    /// The reset my devices were last told about.
    told: Option<String>,
    /// The `clone.state` the phones have.
    state: Value,
    /// When the address screen last looked whether the ID asked of my phone is mine.
    id_poll_at: i64,
}

impl Round {
    /// The server is asked at the next round, however long ago it was.
    pub fn look_again(&mut self) {
        self.server_at = None;
        self.notify_at = None;
    }
}

/// Whether there is nothing here for the loop to do by itself: no clone lives on this computer, and
/// nothing is left to tell the server. Then the server is asked every half hour only, and no round
/// is made unless something came.
pub fn idle(db: &PeopleDb, device: &str) -> bool {
    let waits = |k: &str| {
        db.kv(k).is_some_and(|v| match v {
            Value::Null | Value::Bool(false) => false,
            Value::Array(a) => !a.is_empty(),
            _ => true,
        })
    };
    !(home_here(db, device) && db.kv(AWAKE) == Some(json!(true)))
        && db.kv(UNSENT) != Some(json!("home"))
        && !waits(QUIETED)
        && memory::to_tell(db).is_empty()
        && !interview::waits_for_phone_id(db)
}

/// Round after round until the node is gone.
pub async fn run_clone<A, P, R, C>(
    node: Arc<Mutex<Node<A, P>>>,
    api: C,
    ai: R,
    env: Arc<Env>,
    mut rx: UnboundedReceiver<Input>,
) where
    A: Api + 'static,
    P: Phones + 'static,
    R: Runner,
    C: Api + 'static,
{
    let woken = tokio::sync::Notify::new();
    let (api, stir) = (Arc::new(api), Arc::new(tokio::sync::Notify::new()));
    interview::open(&node, api.clone(), &env, &stir);
    let api = &*api;
    // The interview's next question, while this one is read. Nothing until the page is open: a
    // computer that only started again thinks of nothing.
    let thinking = async {
        let mut m = interview::Mind::default();
        loop {
            stir.notified().await;
            while interview::think(&node, api, &ai, &env, &mut m, &stir).await {}
        }
    };
    let again = std::sync::atomic::AtomicBool::new(false);
    let (write_tx, mut write_rx) = unbounded_channel();
    // What I tap does not wait for an answer being written.
    let doors = async {
        while let Some(i) = rx.recv().await {
            match i {
                Input::Phone(phone, msg_id, raw) => {
                    let a = act::phone_once(&node, api, &env, &msg_id, &raw).await;
                    (env.phone)(Some(&phone), a);
                }
                Input::Again => again.store(true, Ordering::SeqCst),
                Input::Wake => {}
                Input::Write(a, to) => {
                    let _ = write_tx.send((a, to));
                }
            }
            woken.notify_one();
        }
    };
    // Nor for a word to everyone being written out.
    let writes = async {
        while let Some((a, to)) = write_rx.recv().await {
            let a: Value = a;
            let to: tokio::sync::oneshot::Sender<Value> = to;
            let r = match a["type"].as_str() {
                Some("clone.quiz.more") => build_quiz::more(&node, &ai, &env).await,
                _ => act::preview(&node, &ai, &env, &a).await,
            };
            let _ = to.send(r);
        }
        std::future::pending::<()>().await;
    };
    let rounds = async {
        let mut r = Round::default();
        while Arc::strong_count(&node) > 1 {
            if again.swap(false, Ordering::SeqCst) {
                r.look_again();
            }
            round(&node, api, &ai, &env, &mut r).await;
            let wait = {
                let n = node.lock().await;
                if idle(n.db(), n.device_id()) && n.status() == Status::Ready {
                    IDLE_EVERY
                } else {
                    EVERY
                }
            };
            tokio::select! {
                () = woken.notified() => {}
                () = tokio::time::sleep(wait) => {}
            }
        }
    };
    // Whichever ends first ends both: the node is gone, or nobody can come in any more.
    tokio::select! {
        () = doors => {}
        () = rounds => {}
        () = thinking => {}
        () = writes => {}
        () = build::run(&node, api, &ai, &env) => {}
    }
}

/// One round: the server's side of it, answering, remembering, what the Mac and the phones show.
pub async fn round<A, P, R, C>(node: &Mutex<Node<A, P>>, api: &C, ai: &R, env: &Env, r: &mut Round)
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let now = (env.now)();
    tidy(&mut *node.lock().await, env, now);
    if node.lock().await.status() == Status::Ready {
        settle_cards(&mut *node.lock().await, env, now);
        server(node, api, r, now).await;
        tell_everyone(node, api, env).await;
        let here = {
            let n = node.lock().await;
            on(n.db(), n.device_id())
        };
        if here {
            by_itself(&mut *node.lock().await, env, now);
            reports(&mut *node.lock().await, env, now);
        }
        // The address screen with the ID asked of my phone: while waking, before the clone
        // is on anywhere.
        if now - r.id_poll_at >= interview::run::ID_POLL_MS {
            r.id_poll_at = now;
            interview::run::address_poll(node, api, env).await;
        }
        if here && now >= r.until {
            unsent(node, api, env).await;
            if let Some(t) = answer(node, api, ai, env).await {
                pause(node, env, r, t).await;
            }
        }
        // A conversation that ended is remembered also after I went offline.
        if now >= r.until {
            let home = {
                let n = node.lock().await;
                home_here(n.db(), n.device_id())
            };
            if home && let Some(t) = remember(node, ai, env).await {
                pause(node, env, r, t).await;
            }
        }
    }
    show(node, env, r).await;
}

/// What needs nobody: replies waiting for my nod that the conversation has gone past; the log of
/// those forgotten as their request came in.
fn tidy<A: Api, P: Phones>(n: &mut Node<A, P>, env: &Env, now: i64) {
    for p in act::open_pending(n.db(), None) {
        if p.over(n.db()) || now - p.at_ms > PENDING_MS {
            if talk::i_spoke(n.db(), &p.peer, p.reply_to.as_deref()) {
                been_there(n.db(), &p.peer);
            }
            act::close_pending(n, &p, "dropped", now);
        }
    }
    // Asked me, and I answered them myself in the conversation.
    for q in learn::open(n.db()) {
        if !q.peer.is_empty() && talk::i_spoke_since(n.db(), &q.peer, q.at_ms) {
            match learn::close(n.db(), &q.question_id, "closed", None) {
                Ok(()) => question_off(n, &q, now),
                Err(e) => eprintln!("clone: {e}"),
            }
        }
    }
    n.db().with_conn(|c| {
        let _ = c.execute(
            "DELETE FROM clone_auto WHERE msg_id NOT IN (SELECT msg_id FROM people_outbox)",
            [],
        );
        // Their copies have long come back.
        let _ = c.execute(
            "DELETE FROM clone_unsent WHERE tries = -1 AND next_ms < ?1",
            params![now - 86_400_000],
        );
    });
    if let Some(v) = n.db().kv(LOG_LATER).filter(Value::is_array) {
        for who in v.as_array().into_iter().flatten().filter_map(Value::as_str) {
            (env.unlog)(who, &words::line(words::mine(n.db()), THEY_ASKED, &[]));
        }
        let _ = n.db().set_kv(LOG_LATER, &Value::Null);
    }
}

/// What waits for my nod waits a week.
const PENDING_MS: i64 = 7 * 86_400_000;

/// The state's `profile` and `clone`, the interview's part with it.
pub(crate) fn whole_view(db: &PeopleDb, device: &str, now: i64, tz_minutes: i32) -> (Value, Value) {
    let mut v = act::view(db, device, now, tz_minutes);
    let mine = interview::view(db, &Profile::load(db));
    for (k, x) in mine.as_object().into_iter().flatten() {
        v.1["setup"][k] = x.clone();
    }
    v
}

/// "Handed to {owner}" is said for a card handed over this lately; later it is no news to them.
const HANDED_MS: i64 = 10 * 60_000;

/// The cards handed over: kept as that whether I have the clone online or not, so that
/// what I do with the matter is told; only the clone's own word about it needs it online.
fn settle_cards<A: Api, P: Phones>(n: &mut Node<A, P>, env: &Env, now: i64) {
    if !home_here(n.db(), n.device_id()) {
        return;
    }
    let who = owner(n.db());
    for x in matter::news(n.db()) {
        if x.state != "handed" {
            continue;
        }
        match cards::set(n.db(), &x.card.card_id, "handed") {
            Ok(true) => {
                let peer = x.card.peer.clone();
                let name = name_of(n.db(), &peer);
                let title = x.card.json["title"].as_str().unwrap_or("").to_string();
                if on(n.db(), n.device_id())
                    && tier_of(n.db(), &peer) != Tier::Me
                    && now - x.at_ms < HANDED_MS
                {
                    let direct = crate::ask_take::auto_reply(n.db());
                    let say = Say::own(talk::handed(words::theirs(n.db(), &peer), &who));
                    send(n, &peer, None, &who, &say, direct, now);
                }
                (env.log)(
                    &words::line(
                        words::mine(n.db()),
                        words::k("Wrote up what {name} needs: {title}"),
                        &[("name", &name), ("title", &title)],
                    ),
                    &name,
                    &who_is(&peer),
                );
            }
            Ok(false) => {}
            Err(e) => eprintln!("clone: {e}"),
        }
    }
}

/// What comes by itself, each only as often as it may: a sentence to ask again is put
/// in front of me, the day's card of what it lacks.
fn by_itself<A: Api, P: Phones>(n: &mut Node<A, P>, env: &Env, now: i64) {
    let who = owner(n.db());
    let m = words::mine(n.db());
    let up = Profile::load(n.db()).does.follow_up;
    let due = reach::due(n.db(), up, now, |peer, since| {
        talk::moved_on(n.db(), peer, None, since)
    });
    for k in due {
        let text = introduced(n, &k.peer, &who, &k.say, false, now);
        let name = name_of(n.db(), &k.peer);
        let mut say = Say::own(text.clone());
        let p = Profile::load(n.db());
        say.extra.heed = net::caught(
            &k.say,
            &net::Of {
                profile: &p,
                owner: &who,
                name: &name,
                asked: &k.about,
                known: "",
                cited: ("", ""),
                mine: m,
                their_card: false,
            },
        );
        let held = hold(
            n,
            &Hold {
                peer: &k.peer,
                say: &say,
                reason: "follow_up",
                reply_to: None,
                kind: "clone_pending",
                title: &t(m, "Your clone has a draft for {name}", &[("name", &name)]),
                line: &text,
                buttons: &[words::k("Later"), words::k("View")],
            },
            now,
        );
        if held && let Err(e) = reach::mark(n.db(), &k.follow_id, "asked") {
            eprintln!("clone: {e}");
        }
    }
    match learn::card(
        n.db(),
        words::owner(n.db()),
        midnight(now, (env.tz_minutes)()),
        now,
    ) {
        Ok(Some(c)) => {
            let mut p = json!({
                "type": "self.notice", "kind": "clone_questions", "title": c["title"], "line": c["line"],
                "buttons": [plain(m, "Later"), plain(m, "Answer")], "questions": c["questions"],
            });
            p["notice_id"] = json!(id_of(
                "nt",
                &format!("clone_questions|{}", c["questions"][0]["question_id"])
            ));
            mine(n, p, "people_decide", now);
        }
        Ok(None) => {}
        Err(e) => eprintln!("clone: the day's card: {e}"),
    }
}

/// A question's card goes off my devices: answered on one of them, or in the conversation.
pub(crate) fn question_off<A: Api, P: Phones>(n: &mut Node<A, P>, q: &learn::Question, now: i64) {
    let mut c = json!({
        "type": "self.notice", "kind": "clone_question", "question_id": q.question_id,
        "notice_id": id_of("nt", &format!("clone_question|{}", q.question_id)),
        "title": q.text, "line": "", "buttons": [], "done": true,
    });
    match q.peer.strip_prefix("web:") {
        Some(t) => c["web_thread_id"] = json!(t),
        None if !q.peer.is_empty() => c["peer"] = json!(q.peer),
        None => c["kind"] = json!("clone_questions"),
    }
    mine(n, c, "none", now);
}

async fn show<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, env: &Env, r: &mut Round) {
    let now = (env.now)();
    let (v, st) = {
        let n = node.lock().await;
        let v = whole_view(n.db(), n.device_id(), now, (env.tz_minutes)());
        let st = act::phone_state(n.db(), n.device_id(), &v.1);
        (v, st)
    };
    if publish(v) {
        (env.changed)();
    }
    // The day's count alone goes at most once a minute.
    let but_today = |v: &Value| {
        let mut v = v.clone();
        v["today"] = Value::Null;
        v
    };
    let since = now - r.stated_at;
    if !st.is_null()
        && (but_today(&st) != but_today(&r.state)
            || st != r.state && since >= 60_000
            || since >= STATE_AGAIN_MS)
    {
        r.state = st.clone();
        r.stated_at = now;
        let mut st = st;
        st["created_at"] = json!(pocketpane_ledger::iso(now.max(0) as u64));
        (env.phone)(None, st);
    }
}

/// What was passed to me for someone and not answered by me since (kv `clone_passed:{peer}`): the clone says it is
/// still waiting instead of passing it again.
const PASSED: &str = "clone_passed:";
/// Told "You can have one too" (kv `clone_invited:{peer}`, when).
const INVITED: &str = "clone_invited:";
/// Said "I'm a bit stuck right now" (kv `clone_stuck:{peer}`, when): once in a while.
const STUCK: &str = "clone_stuck:";
/// Tried once more after no answer (kv `clone_retry:{peer}`, when).
const RETRY: &str = "clone_retry:";
/// Where someone gets a clone of their own.
pub const INVITE_URL: &str = "https://openpeas.com/download";

fn passed_now(db: &PeopleDb, peer: &str, what: &str, now: i64) {
    let mut v: Vec<Value> = db
        .kv(&format!("{PASSED}{peer}"))
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    v.push(json!({ "what": what, "at": now }));
    if v.len() > 10 {
        v.remove(0);
    }
    let _ = db.set_kv(&format!("{PASSED}{peer}"), &json!(v));
}

/// What was passed to me for them since I last said something to them myself.
pub fn passed_waiting(db: &PeopleDb, peer: &str) -> Vec<String> {
    let mine = db
        .conversation(peer)
        .iter()
        .filter(|m| m.dir == "out" && m.by.as_deref() == Some("human"))
        .filter_map(|m| m.server_ms.or(Some(m.got_ms)))
        .max()
        .unwrap_or(0);
    db.kv(&format!("{PASSED}{peer}"))
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter(|x| x["at"].as_i64().unwrap_or(0) > mine)
        .filter_map(|x| x["what"].as_str().map(String::from))
        .collect()
}

fn invited(db: &PeopleDb, peer: &str) -> bool {
    db.kv(&format!("{INVITED}{peer}")).is_some()
}

/// "I'm a bit stuck right now" to them, at most once in ten minutes, and only where it goes without my nod.
fn stuck_once<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    d: &talk::Due,
    who: &str,
    direct: bool,
    now: i64,
) {
    let key = format!("{STUCK}{}", d.peer);
    if !direct
        || n.db()
            .kv(&key)
            .and_then(|v| v.as_i64())
            .is_some_and(|t| now - t < 10 * 60_000)
    {
        return;
    }
    let l = words::theirs(n.db(), &d.peer);
    let last = d.lines.last().map(|m| m.msg_id.clone());
    send(
        n,
        &d.peer,
        last,
        who,
        &Say::own(talk::stuck(l)),
        direct,
        now,
    );
    let _ = n.db().set_kv(&key, &json!(now));
}

/// Whether a run with no answer is tried once more (not twice in ten minutes for one person).
fn retry_once(db: &PeopleDb, peer: &str, now: i64) -> bool {
    let key = format!("{RETRY}{peer}");
    if db
        .kv(&key)
        .and_then(|v| v.as_i64())
        .is_some_and(|t| now - t < 10 * 60_000)
    {
        return false;
    }
    let _ = db.set_kv(&key, &json!(now));
    true
}

/// Told "That's all for today" in its own words with the day's last reply (kv `clone_wrapped:{peer}`, the day).
const WRAPPED: &str = "clone_wrapped:";

/// What of today's limits the model is told before it answers, so it says them in its own words:
/// this run is the last it may answer them today; the matters handed to me today are enough.
fn day_ends(db: &PeopleDb, peer: &str, last_call: bool, midnight: i64) -> String {
    let mut s = String::new();
    if last_call {
        let _ = db.set_kv(&format!("{WRAPPED}{peer}"), &json!(midnight));
        s.push_str("This is the last reply you can give them today: first answer what they just said, then add in your own words, in passing, that this is all for today and that they can leave a message, which will be seen.\n");
    }
    if cards::made_since(db, peer, "ask_card", midnight) >= cards::MATTERS_A_DAY {
        s.push_str("Enough has been passed on for them today: if they want to hand over another new matter, do not write ask_card; write kind chat and say in your own words that this is all you can note down today and they can come back tomorrow.\n");
    }
    s
}

/// Who my clone was with, said once it is over:
/// ten minutes after the last word of a stretch of talk it took part in (a stretch: words no more than ten minutes
/// apart), one line to my devices that my phone shows in my conversation with them, never on the home page and
/// never ringing (what the clone answered is answered: nothing waits for me), and a line in the activity log.
/// The minutes are that stretch's alone: what I said to them hours later is not the clone keeping them company
/// (12-18: a stretch of 11 minutes was said to be 688, counted on to my own word the next morning). In my
/// language, not the one the clone talks to others in. Nothing about how long anyone waited.
fn reports<A: Api, P: Phones>(n: &mut Node<A, P>, env: &Env, now: i64) {
    const QUIET: i64 = 10 * 60_000;
    let peers: Vec<String> = n.db().with_conn(|c| {
        c.prepare(
            "SELECT DISTINCT peer FROM people_messages WHERE by = 'clone' AND dir = 'out' AND got_ms > ?1",
        )
        .and_then(|mut q| q.query_map(params![now - 86_400_000], |r| r.get(0)).map(|v| v.flatten().collect()))
        .unwrap_or_default()
    });
    for peer in peers {
        let key = format!("clone_report:{peer}");
        let upto = n
            .db()
            .kv(&key)
            .and_then(|r| r["upto"].as_i64())
            .unwrap_or(0);
        let all = n.db().conversation(&peer);
        let at = |m: &Message| m.server_ms.unwrap_or(m.got_ms);
        let mut session: Vec<&Message> = all
            .iter()
            .filter(|m| at(m) > upto.max(now - 86_400_000) && m.status != "withdrawn")
            .collect();
        session.sort_by_key(|m| at(m));
        let mut stretches: Vec<Vec<&Message>> = vec![];
        for m in session {
            match stretches.last_mut() {
                Some(s) if s.last().is_some_and(|l| at(m) - at(l) <= QUIET) => s.push(m),
                _ => stretches.push(vec![m]),
            }
        }
        let mut done_upto = upto;
        for s in stretches {
            let (Some(first), Some(last)) = (s.first().map(|m| at(m)), s.last().map(|m| at(m)))
            else {
                continue;
            };
            if now - last < QUIET {
                break;
            }
            done_upto = last;
            if !s
                .iter()
                .any(|m| m.dir == "out" && m.by.as_deref() == Some("clone"))
            {
                continue;
            }
            let done: Vec<&&Message> = s
                .iter()
                .filter(|m| {
                    m.plain
                        .as_ref()
                        .is_some_and(|p| p["card"]["kind"] == "build_done")
                })
                .collect();
            let made: Vec<String> = done
                .iter()
                .filter_map(|m| {
                    m.plain.as_ref()?["card"]["title"]
                        .as_str()
                        .map(String::from)
                })
                .collect();
            let minutes = ((last - first) / 60_000).max(1);
            let l = words::owner(n.db());
            let name = name_of(n.db(), &peer);
            let mut line = t(
                l,
                "Kept {name} company for you, {n} min",
                &[("name", &name), ("n", &minutes.to_string())],
            );
            if let Some(x) = made.last() {
                line.push_str(&t(l, ", made “{title}”", &[("title", x)]));
            }
            let mut c = card(
                l,
                "clone_report",
                &format!("{peer}|{first}"),
                &peer,
                &name,
                &line,
                &[],
            );
            // My phone writes the line itself, in its own language: how long, what was made, where in the talk.
            c["minutes"] = json!(minutes);
            c["made"] = json!(made);
            c["at_ms"] = json!(last);
            // Opened on the thing it made, the last of them.
            if let Some(m) = done.last() {
                c["focus_msg_id"] = json!(m.msg_id);
            }
            mine(n, c, "none", now);
            (env.log)(
                &words::line(
                    l,
                    "Kept {name} company for you, {n} min",
                    &[("name", &name), ("n", &minutes.to_string())],
                ),
                &name,
                &who_is(&peer),
            );
            eprintln!("clone: reported {peer}: {minutes} min, {} made", made.len());
        }
        if done_upto != upto {
            let _ = n.db().set_kv(&key, &json!({ "upto": done_upto }));
        }
    }
}

/// Out of quota: my devices are told once for a reset, nothing runs until then (8.3).
async fn pause<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    env: &Env,
    r: &mut Round,
    (peer, t): (String, Trouble),
) {
    let now = (env.now)();
    r.until = t.again_at(now).unwrap_or(now + crate::ask::BUSY_PAUSE_MS);
    if let Trouble::Quota { resets_at } = &t {
        let key = resets_at.clone().unwrap_or_default();
        if r.told.as_deref() != Some(&key) {
            r.told = Some(key);
            let who = (!peer.starts_with("web:")).then_some(peer.as_str());
            let mut n = node.lock().await;
            let l = words::mine(n.db());
            let tz = (env.tz_minutes)();
            let p = trouble_plain(None, who, Purpose::CloneReply, &t, tz, now, l);
            mine(&mut *n, p, "none", now);
        }
    }
}

/// To my own devices.
pub(crate) fn mine<A: Api, P: Phones>(n: &mut Node<A, P>, p: Value, push: &str, now: i64) {
    let Some(me) = n.me().map(String::from) else {
        return;
    };
    if let Err(e) = n.queue(&me, p, push, vec![], None, now) {
        eprintln!("clone: not queued for my devices: {e}");
    }
}

// ---------------------------------------------------------------- the server's side

async fn server<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    r: &mut Round,
    now: i64,
) {
    let every = {
        let n = node.lock().await;
        if idle(n.db(), n.device_id()) {
            SERVER_IDLE_MS
        } else {
            SERVER_EVERY_MS
        }
    };
    if r.server_at.is_none_or(|t| now - t >= every) {
        r.server_at = Some(now);
        if let Ok(c) = api.call("GET", "/v1/server-config", None).await
            && c.status == 200
        {
            let n = node.lock().await;
            if let Err(e) = take_policy(n.db(), &c.body) {
                eprintln!("clone: the server's switch not kept: {e}");
            }
        }
        match api.call("GET", "/v1/clone/settings", None).await {
            Ok(s) if s.status == 200 => {
                let n = node.lock().await;
                if let Err(e) = take_settings(n.db(), &s.body, now) {
                    eprintln!("clone: the server's settings not kept: {e}");
                }
            }
            // A server without the clone yet: what was known stays.
            Ok(s) if s.status == 404 => {}
            Ok(s) => eprintln!("clone: GET /v1/clone/settings answered {}", s.status),
            Err(e) => eprintln!("clone: GET /v1/clone/settings: {e}"),
        }
        read_home_name(node, api).await;
        let mine = own_profile(node, api).await;
        let n = node.lock().await;
        if let Some(p) = mine {
            note_own(&n, &p);
        }
    }
    if now < r.retry_at {
        return;
    }
    let told = put_settings(node, api, now).await;
    // With the rest, every few minutes: not each round.
    if told && r.server_at == Some(now) {
        interview::run::public(node, api).await;
        build::pages(node, api).await;
    }
    let quieted = quiet(node, api, r, now).await;
    if !told || !quieted {
        r.retry_at = now + 30_000;
    }
    if !tell_cards(node, api).await {
        r.retry_at = now + 30_000;
    }
    for peer in {
        let n = node.lock().await;
        memory::to_tell(n.db())
    } {
        let Some(t) = peer.strip_prefix("web:") else {
            continue;
        };
        let path = format!("/v1/web/threads/{t}/forgotten");
        match api.call("POST", &path, Some(json!({}))).await {
            // Gone with the conversation: nobody left to tell.
            Ok(a) if a.status < 300 || a.status == 404 => {
                let _ = memory::told(node.lock().await.db(), &peer);
            }
            Ok(a) => {
                eprintln!("clone: {path} answered {}", a.status);
                r.retry_at = now + 30_000;
            }
            Err(e) => {
                eprintln!("clone: {path}: {e}");
                r.retry_at = now + 30_000;
                break;
            }
        }
    }
}

/// "{owner} accepted what you handed over" on the web's page; a contact sees it in their app.
async fn tell_cards<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C) -> bool {
    let news = {
        let n = node.lock().await;
        if !home_here(n.db(), n.device_id()) {
            return true;
        }
        matter::news(n.db())
    };
    let mut whole = true;
    for x in news.into_iter().filter(|x| x.state != "handed") {
        if let Some(t) = x.card.peer.strip_prefix("web:") {
            let path = format!("/v1/web/threads/{t}/cards/{}/status", x.card.card_id);
            let mut b = json!({ "status": x.state });
            if !x.note.is_empty() {
                b["note"] = json!(x.note);
            }
            match api.call("POST", &path, Some(b)).await {
                // Gone, or told already by another device of mine: nothing more to say.
                Ok(a) if a.status < 300 || [400, 404, 409].contains(&a.status) => {}
                Ok(a) => {
                    eprintln!("clone: a card's status answered {}", a.status);
                    whole = false;
                    continue;
                }
                Err(e) => {
                    eprintln!("clone: a card's status: {e}");
                    whole = false;
                    continue;
                }
            }
        }
        if let Err(e) = cards::set(node.lock().await.db(), &x.card.card_id, x.state) {
            eprintln!("clone: {e}");
        }
    }
    whole
}

/// What `GET /v1/clone/settings` says: where the home is, online or
/// not, the address.
pub fn take_settings(db: &PeopleDb, s: &Value, now: i64) -> Result<(), String> {
    // Told of waking here first: until the server has it, what it says is from before.
    if db.kv(UNSENT) == Some(json!("home")) {
        return Ok(());
    }
    // Woken here, and the server does not know: told (again).
    if !s["home_device_id"].is_string() && Profile::load(db).awake_ms.is_some() {
        return db.set_kv(UNSENT, &json!("home"));
    }
    let home = s["home_device_id"].as_str();
    // Being woken again here: what the server has is the one from before.
    let there =
        home.is_some() && db.kv(WAKING_AGAIN).filter(Value::is_string) != home.map(Value::from);
    db.set_kv(HOME, &json!(home))?;
    db.set_kv(AWAKE, &json!(there))?;
    set_online(
        db,
        there && s["online"] == true,
        s["online_since_ms"].as_i64(),
        now,
    )?;
    db.set_kv(ADDRESS, &json!(s["address"].as_str()))
}

/// On or offline as of now; `since`: when the server says I put it online (this computer may have
/// been off through all of it), else when this computer saw it.
pub(crate) fn set_online(
    db: &PeopleDb,
    on: bool,
    since: Option<i64>,
    now: i64,
) -> Result<(), String> {
    let was = db.kv(ONLINE) == Some(json!(true));
    if on && let Some(t) = since.or((!was).then_some(now)) {
        db.set_kv(ONLINE_SINCE, &json!(t))?;
    }
    db.set_kv(ONLINE, &json!(on))
}

/// My own name and picture (the sealed profile, opened with my profile key).
pub(crate) async fn own_profile<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
) -> Option<Value> {
    read_own_profile(node, api).await.ok().flatten()
}

/// My name and picture as they are now, kept for the Mac's page and for what the clone says.
fn note_own<A: Api, P: Phones>(n: &Node<A, P>, p: &Value) {
    let (name, face) = (
        p["name"].as_str().unwrap_or(""),
        p["avatar_jpeg_b64"].as_str(),
    );
    // "owner changed name or avatar, the web page follows": what anyone sees at my address is a copy of
    // this one. My phone sends it too when I change it there; this is for when that did
    // not arrive. Pages made before are left as they are.
    let mut h = Sha256::new();
    h.update(name.as_bytes());
    h.update([0]);
    h.update(face.unwrap_or("").as_bytes());
    let shown = hex(h.finalize().as_slice());
    let v = json!({
        "name": name,
        "has_avatar": face.is_some(),
        // Another picture than before: the page asks for it again.
        "rev": &shown[..12],
        "email": n.own_email(),
    });
    let before = owner(n.db());
    let shown = json!(shown);
    let addressed = n.db().kv(ADDRESS).is_some_and(|a| a.is_string());
    if addressed && n.db().kv(SHOWN) != Some(shown.clone()) {
        let _ = n
            .db()
            .set_kv(interview::run::PUBLIC_UNSENT, &json!(true))
            .and_then(|()| n.db().set_kv(SHOWN, &shown));
    }
    let _ = n.db().set_kv(MY_PROFILE, &v);
    // The opening says my name.
    if before != owner(n.db()) && home_here(n.db(), n.device_id()) {
        changed_settings(n.db());
    }
}

/// The longest name, and the largest picture (a JPEG), as the phone has them (`people/profile.ts`).
const NAME_MOST: usize = 20;
const FACE_MOST: usize = 40 * 1024;

/// "Add your photo" and my name, changed on the computer: `name` and `avatar_jpeg_b64` are each left
/// as they are when not given, `null` takes the picture away. Sealed as the phone seals them, one version on from the
/// server's; changed on the phone in between, it is read again and put once more.
pub(crate) async fn set_own_profile<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    a: &Value,
    now: i64,
) -> Result<(), &'static str> {
    use base64::Engine as _;
    let name = match &a["name"] {
        Value::Null => None,
        v => Some(
            v.as_str()
                .map(|n| n.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|n| (1..=NAME_MOST).contains(&n.chars().count()))
                .ok_or("bad_request")?,
        ),
    };
    let face = a.get("avatar_jpeg_b64");
    if let Some(Value::String(f)) = face {
        let b = base64::engine::general_purpose::STANDARD
            .decode(f)
            .map_err(|_| "bad_request")?;
        if b.len() > FACE_MOST || !b.starts_with(&[0xff, 0xd8, 0xff]) {
            return Err("bad_request");
        }
    } else if face.is_some_and(|f| !f.is_null()) || (face.is_none() && name.is_none()) {
        return Err("bad_request");
    }
    let (me, key) = node.lock().await.own_profile_key().ok_or("no_people")?;
    for _ in 0..3 {
        let (version, was) = sealed_own(node, api).await.map_err(|()| "offline")?;
        let mut p = was.unwrap_or_else(|| json!({}));
        if let Some(n) = &name {
            p["name"] = json!(n);
        } else if p["name"].as_str().is_none_or(|n| n.trim().is_empty()) {
            // None yet: what is before the @, as the phone fills in first.
            let n = node.lock().await;
            let mail = n.own_email().unwrap_or("");
            let front: String = mail.split('@').next().unwrap_or("").chars().collect();
            p["name"] = json!(front.chars().take(NAME_MOST).collect::<String>());
        }
        if let Some(f) = face {
            p["avatar_jpeg_b64"] = f.clone();
        }
        p["updated_at"] = json!(pocketpane_ledger::iso(now.max(0) as u64));
        let sealed = pocketpane_crypto::people::seal_profile(&key, &me, version + 1, &p)
            .map_err(|_| "failed")?;
        let b = json!({ "version": version + 1, "ciphertext": sealed });
        let r = api
            .call("PUT", "/v1/profile/sealed", Some(b))
            .await
            .map_err(|_| "offline")?;
        match r.status {
            200..=299 => {
                note_own(&*node.lock().await, &p);
                return Ok(());
            }
            409 => {}
            428 => return Err("terms"),
            x => {
                eprintln!("clone: PUT /v1/profile/sealed answered {x}");
                return Err("failed");
            }
        }
    }
    Err("failed")
}

/// The same; `Ok(None)`: the server says I have none, `Err`: it could not be read just now.
pub(crate) async fn read_own_profile<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
) -> Result<Option<Value>, ()> {
    sealed_own(node, api).await.map(|(_, p)| p)
}

/// With the version the server has; 0 and none when I have none.
async fn sealed_own<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
) -> Result<(i64, Option<Value>), ()> {
    let (me, key) = node.lock().await.own_profile_key().ok_or(())?;
    let path = format!("/v1/profile/sealed/{me}");
    let r = api.call("GET", &path, None).await.map_err(|_| ())?;
    if r.status == 404 {
        return Ok((0, None));
    }
    let (Some(v), Some(c), 200) = (
        r.body["version"].as_i64(),
        r.body["ciphertext"].as_str(),
        r.status,
    ) else {
        return Err(());
    };
    node.lock()
        .await
        .db()
        .open_profile(&key, &me, v, c)
        .map(|p| (v, Some(p)))
        .ok_or(())
}

// ---------------------------------------------------------------- may it speak, at this moment

/// What the server says right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Gate {
    /// It could be asked.
    read: bool,
    /// Online, and this is the home.
    on: bool,
    /// Its replies go without my nod. Never when it could not be asked.
    direct: bool,
}

/// Keeps what the two answers say and what comes of them.
fn gate(
    db: &PeopleDb,
    device: &str,
    config: &Result<Reply, String>,
    settings: &Result<Reply, String>,
    now: i64,
) -> Gate {
    let body = |r: &Result<Reply, String>| {
        r.as_ref()
            .ok()
            .filter(|r| r.status == 200)
            .map(|r| r.body.clone())
    };
    let kept = match (body(config), body(settings)) {
        (Some(c), Some(s)) => take_policy(db, &c)
            .and_then(|()| take_settings(db, &s, now))
            .inspect_err(|e| eprintln!("clone: {e}"))
            .is_ok(),
        _ => false,
    };
    Gate {
        read: kept,
        // Woken here and the server not told yet: another computer may still be speaking.
        on: on(db, device) && db.kv(UNSENT) != Some(json!("home")),
        direct: kept && crate::ask_take::auto_reply(db),
    }
}

/// Asked before a run and before its reply goes, never from memory: I may have taken it offline on
/// the phone or woken it on another computer a second ago.
async fn check<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, now: i64) -> Gate {
    let (c, s) = tokio::join!(
        api.call("GET", "/v1/server-config", None),
        api.call("GET", "/v1/clone/settings", None)
    );
    let n = node.lock().await;
    gate(n.db(), n.device_id(), &c, &s, now)
}

/// Whether a message in the outbox is one the clone wrote without my nod.
pub(crate) fn is_auto(db: &PeopleDb, msg_id: &str) -> bool {
    db.with_conn(|c| {
        c.query_row(
            "SELECT count(*) FROM clone_auto WHERE msg_id = ?1",
            params![msg_id],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
            > 0
    })
}

/// The moment such a message goes ([`Node::flush`]): may it still? `Some(false)`: taken back (with
/// the server's switch off now it waits for my nod instead); `None`: the server could not be asked,
/// it waits.
pub(crate) async fn still<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    o: &Outgoing,
    now: i64,
) -> Option<bool> {
    let c = n.call("GET", "/v1/server-config", None).await;
    let s = n.call("GET", "/v1/clone/settings", None).await;
    let g = gate(n.db(), n.device_id(), &c, &s, now);
    if !g.read {
        return None;
    }
    let p: Value = serde_json::from_str(&o.plain).unwrap_or(Value::Null);
    let peer = o.to_account.clone();
    let wanted = g.on
        && tier_of(n.db(), &peer) != Tier::Me
        && !talk::i_spoke(n.db(), &peer, p["reply_to"].as_str());
    if wanted && g.direct {
        return Some(true);
    }
    if let Err(e) = n.withdraw(o) {
        eprintln!("clone: a reply could not be taken back: {e}");
        return None;
    }
    if wanted {
        let extra = n.db().with_conn(|c| {
            c.query_row(
                "SELECT extra FROM clone_auto WHERE msg_id = ?1",
                params![o.msg_id],
                |r| r.get::<_, String>(0),
            )
            .unwrap_or_default()
        });
        let say = Say {
            text: p["text"].as_str().unwrap_or("").into(),
            sources: serde_json::from_value(p["sources"].clone()).unwrap_or_default(),
            extra: serde_json::from_str(&extra).unwrap_or_default(),
        };
        hold_for_nod(n, &peer, &say, p["reply_to"].as_str(), now);
    }
    Some(false)
}

/// The server's few numbers changed here: sent with the next round.
pub(crate) fn changed_settings(db: &PeopleDb) {
    if db.kv(UNSENT) != Some(json!("home")) {
        let _ = db.set_kv(UNSENT, &json!(true));
    }
}

/// What the server would not take of the settings, by its name there: `{name: {value, at}}`. It is
/// left out of what is sent until it is another, or a while has gone (the server may be a newer one).
const REFUSED: &str = "clone_settings_refused";
const REFUSED_MS: i64 = 6 * 3_600_000;

/// The settings the server did not take, as the page knows them; nothing that is still on its way.
pub(crate) fn not_taken(db: &PeopleDb) -> Vec<String> {
    let Some(v) = db
        .kv(REFUSED)
        .filter(|v| v.as_object().is_some_and(|o| !o.is_empty()))
    else {
        return vec![];
    };
    // Changed since, it is another: on its way.
    let now = Profile::load(db).server_settings(words::mine(db), &owner(db));
    let all = v.as_object().into_iter().flatten();
    all.filter(|(k, x)| x["said"] == true && x["value"] == now[k.as_str()])
        .map(|(k, _)| match k.as_str() {
            "card_one_liner" => "one_liner".into(),
            "clone_name" => "name".into(),
            "can_help_by_lang" | "can_help" => "can_help".into(),
            k => k.into(),
        })
        .collect::<std::collections::BTreeSet<String>>()
        .into_iter()
        .collect()
}

/// The settings as they go: without what the server would not take last time.
fn to_send(db: &PeopleDb, now: i64) -> Value {
    let mut b = Profile::load(db).server_settings(words::mine(db), &owner(db));
    let no = db.kv(REFUSED).unwrap_or(Value::Null);
    if let Some(o) = b.as_object_mut() {
        o.retain(|k, v| {
            let x = &no[k.as_str()];
            x.is_null() || x["value"] != *v || now - x["at"].as_i64().unwrap_or(0) >= REFUSED_MS
        });
    }
    b
}

/// Which of the fields a 400 is about: the server names it (its message says the field `card_one_liner` is too long, in Chinese), and whether
/// it does not know the field at all (an older one).
fn refused_field(b: &Value, said: &Value) -> Option<(String, bool)> {
    let m = said["error"]["message"].as_str()?;
    let mut all: Vec<&String> = b.as_object()?.keys().collect();
    // `can_help_by_lang` before `can_help`.
    all.sort_by_key(|k| std::cmp::Reverse(k.len()));
    let k = all.into_iter().find(|k| m.contains(k.as_str()))?;
    let low = m.to_lowercase();
    let unknown = i18n::clone::UNKNOWN_FIELD.iter().any(|w| low.contains(w));
    Some((k.clone(), unknown))
}

/// Sends the server what it has not got; false when it did not take it. One field it will not take
/// does not keep the others back: those go without it, and the page says which it was.
async fn put_settings<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    now: i64,
) -> bool {
    let (what, body) = {
        let n = node.lock().await;
        let what = n.db().kv(UNSENT).unwrap_or(Value::Null);
        if what.is_null() || what == false || !home_here(n.db(), n.device_id()) {
            return true;
        }
        let mut b = to_send(n.db(), now);
        if what == "home" {
            b["become_home"] = json!(true);
            b["online"] = json!(n.db().kv(ONLINE) == Some(json!(true)));
        }
        (what, b)
    };
    let mut left = body.clone();
    let mut no = serde_json::Map::new();
    let mut r = api
        .call("PUT", "/v1/clone/settings", Some(left.clone()))
        .await;
    while let Ok(a) = &r
        && a.status == 400
        && left.as_object().is_some_and(|o| !o.is_empty())
    {
        let out: Vec<(String, bool)> = match refused_field(&left, &a.body) {
            Some(x) => vec![x],
            // It does not say which: the words go (what it might not know or not like), the numbers
            // and switches it has always known stay.
            None => [
                "become_home",
                "can_help",
                "can_help_by_lang",
                "clone_name",
                "card_one_liner",
            ]
            .iter()
            .filter(|k| !left[**k].is_null())
            .map(|k| ((*k).into(), !["clone_name", "card_one_liner"].contains(k)))
            .collect(),
        };
        if out.is_empty() {
            break;
        }
        for (k, unknown) in out {
            if let Some(v) = left.as_object_mut().and_then(|o| o.remove(&k)) {
                // Empty, nothing of mine is missing there; a field it does not know is no mistake.
                let said = !unknown && v != json!("");
                no.insert(k, json!({ "value": v, "at": now, "said": said }));
            }
        }
        r = api
            .call("PUT", "/v1/clone/settings", Some(left.clone()))
            .await;
    }
    let mut n = node.lock().await;
    match r {
        Ok(a) if a.status < 300 => {
            no.retain(|k, _| !["become_home", "online"].contains(&k.as_str()));
            for k in no.keys() {
                eprintln!("clone: the server does not take {k}");
            }
            // What it would not take before and is the same still.
            let before = n.db().kv(REFUSED).unwrap_or(Value::Null);
            for (k, v) in before.as_object().into_iter().flatten() {
                if body[k.as_str()].is_null() && !no.contains_key(k) {
                    no.insert(k.clone(), v.clone());
                }
            }
            let _ = n.db().set_kv(REFUSED, &json!(no));
            // Changed again meanwhile: sent again.
            let mut sent = left;
            if let Some(o) = sent.as_object_mut() {
                o.retain(|k, _| !["become_home", "online"].contains(&k.as_str()));
            }
            let same = to_send(n.db(), now) == sent;
            let _ = n.db().set_kv(UNSENT, &json!(!same));
            if what == "home" {
                let d = n.device_id().to_string();
                let _ = n.db().set_kv(HOME, &json!(d));
                // The server learns that this device speaks for me (`clone/1`).
                n.register_again();
            }
            true
        }
        Ok(a) if a.status == 409 => {
            eprintln!("clone: the server has another home for it");
            let _ = n.db().set_kv(UNSENT, &json!(false));
            true
        }
        Ok(a) => {
            eprintln!("clone: PUT /v1/clone/settings answered {}", a.status);
            false
        }
        Err(e) => {
            eprintln!("clone: PUT /v1/clone/settings: {e}");
            false
        }
    }
}

/// People the clone receives do not ring me one sentence at a time (architecture 11.3, CC-062):
/// their `notify` is turned down while it does, and back up when it does not. Only those turned
/// down here are turned up: "Mute message notifications" is the person's.
async fn quiet<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    r: &mut Round,
    now: i64,
) -> bool {
    let (received, sig, quieted) = {
        let n = node.lock().await;
        let db = n.db();
        let quieted: Vec<String> = db
            .kv(QUIETED)
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        if !home_here(db, n.device_id()) && quieted.is_empty() {
            return true;
        }
        let up = on(db, n.device_id());
        let mut v: Vec<String> = db
            .contacts()
            .into_iter()
            .map(|(a, _)| a)
            .filter(|a| up && tier_of(db, a) != Tier::Me)
            .collect();
        v.sort();
        let sig = v.join(",");
        (v, sig, quieted)
    };
    let due = r.notify_at.is_none_or(|t| now - t >= NOTIFY_EVERY_MS) || r.notify_for != sig;
    if !due {
        return true;
    }
    let Ok(c) = api.call("GET", "/v1/contacts", None).await else {
        return false;
    };
    if c.status != 200 {
        return false;
    }
    {
        let n = node.lock().await;
        if let Err(e) = crate::ask_take::take_contacts(n.db(), &c.body["items"], now) {
            eprintln!("clone: the contacts not kept: {e}");
        }
    }
    let mut left = quieted.clone();
    let mut whole = true;
    let muted = muted_of(&c.body["items"], &quieted);
    for x in c.body["items"].as_array().into_iter().flatten() {
        let (Some(a), notify) = (x["account_id"].as_str(), x["notify"].as_str().unwrap_or(""))
        else {
            continue;
        };
        let want = if received.iter().any(|p| p == a) {
            if notify != "all" {
                continue;
            }
            "decisions"
        } else {
            let ours = quieted.iter().any(|p| p == a);
            if !ours {
                continue;
            }
            if notify != "decisions" {
                // The person changed it since: theirs.
                left.retain(|p| p != a);
                continue;
            }
            "all"
        };
        let path = format!("/v1/contacts/{a}");
        match api
            .call("PATCH", &path, Some(json!({ "notify": want })))
            .await
        {
            Ok(r) if r.status < 300 => {
                left.retain(|p| p != a);
                if want == "decisions" {
                    left.push(a.into());
                }
            }
            _ => whole = false,
        }
    }
    {
        let n = node.lock().await;
        let _ = n.db().set_kv(QUIETED, &json!(left));
        let _ = n.db().set_kv(MUTED, &json!(muted));
    }
    if whole {
        r.notify_at = Some(now);
        r.notify_for = sig;
    }
    whole
}

/// The contacts I muted myself, of the server's list. It says itself which were only turned down for
/// the clone (`quiet_by_clone`); an older one does not, then what was turned down here (`quieted`) is
/// taken for that.
fn muted_of(items: &Value, quieted: &[String]) -> Vec<String> {
    items
        .as_array()
        .into_iter()
        .flatten()
        .filter(|x| x["notify"].is_string() && x["notify"] != "all")
        .filter_map(|x| {
            let a = x["account_id"].as_str()?;
            let clone = x["quiet_by_clone"]
                .as_bool()
                .unwrap_or_else(|| quieted.iter().any(|q| q == a));
            (!clone).then(|| a.to_string())
        })
        .collect()
}

/// "People it remembers" opened: whom I muted as the server has it now (changed on the phone since).
pub(crate) async fn read_muted<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
) -> Result<(), &'static str> {
    let r = match api.call("GET", "/v1/contacts", None).await {
        Ok(r) if r.status == 200 => r,
        _ => return Err("offline"),
    };
    let n = node.lock().await;
    let quieted: Vec<String> = n
        .db()
        .kv(QUIETED)
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    n.db()
        .set_kv(MUTED, &json!(muted_of(&r.body["items"], &quieted)))
        .map_err(|_| "store")
}

/// What the computer it lives on is called; none when that is this one, or not known here.
pub(crate) fn home_name(db: &PeopleDb, device: &str) -> Option<String> {
    let home = db.kv(HOME)?;
    let home = home.as_str().filter(|h| *h != device)?.to_string();
    let n = db.kv(HOME_NAME).filter(|n| n["id"] == home.as_str())?;
    n["name"]
        .as_str()
        .filter(|n| !n.is_empty())
        .map(String::from)
}

/// Keeps [`HOME_NAME`]. Not read just now: what was known stays.
async fn read_home_name<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C) {
    let home = {
        let n = node.lock().await;
        n.db()
            .kv(HOME)
            .and_then(|h| h.as_str().map(String::from))
            .filter(|h| h != n.device_id())
    };
    let Some(home) = home else { return };
    let Ok(r) = api.call("GET", "/v1/devices", None).await else {
        return;
    };
    let all = r.body["devices"].as_array();
    if let Some(d) = all.and_then(|a| a.iter().find(|d| d["id"] == home.as_str())) {
        let v = json!({ "id": home, "name": d["label"] });
        let _ = node.lock().await.db().set_kv(HOME_NAME, &v);
    }
}

/// Whether I muted this contact myself.
pub(crate) fn muted(db: &PeopleDb, account: &str) -> bool {
    let all = db.kv(MUTED).unwrap_or(Value::Null);
    all.as_array()
        .is_some_and(|v| v.iter().any(|x| x == account))
}

/// I mute a contact, or no more, with my own hand on this computer: told to the server as mine
/// (`by_owner`), so that what the clone sets by itself never undoes it.
pub(crate) async fn mute<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    account: &str,
    on: bool,
) -> Result<(), &'static str> {
    let body = json!({ "notify": if on { "decisions" } else { "all" }, "by_owner": true });
    let path = format!("/v1/contacts/{account}");
    match api.call("PATCH", &path, Some(body)).await {
        Ok(r) if r.status < 300 => {}
        Ok(r) if r.status == 404 => return Err("gone"),
        Ok(r) if r.status < 500 && r.status != 429 => return Err("failed"),
        _ => return Err("offline"),
    }
    let n = node.lock().await;
    let list = |k: &str| -> Vec<String> {
        n.db()
            .kv(k)
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    };
    let (mut ours, mut mine) = (list(QUIETED), list(MUTED));
    ours.retain(|a| a != account);
    mine.retain(|a| a != account);
    if on {
        mine.push(account.into());
    }
    n.db()
        .set_kv(QUIETED, &json!(ours))
        .and_then(|()| n.db().set_kv(MUTED, &json!(mine)))
        .map_err(|_| "store")
}

// ---------------------------------------------------------------- answering

/// Two people at a time (V4 measured two runs at once).
async fn answer<A, P, R, C>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    ai: &R,
    env: &Env,
) -> Option<(String, Trouble)>
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let due = {
        let n = node.lock().await;
        let now = (env.now)();
        if let Err(e) = talk::clear_stale(n.db(), now) {
            eprintln!("clone: {e}");
            return None;
        }
        talk::contacts_due(n.db())
    };
    let now = (env.now)();
    // Deleted or blocked since the last list: nothing is run for them. No list to be had: no
    // contact is answered now.
    let listed = !due || crate::ask_take::ask_contacts(node, api, now).await;
    let due: Vec<Due> = {
        let n = node.lock().await;
        let p = Profile::load(n.db());
        let mut v: Vec<Due> = talk::due(n.db(), &p, now)
            .into_iter()
            .filter(|d| listed || d.peer.starts_with("web:"))
            .collect();
        // What I said myself where my clone is talking, after theirs.
        if listed {
            let theirs: Vec<String> = v.iter().map(|d| d.peer.clone()).collect();
            v.extend(
                talk::owner_due(n.db(), &p, now)
                    .into_iter()
                    .filter(|o| !theirs.contains(&o.peer)),
            );
        }
        v
    };
    if !due.is_empty() {
        reread(node, now).await;
    }
    if due.iter().any(|d| d.peer.starts_with("web:")) {
        names(node, api, &due).await;
    }
    for two in due.chunks(2) {
        let one = |d: Due| answer_one(node, api, ai, env, d);
        let got = match two {
            [a, b] => {
                let (x, y) = tokio::join!(one(a.clone()), one(b.clone()));
                x.or(y)
            }
            [a] => one(a.clone()).await,
            _ => None,
        };
        if got.is_some() {
            return got;
        }
    }
    None
}

/// The files that changed on the disk, read before anyone is answered and without holding the
/// contacts up: a phone's tap and the mailbox go on meanwhile.
async fn reread<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, now: i64) {
    let (old, list) = {
        let n = node.lock().await;
        (materials::rows(n.db()), Profile::load(n.db()).materials)
    };
    if list.is_empty() {
        return;
    }
    let (had, was) = (old.clone(), list.clone());
    let Ok((list, rows)) = tokio::task::spawn_blocking(move || materials::refresh(old, list)).await
    else {
        return;
    };
    if rows == had && list == was {
        return;
    }
    let n = node.lock().await;
    let mut p = Profile::load(n.db());
    // Picked anew on the page meanwhile: that is the newer one.
    if p.materials != was {
        return;
    }
    p.materials = list;
    if let Err(e) = materials::keep(n.db(), &rows).and_then(|()| p.save(n.db(), now)) {
        eprintln!("clone: materials not kept: {e}");
    }
}

/// What a web visitor is called: their public profile (`GET /v1/web/threads`).
async fn names<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, due: &[Due]) {
    {
        let n = node.lock().await;
        if due
            .iter()
            .filter(|d| d.peer.starts_with("web:"))
            .all(|d| n.db().kv(&format!("clone_visitor|{}", d.peer)).is_some())
        {
            return;
        }
    }
    let Ok(r) = api.call("GET", "/v1/web/threads", None).await else {
        return;
    };
    let n = node.lock().await;
    for x in r.body["items"].as_array().into_iter().flatten() {
        if let (Some(t), Some(name)) = (x["thread_id"].as_str(), x["display_name"].as_str()) {
            let name: String = name.trim().chars().take(40).collect();
            let _ = n
                .db()
                .set_kv(&format!("clone_visitor|web:{t}"), &json!(name));
        }
    }
}

/// What the clone calls someone: the name they gave themselves, never my note for them.
pub fn name_of(db: &PeopleDb, peer: &str) -> String {
    if peer.starts_with("web:") {
        return db
            .kv(&format!("clone_visitor|{peer}"))
            .and_then(|v| v.as_str().map(String::from))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| plain(words::mine(db), words::k("Someone")));
    }
    crate::ask::own_name(db, peer)
}

#[allow(clippy::too_many_lines)]
async fn answer_one<A, P, R, C>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    ai: &R,
    env: &Env,
    mut d: Due,
) -> Option<(String, Trouble)>
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let now = (env.now)();
    let web = d.peer.starts_with("web:");
    let before_run = check(node, api, now).await;
    if !before_run.on {
        // Not taken: mine to answer, or the other computer's.
        return None;
    }
    let (job, p, name, who, around, lang, own) = {
        let mut n = node.lock().await;
        let p = Profile::load(n.db());
        let now_said: Vec<&Message> = d.lines.iter().collect();
        let lang = words::this_time(n.db(), &d.peer, &now_said);
        // What I read of it (a question for me, what is missing, what to pass on) is in my
        // phone's language, where I read it, else the Mac's (2026-12-19: the Mac in English wrote
        // the day's card in English to a phone in Chinese).
        let own = words::owner(n.db());
        let who = owner(n.db());
        let name = name_of(n.db(), &d.peer);
        // The day's numbers: theirs, everyone's; a web visitor's the server counted already.
        let (left, everyone) = talk::left(n.db(), &p, &d.peer, midnight(now, (env.tz_minutes)()));
        let over = d
            .lines
            .iter()
            .position(|m| m.plain.as_ref().is_some_and(|x| x["over_quota"] == true))
            .unwrap_or(d.lines.len());
        let fits = over.min(usize::try_from(left).unwrap_or(usize::MAX));
        // This run takes the last of the day's for a contact: it says the day is over itself, in its own words, and
        // the written "That's all for today" is not said after it. A web visitor is told
        // by the page.
        let last_call =
            !web && fits > 0 && fits == d.lines.len() && i64::try_from(fits).ok() == Some(left);
        if fits < d.lines.len() {
            let rest = d.lines.split_off(fits);
            if let Err(e) = talk::mark(n.db(), &rest, "capped", now) {
                eprintln!("clone: {e}");
                return None;
            }
            let all = everyone && over > fits;
            capped(&mut n, env, &d, &name, &who, all, before_run.direct, now);
        }
        if d.lines.is_empty() {
            return None;
        }
        // Counted before it is run, and for good: a reply too long to send or a core that stops
        // halfway has cost the same.
        if let Err(e) = talk::hold(n.db(), &d.lines, now) {
            eprintln!("clone: {e}");
            return None;
        }
        if !web && !before_run.direct {
            let last = d.lines.last().map(|m| m.msg_id.as_str());
            thinking(&mut n, &d.peer, last, "now", now);
        }
        // What needs no AI: a card handed over, files handed in, "stop receiving".
        let Some(asked) = plain_things(&mut n, env, &d, &p, &name, &who, before_run.direct, now)
        else {
            let _ = talk::mark(n.db(), &d.lines, "done", now);
            let said_ms = d
                .lines
                .last()
                .map_or(now, |m| m.server_ms.unwrap_or(m.got_ms));
            if let Err(e) = memory::seen(n.db(), &d.peer, &d.account, &name, said_ms, now) {
                eprintln!("clone: {e}");
            }
            return None;
        };
        // "Quiz me" going on, and this is its answer.
        if let Some(t) = build_quiz::answered(n.db(), lang, &p, &d.peer, &who, &asked, now) {
            let _ = talk::mark(n.db(), &d.lines, "done", now);
            let said_ms = d
                .lines
                .last()
                .map_or(now, |m| m.server_ms.unwrap_or(m.got_ms));
            if let Err(e) = memory::seen(n.db(), &d.peer, &d.account, &name, said_ms, now) {
                eprintln!("clone: {e}");
            }
            let last = d.lines.last().map(|m| m.msg_id.clone());
            send(&mut n, &d.peer, last, &who, &t.say, before_run.direct, now);
            if t.low {
                build_quiz::low(&mut n, now);
            }
            drop(n);
            if web {
                unsent(node, api, env).await;
            }
            return None;
        }
        // "Forget me", asked once more a moment ago.
        let sure = format!("clone_forget|{}", d.peer);
        let waits = n
            .db()
            .kv(&sure)
            .and_then(|v| v.as_i64())
            .is_some_and(|t| now - t < 10 * 60_000);
        let _ = n.db().set_kv(&sure, &Value::Null);
        if waits && d.lines.len() == 1 && talk::says_yes_forget(&asked) {
            forgotten(&mut n, env, &d.peer, now, THEY_ASKED);
            // Of the language too: they come as if for the first time, but are answered in theirs.
            let _ = talk::mark(n.db(), &d.lines, "done", now);
            let last = d.lines.last().map(|m| m.msg_id.clone());
            send(
                &mut n,
                &d.peer,
                last,
                &who,
                &Say::own(talk::forgotten(lang)),
                before_run.direct,
                now,
            );
            return None;
        }
        let kept = materials::kept(n.db());
        let since = memory::forgotten_at(n.db(), &d.peer);
        let all = talk::recent(n.db(), &d.peer, since, usize::MAX);
        let is_now = |m: &Message| d.lines.iter().any(|x| x.msg_id == m.msg_id);
        let before: Vec<Message> = all.iter().filter(|m| !is_now(m)).cloned().collect();
        let before = before[before.len().saturating_sub(talk::LAST)..].to_vec();
        // Everything it ever told them: a file is not given away a piece a day either.
        let told = talk::told(n.db(), &d.peer, &d.account);
        let lately: Vec<String> = before.iter().rev().take(4).map(talk::words).collect();
        let lately = lately.join("\n");
        // Looked for with what they said just before too: "how much is that one".
        let said: Vec<&str> = before
            .iter()
            .filter(|m| m.by.as_deref() == Some("human"))
            .rev()
            .take(2)
            .filter_map(|m| m.plain.as_ref()?["text"].as_str())
            .chain([asked.as_str()])
            .collect();
        // What is about the work is held back by what it is about ([`talk::decide`]), not by what
        // it is from.
        let mut passages = materials::pick(&kept, &said.join("\n"));
        materials::about(&mut passages, &p.materials);
        let can_send = give::list(&p, &kept);
        let learned = learn::all(n.db());
        let theirs: Vec<&str> = all
            .iter()
            .filter(|m| m.by.as_deref() == Some("human") && m.dir == "in")
            .filter_map(|m| m.plain.as_ref()?["text"].as_str())
            .collect();
        let theirs = theirs.join("\n");
        let person = memory::of(n.db(), &d.peer);
        let build = build::stands(n.db(), &p, &d.peer, &d.account, before_run.direct, now);
        let prompt = talk::prompt(
            &name,
            person.as_ref(),
            &passages,
            &can_send,
            &cards::of(n.db(), &d.peer),
            &before,
            &d.lines,
            &passed_waiting(n.db(), &d.peer),
            d.go.as_deref(),
            now,
        );
        let job = Job {
            purpose: Purpose::CloneReply,
            system: talk::system(&p, &who, &learned, lang, own),
            prompt: format!(
                "{}{}{}{prompt}",
                days::now_line(now, (env.tz_minutes)()),
                build::told_model(&build, &name, lang),
                day_ends(
                    n.db(),
                    &d.peer,
                    last_call,
                    midnight(now, (env.tz_minutes)())
                )
            ),
            want_json: true,
            ask_id: None,
            peer: Some(d.peer.clone()),
        };
        let around = (
            passages, kept, told, asked, learned, can_send, theirs, lately,
        );
        (job, p, name, who, around, lang, own)
    };
    let (passages, kept, told, asked, learned, can_send, theirs, lately) = around;
    let mut r = ai.run(job.clone()).await;
    // What it comes to by the profile as it is at that moment.
    let decided = |v: &Value, fresh: &Profile, build: &build::Now, now: i64| {
        let mut v = v.clone();
        if fresh.prices != p.prices {
            // The lines it named are of the list before.
            v["quote"] = Value::Null;
        }
        sheet::as_shown(&mut v, &p.rules, &fresh.rules);
        let a = talk::Around {
            profile: fresh,
            owner: &who,
            name: &name,
            passages: &passages,
            kept: &kept,
            told: &told,
            asked: &asked,
            learned: &learned,
            can_send: &can_send,
            theirs: &theirs,
            lately: &lately,
            lang,
            mine: own,
            build,
            now,
        };
        talk::decide(&v, &a)
    };
    // Something in it, or a language the net does not know: a small model looks at that one
    // sentence (`net`). When I nod to each one myself it is mine to look at; on the web the server
    // may have been told otherwise by the time it gets there, so that one always is.
    let looked = match &mut r {
        Ok(a) if a.json.is_some() && (web || before_run.direct) => {
            let look = {
                let n = node.lock().await;
                let (now, fresh) = ((env.now)(), Profile::load(n.db()));
                let b = build::stands(n.db(), &fresh, &d.peer, &d.account, before_run.direct, now);
                a.json
                    .as_ref()
                    .and_then(|v| decided(v, &fresh, &b, now))
                    .and_then(|d| d.look)
            };
            match look {
                Some(l) => {
                    let v = look_once_more(node, ai, env, &l, &d.peer).await;
                    Some((l, v))
                }
                None => None,
            }
        }
        _ => None,
    };
    let now = (env.now)();
    let before_send = check(node, api, now).await;
    let direct = before_run.direct && before_send.direct;
    let mut n = node.lock().await;
    let day = midnight(now, (env.tz_minutes)());
    let spent = match &r {
        Ok(a) => &a.spent,
        Err(f) => &f.spent,
    };
    for c in record(n.db(), &job, spent, now) {
        (env.on_run)(c);
    }
    // As the person has it now: something may have been turned off while it was written.
    let fresh = Profile::load(n.db());
    let build = build::stands(n.db(), &fresh, &d.peer, &d.account, direct, now);
    let got = match r {
        Ok(a) => a.json.and_then(|v| {
            let mut got = decided(&v, &fresh, &build, now)?;
            let Some(l) = got.look.take() else {
                return Some(got);
            };
            if !web && !direct {
                // Mine to look at: my card says so.
                got.extra.heed = l.caught;
                return Some(got);
            }
            // Looked at as it goes now, or not at all.
            let v = match &looked {
                Some((was, v)) if *was == l => *v,
                _ => net::Verdict::Unknown,
            };
            Some(talk::turned(v, &l, &fresh, lang, own, &asked).unwrap_or(got))
        }),
        Err(f) => match f.trouble {
            t @ (Trouble::Quota { .. } | Trouble::Busy) => {
                if let Err(e) = talk::let_go(n.db(), &d.lines, now) {
                    eprintln!("clone: {e}");
                }
                eprintln!(
                    "clone: {} for {}; said so, tried again later",
                    t.outcome(),
                    d.peer
                );
                stuck_once(&mut n, &d, &who, direct, now);
                return Some((d.peer, t));
            }
            // Not answered: once more by itself a minute later, saying so; the second time
            // it stays for me as before.
            Trouble::Failed { why } if retry_once(n.db(), &d.peer, now) => {
                eprintln!("clone: no answer for {} ({why}); tried again later", d.peer);
                if let Err(e) = talk::let_go(n.db(), &d.lines, now) {
                    eprintln!("clone: {e}");
                }
                stuck_once(&mut n, &d, &who, direct, now);
                // Only theirs goes back; the round does not pause for everyone (the next round takes it up).
                return None;
            }
            _ => None,
        },
    };
    // Mine, and nothing for it to do (I was talking to them): quiet.
    if d.owner
        && got
            .as_ref()
            .is_none_or(|g| g.text.trim().is_empty() && g.extra.card.is_null())
    {
        let _ = talk::mark(n.db(), &d.lines, "done", now);
        eprintln!("clone: heard the owner in {}, nothing to do", d.peer);
        return None;
    }
    let Some(mut got) = got else {
        // "Could not be read": theirs stays for me to answer, shown in the conversation as it is.
        let _ = talk::mark(n.db(), &d.lines, "failed", now);
        let t = Trouble::Failed { why: String::new() };
        let peer = (!web).then_some(d.peer.as_str());
        let (tz, l) = ((env.tz_minutes)(), words::mine(n.db()));
        let p = trouble_plain(None, peer, Purpose::CloneReply, &t, tz, now, l);
        mine(&mut n, p, "none", now);
        return None;
    };
    // I answered meanwhile, took it over, went offline, or they asked to be forgotten: not sent.
    if !before_send.on
        || talk::taken_over(n.db(), &d)
        || Profile::load(n.db()).awake_ms != p.awake_ms
        || memory::forgotten_at(n.db(), &d.peer) >= d.lines[0].got_ms
    {
        let _ = talk::mark(n.db(), &d.lines, "skipped", now);
        return None;
    }
    if let Err(e) = talk::mark(n.db(), &d.lines, "done", now) {
        eprintln!("clone: {e}");
        return None;
    }
    let said_ms = d
        .lines
        .last()
        .map_or(now, |m| m.server_ms.unwrap_or(m.got_ms));
    if let Err(e) = memory::seen(n.db(), &d.peer, &d.account, &name, said_ms, now) {
        eprintln!("clone: {e}");
    }
    number(&n, &d.peer, lang, &who, &mut got, day, now);
    if got.what == What::Quiz {
        let t = build_quiz::begin(n.db(), lang, &fresh, &d.peer, now);
        (got.text, got.extra) = (t.say.text, t.say.extra);
        if t.low {
            build_quiz::low(&mut n, now);
        }
    }
    build::begin(n.db(), &d.peer, &d.account, lang, &mut got, now);
    let last = d.lines.last().map(|m| m.msg_id.clone());
    let say = Say {
        text: got.text.clone(),
        sources: got.sources.clone(),
        extra: got.extra.clone(),
    };
    send(&mut n, &d.peer, last.clone(), &who, &say, direct, now);
    // "You can have one too" once a conversation, after something made or a good talk.
    if got.invite && direct && !invited(n.db(), &d.peer) {
        let l = words::theirs(n.db(), &d.peer);
        let line = talk::invite(l, INVITE_URL);
        send(&mut n, &d.peer, last, &who, &Say::own(line), direct, now);
        let _ = n.db().set_kv(&format!("{INVITED}{}", d.peer), &json!(now));
    }
    came_of_it(&mut n, env, &d, &name, &who, &got, now);
    if direct {
        goodbye(&mut n, &d.peer, got.recap.as_ref(), now);
    }
    drop(n);
    if web || !got.extra.give.is_empty() {
        unsent(node, api, env).await;
    }
    if matches!(got.what, What::Build { .. }) {
        build::stir();
    }
    None
}

/// The second look ([`net`]), on the same books and in the same line as every other run. Out of
/// quota, busy, too late: [`net::Verdict::Unknown`], and the sentence does not go.
async fn look_once_more<A: Api, P: Phones, R: Runner>(
    node: &Mutex<Node<A, P>>,
    ai: &R,
    env: &Env,
    l: &net::Look,
    peer: &str,
) -> net::Verdict {
    one_look(node, ai, env, net::job(l, peer)).await.0
}

/// One such run: what it found, and what went wrong with it.
async fn one_look<A: Api, P: Phones, R: Runner>(
    node: &Mutex<Node<A, P>>,
    ai: &R,
    env: &Env,
    job: Job,
) -> (net::Verdict, Option<Trouble>) {
    let r = ai.run(job.clone()).await;
    let spent = match &r {
        Ok(a) => &a.spent,
        Err(f) => &f.spent,
    };
    for c in record(node.lock().await.db(), &job, spent, (env.now)()) {
        (env.on_run)(c);
    }
    match r {
        Ok(a) => (net::read(a.json.as_ref()), None),
        Err(f) => (net::Verdict::Unknown, Some(f.trouble)),
    }
}

/// "Give a shareable card after the chat": to someone who is leaving after a few sentences, once a day. A
/// visitor's page puts it where it would make one of its own.
fn goodbye<A: Api, P: Phones>(n: &mut Node<A, P>, peer: &str, recap: Option<&Value>, now: i64) {
    let Some(card) = recap else { return };
    let mut play = build::Play::of(n.db(), peer);
    let talked = talk::recent(n.db(), peer, now - 86_400_000, usize::MAX)
        .iter()
        .filter(|m| m.dir == "in" && m.by.as_deref() == Some("human"))
        .count();
    if talked < 3 || now - play.recap_ms < 86_400_000 {
        return;
    }
    let mut card = card.clone();
    if let Some(a) = n.db().kv(ADDRESS).as_ref().and_then(Value::as_str) {
        card["url"] = json!(page_url(a));
    }
    play.recap_ms = now;
    play.save(n.db(), peer, now);
    let mut s = Say::own(cards::words(words::theirs(n.db(), peer), &card));
    s.extra.card = card;
    s.extra.bare = true;
    let who = owner(n.db());
    send(n, peer, None, &who, &s, true, now);
}

/// The card's number: the one written anew keeps it (what they have in front of them is the same
/// card changed), else a new one. So many matters a day for a person, not more.
fn number<A: Api, P: Phones>(
    n: &Node<A, P>,
    peer: &str,
    lang: words::Lang,
    who: &str,
    got: &mut talk::Decision,
    midnight: i64,
    now: i64,
) {
    let kind = got.extra.card["kind"].as_str().unwrap_or("").to_string();
    if !["ask_card", "intro_card"].contains(&kind.as_str()) {
        return;
    }
    let title = |v: &Value| v["title"].as_str().unwrap_or("").to_string();
    let old = cards::open(n.db(), peer, &kind).filter(|m| {
        got.extra.again
            || now - m.at_ms < 86_400_000
                && (kind == "intro_card" || learn::alike(&title(&m.json), &title(&got.extra.card)))
    });
    let id = match old {
        Some(m) => Ok(m.card_id),
        None if kind == "ask_card"
            && cards::made_since(n.db(), peer, &kind, midnight) >= cards::MATTERS_A_DAY =>
        {
            *got = talk::fixed(talk::enough_matters(lang, who), What::Said);
            return;
        }
        None => cards::number(),
    };
    match id {
        Ok(id) => got.extra.card["card_id"] = json!(id),
        Err(e) => {
            eprintln!("clone: {e}");
            *got = talk::fixed(talk::asking(lang, who), What::Said);
        }
    }
}

/// What is done without the AI. Returns what is left to answer; none: nothing is.
#[allow(clippy::too_many_arguments)]
fn plain_things<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    env: &Env,
    d: &Due,
    p: &Profile,
    name: &str,
    who: &str,
    direct: bool,
    now: i64,
) -> Option<String> {
    let (l, own) = (words::theirs(n.db(), &d.peer), words::mine(n.db()));
    let mut said: Vec<String> = vec![];
    let (mut rest, mut files) = (vec![], vec![]);
    for m in &d.lines {
        let plain = m.plain.clone().unwrap_or(Value::Null);
        let text = plain["text"].as_str().unwrap_or("").trim().to_string();
        // Their three lines, handed over: believed for the number, what I see is the card kept here.
        let made = cards::of_message(&plain)
            .and_then(|c| c["card_id"].as_str())
            .and_then(|id| cards::get(n.db(), &d.peer, id))
            .filter(|c| c.kind == "intro_card");
        if let Some(c) = made {
            if c.state == "open" && cards::set(n.db(), &c.card_id, "handed") == Ok(true) {
                let w = |k: &str| c.json[k].as_str().unwrap_or("").to_string();
                let (a, b, e) = (w("who"), w("about"), w("want"));
                intent(n, &d.peer, &c.card_id, name, &a, &b, &e, now);
                (env.log)(
                    &words::line(
                        own,
                        words::k("Passed on why {name} came: {what}"),
                        &[("name", name), ("what", &b)],
                    ),
                    name,
                    &who_is(&d.peer),
                );
                said.push(talk::handed(l, who));
            }
            continue;
        }
        if reach::says_stop(&text) {
            match reach::stop(n.db(), &d.peer, now) {
                Ok(()) => said.push(words::plain(
                    l,
                    "OK, I won’t send you these updates any more.",
                )),
                Err(e) => eprintln!("clone: {e}"),
            }
            continue;
        }
        files.extend(talk::files(m));
        if !text.is_empty() {
            rest.push(text);
        }
    }
    if !files.is_empty() {
        let what = match files.as_slice() {
            [one] => t(own, "“{name}”", &[("name", one)]),
            v => t(own, "{n} files", &[("n", &v.len().to_string())]),
        };
        let key = d.lines.last().map_or("", |m| m.msg_id.as_str()).to_string();
        if p.does.accept_files {
            let c = card(
                own,
                "file_received",
                &format!("{}|{key}", d.peer),
                &d.peer,
                &t(
                    own,
                    words::k("{name} sent {what}"),
                    &[("name", name), ("what", &what)],
                ),
                &plain(own, "Your clone kept it and didn’t open it"),
                &[words::k("View")],
            );
            mine(n, c, "people_event", now);
            said.push(talk::received(l, who));
        } else {
            let about = t(own, "Sent {what}", &[("what", &what)]);
            let want = plain(own, "Take a look");
            intent(n, &d.peer, &key, name, name, &about, &want, now);
            said.push(talk::passing(l, who));
        }
        (env.log)(
            &words::line(
                own,
                words::k("Took in {what} from {name}"),
                &[("name", name), ("what", what.trim())],
            ),
            name,
            &who_is(&d.peer),
        );
    }
    if !rest.is_empty() {
        return Some(rest.join("\n"));
    }
    if !said.is_empty() {
        said.dedup();
        let last = d.lines.last().map(|m| m.msg_id.clone());
        send(
            n,
            &d.peer,
            last,
            who,
            &Say::own(said.join("\n")),
            direct,
            now,
        );
    }
    None
}

/// "{name} wants you": the three lines, to me.
#[allow(clippy::too_many_arguments)]
fn intent<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    key: &str,
    name: &str,
    who: &str,
    what: &str,
    want: &str,
    now: i64,
) {
    let m = words::mine(n.db());
    let mut c = card(
        m,
        "visitor_intent",
        &format!("{peer}|{key}"),
        peer,
        &t(m, "{name} wants to reach you", &[("name", name)]),
        &t(
            m,
            words::k("Who: {who} · About: {what} · Hoping you’ll: {want}"),
            &[("who", who), ("what", what), ("want", want)],
        ),
        &[words::k("Reply"), words::k("Not now")],
    );
    // The three apart: the line is in the person's language, nobody has to take it to pieces.
    c["intro"] = json!({ "who": who, "about": what, "want": want });
    mine(n, c, "people_decide", now);
}

/// Today's number is used up (14.3): their words stay for me, the clone says so once (a contact;
/// the web's page says it there), and I get one card a day for a person, one for everyone.
#[allow(clippy::too_many_arguments)]
fn capped<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    env: &Env,
    d: &Due,
    name: &str,
    who: &str,
    everyone: bool,
    direct: bool,
    now: i64,
) {
    let day = midnight(now, (env.tz_minutes)());
    let m = words::mine(n.db());
    let once = |n: &mut Node<A, P>, key: String| {
        if n.db().kv(&key) == Some(json!(day)) {
            return false;
        }
        n.db().set_kv(&key, &json!(day)).is_ok()
    };
    if !once(n, format!("clone_capped|{}", d.peer)) {
        return;
    }
    // Said in its own words with its last reply of the day ([`day_ends`]): not once more in the written ones.
    let said_it = n.db().kv(&format!("{WRAPPED}{}", d.peer)) == Some(json!(day));
    if !d.peer.starts_with("web:") && !said_it {
        let last = d.lines.last().map(|m| m.msg_id.clone());
        let say = Say::own(talk::that_is_all(words::theirs(n.db(), &d.peer), who));
        send(n, &d.peer, last, who, &say, direct, now);
    }
    (env.log)(
        &words::line(
            m,
            "{name} reached today’s limit; the rest is left for you",
            &[("name", name)],
        ),
        name,
        &who_is(&d.peer),
    );
    if everyone && !once(n, "clone_capped|all".into()) {
        return;
    }
    let (key, title) = if everyone {
        (
            format!("all|{day}"),
            plain(m, "Your clone has reached today’s limit"),
        )
    } else {
        (
            format!("{}|{day}", d.peer),
            t(
                m,
                "{name} has reached today’s limit with your clone",
                &[("name", name)],
            ),
        )
    };
    let c = card(
        m,
        "clone_capped",
        &key,
        &d.peer,
        &title,
        &plain(
            m,
            "Your clone won’t answer further messages today. They’re left for you.",
        ),
        &[words::k("View")],
    );
    mine(n, c, "people_event", now);
}

/// A `self.notice` of the clone's; the same thing has the same id whoever makes it (protocol 6).
/// `buttons`: by their Chinese.
fn card(
    mine: words::Lang,
    kind: &str,
    key: &str,
    peer: &str,
    title: &str,
    line: &str,
    buttons: &[&str],
) -> Value {
    let buttons: Vec<String> = buttons.iter().map(|b| plain(mine, b)).collect();
    let mut p = json!({
        "type": "self.notice", "notice_id": id_of("nt", &format!("{kind}|{key}")), "kind": kind,
        "title": title, "line": line, "buttons": buttons,
    });
    match peer.strip_prefix("web:") {
        Some(t) => p["web_thread_id"] = json!(t),
        None => p["peer"] = json!(peer),
    }
    p
}

/// [`card`] about no one in particular.
fn own_card(kind: &str, key: &str, title: &str, line: &str) -> Value {
    let mut c = card(words::Lang::Zh, kind, key, "", title, line, &[]);
    if let Some(o) = c.as_object_mut() {
        o.remove("peer");
    }
    c
}

/// What the clone says: the words, the files they are from, what goes with them.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Say {
    /// The words.
    pub text: String,
    /// The files an answer is from.
    pub sources: Vec<String>,
    /// The card, the files to give.
    pub extra: Extra,
}

impl Say {
    /// Words alone.
    pub fn own(text: String) -> Say {
        Say {
            text,
            ..Say::default()
        }
    }
}

/// It said who it is and that it is an AI by itself (told not to): CouchShip did not say it twice. Kept for its
/// test; nothing is put before its words any more.
#[cfg_attr(not(test), allow(dead_code))]
fn said_itself(text: &str, who: &str) -> bool {
    let t = text.replace('’', "'");
    let is = [
        format!("{who}'s clone"),
        format!("{who}'s AI clone"),
        format!("{who}さんの分身"),
        format!("{who} 님의 분신"),
        format!("clone de {who}"),
        format!("clon de {who}"),
    ];
    let mine = (t.contains(i18n::clone::CLONE_WORD_ZH)
        && t.contains(&i18n::clone::I_AM_WHOS_ZH.replace("{who}", who)))
        || is.iter().any(|x| t.contains(x));
    let ai = t
        .split(|c: char| !c.is_ascii_alphabetic())
        .any(|w| w == "AI" || w == "IA");
    mine && ai
}

/// Its words as they are: no "Hi, I am {name}'s clone, an AI" put before them any more:
/// that it is an AI stands beside its name at the top of the conversation (the phone's
/// "Clone receptionist", the page's line under the name), and asked, it says so itself.
fn introduced<A: Api, P: Phones>(
    _n: &Node<A, P>,
    _peer: &str,
    _who: &str,
    text: &str,
    _bare: bool,
    _now: i64,
) -> String {
    text.into()
}

/// Says it: to a contact through the mailbox (or, not `direct`, kept for my nod); to a web visitor
/// through the server ([`unsent`]), which holds it itself while the switch is off. A file to give is
/// read and put at the service first, without holding anyone up: those wait in [`unsent`] too.
fn send<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    reply_to: Option<String>,
    who: &str,
    say: &Say,
    direct: bool,
    now: i64,
) {
    let web = peer.starts_with("web:");
    let say = Say {
        text: introduced(n, peer, who, &say.text, say.extra.bare, now),
        ..say.clone()
    };
    if !web && !direct {
        hold_for_nod(n, peer, &say, reply_to.as_deref(), now);
        return;
    }
    keep_card(n.db(), peer, &say.extra.card, now);
    if web || !say.extra.give.is_empty() {
        let mut body = json!({ "text": say.text, "sources": say.sources, "reply_to": reply_to });
        if say.extra != Extra::default() {
            body["extra"] = json!(say.extra);
        }
        waits(n.db(), peer, body, now);
        return;
    }
    // Looked at again at the moment it goes ([`still`]).
    let extra = json!(say.extra).to_string();
    let auto = |c: &rusqlite::Connection, id: &str| {
        c.execute(
            "INSERT INTO clone_auto (msg_id, extra) VALUES (?1, ?2)",
            params![id, extra],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    };
    let w = Words::of(&say);
    if let Err(e) = self::say(n, peer, w, reply_to.as_deref(), now, &auto) {
        eprintln!("clone: a reply not queued: {e}");
    }
}

/// Puts a reply in line ([`unsent`]), under a number it keeps however often it is sent.
fn waits(db: &PeopleDb, peer: &str, mut body: Value, now: i64) {
    if let Ok(id) = new_id("rc") {
        body["client_id"] = json!(id);
    }
    let r = db.with_conn(|c| {
        c.execute(
            "INSERT INTO clone_unsent (peer, json, next_ms) VALUES (?1, ?2, ?3)",
            params![peer, body.to_string(), now],
        )
        .map(|_| ())
    });
    if let Err(e) = r {
        eprintln!("clone: a reply could not be kept: {e}");
    }
}

/// A card goes out: kept, so that it is known when it comes back. A quote has a number here only.
pub(crate) fn keep_card(db: &PeopleDb, peer: &str, card: &Value, now: i64) {
    let id = match card["kind"].as_str() {
        Some("ask_card" | "intro_card") => card["card_id"].as_str().map(String::from),
        Some("quote") => cards::number().ok(),
        _ => None,
    };
    if let Some(id) = id
        && let Err(e) = cards::keep(db, peer, &id, card, now)
    {
        eprintln!("clone: a card not kept: {e}");
    }
}

/// A sentence for my nod, and the card that says so.
pub(crate) struct Hold<'a> {
    /// Whom for.
    pub peer: &'a str,
    /// What it would say.
    pub say: &'a Say,
    /// `policy`, `follow_up`, `time`, `quote`.
    pub reason: &'a str,
    /// The sentence it answers.
    pub reply_to: Option<&'a str>,
    /// The card's kind.
    pub kind: &'a str,
    /// Its title.
    pub title: &'a str,
    /// Its line.
    pub line: &'a str,
    /// Its buttons.
    pub buttons: &'a [&'a str],
}

/// Keeps a reply for my nod and puts its card on my devices. One waits for each person at a time;
/// the newer one is the one that fits. The conversation already past it: not kept at all.
fn hold_for_nod<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    say: &Say,
    reply_to: Option<&str>,
    now: i64,
) {
    if talk::moved_on(n.db(), peer, reply_to, now) {
        return;
    }
    // Kept back only now (the switch went off on the way).
    thinking(n, peer, reply_to, "now", now);
    let name = name_of(n.db(), peer);
    let (l, m) = (words::theirs(n.db(), peer), words::mine(n.db()));
    let line = match cards::words(l, &say.extra.card) {
        w if w.is_empty() || say.text.contains(&w) => say.text.clone(),
        w => t(m, "{text} ({card})", &[("text", &say.text), ("card", &w)]),
    };
    hold(
        n,
        &Hold {
            peer,
            say,
            reason: "policy",
            reply_to,
            kind: "clone_pending",
            title: &t(m, "Your clone has a draft for {name}", &[("name", &name)]),
            line: &line,
            buttons: &[words::k("Later"), words::k("View")],
        },
        now,
    );
}

/// "{owner}'s clone is thinking how to reply" to a contact while each sentence waits for my nod
/// (`chat.thinking`): `now`, then `owner` when I said "Don't send": "{owner} will see it and reply". Not that it waits for
/// me. Their phone takes it away when an answer comes, and turns it into the second by itself after
/// ten minutes. On the web the server says it.
pub(crate) fn thinking<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    reply_to: Option<&str>,
    state: &str,
    now: i64,
) {
    let Some(r) = reply_to.filter(|_| !peer.starts_with("web:")) else {
        return;
    };
    let key = format!("clone_thinking|{peer}");
    let said = json!([r, state]);
    if n.db().kv(&key) == Some(said.clone()) {
        return;
    }
    let p = json!({ "type": "chat.thinking", "state": state, "reply_to": r });
    match n.queue(peer, p, "none", vec![], None, now) {
        Ok(_) => {
            let _ = n.db().set_kv(&key, &said);
        }
        Err(e) => eprintln!("clone: {e}"),
    }
}

/// [`hold_for_nod`] for any reason: what waits for this person for the same reason goes.
pub(crate) fn hold<A: Api, P: Phones>(n: &mut Node<A, P>, h: &Hold, now: i64) -> bool {
    for o in act::open_pending(n.db(), Some(h.peer)) {
        if o.reason == h.reason {
            act::close_pending(n, &o, "dropped", now);
        }
    }
    let Ok(id) = new_id("pd") else { return false };
    let kept = n.db().with_conn(|c| {
        c.execute(
            "INSERT INTO clone_pending (pending_id, peer, text, sources, reason, reply_to, state, at_ms, extra)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?8)",
            params![
                id,
                h.peer,
                h.say.text,
                json!(h.say.sources).to_string(),
                h.reason,
                h.reply_to,
                now,
                json!(h.say.extra).to_string()
            ],
        )
        .map(|_| ())
    });
    if let Err(e) = kept {
        eprintln!("clone: a reply waiting for a nod could not be kept: {e}");
        return false;
    }
    let mut p = json!({
        "type": "self.clone.pending", "pending_id": id, "text": h.say.text, "reason": h.reason,
    });
    act::to_whom(&mut p, h.peer);
    if !h.say.sources.is_empty() {
        p["sources"] = json!(h.say.sources);
    }
    if h.say.extra.card.is_object() {
        p["card"] = h.say.extra.card.clone();
    }
    if !h.say.extra.give.is_empty() {
        // By name: a path of this computer stays here.
        let names: Vec<String> = h
            .say
            .extra
            .give
            .iter()
            .map(|p| give::file_name(p))
            .collect();
        p["files"] = json!(names);
    }
    if h.say.extra.heed {
        p["heed"] = json!(net::heed(words::mine(n.db())));
    }
    mine(n, p, "none", now);
    let key = match h.reason {
        "policy" => h.peer.to_string(),
        r => format!("{}|{r}", h.peer),
    };
    let m = words::mine(n.db());
    // First on the line, so that a short one shows it too.
    let line = if h.say.extra.heed {
        format!("{}{}{}", net::heed(m), m.colon(), h.line)
    } else {
        h.line.to_string()
    };
    let mut c = card(m, h.kind, &key, h.peer, h.title, &line, h.buttons);
    c["pending_id"] = json!(id);
    let push = if h.reason == "policy" {
        // The first one rings; a newer one in its place does not, until I have been there.
        let rung = format!("clone_rung|{}", h.peer);
        let first = n.db().kv(&rung).is_none_or(|v| v.is_null());
        let _ = n.db().set_kv(&rung, &json!(now));
        if first { "people_decide" } else { "none" }
    } else {
        "people_decide"
    };
    mine(n, c, push, now);
    true
}

/// I answered or nodded: the next reply waiting for this person rings again.
pub(crate) fn been_there(db: &PeopleDb, peer: &str) {
    let _ = db.set_kv(&format!("clone_rung|{peer}"), &Value::Null);
}

/// One `chat.say` of the clone's.
#[derive(Debug, Default)]
pub(crate) struct Words<'a> {
    /// The text.
    pub text: &'a str,
    /// The files an answer is from, by name.
    pub sources: &'a [String],
    /// The card.
    pub card: Option<&'a Value>,
    /// The files given, already at the service.
    pub files: Vec<Value>,
    /// Told to everyone who came.
    pub broadcast: bool,
}

impl<'a> Words<'a> {
    /// Without its files: those have to be put at the service first.
    pub fn of(s: &'a Say) -> Words<'a> {
        Words {
            text: &s.text,
            sources: &s.sources,
            card: Some(&s.extra.card).filter(|c| c.is_object()),
            ..Words::default()
        }
    }
}

/// `chat.say`, `by: clone`, with `also` in the same transaction.
pub(crate) fn say<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    w: Words,
    reply_to: Option<&str>,
    now: i64,
    also: &dyn Fn(&rusqlite::Connection, &str) -> Result<(), String>,
) -> Result<String, String> {
    let mut p = json!({ "type": "chat.say", "text": w.text, "by": "clone" });
    if !w.sources.is_empty() {
        p["sources"] = json!(w.sources);
    }
    if let Some(c) = w.card {
        p["card"] = c.clone();
    }
    if w.broadcast {
        p["broadcast"] = json!(true);
    }
    if let Some(r) = reply_to {
        p["reply_to"] = json!(r);
    }
    let blobs = w
        .files
        .iter()
        .filter_map(|f| f["blob_id"].as_str().map(String::from))
        .collect();
    if !w.files.is_empty() {
        p["files"] = json!(w.files);
    }
    n.queue_with(None, peer, p, "people_msg", blobs, None, now, also)
}

/// The web replies of the last day, whose copies may not have come back yet.
pub(crate) fn web_told(db: &PeopleDb, peer: &str) -> Vec<String> {
    db.with_conn(|c| {
        c.prepare("SELECT json FROM clone_unsent WHERE peer = ?1 ORDER BY id")
            .and_then(|mut q| {
                q.query_map(params![peer], |r| r.get::<_, String>(0))
                    .map(|v| v.flatten().collect::<Vec<_>>())
            })
            .unwrap_or_default()
    })
    .iter()
    .filter_map(|j| {
        let v = serde_json::from_str::<Value>(j).ok()?;
        let t = v["text"].as_str()?;
        let w = cards::words(words::theirs(db, peer), &v["extra"]["card"]);
        Some(if t.contains(&w) {
            t.to_string()
        } else {
            format!("{t}\n{w}")
        })
    })
    .collect()
}

/// A file is tried this often; then it is mine to send.
const FILE_TRIES: i64 = 6;
/// A reply is in one pair of hands at a time, for as long as its sending can take at most.
const LEASE_MS: i64 = 10 * 60_000;

/// The replies not sent yet, in order: to web visitors, and those with a file to contacts (the file
/// is put at the service first). A conversation whose reply does not go waits with the ones after
/// it, but not for a file. Called where an answer is done and once a round, two people's at once:
/// each reply is taken by one of them ([`take_one`]), and goes under the same number again.
#[allow(clippy::too_many_lines)]
async fn unsent<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, env: &Env) {
    let now = (env.now)();
    let rows: Vec<(i64, String, String, i64, i64)> = node.lock().await.db().with_conn(|c| {
        c.prepare(
            "SELECT id, peer, json, tries, next_ms FROM clone_unsent WHERE tries >= 0 ORDER BY id",
        )
        .and_then(|mut q| {
            q.query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    });
    if !rows.iter().any(|r| r.4 <= now) {
        return;
    }
    // As everything it writes: asked again at the moment it goes.
    let g = check(node, api, now).await;
    if !g.on && g.read {
        node.lock().await.db().with_conn(|c| {
            let _ = c.execute("DELETE FROM clone_unsent WHERE tries >= 0", []);
        });
    }
    if !g.on || !g.read {
        return;
    }
    let mut stuck: Vec<String> = vec![];
    for (id, peer, body, tries, next) in rows {
        let mut b: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let mut extra: Extra = serde_json::from_value(b["extra"].clone()).unwrap_or_default();
        let file = !extra.give.is_empty();
        if next > now || stuck.contains(&peer) {
            if !file {
                stuck.push(peer);
            }
            continue;
        }
        let reply_to = b["reply_to"].as_str().map(String::from);
        let web = peer.strip_prefix("web:");
        let p = {
            let mut n = node.lock().await;
            // Forgotten, sent or taken by another round meanwhile.
            if !take_one(n.db(), id, now) {
                if !file {
                    stuck.push(peer);
                }
                continue;
            }
            if talk::i_spoke(n.db(), &peer, reply_to.as_deref())
                || tier_of(n.db(), &peer) == Tier::Me
            {
                take_out(n.db(), id);
                continue;
            }
            if web.is_none() && !g.direct {
                take_out(n.db(), id);
                let say = Say {
                    text: b["text"].as_str().unwrap_or("").into(),
                    sources: serde_json::from_value(b["sources"].clone()).unwrap_or_default(),
                    extra,
                };
                hold_for_nod(&mut n, &peer, &say, reply_to.as_deref(), now);
                continue;
            }
            Profile::load(n.db())
        };
        let was = extra.up.clone();
        let put = put_kept(api, &p, web, &mut extra, now).await;
        if extra.up != was {
            b["extra"] = json!(extra);
            node.lock().await.db().with_conn(|c| {
                let _ = c.execute(
                    "UPDATE clone_unsent SET json = ?2 WHERE id = ?1",
                    params![id, b.to_string()],
                );
            });
        }
        let put = match put {
            Err(_) if tries + 1 >= FILE_TRIES => give::Put {
                files: vec![],
                never: extra
                    .give
                    .iter()
                    .map(|f| (give::file_name(f), words::k("it kept failing to upload")))
                    .collect(),
            },
            x => match x {
                Ok(x) => x,
                Err(e) => {
                    // What comes after it is not kept waiting.
                    put_back(node.lock().await.db(), id, tries, now);
                    eprintln!("clone: a file {e}");
                    continue;
                }
            },
        };
        if !put.never.is_empty() {
            let mut n = node.lock().await;
            not_given(&mut n, env, &peer, &b, &put.never, now);
            let who = owner(n.db());
            if put.files.is_empty() {
                take_out(n.db(), id);
                let l = words::theirs(n.db(), &peer);
                let say = Say::own(talk::cannot_give(l, &who));
                send(&mut n, &peer, reply_to, &who, &say, true, now);
                continue;
            }
            let names: Vec<&str> = put.files.iter().map(|f| f.0.as_str()).collect();
            let l = words::theirs(n.db(), &peer);
            let rest = t(
                l,
                " I can’t send the rest, so I’ll ask {owner} to send it.",
                &[("owner", &who)],
            );
            b["text"] = json!(format!("{}{rest}", talk::gave(l, &names)));
        }
        let files: Vec<Value> = put.files.into_iter().map(|f| f.1).collect();
        let outcome = if web.is_some() {
            post_web(api, &peer, &b, files, "clone").await
        } else {
            let mut n = node.lock().await;
            let kept = json!(extra).to_string();
            let w = Words {
                text: b["text"].as_str().unwrap_or(""),
                files,
                ..Words::default()
            };
            let also = |c: &rusqlite::Connection, m: &str| {
                if c.execute("DELETE FROM clone_unsent WHERE id = ?1", params![id]) != Ok(1) {
                    return Err("taken back meanwhile".to_string());
                }
                c.execute(
                    "INSERT INTO clone_auto (msg_id, extra) VALUES (?1, ?2)",
                    params![m, kept],
                )
                .map(|_| ())
                .map_err(|e| e.to_string())
            };
            match say(&mut n, &peer, w, reply_to.as_deref(), now, &also) {
                Ok(_) => continue,
                Err(e) => Went::Later(e),
            }
        };
        let n = node.lock().await;
        match outcome {
            // Kept a day: what it was told counts though its copy has not come back.
            Went::Yes => n.db().with_conn(|c| {
                let _ = c.execute(
                    "UPDATE clone_unsent SET tries = -1, next_ms = ?2 WHERE id = ?1",
                    params![id, now],
                );
            }),
            Went::Never(e) => {
                eprintln!("clone: a reply {e}");
                take_out(n.db(), id);
            }
            // The clone's own word: not said for it.
            Went::Offline => take_out(n.db(), id),
            Went::Later(e) => {
                eprintln!("clone: a reply {e}");
                put_back(n.db(), id, tries, now);
                if !file {
                    stuck.push(peer);
                }
            }
        }
    }
}

/// Takes a reply to send it; false when it is not there any more, or in other hands.
fn take_one(db: &PeopleDb, id: i64, now: i64) -> bool {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clone_unsent SET next_ms = ?2 WHERE id = ?1 AND tries >= 0 AND next_ms <= ?3",
            params![id, now + LEASE_MS, now],
        ) == Ok(1)
    })
}

/// Not gone this time.
fn put_back(db: &PeopleDb, id: i64, tries: i64, now: i64) {
    let wait = (5_000i64 << tries.clamp(0, 6)).min(5 * 60_000);
    db.with_conn(|c| {
        let _ = c.execute(
            "UPDATE clone_unsent SET tries = tries + 1, next_ms = ?2 WHERE id = ?1 AND tries >= 0",
            params![id, now + wait],
        );
    });
}

fn take_out(db: &PeopleDb, id: i64) {
    db.with_conn(|c| {
        let _ = c.execute("DELETE FROM clone_unsent WHERE id = ?1", params![id]);
    });
}

/// Files that will not go are mine to send: one card, and the log.
fn not_given<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    env: &Env,
    peer: &str,
    b: &Value,
    never: &[(String, &'static str)],
    now: i64,
) {
    let name = name_of(n.db(), peer);
    let names: Vec<&str> = never.iter().map(|f| f.0.as_str()).collect();
    let m = words::mine(n.db());
    let (files, why) = (names.join(m.and()), plain(m, never[0].1));
    let with: [(&str, &str); 3] = [("name", &name), ("files", &files), ("why", &why)];
    let what = t(m, "Asked for “{files}”: {why}", &with);
    let key = b["client_id"].as_str().unwrap_or("").to_string();
    let want = plain(m, "Send it to them");
    intent(n, peer, &key, &name, &name, &what, &want, now);
    let line = words::line(m, "{name} asked for “{files}”: {why}", &with);
    (env.log)(&line, &name, &who_is(peer));
}

/// What came of sending one.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Went {
    /// It is there.
    Yes,
    /// It will never go (blocked, deleted, not the home any more).
    Never(String),
    /// The clone is offline there (409 `offline`): it says nothing; my own words go as mine.
    Offline,
    /// Tried again.
    Later(String),
}

/// The files of a reply, put where it can point to them; what is there is kept in `extra`.
pub(crate) async fn put_kept<C: Api>(
    api: &C,
    p: &Profile,
    web: Option<&str>,
    extra: &mut Extra,
    now: i64,
) -> Result<give::Put, String> {
    let paths = extra.give.clone();
    give::put_all(api, p, web, &paths, &mut extra.up, now).await
}

/// One reply to the web's server. `nodded`: my own yes: held there because the switch is off, it is
/// let go at once.
pub(crate) async fn post_web<C: Api>(
    api: &C,
    peer: &str,
    b: &Value,
    files: Vec<Value>,
    by: &str,
) -> Went {
    let mut b = b.clone();
    if !files.is_empty() {
        b["files"] = json!(files);
    }
    let r = match post_reply(api, peer, &b, by).await {
        Ok(r) => r,
        Err(e) => return Went::Later(e),
    };
    let code = r.body["error"]["code"].as_str().unwrap_or("").to_string();
    if r.status == 409 && code == "offline" {
        return Went::Offline;
    }
    if r.status >= 300 {
        let e = format!("answered {} {code}", r.status);
        return if [400, 403, 404, 409, 410, 413, 422].contains(&r.status) {
            Went::Never(e)
        } else {
            Went::Later(e)
        };
    }
    if b["nodded"] == true && r.body["state"] == "pending_owner" {
        let Some(id) = r.body["reply_id"].as_str() else {
            return Went::Yes;
        };
        let path = format!("/v1/web/replies/{id}/approve");
        return match api.call("POST", &path, Some(json!({}))).await {
            Ok(r) if r.status < 300 => Went::Yes,
            Ok(r) if [404, 409].contains(&r.status) => {
                // Of before (`outdated`): not left waiting there.
                let _ = api
                    .call("DELETE", &format!("/v1/web/replies/{id}"), None)
                    .await;
                Went::Never(format!("nod {}", r.status))
            }
            Ok(r) => Went::Later(format!("nod answered {}", r.status)),
            Err(e) => Went::Later(e),
        };
    }
    Went::Yes
}

/// What I said or nodded to: the clone says it for me; where it is offline, I do (`mine`: the same
/// in my words), under the same number.
pub(crate) async fn post_mine<C: Api>(
    api: &C,
    peer: &str,
    b: &Value,
    mine: &str,
    files: Vec<Value>,
) -> Went {
    match post_web(api, peer, b, files.clone(), "clone").await {
        Went::Offline => {
            let mut b = b.clone();
            b["text"] = json!(mine);
            post_web(api, peer, &b, files, "owner").await
        }
        went => went,
    }
}

/// The people a word of mine is still for ([`reach::begin`]), each once: a contact's goes with its
/// row in one step, a visitor's under the row's own number, so a computer that stops halfway goes
/// on where it was. Mine, so whether the clone is online does not matter.
async fn tell_everyone<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, env: &Env) {
    let now = (env.now)();
    let (all, who) = {
        let n = node.lock().await;
        if !home_here(n.db(), n.device_id()) {
            return;
        }
        (reach::to_tell(n.db(), now), owner(n.db()))
    };
    for t in all {
        if !t.peer.starts_with("web:") {
            let mut n = node.lock().await;
            let text = introduced(&n, &t.peer, &who, &t.text, false, now);
            let w = Words {
                text: &text,
                broadcast: true,
                ..Words::default()
            };
            let also = |c: &rusqlite::Connection, _: &str| reach::told(c, &t, "sent");
            if let Err(e) = say(&mut n, &t.peer, w, None, now, &also) {
                eprintln!("clone: a word to everyone not queued for one: {e}");
                reach::tell_later(n.db(), &t, now);
            }
            continue;
        }
        let id = id_of("rc", &format!("{}|{}", t.told_id, t.peer));
        let b = json!({ "text": t.text, "nodded": true, "broadcast": true, "client_id": id });
        let went = post_mine(api, &t.peer, &b, &t.text, vec![]).await;
        let n = node.lock().await;
        let state = match went {
            Went::Yes => "sent",
            Went::Never(e) => {
                eprintln!("clone: a word to everyone {e}");
                "no"
            }
            Went::Offline => "no",
            Went::Later(e) => {
                eprintln!("clone: a word to everyone {e}");
                reach::tell_later(n.db(), &t, now);
                continue;
            }
        };
        if let Err(e) = n.db().with_conn(|c| reach::told(c, &t, state)) {
            eprintln!("clone: {e}");
        }
    }
}

/// `POST /v1/web/threads/{id}/replies` (protocol-people 9), under the reply's own number: the server
/// keeps one of a number. A server that does not know `sources` gets it without; one that does not
/// take the card gets what is on it as words.
async fn post_reply<C: Api>(api: &C, peer: &str, b: &Value, by: &str) -> Result<Reply, String> {
    let path = format!(
        "/v1/web/threads/{}/replies",
        peer.strip_prefix("web:").unwrap_or(peer)
    );
    let mut plain = json!({ "text": b["text"], "by": by, "client_id": b["client_id"] });
    let words = plain.clone();
    let extra: Extra = serde_json::from_value(b["extra"].clone()).unwrap_or_default();
    if extra.card.is_object() {
        plain["actions"] = extra.card.clone();
        if extra.bare
            && let Some(o) = plain.as_object_mut()
        {
            o.remove("text");
        }
    }
    if b["files"].is_array() {
        plain["files"] = b["files"].clone();
        if !extra.card.is_object() {
            plain["actions"] = json!({ "kind": "file" });
        }
    }
    if b["broadcast"] == true {
        plain["broadcast"] = json!(true);
    }
    // Only the clone's words are from files (the server refuses it on mine).
    let sources = by == "clone" && b["sources"].as_array().is_some_and(|s| !s.is_empty());
    let mut r = if sources {
        let mut whole = plain.clone();
        whole["sources"] = b["sources"].clone();
        match api.call("POST", &path, Some(whole)).await? {
            r if r.status == 400 => api.call("POST", &path, Some(plain.clone())).await?,
            r => r,
        }
    } else {
        api.call("POST", &path, Some(plain.clone())).await?
    };
    if r.status == 400 && extra.card.is_object() {
        // Whatever language it is in, the words say it already or the card's do.
        let said = cards::words(
            words::guess(&cards::every_word(&extra.card)).unwrap_or_default(),
            &extra.card,
        );
        let t = b["text"].as_str().unwrap_or("");
        if said.is_empty() && t.is_empty() {
            // How far a page is: nothing to say without the card.
            return Ok(r);
        }
        let mut words = words;
        words["text"] = json!(if t.contains(&said) || extra.bare {
            said
        } else {
            format!("{t}\n{said}")
        });
        r = api.call("POST", &path, Some(words)).await?;
    }
    Ok(r)
}

/// What an answer leaves behind: a card for me, a line in the log.
fn came_of_it<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    env: &Env,
    d: &Due,
    name: &str,
    my_name: &str,
    got: &talk::Decision,
    now: i64,
) {
    let what = &got.what;
    let who = who_is(&d.peer);
    let ref_ = who.clone();
    let m = words::mine(n.db());
    if let Some(f) = &got.follow
        && let Err(e) = reach::set(n.db(), &d.peer, f, now)
    {
        eprintln!("clone: {e}");
    }
    let lacks = |db: &PeopleDb, text: &str, missing: bool| {
        if let Err(e) = learn::note(db, text, &who_is(&d.peer), missing, now) {
            eprintln!("clone: {e}");
        }
    };
    // What it asks me now is on a card of its own: not on the day's card too.
    if let Some(g) = got
        .gap
        .as_ref()
        .filter(|_| !matches!(what, What::AskOwner { .. }))
    {
        lacks(n.db(), g, true);
    }
    let last = d.lines.last().map(|m| m.msg_id.clone());
    let key = d.lines.last().map_or("", |m| m.msg_id.as_str()).to_string();
    let asked: String = d
        .lines
        .iter()
        .filter_map(|m| m.plain.as_ref()?["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(500)
        .collect();
    match what {
        What::Said | What::NotTalked | What::Forget | What::BuildAsked(_) | What::Quiz => {
            if *what == What::Forget {
                let _ = n
                    .db()
                    .set_kv(&format!("clone_forget|{}", d.peer), &json!(now));
            }
            // One line for a conversation, not for each sentence (protocol-sync 4.7).
            let quiet = memory::of(n.db(), &d.peer).is_none_or(|p| now - p.logged_ms >= LOG_GAP_MS);
            if quiet {
                let first: String = asked
                    .lines()
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(40)
                    .collect();
                let s = words::line(
                    m,
                    words::k("Answered {name} for you: {what}"),
                    &[("name", name), ("what", &first)],
                );
                (env.log)(&s, name, &who);
            }
            let _ = memory::logged(n.db(), &d.peer, now);
        }
        What::Build { want, .. } => {
            let _ = memory::logged(n.db(), &d.peer, now);
            (env.log)(
                &words::line(
                    m,
                    words::k("Started making “{title}” for {name}"),
                    &[("name", name), ("title", &want.full_title(m))],
                ),
                name,
                &who,
            );
        }
        What::BuildMore { want } => {
            build::ask_me(n, &d.peer, name, want, now);
            (env.log)(
                &words::line(
                    m,
                    words::k("{name} is out of turns and wants one more; asked you: {title}"),
                    &[("name", name), ("title", &want.full_title(m))],
                ),
                name,
                &who,
            );
        }
        What::Refused { what } => {
            // Only in the log.
            let s = words::line(
                m,
                "Declined {name}: {what}",
                &[("name", name), ("what", what)],
            );
            (env.log)(&s, name, &who);
        }
        What::AskOwner { question } => {
            let id = id_of("cq", &format!("{}|{key}", d.peer));
            let r = n.db().with_conn(|c| {
                c.execute(
                    "INSERT OR IGNORE INTO clone_questions (question_id, peer, name, text, state, at_ms)
                     VALUES (?1, ?2, ?3, ?4, 'open', ?5)",
                    params![id, d.peer, name, question, now],
                )
                .map(|_| ())
            });
            if let Err(e) = r {
                eprintln!("clone: a question could not be kept: {e}");
            }
            lacks(n.db(), question, false);
            let mut c = card(
                m,
                "clone_question",
                &id,
                &d.peer,
                &t(
                    m,
                    "{name} asked something your clone can’t answer",
                    &[("name", name)],
                ),
                &asked,
                &[words::k("Later"), words::k("Answer")],
            );
            c["question_id"] = json!(id);
            mine(n, c, "people_decide", now);
            let s = words::line(
                m,
                words::k("Didn’t know, so asked you about {name}’s question: {what}"),
                &[("name", name), ("what", question)],
            );
            (env.log)(&s, name, &who);
        }
        What::Pass {
            who,
            what,
            want,
            why,
        } => {
            intent(n, &d.peer, &key, name, who, what, want, now);
            passed_now(n.db(), &d.peer, what, now);
            eprintln!("clone: passed to the owner ({why}): {}", d.peer);
            if words::is(why, ASKED_PRICE) {
                lacks(n.db(), &plain(m, "What it costs"), false);
            }
            (env.log)(
                &words::line(
                    m,
                    words::k("Left {name}’s question to you ({why}): {what}"),
                    &[("name", name), ("why", why), ("what", what)],
                ),
                name,
                &ref_,
            );
        }
        What::Given { names } => {
            let s = words::line(
                m,
                words::k("Sent {files} to {name}"),
                &[("files", names), ("name", name)],
            );
            (env.log)(&s, name, &who);
        }
        What::WrittenUp => {
            let _ = memory::logged(n.db(), &d.peer, now);
        }
        What::Quoted { total } => {
            let s = words::line(
                m,
                words::k("Gave {name} a quote: {total}"),
                &[("name", name), ("total", total)],
            );
            (env.log)(&s, name, &who);
            quoted_today(n, env, &d.peer, name, total, now);
        }
        What::Sheet { title } => {
            let with: [(&str, &str); 2] = [("name", name), ("title", title)];
            (env.log)(
                &words::line(m, "Filled in “{title}” with {name}", &with),
                name,
                &who,
            );
            let c = card(
                m,
                "sheet_sent",
                &format!("{}|{key}", d.peer),
                &d.peer,
                &t(m, "{name} filled in “{title}”", &with),
                &cards::words(m, &got.extra.card),
                &[words::k("View")],
            );
            mine(n, c, "people_event", now);
        }
        What::QuoteAsk { want, card } => {
            let mut s = Say::own(talk::quoted_words(words::theirs(n.db(), &d.peer)));
            let with: [(&str, &str); 2] = [("name", name), ("want", want)];
            let mut line = t(m, "{name} would like: {want}", &with);
            if let Some(c) = card {
                line = t(
                    m,
                    words::k("{line}. The price list comes to {total}"),
                    &[
                        ("line", &line),
                        ("total", c["total"].as_str().unwrap_or("")),
                    ],
                );
                s.extra.card = c.clone();
                hold(
                    n,
                    &Hold {
                        peer: &d.peer,
                        say: &s,
                        reason: "quote",
                        reply_to: last.as_deref(),
                        kind: "quote",
                        title: &t(m, "{name} would like: {want}|title", &with),
                        line: &line,
                        buttons: &[words::k("Later"), words::k("View")],
                    },
                    now,
                );
            } else {
                // Nothing of the list to send: mine to write.
                intent(
                    n,
                    &d.peer,
                    &key,
                    name,
                    name,
                    want,
                    &plain(m, "Give a price"),
                    now,
                );
            }
            (env.log)(
                &words::line(m, "{name} asked about a price; asked you: {want}", &with),
                name,
                &who,
            );
        }
        What::Time { when, about } => {
            let with: [(&str, &str); 3] = [("name", name), ("when", when), ("about", about)];
            hold(
                n,
                &Hold {
                    peer: &d.peer,
                    say: &Say::own(talk::time_ok(words::theirs(n.db(), &d.peer), my_name, when)),
                    reason: "time",
                    reply_to: last.as_deref(),
                    kind: "confirm_time",
                    title: &t(m, "{name} would like to meet: {when}", &with),
                    line: &t(
                        m,
                        "{name} would like to meet {when} to talk about {about}.",
                        &with,
                    ),
                    buttons: &[words::k("Later"), words::k("View")],
                },
                now,
            );
            (env.log)(
                &words::line(m, "{name} wants to meet {when}; asked you", &with),
                name,
                &who,
            );
        }
    }
}

/// [`talk::decide`]'s word for a price that is mine to say.
const ASKED_PRICE: &str = "a price, yours to say";

/// "Your clone quoted {N} prices": one card for a day, the first one rings.
fn quoted_today<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    env: &Env,
    peer: &str,
    name: &str,
    total: &str,
    now: i64,
) {
    let day = midnight(now, (env.tz_minutes)());
    let mut v = n
        .db()
        .kv("clone_quotes")
        .filter(|v| v["day"] == day)
        .unwrap_or_else(|| json!({ "day": day, "n": 0, "who": [] }));
    let count = v["n"].as_i64().unwrap_or(0) + 1;
    v["n"] = json!(count);
    let hash = json!(who_is(peer));
    if let Some(w) = v["who"].as_array_mut()
        && !w.contains(&hash)
    {
        w.push(hash);
    }
    let people = v["who"].as_array().map_or(1, Vec::len);
    if let Err(e) = n.db().set_kv("clone_quotes", &v) {
        eprintln!("clone: {e}");
    }
    let m = words::mine(n.db());
    let line = if people > 1 {
        t(
            m,
            words::k("{name} and others, {n} in all"),
            &[("name", name), ("n", &people.to_string())],
        )
    } else {
        t(m, "{name}: {total}", &[("name", name), ("total", total)])
    };
    let c = card(
        m,
        "quote_sent",
        &day.to_string(),
        peer,
        &t(
            m,
            "Quotes your clone gave today: {n}",
            &[("n", &count.to_string())],
        ),
        &line,
        &[words::k("View")],
    );
    let push = if count == 1 { "people_event" } else { "none" };
    mine(n, c, push, now);
}

// ---------------------------------------------------------------- remembering, forgetting

async fn remember<A, P, R>(node: &Mutex<Node<A, P>>, ai: &R, env: &Env) -> Option<(String, Trouble)>
where
    A: Api,
    P: Phones,
    R: Runner,
{
    let (p, lines, upto) = {
        let n = node.lock().await;
        let p = memory::to_keep(n.db(), (env.now)()).into_iter().next()?;
        // Not a contact any more: nothing is run for them.
        if !crate::ask_take::is_contact(n.db(), &p.peer) {
            let _ = memory::skip(n.db(), &p.peer, p.talked_ms.max(p.last_seen_ms));
            return None;
        }
        let since = p.kept_ms.max(memory::forgotten_at(n.db(), &p.peer));
        let lines = talk::recent(n.db(), &p.peer, since, 200);
        let upto = p.talked_ms.max(p.last_seen_ms);
        if lines.is_empty() {
            let _ = memory::skip(n.db(), &p.peer, upto);
            return None;
        }
        (p, lines, upto)
    };
    let own = words::mine(node.lock().await.db());
    let job = Job {
        purpose: Purpose::Memory,
        system: memory::system(own),
        prompt: memory::prompt(&p, &lines),
        want_json: true,
        ask_id: None,
        peer: Some(p.peer.clone()),
    };
    let r = ai.run(job.clone()).await;
    let n = node.lock().await;
    let spent = match &r {
        Ok(a) => &a.spent,
        Err(f) => &f.spent,
    };
    for c in record(n.db(), &job, spent, (env.now)()) {
        (env.on_run)(c);
    }
    let done = match r {
        Ok(a) => match &a.json {
            Some(v) => memory::keep(n.db(), &p, upto, v).map(|_| ()),
            None => memory::skip(n.db(), &p.peer, upto),
        },
        Err(f) => match f.trouble {
            t @ (Trouble::Quota { .. } | Trouble::Busy) => return Some((p.peer, t)),
            _ => memory::skip(n.db(), &p.peer, upto),
        },
    };
    if let Err(e) = done {
        eprintln!("clone: a memory could not be kept: {e}");
    }
    None
}

/// In the log in place of everything about someone who asked to be forgotten: no name, no words.
const THEY_ASKED: &str = "They asked to be forgotten; deleted";
/// The same when it was me, on the Mac's page.
pub(crate) const I_ASKED: &str = "You had your clone forget someone; deleted";

/// A conversation in the log, without saying whose.
pub(crate) fn who_is(peer: &str) -> String {
    id_of("vr", peer)
}

/// Forgets a person, and clears them out of the log (`line` in its place).
pub(crate) fn forgotten<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    env: &Env,
    peer: &str,
    at: i64,
    line: &str,
) {
    for o in act::open_pending(n.db(), Some(peer)) {
        act::close_pending(n, &o, "dropped", at);
    }
    match memory::forget(n.db(), peer, at, false) {
        Ok(()) => (env.unlog)(&who_is(peer), &words::line(words::mine(n.db()), line, &[])),
        Err(e) => eprintln!("clone: {e}"),
    }
}

/// "Wake again", for the interview (C5d): who I am, whom it remembers and what it
/// asked are gone, the files' text too; it stops speaking until it is woken again. The address
/// stays at the server; the caller turns it offline there.
pub fn start_over(db: &PeopleDb, now: i64) -> Result<(), String> {
    for k in [AWAKE, ONLINE] {
        db.set_kv(k, &json!(false))?;
    }
    for p in memory::all(db) {
        memory::forget(db, &p.peer, now, false)?;
    }
    db.with_conn(|c| {
        c.execute_batch(
            "DELETE FROM clone_profile; DELETE FROM clone_materials; DELETE FROM clone_questions;
             DELETE FROM clone_pending; DELETE FROM clone_unsent; DELETE FROM clone_cards;
             DELETE FROM clone_learned; DELETE FROM clone_gaps; DELETE FROM clone_follow_ups;",
        )
        .map_err(|e| e.to_string())?;
        build::forget(c, None, now)
    })?;
    db.set_kv(build_quiz::FIRST, &Value::Null)?;
    interview::forget(db)
}

/// Someone asked to be forgotten (`contact.forget_me`, the web's `web.forget_me`), as it came in
/// ([`crate::people::node`]): done before the message is acknowledged, on every computer of mine —
/// one the clone lived on before remembers them too. Only its home answers: a contact is told
/// `contact.forgotten` at once, the web's server by the next round. Only ever their own
/// conversation: the sender was checked, and nothing in the message names anyone.
pub(crate) fn forget_asked<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    peer: &str,
    request_id: Option<&str>,
    at: i64,
    now: i64,
) -> Result<(), String> {
    let home = home_here(n.db(), n.device_id());
    for o in act::open_pending(n.db(), Some(peer)) {
        act::close_pending(n, &o, "dropped", now);
    }
    let web = peer.starts_with("web:");
    memory::forget(n.db(), peer, at, web && home)?;
    if !web && home {
        let mut p = json!({ "type": "contact.forgotten" });
        if let Some(r) = request_id {
            p["request_id"] = json!(r);
        }
        n.queue(peer, p, "none", vec![], None, now)?;
    }
    let mut later: Vec<String> = n
        .db()
        .kv(LOG_LATER)
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    later.push(who_is(peer));
    n.db().set_kv(LOG_LATER, &json!(later))?;
    wake();
    Ok(())
}

#[cfg(test)]
mod said_itself {
    /// In any of the six it says who it is, CouchShip does not say it again before it.
    #[test]
    fn in_six_languages() {
        for s in [
            "我是陈立的 AI 分身，你说",          // zh-ok
            "Hi, I’m 陈立’s clone, an AI.",      // zh-ok
            "陈立さんの分身で、AI です。",       // zh-ok
            "저는 陈立 님의 분신이고 AI예요.",   // zh-ok
            "Je suis le clone de 陈立, une IA.", // zh-ok
            "Soy el clon de 陈立, una IA.",      // zh-ok
        ] {
            assert!(super::said_itself(s, "陈立"), "{s}"); // zh-ok
        }
        let others = ["陈立的分身店在三楼", "我是陈立的朋友", "I said hi to 陈立"]; // zh-ok
        for s in others {
            assert!(!super::said_itself(s, "陈立"), "{s}"); // zh-ok
        }
    }
}
