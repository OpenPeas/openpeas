#!/usr/bin/env python3
"""Tuning the Mac app's looks in the real app (README.md).

  tune.py prep      copies the sources into ../.tune, ready to be tuned, and writes the Xcode project for them
  tune.py run       opens the app (built already) and follows the sources: a change is in the open window in seconds
  tune.py check     every number in knobs.py is found in the sources
Building itself is left to whoever runs it (the machine takes one build at a time): see README.md."""
import importlib, json, os, plistlib, re, shutil, signal, subprocess, sys, time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import knobs
from swift_parts import Restart, patch

MAC = HERE.parent
REAL, OUT = MAC / "CouchShip", MAC / ".tune"
SRC, RUN, DD = OUT / "src", OUT / "run", OUT / "dd"
APP = DD / "Build/Products/Debug/CouchShipTune.app"
SKIP = {"CouchShipApp.swift", "Previews.swift"}
NUM = r"-?\d+(?:\.\d+)?"
RGB = r"Color\(red: [^()]*\)"


def pattern(x):
    one = {"number": NUM, "color": r"0x[0-9A-Fa-f]{6}", "rgb": RGB}[x["kind"]]
    out = re.escape(x["at"]).replace(re.escape("{*}"), f"(?:{one if x['kind'] != 'number' else NUM})").replace(re.escape("{}"), f"({one})")
    return re.compile(out)


def spots(x, text, strict=False):
    """Where the number stands; nowhere, when the line it is in is another one now: it is not in the panel until knobs.py says so."""
    got = [m.span(1) for m in pattern(x).finditer(text)]
    if len(got) != x["times"]:
        if not strict:
            return []
        raise SystemExit(f"knobs.py: \"{x['id']}\" found {len(got)} time(s) in {x['file']}, expected {x['times']}")
    return got


def read(x, t):
    if x["kind"] == "number":
        return float(t)
    if x["kind"] == "color":
        return int(t, 16)
    r, g, b = (round(eval(v, {"__builtins__": {}}) * 255) for v in re.findall(r": ([\d. /]+)", t))
    return r << 16 | g << 8 | b


def write(x, v):
    if x["kind"] == "number":
        return f"{round(v, 4):g}"
    v = int(v)
    if x["kind"] == "color":
        return f"0x{v:06X}"
    part = lambda n: {0: "0", 255: "1"}.get(n, f"{n} / 255")
    return f"Color(red: {part(v >> 16 & 255)}, green: {part(v >> 8 & 255)}, blue: {part(v & 255)})"


def instrument(name, text):
    """The source as it is compiled here: its numbers read from the panel, every body drawn again when something changed."""
    at = []
    for x in knobs.KNOBS:
        if x["file"] == name:
            call = {"number": "Tune.v", "color": "Tune.hex", "rgb": "Tune.rgb"}[x["kind"]]
            at += [(a, b, f'{call}("{x["id"]}")') for a, b in spots(x, text)]
    for a, b, new in sorted(at, reverse=True):
        text = text[:a] + new + text[b:]
    text = re.sub(r"((?:var body: some View|func body\(content: Content\) -> some View|func makeBody\(configuration: Configuration\) -> some View) \{)", r"\1 let _ = Tune.gen;", text)
    for old, new in EDITS.get(name, []):
        if not re.search(old, text):
            raise SystemExit(f"tune.py: {name} does not contain {old}")
        text = re.sub(old, new, text)
    return text


# What is different here from the app, besides the numbers.
EDITS = {
    "CoreClient.swift": [(r"(func action\(json body: Data, timeout: Double = 30\) async throws -> \[String: Any\] \{)",
                          r"\1\n        if let d = await Tune.gate(body) { return (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:] }\n        return")],
    "CloneSetupParts.swift": [
        (r"static let (clone\w+) = (pair\(.*\))", r"static var \1: Color { \2 }"),
        (r"static let (move|hover) = (Animation\..*)", r"static var \1: Animation { Tune.slow(\2) }"),
        (r"static let posed = .*", "@MainActor static var posed: Bool { Tune.posed }"),
        (r"else \{ Breath\(owner: owner, look: look\) \}", "else { Breath(owner: owner, look: look).id(Tune.breath) }"),
        (r"\.animation\((Motion\.reduce \? .*?), value: look\)", r".animation(Tune.slow(\1), value: look)"),
    ],
    "CloneSetupPage.swift": [(r"\.animation\((\.easeOut\(.*?\)\.delay\(after.*?\)), value: (up|lit)\)", r".animation(Tune.slow(\1), value: \2)")],
    "CloneSetupPoster.swift": [(r"\.animation\((\.timingCurve\(.*\)), value: up\)", r".animation(Tune.slow(\1), value: up)")],
}


