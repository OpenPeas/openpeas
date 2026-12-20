//! The two doors into the clone that are mine: the Mac's settings page (`ui.sock`, `clone.*`,
//! protocol-people 10.3) and my paired phone (`clone.set`, 10.1). Nobody who talks with the clone
//! comes through either. What another package is still to do answers `not_yet`, never a pretended
//! success.

use super::profile::{Profile, Quiz, Refused};
use super::talk::Extra;
use super::words;
use super::{
    ADDRESS, Env, HOME, MY_PROFILE, Say, UNSENT, Went, Words, build, build_quiz, build_shot, cards,
    changed_settings, home_here, learn, links, materials, memory, midnight, mine, owner, post_mine,
    post_web, put_kept, question_off, reach, say, talk, wake,
};
use crate::ask_take::{AUTO_REPLY, AWAKE, ONLINE};
use crate::people::db::PeopleDb;
use crate::people::node::{Api, Node, Phones};
use crate::quiet_ai::{Job, Purpose, Runner, Trouble, record};
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tokio::sync::Mutex;

// ---------------------------------------------------------------- the Mac

type Door = Box<dyn Fn(Value) -> Pin<Box<dyn Future<Output = Value> + Send>> + Send + Sync>;
static DOOR: OnceLock<Door> = OnceLock::new();

/// Opens the Mac's door (the desktop, once).
pub fn open_door<A, P, C>(node: &Arc<Mutex<Node<A, P>>>, api: C, env: &Arc<Env>)
where
    A: Api + 'static,
    P: Phones + 'static,
    C: Api + 'static,
{
    let (node, api, env) = (Arc::downgrade(node), Arc::new(api), env.clone());
    let _ = DOOR.set(Box::new(move |a| {
        let (node, api, env) = (node.clone(), api.clone(), env.clone());
        Box::pin(async move {
            match node.upgrade() {
                Some(n) => from_mac(&n, &*api, &env, &a).await,
                None => no("no_people"),
            }
        })
    }));
}

/// Whether an action is one of the clone's.
pub fn is_mine(kind: &str) -> bool {
    kind.starts_with("clone.") || kind.starts_with("profile.") || kind == "snapshot.done"
}

/// An action of the Mac's page.
pub async fn from_ui(a: &Value) -> Value {
    if a["type"] == "snapshot.done" {
        // Waited for where the page is made: the contacts have no part in it.
        let id = a["request_id"].as_str().unwrap_or("");
        return match build_shot::Shots::desk().done(id, a["jpeg_b64"].as_str()) {
            true => json!({ "ok": true }),
            false => no("gone"),
        };
    }
    match DOOR.get() {
        Some(d) => d(a.clone()).await,
        None => no("no_people"),
    }
}

fn no(error: &str) -> Value {
    json!({ "ok": false, "error": error })
}

fn refused(r: &Refused) -> Value {
    let mut v = json!({ "ok": false, "error": r.error, "field": r.field });
    if let Some(t) = &r.card_text {
        v["card_text"] = json!(t);
    }
    v
}

fn store<T>(r: Result<T, String>) -> Value {
    match r {
        Ok(_) => json!({ "ok": true }),
        Err(e) => {
            eprintln!("clone: {e}");
            no("store")
        }
    }
}

/// One `clone.*` action. `lang` on any of them: the language the Mac is in, kept for everything the
/// clone writes to its person.
pub async fn from_mac<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    if let Some(l) = a["lang"].as_str() {
        let n = node.lock().await;
        match words::mine_is(n.db(), l) {
            Ok(true) if Profile::load(n.db()).awake_ms.is_some() => changed_settings(n.db()),
            Ok(_) => {}
            Err(e) => eprintln!("clone: {e}"),
        }
    }
    let out = mac_does(node, api, env, a).await;
    words::told(words::mine(node.lock().await.db()), out)
}

