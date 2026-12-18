"""Waking the clone, every screen of the clone setup and its states, shaped as the
core sends them (docs/protocol/samples/people/ui/state.clone.setup.*.json). The person and the answers are made up."""
import json
import os
import pathlib

import scenarios as sc

WORDS = json.loads((pathlib.Path(__file__).resolve().parents[4] / "docs/protocol/clone-setup-words.zh-CN.json").read_text())


def w(text, key=""):
    return {"text": text, "key": key}


def ours(*keys):
    return [w(WORDS[k], k) for k in keys]


def opt(title="", sub="", key="", sub_key="", args=()):
    """A card: ours by its name (its small line with it), else as the model wrote it."""
    if key:
        sub_key = sub_key or (key + ".sub" if key + ".sub" in WORDS else "")
        return {"title": WORDS[key], "title_key": key, "sub": WORDS.get(sub_key, ""), "sub_key": sub_key, "args": list(args)}
    return {"title": title, "title_key": "", "sub": sub, "sub_key": "", "args": []}


def question(kind, title="", title_key="", sub_key="", options=(), above=None, pick="one", **kw):
    q = {"id": "q_" + kind, "kind": kind, "above": above, "title": title or WORDS.get(title_key, ""), "title_key": title_key,
         "sub": WORDS.get(sub_key, ""), "sub_key": sub_key, "tag": "", "pick": pick, "options": list(options), "picked": [], "chosen": None,
         "wrote": "", "skipped": False, "can_skip": kind not in ("work_fork", "insight", "pro"),
         "can_write": kind not in ("gender", "age", "work_fork", "pro", "materials"), "can_reroll": kind in ("tone", "tone_work"),
         "fallback": False, "key": "", "args": []}
    q.update(kw)
    return q


def noted(text):
    return {"kind": "noted", "text": text, "words": [w(text)]}


def chose(*words):
    return {"kind": "chose", "text": "、".join(words), "words": [w(x) for x in words]}


TOPICS = [("work", "工作和合作", True, False), ("hobby", "爱好和日常", True, False), ("family", "家里的事", False, True),  # zh-ok: Chinese clone words, English via EN map
          ("health", "身体和健康", False, True), ("money", "收入和存款", False, True)]  # zh-ok: Chinese clone words, English via EN map


def state(setup=None, stage="waking", page="clone", clone=None, projects=({"id": "p_1", "name": "小账本", "path": "~/code/ledger", "git": True, "exists": True},)):  # zh-ok: Chinese clone words, English via EN map
    def f():
        s = sc.pairing("home")()
        st = {"stage": stage, "enough": False, "screen": None, "color": 0.0, "thinking": False, "trouble": None, "left_out": [],
              "can_back": True, "can_next": False, "question": None, "here": "", "without": []}
        st.update(setup or {})
        if st["question"] and not st["here"]:
            st["here"] = st["question"]["id"] or "question"
        st["here"] = st["here"] or st["screen"] or ""
        s["profile"] = {"name": "周宁", "has_avatar": True, "email": "ning@example.com", "editable": True}  # zh-ok: Chinese clone words, English via EN map
        s["clone"] = {"awakened": stage == "awake", "online": stage == "awake", "address": None, "name": "", "home_here": stage == "awake", "setup": st,
                      "about_me": [], "hide_gender": True, "hide_age": True, "no_go": [], "materials": [], "pricing": "each_time", "prices": [],
                      "topics": [{"topic_id": i, "label": l, "on": on, "sensitive": x} for i, l, on, x in TOPICS]}
        s["clone"].update(clone or {})
        # One project on this computer: without any, looking at them is not offered.
        s["mini"]["projects"] = list(projects or ())
        return english(s) if os.environ.get("CS_SCENARIO_LANG") == "en" else s
    return f


