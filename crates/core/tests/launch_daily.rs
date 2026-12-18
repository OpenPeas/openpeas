//! Today's suggestions in the core against the protocol — the hard limits, suggestions without
//! basis, the retained `daily` topic, the revisit actions, conflicts, the sync lists, relay outages
//! and never doing anything for the person. Where the core and the protocol differ the protocol is
//! taken as the standard.
#![allow(dead_code)]

use pocketpane_core::engine::*;
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use serde_json::{Value, json};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;
const DAY: u64 = 86_400_000;

struct World {
    core: Engine,
    phone: Me,
    pc_pub: [u8; 32],
}

fn world() -> World {
    let pc = Me {
        id: PC.into(),
        agree_priv: [7; 32],
    };
    let phone = Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    };
    let pc_pub = pc.agree_pub();
    let core = Engine::new(
        pc,
        vec![Peer {
            id: PHONE.into(),
            agree_pub: phone.agree_pub(),
        }],
        "ep1",
        T0,
    );
    World {
        core,
        phone,
        pc_pub,
    }
}

impl World {
    fn send(&mut self, body: Value, now: u64) -> String {
        let id = pocketpane_crypto::new_msg_id().unwrap();
        let env = seal(
            &self.phone,
            &Peer {
                id: PC.into(),
                agree_pub: self.pc_pub,
            },
            Head {
                msg_id: id.clone(),
                sent_at: now,
                expires_at: now + 600_000,
            },
            body.to_string().as_bytes(),
        )
        .unwrap();
        self.core
            .receive(&serde_json::to_string(&env).unwrap(), now);
        id
    }
    fn open(&self, p: &Publish) -> Value {
        let pc = Peer {
            id: PC.into(),
            agree_pub: self.pc_pub,
        };
        open_json(&self.phone, &pc, &parse_envelope(&p.payload).unwrap()).unwrap()
    }
    /// (publish, plaintext) since the last call.
    fn raw(&mut self) -> Vec<(Publish, Value)> {
        let out = self.core.take_out();
        out.into_iter()
            .map(|p| {
                let v = self.open(&p);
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
    fn result(&mut self, action: Value, now: u64) -> Value {
        self.raw();
        self.send(action, now);
        self.got("daily.action.result")
            .pop()
            .expect("a daily.action.result")
    }
}

fn day(ms: u64) -> String {
    pocketpane_ledger::iso(ms)[..10].to_string()
}

/// A suggestion's id as the protocol has it: `s_{day}_{n}`.
fn iid(i: usize) -> String {
    format!("s_{}_{i}", day(T0))
}

/// A suggestion with every field the protocol asks for (leaves out one that misses any).
fn sugg(i: usize) -> Value {
    json!({ "item_id": iid(i), "stable_key": format!("k{i}"), "rank": i + 1, "title": format!("do {i}"),
        "action_kind": "look_only", "requires_human": false,
        "basis": [{ "kind": "window", "ref": format!("w{i}") }] })
}

fn batch(id: &str, rev: u64, suggestions: Vec<Value>, revisit: Vec<Value>) -> Value {
    json!({ "type": "daily.batch", "schema": 1, "device_id": PC, "batch_id": id, "day": day(T0),
        "revision": rev, "created_at": "2026-11-06T07:00:00Z", "status": "ok",
        "valid_until": pocketpane_ledger::iso(T0 + 12 * 3_600_000),
        "source": { "generated_at": "2026-11-06T07:00:00Z", "windows_read": 1, "windows_empty": 0, "verified": "partial" },
        "suggestions": suggestions, "revisit": revisit })
}

fn revisit(i: usize) -> Value {
    json!({ "item_id": format!("r{i}"), "stable_key": format!("rk{i}"), "due_day": day(T0), "title": format!("look {i}") })
}

// ------------------------------------------------------------ limits, basis

/// Over the limit the computer cuts and logs: 12 suggestions and 25 revisit items are cut to 10 and 20, not
/// refused whole.
#[test]
fn ld1_over_the_limits_is_cut_not_refused() {
    let mut w = world();
    let b = batch(
        "b1",
        1,
        (0..12).map(sugg).collect(),
        (0..25).map(revisit).collect(),
    );
    assert!(
        w.core.daily_batch(b, T0).is_ok(),
        "a batch over the limits is refused whole"
    );
    let got = w.got("daily.batch");
    assert_eq!(got.len(), 1);
    assert_eq!(got[0]["suggestions"].as_array().unwrap().len(), 10);
    assert_eq!(got[0]["revisit"].as_array().unwrap().len(), 20);
}

/// Over 64 KB is cut too, never a message over 64 KB out.
#[test]
fn ld2_over_64_kb_is_cut_to_fit() {
    let mut w = world();
    let big: Vec<Value> = (0..10)
        .map(|i| {
            let mut s = sugg(i);
            s["why"] = json!("x".repeat(9_000));
            s
        })
        .collect();
    assert!(
        w.core.daily_batch(batch("b1", 1, big, vec![]), T0).is_ok(),
        "refused whole"
    );
    let got = w.got("daily.batch");
    assert_eq!(got.len(), 1);
    assert!(got[0].to_string().len() <= 64 * 1024);
}

/// `basis`: a suggestion without basis is not sent to the phone.
#[test]
fn ld3_no_basis_no_suggestion() {
    let mut w = world();
    let mut bare = sugg(2);
    bare["basis"] = json!([]);
    let mut none = sugg(3);
    none.as_object_mut().unwrap().remove("basis");
    w.core
        .daily_batch(batch("b1", 1, vec![sugg(1), bare, none], vec![]), T0)
        .unwrap();
    let got = w.got("daily.batch");
    let keys: Vec<&str> = got[0]["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["stable_key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["k1"], "suggestions without basis went to the phone");
}

// ------------------------------------------------------------ topic

/// The batch goes on the `daily` topic (retained), and stays valid until `valid_until`, not the
/// ledger's hour.
#[test]
fn ld4_the_batch_goes_on_the_daily_topic_until_valid_until() {
    let mut w = world();
    let b = batch("b1", 1, vec![sugg(1)], vec![]);
    let until = pocketpane_ledger::parse_iso(b["valid_until"].as_str().unwrap()).unwrap();
    w.core.daily_batch(b, T0).unwrap();
    let out = w.raw();
    let (p, _) = out
        .iter()
        .find(|(_, v)| v["type"] == "daily.batch")
        .expect("a batch out");
    assert_eq!(p.topic, format!("pp/v1/d/{PHONE}/from/{PC}/daily"));
    assert!(p.retain, "the batch should be retained");
    assert_eq!(p.expires_at, until);
    assert!(
        out.iter()
            .filter(|(_, v)| v["type"] != "daily.batch")
            .all(|(p, _)| p.topic.ends_with("/ctl") && !p.retain),
        "only the batch goes on daily, retained"
    );
}

// ------------------------------------------------------------ actions

/// `unignore` takes back today's ignore.
#[test]
fn ld5_unignore_takes_back_the_ignore() {
    let mut w = world();
    w.core
        .daily_batch(batch("b1", 1, vec![sugg(1)], vec![]), T0)
        .unwrap();
    let r = w.result(
        json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": iid(1),
        "stable_key": "k1", "action": "ignore"}),
        T0 + 1,
    );
    assert_eq!(r["outcome"], "applied");
    assert_eq!(w.core.daily().ignored.len(), 1);
    let r = w.result(
        json!({"type": "daily.action", "action_id": "a2", "batch_id": "b1",
        "stable_key": "k1", "action": "unignore"}),
        T0 + 2,
    );
    assert_eq!(r["outcome"], "applied");
    assert!(w.core.daily().ignored.is_empty());
}

/// On a"time to look back"item, `snooze` puts it off till tomorrow and `stop_reminding` stops it for
/// good; both are `applied`.
#[test]
fn ld6_revisit_snooze_and_stop_reminding() {
    let mut w = world();
    w.core
        .daily_batch(
            batch("b1", 1, vec![sugg(1)], vec![revisit(1), revisit(2)]),
            T0,
        )
        .unwrap();
    let r = w.result(
        json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": "r1",
        "stable_key": "rk1", "action": "snooze"}),
        T0 + 1,
    );
    assert_eq!(r["outcome"], "applied", "{r}");
    let r = w.result(
        json!({"type": "daily.action", "action_id": "a2", "batch_id": "b1", "item_id": "r2",
        "stable_key": "rk2", "action": "stop_reminding"}),
        T0 + 2,
    );
    assert_eq!(r["outcome"], "applied", "{r}");
    w.raw();
    w.send(json!({"type": "daily.sync.request"}), T0 + 3);
    let st = w.got("daily.sync.state").pop().unwrap();
    let state = |k: &str| {
        st["revisit"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["stable_key"] == k)
            .map(|r| r["state"].clone())
    };
    assert_ne!(state("rk1"), Some(json!("pending")), "snoozed: {st}");
    assert_ne!(state("rk2"), Some(json!("pending")), "stopped: {st}");
}