def sources():
    return {f.name: instrument(f.name, f.read_text()) for f in sorted(REAL.glob("*.swift")) if f.name not in SKIP}


def put(path, text):
    if not path.exists() or path.read_text() != text:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)


def put_knobs():
    out = []
    for x in knobs.KNOBS:
        text = (REAL / x["file"]).read_text()
        at = spots(x, text)
        if not at:
            print(f"  Dropping \"{x['id']}\" from the panel first: that line was changed", flush=True)
            continue
        a, b = at[0]
        out.append({"id": x["id"], "group": x["group"], "name": x["name"].strip(), "on": x["on"], "kind": x["kind"], "min": x["min"], "max": x["max"],
                    "step": x["step"], "value": read(x, text[a:b]), "again": x["again"]})
    put(RUN / "knobs.json", json.dumps(out, ensure_ascii=False))


def put_samples():
    got = json.loads(subprocess.run([sys.executable, str(MAC / "scripts/dump_scenarios.py")], capture_output=True, check=True, text=True).stdout)["main"]
    names = json.loads((HERE / "screens.json").read_text())
    put(RUN / "samples.json", json.dumps([{"id": "clone-" + i, "name": n, "state": got["clone-" + i]["state"], "args": got["clone-" + i].get("args", [])} for i, n in names.items()], ensure_ascii=False))
    put(RUN / "face.svg", re.search(r"<svg.*?</svg>", (MAC / "CouchShipTests/LayoutSweepTests.swift").read_text(), re.S).group(0))


def prep():
    RUN.mkdir(parents=True, exist_ok=True)
    now = sources()
    for f in SRC.glob("*.swift"):
        if f.name not in now:
            f.unlink()
    for n, t in now.items():
        put(SRC / n, t)
    put_knobs()
    put_samples()
    info = {"path": "Info.plist", "properties": {"CFBundleDisplayName": "CouchShip Tune", "CFBundleLocalizations": ["en", "zh-Hans", "ja", "ko", "fr", "es"], "CFBundleDevelopmentRegion": "en"}}
    put(OUT / "project.yml", json.dumps({
        "name": "CouchShipTune",
        "options": {"deploymentTarget": {"macOS": "14.0"}},
        "packages": {"Sparkle": {"url": "https://github.com/sparkle-project/Sparkle", "exactVersion": "2.10.1"}, "SwiftTerm": {"path": "../Vendor/SwiftTerm"}},
        "targets": {"CouchShipTune": {
            "type": "application", "platform": "macOS", "info": info,
            "sources": [{"path": "src"}, {"path": "../Tune/Tune.swift"}, {"path": "../CouchShip", "excludes": ["**/*.swift", "Info.plist"]}],
            "dependencies": [{"package": "Sparkle"}, {"package": "SwiftTerm"}],
            "settings": {"base": {
                "PRODUCT_BUNDLE_IDENTIFIER": "com.couchship.tune", "PRODUCT_NAME": "CouchShipTune", "PRODUCT_MODULE_NAME": "CouchShip", "SWIFT_VERSION": "6.0",
                "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon", "CODE_SIGN_IDENTITY": "-", "CODE_SIGN_STYLE": "Manual", "ENABLE_APP_SANDBOX": "NO", "ENABLE_HARDENED_RUNTIME": "NO",
                "ENABLE_DEBUG_DYLIB": "NO", "DEAD_CODE_STRIPPING": "NO", "SWIFT_OPTIMIZATION_LEVEL": "-Onone", "ONLY_ACTIVE_ARCH": "YES",
                # Every function can be changed for another while the app runs.
                "OTHER_SWIFT_FLAGS": "$(inherited) -Xfrontend -enable-implicit-dynamic -Xfrontend -enable-private-imports",
                "OTHER_LDFLAGS": "$(inherited) -Xlinker -export_dynamic"}}}}}, ensure_ascii=False, indent=1))
    subprocess.run(["xcodegen", "-q", "--spec", str(OUT / "project.yml"), "--project", str(OUT)], check=True)


seq = int(time.time() * 1000)


def say(text, bad=False, so=None):
    global seq
    seq += 1
    print(("✗ " if bad else "· ") + text, flush=True)
    t = RUN / "said.tmp"
    t.write_text(json.dumps({"n": seq, "text": text, "bad": bad, **({"patch": str(so)} if so else {})}, ensure_ascii=False))
    t.replace(RUN / "said.json")


