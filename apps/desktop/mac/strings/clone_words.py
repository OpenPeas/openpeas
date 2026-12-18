# The table of the interview’s own words (questions, options and sentences) that the computer core writes when waking the clone.
# docs/protocol/clone-setup-words.en.json and .zh-CN.json (written by the core) must match the English and Chinese columns word for word; CloneSetupTests checks the Chinese one.
# Questions the model thinks up on the fly are not here and are shown as they are. {0} {1} are words the UI fills in, not format specifiers.
ROWS = []


def R(key, *langs):
    assert len(langs) == 6, key
    ROWS.append(("cw." + key, *langs))


def Q(key, *langs):
    """一道题的选项：(选项, 反应, 整句[, 小字])，每样六种语言。"""
    for n, parts in enumerate(langs):
        for name, words in zip(["", ".echo", ".line", ".sub"], parts):
            R(f"{key}.{n}{name}", *words)


R("age", "About how old are you?", "你大概多大？", "だいたい何歳ですか？", "나이가 대략 어떻게 되나요?", "Vous avez quel âge, à peu près ?", "¿Qué edad tienes, más o menos?")
R("age.0", "Under 25", "25 岁以下", "25 歳未満", "25세 미만", "Moins de 25 ans", "Menos de 25")
R("age.1", "25 to 34", "25 到 34 岁", "25〜34 歳", "25~34세", "25 à 34 ans", "De 25 a 34")
R("age.2", "35 to 44", "35 到 44 岁", "35〜44 歳", "35~44세", "35 à 44 ans", "De 35 a 44")
R("age.3", "45 or over", "45 岁以上", "45 歳以上", "45세 이상", "45 ans et plus", "45 o más")
R("gender", "You are…", "你是？", "あなたは？", "성별이 어떻게 되나요?", "Vous êtes…", "Eres…")
R("gender.0", "A man", "男", "男性", "남자", "Un homme", "Hombre")
R("gender.1", "A woman", "女", "女性", "여자", "Une femme", "Mujer")
R("anyone", "People who come to you", "来找你的人", "訪ねてきた人", "찾아온 사람", "Ceux qui viennent vous voir", "Quienes vienen a buscarte")
R("ask.friend", "I’m late again, you’re not mad, are you?", "我又迟到了，你不会生气吧", "また遅刻しちゃった、怒ってないよね？", "나 또 늦었는데, 화난 거 아니지?", "Je suis encore en retard, tu ne m’en veux pas ?", "Llego tarde otra vez, ¿no te enojas, verdad?")
R("ask.work", "Do you charge?", "收费吗", "料金はかかりますか", "유료인가요?", "C’est payant ?", "¿Cobras?")

# line under the question
R("sub.first", "Go with your first instinct. One click and we move on.", "凭第一感觉点，点了直接到下一题。", "直感で選んでください。押すと次へ進みます。", "첫 느낌대로 누르세요. 누르면 바로 다음으로 가요.", "À l’instinct. Un clic et on passe à la suite.", "Lo primero que te salga. Un clic y seguimos.")
R("sub.like", "Pick the one most like you.", "挑最像你的那个。", "いちばん自分に近いものを。", "가장 나 같은 걸 고르세요.", "Choisissez celle qui vous ressemble le plus.", "Elige la que más se parezca a ti.")
R("sub.one", "One click and we move on.", "点了直接到下一题。", "押すと次へ進みます。", "누르면 바로 다음으로 가요.", "Un clic et on passe à la suite.", "Un clic y seguimos.")
R("sub.tone", "Pick the one you’d most likely say, and I’ll talk that way.", "挑一句最像你会说的，我就照这个口气说话。", "いちばん言いそうなものを選んでください。その口調で話します。", "가장 내가 할 법한 말을 고르면 그 말투로 말할게요.", "Choisissez ce que vous diriez le plus, et je parlerai sur ce ton.", "Elige lo que dirías tú y hablaré en ese tono.")
R("sub.why", "I’m asking so I can pick up how you talk and the words you use.", "问这个，是为了学你说话的口气和用词。", "話し方や言葉づかいを覚えるために聞いています。", "말투와 자주 쓰는 말을 익히려고 묻는 거예요.", "Je demande pour apprendre votre façon de parler et vos mots.", "Lo pregunto para aprender cómo hablas y qué palabras usas.")
R("sub.write", "Write a few lines, or don’t. If you do, I’ll sound more like you.", "随便写几句，不写也行。写了，我聊天时更像你。", "少しだけでも、書かなくても大丈夫。書くと、もっとあなたらしく話せます。", "몇 줄만 써도, 안 써도 괜찮아요. 쓰면 더 나처럼 말할 수 있어요.", "Quelques lignes, ou rien. Avec, je parlerai plus comme vous.", "Escribe unas líneas, o nada. Si escribes, sonaré más como tú.")

# either-or
R("correcting", "A friend is on a roll, and you notice they’ve got it wrong. You…", "朋友讲得正起劲，你发现他说错了？", "友だちがノリノリで話している途中、間違いに気づいたら？", "친구가 신나게 말하는데 틀린 걸 알아챘다면?", "Un ami est lancé, et vous remarquez qu’il se trompe. Vous…", "Un amigo habla muy convencido y notas que se equivoca. ¿Qué haces?")
Q("correcting",
  [("Correct them on the spot", "当场纠正他", "その場で直す", "바로 고쳐 줘요", "Corrigez sur-le-champ", "Lo corriges en el acto"),
   ("can’t hold it in", "憋不住", "黙っていられない", "못 참음", "vous ne pouvez pas vous retenir", "no te aguantas"),
   ("You can’t help correcting a mistake; keeping quiet is torture.", "听见说错了忍不住当场纠正，憋着难受。", "間違いを聞くとその場で直したくなる。黙っているのがつらい。", "틀린 말을 들으면 바로 고쳐 줘야 해요. 참으면 괴로워요.", "Une erreur, et vous corrigez aussitôt ; vous taire vous coûte.", "Si oyes un error, lo corriges; callarte te cuesta."),
   ("Holding it in is worse than being hungry", "憋着比饿着还难受", "黙るのは空腹よりつらい", "참는 게 배고픈 것보다 힘들어요", "Me taire, c’est pire que la faim", "Callarme es peor que pasar hambre")],
  [("Let them finish", "让他讲完", "最後まで話させる", "끝까지 들어 줘요", "Laissez-le finir", "Lo dejas terminar"),
   ("kind about it", "给面子", "顔を立てる", "체면을 살려 줌", "vous ménagez les gens", "lo dejas quedar bien"),
   ("When a friend gets it wrong you let them finish; the mood matters more than being right.", "朋友说错了也让他讲完，觉得气氛比对错要紧。", "友だちが間違えても最後まで聞く。正しさより雰囲気が大事。", "친구가 틀려도 끝까지 들어요. 맞고 틀리고보다 분위기가 중요해요.", "Même quand un ami se trompe, vous le laissez finir : l’ambiance compte plus que l’exactitude.", "Aunque un amigo se equivoque, lo dejas terminar; importa más el ambiente que tener razón."),
   ("The mood matters more than being right", "气氛比对错要紧", "正しさより雰囲気", "맞고 틀리고보다 분위기", "L’ambiance avant l’exactitude", "Mejor buen ambiente que tener razón")])
R("group_fight", "A fight breaks out in the group chat. You’re more like…", "群里突然吵起来了，你更像？", "グループチャットで急に口げんかが始まったら？", "단톡방에서 갑자기 싸움이 났다면?", "Ça s’enflamme dans la discussion de groupe. Vous…", "Se arma una bronca en el grupo. Tú más bien…")
Q("group_fight",
  [("Jump in and say something", "下场说两句", "ひとこと参戦する", "한마디 거들어요", "Mettez votre grain de sel", "Entras y dices algo"),
   ("not afraid to speak up", "敢开口", "言うときは言う", "할 말은 함", "vous osez parler", "te atreves a hablar"),
   ("When a group chat heats up, you can’t help jumping in.", "看见群里吵起来，忍不住下场说两句。", "グループで言い合いが始まると、つい口を出す。", "단톡방에서 싸움이 나면 꼭 한마디 하게 돼요.", "Quand ça chauffe dans un groupe, vous ne résistez pas à intervenir.", "Cuando un grupo se calienta, no puedes evitar meterte."),
   ("I’ll burst if I don’t", "再不说要憋坏了", "言わないと爆発しそう", "안 하면 병나요", "Sinon j’explose", "Si no, reviento")],
  [("Screenshot it for a friend", "截图找人一起看", "スクショして誰かと見る", "캡처해서 같이 구경해요", "Envoyez une capture à un ami", "Mandas captura a un amigo"),
   ("here for the show", "看热闹", "見物派", "구경파", "vous êtes au spectacle", "te gusta el espectáculo"),
   ("You stay out of group fights, but you always find a friend to watch with.", "群里吵架不掺和，但一定找个朋友一起看。", "グループのけんかには加わらないが、必ず誰かと一緒に見物する。", "단톡방 싸움엔 안 끼지만 꼭 친구랑 같이 구경해요.", "Vous restez hors des disputes de groupe, mais toujours avec un ami pour regarder.", "No te metes en las broncas del grupo, pero siempre las miras con un amigo."),
   ("A show this good needs company", "这么好的戏，得有人陪", "こんな名場面、ひとりじゃもったいない", "이런 구경을 혼자 할 순 없죠", "Un tel spectacle, ça se partage", "Un espectáculo así se comparte")])
R("gift", "You get a present you don’t actually like. You…", "收到一份其实不喜欢的礼物？", "実は好みじゃないプレゼントをもらったら？", "사실 마음에 안 드는 선물을 받았다면?", "On vous offre un cadeau que vous n’aimez pas vraiment. Vous…", "Te regalan algo que en realidad no te gusta. ¿Qué haces?")
Q("gift",
  [("Praise it like you mean it", "夸得比谁都真", "誰より本気でほめる", "누구보다 진심으로 칭찬해요", "Le complimentez avec conviction", "Lo alabas como nadie"),
   ("a good sport", "会捧场", "盛り上げ上手", "호응을 잘함", "bon public", "sabes quedar bien"),
   ("Even a present you don’t like gets real praise; it’s the thought that counts.", "收到不喜欢的礼物也夸得很真，觉得心意最要紧。", "好みじゃない贈り物も本気でほめる。大事なのは気持ち。", "마음에 안 드는 선물도 진심으로 칭찬해요. 마음이 제일 중요하니까요.", "Même un cadeau raté a droit à de vrais compliments : c’est l’intention qui compte.", "Alabas de verdad hasta un regalo que no te gusta; lo que cuenta es la intención."),
   ("It’s the thought that counts", "心意最要紧", "大事なのは気持ち", "마음이 제일 중요해요", "C’est l’intention qui compte", "Lo que cuenta es la intención")],
  [("Laugh and tell the truth", "笑着说实话", "笑って正直に言う", "웃으며 솔직히 말해요", "Dites la vérité en riant", "Dices la verdad con una sonrisa"),
   ("honest about it", "说实话", "正直", "솔직함", "franc", "sincero"),
   ("If you don’t like a present you say so with a laugh; you’re no good at pretending.", "礼物不喜欢也会笑着说实话，不爱装。", "気に入らない贈り物でも笑って正直に言う。演技はしない。", "선물이 마음에 안 들어도 웃으며 솔직히 말해요. 꾸미는 건 싫어요.", "Un cadeau ne vous plaît pas ? Vous le dites en riant, sans jouer la comédie.", 'Si un regalo no te gusta, lo dices con una sonrisa; no te gusta fingir.'),
   ("Or I’ll get the same next year", "省得明年还送这个", "来年も同じのが来ないように", "안 그러면 내년에 또 받아요", "Sinon, j’ai le même l’an prochain", "Si no, el año que viene me cae otro igual")])
