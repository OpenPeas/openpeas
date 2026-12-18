//! C17 (schema 2): the plugin reports each model request's four token counts (`turn.step`) and
//! `session.measure`; the core prices each request with the public list, adds up by local day,
//! project, task, model and subagent, keeps Claude Code's own figure apart, turns the limits round
//! into percent left, and warns once per reset at 20%.

use pocketpane_core::prices::{self, PRICES_VERSION};
use pocketpane_core::usage::*;
use serde_json::{Value, json};
const DAY: u64 = 86_400_000;
// 2026-11-11 00:00 UTC
const D0: u64 = 1_794_355_200_000;

fn t(input: u64, output: u64, read: u64, write: u64) -> Tokens {
    Tokens {
        input,
        output,
        cache_read: read,
        cache_creation: write,
    }
}

fn week(u: &Usage, now: u64) -> Value {
    u.report(
        &Ask {
            range: "week".into(),
            task_id: None,
        },
        now,
        &|_: &str| None,
    )
}

fn close(a: &Value, b: f64) -> bool {
    (a.as_f64().unwrap() - b).abs() < 1e-9
}

/// Claude Code's own figure as the store keeps it: JSON key → USD, of `official` (`[day, project, task]`) or
/// `official_hours` (`[day, hour]`). The report no longer uses Claude Code's own figure, but it is still kept
/// (so it can be shown again); the store is the only place it can be read.
fn kept(u: &Usage, field: &str) -> std::collections::BTreeMap<String, f64> {
    serde_json::to_value(u).unwrap()[field]
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), v.as_f64().unwrap()))
        .collect()
}

/// All of Claude Code's own figure kept, and of one day.
fn own(u: &Usage) -> f64 {
    kept(u, "official").values().sum()
}

fn own_day(u: &Usage, day: &str) -> f64 {
    kept(u, "official")
        .iter()
        .filter(|(k, _)| {
            serde_json::from_str::<(String, String, String)>(k)
                .unwrap()
                .0
                == day
        })
        .map(|(_, v)| v)
        .sum()
}

#[test]
fn u1_prices_match_what_claude_code_reported() {
    // measured 2026-11-12: claude -p on Haiku 5.5, 2 / 3 / 24140 / 13861, Claude Code said 0.0030153.
    let p = prices::price_of("claude-haiku-5-5").unwrap();
    let c = prices::cost(p, false, 2, 3, 24_140, 13_861);
    assert!((c.usd() - 0.003_015_3).abs() < 1e-10, "{}", c.usd());
    // Opus 5.5 and Sonnet 5.5 read the cache at 0.05× input, not 0.1×; writes are the 1-hour tier.
    let o = prices::price_of("claude-opus-5-5").unwrap().rates;
    assert_eq!(
        (o.input, o.output, o.cache_read, o.cache_write),
        (4.0, 20.0, 0.20, 8.0)
    );
    let s = prices::price_of("claude-sonnet-5-5").unwrap().rates;
    assert_eq!(
        (s.input, s.output, s.cache_read, s.cache_write),
        (2.0, 10.0, 0.10, 4.0)
    );
    // The ids Claude Code may report.
    for id in [
        "claude-opus-5-5[1m]",
        "claude-haiku-4-5-20251001",
        "us.anthropic.claude-opus-5-5",
    ] {
        assert!(prices::price_of(id).is_some(), "{id}");
    }
    assert_eq!(prices::price_of("claude-opus-5").unwrap().label, "Opus 5");
    assert_eq!(
        prices::price_of("claude-opus-5-5").unwrap().label,
        "Opus 5.5",
        "the longest id wins"
    );
    assert!(prices::price_of("claude-opus-5-6").is_none());
    assert!(prices::price_of("gpt-x").is_none());
}

#[test]
fn u10_a_subagent_writes_the_cache_for_5_minutes() {
    // measured, usage schema 2: claude -p on Haiku 5.5 sending one Sonnet 5.5 subagent.
    // Claude Code's own total was 0.04639573; the subagent's cache writes were the 5-minute tier.
    let mut u = Usage::new(D0, 0);
    let h = "claude-haiku-5-5";
    u.request(D0, "p", "t", h, None, t(2, 137, 11_382, 11_528));
    u.request(
        D0,
        "p",
        "t",
        "claude-sonnet-5-5",
        Some("a3c5"),
        t(2, 4, 0, 16_374),
    );
    u.request(D0, "p", "t", h, None, t(2, 306, 22_910, 3_791));
    u.request(D0, "p", "t", h, None, t(2, 5, 26_701, 7_592));
    u.cost(D0, "w", "p", "t", 0.046_395_73);
    let r = week(&u, D0);
    // Ours, request by request, comes to Claude Code's own total to the cent.
    assert!(
        close(&r["total"]["usd"], 0.046_395_73),
        "{}",
        r["total"]["usd"]
    );
    assert!(
        close(&r["by_model"][0]["usd"], 0.040_979),
        "the subagent's model, at $2.50 not $4"
    );
    // The report no longer uses Claude Code's own figure: kept, not reported.
    assert!(r["official_usd"].is_null(), "{}", r["official_usd"]);
    assert!((own(&u) - 0.046_395_73).abs() < 1e-9);
}

#[test]
fn u2_a_long_haiku_prompt_pays_the_higher_tier_for_that_request() {
    let p = prices::price_of("claude-haiku-5-5").unwrap();
    // 100,000 exactly is still the low tier; one more and the whole request, output too, is high.
    let low = prices::cost(p, false, 0, 1_000_000, 60_000, 40_000);
    assert!((low.by_kind[1] - 0.50).abs() < 1e-12);
    let high = prices::cost(p, false, 1, 1_000_000, 60_000, 40_000);
    assert!((high.by_kind[1] - 2.50).abs() < 1e-12);
    assert!((high.by_kind[2] - 60_000.0 * 0.05 / 1e6).abs() < 1e-12);
    // So adding up first would be wrong: two short requests stay low.
    let mut u = Usage::new(D0, 0);
    u.request(D0, "p", "t", "claude-haiku-5-5", None, t(60_000, 0, 0, 0));
    u.request(D0, "p", "t", "claude-haiku-5-5", None, t(60_000, 0, 0, 0));
    assert!(close(&week(&u, D0)["total"]["usd"], 120_000.0 * 0.10 / 1e6));
}