async fn mac_does<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    a: &Value,
) -> Value {
    let now = (env.now)();
    let kind = a["type"].as_str().unwrap_or("");
    let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
    {
        let n = node.lock().await;
        if n.known_account().is_none() {
            return no("no_people");
        }
        // Everything but the switch and the picture is on the computer it lives on.
        let elsewhere = n
            .db()
            .kv(HOME)
            .is_some_and(|h| h.is_string() && h != json!(n.device_id()));
        if elsewhere
            && !["profile.avatar", "profile.set", "clone.online.set", "clone.setup.finish"].contains(&kind)
            && !kind.starts_with("clone.setup.")
            // What this one remembers from when it lived here is mine to delete here.
            && !kind.starts_with("clone.memory.")
        {
            return no("not_home");
        }
    }
    let out = match kind {
        "clone.settings.set" => settings(node, env, a, now).await,
        "clone.online.set" => {
            let Some(on) = a["online"].as_bool() else {
                return no("bad_request");
            };
            if node.lock().await.db().kv(AWAKE) != Some(json!(true)) {
                return no("not_awake");
            }
            // The server's is the one that counts (the phone, the web page read it there).
            match api
                .call("PUT", "/v1/clone/online", Some(json!({ "online": on })))
                .await
            {
                Ok(r) if r.status < 300 => {
                    store(super::set_online(node.lock().await.db(), on, None, now))
                }
                Ok(r) => {
                    eprintln!("clone: PUT /v1/clone/online answered {}", r.status);
                    // It answered, so it is there: what it has against it, not "No connection".
                    no(match (r.status, r.body["error"]["code"].as_str()) {
                        (409, Some("not_home" | "home_offline")) => "not_home",
                        (409, _) => "not_awake",
                        (429 | 500.., _) => "offline",
                        _ => "failed",
                    })
                }
                Err(_) => no("offline"),
            }
        }
        "clone.setup.finish" => finish(&mut *node.lock().await, now),
        "clone.quiz.toggle" => {
            let n = node.lock().await;
            let mut p = Profile::load(n.db());
            let Some(on) = a["on"].as_bool() else {
                return no("bad_request");
            };
            match p.quiz.iter_mut().find(|q| q.quiz_id == s("quiz_id")) {
                Some(q) => {
                    // Switched by hand: looked over.
                    (q.on, q.seen) = (on, true);
                    let r = store(p.save(n.db(), now));
                    quiz_changed(n.db());
                    r
                }
                None => no("gone"),
            }
        }
        // The list was shown: what they left on may be asked.
        "clone.quiz.seen" => {
            let n = node.lock().await;
            let mut p = Profile::load(n.db());
            // Named, each of them: one that came while the list was open was not looked at.
            let Some(ids) = a["quiz_ids"].as_array().filter(|v| !v.is_empty()) else {
                return no("bad_request");
            };
            let ids = ids.iter().filter_map(Value::as_str).map(String::from);
            build_quiz::seen(&mut p, &ids.collect::<Vec<_>>());
            let r = store(p.save(n.db(), now));
            quiz_changed(n.db());
            r
        }
        "clone.quiz.more" => match ready_to_write(node).await {
            Err(e) => e,
            Ok(()) => super::write(a.clone()).await.unwrap_or_else(failed),
        },
        "clone.pages.delete" => match build::delete(node, api, &s("page_id")).await {
            Ok(()) => json!({ "ok": true }),
            Err(e) => no(e),
        },
        "clone.pages.shot" => {
            use base64::Engine as _;
            let n = node.lock().await;
            match build::shot_of(n.db(), &s("page_id")) {
                Some(b) => json!({
                    "ok": true, "jpeg_b64": base64::engine::general_purpose::STANDARD.encode(b),
                }),
                None => no("gone"),
            }
        }
        "clone.quiz.add" => {
            let n = node.lock().await;
            let mut p = Profile::load(n.db());
            let text: String = s("text").trim().chars().take(200).collect();
            let options: Vec<String> = a["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|o| o.trim().chars().take(100).collect::<String>())
                .filter(|o| !o.is_empty())
                .collect();
            let answer = a["answer"].as_u64().map(|x| x as usize);
            let Some(answer) = answer
                .filter(|x| *x < options.len() && (2..=6).contains(&options.len()))
                .filter(|_| !text.is_empty() && p.quiz.len() < 200)
            else {
                return no("bad_request");
            };
            let quiz_id = p.new_id("qz");
            p.quiz.push(Quiz {
                quiz_id: quiz_id.clone(),
                text,
                options,
                answer,
                on: true,
                fact: String::new(),
                // Their own.
                seen: true,
            });
            let mut r = store(p.save(n.db(), now));
            if r["ok"] == true {
                r["quiz_id"] = json!(quiz_id);
                quiz_changed(n.db());
            }
            r
        }
        "clone.memory.delete_fact" => {
            let n = node.lock().await;
            match memory::delete_fact(n.db(), &s("visitor_ref"), &s("fact_id")) {
                Ok(false) => no("gone"),
                r => store(r),
            }
        }
        // "People it remembers" opened: who is muted may have changed on the phone.
        "clone.people.refresh" => match super::read_muted(node, api).await {
            Ok(()) => json!({ "ok": true }),
            Err(e) => no(e),
        },
        // "Don't notify when he reaches me" on the page of someone it remembers: a contact, not a web visitor.
        "clone.people.mute" => {
            let who = memory::all(node.lock().await.db())
                .into_iter()
                .find(|p| p.visitor_ref == s("visitor_ref"));
            match (who, a["muted"].as_bool()) {
                (Some(p), Some(on)) if !p.peer.starts_with("web:") => {
                    match super::mute(node, api, &p.peer, on).await {
                        Ok(()) => json!({ "ok": true }),
                        Err(e) => no(e),
                    }
                }
                (None, _) => no("gone"),
                _ => no("bad_request"),
            }
        }
        "clone.memory.forget_person" | "clone.memory.forget_all" => {
            let mut n = node.lock().await;
            let who: Vec<_> = memory::all(n.db())
                .into_iter()
                .filter(|p| kind.ends_with("forget_all") || p.visitor_ref == s("visitor_ref"))
                .collect();
            if who.is_empty() && !kind.ends_with("forget_all") {
                return no("gone");
            }
            for p in who {
                super::forgotten(&mut n, env, &p.peer, now, super::I_ASKED);
                if memory::of(n.db(), &p.peer).is_some() {
                    return no("store");
                }
            }
            json!({ "ok": true })
        }
        // Read from the server now: changed on the phone a minute ago, the Mac's page shows the new
        // name and picture when it opens, not at the next look in five (or thirty) minutes.
        "profile.avatar" => match super::own_profile(node, api).await {
            Some(p) => {
                super::note_own(&*node.lock().await, &p);
                // The loop shows it (it may be sleeping half an hour while the clone is not awake).
                super::wake();
                json!({ "ok": true, "jpeg_b64": p["avatar_jpeg_b64"].as_str() })
            }
            None => no("offline"),
        },
        "profile.set" => match super::set_own_profile(node, api, a, now).await {
            Ok(()) => {
                // Whoever opens my address sees the new one at once, not in a few minutes.
                super::interview::run::public(node, api).await;
                json!({ "ok": true })
            }
            Err(e) => no(e),
        },
        "clone.materials.topics" => {
            let n = node.lock().await;
            let mut p = Profile::load(n.db());
            let ids: Option<Vec<String>> = a["topics"].as_array().map(|v| {
                v.iter()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect()
            });
            let Some(ids) = ids.filter(|v| !v.is_empty() || !s("add").trim().is_empty()) else {
                return no("bad_request");
            };
            if p.say_topics(&s("path"), &ids, &s("add")) {
                store(p.save(n.db(), now))
            } else {
                no("gone")
            }
        }
        "clone.learned.delete" => {
            let n = node.lock().await;
            match learn::delete(n.db(), &s("learned_id")) {
                Ok(false) => no("gone"),
                r => store(r),
            }
        }
        // The AI writes it out: the loop has one.
        "clone.broadcast.preview" => match broadcast_asked(node, a).await {
            Err(e) => e,
            Ok(_) => super::write(a.clone()).await.unwrap_or_else(failed),
        },
        "clone.broadcast.send" => broadcast(node, env, a, now).await,
        _ => no("unknown_action"),
    };
    if out["ok"] == true && !["profile.avatar", "clone.pages.shot"].contains(&kind) {
        wake();
    }
    out
}

/// Whether there is a question to ask is something a visitor's page goes by (its button).
fn quiz_changed(db: &PeopleDb) {
    if Profile::load(db).awake_ms.is_some() {
        changed_settings(db);
    }
}

/// Something the AI is to write for the page, when it knows me at all.
async fn ready_to_write<A: Api, P: Phones>(node: &Mutex<Node<A, P>>) -> Result<(), Value> {
    let n = node.lock().await;
    if Profile::load(n.db()).enough() {
        Ok(())
    } else {
        Err(no("not_ready"))
    }
}

fn failed() -> Value {
    json!({ "ok": false, "error": "failed", "card_text": words::k("That didn’t work. Tap to try again.") })
}

// ---------------------------------------------------------------- a word to everyone who came

/// The longest word to everyone.
const MAX_TOLD: usize = 500;
/// What I want told, to whom, and who that is now.
async fn broadcast_asked<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    a: &Value,
) -> Result<(String, String, Vec<memory::Person>), Value> {
    let text = a["text"].as_str().unwrap_or("").trim().to_string();
    let to = match &a["to"] {
        Value::Null => "all",
        v => v.as_str().unwrap_or(""),
    };
    if text.is_empty() || text.chars().count() > MAX_TOLD || !["all", "app", "web"].contains(&to) {
        return Err(no("bad_request"));
    }
    if crate::outgoing::looks_secret(&text) || crate::outgoing::absolute(&text) {
        return Err(
            json!({ "ok": false, "error": "bad_request", "field": "text",
                           "card_text": words::k("This looks like it has a password or a path on your Mac. Change it and send again.") }),
        );
    }
    let n = node.lock().await;
    if n.db().kv(AWAKE) != Some(json!(true)) {
        return Err(no("not_awake"));
    }
    if !super::on(n.db(), n.device_id()) {
        return Err(no("offline"));
    }
    Ok((text, to.into(), reach::recipients(n.db(), to)))
}

