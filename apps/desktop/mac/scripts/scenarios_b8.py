"""Screenshots: "Today", "Auto-allow" and "Activity log"."""
from scenarios import iso, task, mbase, NOW
import time

DAY = time.strftime("%Y-%m-%d", time.localtime(NOW))
YDAY = time.strftime("%Y-%m-%d", time.localtime(NOW - 86400))

TASKS = [task(1, "中转断线重发", "couchship", branch="relay-retry"), task(2, "首页加载变慢排查", "shop-web", busy=False, branch="perf-home")]  # zh-ok: asserted by Swift tests
# The projects this computer has (a suggestion names its project only when it is here).
MPROJECTS = [{"id": "p_pp", "name": "couchship", "path": "~/code/couchship", "git": True, "exists": True},
             {"id": "p_shop", "name": "shop-web", "path": "~/code/shop-web", "git": True, "exists": True}]


def with_projects(st):
    st["mini"]["projects"] = MPROJECTS
    return st

BATCH = {"batch_id": "b1", "day": DAY, "status": "ok", "revision": 3,
         "source": {"generated_at": iso(200), "windows_read": 9, "windows_empty": 2, "verified": "partial"},
         "suggestions": [
             {"item_id": "s1", "stable_key": "k1", "rank": 1, "title": "Check whether support replies to DMs correctly after the social media campaign went out",
              "why": "You ran the top-up campaign yesterday and support switched to a new reply style; nobody has checked how it works",
              "detail": "Read the first few support replies: are they appropriate, and did they invent deadlines or quotas? If something is off, fix the reply style; nothing needs changing right now.",
              "basis": [{"text": "Yesterday morning you posted the social media image with the version A text", "verified": False}, {"text": "The new DM reply style is already in the support guidelines", "verified": False}],
              "action_kind": "look_only", "requires_human": False, "project_key": "p_shop", "cost_note": "Free"},
             {"item_id": "s2", "stable_key": "k2", "rank": 2, "title": "给断线重发补一次丢包的测试",  # zh-ok: asserted by Swift tests
              "why": "你昨天问过「丢包的情况还没测吧」，到现在确实还没测",  # zh-ok: asserted by Swift tests
              "detail": "Use the existing tests: simulate 30% message loss, run for two minutes, and see how many were lost and whether they were resent. Only runs tests, changes no files.",
              "basis": [{"text": "The tests are already written and in the project", "verified": True}, {"text": "Packet loss has not been tested yet", "verified": False}],
              "action_kind": "can_run", "requires_human": False, "project_key": "p_pp", "cost_note": "Free, a few minutes"},
             {"item_id": "s3", "stable_key": "k3", "rank": 3, "title": "Update the resend section of the user guide to the new behaviour",
              "why": "Resend behaviour changed the day before yesterday; the guide still describes the old one",
              "basis": [{"text": "The guide still says a fixed 1-second resend", "verified": True}], "action_kind": "can_run", "requires_human": False, "project_key": "p_pp"},
             {"item_id": "s4", "stable_key": "k4", "rank": 4, "title": "Send in-app messages to the 6 customers whose points were refunded",
              "why": "It was decided on Nov 2 to notify them; not sent yet",
              "basis": [{"text": "On Nov 2 you said to notify these 6", "verified": False}], "action_kind": "cannot_help", "requires_human": True}],
         "revisit": [{"item_id": "r1", "stable_key": "k9", "due_day": DAY, "title": "Check the first-week funnel data for the \"serial drama\" feature", "note": "Launched Oct 30; the plan was to wait a week or two and then look", "project_key": "p_shop"}],
         "skipped_notes": ["480P video hint: the window is still moving, skip it for now"]}

WEEK0 = time.strftime("%Y-%m-%d", time.localtime(NOW - 6 * 86400))
INSTALL = time.strftime("%Y-%m-%d", time.localtime(NOW - 15 * 86400))
DETAIL_FROM = time.strftime("%Y-%m-%d", time.localtime(NOW - 12 * 86400))