# What the model and the person would have written in English (`CS_SCENARIO_LANG=en`, for the pictures in English).
EN = {
    "周宁": "Nina Zhou", "憋不住": "can’t hold it in", "装熟到底": "bluffing to the end", "做饭": "Cooking", "旅行": "Travel", "做饭凭感觉": "cooking by feel",  # zh-ok: Chinese clone words, English via EN map
    "电梯里邻居冲你笑，你叫不出名字，会怎么办？": "A neighbor smiles at you in the elevator and you can’t recall their name. You…", "老实说，我想不起来你": "“Sorry, remind me of your name?”", "尴尬一秒，总比硬撑强": "One awkward second beats faking it", "笑着喊一声，含糊混过去": "Smile, say hi, and mumble through",  # zh-ok: Chinese clone words, English via EN map
    "哎呀，好久不见！（你谁来着）": "“Long time no see!” (who is this?)", "你心里较真，嘴上留情，再尴尬的场面也能笑着圆回来。": "You care about getting it right, you go easy on people, and you can laugh your way out of any awkward moment.",  # zh-ok: Chinese clone words, English via EN map
    "你看着随性，其实很会照顾自己的心情。": "You seem easygoing, but you know how to look after yourself.", "你爱热闹，也坐得住。": "You love company, and you’re fine on your own too.",  # zh-ok: Chinese clone words, English via EN map
    "你遇事想得开，笑一笑就过去了。": "You take things lightly; a laugh and it’s over.", "照着菜谱，一步步来": "Step by step, from the recipe", "凭感觉，放多少看心情": "By feel, seasoning to taste",  # zh-ok: Chinese clone words, English via EN map
    "主要负责吃和夸": "I mostly eat and say how good it is", "没事没事，我先尝尝这家的汤～": "No worries, I’ll try the soup here first", "没事，快来。": "It’s fine. Hurry up.",  # zh-ok: Chinese clone words, English via EN map
    "生气？我正在想罚你请什么好吃的。": "Mad? I’m just deciding what you’ll be buying me.", "哪能呀！路上小心，给你留了位置！": "Of course not! Get here safe, I saved you a seat!", "没关系，路上注意安全，到了再说。": "That’s all right. Travel safely, and we’ll talk when you arrive.",  # zh-ok: Chinese clone words, English via EN map
    "没生气，就是有点惦记你，路上是不是堵了？慢慢来。": "I’m not mad, just wondering if you’re stuck in traffic. Take your time.", "自己做事": "I work for myself", "做 App 或网站": "Apps or websites", "用的人": "Users", "想合作的人": "People who want to work together",  # zh-ok: Chinese clone words, English via EN map
    "投资的人": "Investors", "写文章的人": "Writers", "回答怎么用、收不收费": "Answer how it works, and whether it’s free", "照你给的资料答": "From what you’ve given me",  # zh-ok: Chinese clone words, English via EN map
    "App 定制开发：每页 3000 元起\n改版、加功能：每天 1500 元": "Custom app: from $400 a screen\nChanges and new features: $200 a day", "听见说错了忍不住当场纠正，憋着难受。": "You can’t help correcting a mistake; keeping quiet is torture.", "出门转转呀～最近在到处找好吃的新店，踩雷也当长见识了。": "Out and about! I’ve been hunting for good new places to eat, and even the bad ones teach me something.",  # zh-ok: Chinese clone words, English via EN map
    "看见错的就想说一句。": "If it’s wrong, you have to say so.", "憋着不说比什么都难受。": "Keeping quiet is the hardest thing for you.", "叫不出人家名字，也能笑着聊下去。": "You can chat happily with someone whose name you’ve forgotten.",  # zh-ok: Chinese clone words, English via EN map
    "被放鸽子也能自己玩得挺开心。": "If someone cancels, you still have a good time.", "做饭凭感觉，放多少看心情；聊起做饭、旅行就停不下来。": "You cook by feel, and could talk about cooking and travel for hours.",  # zh-ok: Chinese clone words, English via EN map
    "随和，不绕弯子，偶尔带个「～」。": "Easygoing and direct, with the odd exclamation mark.", "没事没事，慢慢来～我先去旁边逛一圈。": "No worries, take your time! I’ll have a wander next door.",  # zh-ok: Chinese clone words, English via EN map
    "自己做 App。": "You make your own app.", "你好，周末一般干嘛？": "Hi! What do you usually do on weekends?", "你们那个 App 收费吗？": "Is your app free?",  # zh-ok: Chinese clone words, English via EN map
    "您好，本产品基础功能免费提供，如需更多高级功能，可选择订阅服务。": "Greetings. The basic features of this product are provided free of charge. Should you require advanced features, a subscription is available.",  # zh-ok: Chinese clone words, English via EN map
    "不收费呀，放心用～": "It’s free, go ahead and use it!", "能便宜点吗": "Could you do it for less?", "前公司的事": "my last company", "家里的地址": "where I live", "小宁": "Nini",  # zh-ok: Chinese clone words, English via EN map
    "小账本介绍.docx": "PocketLedger intro.docx", "常见问题": "Common questions", "界面截图.png": "Screenshots.png",  # zh-ok: Chinese clone words, English via EN map
}