/// A different action on a suggestion already handled on the computer is `conflict` and changes
/// nothing.
#[test]
fn ld7_a_different_action_already_taken_is_conflict() {
    let mut w = world();
    w.core
        .daily_batch(batch("b1", 1, vec![sugg(1)], vec![]), T0)
        .unwrap();
    let r = w.result(
        json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": iid(1),
        "stable_key": "k1", "action": "never"}),
        T0 + 1,
    );
    assert_eq!(r["outcome"], "applied");
    let r = w.result(
        json!({"type": "daily.action", "action_id": "a2", "batch_id": "b1", "item_id": iid(1),
        "stable_key": "k1", "action": "ignore"}),
        T0 + 2,
    );
    assert_eq!(r["outcome"], "conflict", "{r}");
    assert!(
        w.core.daily().ignored.is_empty(),
        "the second action changed the state"
    );
}

// ------------------------------------------------------------ sync

/// `daily.sync.state` carries `as_of_revision` and each part stays under 64 KB.
#[test]
fn ld8_sync_state_revision_and_size() {
    let mut w = world();
    w.core
        .daily_batch(batch("b1", 7, vec![sugg(1)], vec![revisit(1)]), T0)
        .unwrap();
    w.raw();
    w.send(json!({"type": "daily.sync.request"}), T0 + 1);
    let st = w.got("daily.sync.state");
    assert!(!st.is_empty());
    for s in &st {
        assert_eq!(s["as_of_revision"], 7);
        assert!(s.to_string().len() <= 64 * 1024);
        assert!(s["sync_id"].is_string());
    }
}

