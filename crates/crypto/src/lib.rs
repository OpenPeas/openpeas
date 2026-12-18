//! End-to-end envelopes between the desktop and the phone.
//!
//! X25519 agreement, HKDF-SHA256, AES-256-GCM: standard primitives only. Every detail must match
//! the phone (`apps/mobile/src/sync/wire.ts`) byte for byte; both sides are tested against the
//! same fixed vectors (`docs/protocol/vectors/envelope-v1.json`).
//!
//! The error codes are the phone's, so both ends report the same reason for the same envelope.
//!
//! The server does not depend on this crate: it cannot decrypt by construction, not only by policy.

pub mod identity;
pub mod pairing;
pub mod people;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

/// The envelope version this build reads and writes.
pub const WIRE_V: u32 = 1;

/// What goes over the relay: a clear head the relay may see, and the sealed body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Envelope {
    /// Envelope version, always [`WIRE_V`].
    pub v: u32,
    /// The message's id; a resend keeps it, the receiver drops repeats by it.
    pub msg_id: String,
    /// Sender's device id.
    pub from: String,
    /// Receiver's device id.
    pub to: String,
    /// When it was first sent, milliseconds since the epoch.
    pub sent_at: u64,
    /// After this, milliseconds since the epoch, the receiver neither acts on it nor acknowledges it.
    pub expires_at: u64,
    /// Which of the receiver's keys it is sealed to: see [`key_id`].
    pub key_id: String,
    /// The 12-byte AES-GCM nonce, base64.
    pub nonce: String,
    /// Ciphertext with its tag, base64.
    pub body: String,
}

/// Why an envelope was refused. [`WireError::code`] is the same string the phone uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireError {
    /// Not JSON at all.
    BadJson,
    /// JSON, but not an envelope this build reads.
    BadEnvelope,
    /// Addressed to another device.
    NotForMe,
    /// From a device other than the one expected.
    WrongSender,
    /// Sealed to a key this device does not hold (for instance after re-pairing).
    UnknownKey,
    /// Tampered with, or the wrong key.
    DecryptFailed,
    /// Opened, but the plaintext is not JSON.
    BadPayload,
    /// The other side's public key would give no shared secret (a low-order point).
    BadPeerKey,
    /// The system gave no randomness.
    NoRandom,
}

impl WireError {
    /// The phone's code for this error.
    pub fn code(self) -> &'static str {
        match self {
            WireError::BadJson => "bad_json",
            WireError::BadEnvelope => "bad_envelope",
            WireError::NotForMe => "not_for_me",
            WireError::WrongSender => "wrong_sender",
            WireError::UnknownKey => "unknown_key",
            WireError::DecryptFailed => "decrypt_failed",
            WireError::BadPayload => "bad_payload",
            WireError::BadPeerKey => "bad_peer_key",
            WireError::NoRandom => "no_random",
        }
    }
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for WireError {}

/// This device: its id and its private agreement key.
pub struct Me {
    /// Device id.
    pub id: String,
    /// X25519 private key.
    pub agree_priv: [u8; 32],
}

impl Me {
    /// This device's public agreement key.
    pub fn agree_pub(&self) -> [u8; 32] {
        agree_public(&self.agree_priv)
    }
}

/// The other device: its id and its public agreement key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    /// Device id.
    pub id: String,
    /// X25519 public key.
    pub agree_pub: [u8; 32],
}

/// A new random X25519 private key.
pub fn new_agree_priv() -> Result<[u8; 32], WireError> {
    let mut k = [0u8; 32];
    getrandom::fill(&mut k).map_err(|_| WireError::NoRandom)?;
    Ok(k)
}

/// The public key for a private agreement key.
pub fn agree_public(agree_priv: &[u8; 32]) -> [u8; 32] {
    PublicKey::from(&StaticSecret::from(*agree_priv)).to_bytes()
}

/// The receiver key's id: SHA-256 of the public key, base64url, first 12 characters.
pub fn key_id(agree_pub: &[u8; 32]) -> String {
    let mut s = URL_SAFE_NO_PAD.encode(Sha256::digest(agree_pub));
    s.truncate(12);
    s
}

/// The key for one direction, `from` to `to`:
/// HKDF-SHA256 of the X25519 secret, no salt, info `pocketpane:msg-v1|{from}|{to}`.
pub fn session_key(
    my_priv: &[u8; 32],
    their_pub: &[u8; 32],
    from: &str,
    to: &str,
) -> Result<[u8; 32], WireError> {
    let shared = StaticSecret::from(*my_priv).diffie_hellman(&PublicKey::from(*their_pub));
    if !shared.was_contributory() {
        return Err(WireError::BadPeerKey);
    }
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(None, shared.as_bytes())
        .expand(
            format!("pocketpane:msg-v1|{from}|{to}").as_bytes(),
            &mut key,
        )
        .expect("32 bytes is a valid HKDF-SHA256 length");
    Ok(key)
}

/// The head fields `v` to `key_id`, joined by `|`: the authenticated data. Changing any of them breaks the seal.
fn aad(e: &Envelope) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}",
        e.v, e.msg_id, e.from, e.to, e.sent_at, e.expires_at, e.key_id
    )
}

