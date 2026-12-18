"""Contacts on the Mac: the list, two columns, the conversation, a
person's page, adding someone, nobody yet, no phone, still coming. Everything made up. Loaded by shots.py."""
import copy
import scenarios as sc

NOW = 1_797_300_000_000  # a fixed day; the rows show times by it
MIN = 60_000
ARGS = ["-CouchShipOpenMain", "-CouchShipPage", "people"]
MING, LI, ZHAO, CHEN = "a_" + "b" * 24, "a_" + "c" * 24, "a_" + "d" * 24, "a_" + "e" * 24


def person(i, name, last=None, unread=0, **extra):
    p = {"id": i, "name": name, "remark": None, "email": name.lower().replace(" ", ".") + "@example.com", "face": None,
         "tier": "receive", "notify": "all", "reach": "ok", "since": NOW - 30 * 86_400_000, "unread": unread, "rev": 1}
    if last:
        p["last"] = last
    p.update(extra)
    return p


def said(who, text, ago, **extra):
    return {"who": who, "kind": "text", "text": text, "at": NOW - ago * MIN, **extra}


CONTACTS = [
    person(MING, "Ming Wang", said("them", "Did you change the picture on the home page? It still looks old to me", 3), unread=2,
           # Moved to "Do it myself" and back with nobody talking (kept: nothing), then to "...work directly".
           tier_log=[{"at": NOW - 39 * MIN + 10_000, "from": "receive", "to": "me"}, {"at": NOW - 39 * MIN + 20_000, "from": "me", "to": "receive"},
                     {"at": NOW - 5 * MIN, "from": "receive", "to": "receive_work"}], tier="receive_work"),
    person(LI, "Li Lei", said("my_clone", "OK, you'll have it by Thursday", 50)),
    person(ZHAO, "赵六", {"who": "them", "kind": "image", "at": NOW - 26 * 60 * MIN}, notify="decisions"),  # zh-ok: asserted by Swift tests
    person(CHEN, "Jing Chen", said("me", "Got it, thanks", 3 * 24 * 60)),
]

LINES = {MING: [
    {"id": "m1", "who": "me", "kind": "text", "type": "chat.say", "at": NOW - 40 * MIN, "text": "I swapped the home page picture, take a look", "state": "sent"},
    {"id": "m2", "who": "their_clone", "kind": "text", "type": "chat.say", "at": NOW - 39 * MIN, "text": "I've noted it for him; he'll look shortly."},
    {"id": "m3", "who": "me", "kind": "text", "type": "chat.say", "at": NOW - 38 * MIN, "files": [
        {"name": "home-v2.png", "mime": "image/png", "size": 482113}], "state": "sent"},
    {"id": "m3b", "who": "my_clone", "kind": "text", "type": "chat.say", "at": NOW - 37 * MIN, "text": "The picture has been sent; he'll reply once he's seen it."},
    {"id": "m4", "who": "them", "kind": "text", "type": "chat.say", "at": NOW - 4 * MIN, "text": "Did you change the home page picture?"},
    {"id": "m5", "who": "them", "kind": "text", "type": "chat.say", "at": NOW - 3 * MIN, "text": "It still looks old to me"},
    {"id": "m6", "who": "me", "kind": "text", "type": "chat.say", "at": NOW - 1 * MIN, "text": "Let me check again, it may be the cache", "state": "failed"},
]}


def state(people, setup="home", clone=None, projects=None):
    def f():
        s = sc.pairing(setup)()
        if projects:
            s["mini"]["projects"] = copy.deepcopy(projects)
        s["people"] = copy.deepcopy(people)
        # My own name and picture come from the clone's profile (CloneState.owner); without it my
        # picture in a conversation fell back to a dot.
        s["profile"] = {"name": "周宁", "has_avatar": False, "email": "me@example.com", "editable": True}  # zh-ok: asserted by Swift tests
        if clone:
            s["clone"] = copy.deepcopy(clone)
        return s
    return f


