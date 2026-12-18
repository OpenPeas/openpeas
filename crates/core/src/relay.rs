//! The connection to the relay (Mosquitto): MQTT 5, a persistent session, the topics
//! (`pp/v1/d/{to}/from/{from}/ctl`, today's batch on `…/daily`).
//!
//! What the field taught (architecture.md):
//! - Subscribe before anything is sent, and again whenever the relay no longer has our session:
//!   what arrives with nobody subscribed is not kept.
//! - Delivery rests on our own acks and outbox, not on the library: while disconnected nothing is
//!   handed to the library, and on reconnecting everything not acked goes out at once
//!   ([`crate::engine::Engine::reconnected`]), instead of waiting for the next step of the back-off.
//! - Every message carries its expiry as MQTT's message expiry, so the relay drops what is stale.

use crate::plugins::Core;
use pocketpane_ledger::Ms;
use rumqttc::v5::mqttbytes::QoS;
use rumqttc::v5::mqttbytes::v5::{Packet, PublishProperties};
use rumqttc::v5::{AsyncClient, Event, MqttOptions};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::mpsc::UnboundedReceiver;

/// Where the relay is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Address {
    /// `mqtt://host[:port]`, plain MQTT (local tests).
    Tcp {
        /// Host.
        host: String,
        /// Port, 1883 by default.
        port: u16,
    },
    /// `ws://` or `wss://`: MQTT over WebSocket, the way the server is reached.
    Ws {
        /// The whole URL, with the port written out.
        url: String,
        /// `wss`.
        tls: bool,
    },
}

impl Address {
    /// Reads `mqtt://`, `ws://` or `wss://` addresses.
    pub fn parse(s: &str) -> Result<Address, String> {
        let (scheme, rest) = s.split_once("://").ok_or("no scheme")?;
        let (hostport, path) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, ""),
        };
        let (host, port) = match hostport.rsplit_once(':') {
            Some((h, p)) => (h, Some(p.parse::<u16>().map_err(|_| "bad port")?)),
            None => (hostport, None),
        };
        if host.is_empty() {
            return Err("no host".into());
        }
        match scheme {
            "mqtt" => Ok(Address::Tcp {
                host: host.into(),
                port: port.unwrap_or(1883),
            }),
            "ws" | "wss" => {
                let tls = scheme == "wss";
                let port = port.unwrap_or(if tls { 443 } else { 80 });
                Ok(Address::Ws {
                    url: format!("{scheme}://{host}:{port}{path}"),
                    tls,
                })
            }
            other => Err(format!("unknown scheme {other}")),
        }
    }
}

/// MQTT's message expiry for something valid until `expires_at`: whole seconds, rounded up,
/// at least 1 (0 would mean it never expires).
pub fn expiry_secs(now: Ms, expires_at: Ms) -> u32 {
    let ms = expires_at.saturating_sub(now);
    (ms.div_ceil(1000)).clamp(1, u32::MAX as u64) as u32
}

/// How to reach the relay.
#[derive(Debug, Clone)]
pub struct RelayConfig {
    /// Where.
    pub address: Address,
    /// The broker user (this computer's).
    pub username: String,
    /// Its password.
    pub password: String,
    /// MQTT keep-alive, seconds (also how soon a silent drop is noticed).
    pub keep_alive_s: u64,
}

/// Keeps the connection up and moves messages both ways, until the process ends.
pub async fn run(
    core: Arc<Core>,
    cfg: RelayConfig,
    out: UnboundedReceiver<crate::engine::Publish>,
) {
    let (_keep, settings) = tokio::sync::watch::channel(cfg);
    run_with(core, settings, out, None).await
}

/// How long the broker keeps this computer's session and queued messages while it is away: 7
/// days, as the broker's own limit (backend BE-22). An hour lost what the phones sent overnight.
pub const SESSION_EXPIRY_S: u32 = 7 * 24 * 3600;

fn options(me: &str, cfg: &RelayConfig) -> MqttOptions {
    let mut opts = match &cfg.address {
        Address::Tcp { host, port } => MqttOptions::new(format!("pc-{me}"), host.clone(), *port),
        Address::Ws { url, tls } => {
            let mut o = MqttOptions::new(format!("pc-{me}"), url.clone(), 0);
            o.set_transport(if *tls {
                rumqttc::Transport::wss_with_default_config()
            } else {
                rumqttc::Transport::ws()
            });
            o
        }
    };
    opts.set_clean_start(false)
        .set_session_expiry_interval(Some(SESSION_EXPIRY_S))
        .set_credentials(cfg.username.clone(), cfg.password.clone())
        .set_keep_alive(Duration::from_secs(cfg.keep_alive_s.max(5)));
    opts
}