def english(v):
    if isinstance(v, dict):
        return {k: english(x) for k, x in v.items()}
    if isinstance(v, list):
        return [english(x) for x in v]
    return EN.get(v, v) if isinstance(v, str) else v


def asked(q, color=0.5, **kw):
    return {"screen": "question", "question": q, "color": color, **kw}


GENDER = question("gender", title_key="gender", sub_key="sub.why", options=[opt(key="gender.0"), opt(key="gender.1")], keep_quiet=True)
AGE = question("age", title_key="age", sub_key="sub.why", options=[opt(key=f"age.{n}") for n in range(4)], keep_quiet=True)
EITHER = question("either", title_key="correcting", sub_key="sub.first", options=[opt(key="correcting.0"), opt(key="correcting.1")])
EITHER2 = question("either", title="电梯里邻居冲你笑，你叫不出名字，会怎么办？", sub_key="sub.first", above=noted("憋不住"),  # zh-ok: Chinese clone words, English via EN map
                   options=[opt("老实说，我想不起来你", "尴尬一秒，总比硬撑强"), opt("笑着喊一声，含糊混过去", "哎呀，好久不见！（你谁来着）")])  # zh-ok: Chinese clone words, English via EN map
SCENE = question("scene", title_key="right_behind", sub_key="sub.like", above=noted("装熟到底"), options=[opt(key=f"right_behind.{n}") for n in range(3)])  # zh-ok: Chinese clone words, English via EN map
INSIGHT = question("insight", options=[opt("你心里较真，嘴上留情，再尴尬的场面也能笑着圆回来。"), opt("你看着随性，其实很会照顾自己的心情。"),  # zh-ok: Chinese clone words, English via EN map
                                       opt("你爱热闹，也坐得住。"), opt("你遇事想得开，笑一笑就过去了。")])  # zh-ok: Chinese clone words, English via EN map
HOBBIES = question("hobbies", title_key="hobbies", sub_key="hobbies.sub", pick="many", options=[opt(key=f"hobbies.{n}") for n in range(10)])
MORE = question("hobby_more", title_key="hobby_more", sub_key="sub.like", above=chose("做饭", "旅行"), tag="做饭", args=ours("hobbies.0"),  # zh-ok: Chinese clone words, English via EN map
                options=[opt("照着菜谱，一步步来"), opt("凭感觉，放多少看心情"), opt("主要负责吃和夸")])  # zh-ok: Chinese clone words, English via EN map
TONE = question("tone", title_key="tone", sub_key="sub.tone", above=noted("做饭凭感觉"), options=[  # zh-ok: Chinese clone words, English via EN map
    {"title": WORDS[f"tone.{n}"], "title_key": f"tone.{n}", "sub": s, "sub_key": "", "args": []}
    for n, s in enumerate(["没事没事，我先尝尝这家的汤～", "没事，快来。", "生气？我正在想罚你请什么好吃的。", "哪能呀！路上小心，给你留了位置！", "没关系，路上注意安全，到了再说。", "没生气，就是有点惦记你，路上是不是堵了？慢慢来。"])])  # zh-ok: Chinese clone words, English via EN map
FREE = question("free", title_key="free", sub_key="sub.write", pick="none", above=chose("凭感觉，放多少看心情"))  # zh-ok: Chinese clone words, English via EN map
FORK = question("work_fork", title_key="work_fork", sub_key="work_fork.sub", above={"kind": "daily_done", "text": "", "words": []},
                options=[opt(key="work_fork.0"), opt(key="work_fork.1")])
