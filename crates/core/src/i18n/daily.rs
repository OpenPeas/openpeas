//! Language data for [`crate::daily`].

/// Labels the daily task sometimes puts at the start of `detail` instead of writing `why`: the
/// Chinese ones the older (Chinese) prompt's words led to, and the English ones.
pub const WHY_LABELS: [&str; 6] = [
    "为什么今天做：",
    "为什么今天该做：",
    "为什么：",
    "Why today: ",
    "Why today:",
    "Why: ",
];
