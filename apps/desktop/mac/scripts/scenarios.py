"""States for the screenshots (shots.py), shaped as the core sends them
(docs/protocol/samples/ui/state.json). Times are relative to now so "12 minutes" reads right.
"""
import time

NOW = time.time()


def iso(min_ago=0.0, at=None):
    t = at if at is not None else NOW - min_ago * 60
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".000Z"


def today_at(h, m=0):
    lt = time.localtime(NOW)
    return time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, h, m, 0, 0, 0, -1))


def next_weekday(wd):  # 0 = Monday
    lt = time.localtime(NOW)
    days = (wd - lt.tm_wday) % 7 or 7
    return NOW + days * 86400


def checklist(steps, doing, at=1):
    """A window's own checklist: steps before `doing` (counted from 1) done,
    `doing` going, the rest not yet."""
    st = lambda n: "completed" if n < doing else "in_progress" if n == doing else "pending"
    return {"items": [{"id": str(n), "text": x, "status": st(n)} for n, x in enumerate(steps, 1)], "at": iso(at)}


SIX_STEPS = ["Find out how verification code 2.0 integrates and what it depends on", "Backend: code sign-in, sending codes, bot check, closing loopholes, tests", "Website: code sign-in on the login page, no-password hint, copy",
             "App: redo sign-in/sign-up, drop one-tap login, add set-password reminder", "Privacy policy / SDK list / help and review notes", "Run the related tests and type check, then commit"]


def task(i, name, project, busy=True, quiet=1, cmd=None, stuck=None, reopen=False, branch=None, **kw):
    """`stage`, `window`, git fields and so on go through **kw."""
    t = {"id": f"t{i}", "name": name, "project": project, "stage": "doing", "busy": busy, "window": "open",
         "tier": "ask", "last_activity": iso(quiet), "needs_reopen": reopen, "windows": [f"w{i}"],
         "started_at": iso(quiet + 40 + i * 13)}
    if branch:
        t["branch"] = branch
    if cmd:
        t["last_command"] = cmd
    if stuck:
        t["stuck_min"] = stuck
    t.update(kw)
    # Out and not checked yet: its project publishes versions (`release_check`).
    if t["stage"] == "released":
        t.setdefault("release_check", True)
    return t


CMD = "sudo tc qdisc add dev lo root netem loss 30% && pnpm test:reconnect"
LONG = "\n".join(["set -euo pipefail", "export PP_RELAY=ws://127.0.0.1:9001", "docker compose -f relay/docker-compose.yml up -d",
                  "for i in $(seq 1 30); do", "  curl -fsS http://127.0.0.1:9001/health && break", "  sleep 1", "done",
                  "pnpm --filter relay build", "pnpm --filter relay test:reconnect -- --loss 30", "pnpm --filter relay test:soak -- --minutes 5",
                  "docker compose -f relay/docker-compose.yml logs --tail 200 > /tmp/relay.log", "docker compose -f relay/docker-compose.yml down",
                  "grep -c ERROR /tmp/relay.log || true", "echo done"])


def run_card(id_, task_id, title, cmd, ago, **kw):
    c = {"id": id_, "kind": "permission", "task_id": task_id, "since": iso(ago), "choices": ["allow", "deny"],
         "tool": "bash", "command": cmd, "title": title, "answer_here": cmd.count("\n") < 6}
    c.update(kw)
    return c


def merge_card(ago=25):
    return {"id": "m1", "kind": "merge", "task_id": "t2", "since": iso(ago + 1), "choices": ["merge"], "branch": "perf-home",
            "main_branch": "main", "commits": 3, "files": 5, "committed_at": iso(ago), "say": "Merge perf-home into main.",
            "file_names": ["src/home/Feed.tsx", "src/home/useFeed.ts", "src/home/cache.ts", "src/home/Feed.test.tsx", "docs/perf.md"],
            "in_copy": True,
            "subjects": ["Home list shows small images first, then swaps in large ones", "列表只画看得见的那几行", "Add a scrolling test for the home list"],  # zh-ok: asserted by Swift tests
            "last_words": "Home list scrolling no longer stutters: images now load small first and swap to large, and the list only draws visible rows. Tried on a phone: 38 fps up to 60 fps.",
            "answer_here": True}


def plan_card(ago=20):
    return {"id": "p1", "kind": "plan", "task_id": "t3", "since": iso(ago), "choices": ["approve", "reject"],
            "title": "扫码配对的实现方案", "text": "1. …", "answer_here": False}  # zh-ok: asserted by Swift tests


def computer(h5=38, d7=80, tokens=3_200_000, up=True, since_min=0, usd=8.88):
    q = {"h5": {"pct": h5, "reset_at": iso(at=today_at(15))} if h5 is not None else None,
         "d7": {"pct": d7, "reset_at": iso(at=next_weekday(3))} if d7 is not None else None}
    return {"label": "办公室的 MacBook Pro", "quota": q, "today_tokens": tokens, "today_usd": usd,  # zh-ok: asserted by Swift tests
            "relay": {"up": up, "since": 0 if up else int((NOW - since_min * 60) * 1000)}}


