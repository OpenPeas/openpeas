//! Language data for the person's files (`clone/materials.rs`).

/// What numbers the pieces of a text ("第 3 段", "(4)", "2.", "①"), in Chinese and with digits:
/// left out when telling whether something was copied.
pub const PIECE_NUMBERS: &str = r"第 ?[0-9一二三四五六七八九十百]+ ?[段句部页条行章节]|[(（][0-9一二三四五六七八九十]{1,3}[)）]|(?m:^|[\s。；;，,])[0-9]{1,3} ?(?:[)）、：:]|\.(?:\s|$))|[①-⑳]";
