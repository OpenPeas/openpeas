"""Home page, the task's last line with the money
whole, the checklist above the message box, the suggestion buttons on the "Today" cards, no "Stop reminding me",
"What you did" in four groups of numbers."""
import copy, time
from scenarios import iso, task, mbase, base, run_card, merge_card, checklist, SIX_STEPS, detail_main, computer, NOW
from scenarios_b8 import BATCH, MPROJECTS, recap, DAY, daily

OPEN = ["-CouchShipOpenMain"]
TODAY = OPEN + ["-CouchShipPage", "today"]

LONG_STEPS = ["Read the current relay code and disconnect logs", "List the ways a connection can drop", "Write resend after a disconnect at 1, 2, 4 seconds", "Stop after 5 resends", "Keep unsendable messages on this computer",
              "Resend in order when the network is back", "Drop duplicate messages when resending", "Write tests for each case", "Simulate 30% packet loss for two minutes", "Simulate a server restart",
              "Check the logs for duplicates and losses", "Update the resend section of the user guide", "Run all tests and the type check", "Write up the change notes"]


def home_tasks(running=True, halfway=True):
    t = []
    if running:
        t += [task(1, "中转断线重发", "couchship", asked="After the network drops, messages must resend automatically without being lost", model_label="Opus 5.5",  # zh-ok: asserted by Swift tests
                   running={"command": "pnpm test:reconnect -- --loss 30", "since": iso(3)},
                   running_explain={"impact": "local", "more": 0, "steps": [{"k": "test"}]},
                   usage={"tokens": 96_900_000, "usd": 243.1}, turn_since=iso(31), checklist=checklist(SIX_STEPS, 3)),
              # The 4 files its detail lists (detail_main) are the ones it has changed (the status
              # card said "No files changed yet" over "4 files changed").
              task(4, "Change login to email codes", "couchship", in_copy=True, uncommitted=4, asked="Change the login page to email codes, no password",
                   model_label="Sonnet 5.5", usage={"tokens": 386_000, "usd": 0.52}, turn_since=iso(24),
                   checklist=checklist(SIX_STEPS, 2)),
              task(5, "Split logs by day", "ops-tools", quiet=35, stuck=35, model_label="Haiku 5.5", usage={"tokens": 52_000, "usd": 0.03}),
              # A line too long for all of it: the usage gives way, the money stays whole.
              task(6, "Add invoice numbers to the exported statement", "shop-web", model_label="Opus 5.5 (1M context)", usage={"tokens": 12_345_678_901_234, "usd": 98765.43}, turn_since=iso(8))]
    if halfway:
        t += [task(2, "首页加载变慢排查", "shop-web", busy=False, branch="perf-home", stage="committed", committed_at=iso(25),  # zh-ok: asserted by Swift tests
                   in_copy=True, main_branch="main", model_label="Opus 5.5", usage={"tokens": 8_800_000, "usd": 21.7}),
              task(3, "扫码配对", "couchship", busy=False, stage="released", released_at=iso(60 * 26), committed_at=iso(60 * 30)),  # zh-ok: asserted by Swift tests
              task(7, "Fill in missing languages", "couchship", busy=False, stage="committed", committed_at=iso(60 * 3), in_copy=True, main_branch="main")]
    return t


def with_daily(s, batch=BATCH, pending=4):
    s["mini"]["daily"] = {"pending": pending, "batch": copy.deepcopy(batch) if batch else None, "later": []}
    s["mini"]["projects"] = MPROJECTS
    return s


def home(cards=True, running=True, halfway=True, suggestions=True, main=None):
    cs = []
    if cards:
        m = merge_card()
        cs = [m, run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", "sudo tc qdisc add dev lo root netem loss 30% && pnpm test:reconnect", 12, answer_here=False),  # zh-ok: asserted by Swift tests
              run_card("r2", "t4", "装依赖", "pnpm install", 3, answer_here=False)]  # zh-ok: asserted by Swift tests
    s = mbase(cs, tasks=home_tasks(running, halfway), main=main)
    s["mini"]["tasks"] = home_tasks(running, halfway)   # none at all stays none (mbase fills in its own for [])
    if suggestions:
        with_daily(s)
    else:
        s["mini"]["daily"] = None
    return s


def home_taken():
    b = copy.deepcopy(BATCH)
    b["suggestions"][0]["taken"] = "ignore"
    b["suggestions"][2]["taken"] = "start"
    s = home(cards=False, halfway=False, main=detail_long("t1"))
    s["mini"]["daily"]["batch"] = b
    return s


def detail_long(task_id):
    """A task's detail with enough of a conversation to scroll (the checklist stays put)."""
    m = detail_main(task_id)
    d = m["detail"]
    words = ["First I looked at the current resend: after a disconnect it resends once, and if that fails the message is lost.", "I plan to change it to resend at 1, 2, 4 seconds, at most 5 times, keeping unsendable messages on this computer.",
             "The tests are written and are now simulating 30% message loss.", "First round done: 1,200 sent, 0 lost, 3 duplicated; the dedup step still needs work.",
             "Dedup is fixed, running again."]
    d["messages"] = d["messages"] + [{"who": "claude", "text": w, "at": iso(14 - i * 2)} for i, w in enumerate(words)]
    d["commands"] = d["commands"] + [{"command": "pnpm test:reconnect -- --loss 30", "at": iso(3)}]
    return m