/// `clone.broadcast.preview`: my word written out, and how many it goes to. Nothing is sent.
pub async fn preview<A: Api, P: Phones, R: Runner>(
    node: &Mutex<Node<A, P>>,
    ai: &R,
    env: &Env,
    a: &Value,
) -> Value {
    let (text, _, people) = match broadcast_asked(node, a).await {
        Ok(x) => x,
        Err(e) => return e,
    };
    let (job, who) = {
        let n = node.lock().await;
        let who = owner(n.db());
        let job = Job {
            purpose: Purpose::Words,
            system: reach::system(&who),
            prompt: format!("The owner's words: {}", crate::quiet_ai::escape(&text)),
            want_json: true,
            ask_id: None,
            peer: None,
        };
        (job, who)
    };
    let r = ai.run(job.clone()).await;
    let spent = match &r {
        Ok(x) => &x.spent,
        Err(f) => &f.spent,
    };
    for c in record(node.lock().await.db(), &job, spent, (env.now)()) {
        (env.on_run)(c);
    }
    let said = match r {
        Ok(x) => x
            .json
            .as_ref()
            .and_then(|v| v["text"].as_str())
            .map(|t| {
                let t = reach::by_name(t.trim(), &who);
                t.chars().take(MAX_TOLD).collect::<String>()
            })
            .filter(|t| !t.is_empty()),
        Err(f) => match f.trouble {
            Trouble::Quota { .. } => {
                return json!({ "ok": false, "error": "quota", "card_text": words::k("Your Claude limit is used up. Try again once it resets.") });
            }
            _ => None,
        },
    };
    match said {
        Some(t) => json!({ "ok": true, "rewritten": t, "recipients": people.len() }),
        None => failed(),
    }
}

/// `clone.broadcast.send`: the word as I sent it, to each of them once ([`reach::begin`]: who it is
/// for is written down first, [`super::tell_everyone`] goes through them).
async fn broadcast<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    env: &Env,
    a: &Value,
    now: i64,
) -> Value {
    let (text, to, _) = match broadcast_asked(node, a).await {
        Ok(x) => x,
        Err(e) => return e,
    };
    let n = node.lock().await;
    let fresh = !reach::told_before(n.db(), &text, &to, now);
    let many = match reach::begin(n.db(), &text, &to, now) {
        Ok(0) => {
            return json!({ "ok": false, "error": "nobody", "card_text": words::k("Nobody can receive this yet") });
        }
        Ok(many) => many,
        Err(e) => return store::<()>(Err(e)),
    };
    if fresh {
        let short: String = text.chars().take(40).collect();
        (env.log)(
            &words::line(
                words::mine(n.db()),
                words::k("Sent an update to everyone who came by ({n}): {text}"),
                &[("n", &many.to_string()), ("text", &short)],
            ),
            "",
            "",
        );
    }
    json!({ "ok": true, "recipients": many })
}

/// `clone.settings.set`: everything named, or nothing.
async fn settings<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    env: &Env,
    a: &Value,
    now: i64,
) -> Value {
    // The files are read without holding the contacts up.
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
        let r = tokio::task::spawn_blocking(move || materials::take(old, &list, &projects, &pages))
            .await;
        match r {
            Ok(Ok(x)) => Some(x),
            Ok(Err(r)) => return refused(&r),
            Err(_) => return no("store"),
        }
    };
    let n = node.lock().await;
    let mut p = Profile::load(n.db());
    if let Err(r) = p.set(words::mine(n.db()), a) {
        return refused(&r);
    }
    if let Some((mut list, rows)) = files {
        materials::carry(&mut list, &p.materials, p.awake_ms.is_some());
        p.materials = list;
        if let Err(e) = materials::keep(n.db(), &rows) {
            return store::<()>(Err(e));
        }
    }
    let mut r = store(p.save(n.db(), now));
    if r["ok"] == true && p.awake_ms.is_some() {
        changed_settings(n.db());
    }
    if r["ok"] == true && !a["materials"].is_null() {
        // As kept: the page goes by it until the state has it.
        r["materials"] = materials::view(n.db(), words::mine(n.db()), &p.materials);
    }
    r
}

