//! C4: the core keeps its state in a file. Every step is saved before any of its messages go out,
//! so an ack never leaves before the message is on disk, and a restart carries on: same epoch and
//! version, repeats still known, unacked messages resent.

use pocketpane_core::engine::{Engine, Publish};
use pocketpane_core::runtime::{Runtime, StepError};
use pocketpane_core::store::{SqliteStore, Store};
use pocketpane_crypto::{Head, Me, Peer, open_json, parse_envelope, seal};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const PC: &str = "d_pc_7c1e";
const PHONE: &str = "d_phone_4b20";
const T0: u64 = 1_794_298_920_000;

fn pc() -> Me {
    Me {
        id: PC.into(),
        agree_priv: [7; 32],
    }
}
fn phone() -> Me {
    Me {
        id: PHONE.into(),
        agree_priv: [9; 32],
    }
}
fn phones() -> Vec<Peer> {
    vec![Peer {
        id: PHONE.into(),
        agree_pub: phone().agree_pub(),
    }]
}
fn envelope(id: &str, body: Value, now: u64) -> String {
    let env = seal(
        &phone(),
        &Peer {
            id: PC.into(),
            agree_pub: pc().agree_pub(),
        },
        Head {
            msg_id: id.into(),
            sent_at: now,
            expires_at: now + 300_000,
        },
        body.to_string().as_bytes(),
    )
    .unwrap();
    serde_json::to_string(&env).unwrap()
}
fn types(out: &[Publish]) -> Vec<String> {
    let pc = Peer {
        id: PC.into(),
        agree_pub: pc().agree_pub(),
    };
    out.iter()
        .map(|p| {
            open_json(&phone(), &pc, &parse_envelope(&p.payload).unwrap()).unwrap()["type"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect()
}

fn temp_db(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("pp-core-test-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("core.sqlite")
}

fn open(path: &std::path::Path) -> Runtime {
    let store = SqliteStore::open(path).unwrap();
    Runtime::start(pc(), phones(), Box::new(store), || "ep_new".to_string(), T0).unwrap()
}

#[test]
fn s1_a_restart_carries_on() {
    let db = temp_db("s1");
    let mut rt = open(&db);
    assert_eq!(
        rt.engine().ledger().epoch(),
        "ep_new",
        "a first start makes a new ledger"
    );
    let raw = envelope(
        "m1",
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
    );
    let out = rt.step(T0, |e| e.receive(&raw, T0)).unwrap();
    assert_eq!(types(&out), ["msg.ack", "ledger.snapshot"]);
    rt.step(T0, |e| {
        e.with_ledger(T0, |l| {
            l.window_seen(
                pocketpane_ledger::WindowInfo {
                    mainline: false,
                    window: "w1".into(),
                    project: "p".into(),
                    branch: None,
                    name: None,
                },
                T0,
            );
        })
    })
    .unwrap();
    let v = rt.engine().ledger().version();
    drop(rt);

    // Started again from the same file.
    let mut rt = open(&db);
    assert_eq!(
        (rt.engine().ledger().epoch(), rt.engine().ledger().version()),
        ("ep_new", v)
    );
    assert_eq!(rt.engine().ledger().snapshot().tasks.len(), 1);
    // The same message again: acked, not done again.
    let out = rt.step(T0 + 1000, |e| e.receive(&raw, T0 + 1000)).unwrap();
    assert_eq!(types(&out), ["msg.ack"]);
    assert_eq!(
        rt.engine().executed("ledger.sync.request").len(),
        0,
        "this run did not do it again"
    );
    // What was not acked before the restart is resent.
    let out = rt.step(T0 + 2000, |e| e.tick(T0 + 2000)).unwrap();
    assert_eq!(types(&out), ["ledger.snapshot", "ledger.patch"]);
    let _ = std::fs::remove_dir_all(db.parent().unwrap());
}

/// A store that fails on demand.
struct Flaky {
    fail: Arc<AtomicBool>,
    saved: Arc<Mutex<Option<String>>>,
}
impl Store for Flaky {
    fn load(&mut self) -> Result<Option<String>, String> {
        Ok(self.saved.lock().unwrap().clone())
    }
    fn save(&mut self, state: &str) -> Result<(), String> {
        if self.fail.load(Ordering::SeqCst) {
            return Err("disk full".into());
        }
        *self.saved.lock().unwrap() = Some(state.into());
        Ok(())
    }
}

#[test]
fn s2_nothing_goes_out_unless_saved() {
    let fail = Arc::new(AtomicBool::new(false));
    let saved = Arc::new(Mutex::new(None));
    let store = Flaky {
        fail: fail.clone(),
        saved: saved.clone(),
    };
    let mut rt = Runtime::start(pc(), phones(), Box::new(store), || "e1".to_string(), T0).unwrap();
    fail.store(true, Ordering::SeqCst);
    let raw = envelope(
        "m1",
        json!({"type": "ledger.sync.request", "schema": 1}),
        T0,
    );
    let r = rt.step(T0, |e| e.receive(&raw, T0));
    assert!(matches!(r, Err(StepError::Store(_))));
    // The phone resends; once the disk works the ack goes out.
    fail.store(false, Ordering::SeqCst);
    let out = rt.step(T0 + 2000, |e| e.receive(&raw, T0 + 2000)).unwrap();
    assert!(types(&out).contains(&"msg.ack".to_string()));
    assert!(saved.lock().unwrap().is_some());
}

#[test]
fn s3_the_file_is_only_ours() {
    use std::os::unix::fs::PermissionsExt;
    let db = temp_db("s3");
    let rt = open(&db);
    drop(rt);
    let mode = std::fs::metadata(&db).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let _ = std::fs::remove_dir_all(db.parent().unwrap());
}

#[test]
fn s4_engine_state_round_trips() {
    let mut e = Engine::new(pc(), phones(), "ep1", T0);
    e.with_ledger(T0, |l| {
        l.window_seen(
            pocketpane_ledger::WindowInfo {
                mainline: false,
                window: "w1".into(),
                project: "p".into(),
                branch: Some("b".into()),
                name: None,
            },
            T0,
        );
    });
    let s = e.save();
    let back = Engine::load(pc(), phones(), &s).unwrap();
    assert_eq!(back.ledger().snapshot(), e.ledger().snapshot());
    assert_eq!(back.save(), s);
    assert!(Engine::load(pc(), phones(), "{not json").is_err());
}

/// Counts what each save writes: (the state written?, how many detail rows).
struct Counting {
    inner: SqliteStore,
    writes: Arc<Mutex<Vec<(bool, usize)>>>,
}
impl Store for Counting {
    fn load(&mut self) -> Result<Option<String>, String> {
        self.inner.load()
    }
    fn save(&mut self, state: &str) -> Result<(), String> {
        self.save_parts(Some(state), &[])
    }
    fn load_details(&mut self) -> Result<Vec<(String, String)>, String> {
        self.inner.load_details()
    }
    fn save_parts(
        &mut self,
        state: Option<&str>,
        details: &[(String, Option<String>)],
    ) -> Result<(), String> {
        self.writes
            .lock()
            .unwrap()
            .push((state.is_some(), details.len()));
        self.inner.save_parts(state, details)
    }
}

fn detail(task: &str, n: usize) -> pocketpane_protocol::sync::TaskDetail {
    pocketpane_protocol::sync::TaskDetail {
        task_id: task.into(),
        commands: Some(
            (0..n)
                .map(|i| pocketpane_protocol::sync::CommandRun {
                    error: None,
                    command: format!("echo {i}"),
                    at: "2026-11-25T00:00:00Z".into(),
                })
                .collect(),
        ),
        ..Default::default()
    }
}

fn given(
    details: Vec<(&str, pocketpane_protocol::sync::TaskDetail)>,
) -> pocketpane_core::engine::Given {
    pocketpane_core::engine::Given {
        details: details
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        ..Default::default()
    }
}

#[test]
fn s5_details_have_their_own_rows_and_only_changed_ones_are_written() {
    // 2026-11-25: the details were 85% of a 4 MB state written whole on every step, twice a
    // second; the core sat at 60–100% CPU. Now a step that changes nothing writes nothing, and
    // a changed detail writes its own row only.
    let path = temp_db("s5");
    let writes = Arc::new(Mutex::new(vec![]));
    let store = Counting {
        inner: SqliteStore::open(&path).unwrap(),
        writes: writes.clone(),
    };
    let mut rt = Runtime::start(pc(), phones(), Box::new(store), || "ep_new".into(), T0).unwrap();
    rt.step(T0 + 1, |e| {
        e.given(
            given(vec![("t1", detail("t1", 3)), ("t2", detail("t2", 2))]),
            T0,
        )
    })
    .unwrap();
    writes.lock().unwrap().clear();
    for i in 0..20 {
        rt.step(T0 + 2 + i, |_| ()).unwrap();
    }
    assert!(
        writes.lock().unwrap().is_empty(),
        "nothing changed, nothing written"
    );
    rt.step(T0 + 30, |e| {
        e.given(given(vec![("t2", detail("t2", 5))]), T0)
    })
    .unwrap();
    assert_eq!(
        *writes.lock().unwrap(),
        vec![(false, 1)],
        "only t2's row, not the state"
    );
    // The state row no longer carries the details.
    let raw = SqliteStore::open(&path).unwrap().load().unwrap().unwrap();
    assert!(
        !raw.contains("\"details\""),
        "details are not in the state row"
    );
    drop(rt);
    // A restart reads them back.
    let back = open(&path);
    assert_eq!(back.engine().task_detail("t1").commands.unwrap().len(), 3);
    assert_eq!(back.engine().task_detail("t2").commands.unwrap().len(), 5);
}

#[test]
fn s6_an_older_store_with_details_in_the_state_moves_them_to_rows() {
    let path = temp_db("s6");
    let e = Engine::new(pc(), phones(), "ep_old", T0);
    let mut old: Value = serde_json::from_str(&e.save()).unwrap();
    old["details"] = json!({ "t9": detail("t9", 150) });
    SqliteStore::open(&path)
        .unwrap()
        .save(&old.to_string())
        .unwrap();
    let rt = open(&path);
    let d = rt.engine().task_detail("t9");
    assert_eq!(
        d.commands.as_ref().unwrap().len(),
        pocketpane_core::engine::KEEP_COMMANDS,
        "and cut to the last 100"
    );
    drop(rt);
    let mut s = SqliteStore::open(&path).unwrap();
    assert!(!s.load().unwrap().unwrap().contains("\"details\""));
    let rows = s.load_details().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "t9");
    let back = open(&path);
    assert_eq!(
        back.engine().task_detail("t9").commands.unwrap().len(),
        pocketpane_core::engine::KEEP_COMMANDS
    );
}

/// A ledger like a busy machine's: `n` windows, each a task.
fn busy(e: &mut Engine, n: usize, now: u64) {
    e.with_ledger(now, |l| {
        for i in 0..n {
            l.window_seen(
                pocketpane_ledger::WindowInfo {
                    mainline: false,
                    window: format!("w{i}"),
                    project: format!("project-{}", i % 7),
                    branch: Some(format!("claude/some-task-name-{i}")),
                    name: Some(format!(
                        "Finish task number {i} and also fix up the description"
                    )),
                },
                now,
            );
        }
    });
}

/// What the store has after writing `d` over `had`, put together again.
#[derive(Default)]
struct Paper {
    fields: std::collections::BTreeMap<String, String>,
    rows: std::collections::HashMap<(String, String), (f64, String)>,
}
impl Paper {
    fn write(&mut self, e: &mut Engine, all: bool) -> pocketpane_core::store::Dirty {
        let d = e.dirty(true, all);
        for (k, v) in &d.fields {
            self.fields.insert(k.to_string(), v.clone());
        }
        for r in &d.rows {
            let k = (r.part.to_string(), r.id.clone());
            match &r.json {
                Some(j) => self.rows.insert(k, (r.at, j.clone())),
                None => self.rows.remove(&k),
            };
        }
        e.written(&d, true);
        d
    }
    fn read(&self) -> String {
        let fields: Vec<_> = self.fields.clone().into_iter().collect();
        let mut rows: Vec<_> = self.rows.iter().collect();
        rows.sort_by(|a, b| (&a.0.0, a.1.0).partial_cmp(&(&b.0.0, b.1.0)).unwrap());
        let rows: Vec<_> = rows
            .into_iter()
            .map(|((p, id), (_, j))| (p.clone(), id.clone(), j.clone()))
            .collect();
        pocketpane_core::store::join(&fields, &rows)
    }
}

#[test]
fn s7_the_rows_are_the_same_state() {
    // 2026-12-04: the big fields' items have a row each. Put together they say what `save` says,
    // after every change, and a change writes its own items only.
    let mut e = Engine::new(pc(), phones(), "ep1", T0);
    busy(&mut e, 300, T0);
    let v = |s: &str| serde_json::from_str::<Value>(s).unwrap();
    let mut p = Paper::default();
    p.write(&mut e, false);
    assert_eq!(v(&p.read()), v(&e.save()));
    assert!(p.write(&mut e, false).is_empty(), "nothing changed");
    assert!(p.write(&mut e, true).is_empty(), "nor when all is compared");
    // One more window, one that does something, one that goes, one renamed in the middle.
    busy(&mut e, 301, T0 + 5);
    e.with_ledger(T0 + 6, |l| {
        l.turn_started("w7", T0 + 6);
        l.window_gone("w9", T0 + 6);
        l.window_renamed("w100", "w100-whole-id");
    });
    let d = p.write(&mut e, false);
    assert_eq!(v(&p.read()), v(&e.save()), "order too");
    let wrote: usize = d
        .rows
        .iter()
        .filter_map(|r| r.json.as_ref())
        .map(String::len)
        .sum();
    assert!(
        d.rows.len() < 20,
        "only what changed: {} rows",
        d.rows.len()
    );
    assert!(wrote < 20_000, "{wrote} bytes");
    e.tick(T0 + 10);
    p.write(&mut e, false);
    assert_eq!(v(&p.read()), v(&e.save()), "after a tick");
    // What it wrote reads back as the same core.
    let back = Engine::load(pc(), phones(), &p.read()).unwrap();
    assert_eq!(v(&back.save()), v(&e.save()));
}

#[test]
fn s8_a_quiet_step_writes_nothing() {
    // 2026-11-25, 2026-12-04: every step (twice a second) wrote the state out to compare.
    let path = temp_db("s8");
    let writes = Arc::new(Mutex::new(vec![]));
    let store = Counting {
        inner: SqliteStore::open(&path).unwrap(),
        writes: writes.clone(),
    };
    let mut rt = Runtime::start(pc(), phones(), Box::new(store), || "ep_new".into(), T0).unwrap();
    rt.step(T0 + 1, |e| busy(e, 400, T0)).unwrap();
    writes.lock().unwrap().clear();
    for i in 0..20 {
        rt.step(T0 + 2 + i * 500, |e| e.tick(T0 + 2 + i * 500))
            .unwrap();
    }
    let n = writes.lock().unwrap().len();
    assert!(
        n <= 3,
        "quiet ticks write (almost) nothing: {n} writes in 20 steps"
    );
}

/// Records which state fields each save wrote.
struct Fields {
    inner: SqliteStore,
    saves: Arc<Mutex<Vec<Vec<String>>>>,
}
impl Store for Fields {
    fn load(&mut self) -> Result<Option<String>, String> {
        self.inner.load()
    }
    fn save(&mut self, state: &str) -> Result<(), String> {
        self.inner.save(state)
    }
    fn load_details(&mut self) -> Result<Vec<(String, String)>, String> {
        self.inner.load_details()
    }
    fn load_rows(&mut self) -> Result<Vec<(String, String, f64, String)>, String> {
        self.inner.load_rows()
    }
    fn save_dirty(
        &mut self,
        dirty: &pocketpane_core::store::Dirty,
        details: &[(String, Option<String>)],
        whole: &dyn Fn() -> String,
    ) -> Result<(), String> {
        if !dirty.is_empty() {
            let of = |p: &str| p.split('/').next().unwrap().to_string();
            let fields = dirty.fields.iter().map(|(k, _)| k.to_string());
            let rows = dirty.rows.iter().map(|r| of(r.part));
            self.saves
                .lock()
                .unwrap()
                .push(fields.chain(rows).collect());
        }
        self.inner.save_dirty(dirty, details, whole)
    }
}

#[test]
fn s9_the_state_is_kept_by_field_and_an_old_single_row_moves_over() {
    // The state was one row, written whole when anything changed. Now one row per field: an old
    // store is read from its single row, moved over on the first save, and reads back the same.
    let path = temp_db("s9");
    let mut e = Engine::new(pc(), phones(), "ep_old", T0);
    busy(&mut e, 30, T0);
    let before: Value = serde_json::from_str(&e.save()).unwrap();
    SqliteStore::open(&path).unwrap().save(&e.save()).unwrap();
    let rt = open(&path);
    drop(rt);
    let db = rusqlite::Connection::open(&path).unwrap();
    let rows: i64 = db
        .query_row("SELECT count(*) FROM state", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 0, "the old single row is gone");
    let parts: i64 = db
        .query_row("SELECT count(*) FROM parts", [], |r| r.get(0))
        .unwrap();
    assert!(parts >= 20, "one row per field: {parts}");
    let back = open(&path);
    let after: Value = serde_json::from_str(&back.engine().save()).unwrap();
    assert_eq!(after["ledger"], before["ledger"]);
    assert_eq!(after["usage"], before["usage"]);
    assert_eq!(after["prefs"], before["prefs"]);
}

#[test]
fn s10_a_change_writes_its_field_and_usage_waits_up_to_5_seconds() {
    // The usage records, about 420 KB, were written whole on every window event; now at most every
    // 5 s, and on a stop.
    let path = temp_db("s10");
    let saves = Arc::new(Mutex::new(vec![]));
    let store = Fields {
        inner: SqliteStore::open(&path).unwrap(),
        saves: saves.clone(),
    };
    let mut rt = Runtime::start(pc(), phones(), Box::new(store), || "ep_new".into(), T0).unwrap();
    saves.lock().unwrap().clear();
    rt.step(T0 + 10, |e| busy(e, 5, T0 + 10)).unwrap();
    let s = saves.lock().unwrap().clone();
    assert!(s.iter().flatten().any(|k| k == "ledger"), "{s:?}");
    assert!(!s.iter().flatten().any(|k| k == "usage"), "{s:?}");
    // Usage changed: held back...
    saves.lock().unwrap().clear();
    rt.step(T0 + 1_000, |e| e.set_quota_alert(false)).unwrap();
    rt.step(T0 + 2_000, |e| e.tick(T0 + 2_000)).unwrap();
    assert!(
        !saves.lock().unwrap().iter().flatten().any(|k| k == "usage"),
        "not yet"
    );
    // ...and written once 5 s are up.
    rt.step(T0 + 6_000, |e| e.tick(T0 + 6_000)).unwrap();
    assert!(
        saves.lock().unwrap().iter().flatten().any(|k| k == "usage"),
        "{:?}",
        saves.lock().unwrap()
    );
    // A stop writes what waits.
    saves.lock().unwrap().clear();
    rt.step(T0 + 7_000, |e| e.set_quota_alert(true)).unwrap();
    rt.flush(T0 + 7_100);
    assert!(saves.lock().unwrap().iter().flatten().any(|k| k == "usage"));
    drop(rt);
    let back = open(&path);
    assert!(back.engine().usage().quota_alert(), "read back as last set");
}

#[test]
fn s11_a_quiet_tasks_detail_leaves_memory_and_reads_back() {
    // 456 tasks' details were all in memory. Quiet for two days with no window open, a detail stays
    // only in the store: read when wanted, back when it changes.
    let path = temp_db("s11");
    let mut rt = open(&path);
    rt.step(T0, |e| {
        busy(e, 2, T0);
        e.with_ledger(T0, |l| l.window_gone("w0", T0));
    })
    .unwrap();
    let ids: Vec<(String, String)> = rt
        .engine()
        .ledger()
        .windows()
        .iter()
        .map(|w| (w.id.clone(), w.task_id.clone()))
        .collect();
    let quiet = ids.iter().find(|(w, _)| w == "w0").unwrap().1.clone();
    let open_task = ids.iter().find(|(w, _)| w == "w1").unwrap().1.clone();
    rt.step(T0 + 1, |e| {
        e.put_details(vec![
            (
                quiet.clone(),
                serde_json::to_string(&detail(&quiet, 5)).unwrap(),
            ),
            (
                open_task.clone(),
                serde_json::to_string(&detail(&open_task, 5)).unwrap(),
            ),
        ])
    })
    .unwrap();
    // A sweep a minute on saves them; two days on, the quiet one goes cold.
    rt.step(T0 + 61_000, |e| e.tick(T0 + 61_000)).unwrap();
    assert!(!rt.engine().is_cold(&quiet), "not two days yet");
    let later = T0 + 2 * 86_400_000 + 120_000;
    rt.step(later, |e| e.tick(later)).unwrap();
    assert!(
        rt.engine().is_cold(&quiet),
        "quiet two days, no window: cold"
    );
    assert!(!rt.engine().is_cold(&open_task), "its window is open");
    assert_eq!(
        rt.engine().task_detail(&quiet).commands.map(|c| c.len()),
        Some(5),
        "read from the store when wanted"
    );
    // Open on the Mac's task page: back in memory, and kept there while open.
    rt.step(later + 1, |e| e.viewing(Some(&quiet))).unwrap();
    assert!(!rt.engine().is_cold(&quiet));
    let later2 = later + 120_000;
    rt.step(later2, |e| e.tick(later2)).unwrap();
    assert!(!rt.engine().is_cold(&quiet), "open on the task page");
    drop(rt);
    // A restart reads every row back as before.
    let back = open(&path);
    assert_eq!(
        back.engine().task_detail(&quiet).commands.map(|c| c.len()),
        Some(5)
    );
}

/// The daemon's way (2026-12-04): what only follows a window's work waits up to 2 s; a card, a phone's
/// word, what the person did is on disk at once; a stop writes the rest; after a crash the phones
/// are not told new things under versions they have already seen.
#[test]
fn s12_writes_wait_a_little_but_never_a_card_or_what_a_phone_said() {
    let path = temp_db("s12");
    let saves = Arc::new(Mutex::new(vec![]));
    let start = |now: u64| {
        let store = Fields {
            inner: SqliteStore::open(&path).unwrap(),
            saves: saves.clone(),
        };
        let mut rt =
            Runtime::start(pc(), phones(), Box::new(store), || "ep_new".into(), now).unwrap();
        rt.run_lazily(now).unwrap();
        saves.lock().unwrap().clear();
        rt
    };
    let count = || saves.lock().unwrap().len();
    let mut rt = start(T0);
    rt.step(T0 + 3_000, |e| busy(e, 5, T0)).unwrap();
    saves.lock().unwrap().clear();
    // Work: ten things in a second, one write two seconds after the last.
    for i in 0..10u64 {
        let at = T0 + 3_100 + i * 100;
        rt.step(at, |e| {
            e.with_ledger(at, |l| l.command_ran("w1", &format!("npm test {i}"), at))
        })
        .unwrap();
    }
    assert_eq!(count(), 0, "waits");
    rt.step(T0 + 5_100, |e| e.tick(T0 + 5_100)).unwrap();
    assert_eq!(count(), 1, "together: {:?}", saves.lock().unwrap());
    // A card: at once.
    rt.step(T0 + 5_200, |e| {
        e.with_ledger(T0 + 5_200, |l| {
            l.card_raised("w1", pocketpane_ledger::CardDraft::default(), T0 + 5_200)
        })
    })
    .unwrap();
    assert_eq!(count(), 2, "a card is on disk before anyone is told");
    // A crash now: what came after the last write is gone, and no version is used twice.
    rt.step(T0 + 5_300, |e| {
        e.with_ledger(T0 + 5_300, |l| l.command_ran("w2", "ls", T0 + 5_300))
    })
    .unwrap();
    let told = rt.engine().ledger().version();
    assert_eq!(count(), 2);
    drop(rt);
    let mut rt = start(T0 + 9_000);
    assert!(rt.engine().ledger().version() > told);
    assert_eq!(rt.engine().ledger().cards().len(), 1, "the card is there");
    // Stopped in order: all of it is there, and the versions go on.
    rt.step(T0 + 9_100, |e| {
        e.with_ledger(T0 + 9_100, |l| l.command_ran("w2", "pwd", T0 + 9_100))
    })
    .unwrap();
    rt.flush(T0 + 9_200);
    let (told, all) = (
        rt.engine().ledger().version(),
        rt.engine().ledger().snapshot(),
    );
    drop(rt);
    let rt = start(T0 + 10_000);
    assert_eq!(rt.engine().ledger().version(), told);
    assert_eq!(rt.engine().ledger().snapshot(), all);
}

/// A store of 0.1.23 and before: a field a row, its items inside. Nothing is lost moving over, the old
/// file stays beside it, and the old text of the big fields is not left in the new one.
#[test]
fn s13_a_store_from_before_the_rows_moves_over_whole() {
    let path = temp_db("s13");
    let mut e = Engine::new(pc(), phones(), "ep_old", T0);
    busy(&mut e, 200, T0);
    e.with_ledger(T0 + 5, |l| {
        l.window_gone("w9", T0 + 5);
        l.card_raised("w1", pocketpane_ledger::CardDraft::default(), T0 + 5);
    });
    let before: Value = serde_json::from_str(&e.save()).unwrap();
    {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
             CREATE TABLE details (task_id TEXT PRIMARY KEY, json TEXT NOT NULL);
             CREATE TABLE parts (name TEXT PRIMARY KEY, json TEXT NOT NULL);",
        )
        .unwrap();
        for (k, v) in before.as_object().unwrap() {
            // What that version did not write.
            if k != "clean" {
                db.execute(
                    "INSERT INTO parts (name, json) VALUES (?1, ?2)",
                    rusqlite::params![k, v.to_string()],
                )
                .unwrap();
            }
        }
    }
    let same = |now: &Engine| {
        let after: Value = serde_json::from_str(&now.save()).unwrap();
        for k in before.as_object().unwrap().keys() {
            assert_eq!(after[k], before[k], "{k}");
        }
    };
    same(open(&path).engine());
    same(open(&path).engine());
    let kept = path.with_extension("sqlite.before-rows");
    let one = |p: &std::path::Path, q: &str| -> i64 {
        let db = rusqlite::Connection::open(p).unwrap();
        db.query_row(q, [], |r| r.get(0)).unwrap()
    };
    let ledger = "SELECT length(json) FROM parts WHERE name = 'ledger'";
    assert!(one(&kept, ledger) > 50_000, "the old file, as it was");
    assert!(one(&path, ledger) < 2_000, "only what is not a row");
    assert_eq!(
        one(
            &path,
            "SELECT count(*) FROM rows WHERE part = 'ledger/tasks'"
        ),
        200
    );
}
