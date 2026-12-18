"""The phone's look on the Mac. Home page with every
kind of thing that waits, one of them open; a task's conversation with every kind of thing to decide as its last card,
Claude's words set as they are meant, stopped, closed; "Today" with the first one open; the mini window. Each is drawn in the
dark too (LayoutSweepTests)."""
import copy, time
from scenarios import (iso, task, mbase, base, run_card, merge_card, mplan, checklist, SIX_STEPS, PARTS, LONG, NOW, IW_BG,
                       chaos_card, long_edit, q3, detail_main)
from scenarios_b8 import BATCH, MPROJECTS

OPEN = ["-CouchShipOpenMain"]
MINI_OPEN = ["-CouchShipOpenMini"]
TALK = [(552, 900)]

NOTE = "The \"Start writing\" button comes right after the input, with popular ideas below it. When the keyboard opens, both the input and the button stay fully visible, so you can tap without dismissing the keyboard."


def question(task_id="t1", ago=2, **kw):
    c = {"id": "q3", "kind": "question", "task_id": task_id, "since": iso(ago), "answer_here": True, "multi": False,
         "question": "Where should the button go on the story page? The big header image is now one line, popular ideas are down to two rows, and \"Start writing\" moved up and no longer floats over the content. All three are done; only the button position is left for you to decide.",
         "options": [{"id": "o1", "label": "Right after the input (Recommended)", "description": NOTE},
                     {"id": "o2", "label": "Below the ideas", "description": "Same order as before: input, popular ideas, button. The button is closer to the thumb, but while typing the bottom of the input is slightly cut off."},
                     {"id": "o3", "label": "Keep both, try them with ten people first", "description": ""}]}
    c.update(kw)
    return c


def run(id_="r1", task_id="t4", ago=12, impact="local", steps=({"k": "cd", "x": "shop-web"}, {"k": "git.fetch"}, {"k": "git.merge", "x": "main"}, {"k": "test"}),
        title="Merge the latest in, then run the tests again", cmd="cd ~/code/shop-web && git fetch -q origin && git merge --no-edit origin/main && npx vitest run src/orders --maxWorkers=2", **kw):
    return run_card(id_, task_id, title, cmd, ago, choices=["allow", "allow_always", "deny", "explain"], always="npx vitest",
                    explain={"impact": impact, "more": 0, "steps": list(steps)}, **kw)


def unknown(**kw):
    c = run_card("r9", "t4", None, 'python3 - <<\'PY\'\nimport json, pathlib\nfor f in pathlib.Path("data").glob("*.json"):\n    d = json.loads(f.read_text())\n    d["v"] = 2\n    f.write_text(json.dumps(d))\nPY'.replace("\nimport json, pathlib", "\nimport json"), 4,
                 choices=["allow", "deny", "explain"], explain={"impact": "unknown", "more": 0, "steps": []}, **kw)
    del c["title"]
    c["answer_here"] = True
    return c


IW_ASK = dict(IW_BG, asked="Run the checks and all core tests", explain={"impact": "local", "steps": [], "more": 0}, no_answer="no_plugin", can_answer=False,
              since=iso(64))
IW_REPLY = {"waits_for": "input", "place": "claude_app", "window_name": "Redesign the website home page", "since": iso(60 * 6), "why": "not_here",
            "can_open": True, "can_stop": False, "can_answer": False, "no_answer": "not_here"}
# Known what it asks, CouchShip is not in that window now: what there is to pick is listed, to think about on the way.
IW_KNOWN = {"waits_for": "input", "place": "app", "app": "Terminal", "since": iso(40), "why": "returned", "can_open": True, "can_stop": False,
            "can_answer": False, "no_answer": "no_plugin",
            "card": {"id": "qk", "kind": "question", "task_id": "t6", "question": "导入时遇到重复的 SKU，怎么处理？",  # zh-ok: asserted by Swift tests
                     "options": [{"id": "a", "label": "跳过重复的", "description": "保留表里原来的那一行"}, {"id": "b", "label": "用新的覆盖"}]}}  # zh-ok: asserted by Swift tests

# Went back to its window and can be answered from here: a card as any other.
IW_CAN = dict(IW_KNOWN, place="terminal", can_open=False, can_answer=True, since=iso(1))
del IW_CAN["no_answer"]