#[test]
fn u3_adds_up_by_day_project_task_model_and_kind() {
    let mut u = Usage::new(D0, 0);
    u.request(
        D0 + 1000,
        "couchship",
        "t1",
        "claude-sonnet-5-5",
        None,
        t(100, 50, 1000, 10),
    );
    u.request(
        D0 + 2000,
        "couchship",
        "t1",
        "claude-haiku-5-5",
        Some("a1"),
        t(10, 5, 0, 0),
    );
    u.request(
        D0 + 2500,
        "couchship",
        "t1",
        "claude-haiku-5-5",
        Some("a2"),
        t(10, 5, 0, 0),
    );
    u.request(
        D0 + 3000,
        "site",
        "t2",
        "claude-sonnet-5-5",
        None,
        t(1, 1, 0, 0),
    );
    // Just after midnight: the next day.
    u.request(
        D0 + DAY + 1,
        "site",
        "t2",
        "claude-sonnet-5-5",
        None,
        t(7, 0, 0, 0),
    );
    assert_eq!(u.day_total(D0 + 5), 1160 + 30 + 2);
    assert_eq!(u.day_total(D0 + DAY + 5), 7);
    let r = u.report(
        &Ask {
            range: "week".into(),
            task_id: None,
        },
        D0 + DAY + 5,
        &|id: &str| {
            Some(TaskMeta {
                name: format!("task {id}"),
                project: "couchship".into(),
                branch: Some("b".into()),
            })
        },
    );
    assert_eq!(
        (r["schema"].as_u64(), r["range"].as_str()),
        (Some(2), Some("week"))
    );
    assert_eq!(r["since_install"], "2026-11-11");
    assert_eq!(r["prices_version"], PRICES_VERSION);
    assert_eq!(r["has_data"], true);
    let days = r["days"].as_array().unwrap();
    assert_eq!(days.len(), 7, "a week is the last 7 days, today last");
    assert_eq!(days[6]["day"], "2026-11-12");
    assert_eq!(days[6]["tok"], json!({"in": 7, "out": 0, "cr": 0, "cw": 0}));
    assert_eq!(days[5]["requests"], 4);
    assert_eq!(days[0]["tok"]["in"], 0, "no record that day: 0");
    assert!(days[0]["official_usd"].is_null());
    // The four kinds add up to the total, and every grouping adds up to it too.
    let total = r["total"]["usd"].as_f64().unwrap();
    let k = &r["total"]["usd_by_kind"];
    let kinds: f64 = ["in", "out", "cr", "cw"]
        .iter()
        .map(|x| k[x].as_f64().unwrap())
        .sum();
    assert!((kinds - total).abs() < 1e-6);
    let sum = |key: &str| -> f64 {
        r[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["usd"].as_f64().unwrap())
            .sum()
    };
    for key in ["days", "by_model", "by_project", "by_task"] {
        assert!((sum(key) - total).abs() < 1e-6, "{key}");
    }
    let sonnet = 108.0 * 2.0 + 51.0 * 10.0 + 1000.0 * 0.10 + 10.0 * 4.0;
    let haiku = 2.0 * (10.0 * 0.10 + 5.0 * 0.50);
    assert!(close(&r["total"]["usd"], (sonnet + haiku) / 1e6));
    // Without the cache: reads and writes at the input price.
    let no_cache = (1118.0 * 2.0 + 51.0 * 10.0 + haiku) / 1e6;
    assert!(close(&r["total"]["usd_no_cache"], no_cache));
    assert_eq!(r["total"]["requests"], 5);
    assert_eq!(r["total"]["subagents"], 2);
    let models = r["by_model"].as_array().unwrap();
    assert_eq!(
        (models[0]["label"].as_str(), models[0]["main"].as_bool()),
        (Some("Sonnet 5.5"), Some(true))
    );
    assert_eq!(
        (models[1]["main"].as_bool(), models[1]["subagents"].as_u64()),
        (Some(false), Some(2))
    );
    let tasks = r["by_task"].as_array().unwrap();
    assert_eq!(
        (tasks[0]["task_id"].as_str(), tasks[0]["name"].as_str()),
        (Some("t1"), Some("task t1"))
    );
    assert_eq!(tasks[0]["models"], json!(["Sonnet 5.5", "Haiku 5.5"]));
    assert_eq!(tasks[0]["subagents"], 2);
    assert_eq!(tasks[0]["branch"], "b");
    let rows: Vec<&str> = r["prices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["label"].as_str().unwrap())
        .collect();
    assert_eq!(rows, ["Sonnet 5.5", "Haiku 5.5"]);
    assert_eq!(r["prices"][1]["cw"], 0.2);
    // A local time zone moves the day line: at UTC+8, 2026-11-11 17:00 UTC is already the 12th.
    let mut z = Usage::new(D0, 8 * 60);
    z.request(D0 + 17 * 3_600_000, "p", "t", "m", None, t(1, 0, 0, 0));
    assert_eq!(
        week(&z, D0 + 17 * 3_600_000)["days"][6]["day"],
        "2026-11-12"
    );
    // A month is 30 days.
    let m = u.report(
        &Ask {
            range: "month".into(),
            task_id: None,
        },
        D0 + DAY,
        &|_: &str| None,
    );
    assert_eq!(m["days"].as_array().unwrap().len(), 30);
}

#[test]
fn u4_a_model_not_in_the_price_list_counts_tokens_not_money() {
    let mut u = Usage::new(D0, 0);
    u.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0));
    u.request(D0, "p", "t", "claude-future-9", None, t(5, 0, 0, 0));
    let r = week(&u, D0);
    assert_eq!(r["total"]["usd"], 4.0, "not in any total");
    assert_eq!(r["total"]["tok"]["in"], 1_000_005, "its tokens are");
    let last = r["by_model"].as_array().unwrap().last().unwrap().clone();
    // Its name is written from its id.
    assert_eq!(
        (last["label"].as_str(), last["priced"].as_bool()),
        (Some("Future 9"), Some(false))
    );
    assert!(last["usd"].is_null());
    assert_eq!(r["by_task"][0]["models"], json!(["Opus 5.5", "Future 9"]));
    assert_eq!(
        r["prices"].as_array().unwrap().len(),
        1,
        "no price row for it"
    );
}

#[test]
fn u5_no_model_name_no_by_model() {
    let mut u = Usage::new(D0, 0);
    u.request(D0, "p", "t", "", None, t(5, 0, 0, 0));
    let r = week(&u, D0);
    assert!(r["by_model"].is_null(), "the block is left out");
    assert_eq!(r["by_task"][0]["models"], json!([]));
    assert_eq!(r["total"]["tok"]["in"], 5);
}

/// The report no longer uses Claude Code's own figure: how its figure steps from window to window is still
/// kept (read from the store), and the report shows ours with `official_usd` null.
#[test]
fn u6_claude_codes_own_figure_steps_kept_not_reported() {
    let mut u = Usage::new(D0, 0);
    // A new session's first figure, before its first request (measured before it).
    u.cost(D0 + 1, "w1", "couchship", "t1", 0.0);
    u.cost(D0 + 1, "w2", "site", "t2", 0.0);
    u.request(
        D0 + 5,
        "couchship",
        "t1",
        "claude-opus-5-5",
        None,
        t(100_000, 0, 0, 0),
    ); // $0.40
    u.cost(D0 + 10, "w1", "couchship", "t1", 0.5);
    u.cost(D0 + 20, "w1", "couchship", "t1", 0.75);
    u.cost(D0 + 30, "w1", "couchship", "t1", 0.75);
    u.cost(D0 + DAY + 1, "w1", "couchship", "t1", 1.0);
    u.cost(D0 + DAY + 2, "w2", "site", "t2", 0.25);
    // Kept: the steps, each once (the repeated 0.75 adds nothing), by day.
    assert!((own_day(&u, "2026-11-11") - 0.75).abs() < 1e-9);
    assert!((own_day(&u, "2026-11-12") - 0.5).abs() < 1e-9);
    assert!((own(&u) - 1.25).abs() < 1e-9);
    // Reported: ours, also the day ours is 0 and Claude Code's 0.5.
    let r = week(&u, D0 + DAY + 5);
    let days = r["days"].as_array().unwrap();
    assert!(close(&days[5]["usd"], 0.4));
    assert!(close(&days[6]["usd"], 0.0));
    assert!(days.iter().all(|d| d["official_usd"].is_null()));
    assert!(r["official_usd"].is_null());
    assert!(close(&r["total"]["usd"], 0.4));
    // Below ours (a measure still on its way): kept as it came, ours shown.
    let mut v = Usage::new(D0, 0);
    v.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0));
    v.cost(D0, "w", "p", "t", 1.0);
    assert!((own(&v) - 1.0).abs() < 1e-9);
    assert!(week(&v, D0)["official_usd"].is_null());
    assert!(week(&v, D0)["days"][6]["official_usd"].is_null());
    assert!(close(&week(&v, D0)["total"]["usd"], 4.0));
    // Never measured: null.
    assert!(week(&Usage::new(D0, 0), D0)["official_usd"].is_null());
}

