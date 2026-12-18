//! Who is in a window's "people" (crate::task_people): the changes and what they come to
//! (the fixture the phone tests too), my contacts' names, "@name ..." typed in a window. A fake
//! account service in this process; no window, no `claude`.

use pocketpane_core::ask::{self, TaskLink};
use pocketpane_core::ask_send::contact_ref;
use pocketpane_core::people::db::{Message, PeopleDb};
use pocketpane_core::people::keys::{MemorySecrets, SecretStore, Secrets};
use pocketpane_core::people::node::{Api, Node, Phones, Reply, Status};
use pocketpane_core::people_tool::Ctx;
use pocketpane_core::task_people::{self as tp, At, Roster, Scope, State};
use pocketpane_crypto::people::{b64, seal_profile};
use pocketpane_protocol::sync::ToPhone;
use serde_json::{Value, json};
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const ME: &str = "a_aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB: &str = "a_bbbbbbbbbbbbbbbbbbbbbbbb";
const CAROL: &str = "a_cccccccccccccccccccccccc";
const PC: &str = "d_c0c0c0c0c0c0c0c0c0c0c0c0";
const ASK: &str = "ask_fddbb3e1dfefc9f3ccf5dd21";
const ASK2: &str = "ask_0c9d8e7f6a5b4c3d2e1f0a9b";
const T0: i64 = 1_796_900_000_000;

// ---------------------------------------------------------------- stand-ins

#[derive(Default)]
struct Srv {
    list: Value,
    contacts: Vec<Value>,
    profiles: Vec<(String, i64, String)>,
    calls: Vec<String>,
    /// Not reachable.
    down: bool,
}

#[derive(Clone, Default)]
struct FakeApi(Arc<Mutex<Srv>>);

impl Api for FakeApi {
    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> impl Future<Output = Result<Reply, String>> + Send {
        let mut s = self.0.lock().unwrap();
        s.calls.push(format!("{method} {path}"));
        let b = body.unwrap_or(Value::Null);
        let ok = |status: u16, body: Value| {
            Ok(Reply {
                status,
                body,
                retry_after: None,
            })
        };
        let r = match (method, path) {
            _ if s.down => Err("offline".to_string()),
            ("GET", "/v1/server-config") => ok(200, json!({ "api_version": 10 })),
            ("GET", "/v1/me/profile") => ok(200, json!({ "account": { "id": ME } })),
            ("GET", p) if p.starts_with("/v1/people/device-list/") => {
                ok(200, json!({ "device_list": s.list, "pending_devices": [] }))
            }
            ("PUT", "/v1/people/device-list") => {
                s.list = b;
                ok(200, json!({ "ok": true }))
            }
            ("GET", "/v1/contacts") => ok(200, json!({ "items": s.contacts })),
            ("GET", p) if p.starts_with("/v1/profile/sealed/") => {
                let who = &p["/v1/profile/sealed/".len()..];
                match s.profiles.iter().find(|(a, ..)| a == who) {
                    Some((_, v, c)) => ok(200, json!({ "version": v, "ciphertext": c })),
                    None => ok(404, json!({})),
                }
            }
            _ => ok(200, json!({ "ok": true })),
        };
        async move { r }
    }
}

#[derive(Clone)]
struct NoPhones;
impl Phones for NoPhones {
    fn paired(&self) -> Vec<String> {
        vec![]
    }
    fn send(&self, _: &str, _: ToPhone) {}
}

/// The keychain: there after a restart.
#[derive(Clone, Default)]
struct Keys(Arc<MemorySecrets>);

impl SecretStore for Keys {
    fn load(&self) -> Result<Option<Secrets>, String> {
        self.0.load()
    }
    fn save(&self, s: &Secrets) -> Result<(), String> {
        self.0.save(s)
    }
    fn forget(&self) -> Result<(), String> {
        self.0.forget()
    }
}

type N = Node<FakeApi, NoPhones>;

async fn node(api: &FakeApi, db: PeopleDb) -> N {
    node_with(api, db, &Keys::default()).await
}

async fn node_with(api: &FakeApi, db: PeopleDb, keys: &Keys) -> N {
    let mut n = Node::new(
        api.clone(),
        NoPhones,
        db,
        Box::new(keys.clone()),
        PC,
        "Test Mac",
        "1.1.0",
    );
    // What the window is told comes in the language the Mac is in.
    pocketpane_core::clone::words::mine_is(n.db(), "en").unwrap();
    assert_eq!(n.bootstrap(T0).await, Status::Ready);
    n
}

fn person(db: &PeopleDb, who: &str, name: &str) {
    db.update_contact(who, T0, |c| {
        c.insert("profile".into(), json!({ "name": name, "version": 1 }));
    })
    .unwrap();
}

fn nth(n: u32) -> String {
    format!("m_{n:024x}")
}

