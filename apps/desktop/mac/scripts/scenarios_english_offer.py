"""What no other scenario shows — a window's offer of a
separate task (and the one only the computer can answer), "Do it back at the computer", a one-line command with "Run" and a code box's
copy button in the conversation, the new task page with helpers, Chrome and the official modes. Data as in the other
tables (made up)."""
from scenarios import iso, mbase
from scenarios_phone_look import OPEN, MINI_OPEN, T1, TALK, home, mini, page, talk
from scenarios_newtask import newtask

PROMPT = "Move the export into a queued job: the button stays the same and goes to \"Preparing\" when clicked, and an email goes to the person who ordered when it is done; large orders (over ten thousand rows) are written in batches; add tests for the queue and the email."


def proposal(wait=False, task_id="t1"):
    c = {"id": "pr1", "kind": "question", "closing": True, "task_id": task_id, "since": iso(2), "question": "Start a separate task?",
         "options": [] if wait else [{"id": "0", "label": "Start", "app": "new_task"}, {"id": "1", "label": "Here", "app": "here"}, {"id": "2", "label": "No", "app": "drop"}],
         "proposal": {"title": "Move the CSV export into a background job so large orders no longer time out", "prompt": PROMPT, "worktree": True, **({"wait": True} if wait else {})}, "answer_here": not wait}
    return c


def at_computer(task_id="t1"):
    return {"id": "ac1", "kind": "question", "closing": True, "task_id": task_id, "since": iso(1), "question": "Sign in",
            "options": [{"id": "ok", "label": "OK"}], "answer_here": True,
            "at_computer": {"what": "Sign in to App Store Connect in Chrome on the computer", "why": "Signing in needs your password and phone verification code, and Claude cannot enter them for you."}}


RUN_TEXT = """The tests pass, but the push is up to you: pushing from this computer needs your key.

Run this one in the terminal:

```bash
git push origin claude/home-top-row-compact-2026-12-08
```

Or type `! npm run lint -- --fix` in the conversation to have it fix the formatting on the way.

Many files changed; the full list:

```text
apps/mobile/src/screens/pane/HomeRows.tsx
apps/mobile/src/screens/pane/PaneScreen.tsx
apps/mobile/src/i18n/locales/en.json
```"""


def talk_run():
    d = talk()
    m = d["detail"]["messages"]
    d["detail"]["messages"] = m[:6] + [{"who": "claude", "text": RUN_TEXT, "at": iso(20)}, {"who": "note", "kind": "turn", "outcome": "done", "ms": 9 * 60 * 1000, "at": iso(20)}]
    return page(detail=d, busy=False)


def newtask_full():
    s = newtask()
    c = s["mini"]["computer"]
    c.update(new_task_mode="auto", modes=["default", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk"], new_task_chrome=False,
             agents=[{"name": n} for n in ["claude", "claude-code-guide", "Explore", "general-purpose", "Plan", "statusline-setup", "web-fetch"]],
             commands=[{"name": n} for n in ["compact", "usage", "context", "rename", "recap", "clear", "code-review", "simplify"]])
    return s


def model_window():
    s = talk_run()
    s["mini"]["tasks"][0].update(model_window_differs=True)
    return s


MAIN = {
    "e1208-home-proposal": (lambda: home(proposal(task_id="t1")), OPEN, [(552, 900)]),
    "e1208-home-atcomputer": (lambda: home(at_computer()), OPEN, [(552, 900)]),
    "e1208-talk-proposal": (lambda: page(card=proposal()), T1, TALK),
    "e1208-talk-proposal-wait": (lambda: page(card=proposal(wait=True)), T1, TALK),
    "e1208-talk-atcomputer": (lambda: page(card=at_computer()), T1, TALK),
    "e1208-talk-run": (talk_run, T1, TALK + [(552, 1500)]),
    "e1208-talk-model-window": (model_window, T1, TALK),
    "e1208-newtask": (newtask_full, ["-CouchShipOpenMain", "-CouchShipPage", "new"], []),
}

MINI = {
    "e1208-mini-proposal": (lambda: mini(proposal(task_id="t1"), put_off=False), MINI_OPEN, []),
    "e1208-mini-atcomputer": (lambda: mini(at_computer(), put_off=False), MINI_OPEN, []),
    "e1208-mini-new": (newtask_full, ["-CouchShipOpenMini", "-CouchShipMiniPage", "new"], []),
}
