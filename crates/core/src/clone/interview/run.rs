//! The interview's two sides: what the page taps ([`act`], `clone.setup.*` of `ui.sock`) and what the model thinks meanwhile ([`think`]). A tap only writes down and returns;
//! the next question is there at once when it was thought of while this one was read, else the page
//! shows it is thinking. Nothing here waits for the model, and the model never waits for a tap.

use super::words::{self, Want};
use super::{Given, Screen, Setup, Slot, Trouble, bank, guard};
use crate::ask_take::{AWAKE, ONLINE};
use crate::clone::i18n::interview::PROJECT_SIGNS;
use crate::clone::profile::{Profile, Refused, bad};
use crate::clone::words::Lang;
use crate::clone::{
    ADDRESS, Env, HOME, WAKING_AGAIN, act as settings, changed_settings, links, materials,
    own_name, publish, start_over, wake, whole_view,
};
use crate::people::db::PeopleDb;
use crate::people::node::{Api, Node, Phones};
use crate::quiet_ai::{Answer, Failure, Job, Purpose, Runner, Trouble as AiTrouble, record};
use serde_json::{Value, json};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::{Mutex, Notify};

/// The name and picture a visitor sees were not taken by the server yet (kv).
pub const PUBLIC_UNSENT: &str = "clone_public_unsent";
/// The server has the ID registry on: the name is the ID, taken on the phone
/// only; the address screen says so instead of asking for one (`address.id_on_phone`).
pub const ID_ON_PHONE: &str = "clone_id_on_phone";

// ---------------------------------------------------------------- the page's door

type Door = Box<dyn Fn(Value) -> Pin<Box<dyn Future<Output = Value> + Send>> + Send + Sync>;
static DOOR: OnceLock<Door> = OnceLock::new();

/// Whether an action is one of the interview's.
pub fn is_mine(kind: &str) -> bool {
    kind.starts_with("clone.setup.")
}

/// Opens the Mac's door (the desktop, once); `stir`: the thinking looks again.
pub fn open<A, P, C>(node: &Arc<Mutex<Node<A, P>>>, api: Arc<C>, env: &Arc<Env>, stir: &Arc<Notify>)
where
    A: Api + 'static,
    P: Phones + 'static,
    C: Api + 'static,
{
    let (node, env, stir) = (Arc::downgrade(node), env.clone(), stir.clone());
    let _ = DOOR.set(Box::new(move |a| {
        let (node, api, env, stir) = (node.clone(), api.clone(), env.clone(), stir.clone());
        Box::pin(async move {
            let Some(n) = node.upgrade() else {
                return no("no_people");
            };
            let r = act(&n, &*api, &env, &a).await;
            stir.notify_one();
            r
        })
    }));
}

/// An action of the page.
pub async fn from_ui(a: &Value) -> Value {
    match DOOR.get() {
        Some(d) => d(a.clone()).await,
        None => no("no_people"),
    }
}

fn no(error: &str) -> Value {
    json!({ "ok": false, "error": error })
}

fn yes() -> Value {
    json!({ "ok": true })
}

fn refused(r: &Refused) -> Value {
    let mut v = json!({ "ok": false, "error": r.error, "field": r.field });
    if let Some(t) = &r.card_text {
        v["card_text"] = json!(t);
    }
    v
}

/// The state made again now: what was tapped shows at once, not with the next round.
async fn show<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, env: &Env) {
    let v = {
        let n = node.lock().await;
        whole_view(n.db(), n.device_id(), (env.now)(), (env.tz_minutes)())
    };
    if publish(v) {
        (env.changed)();
    }
}

/// Both, or it is said.
fn keep(db: &PeopleDb, s: &Setup, p: &Profile, now: i64) -> Value {
    match p.save(db, now).and_then(|()| s.save(db)) {
        Ok(()) => yes(),
        Err(e) => {
            eprintln!("clone: {e}");
            no("store")
        }
    }
}

// ---------------------------------------------------------------- what is tapped

/// One `clone.setup.*` action.
pub async fn act<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    let out = does(node, api, env, a).await;
    crate::clone::words::told(crate::clone::words::mine(node.lock().await.db()), out)
}

async fn does<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    if node.lock().await.known_account().is_none() {
        return no("no_people");
    }
    let mut a = a.clone();
    if let Some(f) = a["answer"]["file"].as_str().map(String::from) {
        match list_in(f).await {
            Ok(t) => a["answer"]["text"] = json!(t),
            Err(r) => return r,
        }
    }
    let a = &a;
    let r = match a["type"].as_str().unwrap_or("") {
        "clone.setup.start" => start(node, api, env, a).await,
        "clone.setup.finish" | "clone.setup.next" => forward(node, api, env, a).await,
        "clone.setup.projects" => projects(node, env).await,
        "clone.setup.set" => set(node, env, a).await,
        "clone.setup.address.check" => check(api, a["name"].as_str().unwrap_or("")).await,
        // The ID named on the computer, confirmed on the phone.
        "clone.setup.id.check" => id_check(api, a["name"].as_str().unwrap_or("")).await,
        "clone.setup.id.ask" => id_ask_phone(node, api, env, a).await,
        "clone.setup.address.claim" => claim(node, api, env, a).await,
        kind => {
            let now = (env.now)();
            let n = node.lock().await;
            let db = n.db();
            let mut p = Profile::load(db);
            let Some(mut s) = Setup::load(db).filter(|_| p.started_ms.is_some()) else {
                return no("not_started");
            };
            if (kind == "clone.setup.more" || !a["from"].is_null())
                && let Err(r) = from_here(a, &s)
            {
                return r;
            }
            s.left_out.clear();
            let r = tap(kind, a, &mut s, &mut p);
            if r["ok"] == true {
                let k = keep(db, &s, &p, now);
                if k["ok"] == true { r } else { k }
            } else {
                r
            }
        }
    };
    if r["ok"] == true {
        show(node, env).await;
    }
    r
}

/// What goes on from a screen says which (`from`: the state's `here`): tapped twice, the second one
/// is of the screen before and does nothing.
fn from_here(a: &Value, s: &Setup) -> Result<(), Value> {
    match a["from"].as_str() {
        None => Err(refused(&bad("from"))),
        Some(f) if f != s.here() => Err(no("gone")),
        Some(_) => Ok(()),
    }
}

/// What needs neither the server nor the disk.
fn tap(kind: &str, a: &Value, s: &mut Setup, p: &mut Profile) -> Value {
    match kind {
        "clone.setup.answer" => answer(&a["answer"], s, p),
        "clone.setup.back" => {
            if !s.can_back() {
                return no("not_now");
            }
            s.leave();
            match s.screen {
                // One thought of and not there yet: the one before it is the last answered.
                Screen::Question if s.at > 0 => {
                    s.at -= 1;
                    s.waiting = false;
                }
                Screen::Question => s.screen = Screen::Hello,
                Screen::Know => {
                    s.screen = Screen::Question;
                    s.at = s.items.len().saturating_sub(1);
                    s.waiting = false;
                }
                Screen::Page => s.screen = Screen::Know,
                // Back from who can talk: the last question.
                Screen::Who => {
                    s.screen = Screen::Question;
                    s.at = s.items.len().saturating_sub(1);
                    s.waiting = false;
                }
                Screen::Address => s.screen = Screen::Who,
                _ => {}
            }
            yes()
        }
        "clone.setup.more" => {
            if !matches!(s.screen, Screen::Know | Screen::Page | Screen::Done) {
                return no("not_now");
            }
            s.then =
                (s.screen == Screen::Done || s.then == Some(Screen::Done)).then_some(Screen::Done);
            s.last_want = s.count(Slot::Last) + super::MORE;
            s.more_from = s.items.len();
            s.go_on(p);
            yes()
        }
        // "Who can chat with your clone?" picked: kept at once; "Next" is `clone.setup.next`.
        "clone.setup.who" => {
            if s.screen != Screen::Who {
                return no("not_now");
            }
            match a["approval"].as_bool() {
                Some(on) => {
                    p.approval_required = on;
                    yes()
                }
                None => refused(&bad("approval")),
            }
        }
        "clone.setup.reroll" => {
            let at = s.at;
            match s.items.get_mut(at) {
                Some(i) if s.screen == Screen::Question && !s.waiting && i.slot.tone() => {
                    i.again = true;
                    yes()
                }
                _ => no("not_now"),
            }
        }
        "clone.setup.retry" => {
            s.trouble = None;
            s.retry = true;
            let at = s.at;
            match s.screen {
                // Asked out of the drawer and not answered: thought of again.
                Screen::Question
                    if !s.waiting
                        && s.items.get(at).is_some_and(|i| {
                            i.given.is_none()
                                && !i.q.key.is_empty()
                                && bank::fixed(i.slot, "", Lang::En).is_none()
                        }) =>
                {
                    // The same question over again: not one more of them.
                    let want = s.items.remove(at).want;
                    if let Some(n) = s.asked.get_mut(&want) {
                        *n = n.saturating_sub(1);
                    }
                    if !want.is_empty() && s.then == Some(Screen::Page) {
                        s.wanting = Some(want);
                    }
                    s.waiting = true;
                }
                Screen::Page if s.plain_page => s.written.clear(),
                Screen::Address => s.ideas_at = false,
                _ => {}
            }
            yes()
        }
        _ => no("unknown_action"),
    }
}

