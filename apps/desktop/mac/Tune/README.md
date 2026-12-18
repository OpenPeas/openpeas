# Tune the UI in the real app

A tool for your own use: it opens the window you want to tune, connects to the running core (a real account), and shows a panel beside it for dragging values. Edit `CouchShip/*.swift` and the open window updates in under a second. It is not part of the shipped app: it runs from a copy of the code (`../.tune`, not in git).

```sh
Tune/build.sh                 # Build once (heavy: one at a time per machine); rebuild after changing Tune.swift, stored properties or init
python3 Tune/tune.py run      # Open it and watch the code; it stops when the app quits
python3 Tune/tune.py check    # Every value in knobs.py can be found in the code
```

- **Do not take over someone's desktop**: opening brings it to the front, so ask first; while someone is using it, do not close, reopen or experiment with it.
- `knobs.py`: the values that can be dragged, one per line (write what that line of code looks like; `{}` is the number to drag). You can add lines while it runs.
- `screens.json`: the name of each sample screen; the samples themselves come from `scripts/scenarios_clone.py`.
- "Look only" is the default: everything clicked in the window is blocked at `CoreClient.action`, except reading your own avatar.
- How it works: the whole app is compiled so every function can be replaced (`-enable-implicit-dynamic`); `swift_parts.py` finds which functions changed and compiles only those into a small library that is loaded in.
- "Keep these" edits the code in `CouchShip/` directly; review `git diff` yourself before committing.
- Delete `../.tune/dd` when done.
