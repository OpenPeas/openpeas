//! Seals one message from the vectors' PC to the vectors' phone with a fresh nonce and id,
//! and prints the envelope, so the phone's own code can be shown to open what the desktop seals:
//! `cargo run -p pocketpane-crypto --example seal_for_phone`, then open it with `wire.ts`.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pocketpane_crypto::*;

fn main() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/protocol/vectors/envelope-v1.json"
    );
    let v: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let key = |d: &str, k: &str| -> [u8; 32] {
        STANDARD
            .decode(v[d][k].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap()
    };
    let me = Me {
        id: v["pc"]["id"].as_str().unwrap().into(),
        agree_priv: key("pc", "agree_priv"),
    };
    let phone = Peer {
        id: v["phone"]["id"].as_str().unwrap().into(),
        agree_pub: key("phone", "agree_pub"),
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let body = serde_json::json!({ "type": "pc.heartbeat", "schema": 1, "device_id": me.id, "created_at": "2026-11-10T00:00:00.000Z", "note": "sealed by Rust" });
    let head = Head {
        msg_id: new_msg_id().unwrap(),
        sent_at: now,
        expires_at: now + 30_000,
    };
    println!(
        "{}",
        serde_json::to_string(&seal(&me, &phone, head, body.to_string().as_bytes()).unwrap())
            .unwrap()
    );
}