/// The words of the price list picked as a file ("Or pick a file"), read as the materials are;
/// the file itself is not kept.
async fn list_in(path: String) -> Result<String, Value> {
    let one = json!([{ "path": path }]);
    match tokio::task::spawn_blocking(move || {
        materials::take(vec![], &one, &[], &Default::default())
    })
    .await
    {
        Ok(Ok((_, rows))) => match rows.into_iter().next().and_then(|r| r.0.text) {
            Some(t) => Ok(t.chars().take(super::LONGEST).collect()),
            // A picture, a PDF: the page takes the words out and sends them as `text`.
            None => Err(json!({
                "ok": false, "error": "not_readable", "field": "file",
                "card_text": crate::clone::words::k("I can’t read this file. Paste the price list here instead."),
            })),
        },
        Ok(Err(r)) => Err(refused(&r)),
        Err(_) => Err(no("store")),
    }
}

fn left_out(mine: Lang, c: &guard::Clean) -> Value {
    json!({
        "ok": false, "error": "sensitive", "what": c.left_out,
        "card_text": guard::say(mine, &c.left_out),
    })
}

fn answer(a: &Value, s: &mut Setup, p: &mut Profile) -> Value {
    let Some(i) = s.current().cloned() else {
        return no("not_now");
    };
    // Tapped twice: the second one was for the question before.
    match a["question_id"].as_str() {
        None => return refused(&bad("question_id")),
        Some(q) if q != i.id => return no("gone"),
        Some(_) => {}
    }
    let kind = i.q.kind.clone();
    let mut chose: Vec<usize> = vec![];
    for x in a["chose"].as_array().into_iter().flatten() {
        match x.as_u64().map(|x| x as usize) {
            Some(n) if n < i.q.options.len() => {
                if !chose.contains(&n) {
                    chose.push(n);
                }
            }
            _ => return refused(&bad("chose")),
        }
    }
    let many = matches!(kind.as_str(), "hobbies" | "serves" | "does");
    if chose.len() > 1 && !many {
        return refused(&bad("chose"));
    }
    let wrote = a["text"].as_str().unwrap_or("").trim();
    if wrote.chars().count() > super::LONGEST {
        return refused(&bad("text"));
    }
    let takes_words = !matches!(
        kind.as_str(),
        "gender" | "age" | "work_fork" | "pro" | "materials"
    );
    let c = if takes_words {
        guard::clean(wrote)
    } else {
        guard::Clean::default()
    };
    // Nothing left of what they wrote: said, and the screen stays with their words in it.
    if !c.left_out.is_empty() && c.text.is_empty() && chose.is_empty() {
        return left_out(s.tongue(), &c);
    }
    s.left_out = c.left_out.iter().map(|k| k.to_string()).collect();
    if let Some(on) = a["keep_quiet"].as_bool() {
        match kind.as_str() {
            "gender" => p.hide_gender = on,
            "age" => p.hide_age = on,
            _ => {}
        }
    }
    let skipped = chose.is_empty() && c.text.is_empty();
    // A card and the fork are answered one way or the other.
    if skipped && matches!(kind.as_str(), "work_fork" | "insight" | "pro") {
        return refused(&bad("chose"));
    }
    s.answer(
        Given {
            chose,
            text: c.text,
            skipped,
        },
        p,
    );
    yes()
}

/// Said before it is woken again.
const AGAIN: &str = "This clone goes offline first, and what it knows of you and the people it remembers are cleared. The address and chats stay.";

/// The address the server has for me; none: none. `Err`: not to be asked now.
async fn address_there<C: Api>(api: &C) -> Result<Option<String>, ()> {
    let ask = api.call("GET", "/v1/clone/settings", None);
    match tokio::time::timeout(Duration::from_secs(4), ask).await {
        Ok(Ok(r)) if r.status == 200 => Ok(r.body["address"].as_str().map(String::from)),
        // A server without the clone yet.
        Ok(Ok(r)) if r.status == 404 => Ok(None),
        _ => Err(()),
    }
}

/// Whether the server has the ID registry on (`GET /v1/ids/me`'s `directory`; a server without
/// IDs answers 404). None: not to be asked now.
async fn registry_on<C: Api>(api: &C) -> Option<bool> {
    let ask = api.call("GET", "/v1/ids/me", None);
    match tokio::time::timeout(Duration::from_secs(4), ask).await {
        Ok(Ok(r)) if r.status == 200 => Some(r.body["directory"] == true),
        Ok(Ok(r)) if r.status == 404 => Some(false),
        _ => None,
    }
}

// ---------------------------------------------------------------- the ID named here, confirmed on the phone

/// Asked of my phones (kv): `{ask_id, name, at, sent_at}`; their answer comes back as `self.id.answer|{ask_id}`.
const ID_ASK: &str = "clone_id_ask";
/// A request not tapped for this long is over ("this request expires after 10 minutes untapped").
const ID_ASK_MS: i64 = 10 * 60_000;
/// "Send again" not again within this long.
const ID_AGAIN_MS: i64 = 30_000;

/// Whether a name is free as an ID (`GET /v1/ids/check`: `available`, `taken`, `mine`, `not_allowed`… and some
/// that are).
async fn id_check<C: Api>(api: &C, name: &str) -> Value {
    let name = name.trim();
    if name.is_empty() {
        return refused(&bad("name"));
    }
    let path = format!("/v1/ids/check?name={}", urlencoding(name));
    match tokio::time::timeout(Duration::from_secs(6), api.call("GET", &path, None)).await {
        Ok(Ok(r)) if r.status == 200 => {
            json!({ "ok": true, "result": r.body["result"], "suggestions": r.body["suggestions"] })
        }
        Ok(Ok(r)) if r.status == 400 => {
            json!({ "ok": true, "result": "not_allowed", "suggestions": [] })
        }
        _ => no("net"),
    }
}

fn urlencoding(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// "Use this one" on the computer: my phones are asked to confirm it (a card and a push), and do the phone's check
/// and the claim themselves; nothing here can take an ID (the server still trusts only the phone's check). "Send again" the same,
/// not twice in 30 seconds.
async fn id_ask_phone<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    let name = a["name"].as_str().unwrap_or("").trim().to_string();
    if name.chars().count() < 6
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c))
    {
        return refused(&bad("name"));
    }
    let _ = api;
    let now = (env.now)();
    let mut n = node.lock().await;
    let Some(s) = Setup::load(n.db()) else {
        return no("not_started");
    };
    if s.screen != Screen::Address {
        return no("not_now");
    }
    let was = n.db().kv(ID_ASK).unwrap_or_default();
    if was["name"] == name.as_str()
        && was["sent_at"]
            .as_i64()
            .is_some_and(|t| now - t < ID_AGAIN_MS)
    {
        return no("too_soon");
    }
    let ask_id = if was["name"] == name.as_str()
        && was["at"].as_i64().is_some_and(|t| now - t < ID_ASK_MS)
    {
        was["ask_id"].as_str().unwrap_or("").to_string()
    } else {
        pocketpane_crypto::people::new_id("ida").unwrap_or_default()
    };
    let at = if was["ask_id"] == ask_id.as_str() {
        was["at"].as_i64().unwrap_or(now)
    } else {
        now
    };
    let kept = json!({ "ask_id": ask_id, "name": name, "at": at, "sent_at": now });
    if n.db().set_kv(ID_ASK, &kept).is_err() {
        return no("store");
    }
    // Which computer: the phone knows it by the device the message came from.
    let plain = json!({ "type": "self.id.ask", "ask_id": ask_id, "name": name,
                        "expires_at": pocketpane_ledger::iso((at + ID_ASK_MS).max(0) as u64) });
    crate::clone::mine(&mut n, plain, "people_decide", now);
    eprintln!("clone: the ID {name} asked of my phones");
    drop(n);
    show(node, env).await;
    yes()
}

