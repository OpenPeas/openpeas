//! A picture of a page the clone makes, drawn by the Mac's window (`snapshot.render`):
//! the core has no way to draw, the window has a web view
//! it shuts everything off in (no scripts, nothing kept, no network). The window asks for work with
//! a waiting request (`GET /v1/snapshot?wait=`); one is there as long as it does. Nobody there:
//! there is no picture, and the page is made all the same.
//!
//! Only pages that passed the look ([`super::page_check`]) come here.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, oneshot};

/// How wide it is drawn, in points.
pub const WIDTH: u32 = 720;
/// The largest JPEG the server takes (`services/account/src/clone/pages.ts` `SHOT_MAX`).
pub const MOST_BYTES: usize = 400 * 1024;
/// A window that asked for work this long ago is still there (it may be drawing).
const THERE: Duration = Duration::from_secs(40);
/// A picture takes a second; one that does not come in this time is done without.
const PATIENCE: Duration = Duration::from_secs(20);

#[derive(Default)]
struct In {
    /// Windows waiting for work now.
    asking: usize,
    asked: Option<Instant>,
    work: VecDeque<Value>,
    answers: HashMap<String, oneshot::Sender<Vec<u8>>>,
}

/// Where pages wait to be drawn.
pub struct Shots {
    inner: Mutex<In>,
    more: Notify,
    patience: Duration,
}

impl Default for Shots {
    fn default() -> Shots {
        Shots::new(PATIENCE)
    }
}

/// One window waiting; gone with its request.
struct Asking<'a>(&'a Shots);

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        let mut g = self.0.lock();
        g.asking = g.asking.saturating_sub(1);
        g.asked = Some(Instant::now());
    }
}

/// A picture that is not waited for any more takes its work back.
struct Wanted<'a>(&'a Shots, String);

impl Drop for Wanted<'_> {
    fn drop(&mut self) {
        let mut g = self.0.lock();
        g.answers.remove(&self.1);
        g.work.retain(|w| w["request_id"] != self.1.as_str());
    }
}

impl Shots {
    /// `patience`: how long a picture is waited for.
    pub fn new(patience: Duration) -> Shots {
        Shots {
            inner: Mutex::new(In::default()),
            more: Notify::new(),
            patience,
        }
    }

    /// This computer's.
    pub fn desk() -> &'static Shots {
        static S: OnceLock<Shots> = OnceLock::new();
        S.get_or_init(Shots::default)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, In> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether a window is there to draw.
    pub fn there(&self) -> bool {
        let g = self.lock();
        g.asking > 0 || g.asked.is_some_and(|t| t.elapsed() < THERE)
    }

    /// Has a page drawn: a JPEG, or none (no window, it took too long, what came is no picture).
    pub async fn render(&self, html: &str) -> Option<Vec<u8>> {
        if !self.there() {
            return None;
        }
        let id = pocketpane_crypto::people::new_id("sr").ok()?;
        let (tx, rx) = oneshot::channel();
        let _wanted = Wanted(self, id.clone());
        {
            let mut g = self.lock();
            g.answers.insert(id.clone(), tx);
            g.work.push_back(json!({
                "event": "snapshot.render", "request_id": id, "html": html, "width": WIDTH,
                "javascript": false, "max_bytes": MOST_BYTES,
            }));
        }
        self.more.notify_waiters();
        tokio::time::timeout(self.patience, rx).await.ok()?.ok()
    }

    /// The window's: the next page to draw, waiting for one up to `wait`; none: ask again.
    pub async fn next(&self, wait: Duration) -> Option<Value> {
        {
            let mut g = self.lock();
            g.asking += 1;
            g.asked = Some(Instant::now());
        }
        let _asking = Asking(self);
        let until = tokio::time::Instant::now() + wait;
        loop {
            let mut more = std::pin::pin!(self.more.notified());
            more.as_mut().enable();
            if let Some(w) = self.lock().work.pop_front() {
                return Some(w);
            }
            tokio::time::timeout_at(until, more).await.ok()?;
        }
    }

    /// `snapshot.done`: the picture (`null`: the window could not draw it). False: nobody waits for
    /// it any more.
    pub fn done(&self, request_id: &str, jpeg_b64: Option<&str>) -> bool {
        let Some(tx) = self.lock().answers.remove(request_id) else {
            return false;
        };
        let jpeg = jpeg_b64
            .and_then(|b| STANDARD.decode(b).ok())
            .filter(|b| b.starts_with(&[0xff, 0xd8, 0xff]) && b.len() <= MOST_BYTES);
        match jpeg {
            Some(b) => tx.send(b).is_ok(),
            // Dropped: it goes on without one.
            None => true,
        }
    }
}
