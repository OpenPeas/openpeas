//! Envelopes, device lists and keys between people (`docs/protocol-people.md` sections 2 and 3;
//! architecture-people 4.1, 4.2).
//!
//! Kept apart from the phone ↔ own-computer envelope in `lib.rs`: other info string
//! (`couchship:people-v1`), other keys, and every envelope is signed with the sending device's
//! Ed25519 key, so a receiver can tell which device of the other account sent it (with X25519 alone
//! a receiver could forge "the other side to my other device").
//!
//! Every detail must match the testbed (`tests/e2e/lib/people-crypto.ts`) and the phone byte for
//! byte; all of them check the same fixed data, `docs/protocol/vectors/people-envelope-v1.json`.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

/// The HKDF info's first part (section 2); the envelope version follows it.
pub const PEOPLE_INFO: &str = "couchship:people-v";
/// The first envelope version: accounts and devices by the server's own ids (`a_…`, `d_…`).
pub const PEOPLE_V: u32 = 1;
/// The second (architecture-identity 7.2): the person (`ps_…`), the device's own id (`dk_…`), and
/// which server each of the two is on, signed with the rest.
pub const PEOPLE_V2: u32 = 2;
/// At most this many devices in a device list (section 3.1).
pub const DEVICE_LIST_MAX: usize = 20;

/// One device's copy of a message in the mailbox (section 2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeopleEnvelope {
    /// [`PEOPLE_V`] or [`PEOPLE_V2`].
    pub v: u32,
    /// `m_` and 24 hex digits; a resend keeps it.
    pub msg_id: String,
    /// `chat`, `ask`, `contact` or `self`; must match the plaintext's type.
    pub kind: String,
    /// The sending account.
    pub from_account: String,
    /// The sending device (`svc:web` for what the server seals for a web visitor).
    pub from_device: String,
    /// The server the sender is on (version 2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_server: Option<String>,
    /// The account it is for (for a copy to my own other devices: still the other side).
    pub to_account: String,
    /// The device this copy is sealed to.
    pub to_device: String,
    /// The server they are on (version 2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_server: Option<String>,
    /// The sender's clock, ISO 8601; for people only.
    pub sent_at: String,
    /// The sending device's running number for this receiving account, from 1.
    pub dev_seq: u64,
    /// Which key of the receiver: [`key_id`].
    pub key_id: String,
    /// 12 random bytes, base64.
    pub nonce: String,
    /// AES-256-GCM ciphertext with its tag, base64.
    pub body: String,
    /// The sending device's Ed25519 signature, base64: [`sig_input`].
    pub sig: String,
}

/// Why an envelope or a list was refused; [`PeopleError::code`] is the testbed's code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeopleError {
    /// The signature does not match the sending device's key.
    BadSig,
    /// Sealed to another key than this device's.
    WrongKey,
    /// Could not be opened (tampered with, wrong key) or not JSON.
    DecryptFail,
    /// The envelope's `kind` is not the plaintext type's prefix.
    KindMismatch,
    /// A key that is not 32 bytes, or a low-order point.
    BadKey,
    /// The system gave no randomness.
    NoRandom,
}

impl PeopleError {
    /// The testbed's code for it.
    pub fn code(self) -> &'static str {
        match self {
            PeopleError::BadSig => "bad_sig",
            PeopleError::WrongKey => "wrong_key",
            PeopleError::DecryptFail => "decrypt_fail",
            PeopleError::KindMismatch => "kind_mismatch",
            PeopleError::BadKey => "bad_key",
            PeopleError::NoRandom => "no_random",
        }
    }
}

impl std::fmt::Display for PeopleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for PeopleError {}

// ---------------------------------------------------------------- small helpers

/// 32 random bytes: a private key, a profile key, a claim key, a file key.
pub fn random32() -> Result<[u8; 32], PeopleError> {
    let mut k = [0u8; 32];
    getrandom::fill(&mut k).map_err(|_| PeopleError::NoRandom)?;
    Ok(k)
}

