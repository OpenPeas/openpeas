//! The Rust pairing service (`crates/core/src/pairing/service.rs`) through the flows the earlier
//! Node test `apps/desktop/core/test/pairing-service.test.ts` drove with `PP_TEST_PAIRING=rust` —
//! that folder is gone, and these flows had no test left. Each test is named after the original
//! scenario (S1～S17, APD3, APDM, C9).
//!
//! The account service is an in-memory fake on a local port, ported rule for rule from
//! `spikes/pairing-desktop/test/fake-account.mjs` (v3): device signatures (`pp-action-v1`), the
//! allow signature (`pp-pcallow-v1`) and the relay challenge (`pp-challenge-v1`) are really
//! verified. The phones are not under test: they act on the fake's state directly (register, scan,
//! lock, reveal, read their access rows), with real keys. Keys are in files ([`KeyFiles`]) in a
//! temporary folder; the keychain is never touched.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use pocketpane_core::pairing::service::{
    AccessRequest, Claude, Options, Pairing, check_for, normalize_server,
};
use pocketpane_core::pairing::store::{KeyFiles, Store};
use pocketpane_crypto::pairing as crypto;
use pocketpane_protocol::pairing::decode_payload;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// =================================================================== the fake account service

fn rand_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).unwrap();
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn rid(prefix: &str) -> String {
    format!("{prefix}_{}", rand_hex(12))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

/// ISO 8601 with milliseconds, UTC.
fn iso(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil from days (H. Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        (rem / 60) % 60,
        rem % 60,
        ms % 1000
    )
}

fn b64_len(v: &Value, n: usize) -> bool {
    v.as_str()
        .and_then(|s| STANDARD.decode(s).ok())
        .is_some_and(|b| b.len() == n)
}

#[derive(Clone)]
struct Dev {
    id: String,
    kind: &'static str,
    label: String,
    platform: String,
    sign_pub: String,
    agree_pub: String,
    /// `unbound`, `active`, `revoked`.
    status: String,
    account: Option<String>,
    require_approval: bool,
    last_seen: Instant,
}

struct Offer {
    id: String,
    pc: String,
    status: String,
    claimed: Option<String>,
}

#[derive(Clone)]
struct Ar {
    id: String,
    pc: String,
    phone: String,
    origin: String,
    /// `pending`, `allowed`, `denied`, `cancelled`.
    status: String,
    at: u64,
    decided: u64,
    login_method: Option<String>,
    pc_signature: Option<String>,
    phone_commit: Option<String>,
    pc_nonce: Option<String>,
    phone_nonce: Option<String>,
}

struct Notice {
    id: String,
    to: String,
    seq: u64,
    phone: String,
    label: String,
    platform: String,
    method: String,
    at: String,
}

#[derive(Default)]
struct S {
    accounts: HashMap<String, String>, // email -> account
    emails: HashMap<String, String>,   // account -> email
    devices: Vec<Dev>,
    offers: Vec<Offer>,
    nonces: HashMap<String, String>, // nonce -> device
    requests: Vec<Ar>,
    pairings: HashMap<(String, String), bool>, // (pc, phone) -> active
    notices: Vec<Notice>,
    seq: u64,
    tick: u64,
    generation: u64,
}

type Err = (u16, &'static str);

impl S {
    fn now(&mut self) -> u64 {
        self.tick += 1;
        now_ms() + self.tick
    }
    fn dev(&self, id: &str) -> Option<&Dev> {
        self.devices.iter().find(|d| d.id == id)
    }
    fn dev_mut(&mut self, id: &str) -> Option<&mut Dev> {
        self.devices.iter_mut().find(|d| d.id == id)
    }
    fn active(&self, acc: &str, kind: &str) -> Vec<Dev> {
        self.devices
            .iter()
            .filter(|d| d.account.as_deref() == Some(acc) && d.status == "active" && d.kind == kind)
            .cloned()
            .collect()
    }
    fn pending(&self, pc: &str, phone: &str) -> Option<usize> {
        self.requests
            .iter()
            .position(|r| r.pc == pc && r.phone == phone && r.status == "pending")
    }
    fn add_request(&mut self, pc: &str, phone: &str, origin: &str, method: Option<&str>) -> usize {
        if let Some(i) = self.pending(pc, phone) {
            return i;
        }
        let at = self.now();
        self.requests.push(Ar {
            id: rid("ar"),
            pc: pc.into(),
            phone: phone.into(),
            origin: origin.into(),
            status: "pending".into(),
            at,
            decided: 0,
            login_method: method.map(String::from),
            pc_signature: None,
            phone_commit: None,
            pc_nonce: None,
            phone_nonce: None,
        });
        self.requests.len() - 1
    }
    fn request_view(&self, r: &Ar) -> Value {
        let p = self.dev(&r.phone).unwrap();
        json!({
            "request_id": r.id, "origin": r.origin, "phone_device_id": p.id,
            "phone_label": p.label, "phone_platform": p.platform,
            "phone_sign_public_key": p.sign_pub, "phone_agree_public_key": p.agree_pub,
            "login_method": r.login_method, "requested_at": iso(r.at),
            "phone_commit": r.phone_commit, "pc_nonce": r.pc_nonce, "phone_nonce": r.phone_nonce,
        })
    }
    fn access_of(&self, pc: &str, phone: &str) -> &'static str {
        if self.pairings.get(&(pc.into(), phone.into())) == Some(&true) {
            return "active";
        }
        if self.pending(pc, phone).is_some() {
            return "waiting";
        }
        let last = self
            .requests
            .iter()
            .filter(|r| r.pc == pc && r.phone == phone)
            .max_by_key(|r| r.at);
        if last.is_some_and(|r| r.status == "denied") {
            "denied"
        } else {
            "none"
        }
    }
    fn device_view(&self, d: &Dev, caller: Option<&Dev>) -> Value {
        let mut v = json!({
            "id": d.id, "kind": d.kind, "label": d.label, "platform": d.platform, "status": d.status,
        });
        if d.kind == "pc" {
            v["require_approval"] = json!(d.require_approval);
        }
        if d.kind == "phone"
            && let Some(c) = caller.filter(|c| c.kind == "pc")
        {
            v["access"] = json!(self.access_of(&c.id, &d.id));
        }
        v
    }
    fn revoke(&mut self, id: &str) {
        if let Some(d) = self.dev_mut(id) {
            d.status = "revoked".into();
        }
        for ((pc, ph), v) in self.pairings.iter_mut() {
            if *v && (pc == id || ph == id) {
                *v = false;
            }
        }
        for r in &mut self.requests {
            if r.status == "pending" && (r.pc == id || r.phone == id) {
                r.status = "cancelled".into();
            }
        }
        for o in &mut self.offers {
            if o.pc == id && o.status == "open" {
                o.status = "cancelled".into();
            }
        }
    }
    fn changed(&mut self, cv: &Condvar) {
        self.generation += 1;
        cv.notify_all();
    }
    fn access_rows(&self, acc: &str, phone: &str) -> Value {
        let rows: Vec<Value> = self
            .active(acc, "pc")
            .iter()
            .map(|pc| {
                let st = self.access_of(&pc.id, phone);
                let req0 = self.pending(&pc.id, phone).map(|i| &self.requests[i]);
                let allowed = self
                    .requests
                    .iter()
                    .filter(|r| r.pc == pc.id && r.phone == phone && r.status == "allowed")
                    .max_by_key(|r| r.decided);
                let state = match st {
                    "active" => "active",
                    "waiting" => {
                        if pc.require_approval || req0.is_some_and(|r| r.origin != "phone_join") {
                            "waiting"
                        } else {
                            "waiting_pc_online"
                        }
                    }
                    x => x,
                };
                json!({
                    "pc_device_id": pc.id, "label": pc.label,
                    "online": pc.last_seen.elapsed() < Duration::from_secs(90),
                    "require_approval": pc.require_approval, "state": state,
                    "request_id": if st == "active" { json!(allowed.map(|r| r.id.clone())) } else { json!(req0.map(|r| r.id.clone())) },
                    "pc_sign_public_key": pc.sign_pub, "pc_agree_public_key": pc.agree_pub,
                    "pc_signature": if st == "active" { json!(allowed.and_then(|r| r.pc_signature.clone())) } else { Value::Null },
                    "origin": req0.map(|r| r.origin.clone()),
                    "committed": req0.is_some_and(|r| r.phone_commit.is_some()),
                    "pc_nonce": req0.and_then(|r| r.pc_nonce.clone()),
                })
            })
            .collect();
        Value::Array(rows)
    }
}

fn version_of(body: &Value) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    body.to_string().hash(&mut h);
    format!("{:016x}", h.finish())
}

struct Inner {
    name: String,
    relay_url: Option<String>,
    s: Mutex<S>,
    cv: Condvar,
}

/// The fake account service.
#[derive(Clone)]
struct Fake {
    url: String,
    inner: Arc<Inner>,
}

struct Http<'a> {
    method: &'a str,
    path: &'a str,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Value,
}