/// Where the ID asked of my phones stands, for the address screen: `{name, at, answer?}`; none when there is none
/// (or it is over).
pub fn id_ask(db: &PeopleDb) -> Option<Value> {
    let a = db.kv(ID_ASK).filter(|a| a["ask_id"].is_string())?;
    let id = a["ask_id"].as_str()?;
    let mut v = json!({ "name": a["name"], "at": a["at"], "sent_at": a["sent_at"] });
    if let Some(r) = db.self_meta(&format!("self.id.answer|{id}")) {
        v["answer"] = r["outcome"].clone();
    }
    Some(v)
}

/// What it goes without when it goes on to the stage. The page is written in the background and may not be there
/// yet: what it lacks then is no reason to go without it. Only the voice gets its plain default; work they said yes to
/// stays on.
fn lacks_now(s: &Setup, p: &Profile) -> Vec<&'static str> {
    let ready = s.page_ready(p);
    p.lacks()
        .into_iter()
        .filter(|w| ready || *w == "voice")
        .filter(|w| !(*w == "work" && p.work == Some(true)))
        .collect()
}

/// How often the address screen looks whether the ID asked of my phone is mine.
pub const ID_POLL_MS: i64 = 4_000;

/// On the address screen with a question out to my phones: the answer is looked at, and whether the ID is mine
/// now (taken on the phone, from my request or by itself), every [`ID_POLL_MS`] (the rounds keep the time);
/// mine, it goes on by itself.
pub async fn address_poll<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, env: &Env) {
    let (here, phone) = {
        let n = node.lock().await;
        let db = n.db();
        (
            Setup::load(db).is_some_and(|s| s.screen == Screen::Address),
            db.kv(ID_ON_PHONE) == Some(json!(true)),
        )
    };
    if !here || !phone {
        return;
    }
    if mine_already(node, api, env).await.is_some() {
        eprintln!("clone: the ID is mine now; on");
        return;
    }
    // A new answer from the phone shows at once.
    show(node, env).await;
}

/// Kept for the address screen; shown again when it changed.
async fn id_on_phone<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, env: &Env, on: bool) {
    let changed = {
        let n = node.lock().await;
        let was = n.db().kv(ID_ON_PHONE) == Some(json!(true));
        if was != on
            && let Err(e) = n.db().set_kv(ID_ON_PHONE, &json!(on))
        {
            eprintln!("clone: {e}");
        }
        was != on
    };
    if changed {
        show(node, env).await;
    }
}

/// On the address screen: is there one already? Claimed, and its answer lost on the way, the page
/// closed before it came, or the ID taken on the phone ("Created" starts again): mine all the same,
/// and on the stage with it. None: whether it is to be taken on the phone is looked at again.
async fn mine_already<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
) -> Option<Value> {
    let there = address_there(api).await;
    if let Ok(Some(name)) = there {
        // They went back meanwhile.
        let here = Setup::load(node.lock().await.db()).is_some_and(|s| s.screen == Screen::Address);
        return if here {
            Some(yours(node, api, env, &name).await)
        } else {
            None
        };
    }
    if let Some(on) = registry_on(api).await {
        id_on_phone(node, env, on).await;
    }
    None
}

/// It is mine: kept, the name and picture shown with it, on the stage.
async fn yours<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    name: &str,
) -> Value {
    {
        let n = node.lock().await;
        let kept = n
            .db()
            .set_kv(ADDRESS, &json!(name))
            .and_then(|()| n.db().set_kv(PUBLIC_UNSENT, &json!(true)));
        if let Err(e) = kept {
            eprintln!("clone: {e}");
            return no("store");
        }
    }
    public(node, api).await;
    let mut r = stage(node, api, env).await;
    if r["ok"] == true {
        r["result"] = json!("yours");
        r["address"] = json!(crate::clone::page_address(name));
    }
    r
}

/// "Wake up", or on from where it was; `again: true`: from the beginning.
async fn start<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    let now = (env.now)();
    let lang = a["lang"].as_str().filter(|l| words::known_lang(l));
    let (awake, here) = {
        let n = node.lock().await;
        let home = n.db().kv(HOME).filter(Value::is_string);
        (
            Profile::load(n.db()).awake_ms.is_some(),
            home.is_none_or(|h| h == json!(n.device_id())),
        )
    };
    if awake && a["again"] == true {
        if a["confirm"] != true {
            return json!({ "ok": false, "error": "needs_confirm", "card_text": AGAIN });
        }
        if here {
            // Nobody is told it is there while it is not. Not reached: nothing changes.
            match api
                .call("PUT", "/v1/clone/online", Some(json!({ "online": false })))
                .await
            {
                // Not awake there either: nothing to turn off.
                Ok(r) if r.status < 300 || r.status == 409 || r.status == 404 => {}
                Ok(r) => {
                    eprintln!("clone: PUT /v1/clone/online answered {}", r.status);
                    return no("offline");
                }
                Err(_) => return no("offline"),
            }
        }
        let mut n = node.lock().await;
        // Their cards go off my devices with them.
        for o in settings::open_pending(n.db(), None) {
            settings::close_pending(&mut n, &o, "dropped", now);
        }
        let device = n.device_id().to_string();
        let r = start_over(n.db(), now).and_then(|()| {
            n.db().set_kv(
                WAKING_AGAIN,
                &if here { json!(device) } else { Value::Null },
            )
        });
        if let Err(e) = r {
            eprintln!("clone: {e}");
            return no("store");
        }
    } else if awake {
        if !here {
            // Lived here once: only from the beginning.
            return no("not_home");
        }
        let n = node.lock().await;
        let mut s = Setup::load(n.db()).unwrap_or_default();
        s.then = Some(Screen::Done);
        s.screen = match a["at"].as_str() {
            _ if s.screen == Screen::Poster
                || (s.screen == Screen::Question && !s.items.is_empty()) =>
            {
                s.screen
            }
            _ => Screen::Done,
        };
        return keep(n.db(), &s, &Profile::load(n.db()), now);
    }
    let (r, at) = {
        let n = node.lock().await;
        let mut p = Profile::load(n.db());
        let mut s = Setup::load(n.db())
            .filter(|_| p.started_ms.is_some())
            .unwrap_or_default();
        p.started_ms.get_or_insert(now);
        if let Some(l) = lang {
            s.lang = l.into();
            if let Err(e) = crate::clone::words::mine_is(n.db(), l) {
                eprintln!("clone: {e}");
            }
        }
        s.trouble = None;
        (keep(n.db(), &s, &p, now), s.screen)
    };
    if r["ok"] == true && at == Screen::Address {
        show(node, env).await;
        return mine_already(node, api, env).await.unwrap_or(r);
    }
    r
}

