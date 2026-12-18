//! The seven samples in `docs/protocol/samples/daily.*.json` and
//! `docs/protocol/daily-suggestions.schema.json` are read by a test (line 7: "the schema wins on
//! fields"). Until now only `validate_samples.py` read them, and neither CI nor ci-local runs it.
//!
//! - The schema is checked here with a small Draft 2020-12 reader (the keywords the schema uses),
//!   which must pass every sample and refuse the counter-examples `validate_samples.py` builds, so
//!   it is not a check that passes everything.
//! - The core takes each batch sample as written and sends it to the phone unchanged; what the core
//!   writes itself (`daily.batch`, `daily.action.result`, `daily.sync.state`) must pass the schema
//!   and match the samples field by field.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use serde_json::{Value, json};
use std::path::PathBuf;

/// The samples' computer and phone, so the samples go in as they are.
const PC: &str = "d_7f3a9c1e";
const PHONE: &str = "d_phone_4b20";

fn docs() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../docs/protocol")
}

fn read(path: PathBuf) -> Value {
    let s = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&s).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn schema() -> Value {
    read(docs().join("daily-suggestions.schema.json"))
}

fn sample(name: &str) -> Value {
    read(docs().join("samples").join(name))
}

/// The seven `daily.*.json` samples, by name.
fn samples() -> Vec<(String, Value)> {
    let mut v: Vec<(String, Value)> = std::fs::read_dir(docs().join("samples"))
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("daily.") && n.ends_with(".json"))
        .map(|n| (n.clone(), sample(&n)))
        .collect();
    v.sort_by(|a, b| a.0.cmp(&b.0));
    v
}

// ------------------------------------------------------------ a small JSON Schema reader

/// `#/$defs/a/properties/b` in the schema.
fn pointer<'a>(root: &'a Value, r: &str) -> &'a Value {
    let p = r.strip_prefix('#').expect("local $ref only");
    root.pointer(p)
        .unwrap_or_else(|| panic!("no {r} in the schema"))
}

fn type_is(t: &str, v: &Value) -> bool {
    match t {
        "object" => v.is_object(),
        "array" => v.is_array(),
        "string" => v.is_string(),
        "boolean" => v.is_boolean(),
        "null" => v.is_null(),
        "number" => v.is_number(),
        "integer" => v.is_i64() || v.is_u64() || v.as_f64().is_some_and(|f| f.fract() == 0.0),
        other => panic!("type {other} not read here"),
    }
}

fn date_time(s: &str) -> bool {
    regex::Regex::new(r"^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$")
        .unwrap()
        .is_match(s)
}

fn uuid(s: &str) -> bool {
    regex::Regex::new(
        r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    )
    .unwrap()
    .is_match(s)
}

/// The keywords the schema uses; another one fails the test (so nothing is skipped unread).
const KNOWN: [&str; 27] = [
    "$schema",
    "$id",
    "title",
    "description",
    "$defs",
    "$ref",
    "allOf",
    "oneOf",
    "if",
    "then",
    "else",
    "type",
    "const",
    "enum",
    "required",
    "properties",
    "additionalProperties",
    "minProperties",
    "items",
    "minItems",
    "maxItems",
    "minLength",
    "maxLength",
    "pattern",
    "minimum",
    "maximum",
    "format",
];