/// "Right, go on": from now on it stands in for me, on this computer, online. Not
/// before it knows enough.
fn finish<A: Api, P: Phones>(n: &mut Node<A, P>, now: i64) -> Value {
    let mut p = Profile::load(n.db());
    let here = json!(n.device_id());
    if p.awake_ms.is_some() && n.db().kv(HOME) == Some(here.clone()) {
        return json!({ "ok": true });
    }
    // Stand in first, get to know them later: what the page in the background is still writing (the view, the
    // everyday, the work lines) does not keep it off the stage; what it cannot say yet it passes on to me.
    if p.lacks().contains(&"voice") {
        return no("not_ready");
    }
    p.awake_ms = Some(now);
    p.started_ms.get_or_insert(now);
    let db = n.db();
    store(
        p.save(db, now)
            .and_then(|()| db.set_kv(UNSENT, &json!("home")))
            .and_then(|()| db.set_kv(HOME, &here))
            .and_then(|()| db.set_kv(AWAKE, &json!(true)))
            .and_then(|()| super::set_online(db, true, Some(now), now)),
    )
}

/// The state's `profile` and `clone` (protocol-people 10.3).
pub fn view(db: &PeopleDb, device: &str, now: i64, tz_minutes: i32) -> (Value, Value) {
    let p = Profile::load(db);
    let who = owner(db);
    let mine = words::mine(db);
    let me = db.kv(MY_PROFILE).unwrap_or(Value::Null);
    let profile = json!({
        "name": me["name"].as_str().unwrap_or(""),
        "has_avatar": me["has_avatar"] == true,
        "rev": me["rev"].as_str().unwrap_or(""),
        "email": me["email"].as_str().unwrap_or(""),
        "editable": true,
    });
    let people: Vec<Value> = memory::all(db)
        .into_iter()
        .map(|x| {
            json!({
                "visitor_ref": x.visitor_ref,
                "name": x.name,
                "via": if x.peer.starts_with("web:") { "web" } else { "app" },
                // A contact's account, for "Go talk to {name}" on the Mac (a web visitor's stays hidden).
                "peer": (!x.peer.starts_with("web:")).then_some(x.peer.as_str()),
                "last_seen_at": pocketpane_ledger::iso(x.last_seen_ms.max(0) as u64),
                "facts": x.facts.len(),
                "muted": super::muted(db, &x.peer),
                "remembered": x.facts,
            })
        })
        .collect();
    let quiz: Vec<Value> = p
        .quiz
        .iter()
        .map(|q| {
            json!({
                "quiz_id": q.quiz_id, "text": q.text, "on": q.on, "options": q.options,
                "answer": q.answer, "fact": q.fact, "seen": q.seen,
                // The question is ours in every one of the six languages: the page says it in its own.
                "text_key": words::says(build_quiz::ASKS, &q.text).then_some("quiz.which"),
            })
        })
        .collect();
    let about: Vec<Value> = p
        .lines
        .iter()
        .map(|l| json!({ "section": l.section, "line_id": l.line_id, "text": l.text, "private": l.private }))
        .collect();
    let all = reach::recipients(db, "all");
    let web = all.iter().filter(|p| p.peer.starts_with("web:")).count();
    let learned: Vec<Value> = learn::all(db)
        .into_iter()
        .map(|l| json!({ "learned_id": l.learned_id, "question": l.question, "answer": l.answer }))
        .collect();
    let mut clone = json!({
        "awakened": db.kv(AWAKE) == Some(json!(true)),
        "online": db.kv(ONLINE) == Some(json!(true)),
        "address": db.kv(ADDRESS).and_then(|a| a.as_str().map(super::page_address)),
        "name": p.name,
        "today": { "msgs": talk::talked_since(db, None, midnight(now, tz_minutes)),
                   "builds": build::made_today(db, midnight(now, tz_minutes)) },
        "questions_waiting": questions_waiting(db),
        "people": people,
        "pages": build::view(db, now),
        // The server's switch (`on`, `off`, `screenshot_only`), only to be shown.
        "builds": db.kv(super::BUILD).unwrap_or_else(|| json!("off")),
        "quiz": quiz,
        "home_here": home_here(db, device),
        "setup": { "stage": p.stage(), "enough": p.enough() },
        "direct": db.kv(AUTO_REPLY) == Some(json!(true)),
        "about_me": about,
        "hide_gender": p.hide_gender,
        "hide_age": p.hide_age,
        "topics": p.topics,
        "no_go": p.no_go,
        "chitchat": p.chitchat,
        "pro": { "job": p.pro.job, "on": p.pro.on },
        "do": p.does,
        "pricing": p.pricing,
        "prices": p.prices,
        "rules": p.rules,
        "lang": mine.tag(),
        "materials": materials::view(db, mine, &p.materials),
        "skills": p.skills,
        "build_per_visitor": p.build_per_visitor,
        "build_daily_limit": p.build_daily_limit,
        "approval_required": p.approval_required,
        "visitor_daily_limit": p.visitor_daily_limit,
        "total_daily_limit": p.total_daily_limit,
        "can_help": p.can_help(mine, &who),
        "opening": p.opening(mine, &who),
        "learned": learned,
        "reach": { "all": all.len(), "app": all.len() - web, "web": web },
    });
    // Apart: one `json!` takes only so many.
    clone["one_liner"] = json!(p.one_liner);
    clone["one_liner_ideas"] = if p.one_liner.is_empty() {
        p.one_liner_ideas()
            .iter()
            .map(|l| json!({ "text": l.text, "key": l.key, "args": l.args }))
            .collect()
    } else {
        json!([])
    };
    clone["not_sent"] = json!(super::not_taken(db));
    clone["home_name"] = json!(super::home_name(db, device));
    (profile, clone)
}