/// `n` random bytes.
pub fn random_bytes(n: usize) -> Result<Vec<u8>, PeopleError> {
    let mut k = vec![0u8; n];
    getrandom::fill(&mut k).map_err(|_| PeopleError::NoRandom)?;
    Ok(k)
}

/// `{prefix}_` and 24 lowercase hex digits (section 1.3).
pub fn new_id(prefix: &str) -> Result<String, PeopleError> {
    Ok(format!("{prefix}_{}", hex(&random_bytes(12)?)))
}

/// Lowercase hex.
pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Base64, standard alphabet, padded (how every key and signature is written).
pub fn b64(b: &[u8]) -> String {
    STANDARD.encode(b)
}

/// Reads base64 in either alphabet, padded or not (as the phone does).
pub fn unb64(s: &str) -> Option<Vec<u8>> {
    let clean: String = s
        .trim_end_matches('=')
        .chars()
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            c => c,
        })
        .collect();
    base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(clean)
        .ok()
}

/// Reads a 32-byte key in base64.
pub fn key32(s: &str) -> Option<[u8; 32]> {
    unb64(s)?.try_into().ok()
}

/// The X25519 public key of a private one.
pub fn box_public(box_priv: &[u8; 32]) -> [u8; 32] {
    PublicKey::from(&StaticSecret::from(*box_priv)).to_bytes()
}

/// The Ed25519 public key of a private one.
pub fn sign_public(sign_priv: &[u8; 32]) -> [u8; 32] {
    SigningKey::from_bytes(sign_priv).verifying_key().to_bytes()
}

/// Signs bytes with an Ed25519 private key.
pub fn sign_bytes(sign_priv: &[u8; 32], msg: &[u8]) -> [u8; 64] {
    SigningKey::from_bytes(sign_priv).sign(msg).to_bytes()
}

/// Checks an Ed25519 signature; anything malformed is simply not valid.
pub fn verify_bytes(sign_pub: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    let Ok(pk): Result<[u8; 32], _> = sign_pub.try_into() else {
        return false;
    };
    let Ok(vk) = VerifyingKey::from_bytes(&pk) else {
        return false;
    };
    let Ok(sig): Result<[u8; 64], _> = sig.try_into() else {
        return false;
    };
    vk.verify(msg, &Signature::from_bytes(&sig)).is_ok()
}

/// SHA-256.
pub fn sha256(b: &[u8]) -> [u8; 32] {
    Sha256::digest(b).into()
}

/// HMAC-SHA256 (RFC 2104), written out so this crate needs no other dependency.
pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&sha256(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(k.map(|b| b ^ 0x36));
    inner.update(msg);
    let mut outer = Sha256::new();
    outer.update(k.map(|b| b ^ 0x5c));
    outer.update(inner.finalize());
    outer.finalize().into()
}

/// The receiver key's id: SHA-256 of the X25519 public key, base64url, first 12 characters.
pub fn key_id(box_pub: &[u8; 32]) -> String {
    let mut s = URL_SAFE_NO_PAD.encode(sha256(box_pub));
    s.truncate(12);
    s
}

/// The account key's fingerprint: SHA-256 of `account_sign_pub`, first 16 bytes, 32 hex digits.
pub fn account_fpr(account_sign_pub: &[u8]) -> String {
    hex(&sha256(account_sign_pub)[..16])
}

/// `ask_ref` = HMAC-SHA256(claim key, ask_id), first 16 bytes, hex (architecture 4.6).
pub fn ask_ref(claim_key: &[u8; 32], ask_id: &str) -> String {
    hex(&hmac_sha256(claim_key, ask_id.as_bytes())[..16])
}

// ---------------------------------------------------------------- envelopes (section 2)