/// The errors of `v` against `s` (empty: valid).
fn errors(root: &Value, s: &Value, v: &Value, at: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    if let Some(b) = s.as_bool() {
        if !b {
            out.push(format!("{at}: not allowed (false schema)"));
        }
        return out;
    }
    for k in s.as_object().expect("a schema is an object").keys() {
        assert!(KNOWN.contains(&k.as_str()), "keyword {k} not read here");
    }
    if let Some(r) = s.get("$ref").and_then(Value::as_str) {
        out.extend(errors(root, pointer(root, r), v, at));
    }
    match s.get("type") {
        Some(Value::String(t)) if !type_is(t, v) => out.push(format!("{at}: not {t}: {v}")),
        Some(Value::Array(ts)) if !ts.iter().any(|t| type_is(t.as_str().unwrap(), v)) => {
            out.push(format!("{at}: not any of {ts:?}: {v}"))
        }
        _ => {}
    }
    if let Some(c) = s.get("const")
        && c != v
    {
        out.push(format!("{at}: not {c}: {v}"));
    }
    if let Some(e) = s.get("enum").and_then(Value::as_array)
        && !e.contains(v)
    {
        out.push(format!("{at}: {v} not in {e:?}"));
    }
    let num = |k: &str| s.get(k).and_then(Value::as_u64);
    if let Some(t) = v.as_str() {
        let n = t.chars().count() as u64;
        if num("minLength").is_some_and(|m| n < m) {
            out.push(format!("{at}: shorter than minLength: {t:?}"));
        }
        if num("maxLength").is_some_and(|m| n > m) {
            out.push(format!("{at}: longer than maxLength ({n})"));
        }
        if let Some(p) = s.get("pattern").and_then(Value::as_str)
            && !regex::Regex::new(p).unwrap().is_match(t)
        {
            out.push(format!("{at}: {t:?} does not match {p}"));
        }
        match s.get("format").and_then(Value::as_str) {
            Some("date-time") if !date_time(t) => {
                out.push(format!("{at}: {t:?} is not a date-time"))
            }
            Some("uuid") if !uuid(t) => out.push(format!("{at}: {t:?} is not a uuid")),
            _ => {}
        }
    }
    if let Some(x) = v.as_f64() {
        if s.get("minimum")
            .and_then(Value::as_f64)
            .is_some_and(|m| x < m)
        {
            out.push(format!("{at}: {x} under minimum"));
        }
        if s.get("maximum")
            .and_then(Value::as_f64)
            .is_some_and(|m| x > m)
        {
            out.push(format!("{at}: {x} over maximum"));
        }
    }
    if let Some(a) = v.as_array() {
        let n = a.len() as u64;
        if num("minItems").is_some_and(|m| n < m) {
            out.push(format!("{at}: fewer than minItems ({n})"));
        }
        if num("maxItems").is_some_and(|m| n > m) {
            out.push(format!("{at}: more than maxItems ({n})"));
        }
        if let Some(items) = s.get("items") {
            for (i, x) in a.iter().enumerate() {
                out.extend(errors(root, items, x, &format!("{at}[{i}]")));
            }
        }
    }
    if let Some(o) = v.as_object() {
        for k in s
            .get("required")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let k = k.as_str().unwrap();
            if !o.contains_key(k) {
                out.push(format!("{at}: no {k}"));
            }
        }
        if num("minProperties").is_some_and(|m| (o.len() as u64) < m) {
            out.push(format!("{at}: fewer than minProperties"));
        }
        let props = s.get("properties").and_then(Value::as_object);
        for (k, x) in o {
            match props.and_then(|p| p.get(k)) {
                Some(ps) => out.extend(errors(root, ps, x, &format!("{at}.{k}"))),
                None => match s.get("additionalProperties") {
                    Some(Value::Bool(false)) => out.push(format!("{at}: {k} not allowed")),
                    Some(a @ Value::Object(_)) => {
                        out.extend(errors(root, a, x, &format!("{at}.{k}")))
                    }
                    _ => {}
                },
            }
        }
    }
    for x in s
        .get("allOf")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        out.extend(errors(root, x, v, at));
    }
    if let Some(one) = s.get("oneOf").and_then(Value::as_array) {
        let each: Vec<Vec<String>> = one.iter().map(|x| errors(root, x, v, at)).collect();
        let passing = each.iter().filter(|e| e.is_empty()).count();
        if passing != 1 {
            // The branch whose `type` const matched says why, to make the failure readable.
            let why: Vec<&String> = each
                .iter()
                .filter(|e| !e.iter().any(|m| m.starts_with(&format!("{at}.type:"))))
                .flatten()
                .collect();
            out.push(format!("{at}: oneOf matched {passing} branches ({why:?})"));
        }
    }
    if let Some(cond) = s.get("if") {
        let branch = if errors(root, cond, v, at).is_empty() {
            s.get("then")
        } else {
            s.get("else")
        };
        if let Some(b) = branch {
            out.extend(errors(root, b, v, at));
        }
    }
    out
}

/// The errors of a message against the whole schema.
fn check(v: &Value) -> Vec<String> {
    let root = schema();
    errors(&root, &root, v, "$")
}

// ------------------------------------------------------------ the core and a phone

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
}

fn world(now: u64) -> World {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let mut core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        now,
    );
    // The samples are written at +08:00.
    core.set_time_zone(480);
    World {
        core,
        phone,
        pc_pub,
    }
}