/// Day by day, as the bars show it, so that they add up to the total over them, and the recap has the
/// same number; every request counted, not Claude Code's own figure (real figures: the seven bars came to $2,972, the total to $2,947).
#[test]
fn u6b_the_days_add_up_to_the_total() {
    let mut u = Usage::new(D0, 0);
    // The first day ours is higher ($4, Claude Code says $1), the next day Claude Code's ($0.90, ours $0.40).
    u.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0));
    u.cost(D0, "w", "p", "t", 1.0);
    u.request(
        D0 + DAY,
        "p",
        "t",
        "claude-opus-5-5",
        None,
        t(100_000, 0, 0, 0),
    );
    u.cost(D0 + DAY + 1, "w", "p", "t", 1.9);
    // The report no longer uses Claude Code's own figure: every day is ours, also the one Claude Code says more.
    let r = week(&u, D0 + DAY + 5);
    let days = r["days"].as_array().unwrap();
    assert!(days.iter().all(|d| d["official_usd"].is_null()));
    assert!(close(&days[6]["usd"], 0.4), "not Claude Code's $0.90");
    let sum: f64 = days.iter().map(|d| d["usd"].as_f64().unwrap()).sum();
    assert!((sum - 4.4).abs() < 1e-9, "{sum}");
    assert!(close(&r["total"]["usd"], 4.4));
    assert!(r["official_usd"].is_null());
    let span = u.span(
        days[0]["day"].as_str().unwrap(),
        days[6]["day"].as_str().unwrap(),
    );
    assert!((span.usd.unwrap() - 4.4).abs() < 1e-9);
}

#[test]
fn u7_one_task_alone() {
    let mut u = Usage::new(D0, 0);
    u.remember_task(
        "t1",
        TaskMeta {
            name: "relay retry".into(),
            project: "couchship".into(),
            branch: Some("relay-retry".into()),
        },
    );
    u.request(
        D0,
        "couchship",
        "t1",
        "claude-opus-5-5",
        None,
        t(10, 10, 10, 10),
    );
    u.request(
        D0 + 2 * DAY,
        "couchship",
        "t1",
        "claude-haiku-5-5",
        Some("a1"),
        t(10, 10, 10, 10),
    );
    u.request(
        D0 + 2 * DAY,
        "couchship",
        "t1",
        "claude-haiku-5-5",
        Some("a2"),
        t(10, 10, 10, 10),
    );
    u.request(
        D0 + 2 * DAY,
        "site",
        "t2",
        "claude-opus-5-5",
        None,
        t(10, 10, 10, 10),
    );
    u.cost(D0, "w1", "couchship", "t1", 9.0);
    // 40 days later the task's days still show, the ledger has forgotten the task.
    let r = u.report(
        &Ask {
            range: "week".into(),
            task_id: Some("t1".into()),
        },
        D0 + 40 * DAY,
        &|_: &str| None,
    );
    assert_eq!(r["task_id"], "t1");
    let days: Vec<&str> = r["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["day"].as_str().unwrap())
        .collect();
    assert_eq!(
        days,
        ["2026-11-11", "2026-11-13"],
        "only the days it was used, oldest first"
    );
    assert_eq!(
        (
            r["total"]["requests"].as_u64(),
            r["total"]["subagents"].as_u64()
        ),
        (Some(3), Some(2))
    );
    let tasks = r["by_task"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(
        (tasks[0]["name"].as_str(), tasks[0]["branch"].as_str()),
        (Some("relay retry"), Some("relay-retry"))
    );
    let models = r["by_model"].as_array().unwrap();
    assert_eq!(
        (models[0]["label"].as_str(), models[0]["main"].as_bool()),
        (Some("Opus 5.5"), Some(true))
    );
    assert_eq!(
        (models[1]["main"].as_bool(), models[1]["subagents"].as_u64()),
        (Some(false), Some(2))
    );
    assert!(r["official_usd"].is_null() && r["days"][0]["official_usd"].is_null());
    assert_eq!(r["by_project"], json!([]));
    let none = u.report(
        &Ask {
            range: "week".into(),
            task_id: Some("t9".into()),
        },
        D0,
        &|_: &str| None,
    );
    assert_eq!(
        (
            none["total"]["requests"].as_u64(),
            none["by_task"].as_array().map(Vec::len)
        ),
        (Some(0), Some(0))
    );
}

#[test]
fn u8_nothing_yet() {
    let r = week(&Usage::new(D0, 0), D0);
    assert_eq!(r["has_data"], false);
    assert_eq!(r["days"].as_array().unwrap().len(), 7);
    assert!(r["quota"]["h5"].is_null() && r["quota"]["d7"].is_null());
}

#[test]
fn u9_the_store_round_trips() {
    let mut u = Usage::new(D0, 60);
    u.request(D0, "p|x", "t", "claude-opus-5-5", Some("a"), t(1, 2, 3, 4));
    u.cost(D0, "w", "p|x", "t", 0.1);
    let back: Usage = serde_json::from_str(&serde_json::to_string(&u).unwrap()).unwrap();
    assert_eq!(week(&back, D0), week(&u, D0));
    assert_eq!(
        week(&back, D0)["by_project"][0]["project"],
        "p|x",
        "a | in a name is fine"
    );
    // What C17 saved before schema 2 loads (its old fields are dropped).
    let old = json!({"installed_at": D0, "tz_minutes": 0, "tokens": {"2026-11-11|p|t|m": {"input": 1, "output": 0, "cache_read": 0, "cache_creation": 0}}, "costs": {}, "last_cost": {}, "warned": {}});
    let o: Usage = serde_json::from_value(old).unwrap();
    assert_eq!(week(&o, D0)["has_data"], false);
}

#[test]
fn u3_limits_percent_left_and_one_warning_per_reset() {
    let mut u = Usage::new(D0, 0);
    let five = |used: f64, at: &str| RateLimit {
        kind: "five_hour".into(),
        percent_used: used,
        resets_at: Some(at.into()),
    };
    let q = u.quotas(&[five(37.6, "2026-11-11T05:00:00Z")]);
    assert_eq!(
        q.h5.as_ref().map(|x| (x.pct, x.reset_at.as_str())),
        Some((62, "2026-11-11T05:00:00Z"))
    );
    assert!(q.d7.is_none());
    assert!(u.take_warnings().is_empty());
    u.quotas(&[five(81.0, "2026-11-11T05:00:00Z")]);
    assert_eq!(
        u.take_warnings(),
        [Warning {
            kind: "quota_low".into(),
            quota: "5h".into(),
            resets_at: "2026-11-11T05:00:00Z".into(),
            task: None,
        }]
    );
    u.quotas(&[five(95.0, "2026-11-11T05:00:00Z")]);
    assert!(u.take_warnings().is_empty(), "once until it resets");
    u.quotas(&[five(85.0, "2026-11-11T10:00:00Z")]);
    assert_eq!(u.take_warnings().len(), 1, "a new reset: warned again");
    let seven = RateLimit {
        kind: "seven_day".into(),
        percent_used: 120.0,
        resets_at: None,
    };
    let q = u.quotas(&[seven]);
    assert_eq!(q.d7.as_ref().map(|x| x.pct), Some(0), "never below 0");
    assert!(
        u.take_warnings().is_empty(),
        "no reset time: no warning (the server needs one)"
    );
}

fn day_ask() -> Ask {
    Ask {
        range: "day".into(),
        task_id: None,
    }
}

#[test]
fn u11_todays_hours_add_up_to_today() {
    // "today" by local hour; the 24 add up to today (money, tokens, requests). Claude Code's own figure
    // is kept by hour too, but the report no longer uses Claude Code's own figure: no hour shows it.
    let h = 3_600_000;
    let mut u = Usage::new(D0, 8 * 60); // UTC+8: D0 (2026-11-11 00:00 UTC) is 08:00 local
    u.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0)); // 08 h, $4
    u.request(
        D0 + 30 * 60_000,
        "p",
        "t",
        "claude-haiku-5-5",
        Some("a"),
        t(0, 1_000_000, 0, 0),
    ); // 08 h, $0.50
    u.request(
        D0 + 7 * h,
        "p",
        "t2",
        "claude-sonnet-5-5",
        None,
        t(500_000, 0, 0, 0),
    ); // 15 h, $1
    u.cost(D0 + 1, "w", "p", "t", 4.6);
    u.cost(D0 + 7 * h, "w2", "p", "t2", 1.2);
    let now = D0 + 8 * h; // 16:00 local
    let r = u.report(&day_ask(), now, &|_: &str| None);
    assert_eq!(r["range"], "day");
    assert_eq!(r["hour_now"], 16);
    let days = r["days"].as_array().unwrap();
    assert_eq!(days.len(), 1);
    assert_eq!(days[0]["day"], "2026-11-11");
    let hours = r["hours"].as_array().unwrap();
    assert_eq!(hours.len(), 24);
    assert!(close(&hours[8]["usd"], 4.5));
    assert!(close(&hours[15]["usd"], 1.0));
    assert_eq!(hours[8]["requests"], 2);
    assert_eq!(hours[3]["usd"], 0.0);
    let sum = |k: &str| -> f64 { hours.iter().map(|x| x[k].as_f64().unwrap_or(0.0)).sum() };
    assert!((sum("usd") - days[0]["usd"].as_f64().unwrap()).abs() < 1e-9);
    assert!(close(&days[0]["usd"], 5.5));
    assert!(days[0]["official_usd"].is_null());
    assert!(hours.iter().all(|x| x["official_usd"].is_null()));
    // Kept by hour, adding up to what is kept by day.
    let by_hour = kept(&u, "official_hours");
    assert!((by_hour.values().sum::<f64>() - own(&u)).abs() < 1e-9);
    assert!((by_hour[&json!(["2026-11-11", 8]).to_string()] - 4.5).abs() < 1e-9);
    assert_eq!(
        hours
            .iter()
            .map(|x| x["requests"].as_u64().unwrap())
            .sum::<u64>(),
        days[0]["requests"].as_u64().unwrap()
    );
    // Today's detail is the same as the week's last day.
    let w = week(&u, now);
    assert_eq!(w["days"][6], days[0]);
    assert!(w["hours"].is_null(), "the phones' ranges have no hours");
    // No Claude Code figure that day: none either.
    let mut v = Usage::new(D0, 0);
    v.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0));
    let r = v.report(&day_ask(), D0, &|_: &str| None);
    assert!(
        r["hours"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["official_usd"].is_null())
    );
}