/// The key for one direction, `from_device` to `to_device`: HKDF-SHA256 of the X25519 secret, no
/// salt, info `couchship:people-v{v}|{from_device}|{to_device}`.
pub fn session_key(
    my_box_priv: &[u8; 32],
    their_box_pub: &[u8; 32],
    from_device: &str,
    to_device: &str,
    v: u32,
) -> Result<[u8; 32], PeopleError> {
    let shared = StaticSecret::from(*my_box_priv).diffie_hellman(&PublicKey::from(*their_box_pub));
    if !shared.was_contributory() {
        return Err(PeopleError::BadKey);
    }
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(None, shared.as_bytes())
        .expand(
            format!("{PEOPLE_INFO}{v}|{from_device}|{to_device}").as_bytes(),
            &mut key,
        )
        .expect("32 bytes is a valid HKDF-SHA256 length");
    Ok(key)
}

/// `{v}|{msg_id}|{kind}|{from_account}|{from_device}|{to_account}|{to_device}|{sent_at}|{dev_seq}|{key_id}`;
/// version 2 has each side's server after its device.
pub fn envelope_aad(e: &PeopleEnvelope) -> String {
    if e.v == PEOPLE_V2 {
        return format!(
            "2|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
            e.msg_id,
            e.kind,
            e.from_account,
            e.from_device,
            e.from_server.as_deref().unwrap_or(""),
            e.to_account,
            e.to_device,
            e.to_server.as_deref().unwrap_or(""),
            e.sent_at,
            e.dev_seq,
            e.key_id
        );
    }
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        e.v,
        e.msg_id,
        e.kind,
        e.from_account,
        e.from_device,
        e.to_account,
        e.to_device,
        e.sent_at,
        e.dev_seq,
        e.key_id
    )
}

/// What is signed: the AAD's UTF-8, a zero byte, the raw nonce, the raw body.
pub fn sig_input(e: &PeopleEnvelope, nonce: &[u8], body: &[u8]) -> Vec<u8> {
    let aad = envelope_aad(e);
    let mut out = Vec::with_capacity(aad.len() + 1 + nonce.len() + body.len());
    out.extend_from_slice(aad.as_bytes());
    out.push(0);
    out.extend_from_slice(nonce);
    out.extend_from_slice(body);
    out
}

/// The head of an envelope about to be sealed; `v` and `key_id` are filled in.
#[derive(Debug, Clone)]
pub struct SealHead {
    /// `m_…`.
    pub msg_id: String,
    /// `chat`, `ask`, `contact`, `self`.
    pub kind: String,
    /// Me.
    pub from_account: String,
    /// This device.
    pub from_device: String,
    /// The account it is for.
    pub to_account: String,
    /// The device this copy is for.
    pub to_device: String,
    /// Now, ISO 8601.
    pub sent_at: String,
    /// This device's running number for `to_account`.
    pub dev_seq: u64,
    /// The servers I and they are on: given, the envelope is version 2.
    pub servers: Option<(String, String)>,
}

/// The sending device's two private keys.
#[derive(Clone)]
pub struct DeviceSecrets {
    /// X25519.
    pub box_priv: [u8; 32],
    /// Ed25519.
    pub sign_priv: [u8; 32],
}

/// Seals `plain` (JSON, UTF-8) to one receiving device, with a random nonce.
pub fn seal_envelope(
    head: SealHead,
    plain: &[u8],
    from: &DeviceSecrets,
    to_box_pub: &[u8; 32],
) -> Result<PeopleEnvelope, PeopleError> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| PeopleError::NoRandom)?;
    seal_envelope_with_nonce(head, plain, from, to_box_pub, nonce)
}

