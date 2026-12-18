"""Screenshots: "Tasks"."""
import scenarios as sc
from scenarios import iso, task, mbase, detail_main, merge_card, run_card, checklist, SIX_STEPS

def tasks():
    t = [task(1, "中转断线重发", "couchship", branch="relay-retry", cmd="npm test", uncommitted=4, turn_since=iso(24),  # zh-ok: asserted by Swift tests
              checklist=checklist(SIX_STEPS, 2)),
         task(2, "首页加载变慢排查", "shop-web", busy=False, branch="perf-home", stage="committed", commits=3, committed_at=iso(180)),  # zh-ok: asserted by Swift tests
         task(3, "购物车数量角标", "shop-web", busy=False, stage="released", quiet=60 * 24),  # zh-ok: asserted by Swift tests
         task(4, "扫码配对", "couchship", busy=False, branch="pairing-qr"),  # zh-ok: asserted by Swift tests
         task(5, "Backfill history in the conversation list", "couchship", quiet=40, stuck=40, cmd="node scripts/backfill.mjs"),
         task(6, "Compress home page images", "shop-web", busy=False, quiet=180, reopen=True),
         task(7, "订单导出 CSV", "shop-web", busy=False, quiet=200, window="closed"),  # zh-ok: asserted by Swift tests
         task(8, "Change login to email codes", "couchship", busy=False, stage="merged", merged_at=iso(60 * 20)),
         task(9, "Split logs by day", "ops-tools", busy=False, stage="merged", merged_at=iso(60 * 30)),
         task(10, "Multi-language copy", "couchship", busy=False, stage="merged", merged_at=iso(60 * 50)),
         task(11, "Look up React 19 migration notes", "notes", busy=False, stage="no_change", quiet=60 * 26),
         task(13, "Shorten the refund page copy", "shop-web", busy=False, quiet=60 * 30, window="closed", in_copy=True)]
    cards = [dict(merge_card(), task_id="t2"), run_card("r1", "t4", "Run the pairing tests", "pnpm test src/pairing", 20)]
    s = mbase(cards, tasks=t, main=detail_main("t1"))
    # Commands in plain words with the command itself under them: the core reads
    # each logged command like a run card; the running one is logged too, with the same words.
    run = "npm test -- relay/retry.test.ts --runInBand"
    test = {"impact": "local", "more": 0, "steps": [{"k": "test"}]}
    d = s["main"]["detail"]
    d["commands"][0]["explain"] = {"impact": "read", "more": 0, "steps": [{"k": "git.diff"}]}
    d["commands"][1]["explain"] = test
    d["commands"].append({"command": run, "at": iso(0.2), "explain": test})
    d["running"] = [{"command": run, "since": iso(0.2)}]
    t[0].update(running=run, running_since=iso(0.2), running_explain=test)
    return s


def tasks_new():
    """A task that just started: nothing below the status yet, one line says what will be there."""
    s = tasks()
    s["mini"]["tasks"].append(task(12, "Add filters to the orders page", "shop-web", quiet=0, turn_since=iso(0.5),
                                   checklist=checklist(["Read how the orders page is written now", "Add date and status filters", "跑测试"], 1)))  # zh-ok: asserted by Swift tests
    s["main"] = {"page": "task", "task_id": "t12",
                 "detail": {"task_id": "t12", "started_at": iso(0.5), "earlier": 0, "commands": [], "messages": []}}
    return s

def tasks_model():
    """Model and effort at the composer's bottom right."""
    from scenarios_newtask import newtask
    s = tasks()
    s["mini"]["computer"]["models"] = newtask()["mini"]["computer"]["models"]
    s["mini"]["tasks"][0].update(model="claude-opus-5-5", model_label="Opus 5.5", effort="high")
    return s

