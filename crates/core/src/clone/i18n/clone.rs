//! Language data for the clone's main module (`clone/mod.rs`): words it recognises in what the
//! server and the model write.

/// How the account server says a field is not one it knows, in a 400's message (it writes Chinese;
/// an English wording is matched too, lowercased).
pub const UNKNOWN_FIELD: &[&str] = &["不认识", "unknown field"];

/// The Chinese word for "clone", and "I am {who}'s": together, the clone said who it is.
pub const CLONE_WORD_ZH: &str = "分身";
/// See [`CLONE_WORD_ZH`]; `{who}` is the person's name.
pub const I_AM_WHOS_ZH: &str = "我是{who}的";