/// A change as it came, in the ledger.
fn change(db: &PeopleDb, n: u32, p: Value) {
    let at = tp_at(&p);
    tp::record(db, &nth(n), &p, Some(at + 50), at).unwrap();
}

fn tp_at(p: &Value) -> i64 {
    pocketpane_ledger::parse_iso(p["created_at"].as_str().unwrap()).unwrap() as i64
}

fn add(db: &PeopleDb, n: u32, scope: Scope, key: &str, who: &str, at: i64) {
    change(db, n, tp::plain(db, scope, key, &[who], &[], at));
}

fn take_out(db: &PeopleDb, n: u32, scope: Scope, key: &str, who: &str, at: i64) {
    change(db, n, tp::plain(db, scope, key, &[], &[who], at));
}

fn ctx(task: &str) -> Ctx {
    Ctx {
        window: "w1".into(),
        task_id: Some(task.into()),
        project: Some("CouchShip".into()),
        project_dir: None,
    }
}

fn at(text: &str, id: &str, who: Option<&str>) -> At {
    At {
        window: "w1".into(),
        instance: "i1".into(),
        call_id: id.into(),
        text: text.into(),
        contact_ref: who.map(|w| contact_ref(ME, w)),
    }
}

/// A matter between me and Bob, in the ledger as the server took it.
fn matter(db: &PeopleDb, ask_id: &str, from: &str, server_ms: i64, n: u32) {
    let p = json!({
        "type": "ask.brief", "schema": 1, "created_at": "2026-12-10T14:14:07.120Z", "ask_id": ask_id,
        "by": "human", "role": "sender", "seen_event_id": null, "title": "Export button", "one_line": "o",
        "want": "w", "decider": "sender", "origin_said": "sort it out",
        "items": [ { "item_id": "it_1", "text": "can export", "level": "must" } ],
    });
    db.insert_message(&Message {
        from_account: from.into(),
        msg_id: nth(n),
        peer: BOB.into(),
        dir: if from == ME { "out" } else { "in" }.into(),
        kind: "ask".into(),
        r#type: Some("ask.brief".into()),
        from_device: Some(PC.into()),
        server_ms: Some(server_ms),
        sent_at: None,
        ask_id: Some(ask_id.into()),
        by: Some("human".into()),
        status: "ok".into(),
        plain: Some(p),
        seq: None,
        got_ms: server_ms,
    })
    .unwrap();
    ask::refold(db, ME, BOB, ask_id, server_ms).unwrap();
}

// ---------------------------------------------------------------- who is in a window

/// CC-182, CC-191, CC-202, CC-329, CC-334, CC-405: `window/people.json`, the same the phone is
/// tested with.
#[test]
fn the_shared_fixture() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/protocol/samples/people/window/people.json");
    let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let db = PeopleDb::memory().unwrap();
    let me = f["me"].as_str().unwrap();
    // Out of order, some twice: the same comes of it.
    let changes = f["changes"].as_array().unwrap();
    for c in changes.iter().rev().chain(changes.iter()) {
        let id = c["msg_id"].as_str().unwrap();
        tp::record(&db, id, &c["body"], c["server_ms"].as_i64(), 0).unwrap();
    }
    for m in f["messages"].as_array().unwrap() {
        let from = m["from_account"].as_str().unwrap();
        let mut plain = m["body"].clone();
        if from != me {
            // As the mailbox does before anything is kept (tests/people_node.rs).
            plain.as_object_mut().unwrap().remove("window");
        }
        db.insert_message(&Message {
            from_account: from.into(),
            msg_id: m["msg_id"].as_str().unwrap().into(),
            peer: m["peer"].as_str().unwrap().into(),
            dir: if from == me { "out" } else { "in" }.into(),
            kind: "chat".into(),
            r#type: Some("chat.say".into()),
            from_device: None,
            server_ms: m["server_ms"].as_i64(),
            sent_at: None,
            ask_id: None,
            by: Some("human".into()),
            status: "ok".into(),
            plain: Some(plain),
            seq: None,
            got_ms: 0,
        })
        .unwrap();
    }
    let project = |t: &str| {
        f["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["task_id"] == t)
            .and_then(|x| x["project"].as_str().map(String::from))
    };
    for want in f["expect"]["people"].as_array().unwrap() {
        let t = want["task_id"].as_str().unwrap();
        let when = want["at_ms"].as_i64();
        let mut got: Vec<(String, &str)> = tp::people(&db, t, project(t).as_deref(), when)
            .into_iter()
            .map(|(p, s)| (p, s.word()))
            .collect();
        got.sort();
        let mut exp: Vec<(String, &str)> = want["in"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| {
                let p = x["peer"].as_str().unwrap().to_string();
                (p, x["scope"].as_str().unwrap())
            })
            .collect();
        exp.sort();
        assert_eq!(got, exp, "{t} at {when:?}");
        for p in want["out"].as_array().unwrap() {
            let s = tp::state(&db, t, project(t).as_deref(), p.as_str().unwrap(), when);
            assert!(matches!(s, State::Out(_)), "{t} at {when:?}: {s:?}");
        }
    }
    let matter = |a: &str| {
        let l = f["links"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["ask_id"] == a)?;
        let k = if l["role"] == "sender" {
            "origin_task_id"
        } else {
            "task_id"
        };
        l[k].as_str().map(String::from)
    };
    for (id, want) in f["expect"]["window_of"].as_object().unwrap() {
        let m = db
            .message(me, id)
            .or_else(|| db.message(f["messages"][1]["from_account"].as_str().unwrap(), id))
            .unwrap();
        assert_eq!(
            tp::window_of(&db, me, &m, &project, &matter).as_deref(),
            want.as_str(),
            "{id}: {}",
            m.plain.unwrap()["text"]
        );
    }
}