READY = {"status": "ready", "terms_needed": False, "online": True, "unread": 2, "blocked": 0,
         "me": {"id": "a_" + "a" * 24, "email": "me@example.com", "code": "abcdefghijklmnopqrstuv",
                "code_url": "couchship://c/abcdefghijklmnopqrstuv#8f3ac1d20b7e4f5d96a1c2e3b4d5f607", "code_needs_app": True, "named": True},
         "contacts": CONTACTS, "requests": [], "joins": [], "ring": [], "_lines": LINES}

WITH_REQUEST = dict(READY, requests=[{"id": "r1", "account": "a_" + "f" * 24, "email": "zhou@example.com", "name": "周七",  # zh-ok: asserted by Swift tests
                                      "face": None, "note": "Could you look at the quote?", "via": "email", "at": NOW - 10 * MIN}])
EMPTY = dict(READY, contacts=[], unread=0, _lines={})
# Two asking (one from my link, with a few words), and "New friends" once they are answered.
TWO_REQUESTS = dict(READY, requests=WITH_REQUEST["requests"] + [
    {"id": "r2", "account": "a_" + "9" * 24, "email": "sun.yue@example.com", "name": "Yue Sun", "face": None, "via": "public_link",
     "note": "I saw the bookkeeping app on your page and wanted to ask how to export the monthly statements. Mind if I add you? Thanks!", "at": NOW - 30 * MIN}])
ASLEEP = {"awakened": False, "online": False, "address": None, "name": "", "home_here": False, "setup": {"stage": "intro"},
          "about_me": [], "no_go": [], "materials": [], "topics": []}
AWAKE = dict(ASLEEP, awakened=True, online=True, home_here=True, setup={"stage": "awake"})

MAIN = {
    "people-1-list": (state(WITH_REQUEST), ARGS, []),
    "people-2-chat": (state(READY), ARGS + ["-CouchShipPeer", MING], []),
    "people-3-profile": (state(READY), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "profile"], []),
    "people-4-add": (state(READY), ARGS + ["-CouchShipPeopleAdd"], []),
    "people-5-empty": (state(EMPTY), ARGS, []),
    "people-6-no-phone": (state({"status": "no_phone"}), ARGS, []),
    "people-7-fetching": (state({"status": "need_keys"}), ARGS, []),
    "people-8-offline": (state(dict(READY, online=False, terms_needed=True)), ARGS, []),
    "people-20-friends": (state(TWO_REQUESTS), ARGS + ["-CouchShipPeopleFriends"], []),
    "people-21-friends-done": (state(READY), ARGS + ["-CouchShipPeopleFriends"], []),
    "people-22-wake": (state(TWO_REQUESTS, clone=ASLEEP), ARGS, []),
    "people-24-chat-gone": (state(dict(READY, contacts=[dict(c, reach="unreachable") if c["id"] == MING else c for c in CONTACTS])),
                            ARGS + ["-CouchShipPeer", MING], []),
    "people-23-empty-wake": (state(EMPTY, clone=ASLEEP), ARGS, []),
}

# ---------------------------------------------------------------- Delegating, taking over, checking, home and mini-window cards
# A matter as people.cards / people.ask give it (crates/core/src/people/desk_ask.rs); its whole page in `_asks`.

FIELDS = {"title": "Switch the home page picture to the winter one", "one_line": "Replace the home page header with the winter version; it must also be clear on a phone", "careful": "Leave the pricing section alone",
          "estimate": "半天", "due_at": "2026-12-18", "project_hint": "261105-website", "decider": "sender"}  # zh-ok: asserted by Swift tests
ITEMS = [{"item_id": "i1", "text": "首页头图换成冬天那张", "level": "must"},  # zh-ok: asserted by Swift tests
         {"item_id": "i2", "text": "The header is not blurry on a phone", "level": "must"},
         {"item_id": "i3", "text": "Keep the old picture in the old folder", "level": "nice"}]