def tasks():
    y = 60 * 24
    return [task(1, "Redesign the mobile app home page", "story-app", in_copy=True, busy=False, quiet=2, started_at=iso(95), model_label="Opus 5.5", usage={"tokens": 96_900_000, "usd": 243.1}),
            task(3, "扫码配对", "261012-couchship", busy=False, started_at=iso(y + 60), model_label="Opus 5.5", usage={"tokens": 8_800_000, "usd": 21.7}),  # zh-ok: asserted by Swift tests
            task(4, "订单导出 CSV", "shop-web", quiet=0, started_at=iso(60 * 3), turn_since=iso(40), model_label="Sonnet 5.5", usage={"tokens": 386_000, "usd": 0.52}),  # zh-ok: asserted by Swift tests
            task(5, "Reconnect tests", "261012-couchship", quiet=1, started_at=iso(y * 3), waiting_in_window=True, in_window=IW_ASK, model_label="Opus 5.5", usage={"tokens": 1_200_000, "usd": 3.4}),
            task(6, "Redesign the website home page", "website", quiet=1, started_at=iso(60 * 8), waiting_in_window=True, in_window=IW_REPLY,
                 asked="I want the website home page simpler; show me two versions first", model_label="Opus 5.5", usage={"tokens": 2_200_000, "usd": 6.1}),
            # At work, the round begun last on top; the quiet one first of all.
            task(10, "Add a code to the login page", "shop-web", quiet=0.2, started_at=iso(60 * 5), turn_since=iso(24), checklist=checklist(SIX_STEPS, 3), model_label="Opus 5.5", usage={"tokens": 12_000_000, "usd": 31.9}),
            task(11, "Billing page: filter by month", "shop-web", quiet=0.1, started_at=iso(y + 300), turn_since=iso(6), uncommitted=3, model_label="Sonnet 5.5", usage={"tokens": 640_000, "usd": 1.08}),
            task(12, "Split logs by day", "ops-tools", quiet=35, stuck=35, started_at=iso(y * 9), turn_since=iso(90), checklist=checklist(SIX_STEPS[:4], 2), model_label="Haiku 5.5", usage={"tokens": 52_000, "usd": 0.03}),
            task(13, "Fill in missing languages", "261012-couchship", quiet=0, started_at=None, turn_since=iso(3), running={"command": "npm test", "since": iso(1)}, model_label="Opus 5.5 (1M context)", usage={"tokens": 12_345_678_901_234, "usd": 98765.43}),
            # Done, one step of the person's missing.
            task(2, "首页加载变慢排查", "shop-web", busy=False, branch="perf-home", stage="committed", committed_at=iso(25), started_at=iso(60 * 4), in_copy=True, main_branch="main", model_label="Opus 5.5", usage={"tokens": 8_800_000, "usd": 21.7}),  # zh-ok: asserted by Swift tests
            task(7, "Shorten the refund page copy", "shop-web", busy=False, stage="committed", committed_at=iso(60 * 3), started_at=iso(y + 500), in_copy=True, main_branch="main", model_label="Sonnet 5.5", usage={"tokens": 420_000, "usd": 0.61}),
            task(8, "购物车数量角标", "shop-web", busy=False, stage="merged", merged_at=iso(y), committed_at=iso(y + 40), started_at=iso(y * 4), release_check=True, main_branch="main", model_label="Sonnet 5.5", usage={"tokens": 900_000, "usd": 1.6}),  # zh-ok: asserted by Swift tests
            task(9, "Support dark mode", "story-app", busy=False, stage="released", released_at=iso(y * 2), started_at=iso(y * 6), main_branch="main", model_label="Opus 5.5", usage={"tokens": 33_000_000, "usd": 88.2}),
            # The rest.
            task(14, "Look up React 19 migration notes", "notes", busy=False, stage="no_change", quiet=60 * 26, started_at=iso(60 * 27), model_label="Haiku 5.5", usage={"tokens": 210_000, "usd": 0.2}),
            task(15, "Old menu bar icon", "261012-couchship", busy=False, stage="merged", merged_at=iso(y * 3), started_at=iso(y * 5), main_branch="main", model_label="Opus 5.5", usage={"tokens": 4_000_000, "usd": 9.9})]


