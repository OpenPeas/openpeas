//! Language data for tasks handed from one person to another: the Chinese words the code
//! recognizes in what a window or a person wrote, and the names older versions wrote into files.
//! English (and CouchShip's own six-language words) live with the code or in
//! [`crate::clone::i18n::ask`].

/// Words that, alone or together, say a thing was checked without saying how, or nothing at all
/// ("tested", "no problem", "done", "fine"): a "how it was verified" made only of these says nothing.
pub const HOLLOW_ZH: &[&str] = &[
    "没验",
    "没有验",
    "没写",
    "没说",
    "验过",
    "验过了",
    "测过",
    "测过了",
    "测试过了",
    "测试通过",
    "试过",
    "试过了",
    "跑过",
    "跑过了",
    "看过",
    "看过了",
    "检查过了",
    "自测过了",
    "自测通过",
    "好了",
    "好的",
    "没问题",
    "没有问题",
    "可以",
    "可以了",
    "正常",
    "一切正常",
    "完成",
    "完成了",
    "做完了",
    "做好了",
    "通过了",
    "通过",
    "行",
];

/// "Already", put before such a word ("已测过", "已经通过"): taken off before looking it up.
pub const ALREADY_ZH: &[&str] = &["已经", "已"];

/// How "not verified" begins ("没有验证"): said by itself, it was not checked.
pub const NOT_VERIFIED_ZH: &str = "没有验";

/// "Not" / "never", the first character of a "how it was verified" that says it was not.
pub const NOT_ZH: char = '没';

/// What a "where" field says when it names no place ("not written", "not said", "none").
pub const NO_PLACE_ZH: &[&str] = &["没写", "没说", "无"];

/// How a window says it is stuck on something ("卡在 …"), beside CouchShip's own word.
pub const STUCK_ZH: &[&str] = &["卡在"];

/// The tag older versions wrapped the other side's words in (`<对方写的 from="…">`); task card files
/// already written into people's projects still have it.
pub const THEIRS_TAG_OLD: &str = "对方写的";

/// How a Chinese question about the contact's words begins ("要不要照{contact}的话改成……"): already
/// asked as theirs, so it is not wrapped again.
pub const CHANGE_AS_SAID_ZH: &str = "要不要照";