/// "OK, I'll talk", "Take a look", "Sounds like me, go live", "Not sharing yet", and over a question that is
/// answered already.
async fn forward<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    let now = (env.now)();
    let finish = a["type"] == "clone.setup.finish";
    let r = {
        let n = node.lock().await;
        let db = n.db();
        let mut p = Profile::load(db);
        let Some(mut s) = Setup::load(db).filter(|_| p.started_ms.is_some()) else {
            return no("not_started");
        };
        if let Err(r) = from_here(a, &s) {
            return r;
        }
        if finish && s.screen != Screen::Page {
            return no("not_ready");
        }
        s.left_out.clear();
        let mut stage = false;
        match s.screen {
            Screen::Hello => s.go_on(&mut p),
            Screen::Question => {
                if !s.can_next() {
                    return no("not_now");
                }
                s.leave();
                if s.items.get(s.at + 1).is_some_and(|i| i.given.is_some()) {
                    s.at += 1;
                } else {
                    s.go_on(&mut p);
                }
            }
            // "Try a few chats" of the settings page, from before it was taken out: nothing more of it. "Keep it as is" after a few
            // rounds of "Make it more like you": closed.
            Screen::Page | Screen::Know if s.then == Some(Screen::Done) => s.screen = Screen::Done,
            Screen::Know | Screen::Page => {
                let was = s.screen;
                let lacks = p.lacks();
                if s.next(&p) != super::Next::Enough {
                    // A profession that has to be told of first, found since.
                    s.then = Some(was);
                    s.go_on(&mut p);
                } else if was == Screen::Know {
                    s.screen = Screen::Page;
                } else if !s.page_ready(&p) {
                    if was == Screen::Page {
                        return no("not_now");
                    }
                    s.screen = Screen::Page;
                } else if let Some(w) = s.ask_for(&lacks, &["view", "daily", "voice", "work"]) {
                    // They took out so much that it knows too little: it asks for what is missing.
                    s.wanting = Some(w.into());
                    s.then = Some(Screen::Page);
                    s.go_on(&mut p);
                } else {
                    // Asked for often enough: without it, then.
                    p.go_without(&lacks);
                    if db.kv(ADDRESS).is_some_and(|a| a.is_string()) {
                        // It has one from before (fixed, cannot be changed).
                        stage = true;
                    } else {
                        s.screen = Screen::Address;
                    }
                }
            }
            // "Who can chat with your clone?", then the address; one it has from before goes straight on.
            Screen::Who => {
                let lacks = lacks_now(&s, &p);
                p.go_without(&lacks);
                if db.kv(ADDRESS).is_some_and(|a| a.is_string()) {
                    stage = true;
                } else {
                    s.screen = Screen::Address;
                }
            }
            Screen::Poster => {
                s.then = None;
                s.screen = Screen::Done;
            }
            Screen::Address | Screen::Done => return no("not_now"),
        }
        p.settle_voice();
        let r = keep(db, &s, &p, now);
        if r["ok"] != true || !(stage || s.screen == Screen::Address) {
            return r;
        }
        if stage { None } else { Some(r) }
    };
    match r {
        None => stage(node, api, env).await,
        Some(r) => {
            // There at once; on from it by itself when there is an address at the server already.
            show(node, env).await;
            mine_already(node, api, env).await.unwrap_or(r)
        }
    }
}

/// "I'm here": from now on it stands in for me.
async fn stage<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C, env: &Env) -> Value {
    let r = settings::from_mac(node, api, env, &json!({ "type": "clone.setup.finish" })).await;
    if r["ok"] != true {
        return r;
    }
    let n = node.lock().await;
    let db = n.db();
    let mut s = Setup::load(db).unwrap_or_default();
    s.screen = Screen::Poster;
    s.then = None;
    let p = Profile::load(db);
    let r = db
        .set_kv(WAKING_AGAIN, &Value::Null)
        .map_or_else(|_| no("store"), |()| keep(db, &s, &p, (env.now)()));
    wake();
    r
}

/// `clone.setup.set`: what `clone.settings.set` takes, for the pages of the interview (the files of
/// the file page, "Change" on the review page). Also while the clone still lives on another computer.
async fn set<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, env: &Env, a: &Value) -> Value {
    let now = (env.now)();
    let files = if a["materials"].is_null() {
        None
    } else {
        let known = materials::pages(&materials::rows(node.lock().await.db()));
        let pages = match links::gather(&a["materials"], &known, now).await {
            Ok(x) => x,
            Err(r) => return refused(&r),
        };
        let old = materials::rows(node.lock().await.db());
        let (list, projects) = (a["materials"].clone(), (env.projects)());
        match tokio::task::spawn_blocking(move || materials::take(old, &list, &projects, &pages))
            .await
        {
            Ok(Ok(x)) => Some(x),
            Ok(Err(r)) => return refused(&r),
            Err(_) => return no("store"),
        }
    };
    let n = node.lock().await;
    let db = n.db();
    let mut p = Profile::load(db);
    let Some(mut s) = Setup::load(db).filter(|_| p.started_ms.is_some()) else {
        return no("not_started");
    };
    let before = s.key(&p);
    if let Err(r) = p.set(s.tongue(), a) {
        return refused(&r);
    }
    if let Some((mut list, rows)) = files {
        // While waking, what they are about is found by reading them.
        materials::carry(&mut list, &p.materials, false);
        p.materials = list;
        if let Err(e) = materials::keep(db, &rows) {
            eprintln!("clone: {e}");
            return no("store");
        }
    } else if s.written == before {
        s.written = s.key(&p);
    }
    s.others
        .retain(|id, _| p.lines.iter().any(|l| l.line_id == *id));
    let mut r = keep(db, &s, &p, now);
    if r["ok"] == true && p.awake_ms.is_some() {
        changed_settings(db);
    }
    if r["ok"] == true && !a["materials"].is_null() {
        r["materials"] = materials::view(db, crate::clone::words::mine(db), &p.materials);
    }
    r
}

// ---------------------------------------------------------------- "Look at the projects on my computer and help me pick"

/// What the projects on this computer say the person does: the folder's name and the first lines
/// about it, looked at here, only after the button is tapped ("you don't tap, I don't look"). Nothing
/// of it is kept or put in front of a model; only which of these it was (`projects.<kind>`, said in
/// the interview's language).
pub fn projects_say(dirs: &[PathBuf], l: Lang) -> Vec<super::Choice> {
    const KINDS: [(&str, &[&str]); 6] = PROJECT_SIGNS;
    let mut n = [0usize; KINDS.len()];
    for d in dirs.iter().take(60) {
        let mut t = d
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        for f in ["README.md", "readme.md", "package.json"] {
            use std::io::Read;
            if let Ok(f) = std::fs::File::open(d.join(f)) {
                let mut b = Vec::new();
                let _ = f.take(2_000).read_to_end(&mut b);
                t.push(' ');
                t.push_str(&String::from_utf8_lossy(&b).to_lowercase());
                break;
            }
        }
        let has = |w: &str| {
            if w.is_ascii() {
                // A word of its own: 「ios」 is not in 「studios」.
                t.split(|c: char| !c.is_ascii_alphanumeric())
                    .any(|x| x == w)
            } else {
                t.contains(w)
            }
        };
        for (i, (_, ws)) in KINDS.iter().enumerate() {
            n[i] += usize::from(ws.iter().any(|w| has(w)));
        }
    }
    let mut v: Vec<usize> = (0..KINDS.len()).filter(|i| n[*i] > 0).collect();
    v.sort_by_key(|i| std::cmp::Reverse(n[*i]));
    v.into_iter()
        .take(4)
        .map(|i| {
            let key = format!("projects.{}", KINDS[i].0);
            super::Choice {
                t: bank::say(l, &key),
                s: bank::say(l, &format!("{key}.sub")),
                key,
                whole: true,
                ..super::Choice::default()
            }
        })
        .collect()
}

async fn projects<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, env: &Env) -> Value {
    let on = |s: &Setup| {
        s.current()
            .is_some_and(|i| i.slot == Slot::WorkWhat && i.projects != "shown")
    };
    let Some(l) = Setup::load(node.lock().await.db())
        .filter(on)
        .map(|s| s.tongue())
    else {
        return no("not_now");
    };
    let dirs = (env.projects)();
    let said = tokio::task::spawn_blocking(move || projects_say(&dirs, l));
    let said = match tokio::time::timeout(Duration::from_secs(5), said).await {
        Ok(Ok(v)) => v,
        _ => vec![],
    };
    let n = node.lock().await;
    let db = n.db();
    let Some(mut s) = Setup::load(db).filter(on) else {
        return no("gone");
    };
    let mut p = Profile::load(db);
    let at = s.at;
    let i = &mut s.items[at];
    if said.is_empty() {
        i.projects = "none".into();
    } else {
        i.projects = "shown".into();
        i.q.options = said;
        // What they picked was one of the other cards, and what followed came from it.
        i.given = None;
        let id = i.id.clone();
        s.drop_after(&id, &mut p);
        s.look_for_pro(&mut p);
    }
    keep(db, &s, &p, (env.now)())
}

