"""Just enough of Swift to tell which functions and computed properties of a file changed, and to write
only those as replacements for the ones already running. What can't be swapped is said (`Restart`)."""
import re


class Restart(Exception):
    """Something that is only taken in by building and opening it again."""


def mask(s):
    """The same length, with strings and comments blanked: braces and words in them are not code."""
    out, i, n = list(s), 0, len(s)

    def blank(a, b):
        for k in range(a, b):
            if out[k] != "\n":
                out[k] = " "

    def string(i):
        hashes = 0
        while s[i] == "#":
            hashes += 1
            i += 1
        q = '"""' if s.startswith('"""', i) else '"'
        i += len(q)
        end, esc = q + "#" * hashes, "\\" + "#" * hashes
        while i < n:
            if s.startswith(end, i):
                return i + len(end)
            if s.startswith(esc + "(", i):
                i, d = i + len(esc) + 1, 1
                while d:
                    if s[i] == '"':
                        i = string(i)
                        continue
                    d += {"(": 1, ")": -1}.get(s[i], 0)
                    i += 1
                continue
            i += len(esc) + 1 if s.startswith(esc, i) else 1
        raise ValueError("a string that does not end")

    while i < n:
        if s.startswith("//", i):
            j = s.find("\n", i)
            j = n if j < 0 else j
        elif s.startswith("/*", i):
            j = s.index("*/", i) + 2
        elif s[i] == '"' or (s[i] == "#" and re.match(r'#+"', s[i:])):
            j = string(i)
        else:
            i += 1
            continue
        blank(i, j)
        if s[i] in '"#':
            out[i] = out[j - 1] = '"'  # still something there, for the end of a line
        i = j
    return "".join(out)


OPEN, CLOSE = "([{", ")]}"


def close(m, i):
    d = 0
    while True:
        if m[i] in OPEN:
            d += 1
        elif m[i] in CLOSE:
            d -= 1
            if d == 0:
                return i
        i += 1


MODS = r"(?:(?:@\w+(?:\([^()\n]*\))?|private\(set\)|fileprivate\(set\)|nonisolated\(unsafe\)|private|fileprivate|internal|public|static|class(?=\s+(?:func|var))|final|override|mutating|nonisolated|convenience|required|lazy|weak|indirect|dynamic)\s+)*"
HEAD = re.compile(rf"({MODS})(struct|class|enum|actor|extension|protocol|func|var|let|init|subscript|deinit|case|typealias|import|#if|#else|#endif)\b")


def members(s):
    """[(type path, kind, signature, {from, to, body, mods, name})] of everything declared."""
    m, out = mask(s), []

    def line_end(i):
        # To the end of the statement: past open brackets, and lines that go on.
        while i < len(m):
            if m[i] in OPEN:
                i = close(m, i)
            elif m[i] in CLOSE or m[i] == ";":
                return i
            elif m[i] == "\n" and not re.match(r"\s*(\.|\?|:|&&|\|\||\+|else\b)", m[i:]) and not re.search(r"(=|,|\s\?|:|&&|\|\|)\s*$", m[max(0, i - 60):i]):
                return i
            i += 1
        return i

    def walk(i, end, path):
        while i < end:
            if m[i] in " \t\n;":
                i += 1
                continue
            h = HEAD.match(m, i)
            if not h:
                raise ValueError(f"not understood: {s[i:i + 80]!r}")
            mods, kind = h.group(1), h.group(2)
            if kind in ("import", "#if", "#else", "#endif", "case", "typealias"):
                j = line_end(h.end())
                out.append((path, "other", s[i:j], dict(a=i, b=j)))
                i = j
                continue
            if kind in ("struct", "class", "enum", "actor", "extension", "protocol"):
                b = m.index("{", h.end())
                e = close(m, b)
                name = re.match(r"\s*([\w.]+)", m[h.end():]).group(1)
                head = s[i:b].strip()
                if kind == "protocol":
                    out.append((path, "other", s[i:e + 1], dict(a=i, b=e + 1)))
                else:
                    out.append((path, "type", head, dict(a=i, b=e + 1, name=name, kind=kind)))
                    walk(b + 1, e, path + [name])
                i = e + 1
                continue
            if kind in ("func", "init", "subscript", "deinit"):
                p = h.end() if kind == "deinit" else m.index("(", h.end())
                q = p if kind == "deinit" else close(m, p) + 1
                b = m.index("{", q)
                e = close(m, b)
                name = kind if kind != "func" else s[h.end():p].strip()
                labels = "" if kind == "deinit" else names(m[p + 1:q - 1])
                out.append((path, kind, re.sub(r"\s+", " ", s[i:b].strip()), dict(a=i, b=e + 1, body=s[b:e + 1], mods=mods, name=name, labels=labels, after=s[p:b])))
                i = e + 1
                continue
            # var, let: worked out each time when a `{` comes before any `=`.
            j, found = h.end(), None
            while j < end:
                if m[j] == "{":
                    found = "computed"
                    break
                if m[j] == "=" or m[j] == "\n":
                    break
                if m[j] in "([":
                    j = close(m, j)
                j += 1
            if found and not re.match(r"\{\s*(didSet|willSet)\b", m[j:]):
                e = close(m, j)
                name = re.match(r"\s*(\w+)", m[h.end():]).group(1)
                out.append((path, "computed", re.sub(r"\s+", " ", s[i:j].strip()), dict(a=i, b=e + 1, body=s[j:e + 1], mods=mods, name=name, after=s[h.end():j])))
                i = e + 1
            else:
                e = line_end(h.end())
                out.append((path, "stored", s[i:e].strip(), dict(a=i, b=e)))
                i = e

    walk(0, len(m), [])
    return out