def matter(ask_id, peer, role, state_, ago, title=None, page=None, take=None, told=None, folded=None, local=None, steps=None, events=None):
    fields = dict(FIELDS, **({"title": title} if title else {}))
    f = {"state": state_, "version": 1, "items": ITEMS, "fields": fields,
         "item_states": {}, "pending_decisions": [], "delivered_by_clone": False, "taker_seen_ok": False,
         "versions": [{"n": 1, "event_id": "e_" + ask_id, "from_account": peer if role == "taker" else "a_" + "a" * 24, "by": "clone",
                       "at_ms": NOW - (ago + 30) * MIN, "changes": [], "changed_fields": [], "fields": fields, "items": ITEMS}],
         "steps": steps or []}
    f.update(folded or {})
    p = {"questions": [], "state_since": NOW - ago * MIN}
    p.update(page or {})
    m = {"ask_id": ask_id, "peer": peer, "role": role, "folded": f, "page": p, "local": local or {}, "told": told or {},
         "last_event_ms": NOW - ago * MIN, "events": events or []}
    if take:
        m["take"] = take
    return m


DELIVER = {"body": {"items": [{"item_id": "i1", "result": "done", "where": "home hero.jpg", "how_verified": "Opened and checked in Safari"},
                              {"item_id": "i2", "result": "done", "how_verified": "Only checked on an iPhone"},
                              {"item_id": "i3", "result": "done", "where": "old/hero-autumn.jpg"}]},
           "at_ms": NOW - 12 * MIN, "event_id": "e_dl"}
CHECK = {"delivery_event_id": "e_dl", "items": [{"item_id": "i1", "verdict": "ok"}, {"item_id": "i2", "verdict": "doubt", "note": "iPad 上没试"},  # zh-ok: asserted by Swift tests
                                                 {"item_id": "i3", "verdict": "ok"}]}
STEPS = [{"event_id": "e_ask_r", "at_ms": NOW - 200 * MIN, "type": "ask.brief", "who": "sender", "by": "clone", "skipped": False},
         {"event_id": "e_ack", "at_ms": NOW - 190 * MIN, "type": "ask.ack", "who": "taker", "by": "clone", "skipped": False},
         {"event_id": "e_acc", "at_ms": NOW - 180 * MIN, "type": "ask.accept", "who": "taker", "skipped": False},
         {"event_id": "e_dl", "at_ms": NOW - 12 * MIN, "type": "ask.deliver", "who": "taker", "skipped": False}]
EVENTS = [{"id": "e_ack", "at": NOW - 190 * MIN, "from": MING, "body": {"type": "ask.ack", "restated": "Replace the header with the winter one, keep the old one"}},
          {"id": "e_dl", "at": NOW - 12 * MIN, "from": MING, "body": {"type": "ask.deliver", "summary": "Header replaced; the old picture moved into the old folder"}}]

TAKEN = matter("ask_t", MING, "taker", "sent", 6, title="Translate the quote into English")
REVIEW = matter("ask_r", MING, "sender", "delivered", 12, page={"deliver": DELIVER, "accept": {"at_ms": NOW - 180 * MIN}}, told={"check": CHECK},
                steps=STEPS, events=EVENTS)
WORKING = matter("ask_w", LI, "sender", "working", 40, title="Add a usage chart to the weekly report", folded={"item_states": {"i1": "done"}},
                 page={"accept": {"at_ms": NOW - 60 * MIN}})
DONE_TAKE = matter("ask_d", MING, "taker", "working", 3, title="Add three FAQ entries",
                   take={"step": "wait_deliver", "checks": [{"item_id": i["item_id"], "verdict": "ok"} for i in ITEMS],
                         "delivery": {"delivery_id": "dl_1", "summary": "The three Q&As are written and placed at the end of the FAQ"}},
                   folded={"item_states": {"i1": "done", "i2": "done", "i3": "done"}})
DRAFT_LOOK = {"draft_id": "dr_look", "to": MING, "stage": "looking", "turn": 1, "said": "Replace the team photo on the About page", "project_name": "261105-website",
              "updated_ms": NOW - 1 * MIN}
DRAFT_ASK = {"draft_id": "dr_ask", "to": MING, "stage": "asking", "turn": 1, "said": "Replace the team photo on the About page", "project_name": "261105-website",
             "updated_ms": NOW - 1 * MIN, "questions": [
                 {"question_id": "q_1", "text": "Which one?", "options": [{"label": "The one from last year's annual meeting", "description": "Has the most people"}, {"label": "The office one"}]},
                 {"question_id": "q_2", "text": "What about the old photo?", "multi": True, "options": [{"label": "Keep in the old folder"}, {"label": "删掉"}]}]}  # zh-ok: asserted by Swift tests