// ---------------------------------------------------------------- the address

/// The rules that need nobody (architecture 1.3): `available` as far as they go.
pub fn name_rule(name: &str) -> &'static str {
    let n = name.trim().to_lowercase();
    let edge = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    let fine = n
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c));
    if !fine || n.chars().count() > 30 {
        "bad_chars"
    } else if n.len() < 6 {
        "too_short"
    } else if !edge(n.chars().next()) || !edge(n.chars().last()) {
        "bad_chars"
    } else {
        "available"
    }
}

/// The server has this very name for me (`li.qin` and `liqin` are one there).
async fn is_mine_there<C: Api>(api: &C, name: &str) -> bool {
    let bare = |n: &str| n.trim().to_lowercase().replace(['.', '_', '-'], "");
    matches!(address_there(api).await, Ok(Some(a)) if bare(&a) == bare(name))
}

/// `{ok, result}`: `available`, `yours`, `taken`, `too_short`, `bad_chars`, `reserved`.
async fn check<C: Api>(api: &C, name: &str) -> Value {
    let rule = name_rule(name);
    if rule != "available" {
        return json!({ "ok": true, "result": rule });
    }
    let path = format!(
        "/v1/clone/address/check?name={}",
        name.trim().to_lowercase()
    );
    match api.call("GET", &path, None).await {
        Ok(r) if r.status == 200 => match r.body["result"].as_str() {
            // Mine: claimed before, and its answer never came.
            Some("taken") if is_mine_there(api, name).await => {
                json!({ "ok": true, "result": "yours" })
            }
            Some(w) => json!({ "ok": true, "result": w }),
            None => no("offline"),
        },
        Ok(r) if r.status == 429 => no("too_fast"),
        Ok(r) => {
            eprintln!("clone: {path} answered {}", r.status);
            no("offline")
        }
        Err(_) => no("offline"),
    }
}

/// "Use this one": it is mine, for good; then it is there.
async fn claim<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    let name = a["name"].as_str().unwrap_or("").trim().to_lowercase();
    {
        let n = node.lock().await;
        let mut p = Profile::load(n.db());
        let Some(s) = Setup::load(n.db()).filter(|_| p.started_ms.is_some()) else {
            return no("not_started");
        };
        if let Err(r) = from_here(a, &s) {
            return r;
        }
        if s.screen != Screen::Address {
            return no("not_now");
        }
        // Taken out since: not a reason to keep it off the stage.
        let lacks = lacks_now(&s, &p);
        if !lacks.is_empty() {
            p.go_without(&lacks);
            if let Err(e) = p.save(n.db(), (env.now)()) {
                eprintln!("clone: {e}");
                return no("store");
            }
        }
    }
    let rule = name_rule(&name);
    if rule != "available" {
        return json!({ "ok": true, "result": rule });
    }
    let r = match api
        .call("POST", "/v1/clone/address", Some(json!({ "name": name })))
        .await
    {
        Ok(r) => r,
        // It may have been taken all the same, only its answer lost.
        Err(_) if is_mine_there(api, &name).await => {
            return yours(node, api, env, &name).await;
        }
        Err(_) => return no("offline"),
    };
    let mine = match r.status {
        200 | 201 => name.clone(),
        409 if r.body["result"] == "taken" => {
            return json!({ "ok": true, "result": "taken" });
        }
        // Unified ID: on the official server the name is the ID and can only be claimed on the phone (needs a real phone to check).
        // Someone who has an ID never gets here (the server already has the address; this screen passes by itself)
        409 if r.body["result"] == "use_phone" => {
            // Taken on the phone already (or meanwhile): that one is mine, on with it.
            if let Ok(Some(a)) = address_there(api).await {
                return yours(node, api, env, &a).await;
            }
            id_on_phone(node, env, true).await;
            return json!({
                "ok": false, "error": "use_phone",
                "card_text": "First get an ID in OpenPeas on your phone, then come back to wake your clone.",
            });
        }
        // I have one already: this very one (its answer was lost on the way), or another.
        409 => match address_there(api).await {
            Ok(Some(a)) => a,
            _ => return no("offline"),
        },
        422 => {
            let w = r.body["result"].as_str().unwrap_or("reserved");
            return json!({ "ok": true, "result": w });
        }
        428 => {
            return json!({
                "ok": false, "error": "terms",
                "card_text": crate::clone::words::k("First accept the new terms in OpenPeas on your phone, then choose your address."),
            });
        }
        429 => return no("too_fast"),
        x => {
            eprintln!("clone: POST /v1/clone/address answered {x}");
            return no("offline");
        }
    };
    yours(node, api, env, &mine).await
}

/// The name and picture whoever opens the address sees: a copy of mine,
/// made when the address is. Not taken now: again later ([`super::super::server`]).
pub(crate) async fn public<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C) {
    if node.lock().await.db().kv(PUBLIC_UNSENT) != Some(json!(true)) {
        return;
    }
    // Mine could not be read just now: nothing is sent. The service takes a copy without a picture
    // as 「no picture」, and the one there would be gone.
    let Ok(mine) = crate::clone::read_own_profile(node, api).await else {
        return;
    };
    let name: String = {
        let n = node.lock().await;
        mine.as_ref()
            .and_then(|m| m["name"].as_str())
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map_or_else(|| own_name(n.db()), String::from)
            .chars()
            .take(20)
            .collect()
    };
    let mut b = json!({ "display_name": name });
    if let Some(j) = mine.as_ref().and_then(|m| m["avatar_jpeg_b64"].as_str()) {
        b["avatar_jpeg_b64"] = json!(j);
    }
    match api.call("PUT", "/v1/profile/public", Some(b)).await {
        // I have none yet: the name alone for now, and mine is still owed.
        Ok(r) if r.status < 300 && mine.is_some() => {
            let _ = node.lock().await.db().set_kv(PUBLIC_UNSENT, &json!(false));
        }
        Ok(r) if r.status < 300 => {}
        Ok(r) => eprintln!("clone: PUT /v1/profile/public answered {}", r.status),
        Err(e) => eprintln!("clone: PUT /v1/profile/public: {e}"),
    }
}

// ---------------------------------------------------------------- what is thought of

/// Something to run the model for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Task {
    /// A question; `now`: the page waits for it.
    Ask {
        /// Which.
        want: Want,
        /// The page waits.
        now: bool,
    },
    /// Another set of sentences for one on the screen.
    Reroll(String),
    /// "This is how I know you", for these answers.
    Page(String),
    /// Names for the address.
    Names,
}

/// Wrong answers one after another before the model is left alone a while.
const FAILS: u32 = 2;
/// For this long.
const REST_MS: i64 = 60_000;

/// What the thinking keeps in memory.
#[derive(Debug)]
pub struct Mind {
    /// How long the page waits before it is asked from [`bank`].
    pub patience: Duration,
    /// No run before this, ms.
    pub until: i64,
    fails: u32,
    /// What went wrong last, for the page while nothing is run.
    last: Option<Trouble>,
    /// Its first answer was no good: asked once more, since when the page waits for it.
    second: Option<(Task, Option<tokio::time::Instant>)>,
    /// Thought of ahead without success: not again until the page waits for it.
    given_up: Vec<Task>,
}

impl Default for Mind {
    fn default() -> Mind {
        Mind {
            // At most three seconds on any screen; then a written one.
            patience: Duration::from_secs(3),
            until: 0,
            fails: 0,
            last: None,
            second: None,
            given_up: vec![],
        }
    }
}

