//! The settings page of the clone against the real thing: this core's actions and state behind a
//! socket, as the Mac's window knows them, the server and the AI stood in for. Opened by hand for
//! `CloneSettingsWalkTests.swift` (`CLONE_DOOR=<socket> cargo test --test clone the_door -- --ignored`);
//! it closes by itself after ten minutes, or when the socket's file is gone.

use super::*;
use http_body_util::{BodyExt as _, Full};
use hyper::body::{Bytes, Incoming};
use hyper::{Method, Request, Response};
use pocketpane_core::clone::interview::{self, Screen, Setup};
use pocketpane_core::clone::profile::Quiz;
use std::time::{Duration, Instant};

async fn state(w: &World) -> Value {
    let at = w.at();
    w.db(|db| {
        let (profile, mut clone) = act::view(db, PC, at, 0);
        for (k, x) in interview::view(db, &Profile::load(db))
            .as_object()
            .into_iter()
            .flatten()
        {
            clone["setup"][k] = x.clone();
        }
        json!({ "profile": profile, "clone": clone })
    })
    .await
}

async fn handle(w: &World, seen: &Mutex<(String, u64)>, r: Request<Incoming>) -> Value {
    let wait = |q: &str| {
        q.split('&').find_map(|kv| {
            let (k, v) = kv.split_once('=')?;
            (k == "since").then(|| v.parse::<u64>().ok()).flatten()
        })
    };
    if r.method() == Method::GET && r.uri().path() == "/v1/state" {
        let since = wait(r.uri().query().unwrap_or(""));
        let until = Instant::now() + pocketpane_core::ci_time::scaled(Duration::from_secs(5));
        loop {
            let mut v = state(w).await;
            let n = {
                let mut s = seen.lock().unwrap();
                let now = v.to_string();
                if s.0 != now {
                    *s = (now, s.1 + 1);
                }
                s.1
            };
            if since.is_none_or(|x| n > x) || Instant::now() > until {
                v["version"] = json!(n);
                v["boot"] = json!(1);
                v["full"] = json!(true);
                return v;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    if r.method() != Method::POST {
        return json!({});
    }
    let Ok(b) = r.into_body().collect().await else {
        return json!({});
    };
    let a: Value = serde_json::from_slice(&b.to_bytes()).unwrap_or(Value::Null);
    let kind = a["type"].as_str().unwrap_or("").to_string();
    let out = match kind.as_str() {
        "clone.broadcast.preview" => {
            w.will(json!({ "text": "Li Qin is travelling next week, so replies will be slower; leave a message if it is urgent." }));
            act::preview(&w.node, &w.ai, &w.env, &a).await
        }
        k if interview::is_mine(k) => interview::act(&w.node, &w.api, &w.env, &a).await,
        k if act::is_mine(k) => w.mac(a.clone()).await,
        _ => json!({ "ok": true }),
    };
    println!("{kind} {}", out);
    out
}

#[tokio::test]
#[ignore = "opened by hand for the Mac's walk"]
async fn the_door() {
    let Some(at) = std::env::var_os("CLONE_DOOR").map(PathBuf::from) else {
        return;
    };
    let w = Arc::new(awake().await);
    w.will(json!({ "kind": "chat", "topic": "", "reply": "Hello there." }));
    w.says(BOB, "hello").await;
    w.will(json!({ "kind": "chat", "topic": "", "reply": "Hello there." }));
    w.says(WEB, "anyone there").await;
    w.profile(|p| {
        p.pro.job = Some("lawyer".into());
        p.quiz.push(Quiz {
            quiz_id: "qz_1".into(),
            text: "Which of these three is false?".into(),
            options: vec![
                "cooks by feel".into(),
                "plays the violin".into(),
                "hates being late".into(),
            ],
            answer: 1,
            on: true,
            fact: "how much to put in depends on the mood".into(),
            seen: false,
        });
    })
    .await;
    w.db(|db| {
        for (p, facts) in [
            (BOB, "asked last time whether it can be exported"),
            (WEB, "opening a barber shop"),
        ] {
            db.with_conn(|c| {
                c.execute(
                    "UPDATE clone_people SET facts = ?2 WHERE peer = ?1",
                    [
                        p,
                        &json!([{ "fact_id": format!("f_{}", p.len()), "text": facts }])
                            .to_string(),
                    ],
                )
            })
            .unwrap();
        }
        Setup {
            screen: Screen::Done,
            ..Setup::default()
        }
        .save(db)
        .unwrap();
    })
    .await;
    let seen = Arc::new(Mutex::new((String::new(), 0)));
    let l = tokio::net::UnixListener::bind(&at).unwrap();
    println!("open");
    let until = Instant::now() + Duration::from_secs(600);
    while at.exists() && Instant::now() < until {
        let Ok(Ok((s, _))) = tokio::time::timeout(Duration::from_millis(500), l.accept()).await
        else {
            continue;
        };
        let (w, seen) = (w.clone(), seen.clone());
        tokio::spawn(async move {
            let svc = hyper::service::service_fn(move |r| {
                let (w, seen) = (w.clone(), seen.clone());
                async move {
                    let v = handle(&w, &seen, r).await;
                    Ok::<_, std::convert::Infallible>(Response::new(Full::new(Bytes::from(
                        v.to_string(),
                    ))))
                }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(hyper_util::rt::TokioIo::new(s), svc)
                .await;
        });
    }
}