impl Http<'_> {
    fn wait(&self) -> u64 {
        self.query
            .get("wait")
            .and_then(|w| w.parse::<u64>().ok())
            .unwrap_or(0)
            .min(25)
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, S> {
        self.s.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Waits until something changes, at most `secs`.
    fn wait_change<'a>(&'a self, g: MutexGuard<'a, S>, secs: f64) -> MutexGuard<'a, S> {
        if secs <= 0.0 {
            return g;
        }
        let start = g.generation;
        let deadline = Instant::now() + Duration::from_secs_f64(secs);
        let mut g = g;
        while g.generation == start {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            g = self.cv.wait_timeout(g, left).unwrap().0;
        }
        g
    }

    /// A device-signed request (`pp-action-v1`); the device's id.
    fn device(&self, s: &mut S, h: &Http, allow_unbound: bool) -> Result<String, Err> {
        let id = h.headers.get("x-device-id").cloned().unwrap_or_default();
        let nonce = h.headers.get("x-nonce").cloned().unwrap_or_default();
        let sig = h.headers.get("x-signature").cloned().unwrap_or_default();
        let ok_nonce = s.nonces.get(&nonce) == Some(&id);
        let Some(d) = s.dev(&id).cloned() else {
            return Err((401, "unauthenticated"));
        };
        if !ok_nonce {
            return Err((401, "unauthenticated"));
        }
        s.nonces.remove(&nonce);
        if !crypto::verify(
            &d.sign_pub,
            &crypto::action_message(&id, &nonce, h.method, h.path),
            &sig,
        ) {
            return Err((401, "unauthenticated"));
        }
        if d.status == "revoked" || (d.status != "active" && !allow_unbound) {
            return Err((403, "forbidden"));
        }
        s.dev_mut(&id).unwrap().last_seen = Instant::now();
        Ok(id)
    }

    fn handle(&self, h: &Http) -> Result<(u16, Value), Err> {
        let parts: Vec<&str> = h.path.trim_start_matches('/').split('/').collect();
        let mut s = self.lock();
        match (h.method, parts.as_slice()) {
            ("GET", ["v1", "server-config"]) => Ok((
                200,
                json!({ "schema": 1, "name": self.name, "relay_url": self.relay_url,
                    "login_methods": ["email"],
                    "downloads": { "ios": "https://apps.apple.com/app/couchship", "android": "https://play.google.com/store/apps/details?id=com.contrarian.couchship", "mac": "https://couchship.com/download/mac" } }),
            )),
            ("POST", ["v1", "devices", id, "challenge"]) => {
                let d = s.dev(id).ok_or((404, "not_found"))?;
                if d.status == "revoked" {
                    return Err((403, "forbidden"));
                }
                let n = rand_hex(16);
                s.nonces.insert(n.clone(), id.to_string());
                Ok((200, json!({ "nonce": n })))
            }
            ("POST", ["v1", "devices", id, "token"]) => {
                // Relay credentials: the challenge signed `pp-challenge-v1`.
                let nonce = h.body["nonce"].as_str().unwrap_or("").to_string();
                let sig = h.body["signature"].as_str().unwrap_or("");
                let d = s.dev(id).cloned().ok_or((404, "not_found"))?;
                if s.nonces.remove(&nonce).as_deref() != Some(*id) {
                    return Err((401, "unauthenticated"));
                }
                if !crypto::verify(&d.sign_pub, &crypto::challenge_message(id, &nonce), sig) {
                    return Err((401, "unauthenticated"));
                }
                if d.status != "active" {
                    return Err((403, "forbidden"));
                }
                let t = now_ms();
                Ok((
                    200,
                    json!({ "mqtt_username": id, "mqtt_password": rand_hex(24),
                        "expires_at": iso(t + 3_600_000), "refresh_after": iso(t + 1_800_000) }),
                ))
            }
            ("POST", ["v1", "pc-offers"]) => {
                let b = &h.body;
                let id = b["pc_device_id"].as_str().unwrap_or("").to_string();
                let sk = b["sign_public_key"].as_str().unwrap_or("").to_string();
                let ak = b["agree_public_key"].as_str().unwrap_or("").to_string();
                if let Some(d) = s.dev(&id) {
                    if d.sign_pub != sk || d.agree_pub != ak || d.status == "revoked" {
                        return Err((409, "conflict"));
                    }
                } else {
                    s.devices.push(Dev {
                        id: id.clone(),
                        kind: "pc",
                        label: b["label"].as_str().unwrap_or("").into(),
                        platform: b["platform"].as_str().unwrap_or("").into(),
                        sign_pub: sk,
                        agree_pub: ak,
                        status: "unbound".into(),
                        account: None,
                        require_approval: true,
                        last_seen: Instant::now(),
                    });
                }
                for o in &mut s.offers {
                    if o.pc == id && o.status == "open" {
                        o.status = "cancelled".into();
                    }
                }
                let o = rid("o");
                s.offers.push(Offer {
                    id: o.clone(),
                    pc: id,
                    status: "open".into(),
                    claimed: None,
                });
                s.changed(&self.cv);
                Ok((
                    201,
                    json!({ "offer_id": o, "expires_at": iso(now_ms() + 300_000) }),
                ))
            }
            ("GET", ["v1", "pc-offers", oid]) => {
                let pc = self.device(&mut s, h, true)?;
                let find = |s: &S| s.offers.iter().position(|o| o.id == *oid && o.pc == pc);
                let i = find(&s).ok_or((404, "not_found"))?;
                if s.offers[i].status == "open" && h.wait() > 0 {
                    s = self.wait_change(s, h.wait() as f64);
                }
                let o = &s.offers[find(&s).unwrap()];
                let mut claimed = Value::Null;
                if o.status == "claimed" {
                    let ph = s.dev(o.claimed.as_ref().unwrap()).unwrap();
                    let me = s.dev(&pc).unwrap();
                    let others: Vec<Value> = s
                        .requests
                        .iter()
                        .filter(|r| r.pc == pc && r.origin == "pc_join" && r.status == "pending")
                        .map(|r| {
                            let p = s.dev(&r.phone).unwrap();
                            json!({ "request_id": r.id, "phone_device_id": p.id, "phone_label": p.label,
                                "phone_platform": p.platform, "phone_sign_public_key": p.sign_pub,
                                "phone_agree_public_key": p.agree_pub })
                        })
                        .collect();
                    claimed = json!({
                        "phone_device_id": ph.id, "phone_label": ph.label,
                        "phone_sign_public_key": ph.sign_pub, "phone_agree_public_key": ph.agree_pub,
                        "account_email": me.account.as_ref().and_then(|a| s.emails.get(a)),
                        "other_phones": others,
                    });
                }
                Ok((
                    200,
                    json!({ "offer_id": o.id, "status": o.status, "claimed": claimed }),
                ))
            }
            ("GET", ["v1", "access-requests"]) => {
                let pc = self.device(&mut s, h, false)?;
                let build = |s: &S| {
                    let mut list: Vec<&Ar> = s
                        .requests
                        .iter()
                        .filter(|r| r.pc == pc && r.status == "pending")
                        .collect();
                    list.sort_by_key(|r| r.at);
                    json!({
                        "requests": list.iter().map(|r| s.request_view(r)).collect::<Vec<_>>(),
                        "require_approval": s.dev(&pc).unwrap().require_approval,
                    })
                };
                let mut body = build(&s);
                if let Some(since) = h.query.get("since") {
                    if since.len() != 16 || !since.chars().all(|c| c.is_ascii_hexdigit()) {
                        return Err((400, "bad_request"));
                    }
                    let deadline = Instant::now() + Duration::from_secs(h.wait());
                    while version_of(&body) == *since && Instant::now() < deadline {
                        let left = deadline.saturating_duration_since(Instant::now());
                        s = self.wait_change(s, left.as_secs_f64());
                        body = build(&s);
                    }
                } else if body["requests"].as_array().unwrap().is_empty() && h.wait() > 0 {
                    s = self.wait_change(s, h.wait() as f64);
                    body = build(&s);
                }
                let v = version_of(&body);
                body["version"] = json!(v);
                Ok((200, body))
            }
            ("POST", ["v1", "access-requests"]) => {
                let pc = self.device(&mut s, h, false)?;
                let acc = s.dev(&pc).unwrap().account.clone();
                let phone = h.body["phone_device_id"].as_str().unwrap_or("").to_string();
                match s.dev(&phone) {
                    Some(p) if p.account == acc && p.status == "active" => {}
                    _ => return Err((404, "not_found")),
                }
                if s.pairings.get(&(pc.clone(), phone.clone())) == Some(&true) {
                    return Err((409, "already_linked"));
                }
                let existed = s.pending(&pc, &phone);
                let i = existed.unwrap_or_else(|| s.add_request(&pc, &phone, "reopen", None));
                let v = s.request_view(&s.requests[i].clone());
                s.changed(&self.cv);
                Ok((if existed.is_some() { 200 } else { 201 }, v))
            }
            (
                "POST",
                [
                    "v1",
                    "access-requests",
                    id,
                    what @ ("allow" | "deny" | "pc-nonce"),
                ],
            ) => {
                let pc = self.device(&mut s, h, false)?;
                let i = s
                    .requests
                    .iter()
                    .position(|r| r.id == *id && r.pc == pc)
                    .ok_or((404, "not_found"))?;
                let r = s.requests[i].clone();
                let phone = s.dev(&r.phone).unwrap().clone();
                if *what == "pc-nonce" {
                    if !b64_len(&h.body["pc_nonce"], 16) {
                        return Err((400, "bad_request"));
                    }
                    if r.status != "pending" || r.phone_commit.is_none() || r.pc_nonce.is_some() {
                        return Err((409, "conflict"));
                    }
                    s.requests[i].pc_nonce = h.body["pc_nonce"].as_str().map(String::from);
                    s.changed(&self.cv);
                    return Ok((200, json!({ "request_id": r.id })));
                }
                if r.status == "cancelled" || phone.status != "active" {
                    return Err((410, "expired"));
                }
                if r.status != "pending" {
                    return Err((409, "conflict"));
                }
                let t = s.now();
                if *what == "deny" {
                    s.requests[i].status = "denied".into();
                    s.requests[i].decided = t;
                    s.changed(&self.cv);
                    return Ok((200, json!({ "request_id": r.id, "status": "denied" })));
                }
                let sig = h.body["signature"].as_str().unwrap_or("").to_string();
                let me = s.dev(&pc).unwrap();
                if !crypto::verify(
                    &me.sign_pub,
                    &crypto::pc_allow_message(
                        &r.id,
                        &pc,
                        &phone.id,
                        &phone.sign_pub,
                        &phone.agree_pub,
                    ),
                    &sig,
                ) {
                    return Err((401, "unauthenticated"));
                }
                s.requests[i].status = "allowed".into();
                s.requests[i].decided = t;
                s.requests[i].pc_signature = Some(sig);
                s.pairings.insert((pc, phone.id.clone()), true);
                s.changed(&self.cv);
                Ok((
                    200,
                    json!({ "request_id": r.id, "status": "allowed", "phone_device_id": phone.id }),
                ))
            }
            ("GET", ["v1", "notices"]) => {
                let to = self.device(&mut s, h, false)?;
                let after: u64 = h
                    .query
                    .get("after")
                    .and_then(|a| a.strip_prefix('c'))
                    .and_then(|a| a.parse().ok())
                    .unwrap_or(0);
                let count = |s: &S| {
                    s.notices
                        .iter()
                        .filter(|n| n.to == to && n.seq > after)
                        .count()
                };
                if count(&s) == 0 && h.wait() > 0 {
                    s = self.wait_change(s, h.wait() as f64);
                }
                let list: Vec<&Notice> = s
                    .notices
                    .iter()
                    .filter(|n| n.to == to && n.seq > after)
                    .collect();
                let last = list.last().map(|n| n.seq).unwrap_or(after);
                let out: Vec<Value> = list
                    .iter()
                    .map(|n| {
                        json!({ "notice_id": n.id, "kind": "login", "phone_device_id": n.phone,
                            "phone_label": n.label, "phone_platform": n.platform,
                            "login_method": n.method, "at": n.at })
                    })
                    .collect();
                Ok((200, json!({ "notices": out, "next": format!("c{last}") })))
            }
            ("GET", ["v1", "devices"]) => {
                let me = self.device(&mut s, h, false)?;
                let caller = s.dev(&me).unwrap().clone();
                let rows: Vec<Value> = s
                    .devices
                    .iter()
                    .filter(|d| d.account == caller.account)
                    .map(|d| s.device_view(d, Some(&caller)))
                    .collect();
                Ok((200, json!({ "devices": rows })))
            }
            ("PATCH", ["v1", "devices", id]) => {
                let me = self.device(&mut s, h, false)?;
                let caller = s.dev(&me).unwrap().clone();
                let d = s
                    .dev(id)
                    .filter(|d| d.account == caller.account)
                    .cloned()
                    .ok_or((404, "not_found"))?;
                if let Some(v) = h.body.get("require_approval") {
                    if me != d.id || d.kind != "pc" || !v.is_boolean() {
                        return Err((403, "forbidden"));
                    }
                    s.dev_mut(id).unwrap().require_approval = v.as_bool().unwrap();
                }
                if let Some(l) = h.body.get("label").and_then(Value::as_str) {
                    s.dev_mut(id).unwrap().label = l.into();
                }
                s.changed(&self.cv);
                let v = s.device_view(s.dev(id).unwrap(), Some(&caller));
                Ok((200, v))
            }
            ("DELETE", ["v1", "devices", id]) => {
                let me = self.device(&mut s, h, false)?;
                let acc = s.dev(&me).unwrap().account.clone();
                let d = s
                    .dev(id)
                    .filter(|d| d.account == acc)
                    .cloned()
                    .ok_or((404, "not_found"))?;
                if d.status != "revoked" {
                    s.revoke(id);
                }
                s.changed(&self.cv);
                Ok((204, Value::Null))
            }
            _ => Err((404, "not_found")),
        }
    }
}

fn serve(inner: Arc<Inner>, stream: TcpStream) {
    let mut r = BufReader::new(stream.try_clone().unwrap());
    let mut line = String::new();
    if r.read_line(&mut line).is_err() || line.is_empty() {
        return;
    }
    let mut it = line.split(' ');
    let method = it.next().unwrap_or("").to_string();
    let target = it.next().unwrap_or("").to_string();
    let mut headers = HashMap::new();
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).is_err() || h.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let len: usize = headers
        .get("content-length")
        .and_then(|l| l.parse().ok())
        .unwrap_or(0);
    let mut body = vec![0; len];
    if r.read_exact(&mut body).is_err() {
        return;
    }
    let (path, qs) = target.split_once('?').unwrap_or((target.as_str(), ""));
    let query = qs
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    let h = Http {
        method: &method,
        path,
        query,
        headers,
        body: serde_json::from_slice(&body).unwrap_or(json!({})),
    };
    let (status, out) = match inner.handle(&h) {
        Ok((st, v)) => (
            st,
            if v.is_null() {
                String::new()
            } else {
                v.to_string()
            },
        ),
        Err((st, code)) => (
            st,
            // The real server's answer for a device out of the account (auth/actor.ts): only it
            // makes a computer throw its identity away.
            json!({ "error": { "code": code,
                "reason": if code == "forbidden" { "device_removed" } else { "" },
                "message": if code == "forbidden" { "This device has been removed from the account" } else { code } } })
            .to_string(),
        ),
    };
    let mut s = stream;
    let _ = write!(
        s,
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",
        out.len()
    );
}

