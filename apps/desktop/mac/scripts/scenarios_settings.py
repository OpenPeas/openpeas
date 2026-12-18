"""Settings screenshots. Loaded by shots.py."""
import scenarios as sc


def settings_state(**prefs):
    def f():
        s = sc.pairing("home")()
        st = {"keep_awake": True, "presence_quiet": True, "quota_alert": True, "notifications": True, "daily": True,
              "daily_time": "07:30", "retention_days": 30, "pinned": False, "launch_at_login": True, "hotkey": None,
              "about": {"core_version": "1.0.0", "claude_version": "2.1.325", "plugin_version": "1.0.0", "plugin_bundled": "1.0.0"},
              "uninstall": None}
        st.update(prefs)
        s["settings"].update(st)
        return s
    return f


def un(state, steps):
    return {"state": state, "steps": [{"step": n, "ok": ok, **({"error": e} if e else {})} for n, ok, e in steps]}


ARGS = ["-CouchShipOpenMain", "-CouchShipPage", "settings", "-CouchShipSettings"]
OK3 = [("plugin", True, None), ("hook", True, None), ("settings", True, None)]

MAIN = {
    "set-general": (settings_state(hotkey="cmd+shift+k"), ARGS + ["general"], []),
    "set-notify": (settings_state(), ARGS + ["notify"], []),
    "set-computer": (settings_state(), ARGS + ["computer"], []),
    "set-daily": (settings_state(), ARGS + ["daily"], []),
    "set-records": (settings_state(), ARGS + ["records"], []),
    "set-records-off": (settings_state(retention_days=0, daily=False), ARGS + ["records"], []),
    "set-daily-records-off": (settings_state(retention_days=0, daily=False), ARGS + ["daily"], []),
    "set-computer-refused": (settings_state(keep_awake_refused=True), ARGS + ["computer"], []),
    "set-about": (settings_state(), ARGS + ["about"], []),
    "uninstall1": (settings_state(), ARGS + ["uninstall"], []),
    "uninstall2": (settings_state(uninstall=un("running", OK3[:2])), ARGS + ["uninstall"], []),
    "uninstall3": (settings_state(uninstall=un("done", OK3 + [("account", True, None), ("data", True, None)])), ARGS + ["uninstall"], []),
    "uninstall4": (settings_state(uninstall=un("stopped", OK3 + [("account", False, "server")])), ARGS + ["uninstall"], []),
}
