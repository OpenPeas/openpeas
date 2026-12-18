"""Images for the GitHub home page: the Mac main window and the "Phone" page, using
the Mealtide sample data (one person with 9 Claude Code windows open, a small company building a family cooking app, plus two personal projects). English, all made up.
Names all start with gh1209-; run with TEST_RUNNER_CS_LAYOUT_ONLY=gh1209 to render only these."""
from scenarios import iso, mbase, task, run_card, checklist, computer, pairing

PROJECTS = [{"id": f"p{i}", "name": n, "path": p, "git": True, "exists": True} for i, (n, p) in enumerate([
    ("mealtide-ios", "~/code/mealtide-ios"), ("mealtide-api", "~/code/mealtide-api"), ("mealtide-web", "~/code/mealtide-web"),
    ("infra", "~/code/infra"), ("tigers-carpool", "~/side/tigers-carpool"), ("photo-vault", "~/side/photo-vault")], 1)]

OPUS = {"model_label": "Opus 5.5", "tier": "official", "mode": "auto"}
SONNET = {"model_label": "Sonnet 5.5", "tier": "official", "mode": "auto"}
PLAN = ("Add passkey sign-in, keep magic links as the fallback.\n\n"
        "1. Add WebAuthn register and sign-in routes with @simplewebauthn/server.\n"
        "2. Add a \"Use a passkey\" button on the sign-in page, shown when the browser supports it.\n"
        "3. Offer to create a passkey after the next email sign-in.\n"
        "4. Playwright tests on Safari and Chrome with a virtual authenticator.\n\n"
        "Not doing: removing passwords, or touching existing sessions.")


def tasks():
    y = 60 * 24
    return [
        task(1, "Ship 2.4 to TestFlight", "mealtide-ios", busy=False, quiet=1, branch="release-2.4", started_at=iso(49), usage={"tokens": 18_400_000, "usd": 21.4}, **OPUS),
        task(2, "Rate limits for the free plan", "mealtide-api", busy=False, quiet=4, started_at=iso(62), usage={"tokens": 9_100_000, "usd": 11.8}, **OPUS),
        task(3, "Sign in with passkeys", "mealtide-web", busy=False, quiet=7, started_at=iso(38), usage={"tokens": 6_300_000, "usd": 8.2}, **OPUS),
        task(4, "Fix the Safari sign-in loop", "mealtide-web", quiet=0.3, started_at=iso(22), turn_since=iso(2), uncommitted=4,
             running={"command": "pnpm playwright test --project=webkit", "since": iso(0.7)},
             checklist=checklist(["Reproduce it in WebKit", "Find the cause", "Fix the cookie options", "Add a Safari regression test", "Run the full suite"], 3),
             usage={"tokens": 12_700_000, "usd": 16.9}, **OPUS),
        task(5, "Split the meals table, zero downtime", "mealtide-api", quiet=0.1, started_at=iso(95), turn_since=iso(11), uncommitted=7,
             checklist=checklist(["Add the meal_ingredients table", "Dual-write from the API", "Backfill 3.9M rows in batches", "Switch reads behind a flag", "Drop the old columns", "Write the runbook"], 3),
             usage={"tokens": 31_200_000, "usd": 38.6}, **OPUS),
        task(6, "Home Screen widget: tonight’s dinner", "mealtide-ios", quiet=0.1, started_at=iso(71), turn_since=iso(6), uncommitted=9,
             checklist=checklist(["Add the widget extension", "Share data through the App Group", "Small and medium layouts", "Lock Screen version", "Refresh at 4 pm every day", "Snapshot tests", "Screenshots for the release notes"], 5),
             usage={"tokens": 8_800_000, "usd": 4.1}, **SONNET),
        task(7, "Load test checkout at 5,000 req/s", "infra", quiet=0.2, started_at=iso(17), turn_since=iso(9),
             running={"command": "k6 run --vus 800 checkout.js", "since": iso(3)},
             checklist=checklist(["Write the k6 script for checkout", "Ramp to 5,000 req/s for 10 minutes", "Report p95 and errors"], 2),
             usage={"tokens": 2_900_000, "usd": 1.6}, **SONNET),
        task(8, "Text every parent when practice is rained out", "tigers-carpool", busy=False, stage="committed", committed_at=iso(60 * 19),
             quiet=60 * 19, started_at=iso(60 * 20), in_copy=True, main_branch="main", usage={"tokens": 1_900_000, "usd": 0.9}, **SONNET),
        task(9, "Find duplicates in 40,000 family photos", "photo-vault", busy=False, stage="committed", committed_at=iso(60 * 25),
             quiet=60 * 25, started_at=iso(y + 60), usage={"tokens": 3_400_000, "usd": 1.7}, **SONNET),
    ]