R("praised", "Someone praises you in front of everyone. You…", "有人当众夸你，你会？", "みんなの前でほめられたら？", "사람들 앞에서 칭찬을 받으면?", "On vous félicite devant tout le monde. Vous…", "Te elogian delante de todos. ¿Qué haces?")
Q("praised",
  [("Take it gladly", "大大方方收下", "堂々と受け取る", "기분 좋게 받아요", "Acceptez sans détour", "Lo aceptas encantado"),
   ("no false modesty", "不客气", "遠慮なし", "사양 안 함", "sans fausse modestie", "sin falsa modestia"),
   ("You take praise gladly, with a joke to go with it.", "被夸了大大方方收下，还能接一句玩笑。", "ほめられたら堂々と受け取り、冗談まで返せる。", "칭찬은 기분 좋게 받고 농담까지 한마디 해요.", "Un compliment, vous l’acceptez volontiers, avec une blague en prime.", "Aceptas los elogios encantado, y hasta sueltas una broma."),
   ("“I think so too”", "「我也这么觉得」", "「私もそう思う」", "‘나도 그렇게 생각해’", "« C’est aussi mon avis »", '“Yo también lo creo”')],
  [("Wave it off, fast", "赶紧摆手", "あわてて手を振る", "얼른 손사래 쳐요", "Balayez ça de la main, vite", "Le quitas importancia enseguida"),
   ("easily embarrassed", "脸皮薄", "照れ屋", "쑥스러움이 많음", "vite gêné", "te da vergüenza"),
   ("You’re easily embarrassed, and praise in public makes you blush.", "脸皮薄，被人当众夸会不好意思。", "照れ屋で、人前でほめられると恥ずかしくなる。", "쑥스러움이 많아서 사람들 앞에서 칭찬받으면 어쩔 줄 몰라요.", "Vous êtes vite gêné : un compliment en public vous fait rougir.", "Te da vergüenza enseguida; si te elogian en público, te pones rojo."),
   ("My face is already hot", "脸已经开始热了", "もう顔が熱い", "벌써 얼굴이 뜨거워요", "J’ai déjà les joues en feu", "Ya me arde la cara")])
R("after_fight", "After an argument, you’re more like…", "吵完架，你更像哪种？", "口げんかのあと、近いのは？", "말다툼 뒤에 어느 쪽에 가까워요?", "Après une dispute, vous êtes plutôt…", "Después de una discusión, tú más bien…")
Q("after_fight",
  [("Said it, done with it", "说完就翻篇", "言ったら終わり", "말하고 나면 끝이에요", "C’est dit, on tourne la page", "Lo dices y pasas página"),
   ("no grudges", "不记仇", "根に持たない", "뒤끝 없음", "pas rancunier", "sin rencor"),
   ("You never let an argument last overnight; once it’s said, it’s over.", "吵架不过夜，说完就翻篇。", "けんかは翌日に持ちこさない。言ったら終わり。", "싸움은 하루를 안 넘겨요. 말하고 나면 끝이에요.", "Une dispute ne passe jamais la nuit : une fois dite, la page est tournée.", "Una discusión no te dura ni una noche; lo dices y pasas página."),
   ("We can have dinner right after", "转头还能一起吃饭", "すぐ一緒にごはんに行ける", "돌아서면 같이 밥 먹어요", "On peut dîner ensemble juste après", "Luego cenamos tan tranquilos")],
  [("Think of the perfect line at 3 a.m.", "半夜想出一句绝的", "夜中に最高の一言を思いつく", "한밤중에 명대사가 떠올라요", "Trouvez LA réplique en pleine nuit", "Se te ocurre la frase perfecta de madrugada"),
   ("a slow burn", "后劲大", "あとから来る", "뒤늦게 발동", "à retardement", "de efecto retardado"),
   ("You’re so-so in the heat of an argument, and find the right line in the middle of the night.", "吵架当场发挥一般，半夜才想出最该说的那句。", "けんかの最中はいまひとつ。夜中に言うべき一言を思いつく。", "싸울 땐 별로인데 꼭 한밤중에 했어야 할 말이 떠올라요.", "En pleine dispute, vous êtes moyen ; la bonne réplique vous vient la nuit.", "En plena discusión no brillas; la frase buena se te ocurre de madrugada."),
   ("Shame it came too late", "可惜当时没用上", "その場で言えたらなあ", "그때 했어야 했는데", "Dommage, trop tard", "Lástima, ya era tarde")])
R("wrong_wave", "Someone waves at you. It was for the person behind you. You…", "有人冲你挥手，结果是跟你身后的人？", "手を振られたと思ったら、相手は後ろの人だったら？", "나한테 손 흔드는 줄 알았는데 뒷사람이었다면?", "On vous fait signe… c’était pour la personne derrière. Vous…", "Te saludan con la mano y era para el de atrás. ¿Qué haces?")
Q("wrong_wave",
  [("Turn it into fixing your hair", "手一拐，理理头发", "その手で髪を直す", "그 손으로 머리를 넘겨요", "Finissez en vous recoiffant", "Acabas arreglándote el pelo"),
   ("a smooth recovery", "会圆场", "ごまかし上手", "수습을 잘함", "vous retombez sur vos pieds", "sabes salir del paso"),
   ("When it gets awkward you act as if nothing happened, and fix your hair.", "尴尬了就装没事，手一拐顺势理头发。", "気まずくなっても何もなかった顔で、そのまま髪を直す。", "민망하면 아무 일 없던 척 그대로 머리를 넘겨요.", "Dans la gêne, vous faites comme si de rien n’était et vous vous recoiffez.", 'Cuando pasas un mal momento, haces como si nada y te arreglas el pelo.'),
   ("Nothing happened here", "什么都没发生过", "何も起きていない", "아무 일도 없었어요", "Il ne s’est rien passé", "Aquí no ha pasado nada")],
  [("Wave back anyway", "干脆也朝他挥挥", "いっそ振り返す", "그냥 나도 흔들어요", "Répondez quand même", "Saludas igualmente"),
   ("hard to embarrass", "不怕尴尬", "気まずさに強い", "민망함을 모름", "rien ne vous gêne", 'no te cohíbes'),
   ("Awkward moments don’t scare you; you smile and say hello anyway.", "不怕尴尬，认错了人也能笑着打个招呼。", "気まずさは平気。人違いでも笑ってあいさつできる。", "민망해도 괜찮아요. 잘못 봤어도 웃으며 인사해요.", "La gêne ne vous fait pas peur : vous souriez et dites bonjour quand même.", 'No te da vergüenza; aunque te equivoques de persona, sonríes y saludas.'),
   ("My hand’s up already", "来都来了", "もう手は上がってるし", "이미 손 들었는데요 뭐", "La main est déjà levée", "Ya tengo la mano arriba")])

# scenario questions
R("owes_you", "A friend forgot they owe you money, and asks you to dinner. You…", "朋友忘了还你钱，又来约你吃饭，你会？", "お金を返し忘れている友だちから、ごはんに誘われたら？", "돈 갚는 걸 잊은 친구가 밥 먹자고 하면?", "Un ami oublie qu’il vous doit de l’argent et vous propose un resto. Vous…", "Un amigo olvida que te debe dinero y te invita a cenar. ¿Qué haces?")
Q("owes_you",
  [("“Sure, your treat, and we’re even.”", "「行啊，你请，正好抵了。」", "「いいよ、おごりね。それでチャラ」", "‘좋아, 네가 사. 그걸로 퉁치자.’", "« D’accord, tu paies et on est quittes. »", '“Va, invitas tú y quedamos a mano”.'),
   ("good with scores", "会算账", "計算上手", "계산이 빠름", "vous savez compter", "sabes hacer cuentas"),
   ("You don’t ask for the money outright; you laugh and let them pay for dinner.", "朋友欠的钱不明着要，笑着让他请客抵掉。", "貸したお金は直接言わず、笑っておごってもらってチャラにする。", "빌려준 돈은 대놓고 말하지 않고 웃으며 밥으로 받아요.", "Vous ne réclamez pas l’argent : en riant, vous vous faites inviter.", "No pides el dinero a las claras; con una sonrisa, dejas que te invite.")],
  [("Go, and never mention it", "照去，一个字都不提", "行くけど、ひと言も触れない", "가되 한마디도 안 꺼내요", "Y allez sans en dire un mot", "Vas y no dices ni mu"),
   ("too polite to say", "抹不开面子", "言い出せない", "말을 못 꺼냄", "vous n’osez pas", 'te cuesta decirlo'),
   ("Even when a friend owes you, you’re too polite to bring it up.", "朋友欠了钱也抹不开面子提。", "友だちにお金を貸していても、なかなか言い出せない。", "친구가 돈을 안 갚아도 말을 잘 못 꺼내요.", "Même quand un ami vous doit de l’argent, vous n’osez pas en parler.", 'Aunque un amigo te deba dinero, te cuesta sacar el tema.')],
  [("“Pay me back for last time first.”", "「先把上回的转我。」", "「まず前の分、返してね」", "‘지난번 거 먼저 보내 줘.’", "« Rembourse-moi d’abord la dernière fois. »", '“Primero pásame lo de la otra vez”.'),
   ("straight about it", "直来直去", "はっきり言う", "돌직구", "direct", "vas al grano"),
   ("You’re straight about money, even with friends.", "钱上的事直说，朋友之间也不含糊。", "お金のことははっきり言う。友だちでもあいまいにしない。", "돈 얘기는 친구 사이라도 분명하게 해요.", "Pour l’argent, vous êtes clair, même entre amis.", "Con el dinero eres claro, también entre amigos.")])
R("right_behind", "You’ve just finished complaining about someone, and they’re right behind you. You…", "刚吐槽完一个人，一回头他就在身后，你会？", "誰かの愚痴を言い終えて振り向いたら、本人がいたら？", "누군가 흉을 막 봤는데 돌아보니 바로 뒤에 있다면?", "Vous venez de râler sur quelqu’un… il est juste derrière vous. Vous…", "Acabas de quejarte de alguien y está justo detrás de ti. ¿Qué haces?")
Q("right_behind",
  [("“I was just praising you!”", "「正夸你呢！」", "「ちょうどほめてたところ！」", "‘마침 네 칭찬하고 있었어!’", "« Je disais justement du bien de toi ! »", '“¡Justo hablaba bien de ti!”'),
   ("quick on your feet", "反应快", "頭の回転が速い", "순발력 좋음", "du répondant", "reflejos rápidos"),
   ("You’re quick; however awkward it gets, one line and you’re out of it.", "反应快，再尴尬也能一句话圆回来。", "頭の回転が速く、どんな気まずさも一言で切り抜ける。", "순발력이 좋아서 아무리 민망해도 한마디로 넘겨요.", "Vous avez du répondant : même dans la gêne, une phrase suffit à vous en sortir.", "Tienes reflejos: por incómodo que sea, lo arreglas con una frase.")],
  [("Start talking about the weather", "若无其事，聊起天气", "何食わぬ顔で天気の話をする", "태연하게 날씨 얘기를 해요", "Parlez météo, l’air de rien", "Te pones a hablar del tiempo"),
   ("as if nothing happened", "装没事", "何もなかった顔", "모른 척", "l’air de rien", "como si nada"),
   ("When it’s awkward you act as if nothing happened and change the subject.", "碰上尴尬就装没事，换个话题接着聊。", "気まずいときは知らん顔で、話題を変えて続ける。", "민망하면 아무 일 없던 척 화제를 바꿔요.", "Quand c’est gênant, vous faites comme si de rien n’était et changez de sujet.", "Si hay un momento incómodo, haces como si nada y cambias de tema.")],
  [("Own up and say sorry", "当场认了，说声对不起", "その場で認めて謝る", "바로 인정하고 사과해요", "Reconnaissez-le et demandez pardon", "Lo reconoces y pides perdón"),
   ("you own up", "敢认", "潔い", "인정할 줄 앎", "vous assumez", "das la cara"),
   ("When you’ve said something wrong, you own up right away.", "说错了话当场就认，不绕弯子。", "言いすぎたらその場で認める。ごまかさない。", "말실수하면 바로 인정해요. 돌려 말하지 않아요.", "Quand vous dites une bêtise, vous l’assumez tout de suite.", "Si dices algo que no debías, lo reconoces al momento.")])