def base(cards, tasks, comp=None, daily=3, banners=None, badge=None):
    return {"version": 1, "screen": "mini", "core_version": "0.0.0", "setup": None, "main": None, "ask": None,
            "settings": {"keep_awake": True, "presence_quiet": True, "quota_alert": True},
            "mini": {"cards": cards, "tasks": tasks, "computer": comp or computer(),
                     "daily": {"pending": daily} if daily is not None else None},
            "banners": banners or [], "notify": [],
            "badge": badge if badge is not None else len([c for c in cards if "sending" not in c and c.get("kind") != "merge"])}


TASKS = [task(1, "断线重连", "relay"), task(2, "首页加载变慢排查", "shop-web", busy=False, branch="perf-home"),  # zh-ok: asserted by Swift tests
         task(3, "扫码配对", "couchship", busy=False), task(4, "导入表格", "shop-web", quiet=34, cmd="pnpm build", stuck=34),  # zh-ok: asserted by Swift tests
         task(5, "多语言", "couchship")]  # zh-ok: asserted by Swift tests


def busy():
    cards = [merge_card(), plan_card(), run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12),  # zh-ok: asserted by Swift tests
             run_card("r2", "t5", "跑一遍测试", "pnpm test", 3), run_card("r3", "t5", "装依赖", "pnpm install", 1)]  # zh-ok: asserted by Swift tests
    return base(cards, TASKS)


def quiet():
    return base([], [task(1, "断线重连", "relay")])  # zh-ok: asserted by Swift tests


MERGE_CMD = 'cd "~/code/novel/.claude/worktrees/blog-post-titles-861a48"; git status --short | grep -v \'^??\' | head; git fetch -q upstream && git merge --no-edit upstream/main 2>&1 | tail -3; git diff --name-only --diff-filter=U'


def explain_card():
    """A run-command card in plain words."""
    c = run_card("r9", "t1", "Pull the latest main from the server and merge it into this branch", MERGE_CMD, 20)
    c["choices"] = ["allow", "deny", "explain"]
    c["explain"] = {"impact": "local", "more": 0, "steps": [
        {"k": "cd", "x": "blog-post-titles-861a48"}, {"k": "git.status"}, {"k": "git.fetch"},
        {"k": "git.merge", "x": "upstream/main"}, {"k": "git.conflicts"}]}
    return base([c], TASKS)


CLEAN_CMD = 'cd ~/code/shop/.claude/worktrees/site-link-audit-48d780; rm node_modules apps/mobile/node_modules; rm -f packages/protocol/node_modules; git status --short | grep -v "^ M"; git diff --stat | tail -1'


def explain_delete():
    """A card that is hard to read: no description, deletes packages that come back."""
    c = run_card("r8", "t1", None, CLEAN_CMD, 2)
    del c["title"]
    c["choices"] = ["allow", "deny", "explain"]
    c["explain"] = {"impact": "local", "more": 0, "steps": [
        {"k": "cd", "x": "site-link-audit-48d780"}, {"k": "deleteBuilt", "x": "node_modules"},
        {"k": "git.status"}, {"k": "git.diff"}]}
    return base([c], TASKS)


def offline():
    s = busy()
    s["mini"]["computer"] = computer(up=False, since_min=40)
    s["banners"] = [{"kind": "relay_down", "since": int((NOW - 40 * 60) * 1000)}]
    return s


def first():
    s = base([], TASKS[:1] + [task(6, "a", "p"), task(7, "b", "p")], daily=None)
    return s


def preinstall():
    s = first()
    s["banners"] = [{"kind": "reopen", "count": 3}]
    return s


def longcmd():
    cards = [run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12), run_card("r9", "t5", "Start the relay and run a load test", LONG, 3)]  # zh-ok: asserted by Swift tests
    return base(cards, TASKS[:1] + [task(6, "a", "p"), task(7, "b", "p")])


def sending():
    c = run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12, sending="sending", answer="allow")  # zh-ok: asserted by Swift tests
    return base([c, run_card("r2", "t5", "跑一遍测试", "pnpm test", 3)], TASKS, badge=1)  # zh-ok: asserted by Swift tests


# "Window received it" state: answered here, taken by the window (the UI keeps it a moment).
def delivered():
    c = run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12, sending="delivered", answer="allow")  # zh-ok: asserted by Swift tests
    return base([c, run_card("r2", "t5", "跑一遍测试", "pnpm test", 3)], TASKS, badge=1)  # zh-ok: asserted by Swift tests


def unsent():
    c = run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12, sending="unsent", answer="allow")  # zh-ok: asserted by Swift tests
    return base([c], TASKS, badge=0)


def expired():
    c = run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12, sending="expired")  # zh-ok: asserted by Swift tests
    return base([c, run_card("r2", "t5", "跑一遍测试", "pnpm test", 3)], TASKS, badge=1)  # zh-ok: asserted by Swift tests


def elsewhere():
    a = run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12, sending="phone")  # zh-ok: asserted by Swift tests
    b = dict(plan_card(), sending="pc")
    return base([a, b, run_card("r2", "t5", "跑一遍测试", "pnpm test", 3)], TASKS, badge=1)  # zh-ok: asserted by Swift tests


def quota_low():
    return base([], TASKS[:1], comp=computer(h5=14, d7=62, tokens=8_200_000))


def quota_out():
    return base([], TASKS[:1], comp=computer(h5=0, d7=55, tokens=9_600_000))


def quota_none():
    return base([], TASKS[:1], comp=computer(h5=None, d7=None, tokens=0))


