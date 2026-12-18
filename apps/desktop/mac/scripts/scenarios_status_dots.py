"""The status dot at the top right of a task card
(yellow = needs you, grey = running, blue = new result), status text in the official wording, the home page "Needs you" heading and the "New results" block, cards that must be opened to answer
spelled out with their questions, and the task page by time (pinned, today, yesterday, earlier) and by status."""
import scenarios as sc
from scenarios import iso, task, mbase, base, run_card, checklist, SIX_STEPS
from scenarios_opt1015 import with_daily

OPEN = ["-CouchShipOpenMain"]
MINI_OPEN = ["-CouchShipOpenMini"]


def tasks():
    return [
        # Needs you: several questions asked together (open the card to answer), and one permission that can be answered on the card
        task(1, "图标状态和类型", "PocketPane", quiet=1, turn_since=iso(20)),  # zh-ok: asserted by Swift tests
        task(2, "Change login to email codes", "couchship", quiet=9, in_copy=True, uncommitted=4),
        # New result: a round finished and not seen yet (blue dot), with progress after it
        task(3, "首页加载变慢排查", "shop-web", busy=False, quiet=12, stage="committed", commits=3, committed_at=iso(12), unseen=True,  # zh-ok: asserted by Swift tests
             model_label="Opus 5.5", usage={"tokens": 1_240_000, "usd": 3.4}),
        task(4, "购物车数量角标", "shop-web", busy=False, quiet=50, unseen=True, uncommitted=2),  # zh-ok: asserted by Swift tests
        task(5, "订单导出 CSV", "shop-web", busy=False, quiet=200, window="closed", stage="merged", merged_at=iso(200), main_branch="main", unseen=True),  # zh-ok: asserted by Swift tests
        # Running: a command is running, background work remains, no response for a long time
        task(6, "中转断线重发", "couchship", quiet=0, turn_since=iso(24), checklist=checklist(SIX_STEPS, 3),  # zh-ok: asserted by Swift tests
             running={"command": "pnpm test:reconnect -- --loss 30", "since": iso(2)},
             running_explain={"impact": "local", "more": 0, "steps": [{"k": "test"}]}),
        task(7, "Backfill history in the conversation list", "couchship", quiet=5, last_turn_at=iso(30),
             background={"n": 1, "what": "node scripts/backfill.mjs", "since": iso(5)}),
        task(8, "Split logs by day", "ops-tools", quiet=40, stuck=40, cmd="node scripts/split-logs.mjs"),
        # Other: seen, stopped, closed; two pinned
        task(9, "Multi-language copy", "couchship", busy=False, quiet=60 * 5, pinned=True),
        task(10, "Look up React 19 migration notes", "notes", busy=False, quiet=60 * 26, stage="no_change"),
        task(11, "Shorten the refund page copy", "shop-web", busy=False, quiet=60 * 50, window="stopped"),
        task(12, "Try the new date picker", "shop-web", busy=False, quiet=60 * 80, window="closed", pinned=True),
    ]


QUESTIONS = [
    {"question": "Which side of the card should the dot go on?", "header": "Position", "multi": False,
     "options": [{"id": "o1", "label": "Top right (recommended)", "description": "Right-aligned like the official sidebar, so the whole column lines up"},
                 {"id": "o2", "label": "Left", "description": "Next to the ring"}]},
    {"question": "Should the grey dot of a running task pulse?", "header": "Animation", "multi": False,
     "options": [{"id": "o1", "label": "Yes (recommended)", "description": "Same as the official one"}, {"id": "o2", "label": "No", "description": "Stays still"}]},
]


def ask_many(ago=1, n=2):
    """Several questions asked together: they cannot be answered on the home page, open the card to answer."""
    qs = (QUESTIONS * 3)[:n]
    return {"id": "qa", "kind": "question", "task_id": "t1", "since": iso(ago), "question": qs[0]["question"], "options": qs[0]["options"],
            "multi": False, "free_text": True, "questions": qs, "answer_here": False}


def allow(ago=9):
    return run_card("ra", "t2", "Run the login tests", "pnpm test src/login", ago, choices=["allow", "deny", "explain"],
                    explain={"impact": "local", "more": 0, "steps": [{"k": "test"}]})


def plan(ago=0.5):
    return dict(sc.mplan(ago), id="pa", task_id="t1")


def home(cards=None):
    return with_daily(mbase(cards if cards is not None else [ask_many(), allow()], tasks=tasks()))


def mini(cards=None):
    return base(cards if cards is not None else [ask_many(), allow()], tasks())


def failed():
    """Stopped by an error: red dot "Failed", the window is closed too, shown first under "Running"."""
    return [task(40, "Unified identity and messaging across servers", "couchship", busy=False, quiet=16, window="closed", asked="做", uncommitted=11,  # zh-ok: asserted by Swift tests
                 last_turn_at=iso(42), failed_at=iso(16))] + tasks()


MAIN = {
    "a1213-home-failed": (lambda: with_daily(mbase([], tasks=failed())), OPEN, [(552, 1500)]),
    "a1213-tasks-failed": (lambda: with_daily(mbase([], tasks=failed())), OPEN + ["-CouchShipPage", "tasks"], [(552, 1500)]),
    # Home page: Needs you (the expanded one is the card to open and answer, showing two questions and "Go answer"; the one answerable on the card is a single line), New results, Running, recent tasks
    "a1207-home": (home, OPEN, [(552, 1900)]),
    # The one answerable on the card is the newest: it is expanded, and the multi-question one collapses to a line (in the new order)
    "a1207-home-allow": (lambda: home([ask_many(30), allow(1)]), OPEN, [(552, 1900)]),
    # Five questions: three written out, "2 more"; for a plan: the plan's name and first two steps, "Look at the plan"
    "a1207-home-five": (lambda: home([ask_many(1, 5)]), OPEN, [(552, 1100)]),
    "a1207-home-plan": (lambda: home([plan(), allow()]), OPEN, [(552, 1100)]),
    # Task page by time: pinned on top, then grey headings "Today", "Yesterday", "Earlier"
    "a1207-tasks-time": (home, OPEN + ["-CouchShipPage", "tasks"], [(552, 1900)]),
    # By status: Needs you, New results, Running, Other
    "a1207-tasks-state": (home, OPEN + ["-CouchShipPage", "tasks", "-CouchShipTasksView", "state"], [(552, 1900)]),
    # Search results also carry the dots and the new time format
    "a1207-search": (home, OPEN + ["-CouchShipSearch", "shop"], [(552, 1100)]),
}

MINI = {
    "a1213-mini-failed": (lambda: base([], failed()), MINI_OPEN + ["-CouchShipTall"], []),
    # Mini window: heading "Needs you", each card's dot, new status text and time; no "New results" block
    "a1207-mini": (mini, MINI_OPEN + ["-CouchShipTall"], []),
    "a1207-mini-plan": (lambda: mini([plan(), allow()]), MINI_OPEN + ["-CouchShipTall"], []),
}