/// The most pressing thing to think of, if there is any.
pub fn task(s: &Setup, p: &Profile, has_address: bool) -> Option<Task> {
    match s.screen {
        Screen::Question => {
            if s.waiting {
                let super::Next::Ask(slot, nth) = s.next(p) else {
                    return None;
                };
                return Some(Task::Ask {
                    want: Want {
                        slot,
                        nth,
                        on: None,
                    },
                    now: true,
                });
            }
            if let Some(i) = s.current().filter(|i| i.again) {
                return Some(Task::Reroll(i.id.clone()));
            }
        }
        // The page is asked for next.
        Screen::Know | Screen::Page if !s.page_ready(p) => return Some(Task::Page(s.key(p))),
        // Not shown in the waking any more: written in the background, holding up no
        // screen; the names are thought of first when there is no address yet.
        Screen::Who | Screen::Address | Screen::Poster
            if !s.page_ready(p) && (has_address || s.ideas_at || s.screen == Screen::Poster) =>
        {
            return Some(Task::Page(s.key(p)));
        }
        // Taught some more on the settings page: written into it.
        Screen::Done if p.awake_ms.is_some() && !s.page_ready(p) => {
            return Some(Task::Page(s.key(p)));
        }
        // Thought of while they read the page, there when they go on.
        Screen::Page | Screen::Who | Screen::Address
            if !has_address && !s.ideas_at && s.then.is_none() =>
        {
            return Some(Task::Names);
        }
        _ => {}
    }
    ahead(s, p).map(|want| Task::Ask { want, now: false })
}

/// What the answer on the screen decides of the next question: all of it, so it is thought of once
/// for each choice.
fn hangs_on_last(s: Slot) -> bool {
    matches!(
        s,
        Slot::Either
            | Slot::Scene
            | Slot::Insight
            | Slot::Insight2
            | Slot::HobbyMore
            | Slot::WorkKind
            | Slot::Serves
            | Slot::ToneWork
    )
}

/// Answering it changes little of what comes after.
fn light(s: Slot) -> bool {
    matches!(
        s,
        Slot::Gender
            | Slot::Insight
            | Slot::Insight2
            | Slot::Tone
            | Slot::Tone2
            | Slot::Free
            | Slot::Fork
            // Thought of for each of its three.
            | Slot::Price
            | Slot::FreeWork
            | Slot::Pro
            | Slot::Materials
    )
}

/// The next question worth thinking of while this one is read: at most one answer not seen yet.
fn ahead(s: &Setup, p: &Profile) -> Option<Want> {
    let mut h = s.clone();
    match s.screen {
        Screen::Hello => {}
        Screen::Question => {
            // Back on an answered one: what follows is there.
            s.current().filter(|i| i.given.is_none())?;
        }
        _ => return None,
    }
    let mut unseen = 0;
    let mut last: Option<Slot> = None;
    for _ in 0..5 {
        let (slot, nth) = match h.next(p) {
            super::Next::Here(i) => {
                // As if answered with the first of them.
                let slot = h.items[i].slot;
                let n = h.items[i].q.options.len();
                h.items[i].given = Some(Given {
                    chose: if n > 0 { vec![0] } else { vec![] },
                    skipped: n == 0,
                    ..Given::default()
                });
                unseen += usize::from(!light(slot));
                last = Some(slot);
                if slot == Slot::Hobbies {
                    // Two of them, so that both get their question.
                    h.items[i].given = Some(Given {
                        chose: vec![0, 1],
                        ..Given::default()
                    });
                }
                continue;
            }
            super::Next::Ask(slot, nth) => (slot, nth),
            super::Next::Enough => return None,
        };
        if let Some(q) = bank::fixed(slot, "", h.tongue()) {
            h.put(slot, q);
            continue;
        }
        if let Some(q) = h.ready(slot, nth) {
            h.put(slot, q);
            continue;
        }
        // The second hobby is known: it does not hang on what was said of the first.
        let second = slot == Slot::HobbyMore && last != Some(Slot::Hobbies);
        if second || !hangs_on_last(slot) {
            // There, only not for the first choice.
            if h.ahead.iter().any(|a| (a.slot, a.nth) == (slot, nth)) {
                return None;
            }
            return (unseen <= 1).then_some(Want {
                slot,
                nth,
                on: None,
            });
        }
        let on = last?;
        let options = h
            .items
            .iter()
            .rev()
            .find(|i| i.slot == on)
            .map_or(0, |i| i.q.options.len());
        // Made for that one already, only not for the first choice.
        if h.ahead
            .iter()
            .any(|a| a.slot == slot && a.nth == nth && a.on == Some(on))
        {
            return None;
        }
        return (unseen <= 1 && (2..=10).contains(&options)).then_some(Want {
            slot,
            nth,
            on: Some(on),
        });
    }
    None
}

/// What the person said that a question has to fit.
fn told(s: &Setup, w: &Want) -> bank::Told {
    let first = |slot: Slot| {
        s.of(slot)
            .and_then(|i| i.all().first().cloned())
            .unwrap_or_default()
    };
    let hobbies = s.hobbies();
    let asker = first(Slot::Serves);
    let block: &[Slot] = if w.slot == Slot::Insight {
        &[Slot::Either, Slot::Scene]
    } else {
        &[
            Slot::Hobbies,
            Slot::HobbyMore,
            Slot::View,
            Slot::Extra,
            Slot::Extra2,
        ]
    };
    bank::Told {
        lang: s.tongue(),
        hobby: hobbies.get(w.nth).cloned().unwrap_or_default(),
        what: first(Slot::WorkWhat),
        asker: if asker.is_empty() {
            bank::say(s.tongue(), "anyone")
        } else {
            asker
        },
        price: s
            .of(Slot::Price)
            .and_then(|i| i.given.as_ref())
            .map(|g| g.chose.first().copied().unwrap_or(2)),
        asked: s
            .items
            .iter()
            .filter(|i| !i.q.key.is_empty())
            .map(|i| i.q.key.clone())
            .collect(),
        missing: s.want_of(w.slot).unwrap_or_else(|| "daily".into()),
        lines: s
            .plain_lines()
            .into_iter()
            .filter(|l| {
                s.items
                    .iter()
                    .any(|i| block.contains(&i.slot) && l.from.contains(&i.id))
            })
            .filter(|l| l.args.is_empty())
            .map(|l| super::Word {
                text: l.text,
                key: l.key,
            })
            .collect(),
        batch: if w.slot == Slot::WorkExtra {
            s.asked.get("work").copied().unwrap_or(0)
        } else {
            s.count(Slot::Tone) as u32 * u32::from(w.slot == Slot::Tone2)
                + s.count(Slot::Tone2) as u32
        },
    }
}

/// Where it went wrong, in the page's words ("No network, Claude unavailable").
async fn why<C: Api>(api: &C, t: &AiTrouble) -> Trouble {
    let w = |why: &str, resets_at: Option<String>| Trouble {
        why: why.into(),
        resets_at,
    };
    match t {
        AiTrouble::Quota { resets_at } => w("quota", resets_at.clone()),
        _ if crate::launcher::CLAUDE_MISSING.load(std::sync::atomic::Ordering::Relaxed) => {
            w("no_claude", None)
        }
        _ => {
            let ask = api.call("GET", "/v1/server-config", None);
            match tokio::time::timeout(Duration::from_secs(5), ask).await {
                Ok(Ok(_)) => w("failed", None),
                _ => w("offline", None),
            }
        }
    }
}