def swift_flags():
    mods = DD / "Build/Intermediates.noindex/CouchShipTune.build/Debug/CouchShipTune.build/Objects-normal/arm64"
    prod = DD / "Build/Products/Debug"
    sdk = subprocess.run(["xcrun", "--show-sdk-path"], capture_output=True, text=True, check=True).stdout.strip()
    return ["xcrun", "swiftc", "-swift-version", "6", "-Onone", "-target", "arm64-apple-macos14.0", "-sdk", sdk, "-I", str(mods), "-I", str(prod), "-F", str(prod), "-F", str(prod / "PackageFrameworks"),
            "-emit-library", "-Xlinker", "-undefined", "-Xlinker", "dynamic_lookup", "-suppress-warnings"]


def build_patch(base, now, n, swapped):
    """One library with everything that is different from the app as built; None: nothing is."""
    d = RUN / "patch"
    d.mkdir(exist_ok=True)
    files = []
    for name in now:
        if now[name] == base.get(name) and not swapped.get(name):
            continue
        body = patch(base[name], now[name], n, swapped.setdefault(name, set())) if name in base else now[name]
        if not body:
            continue
        imports = sorted(set(re.findall(r"^import .*$", now[name], re.M)))
        f = d / f"p{n}_{name}"
        f.write_text(f'@_private(sourceFile: "{name}") import CouchShip\n' + "\n".join(imports) + "\n\n" + body + "\n")
        files.append(f)
    if not files:
        return None
    so = d / f"p{n}.dylib"
    r = subprocess.run(swift_flags() + ["-module-name", f"P{n}", "-o", str(so)] + [str(f) for f in files], capture_output=True, text=True, cwd=d)
    if r.returncode:
        raise SyntaxError("\n".join(x for x in r.stderr.splitlines() if "error:" in x)[:1500] or r.stderr[-1500:])
    return so


def keep():
    """Keep: the numbers picked go into the sources themselves."""
    f = RUN / "picked.json"
    picked = json.loads(f.read_text())
    f.unlink()
    for x in knobs.KNOBS:
        if x["id"] in picked:
            p = REAL / x["file"]
            text = p.read_text()
            for a, b in reversed(spots(x, text)):
                text = text[:a] + write(x, picked[x["id"]]) + text[b:]
            p.write_text(text)
            print(f"  Saved {x['id']} = {write(x, picked[x['id']])}", flush=True)
    put_knobs()
    say(f"Saved {len(picked)} value(s)")


def stamp():
    return {f: f.stat().st_mtime_ns for f in [*REAL.glob("*.swift"), HERE / "knobs.py"]}


def run():
    if not APP.exists():
        raise SystemExit("Not built yet, see README.md")
    shutil.rmtree(RUN / "patch", ignore_errors=True)
    (RUN / "picked.json").unlink(missing_ok=True)
    base = {f.name: f.read_text() for f in SRC.glob("*.swift")}
    put_knobs()
    put_samples()
    with open(Path.home() / "Applications/CouchShip.app/Contents/Info.plist", "rb") as f:
        version = plistlib.load(f)["CFBundleShortVersionString"]
    say("What you see is the code as it is now")
    env = {**os.environ, "TUNE_DIR": str(RUN), "TUNE_VERSION": version}
    env.pop("COUCHSHIP_DATA_DIR", None)
    app = subprocess.Popen([str(APP / "Contents/MacOS/CouchShipTune"), "-AppleLanguages", "(zh-Hans)"], env=env)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    swapped = {}
    n, was, last = 0, None, {k: v for k, v in base.items()}
    try:
        while app.poll() is None:
            if (RUN / "picked.json").exists():
                keep()
            s = stamp()
            if s == was:
                time.sleep(0.2)
                continue
            was = s
            at = time.time()
            try:
                importlib.reload(knobs)  # a number added to the panel while it is open
                now = sources()
                put_knobs()
                if now == last:
                    if n:
                        say("Values applied at " + time.strftime("%H:%M:%S"))
                    continue
                n += 1
                say("Applying the new look…")
                so = build_patch(base, now, n, swapped)
                last = now
                say(f"Applied at {time.strftime('%H:%M:%S')} (took {time.time() - at:.1f} s)", so=so)
            except Restart as e:
                last = None
                say("This change needs the window reopened to show", bad=True)
                print("  Needs a rebuild: " + str(e), flush=True)
            except (SyntaxError, ValueError, SystemExit) as e:
                last = None
                say("This edit did not compile; the window still shows the previous look", bad=True)
                print(e, flush=True)
    finally:
        if app.poll() is None:
            app.terminate()


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else ""
    if what == "check":
        for x in knobs.KNOBS:
            spots(x, (REAL / x["file"]).read_text(), strict=True)
        sources()
        print(len(knobs.KNOBS), "knob(s) all found")
    elif what in ("prep", "run"):
        globals()[what]()
    else:
        raise SystemExit(__doc__)
