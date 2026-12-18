#!/usr/bin/env python3
"""Writes the generated table of crates/core/src/clone/i18n/interview.rs from
apps/desktop/mac/strings/clone_words.py, English first. Its rows are R(key, en, zh, ja, ko, fr, es); the older
order R(key, zh, en, ...) is told by which of the first two columns is Chinese."""
import json, pathlib, re, sys
root = pathlib.Path(sys.argv[1])
ns = {}
exec((root / "apps/desktop/mac/strings/clone_words.py").read_text(), ns)
rows = sorted((r[0][3:], r[1:]) for r in ns["ROWS"])
out = []
han = re.compile(r"[\u4e00-\u9fff]")
zh_first = sum(bool(han.search(c[0])) for _, c in rows) > sum(bool(han.search(c[1])) for _, c in rows)
for key, cols in rows:
    a, b, ja, ko, fr, es = cols
    zh, en = (a, b) if zh_first else (b, a)
    cells = ", ".join(json.dumps(c, ensure_ascii=False) for c in (en, zh, ja, ko, fr, es))
    out.append(f"    ({json.dumps(key)}, [{cells}]),")
body = "\n".join(out)
BEGIN, END = "// BEGIN generated", "// END generated"
f = root / "crates/core/src/clone/i18n/interview.rs"
old = f.read_text() if f.exists() else f"{BEGIN}\n{END}\n"
head, rest = old.split(BEGIN, 1)
_, tail = rest.split(END, 1)
gen = (f"{BEGIN} by a script from apps/desktop/mac/strings/clone_words.py: edit there, then generate again.\n"
       "/// Every word of the interview's own by its name (the key the Mac's language packs have as `cw.<key>`):\n"
       "/// `[English, Chinese, Japanese, Korean, French, Spanish]`, the order of [`crate::clone::words::Lang`].\n"
       "#[rustfmt::skip]\n"
       f"pub static INTERVIEW: &[(&str, [&str; 6])] = &[\n{body}\n];\n")
f.write_text(head + gen + END + tail)
print(len(rows), "rows")