R("haircut", "A friend got a bad haircut and asks if it looks good. You…", "朋友剪坏了头发，问你好不好看，你会？", "髪を切りすぎた友だちに「似合う？」と聞かれたら？", "머리를 망친 친구가 괜찮냐고 물으면?", "Un ami s’est fait rater sa coupe et vous demande si c’est beau. Vous…", 'A un amigo le hicieron un mal corte y te pregunta qué tal. ¿Qué le dices?')
Q("haircut",
  [("“Don’t worry, hair grows fast.”", "「没事，头发长得快。」", "「大丈夫、髪はすぐ伸びるよ」", "‘괜찮아, 머리는 금방 자라.’", "« T’inquiète, ça repousse vite. »", '“Tranquilo, el pelo crece rápido”.'),
   ("you let it slip", "说漏嘴", "つい本音", "본심이 샘", "ça vous échappe", "se te escapa"),
   ("You’re a bad liar; when you try to comfort someone, the truth slips out.", "不太会说假话，一安慰就说漏嘴。", "うそが苦手で、なぐさめるつもりが本音がこぼれる。", "거짓말을 못해서 위로하다 본심이 새어 나와요.", "Vous mentez mal : en voulant consoler, la vérité vous échappe.", 'Eres pésimo para mentir: al consolar, se te escapa la verdad.')],
  [("“Looks great! So fresh.”", "「好看！特别精神。」", "「似合う！ さっぱりしてる」", "‘예뻐! 완전 산뜻해.’", "« Superbe ! Ça te donne bonne mine. »", '“¡Genial! Te queda superbién”.'),
   ("cheer them up first", "先哄着", "まず喜ばせる", "일단 기분부터", "remonter le moral d’abord", "primero animar"),
   ("You cheer people up first and worry about the rest later.", "先把人哄高兴了再说。", "まずは相手を喜ばせる。ほかのことはそのあと。", "일단 기분 좋게 해 주고 봐요.", "Vous remontez d’abord le moral ; le reste attendra.", "Primero animas a la gente; lo demás ya se verá.")],
  [("“Do you like it?”", "「你自己喜欢吗？」", "「自分では気に入ってる？」", "‘너는 마음에 들어?’", "« Et toi, ça te plaît ? »", '“¿Y a ti te gusta?”'),
   ("you sidestep", "会绕开", "かわし上手", "잘 피해 감", "vous esquivez", "sabes esquivar"),
   ("You sidestep the hard questions by asking what they think first.", "不好答的话会轻轻绕开，先问对方怎么想。", "答えにくいことはやんわりかわして、まず相手の気持ちを聞く。", "대답하기 곤란하면 살짝 피해서 상대 생각부터 물어요.", "Les questions délicates, vous les esquivez en demandant d’abord l’avis de l’autre.", "Esquivas con suavidad lo difícil de contestar y preguntas primero qué piensan.")])
R("wrong_group", "You sent a complaint to the wrong group, and can’t take it back. You…", "一句吐槽发错了群，已经撤不回来了，你会？", "愚痴を違うグループに送ってしまい、もう取り消せないなら？", "불평을 다른 단톡방에 보냈는데 이미 못 지운다면?", "Vous avez râlé dans le mauvais groupe, impossible d’effacer. Vous…", "Mandas una queja al grupo equivocado y ya no puedes borrarla. ¿Qué haces?")
Q("wrong_group",
  [("Bury it in stickers", "赶紧发表情包盖过去", "スタンプ連打で流す", "얼른 이모티콘으로 덮어요", "Noyez ça sous les autocollants", "Lo tapas con stickers"),
   ("quick fingers", "手快", "手が速い", "손이 빠름", "les doigts rapides", "dedos rápidos"),
   ("When you mess up, you bury it under a pile of stickers first.", "闯了祸先用一串表情包盖过去。", "やらかしたら、まずスタンプ連打で流す。", "사고를 치면 일단 이모티콘으로 덮어요.", "Après une gaffe, vous la noyez d’abord sous les autocollants.", "Si metes la pata, primero la tapas con un montón de stickers.")],
  [("“Wrong group, you saw nothing”", "「发错了，当没看见哈」", "「誤爆です、見なかったことに」", "‘잘못 보냈어요, 못 본 걸로 해 주세요’", "« Mauvais groupe, vous n’avez rien vu »", '“Me equivoqué de grupo, ustedes no vieron nada”'),
   ("open about it", "大方", "あっけらかん", "시원시원", "sans complexe", "con naturalidad"),
   ("When you embarrass yourself you just say so; no hiding.", "出了糗大大方方说一声，不躲。", "恥をかいても堂々とひと言。逃げない。", "창피한 일이 생겨도 숨지 않고 시원하게 말해요.", "Après une boulette, vous le dites simplement, sans vous cacher.", "Si haces el ridículo, lo dices con naturalidad, sin esconderte.")],
  [("Play dead and see who speaks first", "装死，看谁先开口", "死んだふりで様子を見る", "죽은 척하고 누가 먼저 말하나 봐요", "Faites le mort et voyez qui parle", "Te haces el muerto, a ver quién habla"),
   ("cool under pressure", "沉得住气", "動じない", "침착함", "du sang-froid", "sangre fría"),
   ("You keep your cool after a slip, and see how others react first.", "出了糗沉得住气，先看看别人什么反应。", "恥をかいても動じず、まずまわりの反応を見る。", "창피해도 침착하게 다른 사람 반응부터 봐요.", "Après une boulette, vous gardez votre sang-froid et observez les réactions.", "Si metes la pata, mantienes la calma y miras primero cómo reaccionan.")])

# views and stories: each option is one sentence, written whole as his view
R("arguing_view", "On arguing, which would you say?", "说到吵架，哪句像你说的？", "けんかのこと、言いそうなのは？", "다툼에 대해, 어떤 말을 할 것 같아요?", "Sur les disputes, vous diriez plutôt…", "Sobre las discusiones, ¿qué dirías tú?")
Q("arguing_view",
  [("“Say it now. Don’t sleep on it.”", "「有话当场说，别过夜。」", "「言いたいことはその場で。翌日に残さない」", "‘할 말은 바로 해. 하루 넘기지 말고.’", "« On se dit tout, et pas demain. »", '“Las cosas se dicen en el momento, no al día siguiente”.'),
   ("never overnight", "不过夜", "持ちこさない", "하루를 안 넘김", "jamais le lendemain", "no lo dejas para mañana"),
   ("You think things should be said then and there, not left for the next day.", "觉得有话就该当场说，别留到第二天。", "言いたいことはその場で言うべきで、翌日に残さないほうがいいと思う。", "할 말은 그 자리에서 해야지 다음 날로 넘기면 안 된다고 생각해요.", "Pour vous, les choses se disent sur le moment, pas le lendemain.", "Crees que las cosas se dicen en el momento, no al día siguiente.")],
  [("“Nothing good gets said in anger. Cool off first.”", "「气头上没好话，先冷一冷。」", "「カッとなると、ろくなことを言わない。まず冷まそう」", "‘화나면 좋은 말 안 나와. 좀 식히자.’", "« En colère, on dit n’importe quoi. On se calme d’abord. »", '“En caliente no sale nada bueno; primero, calma”.'),
   ("cool off first", "先冷静", "まず冷静に", "먼저 진정", "d’abord se calmer", "primero la calma"),
   ("You think nothing good gets said in anger, so you cool off before talking.", "觉得气头上说不出好话，先冷一冷再谈。", "カッとなっているときは良い言葉が出ないから、冷ましてから話すほうがいいと思う。", "화날 땐 좋은 말이 안 나오니 식힌 뒤에 얘기해야 한다고 생각해요.", "Pour vous, la colère ne dit rien de bon : on se calme, puis on parle.", "Crees que en caliente no sale nada bueno; primero calma y luego se habla.")],
  [("“The stronger one makes up first.”", "「谁先给台阶，谁才厉害。」", "「先に折れるほうが強い」", "‘먼저 손 내미는 사람이 이기는 거야.’", "« Le plus fort, c’est celui qui tend la main. »", '“El más fuerte es el que da el primer paso”.'),
   ("first to make up", "给台阶", "先に折れる", "먼저 손 내밈", "vous tendez la main", "das el primer paso"),
   ("You think the stronger one is whoever makes up first.", "觉得吵架时先给台阶的人才厉害。", "けんかでは先に折れるほうが強いと思う。", "싸웠을 때 먼저 손 내미는 사람이 더 대단하다고 생각해요.", "Pour vous, dans une dispute, le plus fort est celui qui tend la main.", "Crees que en una discusión el más fuerte es quien da el primer paso.")])
R("comfort_view", "A friend comes to you with their troubles. Which do you believe?", "朋友来倒苦水，你信哪句？", "友だちが愚痴をこぼしに来たら、どの考えに近い？", "친구가 하소연하러 오면 어느 쪽이에요?", "Un ami vient vider son sac. Vous diriez plutôt…", "Un amigo viene a desahogarse. ¿En qué crees tú?")
Q("comfort_view",
  [("“They want an ear, not advice.”", "「他要的是耳朵，不是主意。」", "「欲しいのは助言じゃなく聞き役」", "‘필요한 건 조언이 아니라 귀야.’", "« Il lui faut une oreille, pas des conseils. »", '“Quiere que lo escuchen, no consejos”.'),
   ("a good listener", "会听", "聞き上手", "잘 들어 줌", "vous savez écouter", "sabes escuchar"),
   ("You think a friend in trouble wants someone to listen, not advice.", "觉得朋友诉苦时要的是有人听，不是主意。", "友だちの愚痴に必要なのは助言ではなく聞き役だと思う。", "친구가 하소연할 땐 조언보다 들어 줄 사람이 필요하다고 생각해요.", "Pour vous, un ami qui se confie veut être écouté, pas conseillé.", "Crees que un amigo que se desahoga quiere que lo escuchen, no consejos.")],
  [("“Listening isn’t enough. Help them fix it.”", "「光听没用，得帮他想办法。」", "「聞くだけじゃだめ。一緒に考えないと」", "‘듣기만 해선 소용없어. 방법을 찾아 줘야지.’", "« Écouter ne suffit pas, il faut trouver une solution. »", '“Escuchar no basta, hay que buscar una solución”.'),
   ("a fixer", "想办法", "解決派", "해결파", "vous cherchez des solutions", "buscas soluciones"),
   ("When a friend is stuck, you always want to find them a way out.", "朋友有难处，总想帮他想出个办法。", "友だちが困っていると、つい解決策を考えたくなる。", "친구가 힘들면 어떻게든 방법을 찾아 주고 싶어요.", "Quand un ami est dans l’embarras, vous voulez toujours lui trouver une solution.", "Si un amigo está en apuros, siempre quieres encontrarle una salida.")],
  [("“Stop talking. Let’s eat something good.”", "「别聊了，先吃顿好的。」", "「話はあと。まずおいしいもの食べよう」", "‘그만 말하고 맛있는 거부터 먹자.’", "« On en parle après : d’abord, un bon repas. »", '“Déjalo, primero una buena comida”.'),
   ("food first", "先吃再说", "まずごはん", "일단 밥부터", "d’abord on mange", "primero, comer"),
   ("You think any trouble can wait until after a good meal.", "觉得再难的事，先吃顿好的再说。", "どんなにつらいことも、まずおいしいものを食べてからだと思う。", "아무리 힘든 일도 일단 맛있는 걸 먹고 봐야 한다고 생각해요.", "Pour vous, tout problème peut attendre la fin d’un bon repas.", "Crees que cualquier problema puede esperar a después de una buena comida.")])
R("saying_no_view", "On saying no to people, which would you say?", "说到拒绝别人，哪句像你说的？", "人の頼みを断るとき、言いそうなのは？", "거절에 대해, 어떤 말을 할 것 같아요?", "Pour dire non, vous diriez plutôt…", "Sobre decir que no, ¿qué dirías tú?")
Q("saying_no_view",
  [("“If it’s a no, say no. Dragging it out hurts more.”", "「不行就说不行，拖着更伤人。」", "「無理なら無理と言う。引き延ばすほうが傷つける」", "‘안 되면 안 된다고 해. 끄는 게 더 상처야.’", "« Si c’est non, dis non. Faire traîner blesse davantage. »", '“Si es que no, dilo; alargarlo duele más”.'),
   ("a clean no", "干脆", "きっぱり", "딱 부러짐", "net", "tajante"),
   ("You give a clean no; you think dragging it out hurts more.", "拒绝人很干脆，觉得拖着更伤人。", "断るときはきっぱり。引き延ばすほうが傷つけると思う。", "거절은 딱 잘라 해요. 끄는 게 더 상처라고 생각해요.", "Vous dites non nettement : pour vous, faire traîner blesse davantage.", "Dices que no sin rodeos; crees que alargarlo duele más.")],
  [("“Help if you can, and see from there.”", "「能帮就帮，实在不行再说。」", "「できることは手伝う。無理ならそのとき」", "‘도울 수 있으면 돕고, 정 안 되면 그때 말해.’", "« On aide si on peut, et sinon on verra. »", '“Si se puede, se ayuda; si no, ya se verá”.'),
   ("soft-hearted", "心软", "情に弱い", "마음이 약함", "le cœur tendre", "de corazón blando"),
   ("You’re soft-hearted; when someone asks, it’s hard to say no.", "心软，别人开口很难说不。", "情に弱く、頼まれるとなかなか断れない。", "마음이 약해서 부탁을 받으면 거절을 잘 못해요.", "Vous avez le cœur tendre : quand on vous demande, difficile de dire non.", "Tienes el corazón blando; si te piden algo, te cuesta decir que no.")],
  [("“Soft words, firm answer.”", "「话可以软，意思不能软。」", "「言い方はやわらかく、答えはぶれない」", "‘말은 부드럽게, 뜻은 분명하게.’", "« Des mots doux, une réponse ferme. »", '“Palabras suaves, respuesta firme”.'),
   ("gentle but firm", "软中带硬", "やわらかくて芯がある", "부드럽지만 단단함", "doux mais ferme", "suave pero firme"),
   ("You say no gently, but leave no doubt.", "拒绝人话说得软，意思不含糊。", "断るときは言葉はやわらかく、答えははっきり。", "거절할 때 말은 부드러워도 뜻은 분명해요.", "Vous refusez en douceur, mais sans ambiguïté.", "Dices que no con suavidad, pero sin dejar dudas.")])
