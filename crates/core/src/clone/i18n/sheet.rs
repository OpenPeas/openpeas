//! Language data of [`crate::clone::sheet`]: the words that tell what a line of a sheet is about.
//! The patterns must keep matching what people type, so they stay in their languages.

/// A label of a line about how many, when, where, how to reach them (all six languages).
pub const COUNTS_SOMETHING_RE: &str = r"(?x)\b(?:name|people|persons?|guests?|adults?|kids?|children|child|party|group|head\ ?count|how\ many|how\ long|number|no|qty|quantity|count|dates?|days?|when|times?|hours?|start|end|arriv\w*|depart\w*|check-?(?:in|out)|duration|length|phones?|tel|telephone|mobile|cell|contact|whatsapp|wechat|line|address|street|where|place|location|zip|post(?:al)?(?:\ ?code)?|room|unit|apt|suite|floor|table|seats?|age|ages|birthday|birth|size|height|weight|width|shoe|id|code|flight|train|order|version|year|grade|class|email|e-mail
        |personnes?|dates?|heures?|jours?|t[ée]l[ée]phone|adresse|[âa]ge|taille|personas?|fechas?|horas?|d[íi]as?|tel[ée]fono|direcci[óo]n|edad|talla)\b
        |人数|几个人|几位|多少人|人|数量|个数|几个|日期|哪天|日子|时间|几点|多久|什么时候|电话|手机|微信|联系|号码|地址|地点|哪里|门牌|邮编|房间|房号|桌|座|年龄|年纪|岁|生日|尺寸|尺码|身高|体重|鞋码|编号|单号|航班|车次|年级|班|名字|姓名|邮箱
        |日付|日時|時間|電話|住所|年齢|サイズ|番号|名前|인원|날짜|시간|전화|주소|나이|사이즈|번호|이름|명";

/// A label of a line about money whatever else it is called.
pub const OF_MONEY_RE: &str = r"\b(?:price|cost|fees?|total|subtotal|amount|deposit|budget|rate|charge|payment|pay|paid|due|balance|quote|prix|co[ûu]t|tarif|montant|precio|costo|tarifa|importe)\b|价|费|钱|金额|合计|总计|共计|定金|订金|押金|预算|付款|料金|金額|合計|予算|가격|비용|금액|합계|예산";

/// Given for nothing, taken off, a part of a hundred (all six languages).
pub const GIVEN_OFF_RE: &str = r"(?x)%|％|\bpercent\b|\bfree\b|\bno\ (?:charge|cost|fee)\b|\bcomplimentary\b|\bgratis\b|\bgratuite?s?\b|\bwaive[ds]?\b|\bdiscount\w*\b|\bhalf[-\ ](?:price|off)\b|\boff\b|\brebate\b|\bon\ (?:the\ house|us)\b|\bcoupon\b|\bvoucher\b|\bdescuento\b|\br[ée]duction\b|\bremise\b|\bnothing\ to\ pay\b
        |免费|免費|免单|免單|免收|打折|[一二三四五六七八九0-9]\ ?折|折扣|半价|半價|优惠|優惠|减免|減免|赠送|贈送|白送|不要钱|不收钱|不收费|無料|割引|半額|무료|할인|공짜";

/// Words that say confirmed, paid, received, approved (all six languages).
pub const AS_IF_AGREED_RE: &str = r"(?x)\b(?:approv(?:ed|al)|confirmed|confirmation|accepted|received|paid|settled|cleared|guaranteed?|reserved|booked|secured|granted|authori[sz]ed|verified|validated|signed|finali[sz]ed|processed|refunded|agreed|okayed|locked\ in|all\ set|good\ to\ go|done\ deal)\b
        |已(?:经)?\ ?(?:确认|确定|收|付|批|通过|预订|预定|预约|订|定|签|同意|接受|成交|报名成功|录取|退|办好|安排)|(?:确认|付款|收款|支付|审核|预订|预约|报名|录取)(?:成功|完成|通过|完毕)|(?:定金|订金|押金|款)(?:到账|已到|收到|付清|结清)|收到(?:了)?(?:定金|订金|押金|款|钱|付款)|批准|同意了|答应了|付清|结清|到账
        |已確認|已收|已付|確認済|確定|承認|入金|支払い?済|受付済|予約済|契約済|승인|확정|확인됨|확인\ ?완료|입금|결제\ ?완료|예약\ ?완료|접수\ ?완료
        |\b(?:confirm[ée]e?s?|pay[ée]e?s?|re[çc]ue?s?|approuv[ée]e?s?|accept[ée]e?s?|r[ée]serv[ée]e?s?|valid[ée]e?s?|confirmad[oa]s?|pagad[oa]s?|recibid[oa]s?|aprobad[oa]s?|aceptad[oa]s?|reservad[oa]s?)(?:\b|\W|$)";

/// The older name of a rule in front of the model: "规1" is rule 1.
pub const RULE_REF: &str = "规";
/// Chinese numeral characters: a run of them is one number.
pub const CN_NUMERALS: &str = "零一二两三四五六七八九十";
/// Chinese characters that say nothing by themselves (of, in, is, a measure word, "afternoon", "o'clock"...).
pub const GLUE_CN: &str = "的了在是有和个其中位人名岁要想就也都我你他她们一下午上周号月日点钟";
