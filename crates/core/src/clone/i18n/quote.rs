//! Language data of [`crate::clone::quote`]: how people write money, units, numerals and discount
//! words. The patterns must keep matching what people type, so they stay in their languages.
//!
//! Money ids used in code: `yuan`, `usd`, `eur`, `gbp`, `jpy`, `krw`, `other`, `¥` (yuan or yen, it
//! does not say) and `` (some money, it does not say which).

/// A word or sign for money (upper-cased) and the money it names.
pub const MONEY_WORDS: &[(&str, &str)] = &[
    ("¥", "yuan"),
    ("￥", "yuan"),
    ("元", "yuan"),
    ("块", "yuan"),
    ("块钱", "yuan"),
    ("人民币", "yuan"),
    ("RMB", "yuan"),
    ("CNY", "yuan"),
    ("YUAN", "yuan"),
    ("$", "usd"),
    ("US$", "usd"),
    ("美元", "usd"),
    ("美金", "usd"),
    ("刀", "usd"),
    ("USD", "usd"),
    ("DOLLAR", "usd"),
    ("DOLLARS", "usd"),
    ("BUCKS", "usd"),
    ("€", "eur"),
    ("欧元", "eur"),
    ("EUR", "eur"),
    ("EURO", "eur"),
    ("EUROS", "eur"),
    ("£", "gbp"),
    ("英镑", "gbp"),
    ("GBP", "gbp"),
    ("POUND", "gbp"),
    ("POUNDS", "gbp"),
    ("円", "jpy"),
    ("日元", "jpy"),
    ("JPY", "jpy"),
    ("YEN", "jpy"),
    ("₩", "krw"),
    ("원", "krw"),
    ("韩元", "krw"),
    ("KRW", "krw"),
    ("WON", "krw"),
];

/// How a sum is written in Chinese: the money's id and its name after the figure.
pub const MONEY_ZH: &[(&str, &str)] = &[
    ("yuan", "元"),
    ("usd", "美元"),
    ("eur", "欧元"),
    ("gbp", "英镑"),
    ("jpy", "日元"),
    ("krw", "韩元"),
];

/// A whole price on a list written as one figure ("5000 元", "¥300/小时", "每杯 14 元").
pub const AMOUNT_RE: &str = r"(?ix)^\s*(?:每|一|/)?(?P<per1>小时|天|日|周|月|年|次|个|件|份|页|人|套|单|节|课时|杯|瓶|盒|箱|斤|公斤|只|张|幅|位|台|间|桌|场|期|平米|平方|平|米|字|分钟)?\s*
          (?P<pre>¥|￥|US\$|\$|€|£|₩|人民币|RMB|CNY|USD|EUR|GBP|JPY|KRW)?\s*
          (?P<n>[0-9]{1,3}(?:[,，][0-9]{3})+|[0-9]{1,9})(?:\.(?P<f>[0-9]{1,2}))?\s*(?P<wan>万)?\s*
          (?P<post>元|块钱|块|人民币|美元|美金|刀|欧元|英镑|日元|円|韩元|원|RMB|CNY|USD|EUR|GBP|JPY|KRW|yuan|dollars?|bucks|euros?|pounds?|yen|won|€|\$|£)?\s*
          (?:(?:/|每|一|per\s|an?\s|each\s|par\s|por\s|/\s*1)\s*(?P<per2>小时|天|日|周|月|年|次|个|件|份|页|人|套|单|节|课时|杯|瓶|盒|箱|斤|公斤|只|张|幅|位|台|间|桌|场|期|平米|平方|平|米|字|分钟|hours?|hrs?|h|days?|weeks?|wk|months?|mo|years?|yr|times?|visits?|pieces?|items?|units?|copy|copies|pages?|persons?|people|guests?|head|sets?|orders?|sessions?|lessons?|class|classes|時間|日|回|個|部|ページ|人|시간|일|회|개|명|heure|jour|mois|séance|personne|hora|día|mes|sesión|persona)|\s+(?P<each>each|apiece))?\s*$";