/// Thinks of one thing, if there is one; false: nothing to think of now. Dropped halfway (and
/// `claude` with it) when the person went on and it is not wanted any more.
pub async fn think<A, P, R, C>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    ai: &R,
    env: &Env,
    m: &mut Mind,
    stir: &Notify,
) -> bool
where
    A: Api,
    P: Phones,
    R: Runner,
    C: Api,
{
    let now = (env.now)();
    let load = |db: &PeopleDb| {
        let p = Profile::load(db);
        let s = Setup::load(db).filter(|_| p.started_ms.is_some())?;
        // The ID taken on the phone: no names are thought of for it here either.
        let has = db.kv(ADDRESS).is_some_and(|a| a.is_string())
            || db.kv(ID_ON_PHONE) == Some(json!(true));
        Some((s, p, has))
    };
    let (t, job) = {
        let n = node.lock().await;
        let Some((mut s, p, has)) = load(n.db()) else {
            return false;
        };
        if std::mem::take(&mut s.retry) {
            // They tapped it: tried, but for a limit that is known to be used up.
            let out = now < m.until && m.last.as_ref().is_some_and(|t| t.why == "quota");
            if !out {
                m.until = 0;
                m.last = None;
            }
            m.fails = 0;
            m.given_up.clear();
            if let Err(e) = s.save(n.db()) {
                eprintln!("clone: {e}");
            }
        }
        let Some(t) = task(&s, &p, has) else {
            return false;
        };
        let waits = waits(&t, &s);
        if !waits && m.given_up.contains(&t) {
            return false;
        }
        (
            t.clone(),
            (now >= m.until).then(|| job_of(&t, &s, &p, n.db())),
        )
    };
    let Some(job) = job else {
        // The page written in the background is wanted all the same: without the model,
        // from their answers.
        if !matches!(t, Task::Page(_)) && !is_waiting(node, &t).await {
            return false;
        }
        // Left alone for now: asked from the drawer, at once.
        without(node, &t, m.last.clone(), now).await;
        show(node, env).await;
        return true;
    };
    let began = std::time::Instant::now();
    let run = ai.run(job.clone());
    tokio::pin!(run);
    let second = m.second.take().filter(|(x, _)| alike(x, &t));
    let mut waited: Option<tokio::time::Instant> = second.as_ref().and_then(|x| x.1);
    let out: Option<Result<Answer, Failure>> = loop {
        if waited.is_none() && is_waiting(node, &t).await {
            waited = Some(tokio::time::Instant::now());
        }
        let patience = async {
            match waited {
                // A question and the page are worth the whole time.
                Some(at) if matches!(t, Task::Ask { .. } | Task::Reroll(_) | Task::Page(_)) => {
                    let times = if matches!(t, Task::Page(_)) { 2 } else { 1 };
                    tokio::time::sleep_until(at + m.patience * times).await;
                }
                _ => std::future::pending().await,
            }
        };
        tokio::select! {
            r = &mut run => break Some(r),
            () = patience => break None,
            () = stir.notified() => {
                let n = node.lock().await;
                let now_t = load(n.db()).and_then(|(s, p, has)| task(&s, &p, has));
                // Still the same thing, also when the page waits for it now.
                let same = match (&t, &now_t) {
                    (Task::Ask { want: a, .. }, Some(Task::Ask { want: b, .. })) => {
                        a.slot == b.slot && a.nth == b.nth && (a.on == b.on || fits(a, &load(n.db())))
                    }
                    (a, Some(b)) => a == b,
                    _ => false,
                };
                if !same {
                    drop(n);
                    // What is wanted now is thought of next.
                    return true;
                }
            }
        }
    };
    // How long each took, and whether the page gave up on it (no screen spins for more than 3 seconds; logged for debugging).
    eprintln!(
        "clone: interview {} took {:.1}s{}",
        match &t {
            Task::Ask { want, .. } => format!("ask {:?}#{}", want.slot, want.nth),
            Task::Reroll(_) => "reroll".into(),
            Task::Page(_) => "page".into(),
            Task::Names => "names".into(),
        },
        began.elapsed().as_secs_f32(),
        if out.is_none() {
            ", page waited 3 s: a written one instead"
        } else {
            ""
        }
    );
    let now = (env.now)();
    let trouble = match out {
        Some(Ok(a)) => {
            let n = node.lock().await;
            for c in record(n.db(), &job, &a.spent, now) {
                (env.on_run)(c);
            }
            let took = a.json.as_ref().is_some_and(|v| {
                load(n.db()).is_some_and(|(mut s, mut p, has)| {
                    let shown = matches!(t, Task::Ask { .. } | Task::Reroll(_) | Task::Page(_));
                    if shown && words::other_language(&s, v) {
                        return false;
                    }
                    let took = take(&t, v, &mut s, &mut p);
                    if took {
                        s.trouble = None;
                        if keep(n.db(), &s, &p, now)["ok"] != true {
                            return false;
                        }
                        // Still not there: the answer was about nothing.
                        return task(&s, &p, has).as_ref() != Some(&t);
                    }
                    false
                })
            });
            drop(n);
            if took {
                if t == Task::Names {
                    free_names(node, api).await;
                }
                m.fails = 0;
                m.last = None;
                show(node, env).await;
                return true;
            }
            // No good, or in another language than theirs: once more, before it is done without.
            if second.is_none() {
                m.second = Some((t, waited));
                return true;
            }
            None
        }
        Some(Err(f)) => {
            let n = node.lock().await;
            for c in record(n.db(), &job, &f.spent, now) {
                (env.on_run)(c);
            }
            drop(n);
            if let Some(at) = f.trouble.again_at(now) {
                m.until = at;
            }
            Some(why(api, &f.trouble).await)
        }
        None => Some(why(api, &AiTrouble::Busy).await),
    };
    m.last.clone_from(&trouble);
    m.fails += 1;
    if m.fails >= FAILS {
        m.fails = 0;
        m.until = m.until.max(now + REST_MS);
    }
    if matches!(t, Task::Page(_)) || is_waiting(node, &t).await {
        without(node, &t, trouble, now).await;
        if t == Task::Names {
            free_names(node, api).await;
        }
        show(node, env).await;
    } else {
        m.given_up.truncate(20);
        m.given_up.insert(0, t);
    }
    true
}

/// The same thing, whether or not the page waits for it by now.
fn alike(a: &Task, b: &Task) -> bool {
    match (a, b) {
        (Task::Ask { want: a, .. }, Task::Ask { want: b, .. }) => a == b,
        (a, b) => a == b,
    }
}

/// What was being thought of for each choice has the one that was picked.
fn fits(a: &Want, now: &Option<(Setup, Profile, bool)>) -> bool {
    let Some((s, _, _)) = now else { return false };
    let Some(on) = a.on else { return true };
    s.items
        .iter()
        .rev()
        .find(|i| i.slot == on)
        .and_then(|i| i.given.as_ref())
        .is_none_or(|g| {
            (g.text.is_empty() || on == Slot::Price)
                && (g.chose.len() == 1 || a.slot == Slot::HobbyMore)
        })
}

/// Whether the person sits in front of it.
fn waits(t: &Task, s: &Setup) -> bool {
    match t {
        Task::Ask { now, .. } => *now,
        Task::Reroll(_) => true,
        // Thought of as they read the page, waited for on the address screen.
        Task::Names => s.screen == Screen::Address,
        Task::Page(_) => s.screen == Screen::Page,
    }
}

async fn is_waiting<A: Api, P: Phones>(node: &Mutex<Node<A, P>>, t: &Task) -> bool {
    let n = node.lock().await;
    let p = Profile::load(n.db());
    let Some(s) = Setup::load(n.db()) else {
        return false;
    };
    match t {
        Task::Ask { want, .. } => {
            s.waiting
                && s.screen == Screen::Question
                && s.next(&p) == super::Next::Ask(want.slot, want.nth)
        }
        t => waits(t, &s),
    }
}

/// The prompt for it.
fn job_of(t: &Task, s: &Setup, p: &Profile, db: &PeopleDb) -> Job {
    let (system, prompt) = match t {
        Task::Ask { want, .. } => words::ask(want, s, &told(s, want)),
        Task::Reroll(id) => match s.items.iter().find(|i| i.id == *id) {
            Some(i) => {
                let want = Want {
                    slot: i.slot,
                    nth: 0,
                    on: None,
                };
                let mut t = told(s, &want);
                t.batch = i.batch + 1;
                t.asked = i.q.options.iter().map(|o| o.t.clone()).collect();
                words::ask(&want, s, &t)
            }
            None => Default::default(),
        },
        Task::Page(_) => words::page(s, p, &materials::kept(db)),
        Task::Names => words::addresses(&own_name(db)),
    };
    Job {
        purpose: match t {
            Task::Ask { want, .. } if words::free(want.slot) => Purpose::LightQuestion,
            _ => Purpose::Interview,
        },
        system,
        prompt,
        want_json: true,
        ask_id: None,
        // Nobody's: not one of the day's sentences, nobody's memory.
        peer: None,
    }
}