/// [`run`] with settings that may change (new credentials before the old expire, C9): each change
/// drops the connection and makes a new one; the outgoing queue and the session carry on. `kick`
/// is told when the connection drops or is refused, so the credentials are asked for again.
pub async fn run_with(
    core: Arc<Core>,
    mut settings: tokio::sync::watch::Receiver<RelayConfig>,
    mut out: UnboundedReceiver<crate::engine::Publish>,
    kick: Option<Arc<tokio::sync::Notify>>,
) {
    let me = core.read(|e| e.device().to_string());
    let inbox = format!("pp/v1/d/{me}/#");
    let connected = Arc::new(AtomicBool::new(false));
    let current: Arc<std::sync::Mutex<Option<AsyncClient>>> = Arc::new(std::sync::Mutex::new(None));

    // Sending: only while connected. A separate task, so the event loop below is never
    // interrupted: dropping `poll()` mid-connect throws the connection attempt away, and on a slow
    // line with steady traffic the core then never got connected (C5 scenario 4, broker log).
    {
        let (core, current, connected) = (core.clone(), current.clone(), connected.clone());
        tokio::spawn(async move {
            while let Some(first) = out.recv().await {
                // What waits on the line now, what a phone waits on (acks, results) first, the rest
                // in order. Ledger patches keep their order.
                let mut batch = vec![first];
                while let Ok(p) = out.try_recv() {
                    batch.push(p);
                }
                batch.sort_by_key(|p| !p.urgent);
                for p in batch {
                    if p.urgent {
                        let waited = core.now().saturating_sub(p.made_at);
                        if waited >= 1_000 {
                            eprintln!("relay: an answer to a phone waited {waited} ms to go out");
                        }
                    }
                    if !connected.load(Ordering::SeqCst) {
                        // Not handed to the library: what needs an ack is in the outbox and goes out on reconnecting.
                        continue;
                    }
                    if p.payload.len() > crate::engine::MAX_PAYLOAD {
                        // Over the broker's packet limit the library drops the whole connection
                        // (2026-12-03); the engine never makes one, this keeps it that way.
                        eprintln!(
                            "relay: not sent, {} bytes is over the limit",
                            p.payload.len()
                        );
                        continue;
                    }
                    let Some(client) = current.lock().unwrap_or_else(|e| e.into_inner()).clone()
                    else {
                        continue;
                    };
                    let props = PublishProperties {
                        message_expiry_interval: Some(expiry_secs(core.now(), p.expires_at)),
                        ..PublishProperties::default()
                    };
                    // Today's batch is retained: the broker keeps the topic's latest for a phone
                    // that comes later. Refused (the library's queue is full): what needs an ack
                    // goes again by its own timer; said here, it used to be lost without a word.
                    if let Err(e) = client.try_publish_with_properties(
                        p.topic,
                        QoS::AtLeastOnce,
                        p.retain,
                        p.payload,
                        props,
                    ) {
                        eprintln!("relay: not handed over ({e})");
                    }
                }
            }
        });
    }

    // When it last connected, and how many times in a row it was dropped within a minute and a half of
    // that: another copy of this computer with the same identity (a copied machine or data folder)
    // takes the line each time it renews its credentials (12-06: every minute for hours, each one
    // renewing kicked the other). Kept across the reconnects new credentials cause (2026-12-07: each
    // drop renewed them, the count started over every time and the warning never came).
    let mut up_since: Option<std::time::Instant> = None;
    let mut quick_drops = 0u32;
    loop {
        let cfg = settings.borrow_and_update().clone();
        let (client, mut events) = AsyncClient::new(options(&me, &cfg), 256);
        // Subscribed before the first connect: queued now, sent as soon as the connection is up.
        let _ = client.try_subscribe(inbox.clone(), QoS::AtLeastOnce);
        *current.lock().unwrap_or_else(|e| e.into_inner()) = Some(client.clone());
        let mut backoff = Duration::from_millis(500);
        // The last failed attempt's reason, logged once until it changes (2026-12-03: refused for
        // minutes with nothing in the log to say why).
        let mut last_failure = String::new();
        loop {
            // A change of settings is rare (credentials, about daily): breaking off a poll then is
            // fine, the connection is being replaced anyway.
            let ev = tokio::select! {
                ev = events.poll() => ev,
                changed = settings.changed() => {
                    if changed.is_err() {
                        // Nobody can change the settings any more: keep this connection for good.
                        std::future::pending::<()>().await;
                    }
                    break;
                }
            };
            match ev {
                Ok(Event::Incoming(Packet::ConnAck(ack))) => {
                    connected.store(true, Ordering::SeqCst);
                    up_since = Some(std::time::Instant::now());
                    backoff = Duration::from_millis(500);
                    last_failure.clear();
                    eprintln!(
                        "relay: connected (session {})",
                        if ack.session_present { "kept" } else { "new" }
                    );
                    if !ack.session_present {
                        let _ = client.try_subscribe(inbox.clone(), QoS::AtLeastOnce);
                    } else {
                        // Still subscribed from before: the doorbell is heard already (else at the
                        // SubAck below).
                        crate::people::relay_up();
                    }
                    let now = core.now();
                    core.set_relay(true);
                    let _ = core.step(|e| e.reconnected(now));
                }
                Ok(Event::Incoming(Packet::Publish(p))) => {
                    // The contacts' doorbell (crate::people): not a sync message.
                    if std::str::from_utf8(&p.topic).is_ok_and(crate::people::is_doorbell) {
                        if let Ok(raw) = std::str::from_utf8(&p.payload) {
                            crate::people::ring(raw);
                        }
                    } else if let Ok(raw) = std::str::from_utf8(&p.payload) {
                        let now = core.now();
                        let _ = core.step(|e| e.receive(raw, now));
                    }
                }
                // Subscribed: from now on the doorbell is heard. What rang before is read now.
                Ok(Event::Incoming(Packet::SubAck(_))) => {
                    crate::people::relay_up();
                }
                // The broker said why before closing (MQTT 5): taken over, not authorized, …
                Ok(Event::Incoming(Packet::Disconnect(d))) => {
                    eprintln!("relay: the broker disconnects us ({:?})", d.reason_code);
                }
                Ok(_) => {}
                Err(e) => {
                    let dropped = connected.swap(false, Ordering::SeqCst);
                    if dropped {
                        eprintln!("relay: disconnected ({e})");
                        core.set_relay(false);
                        let quick = up_since
                            .take()
                            .is_some_and(|t| t.elapsed() < Duration::from_secs(90));
                        quick_drops = if quick { quick_drops + 1 } else { 0 };
                        if quick_drops == 3 || (quick_drops > 3 && quick_drops.is_multiple_of(30)) {
                            eprintln!(
                                "relay: dropped {quick_drops} times in a row within a minute and a half of connecting: \
                                 another copy of this computer (a copied machine or data folder) may be using its identity"
                            );
                        }
                    } else {
                        let why = e.to_string();
                        if why != last_failure {
                            eprintln!("relay: could not connect ({why})");
                            last_failure = why;
                        }
                    }
                    // Refused: maybe the credentials no longer work (the device or its account
                    // disabled, APDB1). Whoever renews them asks the service now. Not on a mere drop
                    // (2026-12-07): renewing sets a new password on the broker, which disconnects the
                    // live connection, which was a drop again — the computer kicked itself off every
                    // minute for hours (12-06, 12-07), and the phones heard late or not at all. A
                    // disabled account still shows: its next connect is refused.
                    if matches!(e, rumqttc::v5::ConnectionError::ConnectionRefused(_))
                        && let Some(k) = &kick
                    {
                        k.notify_one();
                    }
                    tokio::time::sleep(backoff).await;
                    // Short and capped low: a bad line may drop again mid-handshake. MQTT.js kept 1 s.
                    backoff = (backoff * 2).min(Duration::from_secs(4));
                }
            }
        }
        connected.store(false, Ordering::SeqCst);
        let _ = client.try_disconnect();
        eprintln!("relay: new settings, reconnecting");
    }
}