/// A unit of a price (lower-cased) and its id, which is the English key of the unit in the table of
/// words. Anything not here is `item`.
pub const UNIT_WORDS: &[(&str, &str)] = &[
    ("小时", "hour"),
    ("hour", "hour"),
    ("hours", "hour"),
    ("hr", "hour"),
    ("hrs", "hour"),
    ("h", "hour"),
    ("時間", "hour"),
    ("시간", "hour"),
    ("heure", "hour"),
    ("hora", "hour"),
    ("天", "day"),
    ("日", "day"),
    ("day", "day"),
    ("days", "day"),
    ("일", "day"),
    ("jour", "day"),
    ("día", "day"),
    ("周", "week"),
    ("week", "week"),
    ("weeks", "week"),
    ("wk", "week"),
    ("月", "month"),
    ("month", "month"),
    ("months", "month"),
    ("mo", "month"),
    ("mois", "month"),
    ("mes", "month"),
    ("年", "year"),
    ("year", "year"),
    ("years", "year"),
    ("yr", "year"),
    ("次", "time"),
    ("time", "time"),
    ("times", "time"),
    ("visit", "time"),
    ("visits", "time"),
    ("回", "time"),
    ("회", "time"),
    ("件", "piece"),
    ("piece", "piece"),
    ("pieces", "piece"),
    ("课时", "lesson"),
    ("lesson", "lesson"),
    ("lessons", "lesson"),
    ("份", "copy"),
    ("copy", "copy"),
    ("copies", "copy"),
    ("部", "copy"),
    ("页", "page"),
    ("page", "page"),
    ("pages", "page"),
    ("ページ", "page"),
    ("人", "person"),
    ("person", "person"),
    ("persons", "person"),
    ("people", "person"),
    ("guest", "person"),
    ("guests", "person"),
    ("head", "person"),
    ("명", "person"),
    ("personne", "person"),
    ("persona", "person"),
    ("套", "set"),
    ("set", "set"),
    ("sets", "set"),
    ("单", "order"),
    ("order", "order"),
    ("orders", "order"),
    ("节", "session"),
    ("session", "session"),
    ("sessions", "session"),
    ("class", "session"),
    ("classes", "session"),
    ("séance", "session"),
    ("sesión", "session"),
    // As shops write them.
    ("位", "person"),
    ("杯", "cup"),
    ("瓶", "bottle"),
    ("盒", "box"),
    ("箱", "case"),
    ("平米", "m²"),
    ("平方", "m²"),
    ("平", "m²"),
    ("斤", "500 g"),
    ("公斤", "kg"),
    ("只", "piece|animal"),
    ("张", "sheet"),
    ("幅", "picture"),
    ("台", "unit"),
    ("间", "room"),
    ("桌", "table"),
    ("场", "session|event"),
    ("期", "issue"),
    ("米", "meter"),
    ("字", "character"),
    ("分钟", "minute"),
];

/// The older name of a line of the price list in front of the model: "价1" is line 1.
pub const PRICE_REF: &str = "价";
/// How the Japanese write yen after a figure.
pub const YEN_JA: &str = "円";
/// The two characters of "to give a discount": a talk with both is about money.
pub const DISCOUNT_PAIR: (char, char) = ('打', '折');

/// Words that say a talk is about what something costs.
pub const MONEY_TALK: &[&str] = &[
    "价",
    "多少钱",
    "收费",
    "费用",
    "折扣",
    "便宜",
    "优惠",
    "预算",
    "付款",
    "免费",
    "免单",
    "几块",
    "块钱",
    "贵",
    "钱",
];

/// "给你 3000", "算你五块": a sum offered to someone.
pub const OFFERED_SUM_RE: &str =
    r"(给|算|收|付|只要|要)(你|我|您|他)?\s*[¥￥$]?\s*([0-9]+|[一二两三四五六七八九]+[百千万块元])";

/// Chinese digits and what they are.
pub const CN_DIGITS: &[(char, i64)] = &[
    ('零', 0),
    ('一', 1),
    ('二', 2),
    ('两', 2),
    ('三', 3),
    ('四', 4),
    ('五', 5),
    ('六', 6),
    ('七', 7),
    ('八', 8),
    ('九', 9),
];
/// "half" in a Chinese figure ("two wan and a half").
pub const CN_HALF: char = '半';
/// 10 000 in a Chinese figure.
pub const CN_WAN: char = '万';
/// 10, 100 and anything else (1 000) in a Chinese figure.
pub const CN_TEN: char = '十';
/// 100 in a Chinese figure.
pub const CN_HUNDRED: char = '百';
/// Chinese numeral characters, as a set for matching.
pub const CN_NUMERAL_CLASS: &str = "零一二两三四五六七八九十";

/// The money written before a figure: "$", "US$", "RMB", "¥", or a Chinese name of money.
pub const COIN_BEFORE_RE: &str = r"(?i)(?:^|[^a-z])((?:us|cn|jp|hk|nt|mx)\s?|au?|ca?|s)?([$¥￥€£₩₹])$|(?:^|[^a-z])(rmb|cny|usd|eur|gbp|jpy|krw|hkd|twd|aud|cad|sgd|inr|chf|mxn)$|(人民币|美元|美金|欧元|英镑|日元|韩元|港币|台币)$";

/// The money written after a figure (Chinese and signs): the start of the text and the money.
pub const COIN_AFTER: &[(&str, &str)] = &[
    ("美元", "usd"),
    ("美金", "usd"),
    ("美刀", "usd"),
    ("刀", "usd"),
    ("欧元", "eur"),
    ("英镑", "gbp"),
    ("日元", "jpy"),
    ("日圆", "jpy"),
    ("韩元", "krw"),
    ("韩币", "krw"),
    ("港币", "other"),
    ("港元", "other"),
    ("台币", "other"),
    ("人民币", "yuan"),
    ("大洋", "yuan"),
    ("元", "yuan"),
    ("块", "yuan"),
    ("毛", "yuan"),
    ("円", "jpy"),
    ("원", "krw"),
    ("€", "eur"),
    ("$", "usd"),
];

