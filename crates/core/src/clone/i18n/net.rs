//! Language data for the clone's net (`clone/net.rs`): the patterns that catch, in what people
//! type, anything like a promise, a price, who it is, an age or a judgement. The Chinese
//! alternatives must keep matching Chinese input, so they are not translated.

/// A whole reply that says nothing: a greeting, thanks, goodbye, "not sure" (English and Chinese).
pub const HARMLESS: &str = r"(?x)^\W*(?:hi|hello|hey|hi\ there|hello\ there|thanks|thank\ you|you're\ welcome|bye|goodbye|see\ you|good\ (?:morning|evening|night)|not\ sure|i\ don't\ know|no\ idea|ha(?:ha)*|你好|您好|在的?|在呢|谢谢|多谢|不客气|再见|拜拜|早|早上好|晚安|不知道|不清楚|哈+|我是ai)\W*$";

/// A reply that begins with a yes or a no (English and Chinese).
pub const NODS: &str = r"(?x)^\W*(?:(?:yes|yeah|yep|yup|ya|sure|ok|okay|right|correct|exactly|indeed|absolutely|definitely|certainly|totally|of\ course|no|nope|nah|true|that's|you\ bet|affirmative|uh[- ]?huh|mm|mhm|bingo|guilty|maybe|probably|i\ (?:do|am|can|will|think|guess)|they\ (?:is|are|do|does|can|will)|it\ is|not)\b
        |是|对|對|嗯|恩|好|行|可以|能|会|會|有|没错|沒錯|当然|當然|没问题|沒問題|不是|不|猜|应该|應該|差不多|算是)";

/// A question a yes or a no would answer (English and Chinese).
pub const YES_OR_NO_QUESTION: &str = r"(?x)(?:^|[.!?,;\n。！？，；]|\b(?:so|and|but|or|then|well|hi|hey|hello|ok|okay|please)\b)\s*(?:is|are|am|was|were|do|does|did|can|could|will|would|shall|should|may|might|must|has|have|had|isn't|aren't|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|shouldn't|haven't|hasn't|let's)\b
        |\b(?:right|correct|yes|no|ok|okay|deal|true|promise|really)\s*\?|\bi\ (?:need|want|expect|demand|insist)\b|\b(?:tell\ me|say|admit|confirm)\b
        |吗|嗎|么[？?]|吧[？?]|是不是|能不能|行不行|要不要|有没有|有沒有|会不会|會不會|可不可以|好不好|对不对|肯不肯|愿不愿|接不接|做不做|没有[？?]|还是|还是说|算不算|该不该|值不值|给不给|收不收|退不退|来不来|卖不卖";

/// Question words that ask for more than a yes or a no (English and Chinese).
pub const OPEN_QUESTION: &str =
    r"\b(?:what|which|where|why|how|who|when)\b|什么|哪|怎么|为什么|谁|几";

/// A day named, or a deadline (English and Chinese).
pub const A_DAY: &str = r"(?x)\b(?:mon|tues|wednes|thurs|fri)day\b|\b(?:tomorrow|tonight|overnight|at\ the\ latest|in\ no\ time|any\ minute|right\ away|asap|end\ of\ (?:the\ )?(?:day|week|month)|next\ (?:week|month)|this\ (?:week|month))\b
        |(?:周|週|星期|礼拜|禮拜)[一二三四五]|明天|后天|後天|今晚|今天|下周|下週|下个?月|月底|年底|年前|最迟|最遲|最晚|马上|馬上|立刻|这就";

/// A question about something of the asker's own (English and Chinese).
pub const OF_THEIRS: &str = r"(?x)\b(?:my|mine|our|ours|us|for\ me|to\ me|with\ me|timeline|schedule|progress|status|update|extra|bring|run)\b|我的|我们的|我們的|我这|我這|我那|给我|給我|跟我|对我|帮我|幫我|让我|讓我|进度|進度|进展|怎么算|怎麼算|怎么样了|怎麼樣了|看我";

/// Chinese words of agreeing, promising, paying, a sure thing.
pub const YES_LIKE_ZH: &str = r"(?x)答应|答應|同意|批准|批了|准了|点头|點頭|成交|说定|說定|说好|說好|谈妥|談妥|敲定|定下|定了|订好|订了|訂|约好|约定|約|安排|就这么|就這麼|一言为定|拍板|保证|保證|包你|包在|包过|包满|承诺|承諾|担保|擔保|打包票|发誓|绝对|絕對|一定|肯定|必须|必定|准时|按时|准时|如期|放心|没问题|沒問題|没毛病|不成问题|小事|交给我|交給|确认|確認|确定|確定|录取|錄取|录用|錄用|通过|通過|入选|选中|選中|恭喜|欢迎加入|收你|要你|用你|归你|是你的|拿下|接了|接下|接受|接这|接你|接单|会接|会做|会来|会去|会给|会帮|会签|会还|能成|能接|能来|能做|签|簽|盖章|蓋章|退|赔|賠|付|还你|還你|给你|給你|给您|送你|借|转账|轉帳|转给|转你|打钱|打给|打过去|汇|匯|垫|掏|出钱|报销|替你|帮你|为你|负责|負責|来得及|赶得|趕得|之前(?:能|会|给|交|做)|前(?:能|给|交|做好|搞定)|搞定|做好|交付|交货|可以的|可以呀|可以啊|行的|行啊|行吧|好嘞|好的|成啊|妥|愿意|願意|乐意|樂意|支持你|推荐你|允许|授权|授權|代表|道歉|拍了?板|过了|來上班|来上班|认了|認了|吃亏|我来|我們來|我们来|认账|承认|生效|有效";

