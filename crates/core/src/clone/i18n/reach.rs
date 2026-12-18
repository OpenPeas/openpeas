//! Language data for telling people what the owner said (`clone/reach.rs`).

/// More ways to say "stop sending me updates" in Chinese, punctuation and spaces left out.
pub const STOP_WORDS_ZH: &[&str] = &["别再给我发通知了", "别给我发通知"];

/// The Chinese "I": in a sentence written out for the owner it means the owner.
pub const I_ZH: char = '我';
/// After [`I_ZH`] it makes "we": that one stays.
pub const PLURAL_ZH: char = '们';
/// Before [`I_ZH`] they make words of their own ("自我", "本我"): those stay.
pub const NOT_I_BEFORE_ZH: [char; 2] = ['自', '本'];