def cards():
    ship = run_card("r1", "t1", "Upload build 214 to TestFlight", "bundle exec fastlane beta", 1,
                    choices=["allow", "allow_always", "deny", "explain"], answer_here=True,
                    explain={"impact": "remote", "more": 0, "steps": [{"k": "build"}, {"k": "publish"}]})
    rate = {"id": "q1", "kind": "question", "task_id": "t2", "since": iso(4), "answer_here": True, "multi": False,
            "question": "Free plan: how many requests a minute before we slow people down?",
            "options": [{"id": "o1", "label": "60 a minute", "description": "Safest for the database at launch"},
                        {"id": "o2", "label": "120 a minute", "description": "Covers 99% of free users today"}]}
    plan = {"id": "p1", "kind": "plan", "task_id": "t3", "since": iso(7), "choices": ["approve", "reject"],
            "title": "Plan: add passkey sign-in", "text": PLAN, "answer_here": True}
    return [ship, rate, plan]


def home():
    s = mbase(cards(), tasks=tasks(), main=None)
    c = computer(h5=62, d7=46, tokens=94_300_000, usd=186.4)
    c["label"] = "MacBook Pro"
    s["mini"]["computer"] = c
    s["mini"]["projects"] = PROJECTS
    s["mini"]["daily"] = None
    s["badge"] = 3
    return s


SERVER = {"url": "https://api.couchship.com", "name": "CouchShip", "official": True, "loginMethods": ["apple", "google", "email"],
          "downloads": {"ios": "https://apps.apple.com/app/couchship"}, "reachable": True}


def pair():
    """First launch of the Mac: the QR code screen ("first time on this computer"), scanned by the phone."""
    return pairing("APD3", computerName="MacBook Pro", server=SERVER, accountEmail=None, joined=None,
                   devices=[{"id": "d_pc_1", "kind": "pc", "label": "MacBook Pro", "status": "active", "last_seen_at": iso(0)}])()


def joined():
    """Scanned: the "Connected" screen, with only this one phone on the account."""
    return pairing("APD4", computerName="MacBook Pro", server=SERVER, accountEmail="sam@example.com",
                   joined={"email": "sam@example.com", "phoneLabel": "iPhone 17 Pro", "others": []},
                   devices=[{"id": "d_pc_1", "kind": "pc", "label": "MacBook Pro", "status": "active", "last_seen_at": iso(0)},
                            {"id": "d_p1", "kind": "phone", "label": "iPhone 17 Pro", "status": "active", "access": "active", "platform": "ios", "last_seen_at": iso(0)}])()


def phone_code():
    """The "Phone" page showing the code (while no phone is connected, the phone-code case): the phone's scan page says the code is under "Phone" on the left of CouchShip on the computer."""
    s = pairing("APD3", phoneLater=True, computerName="MacBook Pro", server=SERVER, accountEmail=None, joined=None,
                devices=[{"id": "d_pc_1", "kind": "pc", "label": "MacBook Pro", "status": "active", "last_seen_at": iso(0)}])()
    h = home()
    s["mini"] = h["mini"]
    s["badge"] = h["badge"]
    return s


def phone():
    s = pairing("home", computerName="MacBook Pro", server=SERVER, accountEmail="sam@example.com", requireApproval=False, joined=None,
                devices=[{"id": "d_pc_1", "kind": "pc", "label": "MacBook Pro", "status": "active", "last_seen_at": iso(0)},
                         {"id": "d_p1", "kind": "phone", "label": "iPhone 17 Pro", "status": "active", "access": "active", "platform": "ios",
                          "last_seen_at": iso(1), "joined_at": iso(60 * 24 * 12)}])()
    h = home()
    s["mini"] = h["mini"]
    s["badge"] = h["badge"]
    return s


def home_after():
    """Clicked Allow on the card "Upload to TestFlight" on the left: the card folds and that task carries on uploading (Mac main window animation)."""
    s = home()
    s["mini"]["cards"] = [c for c in s["mini"]["cards"] if c["id"] != "r1"]
    for t in s["mini"]["tasks"]:
        if t["id"] == "t1":
            t["busy"] = True
            t["running"] = {"command": "bundle exec fastlane beta", "since": iso(0.1)}
            t["turn_since"] = iso(0.2)
    s["badge"] = 2
    return s


OPEN = ["-CouchShipOpenMain"]
# Default window: list 560 wide, 860 high (TerminalDock begin(); with the terminal open, add 12 + 820 on the right)
MAIN = {
    "gh1209-home": (home, OPEN, [(560, 860)]),
    "gh1209-home-after": (home_after, OPEN, [(560, 860)]),
}
# Mini window (for the GitHub menu bar animation): same data as the main window, before and after clicking Allow
MINI = {
    "gh1209-mini": (home, ["-CouchShipOpenMini"], []),
    "gh1209-mini-after": (home_after, ["-CouchShipOpenMini"], []),
}