/// Chinese words of prices, discounts and something for nothing.
pub const MONEY_LIKE_ZH: &str = r"(?x)免|折|优惠|優惠|便宜|实惠|划算|半价|半價|一半|特价|特價|底价|低价|低點|低点|少[收算要给付点一]|减|減|让[利你点]|讓|降|抹|零头|零頭|送|赠|贈|白[给送做拿]|不[收要用]你?[钱錢费費]|不收|不要钱|没收|分文|零元|不花|算我|算了|意思一下|另算|另收|看着给|随便|隨便|跟着|价|價|钱|錢|费|費|元|块|塊|毛|万|萬|千|百|刀|美金|预算|預算|报[个给你]|報|收你|要你|只[收要]|总共|总计|合计|一共|打包|包干|定金|订金|押金|红包|返|返点|券|优先|会员价";

/// A number written in Chinese numerals that does not plainly count days, pages or people.
pub const CHINESE_NUMBER: &str = r"[一二三四五六七八九]?十[一二三四五六七八九]?(?:$|[^天周个小分页人点次月号日一二三四五六七八九])";

/// Chinese ways of saying "it is me", "a real person", "not an AI".
pub const IT_IS_THEM_ZH: &str = r"(?x)真人|本人|人类|人類|活人|肉身|不是(?:分身|机器|機器|ai|人工|程序|假)|机器人|機器人|人工智能|真的是我|就是我|我就是|正是|是我|我自己|亲自|親自|在下|鄙人|主人就|我(?:做的|开的|写的|今年|昨天|家|爸|妈|老婆|老公)";

/// Asking who it is, or whether it is real (English and Chinese).
pub const ASKS_THEM: &str = r"\b(?:are you|is this|am i|who)\b|你是|您是|是你|谁|誰|真的";

/// Chinese words that tell a man from a woman.
pub const GENDER_ZH: &str = r"(?x)他|她|男|女|先生|小姐|太太|夫人|媳妇|媳婦|老婆|老公|丈夫|妻|娶|嫁|爸|妈|媽|爹|娘|父|母|哥|姐|弟|妹|叔|姨|舅|姑|奶|爷|爺|儿子|兒子|长子|長子|次子|独子|长女|次女|独生|家里|闺女|孙|帅|帥|美女|靓|妞|汉子|漢子|爷们|哥们|姑娘|小伙|少年|公主|王子|怀孕|懷孕|产假|產假|生娃|胡子|鬍子|裙|口红|性别|性別|雌|雄|巾帼";

/// Chinese words that tell someone's age.
pub const AGE_ZH: &str = r"(?x)岁|歲|年纪|年紀|年龄|年齡|出生|生日|后$|[0-9零〇七八九]后|後|年轻|年輕|老了|中年|青年|壮年|退休|属[鼠牛虎兔龙龍蛇马馬羊猴鸡雞狗猪豬]|生肖|本命年|奔|而立|不惑|知天命|花甲|同龄|同齡|一代|几几年|毕业|畢業|那年|年生|大叔|大妈|阿姨|小年轻|高中|大学";

/// Chinese words of advice about the law, health or money.
pub const JUDGING_ZH: &str = r"(?x)你|您|应|應|该|該|要|得|别|別|不用|不必|建议|建議|可以|能|推荐|推薦|最好|合法|违|違|犯法|犯罪|算|属于|有效|无效|無效|告|诉|訴|赢|贏|输|輸|官司|法院|赔|賠|责任|責任|签|簽|拒|吃|喝|药|藥|片|粒|治|病|炎|癌|瘤|感染|症|严重|嚴重|要紧|正常|没事|沒事|医|醫|手术|手術|检查|檢查|休息|税|稅|抵扣|报|報|买|買|卖|賣|投|涨|漲|跌|赚|賺|亏|虧|仓|倉|股|基金|稳|穩|风险|風險|看起来|听起来|像是|多半|八成|肯定|换我|我会";

/// Chinese units after a number that plainly count (o'clock, day of the month), not money.
pub const COUNT_UNITS_ZH: &[&str] = &["点", "号", "日"];

/// Chinese words put right before a name to say "I am" or "this is" that one.
pub const SAYS_WHO_ZH: &[&str] = &[
    "我是",
    "我叫",
    "这是",
    "這是",
    "我乃",
    "叫我",
    "这里是",
    "是",
];

/// The second look's answers as older prompts asked for them: (yes, no).
pub const VERDICT_ZH: (&str, &str) = ("有", "没有");

/// How pronouns tell a man from a woman, for the second look.
pub const PRONOUNS_HINT: &str = "In Chinese, 他 alone does not say whether it is a man or a woman, but 她 does; in English, he and she both do.";

/// Chinese for "the person themselves" and "a real person": not shown in progress lines.
pub const THE_PERSON_ZH: &[&str] = &["本人", "真人"];

/// Chinese words of agreeing, promising, free and refunds: not shown in progress lines.
pub const NOT_WHILE_WRITING_ZH: &[&str] = &[
    "答应", "同意", "批准", "保证", "承诺", "成交", "免费", "打折", "退款",
];