/// "Remove from this window only" is one window's, "remove from the whole project" all of them; a tap on a device
/// whose clock is behind counts all the same; a broken message changes nothing.
#[test]
fn added_and_taken_out() {
    let db = PeopleDb::memory().unwrap();
    let p = Some("CouchShip");
    add(&db, 1, Scope::Project, "CouchShip", BOB, T0);
    assert_eq!(
        tp::state(&db, "t_1", p, BOB, None),
        State::In(Scope::Project)
    );
    assert!(tp::in_project(&db, "CouchShip", BOB));
    assert!(!tp::in_project(&db, "other", BOB) && !tp::in_project(&db, "", BOB));
    assert_eq!(
        tp::state(&db, "t_1", Some("other"), BOB, None),
        State::Never
    );
    // Tapped on a phone an hour behind: after what it had seen.
    take_out(&db, 2, Scope::Window, "t_1", BOB, T0 - 3_600_000);
    assert!(matches!(tp::state(&db, "t_1", p, BOB, None), State::Out(_)));
    assert!(tp::state(&db, "t_2", p, BOB, None).is_in());
    assert!(tp::in_project(&db, "CouchShip", BOB), "still the project's");
    // Back in that one window only; the question on taking out is the project's still.
    add(&db, 3, Scope::Window, "t_1", BOB, T0 + 10);
    assert_eq!(
        tp::state(&db, "t_1", p, BOB, None),
        State::In(Scope::Project)
    );
    take_out(&db, 4, Scope::Project, "CouchShip", BOB, T0 + 20);
    for t in ["t_1", "t_2", "t_later"] {
        assert!(!tp::state(&db, t, p, BOB, None).is_in(), "{t}");
    }
    assert!(!tp::in_project(&db, "CouchShip", BOB));
    add(&db, 5, Scope::Window, "t_1", BOB, T0 + 30);
    assert_eq!(
        tp::state(&db, "t_1", p, BOB, None),
        State::In(Scope::Window)
    );
    // Nothing it could mean; in both lists: taken out.
    for (n, bad) in [
        json!({ "scope": "task", "peers": [CAROL] }),
        json!({ "scope": "everything", "task_id": "t_1", "peers": [CAROL] }),
        json!({ "scope": "project", "project": "", "peers": [CAROL] }),
        json!({ "scope": "task", "task_id": "t_1", "peers": [CAROL], "removed": [CAROL] }),
    ]
    .iter()
    .enumerate()
    {
        tp::record(&db, &nth(90 + n as u32), bad, Some(T0), T0).unwrap();
        assert!(!tp::state(&db, "t_1", p, CAROL, None).is_in(), "{bad}");
    }
}

/// CC-345, CC-409: whom the computer adds by itself, once, and never against what I did.
#[test]
fn what_the_computer_adds_by_itself() {
    let db = PeopleDb::memory().unwrap();
    let p = Some("shop");
    // A matter became a task: its sender comes in; not twice, not when the project has them.
    let c = tp::with_sender(&db, "t_1", p, BOB, T0).unwrap();
    assert_eq!(
        (&c["scope"], &c["task_id"], &c["peers"]),
        (&json!("task"), &json!("t_1"), &json!([BOB]))
    );
    change(&db, 1, c);
    assert!(tp::with_sender(&db, "t_1", p, BOB, T0 + 5).is_none());
    take_out(&db, 2, Scope::Window, "t_1", BOB, T0 + 10);
    assert!(
        tp::with_sender(&db, "t_1", p, BOB, T0 + 20).is_none(),
        "I took them out"
    );
    // Out of the whole project before: a new task of theirs has them again.
    take_out(&db, 3, Scope::Project, "shop", BOB, T0 + 30);
    assert!(tp::with_sender(&db, "t_2", p, BOB, T0 + 40).is_some());
    add(&db, 4, Scope::Project, "shop", BOB, T0 + 50);
    assert!(tp::with_sender(&db, "t_3", p, BOB, T0 + 60).is_none());
    // I sent a draft from t_1: they come in as of then, unless in, or changed by me since.
    let db = PeopleDb::memory().unwrap();
    take_out(&db, 1, Scope::Window, "t_1", BOB, T0);
    let c = tp::after_sent(&db, "t_1", p, BOB, T0 + 100).unwrap();
    assert_eq!(tp_at(&c), T0 + 100);
    change(&db, 2, c);
    assert!(tp::after_sent(&db, "t_1", p, BOB, T0 + 100).is_none());
    take_out(&db, 3, Scope::Window, "t_1", BOB, T0 + 200);
    assert!(
        tp::after_sent(&db, "t_1", p, BOB, T0 + 100).is_none(),
        "taken out again after it was sent"
    );
}