R("late_view", "On being late, which would you say?", "说到迟到，哪句像你说的？", "遅刻のこと、言いそうなのは？", "지각에 대해, 어떤 말을 할 것 같아요?", "Sur les retards, vous diriez plutôt…", "Sobre llegar tarde, ¿qué dirías tú?")
Q("late_view",
  [("“Five minutes isn’t late.”", "「五分钟不算迟到。」", "「5 分は遅刻じゃない」", "‘5분은 지각이 아니야.’", "« Cinq minutes, ce n’est pas un retard. »", '“Cinco minutos no es llegar tarde”.'),
   ("relaxed about time", "心宽", "おおらか", "느긋함", "souple sur l’heure", "relajado con la hora"),
   ("You’re relaxed about time; five minutes isn’t late to you.", "时间上比较宽，觉得五分钟不算迟到。", "時間にはおおらかで、5 分は遅刻に入らないと思う。", "시간엔 느긋한 편이라 5분은 지각이 아니라고 생각해요.", "Vous êtes souple sur l’heure : cinq minutes, ce n’est pas un retard.", "Eres flexible con la hora; para ti cinco minutos no es llegar tarde.")],
  [("“Being late is stealing people’s time.”", "「迟到就是偷别人的时间。」", "「遅刻は人の時間を盗むこと」", "‘지각은 남의 시간을 훔치는 거야.’", "« Être en retard, c’est voler le temps des autres. »", '“Llegar tarde es robar el tiempo de los demás”.'),
   ("always on time", "守时", "時間厳守", "시간 엄수", "ponctuel", "puntual"),
   ("You’re always on time; to you, being late is stealing people’s time.", "特别守时，觉得迟到就是偷别人的时间。", "時間にはとても正確で、遅刻は人の時間を盗むことだと思う。", "시간을 꼭 지켜요. 지각은 남의 시간을 훔치는 거라고 생각해요.", "Très ponctuel : pour vous, être en retard, c’est voler le temps des autres.", "Eres muy puntual; para ti, llegar tarde es robar el tiempo de los demás.")],
  [("“I’m always early. Saves the panic.”", "「我都早到，省得心慌。」", "「いつも早めに着く。あわてたくないから」", "‘난 늘 일찍 가. 조마조마하기 싫어서.’", "« J’arrive toujours en avance, ça évite le stress. »", '“Yo siempre llego antes, así no me agobio”.'),
   ("always early", "爱早到", "早め派", "일찍 가는 편", "toujours en avance", "siempre llegas antes"),
   ("You like to be early; cutting it close makes you panic.", "习惯早到，卡着点会心慌。", "いつも早めに着く。ぎりぎりだと落ち着かない。", "늘 일찍 도착해요. 딱 맞춰 가면 조마조마해요.", "Vous arrivez toujours en avance ; juste à l’heure, vous stressez.", "Sueles llegar antes; ir justo de tiempo te agobia.")])
R("work_view", "On getting things done, which would you say?", "说到做事，你更像会说哪句？", "仕事のしかた、言いそうなのは？", "일하는 방식, 어떤 말을 할 것 같아요?", "Sur la façon de travailler, vous diriez plutôt…", "Sobre cómo trabajas, ¿qué dirías tú?")
Q("work_view",
  [("“If I say I’ll do it, it’s done.”", "「答应了就做到。」", "「引き受けたらやり遂げる」", "‘하기로 했으면 해내.’", "« Chose promise, chose faite. »", '“Lo que prometo, lo cumplo”.'),
   ("you keep your word", "说到做到", "有言実行", "말한 건 지킴", "vous tenez parole", "cumples tu palabra"),
   ("Keeping your word matters to you at work.", "做事看重说到做到。", "仕事では有言実行を大事にする。", "일할 때 말한 걸 지키는 걸 중요하게 여겨요.", "Au travail, tenir parole compte pour vous.", "En el trabajo te importa cumplir tu palabra.")],
  [("“First, let’s get it clear.”", "「先把事情问清楚。」", "「まず話をはっきりさせよう」", "‘먼저 일을 정확히 물어보자.’", "« D’abord, clarifions les choses. »", '“Primero, aclaremos las cosas”.'),
   ("you ask first", "先问清楚", "まず確認", "먼저 확인함", "vous clarifiez d’abord", "preguntas primero"),
   ("You find out exactly what’s needed before you start.", "做事先把要什么问清楚。", "まず何が必要かをはっきりさせてから始める。", "무엇이 필요한지 먼저 분명히 묻고 시작해요.", "Vous clarifiez le besoin avant de commencer.", "Antes de empezar, aclaras qué hace falta.")],
  [("“Make it and see. Less talk.”", "「做出来看，别光说。」", "「話すより作って見せる」", "‘말만 말고 만들어서 보자.’", "« On le fait et on voit, assez parlé. »", '“Menos hablar y más hacer”.'),
   ("you let the work talk", "用东西说话", "作って語る", "결과로 말함", "vous montrez plutôt que dire", "hablas con hechos"),
   ("You’d rather make something than talk about it.", "做事不爱空谈，做出来看。", "話すより、作って見せるほうが好き。", "말보다 직접 만들어 보여 주는 걸 좋아해요.", "Vous préférez faire que parler.", "Prefieres hacer algo a hablar de ello.")])

# hobbies
R("hobbies", "Which of these could you talk about for hours?", "哪几样，你聊起来就停不下来？", "話し出すと止まらないのは？", "어떤 이야기를 하면 멈출 수 없나요?", "De quoi pourriez-vous parler pendant des heures ?", "¿De qué podrías hablar durante horas?")
R("hobbies.sub", "Pick as many as you like.", "可以选几个。", "いくつでも選べます。", "여러 개 골라도 돼요.", "Plusieurs choix possibles.", "Puedes elegir varias.")
HOBBIES = [("Cooking", "做饭", "料理", "요리", "La cuisine", "Cocinar"), ("Travel", "旅行", "旅行", "여행", "Les voyages", "Viajar"),
           ("TV shows", "看剧", "ドラマ", "드라마", "Les séries", "Series"), ("Sports", "运动", "スポーツ", "운동", "Le sport", "Deporte"),
           ("Games", "游戏", "ゲーム", "게임", "Les jeux", "Videojuegos"), ("Music", "音乐", "音楽", "음악", "La musique", "Música"),
           ("Reading", "读书", "読書", "독서", "La lecture", "Leer"), ("Pets", "宠物", "ペット", "반려동물", "Les animaux", "Mascotas"),
           ("Photography", "拍照", "写真", "사진", "La photo", "Fotografía"), ("Raising kids", "带娃", "子育て", "육아", "Les enfants", "Los niños")]
for n, h in enumerate(HOBBIES):
    R(f"hobbies.{n}", *h)
R("hobby_more", "{0}: which are you?", "{0}这件事，你是哪种？", "{0}なら、どのタイプ？", "{0}, 어떤 쪽이에요?", "{0} : vous êtes plutôt…", "{0}: ¿cómo eres tú?")
Q("hobby_more.0",
  [("By feel, seasoning to taste", "凭感觉，放多少看心情", "感覚で、味つけは気分しだい", "감으로, 간은 기분 따라", "Au feeling, les doses selon l’humeur", "A ojo, según me apetezca"),
   ("cooking by feel", "做饭凭感觉", "料理は感覚", "요리는 감으로", "la cuisine au feeling", "cocinas a ojo"),
   ("You cook by feel and season to taste.", "做饭这件事，凭感觉，放多少看心情。", "料理は感覚で、味つけは気分しだい。", "요리는 감으로 하고 간은 기분 따라 맞춰요.", "Vous cuisinez au feeling, les doses selon l’humeur.", "Cocinas a ojo, según te apetezca.")],
  [("Step by step, from the recipe", "照着菜谱一步步来", "レシピどおりに一歩ずつ", "레시피대로 차근차근", "La recette, étape par étape", "Paso a paso, con la receta"),
   ("by the book", "照着来", "レシピどおり", "레시피대로", "à la lettre", "con la receta"),
   ("You follow the recipe step by step.", "做饭这件事，照着菜谱一步步来。", "料理はレシピどおりに一歩ずつ。", "요리는 레시피대로 차근차근 해요.", "Vous suivez la recette, étape par étape.", "Sigues la receta paso a paso.")],
  [("I mostly eat and say how good it is", "主要负责吃和夸", "食べてほめる係", "먹고 칭찬하는 담당", "Je mange et je complimente", "Yo como y felicito al cocinero"),
   ("chief taster", "负责吃", "食べる係", "먹는 담당", "préposé à la dégustation", "encargado de comer"),
   ("When it comes to cooking, you mostly eat and say how good it is.", "做饭这件事，主要负责吃和夸。", "料理は、食べてほめる係。", "요리는 주로 먹고 칭찬하는 쪽이에요.", "Côté cuisine, vous mangez et vous complimentez.", "En la cocina, lo tuyo es comer y felicitar.")])
Q("hobby_more.1",
  [("Just go, right now", "说走就走", "思い立ったら出発", "마음먹으면 바로 출발", "Partir sur un coup de tête", "Irme sin pensarlo"),
   ("always ready to go", "说走就走", "思い立ったら出発", "바로 출발", "toujours prêt à partir", "siempre listo para irte"),
   ("You travel on a whim.", "旅行这件事，说走就走。", "旅は思い立ったら出発。", "여행은 마음먹으면 바로 떠나요.", "Vous partez en voyage sur un coup de tête.", "Viajas sin pensarlo dos veces.")],
  [("Read up on it first", "提前做好功课", "しっかり下調べ", "미리 조사하기", "Bien me renseigner avant", "Informarme bien antes"),
   ("you do your homework", "爱做功课", "下調べ派", "미리 조사함", "vous préparez bien", "te lo preparas"),
   ("You read up before you travel.", "旅行这件事，提前做好功课。", "旅の前にはしっかり下調べ。", "여행 전에 미리 조사해요.", "Vous vous renseignez bien avant de partir.", "Te informas bien antes de viajar.")],
  [("Find one place and stay put", "找个地方住下不动", "1 か所でのんびり", "한곳에 머물기", "Un seul endroit, et ne plus bouger", 'Un lugar y no moverme'),
   ("you settle in", "住下不动", "のんびり派", "한곳에 머묾", "vous vous posez", 'te quedas en un lugar'),
   ("You like to pick one place and stay put.", "旅行这件事，找个地方住下不动。", "旅は 1 か所でのんびり過ごす。", "여행은 한곳에 머물며 쉬는 걸 좋아해요.", "En voyage, vous vous posez au même endroit.", 'De viaje, eliges un lugar y no te mueves.')])
Q("hobby_more.2",
  [("All in one go", "一口气看完", "一気見", "한 번에 몰아 보기", "D’une seule traite", "De una sentada"),
   ("a binge-watcher", "一口气看完", "一気見派", "몰아 보기", "tout d’une traite", "de una sentada"),
   ("You watch a whole show in one go.", "看剧这件事，一口气看完。", "ドラマは一気に見る。", "드라마는 한 번에 몰아 봐요.", "Vous regardez les séries d’une traite.", "Ves las series de una sentada.")],
  [("One episode a day", "一天一集慢慢看", "1 日 1 話ずつ", "하루 한 편씩 천천히", "Un épisode par jour", "Un capítulo al día"),
   ("one at a time", "慢慢看", "ゆっくり派", "천천히", "tranquillement", "con calma"),
   ("You watch one episode a day, taking your time.", "看剧这件事，一天一集慢慢看。", "ドラマは 1 日 1 話、ゆっくり見る。", "드라마는 하루 한 편씩 천천히 봐요.", "Vous regardez un épisode par jour, sans vous presser.", "Ves un capítulo al día, con calma.")],
  [("Chatting about it as I watch", "边看边跟人聊", "しゃべりながら見る", "보면서 수다 떨기", "En commentant avec quelqu’un", "Comentándola con alguien"),
   ("you talk while watching", "边看边聊", "しゃべりながら", "보면서 수다", "vous commentez", "la vas comentando"),
   ("You like talking about a show while you watch.", "看剧这件事，边看边跟人聊。", "ドラマは誰かとしゃべりながら見る。", "드라마는 누군가와 이야기하면서 봐요.", "Vous regardez les séries en les commentant.", "Ves las series comentándolas con alguien.")])
