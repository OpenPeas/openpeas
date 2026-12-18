//! The engine with its store: every step is saved before its messages are handed out, so an ack
//! never leaves before what it acknowledges is on disk.

use crate::engine::{Engine, Publish};
use crate::kept::{Kept, digest};
use crate::store::{Dirty, Store};
use pocketpane_crypto::{Me, Peer};
use pocketpane_ledger::Ms;
use std::collections::{HashMap, HashSet};

/// Why a step's messages were not handed out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepError {
    /// The store could not save. Nothing went out; the phone resends, and what we would have
    /// sent waits in the outbox.
    Store(String),
    /// The saved state could not be read.
    Corrupt(String),
    /// The core is stopping: nothing more is done or saved, so it stops at once instead of
    /// working through every request woken by the stop (2026-11-25: 57 s).
    Quitting,
}

/// How often every task's detail is compared with what was saved, whatever the steps said
/// (a safety net for a change that did not mark its task).
const SWEEP_MS: Ms = 60_000;

/// The usage records are written at most this often (about 420 KB rewritten on every window event;
/// a power cut loses at most these seconds of usage, never a card or an answer).
const USAGE_EVERY_MS: Ms = 5_000;

/// With writes put off ([`Runtime::run_lazily`]): what only follows a window's work (its task's last
/// activity, its conversation, the records) is written at most this often, the usage records less,
/// and everything is compared with the store once in a longer while (2026-12-04: several writes a
/// second, all day, each waited for; a crash loses at most these seconds of them, never a card, an
/// answer or what a phone or the person did).
const LAZY_MS: Ms = 2_000;
const LAZY_USAGE_MS: Ms = 20_000;
const LAZY_SWEEP_MS: Ms = 5 * 60_000;

/// A task's detail leaves memory after this long without anything new.
const DETAIL_COLD_MS: Ms = 2 * 86_400_000;

/// The engine and its store.
pub struct Runtime {
    engine: Engine,
    store: Box<dyn Store>,
    /// When the usage records were last written.
    usage_at: Ms,
    /// Writes may wait ([`LAZY_MS`]).
    lazy: bool,
    /// Something waits to be written, and when anything last was.
    waiting: bool,
    saved_at: Ms,
    /// Each task's detail as last saved, as a digest (2026-11-25: the details are 85% of the state;
    /// written whole on every step, twice a second, they kept the core busy; their text is not kept
    /// in memory a second time).
    last_details: HashMap<String, u64>,
    /// Details marked changed whose save failed: tried again on the next step.
    pending: HashSet<String>,
    /// When every detail was last compared.
    swept_at: Ms,
}

impl Runtime {
    /// Carries on from the store, or starts a new ledger with `new_epoch()`.
    pub fn start(
        me: Me,
        phones: Vec<Peer>,
        mut store: Box<dyn Store>,
        new_epoch: impl FnOnce() -> String,
        now: Ms,
    ) -> Result<Runtime, StepError> {
        let mut engine = match store.load().map_err(StepError::Store)? {
            Some(s) => Engine::load(me, phones, &s).map_err(StepError::Corrupt)?,
            None => Engine::new(me, phones, &new_epoch(), now),
        };
        let rows = store.load_details().map_err(StepError::Store)?;
        if let Some(r) = store.detail_reader() {
            engine.set_detail_reader(r);
        }
        let last_details: HashMap<String, u64> =
            rows.iter().map(|(id, j)| (id.clone(), digest(j))).collect();
        engine.put_details(rows);
        engine.fill_started();
        engine.settle_after_load();
        engine.set_kept(Kept::seed(store.load_rows().map_err(StepError::Store)?));
        let mut rt = Runtime {
            engine,
            store,
            usage_at: now,
            lazy: false,
            waiting: false,
            saved_at: now,
            last_details,
            pending: HashSet::new(),
            swept_at: now,
        };
        // Everything once: an older store's details move to their own rows here.
        let all = rt.all_ids();
        rt.save(all, true, now)?;
        rt.engine.take_details_dirty();
        rt.engine.take_moved();
        Ok(rt)
    }

    /// The daemon's way: writes that can wait are put together ([`LAZY_MS`]), and so are the changes
    /// for the phones. The state says so until [`Runtime::flush`].
    pub fn run_lazily(&mut self, now: Ms) -> Result<(), StepError> {
        self.lazy = true;
        self.engine.run_lazily();
        self.save(HashSet::new(), false, now).map(|_| ())
    }