fn questions_waiting(db: &PeopleDb) -> i64 {
    db.with_conn(|c| {
        c.query_row(
            "SELECT count(*) FROM clone_questions WHERE state = 'open'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0)
    })
}

/// `clone.state` for the phones; null when another computer is the one to say it.
pub fn phone_state(db: &PeopleDb, device: &str, clone: &Value) -> Value {
    let home = db.kv(HOME).and_then(|h| h.as_str().map(String::from));
    if home.as_deref().is_some_and(|h| h != device) {
        return Value::Null;
    }
    let mut v = json!({
        "type": "clone.state", "schema": 1, "device_id": device,
        "awakened": clone["awakened"], "online": clone["online"], "today": clone["today"],
        "questions_waiting": clone["questions_waiting"],
        "home_device_id": home.as_deref().unwrap_or(device),
    });
    for k in ["name", "address"] {
        if let Some(t) = clone[k].as_str().filter(|t| !t.is_empty()) {
            v[k] = json!(t);
        }
    }
    v
}

// ---------------------------------------------------------------- waiting for my nod

/// A sentence waiting.
#[derive(Debug, Clone, PartialEq)]
pub struct Pending {
    /// `pd_…`.
    pub pending_id: String,
    /// To whom.
    pub peer: String,
    /// The words.
    pub text: String,
    /// The files they are from.
    pub sources: Vec<String>,
    /// `policy`, `follow_up`, `time`, `quote`, `build`.
    pub reason: String,
    /// The sentence it answers.
    pub reply_to: Option<String>,
    /// When it was written.
    pub at_ms: i64,
    /// The card, the files to give.
    pub extra: Extra,
}

impl Pending {
    /// The conversation went past it: it does not fit any more, whatever it is ("No longer meeting" after a
    /// time they asked for). They or I said something since.
    pub fn over(&self, db: &PeopleDb) -> bool {
        // One more thing to make is wanted however the talk goes on.
        self.reason != "build"
            && talk::moved_on(db, &self.peer, self.reply_to.as_deref(), self.at_ms)
    }
}

/// Whose it is, in a plaintext for my devices: the contact, or the visitor's conversation.
pub(crate) fn to_whom(p: &mut Value, peer: &str) {
    match peer.strip_prefix("web:") {
        Some(t) => p["web_thread_id"] = json!(t),
        None => p["peer"] = json!(peer),
    }
}

/// What waits, for one person or everyone, oldest first.
pub fn open_pending(db: &PeopleDb, peer: Option<&str>) -> Vec<Pending> {
    db.with_conn(|c| {
        c.prepare(
            "SELECT pending_id, peer, text, sources, reason, reply_to, at_ms, extra FROM clone_pending
             WHERE state = 'open' AND (?1 IS NULL OR peer = ?1) ORDER BY at_ms, pending_id",
        )
        .and_then(|mut q| {
            q.query_map(params![peer], |r| {
                Ok(Pending {
                    pending_id: r.get(0)?,
                    peer: r.get(1)?,
                    text: r.get(2)?,
                    sources: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_default(),
                    reason: r.get(4)?,
                    reply_to: r.get(5)?,
                    at_ms: r.get(6)?,
                    extra: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default(),
                })
            })
            .map(|v| v.flatten().collect())
        })
        .unwrap_or_default()
    })
}

/// Takes a sentence off the list; an error when it is not there any more (tapped twice).
fn take_off(c: &rusqlite::Connection, pending_id: &str) -> Result<(), String> {
    match c.execute(
        "DELETE FROM clone_pending WHERE pending_id = ?1 AND state = 'open'",
        params![pending_id],
    ) {
        Ok(1) => Ok(()),
        Ok(_) => Err("not waiting any more".into()),
        Err(e) => Err(e.to_string()),
    }
}

/// Its card goes off my devices (`sent`, `dropped`); without the words.
fn card_off<A: Api, P: Phones>(n: &mut Node<A, P>, p: &Pending, done: &str, now: i64) {
    let mut v = json!({
        "type": "self.clone.pending", "pending_id": p.pending_id, "reason": p.reason, "done": done,
    });
    to_whom(&mut v, &p.peer);
    if p.reason == "follow_up" {
        let r = match done {
            "sent" => reach::sent(n.db(), &p.peer, now),
            _ => reach::dropped(n.db(), &p.peer),
        };
        if let Err(e) = r {
            eprintln!("clone: {e}");
        }
    }
    mine(n, v, "none", now);
}

/// Closes one (`dropped`) and takes its card off my devices.
pub(crate) fn close_pending<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    p: &Pending,
    done: &str,
    now: i64,
) -> bool {
    if let Err(e) = n.db().with_conn(|c| take_off(c, &p.pending_id)) {
        eprintln!("clone: {e}");
        return false;
    }
    card_off(n, p, done, now);
    true
}

// ---------------------------------------------------------------- the phone

/// What I said last about a sentence waiting for my nod, or a question: by which message. Told one
/// after the other before the first was done (my computer slept through both), only the last one
/// counts: "Don't send" tapped after "Send" keeps it here, words I changed go instead of the old ones.
static LATEST: StdMutex<BTreeMap<String, Vec<String>>> = StdMutex::new(BTreeMap::new());

/// What a `clone.set` is about, when a later one takes its place.
fn about(raw: &Value) -> Option<String> {
    [
        ("approve", "pending_id"),
        ("drop", "pending_id"),
        ("answer", "question_id"),
    ]
    .iter()
    .find_map(|(k, f)| raw[*k][*f].as_str().map(String::from))
}

/// A phone's `clone.set` came in; called before it waits for its turn. One that came before comes
/// again (asked again, sent twice on the way): its place stays.
pub fn heard(msg_id: &str, raw: &Value) {
    if let (Some(k), Ok(mut m)) = (about(raw), LATEST.lock()) {
        let all = m.entry(k).or_default();
        if !all.iter().any(|x| x == msg_id) {
            all.push(msg_id.into());
        }
    }
}

/// Whether I said something else about it since.
fn changed_my_mind(msg_id: &str, about: &str) -> bool {
    LATEST.lock().is_ok_and(|m| {
        m.get(about)
            .and_then(|all| all.last())
            .is_some_and(|last| last != msg_id)
    })
}

/// The results given before (kv): `{msg_id: {at, r}}`.
const GIVEN: &str = "clone_set_given";
const GIVEN_MS: i64 = 7 * 86_400_000;

