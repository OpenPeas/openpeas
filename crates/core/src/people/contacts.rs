//! My contacts as the server keeps them, for the person at this computer (mac-contacts 2026-12-14,
//! batch 1): who they are (`GET /v1/contacts`), who asks to be one (`…/requests`), whom I blocked
//! (`GET /v1/blocks`), my own code (`GET /v1/contacts/code`). Each list kept whole in the ledger as
//! last fetched (`people_lists`), so the page shows without a network; their pictures opened here
//! and kept as files beside the ledger (only I can read them), gone with them.
//!
//! Fetched when contacts start, on the server's `contacts` doorbell, after something I did here
//! that changes them, and every [`EVERY_MS`] otherwise. A new contact is said hello to from here
//! too when none of my devices did ([`HELLO_AFTER_MS`]): with only this computer on, they would
//! never read my name.

use super::db::PeopleDb;
use super::node::{Api, Node, Phones, Status};
use base64::Engine as _;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use tokio::sync::Mutex;

/// The lists looked at again this often without a doorbell.
pub const EVERY_MS: i64 = 5 * 60_000;
/// A contact none of my devices said hello to this long after they showed: this computer does.
pub const HELLO_AFTER_MS: i64 = 2 * 60_000;
/// Pictures opened at once at most (the rest next time).
const FACES_AT_ONCE: usize = 20;

static DIR: OnceLock<PathBuf> = OnceLock::new();
static ONLINE: AtomicBool = AtomicBool::new(true);
static TERMS: AtomicBool = AtomicBool::new(false);
static ASKED_MS: AtomicI64 = AtomicI64::new(i64::MIN);

/// Where the pictures are kept (`{data}/people`), set once when contacts start.
pub fn set_dir(dir: &Path) {
    let _ = DIR.set(dir.to_path_buf());
}

/// Where this computer keeps contacts' files and pictures; none before contacts start.
pub fn dir() -> Option<&'static Path> {
    DIR.get().map(PathBuf::as_path)
}

/// Whether the server answered the last time it was asked.
pub fn online() -> bool {
    ONLINE.load(Ordering::SeqCst)
}

/// The server said a newer user agreement waits to be agreed to (428 `terms_required`).
pub fn terms_needed() -> bool {
    TERMS.load(Ordering::SeqCst)
}

/// What the last answer said of the network and the agreement.
pub fn note_answer(status: Option<u16>) {
    let before = (online(), terms_needed());
    match status {
        None => ONLINE.store(false, Ordering::SeqCst),
        Some(428) => {
            ONLINE.store(true, Ordering::SeqCst);
            TERMS.store(true, Ordering::SeqCst);
        }
        Some(_) => ONLINE.store(true, Ordering::SeqCst),
    }
    if before != (online(), terms_needed()) {
        super::desk::stir();
    }
}

/// Agreed: nothing waits on it any more.
pub fn terms_agreed() {
    TERMS.store(false, Ordering::SeqCst);
    super::desk::stir();
}

static HOLD: AtomicBool = AtomicBool::new(false);
/// 0: never reported; 1: reported false; 2: reported true.
static HOLD_SENT: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// Whether my phone is to hold its pushes while I am here (`hold_push` of the presence):
/// the switch "No phone pushes while I am at the computer" on, the keyboard or mouse used in the
/// last 3 minutes, not locked, the Mac's window open, its notifications allowed and on. Worked out
/// where all of that is known ([`crate::ui`]), kept here for the presence.
pub fn set_hold(on: bool) {
    HOLD.store(on, Ordering::SeqCst);
}

/// What [`set_hold`] last said.
pub fn hold() -> bool {
    HOLD.load(Ordering::SeqCst)
}

/// What the server was last told; none before the first presence.
pub fn hold_reported() -> Option<bool> {
    match HOLD_SENT.load(Ordering::SeqCst) {
        0 => None,
        1 => Some(false),
        _ => Some(true),
    }
}