def tasks_detail(task_id, cl, extra=None):
    t = home_tasks()
    for x in t:
        if x["id"] == task_id:
            if cl is None:
                x.pop("checklist", None)
            else:
                x["checklist"] = cl
            x.update(extra or {})
    return mbase([], tasks=t, main=detail_long(task_id))


def all_done():
    c = checklist(SIX_STEPS, 7, at=1)
    return c


def today_full():
    from scenarios_b8 import today_feedback
    s = today_feedback()
    s["main"]["recap"] = recap()
    return s


def today_counting():
    from scenarios_b8 import today
    s = today()
    # The new counts started today: yesterday has 「—」 for them, 7 days and since install say from when.
    s["main"]["recap"] = recap(counting_since=DAY)
    return s


def today_noday():
    from scenarios_b8 import today
    s = today()
    # Nothing in the 7 days before today: no "last day worked", the switch opens on "Last 7 days".
    s["main"]["recap"] = recap(day=False)
    return s


def today_off_recap():
    from scenarios_b8 import today_off
    return today_off()


MAIN = {
    # Home page.
    "home": (lambda: home(main=detail_main("t1")), OPEN, [(940, 600), (1040, 1700)]),
    "home-no-decide": (lambda: home(cards=False, main=detail_long("t1")), OPEN, [(940, 600), (1040, 1500)]),
    "home-idle": (lambda: home(cards=False, running=False), OPEN, []),
    "home-empty": (lambda: home(cards=False, running=False, halfway=False, suggestions=False), OPEN, [(940, 600)]),
    "home-pick-sugg": (lambda: home(cards=False, main=detail_long("t1")), OPEN + ["-CouchShipPick", "sugg:k2"], [(940, 600)]),
    "home-pick-cannot": (lambda: home(cards=False, main=detail_long("t1")), OPEN + ["-CouchShipPick", "sugg:k4"], []),
    "home-pick-merge": (lambda: home(main=detail_main("t2")), OPEN + ["-CouchShipPick", "task:t2"], []),
    "home-pick-running": (lambda: home(main=detail_long("t4")), OPEN + ["-CouchShipPick", "task:t4"], [(940, 600)]),
    "home-acted": (lambda: home(cards=False, halfway=False, main=detail_long("t1")), OPEN + ["-CouchShipActed", "k1:ignore"], []),
    # Handled before (the computer's `taken`), nothing kept on the page: the lines are still there.
    "home-taken": (home_taken, OPEN, []),
    "home-select-card": (lambda: home(main=detail_main("t4")), OPEN + ["-CouchShipSelect", "r2"], []),
    # The "Tasks" page with the long usage line.
    "tasks-usage": (lambda: home(cards=False, halfway=False, main=detail_long("t1")), OPEN + ["-CouchShipPage", "tasks"], [(940, 600)]),
    # The checklist above the message box.
    "detail-checklist": (lambda: tasks_detail("t1", checklist(SIX_STEPS, 3)), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"], [(940, 600)]),
    "detail-checklist-top": (lambda: tasks_detail("t1", checklist(SIX_STEPS, 3)), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1", "-CouchShipScrollTop"], []),
    "detail-checklist-long": (lambda: tasks_detail("t1", checklist(LONG_STEPS, 11)), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"], [(940, 600)]),
    "detail-checklist-done": (lambda: tasks_detail("t1", all_done(), {"turn_since": iso(40)}), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"], []),
    "detail-no-checklist": (lambda: tasks_detail("t1", None), OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"], []),
    # "Today".
    "today-full": (today_full, TODAY, [(940, 600), (1040, 1700)]),
    "today-revisit": (today_full, TODAY + ["-CouchShipPick", "r1"], []),
    "today-later-detail": (today_full, TODAY + ["-CouchShipPick", "later:k-later-2"], []),
    "today-recap-day": (today_full, TODAY + ["-CouchShipRecapPeriod", "day"], []),
    "today-off-recap": (today_off_recap, TODAY + ["-CouchShipRecapPeriod", "day"], []),
    "today-recap-week": (today_full, TODAY + ["-CouchShipRecapPeriod", "week"], []),
    "today-recap-all": (today_full, TODAY + ["-CouchShipRecapPeriod", "all", "-CouchShipPick", "recap:done"], []),
    "today-recap-noday": (today_noday, TODAY + ["-CouchShipPick", "recap:done"], []),
    "today-counting": (today_counting, TODAY + ["-CouchShipPick", "recap:commands"], []),
    "today-counting-week": (today_counting, TODAY + ["-CouchShipRecapPeriod", "week", "-CouchShipPick", "recap:commands"], []),
    # Every row opens its task; one the computer no longer has is grey and says so.
    "today-recap-gone": (today_full, TODAY + ["-CouchShipPick", "recap:merges", "-CouchShipGone", "t8"], []),
}
for _m in ["done", "merges", "releases", "files", "lines", "commands", "claude", "auto", "phone", "tokens", "usd"]:
    MAIN["today-recap-" + _m] = (today_full, TODAY + ["-CouchShipPick", "recap:" + _m], [])