/// A phone in the fake (not under test): its id, name and real keys.
struct Phone {
    id: String,
    account: String,
    sign_pub: String,
    agree_pub: String,
}

impl Fake {
    fn start(name: &str, relay_url: Option<&str>) -> Fake {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        let inner = Arc::new(Inner {
            name: name.into(),
            relay_url: relay_url.map(String::from),
            s: Mutex::default(),
            cv: Condvar::new(),
        });
        let i2 = inner.clone();
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let i = i2.clone();
                std::thread::spawn(move || serve(i, s));
            }
        });
        Fake { url, inner }
    }

    /// A phone logs in with email (`POST /v1/phones`): active at once; every computer in the
    /// account gets a `phone_join` request, every other device a login notice.
    fn new_phone(&self, email: &str, label: &str) -> Phone {
        let sign = crypto::new_sign_key().unwrap();
        let agree = pocketpane_crypto::new_agree_priv().unwrap();
        let ph = Phone {
            id: format!("d_{}", rand_hex(12)),
            account: String::new(),
            sign_pub: crypto::sign_public(&sign),
            agree_pub: STANDARD.encode(pocketpane_crypto::agree_public(&agree)),
        };
        let mut s = self.inner.lock();
        let acc = match s.accounts.get(email) {
            Some(a) => a.clone(),
            None => {
                let a = rid("a");
                s.accounts.insert(email.into(), a.clone());
                s.emails.insert(a.clone(), email.into());
                a
            }
        };
        s.devices.push(Dev {
            id: ph.id.clone(),
            kind: "phone",
            label: label.into(),
            platform: "ios".into(),
            sign_pub: ph.sign_pub.clone(),
            agree_pub: ph.agree_pub.clone(),
            status: "active".into(),
            account: Some(acc.clone()),
            require_approval: false,
            last_seen: Instant::now(),
        });
        for pc in s.active(&acc, "pc") {
            s.add_request(&pc.id, &ph.id, "phone_join", Some("email"));
        }
        let others: Vec<String> = s
            .devices
            .iter()
            .filter(|d| d.account.as_deref() == Some(&acc) && d.status == "active" && d.id != ph.id)
            .map(|d| d.id.clone())
            .collect();
        for to in others {
            s.seq += 1;
            let seq = s.seq;
            s.notices.push(Notice {
                id: rid("n"),
                to,
                seq,
                phone: ph.id.clone(),
                label: label.into(),
                platform: "ios".into(),
                method: "email".into(),
                at: iso(now_ms()),
            });
        }
        s.changed(&self.inner.cv);
        Phone { account: acc, ..ph }
    }

    /// The phone scans the computer's code (`POST /v1/pc-offers/{id}/claim`).
    fn scan(&self, phone: &Phone, payload: &str) -> u16 {
        let p = decode_payload(payload).unwrap();
        let mut s = self.inner.lock();
        let Some(i) = s.offers.iter().position(|o| o.id == p.offer_id) else {
            return 404;
        };
        if s.offers[i].status != "open" {
            return 410;
        }
        let pc = s.offers[i].pc.clone();
        let d = s.dev(&pc).unwrap().clone();
        if d.status == "revoked" || d.account.is_some() {
            return 409;
        }
        {
            let d = s.dev_mut(&pc).unwrap();
            d.status = "active".into();
            d.account = Some(phone.account.clone());
        }
        s.offers[i].status = "claimed".into();
        s.offers[i].claimed = Some(phone.id.clone());
        s.pairings.insert((pc.clone(), phone.id.clone()), true);
        for other in s.active(&phone.account, "phone") {
            if other.id != phone.id {
                s.add_request(&pc, &other.id, "pc_join", None);
            }
        }
        s.changed(&self.inner.cv);
        200
    }

    /// The phone's row for one computer (`GET /v1/access`).
    fn access(&self, phone: &Phone, pc: &str) -> Value {
        let s = self.inner.lock();
        s.access_rows(&phone.account, &phone.id)
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["pc_device_id"] == pc)
            .cloned()
            .unwrap_or(Value::Null)
    }

    fn phone_request(s: &S, phone: &Phone, rid: &str) -> Result<usize, u16> {
        let i = s
            .requests
            .iter()
            .position(|r| r.id == rid && r.phone == phone.id)
            .ok_or(404u16)?;
        if s.requests[i].status != "pending" {
            return Err(409);
        }
        Ok(i)
    }

    /// Check digits step 1 on the phone: lock (`…/commit`). The phone's nonce and the status.
    fn lock(&self, phone: &Phone, rid: &str) -> (String, u16) {
        let np = crypto::new_nonce().unwrap();
        let commit = crypto::phone_commit(rid, &phone.sign_pub, &phone.agree_pub, &np);
        let mut s = self.inner.lock();
        let i = match Self::phone_request(&s, phone, rid) {
            Ok(i) => i,
            Err(e) => return (np, e),
        };
        if s.requests[i].phone_commit.is_some() {
            return (np, 409);
        }
        s.requests[i].phone_commit = Some(commit);
        s.changed(&self.inner.cv);
        (np, 200)
    }

    /// Check digits step 3 on the phone: show its nonce (`…/reveal`).
    fn reveal(&self, phone: &Phone, rid: &str, np: &str) -> u16 {
        let mut s = self.inner.lock();
        let i = match Self::phone_request(&s, phone, rid) {
            Ok(i) => i,
            Err(e) => return e,
        };
        let r = &s.requests[i];
        if r.pc_nonce.is_none() || r.phone_nonce.is_some() {
            return 409;
        }
        if !crypto::commit_matches(
            rid,
            &phone.sign_pub,
            &phone.agree_pub,
            np,
            r.phone_commit.as_deref(),
        ) {
            return 400;
        }
        s.requests[i].phone_nonce = Some(np.into());
        s.changed(&self.inner.cv);
        200
    }

    /// The phone removes a device with its session (`DELETE /v1/devices/{id}`).
    fn remove_with_session(&self, phone: &Phone, id: &str) -> u16 {
        let mut s = self.inner.lock();
        if !s
            .dev(id)
            .is_some_and(|d| d.account.as_deref() == Some(&phone.account))
        {
            return 404;
        }
        s.revoke(id);
        s.changed(&self.inner.cv);
        204
    }

    /// `POST /v1/devices/{id}/challenge` over HTTP (what a removed phone gets).
    async fn challenge_status(&self, id: &str) -> u16 {
        reqwest::Client::new()
            .post(format!("{}/v1/devices/{id}/challenge", self.url))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    }
}

