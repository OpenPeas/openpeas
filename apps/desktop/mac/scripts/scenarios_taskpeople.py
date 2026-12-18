"""People in a task (contacts, part four): the bubbles and matter cards of people on the conversation page, the list and hints for a leading @ in the message box, and holding back from sending.
Everything made up. Loaded by shots.py and the layout sweep (LayoutSweepTests)."""
import copy
from scenarios import NOW, iso, task, mbase
from scenarios_people import READY, person, said, MING, LI, ZHAO

OPEN = ["-CouchShipOpenMain"]
T1 = OPEN + ["-CouchShipPage", "task", "-CouchShipTask", "t1"]


def ms(min_ago):
    return int((NOW - min_ago * 60) * 1000)


TASKS = [task(1, "Add search to the contacts page", "couchship", busy=False, quiet=2,
              people=[{"peer": MING, "scope": "window"}, {"peer": LI, "scope": "project"}]),
         task(2, "Swap the home page picture", "couchship", busy=False, quiet=30, people=[{"peer": LI, "scope": "project"}])]

DETAIL = {"task_id": "t1", "started_at": iso(60), "earlier": 0, "past": "read", "commands": [],
          "messages": [{"who": "you", "text": "Ming Wang takes the contacts row; needed by Friday.", "at": iso(50)},
                       {"who": "claude", "text": "Before handing it to Ming Wang, 2 things need your decision. I wrote it as you ticked; take a look before sending.", "at": iso(48)},
                       {"who": "you", "text": "Put the search box above the list, Chinese first.", "at": iso(20)},
                       {"who": "claude", "text": "OK, the search box is at the top of the list and only matches Chinese names and emails for now. I ran the tests after the change and they pass.", "at": iso(18)}]}

VIEW = {"ok": True,
        "here": [{"peer": MING, "scope": "window"}, {"peer": LI, "scope": "project"}],
        "out": {},
        "talk": [{"id": "pm1", "who": "me", "kind": "text", "type": "chat.say", "text": "I've sent you how the list looks; ask me directly if anything is unclear", "at": ms(30), "peer": MING, "ask_id": "ask_1", "state": "sent"},
                 {"id": "pm2", "who": "them", "kind": "text", "type": "chat.say", "text": "Got it, should search also match emails?", "at": ms(25), "peer": MING, "ask_id": "ask_1"}],
        "asks": [{"ask_id": "ask_1", "peer": MING, "role": "sender", "state": "working", "title": "联系人这一行", "items": 4, "done": 1,  # zh-ok: asserted by Swift tests
                  "at": ms(28), "sent_at": ms(45)},
                 {"ask_id": "ask_2", "peer": LI, "role": "sender", "state": "delivered", "title": "导出按钮", "items": 4, "done": 3,  # zh-ok: asserted by Swift tests
                  "at": ms(5), "sent_at": ms(300)}],
        "drafts": []}

VIEW_DRAFT = dict(VIEW, drafts=[{"draft_id": "dr_1", "to": ZHAO, "stage": "ready", "updated_ms": ms(1), "adds_to_window": True,
                                 "brief": {"title": "Empty page for search results", "one_line": "When nobody is found, show a sentence and \"Add contact\".", "items": [{}, {}, {}],
                                           "estimate": "半天", "your_choices": [{}, {}]}}])  # zh-ok: asserted by Swift tests


def state(view, draft=None):
    def f():
        s = mbase([], tasks=TASKS, main={"page": "task", "task_id": "t1", "detail": copy.deepcopy(DETAIL)})
        s["people"] = dict(copy.deepcopy(READY), _task={"t1": copy.deepcopy(view)})
        return s
    return f


MAIN = {
    # People bubbles carry avatar and source; a matter in progress folds to one line with a progress ring; a delivered one opens for you to check.
    "taskpeople-1-talk": (state(VIEW), T1, [(940, 900), (552, 900)]),
    # Written and waiting for you to send; sending adds him to this window.
    "taskpeople-2-draft": (state(VIEW_DRAFT), T1, [(940, 1000)]),
    # A leading @ in the message box pops up the people in this window above it.
    "taskpeople-3-at": (state(VIEW), T1 + ["-CouchShipComposerText", "@"], [(940, 900)]),
    # Person picked: says it goes to them in person and which matter it hangs on, the model picker folds away.
    "taskpeople-4-to": (state(VIEW), T1 + ["-CouchShipComposerText", "@Ming Wang search matches Chinese names first"], [(940, 900)]),
}
