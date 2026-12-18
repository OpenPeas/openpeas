//! A stand-in for the core on the Mac UI's socket: it serves a fixed state from a JSON file, the
//! way `ui.rs` does, so every page of the Swift UI can be drawn and screenshotted without windows,
//! a relay or a phone.
//!
//! - `GET /v1/state?since=&wait=`: the file's contents plus `version`. The version goes up when
//!   the file changes (checked every 200 ms), so a test edits the file to make the UI redraw; a
//!   long poll waits for that, at most `wait` seconds (25 at most).
//!   Commands without their plain words get them (`running_explain`, `explain`), as `ui.rs` adds.
//! - `POST /v1/action`: appended as one JSON line to the actions file, answered `{ "ok": true }`.
//! - A request whose `X-CouchShip-Version` is not `--version` gets 409 `version_mismatch`.
//!
//! Usage: `couchship-fake-core --socket <path> --state <file.json> [--actions <file.jsonl>]
//! [--version <v>]` (the version defaults to this build's, as the real core).

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::{Method, Request, Response, StatusCode};
use serde_json::{Value, json};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Fake {
    state: PathBuf,
    actions: Option<PathBuf>,
    version: String,
    /// The file's last contents and the state version they got.
    seen: Mutex<(String, u64)>,
}

impl Fake {
    /// The state now; its version goes up when the file changed.
    fn state(&self) -> Value {
        let text = std::fs::read_to_string(&self.state).unwrap_or_else(|_| "{}".into());
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        if seen.0 != text {
            seen.0 = text.clone();
            seen.1 += 1;
        }
        let mut v: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
        if !v.is_object() {
            v = json!({});
        }
        // Commands in plain words where the file has none, as the real core adds them.
        pocketpane_core::ui::with_explain(&mut v);
        v["version"] = json!(seen.1);
        v
    }
}

fn reply(status: StatusCode, v: Value) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(v.to_string())))
        .expect("a valid response")
}

fn query(req: &Request<Incoming>, name: &str) -> Option<String> {
    req.uri().query()?.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

async fn handle(f: &Arc<Fake>, req: Request<Incoming>) -> Response<Full<Bytes>> {
    if let Some(v) = req.headers().get("x-couchship-version")
        && v.to_str().ok() != Some(f.version.as_str())
    {
        return reply(StatusCode::CONFLICT, json!({ "error": "version_mismatch" }));
    }
    match (req.method().clone(), req.uri().path()) {
        (Method::GET, "/v1/state") => {
            let since: Option<u64> = query(&req, "since").and_then(|s| s.parse().ok());
            let wait: u64 = query(&req, "wait")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(25);
            let deadline = Instant::now() + Duration::from_secs(wait);
            loop {
                let s = f.state();
                let v = s["version"].as_u64().unwrap_or(0);
                if since.is_none_or(|x| v > x) || Instant::now() >= deadline {
                    return reply(StatusCode::OK, s);
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
        (Method::POST, "/v1/action") => {
            let body = match Limited::new(req.into_body(), 64 * 1024).collect().await {
                Ok(b) => b.to_bytes(),
                Err(_) => {
                    return reply(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        json!({ "error": "too_large" }),
                    );
                }
            };
            let Ok(a) = serde_json::from_slice::<Value>(&body) else {
                return reply(StatusCode::BAD_REQUEST, json!({ "error": "bad_request" }));
            };
            if let Some(p) = &f.actions
                && let Ok(mut out) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(p)
            {
                let _ = writeln!(out, "{a}");
            }
            reply(StatusCode::OK, json!({ "ok": true }))
        }
        _ => reply(StatusCode::NOT_FOUND, json!({ "error": "not_found" })),
    }
}

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter()
        .position(|x| x == name)
        .and_then(|i| a.get(i + 1).cloned())
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let (Some(socket), Some(state)) = (arg("--socket"), arg("--state")) else {
        eprintln!(
            "usage: couchship-fake-core --socket <path> --state <file.json> [--actions <file.jsonl>] [--version <v>]"
        );
        std::process::exit(2);
    };
    let f = Arc::new(Fake {
        state: state.into(),
        actions: arg("--actions").map(PathBuf::from),
        version: arg("--version").unwrap_or_else(|| pocketpane_core::ui::VERSION.to_string()),
        seen: Mutex::new((String::new(), 0)),
    });
    let listener = match pocketpane_core::plugins::bind(std::path::Path::new(&socket)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("fake core: {socket}: {e}");
            std::process::exit(1);
        }
    };
    eprintln!("fake core: serving {socket}");
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            return;
        };
        let f = f.clone();
        tokio::spawn(async move {
            let svc = hyper::service::service_fn(move |req| {
                let f = f.clone();
                async move { Ok::<_, std::convert::Infallible>(handle(&f, req).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(hyper_util::rt::TokioIo::new(stream), svc)
                .await;
        });
    }
}