/// The phone's 6 digits: its own keys, the computer's keys and nonce from its access row.
fn phone_safety(phone: &Phone, row: &Value, np: &str) -> String {
    crypto::safety_code(&crypto::SafetyInput {
        request_id: row["request_id"].as_str().unwrap(),
        phone_sign_pub: &phone.sign_pub,
        phone_agree_pub: &phone.agree_pub,
        pc_sign_pub: row["pc_sign_public_key"].as_str().unwrap(),
        pc_agree_pub: row["pc_agree_public_key"].as_str().unwrap(),
        phone_nonce: np,
        pc_nonce: row["pc_nonce"].as_str().unwrap(),
    })
}

/// The phone checks the computer's `pp-pcallow-v1` with the computer's key.
fn phone_verifies_allow(phone: &Phone, pc: &str, pc_sign_pub: &str, row: &Value) -> bool {
    crypto::verify(
        pc_sign_pub,
        &crypto::pc_allow_message(
            row["request_id"].as_str().unwrap_or(""),
            pc,
            &phone.id,
            &phone.sign_pub,
            &phone.agree_pub,
        ),
        row["pc_signature"].as_str().unwrap_or(""),
    )
}

// =================================================================== the computer

static N: AtomicU64 = AtomicU64::new(0);

fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!(
        "pp-lps-{tag}-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&d);
    d
}

fn email(tag: &str) -> String {
    format!("{tag}-{}@example.com", N.fetch_add(1, Ordering::SeqCst))
}

fn store(dir: &Path) -> Store {
    Store::open(dir, Box::new(KeyFiles::new(dir))).unwrap()
}

fn service(dir: &Path, url: &str, loops: bool, wait: u64) -> Arc<Pairing> {
    Pairing::new(
        store(dir),
        Options {
            default_server: Some(url.into()),
            computer_name: Some("Study Mac".into()),
            poll_wait_sec: wait,
            loops,
            allow_http: true,
            extra_headers: vec![],
        },
    )
}

fn claude() -> Claude {
    Claude {
        found: true,
        version: Some("2.1.317".into()),
    }
}

struct Pc {
    p: Arc<Pairing>,
    dir: PathBuf,
}

impl Pc {
    fn id(&self) -> String {
        self.p.state().self_id.unwrap()
    }
    fn sign_pub(&self) -> String {
        store(&self.dir).identity().unwrap().sign_pub
    }
    fn ask(&self) -> Value {
        self.p.state().ask.unwrap_or(Value::Null)
    }
    /// The same folder opened again (the computer restarted).
    async fn reopen(&self, fake: &Fake, loops: bool, wait: u64) -> Pc {
        let p = service(&self.dir, &fake.url, loops, wait);
        p.start(claude()).await;
        Pc {
            p,
            dir: self.dir.clone(),
        }
    }
}

/// A computer at the code: started, step 3.
async fn at_code(fake: &Fake, tag: &str) -> Pc {
    let dir = tmp(tag);
    let p = service(&dir, &fake.url, false, 0);
    p.start(claude()).await;
    p.go_step(3).await;
    assert_eq!(p.state().screen, "APD3");
    Pc { p, dir }
}

/// The code → the phone scans → "connected" (APD4), not done yet.
async fn linked(fake: &Fake, owner: &Phone, tag: &str) -> Pc {
    let pc = at_code(fake, tag).await;
    let payload = pc.p.state().code.unwrap().payload;
    assert_eq!(fake.scan(owner, &payload), 200);
    assert!(pc.p.poll_offer_once(Some(0)).await, "the scan was seen");
    pc
}

/// Linked and "done": on the home screen.
async fn home(fake: &Fake, owner: &Phone, tag: &str) -> Pc {
    let pc = linked(fake, owner, tag).await;
    pc.p.finish_join().await;
    assert_eq!(pc.p.state().screen, "home");
    pc
}

/// The three check steps for the request asked: the phone locks, the computer gives its nonce,
/// the phone shows its own; both sides then have the same 6 digits.
async fn finish_check(fake: &Fake, pc: &Pc, phone: &Phone, rid: &str) {
    let (np, st) = fake.lock(phone, rid);
    assert_eq!(st, 200);
    pc.p.poll_queue_once(Some(0), None).await;
    let row = fake.access(phone, &pc.id());
    assert!(
        row["pc_nonce"].is_string(),
        "the computer gave its nonce after the lock: {row}"
    );
    assert_eq!(fake.reveal(phone, rid, &np), 200);
    pc.p.poll_queue_once(Some(0), None).await;
    let ask = pc.ask();
    assert_eq!(ask["request_id"], rid);
    assert_eq!(ask["check"]["state"], "ready", "{ask}");
    assert_eq!(
        ask["check"]["code"].as_str(),
        Some(phone_safety(phone, &row, &np).as_str()),
        "the same 6 digits on both sides"
    );
}

/// The access request id of `phone` at `pc` now.
fn rid_of(fake: &Fake, phone: &Phone, pc: &Pc) -> String {
    fake.access(phone, &pc.id())["request_id"]
        .as_str()
        .unwrap()
        .to_string()
}