def question():
    q = {"id": "q1", "kind": "question", "task_id": "t4", "since": iso(6), "question": "导入时遇到重复的 SKU，怎么处理？",  # zh-ok: asserted by Swift tests
         "options": [{"id": "a", "label": "跳过重复的", "description": "Keep the row that is already in the table"},  # zh-ok: asserted by Swift tests
                     {"id": "b", "label": "用新的覆盖"}, {"id": "c", "label": "Keep both, add a suffix"}], "answer_here": True}  # zh-ok: asserted by Swift tests
    return base([q], TASKS)


def closing_card(task_id="t1", ago=0.3):
    """"The window asks you": the desktop app's own button in plain words first,
    a reply after it, and the round's summary under the question."""
    return {"id": "w1", "kind": "question", "closing": True, "task_id": task_id, "since": iso(ago),
            "question": "Save this round first?",
            "options": [{"id": "o1", "label": "Record these changes", "app": "commit"}, {"id": "o2", "label": "Don't save yet, keep editing"}],
            "text": "The mini window and the main window are done for this round, and CouchShip on your computer is now the new build. UI tests and the other five languages have not been run, and the changes are not saved yet.",
            "answer_here": True}


def closing():
    return base([closing_card()], TASKS)


def edit():
    e = {"id": "e1", "kind": "permission", "task_id": "t5", "since": iso(4), "choices": ["allow", "deny"], "tool": "edit",
         "file": "apps/mobile/src/i18n/locales/ja.json", "add": 2, "del": 1, "answer_here": True,
         "diff": [{"op": " ", "text": '  "pane.allow": "許可",'}, {"op": "-", "text": '  "pane.deny": "拒否する",'},
                  {"op": "+", "text": '  "pane.deny": "拒否",'}, {"op": "+", "text": '  "pane.reject": "差し戻す",'}]}
    return base([e], TASKS)


def banner(kind, **kw):
    def f():
        s = quiet()
        s["banners"] = [dict({"kind": kind}, **kw)]
        return s
    return f


def disabled():
    return banner("account_disabled")()


def just_done():
    # "Just finished": three done, one set aside, one older
    # than a day; at most two shown, the rest in one line. Not counted in "N waiting for you".
    cards = [merge_card(ago=12), dict(merge_card(ago=40), id="m2", task_id="t3", in_copy=None, subjects=None),
             dict(merge_card(ago=70), id="m3", task_id="t5"), dict(merge_card(ago=90), id="m4", task_id="t1", set_aside=True),
             dict(merge_card(ago=60 * 30), id="m5", task_id="t4"),
             run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12)]  # zh-ok: asserted by Swift tests
    return base(cards, TASKS)


def done_unsent():
    # The window did not take "Merge into main": which window and what clicking again does.
    c = dict(merge_card(), sending="unsent", answer="merge")
    return base([c], TASKS)


# What the core says of a window waiting in its own dialog (`in_window`).
IW_BG = {"waits_for": "permission", "place": "background", "short_id": "b5da6eb1", "window_name": "Merge the core save changes",
         "since": iso(64), "asked": "Run the checks and all core tests", "command": "cargo test -j 2 -p pocketpane-core",
         "why": "returned", "can_open": True, "can_stop": True}
IW_APP = {"waits_for": "input", "place": "app", "app": "Terminal", "since": iso(6), "why": "not_here",
          "can_open": True, "can_stop": False}


def in_window():
    # Waiting in its window: Claude Code says the window
    # waits in its own dialog and no card of it is here; counted in "N waiting for you". Under a card: one line.
    t = [dict(x) for x in TASKS]
    t[2]["waiting_in_window"] = True
    t[2]["in_window"] = dict(IW_APP)
    s = base([run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12)], t)  # zh-ok: asserted by Swift tests
    s["badge"] = 2
    return s


def in_window_card():
    # Nothing above it: the first one is a full card, what it waits for, where, the buttons (2026-11-25).
    t = [dict(x) for x in TASKS]
    t[3] = dict(t[3], waiting_in_window=True, in_window=dict(IW_BG))
    t[3].pop("stuck_min", None)
    t[2]["waiting_in_window"] = True
    t[2]["in_window"] = dict(IW_APP)
    s = base([], t)
    s["badge"] = 2
    return s


def in_window_merge():
    # An invoice card that is hard to read. A merge said for the person,
    # the window closed and brought back in the background; its question went back to the window.
    # Your words, the story, what allowing does and what not answering does, "Allow here".
    t = [dict(x) for x in TASKS]
    iw = dict(IW_BG, asked="Regenerate the docs from the merged code, then check the language files", since=iso(60 * 24 * 2 + 30),
              explain={"impact": "local", "steps": [], "more": 0}, said={"kind": "merge", "at": iso(60 * 24 * 2 + 54)},
              brought_back=True, can_allow=True)
    t[3] = dict(t[3], name="Website invoice request flow", main_branch="main",
                asked="The website has no way to request an invoice; think about how to do it from a usability point of view", waiting_in_window=True, in_window=iw)
    t[3].pop("stuck_min", None)
    s = base([], t)
    s["badge"] = 1
    return s