def names(params):
    """`_ a: Int, at b: [X: Y]` → `_:at:`."""
    out, d, cur = [], 0, ""
    for c in params + ",":
        if c in OPEN + "<":
            d += 1
        elif c in CLOSE or (c == ">" and not cur.endswith("-")):
            d -= 1
        if c == "," and d == 0:
            if cur.strip():
                out.append(re.sub(r"^(@\w+\s+)*", "", cur.strip()).split(":")[0].split()[0])
            cur = ""
        else:
            cur += c
    return "".join(x + ":" for x in out)


KEEP = re.compile(r"\b(private|fileprivate|internal|public|override|final|dynamic)\b\s*")


def patch(base, now, n, swapped):
    """The replacements, as extensions, that turn `base` (as built) into `now`; "" when nothing differs. `swapped`: what was
    replaced before in the app that is running, kept here: put back as built it has to be said again."""
    def key(x):
        path, kind, sig, d = x
        return (tuple(path), kind, sig)

    old, new = members(base), members(now)
    was = {}
    for x in old:
        was.setdefault(key(x), []).append(x[3].get("body"))
    out, taken = [], []
    same = {key(x) for x in new}
    for x in old:
        path, kind, sig, d = x
        # A stored value, a case or an initializer gone or changed: the shape of the type is another one.
        if key(x) not in same and kind in ("stored", "other", "type") and not sig.startswith("import"):
            raise Restart(sig.split("\n")[0][:100])
    for path, kind, sig, d in new:
        k = (tuple(path), kind, sig)
        if any(a <= d["a"] and d["b"] <= b for a, b in taken):
            continue
        if k in was:
            if "body" not in d or (d["body"] in was[k] and k not in swapped):
                continue
            if kind in ("init", "deinit", "subscript") or re.search(r"\boverride\b", d["mods"]):
                raise Restart(sig[:100])
            fresh = False
        else:
            if kind == "type" and d["kind"] != "extension":
                taken.append((d["a"], d["b"]))
                text = now[d["a"]:d["b"]]
                out.append(wrap(path, re.sub(r"^((?:@\w+(?:\([^()]*\))?\s+)*)(private|fileprivate)\s+", r"\1", text)))
                continue
            if kind == "type":
                continue
            if kind in ("func", "computed"):
                fresh = True
            elif kind == "other" and sig.startswith("import"):
                continue
            else:
                raise Restart(sig.split("\n")[0][:100])
        if not fresh:
            swapped.add(k)
        mods = KEEP.sub("", d["mods"])
        # Told by the protocol where it stands; not in an extension.
        if (d["name"] == "body" or d["name"] == "makeBody") and "@ViewBuilder" not in mods and not re.search(r"\breturn\b", mask(d["body"])):
            mods = "@ViewBuilder " + mods
        marks = "".join(re.findall(r"@\w+(?:\([^()\n]*\))?\s+", mods))
        mods = marks + "fileprivate " + re.sub(r"@\w+(?:\([^()\n]*\))?\s+", "", mods)
        word, name = ("var" if kind == "computed" else "func"), d["name"]
        if fresh:
            out.append(wrap(path, f"{mods}{word} {name}{d['after'].split(name, 1)[1] if kind == 'computed' else d['after']}{d['body']}"))
        elif kind == "computed":
            out.append(wrap(path, f"@_dynamicReplacement(for: {name}) {mods}var {name}__r{n}{d['after'].split(name, 1)[1]}{d['body']}"))
        else:
            plain = name.split("<")[0]
            out.append(wrap(path, f"@_dynamicReplacement(for: {plain}({d['labels']})) {mods}func {plain}__r{n}{name[len(plain):]}{d['after']}{d['body']}"))
    return "\n".join(out)


def wrap(path, text):
    return f"extension {'.'.join(path)} {{\n{text}\n}}" if path else text