fn mode(p: &Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

async fn until(ms: u64, mut ok: impl FnMut() -> bool) -> bool {
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_millis(ms) {
        if ok() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

// =================================================================== first run and the code

/// First launch: Claude Code found goes to step 1; not found stops at APD0 until checked again; the
/// server's name and downloads come from its config.
#[tokio::test]
async fn lps_apd0_first_run_and_server_config() {
    let fake = Fake::start("Test server", None);
    let dir = tmp("apd0");
    let p = service(&dir, &fake.url, false, 0);
    p.start(Claude {
        found: false,
        version: None,
    })
    .await;
    assert_eq!(p.state().screen, "APD0");
    p.recheck_claude(claude()).await;
    let st = p.state();
    assert_eq!(st.screen, "APD1");
    assert_eq!(st.claude.version.as_deref(), Some("2.1.317"));
    p.install().await;
    let st = p.state();
    assert_eq!(st.screen, "APDA", "installed: connect a phone now?");
    p.go_step(2).await;
    let st = p.state();
    assert_eq!(st.screen, "APD2");
    assert!(
        st.install_note.is_some(),
        "a missing install must be stated"
    );
    assert_eq!(
        st.server.name, "Test server",
        "the server name comes from the server config"
    );
    assert!(
        st.server.downloads["ios"].is_string(),
        "the download address comes from the server config"
    );
}

/// Showing the code: the payload carries the server, the device id and the name; keys are kept here in 600
/// files in a 700 folder, no private key in the record; after a restart the same id.
#[tokio::test]
async fn lps_code_payload_keys_600_same_id_after_restart() {
    let fake = Fake::start("Test server", None);
    let pc = at_code(&fake, "code").await;
    let st = pc.p.state();
    let code = st.code.clone().unwrap();
    let pl = decode_payload(&code.payload).unwrap();
    assert_eq!(pl.server, fake.url);
    assert_eq!(pl.name, "Study Mac");
    assert_eq!(Some(pl.pc_id.clone()), st.self_id);
    assert!(code.svg.starts_with("<svg "), "{}", &code.svg[..20]);
    for f in ["sign.key", "agree.key", "device.json", "pairing.json"] {
        assert_eq!(mode(&pc.dir.join(f)), 0o600, "{f} permissions 600");
    }
    assert_eq!(mode(&pc.dir), 0o700);
    let rec = std::fs::read_to_string(pc.dir.join("pairing.json")).unwrap();
    let dev = std::fs::read_to_string(pc.dir.join("device.json")).unwrap();
    for k in ["sign.key", "agree.key"] {
        let secret = std::fs::read_to_string(pc.dir.join(k)).unwrap();
        assert!(
            !rec.contains(secret.trim()),
            "pairing.json holds the private key {k}"
        );
        assert!(
            !dev.contains(secret.trim()),
            "device.json holds the private key {k}"
        );
    }
    pc.p.stop().await;

    let again = service(&pc.dir, &fake.url, false, 0);
    again.start(claude()).await;
    let st = again.state();
    assert_eq!(
        st.screen, "APD3",
        "after a restart it returns to step 3, where it stopped"
    );
    assert_eq!(
        decode_payload(&st.code.unwrap().payload).unwrap().pc_id,
        pl.pc_id,
        "same computer, same id"
    );
}

/// APD3a rename: a new code with the new name (trimmed).
#[tokio::test]
async fn lps_apd3a_rename_makes_a_new_code() {
    let fake = Fake::start("Test server", None);
    let pc = at_code(&fake, "apd3a").await;
    let before = pc.p.state().code.unwrap().payload;
    pc.p.rename_computer("  Office MacBook Pro  ").await;
    let st = pc.p.state();
    assert_eq!(st.computer_name, "Office MacBook Pro");
    let code = st.code.unwrap().payload;
    assert_ne!(code, before, "a new code is shown");
    assert_eq!(decode_payload(&code).unwrap().name, "Office MacBook Pro");
}

/// APD3b/APD3c own server: reachable moves there with a new code and a new id; unreachable does
/// not move; officially only https.
#[tokio::test]
async fn lps_apd3bc_own_server_moves_only_when_reachable() {
    let fake = Fake::start("Test server", None);
    let other = Fake::start("Company CouchShip", None);
    let pc = at_code(&fake, "apd3b").await;
    let old = pc.id();
    assert_eq!(
        pc.p.check_server("http://127.0.0.1:1").await,
        json!({ "ok": false, "url": "http://127.0.0.1:1" })
    );
    assert!(!pc.p.use_server("http://127.0.0.1:1").await);
    assert_eq!(
        pc.p.state().server.url,
        fake.url,
        "no switch when unreachable"
    );

    let ok = pc.p.check_server(&other.url).await;
    assert_eq!(ok["ok"], true);
    assert_eq!(ok["name"], "Company CouchShip");
    assert!(pc.p.use_server(&other.url).await);
    let st = pc.p.state();
    assert_eq!(st.server.url, other.url);
    assert_eq!(st.server.name, "Company CouchShip");
    assert_eq!(
        decode_payload(&st.code.unwrap().payload).unwrap().server,
        other.url
    );
    assert_ne!(
        st.self_id.unwrap(),
        old,
        "a new server means a new set of ids"
    );

    assert_eq!(
        normalize_server("pp.example.com", false).as_deref(),
        Some("https://pp.example.com")
    );
    assert_eq!(
        normalize_server("http://pp.example.com", false),
        None,
        "release builds accept only https"
    );
    assert_eq!(
        normalize_server("https://pp.example.com/path?x", false).as_deref(),
        Some("https://pp.example.com")
    );
}

// =================================================================== APD4 "connected"

/// S1 APD4: the account's email and the phone that scanned; no other phones, nothing to tick;
/// done goes home and the phone that scanned can use this computer.
#[tokio::test]
async fn lps_s1_apd4_email_and_scanning_phone_can_use_it() {
    let fake = Fake::start("Test server", None);
    let mail = email("s1");
    let owner = fake.new_phone(&mail, "Li Qin's iPhone");
    let pc = linked(&fake, &owner, "s1").await;
    let st = pc.p.state();
    assert_eq!(st.screen, "APD4");
    let j = st.joined.unwrap();
    assert_eq!(j.email.as_deref(), Some(mail.as_str()));
    assert_eq!(j.phone_label, "Li Qin's iPhone");
    assert!(j.others.is_empty());
    pc.p.finish_join().await;
    assert_eq!(pc.p.state().screen, "home");
    assert_eq!(fake.access(&owner, &pc.id())["state"], "active");
}

/// S3 APD4 ticks: the other phones are ticked by default; unticked is "don't allow", ticked can use
/// it (and the phone verifies the computer's allow signature).
#[tokio::test]
async fn lps_s3_apd4_others_ticked_by_default_unticked_denied() {
    let fake = Fake::start("Test server", None);
    let mail = email("s3");
    let owner = fake.new_phone(&mail, "Li Qin's iPhone");
    let ipad = fake.new_phone(&mail, "Li Qin's iPad");
    let stranger = fake.new_phone(&mail, "Unknown phone");
    let pc = linked(&fake, &owner, "s3").await;
    let others = pc.p.state().joined.unwrap().others;
    let mut labels: Vec<&str> = others
        .iter()
        .map(|p| p["phone_label"].as_str().unwrap())
        .collect();
    labels.sort();
    let mut want = vec!["Unknown phone", "Li Qin's iPad"];
    want.sort();
    assert_eq!(labels, want);
    assert!(
        others.iter().all(|p| p["checked"] == true),
        "all ticked by default"
    );
    pc.p.toggle_other(&stranger.id, false);
    pc.p.finish_join().await;
    let row = fake.access(&ipad, &pc.id());
    assert_eq!(row["state"], "active");
    assert!(phone_verifies_allow(&ipad, &pc.id(), &pc.sign_pub(), &row));
    assert_eq!(fake.access(&stranger, &pc.id())["state"], "denied");
}

/// The phone that scanned is connected at once, nobody clicks “Done”: in the list the core
/// serves, with relay credentials. The core starts over for it and “Connected” is still there, an
/// unticked phone still unticked; “Done” and “Not me, disconnect” work from there.
#[tokio::test]
async fn lps_scanned_is_connected_before_done_and_the_page_survives_a_restart() {
    let fake = Fake::start("Test server", Some("wss://relay.example.test/mqtt"));
    let mail = email("atonce");
    let owner = fake.new_phone(&mail, "Li Qin's iPhone");
    let stranger = fake.new_phone(&mail, "Unknown phone");
    let pc = linked(&fake, &owner, "atonce").await;
    assert!(pc.p.relay_credentials().await.is_ok());
    assert!(pc.p.phones().contains_key(&owner.id));
    assert!(
        !pc.p.phones().contains_key(&stranger.id),
        "before Done is clicked, the other phones cannot be used yet"
    );
    pc.p.toggle_other(&stranger.id, false);

    let pc = pc.reopen(&fake, false, 0).await;
    let st = pc.p.state();
    assert_eq!(st.screen, "APD4");
    let j = st.joined.unwrap();
    assert_eq!(j.phone_label, "Li Qin's iPhone");
    assert_eq!(
        j.others[0]["checked"], false,
        "an unticked box stays unticked"
    );
    assert!(pc.p.relay_credentials().await.is_ok());
    pc.p.finish_join().await;
    assert_eq!(pc.p.state().screen, "home");
    assert_eq!(fake.access(&stranger, &pc.id())["state"], "denied");
    let pc = pc.reopen(&fake, false, 0).await;
    assert_eq!(
        pc.p.state().screen,
        "home",
        "once Done is clicked it is not shown again"
    );

    let owner = fake.new_phone(&email("atonce2"), "Someone else's phone");
    let pc = linked(&fake, &owner, "atonce2")
        .await
        .reopen(&fake, false, 0)
        .await;
    let old = pc.id();
    pc.p.not_me().await;
    assert_eq!(pc.p.state().screen, "APD3");
    assert!(pc.p.phones().is_empty());
    assert_eq!(fake.access(&owner, &old), Value::Null);
    let now = pc.id();
    pc.p.not_me().await;
    assert_eq!(pc.id(), now, "delivered again, no change");
}

/// S3 reopened after “Connected” without clicking Done (recorded by an older core, which did not keep the page):
/// the other phones' requests queue one at a time; with the switch off
/// pc_join is still not allowed by itself, and it is not checked (no computer nonce).
#[tokio::test]
async fn lps_s3_reopened_before_done_pc_join_queues_not_auto() {
    let fake = Fake::start("Test server", None);
    let mail = email("s3b");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let ipad = fake.new_phone(&mail, "Li Qin's iPad");
    let first = linked(&fake, &owner, "s3b").await;
    store(&first.dir).update(|r| r.joined = None).unwrap();
    let pc = first.reopen(&fake, false, 0).await;
    assert_eq!(
        pc.p.state().screen,
        "home",
        "already in the account, reopening goes straight to the small window"
    );
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    let ask = pc.ask();
    assert_eq!(ask["phone_device_id"], ipad.id.as_str());
    assert_eq!(ask["origin"], "pc_join");
    assert_eq!(
        ask["check"],
        json!({ "state": "none", "code": null }),
        "pc_join is not checked"
    );
    let rid = ask["request_id"].as_str().unwrap().to_string();
    fake.lock(&ipad, &rid); // even if the phone handed in the lock value, the computer shows no nonce
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.ask()["check"]["state"], "none");
    assert_eq!(fake.access(&ipad, &pc.id())["pc_nonce"], Value::Null);
    assert_eq!(pc.p.decide(true).await, 200);
    assert_eq!(fake.access(&ipad, &pc.id())["state"], "active");
    assert_eq!(pc.p.state().ask, None);
}

// =================================================================== APN3 and the check digits

/// S4 APN3: the new phone's name and login method; lock first, then the computer's 16-byte nonce
/// (kept here); the same 6 digits on both sides; allowed with `pp-pcallow-v1` the phone verifies;
/// the nonce thrown away after.
#[tokio::test]
async fn lps_s4_apn3_lock_then_nonce_same_digits_allow_signed() {
    let fake = Fake::start("Test server", None);
    let mail = email("s4");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s4").await;
    let fresh = fake.new_phone(&mail, "iPhone 16");
    pc.p.poll_queue_once(Some(0), None).await;
    let ask = pc.ask();
    assert_eq!(ask["phone_label"], "iPhone 16");
    assert_eq!(ask["login_method"], "email");
    assert_eq!(ask["check"], json!({ "state": "waiting", "code": null }));
    let row = fake.access(&fresh, &pc.id());
    assert_eq!(row["state"], "waiting");
    assert_eq!(
        row["pc_nonce"],
        Value::Null,
        "before the lock the computer shows no nonce"
    );

    let rid = row["request_id"].as_str().unwrap().to_string();
    let (np, st) = fake.lock(&fresh, &rid);
    assert_eq!(st, 200);
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(
        pc.ask()["check"],
        json!({ "state": "waiting", "code": null })
    );
    let row = fake.access(&fresh, &pc.id());
    assert_eq!(row["committed"], true);
    let nc = row["pc_nonce"].as_str().unwrap().to_string();
    assert_eq!(STANDARD.decode(&nc).unwrap().len(), 16, "16-byte nonce");
    assert_eq!(
        store(&pc.dir)
            .read()
            .pc_nonces
            .unwrap_or_default()
            .get(&rid),
        Some(&nc),
        "the computer nonce is kept on this machine"
    );

    assert_eq!(fake.reveal(&fresh, &rid, &np), 200);
    pc.p.poll_queue_once(Some(0), None).await;
    let ask = pc.ask();
    assert_eq!(ask["check"]["state"], "ready");
    let code = ask["check"]["code"].as_str().unwrap().to_string();
    assert!(
        code.len() == 7
            && code.as_bytes()[3] == b' '
            && code.chars().filter(char::is_ascii_digit).count() == 6,
        "{code}"
    );
    assert_eq!(
        code,
        phone_safety(&fresh, &row, &np),
        "the same 6 digits on both sides"
    );
    assert_eq!(pc.p.decide(true).await, 200);
    let now = fake.access(&fresh, &pc.id());
    assert_eq!(now["state"], "active");
    assert!(phone_verifies_allow(&fresh, &pc.id(), &pc.sign_pub(), &now));
    assert_eq!(pc.p.state().ask, None);
    assert!(
        store(&pc.dir)
            .read()
            .pc_nonces
            .unwrap_or_default()
            .is_empty(),
        "a handled request: the local nonce is thrown away"
    );
}

/// S4 check digits: reopened after the computer showed its nonce — the nonce is kept here, the digits still match.
#[tokio::test]
async fn lps_s4_restart_after_nonce_digits_still_match() {
    let fake = Fake::start("Test server", None);
    let mail = email("s4r");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s4r").await;
    let fresh = fake.new_phone(&mail, "iPhone 16");
    let rid = rid_of(&fake, &fresh, &pc);
    let (np, _) = fake.lock(&fresh, &rid);
    pc.p.poll_queue_once(Some(0), None).await;
    pc.p.stop().await;
    let later = pc.reopen(&fake, false, 0).await;
    let row = fake.access(&fresh, &later.id());
    assert!(row["pc_nonce"].is_string());
    assert_eq!(fake.reveal(&fresh, &rid, &np), 200);
    later.p.poll_queue_once(Some(0), None).await;
    let ask = later.ask();
    assert_eq!(ask["check"]["state"], "ready", "{ask}");
    assert_eq!(
        ask["check"]["code"].as_str(),
        Some(phone_safety(&fresh, &row, &np).as_str())
    );
}

/// S4 check digits only for the request that is up: only the request asked gets a nonce; the next gets one when asked.
#[tokio::test]
async fn lps_s4_nonce_only_for_the_one_asked() {
    let fake = Fake::start("Test server", None);
    let mail = email("s4h");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s4h").await;
    let a = fake.new_phone(&mail, "Phone A");
    let b = fake.new_phone(&mail, "Phone B");
    fake.lock(&a, &rid_of(&fake, &a, &pc));
    fake.lock(&b, &rid_of(&fake, &b, &pc));
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.ask()["phone_device_id"], a.id.as_str());
    assert!(fake.access(&a, &pc.id())["pc_nonce"].is_string());
    assert_eq!(
        fake.access(&b, &pc.id())["pc_nonce"],
        Value::Null,
        "none for one that is not up"
    );
    assert_eq!(pc.p.decide(false).await, 200);
    assert_eq!(pc.ask()["phone_device_id"], b.id.as_str());
    assert!(
        fake.access(&b, &pc.id())["pc_nonce"].is_string(),
        "given when its turn comes"
    );
}

/// S4 check digits going wrong: a lock value not matching, a computer nonce not this computer's, none kept
/// here, the server swapping the phone's key: never digits; pc_join not checked; reopen checked.
/// Through the store's own nonces, as `pairing-tool check-for` did.
#[test]
fn lps_s4_check_mismatch_cases() {
    let dir = tmp("s4x");
    let st = store(&dir);
    let me = st.create_identity().unwrap();
    let sign = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    let agree = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=";
    let np = crypto::new_nonce().unwrap();
    let nc = crypto::new_nonce().unwrap();
    st.update(|r| r.pc_nonces = Some(BTreeMap::from([("ar_1".into(), nc.clone())])))
        .unwrap();
    let base = json!({
        "request_id": "ar_1", "origin": "phone_join", "phone_device_id": "d_p", "phone_label": "x",
        "phone_platform": "ios", "phone_sign_public_key": sign, "phone_agree_public_key": agree,
        "login_method": "email", "requested_at": "",
        "phone_commit": crypto::phone_commit("ar_1", sign, agree, &np),
        "pc_nonce": nc, "phone_nonce": np,
    });
    let check = |patch: Value| {
        let mut v = base.clone();
        v.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let req: AccessRequest = serde_json::from_value(v).unwrap();
        let s = store(&dir);
        check_for(
            &req,
            s.identity().as_ref(),
            &s.read().pc_nonces.unwrap_or_default(),
        )
    };
    assert_eq!(check(json!({})).state, "ready");
    assert_ne!(me.sign_pub, "");
    let other = crypto::new_nonce().unwrap();
    assert_eq!(
        check(json!({ "phone_nonce": other })).state,
        "mismatch",
        "the shown nonce does not match the lock value"
    );
    assert_eq!(
        check(json!({ "phone_commit": crypto::phone_commit("ar_1", sign, agree, &other) })).state,
        "mismatch"
    );
    assert_eq!(
        check(json!({ "phone_agree_public_key": "YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8=" }))
            .state,
        "mismatch",
        "the server swapped the phone public key"
    );
    assert_eq!(
        check(json!({ "pc_nonce": crypto::new_nonce().unwrap() })).state,
        "mismatch",
        "the computer nonce from the server is not one it made"
    );
    assert_eq!(
        check(json!({ "request_id": "ar_2" })).state,
        "mismatch",
        "no nonce for this one on this machine"
    );
    let waiting = check(json!({ "phone_nonce": null }));
    assert_eq!((waiting.state.as_str(), waiting.code), ("waiting", None));
    let none = check(json!({ "origin": "pc_join" }));
    assert_eq!((none.state.as_str(), none.code), ("none", None));
    assert_eq!(
        check(json!({ "origin": "reopen" })).state,
        "ready",
        "reopen is checked too"
    );
    assert_eq!(
        check(json!({ "origin": "reopen", "phone_nonce": null })).state,
        "waiting"
    );
}

/// S4 one at a time, first come first asked: one at a time, first come first asked.
#[tokio::test]
async fn lps_s4_one_at_a_time_first_come_first() {
    let fake = Fake::start("Test server", None);
    let mail = email("order");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "order").await;
    let a = fake.new_phone(&mail, "Phone A");
    let b = fake.new_phone(&mail, "Phone B");
    let c = fake.new_phone(&mail, "Phone C");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.p.state().waiting_count, 3);
    assert_eq!(pc.ask()["phone_device_id"], a.id.as_str());
    // “Allow” with the digits checked (APN3: allow is only for checked digits).
    finish_check(&fake, &pc, &a, &rid_of(&fake, &a, &pc)).await;
    assert_eq!(pc.p.decide(true).await, 200);
    assert_eq!(pc.ask()["phone_device_id"], b.id.as_str());
    assert_eq!(pc.p.decide(false).await, 200);
    assert_eq!(pc.ask()["phone_device_id"], c.id.as_str());
    assert_eq!(pc.p.state().waiting_count, 1);
}

