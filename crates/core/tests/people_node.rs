//! The contacts runtime of the desktop core (crate::people, package C2) against an in-process
//! fake account service: keys with my phone both ways, sending and reading through the mailbox,
//! every computer with its own copy, repeats, running numbers, bad signatures, unknown types,
//! history for a new device, a new device joining with 6 digits, presence (only online).

use pocketpane_core::people::db::{Message, PeopleDb};
use pocketpane_core::people::keys::{MemorySecrets, STALE, SecretStore, Secrets, UNREGISTERED};
use pocketpane_core::people::node::{Api, Node, Phones, Reply, Status};
use pocketpane_core::task_people::{self, Scope};
use pocketpane_crypto::identity::{
    device_key_id, is_person, person_id_of, verify_home, verify_identity,
};
use pocketpane_crypto::people::{
    DeviceSecrets, PeopleEnvelope, SealHead, account_fpr, b64, box_public, join_code, key32,
    open_envelope, random32, seal_envelope, sign_device_list, sign_public, unb64,
    verify_device_list,
};
use pocketpane_protocol::sync::{PeopleKeysShare, ToPhone};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::sync::{Arc, Mutex};

const ALICE: &str = "a_aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB: &str = "a_bbbbbbbbbbbbbbbbbbbbbbbb";
const ALICE_PC1: &str = "d_a1a1a1a1a1a1a1a1a1a1a1a1";
const ALICE_PC2: &str = "d_a2a2a2a2a2a2a2a2a2a2a2a2";
const ALICE_PHONE: &str = "d_a0a0a0a0a0a0a0a0a0a0a0a0";
const ALICE_PHONE2: &str = "d_a9a9a9a9a9a9a9a9a9a9a9a9";
const BOB_PC: &str = "d_b1b1b1b1b1b1b1b1b1b1b1b1";
const T0: i64 = 1_796_900_000_000;

// ---------------------------------------------------------------- the fake account service

#[derive(Clone)]
struct Reg {
    account: String,
    kind: String,
    name: String,
    box_pub: String,
    sign_pub: String,
    caps: Vec<String>,
}

type ListHook = Box<dyn FnOnce(&mut Srv) + Send>;

