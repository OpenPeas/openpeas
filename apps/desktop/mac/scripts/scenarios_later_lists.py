"""Only "Do later" over the lists, the
things put off opened with "Ignore" in each one's menu, the new task page on the normal automatic mode with a real
model and effort and no "Quota left", the rings saying done of all with a short start,
and the usage page's "Last 2 weeks" and "Since install"."""
import scenarios as sc
from scenarios import iso, task, mbase, base, checklist, SIX_STEPS
import scenarios_usage as su

OPEN = ["-CouchShipOpenMain"]
MINI_OPEN = ["-CouchShipOpenMini"]

TASKS = [task(1, "Plan a blog post", "reading-notes", turn_since=iso(12), checklist=checklist(SIX_STEPS, 5)),
         task(2, "See what work you can do today", "reading-notes", quiet=3),
         task(3, "New issue log and fixes", "PocketPane", turn_since=iso(30), checklist=checklist(SIX_STEPS, 0))]


def put_off(i, title, cmd, ago):
    return {"id": f"l{i}", "kind": "permission", "task_id": f"t{(i % 3) + 1}", "since": iso(ago), "choices": ["allow", "deny"],
            "title": title, "command": cmd, "later": True}


LATER = [put_off(1, "Needs to read a page on pinnews.com.tw", "WebFetch https://pinnews.com.tw", 70),
         put_off(2, "Run the tests for account deletion, cashback and in-app messages", "python3 -m pytest tests/account", 600)]


