//! `couchship-core hook`: the plain fallback hook (C21). A window opened before CouchShip was
//! installed has not loaded the plugin, but a plain hook in the user's settings works in it at
//! once. Claude Code runs this for `PermissionRequest` with the request on stdin; it asks the core
//! over the plugin socket like the plugin does (hello, card, wait for the decision) and prints the
//! decision as the hook's output.
//!
//! It never answers on its own: core not there, the plugin loaded in this window (the core says
//! `plugin_loaded`), the core passing, anything odd — it prints nothing and Claude Code asks on
//! the computer as usual.

use serde_json::{Value, json};
use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// How long it waits for an answer (the hook's own timeout in the settings is 300 s).
const WAIT_TOTAL: Duration = Duration::from_secs(280);
/// How long it tries to get back a core that went away with the card waiting (the plugin's
/// COME_BACK_MS), and the most it waits for one that said when it would be back (MAX_BACK_MS).
const COME_BACK: Duration = Duration::from_secs(15);
const MAX_BACK: Duration = Duration::from_secs(300);

fn socket() -> PathBuf {
    let dir = std::env::var("COUCHSHIP_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(std::env::var("HOME").unwrap_or_default())
                .join("Library/Application Support/CouchShip")
        });
    dir.join("run/plugin.sock")
}

/// One request, `Connection: close`: the status and the JSON body.
fn http(method: &str, path: &str, body: Option<&Value>, timeout: Duration) -> Option<(u16, Value)> {
    let mut s = UnixStream::connect(socket()).ok()?;
    s.set_read_timeout(Some(timeout)).ok()?;
    let body = body.map(Value::to_string).unwrap_or_default();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: couchship\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(head.as_bytes()).ok()?;
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let status = text.split(' ').nth(1)?.parse().ok()?;
    let b = text.split("\r\n\r\n").nth(1).unwrap_or("");
    Some((status, serde_json::from_str(b).unwrap_or(Value::Null)))
}

/// When the window's session began: its transcript file's creation time (ms), if there is one
/// (B9: a hook-only window begun after the install means the plugin did not load).
pub fn session_started(input: &Value) -> Option<u64> {
    let p = input["transcript_path"].as_str()?;
    let m = std::fs::metadata(p).ok()?;
    let t = m.created().or_else(|_| m.modified()).ok()?;
    t.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// What the hook prints for `input` (the PermissionRequest hook's stdin), or nothing.
pub fn decide(input: &Value) -> Option<Value> {
    let window = input["session_id"].as_str()?;
    let tool = input["tool_name"].as_str()?;
    let instance = format!("{}{}", crate::engine::HOOK_PREFIX, std::process::id());
    // Says hello; true when the core takes this window's hook.
    let hello = || -> bool {
        http(
            "POST",
            "/v1/hello",
            Some(
                &json!({ "window": window, "instance": instance, "bridge": pocketpane_protocol::bridge::BRIDGE,
                "plugin_version": "hook", "cwd": input["cwd"], "surface": "hook",
                "permission_mode": input["permission_mode"], "started_by": "hook",
                "session_started_ms": session_started(input) }),
            ),
            Duration::from_secs(2),
        )
        .is_some_and(|(st, h)| st == 200 && h["accept"] == true)
    };
    if !hello() {
        return None;
    }
    let mut n = [0u8; 4];
    getrandom::fill(&mut n).ok()?;
    let card = format!(
        "h{}{}",
        std::process::id(),
        n.iter().map(|b| format!("{b:02x}")).collect::<String>()
    );
    let mut req = json!({ "card_id": card, "tool": tool, "input": input["tool_input"],
        "suggestions": input["permission_suggestions"], "permission_mode": input["permission_mode"] });
    req["window"] = json!(window);
    req["instance"] = json!(instance);
    if let Some(a) = input["agent_id"].as_str() {
        req["agent"] = json!(a);
    }
    // Registers the card (the same id every time); true when the core will ask a person. A core
    // that restarted does not know this instance (409): hello, then once more.
    let raise = || -> bool {
        for again in [true, false] {
            match http("POST", "/v1/cards", Some(&req), Duration::from_secs(2)) {
                Some((409, _)) if again => {
                    if !hello() {
                        return false;
                    }
                }
                Some((st, route)) => return st == 200 && route["route"] == "ask",
                None => return false,
            }
        }
        false
    };
    if !raise() {
        return None;
    }
    let t0 = Instant::now();
    // The core went away with the card waiting (a new version put in place, or it crashed and macOS
    // starts it again): tries every second for `back` to say hello and register the same card, like
    // the plugin does, so the card stays on the phones. False: it did not come back in time; the
    // window asks as usual.
    let come_back = |back: Duration| -> bool {
        let until = Instant::now() + back;
        while Instant::now() < until && t0.elapsed() < WAIT_TOTAL {
            std::thread::sleep(Duration::from_secs(1));
            if hello() {
                return raise();
            }
        }
        false
    };
    while t0.elapsed() < WAIT_TOTAL {
        let q = format!("/v1/cards/{card}/decision?window={window}&instance={instance}&wait=20000");
        let Some((st, d)) = http("GET", &q, None, Duration::from_secs(30)) else {
            if come_back(COME_BACK) {
                continue;
            }
            return None;
        };
        if st == 409 {
            // The core restarted between two polls: hello and the same card again.
            if hello() && raise() {
                continue;
            }
            return None;
        }
        if st != 200 {
            return None;
        }
        match d["state"].as_str() {
            Some("waiting") => continue,
            Some("decided") => {
                return Some(json!({ "hookSpecificOutput": {
                    "hookEventName": "PermissionRequest", "decision": d["decision"] } }));
            }
            // Stopping on purpose to come back: for as long as it said, at most MAX_BACK.
            Some("away") => {
                let back = d["back_in_ms"]
                    .as_u64()
                    .filter(|ms| *ms > 0)
                    .map_or(COME_BACK, |ms| Duration::from_millis(ms).min(MAX_BACK));
                if come_back(back) {
                    continue;
                }
                return None;
            }
            _ => return None,
        }
    }
    None
}

/// Reads stdin, prints the decision if there is one; always exits 0 (never blocks the window).
pub fn run() -> i32 {
    let mut s = String::new();
    if std::io::stdin().read_to_string(&mut s).is_err() {
        return 0;
    }
    if let Some(out) = serde_json::from_str::<Value>(&s)
        .ok()
        .and_then(|v| decide(&v))
    {
        println!("{out}");
    }
    0
}