Q("hobby_more.3",
  [("A good sweat makes me happy", "出汗就开心", "汗をかけば幸せ", "땀 흘리면 기분 좋아요", "Transpirer me rend heureux", "Sudar me pone contento"),
   ("a good sweat", "爱出汗", "汗をかく派", "땀 흘리기", "une bonne suée", "te gusta sudar"),
   ("A good sweat is all you need to be happy.", "运动这件事，出汗就开心。", "運動は汗をかけば幸せ。", "운동은 땀만 흘려도 기분이 좋아요.", "Au sport, transpirer suffit à votre bonheur.", "Con el deporte, sudar ya te pone contento.")],
  [("Training to a plan", "有计划地练", "計画的に鍛える", "계획대로 훈련", "Avec un vrai programme", "Entreno con un plan"),
   ("you follow a plan", "照计划练", "計画的", "계획대로", "un vrai programme", "con un plan"),
   ("You train to a plan.", "运动这件事，有计划地练。", "運動は計画的に鍛える。", "운동은 계획대로 해요.", "Vous suivez un programme d’entraînement.", "Entrenas con un plan.")],
  [("Mostly to keep friends company", "主要是陪朋友", "友だちに付き合って", "주로 친구 따라", "Surtout pour accompagner des amis", "Sobre todo por acompañar"),
   ("good company", "陪着动", "お付き合い派", "친구 따라", "pour accompagner", "por acompañar"),
   ("You play sports mostly to keep friends company.", "运动这件事，主要是陪朋友。", "運動はたいてい友だちの付き合い。", "운동은 주로 친구 따라 해요.", "Vous faites du sport surtout pour accompagner vos amis.", "Haces deporte sobre todo por acompañar a amigos.")])
Q("hobby_more.4",
  [("No sleep until I win", "赢了才睡", "勝つまで寝ない", "이겨야 자요", "Pas au lit avant d’avoir gagné", "No me acuesto sin ganar"),
   ("you like to win", "好胜", "負けず嫌い", "승부욕", "vous aimez gagner", "te gusta ganar"),
   ("You don’t go to bed until you’ve won.", "游戏这件事，赢了才睡。", "ゲームは勝つまで寝ない。", "게임은 이겨야 자요.", "Vous ne dormez pas tant que vous n’avez pas gagné.", "No te acuestas hasta ganar la partida.")],
  [("Wandering around, no hurry", "慢慢逛，不着急", "のんびり歩き回る", "천천히 돌아다니기", "Me balader, sans me presser", "Pasear sin prisa"),
   ("you take your time", "慢慢逛", "のんびり派", "천천히", "tranquille", "sin prisa"),
   ("You like wandering around in a game, in no hurry.", "游戏这件事，慢慢逛，不着急。", "ゲームはのんびり歩き回る。", "게임은 서두르지 않고 천천히 돌아다녀요.", "Dans un jeu, vous vous baladez sans vous presser.", "En los juegos paseas sin prisa.")],
  [("Only with friends", "只跟朋友一起玩", "友だちとだけ", "친구하고만", "Seulement avec des amis", "Solo con amigos"),
   ("better together", "一起玩", "みんなで", "함께", "à plusieurs", "en compañía"),
   ("You only play with friends.", "游戏这件事，只跟朋友一起玩。", "ゲームは友だちとだけ。", "게임은 친구하고만 해요.", "Vous ne jouez qu’avec des amis.", "Solo juegas con amigos.")])
Q("hobby_more.5",
  [("Everywhere I go", "走到哪听到哪", "どこでも聴く", "어디서나 들어요", "Partout où je vais", "Allá donde voy"),
   ("never without music", "离不开歌", "音楽が手放せない", "노래 없인 못 삶", "jamais sans musique", "nunca sin música"),
   ("You have music on wherever you go.", "音乐这件事，走到哪听到哪。", "音楽はどこへ行っても聴いている。", "어디를 가든 음악을 들어요.", "Vous écoutez de la musique partout.", "Escuchas música allá donde vas.")],
  [("I play and sing too", "自己也弹也唱", "自分でも弾いて歌う", "직접 연주하고 불러요", "Je joue et je chante aussi", "También toco y canto"),
   ("you make your own", "自己来", "自分でやる派", "직접 함", "vous en faites", "la haces tú"),
   ("You play and sing yourself.", "音乐这件事，自己也弹也唱。", "音楽は自分でも弾いて歌う。", "직접 연주하고 노래도 해요.", "Vous jouez et chantez vous-même.", "Tú también tocas y cantas.")],
  [("The same old songs", "就认那几首老歌", "いつもの懐メロ", "늘 듣던 옛 노래", "Toujours les mêmes vieilles chansons", "Las mismas canciones de siempre"),
   ("loyal to the classics", "认老歌", "懐メロ派", "옛 노래 파", "fidèle aux classiques", "fiel a las de siempre"),
   ("You stick to the same old songs.", "音乐这件事，就认那几首老歌。", "音楽はいつもの懐メロばかり。", "늘 듣던 옛 노래만 들어요.", "Vous écoutez toujours les mêmes vieilles chansons.", "Escuchas las mismas canciones de siempre.")])
Q("hobby_more.6",
  [("A bit of everything", "什么都翻翻", "なんでも少しずつ", "이것저것 들춰 봐요", "Un peu de tout", "Un poco de todo"),
   ("curious about everything", "翻得杂", "雑食派", "이것저것", "un peu de tout", "de todo un poco"),
   ("You read a bit of everything.", "读书这件事，什么都翻翻。", "読書はなんでも少しずつ。", "책은 이것저것 들춰 봐요.", "Vous lisez un peu de tout.", "Lees un poco de todo.")],
  [("One book, cover to cover", "一本读到底", "1 冊を最後まで", "한 권을 끝까지", "Un livre, jusqu’au bout", "Un libro, hasta el final"),
   ("cover to cover", "读到底", "最後まで", "끝까지", "jusqu’au bout", "hasta el final"),
   ("You read one book through to the end.", "读书这件事，一本读到底。", "1 冊を最後まで読み通す。", "한 권을 끝까지 읽어요.", "Vous lisez un livre jusqu’au bout.", "Lees cada libro hasta el final.")],
  [("I buy more than I read", "买得多看得少", "買うほうが多い", "사는 게 읽는 것보다 많아요", "J’en achète plus que je n’en lis", "Compro más de lo que leo"),
   ("a book hoarder", "爱囤书", "積ん読派", "책 쌓아 두기", "les piles à lire", "acumulas libros"),
   ("You buy more books than you read.", "读书这件事，买得多看得少。", "本は読むより買うほうが多い。", "책은 읽는 것보다 사는 게 더 많아요.", "Vous achetez plus de livres que vous n’en lisez.", "Compras más libros de los que lees.")])
Q("hobby_more.7",
  [("I have one, and I’m at its service", "家里有一只，天天伺候", "家に 1 匹いて、毎日お世話", "집에 있어요, 매일 모셔요", "J’en ai un, et je suis à son service", "Tengo uno y vivo a su servicio"),
   ("you have one", "有一只", "1 匹いる", "한 마리 있음", "vous en avez un", "tienes uno"),
   ("You have a pet, and you’re at its service.", "宠物这件事，家里有一只，天天伺候。", "家にペットがいて、毎日お世話している。", "집에 반려동물이 있어서 매일 모셔요.", "Vous avez un animal, et vous êtes à son service.", "Tienes una mascota y vives a su servicio.")],
  [("Other people’s are enough for me", "看别人的就满足", "人のを見るだけで満足", "남의 걸 보는 걸로 만족", "Ceux des autres me suffisent", "Me basta con los de otros"),
   ("admiring from afar", "云养", "見る専門", "랜선 집사", "de loin", "de lejos"),
   ("You’re happy just seeing other people’s pets.", "宠物这件事，看别人的就满足。", "ペットは人のを見るだけで満足。", "남의 반려동물을 보는 걸로 만족해요.", "Les animaux des autres vous suffisent.", "Te basta con ver las mascotas de otros.")],
  [("I’ll get one some day", "早晚要养一只", "いつか飼いたい", "언젠가 키울 거예요", "J’en aurai un, un jour", "Algún día tendré uno"),
   ("one day", "惦记着", "いつかは", "언젠가", "un jour", "algún día"),
   ("You’ll get a pet some day.", "宠物这件事，早晚要养一只。", "いつかペットを飼うつもり。", "언젠가 반려동물을 키울 생각이에요.", "Un jour, vous aurez un animal.", "Algún día tendrás una mascota.")])
Q("hobby_more.8",
  [("I snap whatever looks nice", "看到好看的就拍", "きれいなら撮る", "예쁘면 바로 찍어요", "Je prends ce qui est beau", 'Tomo fotos de lo que me gusta'),
   ("quick snaps", "随手拍", "気軽に撮る", "바로 찍음", "au fil de l’eau", "sobre la marcha"),
   ("You take a photo of whatever looks nice.", "拍照这件事，看到好看的就拍。", "きれいなものを見たら撮る。", "예쁜 걸 보면 바로 찍어요.", "Vous photographiez ce qui est beau.", 'Tomas fotos de todo lo que te parece bonito.')],
  [("I’ll wait hours for one shot", "为一张等半天", "1 枚のために何時間も待つ", "한 장을 위해 한참 기다려요", "J’attends des heures pour une photo", "Espero horas por una foto"),
   ("you can wait", "等得起", "待てる派", "기다릴 줄 앎", "vous savez attendre", "sabes esperar"),
   ("You’ll wait hours for the right shot.", "拍照这件事，为一张等半天。", "1 枚のために何時間でも待つ。", "한 장을 위해 한참 기다려요.", "Vous attendez des heures pour la bonne photo.", "Esperas horas por la foto perfecta.")],
  [("Mostly of my friends", "专给朋友拍", "友だちを撮る専門", "친구들을 찍어 줘요", "Surtout mes amis", "Sobre todo a mis amigos"),
   ("you shoot your friends", "给人拍", "人を撮る", "친구를 찍음", "les autres", "a los demás"),
   ("You mostly take photos of your friends.", "拍照这件事，专给朋友拍。", "写真は友だちを撮る専門。", "주로 친구들을 찍어 줘요.", "Vous photographiez surtout vos amis.", 'Sobre todo les tomas fotos a tus amigos.')])
Q("hobby_more.9",
  [("Going wild together", "带着一起疯", "一緒にはしゃぐ", "같이 신나게 놀기", "On fait les fous ensemble", 'Hacer locuras juntos'),
   ("wild together", "一起疯", "一緒にはしゃぐ", "같이 신남", "les fous ensemble", 'locuras juntos'),
   ("You go wild along with the kids.", "带娃这件事，带着一起疯。", "子どもと一緒にはしゃぐ。", "아이와 함께 신나게 놀아요.", "Vous faites les fous avec les enfants.", 'Haces locuras con los niños.')],
  [("Explaining things, patiently", "讲道理，慢慢来", "ゆっくり言って聞かせる", "차분히 설명해 주기", "Expliquer, avec patience", "Explicar las cosas con paciencia"),
   ("patient", "有耐心", "忍耐強い", "참을성 있음", "patient", "con paciencia"),
   ("You explain things to the kids, patiently.", "带娃这件事，讲道理，慢慢来。", "子どもにはゆっくり言って聞かせる。", "아이에게 차분히 설명해 줘요.", "Avec les enfants, vous expliquez, patiemment.", "Con los niños explicas las cosas con paciencia.")],
  [("A battle of wits every day", "每天斗智斗勇", "毎日が知恵比べ", "매일 두뇌 싸움", "Une bataille de ruses chaque jour", "Una batalla de ingenio diaria"),
   ("a battle of wits", "斗智斗勇", "知恵比べ", "두뇌 싸움", "bataille de ruses", "batalla de ingenio"),
   ("With the kids, every day is a battle of wits.", "带娃这件事，每天斗智斗勇。", "子育ては毎日が知恵比べ。", "육아는 매일 두뇌 싸움이에요.", "Avec les enfants, c’est chaque jour une bataille de ruses.", "Con los niños, cada día es una batalla de ingenio.")])