def _at(day, hm):
    """An ISO time at a local hour on a `YYYY-MM-DD` day; today's never later than now."""
    h, m = hm
    t = time.mktime(time.strptime(f"{day} {h:02d}:{m:02d}", "%Y-%m-%d %H:%M"))
    if day == DAY:
        t = min(t, NOW - 600)
    return iso(at=t)


def _day(n):
    return time.strftime("%Y-%m-%d", time.localtime(NOW - n * 86400))


T1 = ("t1", "中转断线重发", "couchship")  # zh-ok: asserted by Swift tests
T8 = ("t8", "Login page copy", "couchship")
T9 = ("t9", "Home images show small first", "shop-web")
T5 = ("t5", "Split logs by day", "ops-tools")
T6 = ("t6", "Add invoice numbers to the exported statement", "shop-web")
T7 = ("t7", "Fill in missing languages", "couchship")
T3 = ("t3", "扫码配对", "couchship")  # zh-ok: asserted by Swift tests
T2 = ("t2", "首页加载变慢排查", "shop-web")  # zh-ok: asserted by Swift tests
AUTO_CMDS = ["npm test -- relay/retry.test.ts", "git diff --stat", "pnpm build", "pnpm lint", "cargo test -p relay", "git status",
             "pnpm test:reconnect -- --loss 30", "ls src/pairing"]


def _w(task, day, done=None, merges=(), releases=(), files=0, added=0, removed=0, commands=0, claude=0, auto=0, phone=(), tokens=0, usd=0.0):
    """One task's work on one day: what each number of "What you did" counts of it (times as (h, m))."""
    return {"task": task, "day": day, "done": done, "merges": list(merges), "releases": list(releases), "files": files,
            "added": added, "removed": removed, "commands": commands, "claude": claude, "auto": auto, "phone": list(phone),
            "tokens": tokens, "usd": usd}


def _work():
    """What was done, day by day: yesterday is the last day worked; the stats of every stretch are
    added up from these, so each number and its list agree."""
    y = YDAY
    return [
        # Yesterday ("last day worked").
        _w(T1, y, done=(17, 40), merges=[(17, 40)], files=9, added=612, removed=140, commands=96, claude=142, auto=4,
           phone=[((10, 12), "allow")], tokens=61_200_000, usd=151.4),
        _w(T9, y, done=(15, 5), merges=[(15, 5)], releases=[(16, 30)], files=6, added=288, removed=95, commands=41, claude=61, auto=2,
           phone=[((14, 50), "merge")], tokens=30_400_000, usd=79.2),
        _w(T8, y, merges=[(11, 20)], files=2, added=18, removed=22, commands=9, claude=12, auto=1,
           phone=[((11, 3), "改成「用邮箱收验证码」")], tokens=5_300_000, usd=12.5),  # zh-ok: asserted by Swift tests
        # Today, and the days before yesterday in the 7.
        _w(T5, DAY, files=3, added=120, removed=8, commands=22, claude=35, auto=3, tokens=4_100_000, usd=6.3),
        _w(T7, _day(2), done=(18, 10), merges=[(18, 10)], files=14, added=702, removed=310, commands=63, claude=118, auto=12,
           phone=[((9, 30), "allow"), ((13, 2), "deny")], tokens=88_000_000, usd=201.75),
        _w(T6, _day(3), done=(12, 0), merges=[(12, 0)], releases=[(12, 40)], files=5, added=230, removed=41, commands=37, claude=76, auto=6,
           phone=[((16, 20), "release")], tokens=40_500_000, usd=97.1),
        _w(T3, _day(5), done=(20, 15), merges=[(20, 15)], files=7, added=344, removed=120, commands=58, claude=95, auto=9,
           phone=[((19, 45), "allow")], tokens=52_000_000, usd=118.4),
        # Older (since install); before DETAIL_FROM only the numbers are kept.
        _w(T2, _day(9), done=(10, 30), merges=[(10, 30)], files=4, added=96, removed=210, commands=44, claude=83, auto=55,
           tokens=36_000_000, usd=80.2),
        _w(T1, _day(11), merges=[(17, 0)], releases=[(17, 30)], files=11, added=980, removed=150, commands=120, claude=210, auto=60,
           phone=[((15, 0), "allow")], tokens=120_000_000, usd=260.0),
        _w(T9, _day(14), done=(9, 50), merges=[(9, 50)], files=8, added=410, removed=77, commands=70, claude=130, auto=40,
           tokens=70_000_000, usd=150.0),
    ]