static PRESENCE_PLAIN: AtomicBool = AtomicBool::new(false);

/// The server refused `hold_push` (from before 2026-12-14): the presence goes as `{}`.
pub fn presence_plain() -> bool {
    PRESENCE_PLAIN.load(Ordering::SeqCst)
}

/// Said so.
pub fn set_presence_plain() {
    PRESENCE_PLAIN.store(true, Ordering::SeqCst);
}

/// The server was just told.
pub fn reported_hold(on: bool) {
    HOLD_SENT.store(if on { 2 } else { 1 }, Ordering::SeqCst);
}

/// Asked to look again soon (a doorbell, something done here).
pub fn again() {
    ASKED_MS.store(i64::MIN, Ordering::SeqCst);
}

/// Asked to look again at `at` (or sooner, if already asked to).
pub fn again_at(at: i64) {
    ASKED_MS.fetch_min(asked_for(at), Ordering::SeqCst);
}

/// What `ASKED_MS` holds for a look due at `at`.
fn asked_for(at: i64) -> i64 {
    at.saturating_sub(EVERY_MS)
}

/// Whether it is time to look.
pub fn due(now: i64) -> bool {
    due_from(ASKED_MS.load(Ordering::SeqCst), now)
}

fn due_from(at: i64, now: i64) -> bool {
    at == i64::MIN || now - at >= EVERY_MS
}

fn face_path(name: &str) -> Option<PathBuf> {
    Some(dir()?.join("faces").join(format!("{name}.jpg")))
}

/// Writes a picture where only I can read it; its path.
fn keep_face(name: &str, b64: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    if bytes.is_empty() || bytes.len() > 512 * 1024 {
        return None;
    }
    let p = face_path(name)?;
    let parent = p.parent()?;
    std::fs::create_dir_all(parent).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
    }
    let tmp = p.with_extension("part");
    std::fs::write(&tmp, &bytes).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &p).ok()?;
    Some(p.to_string_lossy().into_owned())
}

/// A picture kept for someone goes (removed, blocked, signed out).
pub fn drop_face(name: &str) {
    if let Some(p) = face_path(name) {
        let _ = std::fs::remove_file(p);
    }
}

/// Every picture goes (signed out, the last phone removed).
pub fn drop_all() {
    if let Some(d) = dir() {
        let _ = std::fs::remove_dir_all(d.join("faces"));
    }
}

async fn get<C: Api>(api: &C, path: &str) -> Result<Option<Value>, ()> {
    match api.call("GET", path, None).await {
        Ok(r) => {
            note_answer(Some(r.status));
            Ok((200..300).contains(&r.status).then_some(r.body))
        }
        Err(_) => {
            note_answer(None);
            Err(())
        }
    }
}