DRAFT_READY = {"draft_id": "dr_ready", "to": MING, "stage": "ready", "turn": 3, "said": "Replace the team photo on the About page", "project_name": "261105-website",
               "updated_ms": NOW - 1 * MIN, "brief": dict(FIELDS, title="Replace the About page team photo", items=ITEMS),
               "mismatches": [{"item_id": "i3", "kind": "invented", "text": "你没说过这条"}]}  # zh-ok: asserted by Swift tests

# More matter states: held secrets, working, rework, checking, mixed review
SECRET_TAKE = matter("ask_s", MING, "taker", "working", 2, title="Add an authentication section to the API docs",
                     take={"step": "wait_deliver", "checks": [{"item_id": i["item_id"], "verdict": "ok"} for i in ITEMS],
                           "delivery": {"delivery_id": "dl_2", "summary": "The authentication section is written; the examples use the test environment"},
                           "held": "looks_like_secret", "held_at": [{"where": "item", "item_id": "i2"}, {"where": "file", "name": "docs/auth.md"}]},
                     folded={"item_states": {"i1": "done", "i2": "done", "i3": "done"}})
DOING_TAKE = matter("ask_g", MING, "taker", "working", 20, title="Add a winter campaign banner to the home page", folded={"item_states": {"i1": "done"}},
                    take={"step": "working"}, told={"ai": {"outcome": "quota", "resets_at": "2026-12-15T06:00:00Z"}})
BACK_TAKE = matter("ask_b", MING, "taker", "working", 8, title="Make annual billing the default on the pricing page",
                   take={"step": "wait_rework"}, folded={"item_states": {"i1": "done", "i2": "done"}, "mark": "rejected"},
                   page={"review": {"body": {"outcome": "reject", "note": "On a phone the annual option is still second", "items": [{"item_id": "i2", "verdict": "not_done"}]}, "at_ms": NOW - 8 * MIN}})
CHECKING = matter("ask_c", LI, "sender", "delivered", 1, title="Add a usage chart to the weekly report", page={"deliver": dict(DELIVER, event_id="e_dl2")},
                  folded={"item_states": {"i1": "done", "i2": "done", "i3": "done"}})
# A screenshot's reference as the core puts it in `evidence` (a small copy of a made-up screen).
THUMB = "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"
SHOT = {"blob_id": "b_1", "file_key": "k", "sha256": "0", "mime": "image/jpeg", "size": 120000, "name": "toolbar.jpg", "thumb_jpeg_b64": THUMB}
DELIVER_SHOTS = {"body": {"items": [dict(DELIVER["body"]["items"][0], evidence=[SHOT, SHOT, SHOT]), dict(DELIVER["body"]["items"][1], evidence=[SHOT]),
                                     DELIVER["body"]["items"][2]]}, "at_ms": NOW - 12 * MIN, "event_id": "e_dl"}
REVIEW_MIXED = matter("ask_m", LI, "sender", "delivered", 30, title="Move the export button back to the top right", page={"deliver": DELIVER_SHOTS},
                      told={"check": {"delivery_event_id": "e_dl", "items": [{"item_id": "i1", "verdict": "ok"}, {"item_id": "i2", "verdict": "missing", "note": "The button is covered on an iPhone"},
                                                                              {"item_id": "i3", "verdict": "doubt", "note": "Could not find the old folder"}]}})
CARDS = {"asks": [TAKEN, REVIEW, WORKING, DONE_TAKE], "drafts": [DRAFT_LOOK]}
WITH_ASKS = dict(READY, cards=CARDS, _asks={"ask_t": TAKEN, "ask_r": REVIEW, "ask_w": WORKING, "ask_d": DONE_TAKE})
MORE_ASKS = dict(READY, cards={"asks": [SECRET_TAKE, DOING_TAKE, BACK_TAKE, CHECKING, REVIEW_MIXED], "drafts": []},
                 _asks={x["ask_id"]: x for x in [SECRET_TAKE, DOING_TAKE, BACK_TAKE, CHECKING, REVIEW_MIXED]})
