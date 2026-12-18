//! What I keep about a contact on my own devices (`self.contact.meta`, protocol-people 6): my note for
//! them, the tier I picked, the fingerprints read off their screen, how their matters' tasks run. A message changes only the
//! columns it carries; one it lacks is as it was (a new phone that does not know my tier yet must not
//! wipe it by changing the note). `null` (an empty list for the fingerprints) clears a column. Each
//! column keeps when it was changed (`at`, the server's time), so that what a history brings never
//! covers something newer. The phone has the same rule (`apps/mobile/src/people/contactMeta.ts`).

use super::db::PeopleDb;
use pocketpane_crypto::people::hex;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

/// The message's type, and the head of its ledger key.
pub const TYPE: &str = "self.contact.meta";
const FIELDS: [&str; 4] = ["remark", "tier", "scanned_fpr", "take_mode"];

/// How the tasks of what a person entrusts to me run (`take_mode`):
/// `auto` (CouchShip's routine auto: routine runs, what is dangerous asks me), `edits` edit files without asking
/// (Claude Code's `acceptEdits`, deleting still asks), `ask` ask at every step (Claude Code's `default`). Picked
/// once when I first accept something of theirs, changed on their profile.
pub const TAKE_MODES: [&str; 3] = ["auto", "edits", "ask"];

/// The mode I picked for a person's matters; never picked (or one this version does not know): none.
pub fn take_mode(db: &PeopleDb, peer: &str) -> Option<String> {
    db.self_meta(&key(peer))
        .and_then(|m| m["take_mode"].as_str().map(String::from))
        .filter(|m| TAKE_MODES.contains(&m.as_str()))
}

fn key(peer: &str) -> String {
    format!("{TYPE}|{peer}")
}