/// The head of a message about to be sealed.
pub struct Head {
    /// The message's id.
    pub msg_id: String,
    /// Sent at, milliseconds since the epoch.
    pub sent_at: u64,
    /// Expires at, milliseconds since the epoch.
    pub expires_at: u64,
}

/// A random version-4 UUID, the form the phone uses for `msg_id`.
pub fn new_msg_id() -> Result<String, WireError> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|_| WireError::NoRandom)?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    ))
}

/// Seals `plaintext` (the message's JSON, UTF-8) from `me` to `peer` with a random nonce.
pub fn seal(me: &Me, peer: &Peer, head: Head, plaintext: &[u8]) -> Result<Envelope, WireError> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| WireError::NoRandom)?;
    seal_with_nonce(me, peer, head, plaintext, nonce)
}

/// [`seal`] with a given nonce. Only for tests against fixed vectors: a nonce must never repeat under one key.
#[doc(hidden)]
pub fn seal_with_nonce(
    me: &Me,
    peer: &Peer,
    head: Head,
    plaintext: &[u8],
    nonce: [u8; 12],
) -> Result<Envelope, WireError> {
    let mut e = Envelope {
        v: WIRE_V,
        msg_id: head.msg_id,
        from: me.id.clone(),
        to: peer.id.clone(),
        sent_at: head.sent_at,
        expires_at: head.expires_at,
        key_id: key_id(&peer.agree_pub),
        nonce: STANDARD.encode(nonce),
        body: String::new(),
    };
    let key = session_key(&me.agree_priv, &peer.agree_pub, &me.id, &peer.id)?;
    let ct = Aes256Gcm::new(&key.into())
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plaintext,
                aad: aad(&e).as_bytes(),
            },
        )
        .map_err(|_| WireError::DecryptFailed)?;
    e.body = STANDARD.encode(ct);
    Ok(e)
}

/// Reads an envelope from the relay. Checks the shape only; nothing is opened yet.
pub fn parse_envelope(raw: &str) -> Result<Envelope, WireError> {
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|_| WireError::BadJson)?;
    let e: Envelope = serde_json::from_value(value).map_err(|_| WireError::BadEnvelope)?;
    if e.v != WIRE_V {
        return Err(WireError::BadEnvelope);
    }
    Ok(e)
}

/// The phone's base64 reader takes both alphabets and padding or none.
fn b64decode(s: &str) -> Result<Vec<u8>, WireError> {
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
        .map_err(|_| WireError::DecryptFailed)
}

/// Opens an envelope addressed to `me` from `peer`, giving the plaintext bytes (JSON, UTF-8).
pub fn open(me: &Me, peer: &Peer, e: &Envelope) -> Result<Vec<u8>, WireError> {
    if e.to != me.id {
        return Err(WireError::NotForMe);
    }
    if e.from != peer.id {
        return Err(WireError::WrongSender);
    }
    if e.key_id != key_id(&me.agree_pub()) {
        return Err(WireError::UnknownKey);
    }
    let key = session_key(&me.agree_priv, &peer.agree_pub, &e.from, &e.to)
        .map_err(|_| WireError::DecryptFailed)?;
    let nonce: [u8; 12] = b64decode(&e.nonce)?
        .try_into()
        .map_err(|_| WireError::DecryptFailed)?;
    let ct = b64decode(&e.body)?;
    Aes256Gcm::new(&key.into())
        .decrypt(
            &Nonce::from(nonce),
            Payload {
                msg: &ct,
                aad: aad(e).as_bytes(),
            },
        )
        .map_err(|_| WireError::DecryptFailed)
}

/// [`open`], then reads the plaintext as JSON.
pub fn open_json(me: &Me, peer: &Peer, e: &Envelope) -> Result<serde_json::Value, WireError> {
    let pt = open(me, peer, e)?;
    serde_json::from_slice(&pt).map_err(|_| WireError::BadPayload)
}

/// One part of a file the phone sends: `nonce (12) | ciphertext | tag`, AES-256-GCM with the file's
/// own key, authenticated with `"{blob_id}|{index}"` so parts cannot be swapped between files or
/// places. Same as the phone's `sealBlobPart`.
pub fn seal_blob_part(
    key: &[u8; 32],
    blob_id: &str,
    index: u32,
    plain: &[u8],
) -> Result<Vec<u8>, WireError> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| WireError::NoRandom)?;
    let aad = format!("{blob_id}|{index}");
    let ct = Aes256Gcm::new(&(*key).into())
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plain,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| WireError::BadPayload)?;
    let mut out = nonce.to_vec();
    out.extend_from_slice(&ct);
    Ok(out)
}

/// Opens one part sealed by [`seal_blob_part`] (or the phone). Any change, another file's part
/// or another place in the file fails.
pub fn open_blob_part(
    key: &[u8; 32],
    blob_id: &str,
    index: u32,
    sealed: &[u8],
) -> Result<Vec<u8>, WireError> {
    if sealed.len() < 12 + 16 {
        return Err(WireError::BadPayload);
    }
    let (nonce, ct) = sealed.split_at(12);
    let nonce: [u8; 12] = nonce.try_into().map_err(|_| WireError::BadPayload)?;
    let aad = format!("{blob_id}|{index}");
    Aes256Gcm::new(&(*key).into())
        .decrypt(
            &Nonce::from(nonce),
            Payload {
                msg: ct,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| WireError::DecryptFailed)
}
