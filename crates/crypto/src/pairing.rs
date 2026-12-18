//! Pairing v3's keys and numbers: Ed25519 device signatures, the phone's lock value and the 6-digit
//! check code. Keys are base64 of the 32 raw bytes, as the phone and the account service write
//! them.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
/// The texts that get signed, from the protocol crate, beside the signing.
pub use pocketpane_protocol::pairing::{action_message, challenge_message, pc_allow_message};
use pocketpane_protocol::pairing::{commit_input, safety_input};
use sha2::{Digest, Sha256};

use crate::WireError;

/// A new random Ed25519 private key.
pub fn new_sign_key() -> Result<[u8; 32], WireError> {
    let mut k = [0u8; 32];
    getrandom::fill(&mut k).map_err(|_| WireError::NoRandom)?;
    Ok(k)
}

/// The public key, base64.
pub fn sign_public(key: &[u8; 32]) -> String {
    STANDARD.encode(SigningKey::from_bytes(key).verifying_key().as_bytes())
}

/// Signs `message` (UTF-8), base64.
pub fn sign(key: &[u8; 32], message: &str) -> String {
    STANDARD.encode(
        SigningKey::from_bytes(key)
            .sign(message.as_bytes())
            .to_bytes(),
    )
}

/// Checks a signature. Anything malformed is simply not valid.
pub fn verify(pub_b64: &str, message: &str, sig_b64: &str) -> bool {
    let Ok(pk) = STANDARD.decode(pub_b64) else {
        return false;
    };
    let Ok(pk): Result<[u8; 32], _> = pk.try_into() else {
        return false;
    };
    let Ok(vk) = VerifyingKey::from_bytes(&pk) else {
        return false;
    };
    let Ok(sig) = STANDARD.decode(sig_b64) else {
        return false;
    };
    let Ok(sig): Result<[u8; 64], _> = sig.try_into() else {
        return false;
    };
    vk.verify(message.as_bytes(), &Signature::from_bytes(&sig))
        .is_ok()
}

/// A check nonce: 16 random bytes, base64.
pub fn new_nonce() -> Result<String, WireError> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|_| WireError::NoRandom)?;
    Ok(STANDARD.encode(b))
}

/// The phone's lock value: SHA-256 of `pp-commit-v1…`, base64. The computer only checks it.
pub fn phone_commit(
    request_id: &str,
    phone_sign_pub: &str,
    phone_agree_pub: &str,
    phone_nonce: &str,
) -> String {
    STANDARD.encode(Sha256::digest(
        commit_input(request_id, phone_sign_pub, phone_agree_pub, phone_nonce).as_bytes(),
    ))
}

/// Recomputes the lock value from the request's keys and the nonce the phone showed, and compares.
/// A nonce that is not 16 bytes, or no commit, is no match.
pub fn commit_matches(
    request_id: &str,
    phone_sign_pub: &str,
    phone_agree_pub: &str,
    phone_nonce: &str,
    commit: Option<&str>,
) -> bool {
    let Some(commit) = commit else { return false };
    if STANDARD.decode(phone_nonce).map(|n| n.len()) != Ok(16) {
        return false;
    }
    let want = phone_commit(request_id, phone_sign_pub, phone_agree_pub, phone_nonce);
    // Both are public values; the comparison need not be constant-time, but it costs nothing.
    want.len() == commit.len()
        && want
            .bytes()
            .zip(commit.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

/// What the check digits are made of.
pub struct SafetyInput<'a> {
    /// The access request.
    pub request_id: &'a str,
    /// The phone's signing key.
    pub phone_sign_pub: &'a str,
    /// The phone's agreement key.
    pub phone_agree_pub: &'a str,
    /// The computer's signing key.
    pub pc_sign_pub: &'a str,
    /// The computer's agreement key.
    pub pc_agree_pub: &'a str,
    /// The phone's nonce.
    pub phone_nonce: &'a str,
    /// The computer's nonce.
    pub pc_nonce: &'a str,
}

/// The 6-digit check code, shown as "123 456": the first 4 bytes of SHA-256(`pp-safety-v3…`) as
/// a big-endian unsigned number, modulo 1 000 000, zero-padded.
pub fn safety_code(k: &SafetyInput) -> String {
    let h = Sha256::digest(
        safety_input([
            k.request_id,
            k.phone_sign_pub,
            k.phone_agree_pub,
            k.pc_sign_pub,
            k.pc_agree_pub,
            k.phone_nonce,
            k.pc_nonce,
        ])
        .as_bytes(),
    );
    let n = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) % 1_000_000;
    let d = format!("{n:06}");
    format!("{} {}", &d[..3], &d[3..])
}