#[test]
fn u12_across_midnight_today_is_the_new_day() {
    let h = 3_600_000;
    let mut u = Usage::new(D0, 0);
    u.request(
        D0 + 23 * h + 59 * 60_000,
        "p",
        "t",
        "claude-opus-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    let before = u.report(&day_ask(), D0 + 23 * h + 59 * 60_000, &|_: &str| None);
    assert_eq!(before["days"][0]["day"], "2026-11-11");
    assert!(close(&before["hours"][23]["usd"], 4.0));
    let after = u.report(&day_ask(), D0 + 24 * h + 60_000, &|_: &str| None);
    assert_eq!(after["days"][0]["day"], "2026-11-12");
    assert_eq!(after["total"]["usd"], 0.0, "a new day starts at 0");
    assert_eq!(after["hour_now"], 0);
    assert_eq!(after["hours"][23]["usd"], 0.0);
}

#[test]
fn u13_hours_kept_30_days() {
    let mut u = Usage::new(D0, 0);
    u.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0));
    u.request(
        D0 + 30 * DAY,
        "p",
        "t",
        "claude-opus-5-5",
        None,
        t(1, 0, 0, 0),
    );
    let back: serde_json::Value = serde_json::to_value(&u).unwrap();
    let keys: Vec<&String> = back["hours"].as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), 1, "the day 30 days back is dropped: {keys:?}");
    // The daily totals stay (the month view and older tasks need them).
    let m = u.report(
        &Ask {
            range: "month".into(),
            task_id: Some("t".into()),
        },
        D0 + 30 * DAY,
        &|_: &str| None,
    );
    assert_eq!(m["total"]["requests"], 2);
}

#[test]
fn u14_quota_alert_off_no_warning_on_again_once_per_reset() {
    let five = |used: f64| RateLimit {
        kind: "five_hour".into(),
        percent_used: used,
        resets_at: Some("2026-11-11T05:00:00Z".into()),
    };
    let mut u = Usage::new(D0, 0);
    assert!(u.quota_alert(), "on by default");
    u.set_quota_alert(false);
    u.quotas(&[five(85.0)]);
    assert!(
        u.take_warnings().is_empty(),
        "off: no notification, no push"
    );
    u.set_quota_alert(true);
    u.quotas(&[five(86.0)]);
    assert_eq!(
        u.take_warnings().len(),
        1,
        "on again, still under 20%: warned"
    );
    u.quotas(&[five(90.0)]);
    assert!(u.take_warnings().is_empty(), "once until it resets");
    // The switch is kept in the store; a store from before it existed loads as on.
    let back: Usage = serde_json::from_str(
        &serde_json::to_string(&{
            let mut x = Usage::new(D0, 0);
            x.set_quota_alert(false);
            x
        })
        .unwrap(),
    )
    .unwrap();
    assert!(!back.quota_alert());
    let old: Usage = serde_json::from_value(json!({"installed_at": D0, "tz_minutes": 0})).unwrap();
    assert!(old.quota_alert());
}