/// [`seal_envelope`] with a given nonce. Only for fixed test data: a nonce never repeats under a key.
#[doc(hidden)]
pub fn seal_envelope_with_nonce(
    head: SealHead,
    plain: &[u8],
    from: &DeviceSecrets,
    to_box_pub: &[u8; 32],
    nonce: [u8; 12],
) -> Result<PeopleEnvelope, PeopleError> {
    let (from_server, to_server) = head.servers.unzip();
    let mut e = PeopleEnvelope {
        v: if from_server.is_some() {
            PEOPLE_V2
        } else {
            PEOPLE_V
        },
        msg_id: head.msg_id,
        kind: head.kind,
        from_account: head.from_account,
        from_device: head.from_device,
        from_server,
        to_account: head.to_account,
        to_device: head.to_device,
        to_server,
        sent_at: head.sent_at,
        dev_seq: head.dev_seq,
        key_id: key_id(to_box_pub),
        nonce: b64(&nonce),
        body: String::new(),
        sig: String::new(),
    };
    let key = session_key(
        &from.box_priv,
        to_box_pub,
        &e.from_device,
        &e.to_device,
        e.v,
    )?;
    let body = Aes256Gcm::new(&key.into())
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plain,
                aad: envelope_aad(&e).as_bytes(),
            },
        )
        .map_err(|_| PeopleError::DecryptFail)?;
    e.sig = b64(&sign_bytes(&from.sign_priv, &sig_input(&e, &nonce, &body)));
    e.body = b64(&body);
    Ok(e)
}

/// Whether the envelope is signed by `from_sign_pub`.
pub fn verify_envelope(e: &PeopleEnvelope, from_sign_pub: &[u8; 32]) -> bool {
    let (Some(sig), Some(nonce), Some(body)) = (unb64(&e.sig), unb64(&e.nonce), unb64(&e.body))
    else {
        return false;
    };
    verify_bytes(from_sign_pub, &sig_input(e, &nonce, &body), &sig)
}

/// The kind a plaintext type goes with: its prefix; `web.forget_me` goes as `chat` (section 9).
pub fn kind_of_type(t: &str) -> &str {
    if t == "web.forget_me" {
        return "chat";
    }
    t.split('.').next().unwrap_or("")
}

/// Opens an envelope to this device, in the testbed's order: the signature, the key id, the seal,
/// then `kind` against the plaintext's type.
pub fn open_envelope(
    e: &PeopleEnvelope,
    my_box_priv: &[u8; 32],
    from_box_pub: &[u8; 32],
    from_sign_pub: &[u8; 32],
) -> Result<Value, PeopleError> {
    if !verify_envelope(e, from_sign_pub) {
        return Err(PeopleError::BadSig);
    }
    if e.key_id != key_id(&box_public(my_box_priv)) {
        return Err(PeopleError::WrongKey);
    }
    let key = session_key(my_box_priv, from_box_pub, &e.from_device, &e.to_device, e.v)
        .map_err(|_| PeopleError::DecryptFail)?;
    let nonce: [u8; 12] = unb64(&e.nonce)
        .and_then(|n| n.try_into().ok())
        .ok_or(PeopleError::DecryptFail)?;
    let body = unb64(&e.body).ok_or(PeopleError::DecryptFail)?;
    let pt = Aes256Gcm::new(&key.into())
        .decrypt(
            &Nonce::from(nonce),
            Payload {
                msg: &body,
                aad: envelope_aad(e).as_bytes(),
            },
        )
        .map_err(|_| PeopleError::DecryptFail)?;
    let plain: Value = serde_json::from_slice(&pt).map_err(|_| PeopleError::DecryptFail)?;
    let t = plain.get("type").and_then(Value::as_str).unwrap_or("");
    if kind_of_type(t) != e.kind {
        return Err(PeopleError::KindMismatch);
    }
    Ok(plain)
}

// ---------------------------------------------------------------- canonical JSON and device lists (section 3.1)

/// Sorted keys, no white space, strings written as JavaScript's `JSON.stringify` writes them: the
/// account service's `canonical()` and the testbed's, character for character. Keys are sorted here
/// whatever order the map keeps.
pub fn canonical(v: &Value) -> String {
    let mut out = String::new();
    write_canonical(v, &mut out);
    out
}

