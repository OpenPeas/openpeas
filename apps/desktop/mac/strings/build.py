#!/usr/bin/env python3
"""Writes CouchShip/<lang>.lproj/Localizable.strings from the tables in this folder.

Each table (mini.py, main.py, …) has ROWS: (key, en, zh-Hans, ja, ko, fr, es); English is the base; a language left out
falls back to English. Run after changing a table: `python3 apps/desktop/mac/strings/build.py`.
`--check` fails when a key is used in the Swift sources but missing from the tables, when a row
lacks one of the six languages, or when a translation's format specifiers (%@, %lld; positional
%1$@ counts as its type) differ from the English ones in number or type.
"""
import importlib.util, pathlib, re, sys

HERE = pathlib.Path(__file__).resolve().parent
APP = HERE.parent / "CouchShip"
LANGS = ["en", "zh-Hans", "ja", "ko", "fr", "es"]

def rows():
    out = {}
    for f in sorted(HERE.glob("*.py")):
        if f.name == "build.py":
            continue
        spec = importlib.util.spec_from_file_location(f.stem, f)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        for r in m.ROWS:
            if r[0] in out:
                sys.exit(f"duplicate key {r[0]} in {f.name}")
            out[r[0]] = r[1:]
    return out

SPEC = re.compile(r"%(?:(\d+)\$)?(@|lld|ld|d)")


def specs(s):
    """The format arguments a string takes, by position: ['@', 'lld', …]."""
    found = SPEC.findall(s.replace("%%", ""))
    if any(n for n, _ in found):
        out = {}
        for n, t in found:
            out[int(n)] = t
        return [out[k] for k in sorted(out)]
    return [t for _, t in found]


def problems(table):
    bad = []
    for k, vals in table.items():
        if len(vals) < len(LANGS) or any(not v for v in vals[: len(LANGS)]):
            bad.append(f"{k}: needs all six languages")
            continue
        want = sorted(specs(vals[0]))
        for lang, v in zip(LANGS, vals):
            if sorted(specs(v)) != want:
                bad.append(f"{k} [{lang}]: format {specs(v)} ≠ en {specs(vals[0])}")
    return bad


PLURAL = re.compile(r"\{([^{}|]*)\|([^{}|]*)\}")
# English that puts a count right before a plural noun ("%lld tasks") needs a singular form.
COUNTED_PLURAL = re.compile(r"%(?:\d+\$)?(?:lld|ld|d)\s+[A-Za-z]+s\b")


def plurals():
    spec = importlib.util.spec_from_file_location("plurals", HERE / "plurals.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.PLURALS


def xml(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def stringsdict_entry(key, value):
    """One <key>…<dict> entry: each {one|other} becomes a plural variable v1, v2, … over its count."""
    vars_ = []

    def sub(m):
        one, other = m.group(1), m.group(2)
        pos = re.search(r"%(\d+)\$", one)
        name = f"v{len(vars_) + 1}"
        vars_.append((name, one, other))
        return f"%{pos.group(1)}$#@{name}@" if pos else f"%#@{name}@"

    fmt = PLURAL.sub(sub, value)
    out = [f"<key>{xml(key)}</key><dict>", f"<key>NSStringLocalizedFormatKey</key><string>{xml(fmt)}</string>"]
    for name, one, other in vars_:
        out += [f"<key>{name}</key><dict>",
                "<key>NSStringFormatSpecTypeKey</key><string>NSStringPluralRuleType</string>",
                "<key>NSStringFormatValueTypeKey</key><string>lld</string>",
                f"<key>one</key><string>{xml(one)}</string>",
                f"<key>other</key><string>{xml(other)}</string>", "</dict>"]
    return "\n".join(out + ["</dict>"])


def plural_problems(table, pl):
    bad = []
    for k, langs in pl.items():
        if k not in table:
            bad.append(f"plurals.py: {k} is not in any table")
            continue
        for lang, v in langs.items():
            if lang not in LANGS:
                bad.append(f"plurals.py: {k} [{lang}] unknown language")
                continue
            flat = PLURAL.sub(lambda m: m.group(2), v)
            if sorted(specs(flat)) != sorted(specs(table[k][0])):
                bad.append(f"plurals.py: {k} [{lang}] format {specs(flat)} ≠ en")
            for one, other in PLURAL.findall(v):
                if len(specs(one)) != 1 or len(specs(other)) != 1:
                    bad.append(f"plurals.py: {k} [{lang}] each {{one|other}} holds exactly one count")
    for k, vals in table.items():
        if COUNTED_PLURAL.search(vals[0]) and "en" not in pl.get(k, {}):
            bad.append(f"{k}: English '{vals[0]}' needs a singular form in plurals.py")
    return bad


def esc(s):
    return s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")

def main():
    table = rows()
    if "--check" in sys.argv:
        used = set()
        for f in APP.rglob("*.swift"):
            used |= {k for k in re.findall(r'\bL\("([^"]+)"', f.read_text()) if not k.endswith(('.', '_'))}
        missing = sorted(used - set(table))
        if missing:
            sys.exit("missing strings: " + ", ".join(missing))
        bad = problems(table) + plural_problems(table, plurals())
        if bad:
            sys.exit("translations:\n  " + "\n  ".join(bad))
        # No developer jargon on screen.
        import subprocess
        plain = HERE.parents[3] / "scripts" / "check_plain_words.py"
        if subprocess.run([sys.executable, str(plain), "--mac"]).returncode != 0:
            sys.exit("plain words: see the list above")
        print(f"{len(used)} keys used, all present; {len(table)} rows in all six languages")
        return
    for i, lang in enumerate(LANGS):
        d = APP / f"{lang}.lproj"
        d.mkdir(exist_ok=True)
        lines = ["/* Generated by apps/desktop/mac/strings/build.py from the tables there. Do not edit. */"]
        for k, vals in table.items():
            v = vals[i] if i < len(vals) and vals[i] else vals[0]
            lines.append(f'"{esc(k)}" = "{esc(v)}";')
        (d / "Localizable.strings").write_text("\n".join(lines) + "\n")
        entries = [stringsdict_entry(k, v[lang]) for k, v in plurals().items() if lang in v]
        sd = d / "Localizable.stringsdict"
        if entries:
            sd.write_text('<?xml version="1.0" encoding="UTF-8"?>\n'
                          '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
                          '<!-- Generated by apps/desktop/mac/strings/build.py from strings/plurals.py. Do not edit. -->\n'
                          '<plist version="1.0"><dict>\n' + "\n".join(entries) + "\n</dict></plist>\n")
        elif sd.exists():
            sd.unlink()
    print(f"{len(table)} strings × {len(LANGS)} languages")

main()