// ------------------------------------------------------------ 12 relay down

/// While the relay is down only the newest batch is kept; once it is back only today's newest goes
/// out, never the older one.
#[test]
fn ld9_relay_down_only_the_newest_batch_goes_out() {
    let mut w = world();
    w.core
        .daily_batch(batch("b1", 1, vec![sugg(1)], vec![]), T0)
        .unwrap();
    w.core.take_out(); // the relay is down: nothing reached the broker
    w.core
        .daily_batch(batch("b2", 2, vec![sugg(2)], vec![]), T0 + 60_000)
        .unwrap();
    w.core.take_out();
    w.core.reconnected(T0 + 5 * 60_000);
    let batches: Vec<String> = w
        .got("daily.batch")
        .into_iter()
        .map(|b| b["batch_id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(batches, ["b2"], "older batches resent after the outage");
}

// ------------------------------------------------------------ nothing for the person

/// A batch arriving starts nothing; only the person's"start"(`start`) opens a task, with the
/// words they sent.
#[test]
fn ld10_suggestions_start_nothing_until_the_person_says_start() {
    let mut w = world();
    w.core.project_seen("/work/code/pocketpane", true, true, T0);
    let pid = project_id("/work/code/pocketpane");
    let mut s = sugg(1);
    s["start_text"] = json!("run the migration");
    s["project_key"] = json!(pid);
    w.core
        .daily_batch(batch("b1", 1, vec![s], vec![]), T0)
        .unwrap();
    w.core.tick(T0 + 60_000);
    assert!(w.core.take_launches().is_empty(), "started on its own");
    assert!(
        !w.core
            .take_jobs()
            .iter()
            .any(|j| matches!(j, Job::File(_) | Job::Diff(_))),
        "nothing done for the suggestion"
    );
    w.raw();
    w.send(
        json!({"type": "daily.action", "action_id": "a1", "batch_id": "b1", "item_id": iid(1),
        "stable_key": "k1", "action": "start", "start_text": "my own words", "project_key": pid}),
        T0 + 70_000,
    );
    let l = w.core.take_launches();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].request.text, "my own words");
}