/// S5 nobody at the computer: the request waits; it is still there next time the computer opens.
#[tokio::test]
async fn lps_s5_request_waits_until_next_open() {
    let fake = Fake::start("Test server", None);
    let mail = email("s5");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s5").await;
    let fresh = fake.new_phone(&mail, "Borrowed phone");
    pc.p.stop().await;
    let later = pc.reopen(&fake, false, 0).await;
    later.p.poll_queue_once(Some(0), None).await;
    assert_eq!(later.ask()["phone_device_id"], fresh.id.as_str());
}

// =================================================================== the switch

/// S6 switch off: on by default; off, a new phone sees waiting_pc_online, and is let in on the
/// computer's next round without asking.
#[tokio::test]
async fn lps_s6_switch_off_allows_online_without_asking() {
    let fake = Fake::start("Test server", None);
    let mail = email("s6");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s6").await;
    assert!(pc.p.state().require_approval, "on by default");
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    assert!(!pc.p.state().require_approval);
    let fresh = fake.new_phone(&mail, "New phone");
    assert_eq!(fake.access(&fresh, &pc.id())["state"], "waiting_pc_online");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.p.state().ask, None, "not asked");
    assert_eq!(fake.access(&fresh, &pc.id())["state"], "active");
}

/// S6 background polling really runs: with the background loops on (2-second waits) the phone sees the
/// computer online, and with the switch off a new phone can use it within a long poll.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lps_s6_background_loop_allows_within_a_long_poll() {
    let fake = Fake::start("Test server", None);
    let mail = email("loop");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "loop").await;
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    pc.p.stop().await;
    let live = pc.reopen(&fake, true, 2).await;
    let fresh = fake.new_phone(&mail, "New phone");
    let id = live.id();
    let ok = until(4000, || fake.access(&fresh, &id)["state"] == "active").await;
    let row = fake.access(&fresh, &id);
    live.p.stop().await;
    assert!(
        ok,
        "nobody clicks, it is let in automatically within seconds: {row}"
    );
    assert_eq!(
        row["online"], true,
        "the computer long-polls all the time, the phone sees it online"
    );
}

/// S4 background polling waits with since: the computer's nonce right after the phone locks and the digits
/// right after it shows its nonce, not on a 5-second round.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lps_s4_since_long_poll_nonce_and_digits_at_once() {
    let fake = Fake::start("Test server", None);
    let mail = email("since");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "since").await;
    pc.p.stop().await;
    let live = pc.reopen(&fake, true, 6).await;
    let fresh = fake.new_phone(&mail, "New phone");
    let p = live.p.clone();
    let fid = fresh.id.clone();
    let asked = until(8000, || {
        p.state()
            .ask
            .is_some_and(|a| a["phone_device_id"] == fid.as_str())
    })
    .await;
    assert!(asked, "APN3 comes up");
    assert_eq!(live.ask()["check"]["state"], "waiting");
    tokio::time::sleep(Duration::from_millis(600)).await; // let the background request with since hang
    let id = live.id();
    let rid = rid_of(&fake, &fresh, &live);
    let (np, _) = fake.lock(&fresh, &rid);
    let nonce = until(2500, || fake.access(&fresh, &id)["pc_nonce"].is_string()).await;
    assert!(
        nonce,
        "within 2.5 seconds of the lock the computer showed its nonce"
    );
    let row = fake.access(&fresh, &id);
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(fake.reveal(&fresh, &rid, &np), 200);
    let ready = until(2500, || {
        p.state()
            .ask
            .is_some_and(|a| a["check"]["state"] == "ready")
    })
    .await;
    let ask = live.ask();
    live.p.stop().await;
    assert!(
        ready,
        "within 2.5 seconds of showing, the computer showed its digits: {ask}"
    );
    assert_eq!(
        ask["check"]["code"].as_str(),
        Some(phone_safety(&fresh, &row, &np).as_str())
    );
}

/// S7 two computers, one on and one off: each its own.
#[tokio::test]
async fn lps_s7_two_computers_one_on_one_off() {
    let fake = Fake::start("Test server", None);
    let mail = email("s7");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let open = home(&fake, &owner, "s7a").await;
    let closed = home(&fake, &owner, "s7b").await;
    assert_eq!(closed.p.set_require_approval(false).await, 200);
    let fresh = fake.new_phone(&mail, "New phone");
    open.p.poll_queue_once(Some(0), None).await;
    closed.p.poll_queue_once(Some(0), None).await;
    assert_eq!(open.ask()["phone_device_id"], fresh.id.as_str());
    assert_eq!(closed.p.state().ask, None);
    assert_eq!(fake.access(&fresh, &closed.id())["state"], "active");
    assert_eq!(fake.access(&fresh, &open.id())["state"], "waiting");
}