Q("hobby_more.other",
  [("Whenever I have a minute", "一有空就弄", "ひまさえあれば", "틈만 나면 해요", "Dès que j’ai une minute", "En cuanto tengo un rato"),
   ("whenever you can", "一有空就弄", "ひまさえあれば", "틈만 나면", "dès que possible", "en cuanto puedes"),
   ("{0}: whenever you have a minute.", "{0}这件事，一有空就弄。", "{0}は、ひまさえあれば。", "{0}: 틈만 나면 해요.", "{0} : dès que vous avez une minute.", "{0}: en cuanto tienes un rato.")],
  [("I take it seriously", "认真钻研那种", "本気で取り組む", "진지하게 파고들어요", "Je creuse sérieusement", "Me lo tomo en serio"),
   ("you dig deep", "爱钻研", "とことん派", "파고듦", "vous creusez", "profundizas"),
   ("{0}: you take it seriously.", "{0}这件事，认真钻研那种。", "{0}は、本気で取り組む。", "{0}: 진지하게 파고들어요.", "{0} : vous creusez sérieusement.", "{0}: te lo tomas en serio.")],
  [("Just for fun", "图个开心", "楽しければいい", "재미로 해요", "Juste pour le plaisir", "Solo por diversión"),
   ("just for fun", "图开心", "楽しむ派", "재미로", "pour le plaisir", "por diversión"),
   ("{0}: just for fun.", "{0}这件事，图个开心。", "{0}は、楽しければいい。", "{0}: 재미로 해요.", "{0} : juste pour le plaisir.", "{0}: solo por diversión.")])

# “What I can tell about you”: the words are the whole sentence above
R("insight.1", "{0}.", "你{0}。", "{0}。", "{0}.", "{0}.", "{0}.")
R("insight.2", "{0}; {1}.", "你{0}；{1}。", "{0}。{1}。", "{0}. {1}.", "{0} ; {1}.", "{0}; {1}.")

# tone
def T(key, rows):
    for n, (name, says) in enumerate(rows):
        R(f"{key}.{n}", *name)
        R(f"{key}.{n}.sub", *says)


EASY = ("Easygoing", "随和一点", "気さくに", "편안하게", "Détendu", "Relajado")
SHORT = ("Short", "简短一点", "短めに", "짧게", "Bref", "Breve")
WARM = ("Warm", "热情一点", "明るく", "다정하게", "Chaleureux", "Cariñoso")
FORMAL = ("Formal", "正式一点", "ていねいに", "격식 있게", "Formel", "Formal")
R("tone", "A friend texts: “I’m late again, you’re not mad, are you?” What do you say?", "朋友说「我又迟到了，你不会生气吧」，你怎么回？", "友だちに「また遅刻しちゃった、怒ってないよね？」と聞かれたら、どう答える？", "친구가 ‘나 또 늦었는데, 화난 거 아니지?’라고 물으면 뭐라고 답해요?", "Un ami vous écrit : « Je suis encore en retard, tu ne m’en veux pas ? » Vous répondez…", "Un amigo te escribe: “Llego tarde otra vez, ¿no te enojas, verdad?”. ¿Qué le dices?")
T("tone", [
    (EASY, ("No worries, take your time!", "没事没事，慢慢来～", "大丈夫大丈夫、ゆっくりおいで〜", "괜찮아 괜찮아, 천천히 와~", "Pas de souci, prends ton temps :)", "Tranqui, sin prisa :)")),
    (SHORT, ("It’s fine. Hurry up.", "没事，快来。", "大丈夫。早く来て。", "괜찮아, 빨리 와.", "Ça va. Dépêche-toi.", "No pasa nada. Ven ya.")),
    (("Jokey", "爱开玩笑", "冗談まじりに", "농담 섞어서", "Blagueur", "Bromista"), ("Furious. One bubble tea and you’re forgiven.", "气着呢，拿杯奶茶来赎。", "怒ってる。タピオカ 1 杯で許す。", "화났지. 밀크티 한 잔이면 봐줄게.", "Furieux. Un bubble tea et je te pardonne.", "Furioso. Con un té de burbujas te perdono.")),
    (WARM, ("Of course not! Get here safe, I’m waiting!", "怎么会呀！路上小心，等你！", "怒るわけないよ！ 気をつけてね、待ってる！", "그럴 리가! 조심히 와, 기다릴게!", "Mais non ! Fais attention en route, je t’attends !", '¡Para nada! ¡Ven con cuidado, te espero!')),
    (FORMAL, ("That’s all right. Please travel safely.", "没关系，路上注意安全。", "かまいません。気をつけてお越しください。", "괜찮습니다. 조심히 오세요.", "Ce n’est pas grave. Soyez prudent en chemin.", "No pasa nada. Ve con cuidado.")),
    (("Gentle", "温和细腻", "おだやかに", "부드럽고 섬세하게", "Doux", "Suave"), ("Not mad at all. Don’t rush, I’ll just sit for a bit.", "不气，你别着急，我先坐会儿。", "怒ってないよ。あわてないで、座って待ってるね。", "화 안 났어. 서두르지 마, 나 좀 앉아 있을게.", "Je ne t’en veux pas. Ne cours pas, je m’assois un peu.", 'No me enojo. No corras, me siento un rato.')),
])
T("tone_more", [
    (("Straight to it", "爽快直接", "ストレートに", "시원시원하게", "Direct", "Directo"), ("I’ll live. Next one’s on you.", "还行，下次你请。", "まあいいよ。次はおごりね。", "그럭저럭. 다음엔 네가 사.", "Ça ira. La prochaine, c’est toi qui paies.", 'Está bien. La próxima la pagas tú.')),
    (("Unhurried", "慢悠悠的", "のんびりと", "느긋하게", "Tranquille", "Con calma"), ("Hmm… it’s okay, I just got here too.", "嗯……没事，我也刚到。", "うーん……大丈夫、私も今着いたとこ。", "음… 괜찮아, 나도 방금 왔어.", "Hmm… ça va, je viens d’arriver aussi.", "Mmm… no pasa nada, yo también acabo de llegar.")),
    (("A little sharp", "有点毒舌", "ちょっと毒舌", "살짝 독설", "Un peu piquant", 'Con un poco de veneno'), ("Mad? No, I’m used to it. When were you ever on time?", "不气，习惯了，哪回准过。", "怒ってないよ、慣れたから。間に合ったことあったっけ？", "화 안 나, 익숙해. 언제 제때 온 적 있어?", "Non, j’ai l’habitude. Tu as déjà été à l’heure ?", 'No, ya estoy acostumbrado. ¿Cuándo llegaste a tiempo?')),
    (("Chatty", "爱用语气词", "語尾多めで", "말끝이 풍부하게", "Bavard", "Parlanchín"), ("Oh, come on, it’s nothing, really!", "哎呀，多大点事嘛！", "もう〜、そんなの全然いいってば！", "에이, 그게 뭐 대수라고!", "Oh là là, mais ce n’est rien, voyons !", '¡Ay, no es para tanto!')),
    (("Well organized", "条理清楚", "順序立てて", "조리 있게", "Organisé", "Ordenado"), ("Not mad. Where are you? How much longer?", "不生气。到哪了？还要多久？", "怒ってない。今どこ？ あとどのくらい？", "화 안 났어. 어디야? 얼마나 걸려?", "Je ne t’en veux pas. Tu es où ? Encore combien de temps ?", 'No me enojo. ¿Por dónde vas? ¿Cuánto te falta?')),
    (("Low-key", "淡淡的", "あっさりと", "담담하게", "Discret", "Sobrio"), ("No.", "没。", "べつに。", "아니.", "Non.", "No.")),
])
R("tone_work", "{0} ask “Do you charge?” What do you say?", "{0}问你「收费吗」，你会怎么回？", "{0}に「料金はかかりますか」と聞かれたら、どう答える？", "{0}이(가) ‘유료인가요?’라고 물으면 뭐라고 답해요?", "{0} vous demandent « C’est payant ? ». Vous répondez…", "{0} te preguntan “¿Cobras?”. ¿Qué dices?")
W_NAMES = [("The way I always talk", "跟我平时说话一样", "ふだんの話し方で", "평소 말투 그대로", "Comme je parle d’habitude", "Como hablo siempre"), FORMAL, SHORT, WARM,
           ("Patient", "耐心细致", "じっくり丁寧に", "차근차근 친절하게", "Patient", "Paciente"), ("Polite", "客气一点", "礼儀正しく", "공손하게", "Poli", "Cortés")]
W_MORE = [("Friendly", "亲切自然", "親しみやすく", "친근하게", "Naturel", "Cercano"), ("Measured", "稳重一点", "落ち着いて", "차분하게", "Posé", "Sereno"), ("To the point", "直截了当", "単刀直入に", "단도직입적으로", "Sans détour", "Al grano"),
          ("Lively", "活泼一点", "元気に", "활기차게", "Vif", "Animado"), ("Clear", "讲得明白", "分かりやすく", "알기 쉽게", "Clair", "Claro"), ("Modest", "谦和一点", "謙虚に", "겸손하게", "Modeste", "Modesto")]
SAYS = {
    "free": [
        ("It’s free, go ahead and use it!", "不收费的，放心用～", "無料だよ、気軽に使って〜", "무료예요, 편하게 쓰세요~", "C’est gratuit, n’hésitez pas :)", "Es gratis, úsalo sin problema :)"),
        ("Hello, there is no charge at present.", "您好，目前不收费。", "こんにちは。現在は無料です。", "안녕하세요, 현재는 무료입니다.", "Bonjour, c’est gratuit pour le moment.", "Hola, por ahora no se cobra."),
        ("No, it’s free.", "不收。", "無料です。", "무료예요.", "Non, c’est gratuit.", "No, es gratis."),
        ("It’s free! Ask me anything, any time!", "不收费哦，有问题随时找我！", "無料ですよ！ 何かあればいつでもどうぞ！", "무료예요! 궁금한 건 언제든 물어보세요!", "C’est gratuit ! Écrivez-moi quand vous voulez !", "¡Es gratis! ¡Pregúntame lo que quieras!"),
        ("It’s free, and if anything feels awkward to use, just tell me.", "不收费的，哪里用着不顺手，都可以跟我说。", "無料です。使いにくいところがあれば、何でも言ってください。", "무료예요. 쓰다가 불편한 점이 있으면 뭐든 말해 주세요.", "C’est gratuit, et si quelque chose vous gêne à l’usage, dites-le-moi.", "Es gratis, y si algo te resulta incómodo de usar, dímelo."),
        ("Thank you for your interest. It’s free for now.", "谢谢关注，目前是免费的。", "ご興味ありがとうございます。いまは無料です。", "관심 가져 주셔서 감사합니다. 지금은 무료예요.", "Merci de votre intérêt, c’est gratuit pour l’instant.", "Gracias por tu interés, por ahora es gratis.")],
    "list": [
        ("Yes, there’s a price list, I’ll show you!", "收的，有价目表，我发你看看～", "有料だよ、料金表があるから見せるね〜", "유료예요, 가격표 보여 드릴게요~", "Oui, il y a une grille de tarifs, je vous la montre :)", 'Sí, hay lista de precios, te la muestro :)'),
        ("Hello, yes, according to the price list.", "您好，收费，按价目表来。", "こんにちは。料金表のとおり有料です。", "안녕하세요, 가격표에 따라 유료입니다.", "Bonjour, oui, selon la grille de tarifs.", "Hola, sí, según la lista de precios."),
        ("Yes, there’s a price list.", "收，有价目表。", "有料です。料金表あり。", "유료예요. 가격표 있어요.", "Oui, voir les tarifs.", "Sí, hay lista de precios."),
        ("Yes! Let me take you through the price list!", "收的哦，我给你讲讲价目表！", "有料ですよ！ 料金表をご説明しますね！", "유료예요! 가격표 설명해 드릴게요!", "Oui ! Je vous explique les tarifs !", "¡Sí! ¡Te explico la lista de precios!"),
        ("Yes. Tell me what you need first, and I’ll work it out from the price list.", "收费的，先说说你要什么，我照价目表给你算清楚。", "有料です。まずご希望を聞かせてください。料金表に沿って計算します。", "유료예요. 먼저 필요한 걸 말해 주시면 가격표대로 정확히 계산해 드릴게요.", "Oui. Dites-moi d’abord ce qu’il vous faut, je ferai le calcul d’après les tarifs.", "Sí. Dime primero qué necesitas y te lo calculo con la lista."),
        ("Thank you for your interest. There is a charge; please see the price list.", "谢谢关注，是收费的，请看价目表。", "ご興味ありがとうございます。有料ですので、料金表をご覧ください。", "관심 감사합니다. 유료이니 가격표를 봐 주세요.", "Merci de votre intérêt. C’est payant, voici les tarifs.", "Gracias por tu interés. Es de pago; mira la lista de precios.")],
    "talk": [
        ("Yes, depends what you need. Let’s talk!", "收的，看你要做什么，咱们聊聊～", "有料だよ。内容しだいだから、話そう〜", "유료예요. 뭘 하실지에 따라 달라요. 얘기해 봐요~", "Oui, ça dépend de votre besoin, parlons-en :)", "Sí, depende de lo que necesites. ¡Hablemos!"),
        ("Hello, yes. It depends on what is needed.", "您好，收费，具体看需求。", "こんにちは。有料で、内容によって変わります。", "안녕하세요, 유료이며 내용에 따라 다릅니다.", "Bonjour, oui, selon le besoin.", "Hola, sí, según lo que haga falta."),
        ("Yes, it depends.", "收，看情况谈。", "有料です。内容しだい。", "유료예요. 상황 봐서요.", "Oui, ça dépend.", "Sí, depende."),
        ("Yes! Tell me what you’d like and we’ll look at it together!", "收的哦，说说你想要什么，咱们一起看！", "有料ですよ！ ご希望を聞かせて、一緒に考えましょう！", "유료예요! 원하시는 걸 말해 주시면 같이 봐요!", "Oui ! Dites-moi ce que vous voulez, on regarde ensemble !", "¡Sí! ¡Cuéntame qué quieres y lo vemos juntos!"),
        ("Yes. Tell me your situation first, then I’ll give you a firm figure.", "收费的，先说说你的情况，我再给你一个准数。", "有料です。まず状況を聞かせてください。それから正確な金額をお伝えします。", "유료예요. 먼저 상황을 말해 주시면 정확한 금액을 알려 드릴게요.", "Oui. Expliquez-moi d’abord votre situation, je vous donnerai un chiffre précis.", "Sí. Cuéntame primero tu caso y te doy una cifra exacta."),
        ("Thank you for your interest. There is a charge; we can go into the details.", "谢谢关注，是收费的，具体可以细谈。", "ご興味ありがとうございます。有料ですので、詳しくご相談ください。", "관심 감사합니다. 유료이며 자세한 건 상의해요.", "Merci de votre intérêt. C’est payant, parlons-en en détail.", "Gracias por tu interés. Es de pago; podemos hablar de los detalles.")],
}
for kind, says in SAYS.items():
    T(f"tone_work.{kind}", list(zip(W_NAMES, says)))
    T(f"tone_work_more.{kind}", list(zip(W_MORE, says)))
