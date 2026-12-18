//! One identity for a person, on whatever server they are (`docs/architecture-identity.md` 2, 3):
//! the person id, the chain of identity records, 「I am on this server now」, a device's own id.
//!
//! The account service (`people/identity-format.ts`) and the phone (`people/identity.ts`) have the
//! same; all three check `docs/protocol/vectors/identity-v1.json`.

use crate::people::{
    PeopleError, b64, canonical, hex, key32, random_bytes, sha256, sign_bytes, unb64, verify_bytes,
};
use serde_json::{Value, json};

/// Lowercase RFC 4648 base32, no padding.
pub fn base32(b: &[u8]) -> String {
    const ALPHABET: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";
    let mut out = String::new();
    let (mut acc, mut bits) = (0u32, 0u32);
    for x in b {
        acc = (acc << 8) | u32::from(*x);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((acc >> bits) & 31) as usize] as char);
        }
        acc &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(ALPHABET[((acc << (5 - bits)) & 31) as usize] as char);
    }
    out
}

fn short(b: &[u8]) -> String {
    let mut s = base32(&sha256(b));
    s.truncate(32);
    s
}

/// `dk_…`: what a device calls itself, from its signing key. A server's `d_…` changes when the
/// person moves; this does not, and it is what envelopes say.
pub fn device_key_id(sign_pub: &[u8; 32]) -> String {
    format!("dk_{}", short(sign_pub))
}

/// Whether this is a person id (`ps_…`), not a server's own account id (`a_…`).
pub fn is_person(id: &str) -> bool {
    id.strip_prefix("ps_").is_some_and(|r| {
        r.len() == 32
            && r.bytes()
                .all(|c| c.is_ascii_lowercase() || (b'2'..=b'7').contains(&c))
    })
}

fn unsigned(r: &Value) -> String {
    let mut r = r.clone();
    if let Some(m) = r.as_object_mut() {
        m.remove("sig");
    }
    canonical(&r)
}

fn signed(mut r: Value, sign_priv: &[u8; 32]) -> Value {
    r["sig"] = json!(b64(&sign_bytes(sign_priv, unsigned(&r).as_bytes())));
    r
}

fn good(r: &Value, signer_b64: &str) -> bool {
    let (Some(pk), Some(sig)) = (unb64(signer_b64), r["sig"].as_str().and_then(unb64)) else {
        return false;
    };
    verify_bytes(&pk, unsigned(r).as_bytes(), &sig)
}

/// What the next record's `prev` says: SHA-256 of the record without its signature.
pub fn record_hash(r: &Value) -> String {
    hex(&sha256(unsigned(r).as_bytes()))
}

/// The person id a first record makes.
pub fn person_id_of(first: &Value) -> String {
    format!("ps_{}", short(unsigned(first).as_bytes()))
}

/// The first record: the account key signs itself.
pub fn create_identity(
    account_sign_priv: &[u8; 32],
    account_sign_pub: &str,
    at: &str,
) -> Result<Value, PeopleError> {
    Ok(create_with_nonce(
        account_sign_priv,
        account_sign_pub,
        at,
        &random_bytes(16)?,
    ))
}

/// [`create_identity`] with a given nonce (fixed test data).
#[doc(hidden)]
pub fn create_with_nonce(
    account_sign_priv: &[u8; 32],
    account_sign_pub: &str,
    at: &str,
    nonce: &[u8],
) -> Value {
    signed(
        json!({
            "type": "identity.create", "schema": 1, "account_sign_pub": account_sign_pub,
            "recovery_pub": null, "created_at": at, "nonce": b64(nonce),
        }),
        account_sign_priv,
    )
}

/// 「I am on this server now」, signed with the account key.
pub fn sign_home(
    person: &str,
    version: i64,
    server: &str,
    account_id: &str,
    identity_seq: usize,
    at: &str,
    account_sign_priv: &[u8; 32],
) -> Value {
    signed(
        json!({
            "type": "identity.home", "schema": 1, "person_id": person, "version": version,
            "server": server, "account_id": account_id, "identity_seq": identity_seq, "issued_at": at,
        }),
        account_sign_priv,
    )
}

/// A checked chain of identity records.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    /// `ps_…`.
    pub person_id: String,
    /// The account key after each record (base64); the index is the record's `seq`.
    pub keys: Vec<String>,
    /// The recovery code's public key, base64.
    pub recovery_pub: Option<String>,
    /// Which records were made by a server after a reset by email.
    pub resets: Vec<usize>,
}