PROJECTS = [{"id": "p_1", "name": "261105-website", "path": "~/code/site", "git": True, "exists": True},
            {"id": "p_2", "name": "小账本", "path": "~/code/ledger", "git": True, "exists": True},  # zh-ok: asserted by Swift tests
            {"id": "p_3", "name": "报价单", "path": "~/code/quote", "git": False, "exists": True}]  # zh-ok: asserted by Swift tests
# "Finished matters" and "Ignored matters" as people.asks gives them.
PAST = dict(WITH_ASKS, _past={
    "done": [{"ask_id": "ask_x1", "role": "sender", "state": "accepted", "title": "Replace the About page team photo", "at": NOW - 26 * 60 * MIN, "ended_at": NOW - 26 * 60 * MIN},
             {"ask_id": "ask_x2", "role": "taker", "state": "cancelled", "title": "Export old orders", "at": NOW - 3 * 24 * 60 * MIN, "ended_at": NOW - 3 * 24 * 60 * MIN},
             {"ask_id": "ask_x3", "role": "sender", "state": "accepted", "title": "Pricing page copy", "replaced_by": {"peer": LI}, "at": NOW - 5 * 24 * 60 * MIN}],
    "ignored": [{"ask_id": "ask_x4", "role": "taker", "state": "ignored", "title": "Please look over the contract", "due": "2026-12-18", "ignored_at": NOW - 90 * MIN, "at": NOW - 90 * MIN}]})
# Writing a matter: the clone's steps, what it is doing now, answered questions, and what I added.
LOOK_STEPS = [
    {"kind": "say", "at": "x", "text": "First I'll look in 261105-website for the About page and where the photos live."},
    {"kind": "search", "at": "x", "what": "about"},
    {"kind": "read", "at": "x", "file": "src/pages/about.astro"},
    {"kind": "read", "at": "x", "file": "public/images/team/README.md"},
    {"kind": "read", "at": "x", "file": "src/components/TeamPhoto.astro"},
    {"kind": "mine", "at": "x", "text": "By the way, photos must be compressed to under 300 KB"},
    {"kind": "say", "at": "x", "text": "Noted, I'll use it when writing."},
    {"kind": "say", "at": "x", "text": "The About page is src/pages/about.astro and the team photo is public/images/team/2024.jpg. I need to ask you two things first."},
]
DRAFT_ASK["steps"] = LOOK_STEPS
DRAFT_READY["steps"] = LOOK_STEPS + [{"kind": "read", "at": "x", "file": "src/styles/about.css"}, {"kind": "say", "at": "x", "text": "Done, written the way you said and chose."}]
DRAFT_READY["qa"] = [{"text": "Which one?", "picks": ["The one from last year's annual meeting"]}, {"text": "What about the old photo?", "picks": ["Keep in the old folder"]}]
DRAFT_LOOKING = {"draft_id": "dr_looking", "to": MING, "stage": "looking", "turn": 1, "said": "Replace the team photo on the About page", "project_name": "261105-website",
                 "updated_ms": NOW - 1 * MIN, "brief": {"title": "Replace the About page team photo"}, "steps": LOOK_STEPS[:4], "doing": "Looking at src/components/TeamPhoto.astro"}
GIVING = dict(WITH_ASKS, cards={"asks": [], "drafts": [DRAFT_ASK, DRAFT_READY, DRAFT_LOOKING]})
HOME = dict(WITH_REQUEST, cards=CARDS)