impl World {
    fn send(&mut self, body: &Value, now: u64) {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id,
                sent_at: now,
                expires_at: now + 600_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
    }
    fn raw(&mut self) -> Vec<(Publish, Value)> {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        self.core
            .take_out()
            .into_iter()
            .map(|p| {
                let v = open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap();
                (p, v)
            })
            .collect()
    }
    fn got(&mut self, kind: &str) -> Vec<Value> {
        self.raw()
            .into_iter()
            .map(|(_, v)| v)
            .filter(|v| v["type"] == kind)
            .collect()
    }
}

/// `2026-11-06T07:02:14+08:00` (the samples' times) as milliseconds.
fn at(s: &str) -> u64 {
    let (base, off) = s.split_at(19);
    let utc = pocketpane_ledger::parse_iso(&format!("{base}Z")).expect("a time");
    let sign = &off[..1];
    let h: u64 = off[1..3].parse().unwrap();
    let m: u64 = off[4..6].parse().unwrap();
    let d = (h * 60 + m) * 60_000;
    if sign == "+" { utc - d } else { utc + d }
}

fn same_but_header(name: &str, got: &Value, want: &Value) {
    for (k, x) in want.as_object().unwrap() {
        if k == "created_at" {
            continue;
        }
        assert_eq!(&got[k], x, "{name}: {k} differs from the sample");
    }
    // The computer adds these two.
    for k in got.as_object().unwrap().keys() {
        if k == "installed_days" || k == "desktop_app" {
            continue;
        }
        assert!(
            want.get(k).is_some(),
            "{name}: the core added {k}, not in the sample"
        );
    }
    assert!(check(got).is_empty(), "{name}: {:?}", check(got));
}

// ------------------------------------------------------------ the tests

/// The schema passes all seven samples and refuses the counter-examples of `validate_samples.py`
/// (so the reader above is not one that passes everything).
#[test]
fn lr3d1_the_samples_pass_the_schema_and_the_counter_examples_do_not() {
    let all = samples();
    let names: Vec<&str> = all.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(
        names,
        [
            "daily.action.ignore.json",
            "daily.action.result.applied.json",
            "daily.action.start.json",
            "daily.batch.none.json",
            "daily.batch.ok.json",
            "daily.batch.skipped.json",
            "daily.sync.state.json",
        ]
    );
    for (n, v) in &all {
        assert!(check(v).is_empty(), "{n}: {:?}", check(v));
    }
    let batch = sample("daily.batch.ok.json");
    let start = sample("daily.action.start.json");
    let mut negatives: Vec<(&str, Value)> = vec![];
    let mut b = batch.clone();
    b["suggestions"][0]["basis"] = json!([]);
    negatives.push(("a suggestion without grounds", b));
    let mut b = batch.clone();
    let one = b["suggestions"].as_array().unwrap().clone();
    let twelve: Vec<Value> = (0..12)
        .map(|i| {
            let mut s = one[i % 2].clone();
            s["item_id"] = json!(format!("s_x_{i}"));
            s
        })
        .collect();
    b["suggestions"] = json!(twelve);
    negatives.push(("more than 10 suggestions", b));
    let mut b = batch.clone();
    b["suggestions"][0]["stable_key"] = json!("Brand Studio");
    negatives.push(("stable_key has the wrong format", b));
    let mut b = batch.clone();
    b["suggestions"] = json!([]);
    negatives.push(("status=ok but no suggestions", b));
    let mut a = start.clone();
    a.as_object_mut().unwrap().remove("start_text");
    negatives.push(("start-doing without instruction text", a));
    let mut a = start.clone();
    a["schema"] = json!(2);
    negatives.push(("unknown schema version", a));
    let mut a = start.clone();
    a["action"] = json!("delete_all");
    negatives.push(("unknown action", a));
    let mut st = sample("daily.sync.state.json");
    st["revisit"][0]["state"] = json!("dismissed");
    negatives.push(("a revisit state outside pending/done/stopped", st));
    let mut st = sample("daily.sync.state.json");
    st["as_of_revision"] = Value::Null;
    negatives.push(("as_of_revision is not an integer", st));
    for (label, v) in negatives {
        assert!(
            !check(&v).is_empty(),
            "the schema took a counter-example: {label}"
        );
    }
}