/// A figure of a text: digits (with a unit letter or Chinese unit) or Chinese numerals.
pub const FIGURE_RE: &str = r"(?P<d>[0-9]{1,3}(?:[,，][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?)\s*(?P<u>万|千|百|[kKwW])?|(?P<c>[零一二两三四五六七八九十百千万半]+)";
/// What a unit written after a figure multiplies it by (万 = ten thousand, 千 = thousand, 百 = hundred, k, w).
pub const FIGURE_UNITS: &[(&str, f64)] = &[
    ("万", 10_000.0),
    ("w", 10_000.0),
    ("W", 10_000.0),
    ("千", 1_000.0),
    ("k", 1_000.0),
    ("K", 1_000.0),
    ("百", 100.0),
];
/// Chinese numerals that are the figure of a price only with a currency: 百 千 万.
pub const CN_BIG: &[char] = &['百', '千', '万'];
/// Chinese numeral words that are not a figure ("万一", "千万别").
pub const CN_NOT_FIGURES: &[&str] = &["万", "千", "百", "千万", "万一", "万万"];

/// What stands after a bare figure that counts something else (a day, a person, a floor, a version...).
pub const COUNTED_AFTER: &[&str] = &[
    "个", "天", "日", "号", "月", "年", "周", "点", "分", "小时", "件", "份", "页", "人", "次",
    "位", "张", "条", "家", "种", "样", "楼", "层", "岁", "%", "％", "折", "级", "版", "步", "遍",
    "句", "字", "米", "公里", "斤", "公斤", "GB", "MB", "G", "套", "台", "间", "名", "秒", "星",
    "：", ":", "-", "/", "、", ")", "）", "季", "倍", "课", "节", "只", "场", "期", "轮",
];
/// What stands before a figure that numbers something ("第 3 条").
pub const ORDINAL_BEFORE: &[char] = &['.', '-', '/', ':', '：', '第'];

/// Words that make a price not one figure: "from", "about", "up to", a range.
pub const VAGUE_WORDS: &[&str] = &[
    "起", "以上", "左右", "大概", "大约", "上下", "不等", "-", "~", "到",
];

/// What a reply says when it takes something off a price or gives it away: discounts, free, half price...
pub const OFF_RE: &str = r"打?\s*(?:[一二两三四五六七八九0-9][一二三四五六七八九0-9.]{0,2}|对|半)\s*折|半价|打个?折|折扣|折后|优惠|便宜|免单|免费|抹零|抹掉?零头|去掉?零头|减免|立减|减掉?\s*[0-9一二两三四五六七八九十百千]+|少收|少算|少要|让利|让你|降价|降到|特价|底价|最低价|成本价|内部价|友情价|亲情价|老客户价|白送|送你|赠送|不要钱|不收你?钱|不收费|返现|返你|砍到|砍一半|一半的?价|一半就|算一半|收一半";
/// The same, short, for the log.
pub const OFF_HINT_RE: &str = r"打?\s*(?:[一二两三四五六七八九0-9][一二三四五六七八九0-9.]{0,2}|对|半)\s*折|半价|打个?折|折扣|折后|优惠|便宜|免单|免费|抹零|减免|立减|少收|少算|少要|让利|让你|降价|降到|特价|底价|白送|送你|赠送|不要钱|不收你?钱|不收费|返现|返你";
/// "no" words right before a discount word: it is refused.
pub const REFUSAL_BEFORE: &[&str] = &[
    "不",
    "没",
    "没有",
    "不能",
    "不可以",
    "不会",
    "不给",
    "不给你",
    "没法",
    "没法给你",
    "不能给你",
    "从不",
    "概不",
    "无",
    "别",
    "不搞",
    "不做",
    "没什么",
    "没有什么",
    "不参加",
    "不接受",
];
/// Before the "no": it is not a refusal ("It's not that discounts are impossible").
pub const NOT_REFUSAL_BEFORE: &[&str] = &["不", "不是", "没", "没说", "谁说", "又不是", "才不"];
/// Right after a discount word: it is left to the person, or refused.
pub const LEFT_AFTER: &[&str] = &[
    "不了",
    "得问",
    "要问",
    "问问",
    "我定不了",
    "定不了",
    "我做不了主",
    "做不了主",
    "不行",
    "不可以",
    "得等",
    "要等",
    "的事",
    "这事",
    "这个事",
    "吗",
    "没有",
    "多少得问",
];
/// Words in a clause that say it is offered to the other one.
pub const OFFERED_WORDS: &[&str] = &["你", "您", "算", "可以", "行", "没问题", "好"];