NEW_FIELDS = ("done", "files", "lines_added", "lines_removed", "commands", "claude_min", "auto", "phone")


def _period(frm, to, work, detail_from=None, counting_since=None):
    """A stretch's stats and lists, added up from `work` (contract A): each list newest first, at most
    100, the rest in `more`; with `counting_since`, the new counts only from that day (contract E)."""
    ws = [w for w in work if frm <= w["day"] <= to]
    new_ok = lambda w: counting_since is None or w["day"] >= counting_since
    listed = lambda w: detail_from is None or w["day"] >= detail_from
    ref = lambda t: {"task_ref": t[0], "name": t[1], "project": t[2]}

    def events(key, new):
        out = []
        for w in ws:
            if new and not new_ok(w):
                continue
            v = w[key]
            for x in ([v] if key == "done" and v else [] if key == "done" else v):
                out.append((w, x))
        return out

    done, merges, releases = events("done", True), events("merges", False), events("releases", False)
    phone = events("phone", True)
    auto = []
    for w in ws:
        if new_ok(w):
            for i in range(w["auto"]):
                auto.append((w, (9 + (i * 7) % 11, (i * 13) % 60), AUTO_CMDS[i % len(AUTO_CMDS)]))

    def per_task(keys, new):
        agg = {}
        for w in ws:
            if (new and not new_ok(w)) or not listed(w):
                continue
            a = agg.setdefault(w["task"][0], {**ref(w["task"]), **{k: 0 for k in keys}, "_day": w["day"]})
            for k in keys:
                a[k] += w[k]
            a["_day"] = max(a["_day"], w["day"])
        rows = sorted(agg.values(), key=lambda a: a["_day"], reverse=True)
        for a in rows:
            a.pop("_day")
        return rows

    def timed(evs, text=False):
        rows = []
        for e in evs:
            w = e[0]
            if not listed(w):
                continue
            hm = e[1][0] if text and isinstance(e[1], tuple) and isinstance(e[1][0], tuple) else e[1]
            r = {**ref(w["task"]), "at": _at(w["day"], hm)}
            if text:
                r["text"] = e[1][1] if len(e) == 2 else e[2]
            rows.append(r)
        return sorted(rows, key=lambda r: r["at"], reverse=True)

    lists = {
        "done": timed(done), "merges": timed(merges), "releases": timed(releases),
        "files": [{**{k: a[k] for k in ("task_ref", "name", "project")}, "files": a["files"], "added": a["added"], "removed": a["removed"]}
                  for a in per_task(("files", "added", "removed"), True) if a["files"]],
        "commands": [{**{k: a[k] for k in ("task_ref", "name", "project")}, "n": a["commands"]} for a in per_task(("commands",), True) if a["commands"]],
        "claude": [{**{k: a[k] for k in ("task_ref", "name", "project")}, "min": a["claude"]} for a in per_task(("claude",), True) if a["claude"]],
        "auto": timed([(w, hm, c) for w, hm, c in auto], text=True),
        "phone": timed(phone, text=True),
        "usage": [{**{k: a[k] for k in ("task_ref", "name", "project")}, "tokens": a["tokens"], "usd": round(a["usd"], 2)}
                  for a in per_task(("tokens", "usd"), False)],
    }
    more = {}
    for k, v in lists.items():
        if len(v) > 100:
            more[k] = len(v) - 100
            lists[k] = v[:100]
    if more:
        lists["more"] = more
    new = [w for w in ws if new_ok(w)]
    stats = {"done": len(done), "merges": len(merges), "releases": len(releases),
             "files": sum(w["files"] for w in new), "lines_added": sum(w["added"] for w in new),
             "lines_removed": sum(w["removed"] for w in new), "commands": sum(w["commands"] for w in new),
             "claude_min": sum(w["claude"] for w in new), "auto": len(auto), "phone": len(phone),
             "tokens": sum(w["tokens"] for w in ws), "usd": round(sum(w["usd"] for w in ws), 2)}
    p = {"from": frm, "to": to, "stats": stats, "lists": lists}
    if detail_from:
        p["detail_from"] = detail_from
    if counting_since and frm < counting_since:
        p["counting_since"] = counting_since
    return p


