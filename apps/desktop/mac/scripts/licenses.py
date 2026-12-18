#!/usr/bin/env python3
"""Writes apps/desktop/mac/CouchShip/Licenses.txt: the open-source pieces the Mac app ships
(settings › about › open-source licenses): the Rust core's crates from Cargo.lock with each one's license from
its Cargo.toml in the local cargo registry, and the app's own Swift packages (none besides Apple's
frameworks yet; Sparkle is added by the release build). Run after Cargo.lock changes:
`python3 apps/desktop/mac/scripts/licenses.py`.
"""
import glob, os, pathlib, re

ROOT = pathlib.Path(__file__).resolve().parents[4]
OUT = ROOT / "apps/desktop/mac/CouchShip/Licenses.txt"
REG = os.path.expanduser("~/.cargo/registry/src")

# A crate whose source is not on this machine keeps the license the list already has for it.
kept = {m[1]: m[2] for m in re.finditer(r"^(\S+) +\S+ +(.+)$", OUT.read_text(), re.M)} if OUT.exists() else {}

rows = []
for block in (ROOT / "Cargo.lock").read_text().split("[[package]]")[1:]:
    get = lambda k: (re.search(rf'^{k} = "([^"]*)"', block, re.M) or [None, None])[1]
    name, ver = get("name"), get("version")
    if not name or not get("source"):
        continue  # the workspace's own crates
    lic = kept.get(name, "see crate")
    for d in glob.glob(f"{REG}/*/{name}-{ver}/Cargo.toml"):
        m = re.search(r'^license = "([^"]*)"', open(d, encoding="utf-8").read(), re.M)
        if m:
            lic = m.group(1)
        break
    rows.append((name, ver, lic))

extra = [("Sparkle", "2.x", "MIT (added with the release build)"), ("SwiftTerm", "1.18.0", "MIT"),
         # The model helper (apps/desktop/helper/build.sh, 2026-12-07); full texts in
         # Contents/Resources/helper/LICENSES.txt.
         ("Node.js", "24.23.0", "MIT and others (Apple chips only)"),
         ("@anthropic-ai/claude-agent-sdk", "0.3.337", "Anthropic Commercial Terms (not open source)")]
lines = ["CouchShip for Mac — open source components", "",
         "CouchShip itself is open source. It ships these components, under their own licenses:", ""]
w = max(len(n) for n, _, _ in rows + extra)
for n, v, l in sorted(rows + extra, key=lambda r: r[0].lower()):
    lines.append(f"{n.ljust(w)}  {v:<10}  {l}")
OUT.write_text("\n".join(lines) + "\n")
print(f"{len(rows) + len(extra)} components → {OUT.relative_to(ROOT)}")