    fn all_ids(&self) -> HashSet<String> {
        let mut ids: HashSet<String> = self.engine.detail_ids().into_iter().collect();
        ids.extend(
            self.last_details
                .keys()
                .filter(|id| !self.engine.is_cold(id))
                .cloned(),
        );
        ids
    }

    /// Quiet tasks' details out of memory, once the store has them as they are.
    fn chill(&mut self, now: Ms) {
        for id in self
            .engine
            .quiet_details(now.saturating_sub(DETAIL_COLD_MS))
        {
            let saved = self.engine.detail_json(&id).map(|j| digest(&j));
            if saved.is_some() && saved == self.last_details.get(&id).copied() {
                self.engine.chill(&id);
            }
        }
    }

    /// Writes what changed of the state and those of `ids` whose detail changed; true if anything
    /// was written. The usage records wait longer unless `force`.
    fn save(&mut self, ids: HashSet<String>, force: bool, now: Ms) -> Result<bool, StepError> {
        let every = if self.lazy {
            LAZY_USAGE_MS
        } else {
            USAGE_EVERY_MS
        };
        let usage =
            force || (self.engine.usage_unsaved() && now.saturating_sub(self.usage_at) >= every);
        let dirty: Dirty = self.engine.dirty(usage, force);
        let mut changed: Vec<(String, Option<String>, Option<u64>)> = vec![];
        for id in &ids {
            let j = self.engine.detail_json(id);
            let d = j.as_deref().map(digest);
            if d != self.last_details.get(id).copied() {
                changed.push((id.clone(), j, d));
            }
        }
        self.waiting = false;
        self.saved_at = now;
        if dirty.is_empty() && changed.is_empty() {
            self.engine.written(&dirty, usage);
            return Ok(false);
        }
        let details: Vec<(String, Option<String>)> = changed
            .iter()
            .map(|(id, j, _)| (id.clone(), j.clone()))
            .collect();
        let engine = &self.engine;
        if let Err(e) = self.store.save_dirty(&dirty, &details, &|| engine.save()) {
            // Compared and written again on the next step.
            self.pending.extend(ids);
            self.waiting = true;
            self.saved_at = 0;
            return Err(StepError::Store(e));
        }
        if dirty.touches("usage") {
            self.usage_at = now;
        }
        self.engine.written(&dirty, usage);
        for (id, _, d) in changed {
            match d {
                Some(d) => self.last_details.insert(id, d),
                None => self.last_details.remove(&id),
            };
        }
        Ok(true)
    }

    /// Writes what waits now: the core is stopping.
    pub fn flush(&mut self, now: Ms) {
        self.engine.stopped_clean();
        let ids = std::mem::take(&mut self.pending);
        let _ = self.save(ids, false, now.saturating_add(LAZY_USAGE_MS));
    }

    /// The engine, to read.
    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    /// Runs one step, saves, then gives what must go out.
    pub fn step<R>(
        &mut self,
        now: Ms,
        f: impl FnOnce(&mut Engine) -> R,
    ) -> Result<Vec<Publish>, StepError> {
        self.run(now, f).map(|(_, out, _)| out)
    }

    /// [`Runtime::step`], also giving what the step returned and whether the state changed.
    pub fn run<R>(
        &mut self,
        now: Ms,
        f: impl FnOnce(&mut Engine) -> R,
    ) -> Result<(R, Vec<Publish>, bool), StepError> {
        let r = f(&mut self.engine);
        // Taken out before saving: if the save fails they are dropped; what needs an ack waits
        // in the outbox, and the phone resends what we did not ack.
        let out = self.engine.take_out();
        let ids = self.engine.take_details_dirty();
        let moved = self.engine.take_moved();
        let touched = moved.any || !ids.is_empty();
        self.pending.extend(ids);
        self.waiting |= touched;
        if self.lazy && !moved.now && (!self.waiting || now < self.saved_at + LAZY_MS) {
            return Ok((r, out, touched));
        }
        let mut ids = std::mem::take(&mut self.pending);
        let every = if self.lazy { LAZY_SWEEP_MS } else { SWEEP_MS };
        let swept = now >= self.swept_at + every;
        if swept {
            self.swept_at = now;
            ids.extend(self.all_ids());
            // The big parts of the state too, for a change that did not go through `&mut`.
            self.engine.recheck();
        }
        let wrote = self.save(ids, false, now)?;
        let changed = if self.lazy { touched } else { wrote };
        if swept {
            self.chill(now);
        }
        Ok((r, out, changed))
    }
}