def merges():
    return [dict(merge_card(), task_id="t2"),
            dict(merge_card(), id="m7", task_id="t7", subjects=None, committed_at=iso(180), last_words="The **refund page** text went from 6 sentences to 2, and the button now says \"Refund to the original card\".\n\nThe English version was changed too.")]


def daily(s, batch=None):
    b = copy.deepcopy(batch or BATCH)
    b["suggestions"][1].update(action_kind="look_only", task_id="t14")
    s["mini"]["daily"] = {"pending": len([x for x in b["suggestions"] if not x.get("taken")]), "batch": b, "later": []}
    s["mini"]["projects"] = MPROJECTS
    return s


def home(first=None, main=None, put_off=True):
    cards = [first or question(), run(), dict(mplan(50), answer_here=False), run("r7", "t8", 300, "remote", [{"k": "git.push"}], "推到服务器", "git push origin main")] + merges()  # zh-ok: asserted by Swift tests
    if put_off:
        cards += [dict(q3(60 * 9), id="ql", task_id="t14", later=True)]
    else:
        cards = cards[:1] + merges()
    s = daily(mbase(cards, tasks=tasks(), main=main))
    if not put_off:
        for t in s["mini"]["tasks"]:
            for k in ("waiting_in_window", "in_window"):
                t.pop(k, None)
    s["badge"] = 6
    return s


TEXT = """Done, **the home page no longer stutters**: the list draws only the visible rows, and images load small first, then swap to large.

## What changed
- The list now draws only what is visible and draws the rest when scrolled to; in [the home code](src/home/Feed.tsx) only the `Feed` component changed
- Images first show a 20-pixel-wide thumbnail
  - On a slow network you see the outline first
  - The large image swaps in without jumping
- Added 3 tests; run them with `npx vitest run src/home`

| Phone | Before | After |
|---|--:|--:|
| iPhone 13 | 38 fps | **60 fps** |
| Redmi 12 | 22 fps | 54 fps |

### How to try it
1. Open the home page and scroll down quickly
2. Switch to \"Me\" and back; the position should still be there

```bash
npx vitest run src/home --maxWorkers=2
# 3 passed
```

> On older Android phones the first screen is still a bit slow; that needs a separate look.

To see how images are handled, read [this note](https://web.dev/articles/optimize-lcp)."""


def talk(messages=None, **extra):
    d = {"task_id": "t1", "started_at": iso(95), "earlier": 12, "turn_started_at": iso(30),
         "messages": messages or [
             {"who": "you", "via": "pc", "text": "The home page stutters when scrolling; find out why and show me the fix", "at": iso(60 * 26)},
             {"who": "claude", "mid": True, "text": "Let me first look at how the list is drawn.", "at": iso(60 * 26 - 1)},
             {"who": "claude", "text": "Found the cause: **it draws 400 rows at once**, and every image is the original. I'll fix the list first, then the images.", "at": iso(60 * 25)},
             {"who": "note", "kind": "turn", "outcome": "done", "ms": 19 * 60 * 1000, "at": iso(60 * 25)},
             {"who": "you", "via": "phone", "text": "OK, go ahead. Don't touch the \"Me\" page", "at": iso(95)},
             {"who": "claude", "mid": True, "text": "OK, only the home page.", "at": iso(94)},
             {"who": "claude", "text": TEXT, "at": iso(60)},
             {"who": "note", "kind": "turn", "outcome": "done", "ms": 34 * 60 * 1000, "at": iso(60)}],
         "commands": [{"command": "git diff --stat", "at": iso(90), "explain": {"impact": "read", "more": 0, "steps": [{"k": "git.diff"}]}},
                      {"command": "npx vitest run src/home", "at": iso(70), "error": True, "explain": {"impact": "local", "more": 0, "steps": [{"k": "test"}]}},
                      {"command": "npx vitest run src/home", "at": iso(66), "explain": {"impact": "local", "more": 0, "steps": [{"k": "test"}]}}],
         "steps": [{"kind": "read", "file": "src/home/Feed.tsx", "at": iso(92)}, {"kind": "search", "at": iso(91)},
                   {"kind": "edit", "file": "src/home/Feed.tsx", "at": iso(80)}, {"kind": "edit", "file": "src/home/cache.ts", "at": iso(78)}]}
    d.update(extra)
    m = detail_main("t1")
    m["detail"] = d
    return m