R("note.too_formal", "Not too formal. Casual, like a text message.", "别太正式，随便一点，像发消息。", "かたくならず、メッセージみたいに気軽に。", "너무 딱딱하지 않게, 메시지 보내듯 편하게.", "Pas trop formel, décontracté, comme un message.", "Nada de formalidades: informal, como en un chat.")
R("note.too_casual", "Not too casual. A bit more measured.", "别太随便，稳一点。", "くだけすぎず、少し落ち着いて。", "너무 가볍지 않게, 조금 차분하게.", "Pas trop familier, un peu plus posé.", "Sin pasarte de informal, un poco más sereno.")
R("note.too_much", "Keep it shorter. A sentence or two is enough.", "话再短一点，一两句就够。", "もっと短く。1、2 文で十分。", "말을 더 짧게, 한두 문장이면 충분해요.", "Plus court : une phrase ou deux suffisent.", "Más corto: con una o dos frases basta.")

# write it yourself, work forks
R("free", "Anything else you’d like me to know?", "还有想让我知道的吗？", "ほかに知っておいてほしいことは？", "더 알려 주고 싶은 게 있나요?", "Autre chose que je devrais savoir ?", "¿Quieres que sepa algo más?")
R("free_work", "Tell me about your work", "说说你的工作吧", "仕事のことを教えて", "하는 일을 들려주세요", "Parlez-moi de votre travail", "Cuéntame de tu trabajo")
R("work_fork", "Do people come to you about work, or to work together?", "会有人来找你谈工作、谈合作吗？", "仕事や協力の相談に来る人はいますか？", "일이나 협업 이야기로 찾아오는 사람이 있나요?", "Vient-on vous voir pour le travail ou pour collaborer ?", "¿Viene gente a hablarte de trabajo o de colaborar?")
R("work_fork.sub", "If “Yes”, I’ll ask a little more about what you do and who I should talk to for you.", "选「会」，我再问几句你做什么、帮你招呼谁。", "「いる」なら、お仕事と、誰のお相手をするかをもう少し聞きます。", "‘있어요’를 고르면 하는 일과 누구를 맞이할지 조금 더 물을게요.", "Si « Oui », je vous demanderai ce que vous faites et qui je dois accueillir.", "Si eliges “Sí”, te preguntaré un poco más: a qué te dedicas y a quién atiendo.")
R("work_fork.0", "Yes", "会", "いる", "있어요", "Oui", "Sí")
R("work_fork.0.sub", "Talk to them for me", "帮我招呼一下", "代わりに応対して", "대신 맞이해 줘", "Accueillez-les pour moi", "Atiéndelos por mí")
R("work_fork.1", "No", "不会", "いない", "없어요", "Non", "No")
R("work_fork.1.sub", "Just everyday chat, ready to use now", "就聊日常，现在就能用", "日常の話だけ、もう使えます", "일상 대화만, 바로 쓸 수 있어요", "Juste le quotidien, prêt dès maintenant", "Solo charla del día a día, listo ya")

# work
R("work_what", "What do you mainly do?", "你主要做什么？", "おもに何をしていますか？", "주로 무슨 일을 하나요?", "Que faites-vous principalement ?", "¿A qué te dedicas?")
for n, (a, b) in enumerate([
    (("I have a job", "上班", "勤めている", "직장에 다녀요", "Je suis salarié", "Trabajo para alguien"), ("At a company or organization", "在公司、单位里做事", "会社や団体で働く", "회사나 기관에서 일해요", "Dans une entreprise, une organisation", "En una empresa u organización")),
    (("I work for myself", "自己做事", "自分でやっている", "내 일을 해요", "Je suis à mon compte", "Tengo algo propio"), ("A shop, a company", "开店、开公司", "店や会社を経営", "가게나 회사를 운영", "Une boutique, une société", "Una tienda, una empresa")),
    (("I take on jobs", "接活", "仕事を請け負う", "일감을 받아요", "Je travaille à la mission", "Hago encargos"), ("Freelance, paid per job", "自由职业、按单收钱", "フリーランス、案件ごと", "프리랜서, 건별로 받아요", "Freelance, payé à la mission", 'Independiente, por encargo')),
]):
    R(f"work_what.{n}", *a)
    R(f"work_what.{n}.sub", *b)
R("work_kind", "What kind is it?", "做的是哪一类？", "どんな種類ですか？", "어떤 종류인가요?", "De quel genre ?", "¿De qué tipo?")
KINDS = {
    "gig": [(("Design and content", "做设计和内容", "デザイン・コンテンツ", "디자인과 콘텐츠", "Design et contenu", "Diseño y contenidos"), ("Drawing, filming, writing", "画图、拍摄、写稿", "イラスト、撮影、執筆", "그림, 촬영, 글쓰기", "Dessin, tournage, rédaction", 'Dibujo, video, textos')),
            (("Apps and websites", "做程序和网站", "プログラム・サイト制作", "프로그램과 웹사이트", "Applications et sites", "Programas y webs"), ("Built to order", "按单开发", "案件ごとに開発", "건별 개발", "Développés à la commande", "Desarrollo por encargo")),
            (("Consulting and teaching", "做咨询和上课", "相談・レッスン", "상담과 수업", "Conseil et cours", "Asesoría y clases"), ("By the session or the hour", "按次、按小时", "回数・時間ごと", "횟수나 시간 단위", "À la séance ou à l’heure", "Por sesión o por horas")),
            (("Work at people’s homes", "上门做事", "出張サービス", "방문 서비스", "À domicile", "A domicilio"), ("Remodeling, repairs, cleaning", "装修、维修、家政", "内装、修理、家事", "인테리어, 수리, 가사", "Travaux, réparations, ménage", 'Remodelaciones, arreglos, limpieza'))],
    "job": [(("Technical work", "做技术", "技術", "기술", "Technique", "Técnico"), ("Programming, engineering, repairs", "写程序、工程、维修", "開発、工事、修理", "프로그래밍, 엔지니어링, 수리", "Code, ingénierie, maintenance", "Programación, ingeniería, reparaciones")),
            (("Working with people", "跟人打交道", "人と接する仕事", "사람을 상대하는 일", "Au contact des gens", "Trato con gente"), ("Sales, support, HR", "销售、客服、人事", "営業、サポート、人事", "영업, 고객 지원, 인사", "Vente, support, RH", "Ventas, atención, RR. HH.")),
            (("Content and design", "做内容和设计", "コンテンツ・デザイン", "콘텐츠와 디자인", "Contenu et design", "Contenidos y diseño"), ("Writing, design, marketing", "文案、设计、运营", "ライティング、デザイン、運営", "글, 디자인, 운영", "Rédaction, design, animation", "Textos, diseño, marketing")),
            (("Managing", "管事管人", "管理", "관리", "Gestion", "Gestión"), ("Projects, teams", "管项目、管团队", "プロジェクトやチーム", "프로젝트, 팀", "Projets, équipes", 'Proyectos, computadoras'))],
    "own": [(("A shop", "开店卖东西", "お店", "가게 운영", "Une boutique", "Una tienda"), ("Online or on the street", "网店、实体店都算", "ネットでも実店舗でも", "온라인, 오프라인 모두", "En ligne ou en ville", 'En línea o física')),
            (("Apps or websites", "做 App 或网站", "アプリやサイト", "앱이나 웹사이트", "Des applis ou des sites", "Apps o webs"), ("Your own product for people to use", "自己做产品给人用", "自分の製品をつくる", "직접 만든 제품", "Votre propre produit", "Tu propio producto")),
            (("Services", "做服务", "サービス", "서비스", "Des services", "Servicios"), ("Design, consulting, teaching…", "设计、咨询、上课……", "デザイン、相談、レッスン……", "디자인, 상담, 수업…", "Design, conseil, cours…", "Diseño, asesoría, clases…"))],
}
for k, rows in KINDS.items():
    for n, (a, b) in enumerate(rows):
        R(f"work_kind.{k}.{n}", *a)
        R(f"work_kind.{k}.{n}.sub", *b)
for k, a, b in [
    ("app", KINDS["own"][1][0], KINDS["own"][1][1]),
    ("game", ("Games", "做游戏", "ゲーム制作", "게임 제작", "Des jeux", "Juegos"), ("Games you make for people to play", "自己做游戏给人玩", "自分で作って遊んでもらう", "직접 만들어 즐기게 하기", "Vos jeux, pour les autres", "Juegos tuyos para otros")),
    ("shop", KINDS["own"][0][0], KINDS["own"][0][1]),
    ("content", ("Writing and content", "写东西、做内容", "執筆・コンテンツ", "글과 콘텐츠", "Écriture et contenu", "Escribir y crear contenidos"), ("Articles, videos, courses", "文章、视频、课程", "記事、動画、講座", "글, 영상, 강의", "Articles, vidéos, cours", 'Artículos, videos, cursos')),
    ("research", ("Research and data", "做研究、分析数据", "研究・データ分析", "연구와 데이터 분석", "Recherche et données", "Investigación y datos"), ("Papers, reports, models", "论文、报表、模型", "論文、レポート、モデル", "논문, 보고서, 모델", "Articles, rapports, modèles", "Artículos, informes, modelos")),
    ("design", ("Design", "做设计", "デザイン", "디자인", "Design", "Diseño"), ("Drawing, branding, interfaces", "画图、品牌、界面", "イラスト、ブランド、画面", "그림, 브랜드, 화면", "Illustration, marque, interfaces", "Ilustración, marca, interfaces")),
]:
    R(f"projects.{k}", *a)
    R(f"projects.{k}.sub", *b)