def recap(counting_since=None, day=True):
    """"What you did" with its three stretches. `counting_since`: the day the new
    counts started; "last day worked" before it shows a dash for them. `day=False`: nothing
    in the 6 days before today, so no "last day worked" (the 7 days are today's work only)."""
    work = _work()
    if not day:
        work = [w for w in work if not (WEEK0 <= w["day"] < DAY)]
    ps = {"week": _period(WEEK0, DAY, work, counting_since=counting_since),
          "all": _period(INSTALL, DAY, work, detail_from=DETAIL_FROM, counting_since=counting_since)}
    if day:
        ps["day"] = _period(YDAY, YDAY, work, counting_since=counting_since)
    return {"day": YDAY if day else None, "gap_days": [], "periods": ps}


RECAP = recap()


def today():
    return with_projects(mbase([], tasks=TASKS, main={"page": "today", "batch": BATCH, "recap": RECAP}))


def today_off():
    return mbase([], tasks=TASKS, main={"page": "today", "batch": None, "recap": RECAP})


def daily(on=True, running=False, records=True, time_="07:30"):
    return {"on": on, "time": time_, "records": records, "running": running, "today": DAY}


# The card before today's batch goes by the setting.
def today_running():
    return mbase([], tasks=TASKS, main={"page": "today", "daily": daily(running=True), "batch": None, "recap": RECAP})


def today_later():
    return mbase([], tasks=TASKS, main={"page": "today", "daily": daily(time_="23:59"), "batch": None, "recap": RECAP})


def today_needs_records():
    return mbase([], tasks=TASKS, main={"page": "today", "daily": daily(on=False, records=False), "batch": None, "recap": None})


def today_failed():
    b = {"batch_id": "bf", "day": DAY, "status": "skipped", "notice": "failed", "revision": 0,
         "source": {"generated_at": iso(5), "windows_read": 0, "windows_empty": 0}, "suggestions": [], "revisit": []}
    return mbase([], tasks=TASKS, main={"page": "today", "daily": daily(), "batch": b, "recap": RECAP})


