#!/usr/bin/env python3
"""Screenshots of the Mac UI against the fake core.

For each scenario: write its state, start `couchship-fake-core` on a private socket, launch the
Debug app pointed at it (COUCHSHIP_DATA_DIR), open the mini window or the main window, and capture
only CouchShip's window (`screencapture -l`), light and dark. Nothing else on the screen is touched
and the mouse is not moved.

  python3 apps/desktop/mac/scripts/shots.py mini            # every mini scenario
  python3 apps/desktop/mac/scripts/shots.py mini busy quiet # some of them
  python3 apps/desktop/mac/scripts/shots.py main decide     # main window pages

Scenarios live in scenarios.py next to this file; the app is the Debug build in DerivedData.
"""
import importlib.util, json, os, pathlib, shutil, subprocess, sys, tempfile, time

FAILED = []  # any shot that did not come out makes the run exit 1

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[3]
DD = pathlib.Path(os.environ.get("CS_DD", str(pathlib.Path.home() / "Library/Developer/CouchShipDD")))
APP = DD / "Build/Products/Debug/CouchShip.app/Contents/MacOS/CouchShip"
FAKE = ROOT / "target/debug/couchship-fake-core"
WINID = pathlib.Path.home() / "Library/Developer/winid"
OUT = ROOT / "docs/screenshots"
LANG = os.environ.get("SHOT_LANG", "zh-Hans")

# scenarios.py, plus one scenarios_<page>.py per page (each with its own MINI / MAIN dicts).
class _All:
    MINI, MAIN = {}, {}
sc = _All()
for f in sorted(HERE.glob("scenarios*.py")):
    spec = importlib.util.spec_from_file_location(f.stem, f)
    m = importlib.util.module_from_spec(spec)
    import sys as _s
    _s.modules[f.stem] = m
    spec.loader.exec_module(m)
    sc.MINI.update(getattr(m, "MINI", {}))
    sc.MAIN.update(getattr(m, "MAIN", {}))


def shoot(kind, name, state, args, size=None, appearance="light", wait=2.5):
    d = pathlib.Path(tempfile.mkdtemp(prefix="cs-shot-", dir="/tmp"))
    (d / "run").mkdir()
    st = d / "state.json"
    st.write_text(json.dumps(state))
    fake = subprocess.Popen([str(FAKE), "--socket", str(d / "run/ui.sock"), "--state", str(st),
                             "--actions", str(d / "actions.jsonl")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    env = dict(os.environ, COUCHSHIP_DATA_DIR=str(d))
    extra = ["-CouchShipAppearance", appearance, "-AppleLanguages", f"({LANG})"] + args
    if size:
        extra += ["-CouchShipSize", f"{size[0]}x{size[1]}"]
    app = subprocess.Popen([str(APP)] + extra, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        time.sleep(wait)
        # This app's windows only: other CouchShip copies may be open (parallel worktrees).
        ids = subprocess.run([str(WINID), str(app.pid)], capture_output=True, text=True).stdout.split()
        if not ids:
            print(f"  {name}: no window  FAIL")
            FAILED.append(f"{name} {appearance} {size or ''}: no window")
            return None
        folder = OUT / f"mac-{kind}"
        folder.mkdir(parents=True, exist_ok=True)
        suffix = "" if appearance == "light" else "-dark"
        tag = (f"-{size[0]}x{size[1]}" if size else "") + ("" if LANG == "zh-Hans" else f"-{LANG}")
        path = folder / f"{name}{suffix}{tag}.png"
        subprocess.run(["screencapture", "-x", "-o", "-l", ids[0], str(path)], check=True)
        width = pixel_width(path)
        # At least the asked size (Retina doubles it); a blank or tiny capture means the wrong window.
        if width < (size[0] if size else 300):
            print(f"  {path.relative_to(ROOT)}: {width} px wide  FAIL")
            FAILED.append(f"{name} {appearance} {size or ''}: {width} px wide")
            return None
        print(f"  {path.relative_to(ROOT)}")
        return path
    finally:
        app.terminate()
        fake.terminate()
        app.wait(5)
        fake.wait(5)
        shutil.rmtree(d, ignore_errors=True)


def pixel_width(path):
    out = subprocess.run(["sips", "-g", "pixelWidth", str(path)], capture_output=True, text=True).stdout
    try:
        return int(out.split()[-1])
    except (IndexError, ValueError):
        return 0


def gui_lock():
    """One GUI user at a time on this Mac (screenshots and real-window tests find windows by the
    app's name): /tmp/cs-gui.lock, waited for."""
    while True:
        try:
            os.mkdir("/tmp/cs-gui.lock")
            open("/tmp/cs-gui.lock/pid", "w").write(str(os.getpid()))
            return
        except FileExistsError:
            try:
                owner = int(open("/tmp/cs-gui.lock/pid").read())
                os.kill(owner, 0)
            except (OSError, ValueError):
                shutil.rmtree("/tmp/cs-gui.lock", ignore_errors=True)
                continue
            time.sleep(2)


def main():
    gui_lock()
    try:
        run()
        if FAILED:
            print("FAILED:\n  " + "\n  ".join(FAILED))
            sys.exit(1)
    finally:
        try:
            if int(open("/tmp/cs-gui.lock/pid").read()) == os.getpid():
                shutil.rmtree("/tmp/cs-gui.lock", ignore_errors=True)
        except (OSError, ValueError):
            pass


def run():
    kind = sys.argv[1] if len(sys.argv) > 1 else "mini"
    table = sc.MINI if kind == "mini" else sc.MAIN
    names = sys.argv[2:] or list(table)
    unknown = [n for n in names if n not in table]
    if unknown:
        sys.exit(f"no such {kind} scenario: {', '.join(unknown)}")
    # SHOT_LIGHT_ONLY=1: light only (a first look, or a language pass where dark adds nothing).
    looks = ["light"] if os.environ.get("SHOT_LIGHT_ONLY") else ["light", "dark"]
    for n in names:
        state, args, sizes = table[n]
        for app in looks:
            shoot(kind, n, state(), args, appearance=app)
        for s in sizes:
            for app in looks:
                shoot(kind, n, state(), args, size=s, appearance=app)


main()