def page(card=None, detail=None, **kw):
    """t1's own page, with this to decide (or nothing)."""
    s = mbase([card] if card else [], tasks=tasks(), main=detail or talk())
    t = s["mini"]["tasks"][0]
    t.update(dict(uncommitted=4), **kw)
    return s


def at_work():
    r = "npx vitest run src/home --maxWorkers=2 --reporter=verbose"
    test = {"impact": "local", "more": 0, "steps": [{"k": "test"}]}
    d = talk(running=[{"command": r, "since": iso(2.2)}])
    d["detail"]["messages"] = d["detail"]["messages"][4:6] + [{"who": "you", "via": "phone", "text": "顺便把超时从 30 秒改成 60 秒", "at": iso(1)}]  # zh-ok: asserted by Swift tests
    d["detail"]["commands"].append({"command": r, "at": iso(2.2), "explain": test})
    return page(detail=d, busy=True, turn_since=iso(30), running={"command": r, "since": iso(2.2)}, running_explain=test, checklist=checklist(SIX_STEPS, 3))


def release_card():
    return {"id": "rl", "kind": "release", "task_id": "t1", "project": "261012-story-app", "since": iso(25), "choices": ["release"], "answer_here": False,
            "live_version": "1.4.2", "last_release_at": iso(60 * 24 * 12),
            "items": [{"task_id": "t1", "name": "Redesign the mobile app home page", "merged_at": iso(25)}, {"task_id": "t9", "name": "Support dark mode, following the system, and selectable separately in settings", "merged_at": iso(60 * 30)}]}


def closing():
    return {"id": "w1", "kind": "question", "closing": True, "task_id": "t1", "since": iso(1), "question": "Save this round first?",
            "options": [{"id": "o1", "label": "Record these changes", "app": "commit"}, {"id": "o2", "label": "Don't save yet, keep editing"}],
            "text": "**The mini window and the main window** are done for this round:\n\n- The list draws only the visible rows\n- Images load small first\n\nUI tests and the other five languages have not been run.", "answer_here": True}


WEB = {"id": "wb", "kind": "permission", "task_id": "t1", "since": iso(2), "choices": ["allow", "deny"], "tool": "web_fetch",
       "url": "https://developer.apple.com/documentation/swiftui/view/scrollposition(_:anchor:)", "answer_here": True}
TOOL = {"id": "tl", "kind": "permission", "task_id": "t1", "since": iso(2), "choices": ["allow", "deny"], "tool": "mcp__github__create_issue",
        "params": '{"title": "Home page scroll stutter", "labels": ["bug"]}', "answer_here": True}
EDIT = {"id": "ed", "kind": "permission", "task_id": "t1", "since": iso(2), "choices": ["allow", "deny", "allow_edits"], "tool": "edit",
        "file": "apps/mobile/src/i18n/locales/ja.json", "add": 2, "del": 1, "answer_here": True,
        "diff": [{"op": " ", "text": '  "pane.allow": "許可",'}, {"op": "-", "text": '  "pane.deny": "拒否する",'},
                 {"op": "+", "text": '  "pane.deny": "拒否",'}, {"op": "+", "text": '  "pane.reject": "差し戻す",'}]}
TWO = {"id": "q2", "kind": "question", "task_id": "t1", "since": iso(2), "question": "Is this change what you had in mind?",
       "options": [{"id": "a", "label": "Yes, exactly"}, {"id": "b", "label": "Not quite, let me explain"}], "answer_here": True}
MULTI = {"id": "qm", "kind": "question", "task_id": "t1", "since": iso(2), "multi": True, "question": "这次要顺带改哪几处？", "answer_here": False,  # zh-ok: asserted by Swift tests
         "options": [{"id": "a", "label": "Login page copy (Recommended)", "description": "Three \"Please enter\" labels become \"Write\""}, {"id": "b", "label": "Email template"}, {"id": "c", "label": "Expiry hint"}]}
PARTS_CARD = {"id": "qp", "kind": "question", "task_id": "t1", "since": iso(1), "question": PARTS[0]["question"], "options": PARTS[0]["options"],
              "multi": False, "free_text": True, "questions": PARTS, "answer_here": False}