/// S10 / S17 not allowed: still in the account, shown as not allowed, not asked again; “Allow it to use this
/// computer” makes a reopen request asked on APN3 with the check digits; allowed only on “Allow”.
#[tokio::test]
async fn lps_s10_s17_denied_then_allow_later_with_digits() {
    let fake = Fake::start("Test server", None);
    let mail = email("s10");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s10").await;
    let fresh = fake.new_phone(&mail, "New phone");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.p.decide(false).await, 200);
    pc.p.refresh_devices().await;
    let dev = |pc: &Pc| {
        pc.p.state()
            .devices
            .into_iter()
            .find(|d| d["id"] == fresh.id.as_str())
            .unwrap()
    };
    assert_eq!(dev(&pc)["status"], "active", "still in the account");
    assert_eq!(dev(&pc)["access"], "denied");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(
        pc.p.state().ask,
        None,
        "one marked not allowed is not asked again"
    );

    assert_eq!(
        pc.p.allow_phone(&fresh.id).await,
        (200, true),
        "APN3 comes up, not let in at once"
    );
    let ask = pc.ask();
    assert_eq!(ask["origin"], "reopen");
    assert_eq!(ask["phone_device_id"], fresh.id.as_str());
    assert_eq!(ask["check"], json!({ "state": "waiting", "code": null }));
    let row = fake.access(&fresh, &pc.id());
    assert_eq!(row["state"], "waiting", "not let in yet");
    assert_eq!(row["origin"], "reopen");
    assert_eq!(row["request_id"], ask["request_id"]);

    let rid = ask["request_id"].as_str().unwrap().to_string();
    finish_check(&fake, &pc, &fresh, &rid).await;
    assert_eq!(pc.p.decide(true).await, 200);
    let row = fake.access(&fresh, &pc.id());
    assert_eq!(row["state"], "active");
    assert!(phone_verifies_allow(&fresh, &pc.id(), &pc.sign_pub(), &row));
    assert_eq!(dev(&pc)["access"], "active");
    assert_eq!(pc.p.state().ask, None);
}

/// S17 “allow later” with the switch off: reopen is not allowed by itself, no nonce before the lock; after the
/// check and “Allow” it can; a new phone (phone_join) is still let in without asking.
#[tokio::test]
async fn lps_s17_switch_off_reopen_still_checked() {
    let fake = Fake::start("Test server", None);
    let mail = email("s17");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s17").await;
    let fresh = fake.new_phone(&mail, "Phone that was refused");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.p.decide(false).await, 200);
    assert_eq!(pc.p.set_require_approval(false).await, 200);

    assert!(pc.p.allow_phone(&fresh.id).await.1);
    let rid = pc.ask()["request_id"].as_str().unwrap().to_string();
    for _ in 0..3 {
        assert_eq!(
            pc.p.poll_queue_once(Some(0), None).await,
            1,
            "even with the switch off, reopen is not let in automatically"
        );
    }
    let row = fake.access(&fresh, &pc.id());
    assert_eq!(
        row["state"], "waiting",
        "not “usable once the computer is online”"
    );
    assert_eq!(row["committed"], false);
    assert_eq!(
        row["pc_nonce"],
        Value::Null,
        "before the lock the computer shows no nonce"
    );
    assert_eq!(pc.ask()["request_id"], rid.as_str());
    assert_eq!(pc.ask()["check"]["state"], "waiting");

    finish_check(&fake, &pc, &fresh, &rid).await;
    assert_eq!(pc.p.decide(true).await, 200);
    let row = fake.access(&fresh, &pc.id());
    assert_eq!(row["state"], "active");
    assert!(phone_verifies_allow(&fresh, &pc.id(), &pc.sign_pub(), &row));

    let later = fake.new_phone(&mail, "Later phone");
    assert_eq!(pc.p.poll_queue_once(Some(0), None).await, 0);
    assert_eq!(fake.access(&later, &pc.id())["state"], "active");
    assert_eq!(pc.p.state().ask, None);
}

/// APDM2 a phone that is “waiting for your allow” taps “Allow it to use this computer”: its APN3 comes first (with the digits); after,
/// the queue's order again.
#[tokio::test]
async fn lps_apdm2_waiting_phone_asked_first() {
    let fake = Fake::start("Test server", None);
    let mail = email("focus");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "focus").await;
    fake.new_phone(&mail, "First one");
    let late = fake.new_phone(&mail, "Later one");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.ask()["phone_label"], "First one");
    assert_eq!(pc.p.allow_phone(&late.id).await, (200, true));
    assert_eq!(pc.ask()["phone_device_id"], late.id.as_str());
    assert_eq!(
        pc.ask()["check"]["state"],
        "waiting",
        "the digits must be checked"
    );
    finish_check(&fake, &pc, &late, &rid_of(&fake, &late, &pc)).await;
    assert_eq!(pc.p.decide(true).await, 200);
    assert_eq!(
        pc.ask()["phone_label"],
        "First one",
        "after handling, back to the original order"
    );
}

/// S11 switch from off to on: who can use it keeps it; new ones after need the OK.
#[tokio::test]
async fn lps_s11_switch_off_to_on_keeps_allowed() {
    let fake = Fake::start("Test server", None);
    let mail = email("s11");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s11").await;
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    let early = fake.new_phone(&mail, "Early one");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.p.set_require_approval(true).await, 200);
    assert_eq!(fake.access(&early, &pc.id())["state"], "active");
    let late = fake.new_phone(&mail, "Late one");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.ask()["phone_device_id"], late.id.as_str());
}

/// S12 switch from on to off: waiting phone_join requests go through, the ones denied stay denied.
#[tokio::test]
async fn lps_s12_switch_on_to_off_waiting_allowed_denied_kept() {
    let fake = Fake::start("Test server", None);
    let mail = email("s12");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s12").await;
    let a = fake.new_phone(&mail, "Phone A");
    let b = fake.new_phone(&mail, "Phone B");
    let c = fake.new_phone(&mail, "Phone C");
    pc.p.poll_queue_once(Some(0), None).await;
    finish_check(&fake, &pc, &a, &rid_of(&fake, &a, &pc)).await;
    assert_eq!(pc.p.decide(true).await, 200); // A
    assert_eq!(pc.p.decide(false).await, 200); // B
    assert_eq!(pc.ask()["phone_device_id"], c.id.as_str());
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    assert_eq!(pc.p.state().ask, None);
    let id = pc.id();
    assert_eq!(fake.access(&a, &id)["state"], "active");
    assert_eq!(fake.access(&c, &id)["state"], "active");
    assert_eq!(fake.access(&b, &id)["state"], "denied");
}

// =================================================================== login notices

/// S8/S9 a computer with the switch off shows login notices: the new phone's name and login method; “Not me, remove” takes it
/// out of the account (not even a challenge any more); one at a time; the cursor is kept here.
#[tokio::test]
async fn lps_s8_s9_notice_when_switch_off_remove_and_cursor() {
    let fake = Fake::start("Test server", None);
    let mail = email("s8");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s8").await;
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    let a = fake.new_phone(&mail, "Stranger iPhone");
    let b = fake.new_phone(&mail, "My new iPad");
    pc.p.poll_notices_once(Some(0)).await;
    let n = pc.p.state().notice.unwrap();
    assert_eq!(n["phone_label"], "Stranger iPhone");
    assert_eq!(n["login_method"], "email");
    assert_eq!(pc.p.remove_from_notice().await, 204);
    assert_eq!(
        pc.p.state().notice.unwrap()["phone_label"],
        "My new iPad",
        "one at a time, the next one follows"
    );
    let st = pc.p.state();
    let gone = st
        .devices
        .iter()
        .find(|d| d["id"] == a.id.as_str())
        .unwrap();
    assert_eq!(gone["status"], "revoked");
    assert_eq!(
        fake.challenge_status(&a.id).await,
        403,
        "a removed phone cannot even get a challenge"
    );
    assert!(!pc.p.phones().contains_key(&a.id));
    pc.p.dismiss_notice();
    assert_eq!(pc.p.state().notice, None);
    pc.p.poll_notices_once(Some(0)).await;
    assert_eq!(
        pc.p.state().notice,
        None,
        "the cursor is kept on this machine, the same one is not shown again"
    );
    assert!(store(&pc.dir).read().notice_cursor.is_some());
    assert!(!b.id.is_empty());
}

/// S8 a computer with the switch on shows no separate login notice, only APN3; turning the switch off later does not show old ones.
#[tokio::test]
async fn lps_s8_switch_on_no_notice_only_apn3() {
    let fake = Fake::start("Test server", None);
    let mail = email("s8on");
    let owner = fake.new_phone(&mail, "iPhone 15 Pro");
    let pc = home(&fake, &owner, "s8on").await;
    let fresh = fake.new_phone(&mail, "New iPhone");
    pc.p.poll_notices_once(Some(0)).await;
    assert_eq!(pc.p.state().notice, None, "no login notice");
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.ask()["phone_device_id"], fresh.id.as_str(), "only APN3");
    assert_eq!(pc.p.decide(false).await, 200);
    assert_eq!(pc.p.set_require_approval(false).await, 200);
    pc.p.poll_notices_once(Some(0)).await;
    assert_eq!(
        pc.p.state().notice,
        None,
        "turning the switch off does not show old ones"
    );
}

// =================================================================== settings › devices

/// APDM1 devices: this computer, the phones and the other computer; rename; remove a phone.
#[tokio::test]
async fn lps_apdm1_devices_rename_remove() {
    let fake = Fake::start("Test server", None);
    let mail = email("dm");
    let owner = fake.new_phone(&mail, "Li Qin's iPhone");
    let pc1 = home(&fake, &owner, "dm1").await;
    let _pc2 = home(&fake, &owner, "dm2").await;
    let spare = fake.new_phone(&mail, "Old iPhone");
    pc1.p.refresh_devices().await;
    let mut kinds: Vec<String> = pc1
        .p
        .state()
        .devices
        .iter()
        .map(|d| {
            format!(
                "{}:{}",
                d["kind"].as_str().unwrap(),
                d["label"].as_str().unwrap()
            )
        })
        .collect();
    kinds.sort();
    let mut want = vec![
        "pc:Study Mac",
        "pc:Study Mac",
        "phone:Li Qin's iPhone",
        "phone:Old iPhone",
    ];
    want.sort();
    assert_eq!(kinds, want);
    pc1.p.rename_computer("Office MacBook Pro").await;
    let me = pc1.id();
    let label = |pc: &Pc, id: &str| {
        pc.p.state()
            .devices
            .into_iter()
            .find(|d| d["id"] == id)
            .unwrap()
    };
    assert_eq!(label(&pc1, &me)["label"], "Office MacBook Pro");
    assert_eq!(pc1.p.state().computer_name, "Office MacBook Pro");
    assert_eq!(pc1.p.rename_device(&spare.id, "Spare phone").await, 200);
    assert_eq!(label(&pc1, &spare.id)["label"], "Spare phone");
    assert_eq!(pc1.p.remove_device(&spare.id).await, 204);
    assert_eq!(label(&pc1, &spare.id)["status"], "revoked");
}

