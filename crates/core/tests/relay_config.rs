//! C5: the relay address and message expiry.

use pocketpane_core::relay::{Address, expiry_secs};

#[test]
fn r1_addresses() {
    assert_eq!(
        Address::parse("mqtt://127.0.0.1:18751"),
        Ok(Address::Tcp {
            host: "127.0.0.1".into(),
            port: 18751
        })
    );
    assert_eq!(
        Address::parse("mqtt://relay.example.com"),
        Ok(Address::Tcp {
            host: "relay.example.com".into(),
            port: 1883
        })
    );
    assert_eq!(
        Address::parse("ws://127.0.0.1:18752/mqtt"),
        Ok(Address::Ws {
            url: "ws://127.0.0.1:18752/mqtt".into(),
            tls: false
        })
    );
    assert_eq!(
        Address::parse("wss://relay.example.com/mqtt"),
        Ok(Address::Ws {
            url: "wss://relay.example.com:443/mqtt".into(),
            tls: true
        })
    );
    assert!(Address::parse("http://x").is_err());
    assert!(Address::parse("mqtt://:1").is_err());
    assert!(Address::parse("mqtt://h:notaport").is_err());
}

#[test]
fn r2_expiry_rounds_up_and_never_zero() {
    // MQTT counts whole seconds; 0 would mean "never expires".
    assert_eq!(expiry_secs(1000, 1000), 1);
    assert_eq!(expiry_secs(1000, 1001), 1);
    assert_eq!(expiry_secs(1000, 3_601_000), 3600);
    assert_eq!(expiry_secs(1000, 3_601_001), 3601);
    assert_eq!(
        expiry_secs(5000, 1000),
        1,
        "already past: the shortest, not forever"
    );
}

/// B3 (backend report, BE-22): the MQTT session lives 7 days like the broker's queue, so messages
/// queued while the computer is away more than an hour are not lost.
#[test]
fn r3_session_lives_seven_days() {
    assert_eq!(pocketpane_core::relay::SESSION_EXPIRY_S, 7 * 24 * 3600);
}