R("serves", "Who comes to you?", "谁会来找你？", "誰が訪ねてきますか？", "누가 찾아오나요?", "Qui vient vous voir ?", "¿Quién viene a buscarte?")
R("serves.sub", "Pick as many as you like. I’ll talk to them for you.", "可以选几个。他们来了，我替你招呼。", "いくつでも選べます。来たら私がお相手します。", "여러 개 골라도 돼요. 오면 내가 대신 맞이할게요.", "Plusieurs choix possibles. Je les accueillerai pour vous.", "Puedes elegir varios. Yo los atiendo por ti.")
for n, w in enumerate([
    ("Customers", "客户", "お客さん", "고객", "Des clients", "Clientes"),
    ("People who want to work together", "想合作的人", "協力したい人", "협업하고 싶은 사람", "Ceux qui veulent collaborer", "Gente que quiere colaborar"),
    ("People in my field", "同行", "同業者", "같은 업계 사람", "Des confrères", "Colegas del sector"),
    ("Job applicants", "来应聘的人", "応募者", "지원자", "Des candidats", "Candidatos"),
    ("Press and writers", "媒体和写文章的人", "メディアや書き手", "언론과 글 쓰는 사람", "La presse et les rédacteurs", "Prensa y gente que escribe"),
]):
    R(f"serves.{n}", *w)
R("does", "When they come, what should I do for you?", "他们来了，要我替你做哪几样？", "来たら、私は何をしましょう？", "그 사람들이 오면 무엇을 대신할까요?", "Quand ils viennent, que dois-je faire pour vous ?", "Cuando vengan, ¿qué hago por ti?")
R("does.sub", "Pick as many as you like. Whatever I can’t decide, I leave to you.", "可以选几个。做不了主的，我都请你本人来回。", "いくつでも選べます。決められないことは、あなた本人にお願いします。", "여러 개 골라도 돼요. 내가 정할 수 없는 건 본인에게 넘길게요.", "Plusieurs choix possibles. Ce que je ne peux pas décider, je vous le laisse.", "Puedes elegir varias. Lo que no puedo decidir te lo dejo a ti.")
for k, a, b in [
    ("answer", ("Answer common questions", "回答常问的事", "よくある質問に答える", "자주 묻는 것에 답하기", "Répondre aux questions courantes", "Responder a lo más preguntado"), ("From what you’ve given me", "照你给的资料答", "もらった資料をもとに", "받은 자료를 보고", "D’après vos documents", 'Según lo que me diste')),
    ("intent", ("Find out what they have in mind", "问清合作的来意", "協力の目的を聞く", "협업 용건 물어보기", "Comprendre leur proposition", "Aclarar qué proponen"), ("Who they are and what they want, passed on to you", "是谁、想怎么合作，交给你", "誰で、どう協力したいかを伝えます", "누구고 어떻게 협업하고 싶은지 전해 드려요", "Qui, comment, et je vous transmets", "Quién es y qué quiere; te lo paso")),
    ("issues", ("Take problems and feedback", "收问题和意见", "困りごとや意見を聞く", "문제와 의견 받기", "Recueillir problèmes et avis", "Recopilar problemas y opiniones"), ("I find out what’s wrong and write it up for you", "问清楚哪里不对，整理好给你", "どこが問題か聞いて、まとめて渡します", "무엇이 문제인지 묻고 정리해 드려요", "Je clarifie et je vous fais un résumé", "Pregunto qué falla y te lo paso ordenado")),
    ("quote", ("Quote from the price list", "照价目表报价", "料金表で見積もる", "가격표대로 견적 내기", "Chiffrer d’après les tarifs", "Dar precios según la lista"), ("Always “subject to your confirmation”", "写明以你确认为准", "あなたの確認が前提と明記", "본인 확인이 우선이라고 적어요", "Toujours « sous réserve de votre accord »", "Siempre pendiente de tu confirmación")),
    ("send_materials", ("Send your files", "发介绍资料", "紹介資料を送る", "소개 자료 보내기", "Envoyer vos documents", "Enviar tus documentos"), ("Only the ones you marked “Can be sent”", "你点了「能发」的才发", "「送ってよい」にしたものだけ", "‘보내도 됨’을 켠 것만", "Seulement ceux marqués « Peut être envoyé »", 'Solo los marcados “Se puede enviar”')),
]:
    R(f"does.{k}", *a)
    R(f"does.{k}.sub", *b)
R("price", "Do you charge for what you do?", "你对外收费吗？", "料金をもらっていますか？", "다른 사람에게 돈을 받나요?", "Faites-vous payer ?", "¿Cobras a la gente?")
R("price.sub", "If you do, I’ll quote from your price list, always subject to your confirmation.", "收的话，我照价目表给人报价，写明以你确认为准。", "有料なら、料金表で見積もります。あなたの確認が前提だと必ず書きます。", "받는다면 가격표대로 견적을 내고, 본인 확인이 우선이라고 적을게요.", "Si oui, je chiffre d’après vos tarifs, toujours sous réserve de votre accord.", "Si cobras, daré precios según tu lista, siempre pendiente de tu confirmación.")
for n, (a, b) in enumerate([
    (("No", "不收", "もらわない", "안 받아요", "Non", "No"), ("If asked, I’ll say it’s free", "问到价钱，我说不收费", "聞かれたら無料と答えます", "물으면 무료라고 말해요", "Si on demande, je dis que c’est gratuit", "Si preguntan, digo que es gratis")),
    (("Yes, I have a price list", "收，有价目表", "もらう、料金表あり", "받아요, 가격표 있어요", "Oui, j’ai des tarifs", "Sí, tengo lista de precios"), ("I’ll quote from it", "我照它报价", "それで見積もります", "그대로 견적을 낼게요", "Je m’y tiens", "Doy precios según ella")),
    (("Yes, case by case", "收，每次都谈", "もらう、そのつど相談", "받아요, 매번 상의해요", "Oui, au cas par cas", "Sí, según el caso"), ("I’ll pass price questions to you", "问到价钱，我都转给你", "料金の話はあなたに回します", "가격 이야기는 모두 넘길게요", "Je vous transmets les questions de prix", "Te paso las preguntas de precio")),
]):
    R(f"price.{n}", *a)
    R(f"price.{n}.sub", *b)
R("materials", "Do you have anything written up?", "有现成的资料吗？", "手元に資料はありますか？", "준비된 자료가 있나요?", "Avez-vous des documents tout prêts ?", "¿Tienes algo ya escrito?")
R("materials.sub", "An introduction, common questions. If I can see it, my answers get better.", "比如介绍、常见问题。给我看看，答得更准。", "紹介文やよくある質問など。見せてもらうと、もっと正確に答えられます。", "소개나 자주 묻는 질문 같은 것. 보여 주면 더 정확히 답해요.", "Une présentation, des questions fréquentes. Si je les vois, je réponds mieux.", "Una presentación, preguntas frecuentes. Si lo veo, respondo mejor.")
R("pro", "I won’t make judgment calls for you yet", "要下判断的事，我先不替你答", "判断が必要なことは、まだ代わりに答えません", "판단이 필요한 일은 아직 대신 답하지 않을게요", "Je ne trancherai pas encore à votre place", "De momento no daré opiniones profesionales por ti")
R("pro.sub", "By default I only answer what you’ve written: fees, how it works, common questions. Anything that needs judgment, I ask about and pass on to you. If you allow it, I’ll judge from your files, and if I get it wrong, you’re responsible.", "默认我只答你写好的：收费、流程、常见问题。要下判断的，我问清情况转给你本人。放开以后我照你的资料给判断，答错了责任在你本人。", "ふだんは、あなたが書いたこと（料金、流れ、よくある質問）だけに答えます。判断が必要なことは事情を聞いて、あなた本人に回します。任せてもらうと資料をもとに判断しますが、間違えたときの責任はあなた本人にあります。", "기본적으로 적어 준 것만 답해요: 비용, 절차, 자주 묻는 질문. 판단이 필요한 건 상황을 물어 본인에게 넘겨요. 허용하면 자료를 보고 판단하지만, 틀리면 책임은 본인에게 있어요.", "Par défaut, je ne réponds qu’avec ce que vous avez écrit : tarifs, démarches, questions courantes. S’il faut juger, je me renseigne et je vous transmets. Si vous m’y autorisez, je jugerai d’après vos documents, et en cas d’erreur la responsabilité est la vôtre.", "De forma predeterminada, solo respondo con lo que escribiste: precios, pasos, preguntas frecuentes. Si hay que valorar algo, pregunto y te lo paso. Si me dejas, opinaré según tus archivos, y si me equivoco, la responsabilidad es tuya.")
R("pro.0", "Leave it like this, pass judgment calls to me", "先这样，要判断的都转给我", "このままで、判断は私に回して", "이대로 두고 판단은 나에게 넘겨 줘", "Laisser ainsi, me transmettre ce qui demande un avis", "Déjalo así y pásame lo que haya que valorar")
R("pro.1", "Allow it, judge from my files", "放开，照我的资料判断", "任せる、資料をもとに判断して", "허용, 내 자료를 보고 판단해 줘", "Autoriser, jugez d’après mes documents", "Adelante, opina según mis archivos")
R("job.accountant", "accountant", "会计", "会計士", "회계사", "comptable", "contador")
R("job.doctor", "doctor", "医生", "医師", "의사", "médecin", "médico")
R("job.finance", "financial advisor", "理财顾问", "資産アドバイザー", "재무 상담사", "conseiller financier", "asesor financiero")
R("job.lawyer", "lawyer", "律师", "弁護士", "변호사", "avocat", "abogado")

# sentences assembled in “This is you, as I know you”
R("set.serves", "Who I talk to for you: {0}.", "替你招呼：{0}。", "お相手する人：{0}。", "대신 맞이하는 사람: {0}.", "J’accueille : {0}.", "Atiendo a: {0}.")
R("set.do", "What I do for you: {0}.", "替你做：{0}。", "代わりにすること：{0}。", "대신 하는 일: {0}.", "Ce que je fais pour vous : {0}.", "Lo que hago por ti: {0}.")
R("set.none", "If anyone asks about the price, I say it’s free.", "问到价钱，我说不收费。", "料金を聞かれたら、無料と答えます。", "가격을 물으면 무료라고 말해요.", "Si on me demande le prix, je dis que c’est gratuit.", "Si preguntan el precio, digo que es gratis.")
R("set.price_list", "If anyone asks about the price, I quote from the price list, subject to your confirmation.", "问到价钱，我照价目表报，写明以你确认为准。", "料金を聞かれたら料金表で見積もり、あなたの確認が前提だと書きます。", "가격을 물으면 가격표대로 알려 주고 본인 확인이 우선이라고 적어요.", "Si on me demande le prix, je m’appuie sur les tarifs, sous réserve de votre accord.", "Si preguntan el precio, lo doy según la lista, pendiente de tu confirmación.")
R("set.each_time", "If anyone asks about the price, I pass it on to you.", "问到价钱，我都转给你。", "料金を聞かれたら、すべてあなたに回します。", "가격을 물으면 모두 넘겨 드려요.", "Si on me demande le prix, je vous transmets.", "Si preguntan el precio, te lo paso.")
R("line.hobbies", "You could talk for hours about: {0}.", "聊起{0}就停不下来。", "{0}の話になると止まらない。", "{0} 이야기를 하면 멈출 수 없어요.", "Vous pourriez en parler pendant des heures : {0}.", "Podrías hablar durante horas de: {0}.")
R("line.tone", "How you talk: {0}.", "说话{0}。", "話し方：{0}。", "말투: {0}.", "Votre ton : {0}.", "Tu tono: {0}.")
R("line.own_tone", "You talk the way you wrote it yourself.", "照平常那句的口气说话。", "自分で書いた文の口調で話す。", "직접 쓴 문장의 말투로 말해요.", "Vous parlez comme dans votre propre phrase.", "Hablas como en la frase que escribiste.")
R("line.work_what", "Mainly: {0}.", "主要是{0}。", "おもに：{0}。", "주로: {0}.", "Principalement : {0}.", "Principalmente: {0}.")
R("line.work_kind", "The kind of work: {0}.", "做的是{0}。", "仕事の種類：{0}。", "하는 일의 종류: {0}.", "Le genre : {0}.", "El tipo de trabajo: {0}.")
R("line.said", "Asked “{0}”, you say: {1}", "问「{0}」，说：{1}", "「{0}」と聞かれて：{1}", "‘{0}’라는 질문에: {1}", "À « {0} », vous répondez : {1}", "A “{0}” respondes: {1}")