/// Fetches the lists and keeps them; true when anything shown changed.
pub async fn refresh<A: Api, P: Phones, C: Api>(
    node: &Mutex<Node<A, P>>,
    api: &C,
    now: i64,
) -> bool {
    {
        let n = node.lock().await;
        if n.status() != Status::Ready || n.me().is_none() {
            return false;
        }
    }
    ASKED_MS.store(now, Ordering::SeqCst);
    let Ok(contacts) = get(api, "/v1/contacts").await else {
        return false;
    };
    let requests = get(api, "/v1/contacts/requests").await.ok().flatten();
    let blocks = get(api, "/v1/blocks").await.ok().flatten();
    let code = get(api, "/v1/contacts/code").await.ok().flatten();
    let mut moved = false;
    let want_faces: Vec<(String, [u8; 32], i64)>;
    {
        let n = node.lock().await;
        let db = n.db();
        if let Some(c) = &contacts {
            let items = c["items"].clone();
            if let Err(e) = crate::ask_take::take_contacts(db, &items, now) {
                eprintln!("people: the contacts not kept: {e}");
            }
            moved |= db.set_list("contacts", &items, now).unwrap_or(false);
        }
        if let Some(r) = &requests {
            let items: Vec<Value> = r["items"]
                .as_array()
                .into_iter()
                .flatten()
                .map(with_face)
                .collect();
            moved |= db.set_list("requests", &json!(items), now).unwrap_or(false);
        }
        if let Some(b) = &blocks {
            moved |= db.set_list("blocks", &b["items"], now).unwrap_or(false);
        }
        if let Some(c) = &code {
            moved |= db.set_list("code", &c["code"], now).unwrap_or(false);
        }
        want_faces = faces_due(db, now);
    }
    // Their pictures, without holding the node: opened with the profile key they sent.
    for (account, key, version) in want_faces.into_iter().take(FACES_AT_ONCE) {
        let path = format!("/v1/profile/sealed/{account}");
        let Ok(Some(b)) = get(api, &path).await else {
            continue;
        };
        let (Some(v), Some(ct)) = (b["version"].as_i64(), b["ciphertext"].as_str()) else {
            continue;
        };
        let Some(p) = pocketpane_crypto::people::open_profile(&key, &account, v, ct) else {
            continue;
        };
        let file = p["avatar_jpeg_b64"]
            .as_str()
            .and_then(|f| keep_face(&account, f));
        if file.is_none() {
            drop_face(&account);
        }
        let n = node.lock().await;
        let r = n.db().update_contact(&account, now, |m| {
            m.insert(
                "face".into(),
                json!({ "version": version.max(v), "path": file, "at": now }),
            );
            if let Some(name) = p["name"].as_str() {
                m.insert("profile".into(), json!({ "name": name, "version": v }));
            }
        });
        moved |= r.is_ok();
    }
    // A hello from here to whom none of my devices said one.
    {
        let mut n = node.lock().await;
        for to in hellos_due(n.db(), now) {
            let lang = crate::clone::words::owner_known(n.db()).map(|l| l.tag());
            match n.hello(&to, lang, now) {
                Ok(_) => {
                    let _ = n.db().set_kv(&hello_key(&to), &json!(now));
                }
                Err(e) => eprintln!("people: no hello to a new contact: {e}"),
            }
        }
    }
    if moved {
        super::desk::stir();
    }
    moved
}

/// A request as kept: its picture opened into a file, not carried in the state.
fn with_face(r: &Value) -> Value {
    let mut x = r.clone();
    let id = r["request_id"].as_str().unwrap_or("");
    let face = r["card"]["avatar_jpeg_b64"]
        .as_str()
        .filter(|_| !id.is_empty())
        .and_then(|f| keep_face(&format!("req_{id}"), f));
    if let Some(c) = x["card"].as_object_mut() {
        c.remove("avatar_jpeg_b64");
    }
    if let Some(p) = face {
        x["face"] = json!(p);
    }
    x
}

/// Contacts whose picture is not here or not the server's newest: `(account, profile key,
/// version on the server)`.
fn faces_due(db: &PeopleDb, _now: i64) -> Vec<(String, [u8; 32], i64)> {
    let server = db.list("contacts").map(|(v, _)| v).unwrap_or(Value::Null);
    db.contacts()
        .into_iter()
        .filter_map(|(account, c)| {
            let it = server
                .as_array()?
                .iter()
                .find(|i| i["account_id"] == json!(account))?;
            let version = it["sealed_profile_version"].as_i64()?;
            let key = pocketpane_crypto::people::key32(c["profile_key"].as_str()?)?;
            (c["face"]["version"].as_i64() != Some(version)).then_some((account, key, version))
        })
        .collect()
}

fn hello_key(account: &str) -> String {
    format!("desk.hello|{account}")
}

fn seen_key(account: &str) -> String {
    format!("desk.seen|{account}")
}