/// Each batch sample (ok, none, skipped) as the daily task writes it is taken by the core and sent
/// to the phone as written (header aside), on the `daily` topic.
#[test]
fn lr3d2_the_core_takes_the_three_batch_samples_and_sends_them_as_written() {
    for name in [
        "daily.batch.ok.json",
        "daily.batch.none.json",
        "daily.batch.skipped.json",
    ] {
        let s = sample(name);
        let now = at(s["created_at"].as_str().unwrap());
        let mut w = world(now);
        w.core
            .daily_batch(s.clone(), now)
            .unwrap_or_else(|e| panic!("{name} refused: {e}"));
        let out = w.raw();
        let batches: Vec<&(Publish, Value)> = out
            .iter()
            .filter(|(_, v)| v["type"] == "daily.batch")
            .collect();
        assert_eq!(batches.len(), 1, "{name}");
        // The topic (`daily`) is checked by ld4; here the content only.
        let (_, got) = batches[0];
        same_but_header(name, got, &s);
    }
}

/// "keep until valid_until" with the sample's own time, written at +08:00
/// (as every sample is): the batch waits on the relay until that time, not the ledger's hour.
#[test]
fn lr3d3_the_batch_waits_until_its_valid_until_written_with_an_offset() {
    let s = sample("daily.batch.ok.json");
    let now = at(s["created_at"].as_str().unwrap());
    let until = at(s["valid_until"].as_str().unwrap());
    let mut w = world(now);
    w.core.daily_batch(s, now).unwrap();
    let out = w.raw();
    let (p, _) = out
        .iter()
        .find(|(_, v)| v["type"] == "daily.batch")
        .expect("a batch out");
    assert_eq!(
        p.expires_at,
        until,
        "valid_until 2026-11-06T23:59:59+08:00 read as {} hours from now",
        (p.expires_at - now) as f64 / 3_600_000.0
    );
}

/// The action samples: "Start" starts a task in the project with the sample's words, and its
/// result is the result sample field by field; "Ignore" is applied. Every result passes the schema.
/// (The start sample's `project_key` is the id of a project this core knows; the rest is as
/// written.)
#[test]
fn lr3d4_the_action_samples_get_answers_like_the_result_sample() {
    let batch = sample("daily.batch.ok.json");
    let now = at(batch["created_at"].as_str().unwrap());
    let mut w = world(now);
    w.core.project_seen("/work/checkout", true, true, now);
    w.core.daily_batch(batch, now).unwrap();
    w.raw();

    let mut start = sample("daily.action.start.json");
    start["project_key"] = json!(project_id("/work/checkout"));
    let t = at(start["created_at"].as_str().unwrap());
    w.send(&start, t);
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1, "no task started");
    assert_eq!(l[0].request.text, start["start_text"].as_str().unwrap());
    assert_eq!(l[0].request.dir.to_str(), Some("/work/checkout"));
    w.raw();
    w.core.launched(
        &l[0],
        Ok(pocketpane_core::launcher::Started {
            session: "w_91c2e0".into(),
            branch: None,
        }),
        Some("main".into()),
        t + 3_000,
    );
    let r = w
        .got("daily.action.result")
        .pop()
        .expect("a daily.action.result");
    let want = sample("daily.action.result.applied.json");
    assert_eq!(r["device_id"], PC);
    for k in ["type", "schema", "action_id", "outcome", "detail"] {
        assert_eq!(r[k], want[k], "{k} differs from the result sample: {r}");
    }
    assert!(check(&r).is_empty(), "{:?}", check(&r));

    let ignore = sample("daily.action.ignore.json");
    w.send(&ignore, at(ignore["created_at"].as_str().unwrap()));
    let r = w.got("daily.action.result").pop().expect("a result");
    assert_eq!(
        (r["action_id"].as_str(), r["outcome"].as_str()),
        (Some("a_01J9ZM4W9Q"), Some("applied"))
    );
    assert!(check(&r).is_empty(), "{:?}", check(&r));
}