MAIN.update({
    "people-9-chat-asks": (state(WITH_ASKS), ARGS + ["-CouchShipPeer", MING], []),
    "people-10-ask-new": (state(WITH_ASKS, projects=PROJECTS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_t"], []),
    "people-11-ask-review": (state(WITH_ASKS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_r"], []),
    "people-12-ask-deliver": (state(WITH_ASKS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_d"], []),
    "people-13-ask-working": (state(WITH_ASKS), ARGS + ["-CouchShipPeer", LI, "-CouchShipPeopleSub", "ask:ask_w"], []),
    "people-14-full": (state(WITH_ASKS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_r:full"], []),
    "people-15-log": (state(WITH_ASKS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_r:log"], []),
    "people-16-give": (state(WITH_ASKS, projects=PROJECTS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "give"], []),
    "people-17-give-ask": (state(GIVING), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "give:dr_ask"], []),
    "people-18-give-ready": (state(GIVING), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "give:dr_ready"], []),
    "people-18b-give-looking": (state(GIVING), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "give:dr_looking"], []),
    "people-25-chat-awake": (state(WITH_ASKS, clone=AWAKE), ARGS + ["-CouchShipPeer", MING], []),
    "people-26-profile-past": (state(PAST, clone=AWAKE), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "profile"], []),
    "people-27-profile-gone": (state(dict(PAST, contacts=[dict(c, reach="unreachable", remark="小明") if c["id"] == MING else c for c in CONTACTS])),  # zh-ok: asserted by Swift tests
                               ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "profile"], []),
    "people-28-past-done": (state(PAST), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "past:done"], []),
    "people-29-past-ignored": (state(PAST), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "past:ignored"], []),
    "people-30-take-secret": (state(MORE_ASKS, clone=AWAKE), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_s"], []),
    "people-31-take-doing": (state(MORE_ASKS, clone=AWAKE), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_g"], []),
    "people-32-take-back": (state(MORE_ASKS, clone=AWAKE), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_b"], []),
    "people-33-review-checking": (state(MORE_ASKS, clone=AWAKE), ARGS + ["-CouchShipPeer", LI, "-CouchShipPeopleSub", "ask:ask_c"], []),
    "people-34-review-mixed": (state(MORE_ASKS, clone=AWAKE), ARGS + ["-CouchShipPeer", LI, "-CouchShipPeopleSub", "ask:ask_m"], []),
    "people-19-home": (state(HOME), ["-CouchShipOpenMain"], []),
})
# A matter with pictures and files: two chosen on the page, a written one waiting to send, and a received one (`_path` and `_give_files` are for screenshots only; the core fetches the real ones).
def _files():
    """Two made-up files beside this run: a picture drawn here and a PDF by name."""
    import pathlib, struct, tempfile, zlib
    d = pathlib.Path(tempfile.gettempdir()) / "cs-shot-files"
    d.mkdir(exist_ok=True)
    w, h = 320, 240
    rows = b"".join(b"\0" + bytes(v for x in range(w) for v in ((255, 250, 244) if y > 60 else (240, 120, 50) if x < 200 else (250, 200, 160))) for y in range(h))
    chunk = lambda t, b: struct.pack(">I", len(b)) + t + b + struct.pack(">I", zlib.crc32(t + b))
    png = d / "home-screenshot.png"
    png.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
    pdf = d / "quote.pdf"
    pdf.write_bytes(b"%PDF-1.4\n" + b"0" * 250_000)
    return [png, pdf]


SHOT_FILES = _files()
ATTACHED = [{"blob_id": f"b_{i:024d}", "name": p.name, "mime": m, "size": p.stat().st_size, "_path": str(p)}
            for i, (p, m) in enumerate(zip(SHOT_FILES, ["image/png", "application/pdf"]))]


def with_files(people):
    p = copy.deepcopy(people)
    p["_give_files"] = [str(x) for x in SHOT_FILES]
    for d in p.get("cards", {}).get("drafts", []):
        if d.get("stage") == "ready":
            d["brief"]["attachments"] = ATTACHED
    for a in list(p.get("_asks", {}).values()) + p.get("cards", {}).get("asks", []):
        if a.get("ask_id") == "ask_t":
            a["folded"]["fields"]["attachments"] = ATTACHED
    return p


MAIN.update({
    "people-35-give-files": (state(with_files(WITH_ASKS), projects=PROJECTS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "give"], []),
    "people-36-ready-files": (state(with_files(GIVING)), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "give:dr_ready"], []),
    "people-37-taken-files": (state(with_files(WITH_ASKS), projects=PROJECTS), ARGS + ["-CouchShipPeer", MING, "-CouchShipPeopleSub", "ask:ask_t"], []),
})
MINI = {"people-mini": (state(HOME), [], [])}