/// Contacts on the server's list that no device of mine said hello to, seen here at least
/// [`HELLO_AFTER_MS`] ago (my phone, if it is on, says it first).
fn hellos_due(db: &PeopleDb, now: i64) -> Vec<String> {
    let Some((items, _)) = db.list("contacts") else {
        return vec![];
    };
    let said: std::collections::HashSet<String> = db.with_conn(|c| {
        c.prepare(
            "SELECT DISTINCT peer FROM people_messages WHERE dir = 'out' AND type = 'contact.hello'",
        )
        .and_then(|mut q| {
            q.query_map([], |r| r.get::<_, String>(0))
                .map(|r| r.flatten().collect())
        })
        .unwrap_or_default()
    });
    let mut due = vec![];
    for it in items.as_array().into_iter().flatten() {
        let Some(id) = it["account_id"].as_str() else {
            continue;
        };
        if said.contains(id) || db.kv(&hello_key(id)).is_some() {
            continue;
        }
        match db.kv(&seen_key(id)).and_then(|v| v.as_i64()) {
            None => {
                let _ = db.set_kv(&seen_key(id), &json!(now));
            }
            Some(at) if now - at >= HELLO_AFTER_MS => due.push(id.to_string()),
            Some(_) => {}
        }
    }
    due
}

/// Forgets what was kept to say hello to someone (removed, blocked: they come back new).
pub fn forget(db: &PeopleDb, account: &str) {
    db.with_conn(|c| {
        let _ = c.execute(
            "DELETE FROM people_kv WHERE key IN (?1, ?2)",
            rusqlite::params![hello_key(account), seen_key(account)],
        );
    });
    drop_face(account);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_doorbell_inside_thirty_seconds_is_looked_at_when_they_are_up() {
        let last = 1_000_000;
        // Fetched at `last`; rung again 10 seconds later: not yet, but at last + 30 s.
        let asked = last.min(asked_for(last + 30_000));
        assert!(!due_from(asked, last + 29_999));
        assert!(due_from(asked, last + 30_000));
        // Never rung: the five-minute look as before.
        assert!(!due_from(last, last + EVERY_MS - 1));
        assert!(due_from(last, last + EVERY_MS));
    }

    #[test]
    fn a_request_keeps_its_picture_out_of_the_list() {
        let r = json!({ "request_id": "r1", "from_account": "a",
            "card": { "name": "Wang", "avatar_jpeg_b64": "/9j/AAAA" } });
        let x = with_face(&r);
        assert!(x["card"].get("avatar_jpeg_b64").is_none());
        assert_eq!(x["card"]["name"], "Wang");
    }

    #[test]
    fn a_new_contact_is_said_hello_to_after_a_while_only_when_no_device_did() {
        let db = PeopleDb::memory().unwrap();
        db.set_list(
            "contacts",
            &json!([{ "account_id": "a" }, { "account_id": "b" }]),
            0,
        )
        .unwrap();
        assert!(hellos_due(&db, 0).is_empty());
        assert!(hellos_due(&db, HELLO_AFTER_MS - 1).is_empty());
        db.insert_message(&crate::people::db::Message {
            from_account: "me".into(),
            msg_id: "m1".into(),
            peer: "b".into(),
            dir: "out".into(),
            kind: "contact".into(),
            r#type: Some("contact.hello".into()),
            from_device: Some("phone".into()),
            server_ms: Some(1),
            sent_at: None,
            ask_id: None,
            by: None,
            status: "ok".into(),
            plain: None,
            seq: None,
            got_ms: 1,
        })
        .unwrap();
        assert_eq!(hellos_due(&db, HELLO_AFTER_MS), vec!["a".to_string()]);
    }

    #[test]
    fn answers_say_whether_online_and_whether_terms_wait() {
        note_answer(None);
        assert!(!online());
        note_answer(Some(200));
        assert!(online());
        note_answer(Some(428));
        assert!(terms_needed());
        terms_agreed();
        assert!(!terms_needed());
    }
}