/// [`phone_set`], once for each message: the phone asks again with the same one when it heard no
/// answer, and gets the answer it got then.
pub async fn phone_once<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    msg_id: &str,
    raw: &Value,
) -> Value {
    let given = |n: &Node<A, P>| n.db().kv(GIVEN).unwrap_or_else(|| json!({}));
    let before = given(&*node.lock().await)[msg_id]["r"].clone();
    if before.is_object() {
        return before;
    }
    let r = phone_set(node, api, env, msg_id, raw).await;
    if let (Some(k), Ok(mut m)) = (about(raw), LATEST.lock())
        && m.get(&k)
            .and_then(|all| all.last())
            .is_some_and(|last| last == msg_id)
    {
        m.remove(&k);
    }
    let now = (env.now)();
    let n = node.lock().await;
    let mut all = given(&n);
    if let Some(m) = all.as_object_mut() {
        m.retain(|_, x| now - x["at"].as_i64().unwrap_or(0) < GIVEN_MS);
        m.insert(msg_id.into(), json!({ "at": now, "r": r }));
    }
    if let Err(e) = n.db().set_kv(GIVEN, &all) {
        eprintln!("clone: an answer to a phone not kept: {e}");
    }
    r
}

/// A phone's `clone.set`; returns its `clone.set.result`.
pub async fn phone_set<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    env: &Env,
    msg_id: &str,
    raw: &Value,
) -> Value {
    let now = (env.now)();
    let mut more = Map::new();
    // A setting changed on the phone ("People who come need your OK to chat"): as the Mac changes it.
    let (outcome, card) = if let Some(on) = raw["settings"]["approval_required"].as_bool() {
        let here = {
            let n = node.lock().await;
            home_here(n.db(), n.device_id())
        };
        if !here {
            NOT_HERE
        } else if settings(node, env, &json!({ "approval_required": on }), now).await["ok"] == true
        {
            eprintln!("clone: approval_required set to {on} from the phone");
            ("done", None)
        } else {
            FAILED
        }
    } else {
        phone_does(node, api, msg_id, raw, now, &mut more).await
    };
    let mut o = Map::new();
    o.insert("type".into(), json!("clone.set.result"));
    o.insert("schema".into(), json!(1));
    o.insert("req_msg_id".into(), json!(msg_id));
    o.insert("outcome".into(), json!(outcome));
    if let Some(c) = card {
        let l = words::mine(node.lock().await.db());
        o.insert("card_text".into(), json!(words::plain(l, c)));
    }
    o.extend(more);
    let mut v = Value::Object(o);
    v["device_id"] = json!(node.lock().await.device_id());
    v["created_at"] = json!(pocketpane_ledger::iso(now.max(0) as u64));
    v
}

const NOT_HERE: (&str, Option<&str>) = ("refused", Some("Your clone is on another computer"));
const GONE: (&str, Option<&str>) = ("not_found", Some("This message is no longer here"));
const FAILED: (&str, Option<&str>) = ("failed", Some("That didn’t work. Tap to try again."));

const CHANGED: (&str, Option<&str>) = (
    "refused",
    Some("You changed your mind later, so that choice was used"),
);
const NO_CONTACT: (&str, Option<&str>) =
    ("refused", Some("They’re no longer one of your contacts"));

async fn phone_does<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    msg_id: &str,
    raw: &Value,
    now: i64,
    more: &mut Map<String, Value>,
) -> (&'static str, Option<&'static str>) {
    if about(raw).is_some_and(|k| changed_my_mind(msg_id, &k)) {
        return CHANGED;
    }
    let word = |k: &str, f: &str| raw[k][f].as_str().unwrap_or("").trim().to_string();
    {
        let n = node.lock().await;
        if !home_here(n.db(), n.device_id()) {
            return NOT_HERE;
        }
    }
    if raw["drop"].is_object() {
        let mut n = node.lock().await;
        let id = word("drop", "pending_id");
        let Some(p) = open_pending(n.db(), None)
            .into_iter()
            .find(|p| p.pending_id == id)
        else {
            return GONE;
        };
        super::been_there(n.db(), &p.peer);
        return if close_pending(&mut n, &p, "dropped", now) {
            if p.reason == "policy" {
                super::thinking(&mut n, &p.peer, p.reply_to.as_deref(), "owner", now);
            }
            ("done", None)
        } else {
            FAILED
        };
    }
    if raw["approve"].is_object() {
        return nod(
            node,
            api,
            msg_id,
            &word("approve", "pending_id"),
            &word("approve", "text"),
            now,
        )
        .await;
    }
    if raw["keep"].is_object() {
        return keep_answer(&mut *node.lock().await, &word("keep", "question_id"), now);
    }
    if raw["answers"].is_array() {
        return day_answers(&mut *node.lock().await, &raw["answers"], now);
    }
    if raw["answer"].is_object() {
        let (id, text) = (word("answer", "question_id"), word("answer", "text"));
        return answer(node, api, &id, &text, now, more).await;
    }
    // "Let the clone handle it" on what it passed to me, in the conversation: it goes on with it as if I
    // nodded; the next round answers them.
    if raw["go"].is_object() {
        let mut n = node.lock().await;
        let peer = word("go", "peer");
        if peer.is_empty() {
            return GONE;
        }
        let mut gos = n
            .db()
            .kv(talk::GO)
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        gos.insert(
            peer.clone(),
            json!({ "what": word("go", "what"), "at": now }),
        );
        if n.db().set_kv(talk::GO, &Value::Object(gos)).is_err() {
            return FAILED;
        }
        // Done on one device, gone on all of mine ("done anywhere counts as done").
        let id = word("go", "notice_id");
        if !id.is_empty() {
            let mut c = json!({
                "type": "self.notice", "notice_id": id, "kind": "clone_go",
                "title": "", "line": "", "buttons": [], "done": true,
            });
            match peer.strip_prefix("web:") {
                Some(t) => c["web_thread_id"] = json!(t),
                None => c["peer"] = json!(peer),
            }
            super::mine(&mut *n, c, "none", now);
        }
        eprintln!("clone: the owner said go on in {peer}");
        return ("done", None);
    }
    ("refused", Some(words::k("Can’t do that right now")))
}

