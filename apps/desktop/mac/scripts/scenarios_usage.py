"""Usage page screenshots: states shaped like the core's `main` for the usage page
(schema 2 + `hours` / `hour_now` / `periods`)."""
import time
import scenarios as sc

NOW = sc.NOW


def day_str(days_ago):
    return time.strftime("%Y-%m-%d", time.localtime(NOW - days_ago * 86400))


def tok(total):
    # roughly the usual mix: mostly cache reads
    return {"in": int(total * .006), "out": int(total * .017), "cr": int(total * .92), "cw": int(total * .057)}


TASKS = [("t1", "中转断线重发", "couchship", "relay-retry", 14.39, 19.8e6, ["Opus 5.5", "Haiku 5.5"], 3),  # zh-ok: asserted by Swift tests
         ("t2", "官网首页文案", "site", "home-copy", 9.35, 12.1e6, ["Opus 5.5"], 0),  # zh-ok: asserted by Swift tests
         ("t3", "扫码配对的实现方案", "couchship", "pairing-qr", 7.80, 10.6e6, ["Sonnet 5.5"], 0),  # zh-ok: asserted by Swift tests
         ("t4", "Release notes", "site", "release-notes", 3.85, 4.9e6, ["Opus 5.5"], 0),
         ("t5", "Competitor research", "research", "compare", 3.62, 4.8e6, ["Sonnet 5.5"], 1),
         ("t6", "Change login method on the account page", "couchship", "login-v2", 2.71, 3.4e6, ["Opus 5.5"], 0),
         ("t7", "Tidy the API docs", "research", "api-docs", 2.10, 2.9e6, ["Sonnet 5.5"], 0),
         ("t8", "Test screenshots", "couchship", "shots", 1.51, 2.0e6, ["Haiku 5.5"], 0),
         ("t9", "Tidy notes", "research", "notes", 1.05, 0.8e6, ["Sonnet 5.5", "Haiku 5.5"], 0)]