def comp():
    c = sc.computer()
    c["models"] = [{"id": "opus", "model": "claude-opus-5-5", "label": "Opus 5.5", "price_ratio": 1, "default_effort": "high"},
                   {"id": "sonnet", "model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "price_ratio": 0.5, "default_effort": "medium"},
                   {"id": "haiku", "model": "claude-haiku-5-5", "label": "Haiku 5.5", "price_ratio": 0.25, "default_effort": "medium"}]
    c["new_task_model"] = {"model": "opus", "effort": "high"}
    return c


def home(**kw):
    s = mbase(LATER, tasks=TASKS, **kw)
    s["mini"]["computer"] = comp()
    s["badge"] = 0
    return s


def mini():
    s = base(LATER, TASKS, comp=comp())
    s["badge"] = 0
    return s


def usage(rng):
    def rep():
        return su.report(rng if rng != "fortnight" else "month", su.MONTH, task_scale=su.MONTH_TASKS, since_days=40)

    def f():
        s = mbase([], tasks=sc.MTASKS)
        r = rep()
        r["range"] = rng
        if rng == "fortnight":
            r["days"] = r["days"][-14:]
        s["main"] = {"page": "usage", "range": rng, "task_id": None, "usage": r, "periods": su.periods()}
        return s
    return f


MAIN = {
    # Nothing waiting above, only the line; "Working on" close under it; the rings done of all.
    "i1205-later-alone": (home, OPEN, [(552, 900)]),
    # Opened (the right-click "Ignore" is the system's menu, not drawn here).
    "i1205-later-open": (home, OPEN + ["-CouchShipLater"], [(552, 1200)]),
    # Normal automatic mode, "Opus 5.5 High" in the corner, no "Quota left".
    "i1205-new": (home, OPEN + ["-CouchShipPage", "new"], [(552, 760)]),
    # Installed 40 days ago, every stretch listed; "Last 2 weeks" and "Since install" picked.
    "i1205-usage-fortnight": (usage("fortnight"), ["-CouchShipOpenMain", "-CouchShipPage", "usage", "-CouchShipUsageRange", "fortnight"], [(940, 900)]),
    "i1205-usage-all": (usage("all"), ["-CouchShipOpenMain", "-CouchShipPage", "usage", "-CouchShipUsageRange", "all"], [(940, 900)]),
}

MINI = {
    "i1205-later-alone": (mini, MINI_OPEN, []),
    "i1205-new": (mini, MINI_OPEN + ["-CouchShipMiniPage", "new"], []),
}


# ---- at work, split off, the new task page ----
import copy as _copy
import scenarios_phone_look as f4

LONG_CMD = 'grep -n "pub fn card_later" -A25 crates/ledger/src/lib.rs | head -40 && rg -l "quiet_since" crates/ apps/ --type rust; echo "done"'
EXPLAIN = {"impact": "read", "more": 0, "steps": [{"k": "search"}]}


def _work_tasks():
    """Home page and "Tasks" at work: a command running, thinking with files changed, a long list on its third
    step, one quiet for 40 minutes from the window at work, one waiting in its window; each saying when it last began."""
    ts = _copy.deepcopy(f4.tasks())
    by = {t["id"]: t for t in ts}
    by["t12"].pop("stuck_min", None)
    by["t12"]["quiet_since"] = iso(40)
    turns = {"t1": 2, "t3": 60 * 26, "t4": 40, "t5": 70, "t6": 60 * 7, "t10": 24, "t11": 6, "t12": 90, "t13": 3, "t2": 60 * 4, "t7": 60 * 30,
             "t8": 60 * 24 * 4, "t9": 60 * 24 * 6, "t14": 60 * 27, "t15": 60 * 24 * 5}
    for k, m in turns.items():
        by[k]["last_turn_at"] = iso(m)
    return ts


def work_home():
    s = f4.daily(mbase(f4.merges(), tasks=_work_tasks()))
    s["badge"] = 2
    return s


def work_mini():
    s = f4.daily(base(f4.merges(), [t for t in _work_tasks() if "in_window" not in t]))
    s["badge"] = 2
    return s


def talk_work(steps=None, extra_msgs=True):
    """t1 at work: the command running in its dark block, the checklist card; a picture and a file from the phone."""
    d = f4.talk(running=[{"command": LONG_CMD, "since": iso(0.2)}])
    msgs = d["detail"]["messages"][4:6]
    if extra_msgs:
        msgs += [{"who": "you", "via": "phone", "text": "I sent a file from my phone: .phone-inbox/005FB160.jpg (image/jpeg, 312 KB). Please take a look at it.",
                  "at": iso(2.5), "sent_at": iso(2.6), "images": [{"id": "nope-1205", "name": "005FB160.jpg"}],
                  "file": {"name": "005FB160.jpg", "mime": "image/jpeg", "size": 319000}},
                 {"who": "you", "via": "phone", "text": "I sent a file from my phone: .phone-inbox/statement-Nov.pdf (application/pdf, 88 KB).",
                  "at": iso(2.4), "sent_at": iso(2.45), "file": {"name": "statement-Nov.pdf", "mime": "application/pdf", "size": 90112}},
                 {"who": "you", "via": "phone", "text": "这个是怎么回事", "at": iso(2.3), "sent_at": iso(2.4)}]  # zh-ok: asserted by Swift tests
    d["detail"]["messages"] = msgs
    d["detail"]["commands"] += [{"command": "git log --oneline -5 | cat", "at": iso(1.6), "explain": {"impact": "read", "more": 0, "steps": [{"k": "git.log"}]}},
                                {"command": LONG_CMD, "at": iso(0.2), "explain": EXPLAIN}]
    return f4.page(detail=d, busy=True, turn_since=iso(30), running={"command": LONG_CMD, "since": iso(0.2)}, running_explain=EXPLAIN,
                   checklist=steps or checklist(SIX_STEPS, 2))


def talk_done():
    all_done = checklist(SIX_STEPS[:4], 4)
    return f4.page(detail=f4.talk(), busy=False, checklist=all_done, turn_since=iso(30))


def _split_tasks():
    """Tasks split off from another one, each still its own card in its own place, "Split off from ..." under the
    name: two at work and one done split off from the order-export task, the one waiting in its window from the pairing task."""
    ts = _work_tasks()
    by = {t["id"]: t for t in ts}
    for k in ("t10", "t11", "t2"):
        by[k]["parent"] = "t4"
    by["t5"]["parent"] = "t3"
    return ts


def split_home():
    s = f4.daily(mbase(f4.merges(), tasks=_split_tasks()))
    s["badge"] = 2
    return s


def split_mini():
    s = f4.daily(base(f4.merges(), [t for t in _split_tasks() if "in_window" not in t or t["id"] == "t5"]))
    s["badge"] = 2
    return s


T1 = f4.T1
MAIN.update({
    # Home page and "Tasks" with tasks split off from another one.
    "j1205-split-home": (split_home, OPEN, [(552, 1500)]),
    "j1205-split-tasks": (split_home, OPEN + ["-CouchShipPage", "tasks"], [(552, 1700)]),
    # The dark command block over the conversation's end, the checklist card as on the home page, words sent
    # while it works ("Computer received it"), a picture and a file from the phone without the computer's sentence.
    "j1205-talk-work": (talk_work, T1 + ["-CouchShipSaid", "顺便把超时从 30 秒改成 60 秒"], [(552, 1500)]),  # zh-ok: asserted by Swift tests
    "j1205-talk-work-wide": (talk_work, T1, [(940, 1300)]),
    # "Ran N commands" opened: the same dark blocks.
    "j1205-talk-folds": (f4.page, T1 + ["-CouchShipOpenFolds", "-CouchShipScrollTop"], [(552, 1900)]),
    # All done; a short list.
    "j1205-talk-done": (talk_done, T1, [(552, 1100)]),
    # The home page's "Working on" with what each does this moment; red only for the one quiet from its window at work.
    "j1205-home-work": (work_home, OPEN, [(552, 1500)]),
    # "Tasks" by when each last began, the same cards.
    "j1205-tasks": (work_home, OPEN + ["-CouchShipPage", "tasks"], [(552, 1700)]),
    # The new task page, the box empty; the normal automatic mode's line.
    "j1205-new": (home, OPEN + ["-CouchShipPage", "new"], [(552, 760)]),
})

MINI.update({
    # The line under the name, in the mini window too.
    "j1205-split-mini": (split_mini, MINI_OPEN + ["-CouchShipTall"], []),
    # The small green wheel at the start of the third line, no words for it.
    "j1205-mini-work": (work_mini, MINI_OPEN + ["-CouchShipTall"], []),
})