WHAT = question("work_what", title_key="work_what", sub_key="sub.one", above={"kind": "lets_work", "text": "", "words": []}, projects="offer",
                options=[opt(key=f"work_what.{n}") for n in range(3)])
KIND = question("work_kind", title_key="work_kind", sub_key="sub.one", above=chose("自己做事"), options=[opt(key=f"work_kind.own.{n}") for n in range(3)])  # zh-ok: Chinese clone words, English via EN map
SERVES = question("serves", title_key="serves", sub_key="serves.sub", above=chose("做 App 或网站"), pick="many",  # zh-ok: Chinese clone words, English via EN map
                  options=[opt("用的人"), opt(key="serves.1"), opt("投资的人"), opt(key="serves.3"), opt("写文章的人")])  # zh-ok: Chinese clone words, English via EN map
DOES = question("does", title_key="does", sub_key="does.sub", above=chose("用的人", "想合作的人"), pick="many", picked=[0, 1, 2],  # zh-ok: Chinese clone words, English via EN map
                options=[opt("回答怎么用、收不收费", "照你给的资料答"), opt(key="does.issues"), opt(key="does.intent"), opt(key="does.send_materials"), opt(key="does.quote")])  # zh-ok: Chinese clone words, English via EN map
PRICE = question("price", title_key="price", sub_key="price.sub", options=[opt(key=f"price.{n}") for n in range(3)])
PRICED = dict(PRICE, chosen=[1], wrote="App 定制开发：每页 3000 元起\n改版、加功能：每天 1500 元")  # zh-ok: Chinese clone words, English via EN map
TONE2 = question("tone_work", title_key="tone_work", sub_key="sub.tone", args=[w("用的人")], options=[opt(key=f"tone_work.free.{n}") for n in range(6)])  # zh-ok: Chinese clone words, English via EN map
FREE2 = question("free_work", title_key="free_work", sub_key="sub.write", pick="none")
PRO = question("pro", title_key="pro", sub_key="pro.sub", above={"kind": "job", "text": "律师", "words": ours("job.lawyer")}, options=[opt(key="pro.0"), opt(key="pro.1")])  # zh-ok: Chinese clone words, English via EN map
FILES = question("materials", title_key="materials", sub_key="materials.sub", pick="none")


def line(i, text, others=(), edited=False, key="", args=()):
    return {"line_id": f"ab_{i}", "text": text, "edited": edited, "private": False, "others": list(others), "key": key, "args": list(args)}


# As much as the model may write (words.rs: a question of 40 characters, 4 choices of 40, 6 ways of talking): all of it has to be seen.
LONG = "很久没见的老同学突然把手机怼到你脸前，让你猜他这只新包多少钱，你会？"  # zh-ok: Chinese clone words, English via EN map
KIND4 = question("work_kind", title_key="work_kind", sub_key="sub.one", above=chose("自己做事"), options=[  # zh-ok: Chinese clone words, English via EN map
    opt("开实体店", "餐饮店、服装店、小超市"), opt("开公司", "贸易、咨询、科技小公司"), opt("做网店", "电商、直播带货、代运营"), opt("开工作室", "设计室、健身馆、培训班")])  # zh-ok: Chinese clone words, English via EN map
KIND4L = dict(KIND4, title=LONG, title_key="", options=[opt("帮小店做预约和收银的小程序", "理发店、美甲店、小诊所，按年收服务费"), opt("做给自己人用的内部工具", "审批、报销、排班，谁用谁提需求"), opt("接设计和拍照的活", "商品图、宣传册、短视频封面"), opt("教人做东西", "线上课、工作坊、一对一带着做")])  # zh-ok: Chinese clone words, English via EN map
VIEW4 = question("view", title="说到打游戏卡关，哪句像你说的？", sub_key="sub.like", above=chose("游戏", "音乐"), options=[  # zh-ok: Chinese clone words, English via EN map
    opt("“卡住了就查攻略，时间是拿来玩的，不是拿来耗的。”"), opt("“看攻略就像作弊，自己摸索才算通关。”"), opt("“玩游戏图个痛快，氪点金没什么好纠结的。”"), opt("“队友菜就自己扛，抱怨不如多打两把。”")])  # zh-ok: Chinese clone words, English via EN map