/// How long the relay must stay down before the Mac says so ("Cannot reach the server"): a quick
/// reconnect is not news (2026-12-03: the banner flashed on every reconnect).
pub const SHOW_DOWN_AFTER_MS: Ms = 10_000;
/// How long the relay must stay up before the banner goes, and before a drop counts as a new one.
pub const STEADY_UP_MS: Ms = 5_000;

/// The relay's state as the Mac shows it: a drop shows only after [`SHOW_DOWN_AFTER_MS`], goes
/// only after [`STEADY_UP_MS`] up, and a connection that drops again within that keeps the time
/// the trouble began (the banner's "... since" does not jump).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Link {
    up: bool,
    /// When it last came up.
    up_at: Ms,
    /// When the trouble began (kept across reconnects shorter than [`STEADY_UP_MS`]).
    down_since: Ms,
    /// The banner was showing when it last came up: it stays until the connection is steady.
    shown_at_up: bool,
}

impl Link {
    /// Not connected yet, since `now` (the core starting).
    pub fn new(now: Ms) -> Link {
        Link {
            up: false,
            up_at: 0,
            down_since: now,
            shown_at_up: false,
        }
    }

    /// Connected (`true`) or dropped.
    pub fn set(&mut self, up: bool, now: Ms) {
        if up == self.up {
            return;
        }
        if up {
            self.shown_at_up = self.down_shown(now);
            self.up = true;
            self.up_at = now;
        } else {
            if now.saturating_sub(self.up_at) >= STEADY_UP_MS {
                self.down_since = now;
            }
            self.up = false;
        }
    }

