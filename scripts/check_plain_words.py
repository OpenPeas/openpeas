#!/usr/bin/env python3
"""No developer jargon in UI text.

Checks the Mac string tables (the English and Chinese columns of apps/desktop/mac/strings/*.py) and the
phone's language files (apps/mobile/src/i18n/locales/en.json, zh-CN.json). The word list and the
exceptions are in scripts/plain_words.json. Lists every hit and exits 1 if there is any.

  python3 scripts/check_plain_words.py            check everything
  python3 scripts/check_plain_words.py --staged   before a commit: only if staged changes touch a language file
  python3 scripts/check_plain_words.py --mac / --mobile   check one side only
"""
import importlib.util
import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORDS = json.loads((ROOT / "scripts" / "plain_words.json").read_text())
MAC = ROOT / "apps" / "desktop" / "mac" / "strings"
MOBILE = ROOT / "apps" / "mobile" / "src" / "i18n" / "locales"


def zh_pattern(w):
    # ASCII words need word edges ("main" must not hit "domain"); Chinese is a plain substring.
    return re.compile(rf"(?<![A-Za-z]){re.escape(w)}(?![A-Za-z])") if w.isascii() else re.compile(re.escape(w))


ZH = [(w, zh_pattern(w)) for w in WORDS["zh"]]
EN = [(w, re.compile(w, re.I)) for w in WORDS["en"]]


def allowed(side, key):
    for k in WORDS["allow"].get(side, {}):
        if k == key or (k.endswith("*") and key.startswith(k[:-1])):
            return True
    return False


PLACEHOLDER = re.compile(r"\{\{[^}]*\}\}|%(?:\d+\$)?(?:@|lld|ld|d)")


def hits(text, pats):
    # Placeholders are filled at run time ({{branch}}, %@): their names are not words on screen.
    text = PLACEHOLDER.sub(" ", text)
    return [w for w, p in pats if p.search(text)]


def mac_rows():
    for f in sorted(MAC.glob("*.py")):
        if f.name == "build.py":
            continue
        spec = importlib.util.spec_from_file_location(f.stem, f)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        for r in m.ROWS:
            yield f.name, r[0], r[2], r[1]
        # Plural tables keep English forms apart (plurals.py PLURALS: key → {lang: text}).
        for k, forms in getattr(m, "PLURALS", {}).items():
            yield f.name, k, forms.get("zh-Hans", ""), forms.get("en", "")


def flat(o, p=""):
    if isinstance(o, dict):
        for k, v in o.items():
            yield from flat(v, f"{p}.{k}" if p else k)
    elif isinstance(o, str):
        yield p, o


def check_mac():
    bad = []
    for f, key, zh, en in mac_rows():
        if allowed("mac", key):
            continue
        for lang, text, pats in (("zh", zh, ZH), ("en", en, EN)):
            for w in hits(text, pats):
                bad.append(f"Mac {f} {key} [{lang}] \"{w}\": {text}")
    return bad


def check_mobile():
    bad = []
    for lang, name, pats in (("zh", "zh-CN.json", ZH), ("en", "en.json", EN)):
        data = json.loads((MOBILE / name).read_text())
        for key, text in flat(data):
            base = re.sub(r"_(zero|one|two|few|many|other)$", "", key)
            if allowed("mobile", base):
                continue
            for w in hits(text, pats):
                bad.append(f"phone {name} {key} \"{w}\": {text}")
    return bad


def main(argv):
    if "--staged" in argv:
        names = subprocess.run(
            ["git", "diff", "--cached", "--name-only"], capture_output=True, text=True, cwd=ROOT
        ).stdout.split()
        touched = [n for n in names if n.startswith(("apps/desktop/mac/strings/", "apps/mobile/src/i18n/locales/", "scripts/plain_words.json"))]
        if not touched:
            return 0
    bad = []
    if "--mobile" not in argv:
        bad += check_mac()
    if "--mac" not in argv:
        bad += check_mobile()
    if bad:
        print(f"{len(bad)} place(s) with developer jargon in UI text (word list and exceptions: scripts/plain_words.json):")
        print("\n".join(bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
