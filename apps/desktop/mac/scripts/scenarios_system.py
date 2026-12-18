"""Screenshots: banners, explain screens, update cards, the min-version page."""
import scenarios as sc


def with_banner(kind, **kw):
    def f():
        s = sc.m_wait()
        s["banners"] = [dict({"kind": kind}, **kw)]
        if kind == "relay_down":
            s["mini"]["computer"] = sc.computer(up=False, since_min=40)
        if kind == "reopen":
            for t in s["mini"]["tasks"][:3]:
                t["needs_reopen"] = True
        s["settings"]["claude_version"] = "2.2.0 (Claude Code)"
        s["settings"]["plugin_version"] = "1.0.3"
        return s
    return f


def minv():
    s = sc.m_wait()
    # The lowest version the server takes is the new one the update cards offer (1.0.1), so the
    # pictures don't show a "new" version older than the lowest one.
    s["banners"] = [{"kind": "min_version", "min": "1.0.1"}]
    s["setup"] = {"server": {"name": "CouchShip", "downloads": {"mac": "https://couchship.com/download"}}}
    return s


OPEN = ["-CouchShipOpenMain", "-CouchShipSelect", "p1"]
MAIN = {
    "banner-plugin": (with_banner("plugin_broken", count=1), OPEN, []),
    # The banner behind matches the explain screen (was plugin_broken).
    "explain-core": (with_banner("core_down"), OPEN + ["-CouchShipExplain", "core_down"], []),
    "explain-plugin": (with_banner("plugin_broken", count=1), OPEN + ["-CouchShipExplain", "plugin_broken"], []),
    "explain-claude": (with_banner("no_claude"), OPEN + ["-CouchShipExplain", "no_claude"], []),
    "explain-server": (with_banner("relay_down", since=int((sc.NOW - 40 * 60) * 1000)), OPEN + ["-CouchShipExplain", "relay_down"], []),
    "explain-reopen": (with_banner("reopen", count=3), OPEN + ["-CouchShipExplain", "reopen"], []),
    "explain-disabled": (with_banner("account_disabled"), OPEN + ["-CouchShipExplain", "account_disabled"], []),
    "update-ask": (sc.m_wait, OPEN + ["-CouchShipUpdate", "ask"], []),
    "update-new": (sc.m_wait, OPEN + ["-CouchShipUpdate", "new"], []),
    "updating": (sc.m_wait, OPEN + ["-CouchShipUpdate", "updating"], []),
    "update-fail": (sc.m_wait, OPEN + ["-CouchShipUpdate", "fail"], []),
    "min-version": (minv, ["-CouchShipOpenMain"], []),
    "min-version-new": (minv, ["-CouchShipOpenMain", "-CouchShipUpdate", "new"], []),
    "min-version-fail": (minv, ["-CouchShipOpenMain", "-CouchShipUpdate", "fail"], []),
}

MINI = {
    "banner-minv": (minv, ["-CouchShipOpenMini"], []),
}