#[test]
fn u15_the_price_list_matches_the_official_page_every_column() {
    // `cache_write_5m` too: subagents' cache writes use it.
    // The official pricing page read 2026-11-13: input, 5-minute writes, 1-hour writes, cache
    // hits, output, USD per million, every model and Haiku 5.5's higher tier.
    let page: &[(&str, [f64; 5])] = &[
        ("claude-fable-5-2", [8.0, 10.0, 16.0, 0.20, 40.0]),
        ("claude-mythos-5-2", [8.0, 10.0, 16.0, 0.20, 40.0]),
        ("claude-fable-5-1", [10.0, 12.5, 20.0, 0.25, 50.0]),
        ("claude-mythos-5-1", [10.0, 12.5, 20.0, 0.25, 50.0]),
        ("claude-fable-5", [10.0, 12.5, 20.0, 1.0, 50.0]),
        ("claude-mythos-5", [10.0, 12.5, 20.0, 1.0, 50.0]),
        ("claude-opus-5-5", [4.0, 5.0, 8.0, 0.20, 20.0]),
        ("claude-opus-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
        ("claude-opus-4-8", [5.0, 6.25, 10.0, 0.50, 25.0]),
        ("claude-opus-4-7", [5.0, 6.25, 10.0, 0.50, 25.0]),
        ("claude-opus-4-6", [5.0, 6.25, 10.0, 0.50, 25.0]),
        ("claude-opus-4-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
        ("claude-opus-4-1", [15.0, 18.75, 30.0, 1.50, 75.0]),
        ("claude-opus-4", [15.0, 18.75, 30.0, 1.50, 75.0]),
        ("claude-sonnet-5-5", [2.0, 2.5, 4.0, 0.10, 10.0]),
        ("claude-sonnet-5", [2.0, 2.5, 4.0, 0.20, 10.0]),
        ("claude-sonnet-4-6", [3.0, 3.75, 6.0, 0.30, 15.0]),
        ("claude-sonnet-4-5", [3.0, 3.75, 6.0, 0.30, 15.0]),
        ("claude-sonnet-4", [3.0, 3.75, 6.0, 0.30, 15.0]),
        ("claude-haiku-5-5", [0.10, 0.125, 0.20, 0.01, 0.50]),
        ("claude-haiku-4-5", [1.0, 1.25, 2.0, 0.10, 5.0]),
    ];
    let cols = |r: prices::Rates| {
        [
            r.input,
            r.cache_write_5m,
            r.cache_write,
            r.cache_read,
            r.output,
        ]
    };
    for (id, want) in page {
        let p = prices::price_of(id).unwrap_or_else(|| panic!("{id} missing"));
        assert_eq!(p.model, *id);
        assert_eq!(cols(p.rates), *want, "{id}");
    }
    assert_eq!(
        prices::all().len(),
        page.len(),
        "no model the page does not list"
    );
    let (over, long) = prices::price_of("claude-haiku-5-5").unwrap().long.unwrap();
    assert_eq!(over, 100_000);
    assert_eq!(
        cols(long),
        [0.50, 0.625, 1.0, 0.05, 2.50],
        "Haiku 5.5 over 100,000"
    );
    // A subagent's long Haiku request pays the higher tier's 5-minute writes.
    let p = prices::price_of("claude-haiku-5-5").unwrap();
    let c = prices::cost(p, true, 0, 0, 0, 1_000_000);
    assert!((c.by_kind[3] - 0.625).abs() < 1e-12);
}

/// The status cards' "today at API prices": the usage page's "today" number — every request at the
/// price list, never Claude Code's own figure; nothing when nothing today was priced.
#[test]
fn u11_todays_cost_for_the_status_cards() {
    // Ours only: $4 for a million Opus input tokens.
    let mut u = Usage::new(D0, 0);
    u.cost(D0 + 1, "w", "p", "t", 0.0);
    u.request(
        D0 + 5,
        "p",
        "t",
        "claude-opus-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    assert_eq!(u.day_usd(D0 + 10), Some(4.0));
    assert_eq!(u.day_usd(D0 + DAY + 10), None, "nothing tomorrow yet");
    // Claude Code's own figure, above ours: still ours.
    u.cost(D0 + 20, "w", "p", "t", 4.5);
    assert_eq!(u.day_usd(D0 + 30), Some(4.0));
    // Below ours: ours.
    let mut v = Usage::new(D0, 0);
    v.request(D0, "p", "t", "claude-opus-5-5", None, t(1_000_000, 0, 0, 0));
    v.cost(D0, "w", "p", "t", 1.0);
    assert_eq!(v.day_usd(D0), Some(4.0));
    // A model not in the price list and no figure from Claude Code: no money to show.
    let mut w = Usage::new(D0, 0);
    w.request(D0, "p", "t", "claude-future-9", None, t(5, 0, 0, 0));
    assert_eq!(w.day_usd(D0), None);
    // Same as the usage page's "today".
    let r = u.report(
        &Ask {
            range: "day".into(),
            task_id: None,
        },
        D0 + 30,
        &|_: &str| None,
    );
    assert_eq!(r["total"]["usd"].as_f64(), u.day_usd(D0 + 30));
    assert!(r["official_usd"].is_null());
}

/// A task's row shows what it used since install: all its days and models, the money as the status
/// cards (every request, not Claude Code's own figure); none when a model it used is
/// not on the list.
#[test]
fn u13_one_tasks_usage_for_its_row() {
    let mut u = Usage::new(D0, 0);
    // The window's first figure is only where it starts (u16).
    u.cost(D0 + 1, "w", "p", "t1", 0.0);
    u.request(
        D0 + 5,
        "p",
        "t1",
        "claude-opus-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    u.request(
        D0 + DAY,
        "p",
        "t1",
        "claude-opus-5-5",
        Some("a1"),
        t(0, 0, 500_000, 0),
    );
    u.request(D0 + 5, "p", "t2", "claude-opus-5-5", None, t(9, 0, 0, 0));
    let one = u.task_total("t1");
    assert_eq!(one.tokens, 1_500_000);
    assert_eq!(one.usd, Some(4.1));
    // Claude Code's own figure, above ours: still ours.
    u.cost(D0 + DAY, "w", "p", "t1", 5.0);
    assert_eq!(u.task_total("t1").usd, Some(4.1));
    // A model not on the list only: tokens, no money.
    u.request(D0, "p", "t3", "some-new-model", None, t(10, 0, 0, 0));
    assert_eq!(u.task_total("t3").tokens, 10);
    assert_eq!(u.task_total("t3").usd, None);
    assert_eq!(u.task_total("nobody").tokens, 0);
}

/// The report no longer uses Claude Code's own figure: how its figure is kept is read from the store; the
/// day's money stays ours throughout.
#[test]
fn u16_a_window_open_before_the_install_counts_only_what_came_after() {
    // A window already open at the install: its first figure is its whole session, $100 of it
    // before CouchShip was watching (the install day showed about $110 too much).
    let mut u = Usage::new(D0, 0);
    u.request(
        D0 + 5,
        "p",
        "t",
        "claude-opus-5-5",
        None,
        t(250_000, 0, 0, 0),
    ); // $1
    u.cost(D0 + 10, "w", "p", "t", 101.0);
    assert!(
        (own(&u) - 1.0).abs() < 1e-9,
        "only the $1 seen since the install"
    );
    // After that every step counts in full, also above ours.
    u.cost(D0 + 30, "w", "p", "t", 101.5);
    assert!((own(&u) - 1.5).abs() < 1e-9);
    // Another window of the same task, resumed: what was already counted is not counted again.
    u.cost(D0 + 50, "w2", "p", "t", 40.0);
    assert!((own(&u) - 1.5).abs() < 1e-9);
    // A first figure with nothing seen for its task (no request yet): nothing counted.
    u.cost(D0 + 70, "w3", "p", "t3", 7.0);
    assert!((own(&u) - 1.5).abs() < 1e-9);
    u.cost(D0 + 90, "w3", "p", "t3", 7.25);
    assert!((own(&u) - 1.75).abs() < 1e-9);
    // Shown: ours, the $1 of the one request.
    assert_eq!(u.day_usd(D0 + 100), Some(1.0));
}

/// "how much was used": a span of days' tokens and money, the same way as the status
/// cards' "today" (every request, not Claude Code's own figure), and each task's.
#[test]
fn u_o14_a_span_of_days_for_the_recap() {
    let mut u = Usage::new(D0, 0);
    let (d0, d1) = (u.day(D0), u.day(D0 + DAY));
    u.request(
        D0 + 5,
        "p",
        "t1",
        "claude-opus-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    u.request(
        D0 + DAY + 5,
        "p",
        "t2",
        "claude-opus-5-5",
        None,
        t(500_000, 0, 0, 0),
    );
    u.request(
        D0 + DAY + 6,
        "p",
        "t2",
        "claude-future-9",
        None,
        t(7, 0, 0, 0),
    );
    let s = u.span(&d0, &d0);
    assert_eq!((s.tokens, s.usd), (1_000_000, Some(4.0)));
    assert_eq!(s.usd, u.day_usd(D0), "the same as the status cards' today");
    let s = u.span(&d0, &d1);
    assert_eq!((s.tokens, s.usd), (1_500_007, Some(6.0)));
    let ids: Vec<&str> = s.tasks.iter().map(|x| x.task.as_str()).collect();
    assert_eq!(ids, vec!["t1", "t2"], "most money first");
    assert_eq!(s.tasks[1].tokens, 500_007);
    assert_eq!(u.first_day(), Some(d0.clone()));
    // Claude Code's own figure for t1, higher: still ours, for the span and its task.
    u.cost(D0 + 10, "w", "p", "t1", 0.0);
    u.cost(D0 + 20, "w", "p", "t1", 5.0);
    let s = u.span(&d0, &d0);
    assert_eq!(s.usd, Some(4.0));
    assert_eq!(s.tasks[0].usd, Some(4.0));
    assert_eq!(s.usd, u.day_usd(D0));
}

/// "last 2 weeks" is the last 14 days and "since install" the install day to today, both ends counted,
/// with every day in it (0 when nothing was used), today last; what was used 40 days ago is in
/// "since install" and not in "last 30 days".
#[test]
fn u_1205_fortnight_and_since_install() {
    let mut u = Usage::new(D0, 0);
    u.request(
        D0 + 3_600_000,
        "site",
        "t1",
        "claude-sonnet-5-5",
        None,
        t(10, 0, 0, 0),
    );
    let now = D0 + 45 * DAY + 5;
    u.request(
        now - 1,
        "site",
        "t2",
        "claude-sonnet-5-5",
        None,
        t(5, 0, 0, 0),
    );
    let at = |range: &str| {
        u.report(
            &Ask {
                range: range.into(),
                task_id: None,
            },
            now,
            &|_: &str| None,
        )
    };
    let two = at("fortnight");
    assert_eq!(two["range"], "fortnight");
    assert_eq!(two["days"].as_array().unwrap().len(), 14);
    assert_eq!(two["total"]["tok"]["in"], 5);
    let all = at("all");
    assert_eq!(all["range"], "all");
    let days = all["days"].as_array().unwrap();
    assert_eq!(days.len(), 46, "the install day to today, both counted");
    assert_eq!(days[0]["day"], "2026-11-11");
    assert_eq!(days[45]["day"], days.last().unwrap()["day"]);
    assert_eq!(all["total"]["tok"]["in"], 15, "the first day is in it");
    assert_eq!(
        at("month")["total"]["tok"]["in"],
        5,
        "40 days ago is not in the last 30"
    );
}

#[test]
fn u17_every_other_kind_of_limit_is_passed_on_as_claude_code_named_it() {
    // A kind the core does not know is not dropped. Measured 2026-12-07 on Claude Code 2.1.337:
    // `five_hour` and `seven_day` only, on Haiku and on Fable; the documented third is a gateway's
    // `spend_limit`. The rest here are made up.
    let mut u = Usage::new(D0, 0);
    let l = |kind: &str, used: f64, at: Option<&str>| RateLimit {
        kind: kind.into(),
        percent_used: used,
        resets_at: at.map(String::from),
    };
    let q = u.quotas(&[
        l("five_hour", 54.0, Some("2026-12-07T11:30:00.000Z")),
        l("seven_day", 63.0, Some("2026-12-12T02:00:00.000Z")),
        l("spend_limit", 130.4, Some("2027-01-01T00:00:00.000Z")),
        l("seven_day_fable", 91.2, None),
        l("seven_day_fable", 10.0, None),
        l("  ", 10.0, None),
    ]);
    assert_eq!(q.h5.as_ref().map(|x| x.pct), Some(46));
    assert_eq!(q.d7.as_ref().map(|x| x.pct), Some(37));
    let more = q.more.clone().unwrap();
    assert_eq!(
        more.iter()
            .map(|m| (m.kind.as_str(), m.pct, m.reset_at.as_deref()))
            .collect::<Vec<_>>(),
        [
            // Past 100 on an exceeded spend limit: nothing left, never below 0.
            ("spend_limit", 0, Some("2027-01-01T00:00:00.000Z")),
            // No reset time: left out; a kind named twice counts once; a blank name is no kind.
            ("seven_day_fable", 9, None),
        ]
    );
    assert!(
        u.take_warnings().is_empty(),
        "no warning for the other kinds, however little is left"
    );
    // On the wire: `more` beside h5 and d7, `reset_at` left out when there is none.
    let r = week(&u, D0);
    assert_eq!(
        r["quota"]["more"],
        json!([
            {"kind": "spend_limit", "pct": 0, "reset_at": "2027-01-01T00:00:00.000Z"},
            {"kind": "seven_day_fable", "pct": 9},
        ])
    );
    // Kept over a restart.
    let back: Usage = serde_json::from_str(&serde_json::to_string(&u).unwrap()).unwrap();
    assert_eq!(back.last_quotas(), u.last_quotas());
    // The next measurement has none: they are gone, and `more` is left out (an older phone
    // reads the same `quota` as before).
    let q = u.quotas(&[l("five_hour", 55.0, Some("2026-12-07T11:30:00.000Z"))]);
    assert!(q.more.is_none());
    let r = week(&u, D0);
    assert!(r["quota"].get("more").is_none(), "{}", r["quota"]);
    assert_eq!(r["quota"]["h5"]["pct"], 45);
    assert_eq!(
        r["quota"]["d7"]["pct"], 37,
        "the 7-day limit last known stays"
    );
    // No more than a page can show, and no name longer than 64 characters.
    let many: Vec<RateLimit> = (0..20)
        .map(|i| l(&format!("kind_{i}_{}", "x".repeat(100)), 1.0, None))
        .collect();
    let more = u.quotas(&many).more.unwrap();
    assert_eq!(more.len(), MAX_MORE);
    assert!(more.iter().all(|m| m.kind.chars().count() == 64));
    // What a store written before `more` holds reads as none.
    let old: Usage = serde_json::from_value(
        json!({"installed_at": D0, "tz_minutes": 0, "quota": {"h5": {"pct": 62, "reset_at": "x"}, "d7": null}}),
    )
    .unwrap();
    assert_eq!(old.last_quotas().h5.map(|q| q.pct), Some(62));
    assert!(old.last_quotas().more.is_none());
}

#[test]
fn u18_what_the_price_list_cannot_price_is_said_not_shown_as_zero() {
    // A model newer than the list. Its tokens count; its money is not in `usd`, and every row it is
    // in says how many tokens were left unpriced.
    let mut u = Usage::new(D0, 0);
    u.request(
        D0,
        "p",
        "t1",
        "claude-opus-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    u.request(D0, "p", "t1", "claude-fable-9-9", None, t(100, 20, 3, 4));
    u.request(D0, "p", "t2", "claude-fable-9-9", Some("a"), t(1, 1, 1, 1));
    u.request(D0, "q", "t3", "claude-haiku-5-5", None, t(10, 0, 0, 0));
    let r = week(&u, D0);
    assert_eq!(r["total"]["usd"], 4.000001);
    assert_eq!(r["total"]["unpriced_tok"], 131);
    assert_eq!(r["days"][6]["unpriced_tok"], 131);
    assert!(
        r["days"][5].get("unpriced_tok").is_none(),
        "left out when none"
    );
    let model = |label: &str| {
        r["by_model"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["label"] == label)
            .unwrap()
            .clone()
    };
    let fable = model("Fable 9.9");
    assert_eq!(
        (&fable["priced"], &fable["usd"], &fable["unpriced_tok"]),
        (&json!(false), &Value::Null, &json!(131))
    );
    assert!(model("Opus 5.5").get("unpriced_tok").is_none());
    let task = |id: &str| {
        r["by_task"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["task_id"] == id)
            .unwrap()
            .clone()
    };
    // Partly priced: the money is the priced part's, and the rest is said.
    assert_eq!(
        (&task("t1")["usd"], &task("t1")["unpriced_tok"]),
        (&json!(4.0), &json!(127))
    );
    // Not priced at all: no money (not 0), all its tokens unpriced.
    assert_eq!(
        (&task("t2")["usd"], &task("t2")["unpriced_tok"]),
        (&Value::Null, &json!(4))
    );
    assert!(task("t3").get("unpriced_tok").is_none());
    let project = |name: &str| {
        r["by_project"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["project"] == name)
            .unwrap()
            .clone()
    };
    assert_eq!(project("p")["unpriced_tok"], 131);
    assert!(project("q").get("unpriced_tok").is_none());
    // Claude Code's own figure covers the day whole, the new model included, but the report no longer uses
    // Claude Code's own figure: the priced part is shown and the rest still said.
    u.cost(D0, "w", "p", "t1", 0.0);
    u.cost(D0, "w", "p", "t1", 4.5);
    let r = week(&u, D0);
    assert!(r["official_usd"].is_null());
    assert_eq!(r["total"]["usd"], 4.000001);
    assert_eq!(r["total"]["unpriced_tok"], 131);
    assert_eq!(u.day_usd(D0), Some(4.000001));
    // A store written before the unpriced tokens were kept: a model never priced is unpriced whole.
    let mut v = serde_json::to_value(&u).unwrap();
    for (_, a) in v["requests"].as_object_mut().unwrap() {
        a.as_object_mut().unwrap().remove("unpriced");
    }
    let old: Usage = serde_json::from_value(v).unwrap();
    assert_eq!(week(&old, D0)["total"]["unpriced_tok"], 131);
    // The list gets the model later (the website's file updated): what comes after is priced,
    // what came before stays said.
    let mut again = old;
    again.request(
        D0,
        "p",
        "t2",
        "claude-opus-5-5",
        Some("a"),
        t(1_000_000, 0, 0, 0),
    );
    assert_eq!(week(&again, D0)["total"]["unpriced_tok"], 131);
}

#[test]
fn u19_a_models_name_is_written_from_its_id_when_the_list_has_none() {
    // The list's own label first.
    assert_eq!(prices::label_of("claude-fable-5-2"), "Fable 5.2");
    assert_eq!(
        prices::label_of("us.anthropic.claude-opus-5-5[1m]"),
        "Opus 5.5"
    );
    assert!(
        prices::price_of("claude-fable-5-3").is_none(),
        "not in the list"
    );
    for (id, name) in [
        ("claude-fable-5-3", "Fable 5.3"),
        ("claude-fable-6", "Fable 6"),
        ("claude-mythos-10-1", "Mythos 10.1"),
        ("claude-fable-5-3[1m]", "Fable 5.3"),
        ("claude-fable-5-3-20270115", "Fable 5.3"),
        ("claude-fable-5-3-20270115[1m]", "Fable 5.3"),
        ("anthropic.claude-fable-5-3", "Fable 5.3"),
        ("us.anthropic.claude-fable-5-3-20270115-v1:0", "Fable 5.3"),
        ("claude-3-5-sonnet-20241022", "Sonnet 3.5"),
        ("claude-nova", "Nova"),
        ("claude-big-bird-2", "Big Bird 2"),
        // Not a Claude model's id, or not one this rule reads: as it is.
        ("gpt-9", "gpt-9"),
        ("my-gateway/model.x", "my-gateway/model.x"),
        ("claude-", "claude-"),
        ("claude-5-5", "claude-5-5"),
        ("claude-fable_5", "claude-fable_5"),
        ("", ""),
    ] {
        assert_eq!(prices::name_from_id(id), name, "{id}");
        assert_eq!(prices::label_of(id), name, "{id}");
    }
}

/// The usage from before CouchShip, read once from Claude Code's own record, counts from its first
/// day; only what is before the install (the rest the plugin counted), kept apart so Claude Code's
/// first figure of a window open at the install is not counted twice, and not in the recap's
/// "since install" start. Made-up numbers.
#[test]
fn u_1208_usage_began_before_couchship() {
    let install = D0 + 20 * DAY;
    let mut u = Usage::new(install, 0);
    assert!(u.past_wanted());
    let req = |at: u64, task: &str, agent: Option<&str>, n: u64| PastReq {
        at,
        project: "site".into(),
        task: task.into(),
        model: "claude-sonnet-5-5".into(),
        agent: agent.map(String::from),
        tokens: t(n, 0, 0, 0),
    };
    u.set_past(vec![
        req(D0 + 3 * DAY, "t1", None, 1_000_000),
        req(D0 + 3 * DAY + 60_000, "t1", Some("a1"), 1_000_000),
        req(install - 60_000, "t2", None, 1_000_000),
        // After the install: the plugin counted it.
        req(install + 60_000, "t2", None, 9_000_000),
    ]);
    assert!(!u.past_wanted(), "read once");
    // Since the install, the plugin's.
    u.request(
        install + 3_600_000,
        "site",
        "t2",
        "claude-sonnet-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    let now = install + DAY;
    let all = u.report(
        &Ask {
            range: "all".into(),
            task_id: None,
        },
        now,
        &|_: &str| None,
    );
    assert_eq!(all["since_install"], "2026-12-01");
    assert_eq!(
        all["counted_from"], "2026-11-14",
        "the first day read from before"
    );
    assert_eq!(all["days"].as_array().unwrap().len(), 19);
    assert_eq!(
        all["total"]["tok"]["in"], 4_000_000,
        "nothing after the install read twice"
    );
    assert_eq!(all["total"]["requests"], 4);
    assert!(close(&all["total"]["usd"], 8.0), "{}", all["total"]["usd"]);
    assert_eq!(all["total"]["subagents"], 1);
    // A task's row has its part from before.
    assert_eq!(u.task_total("t1").tokens, 2_000_000);
    // A window open at the install: Claude Code's first figure is its whole session; it is kept
    // at most what the plugin counted since ($2), not the part read from before. The report no longer uses
    // Claude Code's own figure: the day shows ours.
    u.cost(install + 3_600_001, "w2", "site", "t2", 10.0);
    assert!((own(&u) - 2.0).abs() < 1e-9, "{}", own(&u));
    let day = u.report(
        &Ask {
            range: "day".into(),
            task_id: None,
        },
        install + 3_600_002,
        &|_: &str| None,
    );
    assert!(day["official_usd"].is_null(), "{}", day["official_usd"]);
    assert!(close(&day["total"]["usd"], 2.0), "{}", day["total"]["usd"]);
    // The recap's "since install" starts no earlier than the install.
    assert_eq!(u.first_day().as_deref(), Some("2026-12-01"));

    // Without the helper nothing is read: everything counts from the install.
    let plain = Usage::new(install, 0);
    let r = plain.report(
        &Ask {
            range: "all".into(),
            task_id: None,
        },
        now,
        &|_: &str| None,
    );
    assert_eq!(r["counted_from"], r["since_install"]);
    assert_eq!(r["has_data"], false);
}

/// C3a (architecture-people 8.4): the background runs for contacts are their own
/// row "contacts", by person and by matter, priced with the same list, never added into the windows'
/// total (that one reconciles with Claude Code's own figure), not on a task's page, and kept across
/// a restart.
#[test]
fn contacts_are_their_own_row() {
    let mut u = Usage::new(D0, 0);
    u.request(
        D0 + 1000,
        "couchship",
        "t1",
        "claude-sonnet-5-5",
        None,
        t(100, 50, 0, 0),
    );
    let total_before = week(&u, D0 + 5000)["total"].clone();
    let run = |at: u64, peer: &str, ask: Option<&str>, n: u64| ContactRun {
        at,
        peer: peer.into(),
        ask_id: ask.map(String::from),
        model: "claude-haiku-4-5-20251001".into(),
        tokens: t(n, n / 10, 0, 0),
    };
    let one = u
        .contact_run(&run(D0 + 2000, "a_bob", Some("ask_1"), 1000))
        .unwrap();
    assert!(one > 0.0);
    u.contact_run(&run(D0 + 3000, "a_bob", Some("ask_1"), 1000));
    u.contact_run(&run(D0 + 3500, "a_bob", None, 500));
    u.contact_run(&run(D0 + 4000, "a_lin", Some("ask_2"), 100));
    // A model the list has not got: counted, without money.
    let none = u.contact_run(&ContactRun {
        model: "claude-unknown-9".into(),
        ..run(D0 + 4100, "a_lin", Some("ask_2"), 10)
    });
    assert_eq!(none, None);
    let r = week(&u, D0 + 5000);
    assert_eq!(r["total"], total_before, "not added into the total");
    let c = &r["contacts"];
    assert_eq!(c["runs"], 5);
    assert_eq!(c["by_peer"][0]["peer"], "a_bob", "most money first");
    assert_eq!(c["by_peer"][0]["runs"], 3);
    assert_eq!(c["by_peer"][0]["asks"][0]["ask_id"], "ask_1");
    assert_eq!(c["by_peer"][0]["asks"][0]["runs"], 2);
    assert_eq!(
        c["by_peer"][0]["asks"][1]["ask_id"],
        Value::Null,
        "the clone talking, no matter"
    );
    assert!(close(&c["by_peer"][0]["asks"][0]["usd"], 2.0 * one));
    assert_eq!(c["by_peer"][1]["peer"], "a_lin");
    // One of a_lin's runs has a model the list has not got: the money is the priced run's, the
    // rest said apart (as every other row of the page, never $0).
    assert!(c["by_peer"][1]["usd"].as_f64().unwrap() > 0.0);
    assert_eq!(c["by_peer"][1]["unpriced_tok"], 11);
    assert_eq!(c["unpriced_tok"], 11);
    assert!(c["by_peer"][0].get("unpriced_tok").is_none());
    // Not on a task's page.
    let task = u.report(
        &Ask {
            range: "week".into(),
            task_id: Some("t1".into()),
        },
        D0 + 5000,
        &|_: &str| None,
    );
    assert!(task.get("contacts").is_none());
    // Kept across a restart; a day out of the window is not shown.
    let back: Usage = serde_json::from_value(serde_json::to_value(&u).unwrap()).unwrap();
    assert_eq!(week(&back, D0 + 5000)["contacts"], *c);
    assert_eq!(week(&u, D0 + 9 * DAY)["contacts"]["runs"], 0);
}

/// Runs the plugin was not in, read again and again from Claude Code's record: each request counts
/// once, only since the install and only up to what was read. A day Claude Code gave its own figure for
/// still keeps their money on top of it, but the report no longer uses Claude Code's own figure: the day
/// shows every request at the price list. Made-up numbers.
#[test]
fn u_1211_runs_without_the_plugin_count_once() {
    let install = D0 + 5 * DAY;
    let mut u = Usage::new(install, 0);
    assert_eq!(u.late_from(), install);
    let req = |at: u64, n: u64| PastReq {
        at,
        project: "site".into(),
        task: "late_site".into(),
        model: "claude-sonnet-5-5".into(),
        agent: None,
        tokens: t(n, 0, 0, 0),
    };
    // The same day through the plugin: $2 at list price, $2.5 as Claude Code says ("plus" $0.5).
    u.request(
        install + 1_000,
        "app",
        "t1",
        "claude-sonnet-5-5",
        None,
        t(1_000_000, 0, 0, 0),
    );
    u.cost(install + 1_000, "w1", "app", "t1", 0.0);
    u.cost(install + 2_000, "w1", "app", "t1", 2.5);
    let to = install + 600_000;
    let all = [
        req(install - 1, 9_000_000),
        req(install + 5_000, 1_000_000),
        req(to, 1_000_000),
    ];
    u.late(all.clone(), to);
    assert_eq!(u.late_from(), to);
    // Read again with what came since.
    u.late(all.clone(), to + 600_000);
    u.late(all, to + 1_200_000);
    let ask = Ask {
        range: "day".into(),
        task_id: None,
    };
    let r = u.report(&ask, to + 1_200_000, &|_: &str| None);
    assert_eq!(r["total"]["tok"]["in"], 3_000_000, "{r}");
    assert!(close(&r["total"]["usd"], 6.0), "{}", r["total"]["usd"]);
    assert!(r["official_usd"].is_null(), "{}", r["official_usd"]);
    // Kept: Claude Code's figure and theirs, each counted once however often read.
    assert!((own(&u) - 6.5).abs() < 1e-6, "{}", own(&u));
    let kept_hours: f64 = kept(&u, "official_hours").values().sum();
    assert!((kept_hours - 6.5).abs() < 1e-6, "{kept_hours}");
    let hours = r["hours"].as_array().unwrap();
    assert!(hours.iter().all(|h| h["official_usd"].is_null()));
    let by_hour: f64 = hours.iter().map(|h| h["usd"].as_f64().unwrap()).sum();
    assert!((by_hour - 6.0).abs() < 1e-6, "the hours add up: {by_hour}");
    assert_eq!(r["late_counted"], true);

    // Kept over a restart.
    let kept = serde_json::to_string(&u).unwrap();
    let back: Usage = serde_json::from_str(&kept).unwrap();
    assert_eq!(back.late_from(), to + 1_200_000);
    let none = Usage::new(install, 0).report(&ask, to, &|_: &str| None);
    assert_eq!(none["late_counted"], false, "not read on this Mac");
}