PRICES = [{"model": "claude-opus-5-5", "label": "Opus 5.5", "in": 4, "out": 20, "cr": 0.2, "cw": 8},
          {"model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "in": 2, "out": 10, "cr": 0.1, "cw": 4},
          {"model": "claude-haiku-5-5", "label": "Haiku 5.5", "in": 0.1, "out": 0.5, "cr": 0.01, "cw": 0.2}]


def report(rng, days_usd, task_scale=1.0, task_id=None, hours=None, since_days=15, has_data=True):
    total_usd = sum(days_usd)
    t = sum(days_usd) / 0.76 * 1e6
    tasks = [{"task_id": i, "name": n, "project": p, "branch": b, "tok": tok(k * task_scale), "usd": round(u * task_scale, 2),
              "models": m, "subagents": s} for i, n, p, b, u, k, m, s in TASKS]
    days = []
    for i, u in enumerate(days_usd):
        ago = len(days_usd) - 1 - i
        days.append({"day": day_str(ago), "tok": tok(u / 0.76 * 1e6), "usd": round(u * .993, 2), "official_usd": u if u else None,
                     "requests": int(u * 40)})
    r = {"type": "usage", "schema": 2, "range": rng, "task_id": task_id, "since_install": day_str(since_days), "has_data": has_data,
         "prices_version": "2026-11-12", "quota": {"h5": {"pct_left": 62, "reset_at": sc.iso(at=sc.today_at(20, 56))},
                                                   "d7": {"pct_left": 80, "reset_at": sc.iso(at=sc.next_weekday(5))}},
         "total": {"tok": tok(t), "usd": round(total_usd * .993, 2),
                   "usd_by_kind": {"in": round(total_usd * .024, 2), "out": round(total_usd * .335, 2), "cr": round(total_usd * .196, 2), "cw": round(total_usd * .438, 2)},
                   "usd_no_cache": round(total_usd * 4.5, 2), "requests": int(total_usd * 40), "subagents": 3},
         "official_usd": total_usd if total_usd else None, "days": days,
         "by_model": [{"model": "claude-opus-5-5", "label": "Opus 5.5", "priced": True, "tok": tok(t * .7), "usd": round(total_usd * .81, 2), "main": True, "subagents": 0},
                      {"model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "priced": True, "tok": tok(t * .25), "usd": round(total_usd * .18, 2), "main": True, "subagents": 1},
                      {"model": "claude-haiku-5-5", "label": "Haiku 5.5", "priced": True, "tok": tok(t * .05), "usd": round(total_usd * .004, 3), "main": False, "subagents": 3}],
         "by_project": [{"project": "couchship", "tok": tok(t * .55), "usd": round(total_usd * .56, 2)},
                        {"project": "site", "tok": tok(t * .3), "usd": round(total_usd * .29, 2)},
                        {"project": "research", "tok": tok(t * .15), "usd": round(total_usd * .15, 2)}],
         "by_task": tasks if total_usd else [], "prices": PRICES, "cost_currency": "USD"}
    if hours is not None:
        r["hours"] = hours
        r["hour_now"] = time.localtime(NOW).tm_hour
    return r


# Today is the same $8.88 everywhere: the "Today" row, the last bar of 7 and of 30 days, the 24 hours.
TODAY = 8.88
WEEK = [8.20, 5.10, 2.40, 7.90, 6.30, 7.60, TODAY]
MONTH = [0] * 15 + [3.1, 4.2, 6.8, 8.4, 9.1, 7.2, 5.5, 2.4, 1.8, 3.3, 4.6, 3.9, 5.1, 6.2, TODAY]


def hours_today():
    """Today's hours up to now, adding up to TODAY whatever the hour the screenshots are taken."""
    now = time.localtime(NOW).tm_hour
    shape = [0, 0, 0, 0, 0, 0, 0, 0, .2, .5, .8, .6, .3, .9, 1.2, 1.88, .7, .4, .2, .1, 0, 0, 0, 0]
    w = [shape[h] if h <= now else 0 for h in range(24)]
    if sum(w) == 0:
        w = [1 if h <= now else 0 for h in range(24)]
    k = TODAY / sum(w)
    hs = []
    for h in range(24):
        u = w[h] * k
        hs.append({"hour": h, "tok": tok(u / .76 * 1e6), "usd": round(u, 3), "official_usd": None, "requests": int(u * 40)})
    return hs


def period(r):
    """The middle column's row from the same report (one source, so both sides agree)."""
    return {"tok": sum(r["total"]["tok"].values()), "usd": r["official_usd"] if r["official_usd"] is not None else r["total"]["usd"],
            "requests": r["total"]["requests"]}


# The tasks add up to a little less than the total: the rest is "Other".
WEEK_TASKS = .97
MONTH_TASKS = 1.68
FRESH = [0, 0] + WEEK[2:]
FRESH_TASKS = .69


def week_rep():
    return report("week", WEEK, task_scale=WEEK_TASKS)


def month_rep():
    return report("month", MONTH, task_scale=MONTH_TASKS)


def fresh_rep():
    return report("week", FRESH, task_scale=FRESH_TASKS, since_days=4)


def periods():
    return {"day": period(day_rep()), "week": period(week_rep()), "month": period(month_rep())}


def fresh_periods():
    return {"day": period(day_rep()), "week": period(fresh_rep()), "month": period(fresh_rep())}


def page(rng, rep, task_id=None, per=periods):
    def f():
        s = sc.mbase([], tasks=sc.MTASKS)
        s["main"] = {"page": "usage", "range": rng, "task_id": task_id, "usage": rep(), "periods": per()}
        return s
    return f


def day_rep():
    hs = hours_today()
    total = sum(h["usd"] for h in hs)
    r = report("day", [round(total, 2)], task_scale=.19, hours=hs)
    r["days"][0]["usd"] = round(total, 3)
    r["days"][0]["official_usd"] = None
    return r


def task_rep():
    r = report("week", [5.10, 4.20, 2.80, 2.29], task_id="t1")
    r["by_task"] = [r["by_task"][0]]
    r["by_project"] = []
    r["official_usd"] = None
    for d in r["days"]:
        d["official_usd"] = None
    r["by_model"] = [{"model": "claude-opus-5-5", "label": "Opus 5.5", "priced": True, "tok": tok(18.4e6), "usd": 14.32, "main": True, "subagents": 0},
                     {"model": "claude-haiku-5-5", "label": "Haiku 5.5", "priced": True, "tok": tok(1.4e6), "usd": 0.07, "main": False, "subagents": 3}]
    return r


# Heavy use (hundreds of dollars a day, project names that start with a date): what was cut over the bars and broken in two lines
# in the columns of money only showed with amounts like these.
BIG = [188.52, 191.30, 405.18, 486.71, 1365.40, 674.52, 658.22]


def big_rep():
    r = report("week", BIG, task_scale=64)
    for p in r["by_project"]:
        p["project"] = "251120-" + p["project"]
    return r


def big_periods():
    return {"day": period(report("day", [BIG[-1]], task_scale=12)), "week": period(big_rep()), "month": period(big_rep())}


def empty_rep():
    r = report("week", [0] * 7, has_data=False, since_days=0)
    r["quota"] = {"h5": None, "d7": None}
    return r


def empty():
    s = page("week", empty_rep)()
    s["main"]["periods"] = {k: {"tok": 0, "usd": 0, "requests": 0} for k in ["day", "week", "month"]}
    s["mini"]["computer"] = sc.computer(h5=None, d7=None, tokens=0)
    return s


A = ["-CouchShipOpenMain", "-CouchShipPage", "usage"]
MAIN = {
    "usage-week": (page("week", week_rep), A, [(940, 600)]),
    "usage-day": (page("day", day_rep), A + ["-CouchShipUsageRange", "day"], []),
    "usage-month": (page("month", month_rep), A + ["-CouchShipUsageRange", "month"], []),
    "usage-all": (page("week", week_rep), A + ["-CouchShipUsageAll"], []),
    "usage-task": (page("week", task_rep, task_id="t1"), A + ["-CouchShipUsageTask", "t1"], [(940, 600)]),
    "usage-big": (page("week", big_rep, per=big_periods), A, [(552, 1900)]),
    "usage-big-all": (page("week", big_rep, per=big_periods), A + ["-CouchShipUsageAll"], [(552, 900)]),
    "usage-how": (page("week", week_rep), A + ["-CouchShipUsageHow"], []),
    "usage-empty": (empty, A, []),
    # installed 4 days ago (5 days recorded): "Today" / "Last 5 days" only, and the install note
    "usage-fresh": (page("week", fresh_rep, per=fresh_periods), A, []),
}