fn write_canonical(v: &Value, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(f) = n.as_f64().filter(|_| n.is_f64())
                && f.fract() == 0.0
                && f.abs() < 1e21
            {
                out.push_str(&format!("{}", f as i64));
            } else {
                out.push_str(&n.to_string());
            }
        }
        Value::String(s) => write_js_string(s, out),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(x, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            // JavaScript sorts by UTF-16 code units; for the ASCII keys of the protocol it is the same.
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_js_string(k, out);
                out.push(':');
                write_canonical(&m[k.as_str()], out);
            }
            out.push('}');
        }
    }
}

fn write_js_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Signs a device list (without `sig`) with the account key: base64 of the signature over its
/// canonical JSON. Returns the list with `sig` set.
pub fn sign_device_list(mut list: Value, account_sign_priv: &[u8; 32]) -> Value {
    if let Some(m) = list.as_object_mut() {
        m.remove("sig");
    }
    let sig = b64(&sign_bytes(account_sign_priv, canonical(&list).as_bytes()));
    if let Some(m) = list.as_object_mut() {
        m.insert("sig".into(), Value::String(sig));
    }
    list
}

/// What this device remembers of another account's list: the account key first seen, the highest
/// version, and whether it was checked (scanned code or safety number).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pin {
    /// base64.
    pub account_sign_pub: String,
    /// The highest version seen.
    pub version: i64,
    /// Scanned or checked by the person.
    pub verified: bool,
}

/// Why a device list was refused (the testbed's reasons).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListRefused {
    /// The account key's signature does not match.
    BadSig,
    /// An older version than one seen.
    Rollback,
    /// Another account key than the one first seen.
    KeyChanged,
    /// More than [`DEVICE_LIST_MAX`] devices.
    TooMany,
    /// A device of a kind other than `phone` or `pc`.
    BadKind,
    /// Another account's list.
    WrongAccount,
    /// The account key does not match the fingerprint of a scanned code.
    FprMismatch,
    /// The identity records do not lead to the key the list is signed with, or not from the ones
    /// seen before.
    Identity,
}

impl ListRefused {
    /// The testbed's reason.
    pub fn code(self) -> &'static str {
        match self {
            ListRefused::BadSig => "bad_sig",
            ListRefused::Rollback => "rollback",
            ListRefused::KeyChanged => "key_changed",
            ListRefused::TooMany => "too_many",
            ListRefused::BadKind => "bad_kind",
            ListRefused::WrongAccount => "wrong_account",
            ListRefused::FprMismatch => "fpr_mismatch",
            ListRefused::Identity => "identity_bad",
        }
    }
}