# name → (state, app arguments, extra sizes)
MINI = {
    "in-window": (in_window, ["-CouchShipOpenMini"], []),
    "in-window-card": (in_window_card, ["-CouchShipOpenMini"], []),
    "in-window-merge": (in_window_merge, ["-CouchShipOpenMini"], []),
    "just-done": (just_done, ["-CouchShipOpenMini"], []),
    "done-unsent": (done_unsent, ["-CouchShipOpenMini"], []),
    "busy": (busy, ["-CouchShipOpenMini"], []),
    "quiet": (quiet, ["-CouchShipOpenMini"], []),
    "offline": (offline, ["-CouchShipOpenMini"], []),
    "explain": (explain_card, ["-CouchShipOpenMini"], []),
    "explain-delete": (explain_delete, ["-CouchShipOpenMini"], []),
    "first": (first, ["-CouchShipOpenMini", "-CouchShipHint"], []),
    "preinstall": (preinstall, ["-CouchShipOpenMini", "-CouchShipHint"], []),
    "longcmd": (longcmd, ["-CouchShipOpenMini"], []),
    "sending": (sending, ["-CouchShipOpenMini"], []),
    "unsent": (unsent, ["-CouchShipOpenMini"], []),
    "expired": (expired, ["-CouchShipOpenMini"], []),
    "elsewhere": (elsewhere, ["-CouchShipOpenMini"], []),
    "quota-low": (quota_low, ["-CouchShipOpenMini"], []),
    "quota-out": (quota_out, ["-CouchShipOpenMini"], []),
    "quota-none": (quota_none, ["-CouchShipOpenMini"], []),
    "question": (question, ["-CouchShipOpenMini"], []),
    "closing": (closing, ["-CouchShipOpenMini"], []),
    "edit": (edit, ["-CouchShipOpenMini"], []),
    "banner-disabled": (disabled, ["-CouchShipOpenMini"], []),
    "banner-plugin": (banner("plugin_broken"), ["-CouchShipOpenMini"], []),
    "banner-claude": (banner("no_claude"), ["-CouchShipOpenMini"], []),
}

PLAN_TEXT = "Goal: the computer shows a QR code, the phone scans it and connects, with nothing to type in between.\n\n1. The computer generates a one-time pairing code, valid for 5 minutes, shown as a QR code.\n2. After scanning, the phone and computer exchange keys and both show the same 6-digit check number.\n3. Once you click \"Allow\" on the computer, this phone is added to the account's device list.\n4. Expired code, lost network, scanning someone else's code: one hint each.\n5. Tests: one each for successful pairing, expired code and repeated scan."

MTASKS = [task(1, "中转断线重发", "couchship", branch="relay-resend"), task(2, "首页加载变慢排查", "shop-web", busy=False, branch="perf-home"),  # zh-ok: asserted by Swift tests
          task(3, "扫码配对", "couchship", busy=False, branch="pairing-qr"), task(4, "导入表格", "shop-web", quiet=34, cmd="pnpm build", stuck=34),  # zh-ok: asserted by Swift tests
          task(5, "Change login to email codes", "couchship", branch="email-code", in_copy=True)]


def long_edit(ago=7):
    lines = []
    for i in range(48):
        lines.append({"op": "+", "text": f"  outbox.push({{ id: msg{i}, at: Date.now(), tries: 0 }})"})
        if i % 4 == 0:
            lines.append({"op": "-", "text": f"  queue.add(msg{i})"})
    return {"id": "e1", "kind": "permission", "task_id": "t1", "since": iso(ago), "choices": ["allow", "deny", "allow_edits"],
            "tool": "edit", "file": "src/sync/outbox.ts", "add": 48, "del": 12, "diff": lines, "answer_here": False}


def q3(ago=5):
    return {"id": "q1", "kind": "question", "task_id": "t5", "since": iso(ago), "question": "How long should the code stay valid?",
            "options": [{"id": "5", "label": "5 minutes", "description": "Same as most sites"},
                        {"id": "10", "label": "10 minutes", "description": "Safer when email arrives slowly"},
                        {"id": "30", "label": "30 minutes", "description": "Easiest, but less secure"}], "answer_here": True}


def mplan(ago=20):
    return {"id": "p1", "kind": "plan", "task_id": "t3", "since": iso(ago), "choices": ["approve", "reject"],
            "title": "扫码配对的实现方案", "text": PLAN_TEXT, "answer_here": False}  # zh-ok: asserted by Swift tests


def mbase(cards, tasks=None, main=None):
    s = base(cards, tasks or MTASKS)
    s["main"] = main
    return s


def detail_main(task_id, diff=True):
    d = {"task_id": task_id, "started_at": iso(40), "earlier": 12,
         "commands": [{"command": "git diff --stat", "at": iso(9)}, {"command": "pnpm test src/pairing", "at": iso(6)}],
         "messages": [{"who": "claude", "text": "The plan is written and waiting for your approval. Most changes are in the pairing directory, plus one new environment variable.", "at": iso(18)},
                      {"who": "you", "via": "phone", "text": "The check number should be 6 digits, not 4", "at": iso(15)},
                      {"who": "claude", "text": "OK, changed to 6 digits; step 2 of the plan is updated.", "at": iso(15)}]}
    f = {"task_id": task_id, "files": [{"path": "src/pairing/qr.ts", "new": True, "add": 86, "del": 0,
                                       "hunks": [{"lines": [{"op": "+", "text": "export function makeCode(offer: Offer): string {"},
                                                            {"op": "+", "text": "  return 'pp1:' + b64url(JSON.stringify(offer))"}, {"op": "+", "text": "}"}]}]},
                                      {"path": "src/pairing/verify.ts", "add": 31, "del": 4,
                                       "hunks": [{"lines": [{"op": " ", "text": "const DIGITS = 6"}, {"op": "-", "text": "const SHOW = 4"}, {"op": "+", "text": "const SHOW = DIGITS"}]}]},
                                      {"path": "apps/mobile/src/features/pairing/components/verification/SixDigitComparisonInstructionsPanel.tsx", "add": 12, "del": 3,
                                       "hunks": [{"lines": [{"op": "-", "text": "  digits={4}"}, {"op": "+", "text": "  digits={DIGITS}"}]}]},
                                      {"path": ".env.local", "add": 1, "del": 0, "hidden": True}]}
    m = {"page": "task", "task_id": task_id, "detail": d}
    if diff:
        m["diff"] = f
    return m


