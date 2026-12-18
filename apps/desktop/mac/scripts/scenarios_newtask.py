"""Screenshots: "New task" with projects and the computer's models."""
from scenarios import iso, mbase, MTASKS, computer


def newtask():
    s = mbase([], tasks=MTASKS)
    s["mini"]["projects"] = [
        {"id": "p_1", "name": "couchship", "path": "/tmp/me/code/couchship", "git": True, "exists": True, "last_used": iso(1)},
        {"id": "p_2", "name": "shop-web", "path": "/tmp/me/code/shop-web", "git": True, "exists": True, "last_used": iso(180)},
        {"id": "p_3", "name": "notes", "path": "/tmp/me/Documents/notes", "git": False, "exists": True, "last_used": iso(60 * 24 * 14)},
        {"id": "p_4", "name": "old-admin", "path": "/tmp/me/code/old-admin", "git": True, "exists": False, "last_used": iso(60 * 24 * 40)},
    ]
    c = computer()
    c["models"] = [
        {"id": "opus", "model": "claude-opus-5-5", "label": "Opus 5.5", "price_ratio": 1, "default_effort": "medium"},
        {"id": "sonnet", "model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "price_ratio": 0.5, "default_effort": "medium"},
        {"id": "haiku", "model": "claude-haiku-5-5", "label": "Haiku 5.5", "price_ratio": 0.025, "default_effort": "medium",
         "tag": {"zh-CN": "最快", "en": "Fastest"}},  # zh-ok: wire data: zh-CN tag
    ]
    s["mini"]["computer"] = c
    return s


def many():
    """More projects than fit, two of one name."""
    s = newtask()
    s["mini"]["projects"] += [
        {"id": f"p_{i + 10}", "name": n, "path": f"/tmp/me/work/{n}", "git": True, "exists": True, "last_used": iso(60 * 24 * (i + 2))}
        for i, n in enumerate(["couchship", "short-film-script", "landing-page-for-the-spring-campaign-2026", "billing", "docs", "infra", "mobile", "ml-jobs"])
    ]
    return s


MAIN = {
    "newtask-many": (many, ["-CouchShipOpenMain", "-CouchShipPage", "new"], []),
    "newtask": (newtask, ["-CouchShipOpenMain", "-CouchShipPage", "new"], []),
}

# The mini window's own new task page.
MINI = {
    "page-new": (newtask, ["-CouchShipOpenMini", "-CouchShipMiniPage", "new"], []),
}