// ---------------------------------------------------------------- names

struct PeopleDbOf<'a>(&'a tokio::sync::Mutex<N>);
impl PeopleDbOf<'_> {
    async fn with<R>(&self, f: impl FnOnce(&PeopleDb) -> R) -> R {
        f(self.0.lock().await.db())
    }
}

/// The names were never fetched before C4: everyone was "the other side" to this computer. Nobody to fetch:
/// nothing asked. My note over their name, the address's first part when there is neither; someone
/// I deleted is no contact, whatever windows they were in.
#[tokio::test]
async fn my_contacts_names() {
    let api = FakeApi::default();
    let node = tokio::sync::Mutex::new(node(&api, PeopleDb::memory().unwrap()).await);
    api.0.lock().unwrap().calls.clear();
    tp::refresh_names(&node, &api, T0).await;
    tp::refresh_names(&node, &api, T0 + 86_400_000).await;
    assert!(
        api.0.lock().unwrap().calls.is_empty(),
        "no contacts, no calls"
    );

    let key = [9u8; 32];
    for who in [BOB, CAROL] {
        node.lock()
            .await
            .db()
            .update_contact(who, T0, |c| {
                c.insert("profile_key".into(), json!(b64(&key)));
            })
            .unwrap();
    }
    {
        let mut s = api.0.lock().unwrap();
        let sealed = seal_profile(&key, BOB, 3, &json!({ "name": " Li   Qin " })).unwrap();
        s.profiles.push((BOB.into(), 3, sealed));
        s.contacts = vec![
            json!({ "account_id": BOB, "email": "li@example.com", "sealed_profile_version": 3 }),
            json!({ "account_id": CAROL, "email": "wang@example.com", "sealed_profile_version": 1 }),
        ];
    }
    tp::refresh_names(&node, &api, T0).await;
    assert_eq!(tp::name_of(node.lock().await.db(), BOB), "Li Qin");
    assert_eq!(tp::name_of(node.lock().await.db(), CAROL), "wang");
    assert_eq!(
        ask::peer_name(node.lock().await.db(), BOB).trim(),
        "Li   Qin",
        "the other modules see it too"
    );
    // Carol's name will not come: asked less and less, never every few seconds.
    api.0.lock().unwrap().calls.clear();
    for s in 1..=600 {
        tp::refresh_names(&node, &api, T0 + s * 5_000).await;
    }
    let asked = api.0.lock().unwrap().calls.len();
    assert!((2..=20).contains(&asked), "{asked} calls in 50 minutes");
    // A changed name; my note.
    {
        let mut s = api.0.lock().unwrap();
        s.profiles[0].1 = 4;
        s.profiles[0].2 = seal_profile(&key, BOB, 4, &json!({ "name": "Li Qinming" })).unwrap();
        s.contacts[0]["sealed_profile_version"] = json!(4);
    }
    tp::refresh_names(&node, &api, T0 + 100 * 60_000).await;
    assert_eq!(tp::name_of(node.lock().await.db(), BOB), "Li Qinming");
    node.lock()
        .await
        .db()
        .put_self_meta(
            &format!("self.contact.meta|{BOB}"),
            &json!({ "remark": "Old Li" }),
            T0,
        )
        .unwrap();
    assert_eq!(tp::name_of(node.lock().await.db(), BOB), "Old Li");
    person(node.lock().await.db(), CAROL, "wang.fang@example.com");
    assert_eq!(
        tp::name_of(node.lock().await.db(), CAROL),
        "wang.fang",
        "never an address"
    );
    // Deleted: in no window's list any more. Not reachable: what was known stays.
    add(node.lock().await.db(), 1, Scope::Window, "t_1", BOB, T0);
    assert_eq!(
        Roster::of(node.lock().await.db(), ME)
            .here("t_1", None)
            .list
            .len(),
        1
    );
    api.0.lock().unwrap().down = true;
    tp::refresh_names(&node, &api, T0 + 200 * 60_000).await;
    assert!(tp::is_contact(node.lock().await.db(), BOB));
    {
        let mut s = api.0.lock().unwrap();
        s.down = false;
        s.contacts.remove(0);
    }
    tp::refresh_names(&node, &api, T0 + 300 * 60_000).await;
    assert!(!tp::is_contact(node.lock().await.db(), BOB));
    // A contact again: their hello says so at once, not the list ten minutes on; one that was sent
    // before they were gone does not.
    let gone = T0 + 300 * 60_000;
    let db = PeopleDbOf(&node);
    db.with(|db| tp::contact_back(db, BOB, gone - 1, gone + 5).unwrap())
        .await;
    assert!(!db.with(|db| tp::is_contact(db, BOB)).await);
    db.with(|db| tp::contact_back(db, BOB, gone + 10, gone + 10).unwrap())
        .await;
    assert!(db.with(|db| tp::is_contact(db, BOB)).await);
    // The list asked for before that, answered after: older than the hello.
    db.with(tp::look_again).await;
    tp::refresh_names(&node, &api, gone + 10).await;
    assert!(db.with(|db| tp::is_contact(db, BOB)).await);
    assert_eq!(
        Roster::of(node.lock().await.db(), ME)
            .here("t_1", None)
            .list
            .len(),
        1
    );
}

