"""The clone's settings page, each of its lists and states, shaped as the core sends them
(a sample of the clone state JSON). The people and what they said are made up."""
import datetime

import scenarios as sc
import scenarios_clone as cl

NOW = datetime.datetime.now(datetime.timezone.utc)


def at(days, hours=0):
    return (NOW + datetime.timedelta(days=days, hours=hours)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def page(**kw):
    """"This is who I know you as", as the waking wrote it."""
    p = dict(cl.PAGE)
    p.update(kw)
    return p


PEOPLE = [
    {"visitor_ref": "vr_1", "name": "王一", "via": "web", "last_seen_at": at(0, -1), "facts": 3, "muted": False,  # zh-ok: Chinese clone words, English via EN map
     "remembered": [{"fact_id": "f_1", "text": "上回问过小账本能不能导出"}, {"fact_id": "f_2", "text": "开一家理发店，有两个店员，想让他们也能一起记账，还问过能不能分开看"}, {"fact_id": "f_3", "text": "说周末来得及回话"}]},  # zh-ok: Chinese clone words, English via EN map
    {"visitor_ref": "vr_2", "name": "李小满", "via": "app", "last_seen_at": at(-1), "facts": 1, "muted": True, "remembered": [{"fact_id": "f_4", "text": "在准备搬家"}]},  # zh-ok: Chinese clone words, English via EN map
    {"visitor_ref": "vr_3", "name": "", "via": "web", "last_seen_at": at(-9), "facts": 0, "muted": False, "remembered": []},
]
MADE = [
    {"page_id": "pg_1", "page_kind": "game", "title": "王一接水果", "url": "https://example.com/p/1", "for": "王一", "created_at": at(0), "expires_at": at(29.5), "view": "page", "shot_why": None, "has_shot": False},  # zh-ok: Chinese clone words, English via EN map
    {"page_id": "pg_2", "page_kind": "page", "title": "李小满的搬家邀请", "url": "https://example.com/p/2", "for": "李小满", "created_at": at(-3), "expires_at": at(26.2), "view": "shot", "shot_why": "reported", "has_shot": False},  # zh-ok: Chinese clone words, English via EN map
    {"page_id": "pg_3", "page_kind": "intro", "title": "认识一下陈老师", "url": "https://example.com/p/3", "for": "陈老师", "created_at": at(-29), "expires_at": at(0.5), "view": "shot", "shot_why": "paused", "has_shot": False},  # zh-ok: Chinese clone words, English via EN map
]
QUIZ = [
    {"quiz_id": "qz_1", "text": "下面三句，哪句是假的？", "text_key": "quiz.which", "options": ["做饭凭感觉", "自己接活做小程序", "会拉小提琴"], "answer": 2, "fact": "做饭放多少看心情", "on": True, "seen": False},  # zh-ok: Chinese clone words, English via EN map
    {"quiz_id": "qz_2", "text": "下面三句，哪句是假的？", "text_key": "quiz.which", "options": ["出去吃饭爱试新店", "每天五点起床跑步", "周末闲不住"], "answer": 1, "fact": "", "on": True, "seen": True},  # zh-ok: Chinese clone words, English via EN map
    {"quiz_id": "qz_3", "text": "下面三句，哪句是假的？", "text_key": "quiz.which", "options": ["怕猫", "喜欢出门走走", "一个人也待得住"], "answer": 0, "fact": "家里那只猫叫煤球", "on": False, "seen": True},  # zh-ok: Chinese clone words, English via EN map
]
FILES = [
    {"path": "~/Documents/产品介绍.pdf", "name": "产品介绍.pdf", "folder": False, "can_send": True, "files": 1, "readable": True, "topics": ["work"]},  # zh-ok: Chinese clone words, English via EN map
    {"path": "~/Documents/常见问题", "name": "常见问题", "folder": True, "can_send": False, "files": 6, "readable": True, "note": "东西太多，只收了前面的"},  # zh-ok: Chinese clone words, English via EN map
    {"path": "https://example.com/help/how-to-export", "url": "https://example.com/help/how-to-export", "name": "小账本怎么导出", "folder": False, "can_send": True, "files": 1, "readable": True, "fetched_at": at(-1), "topics": [], "ask_topics": True},  # zh-ok: Chinese clone words, English via EN map
]
FULL = {
    "address": "openpeas.com/u/zhouning", "name": "小宁", "no_go": ["前公司的事", "家里的地址"], "chitchat": True, "pro": {"job": None, "on": False},  # zh-ok: Chinese clone words, English via EN map
    "do": {"answer": True, "send_materials": True, "quote": True, "follow_up": False, "accept_files": True, "custom": ["收问题和意见", "有人来问课程，问清学什么、什么时候有空"]},  # zh-ok: Chinese clone words, English via EN map
    "pricing": "price_list", "prices": [{"item": "改一个页面", "price": "300 元"}, {"item": "加一个功能", "price": "1500 元"}], "materials": FILES,  # zh-ok: Chinese clone words, English via EN map
    "skills": {"game": True, "page": True, "intro": True, "quiz": True}, "build_per_visitor": 3, "build_daily_limit": 20, "approval_required": True,
    "visitor_daily_limit": 50, "total_daily_limit": 500, "people": PEOPLE, "pages": MADE, "quiz": QUIZ, "builds": "on",
    "learned": [{"learned_id": "le_1", "question": "周末能上门装吗", "answer": "周末能装，加 200 元"}, {"learned_id": "le_2", "question": "能开发票吗", "answer": "能，把抬头发我就行"}],  # zh-ok: Chinese clone words, English via EN map
    "reach": {"all": 12, "app": 5, "web": 7}, "one_liner": "做记账 App 的，周末爱出门找好吃的", "one_liner_ideas": [],  # zh-ok: Chinese clone words, English via EN map
    "rules": [{"name": "报名", "text": "要问姓名、几个人、哪天来。\n超过 10 个人的先问我。"}, {"name": "借设备", "text": "要问借什么、哪天到哪天；押金写明当面给。"}],  # zh-ok: Chinese clone words, English via EN map
}
# Just woken with nothing said about work: what is on by itself.
BARE = {
    "address": "openpeas.com/u/zhouning", "chitchat": True, "pro": {"job": None, "on": False},
    "do": {"answer": True, "send_materials": True, "quote": True, "follow_up": False, "accept_files": True, "custom": []}, "pricing": "each_time", "prices": [],
    "skills": {"game": True, "page": True, "intro": True, "quiz": True}, "build_per_visitor": 3, "build_daily_limit": 20, "approval_required": True,
    "visitor_daily_limit": 50, "total_daily_limit": 500, "people": [], "pages": [], "quiz": [], "learned": [], "reach": {"all": 0, "app": 0, "web": 0}, "builds": "on",
    "one_liner": "", "one_liner_ideas": [{"text": "周末闲不住，总想出门转转。", "key": "weekend.0.line", "args": []}], "rules": [],  # zh-ok: Chinese clone words, English via EN map
}
LAWYER = {**FULL, "pro": {"job": "律师", "on": False}, "pricing": "each_time", "prices": [], "visitor_daily_limit": None, "total_daily_limit": 300, "builds": "screenshot_only"}  # zh-ok: Chinese clone words, English via EN map


def settled(clone=FULL, about=None, sub="", pose=None, sizes=(), offline=False, log=None, retention=30, **more):
    """The page (`sub`: one of its lists) with all this."""
    def f():
        s = cl.state({"page": about or page()}, stage="awake", clone={**clone, **more})()
        if offline:
            s["mini"]["computer"]["relay"] = {"up": False, "since": 0}
        if log is not None:
            s["main"] = {"page": "log", "items": log, **({"only": "clone"} if sub else {})}
        if retention == 0:
            s["settings"] = {**s.get("settings", {}), "retention_days": 0}
        return cl.english(s) if cl.os.environ.get("CS_SCENARIO_LANG") == "en" else s
    args = ["-CouchShipOpenMain", "-CouchShipPage", "clone-settings" + (":" + sub if sub else "")] + (["-CouchShipClone", pose] if pose else [])
    return (f, args, list(sizes))


LOG = [
    {"at": at(0, -1), "kind": "clone", "device": "pc", "text": "替你回了王一：小账本能导出表格"},  # zh-ok: Chinese clone words, English via EN map
    {"at": at(0, -2), "kind": "say", "device": "pc", "text": "这一条不是分身的", "task_id": "t_1", "task_name": "别的任务"},  # zh-ok: Chinese clone words, English via EN map
    {"at": at(0, -3), "kind": "clone", "device": "pc", "text": "婉拒了王一：冒充你跟他的客户说话"},  # zh-ok: Chinese clone words, English via EN map
    {"at": at(-1), "kind": "clone", "device": "pc", "text": "给李小满做了一个小网页：李小满的搬家邀请"},  # zh-ok: Chinese clone words, English via EN map
]

cl.EN.update({
    "王一": "Wendy", "李小满": "Leo", "陈老师": "Ms. Chen", "上回问过小账本能不能导出": "Asked last time if the app can export", "开一家理发店，有两个店员，想让他们也能一起记账，还问过能不能分开看": "Runs a hair salon with two employees, wants them to track expenses too, and asked if they can have separate views",  # zh-ok: Chinese clone words, English via EN map
    "说周末来得及回话": "Says weekends are a good time to reply", "在准备搬家": "Is getting ready to move", "王一接水果": "Wendy catches fruit", "李小满的搬家邀请": "Leo’s housewarming invitation", "认识一下陈老师": "Meet Ms. Chen",  # zh-ok: Chinese clone words, English via EN map
    "下面三句，哪句是假的？": "Which of these three is made up?", "自己接活做小程序": "Takes on freelance work", "会拉小提琴": "Plays the violin", "做饭放多少看心情": "I season by mood when I cook", "出去吃饭爱试新店": "Loves trying new restaurants",  # zh-ok: Chinese clone words, English via EN map
    "每天五点起床跑步": "Gets up at five to run every day", "周末闲不住": "Can’t sit still on weekends", "怕猫": "Is afraid of cats", "喜欢出门走走": "Likes to wander", "一个人也待得住": "Is fine on their own", "家里那只猫叫煤球": "My cat is called Smudge",  # zh-ok: Chinese clone words, English via EN map
    "产品介绍.pdf": "Product overview.pdf", "常见问题": "Common questions", "小账本怎么导出": "How to export", "前公司的事": "my last company", "家里的地址": "where I live", "有人来问课程，问清学什么、什么时候有空": "When someone asks about lessons, find out what and when",  # zh-ok: Chinese clone words, English via EN map
    "改一个页面": "One page redone", "300 元": "$80", "加一个功能": "One new feature", "1500 元": "$400", "周末能上门装吗": "Can you install on weekends?", "周末能装，加 200 元": "Yes, for $30 more", "能开发票吗": "Can I get an invoice?", "能，把抬头发我就行": "Yes, just send me the company name",  # zh-ok: Chinese clone words, English via EN map
    "律师": "lawyer", "书房的 Mac": "Study Mac", "做记账 App 的，周末爱出门找好吃的": "I make a budgeting app and spend weekends hunting for good food", "报名": "Sign-up", "要问姓名、几个人、哪天来。\n超过 10 个人的先问我。": "Ask for the name, how many people and which day.\nMore than 10 people: check with me first.", "借设备": "Equipment loan", "要问借什么、哪天到哪天；押金写明当面给。": "Ask what they need and from when to when. Say the deposit is paid in person.", "替你回了王一：小账本能导出表格": "Answered Wendy: the app exports to a spreadsheet", "婉拒了王一：冒充你跟他的客户说话": "Turned Wendy down: pretending to be you with a client", "给李小满做了一个小网页：李小满的搬家邀请": "Made Leo a web page: Leo’s housewarming invitation", "小宁": "Minnie", "这一条不是分身的": "Not the clone’s", "别的任务": "Another task",  # zh-ok: Chinese clone words, English via EN map
})

def home(daily):
    """Home page with a task and no suggestion: the "Today's suggestions" section keeps its line."""
    def f():
        s = sc.pairing("home")()
        s["mini"]["daily"] = {"pending": 0}
        s["settings"] = {**s.get("settings", {}), "daily": daily, "daily_time": "11:30", "retention_days": 30}
        return s
    return (f, ["-CouchShipOpenMain", "-CouchShipPage", "decide"], [])


TALL = [(1000, 4200)]
MINI = {}
MAIN = {
    "clone-50-settings": settled(sizes=TALL),
    "clone-50b-settings-top": settled(),
    "clone-50c-bare": settled(BARE, page(work=None), sizes=[(1000, 3400)]),
    "clone-50d-lawyer": settled(LAWYER, pose="done", sizes=TALL),
    "clone-50e-offline": settled(offline=True),
    "clone-50f-edit": settled(pose="edit"),
    "clone-50g-again": settled(pose="again"),
    "clone-50h-pro-sure": settled(LAWYER, pose="pro"),
    "clone-50i-page-box": settled(pose="page", sizes=TALL),
    "clone-50j-page-failed": settled(pose="pageFailed", sizes=TALL),
    "clone-50k-prices": settled(LAWYER, pose="prices", sizes=TALL),
    "clone-50l-failed": settled(pose="failed"),
    "clone-50m-elsewhere": settled(awakened=True, home_here=False, home_name="书房的 Mac"),  # zh-ok: Chinese clone words, English via EN map
    "clone-50o-not-sent": settled(not_sent=["one_liner", "approval_required", "visitor_daily_limit"]),
    "clone-50p-emptied": settled(pose="emptied"),
    "clone-50q-files-not-taken": settled(pose="notTaken", sizes=TALL),
    "clone-50r-file-sure": settled(pose="fileSure", sizes=TALL),
    "clone-51g-person-elsewhere": settled(sub="person:vr_2", awakened=True, home_here=False, home_name="书房的 Mac"),  # zh-ok: Chinese clone words, English via EN map
    "clone-52e-quiz-short": settled({**FULL, "quiz": [{**q, "seen": True} for q in QUIZ]}, sub="quiz", pose="quizShort"),
    "clone-52f-quiz-full": settled({**FULL, "quiz": [{**q, "seen": True} for q in QUIZ]}, sub="quiz", pose="quizFull"),
    "clone-50n-builds-off": settled(builds="off", sizes=TALL),
    "clone-51-people": settled(sub="people"),
    "clone-51b-people-none": settled(BARE, sub="people"),
    "clone-51c-person-web": settled(sub="person:vr_1"),
    "clone-51d-person-app": settled(sub="person:vr_2"),
    "clone-51e-person-gone": settled(sub="person:vr_9"),
    "clone-52-quiz": settled(sub="quiz"),
    "clone-52b-quiz-add": settled(sub="quiz", pose="quizAdd", sizes=[(1000, 900)]),
    "clone-52c-quiz-none": settled(BARE, sub="quiz", pose="quizMore"),
    "clone-52d-quiz-looked": settled({**FULL, "quiz": [{**q, "seen": True} for q in QUIZ]}, sub="quiz"),
    "clone-58-rules": settled(sub="rules"),
    "clone-58b-rules-add": settled(BARE, sub="rules", pose="rule"),
    "clone-53-pages": settled(sub="pages"),
    "clone-53b-pages-none": settled(BARE, sub="pages"),
    "clone-54-learned": settled(sub="learned"),
    "clone-55-tell": settled(sub="tell"),
    "clone-55b-tell-looked": settled(sub="tell", pose="tellLooked"),
    "clone-55c-tell-sent": settled(sub="tell", pose="tellSent"),
    "clone-55d-tell-offline": settled(sub="tell", online=False),
    "clone-56-log": settled(sub="log", log=LOG),
    "clone-56b-log-none": settled(sub="log", log=[]),
    "clone-56d-log-off": settled(sub="log", log=[], retention=0),
    "clone-56c-main-log": (settled(log=LOG)[0], ["-CouchShipOpenMain", "-CouchShipPage", "log"], []),
    "clone-51f-people-offline": settled(sub="person:vr_1", offline=True),
    "clone-57-settings-no-account": (sc.pairing("home"), ["-CouchShipOpenMain", "-CouchShipPage", "settings"], []),
    "clone-59-home-no-suggestions": home(True),
    "clone-59b-home-daily-off": home(False),
    "clone-21c-materials-page": cl.shot(cl.asked(cl.FILES, 0.9), "link", clone={"materials": FILES}),
}