impl Identity {
    /// The account key now.
    pub fn key(&self) -> &str {
        self.keys.last().map_or("", String::as_str)
    }
    /// Whether the person's own keys lead from `known` to the key now. Not so after a reset by
    /// email (or when `known` was never theirs): then a person has to look.
    pub fn continues(&self, known: &str) -> bool {
        self.keys
            .iter()
            .rposition(|k| k == known)
            .is_some_and(|at| !self.resets.iter().any(|s| *s > at))
    }
}

/// `https`, a domain, no path; `http` only for this very computer (development).
pub fn is_server(s: &str) -> bool {
    let host_ok = |rest: &str| {
        let (host, port) = rest.split_once(':').unwrap_or((rest, "1"));
        !port.is_empty()
            && port.len() <= 5
            && port.bytes().all(|c| c.is_ascii_digit())
            && !host.is_empty()
            && !host.starts_with(['.', '-'])
            && !host.ends_with(['.', '-'])
            && host
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'.' || c == b'-')
    };
    if s.len() > 200 {
        return false;
    }
    if let Some(r) = s.strip_prefix("https://") {
        return host_ok(r);
    }
    s.strip_prefix("http://").is_some_and(|r| {
        host_ok(r) && matches!(r.split(':').next(), Some("localhost" | "127.0.0.1"))
    })
}

/// Checks the records from the first on; one that is wrong and none of them counts.
pub fn verify_identity(records: &Value) -> Option<Identity> {
    let rs = records.as_array()?;
    if rs.is_empty() || rs.len() > 100 || rs.iter().any(|r| r["schema"] != 1) {
        return None;
    }
    let key_in = |r: &Value, name: &str| -> Option<String> {
        let k = r[name].as_str()?;
        key32(k).map(|_| k.to_string())
    };
    let first = &rs[0];
    let mut key = key_in(first, "account_sign_pub")?;
    let nonce_ok = first["nonce"]
        .as_str()
        .and_then(unb64)
        .is_some_and(|n| n.len() == 16);
    if first["type"] != "identity.create" || !nonce_ok || !good(first, &key) {
        return None;
    }
    let mut recovery = match &first["recovery_pub"] {
        Value::Null => None,
        _ => Some(key_in(first, "recovery_pub")?),
    };
    let person_id = person_id_of(first);
    let mut keys = vec![key.clone()];
    let mut resets = vec![];
    for (i, r) in rs.iter().enumerate().skip(1) {
        if r["person_id"] != person_id.as_str()
            || r["seq"].as_u64() != Some(i as u64)
            || r["prev"] != record_hash(&rs[i - 1]).as_str()
        {
            return None;
        }
        let by = r["by"].as_str().unwrap_or("");
        let signer = match (r["type"].as_str().unwrap_or(""), by) {
            ("identity.recovery_set", "account") => {
                recovery = match r.get("recovery_pub")? {
                    Value::Null => None,
                    _ => Some(key_in(r, "recovery_pub")?),
                };
                key.clone()
            }
            ("identity.rotate", "account") => key.clone(),
            ("identity.rotate", "recovery") => recovery.clone()?,
            ("identity.reset", "server") if r["server"].as_str().is_some_and(is_server) => {
                resets.push(i);
                key_in(r, "server_sign_pub")?
            }
            _ => return None,
        };
        if !good(r, &signer) {
            return None;
        }
        if r["type"] != "identity.recovery_set" {
            key = key_in(r, "account_sign_pub")?;
        }
        keys.push(key.clone());
    }
    Some(Identity {
        person_id,
        keys,
        recovery_pub: recovery,
        resets,
    })
}

/// Whether a `identity.home` is this person's, signed with the key they had at `identity_seq`.
pub fn verify_home(h: &Value, id: &Identity) -> bool {
    let seq = h["identity_seq"].as_u64().unwrap_or(u64::MAX) as usize;
    h["type"] == "identity.home"
        && h["schema"] == 1
        && h["person_id"] == id.person_id.as_str()
        && h["version"].as_i64().is_some_and(|v| v >= 1)
        && h["server"].as_str().is_some_and(is_server)
        && h["account_id"]
            .as_str()
            .is_some_and(|a| a.starts_with("a_"))
        && id.keys.get(seq).is_some_and(|k| good(h, k))
}
