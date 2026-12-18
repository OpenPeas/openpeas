//! Language data for [`crate::engine`].

/// Words a window uses to ask about merging, in the six languages of the app, in lower case. Not
/// the Chinese word for "submit" or the English one: a form is submitted too.
pub const MERGE_WORDS: [&str; 12] = [
    "合并",
    "合进",
    "合入",
    "合到",
    "合回",
    "并进",
    "并入",
    "merg",
    "マージ",
    "병합",
    "머지",
    "fusion",
];