EITHER4 = question("either", title=LONG, sub_key="sub.first", above=noted("憋不住"), options=[opt("往高了猜，再夸他一句会挑", "反正他就想听这个"), opt("老实猜个差不多的数", "猜对了大家都尴尬，猜错了也是")])  # zh-ok: Chinese clone words, English via EN map
DOES6 = dict(DOES, title=LONG, title_key="", picked=[0, 1], options=[opt("回答怎么用、收不收费", "照你给的资料答，资料里没有的先记下来"), opt(key="does.issues"), opt(key="does.intent"), opt(key="does.send_materials"), opt(key="does.quote"), opt("问清楚想什么时候上课、学到什么程度", "整理好交给你")])  # zh-ok: Chinese clone words, English via EN map
TONE6 = dict(TONE, title=LONG, title_key="")
HOBBIES12 = dict(HOBBIES, title=LONG, title_key="", options=[opt(x) for x in ("摄影和修图", "健身", "喝酒", "跑步和骑车", "自己动手做东西", "看纪录片", "养花种菜", "逛博物馆", "打羽毛球", "听播客", "研究咖啡", "收拾屋子")])  # zh-ok: Chinese clone words, English via EN map


PAGE = {"ready": True, "gender": "女", "gender_key": "gender.1", "age": "25 到 34 岁", "age_key": "age.1",  # zh-ok: Chinese clone words, English via EN map
        "daily": [line(1, "听见说错了忍不住当场纠正，憋着难受。", ["看见错的就想说一句。", "憋着不说比什么都难受。"], key="correcting.0.line"),  # zh-ok: Chinese clone words, English via EN map
                  line(2, "叫不出人家名字，也能笑着聊下去。"), line(3, "被放鸽子也能自己玩得挺开心。", edited=True),  # zh-ok: Chinese clone words, English via EN map
                  line(4, "做饭凭感觉，放多少看心情；聊起做饭、旅行就停不下来。")],  # zh-ok: Chinese clone words, English via EN map
        "voice": [line(5, "随和，不绕弯子，偶尔带个「～」。")],  # zh-ok: Chinese clone words, English via EN map
        "example": {"q": "我又迟到了，你不会生气吧", "q_key": "ask.friend", "a": "没事没事，慢慢来～我先去旁边逛一圈。", "a_key": ""},  # zh-ok: Chinese clone words, English via EN map
        "work": {"lines": [line(6, "自己做 App。")], "sets": [  # zh-ok: Chinese clone words, English via EN map
            {"field": "serves", "text": "", "key": "set.serves", "args": [w("用的人"), w("想合作的人", "serves.1")]},  # zh-ok: Chinese clone words, English via EN map
            {"field": "do", "text": "", "key": "set.do", "args": [w("回答怎么用、收不收费"), w("收问题和意见", "does.issues"), w("问清合作的来意", "does.intent")]},  # zh-ok: Chinese clone words, English via EN map
            {"field": "pricing", "text": "", "key": "set.none", "args": []}]}}
PLAIN = {**PAGE, "work": None, "daily": PAGE["daily"][:2]}


def about(page=PAGE, **kw):
    return {"screen": "page", "page": page, "color": 1.0, "can_next": True, "enough": True, **kw}


ADDRESS = {"screen": "address", "color": 1.0, "enough": True, "address": {"ideas": ["zhouning", "ningzhou", "zhou.ning", "zhouning.app"], "looking": False}}
POSTER = {"screen": "poster", "color": 1.0, "can_back": False, "can_next": True, "enough": True,
          "poster": {"name": "周宁", "address": "openpeas.com/u/zhouning", "url": "https://openpeas.com/u/zhouning"}}  # zh-ok: Chinese clone words, English via EN map