/// What the model said is used; false: it is not what was asked for.
fn take(t: &Task, v: &Value, s: &mut Setup, p: &mut Profile) -> bool {
    match t {
        Task::Ask { want, .. } => {
            let told = told(s, want);
            let mut made = words::questions(want, v, s, &told);
            if want.slot == Slot::Does && s.of(Slot::Serves).is_some_and(|i| i.given.is_some()) {
                // Written for the ones who were picked already.
                for c in made.values_mut().flat_map(|q| q.options.iter_mut()) {
                    c.whose.clear();
                }
            }
            if made.is_empty() {
                return false;
            }
            // What it thinks of the stretch so far; said once, for whichever choice.
            let of = |k: &str| {
                let inner = v["then"].as_object().into_iter().flatten().map(|(_, x)| x);
                std::iter::once(v)
                    .chain(inner)
                    .find_map(|x| (!x[k].is_null()).then(|| x[k].clone()))
            };
            let stretch = match want.slot {
                Slot::Insight2 => Some("daily"),
                Slot::ToneWork => Some("work"),
                _ => None,
            };
            if let (Some(k), Some(e)) = (stretch, of("enough").and_then(|e| e.as_bool())) {
                s.verdict.insert(k.into(), e);
            }
            if want.slot == Slot::ToneWork
                && let Some(job) =
                    of("licensed").and_then(|l| words::licensed(&json!({ "licensed": l })))
            {
                s.licensed = Some(job);
                s.look_for_pro(p);
            }
            s.ahead.retain(|a| (a.slot, a.nth) != (want.slot, want.nth));
            s.ahead.push(super::Ahead {
                slot: want.slot,
                nth: want.nth,
                on: want.on,
                made,
            });
            if s.waiting {
                s.go_on(p);
            }
            true
        }
        Task::Reroll(id) => {
            let Some(at) = s.items.iter().position(|i| i.id == *id) else {
                return false;
            };
            let want = Want {
                slot: s.items[at].slot,
                nth: 0,
                on: None,
            };
            let mut told = told(s, &want);
            told.batch = s.items[at].batch + 1;
            let Some(q) = words::question(want.slot, v, s, &told) else {
                return false;
            };
            other_set(s, at, q);
            true
        }
        Task::Page(key) => {
            if *key != s.key(p) {
                return false;
            }
            let page = words::read_page(v, s);
            let mut said = page.said;
            // Too thin to stand on: what each answer says of them fills it up, or, where the model
            // put many answers into one sentence, stands there instead.
            let holds = |said: &[words::Said]| {
                let (mut s, mut p) = (s.clone(), p.clone());
                s.write_page(said.to_vec(), &mut p);
                p.enough()
            };
            if !holds(&said) {
                let have: Vec<String> = said
                    .iter()
                    .filter(|l| l.section != "voice")
                    .flat_map(|l| l.from.clone())
                    .collect();
                let voice = said.iter().any(|l| l.section == "voice");
                let view = said.iter().any(|l| l.view);
                said.extend(s.plain_lines().into_iter().filter(|l| {
                    if l.section == "voice" {
                        !voice
                    } else {
                        !l.from.iter().any(|f| have.contains(f)) || (l.view && !view)
                    }
                }));
                if !holds(&said) {
                    said = s.plain_lines();
                }
            }
            s.write_page(said, p);
            if !page.phrases.is_empty() {
                p.voice.phrases = page.phrases;
            }
            for (label, close) in page.topics {
                let known = p.topics.iter().any(|t| t.label == label);
                if !known && p.topics.len() < 10 {
                    p.add_topic(&label, close);
                }
            }
            if p.pro.job.is_none() && p.work == Some(true) && page.licensed.is_some() {
                s.licensed = page.licensed;
                s.look_for_pro(p);
            }
            s.plain_page = false;
            true
        }
        Task::Names => {
            let v: Vec<String> = v["names"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|n| n.trim().to_lowercase())
                .filter(|n| name_rule(n) == "available")
                .take(8)
                .collect();
            if v.is_empty() {
                return false;
            }
            s.ideas = v;
            s.ideas_at = true;
            true
        }
    }
}

fn other_set(s: &mut Setup, at: usize, q: super::Question) {
    let i = &mut s.items[at];
    // What they picked is of the set before: kept for when they leave without picking again.
    if i.given.is_some() && i.old.is_none() {
        i.old = Some(Box::new(super::Old {
            q: i.q.clone(),
            given: i.given.clone(),
            batch: i.batch,
        }));
    }
    i.again = false;
    i.batch += 1;
    i.q.options = q.options;
    i.q.key = q.key;
    i.given = None;
}

/// On without the model: a question of [`bank`], the page as the answers say it.
async fn without<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    t: &Task,
    trouble: Option<Trouble>,
    now: i64,
) {
    let n = node.lock().await;
    let db = n.db();
    let mut p = Profile::load(db);
    let Some(mut s) = Setup::load(db) else { return };
    if trouble.is_some() {
        s.trouble = trouble;
    }
    match t {
        Task::Ask { want, .. } => {
            if !s.waiting || s.next(&p) != super::Next::Ask(want.slot, want.nth) {
                return;
            }
            let q = bank::question(want.slot, &told(&s, want));
            s.take(want.slot, want.nth, q);
        }
        Task::Reroll(id) => {
            let Some(at) = s.items.iter().position(|i| i.id == *id) else {
                return;
            };
            let want = Want {
                slot: s.items[at].slot,
                nth: 0,
                on: None,
            };
            let mut told = told(&s, &want);
            told.batch = s.items[at].batch + 1;
            let q = bank::question(want.slot, &told);
            other_set(&mut s, at, q);
        }
        Task::Page(_) => {
            let said = s.plain_lines();
            s.write_page(said, &mut p);
            s.plain_page = true;
        }
        Task::Names => {
            s.ideas = plain_names(&own_name(db));
            s.ideas_at = true;
        }
    }
    if keep(db, &s, &p, now)["ok"] != true {
        eprintln!("clone: the interview could not be kept");
    }
}

/// Names without the model: from the letters of the person's own, never from their email (who has
/// the address would have half of that).
fn plain_names(owner: &str) -> Vec<String> {
    let base: String = owner
        .to_lowercase()
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(16)
        .collect();
    let base = if base.len() < 2 { "hello".into() } else { base };
    let dice = pocketpane_crypto::people::new_id("n").unwrap_or_default();
    let n: String = dice
        .chars()
        .filter_map(|c| c.to_digit(16))
        .map(|d| char::from_digit(d % 10, 10).unwrap_or('7'))
        .collect();
    let part = |a: usize, b: usize| n.get(a..b).unwrap_or("2048").to_string();
    [
        base.clone(),
        format!("{base}{}", part(0, 4)),
        format!("{base}.{}", part(4, 8)),
        format!("{base}-{}", part(8, 12)),
        format!("{base}_{}", part(12, 16)),
    ]
    .into_iter()
    .filter(|n| name_rule(n) == "available")
    .collect()
}

/// Only the ones nobody has: the first filled in, three more to tap.
async fn free_names<A: Api, P: Phones, C: Api>(node: &Mutex<Node<A, P>>, api: &C) {
    let Some(ideas) = Setup::load(node.lock().await.db()).map(|s| s.ideas) else {
        return;
    };
    let mut free = vec![];
    for name in &ideas {
        if free.len() == 4 {
            break;
        }
        let r = check(api, name).await;
        if r["result"] == "available" {
            free.push(name.clone());
        } else if r["ok"] != true {
            // Not to be asked: looked at when they tap "Use this one".
            break;
        }
    }
    let n = node.lock().await;
    if let Some(mut s) = Setup::load(n.db()) {
        s.ideas = free;
        if let Err(e) = s.save(n.db()) {
            eprintln!("clone: {e}");
        }
    }
}

/// Whether it stands in for me now (tests, the page's own check).
pub fn there(db: &PeopleDb) -> bool {
    db.kv(AWAKE) == Some(json!(true)) && db.kv(ONLINE) == Some(json!(true))
}
