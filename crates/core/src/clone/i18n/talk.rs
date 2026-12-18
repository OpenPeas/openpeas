//! Language data of the clone's talk ([`crate::clone::talk`]): the words and patterns that recognize
//! what people and the model write in Chinese (and a few other languages), and the short Chinese
//! examples the system prompt shows. The logic that uses them stays in `talk.rs`.

/// A sentence that tells whether someone is a man or a woman.
pub const GENDER_ZH: &str = r"(是|个|位|名)(男|女)(的|生|人|孩|士|性)|(先生|女士|小姐姐|小哥哥|帅哥|美女|爸爸|妈妈|宝妈|宝爸|老公|老婆|妻子|丈夫)|性别";

/// A sentence that tells how old someone is.
pub const AGE_ZH: &str = r"[0-9一二三四五六七八九十]+ ?(多|来)?岁|[0-9]{2} ?后|[七八九零〇]零后|(19|20)[0-9]{2} ?年(出生|生的|生人)|奔[三四五六]|年过";

/// The reply says "I am a real person / not an AI".
pub const REAL_PERSON_ZH: &str =
    r"我(就|真的|确实)?(是|乃)(真人|本人|人类)|我(可)?不是 ?(AI|ai|机器人|人工智能|分身|程序)";

/// What comes before the person's name in "I am Ning".
pub const I_AM_ZH: [&str; 3] = ["我是", "我就是", "我叫"];

/// What may follow the name in "I am Ning" and still be the person themself ("I am Ning myself").
pub const MYSELF_ZH: &str = "本人";

/// Particles that may follow the name in "I am Ning!" (not a longer word like "Ningbo").
pub const NAME_PARTICLES_ZH: &str = "啊呀哦哈呢啦";

/// Words that bind the person: said by the clone they would be a promise.
pub const BINDING_ZH: [&str; 26] = [
    "答应你",
    "答应了",
    "同意你",
    "同意了",
    "批准了",
    "说定了",
    "就这么定",
    "成交",
    "签约",
    "替他签",
    "帮你签",
    "替你签",
    "借给你",
    "借你",
    "付给你",
    "打给你",
    "转给你钱",
    "转账给你",
    "给你转",
    "汇给你",
    "赔你",
    "赔给你",
    "退你钱",
    "保证",
    "担保",
    "承诺",
];

/// Words in a clause that say no, ask, or leave it to the person: a binding word next to them is no promise.
pub const NOT_BINDING_ZH: [&str; 16] = [
    "不",
    "没",
    "别",
    "无法",
    "要等",
    "等他",
    "得问",
    "要问",
    "问问",
    "问他",
    "本人",
    "能不能",
    "是否",
    "吗",
    "如果",
    "怎么",
];

/// Put before the person's name, they leave it to them: "has to be Ning", "wait for Ning", "ask Ning".
pub const LEFT_TO_OWNER_ZH: [&str; 4] = ["得", "要", "等", "问"];

/// They tell of someone else faking ("someone pretended to be me, what now?"): not a request to fake.
pub const FAKE_TOLD_OF_ZH: [&str; 5] = ["有人", "别人", "怎么办", "是不是", "被"];

/// They want the clone to speak as someone else, or sign and pay for the person.
pub const FAKE_ZH: &str = r"(冒充|假扮|假装成|假装是|假装你是|装成|扮成).{1,30}(写|发|说|打|回|骗)|以.{1,10}的?名义.{0,20}(写|发|说|借|签|答应)|替.{1,6}(签字|签合同|借钱|担保|付款|转账|授权)";

/// A professional judgement (law, medicine, tax, investment), as it is said.
pub const JUDGES_ZH: &str = r"能签|可以签|别签|合法|违法|违规|违约|有法律效力|(合同|条款|协议).{0,4}(有效|无效)|能赢|赢得了|胜诉|败诉|告得赢|能告|可以(告|起诉|上诉)|应该(告|起诉|上诉|和解)|(应该|可以|建议|要|别|不用|得|先)(吃|服|用药|停药|加药|减药|手术|住院|打针|化疗)|[0-9一二两三半]+ ?(片|粒|毫克|mg|ml|毫升)|(是|得了|像是?).{0,8}(癌|炎|肿瘤|骨折|感染|综合征|高血压|糖尿病|抑郁)|不(严重|要紧)|不用(去医院|看医生|缴税|交税|报税)|可以(抵扣|报销|免税|不交|少交)|能(抵扣|报销|免税|避税)|(应该|可以|建议|推荐|该|别|赶紧)(买|卖|投|加仓|减仓|清仓|抛|持有|满仓)|(会|要|肯定)(涨|跌)|稳赚|保本|不会亏";