/// APDM4 disconnect this computer / APD4 not me, disconnect: out of the account, back to the code, a new id and keys.
#[tokio::test]
async fn lps_apdm4_not_me_disconnect_new_id() {
    let fake = Fake::start("Test server", None);
    let owner = fake.new_phone(&email("disc"), "iPhone 15 Pro");
    let pc = linked(&fake, &owner, "disc").await;
    let old = pc.id();
    let old_sign = pc.sign_pub();
    pc.p.not_me().await;
    let st = pc.p.state();
    assert_eq!(st.screen, "APD3");
    assert_ne!(st.self_id.as_deref(), Some(old.as_str()));
    assert_ne!(
        decode_payload(&st.code.unwrap().payload).unwrap().pc_id,
        old
    );
    assert_ne!(pc.sign_pub(), old_sign, "new keys");
    assert_eq!(st.account_email, None);
    assert_eq!(
        fake.access(&owner, &old),
        Value::Null,
        "the old id has left the account"
    );

    // APDM4 from home: the same.
    let pc = home(&fake, &owner, "disc2").await;
    let old = pc.id();
    pc.p.disconnect().await;
    let st = pc.p.state();
    assert_eq!(st.screen, "APD3");
    assert_ne!(st.self_id.unwrap(), old);
    assert_eq!(st.account_email, None);
}

/// APDM6 removed on the phone: the computer finds out, shows “this computer was disconnected”, throws its keys away;
/// connecting a phone again makes a new code with a new id.
#[tokio::test]
async fn lps_apdm6_removed_on_phone_keys_gone_relink_new_id() {
    let fake = Fake::start("Test server", None);
    let owner = fake.new_phone(&email("removed"), "iPhone 15 Pro");
    let pc = home(&fake, &owner, "removed").await;
    let id = pc.id();
    assert_eq!(fake.remove_with_session(&owner, &id), 204);
    pc.p.poll_queue_once(Some(0), None).await;
    assert_eq!(pc.p.state().screen, "APDM6");
    assert!(
        store(&pc.dir).identity().is_none(),
        "the keys were thrown away"
    );
    pc.p.relink().await;
    let st = pc.p.state();
    assert_eq!(st.screen, "APD3");
    assert_ne!(st.self_id.unwrap(), id);
}

// =================================================================== C9

/// C9-1 list of phones that can use this computer: with their public keys — the one that scanned, the ticked, the
/// allowed are in; the unticked and the removed are not; empty after disconnecting.
#[tokio::test]
async fn lps_c9_1_phone_list_with_keys() {
    let fake = Fake::start("Test server", None);
    let mail = email("c9list");
    let a = fake.new_phone(&mail, "iPhone A");
    let b = fake.new_phone(&mail, "iPhone B");
    let owner = fake.new_phone(&mail, "iPhone scanned");
    let pc = linked(&fake, &owner, "c9list").await;
    pc.p.toggle_other(&b.id, false);
    pc.p.finish_join().await;
    let ids = |pc: &Pc| {
        let mut v: Vec<String> = pc.p.phones().into_keys().collect();
        v.sort();
        v
    };
    let mut want = vec![owner.id.clone(), a.id.clone()];
    want.sort();
    assert_eq!(ids(&pc), want, "the one that scanned and the ticked ones");
    let list = pc.p.phones();
    assert_eq!(
        list[&owner.id].agree_pub, owner.agree_pub,
        "what is stored is its agreement public key"
    );
    assert_eq!(list[&owner.id].sign_pub, owner.sign_pub);
    assert_eq!(list[&a.id].agree_pub, a.agree_pub);

    let fresh = fake.new_phone(&mail, "iPhone new");
    pc.p.poll_queue_once(Some(0), None).await;
    finish_check(&fake, &pc, &fresh, &rid_of(&fake, &fresh, &pc)).await;
    assert_eq!(pc.p.decide(true).await, 200);
    assert!(
        ids(&pc).contains(&fresh.id),
        "a phone that is let in goes on the list"
    );
    assert_eq!(pc.p.remove_device(&a.id).await, 204);
    assert!(!ids(&pc).contains(&a.id), "a removed one is not there");
    pc.p.disconnect().await;
    assert!(pc.p.phones().is_empty(), "cleared after disconnecting");
    assert!(
        store(&pc.dir).read().phones.unwrap_or_default().is_empty(),
        "cleared in the local record too"
    );
}

/// C9-2 relay credentials (the fake half): exchanged with the device's `pp-challenge-v1` signature (the fake
/// verifies it), the relay's address from the server's config; a computer removed from the account
/// gets none. The real service and broker: e2e J01 s6.
#[tokio::test]
async fn lps_c9_2_relay_credentials_signed_and_from_config() {
    let fake = Fake::start("Test server", Some("wss://relay.example.test/mqtt"));
    let owner = fake.new_phone(&email("c9token"), "iPhone 15 Pro");
    let pc = home(&fake, &owner, "c9token").await;
    let c = pc.p.relay_credentials().await.unwrap();
    assert_eq!(
        c["username"],
        pc.id().as_str(),
        "the broker user is this computer's id"
    );
    assert!(c["password"].as_str().unwrap().len() >= 16);
    assert!(
        c["refreshAfter"].as_str().unwrap() > iso(now_ms()).as_str(),
        "the renewal time is later: {c}"
    );
    assert_eq!(
        c["relayUrl"], "wss://relay.example.test/mqtt",
        "the relay address comes from the server config"
    );
    let id = pc.id();
    assert_eq!(fake.remove_with_session(&owner, &id), 204);
    let e = pc.p.relay_credentials().await.unwrap_err();
    assert!(e.contains("403"), "a removed computer cannot get it: {e}");
}

/// “Use on the computer first” — used without a phone, the computer has its keys (so the core can run), stays
/// that way after a restart, and “Connect a phone” later goes to the phone steps; once a phone scanned and
/// it is done, it is in an account and no longer "without a phone".
#[tokio::test]
async fn lps_use_without_a_phone_then_connect_later() {
    let fake = Fake::start("Test server", None);
    let dir = tmp("later");
    let p = service(&dir, &fake.url, false, 0);
    p.start(claude()).await;
    p.install().await;
    assert_eq!(p.state().screen, "APDA");
    p.phone_later().await;
    let st = p.state();
    assert_eq!(st.screen, "local");
    assert!(st.phone_later && p.without_phone());
    assert!(st.self_id.is_some(), "keys made so the core can run");
    let pc = Pc { p, dir }.reopen(&fake, false, 0).await;
    assert_eq!(
        pc.p.state().screen,
        "local",
        "still without a phone after a restart"
    );
    pc.p.connect_phone().await;
    assert_eq!(pc.p.state().screen, "APD2");
    pc.p.go_step(3).await;
    let payload = pc.p.state().code.unwrap().payload;
    let owner = fake.new_phone(&email("later"), "Li Qin's iPhone");
    assert_eq!(fake.scan(&owner, &payload), 200);
    assert!(pc.p.poll_offer_once(Some(0)).await);
    pc.p.finish_join().await;
    assert_eq!(pc.p.state().screen, "home");
    assert!(!pc.p.without_phone(), "in an account now");
    assert!(
        !pc.p.state().phone_later,
        "no “Connect a phone” entries any more"
    );
}

/// The account's last phone removed — the computer has no phone (it said “phones can connect to this computer”);
/// “Connect a phone” goes straight to a new code that another account can scan.
#[tokio::test]
async fn lps_last_phone_removed_connect_another_account() {
    let fake = Fake::start("Test server", None);
    let owner = fake.new_phone(&email("last1"), "Old phone");
    let pc = home(&fake, &owner, "last1").await;
    let old = pc.id();
    assert!(!pc.p.state().no_phone());
    // A stray “Connect a phone” with a phone in the account changes nothing.
    pc.p.connect_phone().await;
    assert_eq!(pc.p.state().screen, "home");
    assert_eq!(pc.id(), old);

    assert_eq!(pc.p.remove_device(&owner.id).await, 204);
    assert!(pc.p.state().no_phone());
    pc.p.connect_phone().await;
    let st = pc.p.state();
    assert_eq!(st.screen, "APD3");
    assert!(st.no_phone() && st.account_email.is_none());
    assert_ne!(st.self_id.as_deref(), Some(old.as_str()));

    let other = fake.new_phone(&email("last2"), "New phone");
    assert_eq!(fake.scan(&other, &st.code.unwrap().payload), 200);
    assert!(pc.p.poll_offer_once(Some(0)).await);
    pc.p.finish_join().await;
    let st = pc.p.state();
    assert_eq!(st.screen, "home");
    assert!(!st.no_phone() && !pc.p.without_phone());
    assert!(pc.p.phones().contains_key(&other.id));
    assert!(!pc.p.phones().contains_key(&owner.id));
}

/// The same, given up at the code (“Not now” or the window closed): used without a phone, also
/// after a restart. And a phone that signed in to the old account meanwhile keeps it there.
#[tokio::test]
async fn lps_last_phone_removed_given_up_or_signed_in_again() {
    let fake = Fake::start("Test server", None);
    let owner = fake.new_phone(&email("last3"), "Old phone");
    let pc = home(&fake, &owner, "last3").await;
    assert_eq!(pc.p.remove_device(&owner.id).await, 204);
    pc.p.connect_phone().await;
    pc.p.phone_later().await;
    assert_eq!(pc.p.state().screen, "local");
    let pc = pc.reopen(&fake, false, 0).await;
    assert_eq!(pc.p.state().screen, "local");
    assert!(pc.p.without_phone());

    let mail = email("last4");
    let owner = fake.new_phone(&mail, "Old phone");
    let pc = home(&fake, &owner, "last4").await;
    let id = pc.id();
    assert_eq!(pc.p.remove_device(&owner.id).await, 204);
    assert!(pc.p.state().no_phone());
    fake.new_phone(&mail, "New phone");
    pc.p.connect_phone().await;
    assert_eq!(
        pc.p.state().screen,
        "home",
        "the new phone can use it as it is"
    );
    assert_eq!(pc.id(), id);
    assert!(!pc.p.state().no_phone());
}
