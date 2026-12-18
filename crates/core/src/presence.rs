//! Whether the person is at the computer, and keeping it awake (C19): moved the keyboard or mouse
//! in the last few minutes → at the computer, the phone gets no push (the Mac tells them itself);
//! after that, whatever was not pushed is. While a task runs the Mac does not go to sleep (a closed
//! lid still does).

/// No keyboard or mouse for this long → away.
pub const AWAY_AFTER_MS: u64 = 180_000;

/// The idle time `ioreg -c IOHIDSystem` reports (`HIDIdleTime`, nanoseconds), in ms.
pub fn idle_ms(ioreg: &str) -> Option<u64> {
    ioreg
        .lines()
        .find(|l| l.contains("\"HIDIdleTime\" ="))
        .and_then(|l| l.rsplit('=').next())
        .and_then(|n| n.trim().parse::<u64>().ok())
        .map(|ns| ns / 1_000_000)
}

/// At the computer: idle less than [`AWAY_AFTER_MS`]. Unknown counts as away (the phone still hears).
pub fn at_computer(idle: Option<u64>) -> bool {
    idle.is_some_and(|ms| ms < AWAY_AFTER_MS)
}

/// When to ask for the "things need you" push (`POST /v1/push/notify`, `count` 1 to 99).
#[derive(Debug, Default)]
pub struct Notifier {
    last: usize,
    unpushed: bool,
}

impl Notifier {
    /// `waiting` cards now; `present`: at the computer. The count to push, or nothing.
    pub fn next(&mut self, waiting: usize, present: bool) -> Option<u8> {
        if waiting > self.last {
            self.unpushed = true;
        }
        if waiting == 0 {
            self.unpushed = false;
        }
        self.last = waiting;
        if self.unpushed && !present {
            self.unpushed = false;
            return Some(waiting.min(99) as u8);
        }
        None
    }
}

/// When to start or stop `caffeinate -i`: `Some(true)` start, `Some(false)` stop.
#[derive(Debug, Default)]
pub struct KeepAwake {
    on: bool,
}

impl KeepAwake {
    /// `running`: some task is at work.
    pub fn next(&mut self, running: bool) -> Option<bool> {
        if running == self.on {
            return None;
        }
        self.on = running;
        Some(running)
    }
}

use std::sync::atomic::AtomicBool;

/// Settings the Mac UI can change while running (`setKeepAwake`, `setPresenceQuiet`); the daemon
/// starts them from its config.
pub static KEEP_AWAKE: AtomicBool = AtomicBool::new(true);
/// No phone push while the person is at the computer.
pub static QUIET_WHEN_PRESENT: AtomicBool = AtomicBool::new(true);
/// The system would not keep the Mac awake last time it was asked (settings says "This computer does not let
/// CouchShip prevent sleep").
pub static KEEP_AWAKE_REFUSED: AtomicBool = AtomicBool::new(false);

/// Starts the keep-awake helper (`caffeinate -i` in the daemon); one that cannot start is a
/// refusal, one that starts clears it.
pub fn keep_awake_with(cmd: &str, args: &[&str]) -> Option<tokio::process::Child> {
    use std::sync::atomic::Ordering::Relaxed;
    match tokio::process::Command::new(cmd)
        .args(args)
        .kill_on_drop(true)
        .spawn()
    {
        Ok(c) => {
            KEEP_AWAKE_REFUSED.store(false, Relaxed);
            Some(c)
        }
        Err(e) => {
            eprintln!("core: keep awake: {e}");
            KEEP_AWAKE_REFUSED.store(true, Relaxed);
            None
        }
    }
}

/// Whether the helper still runs; one that quit (the system said no) is a refusal and is dropped.
pub fn still_awake(child: &mut Option<tokio::process::Child>) -> bool {
    use std::sync::atomic::Ordering::Relaxed;
    let Some(c) = child else { return false };
    match c.try_wait() {
        Ok(None) => true,
        _ => {
            KEEP_AWAKE_REFUSED.store(true, Relaxed);
            *child = None;
            false
        }
    }
}
