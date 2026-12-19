//! Room for tests that judge by the wall clock. Their limits are set for a developer's machine; a shared
//! CI runner (GitHub sets `CI`) is slower and busy with other jobs, so there every such limit gets the
//! same factor. Only two kinds of limit use it: a pure speed budget ("a state read takes under 0.5 s")
//! and the longest a test waits for something that should come (it stops as soon as it does). A limit
//! that is itself the thing tested ("returns before the full 10-second timeout") is not scaled: more
//! room would stop it from showing anything.

use std::time::Duration;

/// 5 on a CI runner, 1 elsewhere.
pub fn factor() -> u32 {
    if std::env::var_os("CI").is_some() {
        5
    } else {
        1
    }
}

/// A time limit with the room this machine gets.
pub fn scaled(d: Duration) -> Duration {
    d * factor()
}

/// A number of polling rounds with the room this machine gets.
pub fn tries(n: usize) -> usize {
    n * factor() as usize
}