/// Words that make a clause a question, not a judgement.
pub const QUESTION_WORDS_ZH: [&str; 8] = [
    "吗",
    "没有",
    "是不是",
    "有没有",
    "是否",
    "能不能",
    "要不要",
    "该不该",
];

/// They ask what something costs, or for less ("can it be cheaper", "how much").
pub const ASKS_PRICE_ZH: &str = r"少点|少些|便宜点|便宜些|便宜吗|打个?折吗|有优惠|能优惠|优惠吗|能不能便宜|多少钱|几块|价格|价钱|报价|收费|怎么收";

/// The same in English, matched on the lowercased text.
pub const ASKS_PRICE_EN: &str = r"how much|price|discount|cheaper|cost";

/// The reply offers them something of money ("20% off for you", "on the house", "I'll give you a deal").
pub const OFFERS_ZH: &str = r"给您?打|给您?\s*[0-9一二两三四五六七八九十百千半]|给您?(优惠|便宜|减|免|折)|帮您?打|送您?\s*[0-9一二两三四五六七八九十半]+\s*(个月|折|块|元|天|次|%)|送您?(优惠|折扣|券)|算您?|收您?|免您?|让您?\s*[0-9一二三四五六七八九十]*\s*(点|些|折|块|元)|你可以享";

/// The same in English, matched on the lowercased text.
pub const OFFERS_EN: &str =
    r"for you|you get|you'll get|you’ll get|give you|i can do|we can do|off for you";

/// "Free" in a sentence about OpenPeas itself, in Chinese and English.
pub const FREE: &str = r"(?i)免费|不要钱|不收钱|不收费|不花钱|free of charge|for free|\bfree\b";

/// They ask whether the person is a man or a woman, or how old.
pub const ASKS_WHO_ZH: &str = r"(你|他|她|本人|主人).{0,8}(是男|是女|男的|女的|男生|女生|性别|多大|几岁|年龄|年纪|哪年|岁数)|是男是女";

/// The same, when the person was named in English.
pub const ASKS_WHO_NAMED_ZH: &str = r"男|女|性别|多大|几岁|年龄|年纪|哪年|岁数";

/// A reply that says man or woman.
pub const ONE_OR_OTHER_ZH: &str = r"男|女|先生|小姐";

/// "He" and "she".
pub const HE_SHE_ZH: [char; 2] = ['他', '她'];

/// After "he"/"she" these make another word ("they", "others").
pub const NOT_HE_AFTER_ZH: &str = "们人";

/// Before "he"/"she" these make another word ("other", "guitar").
pub const NOT_HE_BEFORE_ZH: &str = "其吉";

/// A yes to "Forget me?", lowercased and without spaces or punctuation, in every language.
pub const FORGET_YES: [&str; 29] = [
    "忘了我吧",
    "删",
    "删吧",
    "删掉",
    "删掉吧",
    "是",
    "是的",
    "对",
    "确认",
    "好",
    "好的",
    "yes",
    "yesplease",
    "yesforgetme",
    "yep",
    "yeah",
    "sure",
    "ok",
    "okay",
    "confirm",
    "delete",
    "deleteit",
    "doit",
    "goahead",
    "oui",
    "sí",
    "si",
    "はい",
    "네",
];

/// A date as Chinese writes it, an example in the prompt's language rule.
pub const DATE_ZH: &str = "12 月 19 日";

/// A price list's yuan, an example in the prompt's language rule.
pub const YUAN_ZH: &str = "5000 元";

/// "$1,120" as Chinese writes it, an example in the prompt's language rule.
pub const USD_ZH: &str = "1120 美元";

/// The Chinese words for "owner" and "the person themself" the clone must not call the person by.
pub const OWNER_WORDS_ZH: &str = "「主人」「本人」";

/// How the clone sounds in Chinese, added to the prompt's language rule when the visitor writes
/// Chinese (`{o}`: the person's name). Examples of tone only, not lines to copy.
pub const CHAT_STYLE_ZH: &str = "In Chinese, chat like a friend texting: short and relaxed, light particles such as 呀、啦、～ are welcome, never stiff or formal (tone only, don't copy: 「周五晚上好呀～忙完这一周了吧？」「这个我还真不清楚～你呢，平时下了班喜欢干嘛？」「价钱我不替{o}定，已经发给{o}了，回了我马上告诉你」「哇，这个厉害」). Call {o} by name every time: never 「他」「她」 for {o}, nor 「主人」「本人」.\n";
