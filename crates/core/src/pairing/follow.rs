//! Following the person to another server (architecture-identity 8.1): the phone moved, signed a
//! follow ticket for this computer and handed it to the new server; this computer finds out where
//! the person went, checks it itself, and claims the ticket with its own pairing key. The checks
//! here are pure; asking and claiming are in `service.rs`.
//!
//! What is followed: only a `identity.home` signed with the account key the person holds now, on
//! records that go on from the ones this computer kept, with no reset by email anywhere in them.
//! A reset is made by a server (anyone with the mailbox can get one), and following it would hand
//! over a device that runs things on this person's computer.

use pocketpane_crypto::identity::{is_server, verify_home, verify_identity};
use serde_json::Value;

/// Where the person went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Moved {
    /// The new server, as the person signed it (`https://…`).
    pub server: String,
    /// Their account there.
    pub account_id: String,
    /// `ps_…`.
    pub person_id: String,
    /// The records and home as the server answered (kept as this computer's from then on).
    pub identity: Value,
}

/// Why a move is not followed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotFollowed {
    /// This computer kept no records of its own: nothing to check against.
    NothingKept,
    /// The answer's records or home do not check, or are someone else's.
    Bad,
    /// A reset by email somewhere in the records.
    Reset,
    /// The records do not go on from the ones kept here (a fork: an old key, a recovery code no
    /// longer in use).
    Fork,
    /// The home is not signed with the key the person holds now.
    OldKey,
    /// Not a newer home, or the same server: not moved.
    NotMoved,
}

/// The text the pairing key signs to claim the ticket: the same as the account service's
/// `followMessage` (`services/account/src/devices/follow.ts`).
pub fn follow_message(
    server: &str,
    device_id: &str,
    account_id: &str,
    person_id: &str,
    nonce: &str,
) -> String {
    format!("pp-follow-v1\n{server}\n{device_id}\n{account_id}\n{person_id}\n{nonce}")
}

/// Whether `answer` (`GET /v1/ids/person/{id}`: `{server, identity: {records, home}}`) is a move
/// this computer follows, given `kept` (`{records, home}`, its own as last confirmed).
pub fn check_moved(kept: &Value, answer: &Value) -> Result<Moved, NotFollowed> {
    let known = kept["records"].as_array().ok_or(NotFollowed::NothingKept)?;
    let mine = verify_identity(&kept["records"]).ok_or(NotFollowed::NothingKept)?;
    let id_v = &answer["identity"];
    let id = verify_identity(&id_v["records"]).ok_or(NotFollowed::Bad)?;
    if id.person_id != mine.person_id {
        return Err(NotFollowed::Bad);
    }
    if !id.resets.is_empty() || !mine.resets.is_empty() {
        return Err(NotFollowed::Reset);
    }
    let got = id_v["records"].as_array().ok_or(NotFollowed::Bad)?;
    if got.len() < known.len() || got[..known.len()] != known[..] {
        return Err(NotFollowed::Fork);
    }
    let home = &id_v["home"];
    if !verify_home(home, &id) {
        return Err(NotFollowed::Bad);
    }
    // Signed with the key now: the last record's (as the server's `homeByCurrentKey`).
    if home["identity_seq"].as_u64() != Some(id.keys.len() as u64 - 1) {
        return Err(NotFollowed::OldKey);
    }
    let server = home["server"].as_str().unwrap_or("");
    let was = kept["home"]["server"].as_str().unwrap_or("");
    let newer =
        home["version"].as_i64().unwrap_or(0) > kept["home"]["version"].as_i64().unwrap_or(0);
    if !newer || server == was || !is_server(server) {
        return Err(NotFollowed::NotMoved);
    }
    Ok(Moved {
        server: server.to_string(),
        account_id: home["account_id"].as_str().unwrap_or("").to_string(),
        person_id: id.person_id.clone(),
        identity: serde_json::json!({ "records": id_v["records"], "home": home }),
    })
}

/// Whether `now` (`{records, home}` as my server has it) goes on from `kept` with no reset: then
/// it is kept instead (a key changed while this computer ran).
pub fn goes_on(kept: &Value, now: &Value) -> bool {
    let (Some(known), Some(got)) = (kept["records"].as_array(), now["records"].as_array()) else {
        return false;
    };
    let Some(id) = verify_identity(&now["records"]) else {
        return false;
    };
    id.resets.is_empty()
        && got.len() >= known.len()
        && got[..known.len()] == known[..]
        && verify_home(&now["home"], &id)
}

/// The address to talk to `server` at: itself, or (development only, with `http` allowed) the
/// local one a test names for it, as the account service's `PEER_DEV_HOSTS` does.
pub fn reach(server: &str, dev_hosts: &[(String, String)], allow_http: bool) -> String {
    if allow_http {
        let host = server
            .split_once("://")
            .map_or(server, |(_, r)| r)
            .trim_end_matches('/');
        if let Some((_, to)) = dev_hosts.iter().find(|(h, _)| h == host) {
            return to.clone();
        }
    }
    server.to_string()
}

