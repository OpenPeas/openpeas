//! Following the person to another server (architecture-identity 8.1). Two fake account services
//! on local ports: the old one refuses this computer (moved away: its devices revoked) and says
//! where the person went; the new one hands out a nonce and takes the claim when the pairing key
//! signed it. The computer keeps its device id, keys and phones and names the new server; when
//! the move is not one to follow (not moved, a reset by email, a home signed by someone else) it is
//! removed as before; when the ticket is not there yet it waits with everything kept.

use pocketpane_core::pairing::follow::follow_message;
use pocketpane_core::pairing::service::{FollowConfig, Options, Pairing};
use pocketpane_core::pairing::store::{KeyFiles, PhoneKeys, Store};
use pocketpane_crypto::identity::{create_identity, person_id_of, record_hash, sign_home};
use pocketpane_crypto::people::{
    b64, canonical, random32, sign_bytes, sign_public, unb64, verify_bytes,
};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

type Handler = Arc<Mutex<Box<dyn FnMut(&str, &str, Value) -> (u16, Value) + Send>>>;

fn serve(h: Handler) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            r.read_line(&mut line).unwrap();
            let mut parts = line.split(' ');
            let method = parts.next().unwrap_or("").to_string();
            let path = parts.next().unwrap_or("").to_string();
            let mut len = 0;
            loop {
                let mut x = String::new();
                r.read_line(&mut x).unwrap();
                if x.trim().is_empty() {
                    break;
                }
                if let Some(v) = x.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            r.read_exact(&mut body).unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let (status, out) = (h.lock().unwrap())(&method, &path, body);
            let out = out.to_string();
            let mut s = s;
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",
                out.len()
            );
        }
    });
    url
}

fn handler(f: impl FnMut(&str, &str, Value) -> (u16, Value) + Send + 'static) -> Handler {
    Arc::new(Mutex::new(Box::new(f)))
}

const OLD: &str = "https://old.follow.test";
const NEW: &str = "https://new.follow.test";
const ACC: &str = "a_000000000000000000000002";

struct World {
    k: [u8; 32],
    records: Vec<Value>,
    person: String,
}
fn world() -> World {
    let k = random32().unwrap();
    let rec = create_identity(&k, &b64(&sign_public(&k)), "2026-12-15T00:00:00.000Z").unwrap();
    World {
        person: person_id_of(&rec),
        records: vec![rec],
        k,
    }
}
fn home(w: &World, k: &[u8; 32], v: i64, server: &str, seq: usize) -> Value {
    sign_home(
        &w.person,
        v,
        server,
        ACC,
        seq,
        "2026-12-15T01:00:00.000Z",
        k,
    )
}
fn forbidden() -> (u16, Value) {
    (
        403,
        json!({ "error": { "code": "forbidden", "message": "x", "request_id": "r" } }),
    )
}