    /// Whether the Mac says "Cannot reach the server" now.
    pub fn down_shown(&self, now: Ms) -> bool {
        if self.up {
            self.shown_at_up && now.saturating_sub(self.up_at) < STEADY_UP_MS
        } else {
            now.saturating_sub(self.down_since) >= SHOW_DOWN_AFTER_MS
        }
    }

    /// What the Mac UI gets: connected or not, and since when.
    pub fn shown(&self, now: Ms) -> (bool, Ms) {
        if self.down_shown(now) {
            (false, self.down_since)
        } else if self.up {
            (true, self.up_at)
        } else {
            // Down too briefly to say: still shown as up, since it last came up.
            (true, self.up_at)
        }
    }
}

#[cfg(test)]
mod link_tests {
    use super::*;

    #[test]
    fn a_short_drop_is_not_shown() {
        let mut l = Link::new(0);
        l.set(true, 1_000);
        l.set(false, 60_000);
        assert!(!l.down_shown(60_000 + SHOW_DOWN_AFTER_MS - 1));
        l.set(true, 65_000);
        assert!(!l.down_shown(65_000));
        assert_eq!(l.shown(66_000), (true, 65_000));
    }

    #[test]
    fn a_long_drop_is_shown_from_when_it_began() {
        let mut l = Link::new(0);
        l.set(true, 1_000);
        l.set(false, 60_000);
        assert_eq!(l.shown(70_000), (false, 60_000));
    }

    #[test]
    fn flapping_keeps_the_banner_and_its_time() {
        // 2026-12-03: connected, dropped a second later, again and again (an oversized message).
        let mut l = Link::new(0);
        l.set(true, 1_000);
        l.set(false, 60_000);
        let mut t = 75_000;
        for _ in 0..20 {
            assert_eq!(l.shown(t), (false, 60_000), "down at {t}");
            l.set(true, t);
            assert_eq!(l.shown(t + 500), (false, 60_000), "up briefly at {t}");
            l.set(false, t + 1_000);
            t += 3_000;
        }
    }

    #[test]
    fn steady_again_hides_it_and_a_later_drop_is_new() {
        let mut l = Link::new(0);
        l.set(true, 1_000);
        l.set(false, 60_000);
        l.set(true, 80_000);
        assert!(l.down_shown(80_000 + STEADY_UP_MS - 1));
        assert_eq!(l.shown(80_000 + STEADY_UP_MS), (true, 80_000));
        l.set(false, 200_000);
        assert_eq!(l.shown(200_000 + SHOW_DOWN_AFTER_MS), (false, 200_000));
    }

    #[test]
    fn never_connected_shows_after_the_wait_from_start() {
        let l = Link::new(5_000);
        assert!(!l.down_shown(5_000 + SHOW_DOWN_AFTER_MS - 1));
        assert_eq!(l.shown(5_000 + SHOW_DOWN_AFTER_MS), (false, 5_000));
    }
}