/// `PEER_DEV_HOSTS`-style `host=port,host=port` (or `host=http://addr:port`): the local services
/// that stand for those hosts in a test.
pub fn parse_dev_hosts(s: &str) -> Vec<(String, String)> {
    s.split(',')
        .filter_map(|p| {
            let (h, to) = p.trim().split_once('=')?;
            let to = if to.bytes().all(|c| c.is_ascii_digit()) {
                format!("http://127.0.0.1:{to}")
            } else {
                to.to_string()
            };
            Some((h.trim().to_string(), to))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use pocketpane_crypto::identity::{create_identity, person_id_of, record_hash, sign_home};
    use pocketpane_crypto::people::{b64, sign_public};
    use serde_json::json;

    fn key() -> ([u8; 32], String) {
        let k = pocketpane_crypto::people::random32().unwrap();
        (k, b64(&sign_public(&k)))
    }
    fn signed(mut r: Value, k: &[u8; 32]) -> Value {
        let text = pocketpane_crypto::people::canonical(&r);
        r["sig"] = json!(b64(&pocketpane_crypto::people::sign_bytes(
            k,
            text.as_bytes()
        )));
        r
    }

    struct P {
        k: [u8; 32],
        records: Vec<Value>,
        person: String,
    }
    fn person() -> P {
        let (k, pubk) = key();
        let rec = create_identity(&k, &pubk, "2026-12-15T00:00:00.000Z").unwrap();
        P {
            person: person_id_of(&rec),
            records: vec![rec],
            k,
        }
    }
    fn home(p: &P, k: &[u8; 32], v: i64, server: &str, seq: usize) -> Value {
        sign_home(
            &p.person,
            v,
            server,
            "a_000000000000000000000001",
            seq,
            "2026-12-15T01:00:00.000Z",
            k,
        )
    }
    fn answer(records: &[Value], home: Value) -> Value {
        json!({ "server": home["server"], "identity": { "records": records, "home": home } })
    }

    #[test]
    fn follows_a_newer_home_signed_with_the_key_now() {
        let p = person();
        let kept = json!({ "records": p.records, "home": home(&p, &p.k, 1, "https://old.example.org", 0) });
        let m = check_moved(
            &kept,
            &answer(&p.records, home(&p, &p.k, 2, "https://new.example.org", 0)),
        )
        .unwrap();
        assert_eq!(m.server, "https://new.example.org");
        assert_eq!(m.person_id, p.person);
        assert_eq!(m.account_id, "a_000000000000000000000001");
    }

    #[test]
    fn not_moved_same_server_or_not_newer() {
        let p = person();
        let kept = json!({ "records": p.records, "home": home(&p, &p.k, 2, "https://old.example.org", 0) });
        assert_eq!(
            check_moved(
                &kept,
                &answer(&p.records, home(&p, &p.k, 2, "https://new.example.org", 0))
            ),
            Err(NotFollowed::NotMoved)
        );
        assert_eq!(
            check_moved(
                &kept,
                &answer(&p.records, home(&p, &p.k, 3, "https://old.example.org", 0))
            ),
            Err(NotFollowed::NotMoved)
        );
        // Nothing kept: nothing to go by
        assert_eq!(
            check_moved(
                &json!({}),
                &answer(&p.records, home(&p, &p.k, 3, "https://new.example.org", 0))
            ),
            Err(NotFollowed::NothingKept)
        );
    }

    #[test]
    fn a_reset_by_email_is_never_followed() {
        let p = person();
        let kept = json!({ "records": p.records, "home": home(&p, &p.k, 1, "https://old.example.org", 0) });
        let (srv, srv_pub) = key();
        let (nk, nk_pub) = key();
        let reset = signed(
            json!({ "type": "identity.reset", "schema": 1, "person_id": p.person, "seq": 1, "prev": record_hash(&p.records[0]), "by": "server",
                    "account_sign_pub": nk_pub, "server": "https://evil.example.net", "server_sign_pub": srv_pub, "created_at": "2026-12-15T02:00:00.000Z" }),
            &srv,
        );
        let recs = vec![p.records[0].clone(), reset];
        assert!(verify_identity(&json!(recs)).is_some());
        assert_eq!(
            check_moved(
                &kept,
                &answer(&recs, home(&p, &nk, 2, "https://evil.example.net", 1))
            ),
            Err(NotFollowed::Reset)
        );
    }

    #[test]
    fn an_old_key_or_a_fork_or_someone_else_is_not_followed() {
        let p = person();
        let kept = json!({ "records": p.records, "home": home(&p, &p.k, 1, "https://old.example.org", 0) });
        // Rotated to a new key: a home signed with the old one is not followed
        let (nk, nk_pub) = key();
        let rot = signed(
            json!({ "type": "identity.rotate", "schema": 1, "person_id": p.person, "seq": 1, "prev": record_hash(&p.records[0]), "by": "account",
                    "account_sign_pub": nk_pub, "created_at": "2026-12-15T02:00:00.000Z" }),
            &p.k,
        );
        let recs = vec![p.records[0].clone(), rot];
        assert_eq!(
            check_moved(
                &kept,
                &answer(&recs, home(&p, &p.k, 2, "https://evil.example.net", 0))
            ),
            Err(NotFollowed::OldKey)
        );
        // …and one with the new key is
        assert!(
            check_moved(
                &kept,
                &answer(&recs, home(&p, &nk, 2, "https://new.example.org", 1))
            )
            .is_ok()
        );
        // Kept two records; the answer forks after the first
        let kept2 =
            json!({ "records": recs, "home": home(&p, &nk, 2, "https://new.example.org", 1) });
        let (ek, ek_pub) = key();
        let fork = signed(
            json!({ "type": "identity.rotate", "schema": 1, "person_id": p.person, "seq": 1, "prev": record_hash(&p.records[0]), "by": "account",
                    "account_sign_pub": ek_pub, "created_at": "2026-12-15T03:00:00.000Z" }),
            &p.k,
        );
        let forked = vec![p.records[0].clone(), fork];
        assert_eq!(
            check_moved(
                &kept2,
                &answer(&forked, home(&p, &ek, 3, "https://evil.example.net", 1))
            ),
            Err(NotFollowed::Fork)
        );
        // Someone else's records altogether
        let q = person();
        assert_eq!(
            check_moved(
                &kept,
                &answer(&q.records, home(&q, &q.k, 2, "https://evil.example.net", 0))
            ),
            Err(NotFollowed::Bad)
        );
        // A home not signed by them
        let (xk, _) = key();
        assert_eq!(
            check_moved(
                &kept,
                &answer(&p.records, home(&p, &xk, 2, "https://evil.example.net", 0))
            ),
            Err(NotFollowed::Bad)
        );
    }

    #[test]
    fn kept_records_only_go_on_without_a_reset_or_fork() {
        let p = person();
        let kept = json!({ "records": p.records, "home": home(&p, &p.k, 1, "https://old.example.org", 0) });
        let (nk, nk_pub) = key();
        let rot = signed(
            json!({ "type": "identity.rotate", "schema": 1, "person_id": p.person, "seq": 1, "prev": record_hash(&p.records[0]), "by": "account",
                    "account_sign_pub": nk_pub, "created_at": "2026-12-15T02:00:00.000Z" }),
            &p.k,
        );
        let recs = vec![p.records[0].clone(), rot];
        assert!(goes_on(
            &kept,
            &json!({ "records": recs, "home": home(&p, &nk, 2, "https://old.example.org", 1) })
        ));
        let (srv, srv_pub) = key();
        let reset = signed(
            json!({ "type": "identity.reset", "schema": 1, "person_id": p.person, "seq": 1, "prev": record_hash(&p.records[0]), "by": "server",
                    "account_sign_pub": nk_pub, "server": "https://old.example.org", "server_sign_pub": srv_pub, "created_at": "2026-12-15T02:00:00.000Z" }),
            &srv,
        );
        assert!(!goes_on(
            &kept,
            &json!({ "records": [p.records[0].clone(), reset], "home": home(&p, &nk, 2, "https://old.example.org", 1) })
        ));
        let q = person();
        assert!(!goes_on(
            &kept,
            &json!({ "records": q.records, "home": home(&q, &q.k, 1, "https://old.example.org", 0) })
        ));
    }

    #[test]
    fn dev_hosts_only_with_http_allowed() {
        let h = parse_dev_hosts("srv-a.move.test=8090, srv-b.move.test=http://127.0.0.1:8100");
        assert_eq!(
            reach("https://srv-a.move.test", &h, true),
            "http://127.0.0.1:8090"
        );
        assert_eq!(
            reach("https://srv-b.move.test", &h, true),
            "http://127.0.0.1:8100"
        );
        assert_eq!(
            reach("https://srv-a.move.test", &h, false),
            "https://srv-a.move.test"
        );
        assert_eq!(
            reach("https://other.example.org", &h, true),
            "https://other.example.org"
        );
    }

    #[test]
    fn the_message_is_the_services() {
        assert_eq!(
            follow_message("https://b", "d_1", "a_1", "ps_1", "n"),
            "pp-follow-v1\nhttps://b\nd_1\na_1\nps_1\nn"
        );
    }
}