AUTO = {"enabled": True, "today": {"allowed": 11, "denied": 1},
        # the core reads each command into plain words, the same `explain` as a card's.
        "items": [{"id": "a_4", "at": iso(3), "verdict": "allow", "task_id": "t1", "task_name": "中转断线重发", "project": "couchship", "rule_id": "base.checks", "rule_label": "The project's own tests and checks", "command": "npm test -- relay/backoff.test.ts", "locked": False,  # zh-ok: asserted by Swift tests
                   "explain": {"impact": "read", "steps": [{"k": "test"}]}},
                  {"id": "a_3", "at": iso(5), "verdict": "allow", "task_id": "t1", "task_name": "中转断线重发", "project": "couchship", "rule_id": "base.checks", "rule_label": "The project's own tests and checks", "command": "npm test -- relay/retry.test.ts --runInBand", "locked": False,  # zh-ok: asserted by Swift tests
                   "explain": {"impact": "read", "steps": [{"k": "test"}]}},
                  {"id": "a_2", "at": iso(30), "verdict": "deny", "task_id": "t2", "task_name": "首页加载变慢排查", "project": "shop-web", "rule_id": "r_2", "rule_label": "git push", "command": "git push --force origin perf-home", "locked": False,  # zh-ok: asserted by Swift tests
                   "explain": {"impact": "remote", "steps": [{"k": "git.pushForce"}]}},
                  {"id": "a_1", "at": iso(50), "verdict": "allow", "task_id": "t1", "task_name": "中转断线重发", "project": "couchship", "rule_id": "r_1", "rule_label": "node scripts/chaos.mjs", "command": "node scripts/chaos.mjs --drop 0.3 --duration 120", "locked": False,  # zh-ok: asserted by Swift tests
                   "explain": {"impact": "local", "steps": [{"k": "script", "x": "scripts/chaos.mjs"}]}},
                  # yesterday: the records go by day
                  {"id": "a_0", "at": iso(60 * 26), "verdict": "allow", "task_id": "t2", "task_name": "首页加载变慢排查", "project": "shop-web", "rule_id": "base.git_read", "rule_label": "Looking at version history", "command": "git log --oneline -20", "locked": False,  # zh-ok: asserted by Swift tests
                   "explain": {"impact": "read", "steps": [{"k": "git.log"}]}}],
        "rules": [{"id": "r_1", "project_id": "p_pp", "kind": "allow", "pattern": "node scripts/chaos.mjs", "explain": {"impact": "local", "steps": [{"k": "script", "x": "scripts/chaos.mjs"}]}},
                  {"id": "r_2", "project_id": "p_pp", "kind": "allow", "pattern": "npm run build", "explain": {"impact": "local", "steps": [{"k": "build"}]}},
                  {"id": "r_3", "project_id": "p_pp", "kind": "deny", "pattern": "npm publish", "explain": {"impact": "remote", "steps": [{"k": "publish"}]}}]}
BASE = [{"id": "base." + b, "kind": "ask"} for b in ["release", "push", "network", "cloud", "external", "delete_file", "reset_hard", "clean",
                                                       "sensitive", "write_outside", "write_git", "permissions", "settings"]]
PROJECTS = [{"id": "p_pp", "name": "couchship"}, {"id": "p_shop", "name": "shop-web"}, {"id": "p_notes", "name": "notes"}]
RECENT = [{"project_id": "p_pp", "command": "npm test -- relay", "pattern": "npm test", "explain": {"impact": "read", "steps": [{"k": "test"}]}},
          {"project_id": "p_pp", "command": "python3 tools/bench.py --runs 20 --warmup 3 --profile relay-retry --out /tmp/bench-report-relay-retry-2026-11-17.json --verbose", "pattern": "python3 tools/bench.py"}, {"project_id": "p_pp", "command": "npx tsc --noEmit", "pattern": "npx tsc"},
          {"project_id": "p_pp", "command": "git diff --stat", "pattern": "git diff"}]


def auto():
    return mbase([], tasks=TASKS, main={"page": "auto", "auto": AUTO, "projects": PROJECTS, "baseline": BASE, "recent": RECENT})


LOG = [{"at": iso(8), "kind": "say", "device": "d_p1", "task_id": "t1", "task_name": "中转断线重发", "text": "When done, also update the resend notes in the README"},  # zh-ok: asserted by Swift tests
       {"at": iso(20), "kind": "say", "device": "d_p2", "task_id": "t1", "task_name": "中转断线重发", "text": "The packet loss run only needs 2 minutes; tell me how many were lost when it is done"},  # zh-ok: asserted by Swift tests
       {"at": iso(30), "kind": "answer", "device": "pc", "task_id": "t1", "task_name": "中转断线重发", "text": "allow", "about": "Simulate 30% packet loss and run the disconnect test for two minutes"},  # zh-ok: asserted by Swift tests
       {"at": iso(60), "kind": "answer", "device": "d_p1", "task_id": "t2", "task_name": "首页加载变慢排查", "text": "approve"},  # zh-ok: asserted by Swift tests
       {"at": iso(90), "kind": "new", "device": "d_p2", "text": "Change login to email codes"},
       {"at": iso(140), "kind": "tier", "device": "pc", "task_id": "t2", "task_name": "首页加载变慢排查", "text": "auto", "from": "ask"}]  # zh-ok: asserted by Swift tests


