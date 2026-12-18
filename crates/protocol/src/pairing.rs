//! Pairing v3: what is signed, and the QR payload. Byte for byte as the phone
//! (`apps/mobile/src/pairing/identity.ts`, `payload.ts`); both are tested against
//! docs/protocol/vectors/pairing-v3.json.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};

/// A device-signed request. The path without its query; the method in capitals.
pub fn action_message(device_id: &str, nonce: &str, method: &str, path: &str) -> String {
    let path = path.split('?').next().unwrap_or("");
    format!(
        "pp-action-v1\n{device_id}\n{nonce}\n{} {path}",
        method.to_uppercase()
    )
}

/// Exchanging a challenge for relay credentials.
pub fn challenge_message(device_id: &str, nonce: &str) -> String {
    format!("pp-challenge-v1\n{device_id}\n{nonce}")
}

/// The computer lets a phone use it; the phone checks it with the computer's key.
pub fn pc_allow_message(
    request_id: &str,
    pc_id: &str,
    phone_id: &str,
    phone_sign_pub: &str,
    phone_agree_pub: &str,
) -> String {
    format!("pp-pcallow-v1\n{request_id}\n{pc_id}\n{phone_id}\n{phone_sign_pub}\n{phone_agree_pub}")
}

/// What the lock value hashes.
pub fn commit_input(
    request_id: &str,
    phone_sign_pub: &str,
    phone_agree_pub: &str,
    phone_nonce: &str,
) -> String {
    format!("pp-commit-v1\n{request_id}\n{phone_sign_pub}\n{phone_agree_pub}\n{phone_nonce}")
}

/// What the check digits hash.
pub fn safety_input(fields: [&str; 7]) -> String {
    format!("pp-safety-v3\n{}", fields.join("\n"))
}

/// The QR payload's prefix: `cs1:` from 2026-11-16 (the product name), the same
/// content as before.
pub const PREFIX: &str = "cs1:";
/// The earlier prefix, still read for one version.
pub const OLD_PREFIX: &str = "pp1:";
/// The QR's link: the phone's own camera opens the app with it (universal / app link), and
/// without the app it lands on the website.
///
/// Still the old site on purpose: every phone released up to iPhone 1.2.0 reads only
/// `couchship.com/pair#…` and would call an `openpeas.com` link 「not an OpenPeas code」. The
/// website moved to openpeas.com on 2026-12-16 and couchship.com/pair forwards there, so a camera
/// without the app still lands on the new site. Switch this to `https://openpeas.com/pair#` once
/// the phone version that reads both (apps/mobile/src/pairing/payload.ts) is in the stores.
pub const LINK: &str = "https://couchship.com/pair#";

/// The link the QR shows for a payload.
pub fn pair_link(payload: &str) -> String {
    format!("{LINK}{payload}")
}

/// What the computer's code carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Payload {
    /// The account service, `https://`.
    pub server: String,
    /// The code's id.
    pub offer_id: String,
    /// The computer's device id.
    pub pc_id: String,
    /// The computer's name, for display.
    pub name: String,
    /// The computer's signing key, base64.
    pub sign_pub: String,
    /// The computer's agreement key, base64.
    pub agree_pub: String,
    /// Expiry, Unix seconds.
    pub expires_at: u64,
}

/// The JSON in its fixed order: v, s, o, d, n, sk, ak, e.
#[derive(Serialize, Deserialize)]
struct Wire {
    v: u32,
    s: String,
    o: String,
    d: String,
    n: String,
    sk: String,
    ak: String,
    e: u64,
}

/// `cs1:` + base64url(JSON), no padding.
pub fn encode_payload(p: &Payload) -> String {
    let w = Wire {
        v: 1,
        s: p.server.clone(),
        o: p.offer_id.clone(),
        d: p.pc_id.clone(),
        n: p.name.clone(),
        sk: p.sign_pub.clone(),
        ak: p.agree_pub.clone(),
        e: p.expires_at,
    };
    format!(
        "{PREFIX}{}",
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(&w).expect("serializes"))
    )
}

/// Reads a payload; for tests and the dev tools (the phone is the one that reads codes).
pub fn decode_payload(text: &str) -> Result<Payload, &'static str> {
    let text = text.strip_prefix(LINK).unwrap_or(text);
    let rest = text
        .strip_prefix(PREFIX)
        .or_else(|| text.strip_prefix(OLD_PREFIX))
        .ok_or("prefix")?;
    let bytes = URL_SAFE_NO_PAD
        .decode(rest.trim_end_matches('='))
        .map_err(|_| "encoding")?;
    let w: Wire = serde_json::from_slice(&bytes).map_err(|_| "json")?;
    if w.v != 1 {
        return Err("version");
    }
    Ok(Payload {
        server: w.s,
        offer_id: w.o,
        pc_id: w.d,
        name: w.n,
        sign_pub: w.sk,
        agree_pub: w.ak,
        expires_at: w.e,
    })
}
