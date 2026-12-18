//! The pairing test transport: the Node pairing tests drive this Rust service
//! (the earlier Node version's pairing tests ran against it).
//!
//! - `couchship-core pairing-stdio <config JSON>`: one service; each line in is `{op, args}`,
//!   each line out `{reply: true, value, state}` (or `error` with `state`).
//! - `couchship-core pairing-tool <command> …`: one-shot pure calls the tests make synchronously
//!   (`check-for`, `identity`, `create-identity`, `init-dir`, `normalize`).
//!
//! Keys live in files here ([`KeyFiles`]); the real program keeps them in the keychain.

use super::service::{Claude, Options, Pairing, check_for, normalize_server};
use super::store::{KeyFiles, Store};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(Deserialize)]
struct Config {
    dir: PathBuf,
    default_server: Option<String>,
    computer_name: Option<String>,
    #[serde(default)]
    poll_wait_sec: u64,
    #[serde(default)]
    loops: bool,
    #[serde(default)]
    allow_http: bool,
    #[serde(default)]
    extra_headers: BTreeMap<String, String>,
}

fn store(dir: &std::path::Path) -> Result<Store, String> {
    Store::open(dir, Box::new(KeyFiles::new(dir)))
}

fn arg<T: for<'de> Deserialize<'de>>(args: &[Value], i: usize) -> Result<T, String> {
    serde_json::from_value(args.get(i).cloned().unwrap_or(Value::Null))
        .map_err(|e| format!("arg {i}: {e}"))
}

pub(crate) async fn op(p: &Arc<Pairing>, op: &str, a: &[Value]) -> Result<Value, String> {
    Ok(match op {
        "state" => Value::Null,
        "start" => {
            p.start(arg::<Claude>(a, 0)?).await;
            Value::Null
        }
        "stop" => {
            p.stop().await;
            Value::Null
        }
        "recheckClaude" => {
            p.recheck_claude(arg::<Claude>(a, 0)?).await;
            Value::Null
        }
        "install" => {
            p.install().await;
            Value::Null
        }
        "phoneLater" => {
            p.phone_later().await;
            Value::Null
        }
        "connectPhone" => {
            p.connect_phone().await;
            Value::Null
        }
        "goStep" => {
            p.go_step(arg::<u8>(a, 0)?).await;
            Value::Null
        }
        "pollOfferOnce" => json!(p.poll_offer_once(arg(a, 0)?).await),
        "toggleOther" => {
            p.toggle_other(&arg::<String>(a, 0)?, arg::<bool>(a, 1)?);
            Value::Null
        }
        "finishJoin" => {
            p.finish_join().await;
            Value::Null
        }
        "notMe" => {
            p.not_me().await;
            Value::Null
        }
        "pollQueueOnce" => json!(p.poll_queue_once(arg(a, 0)?, arg(a, 1)?).await),
        "decide" => match p.decide(arg::<bool>(a, 0)?).await {
            // "Allow" before the six check digits are on screen: refused by the core itself.
            412 => json!({ "status": 412, "reason": "check_not_ready" }),
            s => json!({ "status": s }),
        },
        "setRequireApproval" => json!({ "status": p.set_require_approval(arg::<bool>(a, 0)?).await }),
        "allowPhone" => {
            let (status, asked) = p.allow_phone(&arg::<String>(a, 0)?).await;
            if asked { json!({ "status": status, "asked": true }) } else { json!({ "status": status }) }
        }
        "pollNoticesOnce" => {
            p.poll_notices_once(arg(a, 0)?).await;
            Value::Null
        }
        "dismissNotice" => {
            p.dismiss_notice();
            Value::Null
        }
        "removeFromNotice" => json!({ "status": p.remove_from_notice().await }),
        "refreshDevices" => {
            p.refresh_devices().await;
            Value::Null
        }
        "renameDevice" => json!({ "status": p.rename_device(&arg::<String>(a, 0)?, &arg::<String>(a, 1)?).await }),
        "removeDevice" => json!({ "status": p.remove_device(&arg::<String>(a, 0)?).await }),
        "renameComputer" => {
            p.rename_computer(&arg::<String>(a, 0)?).await;
            Value::Null
        }
        "disconnect" => {
            p.disconnect().await;
            Value::Null
        }
        "checkServer" => p.check_server(&arg::<String>(a, 0)?).await,
        "useServer" => json!({ "ok": p.use_server(&arg::<String>(a, 0)?).await }),
        "phones" => Value::Array(
            p.phones()
                .into_iter()
                .map(|(id, k)| json!({ "id": id, "signPub": k.sign_pub, "agreePub": k.agree_pub, "label": k.label }))
                .collect(),
        ),
        "relayCredentials" => p.relay_credentials().await?,
        "relink" => {
            p.relink().await;
            Value::Null
        }
        other => return Err(format!("unknown op {other}")),
    })
}

/// `pairing-stdio`.
pub async fn run(config: &str) -> Result<(), String> {
    let c: Config = serde_json::from_str(config).map_err(|e| e.to_string())?;
    let p = Pairing::new(
        store(&c.dir)?,
        Options {
            default_server: c.default_server,
            computer_name: c.computer_name,
            poll_wait_sec: c.poll_wait_sec,
            loops: c.loops,
            allow_http: c.allow_http,
            extra_headers: c.extra_headers.into_iter().collect(),
        },
    );
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        let reply = match serde_json::from_str::<Value>(&line) {
            Err(e) => json!({ "reply": true, "error": e.to_string() }),
            Ok(v) => {
                let name = v["op"].as_str().unwrap_or("").to_string();
                let args = v["args"].as_array().cloned().unwrap_or_default();
                match op(&p, &name, &args).await {
                    Ok(value) => json!({ "reply": true, "value": value, "state": p.state() }),
                    Err(e) => json!({ "reply": true, "error": e, "state": p.state() }),
                }
            }
        };
        out.write_all(format!("{reply}\n").as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        out.flush().await.map_err(|e| e.to_string())?;
    }
    p.stop().await;
    Ok(())
}

/// `pairing-tool`.
pub fn tool(args: &[String]) -> Result<Value, String> {
    let a = |i: usize| args.get(i).cloned().ok_or(format!("missing argument {i}"));
    Ok(match a(0)?.as_str() {
        "init-dir" => {
            store(&PathBuf::from(a(1)?))?;
            Value::Null
        }
        "identity" => match store(&PathBuf::from(a(1)?))?.identity() {
            Some(i) => json!({ "id": i.id, "signPub": i.sign_pub, "agreePub": i.agree_pub }),
            None => Value::Null,
        },
        "create-identity" => {
            let i = store(&PathBuf::from(a(1)?))?.create_identity()?;
            json!({ "id": i.id, "signPub": i.sign_pub, "agreePub": i.agree_pub })
        }
        "check-for" => {
            let s = store(&PathBuf::from(a(1)?))?;
            let req = serde_json::from_str(&a(2)?).map_err(|e| e.to_string())?;
            serde_json::to_value(check_for(
                &req,
                s.identity().as_ref(),
                &s.read().pc_nonces.unwrap_or_default(),
            ))
            .expect("json")
        }
        "normalize" => json!(normalize_server(
            &a(1)?,
            a(2).map(|x| x == "true").unwrap_or(false)
        )),
        other => return Err(format!("unknown command {other}")),
    })
}