def log():
    s = mbase([], tasks=TASKS, main={"page": "log", "items": LOG})
    s["setup"] = {"devices": [{"id": "d_p1", "kind": "phone", "label": "iPhone 15 Pro", "status": "active"}, {"id": "d_p2", "kind": "phone", "label": "小王的 iPhone", "status": "active"}]}  # zh-ok: asserted by Swift tests
    return s


def log_empty():
    return mbase([], tasks=TASKS, main={"page": "log", "items": []})


# One suggestion handled (its line, "Undo", the reasons), "Do later"
# under "Time to look back", the source line saying how much feedback it used.
def today_feedback():
    import copy
    b = copy.deepcopy(BATCH)
    if b.get("suggestions"):
        b["suggestions"][0]["taken"] = "ignore"
    b.setdefault("source", {})["feedback_count"] = 23
    later = [{"stable_key": "k-later-1", "title": "Top up AutoDL and Volcano Engine", "why": "Support flagged it in the report group the day before yesterday: both balances are below your alert threshold",
              "action_kind": "cannot_help", "later_since": DAY},
             {"stable_key": "k-later-2", "title": "Change a character's gender on the website and generate an image to see whether the fix works", "why": "Fixed early this morning; nobody has actually tried it online yet",
              "action_kind": "can_run", "later_since": DAY}]
    s = with_projects(mbase([], tasks=TASKS, main={"page": "today", "batch": b, "recap": RECAP, "later": later}))
    s["settings"]["habits"] = [{"id": "h1", "text": "You usually handle top-ups together on the 1st of each month, no reminder needed", "since": DAY},
                               {"id": "h2", "text": "You prefer to check review results yourself in the console", "since": DAY}]
    return s


MAIN = {
    "today-feedback": (today_feedback, ["-CouchShipOpenMain", "-CouchShipPage", "today"], []),
    "today": (today, ["-CouchShipOpenMain", "-CouchShipPage", "today"], [(940, 600)]),
    "today-off": (today_off, ["-CouchShipOpenMain", "-CouchShipPage", "today"], []),
    "today-running": (today_running, ["-CouchShipOpenMain", "-CouchShipPage", "today"], []),
    "today-later": (today_later, ["-CouchShipOpenMain", "-CouchShipPage", "today"], []),
    "today-needs-records": (today_needs_records, ["-CouchShipOpenMain", "-CouchShipPage", "today"], []),
    "today-failed": (today_failed, ["-CouchShipOpenMain", "-CouchShipPage", "today"], []),
    "auto": (auto, ["-CouchShipOpenMain", "-CouchShipPage", "auto"], [(940, 600)]),
    "auto-rules": (auto, ["-CouchShipOpenMain", "-CouchShipPage", "auto", "-CouchShipAutoView", "p_pp"], []),
    "auto-add": (auto, ["-CouchShipOpenMain", "-CouchShipPage", "auto", "-CouchShipAutoView", "p_pp", "-CouchShipAutoAdd"], []),
    "log": (log, ["-CouchShipOpenMain", "-CouchShipPage", "log"], [(940, 600)]),
    "log-empty": (log_empty, ["-CouchShipOpenMain", "-CouchShipPage", "log"], []),
}


# The mini window's "N suggestions today" opened in place: today's data comes with
# the main window's "Today" page.
def mini_suggestions():
    from scenarios import in_window_card
    st = in_window_card()
    st["main"] = {"page": "today", "batch": BATCH, "recap": RECAP}
    return st


MINI = {"open-suggestions": (mini_suggestions, ["-CouchShipOpenMini", "-CouchShipMiniOpen", "suggestions", "-CouchShipTall"], [])}