/// "Send", "At this time", "Send this quote": the sentence as it is, or as I changed it (`words`).
async fn nod<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    msg_id: &str,
    id: &str,
    words: &str,
    now: i64,
) -> (&'static str, Option<&'static str>) {
    let find = |n: &Node<A, P>| {
        open_pending(n.db(), None)
            .into_iter()
            .find(|p| p.pending_id == id)
    };
    let (p, profile) = {
        let mut n = node.lock().await;
        let Some(p) = find(&n) else { return GONE };
        super::been_there(n.db(), &p.peer);
        if !crate::ask_take::is_contact(n.db(), &p.peer) {
            close_pending(&mut n, &p, "dropped", now);
            return NO_CONTACT;
        }
        // Anything said since, also what is still at the server: the sentence is of before.
        if let Err(e) = n.poll(now).await {
            eprintln!("clone: the mailbox before a nod: {e}");
            return FAILED;
        }
        if p.over(n.db()) {
            close_pending(&mut n, &p, "dropped", now);
            return (
                "refused",
                Some(words::k("The chat moved on, so this wasn’t sent")),
            );
        }
        if p.reason == "follow_up" && reach::too_soon(n.db(), &p.peer, now) {
            close_pending(&mut n, &p, "dropped", now);
            return (
                "refused",
                Some(words::k("You already followed up in the last few days")),
            );
        }
        (p, Profile::load(n.db()))
    };
    let web = p.peer.strip_prefix("web:");
    let mut extra = p.extra.clone();
    // "Let it do it": in line first, its card with the sentence that says so.
    let mut made = None;
    if let Some(want) = extra.build.take() {
        if find(&*node.lock().await).is_none() {
            return GONE;
        }
        if changed_my_mind(msg_id, id) {
            return CHANGED;
        }
        match build::nodded(node, api, &p.peer, &want, id, now).await {
            Ok(card) => {
                made = card["build_id"].as_str().map(String::from);
                extra.card = card;
            }
            Err(why) => return ("refused", Some(why)),
        }
    }
    let r = nod_sent(node, api, msg_id, &p, &profile, web, extra, words, now).await;
    match &made {
        Some(id) if r.0 != "done" => build::take_back(node.lock().await.db(), id),
        Some(id) => {
            build::let_begin(node.lock().await.db(), id);
            wake();
        }
        None => {}
    }
    r
}

#[allow(clippy::too_many_arguments)]
async fn nod_sent<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    msg_id: &str,
    p: &Pending,
    profile: &Profile,
    web: Option<&str>,
    mut extra: Extra,
    words: &str,
    now: i64,
) -> (&'static str, Option<&'static str>) {
    let there = |n: &Node<A, P>| {
        let mut open = open_pending(n.db(), Some(&p.peer)).into_iter();
        open.any(|x| x.pending_id == p.pending_id)
    };
    // Its files are read and put at the service now; nobody waits for that. What is there stays
    // there for the next tap.
    let put = put_kept(api, profile, web, &mut extra, now).await;
    if extra.up != p.extra.up {
        let n = node.lock().await;
        n.db().with_conn(|c| {
            let _ = c.execute(
                "UPDATE clone_pending SET extra = ?2 WHERE pending_id = ?1",
                params![p.pending_id, json!(extra).to_string()],
            );
        });
    }
    let files = match put {
        Ok(f) if f.never.is_empty() => f.files.into_iter().map(|x| x.1).collect(),
        Ok(f) => return never(node, p, f.never[0].1, now).await,
        Err(e) => {
            eprintln!("clone: a file before a nod: {e}");
            return FAILED;
        }
    };
    let mut s = Say {
        text: if words.is_empty() {
            p.text.clone()
        } else {
            words.chars().take(1_500).collect()
        },
        sources: p.sources.clone(),
        extra,
    };
    if s.extra.card["kind"] == "quote" {
        // Seven days from when it goes.
        let until = (now + cards::QUOTE_MS).max(0) as u64;
        s.extra.card["valid_until"] = json!(pocketpane_ledger::iso(until));
    }
    // The mailbox and the files took a while: "Don't send" may have come in meanwhile.
    if changed_my_mind(msg_id, &p.pending_id) {
        return CHANGED;
    }
    if web.is_some() {
        if !words.is_empty() {
            s.extra.bare = false;
        }
        let b = json!({ "text": s.text, "sources": s.sources, "extra": s.extra, "nodded": true,
                        "client_id": p.pending_id });
        // Said as mine when the clone is offline: not of me as of someone else.
        let mine = {
            let n = node.lock().await;
            let l = words::theirs(n.db(), &p.peer);
            // The sentence about a time as it was drawn up, whatever time it is.
            let (as_its, as_mine) = (
                talk::time_ok(l, &owner(n.db()), "\u{1}"),
                talk::time_ok_mine(l, "\u{1}"),
            );
            let cut = |s: &str| -> (String, String) {
                s.split_once('\u{1}')
                    .map(|(a, b)| (a.into(), b.into()))
                    .unwrap_or_default()
            };
            let ((a, b), (c, d)) = (cut(&as_its), cut(&as_mine));
            match s.text.strip_prefix(&a).and_then(|t| t.strip_suffix(&b)) {
                Some(when) if p.reason == "time" => format!("{c}{when}{d}"),
                _ => s.text.clone(),
            }
        };
        match post_mine(api, &p.peer, &b, &mine, files).await {
            Went::Yes => {}
            Went::Never(e) => {
                eprintln!("clone: a nodded reply {e}");
                return never(
                    node,
                    p,
                    words::k("Not sent. They can no longer receive messages from you"),
                    now,
                )
                .await;
            }
            Went::Offline | Went::Later(_) => return FAILED,
        }
        let mut n = node.lock().await;
        super::keep_card(n.db(), &p.peer, &s.extra.card, now);
        if let Err(e) = n.db().with_conn(|c| take_off(c, &p.pending_id)) {
            eprintln!("clone: {e}");
        }
        card_off(&mut n, p, "sent", now);
        return ("done", None);
    }
    let mut n = node.lock().await;
    // Tapped twice while the file went up.
    if !there(&n) {
        return GONE;
    }
    let mut w = Words::of(&s);
    w.files = files;
    // Off the list and on its way, both or neither: what failed can be tapped again.
    let sent = say(&mut n, &p.peer, w, p.reply_to.as_deref(), now, &|c, _| {
        take_off(c, &p.pending_id)
    });
    match sent {
        Ok(_) => {
            super::keep_card(n.db(), &p.peer, &s.extra.card, now);
            card_off(&mut n, p, "sent", now);
            ("done", None)
        }
        Err(e) => {
            eprintln!("clone: a nodded reply not queued: {e}");
            FAILED
        }
    }
}