QUOTA = {"why": "quota", "resets_at": sc.iso(at=sc.today_at(23, 30))}
GIVEN = [{"path": "/x/小账本介绍.docx", "name": "小账本介绍.docx", "folder": False, "can_send": True, "files": 1, "readable": True},  # zh-ok: Chinese clone words, English via EN map
         {"path": "/x/常见问题", "name": "常见问题", "folder": True, "can_send": False, "files": 6, "readable": True},  # zh-ok: Chinese clone words, English via EN map
         {"path": "/x/界面截图.png", "name": "界面截图.png", "folder": False, "can_send": False, "files": 1, "readable": False, "note": "这种文件我读不出字，只能整份发"}]  # zh-ok: Chinese clone words, English via EN map

PAGE_ARGS = ["-CouchShipOpenMain", "-CouchShipPage", "clone"]


def shot(setup, pose=None, **kw):
    return (state(setup, **kw), PAGE_ARGS + (["-CouchShipClone", pose] if pose else []), [(1000, 680)])


MAIN = {
    "clone-01-asleep": shot({}, stage="asleep"),
    "clone-02-hello": shot({"screen": "hello", "color": 0.1, "can_back": False, "can_next": True}),
    "clone-02-photo-noface": shot({"screen": "hello", "color": 0.1, "can_back": False, "can_next": True}, "photo"),
    "clone-02-photo-picked": shot({"screen": "hello", "color": 0.1, "can_back": False, "can_next": True}, "photo-picked"),
    "clone-03-gender": shot(asked(GENDER, 0.15), "picked"),
    "clone-04-age": shot(asked(AGE, 0.2), "picked"),
    "clone-05-either": shot(asked(EITHER, 0.25), "picked"),
    "clone-06-either2": shot(asked(EITHER2, 0.3)),
    "clone-07-scene": shot(asked(SCENE, 0.35)),
    "clone-08-insight": shot(asked(INSIGHT, 0.4)),
    "clone-08b-insight-others": shot(asked(INSIGHT, 0.4), "others"),
    "clone-09-hobbies": shot(asked(dict(HOBBIES, picked=[0, 1]), 0.45)),
    "clone-10-hobby-more": shot(asked(MORE, 0.5)),
    "clone-11-tone": shot(asked(TONE, 0.55)),
    "clone-11b-tone-own": shot(asked(TONE, 0.55), "own"),
    "clone-12-free": shot(asked(FREE, 0.6)),
    "clone-13-fork": shot(asked(FORK, 0.65)),
    "clone-14-work-what": shot(asked(WHAT, 0.7)),
    "clone-14b-projects-said-nothing": shot(asked(dict(WHAT, projects="none"), 0.7)),
    "clone-14c-no-projects": shot(asked(WHAT, 0.7), projects=None),
    "clone-15-work-kind": shot(asked(KIND, 0.75)),
    "clone-15b-work-kind-four": shot(asked(KIND4, 0.75)),
    "clone-15c-work-kind-long": shot(asked(KIND4L, 0.75)),
    "clone-10b-view-four": shot(asked(VIEW4, 0.5)),
    "clone-06b-either-long": shot(asked(EITHER4, 0.3)),
    "clone-09b-hobbies-long": shot(asked(HOBBIES12, 0.45)),
    "clone-11c-tone-long": shot(asked(TONE6, 0.55)),
    "clone-17b-does-six": shot(asked(DOES6, 0.8)),
    "clone-16-serves": shot(asked(dict(SERVES, picked=[0, 1]), 0.8)),
    "clone-17-does": shot(asked(DOES, 0.8)),
    "clone-18-price": shot(asked(PRICED, 0.85, can_next=True)),
    "clone-19-tone-work": shot(asked(TONE2, 0.85)),
    "clone-20-free-work": shot(asked(FREE2, 0.9)),
    "clone-20b-pro": shot(asked(PRO, 0.9)),
    "clone-20c-pro-sure": shot(asked(PRO, 0.9), "sure"),
    "clone-21-materials": shot(asked(FILES, 0.9)),
    "clone-21b-materials-given": shot(asked(FILES, 0.9), clone={"materials": GIVEN}),
    "clone-22-know": shot({"screen": "know", "color": 1.0, "can_next": True, "page": PAGE}),
    "clone-22c-more-done": shot({"screen": "know", "color": 1.0, "can_next": True, "can_back": True, "more_done": True}),
    "clone-22b-know-without": shot({"screen": "know", "color": 1.0, "can_next": True, "page": PLAIN, "without": ["work", "view"]}),
    "clone-23-about": (state(about()), PAGE_ARGS, [(1000, 1900)]),
    "clone-23b-about-edit": (state(about(), clone={"no_go": ["前公司的事", "家里的地址"], "name": "小宁"}), PAGE_ARGS + ["-CouchShipClone", "edit"], [(1000, 1900)]),  # zh-ok: Chinese clone words, English via EN map
    "clone-23c-about-plain": (state(about(PLAIN, without=["work"])), PAGE_ARGS, [(1000, 1600)]),
    "clone-23d-about-pricing": (state(about()), PAGE_ARGS + ["-CouchShipClone", "pricing"], [(1000, 1900)]),
    "clone-23e-about-writing": shot(about({**PAGE, "ready": False, "daily": [], "voice": [], "work": None}, thinking=True)),
    # Further clone setup and people shots.
    "clone-24-who": shot({"screen": "who", "color": 1.0, "can_back": True, "can_next": True, "enough": True}),
    "clone-25f-id-name": shot({**ADDRESS, "address": {"ideas": ["zhouning", "ningzhou", "zhou.ning"], "looking": False, "id_on_phone": True}}),
    "clone-25g-id-phone": shot({**ADDRESS, "address": {"ideas": ["zhouning", "ningzhou"], "looking": False, "id_on_phone": True,
                                                       "asked": {"name": "zhouning", "at": 1, "sent_at": 1}}}),
    "clone-25h-id-phone-away": shot({**ADDRESS, "address": {"ideas": ["zhouning", "ningzhou"], "looking": False, "id_on_phone": True,
                                                            "asked": {"name": "zhouning", "at": 1, "sent_at": 1}}}, clone={"phones_away": True}),
    "clone-25-address": shot(ADDRESS),
    "clone-25b-address-taken": shot(ADDRESS, "said:taken"),
    "clone-25c-address-sure": shot(ADDRESS, "address"),
    "clone-25d-address-looking": shot({**ADDRESS, "address": {"ideas": [], "looking": True}}),
    "clone-25e-address-reserved": shot(ADDRESS, "said:reserved"),
    "clone-26-poster": shot(POSTER, stage="awake"),
    "clone-30-thinking": shot(asked({"id": None, "above": chose("做饭", "旅行")}, 0.45, thinking=True)),  # zh-ok: Chinese clone words, English via EN map
    "clone-31-quota": shot(asked(SCENE, 0.35, trouble=QUOTA)),
    "clone-32-offline": shot(asked(SCENE, 0.35, trouble={"why": "offline"})),
    "clone-33-no-claude": shot(asked(INSIGHT, 0.4, trouble={"why": "no_claude"})),
    "clone-34-left-out": shot(asked(FORK, 0.65, left_out=["id_number", "address"])),
    "clone-35-back": shot(asked(dict(EITHER2, chosen=[1]), 0.35, can_next=True)),
    "clone-36-keys": shot(asked(TONE, 0.55), "keys"),
    "clone-37-moving": shot(asked(EITHER2, 0.3), "moving"),
    "clone-38-asleep-noface": shot({}, stage="asleep"),
    "clone-39-poster-noface": shot(POSTER, stage="awake"),
    "clone-40-home-card": (state({}, stage="asleep"), ["-CouchShipOpenMain", "-CouchShipPage", "decide"], []),
    "clone-41-home-card-half": (state(asked(SCENE, 0.35)), ["-CouchShipOpenMain", "-CouchShipPage", "decide"], []),
    "clone-42-settings-asleep": (state({}, stage="asleep"), ["-CouchShipOpenMain", "-CouchShipPage", "settings"], []),
    "clone-42b-settings-rename": (state({}, stage="asleep"), ["-CouchShipOpenMain", "-CouchShipPage", "settings", "-CouchShipAccount", "rename"], []),
    "clone-43-settings-half": (state(asked(SCENE, 0.35)), ["-CouchShipOpenMain", "-CouchShipPage", "settings"], []),
    "clone-44-settings-awake": (state({}, stage="awake"), ["-CouchShipOpenMain", "-CouchShipPage", "settings"], []),
}