def process():
    """"Conversation and progress": last turn ended with its line, your message from the
    phone, what Claude said along the way, the steps between folded into one line, the command running
    now open at the bottom, and the heartbeat above the message box."""
    s = tasks()
    test = {"impact": "local", "more": 0, "steps": [{"k": "test"}]}
    run = "npm test -- relay/retry.test.ts --runInBand"
    s["main"]["detail"] = {
        "task_id": "t1", "started_at": iso(60), "earlier": 0, "turn_started_at": iso(18),
        "messages": [
            {"who": "you", "via": "pc", "text": "Resent messages come out in the wrong order after a disconnect; please look into it", "at": iso(50)},
            {"who": "claude", "text": "Found it: the resend queue was ordered by arrival, not by sequence number. It is now ordered by number and the tests pass.", "at": iso(31)},
            {"who": "note", "kind": "turn", "outcome": "done", "ms": 19 * 60 * 1000, "at": iso(31)},
            {"who": "you", "via": "phone", "text": "Add one more test: no messages lost even after three disconnects in a row", "at": iso(18)},
            {"who": "claude", "mid": True, "text": "OK, first I'll look at how the current disconnect test simulates it.", "at": iso(17.5)},
            {"who": "claude", "mid": True, "text": "The existing test only disconnects once. I'll add one that disconnects three times in a row, then run the whole suite.", "at": iso(9)},
        ],
        "commands": [
            {"command": "git diff --stat", "at": iso(48), "explain": {"impact": "read", "more": 0, "steps": [{"k": "git.diff"}]}},
            {"command": "npm test -- relay", "at": iso(36), "explain": test, "error": True},
            {"command": "npm test -- relay", "at": iso(33), "explain": test},
            {"command": "npm test -- relay/retry.test.ts", "at": iso(12), "explain": test},
            {"command": run, "at": iso(2.5), "explain": test},
        ],
        "steps": [
            {"kind": "read", "file": "src/relay/retry.ts", "at": iso(47)},
            {"kind": "search", "at": iso(46)},
            {"kind": "read", "file": "src/relay/queue.ts", "at": iso(45)},
            {"kind": "edit", "file": "src/relay/queue.ts", "at": iso(40)},
            {"kind": "read", "file": "tests/relay/retry.test.ts", "at": iso(17)},
            {"kind": "read", "file": "tests/helpers/fakeNet.ts", "at": iso(16)},
            {"kind": "search", "at": iso(15)},
            {"kind": "edit", "file": "tests/relay/retry.test.ts", "at": iso(8)},
            {"kind": "edit", "file": "tests/helpers/fakeNet.ts", "at": iso(6)},
        ],
        "running": [{"command": run, "since": iso(2.5)}],
    }
    s["mini"]["tasks"][0].update(running=run, running_since=iso(2.5), running_explain=test)
    return s


def queued():
    """Said while the window works on something else: the line under it says it waits its turn."""
    s = process()
    d = s["main"]["detail"]
    d["messages"].append({"who": "you", "via": "phone", "text": "顺便把超时从 30 秒改成 60 秒", "at": iso(1)})  # zh-ok: asserted by Swift tests
    return s


def listed():
    s = tasks()
    for t in s["mini"]["tasks"]:
        if t["id"] in ("t8",): t["main_branch"] = "main"
        # One pinned (in the top section), one that finished a round and has not been seen (blue dot, "New result")
        if t["id"] == "t10": t["pinned"] = True
        if t["id"] == "t11": t["unseen"] = True
    s["mini"]["tasks"] += [task(40, "Try the new date picker", "shop-web", busy=False, quiet=60 * 80, window="closed"),
                           task(41, "Old menu bar icon", "couchship", busy=False, stage="committed", branch="old", commits=5, committed_at=iso(60 * 24 * 24), quiet=60 * 24 * 24)]
    for t in s["mini"]["tasks"][-2:]: t["hidden"] = True
    s["mini"]["tasks"] += [task(50 + i, f"Tidy image batch {i + 1}", "shop-web", busy=False, quiet=60 * 72 + i * 60, window="closed") for i in range(25)]
    s["mini"]["computer"]["archived_projects"] = ["ops-tools"]
    return s


def decide():
    s = tasks()
    s["main"] = detail_main("t4")
    return s


def empty():
    return mbase([], tasks=[])

MAIN = {
    "tasks": (tasks, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t1"], [(940, 600)]),
    # "Conversation and progress": one line, steps folded, running step and heartbeat.
    "tasks-process": (process, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t1"], [(940, 760)]),
    "tasks-queued": (queued, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t1"], [(940, 760)]),
    "tasks-projects": (tasks, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "projects"], []),
    "tasks-project": (tasks, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "project:shop-web"], []),
    # One list, the latest first; ignored tasks, an archived project.
    "tasks-list": (listed, ["-CouchShipOpenMain", "-CouchShipPage", "tasks"], []),
    "tasks-stuck": (listed, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "stuck"], []),
    "tasks-ignored": (listed, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "hidden"], []),
    "tasks-archive": (listed, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "projects"], []),
    "tasks-archived": (listed, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "project:ops-tools"], []),
    "tasks-inproject": (listed, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTasksView", "project:shop-web"], []),
    # Something to decide and the message box under it: any task can be talked to once opened.
    "tasks-decide": (decide, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t4"], []),
    "tasks-diff": (tasks, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t1", "-CouchShipDiff"], []),
    "tasks-model": (tasks_model, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t1"], []),
    "tasks-empty": (empty, ["-CouchShipOpenMain", "-CouchShipPage", "tasks"], []),
    "tasks-new": (tasks_new, ["-CouchShipOpenMain", "-CouchShipPage", "tasks", "-CouchShipTask", "t12"], []),
}