def chaos_card():
    """A run card as the core sends it now: read in plain words, with "I did not understand"."""
    return run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", "node scripts/chaos.mjs --drop 0.3 --duration 120", 12,  # zh-ok: asserted by Swift tests
                    choices=["allow", "deny", "explain"],
                    explain={"impact": "local", "more": 0, "steps": [{"k": "program", "x": "chaos.mjs"}]})


def m_wait():
    cards = [merge_card(), mplan(), chaos_card(), long_edit(), q3()]
    for c in cards:
        if c["id"] == "m1":
            c["task_id"] = "t2"
    return mbase(cards, main=detail_main("t3"))


def m_long():
    s = m_wait()
    s["main"] = detail_main("t1")
    return s


def m_multi():
    q = dict(q3(), id="q2", multi=True, answer_here=False, question="这次要顺带改哪几处？",  # zh-ok: asserted by Swift tests
             options=[{"id": "a", "label": "Login page copy"}, {"id": "b", "label": "Email template"}, {"id": "c", "label": "Expiry hint"}, {"id": "d", "label": "测试"}])  # zh-ok: asserted by Swift tests
    s = mbase([q, run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", "node scripts/chaos.mjs --drop 0.3", 3)], main=detail_main("t5", diff=False))  # zh-ok: asserted by Swift tests
    return s


PARTS = [
    {"question": "The Huawei HarmonyOS 1.0.0 build was rejected. The page only says \"see the review report\"; the actual reason is in the review attachment in the console. Should Claude download the attachment and open it to read the rejection reason?",
     "header": "HarmonyOS rejection", "multi": False,
     "options": [{"id": "o1", "label": "Download and read the reason (recommended)", "description": "Download the review attachment in Chrome, unpack and read it, copy the rejection text into the review handbook; touch nothing in the console and do not resubmit"},
                 {"id": "o2", "label": "I'll look myself", "description": "You download and read it in the Huawei console; Claude only notes \"rejected\" in the handbook"}]},
    {"question": "The OPPO console still needs a sign-in (company email plus a code). Huawei and Honor just got signed in, OPPO did not. Try signing in again?",
     "header": "OPPO", "multi": False,
     "options": [{"id": "o1", "label": "I'll sign in again (recommended)", "description": "The login page is already open; enter the code to sign in, then Claude opens the review history"},
                 {"id": "o2", "label": "Skip OPPO this time", "description": "Leave the OPPO entry in the handbook as it was last time"}]},
]


def parts_card(ago=1):
    """Several questions at once (2026-11-30: the card used to keep only the first)."""
    return {"id": "qp", "kind": "question", "task_id": "t5", "since": iso(ago), "question": PARTS[0]["question"],
            "options": PARTS[0]["options"], "multi": False, "free_text": True, "questions": PARTS, "answer_here": False}


def m_parts():
    return mbase([parts_card(), run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", "node scripts/chaos.mjs --drop 0.3", 3)],  # zh-ok: asserted by Swift tests
                 main=detail_main("t5", diff=False))


def parts_mini():
    return base([run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", "node scripts/chaos.mjs --drop 0.3", 3), parts_card()], MTASKS)  # zh-ok: asserted by Swift tests


def m_release():
    r = {"id": "rl", "kind": "release", "task_id": "t2", "since": iso(25), "choices": ["release"], "answer_here": False}
    t = [dict(x) for x in MTASKS]
    t[1].update(stage="merged", merged_at=iso(25), release_check=True)
    return mbase([r, run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", "node scripts/chaos.mjs --drop 0.3", 12)], tasks=t, main=detail_main("t2", diff=False))  # zh-ok: asserted by Swift tests


def m_quiet_running():
    t = [task(1, "首页加载变慢排查", "shop-web", cmd="pnpm build", asked="The home page takes 4 seconds to open; find out where it is slow",  # zh-ok: asserted by Swift tests
              running={"command": "pnpm build", "since": iso(2)}, model_label="Opus 5.5",
              running_explain={"impact": "local", "more": 0, "steps": [{"k": "build"}]},
              usage={"tokens": 1_240_000, "usd": 3.4}),
         task(2, "Change login to email codes", "couchship", in_copy=True, asked="Change the login page to email codes, no password",
              model_label="Sonnet 5.5", usage={"tokens": 386_000, "usd": 0.52}, turn_since=iso(24),
              checklist=checklist(SIX_STEPS, 2)),
         task(3, "Split logs by day", "ops-tools", quiet=35, stuck=35, model_label="Haiku 5.5",
              usage={"tokens": 52_000, "usd": 0.03})]
    return mbase([], tasks=t)


def m_quiet_idle():
    return mbase([], tasks=[task(1, "a", "p", busy=False)])


def m_banner():
    s = m_wait()
    s["mini"]["computer"] = computer(up=False, since_min=40)
    s["banners"] = [{"kind": "relay_down", "since": int((NOW - 40 * 60) * 1000)}]
    return s


def setup_state(screen, **extra):
    st = {"version": 3, "screen": screen, "claude": {"found": screen != "APD0", "version": "2.1.320" if screen != "APD0" else None},
          "computerName": "办公室的 MacBook Pro",  # zh-ok: asserted by Swift tests
          "server": {"url": "https://api.couchship.com", "name": "CouchShip 官方", "official": True, "loginMethods": ["apple", "google", "email"],  # zh-ok: asserted by Swift tests
                     "downloads": {"ios": "https://apps.apple.com/app/couchship", "android": "https://play.google.com/store/apps/details?id=com.contrarian.couchship"}, "reachable": True},
          "selfId": "d_pc_1", "code": {"payload": "pp1:eyJ2IjoxLCJzIjoiaHR0cHM6Ly9hcGkuY291Y2hzaGlwLmNvbSIsIm8iOiJvXzEyMyJ9", "svg": "", "expiresAt": iso(-5)},
          "joined": {"email": "wang@example.com", "phoneLabel": "iPhone 15 Pro",
                     "others": [{"phone_device_id": "d_p2", "phone_label": "工作安卓机", "last_seen_at": iso(180), "checked": True},  # zh-ok: asserted by Swift tests
                                {"phone_device_id": "d_p3", "phone_label": "Old iPhone", "last_seen_at": iso(60 * 24 * 9), "checked": False}]},
          "accountEmail": "wang@example.com", "requireApproval": True, "ask": None, "waitingCount": 0,
          "devices": [{"id": "d_pc_1", "kind": "pc", "label": "办公室的 MacBook Pro", "status": "active", "last_seen_at": iso(0)},  # zh-ok: asserted by Swift tests
                      {"id": "d_p1", "kind": "phone", "label": "iPhone 15 Pro", "status": "active", "access": "active", "platform": "ios", "last_seen_at": iso(2), "joined_at": iso(60 * 24 * 9)},
                      {"id": "d_p4", "kind": "phone", "label": "小王的 iPhone", "status": "active", "access": "waiting", "platform": "ios", "last_seen_at": iso(5)},  # zh-ok: asserted by Swift tests
                      {"id": "d_p2", "kind": "phone", "label": "工作安卓机", "status": "active", "access": "denied", "platform": "android", "last_seen_at": iso(180)},  # zh-ok: asserted by Swift tests
                      {"id": "d_pc_2", "kind": "pc", "label": "家里的 iMac", "status": "active", "last_seen_at": iso(60 * 5)}],  # zh-ok: asserted by Swift tests
          "offline": False, "accountDisabled": False}
    st.update(extra)
    return st


def pairing(screen, **extra):
    def f():
        s = mbase([], tasks=[task(1, "a", "p", busy=False)])
        s["screen"] = "mini" if screen == "home" else screen
        s["setup"] = setup_state(screen, **extra)
        if extra.get("accountDisabled"):
            s["banners"] = [{"kind": "account_disabled"}]
        s["ask"] = s["setup"]["ask"]
        return s
    return f


ASK = {"request_id": "r1", "origin": "phone_join", "phone_device_id": "d_p5", "phone_label": "iPhone 15 Pro", "login_method": "apple",
       "check": {"state": "ready", "code": "482 913"}}

def no_phone(make):
    """Used without a phone ("Use on this computer first"): "No phone connected yet" and "Connect phone" on the status card; a big
    day's tokens (the button fell to a third line in the menu bar window)."""
    def f():
        s = make()
        s["setup"] = setup_state("mini", phoneLater=True, accountEmail=None, joined=None, devices=[], code=None)
        s["mini"]["computer"]["today_tokens"] = 193_000_000
        s["mini"]["computer"]["today_usd"] = 214.5
        return s
    return f


def last_phone_removed(make):
    """In an account (its email not known) whose last phone was removed: the same
    "No phone connected yet" and "Connect phone", not 'The phone can reach this computer'."""
    def f():
        s = make()
        s["screen"] = "mini"
        s["setup"] = setup_state("home", accountEmail=None, joined=None, code=None)
        s["setup"]["devices"] = [d for d in s["setup"]["devices"] if d["id"] == "d_pc_1"]
        return s
    return f


def phone_down():
    """The "Phone" page while the server is out of reach since 40 minutes ago."""
    s = pairing("home")()
    s["mini"]["computer"] = computer(up=False, since_min=40)
    return s


MINI["last-phone-removed"] = (last_phone_removed(quiet), ["-CouchShipOpenMini"], [])
MINI["no-phone"] = (no_phone(quiet), ["-CouchShipOpenMini"], [])
# Done in the mini window itself: its own pages, and
# what opens in place.
MINI["delivered"] = (delivered, ["-CouchShipOpenMini"], [])
MINI["page-plan"] = (busy, ["-CouchShipOpenMini", "-CouchShipMiniPage", "plan"], [])
MINI["page-longcmd"] = (longcmd, ["-CouchShipOpenMini", "-CouchShipMiniPage", "card"], [])
MINI["page-explain"] = (offline, ["-CouchShipOpenMini", "-CouchShipMiniPage", "explain:relay_down"], [])
MINI["open-all"] = (busy, ["-CouchShipOpenMini", "-CouchShipMiniOpen", "all"], [])
MINI["open-trouble"] = (busy, ["-CouchShipOpenMini", "-CouchShipMiniOpen", "running,stuck", "-CouchShipTall"], [])
MINI["open-done"] = (just_done, ["-CouchShipOpenMini", "-CouchShipMiniOpen", "done", "-CouchShipTall"], [])

# "Running" and "Today's suggestions" as sections: seven running,
# the quiet one on top, one waiting in its window, two in a copy; five shown, "2 more"; five
# suggestions, three shown, "2 more"; and a new phone asking.
def running_many():
    t = [task(1, "checkout-flow-fix merge", "video-app", in_copy=True, running={"command": "pnpm test", "since": iso(12)}),
         # Listed six steps, on the 2nd, 24 minutes into the round.
         task(2, "Add SMS verification to sign-up: usability options (checkboxes first)", "shop-web", quiet=0.2, in_copy=True, turn_since=iso(24),
              checklist=checklist(SIX_STEPS, 2)),
         task(3, "扫码配对", "couchship", busy=True, waiting_in_window=True, in_window=dict(IW_BG, since=iso(60 * 50))),  # zh-ok: asserted by Swift tests
         task(4, "导入表格", "shop-web", quiet=34, cmd="pnpm build", stuck=34),  # zh-ok: asserted by Swift tests
         task(5, "多语言", "couchship", running={"command": "cargo test -j 2", "since": iso(0.3)}),  # zh-ok: asserted by Swift tests
         task(6, "Write the weekly report", "video-app", in_copy=True, quiet=0.2, turn_since=iso(0.3)),
         task(7, "relay", "relay", quiet=5, turn_since=iso(18))]
    s = base([run_card("r1", "t1", "模拟 30% 丢包跑一遍断线测试", CMD, 12)], t, daily=5)  # zh-ok: asserted by Swift tests
    s["mini"]["projects"] = [{"id": "p_pp", "name": "couchship", "path": "~/code/couchship", "git": True, "exists": True},
                             {"id": "p_shop", "name": "shop-web", "path": "~/code/shop-web", "git": True, "exists": True}]
    sug = [("s1", "Check whether support replies to DMs correctly after the social media campaign went out", "You ran the top-up campaign yesterday and support switched to a new reply style; nobody has checked how it works", "look_only", "p_shop"),
           ("s2", "给断线重发补一次丢包的测试", "你昨天问过「丢包的情况还没测吧」，到现在确实还没测", "can_run", "p_pp"),  # zh-ok: asserted by Swift tests
           ("s3", "Update the resend section of the user guide to the new behaviour", "Resend behaviour changed the day before yesterday; the guide still describes the old one", "can_run", None),
           ("s4", "Send in-app messages to the 6 customers whose points were refunded", "It was decided on Nov 2 to notify them; not sent yet", "cannot_help", None)]
    batch = {"batch_id": "b1", "day": time.strftime("%Y-%m-%d", time.localtime(NOW)), "status": "ok",
             "suggestions": [{"item_id": i, "stable_key": "k" + i, "title": ti, "why": w, "action_kind": k, "project_key": pk}
                             for i, ti, w, k, pk in sug],
             "revisit": [{"item_id": "r9", "stable_key": "k9", "title": "Check the first-week funnel data for the \"serial drama\" feature",
                          "note": "Launched Oct 30; the plan was to wait a week or two and then look", "project_key": "p_shop"}]}
    # Today's batch comes with the mini window's own data; the main
    # window is left on another page (the usage page took the borrowed page back).
    s["mini"]["daily"]["batch"] = batch
    s["main"] = {"page": "usage"}
    s["badge"] = 2
    return s


def running_ask():
    s = running_many()
    s["ask"] = dict(ASK)
    return s


def today_loading():
    # Opened, today's batch not here yet: the count, a spinner in their place.
    s = running_many()
    s["mini"]["daily"].pop("batch")
    return s


# A permission card asked the 8th time today, 3 times in 10 minutes
# ("No need to ask for this task for 1 hour"), "Always allow anything starting with npx vitest"; one suggestion handled (no card),
# Claude can't help on another ("Done"), "Do later" under them.
def optimize_mini():
    s = running_many()
    c = run_card("r1", "t1", "Read the full frontend unit test output", "NODE_OPTIONS=--no-experimental-webstorage npx vitest run src/a.test.ts --maxWorkers=2", 1)
    c.update({"asks_today": 8, "asks_recent": 3, "always": "npx vitest", "choices": ["allow", "allow_always", "deny", "explain"]})
    s["mini"]["cards"] = [c]
    b = s["mini"]["daily"]["batch"]
    b["suggestions"][1]["taken"] = "ignore"
    s["mini"]["daily"]["pending"] = 3
    s["mini"]["daily"]["later"] = [{"stable_key": "k-later", "title": "Top up AutoDL and Volcano Engine", "why": "Support flagged it in the report group the day before yesterday: both balances are below your alert threshold",
                                     "action_kind": "cannot_help", "later_since": b["day"]}]
    s["badge"] = 1
    return s


MINI["running"] = (running_many, ["-CouchShipOpenMini"], [])
MINI["optimize"] = (optimize_mini, ["-CouchShipOpenMini", "-CouchShipTall"], [])
MINI["running-open"] = (running_many, ["-CouchShipOpenMini", "-CouchShipMiniOpen", "running,stuck,suggestions", "-CouchShipTall"], [])
MINI["today-loading"] = (today_loading, ["-CouchShipOpenMini", "-CouchShipTall"], [])
MINI["ask-phone"] = (running_ask, ["-CouchShipOpenMini"], [])
MINI["parts"] = (parts_mini, ["-CouchShipOpenMini"], [])

MAIN = {
    "no-phone": (no_phone(m_quiet_idle), ["-CouchShipOpenMain"], []),
    "apd0": (pairing("APD0"), ["-CouchShipOpenMain"], []),
    "apd1": (pairing("APD1"), ["-CouchShipOpenMain"], []),
    "apd2": (pairing("APD2"), ["-CouchShipOpenMain"], []),
    "apd3": (pairing("APD3"), ["-CouchShipOpenMain"], []),
    "apd4": (pairing("APD4"), ["-CouchShipOpenMain"], []),
    "apdm6": (pairing("APDM6"), ["-CouchShipOpenMain"], []),
    "apn3": (pairing("home", ask=ASK), ["-CouchShipOpenMain"], []),
    "apn3-wait": (pairing("home", ask=dict(ASK, check={"state": "waiting"})), ["-CouchShipOpenMain"], []),
    # The new phone's dialog closed: its card in "Waiting for you", counted.
    "apn3-card": (pairing("home", ask=ASK), ["-CouchShipOpenMain", "-CouchShipAskHidden"], []),
    "last-phone-removed": (last_phone_removed(m_quiet_idle), ["-CouchShipOpenMain"], []),
    # The "Phone" page, replacing Settings › Phone and computer.
    "phone": (pairing("home"), ["-CouchShipOpenMain", "-CouchShipPage", "phone"], []),
    "phone-adding": (pairing("home"), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneAdding", "how"], []),
    "phone-adding-get": (pairing("home"), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneAdding", "get"], []),
    "phone-no-email": (pairing("home", accountEmail=None), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneAdding", "how"], []),
    "phone-disabled": (pairing("home", accountDisabled=True), ["-CouchShipOpenMain", "-CouchShipPage", "phone"], []),
    "phone-down": (phone_down, ["-CouchShipOpenMain", "-CouchShipPage", "phone"], []),
    "phone-ask": (no_phone(m_quiet_idle), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneStep", "ask"], []),
    "phone-code": (pairing("APD3", phoneLater=True), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneStep", "code"], []),
    "phone-get": (pairing("APD3", phoneLater=True), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneStep", "get"], []),
    "phone-making": (pairing("APD3", phoneLater=True, code=None), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneStep", "code"], []),
    "phone-no-server": (pairing("APD3", phoneLater=True, code=None, codeError="unreachable"), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneStep", "code"], []),
    "phone-removed": (pairing("APDM6"), ["-CouchShipOpenMain", "-CouchShipPage", "phone"], []),
    "phone-last-phone-removed": (last_phone_removed(m_quiet_idle), ["-CouchShipOpenMain", "-CouchShipPage", "phone", "-CouchShipPhoneStep", "ask"], []),
    "apd3-code": (pairing("APD3"), ["-CouchShipOpenMain", "-CouchShipPhoneStep", "code"], []),
    "apd3-ask": (pairing("APD3"), ["-CouchShipOpenMain", "-CouchShipPhoneStep", "ask"], []),
    "wait": (m_wait, ["-CouchShipOpenMain", "-CouchShipSelect", "p1"], [(940, 600)]),
    "long-diff": (m_long, ["-CouchShipOpenMain", "-CouchShipSelect", "e1"], []),
    "multi": (m_multi, ["-CouchShipOpenMain", "-CouchShipSelect", "q2"], []),
    "parts": (m_parts, ["-CouchShipOpenMain", "-CouchShipSelect", "qp"], []),
    "question": (m_wait, ["-CouchShipOpenMain", "-CouchShipSelect", "q1"], []),
    "closing": (lambda: mbase([closing_card("t3")], main=detail_main("t3", diff=False)), ["-CouchShipOpenMain", "-CouchShipSelect", "w1"], []),
    "own-words": (m_wait, ["-CouchShipOpenMain", "-CouchShipSelect", "q1", "-CouchShipOwnWords"], []),
    "release": (m_release, ["-CouchShipOpenMain", "-CouchShipSelect", "rl"], []),
    "reject-reason": (m_wait, ["-CouchShipOpenMain", "-CouchShipSelect", "p1", "-CouchShipReject"], []),
    "quiet-running": (m_quiet_running, ["-CouchShipOpenMain"], []),
    "quiet-idle": (m_quiet_idle, ["-CouchShipOpenMain"], []),
    "search": (m_wait, ["-CouchShipOpenMain", "-CouchShipSearch", "pair"], []),
    "search-empty": (m_wait, ["-CouchShipOpenMain", "-CouchShipSearch", "xyz"], []),
    "banner": (m_banner, ["-CouchShipOpenMain", "-CouchShipSelect", "p1"], []),
    "in-window": (in_window_card, ["-CouchShipOpenMain"], []),
    "in-window-merge": (in_window_merge, ["-CouchShipOpenMain"], []),
}