/// The receiver's rules for a device list (section 3.1): the signature; the version not below the
/// highest seen; the account key the one first seen; at most 20 devices; only `phone` and `pc`.
/// `fpr`: the 128-bit fingerprint of a scanned code, checked the first time. Gives the new pin.
pub fn verify_device_list(
    list: &Value,
    account: &str,
    pin: Option<&Pin>,
    fpr: Option<&str>,
) -> Result<Pin, ListRefused> {
    // A person's list says whose it is by the person id; their server's account id may change.
    let whose = if crate::identity::is_person(account) {
        "person_id"
    } else {
        "account_id"
    };
    if list.get(whose).and_then(Value::as_str) != Some(account) {
        return Err(ListRefused::WrongAccount);
    }
    let pub_b64 = list
        .get("account_sign_pub")
        .and_then(Value::as_str)
        .unwrap_or("");
    let sig = list.get("sig").and_then(Value::as_str).unwrap_or("");
    let mut rest = list.clone();
    if let Some(m) = rest.as_object_mut() {
        m.remove("sig");
    }
    let (Some(pk), Some(sig)) = (unb64(pub_b64), unb64(sig)) else {
        return Err(ListRefused::BadSig);
    };
    if !verify_bytes(&pk, canonical(&rest).as_bytes(), &sig) {
        return Err(ListRefused::BadSig);
    }
    let devices = list
        .get("devices")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if devices.len() > DEVICE_LIST_MAX {
        return Err(ListRefused::TooMany);
    }
    if devices.iter().any(|d| {
        let k = d.get("kind").and_then(Value::as_str);
        k != Some("phone") && k != Some("pc")
    }) {
        return Err(ListRefused::BadKind);
    }
    let version = list.get("version").and_then(Value::as_i64).unwrap_or(0);
    if let Some(p) = pin {
        if p.account_sign_pub != pub_b64 {
            return Err(ListRefused::KeyChanged);
        }
        if version < p.version {
            return Err(ListRefused::Rollback);
        }
        return Ok(Pin {
            version,
            ..p.clone()
        });
    }
    if let Some(f) = fpr
        && account_fpr(&pk) != f
    {
        return Err(ListRefused::FprMismatch);
    }
    Ok(Pin {
        account_sign_pub: pub_b64.into(),
        version,
        verified: fpr.is_some(),
    })
}

// ---------------------------------------------------------------- a new device takes the keys (section 3.2)

/// `commit` = SHA-256(nonce_b), hex.
pub fn join_commit(nonce_b: &[u8]) -> String {
    hex(&sha256(nonce_b))
}

/// The 6 digits both devices show: the first 20 bits of SHA-256("couchship:join-v1" ‖ box_pub ‖
/// sign_pub ‖ nonce_a ‖ nonce_b), mod 10^6, zero-padded.
pub fn join_code(box_pub: &[u8], sign_pub: &[u8], nonce_a: &[u8], nonce_b: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(b"couchship:join-v1");
    h.update(box_pub);
    h.update(sign_pub);
    h.update(nonce_a);
    h.update(nonce_b);
    let d = h.finalize();
    let first20 = ((d[0] as u32) << 12) | ((d[1] as u32) << 4) | ((d[2] as u32) >> 4);
    format!("{:06}", first20 % 1_000_000)
}

// ---------------------------------------------------------------- names and pictures (architecture 1.1)

/// The AAD of the sealed profile: `couchship:profile-v1|{account_id}|{version}`.
pub fn profile_aad(account: &str, version: i64) -> String {
    format!("couchship:profile-v1|{account}|{version}")
}

/// Opens a sealed profile (`base64(nonce ‖ ciphertext)`) with the account's profile key.
pub fn open_profile(
    profile_key: &[u8; 32],
    account: &str,
    version: i64,
    ciphertext: &str,
) -> Option<Value> {
    let all = unb64(ciphertext)?;
    if all.len() < 12 + 16 {
        return None;
    }
    let (n, ct) = all.split_at(12);
    let nonce: [u8; 12] = n.try_into().ok()?;
    let pt = Aes256Gcm::new(&(*profile_key).into())
        .decrypt(
            &Nonce::from(nonce),
            Payload {
                msg: ct,
                aad: profile_aad(account, version).as_bytes(),
            },
        )
        .ok()?;
    serde_json::from_slice(&pt).ok()
}

/// Seals a profile `{name, avatar_jpeg_b64?, updated_at}` with the profile key.
pub fn seal_profile(
    profile_key: &[u8; 32],
    account: &str,
    version: i64,
    plain: &Value,
) -> Result<String, PeopleError> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| PeopleError::NoRandom)?;
    let ct = Aes256Gcm::new(&(*profile_key).into())
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plain.to_string().as_bytes(),
                aad: profile_aad(account, version).as_bytes(),
            },
        )
        .map_err(|_| PeopleError::DecryptFail)?;
    let mut out = nonce.to_vec();
    out.extend_from_slice(&ct);
    Ok(b64(&out))
}
