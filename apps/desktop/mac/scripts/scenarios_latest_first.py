"""The latest to decide on top with those waiting in their
windows among them, the answers as blocks of light orange, the bigger rail and writing boxes, the
settings rows with the words over the whole row."""
from scenarios import iso, task, mbase, base, run_card, in_window, detail_main, checklist, SIX_STEPS
from scenarios_opt1015 import with_daily, home_tasks

OPEN = ["-CouchShipOpenMain"]
MINI_OPEN = ["-CouchShipOpenMini"]
NOTE = "The \"Start writing\" button comes right after the input, with popular ideas below it. When the keyboard opens, both the input and the button stay fully visible, so you can tap without dismissing the keyboard."

TASKS = [task(1, "移动应用 UI 调整方案", "story-app", in_copy=True, busy=False, quiet=0),  # zh-ok: asserted by Swift tests
         task(2, "Project review", "word-cards", in_copy=True, busy=False, quiet=900),
         task(3, "Daily suggestions", "couchship", quiet=360, asked="take a look",
              waiting_in_window=True,
              in_window={"kind": "permission", "since": iso(360), "place": "background", "can_open": True, "can_stop": True, "can_allow": True,
                         "what": "Check that the new daily suggestions have been produced normally lately", "command": "ls -la .daily"}),
         task(4, "Service deployment and TestFlight testing", "couchship", in_copy=True, turn_since=iso(6), checklist=checklist(SIX_STEPS, 2))]


def three(ago=0):
    return {"id": "q3", "kind": "question", "task_id": "t1", "since": iso(ago), "choices": ["o1", "o2", "o3"], "answer_here": True, "multi": False,
            "question": "The story page is done with your three points: the big header image is one line, popular ideas are down to two rows, and \"Start writing\" moved up and no longer floats over the content. Only the button position is left; which version? The comparison image was sent to you, and the iPhone on the right currently shows B, which you can tap directly.",
            "options": [{"id": "o1", "label": "B Right after the input (recommended)", "description": NOTE},
                        {"id": "o2", "label": "A Below the ideas", "description": "Same order as before: input, popular ideas, button. The button is closer to the thumb, but while typing the bottom of the input is cut off and the ideas are hidden; if you pick it, the cut-off will be fixed again."},
                        {"id": "o3", "label": "Neither", "description": "Neither version. Tell me what is wrong and I'll lay it out again your way."}]}


def two(ago=15 * 60):
    return {"id": "q2", "kind": "question", "task_id": "t2", "since": iso(ago), "choices": ["o1", "o2"], "answer_here": True, "multi": False, "closing": True,
            "question": "Is this change what you had in mind?", "text": "This round only redid the \"Today\" page: the home page no longer reveals the words to be written from memory, the castle, bricks, buttons and top info all changed, and the seven cases are updated. The other options have been set aside.",
            "options": [{"id": "o1", "label": "Yes, exactly"}, {"id": "o2", "label": "Not quite, let me explain"}]}


def home(**kw):
    s = mbase([two(), three()], tasks=TASKS, **kw)
    s["badge"] = 3
    return with_daily(s)


def mini():
    s = base([two(), three()], TASKS)
    s["badge"] = 3
    return s


def many_mini():
    """Five waiting: only the latest three show, the latest open."""
    s = base([two(), three(), run_card("r1", "t4", "装依赖", "pnpm install", 30), run_card("r2", "t4", "跑测试", "pnpm test", 50),  # zh-ok: asserted by Swift tests
              run_card("r3", "t4", "看看改了什么", "git diff", 70)], TASKS)  # zh-ok: asserted by Swift tests
    return s


def sending():
    s = mbase([dict(three(), sending="sending", answer="o1"), dict(two(), sending="sending", answer="o1")], tasks=TASKS)
    return s


MAIN = {
    # 1.1, 2.1, 2.5: the newest (three answers) first and picked: white blocks on the orange card.
    "o1203-home": (home, OPEN, [(552, 1180)]),
    # 2.1, 2.4, 2.6: the other one picked, the three answers light orange on white.
    "o1203-options": (home, OPEN + ["-CouchShipSelect", "q2"], [(552, 1500)]),
    "o1203-sending": (sending, OPEN, [(552, 1180)]),
    # 2.1: the bar under a task's detail.
    "o1203-bar": (lambda: home(main=detail_main("t1")), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"], [(552, 900)]),
    "o1203-low": (home, OPEN, [(552, 560)]),
    "o1203-new": (home, OPEN + ["-CouchShipPage", "new"], [(552, 680), (552, 560)]),
    "o1203-own": (lambda: home(main=detail_main("t1")), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1", "-CouchShipOwnWords"], [(552, 760)]),
    "o1203-say": (lambda: home(main=detail_main("t4")), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t4"], [(552, 760), (552, 560)]),
    "o1203-general": (home, OPEN + ["-CouchShipPage", "settings", "-CouchShipSettings", "general"], [(552, 1000)]),
}

MINI = {
    "o1203-list": (mini, MINI_OPEN, []),
    "o1203-many": (many_mini, MINI_OPEN + ["-CouchShipTall"], []),
    "o1203-new": (mini, MINI_OPEN + ["-CouchShipMiniPage", "new"], []),
}