# Several at once, one of them taking several answers: squares there, circles in the others (2026-12-10).
MIXED_CARD = dict(PARTS_CARD, id="qx", questions=PARTS + [{"question": "这次要顺带改哪几处？", "header": "顺带", "multi": True,  # zh-ok: asserted by Swift tests
                                                           "options": MULTI["options"]}])
PLAN = dict(mplan(), task_id="t1", text="Goal: the computer shows a QR code, **the phone scans it and connects**, with nothing to type in between.\n\n## How\n1. The computer generates a one-time pairing code, valid for 5 minutes, shown as a QR code.\n2. After scanning, the phone and computer exchange keys and both show the same 6-digit check number.\n3. Once you click \"Allow\" on the computer, this phone is added to the account's device list.\n\n## Files to change\n| File | Change |\n|---|---|\n| `src/pairing/qr.ts` | New, generates the pairing code |\n| `src/pairing/verify.ts` | Check number goes from 4 to 6 digits |\n\n## How to test\n- One test each for successful pairing, expired code and repeated scan\n- Run `npx vitest run src/pairing`")


def decide(card, **kw):
    """That card as the last one of t1's conversation."""
    return lambda: page(card=dict(copy.deepcopy(card), task_id="t1"), **kw)


T1 = OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"]


def rest(window):
    return lambda: page(detail=talk(stopped_at=iso(3)) if window == "stopped" else None, window=window, busy=False)


def waits(iw):
    return lambda: page(waiting_in_window=True, in_window=iw, busy=True, checklist=checklist(SIX_STEPS[:4], 2))


def from_window():
    s = home()
    s["mini"]["cards"] = s["mini"]["cards"][1:]
    s["mini"]["tasks"][0].update(waiting_in_window=True, in_window=IW_CAN, busy=True)
    return s


def today(**first):
    from scenarios_b8 import today as t
    s = copy.deepcopy(t())
    b = s["main"]["batch"]
    b["suggestions"][1].update(action_kind="look_only", task_id="t14")
    b["suggestions"][0].update(first)
    s["mini"]["tasks"] = tasks()
    return s


def mini(*cards, put_off=True):
    s = daily(base(list(cards) + merges() + ([dict(q3(60 * 9), id="ql", task_id="t14", later=True)] if put_off else []), tasks()))
    s["badge"] = 3
    return s