/// After the ignore sample, `daily.sync.state` passes the schema and says what the sample says for
/// today's ignore and the revisit item.
#[test]
fn lr3d5_the_sync_state_passes_the_schema_and_matches_the_sample() {
    let batch = sample("daily.batch.ok.json");
    let now = at(batch["created_at"].as_str().unwrap());
    let mut w = world(now);
    w.core.daily_batch(batch, now).unwrap();
    let ignore = sample("daily.action.ignore.json");
    w.send(&ignore, at(ignore["created_at"].as_str().unwrap()));
    w.raw();
    let want = sample("daily.sync.state.json");
    let t = at(want["created_at"].as_str().unwrap());
    w.send(
        &json!({"type": "daily.sync.request", "schema": 1, "device_id": PHONE,
            "created_at": "2026-11-06T08:19:58+08:00", "sync_id": "y_01J9ZP0A1B"}),
        t,
    );
    let st = w.got("daily.sync.state").pop().expect("the lists");
    assert!(check(&st).is_empty(), "{:?}", check(&st));
    for k in ["part", "parts", "ignored_today", "revisit"] {
        assert_eq!(st[k], want[k], "{k}: {st}");
    }
    assert_eq!(st["never"], json!([]));
}

/// The schema's `revisit[].state` is `pending`, `done` or `stopped`; after "no more reminders"
/// (`stop_reminding`) the state sent must be one of them, and the message pass the schema.
#[test]
fn lr3d6_a_stopped_revisit_is_sent_with_a_state_the_schema_knows() {
    let batch = sample("daily.batch.ok.json");
    let now = at(batch["created_at"].as_str().unwrap());
    let mut w = world(now);
    w.core.daily_batch(batch, now).unwrap();
    w.send(
        &json!({"type": "daily.action", "schema": 1, "device_id": PHONE,
            "created_at": "2026-11-06T08:15:00+08:00", "action_id": "a_stop1",
            "batch_id": "b_01J9ZK3Q8M", "item_id": "r_2026-11-06_01",
            "stable_key": "check-short-drama-funnel-week-one", "action": "stop_reminding"}),
        now + 60_000,
    );
    w.raw();
    w.send(
        &json!({"type": "daily.sync.request", "schema": 1, "device_id": PHONE,
            "created_at": "2026-11-06T08:16:00+08:00", "sync_id": "y_2"}),
        now + 120_000,
    );
    let st = w.got("daily.sync.state").pop().expect("the lists");
    let state = st["revisit"][0]["state"].clone();
    assert!(
        state == json!("stopped") || state == json!("done"),
        "a stopped revisit item is sent as {state}"
    );
    assert!(check(&st).is_empty(), "{:?}", check(&st));
}

/// The schema's `as_of_revision` is an integer ≥ 0 ("the computer's change counter at the time"); a phone asking before
/// any batch came still gets a `daily.sync.state` that passes the schema.
#[test]
fn lr3d7_the_sync_state_before_any_batch_passes_the_schema() {
    let now = at("2026-11-06T06:00:00+08:00");
    let mut w = world(now);
    w.send(
        &json!({"type": "daily.sync.request", "schema": 1, "device_id": PHONE,
            "created_at": "2026-11-06T06:00:00+08:00", "sync_id": "y_3"}),
        now,
    );
    let st = w.got("daily.sync.state").pop().expect("the lists");
    assert!(check(&st).is_empty(), "{:?}", check(&st));
}

/// A counter-example from the phone (the schema's `if action = start then required start_text`):
/// "Start" without the words starts nothing, and is not `applied`. An unknown action is not
/// `applied` either.
#[test]
fn lr3d8_a_start_without_words_or_an_unknown_action_is_not_applied() {
    let batch = sample("daily.batch.ok.json");
    let now = at(batch["created_at"].as_str().unwrap());
    let mut w = world(now);
    w.core.project_seen("/work/checkout", true, true, now);
    w.core.daily_batch(batch, now).unwrap();
    w.raw();
    let mut a = sample("daily.action.start.json");
    a["action"] = json!("delete_all");
    a.as_object_mut().unwrap().remove("start_text");
    w.send(&a, now + 1_000);
    let r = w.got("daily.action.result").pop().expect("a result");
    assert_ne!(r["outcome"], "applied", "{r}");
    assert!(w.core.take_launches().is_empty());

    let mut a = sample("daily.action.start.json");
    a["action_id"] = json!("a_no_words");
    a["project_key"] = json!(project_id("/work/checkout"));
    a.as_object_mut().unwrap().remove("start_text");
    w.send(&a, now + 2_000);
    let l = w.core.take_launches();
    assert!(
        l.is_empty(),
        "a start without start_text launched claude with {:?}",
        l.first().map(|x| x.request.text.clone())
    );
    let r = w.got("daily.action.result").pop();
    assert!(
        r.as_ref().is_some_and(|r| r["outcome"] != "applied"),
        "no answer or applied: {r:?}"
    );
}