/// The daily task wrote the Chinese "why today" sentence at the start of `detail`
/// instead of `why`; the core moves that sentence to `why` so the card's second line shows.
#[test]
fn why_written_into_detail_is_split_out() {
    use serde_json::json;
    let mut v = json!({"suggestions": [
        {"detail": "为什么今天做：客服刚改了讲法，还没人看过效果。看他有没有回话。现在不用改。"}, // zh-ok
        {"why": "已经写了", "detail": "为什么今天做：重复的一句。要做的事。"}, // zh-ok
        {"detail": "Why today: nobody has looked yet. Open the page and check."},
        {"detail": "Just a quick look."},
        {"detail": "为什么今天做：只有这一句"} // zh-ok
    ]});
    pocketpane_core::daily::split_why(&mut v);
    let s = v["suggestions"].as_array().unwrap();
    assert_eq!(s[0]["why"], "客服刚改了讲法，还没人看过效果"); // zh-ok
    assert_eq!(s[0]["detail"], "看他有没有回话。现在不用改。"); // zh-ok
    assert_eq!(s[1]["why"], "已经写了"); // zh-ok
    assert_eq!(s[1]["detail"], "要做的事。"); // zh-ok
    assert_eq!(s[2]["why"], "nobody has looked yet");
    assert_eq!(s[2]["detail"], "Open the page and check.");
    assert!(s[3].get("why").is_none());
    assert_eq!(s[3]["detail"], "Just a quick look.");
    assert_eq!(s[4]["why"], "只有这一句"); // zh-ok
    assert!(s[4].get("detail").is_none());
}

/// 2026-11-24: the 11-23 work log was 1.9 MB (86 % commands' full text), the daily job read only its
/// start and end. Each task now keeps what you said in full, folds words said again and again,
/// cuts Claude's long words and lists a few commands that changed something.
#[test]
fn work_log_task_body_is_compact() {
    use pocketpane_core::daily::{LogLine, task_body};
    let long = "ab".repeat(500);
    let mut msgs = vec![LogLine {
        at: "09:00",
        you: true,
        text: "fix the checkout retry, touch nothing else",
    }];
    for at in ["05:07", "05:22", "05:37", "05:52", "06:07"] {
        msgs.push(LogLine {
            at,
            you: false,
            text: "Support is fine: the daemon is running.",
        });
    }
    msgs.push(LogLine {
        at: "10:00",
        you: false,
        text: &long,
    });
    let script = format!("python3 - <<'EOF'\n{}\nEOF", "x = 1\n".repeat(400));
    let cmds = vec![
        "cat README.md",
        "git status",
        "cd /a && git diff --stat 2>&1 | tail -3",
        "grep -rn foo src | head",
        r#"grep -rn "short sleeve\|hem" backend | head -5"#,
        "git log -3 --format='%h %ad %s' -- frontend/x.png",
        "npm test",
        script.as_str(),
        "sed -i '' 's/a/b/' x.md",
        "cd ~/code/shop && npm test",
    ];
    let body = task_body(&msgs, &cmds, 300);
    assert!(
        body.contains("- 09:00 You said: fix the checkout retry, touch nothing else"),
        "{body}"
    );
    assert!(
        body.contains("- 05:07–06:07 Claude said the same thing 5 times: Support is fine"),
        "{body}"
    );
    assert_eq!(
        body.matches("Support is fine").count(),
        1,
        "folded into one line: {body}"
    );
    assert!(
        body.contains(&format!("{}…", "ab".repeat(150))),
        "cut to 300: {body}"
    );
    assert!(body.contains("Ran 10 commands; a few that changed something: `npm test`; `python3 - <<'EOF'…`; `sed -i '' 's/a/b/' x.md`"), "{body}");
    assert!(
        !body.contains("cat README") && !body.contains("git status"),
        "looking commands left out: {body}"
    );
    assert!(body.len() < 1500, "{} bytes", body.len());
    let looking = task_body(&[], &["ls", "git log -3"], 300);
    assert_eq!(looking, "- Ran 2 commands, all of them only looked\n");
}