#[derive(Default)]
struct Srv {
    now: i64,
    seq: i64,
    keys: BTreeMap<String, Reg>,
    account_keys: BTreeMap<String, String>,
    lists: BTreeMap<String, Value>,
    inbox: BTreeMap<String, Vec<Value>>,
    acked: BTreeMap<String, i64>,
    sent: BTreeMap<String, Value>,
    presence: Vec<(String, Value)>,
    calls: Vec<(String, String, String)>,
    web: Option<(DeviceSecrets, String, String)>,
    /// The next send answered with this status and error code.
    force_send: Option<(u16, &'static str)>,
    /// The next call matching (method, path start) answered with this status; `true`: done first
    /// and only the answer lost.
    fail: Vec<(String, String, u16, bool)>,
    /// Run at the next `PUT /v1/people/device-list`, before it is looked at (another device
    /// changing the list at the same moment).
    on_list_put: Option<ListHook>,
    /// `api_version` 11: people have identities, devices with `people/2` see and say person ids.
    ids: bool,
    identities: BTreeMap<String, Value>,
    /// Contacts, each account's list (mac-contacts: the Mac's own page).
    contacts: BTreeMap<String, Vec<Value>>,
    /// Requests waiting: `(to, row)`.
    requests: Vec<(String, Value)>,
    /// Whom each account blocked.
    blocks: BTreeMap<String, Vec<String>>,
    /// Sealed profiles: `(version, ciphertext)`.
    sealed: BTreeMap<String, (i64, String)>,
    /// Files' sealed parts.
    blobs: BTreeMap<String, String>,
    /// `POST /v1/people/push-seen` bodies, by device.
    push_seen: Vec<(String, Value)>,
    /// Reports.
    reports: Vec<Value>,
}

fn reply(status: u16, body: Value) -> Reply {
    Reply {
        status,
        body,
        retry_after: None,
    }
}

fn err(status: u16, code: &str) -> Reply {
    reply(
        status,
        json!({ "error": { "code": code, "message": code } }),
    )
}

fn caps_of(d: &Value) -> Vec<String> {
    d["caps"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|c| c.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

impl Srv {
    fn listed(&self, account: &str) -> Vec<Value> {
        self.lists
            .get(account)
            .and_then(|l| l["devices"].as_array().cloned())
            .unwrap_or_default()
    }

    fn pending(&self, account: &str) -> Vec<Value> {
        let listed: BTreeSet<String> = self
            .listed(account)
            .iter()
            .filter_map(|d| d["device_id"].as_str().map(String::from))
            .collect();
        self.keys
            .iter()
            .filter(|(id, r)| r.account == account && !listed.contains(*id))
            .map(|(id, r)| {
                json!({
                    "device_id": id, "kind": r.kind, "name": r.name, "box_pub": r.box_pub,
                    "sign_pub": r.sign_pub, "caps": r.caps, "registered_ms": self.now, "pending": true,
                })
            })
            .collect()
    }

    fn deliver(&mut self, device: &str, envelope: Value, sealed_by: &str) -> i64 {
        self.seq += 1;
        let item = json!({ "seq": self.seq, "server_ms": self.now, "sealed_by": sealed_by, "envelope": envelope });
        self.inbox.entry(device.into()).or_default().push(item);
        self.seq
    }

    fn handle(
        &mut self,
        account: &str,
        device: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Reply {
        self.calls.push((device.into(), method.into(), path.into()));
        if let Some(i) = self
            .fail
            .iter()
            .position(|(m, p, _, _)| m == method && path.starts_with(p.as_str()))
        {
            let (_, _, st, done) = self.fail.remove(i);
            if done {
                let _ = self.handle(account, device, method, path, body);
            }
            return err(st, "injected");
        }
        let body = body.unwrap_or(Value::Null);
        let (route, query) = path.split_once('?').unwrap_or((path, ""));
        match (method, route) {
            ("GET", "/v1/server-config") => {
                let mut c = json!({ "api_version": if self.ids { 11 } else { 10 } });
                if self.ids {
                    c["server"] = json!("https://test.couchship.test");
                }
                if let Some((_, b, s)) = &self.web {
                    c["web_box_pub"] = json!(b);
                    c["web_sign_pub"] = json!(s);
                }
                reply(200, c)
            }
            ("GET", "/v1/people/identity") => match self.identities.get(account) {
                Some(i) => reply(200, json!({ "identity": i })),
                None => err(404, "not_found"),
            },
            ("PUT", "/v1/people/identity") => {
                let old = self.identities.get(account).cloned();
                let new = match (old, body.get("record")) {
                    (Some(_), Some(_)) => return err(409, "conflict"),
                    (Some(mut o), None) => {
                        o["home"] = body["home"].clone();
                        o
                    }
                    (None, Some(r)) => {
                        json!({ "person_id": person_id_of(r), "records": [r], "home": body["home"] })
                    }
                    (None, None) => return err(404, "not_found"),
                };
                let id = verify_identity(&new["records"]).expect("records check");
                assert!(verify_home(&new["home"], &id));
                self.identities.insert(account.into(), new.clone());
                reply(200, json!({ "identity": new }))
            }
            ("GET", "/v1/people/ids") => {
                let items: Vec<Value> = self
                    .identities
                    .iter()
                    .map(|(a, i)| json!({ "was": a, "person_id": i["person_id"] }))
                    .collect();
                reply(200, json!({ "items": items }))
            }
            ("GET", "/v1/me/profile") => reply(200, json!({ "account": { "id": account } })),
            ("PUT", "/v1/people/keys") => {
                let r = Reg {
                    account: account.into(),
                    kind: if device.contains("a0") || device.contains("a9") {
                        "phone"
                    } else {
                        "pc"
                    }
                    .into(),
                    name: "Device".into(),
                    box_pub: body["box_pub"].as_str().unwrap_or("").into(),
                    sign_pub: body["sign_pub"].as_str().unwrap_or("").into(),
                    caps: caps_of(&body),
                };
                if let Some(old) = self.keys.get(device)
                    && (old.box_pub != r.box_pub || old.sign_pub != r.sign_pub)
                {
                    return err(409, "conflict");
                }
                self.keys.insert(device.into(), r);
                reply(200, json!({ "ok": true }))
            }
            ("PUT", "/v1/people/account-key") => {
                // services/account/src/people/keys.ts: the same key again is 200, another 409.
                let k = body["account_sign_pub"].as_str().unwrap_or("").to_string();
                match self.account_keys.get(account) {
                    Some(have) if *have == k => return reply(200, json!({ "ok": true })),
                    Some(_) => return err(409, "conflict"),
                    None => {}
                }
                self.account_keys.insert(account.into(), k);
                reply(200, json!({ "ok": true }))
            }
            ("PUT", "/v1/people/device-list") => {
                if let Some(f) = self.on_list_put.take() {
                    f(self);
                }
                let current = self
                    .lists
                    .get(account)
                    .and_then(|l| l["version"].as_i64())
                    .unwrap_or(0);
                if body["version"].as_i64().unwrap_or(0) <= current {
                    return reply(
                        409,
                        json!({ "error": { "code": "conflict" }, "version": current }),
                    );
                }
                let Some(key) = self.account_keys.get(account) else {
                    return err(400, "no_account_key");
                };
                if body["account_sign_pub"].as_str() != Some(key)
                    || body["account_id"] != account
                    || verify_device_list(&body, account, None, None).is_err()
                {
                    return err(400, "bad_sig");
                }
                self.lists.insert(account.into(), body);
                reply(200, json!({ "ok": true }))
            }
            ("GET", r) if r.starts_with("/v1/people/device-list/") => {
                let who = &r["/v1/people/device-list/".len()..];
                let list = self.lists.get(who).cloned();
                if who == account {
                    return reply(
                        200,
                        json!({ "device_list": list, "pending_devices": self.pending(who), "identity": self.identities.get(who) }),
                    );
                }
                match list {
                    Some(l) => reply(
                        200,
                        json!({ "device_list": l, "identity": self.identities.get(who) }),
                    ),
                    None => err(404, "unreachable"),
                }
            }
            ("POST", "/v1/people/send") => self.send(account, device, body),
            ("GET", "/v1/people/inbox") => {
                let after: i64 = query
                    .split('&')
                    .find_map(|kv| kv.strip_prefix("after="))
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                let all: Vec<Value> = self
                    .inbox
                    .get(device)
                    .map(|v| {
                        v.iter()
                            .filter(|i| i["seq"].as_i64().unwrap_or(0) > after)
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                let more = all.len() > 100;
                let items: Vec<Value> = all.into_iter().take(100).collect();
                reply(200, json!({ "items": items, "more": more }))
            }
            ("POST", "/v1/people/inbox/ack") => {
                self.acked
                    .insert(device.into(), body["upto_seq"].as_i64().unwrap_or(0));
                reply(200, json!({ "ok": true }))
            }
            ("POST", "/v1/people/presence") => {
                self.presence.push((device.into(), body));
                reply(200, json!({ "ok": true }))
            }
            // ---- mac-contacts: what the person at a computer does with contacts
            ("GET", "/v1/contacts") => {
                let items = self.contacts.get(account).cloned().unwrap_or_default();
                reply(200, json!({ "items": items }))
            }
            ("GET", "/v1/contacts/requests") => {
                let items: Vec<Value> = self
                    .requests
                    .iter()
                    .filter(|(to, _)| to == account)
                    .map(|(_, r)| r.clone())
                    .collect();
                reply(200, json!({ "items": items }))
            }
            ("POST", "/v1/contacts/requests") => {
                let to = body["email"].as_str().unwrap_or("");
                let to = if to.starts_with("bob") {
                    BOB
                } else {
                    "a_nobody"
                };
                let n = self.requests.len();
                self.requests.push((
                    to.into(),
                    json!({ "request_id": format!("r_{n}"), "from_account": account,
                        "from_email": "alice@example.com", "via": "email",
                        "card": { "name": body["card_name"] }, "created_ms": self.now }),
                ));
                reply(202, json!({ "ok": true }))
            }
            ("POST", r) if r.starts_with("/v1/contacts/requests/") => {
                let id = r.split('/').nth(4).unwrap_or("");
                let Some(i) = self
                    .requests
                    .iter()
                    .position(|(to, x)| to == account && x["request_id"] == id)
                else {
                    return err(404, "not_found");
                };
                let (_, row) = self.requests.remove(i);
                if r.ends_with("/accept") {
                    let from = row["from_account"].as_str().unwrap_or("").to_string();
                    let c = |id: &str| {
                        json!({ "account_id": id, "email": null, "since_ms": 0,
                        "notify": "all", "sealed_profile_version": null, "reach": "ok" })
                    };
                    self.contacts
                        .entry(account.into())
                        .or_default()
                        .push(c(&from));
                    self.contacts.entry(from).or_default().push(c(account));
                }
                reply(200, json!({ "ok": true }))
            }
            ("DELETE", r) if r.starts_with("/v1/contacts/") => {
                let who = &r["/v1/contacts/".len()..];
                for (a, b) in [(account, who), (who, account)] {
                    if let Some(l) = self.contacts.get_mut(a) {
                        l.retain(|c| c["account_id"] != b);
                    }
                }
                reply(200, json!({}))
            }
            ("PATCH", r) if r.starts_with("/v1/contacts/") => {
                let who = &r["/v1/contacts/".len()..];
                for c in self.contacts.get_mut(account).into_iter().flatten() {
                    if c["account_id"] == who {
                        c["notify"] = body["notify"].clone();
                    }
                }
                reply(200, json!({}))
            }
            ("GET", "/v1/contacts/code") => reply(200, json!({ "code": "ABCDEFGHIJKLMNOPQRSTUV" })),
            ("GET", "/v1/blocks") => {
                let items: Vec<Value> = self
                    .blocks
                    .get(account)
                    .into_iter()
                    .flatten()
                    .map(|b| json!({ "account_id": b }))
                    .collect();
                reply(200, json!({ "items": items }))
            }
            ("POST", "/v1/blocks") => {
                let who = body["account_id"].as_str().unwrap_or("").to_string();
                self.blocks
                    .entry(account.into())
                    .or_default()
                    .push(who.clone());
                if let Some(l) = self.contacts.get_mut(account) {
                    l.retain(|c| c["account_id"] != json!(who));
                }
                reply(200, json!({}))
            }
            ("DELETE", r) if r.starts_with("/v1/blocks/") => {
                let who = &r["/v1/blocks/".len()..];
                if let Some(l) = self.blocks.get_mut(account) {
                    l.retain(|b| b != who);
                }
                reply(200, json!({}))
            }
            ("PUT", "/v1/profile/sealed") => {
                let v = body["version"].as_i64().unwrap_or(0);
                if self.sealed.get(account).is_some_and(|(h, _)| *h >= v) {
                    return err(409, "conflict");
                }
                let ct = body["ciphertext"].as_str().unwrap_or("").to_string();
                self.sealed.insert(account.into(), (v, ct));
                reply(200, json!({}))
            }
            ("GET", r) if r.starts_with("/v1/profile/sealed/") => {
                match self.sealed.get(&r["/v1/profile/sealed/".len()..]) {
                    Some((v, ct)) => reply(200, json!({ "version": v, "ciphertext": ct })),
                    None => err(404, "not_found"),
                }
            }
            ("PUT", r) if r.starts_with("/v1/blobs/") => {
                self.blobs
                    .insert(r.into(), body["data"].as_str().unwrap_or("").into());
                reply(200, json!({}))
            }
            ("GET", r) if r.starts_with("/v1/blobs/") => match self.blobs.get(r) {
                Some(d) => reply(200, json!({ "data": d })),
                None => err(404, "not_found"),
            },
            ("POST", "/v1/people/retract") => reply(200, json!({})),
            ("POST", "/v1/people/push-seen") => {
                self.push_seen.push((device.into(), body));
                reply(200, json!({}))
            }
            ("POST", "/v1/reports") => {
                self.reports.push(body);
                reply(200, json!({ "report_id": "rp_1" }))
            }
            _ => err(404, "not_found"),
        }
    }

    /// protocol-people 8.1: copies exactly the receiver's devices with `people/1` (`ask/1` for a
    /// matter) in its current version; self copies my other devices; `self` among my devices.
    fn send(&mut self, account: &str, device: &str, b: Value) -> Reply {
        if let Some((st, code)) = self.force_send.take() {
            return err(st, code);
        }
        let to = b["to_account"].as_str().unwrap_or("").to_string();
        let kind = b["kind"].as_str().unwrap_or("").to_string();
        let msg_id = b["msg_id"].as_str().unwrap_or("").to_string();
        // Version 2: the copies are by each device's own id (`dk_…`).
        let own_ids: BTreeMap<String, String> = self
            .keys
            .iter()
            .map(|(d, r)| (device_key_id(&key32(&r.sign_pub).unwrap()), d.clone()))
            .collect();
        let by_device = |m: &Value| -> BTreeMap<String, Value> {
            m.as_object()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .map(|(k, v)| (own_ids.get(&k).cloned().unwrap_or(k), v))
                .collect()
        };
        let v2 = b["copies"]
            .as_object()
            .is_some_and(|m| m.keys().any(|k| k.starts_with("dk_")));
        let cap = if v2 { "people/2" } else { "people/1" };
        let key = format!("{account}|{msg_id}");
        if let Some(r) = self.sent.get(&key) {
            return reply(200, r.clone());
        }
        if (kind == "self") != (to == account) {
            return err(400, "bad_request");
        }
        let copies = by_device(&b["copies"]);
        let selfs = by_device(&b["self_copies"]);
        let mine: BTreeSet<String> = self
            .listed(account)
            .iter()
            .filter(|d| d["device_id"] != device && caps_of(d).iter().any(|c| c == cap))
            .filter_map(|d| d["device_id"].as_str().map(String::from))
            .collect();
        if kind == "self" {
            let allowed: BTreeSet<String> = self
                .listed(account)
                .iter()
                .chain(self.pending(account).iter())
                .filter_map(|d| d["device_id"].as_str().map(String::from))
                .collect();
            if copies.keys().any(|d| !allowed.contains(d)) || !selfs.is_empty() {
                return err(400, "bad_request");
            }
        } else {
            let Some(list) = self.lists.get(&to) else {
                return err(404, "unreachable");
            };
            let want: BTreeSet<String> = self
                .listed(&to)
                .iter()
                .filter(|d| {
                    let c = caps_of(d);
                    c.iter().any(|x| x == cap) && (kind != "ask" || c.iter().any(|x| x == "ask/1"))
                })
                .filter_map(|d| d["device_id"].as_str().map(String::from))
                .collect();
            // As services/account/src/people/mailbox.ts: an empty message is a bad request, and
            // nobody to take it comes before the list's version.
            if copies.is_empty() {
                return err(400, "bad_request");
            }
            if want.is_empty() {
                return err(409, "needs_update");
            }
            let have: BTreeSet<String> = copies.keys().cloned().collect();
            let selfs_have: BTreeSet<String> = selfs.keys().cloned().collect();
            if b["device_list_version"] != list["version"] || have != want || selfs_have != mine {
                return reply(
                    409,
                    json!({ "error": { "code": "stale_device_list" }, "version": list["version"] }),
                );
            }
        }
        let mut last = 0;
        for (d, env) in copies.into_iter().chain(selfs) {
            last = self.deliver(&d, env, "e2e");
        }
        let r = json!({ "seq": last, "server_ms": self.now });
        self.sent.insert(key, r.clone());
        reply(200, r)
    }
}

/// Every whole string, but nothing that was signed.
fn swap(v: Value, f: &dyn Fn(&str) -> String) -> Value {
    match v {
        Value::String(s) => Value::String(f(&s)),
        Value::Array(a) => a.into_iter().map(|x| swap(x, f)).collect(),
        Value::Object(m) => m
            .into_iter()
            .map(|(k, x)| {
                let whole = matches!(
                    k.as_str(),
                    "device_list" | "identity" | "envelope" | "record" | "home" | "was"
                );
                let x = if whole { x } else { swap(x, f) };
                (k, x)
            })
            .collect(),
        v => v,
    }
}

#[derive(Clone)]
struct FakeApi {
    srv: Arc<Mutex<Srv>>,
    account: String,
    device: String,
}

impl Api for FakeApi {
    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> impl Future<Output = Result<Reply, String>> + Send {
        let mut srv = self.srv.lock().unwrap();
        // As services/account/src/people/ids.ts: person ids outside, the server's own inside.
        let known: Vec<(String, String)> = srv
            .identities
            .iter()
            .map(|(a, i)| (a.clone(), i["person_id"].as_str().unwrap().to_string()))
            .collect();
        let inside = |s: &str| -> String {
            known
                .iter()
                .find(|(_, p)| p == s)
                .map_or_else(|| s.to_string(), |(a, _)| a.clone())
        };
        let path = path.split('/').map(inside).collect::<Vec<_>>().join("/");
        let body = match path.as_str() {
            "/v1/people/device-list" => body,
            _ => body.map(|b| swap(b, &inside)),
        };
        let mut r = srv.handle(&self.account, &self.device, method, &path, body);
        let speaks = srv
            .keys
            .get(&self.device)
            .is_some_and(|k| k.caps.iter().any(|c| c == "people/2"));
        if speaks {
            let outside = |s: &str| -> String {
                srv.identities.get(s).map_or_else(
                    || s.to_string(),
                    |i| i["person_id"].as_str().unwrap().into(),
                )
            };
            r.body = swap(r.body, &outside);
        }
        async move { Ok(r) }
    }
}

#[derive(Clone, Default)]
struct FakePhones {
    paired: Vec<String>,
    sent: Arc<Mutex<Vec<(String, ToPhone)>>>,
}

impl Phones for FakePhones {
    fn paired(&self) -> Vec<String> {
        self.paired.clone()
    }
    fn send(&self, phone: &str, m: ToPhone) {
        self.sent.lock().unwrap().push((phone.into(), m));
    }
}

/// The keys store, shared with the test so it can look at what the node keeps.
#[derive(Clone, Default)]
struct Shared(Arc<MemorySecrets>);

impl SecretStore for Shared {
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

type N = Node<FakeApi, FakePhones>;

struct Pc {
    node: N,
    keys: Shared,
    phones: FakePhones,
}

fn pc(srv: &Arc<Mutex<Srv>>, account: &str, device: &str, phones: &[&str]) -> Pc {
    let keys = Shared::default();
    let p = FakePhones {
        paired: phones.iter().map(|s| s.to_string()).collect(),
        sent: Arc::default(),
    };
    let node = Node::new(
        FakeApi {
            srv: srv.clone(),
            account: account.into(),
            device: device.into(),
        },
        p.clone(),
        PeopleDb::memory().unwrap(),
        Box::new(keys.clone()),
        device,
        "Test Mac",
        "1.1.0",
    );
    Pc {
        node,
        keys,
        phones: p,
    }
}

fn new_srv() -> Arc<Mutex<Srv>> {
    Arc::new(Mutex::new(Srv {
        now: T0,
        ..Srv::default()
    }))
}

// ---------------------------------------------------------------- a phone played by the test

struct Phone {
    account: String,
    device: String,
    sec: DeviceSecrets,
    account_keys: Option<([u8; 32], [u8; 32], [u8; 32])>,
}

impl Phone {
    fn new(account: &str, device: &str) -> Phone {
        Phone {
            account: account.into(),
            device: device.into(),
            sec: DeviceSecrets {
                box_priv: random32().unwrap(),
                sign_priv: random32().unwrap(),
            },
            account_keys: None,
        }
    }
    fn box_pub(&self) -> String {
        b64(&box_public(&self.sec.box_priv))
    }
    fn sign_pub(&self) -> String {
        b64(&sign_public(&self.sec.sign_priv))
    }
    fn call(&self, srv: &Arc<Mutex<Srv>>, method: &str, path: &str, body: Option<Value>) -> Reply {
        srv.lock()
            .unwrap()
            .handle(&self.account, &self.device, method, path, body)
    }
    fn register(&self, srv: &Arc<Mutex<Srv>>) {
        let r = self.call(
            srv,
            "PUT",
            "/v1/people/keys",
            Some(json!({ "box_pub": self.box_pub(), "sign_pub": self.sign_pub(), "caps": ["people/1", "ask/1"], "app_version": "1.1.0" })),
        );
        assert_eq!(r.status, 200);
    }
    fn entry(&self) -> Value {
        json!({ "device_id": self.device, "kind": "phone", "name": "iPhone", "box_pub": self.box_pub(),
                "sign_pub": self.sign_pub(), "caps": ["people/1", "ask/1"], "added_at": "2026-12-10T00:00:00.000Z" })
    }
    /// The phone is the account's first device: account key and a list with only itself.
    fn create_account(&mut self, srv: &Arc<Mutex<Srv>>) {
        self.register(srv);
        let k = (
            random32().unwrap(),
            random32().unwrap(),
            random32().unwrap(),
        );
        let r = self.call(
            srv,
            "PUT",
            "/v1/people/account-key",
            Some(json!({ "account_sign_pub": b64(&sign_public(&k.0)) })),
        );
        assert_eq!(r.status, 200);
        self.account_keys = Some(k);
        self.put_list(srv, vec![self.entry()]);
    }
    fn put_list(&self, srv: &Arc<Mutex<Srv>>, devices: Vec<Value>) -> i64 {
        let k = self.account_keys.unwrap();
        let v = srv
            .lock()
            .unwrap()
            .lists
            .get(&self.account)
            .and_then(|l| l["version"].as_i64())
            .unwrap_or(0)
            + 1;
        let list = sign_device_list(
            json!({ "type": "device_list", "schema": 1, "account_id": self.account, "version": v,
                    "issued_at": "2026-12-10T00:00:00.000Z", "account_sign_pub": b64(&sign_public(&k.0)), "devices": devices }),
            &k.0,
        );
        assert_eq!(
            self.call(srv, "PUT", "/v1/people/device-list", Some(list))
                .status,
            200
        );
        v
    }
    /// Answers a computer's `people.keys.request` as the phone App does: adds it to the list, then
    /// hands it the keys.
    async fn hand_keys(&self, srv: &Arc<Mutex<Srv>>, to: &mut Pc) {
        let req = to
            .phones
            .sent
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|(p, m)| match m {
                ToPhone::PeopleKeysRequest { box_pub, sign_pub } if p == &self.device => {
                    Some((box_pub.clone(), sign_pub.clone()))
                }
                _ => None,
            });
        let (box_pub, sign_pub) = req.expect("the computer asked this phone for the keys");
        let mut devices = srv.lock().unwrap().listed(&self.account);
        devices.push(json!({ "device_id": to.node.device_id(), "kind": "pc", "name": "Mac", "box_pub": box_pub,
                             "sign_pub": sign_pub, "caps": ["people/1", "ask/1"], "added_at": "2026-12-10T00:00:00.000Z" }));
        let v = self.put_list(srv, devices);
        let k = self.account_keys.unwrap();
        let share = PeopleKeysShare {
            account_sign_priv: pocketpane_protocol::sync::Secret(b64(&k.0)),
            profile_key: pocketpane_protocol::sync::Secret(b64(&k.1)),
            claim_key: pocketpane_protocol::sync::Secret(b64(&k.2)),
            device_list_version: v,
            profile_version: Some(5),
        };
        let now = srv.lock().unwrap().now;
        to.node.phone_keys_share(&self.device, &share, now).await;
    }
    /// Its mailbox, opened.
    fn read(&self, srv: &Arc<Mutex<Srv>>) -> Vec<(PeopleEnvelope, Value)> {
        let items = srv
            .lock()
            .unwrap()
            .inbox
            .get(&self.device)
            .cloned()
            .unwrap_or_default();
        items
            .iter()
            .filter_map(|it| {
                let e: PeopleEnvelope =
                    serde_json::from_slice(&unb64(it["envelope"].as_str()?)?).ok()?;
                let from = srv.lock().unwrap().keys.get(&e.from_device).cloned()?;
                let p = open_envelope(
                    &e,
                    &self.sec.box_priv,
                    &key32(&from.box_pub)?,
                    &key32(&from.sign_pub)?,
                )
                .ok()?;
                Some((e, p))
            })
            .collect()
    }
    /// Sends a `self.*` straight into one of my devices' mailbox (a new device's join, reveal).
    fn send_self(
        &self,
        srv: &Arc<Mutex<Srv>>,
        to_device: &str,
        plain: Value,
        msg_id: &str,
        dev_seq: u64,
    ) {
        self.send_copy(
            srv,
            ("self", &self.account),
            to_device,
            plain,
            msg_id,
            dev_seq,
        );
    }
    /// The same for anything it says: my device's copy of what went to `to.1`, of a kind `to.0`.
    fn send_copy(
        &self,
        srv: &Arc<Mutex<Srv>>,
        to_whom: (&str, &str),
        to_device: &str,
        plain: Value,
        msg_id: &str,
        dev_seq: u64,
    ) {
        let to = srv.lock().unwrap().keys.get(to_device).cloned().unwrap();
        let e = seal_envelope(
            SealHead {
                msg_id: msg_id.into(),
                kind: to_whom.0.into(),
                from_account: self.account.clone(),
                from_device: self.device.clone(),
                to_account: to_whom.1.into(),
                to_device: to_device.into(),
                sent_at: "2026-12-10T00:00:00.000Z".into(),
                dev_seq,
                servers: None,
            },
            plain.to_string().as_bytes(),
            &self.sec,
            &key32(&to.box_pub).unwrap(),
        )
        .unwrap();
        let env = json!(b64(&serde_json::to_vec(&e).unwrap()));
        srv.lock().unwrap().deliver(to_device, env, "e2e");
    }
}

/// An envelope from `from` (a node's keys) to `to_device`, put straight into its mailbox, maybe
/// spoiled afterwards.
#[allow(clippy::too_many_arguments)]
fn craft(
    srv: &Arc<Mutex<Srv>>,
    from: &Pc,
    from_account: &str,
    to_account: &str,
    to_device: &str,
    msg_id: &str,
    dev_seq: u64,
    plain: Value,
    spoil: impl FnOnce(&mut PeopleEnvelope),
) {
    let s = from.keys.load().unwrap().unwrap();
    let to = srv.lock().unwrap().keys.get(to_device).cloned().unwrap();
    let mut e = seal_envelope(
        SealHead {
            msg_id: msg_id.into(),
            kind: pocketpane_crypto::people::kind_of_type(plain["type"].as_str().unwrap()).into(),
            from_account: from_account.into(),
            from_device: s.device_id.clone(),
            to_account: to_account.into(),
            to_device: to_device.into(),
            sent_at: "2026-12-10T00:00:00.000Z".into(),
            dev_seq,
            servers: None,
        },
        plain.to_string().as_bytes(),
        &DeviceSecrets {
            box_priv: s.box_priv,
            sign_priv: s.sign_priv,
        },
        &key32(&to.box_pub).unwrap(),
    )
    .unwrap();
    spoil(&mut e);
    let env = serde_json::to_value(&e).unwrap(); // as an object this time (the server may send either)
    srv.lock().unwrap().deliver(to_device, env, "e2e");
}

fn now(srv: &Arc<Mutex<Srv>>) -> i64 {
    srv.lock().unwrap().now
}

fn later(srv: &Arc<Mutex<Srv>>, ms: i64) -> i64 {
    let mut s = srv.lock().unwrap();
    s.now += ms;
    s.now
}

/// Alice with a phone (first device) and two computers that took the keys from it; Bob with one
/// computer.
async fn world() -> (Arc<Mutex<Srv>>, Phone, Pc, Pc, Pc) {
    let srv = new_srv();
    let mut phone = Phone::new(ALICE, ALICE_PHONE);
    phone.create_account(&srv);
    let mut pc1 = pc(&srv, ALICE, ALICE_PC1, &[ALICE_PHONE]);
    assert_eq!(pc1.node.bootstrap(now(&srv)).await, Status::NeedKeys);
    phone.hand_keys(&srv, &mut pc1).await;
    assert_eq!(pc1.node.status(), Status::Ready);
    let mut pc2 = pc(&srv, ALICE, ALICE_PC2, &[ALICE_PHONE]);
    assert_eq!(pc2.node.bootstrap(now(&srv)).await, Status::NeedKeys);
    phone.hand_keys(&srv, &mut pc2).await;
    assert_eq!(pc2.node.status(), Status::Ready);
    let mut bob = pc(&srv, BOB, BOB_PC, &[]);
    assert_eq!(bob.node.bootstrap(now(&srv)).await, Status::Ready);
    (srv, phone, pc1, pc2, bob)
}

/// What a person is told about their matters comes in the language their Mac is in.
fn english(pcs: &[&Pc]) {
    for p in pcs {
        pocketpane_core::clone::words::mine_is(p.node.db(), "en").unwrap();
    }
}

fn texts(pc: &Pc, peer: &str) -> Vec<(String, String, String)> {
    pc.node
        .db()
        .conversation(peer)
        .into_iter()
        .map(|m| {
            (
                m.dir,
                m.status,
                m.plain
                    .and_then(|p| p["text"].as_str().map(String::from))
                    .unwrap_or_default(),
            )
        })
        .collect()
}

// ---------------------------------------------------------------- tests

/// architecture 4.3, the computer first: it makes the account key and the list; my phone asks
/// (`people.keys.request`), is added to the list with the keys it registered, gets the keys.
#[tokio::test]
async fn computer_first_then_the_phone_takes_the_keys() {
    let srv = new_srv();
    let phone = Phone::new(ALICE, ALICE_PHONE);
    let mut c = pc(&srv, ALICE, ALICE_PC1, &[ALICE_PHONE]);
    assert_eq!(c.node.bootstrap(T0).await, Status::Ready);
    let list = srv.lock().unwrap().lists[ALICE].clone();
    assert_eq!(list["version"], 1);
    assert_eq!(list["devices"][0]["device_id"], ALICE_PC1);
    assert_eq!(list["devices"][0]["kind"], "pc");
    // A phone that did not register its keys is refused.
    c.node
        .phone_keys_request(ALICE_PHONE, &phone.box_pub(), &phone.sign_pub(), T0)
        .await;
    assert!(c.phones.sent.lock().unwrap().is_empty());
    phone.register(&srv);
    // Not a paired phone: nothing.
    c.node
        .phone_keys_request(
            "d_ffffffffffffffffffffffff",
            &phone.box_pub(),
            &phone.sign_pub(),
            T0,
        )
        .await;
    assert!(c.phones.sent.lock().unwrap().is_empty());
    c.node
        .phone_keys_request(ALICE_PHONE, &phone.box_pub(), &phone.sign_pub(), T0)
        .await;
    let sent = c.phones.sent.lock().unwrap().clone();
    let [(to, ToPhone::PeopleKeysShare(share))] = &sent[..] else {
        panic!("one share, got {sent:?}")
    };
    assert_eq!(to, ALICE_PHONE);
    let list = srv.lock().unwrap().lists[ALICE].clone();
    assert_eq!(share.device_list_version, 2);
    assert_eq!(list["version"], 2);
    assert!(
        list["devices"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["device_id"] == ALICE_PHONE && d["kind"] == "phone")
    );
    let priv_key = key32(&share.account_sign_priv.0).unwrap();
    assert_eq!(
        b64(&sign_public(&priv_key)),
        list["account_sign_pub"].as_str().unwrap()
    );
    // What the computer keeps is what it shared.
    let kept = c.keys.load().unwrap().unwrap().account.unwrap();
    assert_eq!(kept.sign_priv, priv_key);
    assert_eq!(b64(&kept.claim_key), share.claim_key.0);
}

/// architecture 4.3, the phone first: the computer registers its keys, asks my paired phones,
/// and takes the keys only when they are the ones my list is signed with.
#[tokio::test]
async fn phone_first_the_computer_asks_and_takes_the_keys() {
    let srv = new_srv();
    let mut phone = Phone::new(ALICE, ALICE_PHONE);
    phone.create_account(&srv);
    let mut c = pc(&srv, ALICE, ALICE_PC1, &[ALICE_PHONE]);
    assert_eq!(c.node.bootstrap(T0).await, Status::NeedKeys);
    // Keys that are not the list's: refused, logged.
    let wrong = PeopleKeysShare {
        account_sign_priv: pocketpane_protocol::sync::Secret(b64(&random32().unwrap())),
        profile_key: pocketpane_protocol::sync::Secret(b64(&random32().unwrap())),
        claim_key: pocketpane_protocol::sync::Secret(b64(&random32().unwrap())),
        device_list_version: 1,
        profile_version: None,
    };
    c.node.phone_keys_share(ALICE_PHONE, &wrong, T0).await;
    assert_eq!(c.node.status(), Status::NeedKeys);
    assert!(
        c.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "keys_not_the_lists")
    );
    phone.hand_keys(&srv, &mut c).await;
    assert_eq!(c.node.status(), Status::Ready);
    let list = srv.lock().unwrap().lists[ALICE].clone();
    assert!(
        list["devices"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["device_id"] == ALICE_PC1)
    );
    // Started again (a restart): ready at once, nothing asked.
    let before = c.phones.sent.lock().unwrap().len();
    let mut again = Pc {
        node: Node::new(
            FakeApi {
                srv: srv.clone(),
                account: ALICE.into(),
                device: ALICE_PC1.into(),
            },
            c.phones.clone(),
            PeopleDb::memory().unwrap(),
            Box::new(c.keys.clone()),
            ALICE_PC1,
            "Test Mac",
            "1.1.0",
        ),
        keys: c.keys.clone(),
        phones: c.phones.clone(),
    };
    assert_eq!(again.node.bootstrap(T0).await, Status::Ready);
    assert_eq!(again.phones.sent.lock().unwrap().len(), before);
}

/// CC-215, CC-415, CC-168: every device of mine gets its own copy and keeps it; what one of my
/// computers says goes to the other person and, as a copy, to my other devices.
#[tokio::test]
async fn every_computer_gets_its_own_copy() {
    let (srv, phone, mut pc1, mut pc2, mut bob) = world().await;
    bob.node
        .say(ALICE, "Meeting at three this afternoon", None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    assert_eq!(
        texts(&bob, ALICE),
        vec![(
            "out".into(),
            "sent".into(),
            "Meeting at three this afternoon".into()
        )]
    );
    assert_eq!(pc1.node.poll(now(&srv)).await.unwrap(), 1);
    assert_eq!(pc2.node.poll(now(&srv)).await.unwrap(), 1);
    for c in [&pc1, &pc2] {
        assert_eq!(
            texts(c, BOB),
            vec![(
                "in".into(),
                "ok".into(),
                "Meeting at three this afternoon".into()
            )]
        );
    }
    assert_eq!(phone.read(&srv).len(), 1, "the phone got its copy too");
    later(&srv, 1000);
    pc1.node.say(BOB, "OK", None, now(&srv)).unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(now(&srv)).await.unwrap();
    pc2.node.poll(now(&srv)).await.unwrap();
    assert_eq!(texts(&bob, ALICE).last().unwrap().2, "OK");
    // On the other computer: my own words, in Bob's conversation, as sent by me.
    let mine = pc2.node.db().conversation(BOB);
    assert_eq!(mine.len(), 2);
    assert_eq!(mine[1].dir, "out");
    assert_eq!(mine[1].from_account, ALICE);
    assert_eq!(mine[1].from_device.as_deref(), Some(ALICE_PC1));
    let on_phone = phone.read(&srv);
    assert_eq!(on_phone.len(), 2);
    assert_eq!(
        on_phone[1].0.to_account, BOB,
        "a self copy is addressed to the other person"
    );
    // Acknowledged up to what was kept.
    let acked = srv.lock().unwrap().acked.get(ALICE_PC2).copied().unwrap();
    assert!(acked > 0);
}

/// Which language I read: what my phone says about a matter carries it (a tap on "Accept" is enough,
/// right after the phone's language changed); another computer of mine says the Mac's, which is not it.
#[tokio::test]
async fn my_phones_language_is_the_phones() {
    use pocketpane_core::clone::words::{self, Lang};
    let (srv, phone, mut pc1, mut pc2, _bob) = world().await;
    let tap = |lang: &str| {
        json!({ "type": "ask.accept", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
                "ask_id": "ask_00000000000000000000000f", "role": "taker", "by": "human",
                "seen_event_id": "m_0000000000000000000000f0", "lang": lang })
    };
    // Nobody told this computer: what goes to others does not claim a language for me.
    let lang_of = |p: &Pc| {
        p.node
            .db()
            .about(BOB, "ask_00000000000000000000000f")
            .into_iter()
            .filter_map(|m| m.plain)
            .next_back()
            .unwrap()["lang"]
            .clone()
    };
    let mut quiet = tap("en");
    quiet.as_object_mut().unwrap().remove("lang");
    pc1.node
        .queue(BOB, quiet.clone(), "none", vec![], None, now(&srv))
        .unwrap();
    assert!(lang_of(&pc1).is_null(), "a guess is not told");
    words::mine_is(pc1.node.db(), "zh-Hans").unwrap();
    pc1.node
        .queue(BOB, quiet, "none", vec![], None, now(&srv))
        .unwrap();
    assert_eq!(lang_of(&pc1), "zh-CN");
    phone.send_copy(
        &srv,
        ("ask", BOB),
        ALICE_PC1,
        tap("en"),
        "m_0000000000000000000000f1",
        901,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(words::owner(pc1.node.db()), Lang::En);
    assert_eq!(words::window(pc1.node.db()), Lang::Zh);
    pc2.node
        .queue(BOB, tap("zh-CN"), "none", vec![], None, now(&srv))
        .unwrap();
    pc2.node.flush(now(&srv)).await;
    assert!(pc1.node.poll(now(&srv)).await.unwrap() > 0);
    assert_eq!(words::owner(pc1.node.db()), Lang::En, "a Mac's, not mine");
}

/// The same message twice (the server sent it again, or a copy came back): kept once.
#[tokio::test]
async fn the_same_message_twice_is_kept_once() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    bob.node.say(ALICE, "once", None, now(&srv)).unwrap();
    bob.node.flush(now(&srv)).await;
    let first = srv.lock().unwrap().inbox[ALICE_PC1][0].clone();
    srv.lock()
        .unwrap()
        .deliver(ALICE_PC1, first["envelope"].clone(), "e2e");
    assert_eq!(pc1.node.poll(now(&srv)).await.unwrap(), 2, "both read");
    assert_eq!(texts(&pc1, BOB).len(), 1, "one kept");
    assert!(pc1.node.poll(now(&srv)).await.unwrap() == 0);
}

/// protocol-people 2: a sender's running numbers. A rewind is dropped; a skip is remembered and
/// shows "may have missed one" after 10 minutes; the late one still comes in.
#[tokio::test]
async fn running_numbers_rewind_and_skip() {
    let (srv, _phone, mut pc1, _pc2, bob) = world().await;
    let say = |t: &str| json!({ "type": "chat.say", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z", "text": t, "by": "human" });
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_000000000000000000000001",
        1,
        say("one"),
        |_| {},
    );
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_000000000000000000000004",
        4,
        say("four"),
        |_| {},
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(texts(&pc1, BOB).len(), 2);
    // 3 comes late: taken. 3 again under another id: a rewind, dropped.
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_000000000000000000000003",
        3,
        say("three"),
        |_| {},
    );
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_00000000000000000000000f",
        3,
        say("replay"),
        |_| {},
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    let got: Vec<String> = texts(&pc1, BOB).into_iter().map(|t| t.2).collect();
    assert_eq!(got, vec!["one", "four", "three"]);
    assert!(pc1.node.db().security_log().iter().any(|l| l.1 == "rewind"));
    // 2 never came: after 10 minutes one line.
    pc1.node.note_gaps(later(&srv, 9 * 60_000)).unwrap();
    assert!(
        pc1.node
            .db()
            .conversation(BOB)
            .iter()
            .all(|m| m.status != "gap")
    );
    pc1.node.note_gaps(later(&srv, 2 * 60_000)).unwrap();
    pc1.node.note_gaps(later(&srv, 60_000)).unwrap();
    let gaps: Vec<_> = pc1
        .node
        .db()
        .conversation(BOB)
        .into_iter()
        .filter(|m| m.status == "gap")
        .collect();
    assert_eq!(gaps.len(), 1, "one line, not one per look");
    assert_eq!(gaps[0].plain.as_ref().unwrap()["dev_seq"], json!([2]));
    // It comes after all: taken.
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_000000000000000000000002",
        2,
        say("two"),
        |_| {},
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert!(texts(&pc1, BOB).iter().any(|t| t.2 == "two"));
}

/// A bad signature is not kept; three in a row from one device: "the other person's device key has changed". One
/// not readable here (sealed to another key): kept as "one message cannot be received", no content.
#[tokio::test]
async fn bad_signatures_and_unreadable() {
    let (srv, _phone, mut pc1, _pc2, bob) = world().await;
    let say = json!({ "type": "chat.say", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z", "text": "x", "by": "human" });
    for (i, id) in [
        "m_0000000000000000000000a1",
        "m_0000000000000000000000a2",
        "m_0000000000000000000000a3",
    ]
    .iter()
    .enumerate()
    {
        craft(
            &srv,
            &bob,
            BOB,
            ALICE,
            ALICE_PC1,
            id,
            i as u64 + 1,
            say.clone(),
            |e| e.sent_at = "2027-01-01T00:00:00.000Z".into(),
        );
    }
    pc1.node.poll(now(&srv)).await.unwrap();
    // Nothing of them kept, one line each "one message cannot be received, ask them to resend".
    let c = pc1.node.db().conversation(BOB);
    assert_eq!(c.len(), 3);
    assert!(c.iter().all(|m| m.status == "unreadable"
        && m.plain.as_ref().unwrap() == &json!({ "unreadable": "bad_sig" })
        && m.msg_id.starts_with("badsig:")));
    assert_eq!(pc1.node.db().contact(BOB).unwrap().1, 1);
    assert_eq!(
        pc1.node
            .db()
            .security_log()
            .iter()
            .filter(|l| l.1 == "bad_sig")
            .count(),
        3
    );
    // Sealed to another key id: signed fine, not readable.
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000b1",
        4,
        say,
        |_| {},
    );
    {
        let mut s = srv.lock().unwrap();
        let it = s.inbox.get_mut(ALICE_PC1).unwrap().last_mut().unwrap();
        // Re-seal is not possible here; spoil the body after signing would break the signature, so
        // flip the key id and sign again with Bob's key.
        let mut e: PeopleEnvelope = serde_json::from_value(it["envelope"].clone()).unwrap();
        e.key_id = "AAAAAAAAAAAA".into();
        let k = bob.keys.load().unwrap().unwrap();
        let input = pocketpane_crypto::people::sig_input(
            &e,
            &unb64(&e.nonce).unwrap(),
            &unb64(&e.body).unwrap(),
        );
        e.sig = b64(&pocketpane_crypto::people::sign_bytes(&k.sign_priv, &input));
        it["envelope"] = serde_json::to_value(&e).unwrap();
    }
    pc1.node.poll(now(&srv)).await.unwrap();
    let c = pc1.node.db().conversation(BOB);
    assert_eq!(c.len(), 4);
    assert_eq!(c[3].status, "unreadable");
    assert_eq!(
        c[3].plain.as_ref().unwrap(),
        &json!({ "unreadable": "wrong_key" })
    );
    // An envelope of a newer version: not looked into, logged, nothing breaks.
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000b2",
        5,
        json!({ "type": "chat.say", "schema": 1, "text": "v2", "by": "human" }),
        |e| e.v = 2,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(pc1.node.db().conversation(BOB).len(), 4);
    assert!(
        pc1.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "unknown_envelope_version")
    );
}

/// CC-438: a type and fields this build does not know are kept as they came (passed on to a new
/// device in the history unchanged); a newer schema does not break anything.
#[tokio::test]
async fn unknown_types_and_fields_are_kept() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let plain =
        json!({ "type": "chat.sticker", "schema": 2, "sticker": "🎉", "future": { "a": [1, 2] } });
    bob.node
        .queue(ALICE, plain.clone(), "people_msg", vec![], None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let mut said =
        json!({ "type": "chat.say", "text": "new field", "by": "human", "mood": "glad" });
    said["context"] = json!({ "ask_id": "ask_123", "project_name": "the website" });
    bob.node
        .queue(ALICE, said, "people_msg", vec![], None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    let c = pc1.node.db().conversation(BOB);
    assert_eq!(c.len(), 2);
    assert_eq!(c[0].r#type.as_deref(), Some("chat.sticker"));
    assert_eq!(
        c[0].plain.as_ref().unwrap()["future"],
        json!({ "a": [1, 2] })
    );
    assert_eq!(c[0].plain.as_ref().unwrap()["schema"], 2);
    assert_eq!(c[1].plain.as_ref().unwrap()["mood"], "glad");
    // CC-405, CC-182: hung on the matter, the same row the window and the conversation read.
    let about = pc1.node.db().about(BOB, "ask_123");
    assert_eq!(about.len(), 1);
    assert_eq!(about[0].msg_id, c[1].msg_id);
    assert!(pc1.node.db().about("web:thr_1", "ask_123").is_empty());
}

/// CC-415: a new device of mine asks for the history; my computer answers with what was said,
/// the new one keeps it all (the same messages, the same ids).
#[tokio::test]
async fn history_for_a_new_device() {
    let srv = new_srv();
    let mut pc1 = pc(&srv, ALICE, ALICE_PC1, &[ALICE_PHONE]);
    assert_eq!(pc1.node.bootstrap(T0).await, Status::Ready);
    let mut bob = pc(&srv, BOB, BOB_PC, &[]);
    bob.node.bootstrap(T0).await;
    // Bob's profile key, as a contact sends it (so names and pictures open).
    let bk = bob.keys.load().unwrap().unwrap().account.unwrap();
    let bob_profile = b64(&bk.profile_key);
    bob.node
        .queue(
            ALICE,
            json!({ "type": "contact.hello", "profile_key": bob_profile, "profile_version": 3,
                    "account_sign_fpr": account_fpr(&sign_public(&bk.sign_priv)), "caps": ["people/1", "ask/1"] }),
            "people_msg",
            vec![],
            None,
            T0,
        )
        .unwrap();
    bob.node.flush(T0).await;
    for i in 0..230 {
        later(&srv, 1000);
        if i % 2 == 0 {
            bob.node
                .say(ALICE, &format!("sentence {i}"), None, now(&srv))
                .unwrap();
            bob.node.flush(now(&srv)).await;
        } else {
            pc1.node
                .say(BOB, &format!("sentence {i}"), None, now(&srv))
                .unwrap();
            pc1.node.flush(now(&srv)).await;
        }
    }
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(pc1.node.db().conversation(BOB).len(), 231);
    assert_eq!(
        pc1.node.db().contact(BOB).unwrap().0["profile_key"],
        json!(bob_profile)
    );
    // The phone came later and took the keys from this computer.
    let phone = Phone::new(ALICE, ALICE_PHONE);
    phone.register(&srv);
    pc1.node
        .phone_keys_request(ALICE_PHONE, &phone.box_pub(), &phone.sign_pub(), now(&srv))
        .await;
    // A second computer, keys from... the computer is played by pc1 here: its list now has the
    // phone; pc2 asks the phone, which the test plays with the keys pc1 shared.
    let share = match &pc1.phones.sent.lock().unwrap()[0].1 {
        ToPhone::PeopleKeysShare(s) => s.clone(),
        m => panic!("{m:?}"),
    };
    let phone = Phone {
        account_keys: Some((
            key32(&share.account_sign_priv.0).unwrap(),
            key32(&share.profile_key.0).unwrap(),
            key32(&share.claim_key.0).unwrap(),
        )),
        ..phone
    };
    let mut pc2 = pc(&srv, ALICE, ALICE_PC2, &[ALICE_PHONE]);
    assert_eq!(pc2.node.bootstrap(now(&srv)).await, Status::NeedKeys);
    phone.hand_keys(&srv, &mut pc2).await;
    assert_eq!(pc2.node.status(), Status::Ready);
    assert!(pc2.node.db().conversation(BOB).is_empty());
    pc2.node.request_history(None, now(&srv)).unwrap();
    pc2.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    // Queued, not sent yet: the profile key only in Bob's row, not in the outbox.
    assert_eq!(pc1.node.db().all_text().matches(&bob_profile).count(), 1);
    pc1.node.flush(now(&srv)).await;
    let batches: Vec<Value> = phone
        .read(&srv)
        .into_iter()
        .filter(|(_, p)| p["type"] == "self.history.batch")
        .map(|(_, p)| p)
        .collect();
    assert!(batches.len() >= 2, "230 lines go in more than one batch");
    assert!(
        batches
            .iter()
            .all(|b| b["items"].as_array().unwrap().len() <= 200)
    );
    assert!(batches.iter().all(|b| b.to_string().len() < 42 * 1024));
    assert_eq!(batches.last().unwrap()["more"], false);
    pc2.node.poll(now(&srv)).await.unwrap();
    let a: Vec<String> = pc1
        .node
        .db()
        .conversation(BOB)
        .into_iter()
        .map(|m| m.msg_id)
        .collect();
    let b: Vec<String> = pc2
        .node
        .db()
        .conversation(BOB)
        .into_iter()
        .map(|m| m.msg_id)
        .collect();
    assert_eq!(a, b);
    let mine = pc2
        .node
        .db()
        .conversation(BOB)
        .into_iter()
        .filter(|m| m.dir == "out")
        .count();
    assert_eq!(mine, 115);
    // The new computer opens Bob's name and picture: his row came along.
    assert_eq!(
        pc2.node.db().contact(BOB).unwrap().0["profile_key"],
        json!(bob_profile)
    );
}

/// architecture 0.3, 13.3: the server is told only that this computer is online (`{}`); whether
/// someone uses it goes end to end to my own devices, on a fixed beat of 5 minutes whenever it
/// is online (used or not), so when it is sent tells the server nothing.
#[tokio::test]
async fn presence_says_only_online() {
    let (srv, phone, mut pc1, mut pc2, _bob) = world().await;
    pc1.node.tick(true, now(&srv)).await;
    pc1.node.tick(true, later(&srv, 10_000)).await;
    pc1.node.tick(true, later(&srv, 61_000)).await;
    pc1.node.tick(true, later(&srv, 3 * 60_000)).await;
    {
        let s = srv.lock().unwrap();
        let pres: Vec<&Value> = s
            .presence
            .iter()
            .filter(|(d, _)| d == ALICE_PC1)
            .map(|(_, b)| b)
            .collect();
        assert_eq!(pres.len(), 3, "once a minute");
        // Only online, and whether my phone is to wait while I am here (the contacts spec;
        // nobody set it here: false).
        assert!(pres.iter().all(|b| **b == json!({ "hold_push": false })));
        assert!(
            !s.calls
                .iter()
                .any(|(_, _, p)| p.contains("active") || p.contains("clone/online"))
        );
    }
    let active = || -> Vec<Value> {
        phone
            .read(&srv)
            .into_iter()
            .filter(|(_, p)| p["type"] == "self.pc.active")
            .map(|(_, p)| p)
            .collect()
    };
    assert_eq!(active().len(), 1, "every 5 minutes");
    assert_eq!(active()[0]["device_id"], ALICE_PC1);
    assert_eq!(active()[0]["in_use"], 1);
    pc1.node.tick(true, later(&srv, 60_000)).await;
    assert_eq!(active().len(), 2);
    // Nobody uses it: still on the beat, saying so.
    pc1.node.tick(false, later(&srv, 5 * 60_000)).await;
    pc1.node.tick(false, later(&srv, 5 * 60_000)).await;
    let a = active();
    assert_eq!(a.len(), 4);
    assert_eq!(a[2]["in_use"], 0);
    assert_eq!(a[3]["in_use"], 0);
    assert!(a[3]["last_active_at"].is_string(), "when it was last used");
    // My other computer, never used since it started: the start time, just as long.
    pc2.node.tick(false, now(&srv)).await;
    // Used or not, the envelopes are just as long (the server sees the length).
    let all: Vec<(PeopleEnvelope, Value)> = phone
        .read(&srv)
        .into_iter()
        .filter(|(_, p)| p["type"] == "self.pc.active")
        .collect();
    assert_eq!(all.len(), 5);
    assert!(
        all.iter()
            .any(|(e, p)| e.from_device == ALICE_PC2 && p["in_use"] == 0)
    );
    let lens: BTreeSet<usize> = all
        .iter()
        .map(|(e, _)| serde_json::to_string(e).unwrap().len())
        .collect();
    assert_eq!(lens.len(), 1, "one length for all: {lens:?}");
    // My other computer keeps it as my own devices' data.
    pc2.node.poll(now(&srv)).await.unwrap();
    assert!(
        pc2.node
            .db()
            .self_meta(&format!("self.pc.active|{ALICE_PC1}"))
            .is_some()
    );
}

/// A contact's account key changed (another key than the one first seen): nothing is taken from
/// the new key until the person accepts it; what came meanwhile is kept as it came and taken in
/// then (fix 4, architecture 4.2).
#[tokio::test]
async fn a_changed_account_key_is_refused_until_accepted() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    bob.node.say(ALICE, "old key", None, now(&srv)).unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    // Bob reset his keys: a new account key, a new computer.
    let mut bob2 = pc(&srv, BOB, "d_b2b2b2b2b2b2b2b2b2b2b2b2", &[]);
    {
        let mut s = srv.lock().unwrap();
        s.account_keys.remove(BOB);
        s.lists.remove(BOB);
    }
    assert_eq!(bob2.node.bootstrap(now(&srv)).await, Status::Ready);
    later(&srv, 1000);
    bob2.node.say(ALICE, "new key", None, now(&srv)).unwrap();
    bob2.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(texts(&pc1, BOB).len(), 1, "not taken");
    assert_eq!(pc1.node.db().held(BOB).len(), 1, "kept as it came");
    assert_eq!(pc1.node.db().contact(BOB).unwrap().1, 2);
    // What I say meanwhile waits ("I can send as usual"), and goes after "Got it".
    pc1.node
        .say(BOB, "let me say one thing first", None, now(&srv))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    assert_eq!(texts(&pc1, BOB).last().unwrap().1, "sending");
    assert!(
        pc1.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "account_key_changed")
    );
    assert_eq!(pc1.node.accept_new_key(BOB, now(&srv)).await.unwrap(), 1);
    assert!(
        texts(&pc1, BOB).iter().any(|t| t.2 == "new key"),
        "taken in now"
    );
    assert!(pc1.node.db().held(BOB).is_empty());
    pc1.node.flush(now(&srv)).await;
    assert!(
        texts(&pc1, BOB)
            .iter()
            .any(|t| t.2 == "let me say one thing first" && t.1 == "sent")
    );
    bob2.node.poll(now(&srv)).await.unwrap();
    assert!(
        texts(&bob2, ALICE)
            .iter()
            .any(|t| t.2 == "let me say one thing first")
    );
    later(&srv, 1000);
    bob2.node.say(ALICE, "and now", None, now(&srv)).unwrap();
    bob2.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(texts(&pc1, BOB).last().unwrap().2, "and now");
}

/// My phone scanned Bob's code in person and the server gave another key than the one on his
/// screen: nothing to him or from him until a code that fits is scanned (architecture 2.4).
#[tokio::test]
async fn a_scanned_code_that_does_not_fit_stops_everything() {
    let (srv, _phone, mut pc1, mut pc2, mut bob) = world().await;
    let tell = |fpr: String, now: i64| json!({ "type": "self.contact.meta", "peer": BOB, "scanned_fpr": [fpr], "updated_at": pocketpane_ledger::iso(now as u64) });
    // My other device says what was scanned (here: my other computer in the phone's place).
    let t = now(&srv);
    pc2.node
        .queue(ALICE, tell("0".repeat(32), t), "none", vec![], None, t)
        .unwrap();
    pc2.node.flush(t).await;
    pc1.node.poll(t).await.unwrap();
    later(&srv, 1000);
    bob.node
        .say(ALICE, "(said by the man in the middle)", None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    assert!(texts(&pc1, BOB).is_empty(), "not taken");
    assert_eq!(pc1.node.db().held(BOB).len(), 1, "kept as it came");
    pc1.node
        .say(BOB, "important words", None, now(&srv))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    assert_eq!(texts(&pc1, BOB).last().unwrap().1, "sending");
    assert_eq!(
        pc1.node
            .db()
            .security_log()
            .iter()
            .filter(|l| l.1 == "scanned_key_mismatch")
            .count(),
        1
    );
    // Scanned again in person, and it fits.
    let right = {
        let s = srv.lock().unwrap();
        let k = s.lists[BOB]["account_sign_pub"]
            .as_str()
            .unwrap()
            .to_string();
        pocketpane_crypto::people::account_fpr(&unb64(&k).unwrap())
    };
    let t = later(&srv, 1000);
    pc2.node
        .queue(ALICE, tell(right, t), "none", vec![], None, t)
        .unwrap();
    pc2.node.flush(t).await;
    pc1.node.poll(t).await.unwrap();
    pc1.node.retry_held(t).await;
    pc1.node.flush(t).await;
    let got = texts(&pc1, BOB);
    assert!(
        got.iter().any(|x| x.2 == "(said by the man in the middle)"),
        "{got:?}"
    );
    assert!(
        got.iter()
            .any(|x| x.2 == "important words" && x.1 == "sent"),
        "{got:?}"
    );
    assert_eq!(pc1.node.db().contact(BOB).unwrap().1, 0);
}

/// A message about a contact changes only the columns it carries; a new device of mine
/// is brought each contact's as one, every column with when it was changed, and what is brought never
/// covers something newer. The phone's rule with the same examples: contactMeta.test.ts.
#[tokio::test]
async fn what_i_keep_of_a_contact_column_by_column() {
    let (srv, phone, mut pc1, mut pc2, _bob) = world().await;
    let meta = |pc: &Pc, who: &str| {
        pc.node
            .db()
            .self_meta(&format!("self.contact.meta|{who}"))
            .unwrap_or(Value::Null)
    };
    let say = |mut p: Value| {
        p["type"] = json!("self.contact.meta");
        p["peer"] = json!(BOB);
        p
    };
    let seq = std::cell::Cell::new(0u32);
    let tell = |p: Value| {
        seq.set(seq.get() + 1);
        later(&srv, 1000);
        phone.send_self(
            &srv,
            ALICE_PC1,
            p,
            &format!("m_{:024x}", 0xc0de + seq.get()),
            100 + u64::from(seq.get()),
        );
    };
    tell(say(json!({ "remark": "Old Li", "tier": "receive_work" })));
    pc1.node.poll(now(&srv)).await.unwrap();
    // A phone that does not know the tier changes the note only.
    tell(say(json!({ "remark": "Li Qin" })));
    pc1.node.poll(now(&srv)).await.unwrap();
    let m = meta(&pc1, BOB);
    assert_eq!(
        (m["remark"].as_str(), m["tier"].as_str()),
        (Some("Li Qin"), Some("receive_work"))
    );
    // null clears that column alone.
    tell(say(json!({ "remark": null })));
    pc1.node.poll(now(&srv)).await.unwrap();
    let m = meta(&pc1, BOB);
    assert_eq!(
        (&m["remark"], m["tier"].as_str()),
        (&Value::Null, Some("receive_work"))
    );
    // My other computer asks for the history: the whole of it in one, under my own account.
    pc2.node.request_history(None, later(&srv, 1000)).unwrap();
    pc2.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.flush(now(&srv)).await;
    pc2.node.poll(now(&srv)).await.unwrap();
    let got = meta(&pc2, BOB);
    assert_eq!(
        (got["tier"].as_str(), &got["at"]),
        (Some("receive_work"), &m["at"])
    );
    // Brought older than what is here: not taken; a column that is missing is.
    let item = |p: Value, at: i64| json!({ "msg_id": format!("m_{at:024x}"), "server_ms": at, "from_account": ALICE, "from_device": ALICE_PC2, "plain": p });
    let old = json!({ "type": "self.history.batch", "request_id": "hr_9", "peer": ALICE, "more": false, "items": [
        item(say(json!({ "tier": "me", "scanned_fpr": ["ab".repeat(16)], "at": { "tier": 5, "scanned_fpr": 5 } })), 5) ] });
    tell(old);
    pc1.node.poll(now(&srv)).await.unwrap();
    let m = meta(&pc1, BOB);
    assert_eq!(m["tier"], "receive_work");
    assert_eq!(m["scanned_fpr"], json!(["ab".repeat(16)]));
}

/// protocol-people 3.2 with this computer as the old device: a new phone asks, the computer
/// challenges, both show the same 6 digits, the person allows it here, the phone gets the keys.
#[tokio::test]
async fn a_new_device_joins_through_this_computer() {
    let (srv, _phone, mut pc1, _pc2, _bob) = world().await;
    pc1.node.set_answer_joins(true);
    let newp = Phone::new(ALICE, ALICE_PHONE2);
    newp.register(&srv);
    let nonce_b = [7u8; 32];
    let join = json!({ "type": "self.device.join", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
                       "device_name": "New iPhone", "box_pub": newp.box_pub(), "sign_pub": newp.sign_pub(),
                       "caps": ["people/1", "ask/1"], "commit": pocketpane_crypto::people::join_commit(&nonce_b) });
    newp.send_self(&srv, ALICE_PC1, join, "m_00000000000000000000j01n", 1);
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.flush(now(&srv)).await;
    let got = newp.read(&srv);
    let (_, ch) = got
        .iter()
        .find(|(_, p)| p["type"] == "self.device.challenge")
        .expect("challenged");
    let nonce_a = unb64(ch["nonce_a"].as_str().unwrap()).unwrap();
    newp.send_self(
        &srv,
        ALICE_PC1,
        json!({ "type": "self.device.reveal", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
        "join_msg_id": "m_00000000000000000000j01n", "nonce_b": b64(&nonce_b) }),
        "m_0000000000000000000re4ea1",
        2,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    let waiting = pc1.node.joins_waiting();
    let code = join_code(
        &box_public(&newp.sec.box_priv),
        &sign_public(&newp.sec.sign_priv),
        &nonce_a,
        &nonce_b,
    );
    assert_eq!(
        waiting,
        vec![(
            "m_00000000000000000000j01n".to_string(),
            "New iPhone".to_string(),
            code
        )]
    );
    pc1.node
        .approve_join("m_00000000000000000000j01n", now(&srv))
        .await
        .unwrap();
    // Fix 7: queued with a mark only; no key anywhere in the ledger, before or after sending.
    let k = pc1.keys.load().unwrap().unwrap().account.unwrap();
    let secrets = [b64(&k.sign_priv), b64(&k.profile_key), b64(&k.claim_key)];
    let text = pc1.node.db().all_text();
    assert!(
        text.contains("self.device.welcome"),
        "the welcome is in the outbox"
    );
    assert!(secrets.iter().all(|x| !text.contains(x.as_str())));
    pc1.node.flush(now(&srv)).await;
    let text = pc1.node.db().all_text();
    assert!(secrets.iter().all(|x| !text.contains(x.as_str())));
    let list = srv.lock().unwrap().lists[ALICE].clone();
    assert!(
        list["devices"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["device_id"] == ALICE_PHONE2)
    );
    // Contacts read this list: no device's name in it, the phone's old list («iPhone») put right
    // with the rest, only whether each is a phone or a computer.
    for d in list["devices"].as_array().unwrap() {
        assert_eq!(d["name"], d["kind"], "{d}");
    }
    let got = newp.read(&srv);
    let (_, w) = got
        .iter()
        .find(|(_, p)| p["type"] == "self.device.welcome")
        .expect("welcomed");
    let k = pc1.keys.load().unwrap().unwrap().account.unwrap();
    assert_eq!(w["account_sign_priv"], b64(&k.sign_priv));
    assert_eq!(w["profile_version"], 5, "the version goes with the keys");
    assert_eq!(w["device_list_version"], list["version"]);
    // The keys are not kept in the ledger's copy of the message.
    let kept = pc1.node.db().conversation(ALICE);
    assert!(
        kept.iter()
            .all(|m| m.plain.as_ref().unwrap().get("account_sign_priv").is_none())
    );
}

/// protocol-people 3.2 with this computer as the new device (no phone at hand): it asks my other
/// devices, one of them challenges, both show the same 6 numbers, the keys come in a welcome.
#[tokio::test]
async fn this_computer_joins_through_another_device() {
    let srv = new_srv();
    let mut pc1 = pc(&srv, ALICE, ALICE_PC1, &[]);
    assert_eq!(pc1.node.bootstrap(T0).await, Status::Ready);
    pc1.node.set_answer_joins(true);
    let mut pc2 = pc(&srv, ALICE, ALICE_PC2, &[]);
    assert_eq!(pc2.node.bootstrap(T0).await, Status::NeedKeys);
    let id = pc2.node.start_join(T0).unwrap();
    pc2.node.flush(T0).await;
    pc1.node.poll(T0).await.unwrap();
    pc1.node.flush(T0).await;
    pc2.node.poll(T0).await.unwrap();
    pc2.node.flush(T0).await;
    pc1.node.poll(T0).await.unwrap();
    let waiting = pc1.node.joins_waiting();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].0, id);
    assert_eq!(
        Some(waiting[0].2.clone()),
        pc2.node.my_join_code(),
        "the same 6 numbers on both"
    );
    pc1.node.approve_join(&id, T0).await.unwrap();
    pc1.node.flush(T0).await;
    pc2.node.poll(T0).await.unwrap();
    assert_eq!(pc2.node.status(), Status::Ready);
    assert_eq!(
        pc2.keys.load().unwrap().unwrap().account.unwrap().sign_priv,
        pc1.keys.load().unwrap().unwrap().account.unwrap().sign_priv
    );
    // Now Bob's words reach both.
    let mut bob = pc(&srv, BOB, BOB_PC, &[]);
    bob.node.bootstrap(T0).await;
    bob.node.say(ALICE, "did both get this", None, T0).unwrap();
    bob.node.flush(T0).await;
    pc1.node.poll(T0).await.unwrap();
    pc2.node.poll(T0).await.unwrap();
    assert_eq!(texts(&pc1, BOB), texts(&pc2, BOB));
    assert_eq!(texts(&pc2, BOB).len(), 1);
}

/// A join whose reveal does not match its commit: void, logged, nothing to allow.
#[tokio::test]
async fn a_join_with_the_wrong_nonce_is_void() {
    let (srv, _phone, mut pc1, _pc2, _bob) = world().await;
    pc1.node.set_answer_joins(true);
    let newp = Phone::new(ALICE, ALICE_PHONE2);
    newp.register(&srv);
    let join = json!({ "type": "self.device.join", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
                       "device_name": "New iPhone", "box_pub": newp.box_pub(), "sign_pub": newp.sign_pub(),
                       "caps": ["people/1"], "commit": pocketpane_crypto::people::join_commit(&[1u8; 32]) });
    newp.send_self(&srv, ALICE_PC1, join, "m_00000000000000000000j02n", 1);
    pc1.node.poll(now(&srv)).await.unwrap();
    newp.send_self(
        &srv,
        ALICE_PC1,
        json!({ "type": "self.device.reveal", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
        "join_msg_id": "m_00000000000000000000j02n", "nonce_b": b64(&[2u8; 32]) }),
        "m_0000000000000000000re4ea2",
        2,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert!(pc1.node.joins_waiting().is_empty());
    assert!(
        pc1.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "join_commit_mismatch")
    );
    assert!(
        pc1.node
            .approve_join("m_00000000000000000000j02n", now(&srv))
            .await
            .is_err()
    );
}

/// What the server answers: 404 unreachable, 429 a daily limit (given up, marked); 429 rate and
/// a network failure (tried again, the next one to the same person waits behind it).
#[tokio::test]
async fn what_the_server_answers_when_sending() {
    let (srv, _phone, mut pc1, _pc2, _bob) = world().await;
    pc1.node
        .say(
            "a_cccccccccccccccccccccccc",
            "no such person",
            None,
            now(&srv),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    assert_eq!(
        texts(&pc1, "a_cccccccccccccccccccccccc")[0].1,
        "unreachable"
    );
    srv.lock().unwrap().force_send = Some((429, "daily_peer_limit"));
    pc1.node.say(BOB, "too many", None, now(&srv)).unwrap();
    pc1.node.flush(now(&srv)).await;
    assert_eq!(texts(&pc1, BOB)[0].1, "limit");
    srv.lock().unwrap().force_send = Some((429, "rate"));
    pc1.node
        .say(BOB, "first sentence", None, later(&srv, 1))
        .unwrap();
    pc1.node
        .say(BOB, "second sentence", None, later(&srv, 1))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    let st: Vec<String> = texts(&pc1, BOB).into_iter().map(|t| t.1).collect();
    assert_eq!(
        st,
        vec!["limit", "sending", "sending"],
        "the second waits behind the first"
    );
    pc1.node.flush(later(&srv, 31_000)).await;
    let st: Vec<String> = texts(&pc1, BOB).into_iter().map(|t| t.1).collect();
    assert_eq!(st, vec!["limit", "sent", "sent"]);
    // Bob's computer counts them in order.
    let s = srv.lock().unwrap();
    let seqs: Vec<u64> = s.inbox[BOB_PC]
        .iter()
        .map(|it| {
            let e: PeopleEnvelope =
                serde_json::from_slice(&unb64(it["envelope"].as_str().unwrap()).unwrap()).unwrap();
            e.dev_seq
        })
        .collect();
    assert_eq!(
        seqs,
        vec![1, 2],
        "the one given up gave its number back; in order"
    );
}

/// Everybody of theirs went back to an old version: the words are kept ("the words are kept, they arrive when he
/// updates") whether this computer's copy of their list is from before or after, and go by
/// themselves once they have updated.
#[tokio::test]
async fn words_wait_until_they_have_updated() {
    let (srv, phone, mut pc1, _pc2, mut bob) = world().await;
    bob.node
        .say(ALICE, "say one thing first", None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let before = srv.lock().unwrap().listed(ALICE);
    let mut old = before.clone();
    for d in &mut old {
        d["caps"] = json!([]);
    }
    phone.put_list(&srv, old);
    bob.node
        .say(ALICE, "yours is out of date", None, now(&srv))
        .unwrap();
    // The list kept is from before, then it is the old version's.
    for _ in 0..2 {
        bob.node.flush(later(&srv, 301_000)).await;
        assert_eq!(texts(&bob, ALICE)[1].1, "needs_update");
    }
    phone.put_list(&srv, before);
    bob.node.flush(later(&srv, 301_000)).await;
    assert_eq!(texts(&bob, ALICE)[1].1, "sent");
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(texts(&pc1, BOB)[1].2, "yours is out of date");
}

/// A retract within two minutes takes the words away (17.9).
#[tokio::test]
async fn a_retract_takes_the_words_away() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let id = bob
        .node
        .say(ALICE, "sent by mistake", None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    later(&srv, 30_000);
    bob.node
        .queue(
            ALICE,
            json!({ "type": "chat.retract", "target_msg_id": id }),
            "none",
            vec![],
            None,
            now(&srv),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    let m = pc1.node.db().message(BOB, &id).unwrap();
    assert_eq!(m.status, "retracted");
    assert!(m.plain.unwrap().get("text").is_none());
}

/// protocol-people 9: the web channel, sealed by the server with its web keys, in the thread's
/// own conversation; anything else from it refused.
#[tokio::test]
async fn the_web_channel() {
    let srv = new_srv();
    let web = DeviceSecrets {
        box_priv: random32().unwrap(),
        sign_priv: random32().unwrap(),
    };
    let (wb, ws) = (
        b64(&box_public(&web.box_priv)),
        b64(&sign_public(&web.sign_priv)),
    );
    srv.lock().unwrap().web = Some((
        DeviceSecrets {
            box_priv: web.box_priv,
            sign_priv: web.sign_priv,
        },
        wb,
        ws,
    ));
    let mut c = pc(&srv, ALICE, ALICE_PC1, &[]);
    assert_eq!(c.node.bootstrap(T0).await, Status::Ready);
    let my_box = key32(&srv.lock().unwrap().keys[ALICE_PC1].box_pub).unwrap();
    let seal = |id: &str, plain: Value| {
        let e = seal_envelope(
            SealHead {
                msg_id: id.into(),
                kind: "chat".into(),
                from_account: "svc:web".into(),
                from_device: "svc:web".into(),
                to_account: ALICE.into(),
                to_device: ALICE_PC1.into(),
                sent_at: "2026-12-10T00:00:00.000Z".into(),
                dev_seq: 0,
                servers: None,
            },
            plain.to_string().as_bytes(),
            &web,
            &my_box,
        )
        .unwrap();
        json!(b64(&serde_json::to_vec(&e).unwrap()))
    };
    let ok = seal(
        "m_0000000000000000000000c1",
        json!({ "type": "chat.say", "schema": 1, "text": "hello", "by": "human", "web": { "thread_id": "thr_1" },
                "context": { "ask_id": "ask_same" } }),
    );
    let bad = seal(
        "m_0000000000000000000000c2",
        json!({ "type": "chat.say", "schema": 1, "text": "no thread", "by": "human" }),
    );
    srv.lock().unwrap().deliver(ALICE_PC1, ok, "server");
    srv.lock().unwrap().deliver(ALICE_PC1, bad, "server");
    c.node.poll(T0).await.unwrap();
    assert_eq!(
        texts(&c, "web:thr_1"),
        vec![("in".into(), "ok".into(), "hello".into())]
    );
    assert!(
        c.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "web_refused")
    );
    // "stop receiving" tapped on the page (S6b): on the list at once, not in the conversation as words;
    // without a thread it is nobody's.
    let sample = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/samples/people/web.no_broadcast.json"
    ))
    .unwrap();
    let mut stop: Value = serde_json::from_str(&sample).unwrap();
    let thread = format!("web:{}", stop["web"]["thread_id"].as_str().unwrap());
    let refused = c.node.db().security_log().len();
    let item = seal("m_0000000000000000000000c4", stop.clone());
    srv.lock().unwrap().deliver(ALICE_PC1, item, "server");
    stop["web"] = Value::Null;
    let item = seal("m_0000000000000000000000c5", stop);
    srv.lock().unwrap().deliver(ALICE_PC1, item, "server");
    c.node.poll(T0).await.unwrap();
    use pocketpane_core::clone::reach;
    assert!(reach::stopped(c.node.db(), &thread));
    assert!(!reach::stopped(c.node.db(), "web:thr_1"));
    assert_eq!(c.node.db().security_log().len(), refused + 1);
    // Fix 8: a contact's matter with the same id is another matter.
    c.node
        .db()
        .insert_message(&Message {
            from_account: BOB.into(),
            msg_id: "m_0000000000000000000000c3".into(),
            peer: BOB.into(),
            dir: "in".into(),
            kind: "chat".into(),
            r#type: Some("chat.say".into()),
            from_device: Some(BOB_PC.into()),
            server_ms: Some(T0),
            sent_at: None,
            ask_id: Some("ask_same".into()),
            by: Some("human".into()),
            status: "ok".into(),
            plain: Some(json!({ "type": "chat.say", "text": "from the contact's side" })),
            seq: None,
            got_ms: T0,
        })
        .unwrap();
    let web = c.node.db().about("web:thr_1", "ask_same");
    assert_eq!(web.len(), 1);
    assert_eq!(web[0].peer, "web:thr_1");
    let contact = c.node.db().about(BOB, "ask_same");
    assert_eq!(contact.len(), 1);
    assert_eq!(contact[0].peer, BOB);
}

/// CC-426: the ledger file gets the contacts' tables when it is opened (also a file of an older
/// version), and opening it again changes nothing.
#[test]
fn the_ledger_file_gets_the_tables() {
    let dir = std::env::temp_dir().join(format!("pp-people-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("core.sqlite");
    {
        // A file from before contacts: only the engine's tables.
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute_batch("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);")
            .unwrap();
    }
    let db = PeopleDb::open(&path).unwrap();
    db.set_kv("x", &json!(1)).unwrap();
    drop(db);
    let _store = pocketpane_core::store::SqliteStore::open(&path).unwrap();
    let db = PeopleDb::open(&path).unwrap();
    assert_eq!(db.kv("x"), Some(json!(1)));
    let c = rusqlite::Connection::open(&path).unwrap();
    let v: i64 = c
        .query_row("SELECT max(version) FROM people_schema", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v as usize, pocketpane_core::store::PEOPLE_MIGRATIONS.len());
    let n: i64 = c
        .query_row("SELECT count(*) FROM people_schema", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, v, "each step once");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Fix 1: the account key made here is kept (marked not registered) before it is offered; an
/// answer lost on the way does not lose it, the same key is offered again (200); a 409 (another
/// device of mine was first) drops it and asks my phones.
#[tokio::test]
async fn the_first_account_key_is_kept_before_it_is_offered() {
    let srv = new_srv();
    let mut c = pc(&srv, ALICE, ALICE_PC1, &[]);
    srv.lock()
        .unwrap()
        .fail
        .push(("PUT".into(), "/v1/people/account-key".into(), 503, true));
    assert_eq!(c.node.bootstrap(T0).await, Status::Off);
    let kept = c.keys.load().unwrap().unwrap();
    assert_eq!(kept.account_note.as_deref(), Some(UNREGISTERED));
    let first = kept.account.clone().unwrap();
    assert_eq!(
        srv.lock().unwrap().account_keys[ALICE],
        first.sign_pub_b64()
    );
    assert_eq!(c.node.bootstrap(T0).await, Status::Ready);
    let kept = c.keys.load().unwrap().unwrap();
    assert_eq!(kept.account_note, None);
    assert_eq!(
        kept.account.unwrap().sign_priv,
        first.sign_priv,
        "the same key"
    );
    assert_eq!(
        srv.lock().unwrap().lists[ALICE]["account_sign_pub"],
        json!(first.sign_pub_b64())
    );
    // Another computer that sees no list yet and offers its own key: 409, dropped.
    let other = srv.lock().unwrap().lists.remove(ALICE).unwrap();
    let mut c2 = pc(&srv, ALICE, ALICE_PC2, &[ALICE_PHONE]);
    assert_eq!(c2.node.bootstrap(T0).await, Status::NeedKeys);
    let kept = c2.keys.load().unwrap().unwrap();
    assert!(kept.account.is_none());
    assert!(
        c2.phones
            .sent
            .lock()
            .unwrap()
            .iter()
            .any(|(_, m)| matches!(m, ToPhone::PeopleKeysRequest { .. }))
    );
    srv.lock().unwrap().lists.insert(ALICE.into(), other);
}

/// Fix 2: changing my list never drops my other devices: a list that cannot be fetched is an
/// error (nothing put); a list another device changed meanwhile (409) is fetched again and
/// merged, not overwritten with a higher number.
#[tokio::test]
async fn changing_my_list_keeps_my_other_devices() {
    let srv = new_srv();
    let mut phone = Phone::new(ALICE, ALICE_PHONE);
    phone.create_account(&srv);
    let mut c = pc(&srv, ALICE, ALICE_PC1, &[ALICE_PHONE, ALICE_PHONE2]);
    assert_eq!(c.node.bootstrap(T0).await, Status::NeedKeys);
    phone.hand_keys(&srv, &mut c).await;
    assert_eq!(c.node.status(), Status::Ready);
    let p2 = Phone::new(ALICE, ALICE_PHONE2);
    p2.register(&srv);
    let before = srv.lock().unwrap().lists[ALICE].clone();
    srv.lock().unwrap().fail.push((
        "GET".into(),
        format!("/v1/people/device-list/{ALICE}"),
        500,
        false,
    ));
    c.node
        .phone_keys_request(ALICE_PHONE2, &p2.box_pub(), &p2.sign_pub(), T0)
        .await;
    assert_eq!(srv.lock().unwrap().lists[ALICE], before, "nothing put");
    // A third device added by my phone at the same moment.
    let p3 = Phone::new(ALICE, "d_a8a8a8a8a8a8a8a8a8a8a8a8");
    p3.register(&srv);
    let k = phone.account_keys.unwrap();
    let mut devices = before["devices"].as_array().unwrap().clone();
    devices.push(p3.entry());
    let v = before["version"].as_i64().unwrap();
    let sneaked = sign_device_list(
        json!({ "type": "device_list", "schema": 1, "account_id": ALICE, "version": v + 1,
                "issued_at": "2026-12-10T00:00:00.000Z", "account_sign_pub": b64(&sign_public(&k.0)), "devices": devices }),
        &k.0,
    );
    srv.lock().unwrap().on_list_put = Some(Box::new(move |s: &mut Srv| {
        s.lists.insert(ALICE.into(), sneaked);
    }));
    c.node
        .phone_keys_request(ALICE_PHONE2, &p2.box_pub(), &p2.sign_pub(), T0)
        .await;
    let list = srv.lock().unwrap().lists[ALICE].clone();
    let ids: BTreeSet<String> = list["devices"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|d| d["device_id"].as_str().map(String::from))
        .collect();
    for d in [
        ALICE_PHONE,
        ALICE_PC1,
        ALICE_PHONE2,
        "d_a8a8a8a8a8a8a8a8a8a8a8a8",
    ] {
        assert!(ids.contains(d), "{d} kept in {ids:?}");
    }
    assert_eq!(list["version"], v + 2);
}

/// Fix 3: a sender's list that cannot be fetched just now is not 「not in the list」: the round
/// stops, nothing is acknowledged from there, the message comes in on the next round (3.9).
#[tokio::test]
async fn a_list_that_cannot_be_fetched_is_not_taken_as_missing() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    bob.node
        .say(ALICE, "do not lose this", None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let seq = srv.lock().unwrap().inbox[ALICE_PC1].last().unwrap()["seq"]
        .as_i64()
        .unwrap();
    srv.lock().unwrap().fail.push((
        "GET".into(),
        format!("/v1/people/device-list/{BOB}"),
        503,
        false,
    ));
    assert!(pc1.node.poll(now(&srv)).await.is_err());
    assert!(texts(&pc1, BOB).is_empty());
    assert!(
        srv.lock()
            .unwrap()
            .acked
            .get(ALICE_PC1)
            .copied()
            .unwrap_or(0)
            < seq
    );
    assert!(
        !pc1.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "unknown_device")
    );
    assert_eq!(pc1.node.poll(now(&srv)).await.unwrap(), 1);
    assert_eq!(texts(&pc1, BOB)[0].2, "do not lose this");
    assert_eq!(srv.lock().unwrap().acked[ALICE_PC1], seq);
}

/// Fix 5: the first message seen from a device is where its count starts (a new contact, a new
/// device: no lines for what came before); skips that come due together are one line; my own
/// devices' `self.*` (some go to one device only) make no lines.
#[tokio::test]
async fn counting_starts_where_a_device_is_first_seen() {
    let (srv, phone, mut pc1, _pc2, bob) = world().await;
    let say = |t: &str| json!({ "type": "chat.say", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z", "text": t, "by": "human" });
    let gaps = |pc: &Pc, peer: &str| -> Vec<Value> {
        pc.node
            .db()
            .conversation(peer)
            .into_iter()
            .filter(|m| m.status == "gap")
            .map(|m| m.plain.unwrap())
            .collect()
    };
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_000000000000000000000500",
        500,
        say("starting in the middle"),
        |_| {},
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.note_gaps(later(&srv, 11 * 60_000)).unwrap();
    assert!(gaps(&pc1, BOB).is_empty(), "nothing before 500 is missing");
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_000000000000000000000503",
        503,
        say("five hundred and three"),
        |_| {},
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.note_gaps(later(&srv, 11 * 60_000)).unwrap();
    pc1.node.note_gaps(later(&srv, 60_000)).unwrap();
    let g = gaps(&pc1, BOB);
    assert_eq!(g.len(), 1, "one line for the two");
    assert_eq!(g[0]["dev_seq"], json!([501, 502]));
    assert_eq!(g[0]["count"], 2);
    // My phone's `self.*` with numbers that skip: no lines, no count kept.
    let projects = |n: &str| {
        json!({ "type": "self.pc.projects", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
                                     "device_id": ALICE_PHONE, "projects": [n] })
    };
    phone.send_self(
        &srv,
        ALICE_PC1,
        projects("A"),
        "m_0000000000000000000000e1",
        1,
    );
    phone.send_self(
        &srv,
        ALICE_PC1,
        projects("B"),
        "m_0000000000000000000000e9",
        9,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.note_gaps(later(&srv, 11 * 60_000)).unwrap();
    assert!(gaps(&pc1, ALICE).is_empty());
    assert!(pc1.node.db().dev_seq(ALICE_PHONE, ALICE).is_none());
}

/// Until the Mac can show the 6 digits and "Allow", this computer does not answer a new
/// device's join (my phone does); it only notes it.
#[tokio::test]
async fn without_a_screen_for_it_a_join_is_left_to_the_phone() {
    let (srv, _phone, mut pc1, _pc2, _bob) = world().await;
    let newp = Phone::new(ALICE, ALICE_PHONE2);
    newp.register(&srv);
    let join = json!({ "type": "self.device.join", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z",
                       "device_name": "New iPhone", "box_pub": newp.box_pub(), "sign_pub": newp.sign_pub(),
                       "caps": ["people/1", "ask/1"], "commit": pocketpane_crypto::people::join_commit(&[3u8; 32]) });
    newp.send_self(&srv, ALICE_PC1, join, "m_00000000000000000000j03n", 1);
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.flush(now(&srv)).await;
    assert!(
        newp.read(&srv)
            .iter()
            .all(|(_, p)| p["type"] != "self.device.challenge")
    );
    assert!(pc1.node.joins_waiting().is_empty());
}

/// My account key reset on another device: the one held here is kept (not used) until the new
/// one comes, then replaced.
#[tokio::test]
async fn my_old_account_key_is_kept_until_the_new_one_comes() {
    let (srv, mut phone, mut pc1, _pc2, _bob) = world().await;
    let old = pc1.keys.load().unwrap().unwrap().account.unwrap();
    let newk = (
        random32().unwrap(),
        random32().unwrap(),
        random32().unwrap(),
    );
    srv.lock()
        .unwrap()
        .account_keys
        .insert(ALICE.into(), b64(&sign_public(&newk.0)));
    phone.account_keys = Some(newk);
    let devices = srv.lock().unwrap().listed(ALICE);
    let v = phone.put_list(&srv, devices);
    assert_eq!(pc1.node.bootstrap(now(&srv)).await, Status::NeedKeys);
    let kept = pc1.keys.load().unwrap().unwrap();
    assert_eq!(kept.account_note.as_deref(), Some(STALE));
    assert_eq!(
        kept.account.unwrap().sign_priv,
        old.sign_priv,
        "not dropped yet"
    );
    let share = PeopleKeysShare {
        account_sign_priv: pocketpane_protocol::sync::Secret(b64(&newk.0)),
        profile_key: pocketpane_protocol::sync::Secret(b64(&newk.1)),
        claim_key: pocketpane_protocol::sync::Secret(b64(&newk.2)),
        device_list_version: v,
        profile_version: None,
    };
    pc1.node
        .phone_keys_share(ALICE_PHONE, &share, now(&srv))
        .await;
    assert_eq!(pc1.node.status(), Status::Ready);
    let kept = pc1.keys.load().unwrap().unwrap();
    assert_eq!(kept.account_note, None);
    assert_eq!(kept.account.unwrap().sign_priv, newk.0);
}

/// Contacts' tables that cannot be made (a broken file) turn only contacts off: the rest of the
/// core opens the ledger as before.
#[test]
fn contacts_tables_that_cannot_be_made_turn_only_contacts_off() {
    let dir = std::env::temp_dir().join(format!("pp-people-bad-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("core.sqlite");
    {
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute_batch("CREATE TABLE people_contacts (something_else TEXT);")
            .unwrap();
    }
    assert!(pocketpane_core::store::SqliteStore::open(&path).is_ok());
    assert!(PeopleDb::open(&path).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// protocol-people 6 `self.profile_key`: my other device made a new profile key (after removing or
/// blocking someone); this computer keeps it with the account keys, only when newer, and never in
/// the ledger.
#[tokio::test]
async fn my_new_profile_key_from_another_device() {
    let (srv, phone, mut pc1, _pc2, _bob) = world().await;
    let pk = |p: &[u8; 32], v: i64| {
        json!({ "type": "self.profile_key", "schema": 1, "created_at": "2026-12-11T01:30:00.000Z",
                                           "profile_key": b64(p), "profile_version": v, "reason": "rotated" })
    };
    // The keys came with version 5: an older one is refused from the first.
    let before = pc1
        .keys
        .load()
        .unwrap()
        .unwrap()
        .account
        .unwrap()
        .profile_key;
    phone.send_self(
        &srv,
        ALICE_PC1,
        pk(&random32().unwrap(), 3),
        "m_0000000000000000000000f3",
        1,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(
        pc1.keys
            .load()
            .unwrap()
            .unwrap()
            .account
            .unwrap()
            .profile_key,
        before
    );
    let new = random32().unwrap();
    phone.send_self(
        &srv,
        ALICE_PC1,
        pk(&new, 7),
        "m_0000000000000000000000f7",
        2,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(
        pc1.keys
            .load()
            .unwrap()
            .unwrap()
            .account
            .unwrap()
            .profile_key,
        new
    );
    // An older one coming late does not cover it.
    let older = random32().unwrap();
    phone.send_self(
        &srv,
        ALICE_PC1,
        pk(&older, 4),
        "m_0000000000000000000000f4",
        3,
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(
        pc1.keys
            .load()
            .unwrap()
            .unwrap()
            .account
            .unwrap()
            .profile_key,
        new
    );
    let text = pc1.node.db().all_text();
    assert!(!text.contains(&b64(&new)) && !text.contains(&b64(&older)));
}

/// Taking in what was held after "Got it" breaks off halfway (the network): the warning stays
/// until all of it is in, and the next poll takes in the rest by itself.
#[tokio::test]
async fn taking_in_held_messages_goes_on_after_a_break() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    bob.node.say(ALICE, "old key", None, now(&srv)).unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    let mut bob2 = pc(&srv, BOB, "d_b2b2b2b2b2b2b2b2b2b2b2b2", &[]);
    {
        let mut s = srv.lock().unwrap();
        s.account_keys.remove(BOB);
        s.lists.remove(BOB);
    }
    assert_eq!(bob2.node.bootstrap(now(&srv)).await, Status::Ready);
    for t in ["new one", "new two"] {
        later(&srv, 1000);
        bob2.node.say(ALICE, t, None, now(&srv)).unwrap();
        bob2.node.flush(now(&srv)).await;
    }
    pc1.node.poll(now(&srv)).await.unwrap();
    assert_eq!(pc1.node.db().held(BOB).len(), 2);
    srv.lock().unwrap().fail.push((
        "GET".into(),
        format!("/v1/people/device-list/{BOB}"),
        503,
        false,
    ));
    assert!(pc1.node.accept_new_key(BOB, now(&srv)).await.is_err());
    assert_eq!(
        pc1.node.db().contact(BOB).unwrap().1,
        2,
        "the warning stays"
    );
    assert_eq!(pc1.node.db().held(BOB).len(), 2);
    // Back online: the next poll takes the rest in, then the warning goes.
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    let got: Vec<String> = texts(&pc1, BOB).into_iter().map(|t| t.2).collect();
    assert_eq!(got, vec!["old key", "new one", "new two"]);
    assert!(pc1.node.db().held(BOB).is_empty());
    assert_eq!(pc1.node.db().contact(BOB).unwrap().1, 0);
}

// ================================================================ C3a: one matter, the clone reading

use pocketpane_core::ask;
use pocketpane_core::people::keys::MemorySeqVault;
use pocketpane_core::people::node::Change;
use pocketpane_core::quiet_ai::{Answer, Failure, Job, Runner, Spent, Trouble};
use pocketpane_core::usage::{ContactRun, Tokens};

const ASK: &str = "ask_fddbb3e1dfefc9f3ccf5dd21";

fn brief_plain() -> Value {
    json!({
        "type": "ask.brief", "ask_id": ASK, "by": "human", "role": "sender", "seen_event_id": null,
        "title": "Export button", "one_line": "Add export", "want": "Can export", "decider": "sender",
        "origin_said": "Please add an export",
        "items": [
            { "item_id": "it_1", "text": "The export button is visible in iPad two-column view", "level": "must" },
            { "item_id": "it_2", "text": "Exported file names carry the date", "level": "must" },
            { "item_id": "it_3", "text": "Old data kept 30 days", "level": "nice" },
        ],
    })
}

fn row(pc: &Pc) -> ask::AskRow {
    ask::get(pc.node.db(), ASK).expect("the matter is kept")
}

/// A stand-in for the background AI: answers what it was given, in order, and keeps the jobs.
struct Canned {
    answers: std::sync::Mutex<Vec<Result<Answer, Failure>>>,
    jobs: std::sync::Mutex<Vec<Job>>,
}

impl Canned {
    fn new(answers: Vec<Result<Answer, Failure>>) -> Canned {
        Canned {
            answers: std::sync::Mutex::new(answers),
            jobs: std::sync::Mutex::default(),
        }
    }
}

fn spent(outcome: &str) -> Vec<Spent> {
    vec![Spent {
        run_id: pocketpane_crypto::people::new_id("r").unwrap(),
        model: "claude-haiku-4-5-20251001".into(),
        tokens: Tokens {
            input: 1000,
            output: 50,
            cache_read: 0,
            cache_creation: 0,
        },
        cost_usd: Some(0.00125),
        ms: 900,
        outcome: outcome.into(),
    }]
}

fn says(j: Value) -> Result<Answer, Failure> {
    Ok(Answer {
        text: j.to_string(),
        json: Some(j),
        spent: spent("done"),
    })
}

impl Runner for Canned {
    fn run(&self, job: Job) -> impl Future<Output = Result<Answer, Failure>> + Send {
        self.jobs.lock().unwrap().push(job);
        let a = self.answers.lock().unwrap().remove(0);
        async move { a }
    }
}

/// CC-184, CC-186, CC-192, CC-206, CC-207, CC-208, CC-209, CC-212, CC-213, CC-341, CC-371, CC-374,
/// CC-377, CC-412: a matter between two people, folded the same on every device from the events the
/// server took; one of the sender's own sentences read by his clone becomes the next version at
/// once (by the clone, on his behalf, after that sentence), the taker's side sees it; what it cost is
/// kept per matter; out of quota the sentence waits and is read when it is back.
#[tokio::test]
async fn a_matter_and_the_senders_own_words() {
    let (srv, _phone, mut pc1, mut pc2, mut bob) = world().await;
    // Bob sends the matter; folded on his side once the server took it.
    bob.node
        .queue(
            ALICE,
            brief_plain(),
            "people_decide",
            vec![],
            None,
            now(&srv),
        )
        .unwrap();
    assert!(
        ask::get(bob.node.db(), ASK).is_none(),
        "not before the server took it"
    );
    bob.node.flush(now(&srv)).await;
    assert!(bob.node.take_changes().contains(&Change::Ask(ASK.into())));
    let b = row(&bob);
    assert_eq!((b.role.as_str(), b.peer.as_str()), ("sender", ALICE));
    assert_eq!(b.shown_state(), Some("sent"));
    assert_eq!(b.folded.version, 1);
    // Both of Alice's computers fold it the same.
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    pc2.node.poll(now(&srv)).await.unwrap();
    for c in [&pc1, &pc2] {
        let a = row(c);
        assert_eq!((a.role.as_str(), a.sender.as_str()), ("taker", BOB));
        assert_eq!(a.folded.state, Some(ask::State::Sent));
        assert_eq!(a.folded.title(), Some("Export button"));
    }
    // Alice takes it on (pc1): working on both sides.
    let brief_id = row(&pc1).folded.versions[0].event_id.clone();
    pc1.node
        .queue(
            BOB,
            json!({ "type": "ask.accept", "ask_id": ASK, "by": "human", "role": "taker",
                    "seen_event_id": brief_id }),
            "people_event",
            vec![],
            None,
            later(&srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(later(&srv, 1000)).await.unwrap();
    pc2.node.poll(now(&srv)).await.unwrap();
    for c in [&pc1, &pc2, &bob] {
        assert_eq!(row(c).folded.state, Some(ask::State::Working));
    }
    // A forged event from someone else with the same id never counts (by person and matter).
    assert_eq!(
        ask::events_of(bob.node.db(), "a_cccccccccccccccccccccccc", ASK).len(),
        0
    );

    // Bob says on the matter's page: 「Change item 3 to keep 7 days」.
    let said = bob
        .node
        .say(
            ALICE,
            "Change item 3 to keep 7 days",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let lines = ask::said_to_read(bob.node.db(), BOB, BOB_PC);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].msg_id, said);
    // Only my own words: Alice's computers have nothing of Bob's to read.
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    assert!(ask::said_to_read(pc1.node.db(), ALICE, ALICE_PC1).is_empty());

    let mut items = brief_plain()["items"].clone();
    items[2]["text"] = json!("Old data kept 7 days");
    let ai = Canned::new(vec![says(
        json!({ "result": "revise", "ask_id": ASK, "items": items, "fields": {} }),
    )]);
    let runs: Arc<Mutex<Vec<ContactRun>>> = Arc::default();
    let r2 = runs.clone();
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    let n = ask::read_said(&node, &ai, &move || t, &move |r| r2.lock().unwrap().push(r))
        .await
        .unwrap();
    assert_eq!(n, 1);
    {
        // What the AI got: the matter's requirements and the sentence, nothing else.
        let jobs = ai.jobs.lock().unwrap();
        assert_eq!(jobs[0].purpose.model(), "haiku");
        assert!(jobs[0].prompt.contains("Old data kept 30 days"));
        assert!(
            jobs[0]
                .prompt
                .contains("<owner_said>Change item 3 to keep 7 days</owner_said>")
        );
        assert_eq!(jobs[0].ask_id.as_deref(), Some(ASK));
    }
    assert_eq!(runs.lock().unwrap().len(), 1, "counted for the usage page");
    assert_eq!(runs.lock().unwrap()[0].ask_id.as_deref(), Some(ASK));
    bob.node = node.into_inner();
    // Queued: the new version to Alice; to my own devices what came of the sentence and what the
    // matter has cost so far.
    let queued: Vec<Value> = bob
        .node
        .db()
        .outbox()
        .iter()
        .filter_map(|o| serde_json::from_str(&o.plain).ok())
        .collect();
    let types: Vec<&str> = queued.iter().filter_map(|p| p["type"].as_str()).collect();
    assert_eq!(
        types,
        vec!["self.ask.cost", "ask.revise"],
        "the line under the sentence waits for the fold"
    );
    assert_eq!(queued[0]["runs"], 1);
    assert_eq!(
        ask::read_of(bob.node.db(), BOB, &said).unwrap().1["told"],
        false
    );
    bob.node.flush(later(&srv, 1000)).await;
    // Folded: the line under the sentence, with the version the fold says, once.
    let (res, detail) = ask::read_of(bob.node.db(), BOB, &said).unwrap();
    assert_eq!((res.as_str(), &detail["told"]), ("revised", &json!(true)));
    assert_eq!(detail["version"], 2);
    assert!(ask::reads_to_tell(bob.node.db(), ASK, now(&srv)).is_empty());
    let b = row(&bob);
    assert_eq!(b.folded.version, 2, "a new version at once");
    assert_eq!(
        b.folded.said_into.get(&said),
        Some(&2),
        "recorded into version 2"
    );
    let v2 = &b.folded.versions[1];
    assert_eq!(
        (v2.by.as_str(), v2.on_behalf_of.as_deref()),
        ("clone", Some("human"))
    );
    assert_eq!(v2.source_msg_id.as_deref(), Some(said.as_str()));
    assert_eq!(v2.changes[0]["to"], "Old data kept 7 days");
    assert_eq!(
        ask::read_of(bob.node.db(), BOB, &said).map(|r| r.0),
        Some("revised".into())
    );
    let cost = ask::cost_of(bob.node.db(), ASK);
    assert_eq!((cost.runs, cost.tokens.input), (1, 1000));
    assert_eq!(ask::cost_plain(bob.node.db(), ASK)["runs"], 1);
    // Alice's side: version 2, the third item changed (CC-209: pushed as a matter's event).
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    let a = row(&pc1);
    assert_eq!(a.folded.version, 2);
    assert_eq!(
        a.folded.item("it_3").unwrap()["text"],
        "Old data kept 7 days"
    );
    let bob_pushes: Vec<String> = srv
        .lock()
        .unwrap()
        .calls
        .iter()
        .filter(|c| c.0 == BOB_PC && c.2 == "/v1/people/send")
        .map(|c| c.1.clone())
        .collect();
    assert!(!bob_pushes.is_empty());
    // Read once: nothing more this round.
    let node = tokio::sync::Mutex::new(bob.node);
    let none = Canned::new(vec![]);
    assert_eq!(
        ask::read_said(&node, &none, &move || t, &|_| {})
            .await
            .unwrap(),
        0
    );
    bob.node = node.into_inner();

    // Out of quota: the sentence is not marked read, read when it is back (CC-213).
    let said2 = bob
        .node
        .say(
            ALICE,
            "Also see whether it can be exported as a table",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let node = tokio::sync::Mutex::new(bob.node);
    let ai = Canned::new(vec![
        Err(Failure {
            trouble: Trouble::Quota {
                resets_at: Some("2026-12-10T22:00:00Z".into()),
            },
            spent: spent("quota"),
        }),
        says(json!({ "result": "unsure", "question": "Add 'export as a table' to the list?" })),
    ]);
    let t2 = later(&srv, 1000);
    let e = ask::read_said(&node, &ai, &move || t2, &|_| {})
        .await
        .unwrap_err();
    assert!(matches!(e, ask::Stop::Ai(Trouble::Quota { .. })));
    assert!(ask::read_of(node.lock().await.db(), BOB, &said2).is_none());
    assert_eq!(
        ask::read_said(&node, &ai, &move || t2, &|_| {})
            .await
            .unwrap(),
        1,
        "read when the quota is back"
    );
    bob.node = node.into_inner();
    let (res, detail) = ask::read_of(bob.node.db(), BOB, &said2).unwrap();
    assert_eq!(res, "unsure");
    assert_eq!(detail["question"], "Add 'export as a table' to the list?");
    assert_eq!(row(&bob).folded.version, 2, "unsure changes nothing");
    assert_eq!(
        ask::cost_of(bob.node.db(), ASK).runs,
        3,
        "the quota run counted too"
    );
}

/// CC-207 (who reads): the taker's own words are read by her own clone only once it has read the
/// matter, and on one of her computers (the one that claimed it; a matter that came to her: nobody
/// before the claim). "Ignore" is mine, told to my devices, never to the other person.
#[tokio::test]
async fn the_takers_words_one_computer_and_ignoring() {
    let (srv, _phone, mut pc1, mut pc2, mut bob) = world().await;
    bob.node
        .queue(
            ALICE,
            brief_plain(),
            "people_decide",
            vec![],
            None,
            now(&srv),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    pc2.node.poll(now(&srv)).await.unwrap();
    pc1.node
        .say(
            BOB,
            "Item 2: dates as year-month-day",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    pc2.node.poll(later(&srv, 1000)).await.unwrap();
    assert!(
        ask::said_to_read(pc1.node.db(), ALICE, ALICE_PC1).is_empty(),
        "her clone has not read the matter yet"
    );
    for c in [&pc1, &pc2] {
        ask::set_local(c.node.db(), ASK, "read", json!(true), now(&srv)).unwrap();
    }
    assert!(
        ask::said_to_read(pc1.node.db(), ALICE, ALICE_PC1).is_empty()
            && ask::said_to_read(pc2.node.db(), ALICE, ALICE_PC2).is_empty(),
        "came to her: nobody reads before the claim (not even where it was typed)"
    );
    // pc2 claimed it: pc2 reads, pc1 does not.
    for c in [&pc1, &pc2] {
        ask::set_claimed(c.node.db(), ASK, ALICE_PC2, now(&srv)).unwrap();
    }
    assert!(ask::said_to_read(pc1.node.db(), ALICE, ALICE_PC1).is_empty());
    assert_eq!(ask::said_to_read(pc2.node.db(), ALICE, ALICE_PC2).len(), 1);
    // "Tap to retry" forgets a failed read.
    let s = ask::said_to_read(pc2.node.db(), ALICE, ALICE_PC2).remove(0);
    ask::record_read(
        pc2.node.db(),
        &s,
        Some(ASK),
        "failed",
        &json!({}),
        now(&srv),
    )
    .unwrap();
    assert!(ask::said_to_read(pc2.node.db(), ALICE, ALICE_PC2).is_empty());
    ask::read_again(pc2.node.db(), ALICE, &s.msg_id).unwrap();
    assert_eq!(ask::said_to_read(pc2.node.db(), ALICE, ALICE_PC2).len(), 1);

    // Ignoring: here, on my other computer, never to Bob.
    let bob_before = srv.lock().unwrap().inbox.get(BOB_PC).map_or(0, Vec::len);
    pc1.node.ignore_ask(ASK, true, later(&srv, 1000)).unwrap();
    assert_eq!(row(&pc1).shown_state(), Some("ignored"));
    pc1.node.flush(now(&srv)).await;
    pc2.node.poll(later(&srv, 1000)).await.unwrap();
    assert_eq!(row(&pc2).shown_state(), Some("ignored"));
    assert_eq!(
        srv.lock().unwrap().inbox.get(BOB_PC).map_or(0, Vec::len),
        bob_before,
        "nothing went to Bob"
    );
    assert_eq!(
        row(&bob).shown_state(),
        Some("sent"),
        "Bob's side as it was"
    );
    // "restore".
    pc2.node.ignore_ask(ASK, false, later(&srv, 1000)).unwrap();
    assert_eq!(row(&pc2).shown_state(), Some("sent"));

    // The prompt calls Bob by his own name, never my note for him.
    pc2.node
        .db()
        .update_contact(BOB, now(&srv), |m| {
            m.insert("profile".into(), json!({ "name": "Bob" }));
            m.insert("remark".into(), json!("Bobby (note)"));
        })
        .unwrap();
    let ai = Canned::new(vec![says(json!({ "result": "none" }))]);
    let node = tokio::sync::Mutex::new(pc2.node);
    let t = now(&srv);
    ask::read_said(&node, &ai, &move || t, &|_| {})
        .await
        .unwrap();
    let jobs = ai.jobs.lock().unwrap();
    assert!(
        jobs[0].prompt.contains("The owner just said to Bob"),
        "{}",
        jobs[0].prompt
    );
    assert!(!jobs[0].prompt.contains("Bobby"));
}

fn dev_seq_of(item: &Value) -> u64 {
    let env = match &item["envelope"] {
        Value::String(s) => serde_json::from_slice::<Value>(&unb64(s).unwrap()).unwrap(),
        v => v.clone(),
    };
    env["dev_seq"].as_u64().unwrap()
}

/// A sender's running numbers never go backwards: the running numbers are reserved in blocks of 100 beside
/// the keys; a computer whose ledger was lost (keys kept) goes on from the block's end, never from 1,
/// so the other side never takes it as a rewind.
#[tokio::test]
async fn running_numbers_never_go_back() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let vault = MemorySeqVault::default();
    bob.node.set_seq_vault(Box::new(vault.clone()));
    for w in ["one", "two", "three"] {
        bob.node.say(ALICE, w, None, later(&srv, 10)).unwrap();
    }
    bob.node.flush(now(&srv)).await;
    let seqs: Vec<u64> = srv.lock().unwrap().inbox[ALICE_PC1]
        .iter()
        .map(dev_seq_of)
        .collect();
    assert_eq!(seqs, vec![1, 2, 3]);
    let k = pocketpane_core::people::keys::seq_key(BOB, ALICE);
    assert_eq!(
        vault.0.lock().unwrap().get(&k),
        Some(&100),
        "a block of 100"
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    // The ledger lost, the keys and the blocks kept.
    let mut again = pc(&srv, BOB, BOB_PC, &[]);
    again.keys = bob.keys.clone();
    let fresh = Node::new(
        FakeApi {
            srv: srv.clone(),
            account: BOB.into(),
            device: BOB_PC.into(),
        },
        FakePhones::default(),
        PeopleDb::memory().unwrap(),
        Box::new(bob.keys.clone()),
        BOB_PC,
        "Test Mac",
        "1.1.0",
    );
    again.node = fresh;
    again.node.set_seq_vault(Box::new(vault.clone()));
    assert_eq!(again.node.bootstrap(later(&srv, 10)).await, Status::Ready);
    again
        .node
        .say(ALICE, "four", None, later(&srv, 10))
        .unwrap();
    again.node.flush(now(&srv)).await;
    let last = srv.lock().unwrap().inbox[ALICE_PC1]
        .last()
        .cloned()
        .unwrap();
    assert_eq!(dev_seq_of(&last), 101, "on from the block's end");
    assert_eq!(vault.0.lock().unwrap().get(&k), Some(&200));
    pc1.node.poll(later(&srv, 10)).await.unwrap();
    let got: Vec<String> = texts(&pc1, BOB).into_iter().map(|t| t.2).collect();
    assert_eq!(
        got,
        vec!["one", "two", "three", "four"],
        "not dropped as a rewind"
    );
}

// ================================================================ C3a returned by the dispatcher

/// Bob sends the matter, Alice (pc1) takes it on; both sides fold it working.
async fn working_matter(srv: &Arc<Mutex<Srv>>, pc1: &mut Pc, bob: &mut Pc) {
    bob.node
        .queue(
            ALICE,
            brief_plain(),
            "people_decide",
            vec![],
            None,
            now(srv),
        )
        .unwrap();
    bob.node.flush(now(srv)).await;
    pc1.node.poll(later(srv, 1000)).await.unwrap();
    let brief_id = row(pc1).folded.versions[0].event_id.clone();
    pc1.node
        .queue(
            BOB,
            json!({ "type": "ask.accept", "ask_id": ASK, "by": "human", "role": "taker",
                    "seen_event_id": brief_id }),
            "people_event",
            vec![],
            None,
            later(srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(srv)).await;
    bob.node.poll(later(srv, 1000)).await.unwrap();
    assert_eq!(row(bob).folded.state, Some(ask::State::Working));
}

fn queued_types(pc: &Pc) -> Vec<String> {
    pc.node
        .db()
        .outbox()
        .iter()
        .filter_map(|o| serde_json::from_str::<Value>(&o.plain).ok())
        .filter_map(|p| p["type"].as_str().map(String::from))
        .collect()
}

/// Returned item 1: one person says two things in a row, each changing one item. The second is not
/// read against the old list in the same round (it would write the first change back): it waits
/// until the first version is taken and folded, then both are in the last version, and one
/// person's two sentences are not marked "at the same time".
#[tokio::test]
async fn two_sentences_in_a_row_both_kept() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    working_matter(&srv, &mut pc1, &mut bob).await;
    let s1 = bob
        .node
        .say(
            ALICE,
            "Change item 3 to keep 7 days",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let s2 = bob
        .node
        .say(
            ALICE,
            "Item 2: dates as year-month-day",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let mut v2 = brief_plain()["items"].clone();
    v2[2]["text"] = json!("Old data kept 7 days");
    let mut v3 = v2.clone();
    v3[1]["text"] = json!("Exported file names carry the full date");
    let ai = Canned::new(vec![
        says(json!({ "result": "revise", "ask_id": ASK, "items": v2 })),
        says(json!({ "result": "revise", "ask_id": ASK, "items": v3 })),
    ]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    assert_eq!(
        ask::read_said(&node, &ai, &move || t, &|_| {})
            .await
            .unwrap(),
        1,
        "the second waits for the new version"
    );
    assert_eq!(
        ask::read_said(&node, &ai, &move || t, &|_| {})
            .await
            .unwrap(),
        0,
        "not while that version is on its way"
    );
    bob.node = node.into_inner();
    bob.node.flush(later(&srv, 1000)).await;
    assert_eq!(row(&bob).folded.version, 2);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    assert_eq!(
        ask::read_said(&node, &ai, &move || t, &|_| {})
            .await
            .unwrap(),
        1
    );
    bob.node = node.into_inner();
    {
        let jobs = ai.jobs.lock().unwrap();
        assert_eq!(jobs.len(), 2);
        assert!(
            jobs[1].prompt.contains("Old data kept 7 days"),
            "read against version 2"
        );
        assert!(jobs[1].prompt.contains("Item 2: dates as year-month-day"));
    }
    bob.node.flush(later(&srv, 1000)).await;
    let b = row(&bob);
    assert_eq!(b.folded.version, 3);
    assert_eq!(
        b.folded.item("it_3").unwrap()["text"],
        "Old data kept 7 days"
    );
    assert_eq!(
        b.folded.item("it_2").unwrap()["text"],
        "Exported file names carry the full date"
    );
    assert!(
        b.folded.conflicts.is_empty(),
        "one person's two sentences are not 'at the same time'"
    );
    assert_eq!(b.folded.said_into.get(&s1), Some(&2));
    assert_eq!(b.folded.said_into.get(&s2), Some(&3));
    assert_eq!(
        ask::read_of(bob.node.db(), BOB, &s2).unwrap().1["version"],
        3
    );
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    let a = row(&pc1);
    assert_eq!((a.folded.version, a.folded.conflicts.len()), (3, 0));
}

/// Returned item 2: what was read is written down before anything is sent. The ledger refusing the
/// mark: nothing goes to the AI, nothing is sent, the round stops. The ledger taking the mark but
/// not the result: the revise goes once, and the sentence is never read again (not next round, not
/// after the stale time), so no second version.
#[tokio::test]
async fn a_reading_not_written_down_sends_nothing() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    working_matter(&srv, &mut pc1, &mut bob).await;
    bob.node
        .say(
            ALICE,
            "Change item 3 to keep 7 days",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let trigger = |db: &pocketpane_core::people::db::PeopleDb, sql: &str| {
        db.with_conn(|c| c.execute_batch(sql)).unwrap();
    };
    trigger(
        bob.node.db(),
        "CREATE TRIGGER no_reads BEFORE INSERT ON ask_reads BEGIN SELECT RAISE(FAIL, 'disk full'); END;",
    );
    let mut v2 = brief_plain()["items"].clone();
    v2[2]["text"] = json!("Old data kept 7 days");
    let ai = Canned::new(vec![says(
        json!({ "result": "revise", "ask_id": ASK, "items": v2 }),
    )]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    let e = ask::read_said(&node, &ai, &move || t, &|_| {})
        .await
        .unwrap_err();
    assert!(matches!(e, ask::Stop::Ledger(_)));
    assert!(ai.jobs.lock().unwrap().is_empty(), "not to the AI");
    bob.node = node.into_inner();
    assert!(!queued_types(&bob).contains(&"ask.revise".to_string()));
    // The mark taken, the result not.
    trigger(
        bob.node.db(),
        "DROP TRIGGER no_reads;
         CREATE TRIGGER no_results BEFORE INSERT ON ask_reads WHEN NEW.result <> 'reading'
         BEGIN SELECT RAISE(FAIL, 'disk full'); END;",
    );
    let node = tokio::sync::Mutex::new(bob.node);
    let e = ask::read_said(&node, &ai, &move || t, &|_| {})
        .await
        .unwrap_err();
    assert!(matches!(e, ask::Stop::Ledger(_)));
    bob.node = node.into_inner();
    assert_eq!(
        queued_types(&bob)
            .iter()
            .filter(|t| *t == "ask.revise")
            .count(),
        1
    );
    trigger(bob.node.db(), "DROP TRIGGER no_results;");
    bob.node.flush(later(&srv, 1000)).await;
    assert_eq!(row(&bob).folded.version, 2);
    // Never read again: a stand-in with no answers would fail if it were asked.
    let none = Canned::new(vec![]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t1 = now(&srv);
    let t2 = t1 + ask::STALE_READING_MS + 1;
    for at in [t1, t2] {
        assert_eq!(
            ask::read_said(&node, &none, &move || at, &|_| {})
                .await
                .unwrap(),
            0
        );
    }
    bob.node = node.into_inner();
    assert_eq!(row(&bob).folded.version, 2);
}

/// Returned item 3: a sentence read on one of my computers is never read on another: the one that
/// read it tells my devices (`self.ask.read`), the other keeps it as read, even when the claim moves
/// to it afterwards.
#[tokio::test]
async fn read_on_one_computer_not_on_the_other() {
    let (srv, _phone, mut pc1, mut pc2, mut bob) = world().await;
    bob.node
        .queue(
            ALICE,
            brief_plain(),
            "people_decide",
            vec![],
            None,
            now(&srv),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    pc2.node.poll(now(&srv)).await.unwrap();
    for c in [&pc1, &pc2] {
        ask::set_local(c.node.db(), ASK, "read", json!(true), now(&srv)).unwrap();
        ask::set_claimed(c.node.db(), ASK, ALICE_PC2, now(&srv)).unwrap();
    }
    // Typed on pc1; the matter is pc2's.
    let said = pc1
        .node
        .say(
            BOB,
            "Item 2: dates as year-month-day",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    pc2.node.poll(later(&srv, 1000)).await.unwrap();
    assert!(ask::said_to_read(pc1.node.db(), ALICE, ALICE_PC1).is_empty());
    assert_eq!(ask::said_to_read(pc2.node.db(), ALICE, ALICE_PC2).len(), 1);
    let ai = Canned::new(vec![says(json!({ "result": "none" }))]);
    let node = tokio::sync::Mutex::new(pc2.node);
    let t = now(&srv);
    assert_eq!(
        ask::read_said(&node, &ai, &move || t, &|_| {})
            .await
            .unwrap(),
        1
    );
    pc2.node = node.into_inner();
    pc2.node.flush(later(&srv, 1000)).await;
    pc1.node.poll(later(&srv, 1000)).await.unwrap();
    assert_eq!(
        ask::read_of(pc1.node.db(), ALICE, &said).map(|r| r.0),
        Some("none".into())
    );
    ask::set_claimed(pc1.node.db(), ASK, ALICE_PC1, now(&srv)).unwrap();
    assert!(
        ask::said_to_read(pc1.node.db(), ALICE, ALICE_PC1).is_empty(),
        "read on pc2 already"
    );
}

// ================================================================ C3a second review

fn last_read(pc: &Pc) -> Value {
    pc.node
        .db()
        .outbox()
        .iter()
        .rev()
        .filter_map(|o| serde_json::from_str::<Value>(&o.plain).ok())
        .find(|p| p["type"] == "self.ask.read")
        .expect("a self.ask.read queued")
}

/// Her change, written down by my computer for her: the new version goes to her from me, so my own
/// phones are told by a card of mine (CC-209), once.
#[tokio::test]
async fn a_change_written_for_them_is_told_to_my_phones() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    english(&[&pc1, &bob]);
    working_matter(&srv, &mut pc1, &mut bob).await;
    pc1.node
        .say(
            BOB,
            "Change item 3 to keep 7 days",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(later(&srv, 1000)).await.unwrap();
    let (_, pin) = bob.node.db().device_list(ALICE).expect("Alice's list");
    let phone_only = json!({ "type": "device_list", "account_id": ALICE, "devices": [
        { "device_id": ALICE_PHONE, "kind": "phone", "caps": ["people/1", "ask/1"] } ] });
    bob.node
        .db()
        .set_device_list(ALICE, &phone_only, &pin, now(&srv))
        .unwrap();
    let mut items = brief_plain()["items"].clone();
    items[2]["text"] = json!("Old data kept 7 days");
    let ai = Canned::new(vec![says(
        json!({ "result": "revise", "ask_id": ASK, "items": items, "fields": {} }),
    )]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    ask::read_said(&node, &ai, &move || t, &|_| {})
        .await
        .unwrap();
    bob.node = node.into_inner();
    let told: Vec<(String, Value)> = bob
        .node
        .db()
        .outbox()
        .iter()
        .filter_map(|o| {
            let p = serde_json::from_str::<Value>(&o.plain).ok()?;
            (p["kind"] == "ask_revised").then(|| (o.push_class.clone(), p))
        })
        .collect();
    assert_eq!(told.len(), 1, "{told:?}");
    let (push, p) = &told[0];
    assert_eq!(push, "people_event");
    assert_eq!(
        (p["type"].as_str(), p["peer"].as_str(), p["ask_id"].as_str()),
        (Some("self.notice"), Some(ALICE), Some(ASK))
    );
    assert_eq!(
        p["line"],
        "Item 3: Old data kept 30 days → Old data kept 7 days"
    );
}

/// The other person has only a phone, so my computer reads their words for them: a doubt is asked
/// to me ("Should I go by what {the other person} said ..."), and at most THEIRS_PER_DAY of their sentences a day are read
/// on my limit; past that, the line under the sentence says so and nothing goes to the AI.
#[tokio::test]
async fn their_words_ask_me_and_stop_for_the_day() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    english(&[&pc1, &bob]);
    working_matter(&srv, &mut pc1, &mut bob).await;
    let said = pc1
        .node
        .say(
            BOB,
            "Maybe change item 3 to 7 days",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(later(&srv, 1000)).await.unwrap();
    // As far as Bob's side knows, Alice has only a phone.
    let (_, pin) = bob.node.db().device_list(ALICE).expect("Alice's list");
    let phone_only = json!({ "type": "device_list", "account_id": ALICE, "devices": [
        { "device_id": ALICE_PHONE, "kind": "phone", "caps": ["people/1", "ask/1"] } ] });
    bob.node
        .db()
        .set_device_list(ALICE, &phone_only, &pin, now(&srv))
        .unwrap();
    let ai = Canned::new(vec![says(
        json!({ "result": "unsure", "question": "Do you mean change it to 7 days?" }),
    )]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    assert_eq!(
        ask::read_said(&node, &ai, &move || t, &|_| {})
            .await
            .unwrap(),
        1
    );
    bob.node = node.into_inner();
    let p = last_read(&bob);
    assert_eq!(
        (p["msg_id"].as_str(), p["result"].as_str()),
        (Some(said.as_str()), Some("unsure"))
    );
    assert_eq!(p["from_account"], ALICE);
    let q = p["question"].as_str().unwrap();
    assert!(
        q.starts_with("Change it as ") && q.ends_with("Do you mean change it to 7 days?"),
        "{q}"
    );
    // 29 more of hers read today (one of them yesterday's would not count): the next is not read.
    bob.node
        .db()
        .with_conn(|c| {
            for n in 0..30 {
                let at = if n == 0 { t - 90_000_000 } else { t - n };
                c.execute(
                    "INSERT INTO ask_reads (from_account, msg_id, ask_id, result, detail, at_ms)
                     VALUES (?1, ?2, ?3, 'none', '{}', ?4)",
                    rusqlite::params![ALICE, format!("m_{n:024x}"), ASK, at],
                )?;
            }
            Ok::<_, rusqlite::Error>(())
        })
        .unwrap();
    assert_eq!(ask::theirs_read_today(bob.node.db(), ALICE, t), 30);
    let more = pc1
        .node
        .say(BOB, "Change item 2 too", Some(ASK), later(&srv, 1000))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(later(&srv, 1000)).await.unwrap();
    bob.node
        .db()
        .set_device_list(ALICE, &phone_only, &pin, now(&srv))
        .unwrap();
    let none = Canned::new(vec![]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    assert_eq!(
        ask::read_said(&node, &none, &move || t, &|_| {})
            .await
            .unwrap(),
        0
    );
    bob.node = node.into_inner();
    assert!(none.jobs.lock().unwrap().is_empty(), "not to the AI");
    let p = last_read(&bob);
    assert_eq!(
        (p["msg_id"].as_str(), p["result"].as_str()),
        (Some(more.as_str()), Some("capped"))
    );
    let note = p["note"].as_str().unwrap();
    assert!(
        note.starts_with("That’s enough changes from ")
            && note.ends_with(" for today. Later messages won’t be added to the task"),
        "{note}"
    );
    assert_eq!(
        ask::read_of(bob.node.db(), ALICE, &more).unwrap().0,
        "capped"
    );
    assert_eq!(
        ask::theirs_read_today(bob.node.db(), ALICE, t),
        30,
        "capped ones not counted"
    );
}

/// The matter ended before my revise reached the server: the fold skips it, and the sentence gets
/// "not changed" ("the matter is over, not recorded in the brief") instead of keeping "recorded when the computer wakes", also when my
/// device had already said "recorded into version 2" before the earlier end came in.
#[tokio::test]
async fn the_matter_ended_before_the_revise() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    english(&[&pc1, &bob]);
    working_matter(&srv, &mut pc1, &mut bob).await;
    let said = bob
        .node
        .say(
            ALICE,
            "Change item 3 to keep 7 days",
            Some(ASK),
            later(&srv, 1000),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    let mut v2 = brief_plain()["items"].clone();
    v2[2]["text"] = json!("Old data kept 7 days");
    let ai = Canned::new(vec![says(
        json!({ "result": "revise", "ask_id": ASK, "items": v2 }),
    )]);
    let node = tokio::sync::Mutex::new(bob.node);
    let t = now(&srv);
    ask::read_said(&node, &ai, &move || t, &|_| {})
        .await
        .unwrap();
    bob.node = node.into_inner();
    // Alice gives up first; the server takes it before Bob's revise.
    let last = row(&pc1).folded.last_event_id().map(String::from);
    pc1.node
        .queue(
            BOB,
            json!({ "type": "ask.giveup", "ask_id": ASK, "by": "human", "role": "taker",
                    "seen_event_id": last }),
            "people_event",
            vec![],
            None,
            later(&srv, 1000),
        )
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.flush(later(&srv, 1000)).await;
    // Bob's device has not seen the end yet: version 2, told so.
    assert_eq!(last_read(&bob)["result"], "revised");
    bob.node.poll(later(&srv, 1000)).await.unwrap();
    let r = row(&bob);
    assert_eq!(r.folded.state, Some(ask::State::GivenUp));
    assert_eq!(
        r.folded.version, 1,
        "the revise came after the end: skipped"
    );
    let p = last_read(&bob);
    assert_eq!(
        (p["msg_id"].as_str(), p["result"].as_str()),
        (Some(said.as_str()), Some("none"))
    );
    assert_eq!(
        p["note"],
        "“Export button” is over, so this wasn’t added to it"
    );
    assert_eq!(ask::read_of(bob.node.db(), BOB, &said).unwrap().0, "none");
    // Once.
    let n = bob.node.db().outbox().len();
    bob.node.refold_all_asks(now(&srv));
    ask::refold(bob.node.db(), BOB, ALICE, ASK, now(&srv)).unwrap();
    assert!(ask::reads_to_tell(bob.node.db(), ASK, now(&srv)).is_empty());
    assert_eq!(bob.node.db().outbox().len(), n);
}

// ---------------------------------------------------------------- who is in a window (C4)

fn in_window(pc: &Pc, task: &str) -> Vec<String> {
    let mut v: Vec<String> = task_people::people(pc.node.db(), task, Some("shop"), None)
        .into_iter()
        .map(|(p, _)| p)
        .collect();
    v.sort();
    v
}

fn tap(pc: &mut Pc, scope: Scope, key: &str, add: &[&str], out: &[&str], at: i64) {
    let p = task_people::plain(pc.node.db(), scope, key, add, out, at);
    pc.node.queue(ALICE, p, "none", vec![], None, at).unwrap();
}

/// CC-179: my devices tell each other, Bob gets nothing of it; two of them changing different
/// people at once keep both; a tap made offline counts from when it was made, not from when it
/// arrived; every device comes to the same.
#[tokio::test]
async fn who_is_in_a_window_on_all_my_devices() {
    let (srv, phone, mut pc1, mut pc2, _bob) = world().await;
    let carol = "a_cccccccccccccccccccccccc";
    let before = srv.lock().unwrap().inbox.get(BOB_PC).map_or(0, Vec::len);
    tap(&mut pc1, Scope::Project, "shop", &[BOB], &[], now(&srv));
    assert_eq!(
        in_window(&pc1, "t_1"),
        [BOB],
        "here at once, before the server has it"
    );
    tap(&mut pc2, Scope::Window, "t_1", &[carol], &[], now(&srv));
    for pc in [&mut pc1, &mut pc2] {
        pc.node.flush(now(&srv)).await;
    }
    for pc in [&mut pc1, &mut pc2] {
        pc.node.poll(now(&srv)).await.unwrap();
    }
    assert_eq!(in_window(&pc1, "t_1"), [BOB, carol]);
    assert_eq!(in_window(&pc2, "t_1"), [BOB, carol]);
    // pc2 takes Bob out without a network; a minute later pc1 does both, out and in again.
    let offline = later(&srv, 1000);
    tap(&mut pc2, Scope::Window, "t_1", &[], &[BOB], offline);
    assert_eq!(in_window(&pc2, "t_1"), [carol]);
    later(&srv, 60_000);
    tap(&mut pc1, Scope::Window, "t_1", &[], &[BOB], now(&srv));
    tap(&mut pc1, Scope::Window, "t_1", &[BOB], &[], now(&srv));
    pc1.node.flush(now(&srv)).await;
    later(&srv, 60_000);
    pc2.node.flush(now(&srv)).await;
    for pc in [&mut pc1, &mut pc2] {
        pc.node.poll(now(&srv)).await.unwrap();
        pc.node.poll(now(&srv)).await.unwrap();
        assert_eq!(in_window(pc, "t_1"), [BOB, carol], "the later tap");
    }
    assert_eq!(
        task_people::all(pc1.node.db()),
        task_people::all(pc2.node.db()),
        "the same changes, counted the same"
    );
    let got = phone.read(&srv);
    let told = got.iter().filter(|(_, p)| p["type"] == "self.task.people");
    assert_eq!(told.count(), 5, "my phone has them all");
    let after = srv.lock().unwrap().inbox.get(BOB_PC).map_or(0, Vec::len);
    assert_eq!(before, after, "nothing to Bob");
    assert!(
        pc1.node
            .queue(
                BOB,
                json!({ "type": "self.task.people" }),
                "none",
                vec![],
                None,
                0
            )
            .is_err()
    );
}

/// CC-179, CC-182: the window I said it in is in my own devices' copies only; what Bob writes as
/// one counts for nothing; taken back, it stays where it was.
#[tokio::test]
async fn the_window_is_never_told_to_them() {
    let (srv, phone, mut pc1, mut pc2, mut bob) = world().await;
    let ctx = |p: &Value| p["context"].clone();
    let say = json!({ "type": "chat.say", "by": "human", "text": "where are we in the queue?",
                      "context": { "project_name": "shop" }, "window": { "task_id": "t_secret" } });
    let id = pc1
        .node
        .queue(BOB, say.clone(), "people_msg", vec![], None, now(&srv))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    for pc in [&mut pc2, &mut bob] {
        pc.node.poll(now(&srv)).await.unwrap();
    }
    let at_bob = bob.node.db().message(ALICE, &id).unwrap().plain.unwrap();
    assert!(!at_bob.to_string().contains("t_secret") && at_bob.get("window").is_none());
    assert_eq!((&at_bob["text"], ctx(&at_bob)), (&say["text"], ctx(&say)));
    assert!(!bob.node.db().all_text().contains("t_secret"));
    let at_pc2 = pc2.node.db().message(ALICE, &id).unwrap().plain.unwrap();
    assert_eq!(at_pc2["window"]["task_id"], "t_secret");
    let at_phone = phone.read(&srv).into_iter().find(|(e, _)| e.msg_id == id);
    assert_eq!(at_phone.unwrap().1["window"]["task_id"], "t_secret");
    // A list that went stale meanwhile: sealed again, still not for Bob.
    srv.lock().unwrap().force_send = Some((409, "stale_device_list"));
    let id2 = pc1
        .node
        .queue(BOB, say.clone(), "people_msg", vec![], None, now(&srv))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(now(&srv)).await.unwrap();
    assert!(bob.node.db().message(ALICE, &id2).is_some());
    assert!(!bob.node.db().all_text().contains("t_secret"));
    // Bob names a window of mine himself.
    let forged = bob
        .node
        .queue(
            ALICE,
            json!({ "type": "chat.say", "by": "human", "text": "put this in your window", "window": { "task_id": "t_secret" } }),
            "people_msg",
            vec![],
            None,
            now(&srv),
        )
        .unwrap();
    bob.node.flush(now(&srv)).await;
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000f1",
        900,
        json!({ "type": "chat.say", "by": "human", "text": "put it in once more", "window": { "task_id": "t_secret" } }),
        |_| {},
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    for m in [forged.as_str(), "m_0000000000000000000000f1"] {
        let p = pc1.node.db().message(BOB, m).unwrap().plain.unwrap();
        assert!(p.get("window").is_none(), "{p}");
    }
    // Taken back: the words go, the place stays (on my devices).
    later(&srv, 30_000);
    let r = json!({ "type": "chat.retract", "target_msg_id": id });
    pc1.node
        .queue(BOB, r, "none", vec![], None, now(&srv))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    pc2.node.poll(now(&srv)).await.unwrap();
    let m = pc2.node.db().message(ALICE, &id).unwrap();
    let p = m.plain.unwrap();
    assert_eq!(
        (m.status.as_str(), &p["window"]["task_id"]),
        ("retracted", &json!("t_secret"))
    );
    assert!(p.get("text").is_none());
}

/// A new computer of mine (or one that lost its ledger): who is in which window and which sentence
/// was said where come with the history; what another account puts there does not.
#[tokio::test]
async fn windows_come_with_the_history() {
    let (srv, phone, mut pc1, pc2, _bob) = world().await;
    tap(&mut pc1, Scope::Project, "shop", &[BOB], &[], now(&srv));
    pc1.node.flush(later(&srv, 500)).await;
    let out_at = later(&srv, 1000);
    tap(&mut pc1, Scope::Window, "t_2", &[], &[BOB], out_at);
    let said = pc1
        .node
        .queue(
            BOB,
            json!({ "type": "chat.say", "by": "human", "text": "you there", "window": { "task_id": "t_1" } }),
            "people_msg",
            vec![],
            None,
            now(&srv),
        )
        .unwrap();
    pc1.node.flush(later(&srv, 500)).await;
    // Not with the server yet: it comes by itself when it is.
    tap(&mut pc1, Scope::Window, "t_3", &[], &[BOB], now(&srv) + 1);
    // The same computer, its ledger gone: nothing known, its keys still there.
    let mut fresh = Pc {
        node: Node::new(
            FakeApi {
                srv: srv.clone(),
                account: ALICE.into(),
                device: ALICE_PC2.into(),
            },
            pc2.phones.clone(),
            PeopleDb::memory().unwrap(),
            Box::new(pc2.keys.clone()),
            ALICE_PC2,
            "Test Mac",
            "1.1.0",
        ),
        keys: pc2.keys.clone(),
        phones: pc2.phones.clone(),
    };
    assert_eq!(fresh.node.bootstrap(now(&srv)).await, Status::Ready);
    srv.lock().unwrap().inbox.remove(ALICE_PC2);
    fresh.node.request_history(None, later(&srv, 1000)).unwrap();
    fresh.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.flush(now(&srv)).await;
    let batch = phone
        .read(&srv)
        .into_iter()
        .map(|(_, p)| p)
        .find(|p| p["type"] == "self.history.batch" && p["peer"] == ALICE)
        .expect("a batch under my own account");
    assert_eq!(batch["items"].as_array().unwrap().len(), 2);
    fresh.node.poll(now(&srv)).await.unwrap();
    fresh.node.poll(now(&srv)).await.unwrap();
    assert_eq!(in_window(&fresh, "t_1"), [BOB]);
    assert!(in_window(&fresh, "t_2").is_empty());
    assert_eq!(
        task_people::all(fresh.node.db()),
        task_people::all(pc1.node.db())
            .into_iter()
            .map(|mut c| {
                // The one still on its way when the batch was made came as itself.
                c.server_ms = c.server_ms.or(Some(now(&srv)));
                c
            })
            .collect::<Vec<_>>()
    );
    let m = fresh.node.db().message(ALICE, &said).unwrap();
    assert_eq!(m.plain.unwrap()["window"]["task_id"], "t_1");
    // Someone else's name on an item, another kind under my account: not taken.
    let bad = json!({ "type": "self.history.batch", "request_id": "hr_1", "peer": ALICE, "more": false, "items": [
        { "msg_id": "m_0000000000000000000000e1", "server_ms": now(&srv), "from_account": BOB, "from_device": BOB_PC,
          "plain": { "type": "self.task.people", "scope": "task", "task_id": "t_x", "peers": [BOB] } },
        { "msg_id": "m_0000000000000000000000e2", "server_ms": now(&srv), "from_account": ALICE, "from_device": BOB_PC,
          "plain": { "type": "chat.say", "text": "x", "by": "human" } } ] });
    phone.send_self(&srv, ALICE_PC2, bad, "m_0000000000000000000000e0", 1);
    fresh.node.poll(now(&srv)).await.unwrap();
    let own = task_people::state(fresh.node.db(), "t_x", None, BOB, None);
    assert_eq!(own, task_people::State::Never);
    assert!(
        fresh
            .node
            .db()
            .conversation(ALICE)
            .iter()
            .all(|m| m.kind == "self")
    );
}

/// Deleted and added again: their `contact.hello` makes them a contact at once, for the windows and
/// for their matters, and the list is looked at again soon.
#[tokio::test]
async fn a_hello_makes_a_contact_again_at_once() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let gone = now(&srv);
    let db = pc1.node.db();
    db.update_contact(BOB, gone, |c| {
        c.insert("gone".into(), json!(true));
        c.insert("gone_ms".into(), json!(gone));
    })
    .unwrap();
    db.set_kv(
        "ask_contacts",
        &json!({ "at": gone, "ids": [], "gone": [BOB] }),
    )
    .unwrap();
    db.set_kv(
        "task_people:names_at",
        &json!({ "at": gone, "nameless": 0, "tries": 1 }),
    )
    .unwrap();
    assert!(!task_people::is_contact(db, BOB));
    later(&srv, 5_000);
    let k = bob.keys.load().unwrap().unwrap().account.unwrap();
    let hello = json!({ "type": "contact.hello", "profile_key": b64(&k.profile_key), "profile_version": 3,
                        "account_sign_fpr": account_fpr(&sign_public(&k.sign_priv)), "caps": ["people/1", "ask/1"] });
    bob.node
        .queue(ALICE, hello, "none", vec![], None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    let db = pc1.node.db();
    assert!(task_people::is_contact(db, BOB));
    assert!(db.kv("task_people:names_at").is_none_or(|v| v.is_null()));
}

// ================================================================ my clone (C5a)

/// A clone awake on this computer, remembering someone.
fn clone_remembers(pc: &Pc, peer: &str, account: &str) {
    use pocketpane_core::clone::{HOME, memory, profile::Profile};
    let db = pc.node.db();
    let p = Profile {
        awake_ms: Some(T0),
        ..Profile::default()
    };
    p.save(db, T0).unwrap();
    db.set_kv(HOME, &json!(pc.node.device_id())).unwrap();
    memory::seen(db, peer, account, "Ben", T0, T0).unwrap();
    assert!(memory::of(db, peer).is_some());
}

/// `contact.forget_me` end to end: the clone's home deletes what it remembers of the one who sent
/// it, only of them, and says so; a computer it lived on before deletes too and says nothing.
#[tokio::test]
async fn a_contact_asks_to_be_forgotten() {
    use pocketpane_core::clone::memory;
    let (srv, _phone, mut pc1, mut pc2, mut bob) = world().await;
    clone_remembers(&pc1, BOB, BOB);
    memory::seen(pc1.node.db(), "a_other", "a_other", "Sam", T0, T0).unwrap();
    // It lived on the other one before: what that one wrote down of him is still there.
    clone_remembers(&pc2, BOB, BOB);
    pc2.node
        .db()
        .set_kv(pocketpane_core::clone::HOME, &json!(ALICE_PC1))
        .unwrap();
    let at = later(&srv, 1_000);
    let ask = json!({ "type": "contact.forget_me", "request_id": "fg_1",
                      // Naming someone else does nothing.
                      "peer": "a_other", "visitor": "a_other" });
    bob.node
        .queue(ALICE, ask, "none", vec![], None, at)
        .unwrap();
    bob.node.flush(at).await;
    pc1.node.poll(at).await.unwrap();
    pc2.node.poll(at).await.unwrap();
    assert!(memory::of(pc1.node.db(), BOB).is_none());
    assert!(memory::of(pc2.node.db(), BOB).is_none());
    assert!(memory::of(pc1.node.db(), "a_other").is_some());
    assert_eq!(queued_types(&pc1), ["contact.forgotten"]);
    assert!(queued_types(&pc2).is_empty());
    let at = later(&srv, 1_000);
    pc1.node.flush(at).await;
    bob.node.poll(at).await.unwrap();
    let got = bob.node.db().conversation(ALICE);
    let got = got
        .iter()
        .find(|m| m.r#type.as_deref() == Some("contact.forgotten"))
        .expect("confirmed");
    assert_eq!(got.plain.as_ref().unwrap()["request_id"], "fg_1");
    // Read again from the mailbox: not done twice.
    assert_eq!(pc1.node.poll(at).await.unwrap(), 0);
}

/// I delete a web chat on my phone: what was said leaves this computer too and the clone forgets
/// them; what he handed over stays, and so does everyone else.
#[tokio::test]
async fn a_web_chat_deleted_on_my_phone_leaves_the_computer() {
    use pocketpane_core::clone::memory;
    use pocketpane_core::people::db::Message;
    let (srv, phone, mut pc1, _pc2, _bob) = world().await;
    clone_remembers(&pc1, "web:thr_1", "a_visitor");
    memory::seen(pc1.node.db(), "web:thr_2", "a_other", "Sam", T0, T0).unwrap();
    for (n, peer, kind, t) in [
        (1, "web:thr_1", "chat", "chat.say"),
        (2, "web:thr_1", "chat", "web.forget_me"),
        (3, "web:thr_1", "ask", "ask.brief"),
        (4, "web:thr_2", "chat", "chat.say"),
    ] {
        pc1.node
            .db()
            .insert_message(&Message {
                from_account: "a_visitor".into(),
                msg_id: format!("m_{n:024}"),
                peer: peer.into(),
                dir: "in".into(),
                kind: kind.into(),
                r#type: Some(t.into()),
                from_device: Some("svc:web".into()),
                server_ms: Some(T0),
                sent_at: None,
                ask_id: None,
                by: Some("human".into()),
                status: "ok".into(),
                plain: Some(json!({ "type": t, "text": "a private sentence" })),
                seq: None,
                got_ms: T0,
            })
            .unwrap();
    }
    let gone = |t: &str| json!({ "type": "self.web.removed", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z", "thread_id": t });
    let at = later(&srv, 1_000);
    // Another chat: this one stays. (A contact cannot say it at all: `self.*` is only taken from my
    // own devices.)
    phone.send_self(
        &srv,
        ALICE_PC1,
        gone("thr_3"),
        "m_00000000000000000000we01",
        1,
    );
    pc1.node.poll(at).await.unwrap();
    assert_eq!(pc1.node.db().conversation("web:thr_1").len(), 3);
    assert!(memory::of(pc1.node.db(), "web:thr_1").is_some());
    phone.send_self(
        &srv,
        ALICE_PC1,
        gone("thr_1"),
        "m_00000000000000000000we02",
        2,
    );
    pc1.node.poll(at).await.unwrap();
    let left = pc1.node.db().conversation("web:thr_1");
    let left: Vec<_> = left.iter().filter_map(|m| m.r#type.clone()).collect();
    assert_eq!(left, ["ask.brief"]);
    assert!(memory::of(pc1.node.db(), "web:thr_1").is_none());
    assert_eq!(pc1.node.db().conversation("web:thr_2").len(), 1);
    assert!(memory::of(pc1.node.db(), "web:thr_2").is_some());
}

/// Someone who is not who they say: a web visitor's word from a contact, a contact's from the
/// web, an envelope in another account's name — none of them forgets or says anything.
#[tokio::test]
async fn forgetting_in_someone_elses_name() {
    use pocketpane_core::clone::memory;
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    clone_remembers(&pc1, "web:thr_1", "a_visitor");
    memory::seen(pc1.node.db(), BOB, BOB, "Ben", T0, T0).unwrap();
    let at = later(&srv, 1_000);
    // The server's word for a visitor, sent by a contact: kept, and nothing else.
    let w =
        json!({ "type": "web.forget_me", "web": { "thread_id": "thr_1" }, "visitor": "a_visitor" });
    bob.node.queue(ALICE, w, "none", vec![], None, at).unwrap();
    // A sentence that says it is from the web stays in his own conversation.
    let s = json!({ "type": "chat.say", "text": "forget me", "by": "owner", "web": { "thread_id": "thr_1" } });
    bob.node
        .queue(ALICE, s, "people_msg", vec![], None, at)
        .unwrap();
    bob.node.flush(at).await;
    pc1.node.poll(at).await.unwrap();
    assert!(pc1.node.db().conversation("web:thr_1").is_empty());
    assert_eq!(pc1.node.db().conversation(BOB).len(), 2);
    assert!(memory::of(pc1.node.db(), "web:thr_1").is_some());
    // His envelope with another account's name on it.
    let item = {
        let mut s = srv.lock().unwrap();
        let mut e: Value = serde_json::from_slice(
            &unb64(
                s.inbox[ALICE_PC1].last().unwrap()["envelope"]
                    .as_str()
                    .unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
        e["from_account"] = json!("a_visitor");
        e["msg_id"] = json!("m_00000000000000000000ffff");
        s.deliver(
            ALICE_PC1,
            json!(b64(&serde_json::to_vec(&e).unwrap())),
            "e2e",
        )
    };
    assert!(item > 0);
    pc1.node.poll(at).await.unwrap();
    assert!(pc1.node.db().conversation("a_visitor").is_empty());
    assert!(memory::of(pc1.node.db(), "web:thr_1").is_some());
    assert!(memory::of(pc1.node.db(), BOB).is_some());
}

/// Checkpoint A: what this computer says went only at the runtime's next look at the clock (up to
/// [`pocketpane_core::people::TICK`]); a tapped "deliver" reached the other person seconds later.
#[tokio::test]
async fn what_is_queued_goes_at_once() {
    let (srv, _, pc1, _, _) = world().await;
    let node = Arc::new(tokio::sync::Mutex::new(pc1.node));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let s = srv.clone();
    tokio::spawn(pocketpane_core::people::run(
        node.clone(),
        rx,
        || false,
        move || s.lock().unwrap().now,
    ));
    // Past its first round.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let before = srv.lock().unwrap().sent.len();
    let now = srv.lock().unwrap().now;
    node.lock().await.say(BOB, "hello", None, now).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert_eq!(
        srv.lock().unwrap().sent.len(),
        before + 1,
        "sent now, not at the next tick"
    );
    drop(tx);
}

/// J30 s30, time and again red (2026-12-12～14): the computer comes back, says it is online over
/// HTTP before its relay line is up, my phone puts the clone online that moment, and the server's
/// doorbell (QoS 0) rings for nobody. The clone read its settings again only 5 minutes later. The
/// line coming up (`{"t":"up"}`, from the relay once subscribed) reads now what may have rung
/// meanwhile: my clone's settings, the mailbox.
#[tokio::test]
async fn the_line_coming_up_reads_what_may_have_rung() {
    let (srv, _, pc1, _, _) = world().await;
    let clone = pocketpane_core::clone::channel().expect("the clone's channel, once per process");
    let mut clone = clone;
    let node = Arc::new(tokio::sync::Mutex::new(pc1.node));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let s = srv.clone();
    tokio::spawn(pocketpane_core::people::run(
        node.clone(),
        rx,
        || false,
        move || s.lock().unwrap().now,
    ));
    // Past its first round, and the poll that comes with it.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    while clone.try_recv().is_ok() {}
    let reads = || {
        srv.lock()
            .unwrap()
            .calls
            .iter()
            .filter(|(d, m, p)| d == ALICE_PC1 && m == "GET" && p.starts_with("/v1/people/inbox"))
            .count()
    };
    let before = reads();
    tx.send(pocketpane_core::people::Input::Ring(r#"{"t":"up"}"#.into()))
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let mut again = false;
    while let Ok(i) = clone.try_recv() {
        again |= matches!(i, pocketpane_core::clone::Input::Again);
    }
    assert!(again, "the clone's settings not read again");
    assert!(reads() > before, "the mailbox not read again");
    drop(tx);
}

/// Checkpoint A: a sentence was read at the reader's next round only, up to 20 s later, and a second
/// one 20 s after that; woken, it is read now.
#[tokio::test]
async fn words_are_read_when_they_come() {
    let (srv, _phone, _pc1, _pc2, mut bob) = world().await;
    let at = now(&srv);
    bob.node
        .queue(ALICE, brief_plain(), "people_decide", vec![], None, at)
        .unwrap();
    bob.node.flush(at).await;
    let ai = Arc::new(Canned::new(vec![says(json!({ "result": "none" }))]));
    struct Shared(Arc<Canned>);
    impl Runner for Shared {
        fn run(&self, job: Job) -> impl Future<Output = Result<Answer, Failure>> + Send {
            self.0.run(job)
        }
    }
    let node = Arc::new(tokio::sync::Mutex::new(bob.node));
    let s = srv.clone();
    let reader = tokio::spawn(ask::run_reader(
        node.clone(),
        Shared(ai.clone()),
        move || s.lock().unwrap().now,
        || 0,
        |_| {},
    ));
    // Past its first round, with nothing to read.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    {
        let mut n = node.lock().await;
        let at = later(&srv, 1000);
        n.say(ALICE, "Change item 3 to keep 7 days", Some(ASK), at)
            .unwrap();
        n.flush(at).await;
    }
    ask::wake();
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert_eq!(ai.jobs.lock().unwrap().len(), 1, "read now");
    reader.abort();
}

// ---------------------------------------------------------------- the security check before release (L2, 2026-12-12)

fn said(text: &str) -> Value {
    json!({ "type": "chat.say", "schema": 1, "created_at": "2026-12-10T00:00:00.000Z", "text": text, "by": "human" })
}

/// The server cannot make one person's words another's, nor hand a sentence on to where it was not
/// said: every name on the envelope is signed.
#[tokio::test]
async fn l2_words_cannot_be_put_in_anothers_mouth() {
    const CAROL: &str = "a_cccccccccccccccccccccccc";
    const CAROL_PC: &str = "d_cccccccccccccccccccccccc";
    let (srv, _phone, mut pc1, _pc2, bob) = world().await;
    let mut carol = pc(&srv, CAROL, CAROL_PC, &[]);
    assert_eq!(carol.node.bootstrap(now(&srv)).await, Status::Ready);
    // Carol's, signed and sealed right, then the server writes Bob on it: his account alone, his
    // account and his computer, and Carol writing him there herself before she signs.
    craft(
        &srv,
        &carol,
        CAROL,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000c1",
        1,
        said("transfer me 5000"),
        |e| {
            e.from_account = BOB.into();
        },
    );
    craft(
        &srv,
        &carol,
        CAROL,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000c2",
        2,
        said("transfer me 5000"),
        |e| {
            e.from_account = BOB.into();
            e.from_device = BOB_PC.into();
        },
    );
    craft(
        &srv,
        &carol,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000c3",
        3,
        said("transfer me 5000"),
        |_| {},
    );
    // Bob's own, said to Carol, handed to me instead.
    craft(
        &srv,
        &bob,
        BOB,
        CAROL,
        ALICE_PC1,
        "m_0000000000000000000000c4",
        1,
        said("do not tell her"),
        |_| {},
    );
    craft(
        &srv,
        &bob,
        BOB,
        CAROL,
        ALICE_PC1,
        "m_0000000000000000000000c5",
        2,
        said("do not tell her"),
        |e| {
            e.to_account = ALICE.into();
        },
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    for who in [BOB, CAROL] {
        assert!(
            texts(&pc1, who)
                .iter()
                .all(|(_, status, text)| status == "unreadable" && text.is_empty()),
            "{:?}",
            texts(&pc1, who)
        );
    }
    let log = pc1.node.db().security_log();
    for want in ["unknown_device", "bad_sig", "misaddressed"] {
        assert!(log.iter().any(|l| l.1 == want), "{want}");
    }
}

/// What is only mine to say (`self.*`), and what only the server's web side says, from a contact.
#[tokio::test]
async fn l2_a_contact_cannot_speak_as_me_or_as_the_web() {
    let (srv, _phone, mut pc1, _pc2, bob) = world().await;
    let before = pc1.node.db().contact(BOB);
    for (i, p) in [
        json!({ "type": "self.contact.meta", "peer": BOB, "tier": "go", "updated_at": "2027-01-01T00:00:00.000Z" }),
        json!({ "type": "self.contacts.snapshot", "contacts": [] }),
        json!({ "type": "self.device.welcome", "join_msg_id": "m_1", "account_sign_priv": b64(&[1; 32]), "profile_key": b64(&[2; 32]), "claim_key": b64(&[3; 32]) }),
        json!({ "type": "web.forget_me", "web": { "thread_id": "thr_1" } }),
    ]
    .into_iter()
    .enumerate()
    {
        let id = format!("m_0000000000000000000000d{i}");
        craft(&srv, &bob, BOB, ALICE, ALICE_PC1, &id, i as u64 + 1, p.clone(), |_| {});
        // The same addressed as from one of mine.
        let id = format!("m_0000000000000000000000e{i}");
        craft(&srv, &bob, ALICE, ALICE, ALICE_PC1, &id, i as u64 + 1, p, |_| {});
    }
    // And a web visitor's frame around a contact's own sentence: it stays his.
    let mut w = said("I came from the web page");
    w["web"] = json!({ "thread_id": "thr_1" });
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000f1",
        9,
        w,
        |_| {},
    );
    // The server saying it is from the web, with Bob's signature on it.
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000f2",
        10,
        said("x"),
        |e| e.from_device = "svc:web".into(),
    );
    pc1.node.poll(now(&srv)).await.unwrap();
    assert!(pc1.node.db().conversation("web:thr_1").is_empty());
    assert!(
        pc1.node
            .db()
            .self_meta(&format!("self.contact.meta|{BOB}"))
            .is_none(),
        "how far his clone may go with mine is mine to say"
    );
    assert_eq!(
        pc1.node.db().contact(BOB).map(|c| c.1),
        before.map(|c| c.1),
        "nothing of it marks him"
    );
    let t: Vec<_> = texts(&pc1, BOB)
        .into_iter()
        .filter(|t| !t.2.is_empty())
        .collect();
    assert_eq!(t.len(), 1, "{t:?}");
}

/// A server that tampers with Bob's list of devices: an added device, another account key, an older
/// list with a computer he has taken out, a list of someone else. None of them gets my words.
#[tokio::test]
async fn l2_a_server_that_changes_the_list() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let evil = Phone::new(BOB, "d_eeeeeeeeeeeeeeeeeeeeeeee");
    evil.register(&srv);
    let good = srv.lock().unwrap().lists.get(BOB).cloned().unwrap();
    let a = bob.keys.load().unwrap().unwrap().account.unwrap();
    let sign = |devices: Value, version: i64, k: &[u8; 32]| {
        sign_device_list(
            json!({ "type": "device_list", "schema": 1, "account_id": BOB, "version": version,
                    "issued_at": "2026-12-10T00:00:00.000Z", "account_sign_pub": b64(&sign_public(k)), "devices": devices }),
            k,
        )
    };
    let mut with_evil = good["devices"].as_array().unwrap().clone();
    with_evil.push(evil.entry());
    // What goes out never has a copy for it.
    let reached = |srv: &Arc<Mutex<Srv>>| {
        srv.lock()
            .unwrap()
            .inbox
            .get("d_eeeeeeeeeeeeeeeeeeeeeeee")
            .map_or(0, Vec::len)
    };
    // Seen once as it is: version 2, with a computer of his that he takes out again in version 3.
    srv.lock()
        .unwrap()
        .lists
        .insert(BOB.into(), sign(json!(with_evil), 2, &a.sign_priv));
    let held_back = srv.lock().unwrap().lists.get(BOB).cloned().unwrap();
    let out = sign(good["devices"].clone(), 3, &a.sign_priv);
    srv.lock().unwrap().lists.insert(BOB.into(), out.clone());
    pc1.node
        .say(BOB, "only for your computer", None, now(&srv))
        .unwrap();
    pc1.node.flush(now(&srv)).await;
    assert_eq!(texts(&pc1, BOB).last().unwrap().1, "sent");
    let mut unsigned = out.clone();
    unsigned["devices"]
        .as_array_mut()
        .unwrap()
        .push(evil.entry());
    unsigned["version"] = json!(4);
    let mut other = random32().unwrap();
    other[0] |= 1;
    for (what, list) in [
        ("an older list", held_back),
        ("a device put in", unsigned),
        ("another account key", sign(json!(with_evil), 5, &other)),
    ] {
        srv.lock().unwrap().lists.insert(BOB.into(), list);
        // Made to look again: a device nobody knows speaks.
        craft(
            &srv,
            &bob,
            BOB,
            ALICE,
            ALICE_PC1,
            &pocketpane_crypto::people::new_id("m").unwrap(),
            1,
            said("x"),
            |e| e.from_device = "d_eeeeeeeeeeeeeeeeeeeeeeee".into(),
        );
        let _ = pc1.node.poll(now(&srv)).await;
        later(&srv, 60_000);
        pc1.node.say(BOB, what, None, now(&srv)).unwrap();
        pc1.node.flush(now(&srv)).await;
        assert_eq!(reached(&srv), 0, "{what}");
    }
    let log = pc1.node.db().security_log();
    for want in ["list_rollback", "list_bad_sig", "account_key_changed"] {
        assert!(log.iter().any(|l| l.1 == want), "{want}: {log:?}");
    }
    assert_eq!(
        pc1.node.db().contact(BOB).unwrap().1,
        2,
        "the person is told"
    );
    bob.node.poll(now(&srv)).await.unwrap();
}

/// The very same sentence again: from the mailbox a second time, under another number of the
/// server's, and under another id.
#[tokio::test]
async fn l2_the_same_envelope_again() {
    let (srv, _phone, mut pc1, _pc2, bob) = world().await;
    craft(
        &srv,
        &bob,
        BOB,
        ALICE,
        ALICE_PC1,
        "m_0000000000000000000000a1",
        1,
        said("pay once"),
        |_| {},
    );
    let env = srv.lock().unwrap().inbox[ALICE_PC1].last().unwrap()["envelope"].clone();
    pc1.node.poll(now(&srv)).await.unwrap();
    srv.lock().unwrap().deliver(ALICE_PC1, env.clone(), "e2e");
    pc1.node.poll(now(&srv)).await.unwrap();
    let mut e: PeopleEnvelope = serde_json::from_value(env).unwrap();
    e.msg_id = "m_0000000000000000000000a2".into();
    srv.lock()
        .unwrap()
        .deliver(ALICE_PC1, serde_json::to_value(&e).unwrap(), "e2e");
    pc1.node.poll(now(&srv)).await.unwrap();
    let t = texts(&pc1, BOB);
    assert_eq!(t.iter().filter(|t| t.2 == "pay once").count(), 1, "{t:?}");
}

/// A device registered by whoever has the server, not let in by the person: it gets nothing that
/// was said, it is told nothing it asks for.
#[tokio::test]
async fn l2_a_device_not_let_in_learns_nothing() {
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    bob.node.say(ALICE, "said before", None, now(&srv)).unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    let spy = Phone::new(ALICE, "d_dddddddddddddddddddddddd");
    spy.register(&srv);
    for (i, p) in [
        json!({ "type": "self.history.request", "request_id": "hr_1", "since_ms": 0 }),
        json!({ "type": "self.contact.meta", "peer": BOB, "tier": "go", "updated_at": "2027-01-01T00:00:00.000Z" }),
        json!({ "type": "self.history.batch", "request_id": "hr_1", "peer": BOB, "items": [
            { "msg_id": "m_0000000000000000000000b1", "from_account": BOB, "server_ms": 1, "plain": said("pushed in") }] }),
    ]
    .into_iter()
    .enumerate()
    {
        spy.send_self(&srv, ALICE_PC1, p, &format!("m_0000000000000000000000b{}", i + 5), i as u64 + 1);
    }
    pc1.node.poll(now(&srv)).await.unwrap();
    pc1.node.flush(now(&srv)).await;
    pc1.node.say(BOB, "said now", None, now(&srv)).unwrap();
    pc1.node.flush(now(&srv)).await;
    assert!(
        spy.read(&srv).is_empty(),
        "{:?}",
        spy.read(&srv)
            .iter()
            .map(|x| x.1["type"].clone())
            .collect::<Vec<_>>()
    );
    assert!(!texts(&pc1, BOB).iter().any(|t| t.2 == "pushed in"));
    assert!(
        pc1.node
            .db()
            .self_meta(&format!("self.contact.meta|{BOB}"))
            .is_none()
    );
    assert!(
        pc1.node
            .db()
            .security_log()
            .iter()
            .any(|l| l.1 == "pending_device_sent")
    );
}

// ---------------------------------------------------------------- one identity (architecture-identity)

fn person(srv: &Arc<Mutex<Srv>>, account: &str) -> String {
    srv.lock().unwrap().identities[account]["person_id"]
        .as_str()
        .unwrap()
        .into()
}

/// A server with identities: this computer makes mine, signs its list with it, and people talk by
/// person id; what goes over the wire has no account or device id of the server's in it.
#[tokio::test]
async fn people_talk_by_their_person_id() {
    let srv = new_srv();
    srv.lock().unwrap().ids = true;
    let mut a = pc(&srv, ALICE, ALICE_PC1, &[]);
    let mut b = pc(&srv, BOB, BOB_PC, &[]);
    assert_eq!(a.node.bootstrap(now(&srv)).await, Status::Ready);
    assert_eq!(b.node.bootstrap(now(&srv)).await, Status::Ready);
    let (pa, pb) = (person(&srv, ALICE), person(&srv, BOB));
    assert!(is_person(&pa) && pa != pb);
    assert_eq!(a.node.me(), Some(pa.as_str()));
    {
        let s = srv.lock().unwrap();
        assert_eq!(s.lists[ALICE]["person_id"], pa.as_str());
        assert_eq!(s.lists[ALICE]["account_id"], ALICE);
        assert!(caps_of(&s.lists[ALICE]["devices"][0]).contains(&"people/2".to_string()));
    }
    // Started again: nothing made or signed a second time.
    let v = srv.lock().unwrap().lists[ALICE]["version"].clone();
    assert_eq!(a.node.bootstrap(now(&srv)).await, Status::Ready);
    assert_eq!(srv.lock().unwrap().lists[ALICE]["version"], v);

    a.node.say(&pb, "you there", None, now(&srv)).unwrap();
    a.node.flush(now(&srv)).await;
    let env = srv.lock().unwrap().inbox[BOB_PC][0]["envelope"]
        .as_str()
        .and_then(unb64)
        .map(|x| serde_json::from_slice::<PeopleEnvelope>(&x).unwrap())
        .unwrap();
    assert_eq!((env.v, env.from_account.as_str()), (2, pa.as_str()));
    assert!(env.from_device.starts_with("dk_") && env.to_device.starts_with("dk_"));
    assert_eq!(
        env.from_server.as_deref(),
        Some("https://test.couchship.test")
    );
    assert_eq!(b.node.poll(now(&srv)).await, Ok(1));
    assert_eq!(texts(&b, &pa).len(), 1);
    // The ledger knows the device by the server's id, as my other lists of devices do.
    assert_eq!(
        b.node.db().conversation(&pa)[0].from_device.as_deref(),
        Some(ALICE_PC1)
    );
}

/// The server gets identities while this computer runs: what it kept of everyone goes over to
/// their person id, the conversation goes on, the numbers too.
#[tokio::test]
async fn what_was_kept_goes_over_to_the_person() {
    let srv = new_srv();
    let mut a = pc(&srv, ALICE, ALICE_PC1, &[]);
    let mut b = pc(&srv, BOB, BOB_PC, &[]);
    a.node.bootstrap(now(&srv)).await;
    b.node.bootstrap(now(&srv)).await;
    assert!(a.node.legacy());
    a.node.say(BOB, "one", None, now(&srv)).unwrap();
    a.node.flush(now(&srv)).await;
    // Still on its way when both update.
    b.node.say(ALICE, "on the way", None, now(&srv)).unwrap();
    b.node.flush(now(&srv)).await;
    b.node.poll(now(&srv)).await.unwrap();

    srv.lock().unwrap().ids = true;
    // The other one has not updated: mine waits for them, by what they are still called.
    assert_eq!(a.node.bootstrap(now(&srv)).await, Status::Ready);
    let pa = person(&srv, ALICE);
    a.node
        .say(BOB, "waiting for you to update", None, now(&srv))
        .unwrap();
    a.node.flush(now(&srv)).await;
    let waits = a.node.db().conversation(BOB);
    assert_eq!(waits.last().unwrap().status, "needs_update");

    assert_eq!(b.node.bootstrap(now(&srv)).await, Status::Ready);
    let pb = person(&srv, BOB);
    a.node.refresh_ids(now(&srv)).await.unwrap();
    assert!(a.node.db().conversation(BOB).is_empty());
    assert_eq!(a.node.db().conversation(&pb).len(), 2);
    assert_eq!(a.node.poll(now(&srv)).await, Ok(1));
    let t = later(&srv, 400_000);
    a.node.flush(t).await;
    b.node.poll(t).await.unwrap();
    let got: Vec<String> = b
        .node
        .db()
        .conversation(&pa)
        .iter()
        .filter(|m| m.dir == "in")
        .filter_map(|m| m.plain.as_ref()?["text"].as_str().map(String::from))
        .collect();
    assert_eq!(
        got,
        ["one", "waiting for you to update"],
        "one conversation, no skip between them"
    );
    assert_eq!(a.node.db().person_was(BOB), Some(pb));
}

/// A server that swaps their records, or says they moved without their signature: not believed,
/// the list kept before is used.
#[tokio::test]
async fn an_identity_that_does_not_check_is_not_believed() {
    let srv = new_srv();
    srv.lock().unwrap().ids = true;
    let mut a = pc(&srv, ALICE, ALICE_PC1, &[]);
    let mut b = pc(&srv, BOB, BOB_PC, &[]);
    a.node.bootstrap(now(&srv)).await;
    b.node.bootstrap(now(&srv)).await;
    let (pa, pb) = (person(&srv, ALICE), person(&srv, BOB));
    b.node.say(&pa, "the real me", None, now(&srv)).unwrap();
    b.node.flush(now(&srv)).await;
    a.node.poll(now(&srv)).await.unwrap();
    let pin = a.node.pin_of(&pb).unwrap();
    {
        let mut s = srv.lock().unwrap();
        let mine = s.identities[ALICE].clone();
        let i = s.identities.get_mut(BOB).unwrap();
        i["records"] = mine["records"].clone();
    }
    // A new device of theirs nobody signed for: looked up again, refused.
    a.node.say(&pb, "still there", None, now(&srv)).unwrap();
    a.node.flush(now(&srv)).await;
    assert_eq!(a.node.pin_of(&pb), Some(pin));
}

// ---------------------------------------------------------------- the person at the computer
// (mac-contacts 2026-12-14: crate::people::desk, the Mac's own page of contacts)

/// Everything the Mac's page does, in one run (the page's state is one per process): a request
/// sent and accepted, a sentence each way, looked at on one computer and so on the other, taken
/// back in time and not after, a note for someone on both computers, a file there and back, a
/// report, removing someone.
#[tokio::test]
async fn the_person_at_the_computer() {
    use pocketpane_core::people::desk;
    use tokio::sync::Mutex as Am;
    let (srv, _phone, pc1, pc2, bob) = world().await;
    let api = |a: &str, d: &str| FakeApi {
        srv: srv.clone(),
        account: a.into(),
        device: d.into(),
    };
    let (a1, a2, b) = (Am::new(pc1.node), Am::new(pc2.node), Am::new(bob.node));
    let (api1, api2, apib) = (
        api(ALICE, ALICE_PC1),
        api(ALICE, ALICE_PC2),
        api(BOB, BOB_PC),
    );
    let act = |n: &'static str, v: Value| {
        let mut v = v;
        v["type"] = json!(n);
        v
    };

    // A request by email, accepted on Bob's computer: both are contacts.
    let r = desk::act(
        &a1,
        &api1,
        &act("people.add", json!({ "email": "bob@example.com" })),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let r = desk::act(
        &a1,
        &api1,
        &act("people.add", json!({ "email": "nope" })),
        now(&srv),
    )
    .await;
    assert_eq!(r["error"], "bad_email");
    pocketpane_core::people::contacts::again();
    desk::step(&a1, &api1, now(&srv)).await;
    assert_eq!(srv.lock().unwrap().requests.len(), 1);
    pocketpane_core::people::contacts::again();
    desk::step(&b, &apib, now(&srv)).await;
    let req = b.lock().await.db().list("requests").unwrap().0;
    let id = req[0]["request_id"].as_str().unwrap().to_string();
    let r = desk::act(
        &b,
        &apib,
        &act("people.request", json!({ "id": id, "yes": true })),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true);
    // Off Bob's list at once, before the server is told.
    assert_eq!(b.lock().await.db().list("requests").unwrap().0, json!([]));
    desk::step(&b, &apib, now(&srv)).await;
    assert!(
        srv.lock().unwrap().contacts[BOB]
            .iter()
            .any(|c| c["account_id"] == ALICE)
    );

    // A sentence from the page: written at once, sent, read on Bob's side as not looked at.
    let r = desk::act(
        &a1,
        &api1,
        &act(
            "people.say",
            json!({ "peer": BOB, "text": "hello", "client_id": "c1" }),
        ),
        now(&srv),
    )
    .await;
    let id1 = r["msg_id"].as_str().unwrap().to_string();
    // The same click twice is one sentence.
    let again = desk::act(
        &a1,
        &api1,
        &act(
            "people.say",
            json!({ "peer": BOB, "text": "hello", "client_id": "c1" }),
        ),
        now(&srv),
    )
    .await;
    assert_eq!(again["msg_id"], json!(id1));
    a1.lock().await.flush(now(&srv)).await;
    b.lock().await.poll(now(&srv)).await.unwrap();
    assert_eq!(b.lock().await.db().unread().get(ALICE), Some(&1));
    // My other computer has it as mine: nothing to look at there.
    a2.lock().await.poll(now(&srv)).await.unwrap();
    assert_eq!(a2.lock().await.db().unread().get(BOB), None);

    // Bob answers; looked at on one of my computers, it is looked at on the other too.
    later(&srv, 1_000);
    let said = b
        .lock()
        .await
        .say(ALICE, "received", None, now(&srv))
        .unwrap();
    b.lock().await.flush(now(&srv)).await;
    a1.lock().await.poll(now(&srv)).await.unwrap();
    a2.lock().await.poll(now(&srv)).await.unwrap();
    assert_eq!(a1.lock().await.db().unread().get(BOB), Some(&1));
    assert_eq!(a2.lock().await.db().unread().get(BOB), Some(&1));
    let r = desk::act(
        &a1,
        &api1,
        &act("people.read", json!({ "peer": BOB, "upto_msg_id": said })),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true);
    assert_eq!(a1.lock().await.db().unread().get(BOB), None);
    {
        let s = srv.lock().unwrap();
        let seen = s
            .push_seen
            .iter()
            .find(|(d, _)| d == ALICE_PC1)
            .expect("push-seen");
        assert_eq!(seen.1["peer"], BOB);
        assert!(seen.1["upto_seq"].as_i64().unwrap() > 0);
    }
    a1.lock().await.flush(now(&srv)).await;
    a2.lock().await.poll(now(&srv)).await.unwrap();
    desk::look(&mut *a2.lock().await, now(&srv));
    assert_eq!(a2.lock().await.db().unread().get(BOB), None);

    // The page's lines: mine and theirs, a file's key never in them.
    let t = desk::act(
        &a1,
        &api1,
        &act("people.thread", json!({ "peer": BOB })),
        now(&srv),
    )
    .await;
    let lines = t["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 2, "{t}");
    assert_eq!(lines[0]["who"], "me");
    assert_eq!(lines[1]["who"], "them");
    assert_eq!(lines[1]["text"], "received");

    // Taken back within two minutes: gone on Bob's side too; after, too late.
    let r = desk::act(
        &a1,
        &api1,
        &act(
            "people.say",
            json!({ "peer": BOB, "text": "sent by mistake" }),
        ),
        now(&srv),
    )
    .await;
    let wrong = r["msg_id"].as_str().unwrap().to_string();
    a1.lock().await.flush(now(&srv)).await;
    later(&srv, 30_000);
    let r = desk::act(
        &a1,
        &api1,
        &act("people.retract", json!({ "peer": BOB, "msg_id": wrong })),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    a1.lock().await.flush(now(&srv)).await;
    b.lock().await.poll(now(&srv)).await.unwrap();
    assert_eq!(
        b.lock().await.db().message(ALICE, &wrong).unwrap().status,
        "retracted"
    );
    later(&srv, 3 * 60_000);
    let r = desk::act(
        &a1,
        &api1,
        &act("people.retract", json!({ "peer": BOB, "msg_id": id1 })),
        now(&srv),
    )
    .await;
    assert_eq!(r["error"], "too_late");

    // A note for Bob, on both of my computers.
    let r = desk::act(
        &a1,
        &api1,
        &act(
            "people.set",
            json!({ "peer": BOB, "alias": "  Little Bo " }),
        ),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true);
    a1.lock().await.flush(now(&srv)).await;
    a2.lock().await.poll(now(&srv)).await.unwrap();
    let m = a2
        .lock()
        .await
        .db()
        .self_meta(&format!("self.contact.meta|{BOB}"))
        .unwrap();
    assert_eq!(m["remark"], "Little Bo");
    let r = desk::act(
        &a1,
        &api1,
        &act("people.set", json!({ "peer": BOB, "tier": "boss" })),
        now(&srv),
    )
    .await;
    assert_eq!(r["error"], "bad_request");

    // A file: up sealed, Bob fetches it whole.
    let dir = std::env::temp_dir().join(format!("cs-desk-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    pocketpane_core::people::contacts::set_dir(&dir.join("people"));
    let f = dir.join("quote.txt");
    std::fs::write(&f, "three thousand").unwrap();
    let r = desk::act(
        &a1,
        &api1,
        &act(
            "people.say",
            json!({ "peer": BOB, "text": "",
        "files": [f.to_string_lossy()] }),
        ),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true, "{r}");
    let fid = r["msg_id"].as_str().unwrap().to_string();
    a1.lock().await.flush(now(&srv)).await;
    b.lock().await.poll(now(&srv)).await.unwrap();
    let got = desk::act(
        &b,
        &apib,
        &act(
            "people.file",
            json!({ "peer": ALICE, "msg_id": fid, "n": 0 }),
        ),
        now(&srv),
    )
    .await;
    assert_eq!(got["ok"], true, "{got}");
    assert_eq!(
        std::fs::read_to_string(got["path"].as_str().unwrap()).unwrap(),
        "three thousand"
    );
    // Nothing of the file's key in what the page is given.
    let t = desk::act(
        &b,
        &apib,
        &act("people.thread", json!({ "peer": ALICE })),
        now(&srv),
    )
    .await;
    assert!(!t.to_string().contains("file_key"));

    // A report with what they said lately.
    let r = desk::act(
        &a1,
        &api1,
        &act(
            "people.report",
            json!({ "peer": BOB, "reason": "scam", "recent": true }),
        ),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true);
    assert_eq!(
        srv.lock().unwrap().reports[0]["attach_messages"][0]["text"],
        "received"
    );

    // Removed: gone here at once, the server told, a new profile key for my own devices.
    let r = desk::act(
        &a1,
        &api1,
        &act("people.remove", json!({ "peer": BOB })),
        now(&srv),
    )
    .await;
    assert_eq!(r["ok"], true);
    assert!(
        a1.lock()
            .await
            .db()
            .conversation(BOB)
            .iter()
            .all(|m| m.kind != "chat")
    );
    desk::step(&a1, &api1, now(&srv)).await;
    assert!(srv.lock().unwrap().contacts[ALICE].is_empty());
    a1.lock().await.flush(now(&srv)).await;
    a2.lock().await.poll(now(&srv)).await.unwrap();
    let rotated = a2
        .lock()
        .await
        .db()
        .conversation(ALICE)
        .iter()
        .any(|m| m.r#type.as_deref() == Some("self.profile_key"));
    assert!(rotated, "my other computer got the new profile key");
    let _ = (api2, std::fs::remove_dir_all(&dir));
}

/// A matter from the Mac (mac-contacts batch 3): sent by me, accepted on Bob's computer, a step the
/// matter would skip never sent, cancelled; the same plaintexts the phone sends.
#[tokio::test]
async fn a_matter_tapped_on_the_computer() {
    use pocketpane_core::people::desk_ask;
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let mut b = serde_json::Map::new();
    b.insert("title".into(), json!("Clean up old logs"));
    b.insert(
        "items".into(),
        json!([{ "item_id": "i1", "text": "Delete logs older than 30 days", "level": "must" }]),
    );
    let ask = desk_ask::brief(
        &mut pc1.node,
        BOB,
        &b,
        "clone",
        Some("CouchShip"),
        None,
        now(&srv),
    )
    .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(now(&srv)).await.unwrap();
    let got = pocketpane_core::ask::get(bob.node.db(), &ask).expect("Bob has it");
    assert_eq!(got.role, "taker");
    assert_eq!(got.folded.fields["title"], "Clean up old logs");
    // Bob's home page has it as a fact (waiting for him to take it); mine as one sent.
    let c = desk_ask::cards(&bob.node);
    let mine = &c["asks"][0];
    assert_eq!(mine["ask_id"], json!(ask));
    assert_eq!(mine["role"], "taker");
    assert_eq!(mine["folded"]["state"], "sent");
    assert!(
        mine["folded"].get("versions").is_none(),
        "only the page reads them"
    );
    assert_eq!(mine["page"]["questions"], json!([]));
    assert!(mine["page"]["state_since"].is_i64());
    // Bob accepts on his computer.
    later(&srv, 1_000);
    let r = desk_ask::act(
        &mut bob.node,
        &json!({ "ask_id": ask, "what": "accept" }),
        now(&srv),
    );
    assert_eq!(r["ok"], true, "{r}");
    // Accepting twice: the fold would skip it, nothing is sent.
    let r = desk_ask::act(
        &mut bob.node,
        &json!({ "ask_id": ask, "what": "accept" }),
        now(&srv),
    );
    assert_eq!(r["error"], "gone");
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    let mine = pocketpane_core::ask::get(pc1.node.db(), &ask).unwrap();
    assert_eq!(mine.shown_state(), Some("working"));
    // A review before anything was delivered is not taken.
    let r = desk_ask::act(
        &mut pc1.node,
        &json!({ "ask_id": ask, "what": "review", "outcome": "accept" }),
        now(&srv),
    );
    assert_eq!(r["error"], "gone");
    // Cancelled by me.
    later(&srv, 1_000);
    let r = desk_ask::act(
        &mut pc1.node,
        &json!({ "ask_id": ask, "what": "cancel", "note": "no need" }),
        now(&srv),
    );
    assert_eq!(r["ok"], true, "{r}");
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(now(&srv)).await.unwrap();
    assert_eq!(
        pocketpane_core::ask::get(bob.node.db(), &ask)
            .unwrap()
            .shown_state(),
        Some("cancelled")
    );
    let v = desk_ask::view(&pc1.node, &ask).unwrap();
    assert_eq!(v["events"].as_array().unwrap().len(), 3);
    // What the page reads besides the fold: accepted, then cancelled with my words.
    assert!(v["page"]["accept"]["at_ms"].is_i64());
    assert_eq!(v["page"]["cancel"]["note"], "no need");
    // What my computer told my devices of it is read back here too (the newest).
    for usd in [0.1, 0.42] {
        later(&srv, 10);
        pc1.node
            .queue(
                ALICE,
                json!({ "type": "self.ask.cost", "ask_id": ask, "cost_usd": usd }),
                "none",
                vec![],
                None,
                now(&srv),
            )
            .unwrap();
    }
    let v = desk_ask::view(&pc1.node, &ask).unwrap();
    assert_eq!(v["told"]["cost"]["cost_usd"], 0.42);
    // Over and not mine to look at again: off the cards.
    assert!(
        desk_ask::cards(&pc1.node)["asks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["ask_id"] != json!(ask))
    );
    // On both sides it is among "finished matters" (the phone's finishedOf), never among the open.
    let done = desk_ask::list(&pc1.node, BOB, "done");
    assert_eq!(done.len(), 1);
    assert_eq!(done[0]["ask_id"], json!(ask));
    assert_eq!(done[0]["state"], "cancelled");
    assert!(done[0]["ended_at"].as_i64().unwrap() > 0);
    assert_eq!(desk_ask::list(&bob.node, ALICE, "done")[0]["role"], "taker");
    assert!(desk_ask::list(&pc1.node, BOB, "open").is_empty());
    // A second one Bob ignores: among his "ignored matters" with when, not among the done; back once unignored.
    let ask2 = desk_ask::brief(
        &mut pc1.node,
        BOB,
        &b,
        "clone",
        Some("CouchShip"),
        None,
        now(&srv),
    )
    .unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(now(&srv)).await.unwrap();
    later(&srv, 1_000);
    let r = desk_ask::act(
        &mut bob.node,
        &json!({ "ask_id": ask2, "what": "ignore" }),
        now(&srv),
    );
    assert_eq!(r["ok"], true, "{r}");
    let ig = desk_ask::list(&bob.node, ALICE, "ignored");
    assert_eq!(ig.len(), 1);
    assert_eq!(ig[0]["ask_id"], json!(ask2));
    assert!(ig[0]["ignored_at"].is_i64(), "{ig:?}");
    assert_eq!(desk_ask::list(&bob.node, ALICE, "done").len(), 1);
    let r = desk_ask::act(
        &mut bob.node,
        &json!({ "ask_id": ask2, "what": "unignore" }),
        now(&srv),
    );
    assert_eq!(r["ok"], true, "{r}");
    assert!(desk_ask::list(&bob.node, ALICE, "ignored").is_empty());
}

/// "Entrust it to someone else" from the Mac: Bob does not take it and says why; it waits for me (a card), then goes
/// to someone else as it is, the names in it changed; the old one is put away for me.
#[tokio::test]
async fn a_matter_not_taken_goes_to_someone_else() {
    use pocketpane_core::people::desk_ask;
    let (srv, _phone, mut pc1, _pc2, mut bob) = world().await;
    let mut b = serde_json::Map::new();
    b.insert("title".into(), json!("Change the picture"));
    b.insert(
        "one_line".into(),
        json!("Please have Bob change the home page picture"),
    );
    b.insert(
        "items".into(),
        json!([{ "item_id": "i1", "text": "Bob has changed the home page picture", "level": "must" }]),
    );
    let ask = desk_ask::brief(&mut pc1.node, BOB, &b, "clone", None, None, now(&srv)).unwrap();
    pc1.node.flush(now(&srv)).await;
    bob.node.poll(now(&srv)).await.unwrap();
    later(&srv, 1_000);
    let r = desk_ask::act(
        &mut bob.node,
        &json!({ "ask_id": ask, "what": "decline", "reason": "no time this week" }),
        now(&srv),
    );
    assert_eq!(r["ok"], true, "{r}");
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    // Not taken: it waits for me, with what Bob said.
    let c = desk_ask::cards(&pc1.node);
    let it = c["asks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["ask_id"] == json!(ask))
        .expect("waits for me")
        .clone();
    assert_eq!(it["folded"]["state"], "declined");
    assert_eq!(it["page"]["decline"]["reason"], "no time this week");
    // To someone else (anyone but Bob; the test needs no second person's devices).
    let carol = "a_cccccccccccccccccccccccc";
    let r = desk_ask::swap(
        &mut pc1.node,
        &json!({ "ask_id": ask, "to": carol, "old_names": ["Bob"], "new_name": "Carol" }),
        now(&srv),
    );
    assert_eq!(r["ok"], true, "{r}");
    let new_id = r["ask_id"].as_str().unwrap().to_string();
    // The brief as it goes (kept here before the server takes it).
    let sent = pc1
        .node
        .db()
        .about(carol, &new_id)
        .into_iter()
        .find_map(|m| m.plain.filter(|p| p["type"] == "ask.brief"))
        .expect("the brief to Carol");
    assert_eq!(
        sent["one_line"],
        "Please have Carol change the home page picture"
    );
    assert_eq!(
        sent["items"][0]["text"],
        "Carol has changed the home page picture"
    );
    assert_eq!(sent["title"], "Change the picture");
    assert_eq!(sent["by"], "clone");
    let links = pc1
        .node
        .db()
        .self_meta(&format!("self.ask.links|{new_id}"))
        .unwrap();
    assert_eq!(links["swapped_from"]["peer"], BOB);
    // The old one is put away (as "Got it"), the card gone.
    let c = desk_ask::cards(&pc1.node);
    assert!(
        c["asks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["ask_id"] != json!(ask))
    );
    // To the same one who did not take it: refused.
    let r = desk_ask::swap(
        &mut pc1.node,
        &json!({ "ask_id": ask, "to": BOB }),
        now(&srv),
    );
    assert_eq!(r["error"], "bad_request");
}

// ---------------------------------------------------------------- a task's "people" on the Mac

/// `people.task`, `people.task.say`, `people.task.view`: added and taken out only on my side, the
/// same changes the phone sends; 「@」 from the task's page goes to Bob alone, its window only in my
/// own copies; once per press; nobody outside the window is spoken to.
#[tokio::test]
async fn a_tasks_people_from_the_mac() {
    use pocketpane_core::people::desk_task;
    let (srv, phone, mut pc1, mut pc2, mut bob) = world().await;
    let k = bob.keys.load().unwrap().unwrap().account.unwrap();
    let hi = json!({ "type": "contact.hello", "profile_key": b64(&k.profile_key), "profile_version": 3,
                     "account_sign_fpr": account_fpr(&sign_public(&k.sign_priv)), "caps": ["people/1", "ask/1"] });
    bob.node
        .queue(ALICE, hi, "none", vec![], None, now(&srv))
        .unwrap();
    bob.node.flush(now(&srv)).await;
    pc1.node.poll(now(&srv)).await.unwrap();
    assert!(
        task_people::is_contact(pc1.node.db(), BOB),
        "Bob is a contact"
    );
    let carol = "a_cccccccccccccccccccccccc";
    let set = |n: &mut N, extra: Value| {
        let mut a = json!({ "task_id": "t_1", "project": "shop", "peer": BOB, "on": true });
        for (k, v) in extra.as_object().unwrap() {
            a[k] = v.clone();
        }
        desk_task::set(n, &a, now(&srv))
    };
    assert_eq!(
        set(&mut pc1.node, json!({ "peer": carol }))["error"],
        "not_contact"
    );
    assert_eq!(set(&mut pc1.node, json!({}))["ok"], true);
    assert_eq!(in_window(&pc1, "t_1"), [BOB]);
    assert_eq!(set(&mut pc1.node, json!({}))["same"], true, "tapped twice");
    // 「@Bob ……」 from the task's page.
    let say = json!({ "task_id": "t_1", "project": "shop", "peer": BOB, "text": "  where are we in the queue? ",
                      "client_id": "c_0000000000000001" });
    let r = desk_task::say(&mut pc1.node, &say, now(&srv));
    let id = r["msg_id"].as_str().unwrap().to_string();
    assert_eq!(
        desk_task::say(&mut pc1.node, &say, now(&srv))["msg_id"],
        id.as_str(),
        "once per press"
    );
    pc1.node.flush(now(&srv)).await;
    for pc in [&mut pc2, &mut bob] {
        pc.node.poll(now(&srv)).await.unwrap();
    }
    let at_bob = bob.node.db().message(ALICE, &id).unwrap().plain.unwrap();
    assert_eq!(at_bob["text"], "where are we in the queue?");
    assert_eq!(at_bob["context"]["project_name"], "shop");
    assert!(at_bob.get("window").is_none(), "the window is never theirs");
    let mine = pc2.node.db().message(ALICE, &id).unwrap().plain.unwrap();
    assert_eq!(mine["window"]["task_id"], "t_1");
    assert_eq!(
        in_window(&pc2, "t_1"),
        [BOB],
        "my other computer knows who is in it"
    );
    let told = phone.read(&srv);
    assert!(
        told.iter()
            .any(|(_, p)| p["type"] == "self.task.people" && p["task_id"] == "t_1")
    );
    // What the page shows.
    let page = |n: &N, task: &str| {
        desk_task::view(n, &json!({ "task_id": task, "project": "shop" }), now(&srv))
    };
    let v = page(&pc1.node, "t_1");
    assert_eq!(v["here"], json!([{ "peer": BOB, "scope": "window" }]));
    let talk = v["talk"].as_array().unwrap();
    assert_eq!(talk.len(), 1);
    assert_eq!(
        (&talk[0]["peer"], &talk[0]["text"], &talk[0]["who"]),
        (
            &json!(BOB),
            &json!("where are we in the queue?"),
            &json!("me")
        )
    );
    assert_eq!(
        page(&pc1.node, "t_2")["talk"],
        json!([]),
        "said in t_1 only"
    );
    // Taken out: nothing more to Bob from here, the card's place remembered.
    assert_eq!(set(&mut pc1.node, json!({ "on": false }))["ok"], true);
    assert!(in_window(&pc1, "t_1").is_empty());
    let again = json!({ "task_id": "t_1", "peer": BOB, "text": "still there" });
    assert_eq!(
        desk_task::say(&mut pc1.node, &again, now(&srv))["error"],
        "not_in_window"
    );
    let v = page(&pc1.node, "t_1");
    assert!(v["out"][BOB].is_i64());
    assert_eq!(
        v["talk"].as_array().unwrap().len(),
        1,
        "what was said stays"
    );
    // The whole project: every window of it; taken out of the project, out of them all.
    later(&srv, 10);
    let all = json!({ "scope": "project", "project_id": "p_shop" });
    assert_eq!(set(&mut pc1.node, all)["ok"], true);
    assert_eq!(in_window(&pc1, "t_9"), [BOB]);
    assert_eq!(
        task_people::state(pc1.node.db(), "t_9", Some("shop"), BOB, None),
        task_people::State::In(Scope::Project)
    );
    assert!(task_people::in_this_project(
        pc1.node.db(),
        "shop",
        ALICE_PC1,
        Some("p_shop"),
        BOB
    ));
    let here = json!({ "task_id": "t_9", "scope": "window" });
    assert_eq!(set(&mut pc1.node, here)["same"], true);
    later(&srv, 10);
    let out = json!({ "on": false, "scope": "project" });
    assert_eq!(set(&mut pc1.node, out)["ok"], true);
    assert!(in_window(&pc1, "t_9").is_empty());
    assert_eq!(set(&mut pc1.node, json!({ "on": false }))["same"], true);
    let bad = json!({ "project": "", "scope": "project" });
    assert_eq!(set(&mut pc1.node, bad)["error"], "no_project");
    // Hung on no matter when asked for none; nothing said is nothing sent.
    later(&srv, 10);
    set(&mut pc1.node, json!({}));
    let none =
        json!({ "task_id": "t_1", "peer": BOB, "text": "just say anything", "ask_id": null });
    let r = desk_task::say(&mut pc1.node, &none, now(&srv));
    let m = pc1.node.db().message(ALICE, r["msg_id"].as_str().unwrap());
    assert!(m.unwrap().plain.unwrap()["context"].get("ask_id").is_none());
    let blank = json!({ "task_id": "t_1", "peer": BOB, "text": "   " });
    assert_eq!(
        desk_task::say(&mut pc1.node, &blank, now(&srv))["error"],
        "empty"
    );
}