/// It will never go, however often I tap: its card goes, and I am told it did not.
async fn never<A: Api, P: Phones>(
    node: &Mutex<Node<A, P>>,
    p: &Pending,
    why: &'static str,
    now: i64,
) -> (&'static str, Option<&'static str>) {
    close_pending(&mut *node.lock().await, p, "dropped", now);
    ("refused", Some(why))
}

/// My answer to what the clone asked: told to whoever waits for it, as mine; nobody waits (the
/// day's card): kept for everyone at once. `more`: what "Answer all like this" would keep.
async fn answer<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    id: &str,
    text: &str,
    now: i64,
    more: &mut Map<String, Value>,
) -> (&'static str, Option<&'static str>) {
    if text.is_empty() {
        return ("refused", Some(words::k("There’s no answer yet")));
    }
    let (q, who, direct) = {
        let mut n = node.lock().await;
        let Some(q) = learn::question(n.db(), id).filter(|q| q.state == "open") else {
            return GONE;
        };
        if q.peer.is_empty() {
            return learned(&mut n, &q, text, now);
        }
        if !crate::ask_take::is_contact(n.db(), &q.peer) {
            return NO_CONTACT;
        }
        let l = words::theirs(n.db(), &q.peer);
        (q, (l, owner(n.db())), crate::ask_take::auto_reply(n.db()))
    };
    // My own words, told by the clone as mine: nodded already, whatever the switch says. Taken
    // offline since, or held by the switch: said as mine. The question's number is the message's:
    // tapped again, it is the same one.
    let told = words::t(
        who.0,
        words::k("{owner} says: {text}"),
        &[("owner", &who.1), ("text", text)],
    );
    if q.peer.starts_with("web:") {
        let b = json!({ "text": told, "client_id": id, "nodded": true });
        let went = if direct {
            post_mine(api, &q.peer, &b, text, vec![]).await
        } else {
            let b = json!({ "text": text, "client_id": id });
            post_web(api, &q.peer, &b, vec![], "owner").await
        };
        match went {
            Went::Yes => {}
            Went::Never(e) => {
                eprintln!("clone: an answer {e}");
                let mut n = node.lock().await;
                if let Err(e) = learn::close(n.db(), id, "closed", Some(text)) {
                    eprintln!("clone: {e}");
                }
                question_off(&mut n, &q, now);
                return (
                    "refused",
                    Some(words::k(
                        "Not sent. They can no longer receive messages from you",
                    )),
                );
            }
            Went::Offline | Went::Later(_) => return FAILED,
        }
        let n = node.lock().await;
        if let Err(e) = learn::close(n.db(), id, "answered", Some(text)) {
            eprintln!("clone: {e}");
        }
    } else {
        let mut n = node.lock().await;
        let w = Words {
            text: &told,
            ..Words::default()
        };
        let sent = say(&mut n, &q.peer, w, None, now, &|c, _| {
            c.execute(
                "UPDATE clone_questions SET state = 'answered', answer = ?2 WHERE question_id = ?1",
                params![id, text],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
        });
        if let Err(e) = sent {
            eprintln!("clone: an answer not queued: {e}");
            return FAILED;
        }
    }
    let mut n = node.lock().await;
    question_off(&mut n, &q, now);
    // "Answer everyone who asks later this way?": what it would be kept as, so that I see it.
    more.insert(
        "keep".into(),
        json!({ "question_id": id, "question": q.text }),
    );
    ("done", None)
}

/// Keeps an answer for everyone, and the question is done.
fn learned<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    q: &learn::Question,
    text: &str,
    now: i64,
) -> (&'static str, Option<&'static str>) {
    if let Err(card) = learn::keep(n.db(), &q.text, text, now) {
        return ("refused", Some(card));
    }
    if let Err(e) = learn::close(n.db(), &q.question_id, "answered", Some(text)) {
        eprintln!("clone: {e}");
    }
    if q.state == "open" {
        question_off(n, q, now);
    }
    ("done", None)
}

/// "Answer all like this" under an answer of mine.
fn keep_answer<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    id: &str,
    now: i64,
) -> (&'static str, Option<&'static str>) {
    let Some(q) = learn::question(n.db(), id) else {
        return GONE;
    };
    let Some(a) = q.answer.clone().filter(|_| q.state == "answered") else {
        return ("refused", Some(words::k("There’s no answer yet")));
    };
    learned(n, &q, &a, now)
}

/// The day's card answered: each of its questions that has an answer, all kept or none; one with
/// `skip` is put off ("Skip for now", [`learn::skip`]).
fn day_answers<A: Api, P: Phones>(
    n: &mut Node<A, P>,
    v: &Value,
    now: i64,
) -> (&'static str, Option<&'static str>) {
    let mut all = vec![];
    let mut skipped = vec![];
    for x in v.as_array().into_iter().flatten().take(10) {
        let text = x["text"].as_str().unwrap_or("").trim().to_string();
        let skip = x["skip"] == true;
        if text.is_empty() && !skip {
            continue;
        }
        let q = learn::question(n.db(), x["question_id"].as_str().unwrap_or(""))
            // Someone waiting gets their answer with `answer`, told to them.
            .filter(|q| q.state == "open" && q.peer.is_empty());
        let Some(q) = q else { return GONE };
        if skip {
            skipped.push(q);
            continue;
        }
        if crate::outgoing::looks_secret(&text) || crate::outgoing::absolute(&text) {
            return (
                "refused",
                Some(words::k(
                    "This looks like it has a password or a path on your Mac, so it wasn’t saved.",
                )),
            );
        }
        all.push((q, text));
    }
    if all.is_empty() && skipped.is_empty() {
        return ("refused", Some(words::k("There’s no answer yet")));
    }
    for (q, text) in all {
        let r = learned(n, &q, &text, now);
        if r.0 != "done" {
            return r;
        }
    }
    for q in skipped {
        if let Err(e) = learn::skip(n.db(), &q) {
            eprintln!("clone: {e}");
        }
        question_off(n, &q, now);
    }
    ("done", None)
}