struct Pc {
    dir: std::path::PathBuf,
    p: Arc<Pairing>,
    id: pocketpane_core::pairing::store::Identity,
}
fn computer(tag: &str, old: &str, new: &str, w: &World) -> Pc {
    let dir = std::env::temp_dir().join(format!("pp-rs-follow-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    let id = store.create_identity().unwrap();
    store
        .update(|r| {
            r.linked = Some(true);
            r.server = Some(old.to_string());
            r.phones = Some(
                [(
                    "d_0000000000000000000000aa".to_string(),
                    PhoneKeys {
                        sign_pub: "s".into(),
                        agree_pub: "a".into(),
                        label: "phone".into(),
                    },
                )]
                .into_iter()
                .collect(),
            );
        })
        .unwrap();
    let p = Pairing::new(
        store,
        Options {
            default_server: None,
            computer_name: Some("Li Qin's Mac".into()),
            poll_wait_sec: 0,
            loops: false,
            allow_http: true,
            extra_headers: vec![],
        },
    );
    p.set_follow(FollowConfig {
        // The official directory: nobody there in these tests
        directory: Some("http://127.0.0.1:1".into()),
        dev_hosts: vec![("new.follow.test".into(), new.to_string())],
        down_ms: None,
    });
    p.remember_identity(
        &json!({ "person_id": w.person, "records": w.records, "home": home(w, &w.k, 1, OLD, 0) }),
    );
    Pc { dir, p, id }
}
fn reopen(pc: &Pc) -> Store {
    Store::open(&pc.dir, Box::new(KeyFiles::new(&pc.dir))).unwrap()
}

/// The old server: refuses this device, says where the person is.
fn old_server(answer: Value) -> String {
    serve(handler(move |_, path, _| {
        if path.starts_with("/v1/ids/person/") {
            (200, answer.clone())
        } else if path.ends_with("/challenge") {
            forbidden()
        } else {
            (404, json!({}))
        }
    }))
}

/// The new server: a nonce, then the claim checked with the pairing key; `ticket` false: no ticket yet.
fn new_server(
    w_person: String,
    pc_pub: Arc<Mutex<String>>,
    ticket: Arc<Mutex<bool>>,
    seen: Arc<Mutex<Vec<Value>>>,
) -> String {
    serve(handler(move |method, path, body| match (method, path) {
        ("POST", "/v1/devices/follow/challenge") => (
            200,
            json!({ "nonce": "nonce-1", "expires_at": "2099-01-01T00:00:00Z" }),
        ),
        ("POST", "/v1/devices/follow") => {
            seen.lock().unwrap().push(body.clone());
            let msg = follow_message(
                NEW,
                body["device_id"].as_str().unwrap(),
                body["account_id"].as_str().unwrap(),
                body["person_id"].as_str().unwrap(),
                body["nonce"].as_str().unwrap(),
            );
            let pubk = unb64(&pc_pub.lock().unwrap()).unwrap();
            let sig = unb64(body["signature"].as_str().unwrap()).unwrap();
            let ok = *ticket.lock().unwrap()
                && verify_bytes(&pubk, msg.as_bytes(), &sig)
                && body["account_id"] == ACC
                && body["person_id"] == w_person.as_str();
            if ok {
                (
                    200,
                    json!({ "device": { "id": body["device_id"], "status": "active" }, "account_id": ACC }),
                )
            } else {
                (
                    401,
                    json!({ "error": { "code": "unauthenticated", "message": "x", "request_id": "r" } }),
                )
            }
        }
        _ => (404, json!({})),
    }))
}

fn answer(records: &[Value], home: Value) -> Value {
    json!({ "person_id": home["person_id"], "server": home["server"], "identity": { "records": records, "home": home } })
}

#[tokio::test]
async fn f1_refused_by_the_old_server_follows_to_the_new_one_keeping_everything() {
    let w = world();
    let pc_pub = Arc::new(Mutex::new(String::new()));
    let ticket = Arc::new(Mutex::new(false));
    let seen = Arc::new(Mutex::new(vec![]));
    let new = new_server(
        w.person.clone(),
        pc_pub.clone(),
        ticket.clone(),
        seen.clone(),
    );
    let old = old_server(answer(&w.records, home(&w, &w.k, 2, NEW, 0)));
    let pc = computer("f1", &old, &new, &w);
    *pc_pub.lock().unwrap() = pc.id.sign_pub.clone();

    // The phone has not handed the ticket over yet: wait, nothing thrown away
    assert!(pc.p.relay_credentials().await.is_err());
    assert!(!pc.p.followed());
    assert_ne!(pc.p.state().screen, "APDM6");
    assert_eq!(reopen(&pc).identity().map(|i| i.id), Some(pc.id.id.clone()));
    assert!(reopen(&pc).read().follow_since.is_some());
    // A signed request answered 403 meanwhile does not throw it away either
    assert_eq!(reopen(&pc).read().linked, Some(true));

    // The ticket is there now: followed, same device and keys, the new server named
    *ticket.lock().unwrap() = true;
    assert!(pc.p.relay_credentials().await.is_err());
    assert!(pc.p.followed());
    let rec = reopen(&pc).read();
    assert_eq!(rec.server.as_deref(), Some(new.as_str()));
    assert_eq!(rec.me.as_ref().unwrap()["home"]["server"], NEW);
    assert!(rec.follow_since.is_none());
    assert_eq!(rec.phones.as_ref().map(|p| p.len()), Some(1));
    assert_eq!(reopen(&pc).identity().map(|i| i.id), Some(pc.id.id.clone()));
    assert_eq!(pc.p.state().server.url, new);
    let claim = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(claim["device_id"], pc.id.id.as_str());
    assert_eq!(claim["label"], "Li Qin's Mac");
    let _ = std::fs::remove_dir_all(&pc.dir);
}

#[tokio::test]
async fn f2_not_moved_or_not_to_be_followed_is_removed_as_before() {
    let w = world();
    let never = Arc::new(Mutex::new(true));
    let seen = Arc::new(Mutex::new(vec![]));
    // (a) the old server still has them (removed by hand, not a move)
    let new = new_server(
        w.person.clone(),
        Arc::new(Mutex::new(String::new())),
        never.clone(),
        seen.clone(),
    );
    let old = old_server(answer(&w.records, home(&w, &w.k, 1, OLD, 0)));
    let pc = computer("f2a", &old, &new, &w);
    assert!(pc.p.relay_credentials().await.is_err());
    assert_eq!(pc.p.state().screen, "APDM6");
    assert!(reopen(&pc).identity().is_none());
    let _ = std::fs::remove_dir_all(&pc.dir);

    // (b) moved by a reset by email (a server signed it): never followed
    let srv = random32().unwrap();
    let nk = random32().unwrap();
    let mut reset = json!({ "type": "identity.reset", "schema": 1, "person_id": w.person, "seq": 1, "prev": record_hash(&w.records[0]), "by": "server",
        "account_sign_pub": b64(&sign_public(&nk)), "server": NEW, "server_sign_pub": b64(&sign_public(&srv)), "created_at": "2026-12-15T02:00:00.000Z" });
    reset["sig"] = json!(b64(&sign_bytes(&srv, canonical(&reset).as_bytes())));
    let recs = vec![w.records[0].clone(), reset];
    let old = old_server(answer(&recs, home(&w, &nk, 2, NEW, 1)));
    let pc = computer("f2b", &old, &new, &w);
    assert!(pc.p.relay_credentials().await.is_err());
    assert_eq!(pc.p.state().screen, "APDM6");
    assert!(
        seen.lock().unwrap().is_empty(),
        "nothing claimed on the new server"
    );
    let _ = std::fs::remove_dir_all(&pc.dir);

    // (c) a home signed by someone else (an attacker's server named)
    let evil = random32().unwrap();
    let old = old_server(answer(&w.records, home(&w, &evil, 2, NEW, 0)));
    let pc = computer("f2c", &old, &new, &w);
    assert!(pc.p.relay_credentials().await.is_err());
    assert_eq!(pc.p.state().screen, "APDM6");
    assert!(seen.lock().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&pc.dir);
}

#[tokio::test]
async fn f3_without_its_identity_kept_it_is_removed_as_before() {
    let w = world();
    let old = old_server(answer(&w.records, home(&w, &w.k, 2, NEW, 0)));
    let dir = std::env::temp_dir().join(format!("pp-rs-follow-f3-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, Box::new(KeyFiles::new(&dir))).unwrap();
    store.create_identity().unwrap();
    store.update(|r| r.linked = Some(true)).unwrap();
    let p = Pairing::new(
        store,
        Options {
            default_server: Some(old),
            computer_name: None,
            poll_wait_sec: 0,
            loops: false,
            allow_http: true,
            extra_headers: vec![],
        },
    );
    assert!(p.relay_credentials().await.is_err());
    assert_eq!(p.state().screen, "APDM6");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn f4_old_server_gone_asks_the_directory_and_follows() {
    let w = world();
    let pc_pub = Arc::new(Mutex::new(String::new()));
    let ticket = Arc::new(Mutex::new(true));
    let seen = Arc::new(Mutex::new(vec![]));
    let new = new_server(w.person.clone(), pc_pub.clone(), ticket, seen);
    // The official directory knows where the person is now; the old server answers nothing
    let ans = answer(&w.records, home(&w, &w.k, 2, NEW, 0));
    let directory = serve(handler(move |_, path, _| {
        if path.starts_with("/v1/ids/person/") {
            (200, ans.clone())
        } else {
            (404, json!({}))
        }
    }));
    let pc = computer("f4", "http://127.0.0.1:1", &new, &w);
    *pc_pub.lock().unwrap() = pc.id.sign_pub.clone();
    pc.p.set_follow(FollowConfig {
        directory: Some(directory.clone()),
        dev_hosts: vec![("new.follow.test".into(), new.clone())],
        down_ms: Some(0),
    });
    pc.p.probe_home().await;
    assert!(pc.p.followed(), "followed after the old server was gone");
    assert_eq!(reopen(&pc).read().server.as_deref(), Some(new.as_str()));
    let _ = std::fs::remove_dir_all(&pc.dir);

    // Gone, but the directory says not moved: kept as it is (no refusal: nothing thrown away)
    let same = answer(&w.records, home(&w, &w.k, 1, OLD, 0));
    let directory = serve(handler(move |_, path, _| {
        if path.starts_with("/v1/ids/person/") {
            (200, same.clone())
        } else {
            (404, json!({}))
        }
    }));
    let pc = computer("f4b", "http://127.0.0.1:1", &new, &w);
    pc.p.set_follow(FollowConfig {
        directory: Some(directory),
        dev_hosts: vec![],
        down_ms: Some(0),
    });
    pc.p.probe_home().await;
    assert!(!pc.p.followed());
    assert!(reopen(&pc).identity().is_some());
    assert_ne!(pc.p.state().screen, "APDM6");
    let _ = std::fs::remove_dir_all(&pc.dir);
}

#[tokio::test]
async fn f5_moved_on_again_follows_to_the_last_one() {
    let w = world();
    let pc_pub = Arc::new(Mutex::new(String::new()));
    let seen = Arc::new(Mutex::new(vec![]));
    // C: the server the person is on now
    let c = new_server(
        w.person.clone(),
        pc_pub.clone(),
        Arc::new(Mutex::new(true)),
        seen.clone(),
    );
    // B: moved away from (a stand-in now): says C, refuses a claim
    let to_c = answer(&w.records, home(&w, &w.k, 3, NEW, 0));
    let b = serve(handler(move |_, path, _| {
        if path.starts_with("/v1/ids/person/") {
            (200, to_c.clone())
        } else {
            (401, json!({}))
        }
    }));
    // A (the old one) only knows of B
    let old = old_server(answer(
        &w.records,
        home(&w, &w.k, 2, "https://mid.follow.test", 0),
    ));
    let pc = computer("f5", &old, &c, &w);
    *pc_pub.lock().unwrap() = pc.id.sign_pub.clone();
    pc.p.set_follow(FollowConfig {
        directory: Some("http://127.0.0.1:1".into()),
        dev_hosts: vec![
            ("new.follow.test".into(), c.clone()),
            ("mid.follow.test".into(), b),
        ],
        down_ms: None,
    });
    assert!(pc.p.relay_credentials().await.is_err());
    assert!(pc.p.followed(), "followed on to C");
    assert_eq!(reopen(&pc).read().server.as_deref(), Some(c.as_str()));
    assert_eq!(seen.lock().unwrap().len(), 1);
    let _ = std::fs::remove_dir_all(&pc.dir);
}