/// The lock is let go before the network is used: the contacts' runtime is free while the server takes its time.
#[tokio::test]
async fn asking_for_names_holds_nobody_up() {
    struct Slow(Arc<tokio::sync::Notify>, Arc<tokio::sync::Notify>);
    impl Api for Slow {
        fn call(
            &self,
            _: &str,
            _: &str,
            _: Option<Value>,
        ) -> impl Future<Output = Result<Reply, String>> + Send {
            let (asked, go) = (self.0.clone(), self.1.clone());
            async move {
                asked.notify_one();
                go.notified().await;
                Err("offline".into())
            }
        }
    }
    let n = node(&FakeApi::default(), PeopleDb::memory().unwrap()).await;
    person(n.db(), BOB, "Li Qin");
    let n = Arc::new(tokio::sync::Mutex::new(n));
    let (asked, go) = (Arc::default(), Arc::<tokio::sync::Notify>::default());
    let slow = Slow(Arc::clone(&asked), go.clone());
    let n2 = n.clone();
    let t = tokio::spawn(async move { tp::refresh_names(&n2, &slow, T0).await });
    asked.notified().await;
    assert!(n.try_lock().is_ok(), "free while the server is asked");
    go.notify_one();
    t.await.unwrap();
}

// ---------------------------------------------------------------- "@name ..."

/// `window/at-lines.json`, the same the plugin is tested with: a blank, the end or a mark after the
/// name, `＠` too; never a file's name.
#[test]
fn whose_name_a_line_starts_with() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/protocol/samples/people/window/at-lines.json");
    let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let cases = f["cases"].as_array().unwrap();
    assert!(cases.len() > 30);
    for c in cases {
        let names = if c["names"].is_array() {
            &c["names"]
        } else {
            &f["names"]
        };
        let names: Vec<&str> = names
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let got = tp::at_line(c["line"].as_str().unwrap(), &names);
        let got = got.map(|(w, t)| (names[w[0]], t));
        let want = c["name"].as_str().map(|n| (n, c["text"].as_str().unwrap()));
        assert_eq!(got, want, "{}", c["line"]);
    }
    let twice = tp::at_line("@Li Qin x", &["Li Qin", "Li Qin"]).unwrap();
    assert_eq!(twice.0, vec![0, 1]);
}