/// Takes a message into what is kept. `at`: when the server took it. `history`: brought for a new
/// device, not just said: a column that is here already and not older stays. Whether anything
/// changed.
pub fn take(db: &PeopleDb, plain: &Value, at: i64, history: bool) -> Result<bool, String> {
    let Some(peer) = plain["peer"].as_str().filter(|p| !p.is_empty()) else {
        return Ok(false);
    };
    let mut cur = match db.self_meta(&key(peer)) {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    let mut when = match cur.get("at") {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };
    let mut changed = false;
    for f in FIELDS {
        let Some(v) = plain.get(f) else { continue };
        let fits = v.is_null()
            || match f {
                "scanned_fpr" => v.is_array(),
                "take_mode" => v.as_str().is_some_and(|m| TAKE_MODES.contains(&m)),
                _ => v.is_string(),
            };
        if !fits {
            continue;
        }
        let t = if history {
            plain["at"][f].as_i64().unwrap_or(at).min(at)
        } else {
            at
        };
        if history
            && cur.contains_key(f)
            && when.get(f).and_then(Value::as_i64).is_none_or(|h| h >= t)
        {
            continue;
        }
        changed |= cur.get(f) != Some(v);
        if f == "tier" && !history {
            note_move(&mut cur, v, at);
        }
        cur.insert(f.into(), v.clone());
        when.insert(f.into(), json!(t));
    }
    if when.is_empty() {
        return Ok(false);
    }
    let last = when.values().filter_map(Value::as_i64).max().unwrap_or(at);
    cur.insert("type".into(), json!(TYPE));
    cur.insert("peer".into(), json!(peer));
    cur.insert("at".into(), Value::Object(when));
    db.put_self_meta(&key(peer), &Value::Object(cur), last)?;
    Ok(changed)
}

/// How many tier moves a person keeps (the phone's `tierLog.ts` KEEP).
const KEEP_MOVES: usize = 50;

/// A tier changed here or said by another device of mine (not brought for a new one): one line in
/// `tier_log`, the grey line in the conversation only I see (contact-chat.md 2.3, the phone's
/// `addMove`). Never picked counts as "clone reception"; one that did not really change is not kept. The log
/// stays on this device: it is not a column and a new device is not brought it.
fn note_move(cur: &mut Map<String, Value>, to: &Value, at: i64) {
    let was = cur.get("tier").and_then(Value::as_str).unwrap_or("receive");
    let to = to.as_str().unwrap_or("receive");
    if was == to {
        return;
    }
    let mut log = cur
        .get("tier_log")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    log.push(json!({ "at": at, "from": was, "to": to }));
    let skip = log.len().saturating_sub(KEEP_MOVES);
    cur.insert("tier_log".into(), Value::Array(log.split_off(skip)));
}

/// What a new device of mine is brought: one item a person, everything known of them in it. A web
/// visitor's row is not a contact's.
pub fn history(db: &PeopleDb, me: &str, device: &str) -> Vec<Value> {
    let head = format!("{TYPE}|");
    db.self_meta_like(&head)
        .into_iter()
        .filter(|(k, v)| !k[head.len()..].starts_with("web:") && v.is_object())
        .map(|(k, v)| {
            let mut p = json!({ "type": TYPE, "schema": 1, "peer": &k[head.len()..] });
            for f in FIELDS.into_iter().chain(["at"]) {
                if let Some(x) = v.get(f) {
                    p[f] = x.clone();
                }
            }
            let at = v["at"]
                .as_object()
                .and_then(|m| m.values().filter_map(Value::as_i64).max())
                .unwrap_or(0);
            let id = hex(&Sha256::digest(format!("meta|{p}").as_bytes())[..12]);
            let time = pocketpane_ledger::iso(at.max(0) as u64);
            p["created_at"] = json!(time);
            p["updated_at"] = json!(time);
            json!({ "msg_id": format!("m_{id}"), "server_ms": at, "from_account": me,
                    "from_device": device, "plain": p })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moves(db: &PeopleDb) -> Vec<(i64, String, String)> {
        db.self_meta(&key("a"))
            .and_then(|v| v["tier_log"].as_array().cloned())
            .unwrap_or_default()
            .iter()
            .map(|m| {
                (
                    m["at"].as_i64().unwrap(),
                    m["from"].as_str().unwrap().into(),
                    m["to"].as_str().unwrap().into(),
                )
            })
            .collect()
    }

    #[test]
    fn tier_moves_are_kept_here_not_from_history() {
        let db = PeopleDb::memory().unwrap();
        // Never picked counts as "clone reception": picking it again is no move.
        take(&db, &json!({ "peer": "a", "tier": "receive" }), 1, false).unwrap();
        assert!(moves(&db).is_empty());
        take(&db, &json!({ "peer": "a", "tier": "me" }), 2, false).unwrap();
        take(&db, &json!({ "peer": "a", "remark": "Ming" }), 3, false).unwrap();
        take(
            &db,
            &json!({ "peer": "a", "tier": "receive_work" }),
            4,
            false,
        )
        .unwrap();
        assert_eq!(
            moves(&db),
            vec![
                (2, "receive".into(), "me".into()),
                (4, "me".into(), "receive_work".into())
            ]
        );
        // What a new device is brought changes the tier, never the log.
        take(
            &db,
            &json!({ "peer": "a", "tier": "me", "at": { "tier": 9 } }),
            10,
            true,
        )
        .unwrap();
        assert_eq!(moves(&db).len(), 2);
        // The log is not brought to a new device.
        assert!(
            history(&db, "me", "d")
                .iter()
                .all(|h| h["plain"].get("tier_log").is_none())
        );
        for i in 0..60 {
            take(
                &db,
                &json!({ "peer": "a", "tier": if i % 2 == 0 { "receive" } else { "me" } }),
                20 + i,
                false,
            )
            .unwrap();
        }
        assert_eq!(moves(&db).len(), KEEP_MOVES);
        assert_eq!(moves(&db).last().unwrap().0, 79);
    }
}