MAIN = {
    # Everything there can be on the home page, the latest open; a run card open; nobody to answer, only work.
    "f1204-home": (home, OPEN, [(552, 1500)]),
    "f1204-home-run": (lambda: home(run("r0", "t1", 1)), OPEN, [(552, 900)]),
    "f1204-home-unknown": (lambda: home(dict(unknown(), task_id="t1", since=iso(1))), OPEN, [(552, 900)]),
    "f1204-home-closing": (lambda: home(closing()), OPEN, [(552, 900)]),
    "f1204-home-picked": (home, OPEN + ["-CouchShipPick", "task:t5", "-CouchShipPickOnly"], [(552, 1500)]),
    # Question 1: a task's card that is picked is a light grey.
    "f1204-home-lit": (lambda: home(put_off=False), OPEN + ["-CouchShipPick", "task:t10", "-CouchShipPickOnly"], [(552, 1500)]),
    "f1204-home-work": (lambda: home(put_off=False), OPEN, [(552, 1500)]),
    "f1204-home-later": (home, OPEN + ["-CouchShipLater"], [(552, 1500)]),
    "f1204-home-usage": (home, OPEN + ["-CouchShipUsageOver"], [(552, 600)]),
    "f1204-home-window": (lambda: daily(mbase(merges(), tasks=tasks())), OPEN, [(552, 900)]),
    "f1204-home-from-window": (lambda: from_window(), OPEN, [(552, 900)]),
    "f1204-home-search": (home, OPEN + ["-CouchShipSearch", "shop"], [(552, 900)]),
    # "Tasks".
    "f1204-tasks": (home, OPEN + ["-CouchShipPage", "tasks"], [(552, 1500)]),
    "f1204-tasks-project": (home, OPEN + ["-CouchShipPage", "tasks", "-CouchShipTasksView", "project:261012-couchship"], [(552, 900)]),
    # A task's conversation.
    "f1204-talk": (page, T1, TALK + [(552, 1900)]),
    "f1204-talk-work": (at_work, T1, TALK),
    "f1204-talk-stopped": (rest("stopped"), T1, TALK),
    "f1204-talk-closed": (rest("closed"), T1, TALK),
    "f1204-talk-run": (decide(run()), T1, TALK),
    "f1204-talk-unknown": (decide(unknown()), T1, TALK),
    "f1204-talk-edit": (decide(EDIT), T1, TALK),
    "f1204-talk-long-edit": (decide(long_edit()), T1, TALK),
    "f1204-talk-web": (decide(WEB), T1, TALK),
    "f1204-talk-tool": (decide(TOOL), T1, TALK),
    "f1204-talk-question": (decide(question()), T1, TALK),
    "f1204-talk-two": (decide(TWO), T1, TALK),
    "f1204-talk-multi": (decide(MULTI), T1, TALK),
    "f1204-talk-parts": (decide(PARTS_CARD), T1, TALK + [(552, 1500)]),
    "f1204-talk-mixed": (decide(MIXED_CARD), T1, TALK + [(552, 1900)]),
    "f1204-talk-plan": (decide(PLAN), T1, TALK + [(552, 1500)]),
    "f1204-talk-closing": (decide(closing()), T1, TALK),
    "f1204-talk-own": (decide(question()), T1 + ["-CouchShipOwnWords"], TALK),
    "f1204-talk-merge": (decide(merge_card(), stage="committed", committed_at=iso(25)), T1, TALK),
    "f1204-talk-release": (decide(release_card(), stage="merged", merged_at=iso(25), release_check=True), T1, TALK),
    "f1204-talk-window": (waits(IW_ASK), T1, TALK),
    "f1204-talk-window-known": (waits(IW_KNOWN), T1, TALK),
    "f1204-talk-window-can": (waits(IW_CAN), T1, TALK),
    "f1204-talk-sending": (decide(run(sending="sending", answer="allow")), T1, TALK),
    "f1204-talk-unsent": (decide(question(sending="unsent", answer="o2")), T1, TALK),
    # "Today", the first open; one Claude can't help with; one about a task there is.
    "f1204-today": (today, OPEN + ["-CouchShipPage", "today"], [(552, 1500)]),
    "f1204-today-cannot": (lambda: today(action_kind="cannot_help"), OPEN + ["-CouchShipPage", "today"], [(552, 900)]),
    "f1204-today-task": (today, OPEN + ["-CouchShipPage", "today", "-CouchShipPick", "s2"], [(552, 900)]),
    "f1204-today-closed": (today, OPEN + ["-CouchShipPage", "today", "-CouchShipPick", "none"], [(552, 900)]),
}

TALL = ["-CouchShipTall"]
MINI = {
    "f1204-mini": (lambda: mini(question(), run(), mplan(50)), MINI_OPEN + TALL, []),
    "f1204-mini-run": (lambda: mini(run("r0", "t1", 1), question(ago=9)), MINI_OPEN, []),
    "f1204-mini-unknown": (lambda: mini(dict(unknown(), task_id="t1", since=iso(1))), MINI_OPEN, []),
    "f1204-mini-window": (lambda: mini(put_off=False), MINI_OPEN, []),
    "f1204-mini-suggestion": (lambda: mini(put_off=False), MINI_OPEN + TALL + ["-CouchShipMiniOpen", "suggestion,stuck,running"], []),
    "f1204-mini-plan": (lambda: mini(dict(PLAN, since=iso(1))), MINI_OPEN + ["-CouchShipMiniPage", "plan"], []),
    "f1204-mini-long": (lambda: mini(dict(long_edit(1), task_id="t1")), MINI_OPEN + ["-CouchShipMiniPage", "card"], []),
    "f1204-mini-parts": (lambda: mini(dict(PARTS_CARD, since=iso(1))), MINI_OPEN + ["-CouchShipMiniPage", "card"], []),
    "f1204-mini-work": (lambda: daily(base(merges(), [t for t in tasks() if "in_window" not in t])), MINI_OPEN + TALL, []),
}