/// CC-181, CC-201, CC-405: to the person, once however often it is asked, also after the core
/// started again; hung on the matter of this window entrusted last; the window only in what I keep.
#[tokio::test]
async fn said_to_a_person_once() {
    let dir = std::env::temp_dir().join(format!("pp-tp-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("core.sqlite");
    let api = FakeApi::default();
    let keys = Keys::default();
    let mut n = node_with(&api, PeopleDb::open(&file).unwrap(), &keys).await;
    person(n.db(), BOB, "Li Qin");
    add(n.db(), 1, Scope::Project, "CouchShip", BOB, T0);
    let a = at("@Li Qin change item 3 to keep 7 days", "at_1", Some(BOB));
    let id = tp::say_at(&mut n, &a, &ctx("t_1"), T0 + 1).unwrap();
    assert_eq!(tp::say_at(&mut n, &a, &ctx("t_1"), T0 + 2).unwrap(), id);
    drop(n);
    let mut n = node_with(&api, PeopleDb::open(&file).unwrap(), &keys).await;
    assert_eq!(tp::say_at(&mut n, &a, &ctx("t_1"), T0 + 3).unwrap(), id);
    let said = n.db().conversation(BOB);
    assert_eq!(
        (
            said.len(),
            n.db().outbox().iter().filter(|o| o.kind == "chat").count()
        ),
        (1, 1)
    );
    let p = said[0].plain.clone().unwrap();
    assert_eq!(
        (
            &p["type"],
            &p["by"],
            &p["text"],
            &p["context"],
            &p["window"]
        ),
        (
            &json!("chat.say"),
            &json!("human"),
            &json!("change item 3 to keep 7 days"),
            &json!({ "project_name": "CouchShip" }),
            &json!({ "task_id": "t_1" })
        )
    );
    assert_eq!(
        (said[0].dir.as_str(), said[0].from_account.as_str()),
        ("out", ME)
    );
    // The same press in another window, another press here: other sentences.
    let mut other = a.clone();
    other.window = "w2".into();
    assert_ne!(tp::say_at(&mut n, &other, &ctx("t_2"), T0 + 4).unwrap(), id);
    let again = at("@Li Qin change item 3 to keep 7 days", "at_2", None);
    assert_ne!(tp::say_at(&mut n, &again, &ctx("t_1"), T0 + 5).unwrap(), id);

    // Two matters from this window: the one entrusted last; another window's is not looked at.
    matter(n.db(), ASK, ME, T0 + 1000, 11);
    matter(n.db(), ASK2, ME, T0 + 2000, 12);
    let link = |t: &str| TaskLink {
        origin_task_id: Some(t.into()),
        ..TaskLink::default()
    };
    ask::set_task_link(n.db(), ASK, &link("t_1"), T0).unwrap();
    ask::set_task_link(n.db(), ASK2, &link("t_1"), T0).unwrap();
    assert_eq!(tp::matter_here(n.db(), "t_1", BOB).unwrap().ask_id, ASK2);
    assert!(tp::matter_here(n.db(), "t_2", BOB).is_none());
    assert!(tp::matter_here(n.db(), "t_1", CAROL).is_none());
    let id = tp::say_at(
        &mut n,
        &at("@Li Qin you there", "at_3", None),
        &ctx("t_1"),
        T0 + 3000,
    )
    .unwrap();
    let m = n.db().message(ME, &id).unwrap();
    assert_eq!(m.ask_id.as_deref(), Some(ASK2));
    assert_eq!(
        m.plain.unwrap()["context"],
        json!({ "ask_id": ASK2, "project_name": "CouchShip" })
    );
    // Theirs, at work in a task of mine: the window's own matter.
    let theirs = "ask_111111111111111111111111";
    matter(n.db(), theirs, BOB, T0 + 4000, 13);
    ask::set_task_link(
        n.db(),
        theirs,
        &TaskLink {
            task_id: Some("t_9".into()),
            ..TaskLink::default()
        },
        T0,
    )
    .unwrap();
    assert_eq!(tp::matter_here(n.db(), "t_9", BOB).unwrap().ask_id, theirs);
    let _ = std::fs::remove_dir_all(&dir);
}

/// What is not for anyone goes to Claude; what the plugin took for a person never does, whatever is
/// wrong with it.
#[tokio::test]
async fn not_said() {
    let api = FakeApi::default();
    let mut n = node(&api, PeopleDb::memory().unwrap()).await;
    person(n.db(), BOB, "Li Qin");
    person(n.db(), CAROL, "Wu Fei");
    add(n.db(), 1, Scope::Window, "t_1", BOB, T0);
    let mut no = |a: At, t: &str| tp::say_at(&mut n, &a, &ctx(t), T0).unwrap_err();
    let glued = "@李琴明天再说"; // zh-ok: a Chinese name glued to the text after it is not a mention
    for line in ["@Wu Fei you there", "@src/app.ts take a look", glued] {
        assert_eq!(
            no(at(line, "a1", None), "t_1"),
            json!({ "drop": false }),
            "{line}"
        );
    }
    assert_eq!(
        no(at("@Li Qin you there", "a2", None), "t_2"),
        json!({ "drop": false })
    );
    for (line, who, t, error) in [
        ("@Li Qin you there", BOB, "t_2", "not_in_window"),
        ("@Wu Fei you there", CAROL, "t_1", "not_in_window"),
        ("@Li Qin", BOB, "t_1", "empty"),
    ] {
        let v = no(at(line, "a3", Some(who)), t);
        assert_eq!(
            (&v["drop"], v["error"].as_str()),
            (&json!(true), Some(error)),
            "{line}"
        );
        assert!(!v["notice"].as_str().unwrap().is_empty());
        assert!(!v.to_string().contains("a_"), "no account in it: {v}");
    }
    let long = format!("@Li Qin {}", "x".repeat(tp::MAX_TEXT + 1));
    assert_eq!(no(at(&long, "a4", Some(BOB)), "t_1")["error"], "too_long");
    // Taken out just now; two of the same name.
    take_out(n.db(), 2, Scope::Window, "t_1", BOB, T0 + 1);
    let v = tp::say_at(
        &mut n,
        &at("@Li Qin you there", "a5", Some(BOB)),
        &ctx("t_1"),
        T0 + 2,
    );
    assert_eq!(v.unwrap_err()["error"], "not_in_window");
    add(n.db(), 3, Scope::Window, "t_1", BOB, T0 + 3);
    add(n.db(), 4, Scope::Window, "t_1", CAROL, T0 + 3);
    person(n.db(), CAROL, "Li Qin");
    let v = tp::say_at(
        &mut n,
        &at("@Li Qin you there", "a6", Some(BOB)),
        &ctx("t_1"),
        T0 + 4,
    );
    assert_eq!(v.unwrap_err()["error"], "ambiguous_name");
    // A returned case: the plugin showed me Bob, here that name is Carol's now: to neither of them.
    take_out(n.db(), 5, Scope::Window, "t_1", BOB, T0 + 5);
    let v = tp::say_at(
        &mut n,
        &at("@Li Qin you there", "a8", Some(BOB)),
        &ctx("t_1"),
        T0 + 6,
    );
    let v = v.unwrap_err();
    assert_eq!((&v["drop"], &v["error"]), (&json!(true), &json!("changed")));
    assert!(v["notice"].as_str().unwrap().contains("Check again"));
    // Still here, under a new name: not "no longer in this window".
    person(n.db(), CAROL, "Wu Feifei");
    let v = tp::say_at(
        &mut n,
        &at("@Li Qin you there", "a9", Some(CAROL)),
        &ctx("t_1"),
        T0 + 7,
    );
    assert_eq!(v.unwrap_err()["error"], "changed");
    // No window of mine known here.
    let v = tp::say_at(
        &mut n,
        &at("@Li Qin you there", "a7", Some(BOB)),
        &Ctx::default(),
        T0,
    );
    assert_eq!(v.unwrap_err()["error"], "failed");
    assert!(n.db().conversation(BOB).is_empty() && n.db().conversation(CAROL).is_empty());
    assert!(n.db().outbox().iter().all(|o| o.kind == "self"));
}

/// What the window is told is how it stands: never "sent to them" while it waits here.
#[tokio::test]
async fn the_window_is_told_how_it_stands() {
    let api = FakeApi::default();
    let n = node(&api, PeopleDb::memory().unwrap()).await;
    person(n.db(), BOB, "Li Qin");
    add(n.db(), 1, Scope::Window, "t_1", BOB, T0);
    api.0.lock().unwrap().down = true;
    let n = Arc::new(tokio::sync::Mutex::new(n));
    let a = at("@Li Qin you there", "at_1", Some(BOB));
    let v = tp::take_at(&n, &a, &ctx("t_1"), || T0 + 10).await;
    assert_eq!(
        (&v["drop"], &v["state"], &v["to_people"]),
        (
            &json!(true),
            &json!("waiting"),
            &json!({ "contact_ref": contact_ref(ME, BOB), "text": "you there" })
        )
    );
    assert!(v["notice"].as_str().unwrap().contains("back online"));
    let n = n.lock().await;
    let id = tp::at_msg_id("w1", "at_1");
    // It waits for my tap, not for the network.
    n.db().set_key_warning(BOB, 2, T0).unwrap();
    let v = tp::at_answer(&n, &id);
    assert_eq!(
        (&v["state"], &v["why"]),
        (&json!("waiting"), &json!("key_changed"))
    );
    let notice = v["notice"].as_str().unwrap();
    assert!(notice.contains("confirm Li Qin’s new device") && !notice.contains("online"));
    n.db().set_key_warning(BOB, 0, T0).unwrap();
    for (status, want) in [
        ("sent", json!("sent")),
        ("terms_required", json!("waiting")),
        ("needs_update", json!("waiting")),
        ("unreachable", Value::Null),
        ("limit", Value::Null),
        ("failed", Value::Null),
    ] {
        n.db().set_message_status(ME, &id, status, None).unwrap();
        let v = tp::at_answer(&n, &id);
        assert_eq!((&v["drop"], &v["state"]), (&json!(true), &want), "{status}");
        assert_eq!(v["error"].is_string(), want.is_null(), "{status}");
    }
    assert_eq!(tp::at_answer(&n, "m_none")["error"], "failed");
}

/// The list a window's plugin knows the names by: only who is in that window; another one when
/// anything in it changes; nobody is `"0"`.
#[test]
fn the_list_for_the_plugin() {
    let db = PeopleDb::memory().unwrap();
    let here = |db: &PeopleDb, t: &str| Roster::of(db, ME).here(t, Some("CouchShip"));
    assert_eq!(
        (here(&db, "t_1").rev.as_str(), here(&db, "t_1").list.len()),
        ("0", 0)
    );
    person(&db, BOB, "Li Qin");
    person(&db, CAROL, "Wu Fei");
    add(&db, 1, Scope::Window, "t_1", BOB, T0);
    let one = here(&db, "t_1");
    assert_eq!(
        json!(one.list),
        json!([ { "contact_ref": contact_ref(ME, BOB), "name": "Li Qin" } ])
    );
    assert_eq!(here(&db, "t_2").rev, "0");
    add(&db, 2, Scope::Project, "CouchShip", CAROL, T0 + 1);
    let two = here(&db, "t_1");
    assert_eq!((two.list.len(), here(&db, "t_2").list.len()), (2, 1));
    assert_ne!(one.rev, two.rev);
    person(&db, BOB, "Li Qinming");
    assert_ne!(here(&db, "t_1").rev, two.rev);
    take_out(&db, 3, Scope::Window, "t_1", BOB, T0 + 2);
    take_out(&db, 4, Scope::Project, "CouchShip", CAROL, T0 + 3);
    assert_eq!(here(&db, "t_1").rev, "0");
}

/// 9.4 limit 1: the very project on the very computer I picked; the same name elsewhere, an adding
/// that does not say which, one before they were last taken out: not it.
#[test]
fn added_to_this_very_project() {
    let db = PeopleDb::memory().unwrap();
    let pick = |n: u32, device: Option<&str>, id: Option<&str>, at: i64| {
        let mut p = tp::plain(&db, Scope::Project, "shop", &[BOB], &[], at);
        p["device_id"] = json!(device);
        p["project_id"] = json!(id);
        change(&db, n, p);
    };
    let here = |id: &str| tp::in_this_project(&db, "shop", PC, Some(id), BOB);
    pick(1, None, None, T0);
    assert!(
        tp::in_project(&db, "shop", BOB) && !here("p_1"),
        "which one is not said"
    );
    pick(2, Some("d_other"), Some("p_1"), T0 + 10);
    assert!(!here("p_1"), "the other computer's");
    pick(3, Some(PC), Some("p_1"), T0 + 20);
    assert!(here("p_1") && !here("p_2"));
    pick(4, Some("d_other"), Some("p_9"), T0 + 30);
    assert!(here("p_1"), "added there too");
    take_out(&db, 5, Scope::Project, "shop", BOB, T0 + 40);
    assert!(!here("p_1"));
    pick(6, Some("d_other"), Some("p_9"), T0 + 50);
    assert!(
        tp::in_project(&db, "shop", BOB) && !here("p_1"),
        "not since they were out"
    );
    // A new device of mine learns which, too.
    let fresh = PeopleDb::memory().unwrap();
    for i in tp::history(&db, ME, PC) {
        assert!(tp::from_history(&fresh, &i, T0).unwrap());
    }
    assert_eq!(tp::all(&fresh), tp::all(&db));
}

/// A returned case: started without a network. Who I am is known from the last time, so the names are
/// there for a new window; another computer's ledger is not taken for this one.
#[tokio::test]
async fn known_before_the_server_is_reached() {
    let dir = std::env::temp_dir().join(format!("pp-tp-off-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("core.sqlite");
    let api = FakeApi::default();
    let off = |device: &str| {
        Node::new(
            api.clone(),
            NoPhones,
            PeopleDb::open(&file).unwrap(),
            Box::new(Keys::default()),
            device,
            "Test Mac",
            "1.1.0",
        )
    };
    assert_eq!(off(PC).known_account(), None);
    let n = node(&api, PeopleDb::open(&file).unwrap()).await;
    person(n.db(), BOB, "Li Qin");
    add(n.db(), 1, Scope::Window, "t_1", BOB, T0);
    drop(n);
    api.0.lock().unwrap().down = true;
    let n = off(PC);
    assert_eq!((n.me(), n.known_account().as_deref()), (None, Some(ME)));
    assert_eq!(off("d_other").known_account(), None);
    assert!(
        tp::here("t_1", None).is_none(),
        "not known before it is put out"
    );
    // Someone is in a window, who I am is not known: still not known, no empty list.
    tp::publish(n.db(), None);
    assert!(tp::here("t_1", None).is_none());
    tp::publish(n.db(), n.known_account().as_deref());
    assert_eq!(tp::here("t_1", None).unwrap().list[0].name, "Li Qin");
    // Nobody was ever added: that is said, whoever I am.
    tp::publish(&PeopleDb::memory().unwrap(), None);
    let here = tp::here("t_1", None).unwrap();
    assert_eq!((here.rev.as_str(), here.list.len()), ("0", 0));
    let _ = std::fs::remove_dir_all(&dir);
}
